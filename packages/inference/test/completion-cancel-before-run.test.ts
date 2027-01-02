import test from 'brittle'
import AbortController from 'bare-abort-controller'
import { completion } from '@/plugins/builtin/llamacpp-completion/ops/completion-stream'
import { batchCompletion } from '@/plugins/builtin/llamacpp-completion/ops/batch-completion-stream'
import { createDisposableScope } from '@/runtime/disposable-scope'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { ModelType } from '@/schemas'

// The browser reads each media file before the model runs, and a cancel can
// land during that read. The request must stop there, not start the model.

function registerCountingModel(modelId: string) {
  const state = { runs: 0 }
  registerModel(modelId, {
    model: {
      run() {
        state.runs++
        throw new Error('the model must not run')
      }
    } as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config: {},
    modelType: ModelType.llamacppCompletion
  })
  return state
}

async function drain(generator: AsyncGenerator<unknown, unknown, unknown>) {
  for (;;) if ((await generator.next()).done) return
}

test('completion: a request cancelled before the model runs never runs it, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    const modelId = `cancel-before-run-${run}`
    const state = registerCountingModel(modelId)
    const controller = new AbortController()
    const scope = createDisposableScope()
    try {
      const generator = completion(
        { modelId, history: [{ role: 'user', content: 'Hello' }] } as never,
        { signal: controller.signal, scope, sessionId: OWNER_SESSION_ID }
      )
      controller.abort(undefined)
      await t.exception(drain(generator), /cancelled before the model ran/)
      t.is(state.runs, 0, `run ${run}: the model did not run`)
    } finally {
      await scope[Symbol.asyncDispose]()
      unregisterModel(modelId)
    }
  }
})

test('batchCompletion: a request cancelled before the model runs never runs it, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    const modelId = `batch-cancel-before-run-${run}`
    const state = registerCountingModel(modelId)
    const controller = new AbortController()
    const scope = createDisposableScope()
    try {
      const generator = batchCompletion(
        {
          modelId,
          prompts: [{ id: 'a', history: [{ role: 'user', content: 'Hello' }] }]
        } as never,
        { signal: controller.signal, scope }
      )
      controller.abort(undefined)
      await t.exception(drain(generator), /cancelled before the model ran/)
      t.is(state.runs, 0, `run ${run}: the model did not run`)
    } finally {
      await scope[Symbol.asyncDispose]()
      unregisterModel(modelId)
    }
  }
})
