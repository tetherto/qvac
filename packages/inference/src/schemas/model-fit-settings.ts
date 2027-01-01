import { z } from 'zod'
import type { ModelFitVerdict } from '@/schemas/assess-model-fit'

export const modelFitPolicySchema = z.enum(['log', 'refuse', 'off']).meta({
  title: 'ModelFitPolicy',
  description:
    'What happens to a load that does not fit: `log` loads it anyway and logs the answer, `refuse` stops it, `off` skips the check.'
})

export const modelFitStrategySchema = z.enum(['use-free-memory', 'use-total-memory']).meta({
  title: 'ModelFitStrategy',
  description:
    'The memory models are measured against: what is free right now, or all the memory the device has.'
})

export const modelFitReserveBytesSchema = z
  .number()
  .int()
  .nonnegative()
  .describe(
    'The memory to keep free in every memory pool, in bytes. Each pool may take the figure `strategy` picks, minus this. llama.cpp keeps the same amount free when it places a model. Unset, each pool keeps the smaller of 1 GiB and 10% of that figure.'
  )

const modelFitCheckFields = {
  strategy: modelFitStrategySchema.optional(),
  reserveBytes: modelFitReserveBytesSchema.optional()
}

export const modelFitCheckInputSchema = z.strictObject(modelFitCheckFields)

export const loadModelFitSchema = z
  .strictObject({ policy: modelFitPolicySchema.optional(), ...modelFitCheckFields })
  .meta({
    title: 'LoadModelFit',
    description:
      "The fit check before this load: what a load that does not fit does, and how fit is judged. Each key set here replaces the config's `modelFit` value for this call."
  })

export const modelFitConfigSchema = z
  .strictObject({
    policy: modelFitPolicySchema.optional(),
    ...modelFitCheckFields,
    stubBudgetMs: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "How long `assessModelFit` waits for a model's registry description, in milliseconds. Past it, that model's answer is `unknown`."
      )
  })
  .meta({ title: 'ModelFitConfig' })

export const modelFitSettingsSchema = z
  .strictObject({
    strategy: modelFitStrategySchema,
    reserveBytes: modelFitReserveBytesSchema.optional()
  })
  .meta({ title: 'ModelFitSettings' })

export type ModelFitPolicy = z.infer<typeof modelFitPolicySchema>
export type ModelFitStrategy = z.infer<typeof modelFitStrategySchema>
export type ModelFitCheckInput = z.infer<typeof modelFitCheckInputSchema>
export type LoadModelFit = z.infer<typeof loadModelFitSchema>
export type ModelFitConfig = z.infer<typeof modelFitConfigSchema>
export type ModelFitSettings = z.infer<typeof modelFitSettingsSchema>

export const DEFAULT_MODEL_FIT_POLICY: ModelFitPolicy = 'log'

export const DEFAULT_MODEL_FIT_SETTINGS: ModelFitSettings = { strategy: 'use-free-memory' }

/** The most an unset reserve keeps free in a pool: llama.cpp's own default per device. */
export const DEFAULT_RESERVE_CAP_BYTES = 1024 * 1024 * 1024

const DEFAULT_RESERVE_SHARE = 0.1

/** The reserve a pool keeps when `reserveBytes` is unset. */
export function defaultReserveBytes(base: number): number {
  return Math.min(DEFAULT_RESERVE_CAP_BYTES, Math.floor(base * DEFAULT_RESERVE_SHARE))
}

export const DEFAULT_FIT_STUB_BUDGET_MS = 40_000

export function resolveModelFitSettings(
  perCall: ModelFitCheckInput | undefined,
  configured: ModelFitCheckInput | undefined
): ModelFitSettings {
  const reserveBytes = perCall?.reserveBytes ?? configured?.reserveBytes
  return {
    strategy: perCall?.strategy ?? configured?.strategy ?? DEFAULT_MODEL_FIT_SETTINGS.strategy,
    ...(reserveBytes !== undefined && { reserveBytes })
  }
}

export function resolveModelFitPolicy(
  perCall: ModelFitPolicy | undefined,
  configured: ModelFitPolicy | undefined
): ModelFitPolicy {
  return perCall ?? configured ?? DEFAULT_MODEL_FIT_POLICY
}

export function runsProbe(policy: ModelFitPolicy): boolean {
  return policy !== 'off'
}

export function refusesLoad(policy: ModelFitPolicy, verdict: ModelFitVerdict | undefined): boolean {
  return policy === 'refuse' && verdict === 'does-not-fit'
}

export function deprecatedKeyWarning(key: string, replacement: string): string {
  return `"${key}" is deprecated. Use "${replacement}".`
}

export interface WithDeprecatedKeys<T> {
  modelFit: T | undefined
  warnings: string[]
}

export function loadFitWithDeprecatedKeys(options: {
  modelFit?: LoadModelFit | undefined
  modelFitPolicy?: ModelFitPolicy | undefined
}): WithDeprecatedKeys<LoadModelFit> {
  const { modelFit, modelFitPolicy } = options
  if (modelFitPolicy === undefined) return { modelFit, warnings: [] }
  return {
    modelFit: { policy: modelFitPolicy, ...modelFit },
    warnings: [deprecatedKeyWarning('modelFitPolicy', 'modelFit.policy')]
  }
}

export function configFitWithDeprecatedKeys(config: {
  modelFit?: ModelFitConfig | undefined
  modelFitPolicy?: ModelFitPolicy | undefined
  fitStubBudgetMs?: number | undefined
}): WithDeprecatedKeys<ModelFitConfig> {
  const { modelFit, modelFitPolicy, fitStubBudgetMs } = config
  const warnings = [
    ...(modelFitPolicy !== undefined
      ? [deprecatedKeyWarning('modelFitPolicy', 'modelFit.policy')]
      : []),
    ...(fitStubBudgetMs !== undefined
      ? [deprecatedKeyWarning('fitStubBudgetMs', 'modelFit.stubBudgetMs')]
      : [])
  ]
  if (warnings.length === 0) return { modelFit, warnings }
  return {
    modelFit: {
      ...(modelFitPolicy !== undefined && { policy: modelFitPolicy }),
      ...(fitStubBudgetMs !== undefined && { stubBudgetMs: fitStubBudgetMs }),
      ...modelFit
    },
    warnings
  }
}
