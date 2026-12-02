// The surface that loads without the engine: schemas, types, consts, error
// codes and classes, the model registry, and the caller side of sessions and
// of the session endpoint. It imports no native module, so it loads on Node
// and React Native as well as on Bare. `index.ts` re-exports it alongside the
// engine.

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
  type Attachment,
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
  type CapabilityContract,
  type CapabilityDeclaration,
  type RuntimeCapability,
  capabilityPermissions,
  RUNTIME_PERMISSION_OPERATIONS,
  type RuntimePermissionOperation,
  type SessionGrant,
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
  type VlaHparams,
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

// Public request and config types that also take their deprecated keys. These
// names win over the camelCase-only types of the same name in the barrel below.
export type {
  LegacyDiffusionClientParams as DiffusionClientParams,
  LegacyVideoClientParams as VideoClientParams,
  LegacyAudioGenClientParams as AudioGenClientParams,
  LegacyAudioEditClientParams as AudioEditClientParams,
  LegacyDecisionConfig as DecisionConfig,
  LegacyRerankConfig as RerankConfig,
  LegacyBciPublicConfig as BciConfig,
  LegacyAudioGenConfig as AudioGenConfig,
  LegacyTtsParlerLoadConfig as TtsParlerLoadConfig,
  LegacyTtsChatterboxLoadConfig as TtsChatterboxLoadConfig,
  LegacyTtsSupertonicLoadConfig as TtsSupertonicLoadConfig,
  LegacyTtsMossLoadConfig as TtsMossLoadConfig,
  LegacyTtsMossSoundEffectLoadConfig as TtsMossSoundEffectLoadConfig,
  LegacyTtsMossSpeechLoadConfig as TtsMossSpeechLoadConfig,
  LegacyQvacConfig as QvacConfig
} from '@/schemas/legacy-keys'

// The camelCase-only forms, for code that handles requests and config after the
// deprecated keys are renamed.
export type {
  VideoClientParams as CamelCaseVideoClientParams,
  QvacConfig as CamelCaseQvacConfig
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
  SessionInvalidatedError,
  ModelHandleInvalidatedError,
  SessionTokenRejectedError,
  SessionEndpointUnavailableError,
  EndpointProtocolIncompatibleError,
  EndpointConnectionLostError,
  type EndpointConnectionLostReason,
  EndpointConnectFailedError,
  ModelNotLoadedError,
  ModelRegistryModelNotFoundError,
  ModelRegistryBusyError,
  TranslationFailedError,
  InvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError,
  PluginDefinitionInvalidError,
  PluginModelTypeReservedError,
  PluginAlreadyRegisteredError,
  PluginLoggingInvalidError
} from '@/errors/index'
export type { InferenceCancelledPartial } from '@/errors/index'

// The caller side of sessions: the handle and the record behind it. A host
// builds a handle over its own operations and transport: in process here, over
// RPC in @qvac/sdk.
export {
  createSessionHandle,
  closeSessionRecord,
  SESSION_OPERATION_OPTIONS,
  type OpenSessionOptions,
  type SessionHandle,
  type SessionHandleInput,
  type SessionOperationName,
  type SessionOperations,
  type SessionSend
} from '@/session/handle'
export {
  OWNER_HANDLE_ID,
  assertOwnerModelUsable,
  assertSessionUsable,
  awaitSessionUsable,
  bindSession,
  createSessionRecord,
  endAllSessions,
  endSession,
  hasClientSessions,
  isModelHeldBySession,
  isSessionEnded,
  recordHeldModel,
  releaseHeldModel,
  resetSessionRegistry,
  sessionOf,
  trackedSessionCount,
  type SessionEndReason,
  type SessionRecord
} from '@/session/record'

// The session endpoint without the engine. First the connecting side: the
// descriptor a runtime owner hands out, `hello`, and the command ids of the
// connection contract. Then the helpers a host frames answers with, which its
// tests load on Node. These import `bare-rpc`, `bare-abort-controller`,
// `compact-encoding` and `hyperschema` at run time, all of them JavaScript.
export {
  connectEndpoint,
  ENDPOINT_CONNECT_TIMEOUT_MS,
  type ConnectEndpointOptions,
  type EndpointConnection
} from '@/endpoint/connect'
export {
  ENDPOINT_COMMAND,
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROTOCOL_VERSIONS,
  framingOfCommand,
  parseSessionDescriptor,
  type EndpointFraming,
  type SessionDescriptor
} from '@/endpoint/protocol'
export {
  createWorkerRpc,
  getNextCommandId,
  signalOnCancelOrStreamClose,
  isTerminalChunk,
  createResponseStreamLoggingErrors
} from '@/endpoint/rpc-utils'
export {
  createProgressThrottle,
  PROGRESS_THROTTLE_MS,
  PROGRESS_MAX_PENDING,
  type ProgressThrottle
} from '@/endpoint/progress-throttle'
export { createServerProfiler, type ServerProfiler } from '@/endpoint/profiling/index'
export {
  createProfilingContext,
  injectProfilingIntoString,
  type ServerProfilingContext,
  type ProfilingInjectionOptions
} from '@/endpoint/profiling/context'
export { sendErrorResponse, sendStreamErrorResponse } from '@/endpoint/error-responses'

// Logging
export { getLogger, LOG_ID, ALL_LOG_ID } from '@/logging/index'
export type { Logger, LogTransport, LoggerOptions } from '@/logging/index'

// Profiler
export { profiler, attachBackendDiagnostics } from '@/profiling/index'
export type { ProfilerRuntimeOptions, ProfilerExport } from '@/profiling/index'

export type { RpcServerProvider, RpcServerHandle } from '@/schemas/rpc-server'

export { getRpcDeviceMap, type RpcDeviceMapping } from '@/rpc/device-map'
