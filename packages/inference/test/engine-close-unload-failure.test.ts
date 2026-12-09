import test from 'brittle'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import { close, initialize } from '@/runtime/lifecycle'
import { isModelLoaded, registerModel, unregisterModel } from '@/runtime/model-registry'
import { ModelType } from '@/schemas'

env['HOME'] = path.join(os.tmpdir(), `qvac-engine-close-test-${os.pid()}`)

test('close: a model that fails to unload stays loaded, and a later close retries it', async (t) => {
  for (let run = 0; run < 20; run++) {
    initialize()
    const failing = `close-failing-${run}`
    const healthy = `close-healthy-${run}`
    let failingUnloads = 0
    let healthyUnloads = 0
    registerModel(failing, {
      model: {
        async unload() {
          if (++failingUnloads === 1) throw new Error('state not saved')
        }
      } as never,
      path: '/tmp/failing.gguf',
      config: {} as never,
      modelType: ModelType.llamacppCompletion
    } as never)
    registerModel(healthy, {
      model: {
        async unload() {
          healthyUnloads++
        }
      } as never,
      path: '/tmp/healthy.gguf',
      config: {} as never,
      modelType: ModelType.llamacppCompletion
    } as never)

    try {
      await t.exception(close(), /state not saved/, `run ${run}: close reports the failed unload`)
      t.ok(isModelLoaded(failing), `run ${run}: the failed model stays loaded`)
      t.absent(isModelLoaded(healthy), `run ${run}: the other model is unloaded`)
      t.is(healthyUnloads, 1, `run ${run}: the other model unloads once`)

      await close()
      t.is(failingUnloads, 2, `run ${run}: the retry unloads the failed model again`)
      t.absent(isModelLoaded(failing), `run ${run}: the retried model is gone`)
    } finally {
      for (const modelId of [failing, healthy]) {
        try {
          unregisterModel(modelId)
        } catch {}
      }
    }
  }
})
