// The value-clean surface: schemas, types, consts, error codes and classes, and
// the model registry. Every `bare-*` import here is `import type` (erased at
// build), so it pulls no runtime dependency and no engine. `index.ts` re-exports
// it alongside the engine.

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
  type TranscribeToken,
  type BciTranscribeClientParams,
  type BciTranscribeStreamClientParams,
  type BciTranscribeStreamSession,
  type BciTranscribeStreamMetadataSession,
  type BciStreamOpts,
  type NeuralInput,
  type TextToSpeechStreamSession,
  type TextToSpeechStreamResponse,
  type TextToSpeechStreamClientParams,
  type CompletionParams,
  type ToolDialect,
  ERROR_CODES,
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
  BUILTIN_PLUGIN_PACKAGING,
  type BuiltinPluginPackaging,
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
  type GetSessionUsageResponse,
  type SetHuggingFaceTokenRequest,
  type SetHuggingFaceTokenResponse,
  type LoadedInstance,
  type CacheFileInfo,
  toolSchema,
  type McpClient,
  type McpClientInput,
  type OCRClientParams,
  type OCRTextBlock,
  type OCROptions,
  type ClassifyClientParams,
  type ClassificationResult,
  type Grounding3DConfig,
  type Ground3DClientParams,
  type Ground3DQuery,
  type Ground3DPrompt,
  type Ground3DResult,
  type Ground3DDetection,
  type Ground3DRequest,
  type Ground3DResponse,
  grounding3DConfigSchema,
  ground3DClientParamsSchema,
  ground3DRequestSchema,
  ground3DResponseSchema,
  encodeGround3DRequest,
  ground3DResponseFor,
  decodeSegmentImageResult,
  encodeSegmentImageRequest,
  instanceSegmentationConfigSchema,
  segmentImageClientParamsSchema,
  segmentImageMetadataSchema,
  segmentImageResponseSchema,
  type InstanceSegmentationConfig,
  type InstanceSegmentationResult,
  type InstanceSegmentationStats,
  type SegmentedInstance,
  type SegmentImageClientParams,
  type SegmentImageRequest,
  type SegmentImageResponse,
  stereoDepthConfigSchema,
  estimateDisparityClientParamsSchema,
  estimateDisparityResponseSchema,
  decodeFloat32Base64,
  type StereoDepthConfig,
  type StereoDepthStats,
  type EstimateDisparityClientParams,
  type EstimateDisparityRequest,
  type EstimateDisparityResponse,
  type DisparityMap,
  objectPoseConfigSchema,
  estimateObjectPoseClientParamsSchema,
  estimateObjectPoseRequestSchema,
  estimateObjectPoseResponseSchema,
  encodeObjectPoseRequest,
  decodeObjectPoseResponse,
  type EstimateObjectPoseClientParams,
  type EstimateObjectPoseRequest,
  type EstimateObjectPoseResponse,
  type ObjectPose,
  type ObjectPoseConfig,
  type ObjectPoseStats,
  type DiffusionStreamResponse,
  type DiffusionStats,
  type VideoStreamResponse,
  type VideoStats,
  type UpscaleClientParams,
  type UpscaleStreamResponse,
  type UpscaleStats,
  type VlaConfig,
  type VlaClientRunParams,
  type VlaClientRunResult,
  type VlaDepthCache,
  type VlaHparams,
  type VlaRgbImage,
  type VlaStats,
  definePlugin,
  defineHandler,
  defineDuplexHandler,
  requestParent,
  type PluginHandlerContext,
  type QvacPlugin,
  type CreateModelParams,
  type PluginModelResult,
  type ModelRegistryEntry,
  type ModelRegistryEntryAddon,
  PLUGIN_LLM,
  PLUGIN_EMBEDDING,
  PLUGIN_IMAGE_EMBEDDING,
  PLUGIN_STEREO_DEPTH,
  PLUGIN_OBJECT_POSE,
  PLUGIN_GROUNDING_3D,
  PLUGIN_INSTANCE_SEGMENTATION,
  PLUGIN_WHISPER,
  PLUGIN_BCI,
  PLUGIN_NMT,
  PLUGIN_TTS,
  PLUGIN_OCR,
  PLUGIN_DIFFUSION,
  PLUGIN_VLA,
  PLUGIN_CLASSIFICATION,
  BUILTIN_PLUGINS,
  type BuiltinPlugin,
  type ProfilerMode,
  type FinetuneValidation,
  type FinetuneRunParams,
  type FinetuneGetStateParams,
  type FinetuneStopParams,
  type FinetuneParams,
  type FinetuneStatus,
  type FinetuneProgress,
  type FinetuneStats,
  type FinetuneResult,
  MODEL_TYPES,
  ModelType
} from '@/schemas/index'

export { type ToolInput, type ToolHandler } from '@/utils/tool-helpers'
export {
  TOOL_SEARCH_NAME,
  buildToolSearchTool,
  executeToolSearch,
  loadedToolNames,
  resolveToolSearchSource,
  searchDeferredTools,
  type ToolSearchSource
} from '@/utils/tools/defer'
export { untilAborted } from '@/utils/until-aborted'

// The full value-clean schema, profiling, and constant barrels: the @qvac/sdk client
// and worker source every internal schema/const/profiling name from here, so it
// carries no duplicate copies. All value-clean (only erased `import type` touches
// `bare-*`), so this stays Node-safe.
export * from '@/schemas/index'
export * from '@/profiling/index'
export * from '@/constants/index'

// Value-clean helpers @qvac/sdk's registry codegen and server-side profiler reach
// for; not part of either barrel, so re-exported explicitly here.
export {
  getAddonFromEngine,
  resolveCanonicalEngine,
  ENGINE_TO_ADDON,
  LEGACY_ENGINE_TO_CANONICAL,
  LEGACY_REGISTRY_ENGINE_RULES
} from '@/schemas/engine-addon-map'
export { generateProfileId } from '@/profiling/clock'
export { readModelExecutionMs } from '@/profiling/model-execution'
export { readBackendDiagnostics } from '@/profiling/backend-diagnostics'
export {
  PUBLIC_MODEL_TYPES,
  ModelTypeAliases,
  modelTypeInputSchema,
  modelTypeSchema
} from '@/schemas/model-types'

// Model registry constants
export * from '@/models/registry/index'

export { SUPPORTED_AUDIO_FORMATS } from '@/constants/audio'

export { getAppFolderName } from '@/utils/cache/layout'

// Error classes consumers need for `instanceof` checks: on rejected promises,
// and on the synchronous throws of `plugins()` / `registerPlugin` (the plugin
// group below).
export {
  RpcServerOperationError,
  AudioEncodeFailedError,
  InferenceCancelledError,
  ContextOverflowError,
  type ContextOverflowErrorSizes,
  RequestIdConflictError,
  RequestNotFoundError,
  RequestRejectedByPolicyError,
  DeadlineExceededError,
  RequestValidationFailedError,
  SessionIdConflictError,
  SessionNotOpenError,
  ModelLeasedError,
  ModelReconfiguredError,
  OwnerOnlyError,
  CapabilityNotGrantedError,
  SessionGrantInvalidError,
  SessionLimitExceededError,
  SessionInvalidatedError,
  type SessionEndReason,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError,
  SessionEndpointUnavailableError,
  EndpointConnectionLostError,
  EndpointConnectFailedError,
  HuggingFaceTokenRequiredError,
  HuggingFaceTokenRejectedError,
  ModelNotLoadedError,
  ModelRegistryModelNotFoundError,
  ModelRegistryBusyError,
  CleanupStorageFailedError,
  TranslationFailedError,
  InvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError,
  PluginDefinitionInvalidError,
  PluginModelTypeReservedError,
  PluginAlreadyRegisteredError,
  PluginLoggingInvalidError
} from '@/errors/index'
export type { InferenceCancelledPartial, EndpointConnectFailure } from '@/errors/index'

// The caller's side of a session handle, which `@qvac/sdk` builds its handles on.
export {
  createSessionHandleRecord,
  endSessionHandle,
  isSessionHandleEnded,
  closeSessionHandle,
  type SessionHandleRecord,
  type CloseSessionHandleOptions
} from '@/utils/session-handle'

// The caller's side of the runtime endpoint, for hosts that open the socket
// themselves.
export {
  ENDPOINT_PROTOCOL,
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_CONNECT_TIMEOUT_MS,
  ENDPOINT_CLOSE_TIMEOUT_MS,
  MAX_ENDPOINT_CONNECTIONS,
  parseSessionDescriptor,
  type SessionDescriptor,
  type EndpointCrypto
} from '@/endpoint/protocol'
export {
  handshakeAsCaller,
  openCallerConnection,
  type CallerConnection,
  type ConnectedSession,
  type OpenCallerConnectionOptions
} from '@/endpoint/handshake'

// Logging
export { getLogger, LOG_ID, ALL_LOG_ID } from '@/logging/index'
export type { Logger, LogTransport, LoggerOptions } from '@/logging/index'

// Profiler
export { profiler, attachBackendDiagnostics } from '@/profiling/index'
export type { ProfilerRuntimeOptions, ProfilerExport } from '@/profiling/index'

export type { RpcServerProvider, RpcServerHandle } from '@/schemas/rpc-server'

export { getRpcDeviceMap, type RpcDeviceMapping } from '@/rpc/device-map'
