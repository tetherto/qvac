// Public API exports only
export {
  batchCompletion,
  completion,
  deleteCache,
  cleanupStorage,
  type CleanupStorageParams,
  calcTokens,
  type CalcTokensClientParams,
  loadModel,
  mountBrowserFile,
  mountBrowserFiles,
  downloadAsset,
  heartbeat,
  unloadModel,
  type UnloadModelResult,
  transcribe,
  transcribeStream,
  bciTranscribe,
  bciTranscribeStream,
  embed,
  embedBatch,
  finetune,
  translate,
  cancel,
  createVectorIndex,
  loadVectorIndex,
  type VectorIndex,
  type VectorIndexOperation,
  textToSpeech,
  textToSpeechStream,
  getModelInfo,
  getLoadedModelInfo,
  startRpcServer,
  stopRpcServer,
  discoverRpcServers,
  getSystemResources,
  getRuntimeCapabilities,
  getReadiness,
  watchReadiness,
  assessModelFit,
  loggingStream,
  subscribeServerLogs,
  type ServerLogHandler,
  ocr,
  invokePlugin,
  invokePluginStream,
  diffusion,
  type DiffusionProgressTick,
  classify,
  estimateDisparity,
  segmentImage,
  decide,
  rerank,
  video,
  type VideoProgressTick,
  upscale,
  worldCreateScene,
  worldStep,
  type WorldStepResult,
  type WorldStepProgressTick,
  type WorldSceneResult,
  type WorldSceneResultWithPack,
  modelRegistryList,
  modelRegistrySearch,
  modelRegistryGetModel,
  type ModelRegistrySearchParams,
  suspend,
  resume,
  state,
  mintSessionToken,
  type SessionTokenOptions,
  type SessionAccess,
  getSessionUsage,
  type SessionUsageReport,
  vla,
  vlaHparams,
  vlaSetEmbodiment,
  vlaPreprocessImage,
  vlaPadState,
  VLA_DEFAULT_IMAGE_SIZE,
  audioGen,
  audioEdit,
  audioUnderstand,
  type FinetuneHandle
} from './client/api'
export { close } from './client'
export { openSession, type QvacSession, type OpenSessionOptions } from './client/session'
export { connectSession, type ConnectSessionOptions } from './client/connect-session'
export { plugins } from './client/plugins-factory'
export {
  type LifecycleState,
  type ModelProgressUpdate,
  type LoadModelOptions,
  type LoadCustomPluginModelOptions,
  type DownloadAssetOptions,
  type Tool,
  type ToolCall,
  type ToolCallWithCall,
  type ToolCallError,
  type ToolCallEvent,
  type CompletionEvent,
  type CompletionFinal,
  type CompletionRun,
  type CompletionStats,
  type CalcTokensParams,
  type BatchCompletionEvent,
  type BatchCompletionResult,
  type BatchCompletionRun,
  type BatchPrompt,
  type EmbedStats,
  type EmbedInput,
  type EmbedInputPart,
  type EmbedMediaSource,
  type EmbedLegacyParams as EmbedParams,
  type EmbedClientParams,
  type EmbedClientInput,
  type EmbedBatchClientParams as EmbedBatchParams,
  type EmbedBatchClientParams,
  type ImageEmbeddingConfig,
  type ImageEmbeddingStats,
  type DecideParams,
  type DecisionState,
  type DecisionQuestion,
  type DecisionAnswer,
  type DecisionResult,
  type DecisionResponse,
  type DecisionConfig,
  type DecisionInfo,
  type RerankParams,
  type RerankScores,
  type RerankConfig,
  type TranscribeStats,
  VERBOSITY,
  type HistoryContent,
  type HistoryContentPart,
  type TranscribeStreamSession,
  type TranscribeStreamMetadataSession,
  type TranscribeStreamConversationSession,
  type TranscribeStreamEvent,
  type VadStateEvent,
  type EndOfTurnEvent,
  type TranscribeSegment,
  type TranscribeSpeakerSegment,
  type TranscribeToken,
  ASR_BACKEND_IDS,
  type AsrBackendId,
  type BciConfig,
  type BciTranscribeClientParams,
  type BciTranscribeStreamClientParams,
  type BciTranscribeStreamSession,
  type BciTranscribeStreamMetadataSession,
  type BciStreamOpts,
  type NeuralInput,
  type TextToSpeechStreamSession,
  type TextToSpeechStreamResponse,
  type TextToSpeechStreamClientParams,
  type TtsClientParamsInput,
  type TextToSpeechStreamResult,
  type TtsSentenceChunkUpdate,
  type TtsResponse,
  type TtsStats,
  TTS_ENGINES,
  type TtsEngine,
  TTS_PARLER_EMOTIONS,
  type TtsParlerEmotion,
  type TtsParlerLoadConfig,
  type TtsParlerRuntimeConfig,
  TTS_PACES,
  TTS_SENTENCE_DELIMITER_PRESETS,
  type TtsSentenceDelimiterPreset,
  TTS_CHATTERBOX_LANGUAGES,
  type TtsChatterboxLanguage,
  type TtsChatterboxLoadConfig,
  type TtsChatterboxRuntimeConfig,
  TTS_SUPERTONIC_LANGUAGES,
  type TtsSupertonicLanguage,
  type TtsSupertonicLoadConfig,
  type TtsSupertonicRuntimeConfig,
  TTS_COSYVOICE3_EMOTIONS,
  TTS_COSYVOICE3_INSTRUCT_DIALECTS,
  TTS_COSYVOICE3_INSTRUCT_VOLUMES,
  TTS_COSYVOICE3_INSTRUCT_STYLES,
  TTS_PARLER_COREML_COMPUTE_UNITS,
  TTS_LAVASR_COREML_COMPUTE_UNITS,
  TTS_SUPERTONIC_PRECISIONS,
  type TtsPace,
  type TtsCosyvoice3Emotion,
  type TtsCosyvoice3Instruct,
  type TtsCosyvoice3LoadConfig,
  type TtsCosyvoice3RuntimeConfig,
  type TtsAudio8LoadConfig,
  type TtsAudio8RuntimeConfig,
  type TtsMossLoadConfig,
  type TtsMossSoundEffectLoadConfig,
  type TtsMossSpeechLoadConfig,
  type TtsMossSoundEffectRuntimeConfig,
  type TtsMossSpeechRuntimeConfig,
  type TtsMossRuntimeConfig,
  type CompletionParams,
  type ToolDialect,
  VectorIndexStorage,
  DEFAULT_VECTOR_INDEX_STORAGE,
  type VectorId,
  type VectorIndexHit,
  type CreateVectorIndexParams,
  type LoadVectorIndexParams,
  type VectorIndexAddParams,
  type VectorIndexIdsParams,
  type VectorIndexIvfSettings,
  type VectorIndexIvfState,
  type VectorIndexSearchOptions,
  type VectorIndexSearchParams,
  type VectorIndexSetStagedSearchParams,
  type VectorIndexWriteParams,
  type VectorIndexWriteDurability,
  type VectorIndexSyncParams,
  type QvacConfig,
  type ModelInfo,
  type GetModelInfoParams,
  type GetLoadedModelInfoParams,
  type LoadedModelInfo,
  type GetSystemResourcesInput,
  type ResourceScope,
  type ResourceProvenance,
  type ResourceMetric,
  type GraphicsDriver,
  type GraphicsDriverCapabilities,
  type BackendProbeResult,
  type BackendDevice,
  type BackendDriver,
  type BackendFallback,
  type InferenceBackendDiagnostics,
  type CPUResourceCapabilities,
  type GPUResourceCapabilities,
  type SystemResourceCapabilities,
  type GPUResourceSample,
  type SystemResourceSample,
  type SystemResources,
  CAPABILITY_CONTRACTS,
  type CapabilityContract,
  type CapabilityDeclaration,
  type RuntimeCapability,
  type Readiness,
  type ReadinessReason,
  type RuntimeReadiness,
  type RuntimeState,
  type CapabilityReadiness,
  type ModelReadiness,
  capabilityPermissions,
  RUNTIME_PERMISSION_OPERATIONS,
  type RuntimePermissionOperation,
  type SessionGrant,
  type SessionLimits,
  type SessionUsage,
  type SessionRequestUsage,
  type SessionModelUsage,
  type AssessModelFitInput,
  type TranscriptionFitWorkload,
  type TtsFitWorkload,
  type AssessModelFitResult,
  type ModelFitVerdict,
  type ModelFitModelResult,
  type ModelFitDevice,
  type ModelFitStats,
  type LlamaFitStats,
  type ModelFitPool,
  type ModelFitProbe,
  type LoadedInstance,
  type CacheFileInfo,
  toolSchema,
  TOOL_SEARCH_NAME,
  buildToolSearchTool,
  executeToolSearch,
  loadedToolNames,
  searchDeferredTools,
  resolveToolSearchSource,
  type ToolSearchOptions,
  type ToolSearchSource,
  type McpClient,
  type McpClientInput,
  type OCRClientParams,
  type OCRTextBlock,
  type OCROptions,
  type ClassifyClientParams,
  type ClassificationResult,
  type EstimateDisparityClientParams,
  type DisparityMap,
  type StereoDepthConfig,
  type StereoDepthStats,
  type InstanceSegmentationConfig,
  type InstanceSegmentationResult,
  type InstanceSegmentationStats,
  type SegmentedInstance,
  type SegmentImageClientParams,
  type DiffusionClientParams,
  type DiffusionStreamResponse,
  type DiffusionStats,
  AUDIOGEN_ENGINES,
  AUDIOGEN_TASK_TYPES,
  AUDIOGEN_TRACKS,
  AUDIOGEN_INPUT_SAMPLE_RATE,
  AUDIOGEN_INPUT_CHANNELS,
  AUDIOGEN_INPUT_MAX_SECONDS,
  AUDIOGEN_MAX_AUDIO_CODES,
  AUDIOGEN_EDIT_OPERATIONS,
  AUDIOGEN_REPAINT_MODES,
  AUDIOGEN_OUTPUT_FORMATS,
  AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS,
  type AudioGenEngine,
  type AudioGenTaskType,
  type AudioGenTrack,
  type AudioGenAudioInput,
  type AudioGenClientParams,
  type AudioGenConfig,
  type AudioGenRuntimeConfig,
  type AudioGenProgress,
  type AudioGenAudio,
  type AudioGenEncodedAudio,
  type AudioGenOutputFormat,
  type AudioGenMinimaxCoremlComputeUnits,
  type AudioGenStats,
  type AudioGenGenerationMetadata,
  type AudioGenResult,
  type AudioGenStreamResponse,
  type AudioGenEditOperationType,
  type AudioGenRepaintMode,
  type AudioEditPrompt,
  type AudioEditFlowEditOperation,
  type AudioEditRepaintOperation,
  type AudioEditOperation,
  type AudioEditClientParams,
  type AudioEditStreamResponse,
  type AudioUnderstandClientParams,
  type AudioUnderstandResponse,
  type AudioGenUnderstandResult,
  type AudioUnderstandResult,
  type VideoClientParams,
  type VideoStreamResponse,
  type VideoStats,
  type UpscaleClientParams,
  type UpscaleStreamResponse,
  type UpscaleStats,
  type WalkKey,
  type WalkKeysInput,
  type WorldStepClientParams,
  type WorldStepStreamResponse,
  type WorldStepStats,
  type WorldSceneClientParams,
  type WorldSceneStreamResponse,
  type WorldSceneStats,
  type VlaConfig,
  type VlaClientRunParams,
  type VlaClientRunResult,
  type VlaEmbodimentSelection,
  type VlaEmbodimentSelector,
  type VlaHparams,
  type VlaStats,
  definePlugin,
  defineHandler,
  defineDuplexHandler,
  requestParent,
  type PluginHandlerContext,
  PluginDefinitionInvalidError,
  type QvacPlugin,
  type CreateModelParams,
  type PluginModelResult,
  type ModelRegistryEntry,
  type ModelRegistryEntryAddon,
  type ProfilerMode,
  type FinetuneValidation,
  type FinetuneRunParams,
  type FinetuneGetStateParams,
  type FinetuneStopParams,
  type FinetuneParams,
  type FinetuneStatus,
  type FinetuneProgress,
  type FinetuneStats,
  type FinetuneResult
} from '@qvac/inference/surface'

// SDK-owned error-code objects: `SDK_CLIENT_ERROR_CODES` holds transport/client
// codes absent from @qvac/inference, and `SDK_SERVER_ERROR_CODES` carries the
// client-side error definitions (`addCodes` message registry) that
// @qvac/inference's value-clean surface does not provide.
export { SDK_CLIENT_ERROR_CODES } from '@/schemas/sdk-errors-client'
export { SDK_SERVER_ERROR_CODES } from '@/schemas/sdk-errors-server'

// Built-in plugin ids under the public @qvac/sdk name (see `@/plugin-ids`).
export {
  PLUGIN_LLM,
  PLUGIN_EMBEDDING,
  PLUGIN_IMAGE_EMBEDDING,
  PLUGIN_STEREO_DEPTH,
  PLUGIN_INSTANCE_SEGMENTATION,
  PLUGIN_DECISION,
  PLUGIN_RERANK,
  PLUGIN_WHISPER,
  PLUGIN_BCI,
  PLUGIN_MOSS_TRANSCRIBE,
  PLUGIN_NMT,
  PLUGIN_TTS,
  PLUGIN_OCR,
  PLUGIN_DIFFUSION,
  PLUGIN_AUDIOGEN,
  PLUGIN_VLA,
  PLUGIN_CLASSIFICATION,
  SDK_DEFAULT_PLUGINS,
  type BuiltinPlugin
} from '@/plugin-ids'

export { type ToolInput, type ToolHandler } from './utils/tool-helpers'

// Model types - canonical naming with backward-compatible aliases
export { MODEL_TYPES, ModelType } from '@qvac/inference/surface'

// Model registry constants
export * from '@qvac/inference/models'

export { SUPPORTED_AUDIO_FORMATS } from '@qvac/inference/surface'

// Where an app's storage sits under `<home>/.qvac/apps/`.
export { getAppFolderName } from '@qvac/inference/surface'

// Error classes that clients need for `instanceof` checks on rejected
// promises. `InferenceCancelledError` rides the standard `QvacError`
// envelope, but consumers reach for it through `instanceof` on
// `await run.final` / `run.text` / `run.toolCalls` / `run.stats`
// rejections. `RequestRejectedByPolicyError` is thrown by
// `await RequestRegistry.begin(...)` when a registered concurrency policy
// refuses a new request. A same-model `completion` doesn't reject — it waits
// FIFO — so this surfaces only when the per-model wait queue is already at its
// `maxQueueDepthPerModel` cap. It propagates out through the worker so the
// client can distinguish "the model is saturated" from "the request failed".
//
// `RequestIdConflictError` and `RequestNotFoundError` are thrown by
// `await RequestRegistry.begin(...)` / `.end(...)` on UUID collisions and
// missing-target cancels. They're surfaced here so consumers using
// the decorated-promise `requestId` can pattern-match on rejected
// cancel paths. All three classes round-trip the RPC boundary via
// the typed-error reconstructor in `client/rpc/rpc-error.ts` so
// `err instanceof <Class>` works on the consumer side, not just on
// the worker side.
export { InferenceCancelledError } from './utils/errors-server'
export type { InferenceCancelledPartial } from './utils/errors-server'
export {
  ContextOverflowError,
  type ContextOverflowErrorSizes,
  ModelRegistryModelNotFoundError,
  ModelRegistryBusyError,
  RequestIdConflictError,
  RequestNotFoundError,
  RequestRejectedByPolicyError,
  DeadlineExceededError,
  type DeadlineBoundary,
  TranslationFailedError,
  AudioEncodeFailedError,
  InvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError,
  SessionIdConflictError,
  SessionNotOpenError,
  ModelLeasedError,
  ModelReconfiguredError,
  OwnerOnlyError,
  CapabilityNotGrantedError,
  SessionGrantInvalidError,
  SessionLimitExceededError,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError,
  SessionEndpointUnavailableError,
  EndpointConnectionLostError,
  EndpointConnectFailedError,
  type EndpointConnectFailure
} from './utils/errors-server'

// `WorkerCrashedError` and `WorkerShutdownError` are thrown by the
// rpc-client life-signal race when the bare worker exits unexpectedly
// or close() runs while a caller is in flight.
// `WorkerStartupError` is thrown when the worker fails to start; its `cause` is
// the worker's own error, and it carries the exit code or signal of a worker
// process that exited and whether `rpcInitTimeoutMs` ran out.
// `StreamEndedError` is raised by the streaming result helpers (upscale, world)
// when the RPC stream closes without a terminal `done` frame. Exported for the
// same reason as the rest of this block: matching on it requires the class.
// `TextToSpeechStreamFailedError` is what `textToSpeech()` throws for an
// invalid stream/sentenceStream combination, and what the duplex TTS session
// throws on a write after end — its own JSDoc named it long before it was
// exported. `CleanupStorageFailedError` is what `cleanupStorage()` throws.
export {
  CleanupStorageFailedError,
  WorkerCrashedError,
  WorkerShutdownError,
  WorkerStartupError,
  RequestValidationFailedError,
  StreamEndedError,
  TextToSpeechStreamFailedError,
  SessionInvalidatedError,
  ModelHandleInvalidatedError,
  SessionConnectUnavailableError
} from './utils/errors-client'

// Logging exports
export { getLogger, SDK_LOG_ID, SDK_ALL_LOG_ID } from './logging'
export type { Logger, LogTransport, LoggerOptions } from './logging'

// Profiler exports
export { profiler, attachBackendDiagnostics } from '@qvac/inference/surface'
export type {
  ProfilerRuntimeOptions,
  ProfilerExport,
  ProfilingEvent,
  ProfilerGPUResourceGauge,
  ProfilerResourceGauge
} from '@qvac/inference/surface'

export type {
  StartRpcServerOptions,
  StopRpcServerOptions,
  DiscoverRpcServersOptions,
  RpcServerInfo,
  RpcServerCandidate
} from '@qvac/inference/surface'
export { RpcServerOperationError } from './utils/errors-server'

export { getRpcDeviceMap, type RpcDeviceMapping, type RpcDevice } from '@qvac/inference/surface'

import {
  createLegacyKeyWarner as inferenceCreateLegacyKeyWarner,
  renameLegacyModelConfigKeys as inferenceRenameLegacyModelConfigKeys,
  type LegacyKeyWarn as InferenceLegacyKeyWarn
} from '@qvac/inference/surface'

/**
 * Receives each deprecated key's path, its replacement's path, and whether the
 * deprecated value was ignored because the replacement was also set.
 *
 * @deprecated Removed in the next release, together with the deprecated keys.
 */
export type LegacyKeyWarn = InferenceLegacyKeyWarn

/**
 * Creates a warn callback for {@link renameLegacyModelConfigKeys} that reports each
 * deprecated key once per process.
 *
 * @deprecated Removed in the next release, together with the deprecated keys.
 */
export const createLegacyKeyWarner: (log: (message: string) => void) => LegacyKeyWarn =
  inferenceCreateLegacyKeyWarner

/**
 * Moves each deprecated key of a `modelConfig` to its camelCase name.
 *
 * @deprecated Removed in the next release, together with the deprecated keys.
 */
export const renameLegacyModelConfigKeys: <T>(
  modelType: unknown,
  modelConfig: T,
  warn: LegacyKeyWarn,
  path?: string
) => T = inferenceRenameLegacyModelConfigKeys
