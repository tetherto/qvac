/**
 * Which models fit this machine, asked before downloading any weights. Each
 * engine's fitter reads the registry's weightless description of a model, so
 * nothing is fetched beyond tens of KB, loaded or reserved.
 *
 * Each model gets its own verdict and the memory it takes on each device, and
 * the set gets one verdict for all of them loaded together, with what it takes
 * from each memory pool and the memory available there. `unknown` is a valid
 * answer: show it as "can't say", never as "no".
 *
 * `strategy` and `reserveBytes` set how fit is judged. Left out, they come from
 * the config's `modelFit` group, and with no reserve set anywhere each pool
 * keeps the smaller of 1 GiB and 10% of its memory. This example keeps 10% of
 * the smallest free memory figure in every pool, read from `getSystemResources`.
 */

import {
  assessModelFit,
  getSystemResources,
  QWEN3_600M_INST_Q4,
  QWEN3_1_7B_INST_Q4,
  QWEN3_4B_INST_Q4_K_M,
  QWEN3_8B_INST_Q4_K_M,
  QWEN3_8_27B_MULTIMODAL_UD_Q8_K_XL
} from '@qvac/sdk'

// The fitter sizes the load as `loadModel` would run it, context included.
const CONTEXT_TOKENS = 8192

// A ladder ending well past what a laptop has, so one screen shows every verdict.
const CANDIDATES = [
  QWEN3_600M_INST_Q4,
  QWEN3_1_7B_INST_Q4,
  QWEN3_4B_INST_Q4_K_M,
  QWEN3_8B_INST_Q4_K_M,
  QWEN3_8_27B_MULTIMODAL_UD_Q8_K_XL
]

const RESERVE_SHARE = 0.1

const VERDICT_MARK: Record<string, string> = {
  fits: '✔',
  'does-not-fit': '✖',
  unknown: '?'
}

function gib(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

function valueOf(metric: { status: string; value?: number }): number | undefined {
  return metric.status === 'supported' ? metric.value : undefined
}

function difference(total: number | undefined, used: number | undefined): number | undefined {
  return total === undefined || used === undefined ? undefined : total - used
}

/**
 * 10% of the smallest free figure: main memory, or on iPhone and iPad what the
 * app may still take, and each GPU's own memory. Undefined when none is known.
 */
async function tenPercentReserve(): Promise<number | undefined> {
  const { sample } = await getSystemResources({ sample: true })
  if (!sample) return undefined

  const { memory } = sample
  const mainFree =
    valueOf(memory.processAvailableBytes) ??
    difference(valueOf(memory.totalBytes), valueOf(memory.usedBytes))
  const gpuFree =
    sample.gpus.status === 'supported'
      ? sample.gpus.value.map((gpu) =>
          difference(valueOf(gpu.memoryTotalBytes), valueOf(gpu.memoryUsedBytes))
        )
      : []

  const known = [mainFree, ...gpuFree].filter((bytes) => bytes !== undefined)
  if (known.length === 0) return undefined
  return Math.floor(Math.min(...known) * RESERVE_SHARE)
}

try {
  const reserveBytes = await tenPercentReserve()
  const result = await assessModelFit({
    models: CANDIDATES.map((model) => ({
      modelSrc: model,
      modelType: 'llamacpp-completion' as const,
      modelConfig: { ctxSize: CONTEXT_TOKENS }
    })),
    strategy: 'use-free-memory',
    ...(reserveBytes !== undefined && { reserveBytes })
  })

  console.log(`▸ Judged with ${result.settings.strategy}`)
  console.log(`▸ At ${CONTEXT_TOKENS} tokens of context, each model alone`)
  for (const [index, model] of result.models.entries()) {
    const candidate = CANDIDATES[index]!
    const size = gib(candidate.expectedSize).padStart(9)
    console.log(`  ${VERDICT_MARK[model.status]} ${candidate.name.padEnd(46)} ${size} on disk`)
    for (const device of model.devices) {
      console.log(`      ${device.name.padEnd(10)} ${gib(device.usedBytes).padStart(10)}`)
    }
  }

  console.log(`\n▸ All five loaded together: ${result.verdict}`)
  for (const pool of result.pools) {
    const available =
      pool.limitBytes === undefined || pool.reserveBytes === undefined
        ? 'available unknown'
        : `${gib(pool.limitBytes)} available, ${gib(pool.reserveBytes)} kept free`
    console.log(`  ${pool.id.padEnd(14)} needs ${gib(pool.usedBytes).padStart(10)}, ${available}`)
  }
  process.exit(0)
} catch (error) {
  console.error('✖', error)
  process.exit(1)
}
