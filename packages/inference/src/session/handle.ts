import type {
  AbortableRPCOptions,
  CloseSessionRequest,
  Request,
  Response,
  RPCOptions
} from '@/schemas/index'
import { InvalidResponseError, SessionInvalidatedError } from '@/errors/index'
import {
  bindSession,
  endSession,
  isModelHeldBySession,
  isSessionEnded,
  type SessionRecord
} from '@/session/record'

export interface OpenSessionOptions {
  /** Label for runtime logs and diagnostics. */
  name?: string
  /**
   * Permissions the session may use, one per operation:
   * `<capability ID>/<operation>`, such as `transcription/transcribe`, or
   * `runtime/<operation>` for an operation the runtime serves itself, such as
   * `runtime/loadModel`; `RUNTIME_PERMISSION_OPERATIONS` lists them.
   * `capabilityPermissions()` lists every operation of a contract. Omitted:
   * the session is unrestricted. An
   * empty list allows only operations that need no permission. The runtime
   * refuses an operation outside the grant with `CapabilityNotGrantedError`.
   */
  grant?: readonly string[]
}

/**
 * Where each operation of a session handle takes its call options: the index
 * of the argument, or `rpcOptions` for a field of the first argument. The
 * handle puts the session id there on every call.
 */
export const SESSION_OPERATION_OPTIONS = {
  loadModel: 1,
  downloadAsset: 1,
  unloadModel: 1,
  completion: 'rpcOptions',
  batchCompletion: 'rpcOptions',
  embed: 1,
  embedBatch: 1,
  decide: 1,
  rerank: 1,
  transcribe: 1,
  transcribeStream: 1,
  bciTranscribe: 1,
  bciTranscribeStream: 1,
  translate: 1,
  textToSpeech: 1,
  textToSpeechStream: 1,
  finetune: 1,
  cancel: 1,
  ocr: 1,
  classify: 1,
  estimateDisparity: 1,
  diffusion: 1,
  upscale: 1,
  video: 1,
  worldCreateScene: 1,
  worldStep: 1,
  audioGen: 1,
  audioEdit: 1,
  audioUnderstand: 1,
  vla: 1,
  vlaHparams: 1,
  vlaSetEmbodiment: 1,
  invokePlugin: 1,
  invokePluginStream: 1,
  calcTokens: 1,
  getModelInfo: 1,
  getLoadedModelInfo: 1,
  getSystemResources: 1,
  getRuntimeCapabilities: 0,
  assessModelFit: 1,
  heartbeat: 0,
  loggingStream: 1,
  subscribeServerLogs: 1,
  modelRegistryList: 0,
  modelRegistrySearch: 1,
  modelRegistryGetModel: 2,
  state: 0,
  discoverRpcServers: 1
} as const

export type SessionOperationName = keyof typeof SESSION_OPERATION_OPTIONS

type OptionsPosition = (typeof SESSION_OPERATION_OPTIONS)[SessionOperationName]

// The type an operation must have for the handle to give it its options at
// `Position`. A function with fewer parameters still matches, so this catches
// a wrong position but not a missing parameter.
type OperationTaking<Position extends OptionsPosition> = Position extends 0
  ? (options?: RPCOptions) => unknown
  : Position extends 1
    ? (first: never, options?: RPCOptions) => unknown
    : Position extends 2
      ? (first: never, second: never, options?: RPCOptions) => unknown
      : (params: never) => unknown

type VectorIndexOperationName = 'createVectorIndex' | 'loadVectorIndex'

/** The operations a host gives a session handle: its own copy of the public API. */
export type SessionOperations = {
  readonly [Name in SessionOperationName]: OperationTaking<(typeof SESSION_OPERATION_OPTIONS)[Name]>
} & { readonly [Name in VectorIndexOperationName]: (...args: never[]) => unknown }

/** Sends one request with the given call options on the host's transport. */
export type SessionSend = (request: Request, options?: RPCOptions) => Promise<Response>

/**
 * A caller session on the shared runtime. It has the same methods as the
 * module-level API of its host; every call made through it carries the session
 * id, so:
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
 * the runtime refuses them from a session with `OwnerOnlyError`.
 */
export type SessionHandle<Operations extends SessionOperations> = {
  readonly sessionId: string
  readonly name: string | undefined
  /** The permissions the session was opened with; `undefined` when it is unrestricted. */
  readonly grant: readonly string[] | undefined
  /**
   * Resolves once the runtime has registered the session. Calls queue behind
   * it on their own. Rejects with `SessionGrantInvalidError` when the runtime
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
} & { readonly [Name in SessionOperationName | VectorIndexOperationName]: Operations[Name] }

export interface SessionHandleInput<Operations extends SessionOperations> {
  record: SessionRecord
  name: string | undefined
  grant: readonly string[] | undefined
  /** The host's copy of the public API. Each call gets options that carry the session. */
  operations: Operations
  /** The host's transport, for `closeSession` and for vector index handles. */
  send: SessionSend
  /**
   * Builds the two vector index operations over a transport. An index handle
   * outlives the call that opened it, so it keeps the transport it was built
   * over, and every later call on it runs as the session too.
   */
  createVectorIndexClient: (transport: SessionSend) => Pick<Operations, VectorIndexOperationName>
  /**
   * Adds what the host's transport needs to the options of each call, such as
   * the connection of a session that runs on another process's runtime.
   */
  bind?: (options: object) => void
  /** Runs after `close()`, whether or not the close reached the runtime. */
  onClosed?: () => void
}

/**
 * `session.close()` over the given transport. The request names its session
 * itself, so it is sent without the session in its options.
 */
export async function closeSessionRecord(
  record: SessionRecord,
  options: RPCOptions | undefined,
  send: SessionSend
): Promise<void> {
  const assertNotEnded = () => {
    if (isSessionEnded(record)) {
      throw new SessionInvalidatedError(record.sessionId, record.ended ?? 'closed')
    }
  }
  assertNotEnded()
  await record.opened
  // The owner's close can end the session during the wait. Sending then would
  // start a runtime only to close a session it never had.
  assertNotEnded()
  const request: CloseSessionRequest = { type: 'closeSession', sessionId: record.sessionId }
  try {
    const response = await send(request, options)
    if (response.type !== 'closeSession') throw new InvalidResponseError('closeSession')
  } finally {
    // The runtime stops accepting the session as soon as the close reaches it,
    // so a close whose reply was lost (a timeout, a transport error) still
    // ends it there, and a retry could only get SessionNotOpenError.
    endSession(record, 'closed')
  }
}

/** Builds the handle of a session over a host's operations and transport. */
export function createSessionHandle<Operations extends SessionOperations>(
  input: SessionHandleInput<Operations>
): SessionHandle<Operations> {
  const { record, name, grant, bind } = input
  const { sessionId, opened } = record

  // The options of every call made through the handle. A caller's own options
  // are kept; `sessionId` is set by the handle, and the record behind it rides
  // along for the transport's local checks.
  const withSession = (options: RPCOptions | AbortableRPCOptions | undefined) => {
    const stamped = { ...options, sessionId }
    bindSession(stamped, record)
    bind?.(stamped)
    return stamped
  }

  const close = async (options?: RPCOptions) => {
    try {
      await closeSessionRecord(record, options, (request, rpcOptions) => {
        if (!bind) return input.send(request, rpcOptions)
        const bound = { ...rpcOptions }
        bind(bound)
        return input.send(request, bound)
      })
    } finally {
      input.onClosed?.()
    }
  }

  const methods: Record<string, unknown> = {}
  for (const operationName of Object.keys(SESSION_OPERATION_OPTIONS) as SessionOperationName[]) {
    const operation = input.operations[operationName] as (...args: unknown[]) => unknown
    const position = SESSION_OPERATION_OPTIONS[operationName]
    methods[operationName] =
      position === 'rpcOptions'
        ? (params: { rpcOptions?: RPCOptions }, ...rest: unknown[]) =>
            operation({ ...params, rpcOptions: withSession(params.rpcOptions) }, ...rest)
        : (...args: unknown[]) => {
            const stamped = [...args]
            stamped[position] = withSession(args[position] as RPCOptions | undefined)
            return operation(...stamped)
          }
  }

  const vectorIndexes = input.createVectorIndexClient((request, options) =>
    input.send(request, withSession(options))
  )

  return {
    sessionId,
    name,
    grant: grant ? Object.freeze([...grant]) : undefined,
    opened,
    isModelHeld: (modelId: string) => isModelHeldBySession(record, modelId),
    close,
    ...methods,
    createVectorIndex: vectorIndexes.createVectorIndex,
    loadVectorIndex: vectorIndexes.loadVectorIndex
  } as SessionHandle<Operations>
}
