/* global Worker */

import RPC from 'bare-rpc'
import type { ErrorResponse, RuntimeContext } from '@qvac/inference/surface'
import { initializeConfig } from '@/client/init-hooks'
import { getClientLogger } from '@/logging'
import {
  DEFAULT_WORKER_START_TIMEOUT_MS,
  rejectOnAbort,
  startDeadline,
  workerStartupFailed
} from '@/client/rpc/worker-failure'
import { reconstructError } from '@/client/rpc/rpc-error'
import {
  RequestValidationFailedError,
  RPCConnectionFailedError,
  WorkerCrashedError,
  WorkerShutdownError,
  WorkerStartupError
} from '@/utils/errors-client'
import { createWorkerPortStream } from '@/utils/worker-port-stream'
import { sanitizePathComponent } from '@/utils/path-sanitize'
import type { BrowserFiles } from '@/client/rpc/browser-files'
import {
  browserControlResultSchema,
  browserFileMountSchema,
  type BrowserControlMessage,
  type BrowserControlRequest
} from '@/schemas/browser-control'

const logger = getClientLogger()
const runtimeContext: RuntimeContext = { runtime: 'browser' }

let rpcInstance: RPC | null = null
let rpcPromise: Promise<RPC> | null = null
let workerInstance: Worker | null = null
let workerLifeController: AbortController | null = null
let closePromise: Promise<void> | null = null
let generation = 0
let controlId = 0
// Mounted files live in the worker; each new worker, after a crash or close(),
// gets them again under the same paths.
const mountedGroups: Array<Array<{ path: string; file: File }>> = []

async function resolveConfig() {
  return undefined
}

export function getWorkerLifeSignal(): AbortSignal | null {
  return workerLifeController?.signal ?? null
}

function dropWorker(reason: Error): Worker | null {
  const worker = workerInstance
  const controller = workerLifeController
  workerInstance = null
  workerLifeController = null
  rpcInstance = null
  controller?.abort(reason)
  return worker
}

export function notifyChannelClosed(): void {
  if (!workerLifeController || workerLifeController.signal.aborted) return
  dropWorker(new WorkerCrashedError(null, null))?.terminate()
}

function startWorker(): Worker {
  try {
    return new Worker(new URL('../../../worker.browser.mjs', import.meta.url), {
      type: 'module',
      name: 'qvac'
    })
  } catch (error) {
    throw new RPCConnectionFailedError('Failed to start the QVAC browser worker', error)
  }
}

// A worker script that fails to load, or a module it imports, fires a plain
// Event with neither an error nor a message.
function workerFailure(event: ErrorEvent | MessageEvent): WorkerCrashedError {
  if (event.type === 'messageerror') {
    return new WorkerCrashedError(null, null, (event as MessageEvent).data)
  }
  const { error, message } = event as Partial<ErrorEvent>
  const cause =
    error instanceof Error
      ? error
      : new Error(
          message ||
            'The QVAC browser worker script failed to load; check that the bundler serves worker.browser.mjs'
        )
  return new WorkerCrashedError(null, null, cause)
}

// A worker that fails before it is ready did not start; it did not crash mid-request.
function startupFailure(error: unknown): Error {
  if (error instanceof WorkerCrashedError) {
    return workerStartupFailed(error.cause instanceof Error ? error.cause : error)
  }
  if (error instanceof WorkerShutdownError || error instanceof WorkerStartupError) return error
  return workerStartupFailed(error)
}

async function ensureRPC(): Promise<RPC> {
  if (closePromise) {
    await closePromise
    return ensureRPC()
  }
  if (rpcInstance) return rpcInstance
  if (rpcPromise) return rpcPromise

  const startGeneration = generation
  const attempt = (async () => {
    const worker = startWorker()
    const controller = new AbortController()
    workerInstance = worker
    workerLifeController = controller

    const fail = (event: ErrorEvent | MessageEvent) => {
      if (workerInstance !== worker) return
      // Handled here, so the page's own error handler does not report it too.
      event.preventDefault()
      const reason = workerFailure(event)
      logger.error('QVAC browser worker failed', { error: reason })
      dropWorker(reason)?.terminate()
    }
    worker.addEventListener('error', fail)
    worker.addEventListener('messageerror', fail)

    const rpc = new RPC(createWorkerPortStream(worker), () => {})
    const deadline = startDeadline(DEFAULT_WORKER_START_TIMEOUT_MS)
    try {
      await Promise.race([
        (async () => {
          await initializeConfig(rpc, resolveConfig, runtimeContext, '/')
          for (const files of [...mountedGroups]) {
            try {
              await sendControl(worker, controller.signal, { type: 'qvac:mount-files', files })
            } catch (error) {
              if (controller.signal.aborted) throw error
              // A file that can no longer be read is dropped; the worker still starts.
              logger.warn('QVAC browser files could not be mounted again', { error })
              mountedGroups.splice(mountedGroups.indexOf(files), 1)
            }
          }
        })(),
        rejectOnAbort(controller.signal),
        deadline.expired
      ])
    } finally {
      deadline.clear()
    }

    if (startGeneration !== generation) throw new WorkerShutdownError()
    if (workerInstance !== worker) throw new WorkerCrashedError(null, null)
    rpcInstance = rpc
    return rpc
  })().catch((error: unknown) => {
    // Mapped here, so every caller sharing the start gets the same error.
    const failure = startupFailure(error)
    if (startGeneration === generation) dropWorker(failure)?.terminate()
    throw failure
  })
  rpcPromise = attempt

  try {
    return await attempt
  } finally {
    if (rpcPromise === attempt) rpcPromise = null
  }
}

export async function getRPC() {
  return ensureRPC()
}

// The worker refuses a malformed control request with the engine's validation
// error; callers get the SDK's, as for the checks made on the page.
function controlError(error: ErrorResponse): Error {
  if (error.name === 'REQUEST_VALIDATION_FAILED') {
    return new RequestValidationFailedError(error.message.replace(/^Invalid request:\n/, ''), error)
  }
  return reconstructError(error)
}

// Control requests wait for the worker's answer, which it always sends; a
// worker that crashes or is closed rejects them through `signal`. A busy worker,
// such as one loading a large model on the CPU, may take a while to answer.
async function sendControl(
  worker: Worker,
  signal: AbortSignal,
  message: BrowserControlRequest
): Promise<void> {
  const id = ++controlId

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup()
      reject(signal.reason instanceof Error ? signal.reason : new WorkerCrashedError(null, null))
    }
    const onWorkerError = (event: ErrorEvent | MessageEvent) => {
      cleanup()
      reject(workerFailure(event))
    }
    const onMessage = (event: MessageEvent) => {
      const parsed = browserControlResultSchema.safeParse(event.data)
      if (!parsed.success || parsed.data.id !== id) return
      cleanup()
      if (parsed.data.error) reject(controlError(parsed.data.error))
      else resolve()
    }
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onWorkerError)
      worker.removeEventListener('messageerror', onWorkerError)
    }

    worker.addEventListener('message', onMessage)
    worker.addEventListener('error', onWorkerError, { once: true })
    worker.addEventListener('messageerror', onWorkerError, { once: true })
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const numbered: BrowserControlMessage = { ...message, id }
      worker.postMessage(numbered)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

export async function close(): Promise<void> {
  if (closePromise) return closePromise

  const pending = rpcPromise
  const worker = workerInstance
  const controller = workerLifeController

  if (pending) {
    generation++
    rpcPromise = null
    if (workerInstance === worker) {
      workerInstance = null
      workerLifeController = null
      rpcInstance = null
    }
    controller?.abort(new WorkerShutdownError())

    closePromise = (async () => {
      worker?.terminate()
      await pending.catch(() => {})
    })()
  } else if (!worker || !controller) {
    return
  } else {
    closePromise = (async () => {
      await sendControl(worker, controller.signal, { type: 'qvac:close' })
      if (workerInstance === worker) {
        generation++
        workerInstance = null
        workerLifeController = null
        rpcInstance = null
        controller.abort(new WorkerShutdownError())
      }
      worker.terminate()
    })()
  }

  try {
    await closePromise
  } finally {
    closePromise = null
  }
}

export async function createDuplexSession(payload: string, commandId: number) {
  const rpc = await ensureRPC()
  const req = rpc.request(commandId)
  const requestStream = req.createRequestStream()
  const responseStream = req.createResponseStream({ encoding: 'utf-8' })
  requestStream.on('error', (error: unknown) => responseStream.destroy(error as Error))
  requestStream.write(new TextEncoder().encode(payload))
  return { requestStream, responseStream }
}

/** Makes user-selected browser files available together to model-loading requests. */
export async function mountBrowserFiles(files: BrowserFiles): Promise<string[]> {
  const selected = Array.from(files)
  if (selected.length === 0) {
    throw new RequestValidationFailedError('At least one browser file is required.')
  }
  if (!selected.every((file) => browserFileMountSchema.shape.file.safeParse(file).success)) {
    throw new RequestValidationFailedError('Only browser File objects can be mounted.')
  }
  const names = selected.map((file) => {
    let sanitized: string
    try {
      sanitized = sanitizePathComponent(file.name)
    } catch (error) {
      throw new RequestValidationFailedError(
        error instanceof Error ? error.message : 'Invalid browser file name',
        error
      )
    }
    const name = sanitized.slice(sanitized.lastIndexOf('/') + 1)
    if (!name || name === '.') {
      throw new RequestValidationFailedError('The browser file name must not be empty.')
    }
    return name
  })
  if (new Set(names).size !== names.length) {
    throw new RequestValidationFailedError('Browser files mounted together must have unique names.')
  }

  await ensureRPC()
  // A worker that is closing would end with the mount, leaving paths to nothing.
  if (closePromise) throw new WorkerShutdownError()
  const worker = workerInstance
  const controller = workerLifeController
  if (!worker || !controller) throw new WorkerCrashedError(null, null)

  const root = `/.qvac/mounted/${crypto.randomUUID()}`
  const paths = names.map((name) => `${root}/${name}`)
  const group = selected.map((file, index) => ({ path: paths[index]!, file }))
  await sendControl(worker, controller.signal, { type: 'qvac:mount-files', files: group })
  mountedGroups.push(group)
  return paths
}

/** Makes one user-selected browser file available to model-loading requests. */
export async function mountBrowserFile(file: File): Promise<string> {
  return (await mountBrowserFiles([file]))[0]!
}
