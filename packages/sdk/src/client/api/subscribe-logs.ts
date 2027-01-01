import { getClientLogger, SDK_ALL_LOG_ID } from '@/logging'
import { recoversAfter } from '@/client/recovery'
import { SDK_CLIENT_ERROR_CODES } from '@/schemas/sdk-errors-client'
import { loggingStream } from './logging-stream'
import type { LoggingStreamResponse, RPCOptions } from '@qvac/inference/surface'

const logger = getClientLogger()

export type ServerLogHandler = (log: LoggingStreamResponse) => void

/**
 * Subscribes to every server-side log through a single stream: SDK server logs,
 * per-model addon logs (llamacpp, whispercpp, …) for all loaded models — without
 * having to open a {@link loggingStream} per id.
 *
 * Each delivered log keeps its origin in `log.id`: `SDK_LOG_ID` for SDK server
 * logs or the model id for model logs. Use it to tell the sources apart.
 *
 * Internally this opens a {@link loggingStream} on the reserved `SDK_ALL_LOG_ID`
 * stream that the worker fans every log into. After a crash the subscription
 * continues on the worker that replaces the lost one.
 *
 * @param handler - called once per log line.
 * @returns a function that stops the subscription.
 *
 * @example
 * ```typescript
 * const unsubscribe = subscribeServerLogs((log) => {
 *   console.log(`[${log.level}] ${log.id} ${log.namespace}: ${log.message}`);
 * });
 * // later
 * unsubscribe();
 * ```
 */
export function subscribeServerLogs(handler: ServerLogHandler, options?: RPCOptions) {
  const controller = new AbortController()
  const streamOptions = { ...options, signal: controller.signal }

  async function deliver(): Promise<void> {
    try {
      for await (const log of loggingStream({ id: SDK_ALL_LOG_ID }, streamOptions)) {
        handler(log)
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code === SDK_CLIENT_ERROR_CODES.WORKER_CRASHED && recoversAfter(error)) return deliver()
      logger.error('Server log stream error:', error)
    }
  }
  void deliver()

  return () => {
    controller.abort()
  }
}
