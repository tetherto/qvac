// Type-only import from the package entry pins the exported record type.
import type { ContextOverflowErrorSizes } from '@/index'
import test from 'brittle'
import { reconstructError, RPCError } from '@/client/rpc/rpc-error'
import { RequestValidationFailedError } from '@/utils/errors-client'
// The worker serializes @qvac/inference's error classes with @qvac/inference's
// `createErrorResponse`; the client rebuilds the SDK's classes with `reconstructError`.
// Constructing the originals from @qvac/inference's classes exercises that real
// cross-process path.
import {
  RpcServerOperationError,
  InferenceCancelledError as EngineCancelledError,
  createErrorResponse,
  ContextOverflowError as InferenceContextOverflowError,
  ModelRegistryModelNotFoundError as InferenceModelRegistryModelNotFoundError,
  ModelRegistryBusyError as InferenceModelRegistryBusyError,
  RequestIdConflictError as InferenceRequestIdConflictError,
  RequestNotFoundError as InferenceRequestNotFoundError,
  RequestRejectedByPolicyError as InferenceRequestRejectedByPolicyError,
  DeadlineExceededError as InferenceDeadlineExceededError,
  TranslationFailedError as InferenceTranslationFailedError,
  AudioEncodeFailedError as InferenceAudioEncodeFailedError,
  InvalidSeedFromParamsError as InferenceInvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError as InferenceKvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError as InferenceKvCacheSeedSharingDisabledError,
  ModelReconfiguredError as InferenceModelReconfiguredError,
  RequestValidationFailedError as InferenceRequestValidationFailedError
} from '@qvac/inference/surface'
import {
  ContextOverflowError,
  InferenceCancelledError,
  ModelRegistryModelNotFoundError,
  ModelRegistryBusyError,
  RequestIdConflictError,
  RequestNotFoundError,
  RequestRejectedByPolicyError,
  DeadlineExceededError,
  TranslationFailedError,
  AudioEncodeFailedError,
  InvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError,
  ModelReconfiguredError
} from '@/utils/errors-server'

test('reconstructError: cancellation preserves its public request ID and partial output', (t) => {
  const envelope = createErrorResponse(new EngineCancelledError('rpc-request', { text: 'partial' }))
  const result = reconstructError(envelope)
  t.ok(result instanceof InferenceCancelledError)
  const error = result as InferenceCancelledError
  t.is(error.requestId, 'rpc-request')
  t.alike(error.partial, { text: 'partial' })
  t.is(error.code, 52419)
})

test('reconstructError: RequestRejectedByPolicyError round-trips via name + typedFields', (t) => {
  const original = new InferenceRequestRejectedByPolicyError(
    'rid-1',
    'completion',
    'model-1',
    'queue full'
  )
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(
    reconstructed instanceof RequestRejectedByPolicyError,
    'instanceof RequestRejectedByPolicyError must hold across the envelope'
  )
  // Type narrows after the instanceof check above; cast is for noUncheckedIndexedAccess + strict TS.
  const r = reconstructed as RequestRejectedByPolicyError
  t.is(r.requestId, 'rid-1')
  t.is(r.kind, 'completion')
  t.is(r.modelId, 'model-1')
  t.is(r.reason, 'queue full')
  t.is(r.code, 52420)
  t.ok(r instanceof Error, 'reconstructed must still satisfy instanceof Error')
})

test('reconstructError: DeadlineExceededError round-trips with its boundary and limit', (t) => {
  const envelope = createErrorResponse(
    new InferenceDeadlineExceededError('rid-d', 'idle', 60_000, 'completion', 'model-1')
  )

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof DeadlineExceededError)
  const r = reconstructed as DeadlineExceededError
  t.is(r.requestId, 'rid-d')
  t.is(r.boundary, 'idle')
  t.is(r.timeoutMs, 60_000)
  t.is(r.capability, 'completion')
  t.is(r.modelId, 'model-1')
  t.is(r.code, 52425)
})

test('reconstructError: DeadlineExceededError without a capability or model keeps them absent', (t) => {
  const envelope = createErrorResponse(new InferenceDeadlineExceededError('rid-l', 'load', 300_000))

  const r = reconstructError(envelope) as DeadlineExceededError

  t.ok(r instanceof DeadlineExceededError)
  t.is(r.boundary, 'load')
  t.is(r.capability, undefined)
  t.is(r.modelId, undefined)
})

test('reconstructError: RequestIdConflictError round-trips', (t) => {
  const original = new InferenceRequestIdConflictError('rid-2')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RequestIdConflictError)
  t.is((reconstructed as RequestIdConflictError).requestId, 'rid-2')
  t.is((reconstructed as RequestIdConflictError).code, 52417)
})

test('reconstructError: RequestNotFoundError round-trips', (t) => {
  const original = new InferenceRequestNotFoundError('rid-3')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RequestNotFoundError)
  t.is((reconstructed as RequestNotFoundError).requestId, 'rid-3')
  t.is((reconstructed as RequestNotFoundError).code, 52418)
})

test('reconstructError: InvalidSeedFromParamsError round-trips', (t) => {
  const envelope = createErrorResponse(new InferenceInvalidSeedFromParamsError())

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof InvalidSeedFromParamsError)
  t.is((reconstructed as InvalidSeedFromParamsError).code, 53204)
})

test('reconstructError: KvCacheSeedSourceNotFoundError round-trips', (t) => {
  const original = new InferenceKvCacheSeedSourceNotFoundError('base', 'llm-1')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof KvCacheSeedSourceNotFoundError)
  t.is((reconstructed as KvCacheSeedSourceNotFoundError).seedFrom, 'base')
  t.is((reconstructed as KvCacheSeedSourceNotFoundError).modelId, 'llm-1')
  t.is((reconstructed as KvCacheSeedSourceNotFoundError).code, 53205)
})

test('reconstructError: KvCacheSeedSharingDisabledError round-trips', (t) => {
  const original = new InferenceKvCacheSeedSharingDisabledError('llm-1')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof KvCacheSeedSharingDisabledError)
  t.is((reconstructed as KvCacheSeedSharingDisabledError).modelId, 'llm-1')
  t.is((reconstructed as KvCacheSeedSharingDisabledError).code, 53206)
})

test('reconstructError: ModelRegistryModelNotFoundError round-trips', (t) => {
  const original = new InferenceModelRegistryModelNotFoundError('hf', 'org/m.gguf')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof ModelRegistryModelNotFoundError)
  t.is((reconstructed as ModelRegistryModelNotFoundError).registrySource, 'hf')
  t.is((reconstructed as ModelRegistryModelNotFoundError).registryPath, 'org/m.gguf')
  t.is((reconstructed as ModelRegistryModelNotFoundError).code, 53951)
})

test('reconstructError: ModelRegistryBusyError round-trips with its holder and wait', (t) => {
  for (const holder of ['current', 'legacy'] as const) {
    const original = new InferenceModelRegistryBusyError(holder, 60_250)
    const reconstructed = reconstructError(createErrorResponse(original))

    t.ok(reconstructed instanceof ModelRegistryBusyError, holder)
    const busy = reconstructed as ModelRegistryBusyError
    t.is(busy.holder, holder)
    t.is(busy.waitedMs, 60_250)
    t.is(busy.code, 53952)
    t.is(busy.message, original.message)
  }
})

test('reconstructError: ContextOverflowError round-trips with all fields', (t) => {
  const original = new InferenceContextOverflowError(5432, 4096, 'qwen3-4b')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(
    reconstructed instanceof ContextOverflowError,
    'instanceof ContextOverflowError must hold across the envelope'
  )
  const r = reconstructed as ContextOverflowError
  t.is(r.promptTokens, 5432)
  t.is(r.ctxSize, 4096)
  t.is(r.modelId, 'qwen3-4b')
  t.is(r.code, 52421)
  t.ok(r instanceof Error, 'reconstructed must still satisfy instanceof Error')
})

test('reconstructError: ContextOverflowError round-trips warm-cache fields', (t) => {
  const contextSizes: ContextOverflowErrorSizes = {
    promptTokens: 31,
    cachedTokens: 8170,
    requiredTokens: 8201,
    ctxSize: 8192
  }
  const original = new InferenceContextOverflowError(contextSizes, 'qwen3-4b')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof ContextOverflowError)
  const r = reconstructed as ContextOverflowError
  t.is(r.promptTokens, 31)
  t.is(r.cachedTokens, 8170)
  t.is(r.requiredTokens, 8201)
  t.is(r.ctxSize, 8192)
})

test('reconstructError: ContextOverflowError tolerates missing fields', (t) => {
  // A bare overflow (the `processPromptImpl` wording) parses to no numbers,
  // so every size field can be absent on the wire. The reconstructor must
  // accept that and not throw, and `instanceof` must still hold.
  const original = new InferenceContextOverflowError()
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof ContextOverflowError)
  const r = reconstructed as ContextOverflowError
  t.is(r.promptTokens, undefined)
  t.is(r.ctxSize, undefined)
  t.is(r.modelId, undefined)
  t.is(r.code, 52421)
})

test('reconstructError: unknown error name falls through to RPCError', (t) => {
  // An envelope whose SCREAMING_SNAKE name has no entry in the reconstructor
  // map — as the worker emits for a server-only QvacError like MODEL_NOT_LOADED
  // — round-trips name + code via the legacy RPCError wrapper: instanceof
  // RPCError must hold and no typed class is rebuilt.
  const envelope = {
    type: 'error' as const,
    name: 'MODEL_NOT_LOADED',
    code: 52003,
    message: 'Model "model-1" is not loaded'
  }

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RPCError, 'unknown names must fall through to RPCError')
  t.absent(
    reconstructed instanceof RequestRejectedByPolicyError,
    'an unregistered name is NOT rebuilt into a typed class'
  )
  const rpc = reconstructed as RPCError
  // `name` comes from the SCREAMING_SNAKE error-code name (the reconstructor
  // map keys off this exact value).
  t.is(rpc.name, 'MODEL_NOT_LOADED')
  t.is(rpc.isQvacError, true)
})

test('reconstructError: inherited object keys are not reconstructors', (t) => {
  // "constructor" resolves through Object.prototype on an object literal;
  // it must fall through to RPCError instead of returning a non-Error.
  const envelope = { type: 'error' as const, name: 'constructor', message: 'probe' }

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RPCError, 'inherited keys fall through to RPCError')
  t.ok(reconstructed instanceof Error, 'the result is a real Error')
})

test('reconstructError: non-typed error envelope falls through to RPCError', (t) => {
  const envelope = createErrorResponse(new Error('plain'))

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RPCError)
  t.is(reconstructed.message, 'plain')
  t.is((reconstructed as RPCError).isQvacError, false)
})

test('reconstructError: missing typedFields on a known name does not throw', (t) => {
  // Defensive fall-through: if the server forgot to populate typedFields
  // for a registered class (e.g. an older worker hasn't been redeployed),
  // the reconstructor must coerce missing fields to defensible defaults
  // rather than throwing inside the catch — the consumer never sees a
  // "couldn't reconstruct" obscuring the real error.
  const envelope = {
    type: 'error' as const,
    name: 'REQUEST_REJECTED_BY_POLICY',
    code: 52420,
    message: 'policy rejection'
  }

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof RequestRejectedByPolicyError)
  // Missing fields coerce to "" via readStringField; `reason` falls back
  // to the envelope message to preserve human-readable context.
  const r = reconstructed as RequestRejectedByPolicyError
  t.is(r.requestId, '')
  t.is(r.kind, '')
  t.is(r.modelId, '')
  t.is(r.reason, 'policy rejection')
})

test('reconstructError: remote stack/timestamp attach onto the reconstructed instance', (t) => {
  const original = new InferenceRequestRejectedByPolicyError(
    'rid-4',
    'embeddings',
    'model-2',
    'queue full'
  )
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope) as RequestRejectedByPolicyError & {
    remoteStack?: string
    timestamp?: string
  }

  // timestamp is populated by createErrorResponse; remoteStack only when
  // the server included a stack (it does for QvacErrors).
  t.ok(reconstructed.timestamp, 'remote timestamp should attach')
  t.ok(reconstructed.stack && reconstructed.stack.includes('Worker Stack'))
})

test('reconstructError: TranslationFailedError round-trips', (t) => {
  const original = new InferenceTranslationFailedError('could not detect source language')
  const envelope = createErrorResponse(original)

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof TranslationFailedError)
  t.is((reconstructed as TranslationFailedError).code, 52405)
  t.ok(
    reconstructed.message.includes('could not detect source language'),
    'message survives the envelope'
  )
})

test('reconstructError: AudioEncodeFailedError round-trips its format and details', (t) => {
  const envelope = createErrorResponse(
    new InferenceAudioEncodeFailedError('flac', 'Encoder not found', new Error('ffmpeg'))
  )

  const reconstructed = reconstructError(envelope)

  t.ok(reconstructed instanceof AudioEncodeFailedError)
  const error = reconstructed as AudioEncodeFailedError
  t.is(error.code, 52424)
  t.is(error.format, 'flac')
  t.is(error.details, 'Encoder not found')
  t.ok(error.message.includes('flac') && error.message.includes('Encoder not found'))

  const bare = reconstructError(createErrorResponse(new InferenceAudioEncodeFailedError('opus')))
  t.ok(bare instanceof AudioEncodeFailedError)
  t.is((bare as AudioEncodeFailedError).details, undefined)
})

test('reconstructError: native RPC errors preserve details and cause', (t) => {
  const original = new RpcServerOperationError(
    'stopRpcServer',
    'native stop failed',
    new Error('native cause')
  )
  const result = reconstructError(JSON.parse(JSON.stringify(createErrorResponse(original))))
  t.ok(result instanceof RpcServerOperationError)
  const rpcError = result as RpcServerOperationError
  t.is(rpcError.operation, 'stopRpcServer')
  t.is(rpcError.details, 'native stop failed')
  t.is(rpcError.code, 52423)
  t.ok(rpcError.cause)
  t.ok(rpcError.cause?.message.includes('native cause'))
})

test('reconstructError: the session refusals keep their typed fields', (t) => {
  const reconfigured = reconstructError(
    JSON.parse(JSON.stringify(createErrorResponse(new InferenceModelReconfiguredError('m-1'))))
  )
  t.ok(reconfigured instanceof ModelReconfiguredError)
  t.is((reconfigured as ModelReconfiguredError).modelId, 'm-1')
  t.is((reconfigured as ModelReconfiguredError).code, 53624)
})

test('reconstructError: an engine validation failure becomes the SDK RequestValidationFailedError', (t) => {
  const response = createErrorResponse(
    new InferenceRequestValidationFailedError('Media file /a.wav is too large')
  )
  const rebuilt = reconstructError(response)
  t.ok(rebuilt instanceof RequestValidationFailedError, 'catchable with instanceof')
  t.is((rebuilt as Error).message, 'Invalid request:\nMedia file /a.wav is too large')
  t.is((rebuilt as RequestValidationFailedError).code, response.code, 'the same code')
})

test('reconstructError: the seeding errors round-trip as their SDK classes', async (t) => {
  const engine = await import('@qvac/inference/surface')
  const sdk = await import('@/utils/errors-server')

  const owned = reconstructError(
    createErrorResponse(new engine.SeedingOwnedByAnotherProcessError(4242))
  )
  t.ok(owned instanceof sdk.SeedingOwnedByAnotherProcessError)
  t.is((owned as InstanceType<typeof sdk.SeedingOwnedByAnotherProcessError>).ownerPid, 4242)
  t.ok(owned.message.includes('pid 4242'))

  const removed = reconstructError(
    createErrorResponse(new engine.SeedOptionRemovedError('downloadAsset'))
  )
  t.ok(removed instanceof sdk.SeedOptionRemovedError)
  t.ok(removed.message.includes('downloadAsset()') && removed.message.includes('seedModel()'))

  const unsupported = reconstructError(createErrorResponse(new engine.SeedingNotSupportedError()))
  t.ok(unsupported instanceof sdk.SeedingNotSupportedError)
  t.is((unsupported as { code?: number }).code, 53008)

  const failed = reconstructError(createErrorResponse(new engine.SeedingFailedError('no peer')))
  t.ok(failed instanceof sdk.SeedingFailedError)
  t.is(failed.message, 'Seeding failed: no peer')

  const source = reconstructError(
    createErrorResponse(new engine.SeedingSourceNotSupportedError('/m/a.tar.gz', 'several files'))
  )
  t.ok(source instanceof sdk.SeedingSourceNotSupportedError)
  t.is(source.message, '/m/a.tar.gz cannot be seeded: several files')
})
