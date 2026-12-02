// Worker for the session endpoint tests: the SDK worker with one plugin that
// needs no native addon, so the tests start no model and download nothing.

import { z } from 'zod'
import { startWorker } from '../../dist/src/worker/start.js'

const plugin = {
  modelType: 'endpoint-test',
  displayName: 'Endpoint test',
  addonPackage: '@qvac/endpoint-test',
  loadConfigSchema: z.looseObject({}),
  skipPrimaryModelPathValidation: true,
  createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
  handlers: {
    ping: {
      requestSchema: z.object({}),
      responseSchema: z.object({ ok: z.boolean() }),
      streaming: false,
      handler: async () => ({ ok: true })
    }
  }
}

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [plugin] })
}
