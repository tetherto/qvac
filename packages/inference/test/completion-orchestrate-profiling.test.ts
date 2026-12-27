import test from 'brittle'
import { z } from 'zod'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import { close, duplex } from '@/dispatch'
import { registerPlugin, clearPlugins } from '@/plugins'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType, PROFILING_KEY, type Request } from '@/schemas'
import { createProfilingMeta, onRecord, type ProfilingEvent } from '@/profiling'

// Keep the storage lock out of the real home.
env['HOME'] = path.join(os.tmpdir(), `qvac-inference-test-${os.pid()}`)

test('completionOrchestrate: per-call profiling reaches every model turn', async function (t) {
  clearPlugins()
  registerPlugin({
    modelType: ModelType.llamacppCompletion,
    displayName: 'Two-turn completion',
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
          const toolTurn = (request as { history: unknown[] }).history.length === 1
          const events = toolTurn
            ? [
                {
                  type: 'toolCall',
                  seq: 0,
                  call: { id: 'call-1', name: 'get_weather', arguments: { city: 'Lisbon' } }
                },
                { type: 'completionDone', seq: 1, stopReason: 'eos' }
              ]
            : [{ type: 'completionDone', seq: 0, stopReason: 'eos' }]
          yield { type: 'completionStream', done: true, events }
        }
      }
    }
  })
  registerModel('orchestrate-model', {
    model: {} as unknown as AnyModel,
    path: '/tmp/model.bin',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  const turns: ProfilingEvent[] = []
  const unsubscribe = onRecord((event) => {
    if (event.op === 'completionStream') turns.push(event)
  })
  try {
    // Global profiling is off; this call turns it on, as the RPC transport attaches it.
    const request = {
      type: 'completionOrchestrate',
      modelId: 'orchestrate-model',
      history: [{ role: 'user', content: 'Weather in Lisbon?' }],
      stream: true,
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          description: 'Weather for a city',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city']
          }
        }
      ]
    } as unknown as Request
    Object.defineProperty(request, PROFILING_KEY, {
      value: createProfilingMeta('orchestrate-profile', false, false),
      enumerable: false
    })

    const session = await duplex(request)
    let buffered = ''
    for await (const chunk of session.responseStream) {
      buffered += chunk.toString()
      for (const line of buffered.split('\n').slice(0, -1)) {
        const frame = JSON.parse(line) as { toolCallback?: { callId: string }; error?: unknown }
        t.absent(frame.error, 'no error frame')
        if (frame.toolCallback) {
          session.requestStream.write(
            Buffer.from(
              JSON.stringify({ callId: frame.toolCallback.callId, result: 'sunny' }) + '\n'
            )
          )
        }
      }
      buffered = buffered.slice(buffered.lastIndexOf('\n') + 1)
    }

    t.is(turns.length, 2, 'both model turns are recorded')
  } finally {
    unsubscribe()
    unregisterModel('orchestrate-model')
    await close()
    clearPlugins()
  }
})
