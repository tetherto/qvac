import type { Request } from '@/schemas/common'

type RequestType = Request['type']
type Fields = Record<string, unknown>
type PathReader = (request: Fields) => unknown[]

/**
 * How a request type names files on the runtime's machine:
 * - a function: returns the paths a request names;
 * - `none`: it names none;
 * - `ownPermission`: its own permission lets a session reach the network, so
 *   the paths it names need no other.
 */
type FilePathRule = PathReader | 'none' | 'ownPermission'

function fieldsOf(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? (value as Fields) : {}
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

// Base64 may start with `//`, so `value` is a path only when the type says so.
function mediaPath(input: unknown): unknown {
  const { type, value } = fieldsOf(input)
  return type === 'filePath' ? value : undefined
}

function historyPaths(history: unknown): unknown[] {
  return listOf(history).flatMap((message) =>
    listOf(fieldsOf(message)['content']).map((part) => fieldsOf(part)['path'])
  )
}

function embedInputPaths(input: unknown): unknown[] {
  return listOf(input).map((part) => mediaPath(fieldsOf(part)['media']))
}

function sourcePath(source: unknown): unknown {
  return typeof source === 'string' ? source : fieldsOf(source)['src']
}

const completionPaths: PathReader = (request) => historyPaths(request['history'])
const embedPaths: PathReader = (request) => [
  ...embedInputPaths(request['input']),
  ...listOf(request['inputs']).flatMap(embedInputPaths)
]
const speechPaths: PathReader = (request) => [sourcePath(request['referenceAudioSrc'])]
const audioGenPaths: PathReader = (request) => [
  mediaPath(request['sourceAudio']),
  mediaPath(request['referenceAudio'])
]

const FILE_PATH_RULES = {
  completionStream: completionPaths,
  completionOrchestrate: completionPaths,
  batchCompletionStream: (request) =>
    listOf(request['prompts']).flatMap((prompt) => historyPaths(fieldsOf(prompt)['history'])),
  calcTokens: completionPaths,
  finetune: (request) => {
    const options = fieldsOf(request['options'])
    return [
      options['trainDatasetDir'],
      fieldsOf(options['validation'])['path'],
      options['outputParametersDir'],
      options['checkpointSaveDir'],
      options['chatTemplatePath']
    ]
  },
  translate: 'none',
  embed: embedPaths,
  embedBatch: embedPaths,
  rerank: 'none',
  decide: 'none',
  classify: 'none',
  transcribe: (request) => [mediaPath(request['audioChunk'])],
  transcribeStream: 'none',
  bciTranscribe: (request) => [mediaPath(request['neuralData'])],
  bciTranscribeStream: 'none',
  textToSpeech: speechPaths,
  textToSpeechStream: speechPaths,
  ocrStream: (request) => [mediaPath(request['image'])],
  estimateDisparity: 'none',
  estimateObjectPose: 'none',
  segmentImage: 'none',
  diffusionStream: (request) => [request['lora']],
  upscaleStream: 'none',
  videoStream: (request) => [request['lora']],
  worldStepStream: 'none',
  worldSceneStream: 'none',
  audioGenStream: audioGenPaths,
  audioEditStream: audioGenPaths,
  audioUnderstand: audioGenPaths,

  // The invoked handler's rule applies to `params`; see `requestFilePaths`.
  pluginInvoke: 'none',
  pluginInvokeStream: 'none',

  loadModel: 'ownPermission',
  downloadAsset: 'ownPermission',
  assessModelFit: 'ownPermission',
  vectorIndex: (request) => [request['path']],
  loggingStream: 'none',
  discoverRpcServers: 'none',
  getModelInfo: 'none',
  modelRegistryList: 'none',
  modelRegistrySearch: 'none',
  modelRegistryGetModel: 'none',

  closeSession: 'none',
  cancel: 'none',
  heartbeat: 'none',
  state: 'none',
  getRuntimeCapabilities: 'none',
  getReadiness: 'none',
  watchReadiness: 'none',
  unloadModel: 'none',
  getLoadedModelInfo: 'none',
  getSystemResources: 'none',

  // Refused from every session, so no session names a path through them.
  openSession: 'none',
  suspend: 'none',
  resume: 'none',
  deleteCache: 'none',
  cleanupStorage: 'none',
  startRpcServer: 'none',
  stopRpcServer: 'none',
  mintSessionToken: 'none',
  getSessionUsage: 'none',
  setHuggingFaceToken: 'none'
} as const satisfies Record<RequestType, FilePathRule>

/** The rule for every request type, for tests that hold the table to the request schemas. */
export const REQUEST_FILE_PATH_RULES: Readonly<Record<RequestType, FilePathRule>> = FILE_PATH_RULES

function ruleFor(name: string): FilePathRule | undefined {
  return Object.prototype.hasOwnProperty.call(FILE_PATH_RULES, name)
    ? FILE_PATH_RULES[name as RequestType]
    : undefined
}

/**
 * The files a request names that its own permission does not cover. A plugin
 * invoke is read by the rule of the operation its handler implements; the
 * fields of any other plugin handler are unknown to the runtime.
 */
export function requestFilePaths(request: Request): string[] {
  let name: string = request.type
  let fields: unknown = request
  if (request.type === 'pluginInvoke' || request.type === 'pluginInvokeStream') {
    name = request.handler
    fields = request.params
  }
  const rule = ruleFor(name)
  if (typeof rule !== 'function') return []
  return rule(fieldsOf(fields)).filter((value): value is string => typeof value === 'string')
}
