import RPC from 'bare-rpc'
import type { IPC as WorkerIPC } from 'bare-stow-host'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { initializeConfig } from '@/client/init-hooks'
import { resolveConfig } from '@/client/config-loader/resolve-config.node'
import { findInAncestorNodeModules } from '@/expo/plugins/find-in-ancestor-node-modules'
import { getClientLogger } from '@/logging'
import {
  WorkerCrashedError,
  WorkerFileNotFoundError,
  WorkerShutdownError,
  WorkerStartupError
} from '@/utils/errors-client'
import {
  EndpointConnectFailedError,
  type EndpointCrypto,
  type ProcessExit,
  type QvacConfig,
  type RuntimeContext
} from '@qvac/inference/surface'
import { bundledSdkMismatch, bundledTarget, installedSdkVersion } from './bundle-stamp'
import { getPearRuntime, type PearRuntime } from './pear-runtime'
import { start as startUnbundled } from './unbundled-harness'
import {
  DEFAULT_WORKER_START_TIMEOUT_MS,
  endedOnFault,
  rejectOnAbort,
  startDeadline,
  stderrTail,
  WORKER_SHUTDOWN_GRACE_MS,
  workerCrashed,
  workerStartupFailed,
  type WorkerProcess
} from './worker-failure'
import type { BrowserFiles } from '@/client/rpc/browser-files'

interface Harness {
  start(...args: unknown[]): Promise<{ ipc: WorkerIPC }>
  connect?(
    handle: unknown,
    options: { timeout: number; grace: number }
  ): Promise<{ ipc: WorkerIPC }>
}

/**
 * The bare-stow harness in a folder written by `bundleSdk` for `bare-sidecar`
 * or `pear-runtime`, or a worker entry run unbundled.
 */
type WorkerSource = { harness: string } | { harness: string; pear: PearRuntime } | { entry: string }

type WorkerTarget = 'bare-sidecar' | 'pear-runtime'

const logger = getClientLogger()

const STOWED_HARNESS = 'index.js'
const STOWED_BUNDLE = 'index.bundle'

let rpcInstance: RPC | null = null
// Connections a close retired, so a call that took one before cannot send on it.
const retiredConnections = new WeakSet<RPC>()
let rpcPromise: Promise<RPC> | null = null
let worker: WorkerIPC | null = null
let closePromise: Promise<void> | null = null
// Bumped by close(); a start that finishes under an older generation stops its
// own worker, so a caller waiting on that start never receives a closed client.
let generation = 0
// Aborted when the worker dies (crash) or close() runs (planned).
let workerLifeController: AbortController | null = null
// Set while a worker is launching and not yet ready; close() aborts it.
let launchController: AbortController | null = null
const workerErrors = new WeakMap<WorkerIPC, unknown>()
const workerExitCodes = new WeakMap<WorkerIPC, number>()
const workerPids = new WeakMap<WorkerIPC, number>()
/** The last worker that was lost, so the next one can find its record and report the cause. */
let lastExit: ProcessExit | undefined

function findProjectRootSync(): string | undefined {
  let dir = process.cwd()
  const root = path.parse(dir).root

  while (dir !== root) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    dir = path.dirname(dir)
  }

  return undefined
}

/**
 * The harness in `dir` when it holds a bundle for `target`. A bundle for
 * another target is skipped with a warning; one that does not record its
 * target is used.
 */
function stowedHarness(dir: string, target: WorkerTarget): string | undefined {
  const harness = path.join(dir, STOWED_HARNESS)
  if (!fs.existsSync(harness) || !fs.existsSync(path.join(dir, STOWED_BUNDLE))) return undefined

  const bundledFor = bundledTarget(dir)
  if (bundledFor !== undefined && bundledFor !== target) {
    logger.warn(
      `⚠️ The worker in ${dir} was bundled for ${bundledFor}; this app runs ${target}. ` +
        `Run \`qvac sdk bundle --target ${target}\` from @qvac/cli, or \`qvac-sdk bundle --target ${target}\`, to use a bundled worker.`
    )
    return undefined
  }

  const installed = installedSdkVersion()
  const mismatch = installed === undefined ? null : bundledSdkMismatch(dir, installed)
  if (mismatch) logger.warn(`⚠️ ${mismatch}`)
  return harness
}

function packagedWorkerDirs(): string[] {
  const { resourcesPath } = process as { resourcesPath?: string }
  if (typeof resourcesPath !== 'string') return []

  return [
    path.join(resourcesPath, 'app.asar.unpacked', 'qvac', 'worker'),
    path.join(resourcesPath, 'app', 'qvac', 'worker'),
    path.join(resourcesPath, 'qvac', 'worker')
  ]
}

/**
 * An asset reference keeps the file visible to bundlers of the host app:
 * `import.meta.asset(<literal>)` on Bare, `new URL(<literal>, import.meta.url)`
 * elsewhere. This module compiles to `dist/src/client/rpc/`.
 */
function sdkWorkerEntry(): string {
  type ImportMetaAsset = { asset?: (spec: string) => string }
  const asset = (import.meta as ImportMetaAsset).asset
  return fileURLToPath(
    asset ? asset('../../worker/index.js') : new URL('../../worker/index.js', import.meta.url)
  )
}

/** An entry that imports `worker-lifecycle` was generated by an older `@qvac/sdk`, which this one cannot run. */
function assertCurrentEntry(entry: string): string {
  if (!fs.readFileSync(entry, 'utf8').includes('/worker-lifecycle')) return entry
  throw new WorkerStartupError(
    `${entry} was generated by an older @qvac/sdk. Run \`qvac sdk bundle\` from @qvac/cli, or \`qvac-sdk bundle\`, again.`,
    { exitCode: null, exitSignal: null, timedOut: false }
  )
}

/**
 * With a Pear runtime registered, the `pear-runtime` bundle from
 * QVAC_WORKER_PATH, the packaged app, or `qvac/worker/` in the project root.
 */
function resolvePearWorkerSource(pear: PearRuntime): WorkerSource {
  const envPath = process.env['QVAC_WORKER_PATH']
  const projectRoot = findProjectRootSync()
  const projectWorkerDir = path.join(projectRoot ?? process.cwd(), 'qvac', 'worker')
  if (envPath && fs.existsSync(envPath) && fs.statSync(envPath).isFile()) {
    logger.warn(
      `⚠️ QVAC_WORKER_PATH is a file, but a Pear app runs a bundled worker folder. Ignoring ${envPath}.`
    )
  }
  const dirs = [
    ...(envPath ? [path.resolve(envPath)] : []),
    ...packagedWorkerDirs(),
    projectWorkerDir
  ]

  for (const dir of dirs) {
    const harness = stowedHarness(dir, 'pear-runtime')
    if (harness) {
      logger.info(`🔧 Using Pear worker: ${harness}`)
      return { harness, pear }
    }
  }
  throw new WorkerFileNotFoundError(path.join(projectWorkerDir, STOWED_HARNESS))
}

/**
 * The worker to start, in order:
 * 1. QVAC_WORKER_PATH: a bundled worker folder, or a worker entry file
 * 2. The packaged Electron app's bundled worker
 * 3. `qvac/worker/` in the project root, written by `bundleSdk`
 * 4. `qvac/worker.entry.mjs` in the project root, run unbundled
 * 5. The SDK's default worker, run unbundled
 */
function resolveWorkerSource(): WorkerSource {
  const pear = getPearRuntime()
  if (pear) return resolvePearWorkerSource(pear)

  const envPath = process.env['QVAC_WORKER_PATH']
  if (envPath) {
    const resolved = path.resolve(envPath)
    const harness = stowedHarness(resolved, 'bare-sidecar')
    if (harness) {
      logger.info(`🔧 Using bundled worker from QVAC_WORKER_PATH: ${resolved}`)
      return { harness }
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      logger.info(`🔧 Using worker entry from QVAC_WORKER_PATH: ${resolved}`)
      return { entry: assertCurrentEntry(resolved) }
    }
    logger.warn(`⚠️ QVAC_WORKER_PATH was set but no worker was found at ${resolved}. Falling back.`)
  }

  for (const dir of packagedWorkerDirs()) {
    const harness = stowedHarness(dir, 'bare-sidecar')
    if (harness) {
      logger.info(`🔧 Using packaged worker: ${harness}`)
      return { harness }
    }
  }

  const projectRoot = findProjectRootSync()
  if (projectRoot) {
    const harness = stowedHarness(path.join(projectRoot, 'qvac', 'worker'), 'bare-sidecar')
    if (harness) {
      logger.info(`🔧 Using bundled worker: ${harness}`)
      return { harness }
    }
    const entry = path.join(projectRoot, 'qvac', 'worker.entry.mjs')
    if (fs.existsSync(entry)) {
      logger.info(`🔧 Using worker entry: ${entry}`)
      return { entry: assertCurrentEntry(entry) }
    }
  }

  const entry = sdkWorkerEntry()
  logger.debug(`🔧 Using default SDK worker: ${entry}`)
  return { entry }
}

async function importHarness(file: string): Promise<Harness> {
  const loaded = (await import(pathToFileURL(file).href)) as Partial<Harness> & {
    default?: Harness
  }
  return typeof loaded.start === 'function' ? (loaded as Harness) : loaded.default!
}

/**
 * The config file, read before the worker starts because it sets the startup
 * timeout. A config that fails to load is reported by `initializeConfig`,
 * which reads it again.
 */
async function readConfigBeforeStart(): Promise<{ config: QvacConfig | undefined } | null> {
  try {
    return { config: await resolveConfig() }
  } catch (error) {
    logger.debug('Reading the config for the worker startup timeout failed; using the default', {
      error
    })
    return null
  }
}

/**
 * Spawns the bare-sidecar bundle next to `harnessFile` with stderr piped, and
 * hands the process to the harness's `connect`. Without the bare-sidecar the
 * harness imports, the harness starts it with stderr inherited.
 */
async function startBundled(
  harnessFile: string,
  harness: Harness,
  options: { timeout: number; grace: number },
  onStderr: (chunk: unknown) => void,
  onSpawn: (sidecar: WorkerProcess) => void
): Promise<{ ipc: WorkerIPC }> {
  const sidecarDir = findInAncestorNodeModules(path.dirname(harnessFile), 'bare-sidecar')
  if (sidecarDir === null || harness.connect === undefined) return harness.start(options)
  const { default: Sidecar } = (await import(
    pathToFileURL(path.join(sidecarDir, 'index.js')).href
  )) as { default: typeof import('bare-sidecar') }
  const bundle = path.join(path.dirname(harnessFile), STOWED_BUNDLE)
  const sidecar = new Sidecar(bundle, { stdio: ['inherit', 'inherit', 'pipe'] })
  sidecar.stderr?.on('data', onStderr)
  onSpawn(sidecar)
  return harness.connect(sidecar, options)
}

/** `pear` with each process it runs passed to `onSpawn`. */
function pearReporting(pear: PearRuntime, onSpawn: (child: WorkerProcess) => void): PearRuntime {
  return {
    run(...args) {
      const child = pear.run(...args)
      onSpawn(child as WorkerProcess)
      return child
    }
  }
}

/** Kills each spawned worker process once `signal` aborts. */
function killOnAbort(signal: AbortSignal): (child: WorkerProcess) => void {
  return (child) => {
    const kill = () => child.kill('SIGKILL')
    if (signal.aborted) kill()
    else signal.addEventListener('abort', kill, { once: true })
  }
}

async function launchWorker(
  source: WorkerSource,
  timeout: number,
  onStderr: (chunk: unknown) => void,
  onSpawn: (child: WorkerProcess) => void
): Promise<WorkerIPC> {
  const options = { timeout, grace: WORKER_SHUTDOWN_GRACE_MS }
  if ('entry' in source) {
    return (await startUnbundled(source.entry, { ...options, onStderr, onSpawn })).ipc
  }
  const harness = await importHarness(source.harness)
  if ('pear' in source) {
    return (await harness.start(pearReporting(source.pear, onSpawn), options)).ipc
  }
  return (await startBundled(source.harness, harness, options, onStderr, onSpawn)).ipc
}

/** Starts the worker; aborting `signal` before it is ready kills the worker process. */
async function startWorker(
  source: WorkerSource,
  timeout: number,
  signal: AbortSignal
): Promise<WorkerIPC> {
  const stderr = stderrTail((text) => logger.debug(`[worker] ${text}`))
  let ipc: WorkerIPC
  try {
    ipc = await launchWorker(source, timeout, stderr.write, killOnAbort(signal))
  } catch (error) {
    throw workerStartupFailed(error, stderr.read())
  }
  ipc.on('error', (error: unknown) => workerErrors.set(ipc, error))
  return ipc
}

function lossOf(ipc: WorkerIPC | null): WorkerCrashedError {
  if (!ipc) return workerCrashed(undefined)
  return workerCrashed(workerErrors.get(ipc) ?? { exitCode: workerExitCodes.get(ipc) })
}

function watchWorker(ipc: WorkerIPC, controller: AbortController) {
  ipc.on('exit', (code: number) => workerExitCodes.set(ipc, code))
  ipc.on('close', () => {
    const error = lossOf(ipc)
    const pid = workerPids.get(ipc)
    if (pid !== undefined) {
      lastExit = { pid, reason: endedOnFault(error) ? 'crashed' : 'unknown', at: Date.now() }
    }
    if (controller.signal.aborted) return
    logger.info(`🪦 Bare worker ${workerExitCodes.has(ipc) ? 'exited' : 'closed'} unexpectedly`)
    if (workerLifeController === controller) resetModuleState()
    controller.abort(error)
  })
}

/** Stops `ipc` in the background; a start that follows waits for it. */
function stopInBackground(ipc: WorkerIPC) {
  const stopping: Promise<void> = ipc
    .terminate()
    .then(
      () => {},
      () => {}
    )
    .finally(() => {
      if (closePromise === stopping) closePromise = null
    })
  closePromise = stopping
}

function resetModuleState() {
  rpcInstance = null
  rpcPromise = null
  worker = null
  workerLifeController = null
}

async function ensureRPC(): Promise<RPC> {
  if (rpcInstance) return rpcInstance
  if (rpcPromise) return rpcPromise
  if (closePromise) {
    await closePromise
    return ensureRPC()
  }

  const startGeneration = generation
  const attempt = (async () => {
    const preloaded = await readConfigBeforeStart()
    if (startGeneration !== generation) throw new WorkerShutdownError()
    const timeout = preloaded?.config?.rpcInitTimeoutMs ?? DEFAULT_WORKER_START_TIMEOUT_MS
    const launchedAt = Date.now()
    const launch = new AbortController()
    launchController = launch
    let started: WorkerIPC
    try {
      started = await startWorker(resolveWorkerSource(), timeout, launch.signal)
    } catch (error) {
      if (startGeneration !== generation) throw new WorkerShutdownError(error)
      throw error
    } finally {
      if (launchController === launch) launchController = null
    }
    if (startGeneration !== generation) {
      await started.terminate()
      throw new WorkerShutdownError()
    }
    const controller = new AbortController()
    worker = started
    workerLifeController = controller
    watchWorker(started, controller)

    const rpc = new RPC(started, () => {})

    const runtimeContext: RuntimeContext = {
      runtime: 'node',
      platform: process.platform as 'darwin' | 'linux' | 'win32'
    }
    // Snap's HOME can be revision-scoped; SNAP_USER_COMMON is stable.
    const homeDir = process.env['SNAP_USER_COMMON'] ?? os.homedir()

    const deadline = startDeadline(timeout - (Date.now() - launchedAt))
    try {
      const pid = await Promise.race([
        initializeConfig(
          rpc,
          preloaded ? async () => preloaded.config : resolveConfig,
          runtimeContext,
          homeDir,
          lastExit && [lastExit]
        ),
        rejectOnAbort(controller.signal),
        deadline.expired
      ])
      if (pid !== undefined) workerPids.set(started, pid)
    } finally {
      deadline.clear()
    }
    if (startGeneration !== generation) throw new WorkerShutdownError()
    if (controller.signal.aborted) throw controller.signal.reason

    rpcInstance = rpc
    return rpc
  })()
  rpcPromise = attempt

  try {
    return await attempt
  } catch (error) {
    if (startGeneration === generation) {
      const failed = worker
      const failedController = workerLifeController
      resetModuleState()
      failedController?.abort(error)
      if (failed) stopInBackground(failed)
    }
    throw error
  }
}

export function getWorkerLifeSignal(): AbortSignal | null {
  return workerLifeController?.signal ?? null
}

// Called by the RPC layer when it sees the channel close under an in-flight
// call before the worker's `close` event arrives. Tears down now, so the next
// call starts a new worker. A no-op once the life signal has aborted.
export function notifyChannelClosed(): void {
  const controller = workerLifeController
  if (!controller || controller.signal.aborted) return

  const closed = worker
  resetModuleState()
  controller.abort(lossOf(closed))
  if (closed) stopInBackground(closed)
}

export async function getRPC() {
  return ensureRPC()
}

export async function createDuplexSession(payload: string, commandId: number) {
  const rpc = await ensureRPC()
  const req = rpc.request(commandId)
  const requestStream = req.createRequestStream()
  const responseStream = req.createResponseStream({ encoding: 'utf-8' })
  // bare-rpc cancels the request when the response stream closes first, which
  // destroys this stream with CANCELLED. Consumers read errors from the
  // response stream, so pass the error there instead of throwing it uncaught.
  requestStream.on('error', (error: unknown) => responseStream.destroy(error as Error))
  requestStream.write(payload, 'utf-8')

  // Destroy on worker death so consumers' for-await throws instead of hangs.
  const lifeSignal = workerLifeController?.signal
  if (lifeSignal && !lifeSignal.aborted) {
    const onAbort = () => {
      const err =
        lifeSignal.reason instanceof Error ? lifeSignal.reason : new WorkerCrashedError(null, null)
      requestStream.destroy(err)
      responseStream.destroy(err)
    }
    lifeSignal.addEventListener('abort', onAbort, { once: true })
    responseStream.once('close', () => lifeSignal.removeEventListener('abort', onAbort))
  }

  return { requestStream, responseStream }
}

export function mountBrowserFile(_file: File): never {
  throw new Error('mountBrowserFile is only available in a browser.')
}

export function mountBrowserFiles(_files: BrowserFiles): never {
  throw new Error('mountBrowserFiles is only available in a browser.')
}

export async function close() {
  if (closePromise) {
    await closePromise
    return
  }

  generation++
  if (rpcInstance) retiredConnections.add(rpcInstance)
  closePromise = (async () => {
    const closing = worker
    if (!closing) {
      const pending = rpcPromise
      rpcPromise = null
      launchController?.abort()
      launchController = null
      await pending?.catch(() => {})
      return
    }

    logger.info('🧹 Closing RPC client')

    // Abort before terminating: the close handler sees planned intent, and any
    // in-flight caller rejects with WorkerShutdownError.
    workerLifeController?.abort(new WorkerShutdownError())
    resetModuleState()
    await closing.terminate()
  })()

  try {
    await closePromise
  } finally {
    closePromise = null
  }
}

/** Browser only: forget mounted files when close() finds no worker running. */
export function releaseBrowserMounts(): void {}

/** Whether a close retired this connection: a call holding it must not send on it. */
export function isConnectionRetired(rpc: RPC): boolean {
  return retiredConnections.has(rpc)
}

/** HMAC-SHA256 and random bytes for the handshake of `connectSession()`. */
export const endpointCrypto: EndpointCrypto = {
  hmac: (key, data) => crypto.createHmac('sha256', key).update(data).digest(),
  randomBytes: (size) => crypto.randomBytes(size)
}

/**
 * Opens the socket of a runtime that another process owns: a Unix domain
 * socket path, or a named pipe path on Windows.
 *
 * @throws {EndpointConnectFailedError} With reason `unreachable` when nothing
 *   accepts connections at the address.
 */
export function openEndpointSocket(address: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(address)
    const onError = (cause: Error) => {
      reject(
        new EndpointConnectFailedError(
          'unreachable',
          `nothing accepts connections at ${address}`,
          cause
        )
      )
    }
    socket.once('error', onError)
    socket.once('connect', () => {
      socket.off('error', onError)
      resolve(socket)
    })
  })
}
