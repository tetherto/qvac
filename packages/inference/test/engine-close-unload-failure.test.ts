import test from 'brittle'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import { cleanupForTerminate, close, initialize } from '@/runtime/lifecycle'
import { claimAppForRemoval, getAppDir, getRunDir } from '@/runtime/app-storage'
import { isModelLoaded, registerModel, unregisterModel } from '@/runtime/model-registry'
import { ModelType } from '@/schemas'
import { rpcServers } from '@/rpc/instance'

env['HOME'] = path.join(os.tmpdir(), `qvac-engine-close-test-${os.pid()}`)

test('close keepFailedModels: a model that fails to unload stays loaded, and a later close retries it', async (t) => {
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

    getRunDir()
    try {
      await t.exception(
        close({ keepFailedModels: true }),
        /state not saved/,
        `run ${run}: close reports the failed unload`
      )
      t.ok(isModelLoaded(failing), `run ${run}: the failed model stays loaded`)
      t.is(claimAppForRemoval(getAppDir()), null, `run ${run}: the app's storage stays in use`)
      t.absent(isModelLoaded(healthy), `run ${run}: the other model is unloaded`)
      t.is(healthyUnloads, 1, `run ${run}: the other model unloads once`)

      await close({ keepFailedModels: true })
      t.is(failingUnloads, 2, `run ${run}: the retry unloads the failed model again`)
      t.absent(isModelLoaded(failing), `run ${run}: the retried model is gone`)
      const claim = claimAppForRemoval(getAppDir())
      t.ok(claim, `run ${run}: the app's storage is released once nothing is loaded`)
      claim?.()
    } finally {
      for (const modelId of [failing, healthy]) {
        try {
          unregisterModel(modelId)
        } catch {}
      }
      // Leaves the engine closed for later suites in this process, whatever failed above.
      await close().catch(() => {})
    }
  }
})

test('cleanupForTerminate: a failed unload still frees the run folder for the next isolate, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    initialize()
    const failing = `terminate-failing-${run}`
    registerModel(failing, {
      model: {
        async unload() {
          throw new Error('state not saved')
        }
      } as never,
      path: '/tmp/failing.gguf',
      config: {} as never,
      modelType: ModelType.llamacppCompletion
    } as never)
    getRunDir()
    try {
      await t.exception(
        cleanupForTerminate(),
        /state not saved/,
        `run ${run}: the failure is reported`
      )
      const claim = claimAppForRemoval(getAppDir())
      t.ok(claim, `run ${run}: the run folder is free`)
      claim?.()
    } finally {
      try {
        unregisterModel(failing)
      } catch {}
      await close().catch(() => {})
    }
  }
})

test('close: without keepFailedModels a failed unload is reported and everything is released, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    initialize()
    const failing = `close-native-failing-${run}`
    registerModel(failing, {
      model: {
        async unload() {
          throw new Error('state not saved')
        }
      } as never,
      path: '/tmp/failing.gguf',
      config: {} as never,
      modelType: ModelType.llamacppCompletion
    } as never)
    getRunDir()
    try {
      await t.exception(close(), /state not saved/, `run ${run}: the failure is reported`)
      t.absent(isModelLoaded(failing), `run ${run}: the model is dropped`)
      const claim = claimAppForRemoval(getAppDir())
      t.ok(claim, `run ${run}: the app's storage is released`)
      claim?.()
    } finally {
      try {
        unregisterModel(failing)
      } catch {}
      await close().catch(() => {})
    }
  }
})

test('close keepFailedModels: a close that succeeds releases storage even if a model registers meanwhile, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    initialize()
    const closing = `close-closing-${run}`
    const late = `close-late-${run}`
    registerModel(closing, {
      model: {
        async unload() {
          // A load that finishes while close runs.
          registerModel(late, {
            model: { async unload() {} } as never,
            path: '/tmp/late.gguf',
            config: {} as never,
            modelType: ModelType.llamacppCompletion
          } as never)
        }
      } as never,
      path: '/tmp/closing.gguf',
      config: {} as never,
      modelType: ModelType.llamacppCompletion
    } as never)
    getRunDir()
    try {
      await close({ keepFailedModels: true })
      const claim = claimAppForRemoval(getAppDir())
      t.ok(claim, `run ${run}: a close that succeeded released the app's storage`)
      claim?.()
    } finally {
      for (const modelId of [closing, late]) {
        try {
          unregisterModel(modelId)
        } catch {}
      }
      await close().catch(() => {})
    }
  }
})

test('a failed unload stops the RPC servers unless the model is kept for a retry, 20x', async (t) => {
  const stop = rpcServers.close.bind(rpcServers)
  let stops = 0
  rpcServers.close = async () => {
    stops++
    await stop()
  }
  t.teardown(() => {
    rpcServers.close = stop
  })
  for (let run = 0; run < 20; run++) {
    for (const end of ['close', 'keep', 'terminate'] as const) {
      initialize()
      const failing = `rpc-${end}-${run}`
      registerModel(failing, {
        model: {
          async unload() {
            throw new Error('state not saved')
          }
        } as never,
        path: '/tmp/failing.gguf',
        config: {} as never,
        modelType: ModelType.llamacppCompletion
      } as never)
      const before = stops
      try {
        const closing =
          end === 'terminate'
            ? cleanupForTerminate()
            : close(end === 'keep' ? { keepFailedModels: true } : {})
        await t.exception(closing, /state not saved/)
        t.is(stops - before, end === 'keep' ? 0 : 1, `run ${run}, ${end}: RPC servers stopped`)
      } finally {
        try {
          unregisterModel(failing)
        } catch {}
        await close().catch(() => {})
      }
    }
  }
})
