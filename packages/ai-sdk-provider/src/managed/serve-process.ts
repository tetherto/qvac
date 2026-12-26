import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

import {
  DEFAULT_SERVE_HOST,
  DEFAULT_SERVE_START_TIMEOUT_MS,
  SERVE_HEALTH_POLL_INTERVAL_MS,
  SERVE_SHUTDOWN_GRACE_MS
} from '../defaults.js'
import {
  CliNotFoundError,
  CliUpgradeRequiredError,
  ServeExitedError,
  ServeSpawnFailedError,
  ServeStartTimeoutError
} from './errors.js'

// Low-level lifecycle of a single `qvac-sdk serve --openai` child: resolve the
// command, spawn, learn its port, wait until healthy, and stop. Deliberately
// free of any registry/process-handler coupling — the detached runner owns
// those concerns and uses these primitives.

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// The serve reports the port it bound on this inherited pipe. Only our own child
// can write to it, so the port is never one another local process claimed.
const READY_FD = 3
const READY_PREFIX = 'QVAC_SERVE_READY '

interface ServeCommand {
  readonly command: string
  readonly baseArgs: readonly string[]
  // Every published `@qvac/sdk-tools` takes `--api-key-file`. Any other binary is
  // unknowable, so it keeps the key on argv rather than risk one that rejects the
  // flag and never starts.
  readonly apiKeyFile: boolean
}

// The package that ships the serve, and the bin it is run through.
const SERVE_PACKAGE = '@qvac/sdk-tools'
const SERVE_BIN = 'qvac-sdk'

// The model links and KV caches the managed serve used while it ran through
// `@qvac/cli`. Keeping the name means upgrading users keep them.
export const MANAGED_SERVE_APP_NAME = '@qvac/cli'

// `qvac` from `@qvac/cli` was the `serveBinPath` to set before the serve moved to
// `@qvac/sdk-tools`. Releases after 0.23 no longer run `serve` at the top level.
function isCliBin(serveBinPath: string): boolean {
  const base = serveBinPath.split(/[\\/]/).pop() ?? ''
  return /^qvac(\.(cmd|exe|ps1))?$/i.test(base)
}

// A blank value counts as unset, as the serve itself reads it.
export function serveAppName(env: NodeJS.ProcessEnv = process.env): string {
  const name = env['QVAC_APP_NAME']
  return name?.trim() ? name : MANAGED_SERVE_APP_NAME
}

export function serveEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const name = serveAppName(env)
  return name === env['QVAC_APP_NAME'] ? env : { ...env, QVAC_APP_NAME: name }
}

// Keeps the credential out of argv, which /proc publishes to every local account
// on Linux. Lives beside the synthesized config so it is reaped with it.
export function writeApiKeyFile(configPath: string, apiKey: string): string {
  const path = join(dirname(configPath), 'serve-api-key')
  writeFileSync(path, apiKey, { mode: 0o600 })
  // `mode` is masked by umask on create and ignored when the file already
  // exists, so the permission has to be stated outright.
  chmodSync(path, 0o600)
  return path
}

// Runs the `@qvac/sdk-tools` that resolves from `base` through the current
// Node/Bun executable (`process.execPath`), so the bin's exec bit and shebang
// don't matter.
function sdkToolsFrom(base: string): ServeCommand | { error: unknown } {
  let require: NodeJS.Require
  try {
    require = createRequire(base)
  } catch (error) {
    return { error }
  }

  // The package ships a string `exports`, which makes `./package.json`
  // unresolvable (ERR_PACKAGE_PATH_NOT_EXPORTED). Fall back to the main entry,
  // which is the same file as the bin.
  try {
    const pkgJsonPath = require.resolve(`${SERVE_PACKAGE}/package.json`)
    const pkg = require(pkgJsonPath) as { bin?: string | Record<string, string> }
    const binField = pkg.bin
    const binRel = typeof binField === 'string' ? binField : binField?.[SERVE_BIN]
    if (binRel !== undefined) {
      return {
        command: process.execPath,
        baseArgs: [join(dirname(pkgJsonPath), binRel)],
        apiKeyFile: true
      }
    }
  } catch {
    // Not exported, or not installed: the main-entry lookup below tells them apart.
  }

  try {
    return {
      command: process.execPath,
      baseArgs: [require.resolve(SERVE_PACKAGE)],
      apiKeyFile: true
    }
  } catch (error) {
    return { error }
  }
}

// Resolve how to launch the serve. A `serveBinPath` is spawned verbatim;
// otherwise the optional `@qvac/sdk-tools` peer dependency runs. That peer also
// stands in for a `qvac` `serveBinPath` when it resolves.
export function resolveServeCommand(
  serveBinPath?: string,
  ownBase: string = import.meta.url
): ServeCommand {
  const custom = serveBinPath
    ? { command: serveBinPath, baseArgs: [], apiKeyFile: false }
    : undefined
  if (custom && !isCliBin(custom.command)) return custom

  const tools = sdkToolsFrom(ownBase)
  if (!('error' in tools)) return tools
  if (custom) return custom
  throw new CliNotFoundError(tools.error)
}

// Bounded ring buffer of the child's combined stdout/stderr so a startup
// failure can surface the tail of the serve's own diagnostics.
function attachOutputTail(child: ChildProcess, maxChars = 4000): () => string {
  let tail = ''
  function append(chunk: Buffer): void {
    tail = (tail + chunk.toString('utf8')).slice(-maxChars)
  }
  child.stdout?.on('data', append)
  child.stderr?.on('data', append)
  return () => tail
}

async function waitForHealth(params: {
  apiKey: string
  child: ChildProcess
  baseURL: string
  timeoutMs: number
  fetchImpl: typeof fetch
  getTail: () => string
}): Promise<void> {
  const { apiKey, child, baseURL, timeoutMs, fetchImpl, getTail } = params
  const healthUrl = `${baseURL}/models`
  const deadline = Date.now() + timeoutMs

  const state: {
    exit: { code: number | null; signal: NodeJS.Signals | null } | null
    spawnError: unknown
  } = {
    exit:
      child.exitCode !== null || child.signalCode !== null
        ? { code: child.exitCode, signal: child.signalCode }
        : null,
    spawnError: null
  }
  child.once('exit', (code, signal) => {
    state.exit = { code, signal }
  })
  child.once('error', (err) => {
    state.spawnError = err
  })

  while (true) {
    if (state.spawnError !== null) {
      throw new ServeSpawnFailedError(
        `Failed to spawn qvac-sdk serve: ${String(state.spawnError)}`,
        state.spawnError
      )
    }
    if (state.exit !== null) {
      throw new ServeExitedError(state.exit.code, state.exit.signal, getTail())
    }

    try {
      const controller = new AbortController()
      const attemptTimer = setTimeout(() => controller.abort(), 2000)
      try {
        const res = await fetchImpl(healthUrl, {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: controller.signal
        })
        if (res.ok) return
      } finally {
        clearTimeout(attemptTimer)
      }
    } catch {
      // Connection refused / aborted: serve not listening yet. Keep polling.
    }

    if (Date.now() >= deadline) {
      throw new ServeStartTimeoutError(timeoutMs, baseURL)
    }
    await delay(SERVE_HEALTH_POLL_INTERVAL_MS)
  }
}

// Resolves with the port the child bound. Rejects if it exits or errors first,
// mapping a `serveBinPath` binary's rejection of `--ready-fd` to an actionable error.
function waitForReady(params: {
  child: ChildProcess
  timeoutMs: number
  getTail: () => string
  baseURL: string
}): Promise<number> {
  const { child, timeoutMs, getTail, baseURL } = params
  const channel = child.stdio[READY_FD] as Readable | null | undefined
  return new Promise((resolve, reject) => {
    if (channel === null || channel === undefined) {
      reject(new ServeSpawnFailedError('qvac-sdk serve has no ready channel'))
      return
    }
    const lines = createInterface({ input: channel })
    const timer = setTimeout(() => {
      settle(() => reject(new ServeStartTimeoutError(timeoutMs, baseURL)))
    }, timeoutMs)
    function settle(action: () => void): void {
      clearTimeout(timer)
      lines.close()
      child.off('close', onExit)
      child.off('error', onError)
      action()
    }
    function onExit(code: number | null, signal: NodeJS.Signals | null): void {
      const tail = getTail()
      settle(() =>
        reject(
          /unknown option '--ready-fd'/.test(tail)
            ? new CliUpgradeRequiredError()
            : new ServeExitedError(code, signal, tail)
        )
      )
    }
    function onError(err: unknown): void {
      settle(() =>
        reject(new ServeSpawnFailedError(`Failed to spawn qvac-sdk serve: ${String(err)}`, err))
      )
    }
    // `close`, not `exit`: the binary's rejection message must be in the tail first.
    child.once('close', onExit)
    child.once('error', onError)
    lines.on('line', (line) => {
      if (!line.startsWith(READY_PREFIX)) return
      let signal: { port?: unknown; pid?: unknown }
      try {
        signal = JSON.parse(line.slice(READY_PREFIX.length)) as typeof signal
      } catch {
        return
      }
      if (typeof signal.port !== 'number' || signal.pid !== child.pid) return
      const port = signal.port
      settle(() => resolve(port))
    })
  })
}

export interface SpawnServeOptions {
  readonly apiKey: string
  readonly configPath: string
  // Omitted to let the serve bind any free port.
  readonly port?: number
  readonly host?: string
  readonly startTimeoutMs?: number
  readonly serveBinPath?: string
  // Pinned by the caller so every launch for one fleet key uses one app's data.
  readonly appName?: string
  readonly fetchImpl?: typeof fetch
}

export interface SpawnedServe {
  readonly child: ChildProcess
  readonly pid: number
  readonly port: number
  readonly host: string
  readonly baseURL: string
}

// Spawn `qvac-sdk serve --openai`, learn its port from the ready pipe, and resolve
// once it answers a health check. The bearer key is only ever sent to that port.
// On any failure the child is killed and a structured error is thrown, so the
// caller never leaks a half-started process.
export async function spawnServe(options: SpawnServeOptions): Promise<SpawnedServe> {
  const host = options.host ?? DEFAULT_SERVE_HOST
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_SERVE_START_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? fetch
  const { command, baseArgs, apiKeyFile } = resolveServeCommand(options.serveBinPath)
  const requestedPort = options.port ?? 0

  const credentialArgs = apiKeyFile
    ? ['--api-key-file', writeApiKeyFile(options.configPath, options.apiKey)]
    : ['--api-key', options.apiKey]

  const args = [
    ...baseArgs,
    'serve',
    // `--no-default` keeps the QVAC surface off the port: this provider only
    // speaks /v1/*.
    '--openai',
    '--no-default',
    '--config',
    options.configPath,
    '--port',
    String(requestedPort),
    '--host',
    host,
    '--ready-fd',
    String(READY_FD),
    ...credentialArgs
  ]

  // `detached: true` makes the serve its own process-group leader (pgid == pid).
  // The serve spawns the `bare` inference worker as an ordinary child, which
  // inherits that group — so stopServe can signal the whole group and the worker
  // dies with the serve instead of orphaning (a plain SIGKILL of the serve pid
  // never cascades to a grandchild). We deliberately do NOT unref(): the runner
  // still owns the serve and must observe its 'exit'.
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    env:
      options.appName === undefined
        ? serveEnv()
        : { ...process.env, QVAC_APP_NAME: options.appName },
    detached: true
  })
  const getTail = attachOutputTail(child)

  if (child.pid === undefined) {
    await new Promise<void>((resolve) => child.once('error', () => resolve()))
    throw new ServeSpawnFailedError(`Failed to spawn ${command}`)
  }

  const deadline = Date.now() + startTimeoutMs
  let port: number
  let baseURL: string
  try {
    port = await waitForReady({
      child,
      timeoutMs: startTimeoutMs,
      getTail,
      baseURL: `http://${host}:${requestedPort === 0 ? '?' : requestedPort}/v1`
    })
    baseURL = `http://${host}:${port}/v1`
    await waitForHealth({
      apiKey: options.apiKey,
      child,
      baseURL,
      timeoutMs: Math.max(deadline - Date.now(), 0),
      fetchImpl,
      getTail
    })
  } catch (err) {
    await stopServe(child).catch(() => {})
    throw err
  }

  return { child, pid: child.pid, port, host, baseURL }
}

// Signal the serve *and* its descendants (the `bare` inference worker) as one
// unit. The serve is spawned detached, so it leads its own process group;
// signalling the negative pid reaches the whole group, guaranteeing the
// grandchild worker dies with the serve. Falls back to a direct child signal if
// the group send fails (e.g. the leader already exited) or on Windows, which has
// no POSIX process groups. Returns false only if nothing could be signalled.
function signalServeTree(child: ChildProcess, signal: NodeJS.Signals): boolean {
  const pid = child.pid
  if (pid === undefined) return false
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal)
      return true
    } catch {
      // No such group (leader already gone) or not a group leader — fall through
      // to a direct signal so we still make a best effort at the serve itself.
    }
  }
  try {
    child.kill(signal)
    return true
  } catch {
    return false
  }
}

// SIGTERM → grace → SIGKILL, mirroring the CLI's own shutdown ladder. The
// graceful SIGTERM is sent to the serve *process only* (not the group): the
// serve must be allowed to orchestrate its own shutdown — releasing the bare
// inference worker and its global worker lock — rather than us killing the
// worker out from under it (a SIGTERM straight to the worker terminates it
// before that cleanup, stranding a stale lock that blocks the next start). Only
// if the serve is wedged past the grace window do we escalate to a SIGKILL of
// the whole process group, so the worker can't survive as an orphan (a SIGKILL
// of the serve pid alone never cascades to the grandchild).
export async function stopServe(
  child: ChildProcess,
  graceMs = SERVE_SHUTDOWN_GRACE_MS
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  const killedHard = await Promise.race([exited.then(() => false), delay(graceMs).then(() => true)])
  if (killedHard) {
    signalServeTree(child, 'SIGKILL')
    await exited
  }
}
