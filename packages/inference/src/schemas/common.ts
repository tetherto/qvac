import {
  startRpcServerRequestSchema,
  startRpcServerResponseSchema,
  stopRpcServerRequestSchema,
  stopRpcServerResponseSchema,
  discoverRpcServersRequestSchema,
  discoverRpcServersResponseSchema
} from '@/schemas/rpc-server'
import { z } from 'zod'
import type { AbortSignalLike } from '@/schemas/abort-signal'
import { perCallProfilingSchema } from '@/schemas/profiling'
import { requestDeadlineSchema } from '@/schemas/deadlines'
import { heartbeatRequestSchema, heartbeatResponseSchema } from '@/schemas/heartbeat'
import {
  getRuntimeCapabilitiesRequestSchema,
  getRuntimeCapabilitiesResponseSchema
} from '@/schemas/capabilities'
import {
  getReadinessRequestSchema,
  getReadinessResponseSchema,
  watchReadinessRequestSchema,
  watchReadinessResponseSchema
} from '@/schemas/readiness'
import {
  openSessionRequestSchema,
  openSessionResponseSchema,
  closeSessionRequestSchema,
  closeSessionResponseSchema
} from '@/schemas/session'
import {
  mintSessionTokenRequestSchema,
  mintSessionTokenResponseSchema
} from '@/schemas/session-endpoint'
import {
  completionOrchestrateRequestSchema,
  completionOrchestrateResponseSchema,
  completionStreamRequestSchema,
  completionStreamResponseSchema
} from '@/schemas/completion-stream'
import {
  batchCompletionStreamRequestSchema,
  batchCompletionStreamResponseSchema
} from '@/schemas/batch-completion-stream'
import {
  loadModelRequestSchema,
  loadModelResponseSchema,
  modelProgressUpdateSchema
} from '@/schemas/load-model'
import { downloadAssetRequestSchema, downloadAssetResponseSchema } from '@/schemas/download-asset'
import {
  unloadModelRequestSchema,
  unloadModelResponseSchema,
  deleteCacheRequestSchema,
  deleteCacheResponseSchema,
  cleanupStorageRequestSchema,
  cleanupStorageResponseSchema
} from '@/schemas/model-ops'
import {
  seedModelRequestSchema,
  seedModelResponseSchema,
  stopSeedingRequestSchema,
  stopSeedingResponseSchema,
  getSeedingStatusRequestSchema,
  getSeedingStatusResponseSchema
} from '@/schemas/seeding'
import {
  transcribeRequestSchema,
  transcribeResponseSchema,
  transcribeStreamRequestSchema,
  transcribeStreamResponseSchema
} from '@/schemas/transcription'
import {
  bciTranscribeRequestSchema,
  bciTranscribeResponseSchema,
  bciTranscribeStreamRequestSchema,
  bciTranscribeStreamResponseSchema
} from '@/schemas/bci'
import {
  embedRequestSchema,
  embedResponseSchema,
  embedBatchRequestSchema,
  embedBatchResponseSchema
} from '@/schemas/embed'
import { cancelRequestSchema, cancelResponseSchema } from '@/schemas/cancel'
import { translateRequestSchema, translateResponseSchema } from '@/schemas/translate'
import { loggingStreamRequestSchema, loggingStreamResponseSchema } from '@/schemas/logging-stream'
import {
  ttsRequestSchema,
  ttsResponseSchema,
  textToSpeechStreamRequestSchema,
  textToSpeechStreamResponseSchema
} from '@/schemas/text-to-speech'
import { errorResponseSchema } from '@/schemas/error'
import { vectorIndexRequestSchema, vectorIndexResponseSchema } from '@/schemas/vector-index'
import {
  getModelInfoRequestSchema,
  getModelInfoResponseSchema,
  getLoadedModelInfoRequestSchema,
  getLoadedModelInfoResponseSchema
} from '@/schemas/model-info'
import {
  getSystemResourcesRequestSchema,
  getSystemResourcesResponseSchema
} from '@/schemas/system-resources'
import {
  getSessionUsageRequestSchema,
  getSessionUsageResponseSchema
} from '@/schemas/session-usage'
import {
  setHuggingFaceTokenRequestSchema,
  setHuggingFaceTokenResponseSchema
} from '@/schemas/hub-token'
import {
  assessModelFitRequestSchema,
  assessModelFitResponseSchema
} from '@/schemas/assess-model-fit'
import { ocrStreamRequestSchema, ocrStreamResponseSchema } from '@/schemas/ocr'
import {
  diffusionStreamRequestSchema,
  diffusionStreamResponseSchema,
  videoStreamRequestSchema,
  videoStreamResponseSchema,
  upscaleStreamRequestSchema,
  upscaleStreamResponseSchema,
  worldSceneStreamRequestSchema,
  worldSceneStreamResponseSchema,
  worldStepStreamRequestSchema,
  worldStepStreamResponseSchema
} from '@/schemas/sdcpp-config'
import {
  finetuneRequestSchema,
  finetuneResponseSchema,
  finetuneProgressResponseSchema
} from '@/schemas/finetune'
import {
  pluginInvokeRequestSchema,
  pluginInvokeResponseSchema,
  pluginInvokeStreamRequestSchema,
  pluginInvokeStreamResponseSchema
} from '@/schemas/plugin'
import {
  modelRegistryListRequestSchema,
  modelRegistryListResponseSchema,
  modelRegistrySearchRequestSchema,
  modelRegistrySearchResponseSchema,
  modelRegistryGetModelRequestSchema,
  modelRegistryGetModelResponseSchema
} from '@/schemas/registry'
import {
  suspendRequestSchema,
  suspendResponseSchema,
  resumeRequestSchema,
  resumeResponseSchema,
  stateRequestSchema,
  stateResponseSchema
} from '@/schemas/lifecycle'
import { decideRequestSchema, decideResponseSchema } from '@/schemas/decision'
import { rerankRequestSchema, rerankResponseSchema } from '@/schemas/rerank'
import { classifyRequestSchema, classifyResponseSchema } from '@/schemas/classification'
import {
  estimateDisparityRequestSchema,
  estimateDisparityResponseSchema
} from '@/schemas/stereo-depth'
import {
  estimateObjectPoseRequestSchema,
  estimateObjectPoseResponseSchema
} from '@/schemas/object-pose'
import {
  segmentImageRequestSchema,
  segmentImageResponseSchema
} from '@/schemas/instance-segmentation'
import { calcTokensRequestSchema, calcTokensResponseSchema } from '@/schemas/calc-tokens'
import {
  audioEditStreamRequestSchema,
  audioEditStreamResponseSchema,
  audioGenStreamRequestSchema,
  audioGenStreamResponseSchema,
  audioUnderstandRequestSchema,
  audioUnderstandResponseSchema
} from '@/schemas/audio-gen'

export const requestSchema = z.union([
  audioGenStreamRequestSchema,
  audioEditStreamRequestSchema,
  audioUnderstandRequestSchema,
  startRpcServerRequestSchema,
  stopRpcServerRequestSchema,
  discoverRpcServersRequestSchema,
  heartbeatRequestSchema,
  calcTokensRequestSchema,
  openSessionRequestSchema,
  closeSessionRequestSchema,
  mintSessionTokenRequestSchema,
  getSessionUsageRequestSchema,
  setHuggingFaceTokenRequestSchema,
  loadModelRequestSchema,
  downloadAssetRequestSchema,
  completionStreamRequestSchema,
  completionOrchestrateRequestSchema,
  batchCompletionStreamRequestSchema,
  unloadModelRequestSchema,
  transcribeRequestSchema,
  transcribeStreamRequestSchema,
  bciTranscribeRequestSchema,
  bciTranscribeStreamRequestSchema,
  loggingStreamRequestSchema,
  embedRequestSchema,
  embedBatchRequestSchema,
  translateRequestSchema,
  ttsRequestSchema,
  textToSpeechStreamRequestSchema,
  cancelRequestSchema,
  vectorIndexRequestSchema,
  deleteCacheRequestSchema,
  cleanupStorageRequestSchema,
  seedModelRequestSchema,
  stopSeedingRequestSchema,
  getSeedingStatusRequestSchema,
  getModelInfoRequestSchema,
  getLoadedModelInfoRequestSchema,
  getSystemResourcesRequestSchema,
  getRuntimeCapabilitiesRequestSchema,
  getReadinessRequestSchema,
  watchReadinessRequestSchema,
  assessModelFitRequestSchema,
  ocrStreamRequestSchema,
  diffusionStreamRequestSchema,
  videoStreamRequestSchema,
  upscaleStreamRequestSchema,
  worldSceneStreamRequestSchema,
  worldStepStreamRequestSchema,
  finetuneRequestSchema,
  pluginInvokeRequestSchema,
  pluginInvokeStreamRequestSchema,
  modelRegistryListRequestSchema,
  modelRegistrySearchRequestSchema,
  modelRegistryGetModelRequestSchema,
  suspendRequestSchema,
  resumeRequestSchema,
  stateRequestSchema,
  classifyRequestSchema,
  estimateDisparityRequestSchema,
  estimateObjectPoseRequestSchema,
  segmentImageRequestSchema,
  decideRequestSchema,
  rerankRequestSchema
])

export const responseSchema = z.discriminatedUnion('type', [
  audioGenStreamResponseSchema,
  audioEditStreamResponseSchema,
  audioUnderstandResponseSchema,
  startRpcServerResponseSchema,
  stopRpcServerResponseSchema,
  discoverRpcServersResponseSchema,
  heartbeatResponseSchema,
  calcTokensResponseSchema,
  openSessionResponseSchema,
  closeSessionResponseSchema,
  mintSessionTokenResponseSchema,
  getSessionUsageResponseSchema,
  setHuggingFaceTokenResponseSchema,
  loadModelResponseSchema,
  downloadAssetResponseSchema,
  completionStreamResponseSchema,
  completionOrchestrateResponseSchema,
  batchCompletionStreamResponseSchema,
  unloadModelResponseSchema,
  modelProgressUpdateSchema,
  transcribeResponseSchema,
  transcribeStreamResponseSchema,
  bciTranscribeResponseSchema,
  bciTranscribeStreamResponseSchema,
  loggingStreamResponseSchema,
  embedResponseSchema,
  embedBatchResponseSchema,
  translateResponseSchema,
  ttsResponseSchema,
  textToSpeechStreamResponseSchema,
  cancelResponseSchema,
  errorResponseSchema,
  vectorIndexResponseSchema,
  deleteCacheResponseSchema,
  cleanupStorageResponseSchema,
  seedModelResponseSchema,
  stopSeedingResponseSchema,
  getSeedingStatusResponseSchema,
  getModelInfoResponseSchema,
  getLoadedModelInfoResponseSchema,
  getSystemResourcesResponseSchema,
  getRuntimeCapabilitiesResponseSchema,
  getReadinessResponseSchema,
  watchReadinessResponseSchema,
  assessModelFitResponseSchema,
  ocrStreamResponseSchema,
  diffusionStreamResponseSchema,
  videoStreamResponseSchema,
  upscaleStreamResponseSchema,
  worldSceneStreamResponseSchema,
  worldStepStreamResponseSchema,
  finetuneResponseSchema,
  finetuneProgressResponseSchema,
  pluginInvokeResponseSchema,
  pluginInvokeStreamResponseSchema,
  modelRegistryListResponseSchema,
  modelRegistrySearchResponseSchema,
  modelRegistryGetModelResponseSchema,
  suspendResponseSchema,
  resumeResponseSchema,
  stateResponseSchema,
  classifyResponseSchema,
  estimateDisparityResponseSchema,
  estimateObjectPoseResponseSchema,
  segmentImageResponseSchema,
  decideResponseSchema,
  rerankResponseSchema
])

export type { AbortSignalLike }

export const rpcOptionsSchema = z.object({
  timeout: z
    .number()
    .min(100)
    .optional()
    .describe('Per-call RPC timeout in milliseconds; overrides the default for this request only.'),
  healthCheckTimeout: z
    .number()
    .min(100)
    .optional()
    .describe('Timeout in milliseconds for the health-check probe that precedes the RPC call.'),
  forceNewConnection: z
    .boolean()
    .optional()
    .describe('When `true`, skip any cached RPC connection and open a fresh one for this call.'),
  profiling: perCallProfilingSchema
    .optional()
    .describe(
      'Per-call profiler configuration; when present, overrides the global profiler settings for this request.'
    ),
  sessionId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Caller session to run this request as. Set by a session handle; the ' +
        'transport copies it onto the request body.'
    ),
  deadline: requestDeadlineSchema
    .optional()
    .describe(
      'Deadlines the runtime enforces for this call: `queueMs`, `idleMs`, `runMs` and, for ' +
        '`loadModel`, `loadMs`. Each value can shorten the value the runtime configuration ' +
        'sets for the same field, and never lengthens it. On expiry the call fails with ' +
        '`DeadlineExceededError`. The transport copies it onto the request body.'
    )
})

export type Request = z.input<typeof requestSchema>
export type Response = z.infer<typeof responseSchema>
export type RPCOptions = z.infer<typeof rpcOptionsSchema>

/** `signal` aborting ends the call and cancels its request on the worker. */
export type AbortableRPCOptions = RPCOptions & { signal?: AbortSignalLike }
