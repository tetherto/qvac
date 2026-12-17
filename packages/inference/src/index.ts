/// <reference types="bare" />

import { socketSessionEndpoint } from '@/endpoint/listener'
import { registerSessionEndpoint } from '@/runtime/session-endpoint'

// The listener serves requests through request dispatch, so dispatch cannot
// import it; an entry module registers it once every module has loaded.
registerSessionEndpoint(socketSessionEndpoint)

export { registerRpcServerProvider } from '@/rpc/provider'

// Public API: the operations, engine lifecycle and explicit plugin assembly, and
// the value-clean surface (schemas / types / consts / errors / model registry)
// re-exported from `./surface`.
export {
  batchCompletion,
  completion,
  deleteCache,
  cleanupStorage,
  seedModel,
  stopSeeding,
  getSeedingStatus,
  calcTokens,
  loadModel,
  downloadAsset,
  heartbeat,
  unloadModel,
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
  audioGen,
  audioEdit,
  audioUnderstand,
  classify,
  estimateDisparity,
  estimateObjectPose,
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
  setHuggingFaceToken,
  type SessionUsageReport,
  openSession,
  type OpenSessionOptions,
  type InProcessSession,
  type SessionCloseReport,
  vla,
  vlaHparams,
  vlaSetEmbodiment,
  vlaPreprocessImage,
  vlaPreprocessMolmoAct2Image,
  vlaPadState,
  VLA_DEFAULT_IMAGE_SIZE,
  VLA_MOLMOACT2_IMAGE_SIZE,
  VLA_MOLMOACT2_PATCH_SIZE,
  type FinetuneHandle,
  type SeedModelParams,
  type SeedModelResult,
  type StopSeedingParams,
  type SeedingStatus
} from '@/api/index'

// A session on a runtime that another process owns.
export {
  connectSession,
  type ConnectSessionOptions,
  type EndpointSession,
  type EndpointDuplex,
  type EndpointRequestOptions
} from '@/endpoint/client'

// Engine lifecycle and explicit plugin assembly. No plugins are registered by
// default: an app assembles the engines it needs via `plugins([...])` or the
// `registerPlugin`/`registerPlugins` primitives, then calls the operations.
export { close } from '@/dispatch'
export {
  plugins,
  registerPlugin,
  registerPlugins,
  getPlugin,
  hasPlugin,
  getAllPlugins,
  unregisterPlugin
} from '@/plugins/index'

// The value-clean surface (also published as `@qvac/inference/surface`).
export * from '@/surface'
