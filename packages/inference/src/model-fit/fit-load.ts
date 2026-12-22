import type { AbortSignal } from 'bare-abort-controller'

import { ModelFitRejectedError } from '@/errors/index'
import { runFit as runFitDefault, type FitRunResult } from '@/model-fit/run/run'
import type { AddonFit } from '@/model-fit/run/engine'
import { describeOverLimit } from '@/model-fit/describe'
import { judgeModel, type FitJudging } from '@/model-fit/sum'
import type { ModelFitModelResult } from '@/schemas/assess-model-fit'
import { ModelType } from '@/schemas/index'
import type { FitLoad } from '@/schemas/plugin'

/** Why a fitter that answered `unknown` gave no reason of its own. */
export const ENGINE_UNSIZED = 'the engine fitter could not size this load'

const UNMEASURED = 'a device reported no memory figure to judge against'

export interface FitLoadOptions {
  signal?: AbortSignal
  runFit?: typeof runFitDefault
}

export function unknownFit(reason: string): ModelFitModelResult {
  return { status: 'unknown', engineStatus: 'unknown', devices: [], stats: {}, reason }
}

function judge(fit: AddonFit, judging: FitJudging): ModelFitModelResult {
  const { reason: engineReason, ...rows } = fit
  if (fit.devices.length === 0) {
    return {
      ...rows,
      status: 'unknown',
      engineStatus: fit.status,
      reason: engineReason ?? ENGINE_UNSIZED
    }
  }

  const { status, over } = judgeModel(fit.devices, judging)
  const reason =
    status === 'does-not-fit'
      ? over.map((pool) => describeOverLimit(pool, judging)).join('; ')
      : status === 'unknown'
        ? UNMEASURED
        : undefined
  return { ...rows, status, engineStatus: fit.status, ...(reason !== undefined && { reason }) }
}

/**
 * The answer for one load, through the plugin of the engine that would run
 * it. An `unknown` answer always carries a reason, and a `does-not-fit` names
 * the memory that is short.
 *
 * @throws {ModelFitRejectedError} When the fitter cannot assess the load: it
 *   rejects the model or the request, or the engine fails to run it. The error
 *   it failed with is the cause.
 */
export async function fitLoad(
  modelType: string,
  load: FitLoad,
  judging: FitJudging,
  options: FitLoadOptions = {}
): Promise<ModelFitModelResult> {
  const { getPlugin } = await import('@/plugins/registry')
  const plugin = getPlugin(modelType)
  if (plugin?.fitRequest === undefined || plugin.assessFit === undefined) {
    return unknownFit(`no fitter for model type ${modelType}`)
  }
  if (load.transcriptionWorkload !== undefined && plugin.modelType !== ModelType.mossTranscribe) {
    return unknownFit('a transcriptionWorkload sizes MOSS transcription only')
  }

  const plan = plugin.fitRequest({ ...load, reserveBytes: judging.settings.reserveBytes })
  if ('unknown' in plan) return unknownFit(plan.unknown)

  let outcome: FitRunResult
  try {
    outcome = await (options.runFit ?? runFitDefault)(
      { addonPackage: plugin.addonPackage, request: plan.request },
      options.signal !== undefined ? { signal: options.signal } : {}
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new ModelFitRejectedError(plugin.modelType, detail, error)
  }
  if (outcome.status === 'unknown') return unknownFit(`${outcome.reason}: ${outcome.message}`)

  return judge(outcome.fit, judging)
}
