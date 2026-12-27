import test from 'brittle'
import { vlaRun } from '@/plugins/builtin/ggml-vla/ops/vla-run'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType } from '@/schemas/index'

test('vlaRun takes empty tokens only for Diffusion Policy', async (t) => {
  for (const architecture of ['smolvla', 'diffusion_policy']) {
    let ran = false
    const model = {
      hparams: { architecture, actionDim: 1, chunkSize: 1 },
      run: () => {
        ran = true
        return Promise.resolve({ await: () => Promise.resolve({ actions: new Float32Array(1) }) })
      }
    }
    registerModel('vla', {
      model: model as unknown as AnyModel,
      path: '',
      config: {},
      modelType: ModelType.ggmlVla
    })
    const request = {
      type: 'vlaRun' as const,
      modelId: 'vla',
      images: [],
      imgWidth: 1,
      imgHeight: 1,
      state: '',
      tokens: '',
      mask: ''
    }
    const result = await vlaRun(request).then(
      () => 'ran',
      (e: Error) => e.message
    )
    unregisterModel('vla')

    const dp = architecture === 'diffusion_policy'
    t.is(ran, dp, architecture)
    if (!dp) t.ok(result.includes('tokens must not be empty'), architecture)
  }
})
