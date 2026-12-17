import { spawn, type ChildProcess } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

import {
  DEFAULT_OPTIONS,
  createQvacServeModels,
  normalizeApiKey,
  resolveOptions,
  type QvacServeModel
} from './provider-config.js'

export interface LocalServiceOptions {
  readonly qvacCommand: string
  readonly apiKeyFile: string
  readonly model: string
  readonly host: string
  readonly port: number
  readonly cwd?: string | undefined
  readonly ctxSize: number
  readonly reasoningBudget: number
  readonly tools: boolean
  readonly readyTimeoutMs: number
}

export interface LocalServiceServeConfig {
  readonly serve: {
    readonly models: Record<string, QvacServeModel>
  }
}

// openclaw 2026.8.1 moved plugin-contributed auth choices behind a
// `provider-plugin:` prefix. The plugin supports openclaw >=2026.6.0, so
// remediation text names both forms rather than one that fails on half the
// supported range.
export const ONBOARD_COMMAND_HINT =
  '`openclaw onboard --auth-choice provider-plugin:qvac` ' +
  '(on openclaw < 2026.8.1, `--auth-choice qvac`)'

// POSIX-only; Windows resolves symlinks below the API and has no equivalent flag.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

// Re-checked on every read, not just at onboarding: the path is long-lived, and
// a key swapped for a symlink or loosened to group-readable between runs would
// otherwise be picked up silently. Checks run against the open descriptor so the
// path cannot be swapped between the check and the read.
export function loadApiKey(keyFile: string): string {
  let fd: number
  try {
    fd = openSync(keyFile, constants.O_RDONLY | NO_FOLLOW)
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ELOOP') {
      throw new TypeError(`QVAC API key path must be a regular file, not a symlink: ${keyFile}`)
    }
    throw error
  }

  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new TypeError(`QVAC API key path must be a regular file: ${keyFile}`)
    }
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      throw new TypeError(
        `QVAC API key file ${keyFile} is readable beyond its owner. Run \`chmod 600 ${keyFile}\`, ` +
          'or re-run ' +
          ONBOARD_COMMAND_HINT +
          ' to regenerate it.'
      )
    }
    return normalizeApiKey(readFileSync(fd, 'utf8'), 'stored QVAC API key')
  } finally {
    closeSync(fd)
  }
}

export function createLocalServiceServeConfig(
  options: LocalServiceOptions
): LocalServiceServeConfig {
  return {
    serve: {
      models: createQvacServeModels(
        resolveOptions({
          model: options.model,
          ctxSize: options.ctxSize,
          reasoningBudget: options.reasoningBudget,
          tools: options.tools
        })
      )
    }
  }
}

// The serve keeps the app name it ran under through `@qvac/cli`, so upgrading
// users keep their model links and KV caches.
export const SERVE_APP_NAME = '@qvac/cli'

// A blank value counts as unset, as the serve itself reads it.
export function serveEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (env['QVAC_APP_NAME']?.trim()) return env
  return { ...env, QVAC_APP_NAME: SERVE_APP_NAME }
}

export interface ResolvedQvacServe {
  readonly command: string
  readonly baseArgs: readonly string[]
  readonly supportsApiKeyFile: boolean
}

// The old default, saved bare or as the path `which qvac` gave. `@qvac/cli`
// no longer runs `serve` at the top level, so any `qvac` means the bundled serve.
function isLegacyQvacCommand(qvacCommand: string): boolean {
  const base = qvacCommand.split(/[\\/]/).pop() ?? ''
  return /^qvac(\.(cmd|exe|ps1))?$/i.test(base)
}

// The default command runs the `@qvac/sdk-tools` beside the plugin, which always
// takes `--api-key-file` (argv is readable through /proc); a `qvac-sdk` on PATH
// may be an unrelated install. A custom command is unversionable, so its key
// stays on argv.
export function resolveQvacServe(qvacCommand: string): ResolvedQvacServe {
  const onPath: ResolvedQvacServe = {
    command: qvacCommand,
    baseArgs: [],
    supportsApiKeyFile: false
  }
  if (qvacCommand !== DEFAULT_OPTIONS.qvacCommand && !isLegacyQvacCommand(qvacCommand)) {
    return onPath
  }

  try {
    const entry = createRequire(import.meta.url).resolve('@qvac/sdk-tools')
    return { command: process.execPath, baseArgs: [entry], supportsApiKeyFile: true }
  } catch {
    // Not installed beside the plugin; PATH is all there is.
    return onPath
  }
}

export interface QvacLaunch {
  readonly command: string
  readonly args: string[]
}

// The serve writes its bound port to this inherited pipe. Only the child this
// plugin spawned can write to it, so the port it names is never one another
// local process claimed first.
const READY_FD = 3
const READY_PREFIX = 'QVAC_SERVE_READY '

function readyFdUnsupportedError(command: string): TypeError {
  return new TypeError(
    `${command} cannot report the port it bound (--ready-fd), so the QVAC plugin cannot ` +
      `verify the local service before sending it a key. Install @qvac/sdk-tools beside ` +
      `the plugin, or point qvacCommand at a qvac-sdk that supports --ready-fd.`
  )
}

// `--no-default` is part of the pair, not an extra: bare `--openai` also mounts
// the QVAC surface on the port, while the `serve openai` subcommand this
// replaces exposed `/v1/*` alone. Keeping both preserves that and keeps the
// extra surface off a port the plugin authenticates and owns.
function qvacLaunch(options: LocalServiceOptions, configPath: string, apiKey: string): QvacLaunch {
  const serve = resolveQvacServe(options.qvacCommand)
  return {
    command: serve.command,
    args: [
      ...serve.baseArgs,
      'serve',
      '--openai',
      '--no-default',
      '--config',
      configPath,
      '--host',
      options.host,
      '--port',
      String(options.port),
      '--ready-fd',
      String(READY_FD),
      '--model',
      options.model,
      ...(serve.supportsApiKeyFile ? ['--api-key-file', options.apiKeyFile] : ['--api-key', apiKey])
    ]
  }
}

export function buildQvacLaunch(options: LocalServiceOptions, configPath: string): QvacLaunch {
  return qvacLaunch(options, configPath, loadApiKey(options.apiKeyFile))
}

export function formatSpawnError(error: unknown, command: string): string {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'unknown'
  const syscall =
    error instanceof Error && 'syscall' in error && typeof error.syscall === 'string'
      ? error.syscall
      : 'unknown'
  return `Failed to start QVAC service: code=${code} syscall=${syscall} command=${command}`
}

export interface PreparedLocalServiceLaunch {
  readonly configPath: string
  readonly command: string
  readonly args: string[]
  cleanup: () => void
}

// Resolves the key *before* creating the temp config dir, so an unusable key file
// cannot strand one, and unwinds the dir if anything after that throws. The key
// is validated even when it travels to the child by path.
export function prepareLocalServiceLaunch(
  options: LocalServiceOptions
): PreparedLocalServiceLaunch {
  const apiKey = loadApiKey(options.apiKeyFile)
  const dir = mkdtempSync(join(tmpdir(), 'qvac-openclaw-'))
  function cleanup(): void {
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const configPath = join(dir, 'qvac.config.json')
    writeFileSync(
      configPath,
      `${JSON.stringify(createLocalServiceServeConfig(options), null, 2)}\n`,
      'utf8'
    )
    const launch = qvacLaunch(options, configPath, apiKey)
    return { configPath, command: launch.command, args: launch.args, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

function formatHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

// Bounded tail of the serve's own output, so a startup failure can say why.
function collectOutputTail(child: ChildProcess, maxChars = 4000): () => string {
  let tail = ''
  function append(chunk: Buffer): void {
    tail = (tail + chunk.toString('utf8')).slice(-maxChars)
  }
  child.stdout?.on('data', append)
  child.stderr?.on('data', append)
  return () => tail
}

// `command` is what was spawned; `label` is the configured command a user can act on.
function waitForReady(
  child: ChildProcess,
  command: string,
  label: string,
  timeoutMs: number,
  getTail: () => string
): Promise<number> {
  const channel = child.stdio[READY_FD] as Readable | null | undefined
  return new Promise((resolve, reject) => {
    if (channel === null || channel === undefined) {
      reject(new Error('QVAC local service has no ready channel'))
      return
    }
    const lines = createInterface({ input: channel })
    const timer = setTimeout(() => {
      settle(() =>
        reject(new Error(`QVAC local service did not report its port within ${timeoutMs}ms`))
      )
    }, timeoutMs)
    function settle(action: () => void): void {
      clearTimeout(timer)
      lines.close()
      child.off('close', onClose)
      child.off('error', onError)
      action()
    }
    function onClose(code: number | null, signal: NodeJS.Signals | null): void {
      const tail = getTail()
      if (/unknown option '--ready-fd'/.test(tail)) {
        settle(() => reject(readyFdUnsupportedError(label)))
        return
      }
      const status = signal === null ? `code ${String(code)}` : `signal ${signal}`
      const detail = tail.trim() === '' ? '' : `\n${tail.trim()}`
      settle(() =>
        reject(new Error(`QVAC local service exited before it was ready (${status})${detail}`))
      )
    }
    function onError(error: unknown): void {
      settle(() => reject(new Error(formatSpawnError(error, command))))
    }
    // `close`, not `exit`: an older binary's rejection must be in the tail first.
    child.once('close', onClose)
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

export interface VerifiedQvacServe {
  readonly baseUrl: string
  readonly pid: number
}

interface RunningServe {
  readonly fingerprint: string
  readonly child: ChildProcess
  readonly ready: Promise<VerifiedQvacServe>
  stop(): void
}

let running: RunningServe | undefined
let exitHookInstalled = false

function stopRunning(): void {
  running?.stop()
  running = undefined
}

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.once('exit', stopRunning)
}

function startServe(options: LocalServiceOptions, fingerprint: string): RunningServe {
  const launch = prepareLocalServiceLaunch(options)
  let child: ChildProcess
  try {
    child = spawn(launch.command, launch.args, {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      env: serveEnv(),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd })
    })
  } catch (error) {
    launch.cleanup()
    throw new Error(formatSpawnError(error, launch.command))
  }
  // OpenClaw one-shot commands must still exit when their turn is done; the
  // exit hook then takes the serve down with them.
  child.unref()
  for (const stream of child.stdio) {
    ;(stream as { unref?: () => void } | null)?.unref?.()
  }
  installExitHook()

  const getTail = collectOutputTail(child)
  const entry: RunningServe = {
    fingerprint,
    child,
    ready: waitForReady(
      child,
      launch.command,
      options.qvacCommand,
      options.readyTimeoutMs,
      getTail
    ).then((port) => ({
      baseUrl: `http://${formatHost(options.host)}:${port}/v1`,
      pid: child.pid ?? 0
    })),
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      launch.cleanup()
    }
  }
  child.once('exit', () => {
    launch.cleanup()
    if (running === entry) running = undefined
  })
  entry.ready.catch(() => {
    entry.stop()
    if (running === entry) running = undefined
  })
  return entry
}

// Starts `qvac-sdk serve` on a port only it can report, and hands back the URL the
// key may be sent to. A serve this process already started is reused while its
// launch options stay the same.
export function ensureQvacServe(options: LocalServiceOptions): Promise<VerifiedQvacServe> {
  const fingerprint = JSON.stringify(options)
  if (running !== undefined && running.fingerprint !== fingerprint) stopRunning()
  running ??= startServe(options, fingerprint)
  return running.ready
}

export function stopQvacServe(): void {
  stopRunning()
}
