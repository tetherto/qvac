/**
 * Call shape of every RPC method, keyed by the request `type` literal.
 *
 * This is a contract-tooling input: `scripts/export-contract.ts` loads it
 * under Node to pair each wire method with its call shape (reply / stream /
 * duplex) in the generated manifest. It stays free of engine imports so the
 * export runs under Node, where core's native `bare-*` modules cannot load.
 */
export const methodShapes = {
  startRpcServer: 'reply',
  stopRpcServer: 'reply',
  discoverRpcServers: 'reply',
  assessModelFit: 'reply',
  audioEditStream: 'stream',
  audioGenStream: 'stream',
  audioUnderstand: 'stream',
  batchCompletionStream: 'stream',
  bciTranscribe: 'stream',
  bciTranscribeStream: 'duplex',
  calcTokens: 'reply',
  cancel: 'reply',
  classify: 'stream',
  closeSession: 'reply',
  completionOrchestrate: 'duplex',
  completionStream: 'stream',
  cleanupStorage: 'reply',
  deleteCache: 'reply',
  diffusionStream: 'stream',
  downloadAsset: 'reply',
  embed: 'reply',
  embedBatch: 'reply',
  estimateDisparity: 'reply',
  estimateObjectPose: 'reply',
  segmentImage: 'reply',
  decide: 'reply',
  rerank: 'reply',
  finetune: 'reply',
  getLoadedModelInfo: 'reply',
  getModelInfo: 'reply',
  getReadiness: 'reply',
  getRuntimeCapabilities: 'reply',
  getSessionUsage: 'reply',
  setHuggingFaceToken: 'reply',
  getSystemResources: 'reply',
  heartbeat: 'reply',
  loadModel: 'reply',
  loggingStream: 'stream',
  mintSessionToken: 'reply',
  modelRegistryGetModel: 'reply',
  modelRegistryList: 'reply',
  modelRegistrySearch: 'reply',
  ocrStream: 'stream',
  openSession: 'reply',
  pluginInvoke: 'reply',
  pluginInvokeStream: 'stream',
  resume: 'reply',
  state: 'reply',
  suspend: 'reply',
  textToSpeech: 'stream',
  textToSpeechStream: 'duplex',
  transcribe: 'stream',
  transcribeStream: 'duplex',
  translate: 'stream',
  unloadModel: 'reply',
  upscaleStream: 'stream',
  vectorIndex: 'reply',
  videoStream: 'stream',
  watchReadiness: 'stream',
  worldSceneStream: 'stream',
  worldStepStream: 'stream'
} as const

export type MethodName = keyof typeof methodShapes
export type MethodCallShape = (typeof methodShapes)[MethodName]
