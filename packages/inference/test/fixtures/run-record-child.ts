// One run of the engine for the last-exit tests. It reports to <resultFile> as
// JSON once it has reached <mode>, then waits to be killed, or ends by itself.
//
// argv: <mode> <home> <resultFile>
//   loading  Killed while the native load of a model runs.
//   busy     Killed while a request runs on a loaded model.
//   suspend  Killed while suspended.
//   close    Closes the engine and exits.
//   report   Reports how the last run ended, then closes.
//   crash    As report, then waits to be killed with no model loaded.
import fs from 'bare-fs'
import env from 'bare-env'
import { z } from 'zod'
import { close, send } from '@/dispatch'
import { setConfig } from '@/runtime/state'
import { registerPlugin } from '@/plugins'
import { loadModel } from '@/plugins/ops/load-model'
import { getRequestRegistry } from '@/runtime/request-context'
import { getLastRuntimeExit } from '@/api/get-last-runtime-exit'
import { suspendRuntime } from '@/runtime/runtime-lifecycle'
import { definePlugin } from '@/schemas/plugin'
import type { Request } from '@/schemas'

const [mode, home, resultFile] = Bare.argv.slice(2)

function report(result: Record<string, unknown>): void {
  fs.writeFileSync(`${resultFile!}.tmp`, JSON.stringify(result))
  fs.renameSync(`${resultFile!}.tmp`, resultFile!)
}

function fakePlugin(load: () => Promise<void>) {
  return definePlugin({
    modelType: 'fake-model',
    displayName: 'Fake',
    addonPackage: '@qvac/fake',
    loadConfigSchema: z.object({}),
    skipPrimaryModelPathValidation: true,
    createModel: () => ({ model: { load, unload: async () => {} } }),
    handlers: {}
  })
}

function load(modelId: string) {
  return loadModel({
    modelId,
    modelPath: '/none',
    modelName: 'FAKE_MODEL',
    options: { type: 'loadModel', modelType: 'fake-model', modelSrc: '/none', modelConfig: {} }
  } as unknown as Parameters<typeof loadModel>[0])
}

async function run(): Promise<void> {
  env['HOME'] = home!
  if (env['SNAP_USER_COMMON'] !== undefined) env['SNAP_USER_COMMON'] = home!
  setConfig({ appName: 'last-exit', loggerConsoleOutput: false })
  registerPlugin(
    fakePlugin(async () => {
      if (mode !== 'loading') return
      report({ ok: true })
      await new Promise(() => {})
    })
  )
  await send({ type: 'getRuntimeCapabilities' } as Request)

  if (mode === 'report' || mode === 'crash') {
    const exit = await getLastRuntimeExit()
    if (mode === 'report') await close()
    report({ ok: true, exit: exit ?? null })
    if (mode === 'report') Bare.exit(0)
  } else {
    await load('model-a')
    if (mode === 'busy') {
      await getRequestRegistry().begin({
        requestId: 'request',
        kind: 'completion',
        modelId: 'model-a'
      })
    }
    if (mode === 'suspend') await suspendRuntime()
    if (mode === 'close') await close()
    report({ ok: true })
    if (mode === 'close') Bare.exit(0)
  }
  // Ends by itself if the test never kills it.
  setTimeout(() => Bare.exit(1), 30_000)
}

run().catch((error: unknown) => {
  report({ ok: false, error: error instanceof Error ? error.message : String(error) })
  Bare.exit(1)
})
