import { QvacErrorBase } from '@qvac/error'
import { ERROR_CODES } from '@/schemas/errors'
import type { CompletionStats, ToolCallWithCall } from '@/schemas/index'
import { createErrorOptions } from '@/errors/options'

// ============== Response / request validation ==============

export class InvalidResponseError extends QvacErrorBase {
  constructor(expected: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_RESPONSE_TYPE, [expected], cause))
  }
}

export class InvalidOperationError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_OPERATION_IN_RESPONSE, undefined, cause))
  }
}

export class StreamEndedError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.STREAM_ENDED_WITHOUT_RESPONSE, undefined, cause))
  }
}

export class InvalidToolsArrayError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_TOOLS_ARRAY, undefined, cause))
  }
}

export class InvalidToolSchemaError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_TOOL_SCHEMA, [details], cause))
  }
}

export class ModelTypeRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_TYPE_REQUIRED, undefined, cause))
  }
}

export class ModelSrcTypeMismatchError extends QvacErrorBase {
  constructor(inferred: string, resolved: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_SRC_TYPE_MISMATCH, [inferred, resolved], cause))
  }
}

export class RequestValidationFailedError extends QvacErrorBase {
  constructor(errors: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.REQUEST_VALIDATION_FAILED, [errors], cause))
  }
}

// ============== Dispatch ==============

export class RPCNoHandlerError extends QvacErrorBase {
  constructor(requestType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.RPC_NO_HANDLER, [requestType], cause))
  }
}

export class PluginsNotRegisteredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGINS_NOT_REGISTERED, [], cause))
  }
}

// ============== Config ==============

export class ConfigFileInvalidError extends QvacErrorBase {
  constructor(filePath: string, reason: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CONFIG_FILE_INVALID, [filePath, reason], cause))
  }
}

export class ConfigFileParseFailedError extends QvacErrorBase {
  constructor(filePath: string, error: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CONFIG_FILE_PARSE_FAILED, [filePath, error], cause))
  }
}

export class ConfigValidationFailedError extends QvacErrorBase {
  constructor(errors: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CONFIG_VALIDATION_FAILED, [errors], cause))
  }
}

export class ConfigAlreadySetError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CONFIG_ALREADY_SET, undefined, cause))
  }
}

export class ConfigReloadNotSupportedError extends QvacErrorBase {
  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CONFIG_RELOAD_NOT_SUPPORTED, [modelId], cause))
  }
}

// ============== Profiler ==============

export class ProfilerInvalidCapacityError extends QvacErrorBase {
  constructor(minCapacity: number, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PROFILER_INVALID_CAPACITY, [minCapacity], cause))
  }
}

// ============== Model registry ==============

export class ModelAlreadyRegisteredError extends QvacErrorBase {
  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_ALREADY_REGISTERED, [modelId], cause))
  }
}

export class ModelNotFoundError extends QvacErrorBase {
  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_NOT_FOUND, [modelId], cause))
  }
}

export class ModelNotLoadedError extends QvacErrorBase {
  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_NOT_LOADED, [modelId], cause))
  }
}

// ============== Model loading ==============

export class ModelLoadFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_LOAD_FAILED, details ? [details] : undefined, cause))
  }
}

export class ModelFileNotFoundError extends QvacErrorBase {
  constructor(modelPath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_FILE_NOT_FOUND, [modelPath], cause))
  }
}

export class ModelFileNotFoundInDirError extends QvacErrorBase {
  constructor(modelFile: string, modelDir: string, modelType: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.MODEL_FILE_NOT_FOUND_IN_DIR,
        [modelFile, modelDir, modelType],
        cause
      )
    )
  }
}

export class ModelFitRefusedError extends QvacErrorBase {
  constructor(modelType: string, reason: string, detail?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.MODEL_FIT_REFUSED,
        detail === undefined ? [modelType, reason] : [modelType, reason, detail],
        cause
      )
    )
  }
}

export class ModelFitRejectedError extends QvacErrorBase {
  constructor(modelType: string, detail: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_FIT_REJECTED, [modelType, detail], cause))
  }
}

export class ModelFileLocateFailedError extends QvacErrorBase {
  constructor(modelType: string, modelPath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_FILE_LOCATE_FAILED, [modelType, modelPath], cause))
  }
}

export class ProjectionModelRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PROJECTION_MODEL_REQUIRED, undefined, cause))
  }
}

export class VADModelRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.VAD_MODEL_REQUIRED, undefined, cause))
  }
}

export class TtsArtifactsRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.TTS_ARTIFACTS_REQUIRED, undefined, cause))
  }
}

export class TtsReferenceAudioRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.TTS_REFERENCE_AUDIO_REQUIRED, undefined, cause))
  }
}

export class LegacyParakeetModelDeprecatedError extends QvacErrorBase {
  constructor(legacyFields: readonly string[], cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.LEGACY_PARAKEET_MODEL_DEPRECATED,
        [legacyFields.join(', ')],
        cause
      )
    )
  }
}

export class LegacyTtsModelDeprecatedError extends QvacErrorBase {
  constructor(legacyFields: readonly string[], cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.LEGACY_TTS_MODEL_DEPRECATED, [legacyFields.join(', ')], cause)
    )
  }
}

// ============== Model operations ==============

/**
 * Partial completion payload attached to `InferenceCancelledError` when a
 * cancel hits mid-stream. Mirrors the named fields on `CompletionFinal`
 * so callers who want the partial output can read `.partial.text`,
 * `.partial.toolCalls`, `.partial.stats` directly without reaching for
 * a `Partial<CompletionFinal>` import.
 *
 * Fields are all optional: a same-tick cancel-before-begin races every
 * event; a cancel after the first content chunk carries `text` but no
 * `stats`; a cancel after a tool-call frame carries both.
 */
export interface InferenceCancelledPartial {
  text?: string
  toolCalls?: ToolCallWithCall[]
  stats?: CompletionStats
}

export class ModelUnloadFailedError extends QvacErrorBase {
  constructor(modelId?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.MODEL_UNLOAD_FAILED, modelId ? [modelId] : undefined, cause)
    )
  }
}

export class EmbedFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.EMBED_FAILED, details ? [details] : undefined, cause))
  }
}

export class EmbedNoEmbeddingsError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.EMBED_NO_EMBEDDINGS, undefined, cause))
  }
}

export class TranscriptionFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.TRANSCRIPTION_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class AudioFileNotFoundError extends QvacErrorBase {
  constructor(filePath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.AUDIO_FILE_NOT_FOUND, [filePath], cause))
  }
}

export class TranslationFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.TRANSLATION_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class CompletionFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.COMPLETION_FAILED, details ? [details] : undefined, cause))
  }
}

/** The overflow sizes as one record; fields admit explicit `undefined` so a parser result assigns directly. */
export type ContextOverflowErrorSizes = {
  promptTokens?: number | undefined
  cachedTokens?: number | undefined
  requiredTokens?: number | undefined
  ctxSize?: number | undefined
}

function normalizeContextOverflowArgs(
  sizesOrPromptTokens?: ContextOverflowErrorSizes | number,
  modelIdOrCtxSize?: string | number,
  causeOrModelId?: unknown,
  cause?: unknown,
  extraSizes?: { cachedTokens?: number | undefined; requiredTokens?: number | undefined }
): ContextOverflowErrorSizes & { modelId?: string | undefined; cause?: unknown } {
  if (typeof sizesOrPromptTokens === 'object' && sizesOrPromptTokens !== null) {
    return {
      ...sizesOrPromptTokens,
      modelId: modelIdOrCtxSize as string | undefined,
      cause: causeOrModelId
    }
  }
  // Only the two supported extra fields — a spread would let a wider,
  // structurally assignable extras object override the positional args.
  return {
    promptTokens: sizesOrPromptTokens,
    ctxSize: modelIdOrCtxSize as number | undefined,
    modelId: causeOrModelId as string | undefined,
    cause,
    cachedTokens: extraSizes?.cachedTokens,
    requiredTokens: extraSizes?.requiredTokens
  }
}

/**
 * Thrown when a request no longer fits the model's effective context
 * capacity — distinct from a generic `CompletionFailedError` so consumers
 * can drive UX (truncate, summarize, or surface a "increase ctxSize /
 * start a new thread" CTA) instead of treating it as an opaque failure.
 *
 * All size fields are optional: they carry whatever the addon guard
 * reported (a cold prompt, a warm cached-plus-prompt split, or a bare
 * overflow with no numbers). `modelId` is supplied by the handler that
 * wraps the addon error.
 *
 * Serializes its typed fields (`toErrorResponseFields`) so a receiver can
 * rebuild it after the error crosses a serialization boundary (an RPC
 * response).
 */
export class ContextOverflowError extends QvacErrorBase {
  /** The prompt alone, in tokens; unset when the source reported KV cells. */
  readonly promptTokens?: number
  /** Cached conversation on a warm-cache overflow, in `ctxSize` units. */
  readonly cachedTokens?: number
  /** Total the failing guard reported, in `ctxSize` units; can equal the window (`>=` triggers). */
  readonly requiredTokens?: number
  /** Effective per-request ceiling: `ctxSize` split across slots at `parallel > 1`. */
  readonly ctxSize?: number
  readonly modelId?: string

  /** Canonical form: the parsed sizes as one record. */
  // lunte-disable-next-line constructor-super -- overload declaration, no body; the implementation calls super
  constructor(contextSizes: ContextOverflowErrorSizes, modelId?: string, cause?: unknown)
  /** @deprecated Kept for external consumers of the published package; in-repo callers use the record form. */
  // lunte-disable-next-line constructor-super -- overload declaration, no body; the implementation calls super
  constructor(
    promptTokens?: number,
    ctxSize?: number,
    modelId?: string,
    cause?: unknown,
    extraSizes?: { cachedTokens?: number | undefined; requiredTokens?: number | undefined }
  )
  constructor(
    sizesOrPromptTokens?: ContextOverflowErrorSizes | number,
    modelIdOrCtxSize?: string | number,
    causeOrModelId?: unknown,
    cause?: unknown,
    extraSizes?: { cachedTokens?: number | undefined; requiredTokens?: number | undefined }
  ) {
    const n = normalizeContextOverflowArgs(
      sizesOrPromptTokens,
      modelIdOrCtxSize,
      causeOrModelId,
      cause,
      extraSizes
    )
    super(
      createErrorOptions(
        ERROR_CODES.CONTEXT_OVERFLOW,
        [
          n.promptTokens !== undefined ? String(n.promptTokens) : '',
          n.ctxSize !== undefined ? String(n.ctxSize) : '',
          n.modelId ?? '',
          n.cachedTokens !== undefined ? String(n.cachedTokens) : '',
          n.requiredTokens !== undefined ? String(n.requiredTokens) : ''
        ],
        n.cause
      )
    )
    if (n.promptTokens !== undefined) this.promptTokens = n.promptTokens
    if (n.ctxSize !== undefined) this.ctxSize = n.ctxSize
    if (n.modelId !== undefined) this.modelId = n.modelId
    if (n.cachedTokens !== undefined) this.cachedTokens = n.cachedTokens
    if (n.requiredTokens !== undefined) this.requiredTokens = n.requiredTokens
  }

  toErrorResponseFields(): Record<string, unknown> {
    return {
      ...(this.promptTokens !== undefined && { promptTokens: this.promptTokens }),
      ...(this.cachedTokens !== undefined && { cachedTokens: this.cachedTokens }),
      ...(this.requiredTokens !== undefined && { requiredTokens: this.requiredTokens }),
      ...(this.ctxSize !== undefined && { ctxSize: this.ctxSize }),
      ...(this.modelId !== undefined && { modelId: this.modelId })
    }
  }
}

export class AttachmentNotFoundError extends QvacErrorBase {
  constructor(path: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ATTACHMENT_NOT_FOUND, [path], cause))
  }
}

export class CancelFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CANCEL_FAILED, details ? [details] : undefined, cause))
  }
}

export class RequestIdConflictError extends QvacErrorBase {
  readonly requestId: string

  constructor(requestId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.REQUEST_ID_CONFLICT, [requestId], cause))
    this.requestId = requestId
  }

  /**
   * Surface typed fields on the serialized error envelope so a receiver can
   * rebuild this exact class from `typedFields` after the error is serialized
   * across a boundary (an RPC response). Without this,
   * `err instanceof RequestIdConflictError` would be `false` on the far side.
   */
  toErrorResponseFields(): Record<string, unknown> {
    return { requestId: this.requestId }
  }
}

export class RequestNotFoundError extends QvacErrorBase {
  readonly requestId: string

  constructor(requestId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.REQUEST_NOT_FOUND, [requestId], cause))
    this.requestId = requestId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { requestId: this.requestId }
  }
}

/**
 * Thrown by `await RequestRegistry.begin(...)` when a registered concurrency
 * policy refuses the request. Under the default queue policy a same-model
 * request waits FIFO rather than rejecting, so this fires on the bounded-queue
 * cases: an explicit `onOverflow: "reject"`, the per-model queue-depth cap, or
 * a `queueTimeoutMs` elapsing while waiting for a slot. Distinct from
 * `RequestIdConflictError`, which only fires on UUID collisions.
 */
export class RequestRejectedByPolicyError extends QvacErrorBase {
  readonly requestId: string
  readonly kind: string
  readonly modelId: string
  readonly reason: string

  constructor(requestId: string, kind: string, modelId: string, reason: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.REQUEST_REJECTED_BY_POLICY,
        [requestId, kind, modelId, reason],
        cause
      )
    )
    this.requestId = requestId
    this.kind = kind
    this.modelId = modelId
    this.reason = reason
  }

  toErrorResponseFields(): Record<string, unknown> {
    return {
      requestId: this.requestId,
      kind: this.kind,
      modelId: this.modelId,
      reason: this.reason
    }
  }
}

/** The limit a request ran past: see `DeadlineExceededError`. */
export type DeadlineBoundary = 'queue' | 'load' | 'run' | 'idle'

/**
 * Thrown when a request runs past a deadline the runtime enforces. The caller
 * receives it when the deadline passes; the request's native work is told to
 * stop and keeps its admission slot until it has stopped.
 *
 * `boundary` names the limit: `queue` (waiting for an admission slot), `load`
 * (loading a model), `run` (from admission to the end) or `idle` (time since
 * the last progress). `capability` is the capability contract the limit was
 * configured under; it is absent for `loadModel` and for a plugin handler
 * outside every contract.
 */
export class DeadlineExceededError extends QvacErrorBase {
  readonly requestId: string
  readonly boundary: DeadlineBoundary
  readonly timeoutMs: number
  readonly capability: string | undefined
  readonly modelId: string | undefined

  constructor(
    requestId: string,
    boundary: DeadlineBoundary,
    timeoutMs: number,
    capability?: string,
    modelId?: string,
    cause?: unknown
  ) {
    super(
      createErrorOptions(ERROR_CODES.DEADLINE_EXCEEDED, [requestId, boundary, timeoutMs], cause)
    )
    this.requestId = requestId
    this.boundary = boundary
    this.timeoutMs = timeoutMs
    this.capability = capability
    this.modelId = modelId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return {
      requestId: this.requestId,
      boundary: this.boundary,
      timeoutMs: this.timeoutMs,
      ...(this.capability !== undefined && { capability: this.capability }),
      ...(this.modelId !== undefined && { modelId: this.modelId })
    }
  }
}

/**
 * Thrown when a long-running inference request was cancelled before
 * completion. The `events` stream on `CompletionRun` ends normally with
 * `stopReason: "cancelled"` on the last `completionDone`, but the
 * promise-aggregates on the same run (`final` / `text` / `toolCalls` /
 * `stats`) reject with this error so callers can't accidentally treat a
 * cancelled run as a successful one.
 *
 * Carries:
 *  - `requestId` — correlates with `run.requestId` so callers know which
 *    in-flight request was cancelled when they fan out multiple cancels.
 *  - `partial` — whatever the aggregator accumulated up to the cancel
 *    point. Optional fields so consumers can opt into "show partial":
 *
 *      try { await run.text } catch (err) {
 *        if (err instanceof InferenceCancelledError) {
 *          renderPartial(err.partial.text);
 *        }
 *      }
 */
export class InferenceCancelledError extends QvacErrorBase {
  readonly requestId: string
  readonly partial: InferenceCancelledPartial

  constructor(requestId: string, partial: InferenceCancelledPartial = {}, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INFERENCE_CANCELLED, [requestId], cause))
    this.requestId = requestId
    this.partial = partial
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { requestId: this.requestId, partial: this.partial }
  }
}

export class AsyncDisposeUnavailableError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ASYNC_DISPOSE_UNAVAILABLE, [], cause))
  }
}

export class TextToSpeechFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.TEXT_TO_SPEECH_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class TextToSpeechStreamFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.TEXT_TO_SPEECH_STREAM_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class ModelTypeMismatchError extends QvacErrorBase {
  constructor(expectedType: string, providedType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_TYPE_MISMATCH, [expectedType, providedType], cause))
  }
}

export class ModelOperationNotSupportedError extends QvacErrorBase {
  readonly modelId: string
  readonly modelType: string
  readonly operation: string
  readonly supportedOperations: readonly string[]
  readonly suggestedModelTypes: readonly string[]

  constructor(
    modelId: string,
    modelType: string,
    operation: string,
    supportedOperations: readonly string[],
    suggestedModelTypes: readonly string[],
    cause?: unknown
  ) {
    super(
      createErrorOptions(
        ERROR_CODES.MODEL_OPERATION_NOT_SUPPORTED,
        [
          modelId,
          modelType,
          operation,
          supportedOperations.join(', '),
          suggestedModelTypes.join(', ')
        ],
        cause
      )
    )
    this.modelId = modelId
    this.modelType = modelType
    this.operation = operation
    this.supportedOperations = supportedOperations
    this.suggestedModelTypes = suggestedModelTypes
  }
}

export class ImageFileNotFoundError extends QvacErrorBase {
  constructor(filePath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.IMAGE_FILE_NOT_FOUND, [filePath], cause))
  }
}

export class InvalidImageInputError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_IMAGE_INPUT, undefined, cause))
  }
}

export class InvalidAudioInputError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.INVALID_AUDIO_INPUT, details ? [details] : undefined, cause)
    )
  }
}

export class AudioEncodeFailedError extends QvacErrorBase {
  readonly format: string
  readonly details: string | undefined
  constructor(format: string, details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.AUDIO_ENCODE_FAILED,
        details ? [format, details] : [format],
        cause
      )
    )
    this.format = format
    this.details = details
  }
  toErrorResponseFields(): Record<string, unknown> {
    return { format: this.format, ...(this.details !== undefined && { details: this.details }) }
  }
}

// ============== Vector index ==============

export class VectorIndexProviderUnavailableError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.VECTOR_INDEX_PROVIDER_UNAVAILABLE, undefined, cause))
  }
}

export class VectorIndexNotFoundError extends QvacErrorBase {
  constructor(indexId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.VECTOR_INDEX_NOT_FOUND, [indexId], cause))
  }
}

export class VectorIndexInvalidVectorsError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.VECTOR_INDEX_INVALID_VECTORS, [details], cause))
  }
}

export class VectorIndexFailedError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.VECTOR_INDEX_FAILED, [details], cause))
  }
}

// ============== Download / resource ==============

export class FileNotFoundError extends QvacErrorBase {
  constructor(path: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.FILE_NOT_FOUND, [path], cause))
  }
}

export class DownloadCancelledError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.DOWNLOAD_CANCELLED, undefined, cause))
  }
}

export class ChecksumValidationFailedError extends QvacErrorBase {
  readonly expected: string | undefined

  constructor(source: string, mismatch?: { expected: string; actual: string }, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.CHECKSUM_VALIDATION_FAILED,
        mismatch ? [source, mismatch.expected, mismatch.actual] : [source],
        cause
      )
    )
    this.expected = mismatch?.expected
  }
}

export class ChecksumInvalidError extends QvacErrorBase {
  constructor(source: string, value: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CHECKSUM_INVALID, [source, value], cause))
  }
}

export class ChecksumConflictError extends QvacErrorBase {
  constructor(source: string, given: string, catalog: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CHECKSUM_CONFLICT, [source, given, catalog], cause))
  }
}

export class ChecksumUnsupportedSourceError extends QvacErrorBase {
  constructor(source: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CHECKSUM_UNSUPPORTED_SOURCE, [source], cause))
  }
}

export class InsecureModelSourceError extends QvacErrorBase {
  constructor(url: string, reason: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INSECURE_MODEL_SOURCE, [url, reason], cause))
  }
}

export class ChecksumUnavailableError extends QvacErrorBase {
  constructor(url: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CHECKSUM_UNAVAILABLE, [url], cause))
  }
}

export class HTTPError extends QvacErrorBase {
  /** HTTP status code; `0` denotes a connection/network failure (no response). */
  readonly httpStatus: number

  constructor(status: number, statusText: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.HTTP_ERROR, [status, statusText], cause))
    this.httpStatus = status
  }
}

/** Hugging Face answered 401 or 403 and the runtime has no access token to send. */
export class HuggingFaceTokenRequiredError extends QvacErrorBase {
  readonly url: string
  readonly httpStatus: number

  constructor(url: string, status: number, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.HF_TOKEN_REQUIRED, [url, status], cause))
    this.url = url
    this.httpStatus = status
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { url: this.url, httpStatus: this.httpStatus }
  }
}

/** Hugging Face answered 401 or 403 to a request that carried the access token. */
export class HuggingFaceTokenRejectedError extends QvacErrorBase {
  readonly url: string
  readonly httpStatus: number

  constructor(url: string, status: number, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.HF_TOKEN_REJECTED, [url, status], cause))
    this.url = url
    this.httpStatus = status
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { url: this.url, httpStatus: this.httpStatus }
  }
}

export class NoResponseBodyError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.NO_RESPONSE_BODY, undefined, cause))
  }
}

export class ResponseBodyNotReadableError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.RESPONSE_BODY_NOT_READABLE, undefined, cause))
  }
}

export class NoBlobFoundError extends QvacErrorBase {
  constructor(fileName: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.NO_BLOB_FOUND, [fileName], cause))
  }
}

export class DownloadAssetFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.DOWNLOAD_ASSET_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class SeedingNotSupportedError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SEEDING_NOT_SUPPORTED, undefined, cause))
  }
}

export class SeedOptionRemovedError extends QvacErrorBase {
  readonly operation: 'loadModel' | 'downloadAsset'

  constructor(operation: 'loadModel' | 'downloadAsset', cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SEED_OPTION_REMOVED, [operation], cause))
    this.operation = operation
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { operation: this.operation }
  }
}

export class SeedingOwnedByAnotherProcessError extends QvacErrorBase {
  readonly ownerPid: number | undefined

  constructor(ownerPid?: number, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.SEEDING_OWNED_BY_ANOTHER_PROCESS,
        [ownerPid === undefined ? '' : ` (pid ${ownerPid})`],
        cause
      )
    )
    this.ownerPid = ownerPid
  }

  toErrorResponseFields(): Record<string, unknown> {
    return this.ownerPid === undefined ? {} : { ownerPid: this.ownerPid }
  }
}

export class SeedingFailedError extends QvacErrorBase {
  readonly details: string

  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SEEDING_FAILED, [details], cause))
    this.details = details
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { details: this.details }
  }
}

export class SeedingSourceNotSupportedError extends QvacErrorBase {
  readonly source: string
  readonly reason: string

  constructor(source: string, reason: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SEEDING_SOURCE_NOT_SUPPORTED, [source, reason], cause))
    this.source = source
    this.reason = reason
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { source: this.source, reason: this.reason }
  }
}

export class HyperdriveDownloadFailedError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.HYPERDRIVE_DOWNLOAD_FAILED, [details], cause))
  }
}

export class RegistryDownloadFailedError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.REGISTRY_DOWNLOAD_FAILED, [details], cause))
  }
}

export class InvalidShardUrlPatternError extends QvacErrorBase {
  constructor(url: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_SHARD_URL_PATTERN, [url], cause))
  }
}

export class ArchiveExtractionFailedError extends QvacErrorBase {
  constructor(archivePath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ARCHIVE_EXTRACTION_FAILED, [archivePath], cause))
  }
}

export class ArchiveUnsupportedTypeError extends QvacErrorBase {
  constructor(archivePath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ARCHIVE_UNSUPPORTED_TYPE, [archivePath], cause))
  }
}

export class ArchiveMissingShardsError extends QvacErrorBase {
  constructor(missingFile: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ARCHIVE_MISSING_SHARDS, [missingFile], cause))
  }
}

export class PartialDownloadOfflineError extends QvacErrorBase {
  constructor(url: string, downloadedBytes: number, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.PARTIAL_DOWNLOAD_OFFLINE,
        [url, String(downloadedBytes)],
        cause
      )
    )
  }
}

// ============== Cache operations ==============

export class DeleteCacheFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.DELETE_CACHE_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class CleanupStorageFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.CLEANUP_STORAGE_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class InvalidDeleteCacheParamsError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_DELETE_CACHE_PARAMS, undefined, cause))
  }
}

export class CacheDirNotAbsoluteError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.CACHE_DIR_NOT_ABSOLUTE, undefined, cause))
  }
}

export class CacheDirNotWritableError extends QvacErrorBase {
  constructor(cacheDir: string, details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.CACHE_DIR_NOT_WRITABLE,
        details ? [cacheDir, details] : [cacheDir],
        cause
      )
    )
  }
}

export class InvalidSeedFromParamsError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_SEED_FROM_PARAMS, undefined, cause))
  }
}

export class KvCacheSeedSourceNotFoundError extends QvacErrorBase {
  readonly seedFrom: string
  readonly modelId: string

  constructor(seedFrom: string, modelId: string, cause?: unknown) {
    super(
      createErrorOptions(ERROR_CODES.KV_CACHE_SEED_SOURCE_NOT_FOUND, [seedFrom, modelId], cause)
    )
    this.seedFrom = seedFrom
    this.modelId = modelId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { seedFrom: this.seedFrom, modelId: this.modelId }
  }
}

export class KvCacheSeedSharingDisabledError extends QvacErrorBase {
  readonly modelId: string

  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.KV_CACHE_SEED_SHARING_DISABLED, [modelId], cause))
    this.modelId = modelId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { modelId: this.modelId }
  }
}

// ============== System / runtime ==============

export class FFmpegNotAvailableError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.FFMPEG_NOT_AVAILABLE, undefined, cause))
  }
}

export class AudioPlayerFailedError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.AUDIO_PLAYER_FAILED, [details], cause))
  }
}

export class InvalidAudioChunkError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.INVALID_AUDIO_CHUNK_TYPE, undefined, cause))
  }
}

// ============== RPC transport ==============

export class RPCNoDataReceivedError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.RPC_NO_DATA_RECEIVED, undefined, cause))
  }
}

export class RPCUnknownRequestTypeError extends QvacErrorBase {
  constructor(requestType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.RPC_UNKNOWN_REQUEST_TYPE, [requestType], cause))
  }
}

// ============== Plugin ==============

export class PluginNotFoundError extends QvacErrorBase {
  constructor(modelType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGIN_NOT_FOUND, [modelType], cause))
  }
}

export class PluginHandlerNotFoundError extends QvacErrorBase {
  constructor(modelType: string, handler: string, availableHandlers?: string[], cause?: unknown) {
    const serializedHandlers = availableHandlers?.join(', ') ?? ''
    super(
      createErrorOptions(
        ERROR_CODES.PLUGIN_HANDLER_NOT_FOUND,
        [modelType, handler, serializedHandlers],
        cause
      )
    )
  }
}

export class PluginRequestValidationFailedError extends QvacErrorBase {
  constructor(handler: string, details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.PLUGIN_REQUEST_VALIDATION_FAILED,
        details ? [handler, details] : [handler],
        cause
      )
    )
  }
}

export class PluginResponseValidationFailedError extends QvacErrorBase {
  constructor(handler: string, details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.PLUGIN_RESPONSE_VALIDATION_FAILED,
        details ? [handler, details] : [handler],
        cause
      )
    )
  }
}

export class PluginAlreadyRegisteredError extends QvacErrorBase {
  constructor(modelType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGIN_ALREADY_REGISTERED, [modelType], cause))
  }
}

export class PluginModelTypeReservedError extends QvacErrorBase {
  constructor(modelType: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGIN_MODEL_TYPE_RESERVED, [modelType], cause))
  }
}

export class PluginLoadConfigValidationFailedError extends QvacErrorBase {
  constructor(modelType: string, details: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.PLUGIN_LOAD_CONFIG_VALIDATION_FAILED,
        [modelType, details],
        cause
      )
    )
  }
}

export class PluginHandlerTypeMismatchError extends QvacErrorBase {
  constructor(handlerName: string, expected: string, actual: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.PLUGIN_HANDLER_TYPE_MISMATCH,
        [handlerName, expected, actual],
        cause
      )
    )
  }
}

export class PluginLoggingInvalidError extends QvacErrorBase {
  constructor(modelType: string, reason: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGIN_LOGGING_INVALID, [modelType, reason], cause))
  }
}

export class PluginDefinitionInvalidError extends QvacErrorBase {
  constructor(modelType: string, details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PLUGIN_DEFINITION_INVALID, [modelType, details], cause))
  }
}

// ============== Lifecycle ==============

export class LifecycleSuspendFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.LIFECYCLE_SUSPEND_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class LifecycleResumeFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.LIFECYCLE_RESUME_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class LifecycleOperationBlockedError extends QvacErrorBase {
  constructor(requestType: string, lifecycleState: string) {
    super(
      createErrorOptions(ERROR_CODES.LIFECYCLE_OPERATION_BLOCKED, [requestType, lifecycleState])
    )
  }
}

// ============== Caller sessions and model leases ==============

export class SessionIdConflictError extends QvacErrorBase {
  readonly sessionId: string

  constructor(sessionId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SESSION_ID_CONFLICT, [sessionId], cause))
    this.sessionId = sessionId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { sessionId: this.sessionId }
  }
}

export class SessionNotOpenError extends QvacErrorBase {
  readonly sessionId: string

  constructor(sessionId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SESSION_NOT_OPEN, [sessionId], cause))
    this.sessionId = sessionId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { sessionId: this.sessionId }
  }
}

export type SessionEndReason = 'closed' | 'shutdown' | 'crashed' | 'disconnected'

/**
 * A call on a session handle after the session ended: it was closed
 * (`closed`), the runtime shut down (`shutdown`), the worker running it
 * crashed (`crashed`), or the connection to a runtime in another process
 * ended (`disconnected`). Raised locally, before any request is sent.
 */
export class SessionInvalidatedError extends QvacErrorBase {
  // A subclass sets its own code; `@qvac/sdk` keeps the code it shipped with.
  protected static readonly errorCode: number = ERROR_CODES.SESSION_ENDED

  readonly sessionId: string
  readonly reason: SessionEndReason

  constructor(sessionId: string, reason: SessionEndReason, cause?: unknown) {
    super(createErrorOptions(new.target.errorCode, [sessionId, reason], cause))
    this.sessionId = sessionId
    this.reason = reason
  }
}

/** A `reloadConfig` on a model another session holds a lease on. */
export class ModelLeasedError extends QvacErrorBase {
  readonly modelId: string
  readonly leaseCount: number

  constructor(modelId: string, leaseCount: number, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_LEASED, [modelId, String(leaseCount)], cause))
    this.modelId = modelId
    this.leaseCount = leaseCount
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { modelId: this.modelId, leaseCount: this.leaseCount }
  }
}

/**
 * A load whose configuration hash names a model that a reload has since
 * reconfigured, from a session that holds no lease on it.
 */
export class ModelReconfiguredError extends QvacErrorBase {
  readonly modelId: string

  constructor(modelId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.MODEL_RECONFIGURED, [modelId], cause))
    this.modelId = modelId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { modelId: this.modelId }
  }
}

/**
 * A session with a grant called an operation the grant does not cover.
 * `required` is the permission the call needs, or `null` for a plugin handler
 * that no capability contract of its plugin lists, which no grant can cover.
 */
export class CapabilityNotGrantedError extends QvacErrorBase {
  readonly operation: string
  readonly sessionId: string
  readonly required: string | null

  constructor(operation: string, sessionId: string, required: string | null, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.CAPABILITY_NOT_GRANTED,
        [
          operation,
          sessionId,
          required === null
            ? 'no capability contract lists it, so no grant covers it'
            : `it needs the permission "${required}"`
        ],
        cause
      )
    )
    this.operation = operation
    this.sessionId = sessionId
    this.required = required
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { operation: this.operation, sessionId: this.sessionId, required: this.required }
  }
}

/** An `openSession` whose grant names a permission the runtime does not have. */
export class SessionGrantInvalidError extends QvacErrorBase {
  readonly sessionId: string
  readonly permission: string
  readonly details: string

  constructor(sessionId: string, permission: string, details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SESSION_GRANT_INVALID, [sessionId, details], cause))
    this.sessionId = sessionId
    this.permission = permission
    this.details = details
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { sessionId: this.sessionId, permission: this.permission, details: this.details }
  }
}

/**
 * A session's request would have to wait, and the session may not queue
 * another request: it already has `maxQueuedRequests` waiting. A request waits
 * when the session has `maxActiveRequests` active, or when the model it needs
 * is busy with other requests, so a session with `maxQueuedRequests: 0` is
 * refused also when it is under both limits and the model is busy. The request
 * was refused before it started, so it holds nothing. Trying again can succeed
 * once one of the session's requests has ended or the model has a free slot.
 */
export class SessionLimitExceededError extends QvacErrorBase {
  readonly sessionId: string
  readonly limit: 'maxActiveRequests' | 'maxQueuedRequests'
  readonly value: number
  readonly recoverable = true

  constructor(
    sessionId: string,
    limit: 'maxActiveRequests' | 'maxQueuedRequests',
    value: number,
    cause?: unknown
  ) {
    super(
      createErrorOptions(
        ERROR_CODES.SESSION_LIMIT_EXCEEDED,
        [
          sessionId,
          limit === 'maxActiveRequests'
            ? `it has ${value} active request(s), its maxActiveRequests, and may queue none`
            : `the request would have to wait and the session may queue at most ${value} request(s) (maxQueuedRequests)`
        ],
        cause
      )
    )
    this.sessionId = sessionId
    this.limit = limit
    this.value = value
  }

  toErrorResponseFields(): Record<string, unknown> {
    return {
      sessionId: this.sessionId,
      limit: this.limit,
      value: this.value,
      recoverable: this.recoverable
    }
  }
}

export class OwnerOnlyError extends QvacErrorBase {
  readonly operation: string
  readonly sessionId: string

  constructor(operation: string, sessionId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.OWNER_ONLY, [operation, sessionId], cause))
    this.operation = operation
    this.sessionId = sessionId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { operation: this.operation, sessionId: this.sessionId }
  }
}

// ============== Runtime endpoint ==============
//
// `recoverable` tells a caller whether trying again can succeed without a new
// session token. It says nothing about whether an interrupted request is safe
// to send again.

/**
 * A descriptor or a `hello` that names a protocol or a protocol version this
 * side does not speak. `offered` is what the other side named.
 */
export class EndpointProtocolIncompatibleError extends QvacErrorBase {
  readonly offered: string
  readonly supported: readonly number[]
  readonly recoverable = false

  constructor(offered: string | number, supported: readonly number[], cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE,
        [String(offered), supported.join(', ')],
        cause
      )
    )
    this.offered = String(offered)
    this.supported = supported
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { offered: this.offered, supported: this.supported, recoverable: this.recoverable }
  }
}

/**
 * A connection whose token the runtime does not accept. Unknown, expired and
 * already used tokens and a wrong proof give the same error, so a peer learns
 * nothing about a token it does not hold.
 */
export class SessionTokenRejectedError extends QvacErrorBase {
  readonly recoverable = false

  constructor(cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SESSION_TOKEN_REJECTED, undefined, cause))
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { recoverable: this.recoverable }
  }
}

/** The runtime could not open the listener that accepts session connections. */
export class SessionEndpointUnavailableError extends QvacErrorBase {
  readonly details: string

  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.SESSION_ENDPOINT_UNAVAILABLE, [details], cause))
    this.details = details
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { details: this.details }
  }
}

/**
 * The connection of a session in another process ended: the runtime stopped,
 * its owner closed it, or the connection broke. The runtime has dropped the
 * session, so no call on it can succeed again.
 */
export class EndpointConnectionLostError extends QvacErrorBase {
  readonly sessionId: string
  readonly recoverable = false

  constructor(sessionId: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ENDPOINT_CONNECTION_LOST, [sessionId], cause))
    this.sessionId = sessionId
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { sessionId: this.sessionId, recoverable: this.recoverable }
  }
}

/**
 * Why connecting failed. `timeout`: the runtime did not finish the handshake in
 * time, and the token is still unused if the runtime never saw the proof.
 * `unreachable`: nothing accepts connections at the descriptor's address, or
 * the connection closed before the handshake finished.
 * `capacity`: the runtime already holds its maximum number of caller
 * connections; the token is still unused.
 * `wrong-runtime`: the process at the address could not prove that it holds
 * the token, so it is not the runtime that minted it.
 */
export type EndpointConnectFailure = 'timeout' | 'unreachable' | 'capacity' | 'wrong-runtime'

export class EndpointConnectFailedError extends QvacErrorBase {
  readonly reason: EndpointConnectFailure
  readonly recoverable: boolean

  constructor(reason: EndpointConnectFailure, details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.ENDPOINT_CONNECT_FAILED, [reason, details], cause))
    this.reason = reason
    this.recoverable = reason === 'timeout' || reason === 'capacity'
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { reason: this.reason, recoverable: this.recoverable }
  }
}

// ============== Security ==============

export class PathTraversalError extends QvacErrorBase {
  constructor(component: string, basePath: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.PATH_TRAVERSAL, [component, basePath], cause))
  }
}

// ============== Model registry query ==============

export class ModelRegistryQueryFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.QVAC_MODEL_REGISTRY_QUERY_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class ModelRegistryModelNotFoundError extends QvacErrorBase {
  readonly registrySource: string
  readonly registryPath: string

  constructor(registrySource: string, registryPath: string, cause?: unknown) {
    super(
      createErrorOptions(
        ERROR_CODES.QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND,
        [registrySource, registryPath],
        cause
      )
    )
    this.registrySource = registrySource
    this.registryPath = registryPath
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { registrySource: this.registrySource, registryPath: this.registryPath }
  }
}

/**
 * @deprecated No longer raised: each app has its own registry store. Kept so
 * callers that check for it still compile.
 *
 * Another QVAC process had the model registry for longer than this call would
 * wait. `holder` is `legacy` when that process runs an older SDK, which keeps
 * the registry until it exits; `current` when it runs this one and will hand it
 * over once its own registry work ends. `waitedMs` is how long this call waited.
 */
export class ModelRegistryBusyError extends QvacErrorBase {
  readonly holder: 'current' | 'legacy'
  readonly waitedMs: number

  constructor(holder: 'current' | 'legacy', waitedMs: number, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.QVAC_MODEL_REGISTRY_BUSY, [holder, waitedMs], cause))
    this.holder = holder
    this.waitedMs = waitedMs
  }

  toErrorResponseFields(): Record<string, unknown> {
    return { holder: this.holder, waitedMs: this.waitedMs }
  }
}

export class RpcServerOperationError extends QvacErrorBase {
  readonly operation: string
  readonly details: string
  constructor(operation: string, details: string, cause?: unknown) {
    super(createErrorOptions(ERROR_CODES.RPC_SERVER_OPERATION_FAILED, [operation, details], cause))
    this.operation = operation
    this.details = details
  }
  toErrorResponseFields(): Record<string, unknown> {
    return { operation: this.operation, details: this.details }
  }
}
