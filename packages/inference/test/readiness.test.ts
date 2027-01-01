import test from 'brittle'
import env from 'bare-env'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { AbortController } from 'bare-abort-controller'
import { z } from 'zod'
import { send, stream, close } from '@/dispatch'
import { clearSessions, openSession } from '@/runtime/session-registry'
import { getReadiness, watchReadiness } from '@/api/readiness'
import { getLoadedModelInfo } from '@/api/get-loaded-model-info'
import { classify } from '@/api/classify'
import { mintSessionToken } from '@/api/mint-session-token'
import { clearPlugins, registerPlugin } from '@/plugins'
import { objectPosePlugin } from '@/plugins/builtin/ggml-object-pose/plugin'
import { registerSessionEndpoint } from '@/runtime/session-endpoint'
import { socketSessionEndpoint } from '@/endpoint/listener'
import { resumeRuntime, suspendRuntime } from '@/runtime/runtime-lifecycle'
import { markModelLoadSettled, markModelLoading } from '@/runtime/readiness'
import { CAPABILITY_CONTRACTS, type Readiness } from '@/schemas'
import {
  DeadlineExceededError,
  ModelOperationNotSupportedError,
  SessionNotOpenError
} from '@/errors'
import { definePlugin, type PluginHandlerDefinition, type QvacPlugin } from '@/schemas/plugin'

env['HOME'] = path.join(os.tmpdir(), `qvac-inference-readiness-test-${os.pid()}`)

// The package entry registers the listener; these tests import the modules directly.
registerSessionEndpoint(socketSessionEndpoint)

const MODEL_TYPE = 'readiness-embedding'
const FAILURE = 'native load failed'

const modelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-readiness-'))

function modelFile(name: string): string {
  const file = path.join(modelDir, name)
  fs.writeFileSync(file, '')
  return file
}

function replyHandler(): PluginHandlerDefinition {
  return {
    requestSchema: z.object({}),
    responseSchema: z.object({ ok: z.boolean() }),
    streaming: false,
    handler: async () => ({ ok: true })
  } as PluginHandlerDefinition
}

interface LoadControl {
  fail: boolean
  hold?: Promise<void>
  unloadHold?: Promise<void>
  unloadFail?: boolean
}

function embeddingPlugin(control: LoadControl): QvacPlugin {
  return definePlugin({
    modelType: MODEL_TYPE,
    displayName: 'Readiness embedding',
    addonPackage: '@acme/readiness-embedding',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel() {
      return {
        model: {
          load: async () => {
            if (control.hold) await control.hold
            if (control.fail) throw new Error(FAILURE)
          },
          unload: async () => {
            if (control.unloadHold) await control.unloadHold
            if (control.unloadFail) throw new Error('native unload failed')
          }
        }
      }
    },
    handlers: { embed: replyHandler(), embedBatch: replyHandler() },
    provides: [CAPABILITY_CONTRACTS.embedding]
  })
}

async function setup(t: { teardown(fn: () => Promise<void>): void }, control: LoadControl) {
  await close()
  clearPlugins()
  registerPlugin(embeddingPlugin(control))
  t.teardown(async () => {
    await close()
    clearPlugins()
  })
}

async function load(name: string): Promise<{ success: boolean; modelId?: string }> {
  const response = await send({
    type: 'loadModel',
    modelSrc: modelFile(name),
    modelType: MODEL_TYPE,
    modelConfig: {},
    modelFitPolicy: 'off'
  } as never)
  if (response.type !== 'loadModel') throw new Error(`unexpected ${response.type}`)
  return response as { success: boolean; modelId?: string }
}

function embedding(readiness: Readiness) {
  return readiness.capabilities.find((c) => c.id === 'embedding')
}

test('readiness: a started runtime reports declared capabilities as registered only', async (t) => {
  await setup(t, { fail: false })
  const readiness = await getReadiness()

  t.ok(readiness.runtime.runtimeId.length > 0)
  t.is(readiness.runtime.state, 'active')
  t.alike(readiness.models, [])
  t.alike(embedding(readiness), {
    id: 'embedding',
    version: CAPABILITY_CONTRACTS.embedding.version,
    state: 'registered',
    modelIds: []
  })
})

test('readiness: is allowed before any plugin registers', async (t) => {
  await close()
  clearPlugins()
  t.teardown(() => close())
  const readiness = await getReadiness()
  t.alike(readiness.capabilities, [])
})

test('readiness: a loaded model makes its capability ready', async (t) => {
  await setup(t, { fail: false })
  const { success, modelId } = await load('ready.bin')
  t.ok(success)

  const readiness = await getReadiness()
  const model = readiness.models.find((m) => m.modelId === modelId)
  t.is(model?.state, 'ready')
  t.is(model?.runtimeId, readiness.runtime.runtimeId)
  t.is(embedding(readiness)?.state, 'ready')
  t.alike(embedding(readiness)?.modelIds, [modelId])
})

test('readiness: a model is loading while its native load runs', async (t) => {
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await setup(t, { fail: false, hold })
  const loading = load('loading.bin')
  await new Promise<void>((resolve) => setTimeout(resolve, 20))

  const during = await getReadiness()
  t.alike(
    during.models.map((m) => m.state),
    ['loading']
  )
  t.is(embedding(during)?.state, 'registered', 'a loading model does not make its capability ready')

  release()
  await loading
  t.alike(
    (await getReadiness()).models.map((m) => m.state),
    ['ready']
  )
})

test('readiness: a failed load reports the model failed with a reason', async (t) => {
  await setup(t, { fail: true })
  const { success } = await load('failing.bin')
  t.absent(success)

  const readiness = await getReadiness()
  t.is(readiness.models.length, 1)
  t.is(readiness.models[0]?.state, 'failed')
  t.is(readiness.models[0]?.reason, 'load-failed')
  const capability = embedding(readiness)
  t.is(capability?.state, 'registered')
  t.is(capability?.reason, 'load-failed', 'the capability carries why it is not ready')
})

test('readiness: a load past its deadline stores the error the caller receives', async (t) => {
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await setup(t, { fail: false, hold })
  let caught: unknown
  try {
    await send({
      type: 'loadModel',
      modelSrc: modelFile('deadline.bin'),
      modelType: MODEL_TYPE,
      modelConfig: {},
      modelFitPolicy: 'off',
      deadline: { loadMs: 30 }
    } as never)
  } catch (error) {
    caught = error
  }
  t.ok(caught instanceof DeadlineExceededError, 'the caller receives DeadlineExceededError')
  release()
  await new Promise<void>((resolve) => setTimeout(resolve, 30))

  const model = (await getReadiness()).models[0]
  t.is(model?.state, 'failed')
  t.is(model?.reason, 'load-cancelled')
  t.is(model?.errorCode, (caught as DeadlineExceededError).code)
})

test('readiness: unloading the model ends its readiness', async (t) => {
  await setup(t, { fail: false })
  const { modelId } = await load('unload.bin')
  await send({ type: 'unloadModel', modelId: modelId!, clearStorage: false })

  const readiness = await getReadiness()
  const model = readiness.models.find((m) => m.modelId === modelId)
  t.is(model?.state, 'unloaded')
  t.is(model?.reason, 'unloaded')
  t.is(embedding(readiness)?.state, 'registered')
  t.is(embedding(readiness)?.reason, 'unloaded')
})

test('readiness: a model is unloading during its native unload and unloaded after', async (t) => {
  let release!: () => void
  const unloadHold = new Promise<void>((resolve) => {
    release = resolve
  })
  await setup(t, { fail: false, unloadHold })
  const { modelId } = await load('slow-unload.bin')
  const controller = new AbortController()
  const states: Readiness[] = []
  const watching = (async () => {
    for await (const readiness of watchReadiness({ signal: controller.signal })) {
      states.push(readiness)
    }
  })()
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  const unloading = send({ type: 'unloadModel', modelId: modelId!, clearStorage: false })
  await new Promise<void>((resolve) => setTimeout(resolve, 20))

  const during = await getReadiness()
  t.is(during.models.find((m) => m.modelId === modelId)?.state, 'unloading')
  t.is(embedding(during)?.state, 'registered', 'an unloading model does not make it ready')
  t.alike(embedding(during)?.modelIds, [])
  t.is(embedding(during)?.reason, undefined, 'no reason while the model is unloading')

  release()
  await unloading
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  controller.abort(undefined)
  await watching

  const after = await getReadiness()
  t.is(after.models.find((m) => m.modelId === modelId)?.state, 'unloaded')
  t.is(embedding(after)?.state, 'registered')
  t.is(embedding(after)?.reason, 'unloaded')
  t.alike(
    states.map((s) => s.models.find((m) => m.modelId === modelId)?.state),
    ['ready', 'unloading', 'unloaded']
  )
})

test('readiness: a model whose native unload throws is reported unloaded', async (t) => {
  await setup(t, { fail: false, unloadFail: true })
  const { modelId } = await load('failing-unload.bin')
  await send({ type: 'unloadModel', modelId: modelId!, clearStorage: false }).catch(() => {})

  const model = (await getReadiness()).models.find((m) => m.modelId === modelId)
  t.is(model?.state, 'unloaded')
  t.is(model?.reason, 'unloaded')
})

test('readiness: a load pending when the loaded model unloads is reported and its failure kept', async (t) => {
  await setup(t, { fail: false })
  const { modelId } = await load('pending.bin')
  markModelLoading(modelId!, MODEL_TYPE)
  t.is((await getReadiness()).models.find((m) => m.modelId === modelId)?.state, 'ready')

  await send({ type: 'unloadModel', modelId: modelId!, clearStorage: false })
  t.is(
    (await getReadiness()).models.find((m) => m.modelId === modelId)?.state,
    'loading',
    'the pending load is reported after the last lease is released'
  )

  markModelLoadSettled(modelId!, new Error('native load failed'))
  const model = (await getReadiness()).models.find((m) => m.modelId === modelId)
  t.is(model?.state, 'failed')
  t.is(model?.reason, 'load-failed')
})

test('readiness: a suspended runtime reports no ready capability', async (t) => {
  await setup(t, { fail: false })
  await load('suspend.bin')
  await suspendRuntime()
  t.teardown(() => resumeRuntime())

  const suspended = await getReadiness()
  t.is(suspended.runtime.state, 'suspended')
  t.is(embedding(suspended)?.state, 'registered')

  await resumeRuntime()
  t.is(embedding(await getReadiness())?.state, 'ready')
})

test('readiness: a suspended capability with a loaded model carries no reason of an ended model', async (t) => {
  await setup(t, { fail: false })
  const first = await load('suspend-first.bin')
  await send({ type: 'unloadModel', modelId: first.modelId!, clearStorage: false })
  await load('suspend-second.bin')
  await suspendRuntime()
  t.teardown(() => resumeRuntime())

  const capability = embedding(await getReadiness())
  t.is(capability?.state, 'registered')
  t.is(capability?.reason, undefined, 'the unloaded model is not why the capability is not ready')
  t.is(capability?.errorCode, undefined)
})

test('readiness: closing the runtime replaces its identity and drops its models', async (t) => {
  await setup(t, { fail: false })
  await load('replace.bin')
  const before = await getReadiness()

  await close()
  registerPlugin(embeddingPlugin({ fail: false }))
  const after = await getReadiness()

  t.not(after.runtime.runtimeId, before.runtime.runtimeId)
  t.alike(after.models, [], 'models of the closed runtime are not reported as ready')
  t.is(embedding(after)?.state, 'registered')
})

test('readiness: a session token names the runtime that readiness reports, before and after a restart', async (t) => {
  await setup(t, { fail: false })
  const first = await mintSessionToken({ grant: [] })
  t.is(first.runtimeId, (await getReadiness()).runtime.runtimeId)

  await close()
  registerPlugin(embeddingPlugin({ fail: false }))
  const second = await mintSessionToken({ grant: [] })
  t.is(second.runtimeId, (await getReadiness()).runtime.runtimeId)
  t.not(second.runtimeId, first.runtimeId, 'the restarted runtime has its own id')
})

test('readiness: a session of a closed runtime is unknown to the runtime started after it', async (t) => {
  await setup(t, { fail: false })
  await send({ type: 'openSession', sessionId: 'before-restart' })
  await send({ type: 'heartbeat', sessionId: 'before-restart' })

  await close()
  registerPlugin(embeddingPlugin({ fail: false }))

  const error = await send({ type: 'heartbeat', sessionId: 'before-restart' }).then(
    () => undefined,
    (thrown: unknown) => thrown
  )
  t.ok(error instanceof SessionNotOpenError, 'the old session id is refused')
})

test('readiness: watch yields the state, then each change, and ends on close', async (t) => {
  await setup(t, { fail: false })
  const controller = new AbortController()
  const states: Readiness[] = []
  const watching = (async () => {
    for await (const readiness of watchReadiness({ signal: controller.signal })) {
      states.push(readiness)
    }
  })()

  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  const { modelId } = await load('watch.bin')
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  await close()
  await watching

  t.is(states[0]?.models.length, 0, 'the first state is the one at subscription')
  t.ok(
    states.some((s) => s.models.find((m) => m.modelId === modelId)?.state === 'ready'),
    'the loaded model was reported ready'
  )
  t.ok(
    states.some((s) => s.models.some((m) => m.state === 'loading')),
    'the load was reported while it ran'
  )
  t.ok(
    states.every((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(states[i - 1])),
    'no state repeats the one before it'
  )
})

test('readiness: watch reports a plugin that registers after it started', async (t) => {
  await close()
  clearPlugins()
  t.teardown(() => close())
  const controller = new AbortController()
  const states: Readiness[] = []
  const watching = (async () => {
    for await (const readiness of watchReadiness({ signal: controller.signal })) {
      states.push(readiness)
    }
  })()

  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  registerPlugin(embeddingPlugin({ fail: false }))
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  controller.abort(undefined)
  await watching

  t.alike(states[0]?.capabilities, [], 'the first state has no capability')
  t.is(embedding(states[states.length - 1]!)?.state, 'registered')
})

test('readiness: an aborted watch ends', async (t) => {
  await setup(t, { fail: false })
  const controller = new AbortController()
  let count = 0
  const watching = (async () => {
    for await (const _ of watchReadiness({ signal: controller.signal })) count++
  })()
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  controller.abort(undefined)
  await watching
  t.is(count, 1)
})

const COMPLETION_MODEL_TYPE = 'readiness-completion'

function completionPlugin(): QvacPlugin {
  return definePlugin({
    modelType: COMPLETION_MODEL_TYPE,
    displayName: 'Readiness completion',
    addonPackage: '@acme/readiness-completion',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel() {
      return { model: { load: async () => {}, unload: async () => {} } }
    },
    handlers: {
      completionStream: {
        requestSchema: z.object({}),
        responseSchema: z.object({ ok: z.boolean() }),
        streaming: true,
        handler: async function* () {
          yield { ok: true }
        }
      } as PluginHandlerDefinition
    },
    provides: [CAPABILITY_CONTRACTS.completion]
  })
}

async function setupGranted(t: { teardown(fn: () => Promise<void>): void }) {
  await setup(t, { fail: false })
  registerPlugin(completionPlugin())
  t.teardown(async () => clearSessions())
  const embed = await load('granted-embed.bin')
  const completionResponse = await send({
    type: 'loadModel',
    modelSrc: modelFile('granted-completion.bin'),
    modelType: COMPLETION_MODEL_TYPE,
    modelConfig: {},
    modelFitPolicy: 'off'
  } as never)
  const completion = completionResponse as { modelId?: string }
  openSession('embed-only', undefined, ['embedding/embed'])
  openSession('completion-only', undefined, ['completion/completionStream'])
  openSession('unrestricted')
  return { embedId: embed.modelId!, completionId: completion.modelId! }
}

async function readinessOf(sessionId: string): Promise<Readiness> {
  const response = await send({ type: 'getReadiness', sessionId } as never)
  return (response as { readiness: Readiness }).readiness
}

test('readiness separates CleanPose and WorldGround3D on the same plugin', async (t) => {
  await close()
  clearPlugins()
  t.teardown(async () => {
    await close()
    clearPlugins()
    clearSessions()
  })
  let fail = true
  registerPlugin({
    ...objectPosePlugin,
    createModel() {
      if (fail) throw new Error(FAILURE)
      return { model: { load: async () => {}, unload: async () => {} } }
    }
  })
  const loadMode = async (mode: 'pose' | 'grounding') => {
    const response = await send({
      type: 'loadModel',
      modelSrc: modelFile(mode + '.gguf'),
      modelType: objectPosePlugin.modelType,
      modelConfig: { mode },
      modelFitPolicy: 'off'
    } as never)
    if (response.type !== 'loadModel') throw new Error(`unexpected ${response.type}`)
    return response
  }
  t.absent((await loadMode('grounding')).success)
  fail = false
  const failed = await getReadiness()
  t.is(failed.capabilities.find((c) => c.id === 'grounding-3d')?.reason, 'load-failed')
  t.absent(failed.capabilities.find((c) => c.id === 'object-pose-estimation')?.reason)

  const pose = (await loadMode('pose')).modelId!
  const ids = async (id: string) =>
    (await getReadiness()).capabilities.find((capability) => capability.id === id)?.modelIds
  t.alike(await ids('object-pose-estimation'), [pose])
  t.alike(await ids('grounding-3d'), [])
  t.is(
    (await getReadiness()).capabilities.find((c) => c.id === 'grounding-3d')?.state,
    'registered'
  )
  const ground = (await loadMode('grounding')).modelId!
  for (const [modelId, operation] of [
    [pose, 'estimateObjectPose'],
    [ground, 'ground3D']
  ] as const) {
    const { handlers } = await getLoadedModelInfo({ modelId })
    t.alike(handlers, [operation])
    try {
      await classify({ modelId, image: Uint8Array.of(1, 2, 3) })
      t.fail('classify should reject an object pose model')
    } catch (error) {
      if (!(error instanceof ModelOperationNotSupportedError)) throw error
      t.alike(error.supportedOperations, handlers)
    }
  }
  t.alike(await ids('object-pose-estimation'), [pose])
  t.alike(await ids('grounding-3d'), [ground])
  openSession('ground-only', undefined, ['grounding-3d/ground3D'])
  const session = await readinessOf('ground-only')
  t.alike(
    session.models.filter((m) => m.state === 'ready').map((m) => m.modelId),
    [ground]
  )
  t.alike(
    session.capabilities.map((c) => c.modelIds),
    [[ground]]
  )
  await send({ type: 'unloadModel', modelId: pose, clearStorage: false })
  t.alike(await ids('object-pose-estimation'), [])
  t.alike(await ids('grounding-3d'), [ground])
  await send({ type: 'unloadModel', modelId: ground, clearStorage: false })
  t.alike(
    (await readinessOf('ground-only')).models
      .filter((m) => m.state === 'unloaded')
      .map((m) => m.modelId),
    [ground]
  )
})

test('readiness: an embed-only grant sees only embedding and its model', async (t) => {
  const { embedId } = await setupGranted(t)
  const readiness = await readinessOf('embed-only')
  t.alike(
    readiness.capabilities.map((c) => c.id),
    ['embedding']
  )
  t.alike(embedding(readiness)?.modelIds, [embedId])
  t.alike(
    readiness.models.map((m) => m.modelId),
    [embedId]
  )
  t.is(readiness.runtime.state, 'active', 'the runtime state is shown')
})

test('readiness: a completion grant sees the completion model the owner loaded', async (t) => {
  const { completionId } = await setupGranted(t)
  const readiness = await readinessOf('completion-only')
  t.alike(
    readiness.capabilities.map((c) => [c.id, c.state, c.modelIds]),
    [['completion', 'ready', [completionId]]]
  )
  t.alike(
    readiness.models.map((m) => m.modelId),
    [completionId]
  )
})

test('readiness: the owner and a session without a grant see everything', async (t) => {
  const { embedId, completionId } = await setupGranted(t)
  const expected = [embedId, completionId].sort()
  for (const readiness of [await getReadiness(), await readinessOf('unrestricted')]) {
    t.alike(readiness.capabilities.map((c) => c.id).sort(), ['completion', 'embedding'])
    t.alike(
      readiness.models.map((m) => m.modelId),
      expected
    )
  }
})

test('readiness: a watch from a granted session receives only filtered states', async (t) => {
  const { embedId } = await setupGranted(t)
  const controller = new AbortController()
  const states: Readiness[] = []
  const watching = (async () => {
    for await (const response of stream(
      { type: 'watchReadiness', sessionId: 'embed-only' } as never,
      {
        signal: controller.signal
      }
    )) {
      states.push((response as { readiness: Readiness }).readiness)
    }
  })()
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  await send({
    type: 'loadModel',
    modelSrc: modelFile('granted-completion-2.bin'),
    modelType: COMPLETION_MODEL_TYPE,
    modelConfig: {},
    modelFitPolicy: 'off'
  } as never)
  await load('granted-embed-2.bin')
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  controller.abort(undefined)
  await watching

  t.ok(states.length >= 2, 'the embedding load was reported')
  t.ok(
    states.every(
      (s) =>
        s.capabilities.every((c) => c.id === 'embedding') &&
        s.models.every((m) => m.modelType === MODEL_TYPE)
    ),
    'no state shows completion'
  )
  t.ok(states[0]?.models.some((m) => m.modelId === embedId))
})
