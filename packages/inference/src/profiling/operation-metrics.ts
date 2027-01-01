/**
 * Declarative extraction of operation-level metrics from request/response data.
 * Used by operation wrappers to capture handler-specific profiling events.
 */

import {
  type CompletionStats,
  type OCRStats,
  type TranslationStats,
  type TranscribeStats,
  type EmbedStats,
  type ObjectPoseStats,
  type TtsStats,
  type DiffusionStats,
  type VideoStats,
  type WorldSceneStats,
  type WorldStepStats
} from '@/schemas/index'
import { readModelExecutionMs } from '@/profiling/model-execution'
import type { ProfilingEvent, ProfilingEventKind } from '@/profiling/types'
import type { LoadModelProfilingMeta, DownloadStats } from '@/handlers/load-model/types'
import { readBackendDiagnostics } from '@/profiling/backend-diagnostics'

export type MetricExtractor<T> = (data: T) => Record<string, number> | undefined

export type TagExtractor<T> = (data: T) => Record<string, string> | undefined

export interface OperationMetricsConfig<TRequest = unknown, TResponse = unknown> {
  op: string
  kind: ProfilingEventKind
  fromRequest?: MetricExtractor<TRequest>
  fromFinalChunk?: MetricExtractor<TResponse>
  fromResult?: MetricExtractor<TResponse>
  getTags?: (request: TRequest) => Record<string, string>
  getTagsFromResult?: TagExtractor<TResponse>
}

const metricsRegistry = new Map<string, OperationMetricsConfig>()

export interface DownloadAssetProfilingMeta {
  sourceType?: string
  downloadStats?: DownloadStats
  totalDownloadTimeMs?: number
}

interface DownloadStatsShape {
  downloadTimeMs?: number
  totalBytesDownloaded?: number
  downloadSpeedBps?: number
}

type ResponseWithProfilingMeta<T> = { __profilingMeta?: T }

function extractDownloadStatsGauges(
  stats: DownloadStatsShape | undefined,
  gauges: Record<string, number>
): void {
  if (stats?.downloadTimeMs !== undefined) {
    gauges['downloadTime'] = stats.downloadTimeMs
  }
  if (stats?.totalBytesDownloaded !== undefined) {
    gauges['totalBytesDownloaded'] = stats.totalBytesDownloaded
  }
  if (stats?.downloadSpeedBps !== undefined) {
    gauges['downloadSpeedBps'] = stats.downloadSpeedBps
  }
}

export function registerOperationMetrics<TRequest, TResponse>(
  config: OperationMetricsConfig<TRequest, TResponse>
): void {
  metricsRegistry.set(config.op, config as OperationMetricsConfig)
}

export function buildOperationEvent(
  op: string,
  profileId: string,
  ts: number,
  executionMs: number,
  request?: unknown,
  finalResponse?: unknown,
  ttfb?: number
): ProfilingEvent | undefined {
  const config = metricsRegistry.get(op)
  const backend = readBackendDiagnostics(finalResponse)
  if (!config) {
    const event: ProfilingEvent = {
      ts,
      op,
      kind: 'handler',
      profileId,
      ms: executionMs
    }
    if (backend) event.backend = backend
    return event
  }

  const gauges: Record<string, number> = {}

  if (ttfb !== undefined) {
    gauges['ttfb'] = ttfb
  }

  if (config.fromRequest && request) {
    const extracted = config.fromRequest(request)
    if (extracted) Object.assign(gauges, extracted)
  }

  if (config.fromFinalChunk && finalResponse) {
    const extracted = config.fromFinalChunk(finalResponse)
    if (extracted) Object.assign(gauges, extracted)
  }

  if (config.fromResult && finalResponse) {
    const extracted = config.fromResult(finalResponse)
    if (extracted) Object.assign(gauges, extracted)
  }

  const requestTags = config.getTags?.(request)
  // A handler that threw has no response; its event carries request tags only.
  const resultTags = finalResponse ? config.getTagsFromResult?.(finalResponse) : undefined
  const tags = { ...requestTags, ...resultTags }

  const hasGauges = Object.keys(gauges).length > 0
  const hasTags = Object.keys(tags).length > 0

  const event: ProfilingEvent = {
    ts,
    op: config.op,
    kind: config.kind,
    profileId,
    ms: executionMs
  }

  if (hasGauges) {
    event.gauges = gauges
  }
  if (backend) {
    event.backend = backend
  }
  if (hasTags) {
    event.tags = tags
  }

  return event
}

registerOperationMetrics<{ modelId?: string }, { stats?: CompletionStats }>({
  op: 'completionStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    if (res.stats?.timeToFirstToken !== undefined) {
      gauges['timeToFirstToken'] = res.stats.timeToFirstToken
    }
    if (res.stats?.tokensPerSecond !== undefined) {
      gauges['tokensPerSecond'] = res.stats.tokensPerSecond
    }
    if (res.stats?.cacheTokens !== undefined) gauges['cacheTokens'] = res.stats.cacheTokens
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: TranslationStats }>({
  op: 'translate',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    // Common stats
    if (res.stats?.totalTime !== undefined) gauges['totalTime'] = res.stats.totalTime
    if (res.stats?.totalTokens !== undefined) gauges['totalTokens'] = res.stats.totalTokens
    if (res.stats?.tokensPerSecond !== undefined) {
      gauges['tokensPerSecond'] = res.stats.tokensPerSecond
    }
    if (res.stats?.timeToFirstToken !== undefined) {
      gauges['timeToFirstToken'] = res.stats.timeToFirstToken
    }
    // NMT-specific
    if (res.stats?.decodeTime !== undefined) gauges['decodeTime'] = res.stats.decodeTime
    if (res.stats?.encodeTime !== undefined) gauges['encodeTime'] = res.stats.encodeTime
    // LLM-specific
    if (res.stats?.cacheTokens !== undefined) gauges['cacheTokens'] = res.stats.cacheTokens
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: TranscribeStats }>({
  op: 'transcribeStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    // Common stats
    if (res.stats?.audioDuration !== undefined) gauges['audioDuration'] = res.stats.audioDuration
    if (res.stats?.realTimeFactor !== undefined) gauges['realTimeFactor'] = res.stats.realTimeFactor
    if (res.stats?.tokensPerSecond !== undefined) {
      gauges['tokensPerSecond'] = res.stats.tokensPerSecond
    }
    if (res.stats?.totalTokens !== undefined) gauges['totalTokens'] = res.stats.totalTokens
    if (res.stats?.totalSegments !== undefined) gauges['totalSegments'] = res.stats.totalSegments
    // whisper-specific timings
    if (res.stats?.whisperEncodeTime !== undefined) {
      gauges['whisperEncodeTime'] = res.stats.whisperEncodeTime
    }
    if (res.stats?.whisperDecodeTime !== undefined) {
      gauges['whisperDecodeTime'] = res.stats.whisperDecodeTime
    }
    // parakeet-specific timings
    if (res.stats?.encoderTime !== undefined) gauges['encoderTime'] = res.stats.encoderTime
    if (res.stats?.decoderTime !== undefined) gauges['decoderTime'] = res.stats.decoderTime
    if (res.stats?.melSpecTime !== undefined) gauges['melSpecTime'] = res.stats.melSpecTime
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

// BCI runs on the same whisper.cpp decoder as the whisper ASR engine, so it
// reports that engine's stage timings plus its own window counters. The
// streaming variant gets no stats from the addon — only the timing.
function bciGauges(res: { stats?: TranscribeStats }): Record<string, number> {
  const gauges: Record<string, number> = {}
  const modelExecMs = readModelExecutionMs(res)
  if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
  if (res.stats?.tokensPerSecond !== undefined) {
    gauges['tokensPerSecond'] = res.stats.tokensPerSecond
  }
  if (res.stats?.totalTokens !== undefined) gauges['totalTokens'] = res.stats.totalTokens
  if (res.stats?.totalSegments !== undefined) gauges['totalSegments'] = res.stats.totalSegments
  // No totalTime gauge: the addon reports it in seconds while every other
  // producer of this gauge uses ms. totalWallMs is the same measurement in ms.
  if (res.stats?.totalWallMs !== undefined) gauges['totalWallMs'] = res.stats.totalWallMs
  if (res.stats?.processCalls !== undefined) gauges['processCalls'] = res.stats.processCalls
  if (res.stats?.whisperEncodeTime !== undefined) {
    gauges['whisperEncodeTime'] = res.stats.whisperEncodeTime
  }
  if (res.stats?.whisperDecodeTime !== undefined) {
    gauges['whisperDecodeTime'] = res.stats.whisperDecodeTime
  }
  if (res.stats?.whisperSampleMs !== undefined) {
    gauges['whisperSampleMs'] = res.stats.whisperSampleMs
  }
  if (res.stats?.whisperBatchdMs !== undefined) {
    gauges['whisperBatchdMs'] = res.stats.whisperBatchdMs
  }
  if (res.stats?.whisperPromptMs !== undefined) {
    gauges['whisperPromptMs'] = res.stats.whisperPromptMs
  }
  return gauges
}

registerOperationMetrics<{ modelId?: string }, { stats?: TranscribeStats }>({
  op: 'bciTranscribe',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges = bciGauges(res)
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: TranscribeStats }>({
  op: 'bciTranscribeStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges = bciGauges(res)
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: TtsStats }>({
  op: 'textToSpeech',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    if (res.stats?.audioDuration !== undefined) gauges['audioDuration'] = res.stats.audioDuration
    if (res.stats?.totalSamples !== undefined) gauges['totalSamples'] = res.stats.totalSamples
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

// Duplex sibling of `textToSpeech`. Server emits the same `TtsStats` on the
// final chunk (via `collectTtsStats`), so the gauge set mirrors the
// non-streaming path; without registering here, sessions would silently
// skip `modelExecutionTime` / `audioDuration` / `totalSamples` metrics.
registerOperationMetrics<{ modelId?: string }, { stats?: TtsStats }>({
  op: 'textToSpeechStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    if (res.stats?.audioDuration !== undefined) gauges['audioDuration'] = res.stats.audioDuration
    if (res.stats?.totalSamples !== undefined) gauges['totalSamples'] = res.stats.totalSamples
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

for (const op of ['embed', 'embedBatch']) {
  registerOperationMetrics<{ modelId?: string }, { stats?: EmbedStats }>({
    op,
    kind: 'handler',
    getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
    fromResult: (res) => {
      const gauges: Record<string, number> = {}
      const modelExecMs = readModelExecutionMs(res)
      if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
      if (res.stats?.totalTime !== undefined) gauges['totalTime'] = res.stats.totalTime
      if (res.stats?.tokensPerSecond !== undefined) {
        gauges['tokensPerSecond'] = res.stats.tokensPerSecond
      }
      if (res.stats?.totalTokens !== undefined) gauges['totalTokens'] = res.stats.totalTokens
      return Object.keys(gauges).length > 0 ? gauges : undefined
    }
  })
}

for (const op of ['estimateDisparity', 'segmentImage', 'ground3D'] as const) {
  registerOperationMetrics<{ modelId?: string }, { stats?: { totalTime?: number } }>({
    op,
    kind: 'handler',
    getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
    fromResult: (res) => {
      const gauges: Record<string, number> = {}
      const modelExecMs = readModelExecutionMs(res)
      if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
      if (res.stats?.totalTime !== undefined) gauges['totalTime'] = res.stats.totalTime
      return Object.keys(gauges).length > 0 ? gauges : undefined
    }
  })
}

registerOperationMetrics<{ modelId?: string }, { stats?: ObjectPoseStats }>({
  op: 'estimateObjectPose',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromResult: (res) => {
    const gauges: Record<string, number> = {}
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    if (res.stats?.totalTime !== undefined) gauges['totalTime'] = res.stats.totalTime
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: OCRStats }>({
  op: 'ocrStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    const gauges: Record<string, number> = {}
    if (res.stats?.detectionTime !== undefined) gauges['detectionTime'] = res.stats.detectionTime
    if (res.stats?.recognitionTime !== undefined) {
      gauges['recognitionTime'] = res.stats.recognitionTime
    }
    if (res.stats?.totalTime !== undefined) gauges['totalTime'] = res.stats.totalTime
    const modelExecMs = readModelExecutionMs(res)
    if (modelExecMs !== undefined) gauges['modelExecutionTime'] = modelExecMs
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: DiffusionStats }>({
  op: 'diffusionStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    if (!res.stats) return undefined
    const gauges: Record<string, number> = {}
    if (res.stats.generationMs !== undefined) gauges['generationMs'] = res.stats.generationMs
    if (res.stats.conditionerMs !== undefined) gauges['conditionerMs'] = res.stats.conditionerMs
    if (res.stats.denoiseMs !== undefined) gauges['denoiseMs'] = res.stats.denoiseMs
    if (res.stats.vaeMs !== undefined) gauges['vaeMs'] = res.stats.vaeMs
    if (res.stats.postProcessMs !== undefined) gauges['postProcessMs'] = res.stats.postProcessMs
    if (res.stats.stepsPerSecond !== undefined) gauges['stepsPerSecond'] = res.stats.stepsPerSecond
    if (res.stats.totalSteps !== undefined) gauges['totalSteps'] = res.stats.totalSteps
    if (res.stats.totalImages !== undefined) gauges['totalImages'] = res.stats.totalImages
    if (res.stats.totalPixels !== undefined) gauges['totalPixels'] = res.stats.totalPixels
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: VideoStats }>({
  op: 'videoStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    if (!res.stats) return undefined
    const gauges: Record<string, number> = {}
    if (res.stats.generationMs !== undefined) gauges['generationMs'] = res.stats.generationMs
    if (res.stats.conditionerMs !== undefined) gauges['conditionerMs'] = res.stats.conditionerMs
    if (res.stats.denoiseMs !== undefined) gauges['denoiseMs'] = res.stats.denoiseMs
    if (res.stats.vaeMs !== undefined) gauges['vaeMs'] = res.stats.vaeMs
    if (res.stats.postProcessMs !== undefined) gauges['postProcessMs'] = res.stats.postProcessMs
    if (res.stats.stepsPerSecond !== undefined) gauges['stepsPerSecond'] = res.stats.stepsPerSecond
    if (res.stats.totalSteps !== undefined) gauges['totalSteps'] = res.stats.totalSteps
    if (res.stats.totalVideos !== undefined) gauges['totalVideos'] = res.stats.totalVideos
    if (res.stats.totalVideoFrames !== undefined) {
      gauges['totalVideoFrames'] = res.stats.totalVideoFrames
    }
    if (res.stats.videoFrames !== undefined) gauges['videoFrames'] = res.stats.videoFrames
    if (res.stats.fps !== undefined) gauges['fps'] = res.stats.fps
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: WorldStepStats }>({
  op: 'worldStepStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    if (!res.stats) return undefined
    const gauges: Record<string, number> = {}
    if (res.stats.modelLoadMs !== undefined) gauges['modelLoadMs'] = res.stats.modelLoadMs
    if (res.stats.stepMs !== undefined) gauges['stepMs'] = res.stats.stepMs
    if (res.stats.totalStepMs !== undefined) gauges['totalStepMs'] = res.stats.totalStepMs
    if (res.stats.totalSteps !== undefined) gauges['totalSteps'] = res.stats.totalSteps
    if (res.stats.totalFrames !== undefined) gauges['totalFrames'] = res.stats.totalFrames
    if (res.stats.frames !== undefined) gauges['frames'] = res.stats.frames
    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})

registerOperationMetrics<{ modelId?: string }, { stats?: WorldSceneStats }>({
  op: 'worldSceneStream',
  kind: 'handler',
  getTags: (req) => (req.modelId ? { modelId: req.modelId } : {}),
  fromFinalChunk: (res) => {
    if (res.stats?.sceneCreateMs === undefined) return undefined
    return { sceneCreateMs: res.stats.sceneCreateMs }
  }
})

registerOperationMetrics<{ modelId?: string; handler?: string }, unknown>({
  op: 'pluginInvoke',
  kind: 'handler',
  getTags: (req) => {
    const tags: Record<string, string> = {}
    if (req.modelId) tags['modelId'] = req.modelId
    if (req.handler) tags['handler'] = req.handler
    return tags
  }
})

registerOperationMetrics<{ modelId?: string; handler?: string }, unknown>({
  op: 'pluginInvokeStream',
  kind: 'handler',
  getTags: (req) => {
    const tags: Record<string, string> = {}
    if (req.modelId) tags['modelId'] = req.modelId
    if (req.handler) tags['handler'] = req.handler
    return tags
  }
})

registerOperationMetrics<{ modelType?: string }, ResponseWithProfilingMeta<LoadModelProfilingMeta>>(
  {
    op: 'loadModel',
    kind: 'handler',
    getTags: (req) => (req.modelType ? { modelType: req.modelType } : {}),
    getTagsFromResult: (res) => {
      const sourceType = res.__profilingMeta?.sourceType
      return sourceType ? { sourceType } : undefined
    },
    fromResult: (res) => {
      const meta = res.__profilingMeta
      if (!meta) return undefined

      const gauges: Record<string, number> = {}
      extractDownloadStatsGauges(meta.downloadStats, gauges)

      if (meta.modelInitializationTimeMs !== undefined) {
        gauges['modelInitializationTime'] = meta.modelInitializationTimeMs
      }
      if (meta.totalLoadTimeMs !== undefined) {
        gauges['totalLoadTime'] = meta.totalLoadTimeMs
      }

      return Object.keys(gauges).length > 0 ? gauges : undefined
    }
  }
)

registerOperationMetrics<unknown, ResponseWithProfilingMeta<DownloadAssetProfilingMeta>>({
  op: 'downloadAsset',
  kind: 'handler',
  getTagsFromResult: (res) => {
    const sourceType = res.__profilingMeta?.sourceType
    return sourceType ? { sourceType } : undefined
  },
  fromResult: (res) => {
    const meta = res.__profilingMeta
    if (!meta) return undefined

    const gauges: Record<string, number> = {}
    extractDownloadStatsGauges(meta.downloadStats, gauges)

    if (meta.totalDownloadTimeMs !== undefined) {
      gauges['totalDownloadTime'] = meta.totalDownloadTimeMs
    }

    return Object.keys(gauges).length > 0 ? gauges : undefined
  }
})
