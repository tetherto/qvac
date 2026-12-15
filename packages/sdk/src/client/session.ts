import type {
  CloseSessionRequest,
  OpenSessionRequest,
  RPCOptions,
  AbortableRPCOptions,
  SessionLimits
} from '@qvac/inference/surface'
import * as api from '@/client/api'
import { createVectorIndexClient } from '@/client/api/vector-index'
import { watchReadinessOf } from '@/client/api/readiness'
import { send } from '@/client/rpc/rpc-client'
import { generateClientRequestId } from '@/client/api/client-request-id'
import {
  bindSession,
  createSessionRecord,
  endSession,
  isModelHeldBySession,
  isSessionEnded,
  type SessionRecord
} from '@/client/session-registry'
import { InvalidResponseError, SessionInvalidatedError } from '@/utils/errors-client'

export interface OpenSessionOptions {
  /** Label for worker logs and diagnostics. */
  name?: string
  /**
   * Permissions the session may use, one per operation:
   * `<capability ID>/<operation>`, such as `transcription/transcribe`, or
   * `runtime/<operation>` for an operation the runtime serves itself, such as
   * `runtime/loadModel`; `RUNTIME_PERMISSION_OPERATIONS` lists them.
   * `capabilityPermissions()` lists every operation of a contract. Omitted:
   * the session is unrestricted. An
   * empty list allows only operations that need no permission. The worker
   * refuses an operation outside the grant with `CapabilityNotGrantedError`.
   */
  grant?: readonly string[]
  /**
   * How many of the session's requests may be active and waiting at once.
   * Unlimited when omitted. The worker refuses a request beyond them with
   * `SessionLimitExceededError`.
   */
  limits?: SessionLimits
}

type Api = typeof api

/**
 * A caller session on the shared runtime. It has the same methods as the
 * module-level SDK; every call made through it carries the session id, so:
 *
 * - `cancel` only reaches this session's requests;
 * - `loadModel` takes a lease on the model, and `unloadModel` releases only
 *   this session's lease;
 * - `close()` cancels the session's requests, disposes the vector indexes it
 *   opened and releases its leases.
 *
 * A session never shuts the runtime down. Only the module-level `close()`,
 * the owner's call, does that, and it ends every session with it. The
 * operations that change the runtime for every session (`suspend`, `resume`,
 * `deleteCache`, `startRpcServer`, `stopRpcServer`) are not on the handle;
 * the worker refuses them from a session with `OwnerOnlyError`.
 */
export interface QvacSession {
  readonly sessionId: string
  readonly name: string | undefined
  /** The permissions the session was opened with; `undefined` when it is unrestricted. */
  readonly grant: readonly string[] | undefined
  /**
   * The start of the runtime this session is on, for a handle from
   * `connectSession`. It equals `runtime.runtimeId` of that runtime's
   * readiness state and the `runtimeId` its owner's `mintSessionToken`
   * returned. A session on a later start has a different id. `undefined` on a
   * handle from `openSession`, whose worker reports its id through
   * `getReadiness`.
   */
  readonly runtimeId: string | undefined
  /**
   * Resolves once the worker has registered the session. Calls queue behind it
   * on their own. Rejects with `SessionGrantInvalidError` when the worker
   * lacks a permission the grant names.
   */
  readonly opened: Promise<void>
  /**
   * Whether this session loaded `modelId` and has not unloaded it. Stays true
   * after the session ends: a call naming such a model then fails with
   * `ModelHandleInvalidatedError` instead of `SessionInvalidatedError`.
   */
  isModelHeld(modelId: string): boolean
  /**
   * Cancels the session's requests, disposes the vector indexes it opened,
   * releases its model leases and ends the handle.
   */
  close(options?: RPCOptions): Promise<void>

  loadModel: Api['loadModel']
  downloadAsset: Api['downloadAsset']
  unloadModel: Api['unloadModel']
  completion: Api['completion']
  batchCompletion: Api['batchCompletion']
  embed: Api['embed']
  embedBatch: Api['embedBatch']
  decide: Api['decide']
  rerank: Api['rerank']
  transcribe: Api['transcribe']
  transcribeStream: Api['transcribeStream']
  bciTranscribe: Api['bciTranscribe']
  bciTranscribeStream: Api['bciTranscribeStream']
  translate: Api['translate']
  textToSpeech: Api['textToSpeech']
  textToSpeechStream: Api['textToSpeechStream']
  finetune: Api['finetune']
  cancel: Api['cancel']
  createVectorIndex: Api['createVectorIndex']
  loadVectorIndex: Api['loadVectorIndex']
  ocr: Api['ocr']
  classify: Api['classify']
  estimateDisparity: Api['estimateDisparity']
  estimateObjectPose: Api['estimateObjectPose']
  segmentImage: Api['segmentImage']
  diffusion: Api['diffusion']
  upscale: Api['upscale']
  video: Api['video']
  worldCreateScene: Api['worldCreateScene']
  worldStep: Api['worldStep']
  audioGen: Api['audioGen']
  audioEdit: Api['audioEdit']
  audioUnderstand: Api['audioUnderstand']
  vla: Api['vla']
  vlaHparams: Api['vlaHparams']
  vlaSetEmbodiment: Api['vlaSetEmbodiment']
  invokePlugin: Api['invokePlugin']
  invokePluginStream: Api['invokePluginStream']
  calcTokens: Api['calcTokens']
  getModelInfo: Api['getModelInfo']
  getLoadedModelInfo: Api['getLoadedModelInfo']
  getSystemResources: Api['getSystemResources']
  getRuntimeCapabilities: Api['getRuntimeCapabilities']
  getReadiness: Api['getReadiness']
  watchReadiness: Api['watchReadiness']
  assessModelFit: Api['assessModelFit']
  heartbeat: Api['heartbeat']
  loggingStream: Api['loggingStream']
  subscribeServerLogs: Api['subscribeServerLogs']
  modelRegistryList: Api['modelRegistryList']
  modelRegistrySearch: Api['modelRegistrySearch']
  modelRegistryGetModel: Api['modelRegistryGetModel']
  state: Api['state']
  discoverRpcServers: Api['discoverRpcServers']
}

/**
 * Opens a caller session on the runtime and returns its handle at once. The
 * `openSession` round trip runs in the background; calls made on the handle
 * wait for it, so the handle is usable immediately.
 *
 * @param options - `name` labels the session in worker logs; `grant` limits
 *   the session to the listed permissions; `limits` caps how many of its
 *   requests may be active and queued at once.
 * @returns The session handle.
 * @throws {SessionIdConflictError} Through `session.opened` and every call,
 *   when the worker already has a session with the minted id.
 * @throws {SessionGrantInvalidError} Through `session.opened` and every call,
 *   when the grant names a permission the worker does not have.
 *
 * @example
 * ```typescript
 * const a = openSession({ name: 'harness' })
 * const b = openSession({ name: 'skill-runner' })
 * const modelId = await a.loadModel({ modelSrc: QWEN3_600M_INST_Q4 })
 * await b.loadModel({ modelSrc: QWEN3_600M_INST_Q4 }) // same model, second lease
 * const run = a.completion({ modelId, history: [...] })
 * await b.cancel({ requestId: run.requestId }) // cancelled: 0, the run continues
 * await a.close()                               // releases a's lease, the model stays for b
 * ```
 */
export function openSession(options: OpenSessionOptions = {}): QvacSession {
  const sessionId = generateClientRequestId()
  const name = options.name
  const grant = options.grant ? [...options.grant] : undefined
  const opened = sendOpenSession({
    type: 'openSession',
    sessionId,
    ...(name && { name }),
    ...(grant && { grant }),
    ...(options.limits && { limits: { ...options.limits } })
  })
  // Later calls surface the failure themselves; an unobserved rejection here
  // must not crash the host.
  opened.catch(() => {})
  return createSessionHandle(createSessionRecord(sessionId, opened), name, grant)
}

async function sendOpenSession(request: OpenSessionRequest): Promise<void> {
  const response = await send(request)
  if (response.type !== 'openSession') throw new InvalidResponseError('openSession')
}

/** `session.close()`, with the transport passed in so tests can fail it. */
export async function closeSessionRecord(
  record: SessionRecord,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<void> {
  const assertNotEnded = () => {
    if (isSessionEnded(record)) {
      throw new SessionInvalidatedError(record.sessionId, record.ended ?? 'closed')
    }
  }
  assertNotEnded()
  // A session on another process's runtime ends with its connection: the
  // runtime closes it when the connection ends. Waiting for the close means a
  // connect made right after `close()` finds the connection's slot free.
  if (record.connection) {
    endSession(record, 'closed')
    await record.connection.end()
    return
  }
  await record.opened
  // The owner's close can end the session during the wait. Sending then
  // would start a new worker only to close a session it never had.
  assertNotEnded()
  const request: CloseSessionRequest = { type: 'closeSession', sessionId: record.sessionId }
  try {
    const response = await sendRequest(request, options)
    if (response.type !== 'closeSession') throw new InvalidResponseError('closeSession')
  } finally {
    // The worker stops accepting the session as soon as the close reaches
    // it, so a close whose reply was lost (a timeout, a transport error)
    // still ends it there, and a retry could only get SessionNotOpenError.
    endSession(record, 'closed')
  }
}

export function createSessionHandle(
  record: SessionRecord,
  name: string | undefined,
  grant: readonly string[] | undefined,
  runtimeId?: string
): QvacSession {
  const { sessionId, opened } = record
  // Session-stamped options for every wire call made through the handle. A
  // caller's own options are kept; `sessionId` is set by the handle, and the
  // record behind it rides along for the RPC layer's local checks.
  const withSession = <T extends RPCOptions | AbortableRPCOptions | undefined>(options: T) => {
    const stamped = { ...options, sessionId } as NonNullable<T>
    bindSession(stamped, record)
    return stamped
  }

  // A vector index handle outlives the call that opened it, so its client is
  // built over a session-stamped transport: every later call on the handle
  // runs as this session too.
  const vectorIndexes = createVectorIndexClient((request, options) =>
    send(request, withSession(options))
  )

  // `loadModel` is overloaded, so its parameter type is not contextually
  // available; the public type is restored by the cast.
  const loadModel = ((options: unknown, rpcOptions?: RPCOptions) =>
    api.loadModel(options as never, withSession(rpcOptions))) as Api['loadModel']

  return {
    sessionId,
    name,
    grant: grant ? Object.freeze([...grant]) : undefined,
    runtimeId,
    opened,
    isModelHeld: (modelId) => isModelHeldBySession(record, modelId),
    close: (options) => closeSessionRecord(record, options),

    loadModel,
    unloadModel: (params, options) => api.unloadModel(params, withSession(options)),
    downloadAsset: (options, rpcOptions) => api.downloadAsset(options, withSession(rpcOptions)),
    completion: (params) =>
      api.completion({ ...params, rpcOptions: withSession(params.rpcOptions) }),
    batchCompletion: (params) =>
      api.batchCompletion({ ...params, rpcOptions: withSession(params.rpcOptions) }),
    embed: ((params, options) =>
      api.embed(params as Parameters<Api['embed']>[0], withSession(options))) as Api['embed'],
    embedBatch: (params, options) => api.embedBatch(params, withSession(options)),
    decide: ((params, options) =>
      api.decide(params as Parameters<Api['decide']>[0], withSession(options))) as Api['decide'],
    rerank: (params, options) => api.rerank(params, withSession(options)),
    transcribe: ((params, options) =>
      api.transcribe(
        params as Parameters<Api['transcribe']>[0],
        withSession(options)
      )) as Api['transcribe'],
    transcribeStream: ((params, options) =>
      api.transcribeStream(
        params as Parameters<Api['transcribeStream']>[0],
        withSession(options)
      )) as Api['transcribeStream'],
    bciTranscribe: ((params, options) =>
      api.bciTranscribe(
        params as Parameters<Api['bciTranscribe']>[0],
        withSession(options)
      )) as Api['bciTranscribe'],
    bciTranscribeStream: ((params, options) =>
      api.bciTranscribeStream(
        params as Parameters<Api['bciTranscribeStream']>[0],
        withSession(options)
      )) as Api['bciTranscribeStream'],
    translate: (params, options) => api.translate(params, withSession(options)),
    textToSpeech: (params, options) => api.textToSpeech(params, withSession(options)),
    textToSpeechStream: (params, options) => api.textToSpeechStream(params, withSession(options)),
    finetune: ((params, options) =>
      api.finetune(
        params as Parameters<Api['finetune']>[0],
        withSession(options)
      )) as Api['finetune'],
    cancel: (params, options) => api.cancel(params, withSession(options)),
    createVectorIndex: vectorIndexes.createVectorIndex,
    loadVectorIndex: vectorIndexes.loadVectorIndex,
    ocr: (params, options) => api.ocr(params, withSession(options)),
    classify: (params, options) => api.classify(params, withSession(options)),
    estimateDisparity: (params, options) => api.estimateDisparity(params, withSession(options)),
    estimateObjectPose: (params, options) => api.estimateObjectPose(params, withSession(options)),
    segmentImage: (params, options) => api.segmentImage(params, withSession(options)),
    diffusion: (params, options) => api.diffusion(params, withSession(options)),
    upscale: (params, options) => api.upscale(params, withSession(options)),
    video: (params, options) => api.video(params, withSession(options)),
    worldCreateScene: ((params, options) =>
      api.worldCreateScene(
        params as Parameters<Api['worldCreateScene']>[0],
        withSession(options)
      )) as Api['worldCreateScene'],
    worldStep: (params, options) => api.worldStep(params, withSession(options)),
    audioGen: (params, options) => api.audioGen(params, withSession(options)),
    audioEdit: (params, options) => api.audioEdit(params, withSession(options)),
    audioUnderstand: (params, options) => api.audioUnderstand(params, withSession(options)),
    vla: (params, options) => api.vla(params, withSession(options)),
    vlaHparams: (params, options) => api.vlaHparams(params, withSession(options)),
    vlaSetEmbodiment: (params, options) => api.vlaSetEmbodiment(params, withSession(options)),
    invokePlugin: (options, rpcOptions) => api.invokePlugin(options, withSession(rpcOptions)),
    invokePluginStream: (options, rpcOptions) =>
      api.invokePluginStream(options, withSession(rpcOptions)),
    calcTokens: (params, options) => api.calcTokens(params, withSession(options)),
    getModelInfo: (params, options) => api.getModelInfo(params, withSession(options)),
    getLoadedModelInfo: (params, options) => api.getLoadedModelInfo(params, withSession(options)),
    getSystemResources: (input, options) => api.getSystemResources(input, withSession(options)),
    getRuntimeCapabilities: (options) => api.getRuntimeCapabilities(withSession(options)),
    getReadiness: (options) => api.getReadiness(withSession(options)),
    watchReadiness: (options) => watchReadinessOf(withSession(options), runtimeId),
    assessModelFit: (input, options) => api.assessModelFit(input, withSession(options)),
    heartbeat: (options) => api.heartbeat(withSession(options)),
    loggingStream: (params, options) => api.loggingStream(params, withSession(options)),
    subscribeServerLogs: (handler, options) =>
      api.subscribeServerLogs(handler, withSession(options)),
    modelRegistryList: (options) => api.modelRegistryList(withSession(options)),
    modelRegistrySearch: (params, options) => api.modelRegistrySearch(params, withSession(options)),
    modelRegistryGetModel: (registryPath, registrySource, options) =>
      api.modelRegistryGetModel(registryPath, registrySource, withSession(options)),
    state: (options) => api.state(withSession(options)),
    discoverRpcServers: (options, rpcOptions) =>
      api.discoverRpcServers(options, withSession(rpcOptions))
  }
}
