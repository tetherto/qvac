import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'

import { handleLoadModel } from '@/handlers/load-model/handler'
import { LOG_ID } from '@/logging/index'
import { registerPlugin } from '@/plugins/registry'
import { registerLoggingStream } from '@/runtime/logging-stream-registry'
import { setConfig } from '@/runtime/state'
import { ModelType, type QvacConfig } from '@/schemas/index'
import type { CreateModelParams, FitLoad, QvacPlugin } from '@/schemas/plugin'

const GIB = 1024 ** 3
const [configJson, callJson] = Bare.argv.slice(2)

const warnings: string[] = []
registerLoggingStream(LOG_ID, (level: string, _namespace: string, message: string) => {
  if (level === 'warn' && message.includes('deprecated')) warnings.push(message)
})

let createdWith: number | undefined
let fitted = false
registerPlugin({
  modelType: ModelType.llamacppCompletion,
  displayName: 'Config fit',
  addonPackage: '@qvac/llm-llamacpp',
  loadConfigSchema: z.looseObject({}),
  createModel: (params: CreateModelParams) => {
    createdWith = params.reserveBytes
    return { model: { load: async () => {}, unload: async () => {} } }
  },
  fitRequest: (load: FitLoad) => {
    fitted = true
    return { request: { modelPath: load.modelPath } }
  },
  assessFit: async () => ({
    status: 'fits',
    devices: [{ id: 'CPU', name: 'CPU', unified: true, usedBytes: 2 * GIB, freeBytes: 16 * GIB }],
    stats: {}
  }),
  handlers: {}
} as unknown as QvacPlugin)

async function load(): Promise<{ refused: boolean; code?: string }> {
  setConfig(JSON.parse(configJson!) as QvacConfig)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-fit-config-'))
  const modelPath = path.join(dir, 'model.gguf')
  fs.writeFileSync(modelPath, '')

  try {
    await handleLoadModel({
      type: 'loadModel',
      modelSrc: modelPath,
      modelType: ModelType.llamacppCompletion,
      modelConfig: {},
      ...(JSON.parse(callJson!) as object)
    } as never)
    return { refused: false }
  } catch (error) {
    const code = (error as { code?: string }).code
    return { refused: true, ...(code !== undefined && { code }) }
  }
}

void load().then((outcome) => {
  console.log(`RESULT ${JSON.stringify({ ...outcome, warnings, createdWith, fitted })}`)
})
