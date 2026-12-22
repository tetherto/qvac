import test from 'brittle'
import env from 'bare-env'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'

import { ModelFitRefusedError } from '@/errors/index'
import { handleLoadModel } from '@/handlers/load-model/handler'
import { LOG_ID } from '@/logging/index'
import { registerLoggingStream, unregisterLoggingStream } from '@/runtime/logging-stream-registry'
import { registerPlugin, unregisterPlugin } from '@/plugins/registry'
import { ERROR_CODES, ModelType } from '@/schemas/index'
import type { QvacPlugin } from '@/schemas/plugin'

env['HOME'] = path.join(os.tmpdir(), `qvac-load-model-fit-refuse-${os.pid()}`)

const GIB = 1024 ** 3

test('loadModel: a load the fit check refuses rejects with MODEL_FIT_REFUSED and never reaches the addon', async (t) => {
  let created = 0
  const plugin = {
    modelType: ModelType.llamacppCompletion,
    displayName: 'Refused fit',
    addonPackage: '@qvac/llm-llamacpp',
    loadConfigSchema: z.looseObject({}),
    createModel: () => {
      created += 1
      return { model: { load: async () => {}, unload: async () => {} } }
    },
    fitRequest: (load: { modelPath: string }) => ({ request: { modelPath: load.modelPath } }),
    assessFit: async () => ({
      status: 'fits',
      devices: [{ id: 'CPU', name: 'CPU', unified: true, usedBytes: 2 * GIB, freeBytes: 16 * GIB }],
      stats: {}
    }),
    handlers: {}
  } as unknown as QvacPlugin
  registerPlugin(plugin)
  t.teardown(() => unregisterPlugin(plugin.modelType))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-load-model-fit-refuse-'))
  const modelPath = path.join(dir, 'model.gguf')
  fs.writeFileSync(modelPath, '')

  const warnings: string[] = []
  const onLog = (level: string, _namespace: string, message: string) => {
    if (level === 'warn' && message.includes('deprecated')) warnings.push(message)
  }
  registerLoggingStream(LOG_ID, onLog)
  t.teardown(() => unregisterLoggingStream(LOG_ID, onLog))

  const fitOptions = [
    { options: { modelFit: { policy: 'refuse', reserveBytes: 15 * GIB } }, warned: [] },
    {
      options: { modelFitPolicy: 'refuse', modelFit: { reserveBytes: 15 * GIB } },
      warned: ['"modelFitPolicy" is deprecated. Use "modelFit.policy".']
    }
  ]
  for (const { options, warned } of fitOptions) {
    const name = JSON.stringify(options)
    warnings.length = 0
    let thrown: unknown
    try {
      await handleLoadModel({
        type: 'loadModel',
        modelSrc: modelPath,
        modelType: ModelType.llamacppCompletion,
        modelConfig: {},
        ...options
      } as never)
    } catch (error) {
      thrown = error
    }

    t.ok(thrown instanceof ModelFitRefusedError, `${name}: the refusal keeps its type`)
    t.is((thrown as ModelFitRefusedError).code, ERROR_CODES.MODEL_FIT_REFUSED, name)
    t.ok(
      (thrown as Error).message.includes('host needs 2048 MiB'),
      `${name}: it names the memory that is short`
    )
    t.alike(warnings, warned, `${name}: the engine log warns of a deprecated key`)
  }
  t.is(created, 0, 'the addon never loads')
})
