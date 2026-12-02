import {
  closeSessionRecord as closeRecord,
  createSessionHandle as createHandle,
  type OpenSessionOptions,
  type OpenSessionRequest,
  type RPCOptions
} from '@qvac/inference/surface'
import * as api from '@/client/api'
import { createVectorIndexClient } from '@/client/api/vector-index'
import { send } from '@/client/rpc/rpc-client'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { createSessionRecord, type SessionRecord } from '@/client/session-registry'
import { bindChannel, type SessionChannel } from '@/client/endpoint/channel'
import { InvalidResponseError } from '@/utils/errors-client'

export type { OpenSessionOptions }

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
 *   the session to the listed permissions.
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
    ...(grant && { grant })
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
export function closeSessionRecord(
  record: SessionRecord,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<void> {
  return closeRecord(record, options, sendRequest)
}

/** The connection of a session that runs on another process's runtime. */
export interface ConnectedSessionChannel extends SessionChannel {
  close(): void
}

/**
 * Builds the handle of a session over the SDK's operations. With `channel`,
 * every call of the handle is sent on that connection instead of to this
 * process's own worker.
 */
export function createSessionHandle(
  record: SessionRecord,
  name: string | undefined,
  grant: readonly string[] | undefined,
  channel?: ConnectedSessionChannel
): QvacSession {
  return createHandle({
    record,
    name,
    grant,
    operations: api,
    send,
    createVectorIndexClient,
    ...(channel && {
      bind: (options: object) => bindChannel(options, channel),
      onClosed: () => channel.close()
    })
  })
}
