// Worker for the session endpoint tests: the SDK worker with one plugin that
// needs no native addon, so the tests start no model and download nothing.
//
// `wait` and `transcribeStream` sit under capability contracts, so a session
// grant can name them. `waitAborts` is under no contract: only the owner and
// unrestricted sessions can call it.

import { z } from 'zod'
import { startWorker } from '../../dist/src/worker/start.js'

// One "<sessionId> <requestId>" entry per `wait` stream the engine aborted.
const waitAborts = []

const plugin = {
  modelType: 'endpoint-test',
  displayName: 'Endpoint test',
  addonPackage: '@qvac/endpoint-test',
  loadConfigSchema: z.looseObject({}),
  skipPrimaryModelPathValidation: true,
  createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
  provides: [
    { id: 'transcription', version: 1 },
    { id: 'test.endpoint', version: 1, operations: ['wait'] }
  ],
  handlers: {
    ping: {
      requestSchema: z.object({}),
      responseSchema: z.object({ ok: z.boolean() }),
      streaming: false,
      handler: async () => ({ ok: true })
    },
    // Yields one chunk, then waits for the abort.
    wait: {
      requestSchema: z.object({}),
      responseSchema: z.object({ n: z.number() }),
      streaming: true,
      handler: async function* (_params, _input, context) {
        yield { n: 1 }
        if (!context.signal.aborted) {
          await new Promise((resolve) =>
            context.signal.addEventListener('abort', () => resolve(), { once: true })
          )
        }
        waitAborts.push(`${context.sessionId ?? 'owner'} ${context.requestId}`)
      }
    },
    waitAborts: {
      requestSchema: z.object({}),
      responseSchema: z.object({ aborted: z.array(z.string()) }),
      streaming: false,
      handler: async () => ({ aborted: [...waitAborts] })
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
      handler: async function* (_params, input) {
        for await (const chunk of input) yield { type: 'transcribeStream', text: chunk.toString() }
        yield { type: 'transcribeStream', done: true }
      }
    }
  }
}

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [plugin] })
}
