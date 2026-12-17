import type * as sdk from '@qvac/sdk'
import type { DecideFn } from '@/serve/extensions/openai/adapters/decisions'
import type { QvacContext } from '@/serve/core/context'
import { createResponsesStore } from '@/serve/extensions/openai/adapters/responses-store'
import {
  createRagBackend,
  vectorStoreDirFor,
  type RagBackend
} from '@/serve/extensions/openai/adapters/rag-backend'
import { createVectorStoresStore } from '@/serve/core/stores/vector-stores'
import type { VectorStoresStore } from '@/serve/core/stores/vector-stores'
import type { ResponsesStore } from '@/serve/extensions/openai/adapters/responses-store'
import { createVideoJobsStore } from '@/serve/extensions/openai/video-jobs-store'
import type { VideoJobsStore } from '@/serve/extensions/openai/video-jobs-store'
import { tearDownJob } from '@/serve/extensions/openai/routes/videos'
import { probeFfmpegAvailable } from '@/serve/lib/video-transcode'
import {
  createFineTuningJobsStore,
  type FineTuningJobsStore
} from '@/serve/extensions/openai/fine-tuning-jobs-store'
import {
  tearDownFineTuningJob,
  type FineTuningOperations
} from '@/serve/extensions/openai/fine-tuning-runtime'
import { sdkCommand } from '@/cli/command-name'

export interface OpenAIState {
  responsesStore: ResponsesStore
  vectorStores: VectorStoresStore
  ragBackend: RagBackend
  videoJobsStore: VideoJobsStore
  fineTuningJobs: FineTuningJobsStore
  /** Set at server start: `true` when `ffmpeg` is on PATH (probed once).
   * Gates both video MP4 transcoding and audio mp3/opus/aac/flac encoding. */
  ffmpegAvailable: boolean
  decideOverride?: DecideFn
  /** Test seam — overrides `getLoadedModelInfo()` from `@qvac/sdk` when set. */
  getLoadedModelInfoOverride?: typeof sdk.getLoadedModelInfo
  transcribeOverride?: (
    opts: Parameters<typeof sdk.transcribe>[0]
  ) => Promise<string | sdk.TranscribeSegment[]> & { requestId: string }
  /** Test seam — overrides `completion()` from `@qvac/sdk` when set. */
  completionOverride?: typeof sdk.completion
  /** Test seam — overrides `textToSpeechStream()` from `@qvac/sdk` when set. */
  textToSpeechStreamOverride?: typeof sdk.textToSpeechStream
  /** Test seam — overrides `diffusion()` from `@qvac/sdk` when set. */
  diffusionOverride?: typeof sdk.diffusion
  /** Test seam — overrides `video()` from `@qvac/sdk` when set. */
  videoOverride?: typeof sdk.video
  /** Test seam — overrides `embedBatch()` from `@qvac/sdk` for the attach input-limit probe when set. */
  embedBatchOverride?: typeof sdk.embedBatch
  /** Test seam — overrides `cancel()` from `@qvac/sdk` when set. */
  cancelOverride?: typeof sdk.cancel
  /** Test seam — overrides `finetune()` from `@qvac/sdk` when set. */
  fineTuningOverride?: FineTuningOperations
  /** Test seam — overrides the 30 s pause deadline when set. */
  fineTuningPauseMsOverride?: number
}

declare module '@/serve/core/context' {
  interface ServeExtensionState {
    openai: OpenAIState
  }
}

export interface OpenAIExtensionOptions {
  decideOverride?: DecideFn
  getLoadedModelInfoOverride?: OpenAIState['getLoadedModelInfoOverride']
  transcribeOverride?: OpenAIState['transcribeOverride']
  /** Test seam — where vector stores keep their data. */
  vectorStoreDir?: string
}

export function openaiState(ctx: QvacContext): OpenAIState {
  const state = ctx.extensions.openai
  if (state === undefined) {
    throw new Error('The openai extension is not mounted.')
  }
  return state
}

export async function createOpenAIState(
  ctx: QvacContext,
  options: OpenAIExtensionOptions | undefined
): Promise<OpenAIState> {
  const { logger } = ctx

  const ffmpegAvailable = await probeFfmpegAvailable()
  if (!ffmpegAvailable) {
    logger.warn(
      `ffmpeg not on PATH — /v1/videos/{id}/content defaults to video/avi and /v1/audio/speech rejects mp3/opus/aac/flac. Install ffmpeg to serve those. See: ${sdkCommand('doctor')}`
    )
  }

  // `onEvict` reaches this state back through `ctx`, which only holds it once
  // setup returns. The closure runs lazily (only when the store actually
  // evicts), by which point the slot is populated.
  const state: OpenAIState = {
    responsesStore: createResponsesStore(),
    vectorStores: createVectorStoresStore(),
    ragBackend: createRagBackend({
      dir: options?.vectorStoreDir ?? vectorStoreDirFor(ctx.serveConfig.cacheDirectory)
    }),
    videoJobsStore: createVideoJobsStore({
      onEvict: (job, reason) => {
        logger.warn(`video job evicted id=${job.id} reason=${reason} status=${job.status}`)
        tearDownJob(ctx, job)
      }
    }),
    fineTuningJobs: createFineTuningJobsStore({
      onEvict: (job, reason) => {
        logger.warn(`fine-tuning job evicted id=${job.id} reason=${reason} status=${job.status}`)
        void tearDownFineTuningJob(ctx, job)
      }
    }),
    ffmpegAvailable,
    ...(options?.decideOverride !== undefined ? { decideOverride: options.decideOverride } : {}),
    ...(options?.getLoadedModelInfoOverride !== undefined
      ? { getLoadedModelInfoOverride: options.getLoadedModelInfoOverride }
      : {}),
    ...(options?.transcribeOverride !== undefined
      ? { transcribeOverride: options.transcribeOverride }
      : {})
  }

  return state
}

export function openaiBanners(state: OpenAIState): string[] {
  return [
    state.responsesStore.bannerLine(),
    state.videoJobsStore.bannerLine(),
    state.fineTuningJobs.bannerLine()
  ]
}
