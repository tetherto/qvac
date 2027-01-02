import type { ErrorResponse } from '@qvac/inference/surface'
import {
  RpcServerOperationError,
  InferenceCancelledError,
  type InferenceCancelledPartial,
  ModelNotFoundError,
  ModelOperationNotSupportedError,
  ContextOverflowError,
  ModelRegistryModelNotFoundError,
  ModelRegistryBusyError,
  RequestIdConflictError,
  RequestNotFoundError,
  RequestRejectedByPolicyError,
  DeadlineExceededError,
  type DeadlineBoundary,
  TranslationFailedError,
  AudioEncodeFailedError,
  InvalidSeedFromParamsError,
  KvCacheSeedSourceNotFoundError,
  KvCacheSeedSharingDisabledError,
  SessionIdConflictError,
  SessionNotOpenError,
  ModelLeasedError,
  ModelReconfiguredError,
  OwnerOnlyError,
  CapabilityNotGrantedError,
  SessionGrantInvalidError,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError,
  SessionEndpointUnavailableError,
  SessionLimitExceededError,
  HuggingFaceTokenRequiredError,
  HuggingFaceTokenRejectedError
} from '@/utils/errors-server'
import { InvalidResponseError, RequestValidationFailedError } from '@/utils/errors-client'

export class RPCError extends Error {
  public readonly timestamp?: string
  public readonly remoteStack?: string
  public readonly code?: number
  public override readonly cause?: unknown
  public readonly isQvacError: boolean

  constructor(errorResponse: ErrorResponse) {
    super(errorResponse.message)

    // If this was originally a QvacError, preserve its structure
    if (errorResponse.name && errorResponse.code) {
      this.name = errorResponse.name
      this.code = errorResponse.code
      this.cause = errorResponse.cause
      this.isQvacError = true
    } else {
      this.name = 'RPCError'
      this.isQvacError = false
    }

    if (errorResponse.timestamp) {
      this.timestamp = errorResponse.timestamp
    }

    if (errorResponse.stack) {
      this.remoteStack = errorResponse.stack
      this.stack = `${this.stack}\n--- Worker Stack ---\n${errorResponse.stack}`
    }
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      stack: this.stack,
      cause: this.cause,
      timestamp: this.timestamp,
      isQvacError: this.isQvacError
    }
  }
}

/**
 * Attach the remote stack onto a reconstructed typed error so the
 * client-side trace points at the consumer call site and the worker-
 * side trace is preserved for debugging. Mirrors the behaviour
 * `RPCError`'s constructor applies in the fall-through path.
 */
function attachRemoteContext(err: Error, response: ErrorResponse): Error {
  if (response.stack) {
    ;(err as { remoteStack?: string }).remoteStack = response.stack
    err.stack = `${err.stack}\n--- Worker Stack ---\n${response.stack}`
  }
  if (response.timestamp) {
    ;(err as { timestamp?: string }).timestamp = response.timestamp
  }
  return err
}

/** Read a string field from the `typedFields` envelope, defaulting to `fallback` if missing or non-string. */
function readStringField(
  fields: Record<string, unknown> | undefined,
  key: string,
  fallback: string
): string {
  const value = fields?.[key]
  return typeof value === 'string' ? value : fallback
}

/** Read a number field from the `typedFields` envelope, returning `undefined` if missing or non-number. */
function readOptionalNumberField(
  fields: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  const value = fields?.[key]
  return typeof value === 'number' ? value : undefined
}

/** Read a string field, returning `undefined` (not a fallback string) if missing. */
function readOptionalStringField(
  fields: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = fields?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

// Older workers can omit the fields needed to reconstruct an error.
type ErrorReconstructor = (response: ErrorResponse) => Error | undefined

const DEADLINE_BOUNDARIES: ReadonlySet<string> = new Set(['queue', 'load', 'run', 'idle'])

/**
 * Map of server-thrown `QvacErrorBase` subclasses that need to survive
 * the RPC boundary as their original class — `err instanceof
 * RequestRejectedByPolicyError` on the consumer side must match the
 * class re-exported from `@qvac/sdk`.
 *
 * **Key shape.** The key is the `name` value `QvacErrorBase` sets at
 * construction time, which `createErrorResponse` forwards onto
 * `response.name`. That value is the SCREAMING_SNAKE_CASE error-code
 * name from `sdk-errors-server.ts` (`"REQUEST_REJECTED_BY_POLICY"`),
 * **not** the JS class name (`"RequestRejectedByPolicyError"`). The
 * mismatch was a 0.11.0 bring-up bug fixed alongside the reconstructor
 * unit tests in `rpc-error-reconstruct.test.ts`.
 *
 * **Maintenance contract.** Every new cross-RPC server-thrown typed
 * error class added in `errors-server.ts` adds a row here in the same
 * PR, keyed by its `SDK_SERVER_ERROR_CODES.<NAME>` constant. The
 * class must (a) implement `toErrorResponseFields(): Record<…>` so
 * the wire envelope carries its named constructor arguments and (b)
 * be re-exported from `@qvac/sdk` so consumers can `import` it.
 * Forgetting either side means `instanceof` regresses for that class.
 *
 * Completion aggregators construct cancellation errors locally with partial
 * output. RPC control operations also throw them in the worker, so cancellation
 * errors support both paths.
 */
const RECONSTRUCTORS: Record<string, ErrorReconstructor> = {
  INVALID_RESPONSE_TYPE: (response) => {
    const expected = readOptionalStringField(response.typedFields, 'expected')
    if (expected === undefined) return undefined
    return new InvalidResponseError(expected, response.cause)
  },
  MODEL_NOT_FOUND: (response) => {
    const { modelId, details } = response.typedFields ?? {}
    if (typeof modelId !== 'string') return undefined
    return new ModelNotFoundError(
      typeof details === 'string' ? { modelId, details } : modelId,
      response.cause
    )
  },
  MODEL_OPERATION_NOT_SUPPORTED: (response) => {
    const { modelId, modelType, operation, supportedOperations, suggestedModelTypes } =
      response.typedFields ?? {}
    if (
      typeof modelId !== 'string' ||
      typeof modelType !== 'string' ||
      typeof operation !== 'string' ||
      !isStringArray(supportedOperations) ||
      !isStringArray(suggestedModelTypes)
    ) {
      return undefined
    }
    return new ModelOperationNotSupportedError(
      modelId,
      modelType,
      operation,
      supportedOperations,
      suggestedModelTypes,
      response.cause
    )
  },
  INVALID_SEED_FROM_PARAMS: (response) => new InvalidSeedFromParamsError(response.cause),
  KV_CACHE_SEED_SOURCE_NOT_FOUND: (response) =>
    new KvCacheSeedSourceNotFoundError(
      readStringField(response.typedFields, 'seedFrom', ''),
      readStringField(response.typedFields, 'modelId', ''),
      response.cause
    ),
  KV_CACHE_SEED_SHARING_DISABLED: (response) =>
    new KvCacheSeedSharingDisabledError(
      readStringField(response.typedFields, 'modelId', ''),
      response.cause
    ),
  INFERENCE_CANCELLED: (response) => {
    const partial = response.typedFields?.['partial']
    return new InferenceCancelledError(
      readStringField(response.typedFields, 'requestId', ''),
      partial && typeof partial === 'object' && !Array.isArray(partial)
        ? (partial as InferenceCancelledPartial)
        : {},
      response.cause
    )
  },
  RPC_SERVER_OPERATION_FAILED: (response) =>
    new RpcServerOperationError(
      readStringField(response.typedFields, 'operation', 'rpcServer'),
      readStringField(response.typedFields, 'details', response.message),
      response.cause
    ),
  REQUEST_ID_CONFLICT: (response) => {
    return new RequestIdConflictError(
      readStringField(response.typedFields, 'requestId', ''),
      response.cause
    )
  },
  QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND: (response) => {
    return new ModelRegistryModelNotFoundError(
      readStringField(response.typedFields, 'registrySource', ''),
      readStringField(response.typedFields, 'registryPath', ''),
      response.cause
    )
  },
  QVAC_MODEL_REGISTRY_BUSY: (response) => {
    return new ModelRegistryBusyError(
      readStringField(response.typedFields, 'holder', 'current') === 'legacy'
        ? 'legacy'
        : 'current',
      readOptionalNumberField(response.typedFields, 'waitedMs') ?? 0,
      response.cause
    )
  },
  REQUEST_NOT_FOUND: (response) => {
    return new RequestNotFoundError(
      readStringField(response.typedFields, 'requestId', ''),
      response.cause
    )
  },
  REQUEST_REJECTED_BY_POLICY: (response) => {
    return new RequestRejectedByPolicyError(
      readStringField(response.typedFields, 'requestId', ''),
      readStringField(response.typedFields, 'kind', ''),
      readStringField(response.typedFields, 'modelId', ''),
      readStringField(response.typedFields, 'reason', response.message),
      response.cause
    )
  },
  DEADLINE_EXCEEDED: (response) => {
    const boundary = readStringField(response.typedFields, 'boundary', 'run')
    return new DeadlineExceededError(
      readStringField(response.typedFields, 'requestId', ''),
      DEADLINE_BOUNDARIES.has(boundary) ? (boundary as DeadlineBoundary) : 'run',
      readOptionalNumberField(response.typedFields, 'timeoutMs') ?? 0,
      readOptionalStringField(response.typedFields, 'capability'),
      readOptionalStringField(response.typedFields, 'modelId'),
      response.cause
    )
  },
  CONTEXT_OVERFLOW: (response) => {
    return new ContextOverflowError(
      {
        promptTokens: readOptionalNumberField(response.typedFields, 'promptTokens'),
        cachedTokens: readOptionalNumberField(response.typedFields, 'cachedTokens'),
        requiredTokens: readOptionalNumberField(response.typedFields, 'requiredTokens'),
        ctxSize: readOptionalNumberField(response.typedFields, 'ctxSize')
      },
      readOptionalStringField(response.typedFields, 'modelId'),
      response.cause
    )
  },
  // Source-language autodetect now fails server-side (translate detection moved
  // into the worker), so this crosses the RPC and reconstructs as the typed
  // class -- matching the Python client's reconstructor.
  TRANSLATION_FAILED: (response) => {
    return new TranslationFailedError(response.message, response.cause)
  },
  // An encoder the inference host lacks fails an `outputFormat` request in the
  // worker; the format and the encoder's own message come back as fields.
  AUDIO_ENCODE_FAILED: (response) => {
    return new AudioEncodeFailedError(
      readStringField(response.typedFields, 'format', ''),
      readOptionalStringField(response.typedFields, 'details'),
      response.cause
    )
  },
  SESSION_ID_CONFLICT: (response) =>
    new SessionIdConflictError(
      readStringField(response.typedFields, 'sessionId', ''),
      response.cause
    ),
  SESSION_NOT_OPEN: (response) =>
    new SessionNotOpenError(readStringField(response.typedFields, 'sessionId', ''), response.cause),
  MODEL_LEASED: (response) =>
    new ModelLeasedError(
      readStringField(response.typedFields, 'modelId', ''),
      readOptionalNumberField(response.typedFields, 'leaseCount') ?? 0,
      response.cause
    ),
  OWNER_ONLY: (response) =>
    new OwnerOnlyError(
      readStringField(response.typedFields, 'operation', ''),
      readStringField(response.typedFields, 'sessionId', ''),
      response.cause
    ),
  MODEL_RECONFIGURED: (response) =>
    new ModelReconfiguredError(
      readStringField(response.typedFields, 'modelId', ''),
      response.cause
    ),
  CAPABILITY_NOT_GRANTED: (response) =>
    new CapabilityNotGrantedError(
      readStringField(response.typedFields, 'operation', ''),
      readStringField(response.typedFields, 'sessionId', ''),
      readOptionalStringField(response.typedFields, 'required') ?? null,
      response.cause
    ),
  // The engine's message carries the SDK's own prefix, so it is not repeated.
  REQUEST_VALIDATION_FAILED: (response) =>
    new RequestValidationFailedError(
      response.message.replace(/^Invalid request:\n/, ''),
      response.cause
    ),
  SESSION_GRANT_INVALID: (response) =>
    new SessionGrantInvalidError(
      readStringField(response.typedFields, 'sessionId', ''),
      readStringField(response.typedFields, 'permission', ''),
      readStringField(response.typedFields, 'details', ''),
      response.cause
    ),
  ENDPOINT_PROTOCOL_INCOMPATIBLE: (response) => {
    const supported = response.typedFields?.['supported']
    return new EndpointProtocolIncompatibleError(
      readStringField(response.typedFields, 'offered', 'unknown'),
      Array.isArray(supported) ? supported.filter((v): v is number => typeof v === 'number') : [],
      response.cause
    )
  },
  SESSION_TOKEN_REJECTED: (response) => new SessionTokenRejectedError(response.cause),
  HF_TOKEN_REQUIRED: (response) =>
    new HuggingFaceTokenRequiredError(
      readStringField(response.typedFields, 'url', ''),
      readOptionalNumberField(response.typedFields, 'httpStatus') ?? 0,
      response.cause
    ),
  HF_TOKEN_REJECTED: (response) =>
    new HuggingFaceTokenRejectedError(
      readStringField(response.typedFields, 'url', ''),
      readOptionalNumberField(response.typedFields, 'httpStatus') ?? 0,
      response.cause
    ),
  SESSION_ENDPOINT_UNAVAILABLE: (response) =>
    new SessionEndpointUnavailableError(
      readStringField(response.typedFields, 'details', response.message),
      response.cause
    ),
  SESSION_LIMIT_EXCEEDED: (response) =>
    new SessionLimitExceededError(
      readStringField(response.typedFields, 'sessionId', ''),
      readStringField(response.typedFields, 'limit', '') === 'maxActiveRequests'
        ? 'maxActiveRequests'
        : 'maxQueuedRequests',
      readOptionalNumberField(response.typedFields, 'value') ?? 0,
      response.cause
    )
}

/**
 * Rebuild the original server-thrown typed error from its serialised
 * envelope so consumer code can do
 * `if (err instanceof RequestRejectedByPolicyError) { ... }` across
 * the RPC boundary. Unknown error names fall through to the legacy
 * `RPCError` wrapper, which preserves `name`/`code`/`message` for
 * code-based predicates.
 */
export function reconstructError(response: ErrorResponse): Error {
  // Own-key gate: the map is an object literal, so a hostile name like
  // "constructor" would otherwise resolve through Object.prototype.
  const reconstructor =
    response.name && Object.prototype.hasOwnProperty.call(RECONSTRUCTORS, response.name)
      ? RECONSTRUCTORS[response.name]
      : undefined
  try {
    const error = reconstructor?.(response)
    return error ? attachRemoteContext(error, response) : new RPCError(response)
  } catch {
    // Defensive fall-through: if a reconstructor throws (e.g. a
    // future class adds a required constructor field and an older
    // server doesn't ship `typedFields`), surface the original error
    // via `RPCError` so consumers never see "couldn't reconstruct
    // error" obscuring the real one. The reconstructors here are
    // intentionally written to coerce missing fields to defensible
    // defaults (`String(x ?? "")`), so reaching this branch is the
    // edge case, not the norm.
    return new RPCError(response)
  }
}
