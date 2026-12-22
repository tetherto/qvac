import test from 'brittle'
import { AbortController } from 'bare-abort-controller'
import { z } from 'zod'

import { ModelFitRejectedError } from '@/errors/index'
import type { Logger } from '@/logging/types'
import { runLoadFitCheck, type LoadCheckInput } from '@/model-fit/load-check'
import type { AddonFit, FitProbeRequest } from '@/model-fit/run/engine'
import type { FitRunResult } from '@/model-fit/run/run'
import { registerPlugin, unregisterPlugin } from '@/plugins/registry'
import { ModelType } from '@/schemas/index'
import { DEFAULT_MODEL_FIT_SETTINGS } from '@/schemas/model-fit-settings'
import type { FitLoad, QvacPlugin } from '@/schemas/plugin'

const GIB = 1024 ** 3
const HOST_LIMIT = 31 * GIB
const DEFAULT_SETTINGS_TEXT =
  'strategy use-free-memory, reserve the smaller of 1 GiB and 10% per pool'

const INPUT: LoadCheckInput = {
  modelId: 'llm-1',
  modelType: ModelType.llamacppCompletion,
  modelPath: '/models/model.gguf',
  modelConfig: { ctxSize: 4096 },
  isShardedModel: false,
  settings: DEFAULT_MODEL_FIT_SETTINGS
}

function fit(status: AddonFit['status'], usedGiB: number, freeGiB = 32): AddonFit {
  return {
    status,
    devices: [
      {
        id: 'MTL0',
        name: 'MTL0',
        unified: true,
        usedBytes: usedGiB * GIB,
        freeBytes: freeGiB * GIB
      },
      { id: 'CPU', name: 'CPU', unified: true, usedBytes: 0, freeBytes: freeGiB * GIB }
    ],
    stats: {}
  }
}

interface Recorded {
  level: string
  message: string
}

function recordingLogger(): { logger: Logger; records: Recorded[] } {
  const records: Recorded[] = []
  const record =
    (level: string) =>
    (...args: unknown[]) => {
      records.push({ level, message: args.map(String).join(' ') })
    }
  const logger = {
    error: record('error'),
    warn: record('warn'),
    info: record('info'),
    debug: record('debug'),
    trace: record('trace')
  } as unknown as Logger
  return { logger, records }
}

function withPlugin(
  t: { teardown(fn: () => void): void },
  fitRequest: (load: FitLoad) => unknown = (load) => ({ request: { modelPath: load.modelPath } })
): void {
  const plugin = {
    modelType: ModelType.llamacppCompletion,
    displayName: 'Fake fit',
    addonPackage: '@qvac/fake-fit',
    loadConfigSchema: z.looseObject({}),
    createModel: () => ({ model: { load: async () => {} } }),
    fitRequest,
    assessFit: async () => fit('fits', 1),
    handlers: {}
  } as unknown as QvacPlugin
  registerPlugin(plugin)
  t.teardown(() => unregisterPlugin(plugin.modelType))
}

function runReturning(result: FitRunResult) {
  const calls: unknown[][] = []
  const runFit = async (...args: unknown[]) => {
    calls.push(args)
    return result
  }
  return { calls, runFit: runFit as never }
}

test('load check: a load within its limit fits', async (t) => {
  withPlugin(t)
  const { logger, records } = recordingLogger()
  const { calls, runFit } = runReturning({ status: 'completed', fit: fit('fits', 4) })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })

  t.alike(check, {
    probe: {
      verdict: 'fits',
      settings: DEFAULT_MODEL_FIT_SETTINGS,
      pools: [
        {
          id: 'host',
          unified: true,
          usedBytes: 4 * GIB,
          freeBytes: 32 * GIB,
          reserveBytes: GIB,
          limitBytes: HOST_LIMIT
        }
      ],
      models: [{ ...fit('fits', 4), engineStatus: 'fits' }]
    }
  })
  t.is((calls[0]?.[0] as FitProbeRequest).addonPackage, '@qvac/fake-fit')
  t.alike((calls[0]?.[0] as FitProbeRequest).request, { modelPath: '/models/model.gguf' })
  t.is(records[0]?.level, 'info')
  t.ok(records[0]?.message.includes('projected to fit'))
})

test('load check: a load the engine passes does not fit when it needs more than is available', async (t) => {
  withPlugin(t)
  const { logger, records } = recordingLogger()
  const { runFit } = runReturning({ status: 'completed', fit: fit('fits', 31.5) })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })
  const short =
    'host needs 32256 MiB, 512 MiB more than the 31744 MiB available (32768 MiB free, minus the 1024 MiB reserve)'

  t.is(check.probe.verdict, 'does-not-fit')
  t.is(check.probe.models[0]?.status, 'does-not-fit')
  t.is(check.probe.models[0]?.engineStatus, 'fits')
  t.is(check.probe.models[0]?.reason, short)
  t.is(check.detail, `${short}; ${DEFAULT_SETTINGS_TEXT}`)
  t.is(records[0]?.level, 'warn')
})

test('load check: a load within what is available fits whatever the engine says', async (t) => {
  withPlugin(t)
  const { logger } = recordingLogger()
  const { runFit } = runReturning({ status: 'completed', fit: fit('does-not-fit', 4) })
  const settings = { ...DEFAULT_MODEL_FIT_SETTINGS, reserveBytes: 2 * GIB }

  const check = await runLoadFitCheck({ ...INPUT, settings }, { logger, runFit })

  t.is(check.probe.verdict, 'fits')
  t.alike(check.probe.settings, settings)
  t.is(check.probe.models[0]?.status, 'fits')
  t.is(check.probe.models[0]?.engineStatus, 'does-not-fit')
  t.absent(check.probe.models[0]?.reason)
  t.is(check.detail, undefined)
})

test('load check: an engine answer with no rows is unknown, with its reason', async (t) => {
  withPlugin(t)
  const { logger } = recordingLogger()
  const { runFit } = runReturning({
    status: 'completed',
    fit: { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' }
  })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })

  t.is(check.probe.verdict, 'unknown')
  t.is(check.probe.models[0]?.reason, 'cpu-load')
})

test('load check: rows with no memory figure are unknown', async (t) => {
  withPlugin(t)
  const { logger } = recordingLogger()
  const { runFit } = runReturning({ status: 'completed', fit: fit('fits', 4, 0) })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })

  t.is(check.probe.verdict, 'unknown')
  t.is(check.probe.models[0]?.engineStatus, 'fits')
  t.is(check.probe.models[0]?.reason, 'a device reported no memory figure to judge against')
})

test('load check: an app-limited device names what the app may still take', async (t) => {
  withPlugin(t)
  const { logger } = recordingLogger()
  const { runFit } = runReturning({ status: 'completed', fit: fit('fits', 31.5) })
  const settings = { ...DEFAULT_MODEL_FIT_SETTINGS, strategy: 'use-total-memory' as const }

  const check = await runLoadFitCheck({ ...INPUT, settings }, { logger, runFit, appLimited: true })

  t.is(check.probe.verdict, 'does-not-fit')
  t.ok(check.detail?.includes('(32768 MiB the app may still take, minus the 1024 MiB reserve)'))
})

test('load check: a run with no answer is unknown, with the reason logged and reported', async (t) => {
  withPlugin(t)
  const { logger, records } = recordingLogger()
  const { runFit } = runReturning({ status: 'unknown', reason: 'timeout', message: 'slow' })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })

  t.alike(check, {
    probe: {
      verdict: 'unknown',
      settings: DEFAULT_MODEL_FIT_SETTINGS,
      pools: [],
      models: [
        {
          status: 'unknown',
          engineStatus: 'unknown',
          devices: [],
          stats: {},
          reason: 'timeout: slow'
        }
      ]
    }
  })
  t.is(records[0]?.level, 'info')
  t.ok(records[0]?.message.includes('timeout: slow'))
})

test('load check: a load the plugin cannot project never reaches the runner', async (t) => {
  withPlugin(t, () => ({ unknown: 'an RPC load places layers on remote devices' }))
  const { logger, records } = recordingLogger()
  const { calls, runFit } = runReturning({ status: 'completed', fit: fit('fits', 1) })

  const check = await runLoadFitCheck(INPUT, { logger, runFit })

  t.is(check.probe.verdict, 'unknown')
  t.is(calls.length, 0)
  t.ok(records[0]?.message.includes('remote devices'))
})

test('load check: an engine with no fitter is unknown at debug', async (t) => {
  const { logger, records } = recordingLogger()
  const { calls, runFit } = runReturning({ status: 'completed', fit: fit('fits', 1) })

  const check = await runLoadFitCheck(
    { ...INPUT, modelType: ModelType.ggmlVla },
    { logger, runFit }
  )

  t.is(check.probe.verdict, 'unknown')
  t.is(calls.length, 0)
  t.is(records[0]?.level, 'debug', 'every load of such an engine answers this')
})

test('load check: a fitter that rejects is logged and the load goes ahead', async (t) => {
  withPlugin(t)
  const { logger, records } = recordingLogger()

  const check = await runLoadFitCheck(INPUT, {
    logger,
    runFit: (() => Promise.reject(new Error('assessFit: the model cannot be read'))) as never
  })

  t.alike(check, {
    probe: {
      verdict: 'unknown',
      settings: DEFAULT_MODEL_FIT_SETTINGS,
      pools: [],
      models: [
        {
          status: 'unknown',
          engineStatus: 'unknown',
          devices: [],
          stats: {},
          reason: new ModelFitRejectedError(
            ModelType.llamacppCompletion,
            'assessFit: the model cannot be read'
          ).message
        }
      ]
    }
  })
  t.is(records[0]?.level, 'warn')
  t.ok(records[0]?.message.includes('the model cannot be read'))
})

test('load check: forwards the caller abort signal to the runner', async (t) => {
  withPlugin(t)
  const { logger } = recordingLogger()
  const { calls, runFit } = runReturning({ status: 'completed', fit: fit('fits', 1) })
  const controller = new AbortController()

  await runLoadFitCheck(INPUT, {
    logger,
    runFit,
    signal: controller.signal
  })

  t.alike(calls[0]?.[1], { signal: controller.signal })
})
