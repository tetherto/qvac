import {
  handleStartRpcServer,
  handleStopRpcServer,
  handleDiscoverRpcServers
} from '@/handlers/rpc-server'
import type { Request, StartRpcServerRequest } from '@/schemas/index'
import { dispatchPluginReply, dispatchPluginStream } from '@/handlers/plugin-dispatch'
import { handleLoadModel } from '@/handlers/load-model/index'
import { handleUnloadModel } from '@/handlers/unload-model'
import { handleLoggingStream } from '@/handlers/logging-stream'
import { cancelHandler } from '@/handlers/cancelHandler'
import { handleVectorIndex } from '@/handlers/vector-index'
import { handleDeleteCache } from '@/handlers/delete-cache'
import { handleCleanupStorage } from '@/handlers/cleanup-storage'
import { handleDownloadAsset } from '@/handlers/download-asset'
import { handleGetModelInfo } from '@/handlers/get-model-info'
import { handleGetLoadedModelInfo } from '@/handlers/get-loaded-model-info'
import { handleGetSystemResources } from '@/handlers/get-system-resources'
import { handleGetRuntimeCapabilities } from '@/handlers/get-runtime-capabilities'
import { handleGetReadiness, handleWatchReadiness } from '@/handlers/readiness'
import { handleAssessModelFit } from '@/handlers/assess-model-fit'
import { handleHeartbeat } from '@/handlers/heartbeat'
import { handleFinetune } from '@/handlers/finetune'
import { handleCompletionOrchestrate } from '@/handlers/completion-orchestrate'
import { handlePluginInvoke, handlePluginInvokeStream } from '@/handlers/plugin-invoke'
import {
  handleModelRegistryList,
  handleModelRegistrySearch,
  handleModelRegistryGetModel
} from '@/handlers/registry'
import { handleSuspend } from '@/handlers/suspend'
import { handleResume } from '@/handlers/resume'
import { handleState } from '@/handlers/state'
import { handleOpenSession, handleCloseSession } from '@/handlers/session'
import { handleMintSessionToken } from '@/handlers/session-token'
import { handleGetSessionUsage } from '@/handlers/session-usage'
import { handleGetLastRuntimeExit } from '@/handlers/last-runtime-exit'
import { handleRestore } from '@/handlers/restore'
import { handleSetHuggingFaceToken } from '@/handlers/hub-token'
import type {
  HandlerEntry,
  ReplyHandler,
  StreamHandler,
  DuplexStreamHandler
} from '@/handlers/types'

// Capability handlers route a request to whichever plugin serves the loaded
// model's type. Every model capability shares this shape, so one factory each
// for reply/stream/duplex stands in for a file per capability.
function pluginReply(capability: string): ReplyHandler {
  return (request) => dispatchPluginReply(request.modelId, capability, request)
}

function pluginStream(capability: string): StreamHandler {
  return (request) => dispatchPluginStream(request.modelId, capability, request)
}

function pluginDuplex(capability: string): DuplexStreamHandler {
  return (request, inputStream) =>
    dispatchPluginStream(request.modelId, capability, request, inputStream)
}

function finetuneSupportsProgress(request: Request): boolean {
  if (request.type !== 'finetune') return false
  return ['start', 'resume', undefined].includes(request.operation)
}

export const registry: Record<string, HandlerEntry> = {
  startRpcServer: {
    type: 'reply',
    handler: (request: StartRpcServerRequest) => handleStartRpcServer(request)
  },
  stopRpcServer: { type: 'reply', handler: handleStopRpcServer },
  discoverRpcServers: { type: 'reply', handler: handleDiscoverRpcServers },
  // Reply
  heartbeat: {
    type: 'reply',
    handler: handleHeartbeat
  },
  openSession: { type: 'reply', handler: handleOpenSession },
  closeSession: { type: 'reply', handler: handleCloseSession },
  mintSessionToken: { type: 'reply', handler: handleMintSessionToken },
  getSessionUsage: { type: 'reply', handler: handleGetSessionUsage },
  getLastRuntimeExit: { type: 'reply', handler: handleGetLastRuntimeExit },
  setHuggingFaceToken: { type: 'reply', handler: handleSetHuggingFaceToken },
  unloadModel: {
    type: 'reply',
    handler: handleUnloadModel
  },
  embed: { type: 'reply', pluginOp: true, handler: pluginReply('embed') },
  calcTokens: { type: 'reply', pluginOp: true, handler: pluginReply('calcTokens') },
  embedBatch: { type: 'reply', pluginOp: true, handler: pluginReply('embedBatch') },
  decide: { type: 'reply', pluginOp: true, handler: pluginReply('decide') },
  rerank: { type: 'reply', pluginOp: true, handler: pluginReply('rerank') },
  estimateDisparity: {
    type: 'reply',
    pluginOp: true,
    handler: pluginReply('estimateDisparity')
  },
  estimateObjectPose: { type: 'reply', pluginOp: true, handler: pluginReply('estimateObjectPose') },
  segmentImage: { type: 'reply', pluginOp: true, handler: pluginReply('segmentImage') },
  cancel: {
    type: 'reply',
    handler: cancelHandler
  },
  deleteCache: { type: 'reply', handler: handleDeleteCache },
  cleanupStorage: { type: 'reply', handler: handleCleanupStorage },
  getModelInfo: { type: 'reply', handler: handleGetModelInfo },
  getLoadedModelInfo: { type: 'reply', handler: handleGetLoadedModelInfo },
  getSystemResources: { type: 'reply', handler: handleGetSystemResources },
  getRuntimeCapabilities: { type: 'reply', handler: handleGetRuntimeCapabilities },
  getReadiness: { type: 'reply', handler: handleGetReadiness },
  assessModelFit: { type: 'reply', handler: handleAssessModelFit },
  pluginInvoke: { type: 'reply', handler: handlePluginInvoke },
  modelRegistryList: { type: 'reply', handler: handleModelRegistryList },
  modelRegistrySearch: { type: 'reply', handler: handleModelRegistrySearch },
  modelRegistryGetModel: { type: 'reply', handler: handleModelRegistryGetModel },
  suspend: { type: 'reply', handler: handleSuspend },
  resume: { type: 'reply', handler: handleResume },
  state: { type: 'reply', handler: handleState },
  loadModel: {
    type: 'reply',
    handler: handleLoadModel,
    supportsProgress: true
  },
  downloadAsset: { type: 'reply', handler: handleDownloadAsset, supportsProgress: true },
  vectorIndex: { type: 'reply', handler: handleVectorIndex },
  finetune: { type: 'reply', handler: handleFinetune, supportsProgress: finetuneSupportsProgress },

  // Stream
  completionStream: {
    type: 'stream',
    pluginOp: true,
    handler: pluginStream('completionStream')
  },

  completionOrchestrate: { type: 'duplex', handler: handleCompletionOrchestrate },

  batchCompletionStream: {
    type: 'stream',
    pluginOp: true,
    handler: pluginStream('batchCompletionStream')
  },
  transcribe: { type: 'stream', pluginOp: true, handler: pluginStream('transcribe') },
  bciTranscribe: { type: 'stream', pluginOp: true, handler: pluginStream('bciTranscribe') },
  translate: { type: 'stream', pluginOp: true, handler: pluginStream('translate') },
  textToSpeech: { type: 'stream', pluginOp: true, handler: pluginStream('textToSpeech') },
  ocrStream: { type: 'stream', pluginOp: true, handler: pluginStream('ocrStream') },
  diffusionStream: { type: 'stream', pluginOp: true, handler: pluginStream('diffusionStream') },
  audioGenStream: { type: 'stream', pluginOp: true, handler: pluginStream('audioGenStream') },
  audioEditStream: { type: 'stream', pluginOp: true, handler: pluginStream('audioEditStream') },
  audioUnderstand: { type: 'stream', pluginOp: true, handler: pluginStream('audioUnderstand') },
  videoStream: { type: 'stream', pluginOp: true, handler: pluginStream('videoStream') },
  upscaleStream: { type: 'stream', pluginOp: true, handler: pluginStream('upscaleStream') },
  worldStepStream: { type: 'stream', pluginOp: true, handler: pluginStream('worldStepStream') },
  worldSceneStream: { type: 'stream', pluginOp: true, handler: pluginStream('worldSceneStream') },
  classify: { type: 'stream', pluginOp: true, handler: pluginStream('classify') },
  loggingStream: { type: 'stream', handler: handleLoggingStream, endsOnAbort: true },
  watchReadiness: { type: 'stream', handler: handleWatchReadiness, endsOnAbort: true },
  restore: { type: 'stream', handler: handleRestore },
  pluginInvokeStream: { type: 'stream', handler: handlePluginInvokeStream },

  // Duplex
  transcribeStream: { type: 'duplex', pluginOp: true, handler: pluginDuplex('transcribeStream') },
  bciTranscribeStream: {
    type: 'duplex',
    pluginOp: true,
    handler: pluginDuplex('bciTranscribeStream')
  },
  textToSpeechStream: {
    type: 'duplex',
    pluginOp: true,
    handler: pluginDuplex('textToSpeechStream')
  }
}
