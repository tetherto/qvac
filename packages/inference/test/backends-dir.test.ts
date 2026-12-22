import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'

import { handleLoadModel } from '@/handlers/load-model/handler'
import { resolveLoadFromStubs } from '@/model-fit/description/resolve-load'
import { loadModel } from '@/plugins/ops/load-model'
import { registerPlugin, unregisterPlugin } from '@/plugins/registry'
import {
  getModelEntry,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { ModelType } from '@/schemas/index'
import type { QvacPlugin } from '@/schemas/plugin'
import { withoutBackendsDir } from '@/utils/backends-dir'
import { openTestSessions } from './fixtures/sessions'

const PLUGIN_TYPE = 'backends-dir-test'

/** Registers a plugin that keeps every config key and records what it is handed. */
function registerRecordingPlugin(t: { teardown(fn: () => void): void }) {
  const received: Array<Record<string, unknown> | undefined> = []
  const plugin = {
    modelType: PLUGIN_TYPE,
    displayName: 'backendsDir',
    addonPackage: '@qvac/backends-dir-test',
    loadConfigSchema: z.looseObject({}),
    createModel: (params: { modelConfig?: Record<string, unknown> }) => {
      received.push(params.modelConfig)
      return { model: { load: async () => {}, unload: async () => {} } }
    },
    handlers: {}
  } as unknown as QvacPlugin
  registerPlugin(plugin)
  t.teardown(() => unregisterPlugin(PLUGIN_TYPE))
  return received
}

function modelFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-backends-dir-'))
  const file = path.join(dir, 'model.gguf')
  fs.writeFileSync(file, '')
  return file
}

test('withoutBackendsDir: drops backendsDir and keeps the rest', (t) => {
  t.alike(withoutBackendsDir({ backendsDir: '/backends', threads: 4 }), { threads: 4 })
})

test('withoutBackendsDir: returns a config without backendsDir as given', (t) => {
  const config = { threads: 4 }
  t.is(withoutBackendsDir(config), config)
})

test('load: the plugin never receives backendsDir', async (t) => {
  const received = registerRecordingPlugin(t)

  const response = await handleLoadModel({
    type: 'loadModel',
    modelSrc: modelFile(),
    modelType: PLUGIN_TYPE,
    modelConfig: { backendsDir: '/backends', threads: 4 },
    modelFit: { policy: 'off' }
  } as never)

  t.ok(response.success, response.error)
  if (response.modelId) unregisterModel(response.modelId)
  t.alike(received, [{ threads: 4 }])
})

test('load: a load that differs only in backendsDir shares the loaded model', async (t) => {
  const received = registerRecordingPlugin(t)
  const modelSrc = modelFile()
  const loadWith = (modelConfig: Record<string, unknown>) =>
    handleLoadModel({
      type: 'loadModel',
      modelSrc,
      modelType: PLUGIN_TYPE,
      modelConfig,
      modelFit: { policy: 'off' }
    } as never)

  const plain = await loadWith({ threads: 4 })
  const withDir = await loadWith({ threads: 4, backendsDir: '/backends' })

  if (plain.modelId) unregisterModel(plain.modelId)
  t.ok(plain.modelId)
  t.is(withDir.modelId, plain.modelId)
  t.is(received.length, 1, 'one native load')
})

test('reload: a reload that sets only backendsDir leaves the model shareable', async (t) => {
  openTestSessions(t, 'A', 'B')
  registerRecordingPlugin(t)
  const modelId = 'b4c5d6e7f8091a2b'
  const reloadedWith: unknown[] = []
  registerModel(
    modelId,
    {
      model: {
        load: async () => {},
        unload: () => {},
        reload: async (config: unknown) => {
          reloadedWith.push(config)
        }
      } as unknown as AnyModel,
      path: '/models/shared.bin',
      config: {},
      modelType: ModelType.whispercppTranscription
    },
    'A'
  )
  t.teardown(() => unregisterModel(modelId))

  const reloaded = await handleLoadModel({
    type: 'loadModel',
    modelId,
    modelType: ModelType.whispercppTranscription,
    modelConfig: { backendsDir: '/backends' },
    sessionId: 'A'
  } as never)
  t.is(reloaded.success, true)
  t.absent(JSON.stringify(reloadedWith).includes('backendsDir'), 'the addon reload never sees it')

  await loadModel(
    {
      modelId,
      modelPath: '',
      options: {
        type: 'loadModel',
        modelSrc: '',
        modelType: PLUGIN_TYPE,
        modelConfig: {},
        modelFit: { policy: 'off' }
      }
    } as never,
    { sessionId: 'B' }
  )
  t.alike(Array.from(getModelEntry(modelId)!.leases).sort(), ['A', 'B'])
})

test('fit: the resolved load has no backendsDir', async (t) => {
  registerRecordingPlugin(t)

  const resolved = await resolveLoadFromStubs({
    modelSrc: modelFile(),
    modelType: PLUGIN_TYPE as never,
    modelConfig: { backendsDir: '/backends', threads: 4 }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.alike(resolved.modelConfig, { threads: 4 })
  await resolved.release()
})
