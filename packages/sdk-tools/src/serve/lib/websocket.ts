import { RequestRejectedByPolicyError } from '@qvac/sdk'
import type { z } from 'zod'
import type { Logger } from '@/logger'
import { isLifecycleBlockedError } from '@/serve/core/lifecycle'
import { sdkErrorAsHttp } from '@/serve/core/plugins/error-handler'
import { HttpError, errorType } from '@/serve/lib/http-error'

/** The part of a `ws` socket the routes use, so tests can pass a fake. */
export interface WsSocket {
  readonly readyState: number
  /** Bytes sent but not yet written to the network. */
  readonly bufferedAmount: number
  send(data: string | Buffer, options?: { binary?: boolean }): void
  close(code?: number, reason?: string): void
  on(
    event: 'message',
    listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void
  ): unknown
  on(event: 'close', listener: (code: number) => void): unknown
}

const OPEN = 1

export const WS_CLOSE = {
  normal: 1000,
  unsupportedData: 1003,
  policyViolation: 1008,
  messageTooBig: 1009,
  internalError: 1011,
  tryAgainLater: 1013
} as const

export interface WsErrorEvent {
  type: 'error'
  error: { message: string; type: string; code: string }
}

/**
 * `@fastify/websocket` error handler. For a message over `maxPayload`, `ws`
 * has already started a `1009` close; terminating here would turn it into a
 * bare `1006`, so the handshake is left to finish.
 */
export function onSocketError(
  error: Error,
  socket: { terminate(): void },
  request: { log: { warn(msg: string): void; error(err: unknown): void } }
): void {
  if ((error as { code?: unknown }).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
    request.log.warn(`websocket message refused: ${error.message}`)
    return
  }
  request.log.error(error)
  socket.terminate()
}

export function isOpen(socket: WsSocket): boolean {
  return socket.readyState === OPEN
}

export function sendEvent(socket: WsSocket, data: object): void {
  if (isOpen(socket)) socket.send(JSON.stringify(data))
}

export interface OutputLimits {
  /** Unwritten bytes above which the sender waits. */
  highWaterBytes: number
  /** How long the backlog may stay above the mark before the send fails. */
  stallTimeoutMs: number
  pollMs?: number
}

/**
 * Sends a binary frame, then waits while more than `highWaterBytes` are
 * unwritten, so a client that stops reading stops the producer too. Rejects
 * with `output_timeout` when the backlog stays above the mark for `stallTimeoutMs`.
 */
export async function sendBinary(
  socket: WsSocket,
  chunk: Buffer,
  limits: OutputLimits
): Promise<void> {
  if (!isOpen(socket)) return
  socket.send(chunk, { binary: true })
  if (socket.bufferedAmount <= limits.highWaterBytes) return
  const deadline = performance.now() + limits.stallTimeoutMs
  while (isOpen(socket) && socket.bufferedAmount > limits.highWaterBytes) {
    if (performance.now() >= deadline) {
      throw new HttpError(
        408,
        'output_timeout',
        `More than ${limits.highWaterBytes} bytes of output stayed unread for ${limits.stallTimeoutMs / 1000}s.`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, limits.pollMs ?? 20))
  }
}

export function messageBytes(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

/** Parses a text frame against a control-frame schema; `null` when it does not match. */
export function parseControlFrame<T extends z.ZodTypeAny>(
  schema: T,
  data: Buffer | ArrayBuffer | Buffer[]
): z.infer<T> | null {
  let json: unknown
  try {
    json = JSON.parse(messageBytes(data).toString('utf8'))
  } catch {
    return null
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? (parsed.data as z.infer<T>) : null
}

/**
 * The same `{ error: { message, type, code } }` the HTTP routes answer, plus
 * the close code that goes with it. Unknown failures are logged and reported
 * as `internal_error` without their message.
 */
export function wsErrorFor(
  thrown: unknown,
  logger: Logger,
  label: string
): { event: WsErrorEvent; closeCode: number } {
  const err = retryableCause(thrown) ?? thrown
  const http = sdkErrorAsHttp(err) ?? (err instanceof HttpError ? err : undefined)
  if (http !== undefined) {
    return {
      event: {
        type: 'error',
        error: { message: http.message, type: errorType(http.status), code: http.code }
      },
      closeCode: closeCodeFor(http.status)
    }
  }
  if (err instanceof RequestRejectedByPolicyError) {
    return {
      event: {
        type: 'error',
        error: {
          message: err.message,
          type: 'rate_limit_error',
          code: 'request_rejected_by_policy'
        }
      },
      closeCode: WS_CLOSE.tryAgainLater
    }
  }
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  logger.error(`${label} failed\n${detail}`)
  return {
    event: {
      type: 'error',
      error: {
        message: 'An internal error occurred.',
        type: 'server_error',
        code: 'internal_error'
      }
    },
    closeCode: WS_CLOSE.internalError
  }
}

/** Sends the error event, then closes the socket with the matching code. */
export function closeWithError(
  socket: WsSocket,
  err: unknown,
  logger: Logger,
  label: string
): void {
  const { event, closeCode } = wsErrorFor(err, logger, label)
  sendEvent(socket, event)
  if (isOpen(socket)) socket.close(closeCode, event.error.code)
}

// An SDK stream session may wrap the worker's typed error as `cause`.
function retryableCause(err: unknown): unknown {
  let e = err instanceof Error ? err.cause : undefined
  for (let depth = 0; e !== undefined && depth < 5; depth++) {
    if (e instanceof RequestRejectedByPolicyError || isLifecycleBlockedError(e)) return e
    e = e instanceof Error ? e.cause : undefined
  }
  return undefined
}

function closeCodeFor(status: number): number {
  if (status === 413) return WS_CLOSE.messageTooBig
  if (status === 503 || status === 429) return WS_CLOSE.tryAgainLater
  if (status >= 500) return WS_CLOSE.internalError
  return WS_CLOSE.policyViolation
}
