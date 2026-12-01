import test from 'brittle'
import { z } from 'zod'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import { close } from '@/dispatch'
import { completion } from '@/api/completion-stream'
import { registerPlugin, clearPlugins } from '@/plugins'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType } from '@/schemas'
import type { CompletionStreamRequest } from '@/schemas/index'

// Keep the storage lock out of the real home.
env['HOME'] = path.join(os.tmpdir(), `qvac-inference-test-${os.pid()}`)

test('completion: forwards kvCache and seedFrom to the completionStream handler', async function (t) {
  clearPlugins()
  const received: CompletionStreamRequest[] = []
  registerPlugin({
    modelType: ModelType.llamacppCompletion,
    displayName: 'Capturing completion',
    addonPackage: '@qvac/test-addon',
    loadConfigSchema: z.object({}),
    createModel() {
      return { model: { load: async function () {} } }
    },
    handlers: {
      completionStream: {
        requestSchema: z.any() as z.ZodType,
        responseSchema: z.any() as z.ZodType,
        streaming: true,
        handler: async function* (request: unknown) {
          received.push(request as CompletionStreamRequest)
          yield {
            type: 'completionStream',
            done: true,
            events: [{ type: 'completionDone', seq: 0, stopReason: 'eos' }]
          }
        }
      }
    }
  })
  registerModel('capture-model', {
    model: {} as unknown as AnyModel,
    path: '/tmp/model.bin',
    config: {},
    modelType: ModelType.llamacppCompletion
  })
  try {
    const run = completion({
      modelId: 'capture-model',
      history: [{ role: 'user', content: 'Hi' }],
      kvCache: 'chat-1',
      seedFrom: 'base',
      stream: true
    })
    await run.final

    t.is(received.length, 1, 'one request reached the handler')
    t.is(received[0]!.kvCache, 'chat-1')
    t.is(received[0]!.seedFrom, 'base', 'seedFrom reaches the handler')
  } finally {
    unregisterModel('capture-model')
    await close()
    clearPlugins()
  }
})
