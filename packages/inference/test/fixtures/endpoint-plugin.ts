// The plugin of the session endpoint tests. It needs no native addon. Its
// handlers sit under capability contracts, so a session grant can name them: a
// stream that waits until it is cancelled, and a duplex handler that echoes its
// input.
import { z } from 'zod'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import type { PluginHandlerContext, QvacPlugin } from '@/schemas/plugin'

export const ENDPOINT_MODEL_TYPE = 'endpoint-test'
export const ENDPOINT_MODEL_ID = 'endpoint-test-model'
export const WAIT_PERMISSION = 'test.endpoint/wait'
export const DUPLEX_PERMISSION = 'transcription/transcribeStream'

/**
 * `onAbort` is called when the engine aborts a `wait` stream, with the session
 * and request the stream ran as.
 */
export function makeEndpointPlugin(
  onAbort: (sessionId: string | undefined, requestId: string) => void
): QvacPlugin {
  return {
    modelType: ENDPOINT_MODEL_TYPE,
    displayName: 'Endpoint test',
    addonPackage: '@qvac/endpoint-test',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
    provides: [
      CAPABILITY_CONTRACTS.transcription,
      { id: 'test.endpoint', version: 1, operations: ['wait'] }
    ],
    handlers: {
      // Yields one chunk, then waits for the abort.
      wait: {
        requestSchema: z.object({}),
        responseSchema: z.object({ n: z.number() }),
        streaming: true,
        handler: async function* (
          _params: unknown,
          _input: unknown,
          context?: PluginHandlerContext
        ) {
          yield { n: 1 }
          const signal = context!.signal
          if (!signal.aborted) {
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true })
            )
          }
          onAbort(context!.sessionId, context!.requestId)
        }
      },
      // The transcription contract requires this handler. The tests do not call it.
      transcribe: {
        requestSchema: z.looseObject({}),
        responseSchema: z.object({ text: z.string() }),
        streaming: true,
        handler: async function* () {}
      },
      // Echoes each input chunk as a response frame of the wire contract.
      transcribeStream: {
        requestSchema: z.looseObject({}),
        responseSchema: z.looseObject({}),
        streaming: true,
        duplex: true,
        handler: async function* (_params: unknown, input: AsyncIterable<{ toString(): string }>) {
          for await (const chunk of input) {
            yield { type: 'transcribeStream', text: chunk.toString() }
          }
          yield { type: 'transcribeStream', done: true }
        }
      }
    }
  } as unknown as QvacPlugin
}
