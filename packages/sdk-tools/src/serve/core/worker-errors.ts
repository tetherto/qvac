import { SDK_CLIENT_ERROR_CODES, SDK_SERVER_ERROR_CODES } from '@qvac/sdk'

export class WorkerBackoffError extends Error {
  readonly retryAfterMs: number

  constructor(retryAfterMs: number) {
    super(`The worker is restarting; model loads resume in ${Math.ceil(retryAfterMs / 1000)}s`)
    this.name = 'WorkerBackoffError'
    this.retryAfterMs = retryAfterMs
  }
}

export class LoadSkippedError extends Error {
  constructor(alias: string) {
    super(`Load of "${alias}" skipped`)
    this.name = 'LoadSkippedError'
  }
}

export class WorkerLostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkerLostError'
  }
}

const LOSS_CODES = new Set<number>([
  SDK_CLIENT_ERROR_CODES.WORKER_CRASHED,
  SDK_CLIENT_ERROR_CODES.WORKER_STARTUP_FAILED,
  SDK_CLIENT_ERROR_CODES.MODEL_HANDLE_INVALIDATED
])

function someInChain(err: unknown, match: (error: object) => boolean): boolean {
  const seen = new Set<unknown>()
  let current: unknown = err
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    if (match(current)) return true
    seen.add(current)
    current = (current as { cause?: unknown }).cause
  }
  return false
}

function codeOf(error: object): unknown {
  return (error as { code?: unknown }).code
}

function isSessionInvalidated(error: object, reason: string): boolean {
  return (
    codeOf(error) === SDK_CLIENT_ERROR_CODES.SESSION_INVALIDATED &&
    (error as { reason?: unknown }).reason === reason
  )
}

// The worker died or never started: the same work can succeed on a new worker.
export function isWorkerLoss(err: unknown): boolean {
  return someInChain(
    err,
    (error) =>
      error instanceof WorkerLostError ||
      LOSS_CODES.has(codeOf(error) as number) ||
      isSessionInvalidated(error, 'crashed')
  )
}

// A worker loss, or a worker that started but rejected its config. Both count
// toward the load backoff.
export function isWorkerFailure(err: unknown): boolean {
  return (
    isWorkerLoss(err) ||
    someInChain(err, (error) => codeOf(error) === SDK_SERVER_ERROR_CODES.SET_CONFIG_FAILED)
  )
}

export function isWorkerStartFailure(err: unknown): boolean {
  return someInChain(
    err,
    (error) => codeOf(error) === SDK_CLIENT_ERROR_CODES.WORKER_STARTUP_FAILED
  )
}

export function isWorkerShutdown(err: unknown): boolean {
  return someInChain(
    err,
    (error) =>
      codeOf(error) === SDK_CLIENT_ERROR_CODES.WORKER_SHUTDOWN ||
      isSessionInvalidated(error, 'shutdown')
  )
}
