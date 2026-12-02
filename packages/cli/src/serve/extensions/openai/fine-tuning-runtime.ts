import { rm } from 'node:fs/promises'
import {
  finetune,
  type FinetuneHandle,
  type FinetuneResult,
  type FinetuneRunParams,
  type FinetuneStopParams
} from '@qvac/sdk'
import type { QvacContext } from '@/serve/core/context'
import type { FineTuningJob } from '@/serve/extensions/openai/fine-tuning-jobs-store'

const STOP_SETTLE_MS = 30_000

export interface FineTuningOperations {
  run: (params: FinetuneRunParams) => FinetuneHandle
  control: (params: FinetuneStopParams) => Promise<FinetuneResult>
}

const SDK_OPERATIONS: FineTuningOperations = {
  run: (params) => finetune(params),
  control: (params) => finetune(params)
}

export function fineTuningOperations(ctx: QvacContext): FineTuningOperations {
  return ctx.extensions.openai?.fineTuningOverride ?? SDK_OPERATIONS
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function removeJobDir(ctx: QvacContext, job: FineTuningJob): Promise<void> {
  for (const fileId of job.result_files) ctx.files.remove(fileId)
  await rm(job.dir, { recursive: true, force: true }).catch((err: unknown) => {
    ctx.logger.debug(`  fine_tuning job=${job.id} cleanup failed: ${errorMessage(err)}`)
  })
}

export async function settled(run: Promise<void> | null, ms: number): Promise<void> {
  if (run === null) return
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    run,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    })
  ])
  clearTimeout(timer)
}

/**
 * Stops a job's training and drops its files. Used by cancel, eviction and
 * shutdown; never throws. Waits up to `waitMs` for the trainer to stop.
 */
export async function tearDownFineTuningJob(
  ctx: QvacContext,
  job: FineTuningJob,
  waitMs = STOP_SETTLE_MS
): Promise<void> {
  const running = job.run
  if (running !== null) {
    try {
      await fineTuningOperations(ctx).control({ modelId: job.sdkModelId, operation: 'cancel' })
    } catch (err) {
      ctx.logger.debug(`  fine_tuning job=${job.id} cancel failed: ${errorMessage(err)}`)
    }
    await settled(running, waitMs)
  }
  await removeJobDir(ctx, job)
}
