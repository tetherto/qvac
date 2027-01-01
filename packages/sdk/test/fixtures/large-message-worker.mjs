// The SDK worker with one plugin: `echo` sends its input back, and
// `transcribeStream` answers with the number of bytes the session was given.

import { z } from 'zod'
import { startWorker } from '../../dist/src/worker/start.js'

const anything = z.looseObject({})

const largeMessagePlugin = {
  modelType: 'large-message-test',
  displayName: 'Large messages',
  addonPackage: '@qvac/large-message-test',
  loadConfigSchema: anything,
  skipPrimaryModelPathValidation: true,
  createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
  handlers: {
    echo: {
      requestSchema: anything,
      responseSchema: anything,
      streaming: false,
      handler: async (params) => params
    },
    transcribeStream: {
      requestSchema: anything,
      responseSchema: anything,
      streaming: true,
      duplex: true,
      handler: async function* (_request, input) {
        let bytes = 0
        for await (const chunk of input) bytes += chunk.length
        yield { type: 'transcribeStream', text: String(bytes) }
        yield { type: 'transcribeStream', done: true }
      }
    }
  }
}

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [largeMessagePlugin] })
}
