import type { AbortSignal } from 'bare-abort-controller'

import { getEngineLogger } from '@/logging/index'
import type { Logger } from '@/logging/types'
import { fitLoad, unknownFit, type FitLoadOptions } from '@/model-fit/fit-load'
import { describeAccounting, describeOverLimit, describeSettings } from '@/model-fit/describe'
import {
  combineFits,
  isOverLimit,
  judgingFor,
  type CombinedFit,
  type FitJudging
} from '@/model-fit/sum'
import type { ModelFitModelResult } from '@/schemas/assess-model-fit'
import type { CanonicalModelType, ModelFitProbe } from '@/schemas/index'
import type { ModelFitSettings } from '@/schemas/model-fit-settings'

export interface LoadCheckInput {
  modelId: string
  modelType: CanonicalModelType
  modelPath: string
  modelConfig: unknown
  artifacts?: Record<string, string> | undefined
  isShardedModel: boolean
  settings: ModelFitSettings
}

/**
 * Injection seams. Every field defaults to the real runtime dependency; tests
 * substitute them rather than mocking modules.
 */
export interface LoadCheckOptions {
  signal?: AbortSignal
  logger?: Logger
  runFit?: FitLoadOptions['runFit']
  appLimited?: boolean
}

export interface LoadCheck {
  probe: ModelFitProbe
  /** Why the load does not fit, for the refusal. Present on `does-not-fit`. */
  detail?: string
}

/** The memory that is short, and the settings that set what is available. */
function refusalDetail(combined: CombinedFit, judging: FitJudging): string {
  const why = combined.pools
    .filter(isOverLimit)
    .map((pool) => describeOverLimit(pool, judging))
    .join('; ')
  return `${why}; ${describeSettings(judging)}`
}

function report(
  logger: Logger,
  input: LoadCheckInput,
  fit: ModelFitModelResult,
  combined: CombinedFit,
  detail: string | undefined
): void {
  const prefix = `[advisory-fit:${input.modelType}:${input.modelId}]`
  const accounting = describeAccounting(combined.pools, [
    { label: input.modelType, devices: fit.devices }
  ])

  if (combined.verdict === 'fits') {
    logger.info(`${prefix} projected to fit — ${accounting}`)
    return
  }
  if (combined.verdict === 'does-not-fit') {
    logger.warn(`${prefix} projected not to fit: ${detail} — ${accounting}`)
    return
  }

  const line = `${prefix} no fit verdict: ${fit.reason ?? 'a device reported no memory figure'}`
  if (fit.devices.length === 0 && fit.reason?.startsWith('no fitter') === true) {
    logger.debug(line)
    return
  }
  logger.info(`${line} — ${accounting}`)
}

/**
 * Checks a load that is about to start, with the fitter of the engine that
 * will run it and the limits its settings set.
 *
 * A fitter that rejects the load is logged and answers `unknown`, so the
 * check never fails a load of its own accord. This function never throws.
 */
export async function runLoadFitCheck(
  input: LoadCheckInput,
  options: LoadCheckOptions = {}
): Promise<LoadCheck> {
  const logger = options.logger ?? getEngineLogger()
  const judging =
    options.appLimited === undefined
      ? judgingFor(input.settings)
      : { settings: input.settings, appLimited: options.appLimited }

  let fit: ModelFitModelResult
  try {
    fit = await fitLoad(
      input.modelType,
      {
        modelPath: input.modelPath,
        modelConfig: input.modelConfig,
        artifacts: input.artifacts,
        isShardedModel: input.isShardedModel
      },
      judging,
      {
        ...(options.signal !== undefined && { signal: options.signal }),
        ...(options.runFit !== undefined && { runFit: options.runFit })
      }
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    try {
      logger.warn(`[advisory-fit:${input.modelType}:${input.modelId}] fit failed: ${message}`)
    } catch {
      // A failing logger must not turn the check into a load failure.
    }
    return {
      probe: {
        verdict: 'unknown',
        settings: input.settings,
        pools: [],
        models: [unknownFit(message)]
      }
    }
  }

  const combined = combineFits([fit], judging)
  const detail = combined.verdict === 'does-not-fit' ? refusalDetail(combined, judging) : undefined

  try {
    report(logger, input, fit, combined, detail)
  } catch {
    // A failing logger must not turn the check into a load failure.
  }

  return {
    probe: {
      verdict: combined.verdict,
      settings: input.settings,
      pools: combined.pools,
      models: [fit]
    },
    ...(detail !== undefined && { detail })
  }
}
