import { addCodes, isCodeRegistered, type ErrorCodesMap } from '@qvac/error'
// Load @qvac/inference's registration first, then add only codes not already present, so a
// shared @qvac/error instance (packed consumers, the Bare worker) is not double-registered.
import { modelRegistryBusyMessage } from '@qvac/inference/surface'

// Server-side error codes (52,001-54,000 range for this SDK)
export const SDK_SERVER_ERROR_CODES = {
  // Model Registry Errors (52,001-52,199)
  MODEL_ALREADY_REGISTERED: 52001,
  MODEL_NOT_FOUND: 52002,
  MODEL_NOT_LOADED: 52003,
  UNKNOWN_MODEL_TYPE: 52005,

  // Model Loading Errors (52,200-52,399)
  MODEL_LOAD_FAILED: 52200,
  MODEL_FILE_NOT_FOUND: 52201,
  MODEL_FILE_NOT_FOUND_IN_DIR: 52202,
  MODEL_FILE_LOCATE_FAILED: 52203,
  PROJECTION_MODEL_REQUIRED: 52204,
  VAD_MODEL_REQUIRED: 52205,
  TTS_ARTIFACTS_REQUIRED: 52208,
  TTS_REFERENCE_AUDIO_REQUIRED: 52209,
  LEGACY_PARAKEET_MODEL_DEPRECATED: 52210,
  LEGACY_TTS_MODEL_DEPRECATED: 52211,
  MODEL_FIT_REFUSED: 52212,
  MODEL_FIT_REJECTED: 52213,

  // Model Operations (52,400-52,799)
  RPC_SERVER_OPERATION_FAILED: 52423,
  MODEL_UNLOAD_FAILED: 52400,
  EMBED_FAILED: 52401,
  EMBED_NO_EMBEDDINGS: 52402,
  TRANSCRIPTION_FAILED: 52403,
  AUDIO_FILE_NOT_FOUND: 52404,
  TRANSLATION_FAILED: 52405,
  COMPLETION_FAILED: 52406,
  ATTACHMENT_NOT_FOUND: 52407,
  CANCEL_FAILED: 52408,
  TEXT_TO_SPEECH_FAILED: 52409,
  CONFIG_RELOAD_NOT_SUPPORTED: 52410,
  MODEL_TYPE_MISMATCH: 52411,
  OCR_FAILED: 52412,
  IMAGE_FILE_NOT_FOUND: 52413,
  INVALID_IMAGE_INPUT: 52414,
  TEXT_TO_SPEECH_STREAM_FAILED: 52415,
  MODEL_OPERATION_NOT_SUPPORTED: 52416,
  REQUEST_ID_CONFLICT: 52417,
  REQUEST_NOT_FOUND: 52418,
  INFERENCE_CANCELLED: 52419,
  REQUEST_REJECTED_BY_POLICY: 52420,
  CONTEXT_OVERFLOW: 52421,
  INVALID_AUDIO_INPUT: 52422,
  AUDIO_ENCODE_FAILED: 52424,
  DEADLINE_EXCEEDED: 52425,

  // Vector index (52,850-52,899)
  VECTOR_INDEX_PROVIDER_UNAVAILABLE: 52850,
  VECTOR_INDEX_NOT_FOUND: 52851,
  VECTOR_INDEX_INVALID_VECTORS: 52852,
  VECTOR_INDEX_FAILED: 52853,

  // Download/Resource Errors (53,000-53,199)
  FILE_NOT_FOUND: 53000,
  DOWNLOAD_CANCELLED: 53001,
  CHECKSUM_VALIDATION_FAILED: 53002,
  HTTP_ERROR: 53003,
  NO_RESPONSE_BODY: 53004,
  RESPONSE_BODY_NOT_READABLE: 53005,
  NO_BLOB_FOUND: 53006,
  DOWNLOAD_ASSET_FAILED: 53007,
  SEEDING_NOT_SUPPORTED: 53008,
  HYPERDRIVE_DOWNLOAD_FAILED: 53009,
  INVALID_SHARD_URL_PATTERN: 53010,
  ARCHIVE_EXTRACTION_FAILED: 53011,
  ARCHIVE_UNSUPPORTED_TYPE: 53012,
  ARCHIVE_MISSING_SHARDS: 53013,
  PARTIAL_DOWNLOAD_OFFLINE: 53014,
  REGISTRY_DOWNLOAD_FAILED: 53015,
  INSECURE_MODEL_SOURCE: 53016,
  CHECKSUM_UNAVAILABLE: 53017,
  CHECKSUM_INVALID: 53018,
  CHECKSUM_CONFLICT: 53019,
  CHECKSUM_UNSUPPORTED_SOURCE: 53020,
  HF_TOKEN_REQUIRED: 53021,
  HF_TOKEN_REJECTED: 53022,
  SEED_OPTION_REMOVED: 53023,
  SEEDING_OWNED_BY_ANOTHER_PROCESS: 53024,
  SEEDING_FAILED: 53025,
  SEEDING_SOURCE_NOT_SUPPORTED: 53026,

  // Cache Operations (53,200-53,349)
  DELETE_CACHE_FAILED: 53200,
  INVALID_DELETE_CACHE_PARAMS: 53201,
  CACHE_DIR_NOT_ABSOLUTE: 53202,
  CACHE_DIR_NOT_WRITABLE: 53203,
  INVALID_SEED_FROM_PARAMS: 53204,
  KV_CACHE_SEED_SOURCE_NOT_FOUND: 53205,
  KV_CACHE_SEED_SHARING_DISABLED: 53206,
  CLEANUP_STORAGE_FAILED: 53207,

  // Config Operations (53,350-53,499)
  SET_CONFIG_FAILED: 53350,
  CONFIG_ALREADY_SET: 53351,

  // System/Runtime (53,500-53,699)
  FFMPEG_NOT_AVAILABLE: 53500,
  AUDIO_PLAYER_FAILED: 53501,
  INVALID_AUDIO_CHUNK_TYPE: 53502,
  ASYNC_DISPOSE_UNAVAILABLE: 53503,

  // RPC (Server-side) (53,700-53,849)
  RPC_NO_DATA_RECEIVED: 53703,
  RPC_UNKNOWN_REQUEST_TYPE: 53704,

  // Plugin Errors (53,850-53,899)
  PLUGIN_NOT_FOUND: 53850,
  PLUGIN_HANDLER_NOT_FOUND: 53851,
  PLUGIN_REQUEST_VALIDATION_FAILED: 53852,
  PLUGIN_RESPONSE_VALIDATION_FAILED: 53853,
  PLUGIN_ALREADY_REGISTERED: 53854,
  PLUGIN_HANDLER_TYPE_MISMATCH: 53855,
  PLUGIN_LOGGING_INVALID: 53856,
  PLUGIN_DEFINITION_INVALID: 53857,
  PLUGIN_MODEL_TYPE_RESERVED: 53858,
  PLUGIN_LOAD_CONFIG_VALIDATION_FAILED: 53859,

  // Lifecycle (53,600-53,610)
  LIFECYCLE_SUSPEND_FAILED: 53600,
  LIFECYCLE_RESUME_FAILED: 53601,
  LIFECYCLE_OPERATION_BLOCKED: 53602,

  // Caller sessions and model leases (53,620-53,649)
  SESSION_ID_CONFLICT: 53620,
  SESSION_NOT_OPEN: 53621,
  MODEL_LEASED: 53622,
  OWNER_ONLY: 53623,
  MODEL_RECONFIGURED: 53624,
  CAPABILITY_NOT_GRANTED: 53625,
  SESSION_GRANT_INVALID: 53626,
  ENDPOINT_PROTOCOL_INCOMPATIBLE: 53627,
  SESSION_TOKEN_REJECTED: 53628,
  SESSION_ENDPOINT_UNAVAILABLE: 53629,
  ENDPOINT_CONNECTION_LOST: 53630,
  ENDPOINT_CONNECT_FAILED: 53631,
  SESSION_LIMIT_EXCEEDED: 53632,

  // Security (53,900-53,949)
  PATH_TRAVERSAL: 53900,

  // QVAC Model Registry Operations (53,950-54,000)
  // Note: Registry client errors (19,001-20,000) are re-thrown directly
  QVAC_MODEL_REGISTRY_QUERY_FAILED: 53950,
  QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND: 53951,
  /** @deprecated No longer raised: each app has its own registry store. */
  QVAC_MODEL_REGISTRY_BUSY: 53952
} as const

const serverErrorDefinitions: ErrorCodesMap = {
  // Model Registry Errors (52,001-52,199)
  [SDK_SERVER_ERROR_CODES.MODEL_ALREADY_REGISTERED]: {
    name: 'MODEL_ALREADY_REGISTERED',
    message: (modelId: string) => `Model with ID "${modelId}" is already registered`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_NOT_FOUND]: {
    name: 'MODEL_NOT_FOUND',
    message: (modelId: string) => `Model with ID "${modelId}" not found`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_NOT_LOADED]: {
    name: 'MODEL_NOT_LOADED',
    message: (modelId: string) => `Model with ID "${modelId}" is not loaded`
  },
  [SDK_SERVER_ERROR_CODES.UNKNOWN_MODEL_TYPE]: {
    name: 'UNKNOWN_MODEL_TYPE',
    message: (modelType: string) =>
      `Unknown model type: ${modelType}. If using a custom worker bundle, ensure the plugin for "${modelType}" is included in your qvac.config plugins array and rebuild with "qvac sdk bundle" from @qvac/cli, or "qvac-sdk bundle".`
  },

  // Model Loading Errors (52,200-52,399)
  [SDK_SERVER_ERROR_CODES.MODEL_LOAD_FAILED]: {
    name: 'MODEL_LOAD_FAILED',
    message: (details?: string) => `Failed to load model${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_FILE_NOT_FOUND]: {
    name: 'MODEL_FILE_NOT_FOUND',
    message: (modelPath: string) => `Model file not found: ${modelPath}`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_FILE_NOT_FOUND_IN_DIR]: {
    name: 'MODEL_FILE_NOT_FOUND_IN_DIR',
    message: (modelFile: string, modelDir: string, modelType: string) =>
      `${modelType} model file ${modelFile} not found in directory ${modelDir}`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_FILE_LOCATE_FAILED]: {
    name: 'MODEL_FILE_LOCATE_FAILED',
    message: (modelType: string, modelPath: string) =>
      `Failed to locate ${modelType} model file: ${modelPath}`
  },
  [SDK_SERVER_ERROR_CODES.PROJECTION_MODEL_REQUIRED]: {
    name: 'PROJECTION_MODEL_REQUIRED',
    message: 'Projection model source is required for multimodal LLM models'
  },
  [SDK_SERVER_ERROR_CODES.VAD_MODEL_REQUIRED]: {
    name: 'VAD_MODEL_REQUIRED',
    message: 'VAD model source is required for this configuration'
  },
  [SDK_SERVER_ERROR_CODES.TTS_ARTIFACTS_REQUIRED]: {
    name: 'TTS_ARTIFACTS_REQUIRED',
    message:
      'TTS (Chatterbox) requires s3genModelSrc in modelConfig (companion S3Gen GGUF) and the primary T3 GGUF via modelSrc'
  },
  [SDK_SERVER_ERROR_CODES.TTS_REFERENCE_AUDIO_REQUIRED]: {
    name: 'TTS_REFERENCE_AUDIO_REQUIRED',
    message:
      'TTS (Chatterbox) requires referenceAudioSrc (path or URL to a WAV file for voice cloning)'
  },
  [SDK_SERVER_ERROR_CODES.LEGACY_PARAKEET_MODEL_DEPRECATED]: {
    name: 'LEGACY_PARAKEET_MODEL_DEPRECATED',
    message: (legacyFields?: string) =>
      `Legacy parakeet ONNX modelConfig fields are no longer supported (${legacyFields ?? 'unknown fields'}). As of @qvac/transcription-parakeet 0.6.0 the addon ships as a single GGUF that auto-detects TDT / CTC / EOU / Sortformer from GGUF metadata. Supply the GGUF via the top-level modelSrc (e.g. loadModel({ modelSrc: PARAKEET_TDT_0_6B_V3_Q8_0, modelType: "parakeet" })).`
  },
  [SDK_SERVER_ERROR_CODES.LEGACY_TTS_MODEL_DEPRECATED]: {
    name: 'LEGACY_TTS_MODEL_DEPRECATED',
    message: (legacyFields?: string) =>
      `Legacy ONNX TTS modelConfig fields are no longer supported (${legacyFields ?? 'unknown fields'}). As of @qvac/tts-ggml the addon uses GGUF bundles: supply the primary GGUF via modelSrc, set language in modelConfig, and for Chatterbox add s3genModelSrc (e.g. loadModel({ modelSrc: TTS_T3_TURBO_EN_CHATTERBOX_Q8_0, modelType: "tts", modelConfig: { ttsEngine: "chatterbox", language: "en", s3genModelSrc: TTS_S3GEN_EN_CHATTERBOX } })). Supertonic multilingual mode is selected by the GGUF (e.g. TTS_MULTILINGUAL_SUPERTONIC2_Q8_0) plus language — not ttsSupertonicMultilingual.`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_FIT_REFUSED]: {
    name: 'MODEL_FIT_REFUSED',
    message: (modelType: string, reason: string, detail?: string) =>
      `${modelType}: the engine fitter projects this load will not fit (${reason})${
        detail ? `: ${detail}` : ''
      }`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_FIT_REJECTED]: {
    name: 'MODEL_FIT_REJECTED',
    message: (modelType: string, detail: string) =>
      `${modelType}: the engine fitter could not assess this load (${detail})`
  },

  // Model Operations (52,400-52,799)
  [SDK_SERVER_ERROR_CODES.RPC_SERVER_OPERATION_FAILED]: {
    name: 'RPC_SERVER_OPERATION_FAILED',
    message: (operation: string, details: string) => `${operation}: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_UNLOAD_FAILED]: {
    name: 'MODEL_UNLOAD_FAILED',
    message: (modelId?: string) => `Failed to unload model${modelId ? ` "${modelId}"` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.EMBED_FAILED]: {
    name: 'EMBED_FAILED',
    message: (details?: string) => `Failed to generate embeddings${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.EMBED_NO_EMBEDDINGS]: {
    name: 'EMBED_NO_EMBEDDINGS',
    message: 'No embeddings returned from model'
  },
  [SDK_SERVER_ERROR_CODES.TRANSCRIPTION_FAILED]: {
    name: 'TRANSCRIPTION_FAILED',
    message: (details?: string) => `Transcription failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.AUDIO_FILE_NOT_FOUND]: {
    name: 'AUDIO_FILE_NOT_FOUND',
    message: (filePath: string) => `Audio file not found or not accessible: ${filePath}`
  },
  [SDK_SERVER_ERROR_CODES.TRANSLATION_FAILED]: {
    name: 'TRANSLATION_FAILED',
    message: (details?: string) => `Translation failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.COMPLETION_FAILED]: {
    name: 'COMPLETION_FAILED',
    message: (details?: string) => `Completion failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.ATTACHMENT_NOT_FOUND]: {
    name: 'ATTACHMENT_NOT_FOUND',
    message: (path: string) => `Attachment not found at path: ${path}`
  },
  [SDK_SERVER_ERROR_CODES.CANCEL_FAILED]: {
    name: 'CANCEL_FAILED',
    message: (details?: string) => `Failed to cancel operation${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.TEXT_TO_SPEECH_FAILED]: {
    name: 'TEXT_TO_SPEECH_FAILED',
    message: (details?: string) => `Text-to-speech operation failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.TEXT_TO_SPEECH_STREAM_FAILED]: {
    name: 'TEXT_TO_SPEECH_STREAM_FAILED',
    message: (details?: string) =>
      `Text-to-speech stream operation failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.CONFIG_RELOAD_NOT_SUPPORTED]: {
    name: 'CONFIG_RELOAD_NOT_SUPPORTED',
    message: (modelId: string) => `Model "${modelId}" does not support hot config reload`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_TYPE_MISMATCH]: {
    name: 'MODEL_TYPE_MISMATCH',
    message: (expectedType: string, providedType: string) =>
      `Model type mismatch: expected "${expectedType}", got "${providedType}"`
  },
  [SDK_SERVER_ERROR_CODES.OCR_FAILED]: {
    name: 'OCR_FAILED',
    message: (details?: string) => `OCR operation failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.IMAGE_FILE_NOT_FOUND]: {
    name: 'IMAGE_FILE_NOT_FOUND',
    message: (filePath: string) => `Image file not found or not accessible: ${filePath}`
  },
  [SDK_SERVER_ERROR_CODES.INVALID_IMAGE_INPUT]: {
    name: 'INVALID_IMAGE_INPUT',
    message: 'Invalid image input type provided'
  },
  [SDK_SERVER_ERROR_CODES.MODEL_OPERATION_NOT_SUPPORTED]: {
    name: 'MODEL_OPERATION_NOT_SUPPORTED',
    message: (
      modelId: string,
      modelType: string,
      operation: string,
      supportedOperations: string,
      suggestedModelTypes: string
    ) => {
      const supportedClause = supportedOperations
        ? ` Supported operations on this model: ${supportedOperations}.`
        : ' This model does not expose any operations.'
      const suggestionClause = suggestedModelTypes
        ? ` To use ${operation}, load a model of type: ${suggestedModelTypes}.`
        : ` No model registered in this worker bundle exposes ${operation}.`
      return `Model "${modelId}" (type: ${modelType}) does not support ${operation}.${supportedClause}${suggestionClause}`
    }
  },
  [SDK_SERVER_ERROR_CODES.REQUEST_ID_CONFLICT]: {
    name: 'REQUEST_ID_CONFLICT',
    message: (requestId: string) =>
      `Request id "${requestId}" is already in flight; refusing to overwrite the existing context`
  },
  [SDK_SERVER_ERROR_CODES.REQUEST_NOT_FOUND]: {
    name: 'REQUEST_NOT_FOUND',
    message: (requestId: string) => `No in-flight request with id "${requestId}"`
  },
  [SDK_SERVER_ERROR_CODES.INFERENCE_CANCELLED]: {
    name: 'INFERENCE_CANCELLED',
    message: (requestId: string) =>
      `Inference request "${requestId}" was cancelled before it could complete`
  },
  [SDK_SERVER_ERROR_CODES.REQUEST_REJECTED_BY_POLICY]: {
    name: 'REQUEST_REJECTED_BY_POLICY',
    message: (requestId: string, kind: string, modelId: string, reason: string) =>
      `Request "${requestId}" (kind: ${kind}, modelId: ${modelId}) was rejected by registry concurrency policy: ${reason}`
  },
  [SDK_SERVER_ERROR_CODES.CONTEXT_OVERFLOW]: {
    name: 'CONTEXT_OVERFLOW',
    message: (
      promptTokens: string,
      ctxSize: string,
      modelId: string,
      cachedTokens?: string,
      requiredTokens?: string
    ) => {
      const model = modelId ? ` for model "${modelId}"` : ''
      // Ambiguous totals can be KV cells, and the guards trigger at equality —
      // unit-neutral wording, phrased as leaving no room rather than exceeding.
      const capacity = ctxSize
        ? `the effective context capacity (${ctxSize} units)`
        : "the model's context capacity"
      if (requiredTokens && cachedTokens) {
        return `Conversation uses ${requiredTokens} context units (${cachedTokens} already cached) and leaves no room to generate within ${capacity}${model}. Start a new conversation or raise ctxSize.`
      }
      if (requiredTokens) {
        return `Request uses ${requiredTokens} context units and leaves no room to generate within ${capacity}${model}. Reduce the prompt size, start a new conversation, or raise ctxSize.`
      }
      const window = ctxSize ? `the ${ctxSize}-token context window` : "the model's context window"
      // The prompt-only branch below is reachable only through the public
      // constructors — the parser always pairs promptTokens with requiredTokens.
      const prompt = promptTokens ? `${promptTokens} prompt tokens` : 'prompt'
      return `${prompt} exceeds ${window}${model}. Reduce the prompt size or start a new conversation.`
    }
  },
  [SDK_SERVER_ERROR_CODES.INVALID_AUDIO_INPUT]: {
    name: 'INVALID_AUDIO_INPUT',
    message: (details?: string) => `Invalid audio input${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.AUDIO_ENCODE_FAILED]: {
    name: 'AUDIO_ENCODE_FAILED',
    message: (format: string, details?: string) =>
      `Failed to encode audio as ${format}${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.DEADLINE_EXCEEDED]: {
    name: 'DEADLINE_EXCEEDED',
    message: (requestId: string, boundary: string, timeoutMs: string) =>
      `Request "${requestId}" exceeded its ${boundary} deadline of ${timeoutMs}ms`
  },

  // Vector index (52,850-52,899)
  [SDK_SERVER_ERROR_CODES.VECTOR_INDEX_PROVIDER_UNAVAILABLE]: {
    name: 'VECTOR_INDEX_PROVIDER_UNAVAILABLE',
    message: () =>
      'No vector index provider is registered. Register a plugin that exposes the turbovecIndexProvider capability, such as the built-in llamacpp-embedding plugin'
  },
  [SDK_SERVER_ERROR_CODES.VECTOR_INDEX_NOT_FOUND]: {
    name: 'VECTOR_INDEX_NOT_FOUND',
    message: (indexId: string) =>
      `Vector index '${indexId}' is not open. It was disposed or the worker restarted; create a new index or load a snapshot`
  },
  [SDK_SERVER_ERROR_CODES.VECTOR_INDEX_INVALID_VECTORS]: {
    name: 'VECTOR_INDEX_INVALID_VECTORS',
    message: (details: string) => `Invalid vector input: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.VECTOR_INDEX_FAILED]: {
    name: 'VECTOR_INDEX_FAILED',
    message: (details: string) => `Vector index operation failed: ${details}`
  },

  // Download/Resource Errors (53,000-53,199)
  [SDK_SERVER_ERROR_CODES.FILE_NOT_FOUND]: {
    name: 'FILE_NOT_FOUND',
    message: (path: string) => `File not found: ${path}`
  },
  [SDK_SERVER_ERROR_CODES.DOWNLOAD_CANCELLED]: {
    name: 'DOWNLOAD_CANCELLED',
    message: 'Download was cancelled'
  },
  [SDK_SERVER_ERROR_CODES.CHECKSUM_VALIDATION_FAILED]: {
    name: 'CHECKSUM_VALIDATION_FAILED',
    message: (source: string, expected?: string, actual?: string) =>
      expected === undefined
        ? `Checksum validation failed for ${source}`
        : `Checksum validation failed for ${source}: expected ${expected}, got ${actual}`
  },
  [SDK_SERVER_ERROR_CODES.HTTP_ERROR]: {
    name: 'HTTP_ERROR',
    message: (status: number, statusText: string) => `HTTP error: ${status} ${statusText}`
  },
  [SDK_SERVER_ERROR_CODES.NO_RESPONSE_BODY]: {
    name: 'NO_RESPONSE_BODY',
    message: 'No response body received from HTTP request'
  },
  [SDK_SERVER_ERROR_CODES.RESPONSE_BODY_NOT_READABLE]: {
    name: 'RESPONSE_BODY_NOT_READABLE',
    message: 'Response body is not readable'
  },
  [SDK_SERVER_ERROR_CODES.NO_BLOB_FOUND]: {
    name: 'NO_BLOB_FOUND',
    message: (fileName: string) => `No blob found for ${fileName}`
  },
  [SDK_SERVER_ERROR_CODES.DOWNLOAD_ASSET_FAILED]: {
    name: 'DOWNLOAD_ASSET_FAILED',
    message: (details?: string) => `Failed to download asset${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.SEEDING_NOT_SUPPORTED]: {
    name: 'SEEDING_NOT_SUPPORTED',
    message:
      'Seeding is not supported on this platform: it runs on desktop and server runtimes only'
  },
  [SDK_SERVER_ERROR_CODES.SEED_OPTION_REMOVED]: {
    name: 'SEED_OPTION_REMOVED',
    message: (operation: string) =>
      `The seed option was removed from ${operation}(). Call seedModel() to seed a model`
  },
  [SDK_SERVER_ERROR_CODES.SEEDING_OWNED_BY_ANOTHER_PROCESS]: {
    name: 'SEEDING_OWNED_BY_ANOTHER_PROCESS',
    message: (owner: string) =>
      `Another process of this app owns seeding${owner}. Call it there, or retry once that process exits`
  },
  [SDK_SERVER_ERROR_CODES.SEEDING_FAILED]: {
    name: 'SEEDING_FAILED',
    message: (details: string) => `Seeding failed: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.SEEDING_SOURCE_NOT_SUPPORTED]: {
    name: 'SEEDING_SOURCE_NOT_SUPPORTED',
    message: (source: string, reason: string) => `${source} cannot be seeded: ${reason}`
  },
  [SDK_SERVER_ERROR_CODES.HYPERDRIVE_DOWNLOAD_FAILED]: {
    name: 'HYPERDRIVE_DOWNLOAD_FAILED',
    message: (details: string) => `Hyperdrive download failed: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.REGISTRY_DOWNLOAD_FAILED]: {
    name: 'REGISTRY_DOWNLOAD_FAILED',
    message: (details: string) => `Registry download failed: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.INSECURE_MODEL_SOURCE]: {
    name: 'INSECURE_MODEL_SOURCE',
    message: (url: string, reason: string) =>
      `Refusing insecure model download from ${url}: ${reason}`
  },
  [SDK_SERVER_ERROR_CODES.CHECKSUM_UNAVAILABLE]: {
    name: 'CHECKSUM_UNAVAILABLE',
    message: (url: string) =>
      `Model download from ${url} could not be verified against a trusted checksum ` +
      `and requireHttpChecksum is enabled`
  },
  [SDK_SERVER_ERROR_CODES.CHECKSUM_INVALID]: {
    name: 'CHECKSUM_INVALID',
    message: (source: string, value: string) =>
      `sha256Checksum for ${source} must be 64 hex characters, got "${value}"`
  },
  [SDK_SERVER_ERROR_CODES.CHECKSUM_CONFLICT]: {
    name: 'CHECKSUM_CONFLICT',
    message: (source: string, given: string, catalog: string) =>
      `sha256Checksum for ${source} is ${given}, but the catalog lists ${catalog} for this model`
  },
  [SDK_SERVER_ERROR_CODES.CHECKSUM_UNSUPPORTED_SOURCE]: {
    name: 'CHECKSUM_UNSUPPORTED_SOURCE',
    message: (source: string) =>
      `sha256Checksum cannot verify ${source}: the model is made of several files`
  },
  [SDK_SERVER_ERROR_CODES.HF_TOKEN_REQUIRED]: {
    name: 'HF_TOKEN_REQUIRED',
    message: (url: string, status: number) =>
      `Hugging Face refused ${url} with HTTP ${status} and no access token is set: the repository is gated or private, or does not exist`
  },
  [SDK_SERVER_ERROR_CODES.HF_TOKEN_REJECTED]: {
    name: 'HF_TOKEN_REJECTED',
    message: (url: string, status: number) =>
      `Hugging Face refused ${url} with HTTP ${status} although the access token was sent: the token is not valid or has no access to the repository`
  },
  [SDK_SERVER_ERROR_CODES.INVALID_SHARD_URL_PATTERN]: {
    name: 'INVALID_SHARD_URL_PATTERN',
    message: (url: string) => `URL does not contain a valid sharded model pattern: ${url}`
  },
  [SDK_SERVER_ERROR_CODES.ARCHIVE_EXTRACTION_FAILED]: {
    name: 'ARCHIVE_EXTRACTION_FAILED',
    message: (archivePath: string) => `Failed to extract archive: ${archivePath}`
  },
  [SDK_SERVER_ERROR_CODES.ARCHIVE_UNSUPPORTED_TYPE]: {
    name: 'ARCHIVE_UNSUPPORTED_TYPE',
    message: (archivePath: string) => `Unsupported archive type: ${archivePath}`
  },
  [SDK_SERVER_ERROR_CODES.ARCHIVE_MISSING_SHARDS]: {
    name: 'ARCHIVE_MISSING_SHARDS',
    message: (missingFile: string) => `Archive is missing required shard file: ${missingFile}`
  },
  [SDK_SERVER_ERROR_CODES.PARTIAL_DOWNLOAD_OFFLINE]: {
    name: 'PARTIAL_DOWNLOAD_OFFLINE',
    message: (url: string, downloadedBytes: string) =>
      `Cannot resume partial download (${downloadedBytes} bytes downloaded) - unable to connect. URL: ${url}`
  },

  // Cache Operations (53,200-53,349)
  [SDK_SERVER_ERROR_CODES.DELETE_CACHE_FAILED]: {
    name: 'DELETE_CACHE_FAILED',
    message: (details?: string) => `Failed to delete cache${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.CLEANUP_STORAGE_FAILED]: {
    name: 'CLEANUP_STORAGE_FAILED',
    message: (details?: string) => `Failed to clean up storage${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.INVALID_DELETE_CACHE_PARAMS]: {
    name: 'INVALID_DELETE_CACHE_PARAMS',
    message: 'Invalid deleteCache parameters - provide either modelId or cacheKey'
  },
  [SDK_SERVER_ERROR_CODES.CACHE_DIR_NOT_ABSOLUTE]: {
    name: 'CACHE_DIR_NOT_ABSOLUTE',
    message: 'Cache directory must be an absolute path'
  },
  [SDK_SERVER_ERROR_CODES.CACHE_DIR_NOT_WRITABLE]: {
    name: 'CACHE_DIR_NOT_WRITABLE',
    message: (cacheDir: string, details?: string) =>
      `Cache directory is not writable: ${cacheDir}${details ? `. ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.INVALID_SEED_FROM_PARAMS]: {
    name: 'INVALID_SEED_FROM_PARAMS',
    message: 'seedFrom needs a caller-managed kvCache key other than itself'
  },
  [SDK_SERVER_ERROR_CODES.KV_CACHE_SEED_SOURCE_NOT_FOUND]: {
    name: 'KV_CACHE_SEED_SOURCE_NOT_FOUND',
    message: (seedFrom: string, modelId: string) =>
      `No cache named "${seedFrom}" exists for model "${modelId}" with this system prompt`
  },
  [SDK_SERVER_ERROR_CODES.KV_CACHE_SEED_SHARING_DISABLED]: {
    name: 'KV_CACHE_SEED_SHARING_DISABLED',
    message: (modelId: string) =>
      `seedFrom has no effect on model "${modelId}": it was not loaded with cacheShareAcrossKeys true`
  },

  // Config Operations (53,350-53,499)
  [SDK_SERVER_ERROR_CODES.SET_CONFIG_FAILED]: {
    name: 'SET_CONFIG_FAILED',
    message: (details?: string) => `Failed to set config${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.CONFIG_ALREADY_SET]: {
    name: 'CONFIG_ALREADY_SET',
    message:
      'Config has already been set and is immutable. Config can only be set once during SDK initialization.'
  },

  // System/Runtime (53,500-53,699)
  [SDK_SERVER_ERROR_CODES.FFMPEG_NOT_AVAILABLE]: {
    name: 'FFMPEG_NOT_AVAILABLE',
    message: 'FFmpeg is not available on this system'
  },
  [SDK_SERVER_ERROR_CODES.AUDIO_PLAYER_FAILED]: {
    name: 'AUDIO_PLAYER_FAILED',
    message: (details: string) => `Audio player failed: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.INVALID_AUDIO_CHUNK_TYPE]: {
    name: 'INVALID_AUDIO_CHUNK_TYPE',
    message: 'Invalid audio chunk type'
  },
  [SDK_SERVER_ERROR_CODES.ASYNC_DISPOSE_UNAVAILABLE]: {
    name: 'ASYNC_DISPOSE_UNAVAILABLE',
    message:
      'Host runtime does not expose Symbol.asyncDispose; the SDK request-lifecycle primitives require ES2024 `using`/`asyncDispose` support. Verify your runtime (Bare/Expo/Node ≥ 20.4) and any polyfill registration.'
  },

  // RPC (Server-side) (53,700-53,899)
  [SDK_SERVER_ERROR_CODES.RPC_NO_DATA_RECEIVED]: {
    name: 'RPC_NO_DATA_RECEIVED',
    message: 'No data received from request'
  },
  [SDK_SERVER_ERROR_CODES.RPC_UNKNOWN_REQUEST_TYPE]: {
    name: 'RPC_UNKNOWN_REQUEST_TYPE',
    message: (requestType: string) => `Unknown request type received: ${requestType}`
  },

  // Plugin Errors (53,850-53,899)
  [SDK_SERVER_ERROR_CODES.PLUGIN_NOT_FOUND]: {
    name: 'PLUGIN_NOT_FOUND',
    message: (modelType: string) =>
      modelType === 'onnx-ocr'
        ? 'Plugin not found for model type "onnx-ocr": the ONNX OCR engine was removed in @qvac/sdk 0.15.0. Use modelType "ggml-ocr" with GGUF registry models instead (EasyOCR: OCR_LATIN; DocTR: OCR_DOCTR_RECOGNIZER).'
        : `Plugin not found for model type "${modelType}". If using a custom worker bundle, ensure the plugin is included in your qvac.config plugins array and rebuild with "qvac sdk bundle" from @qvac/cli, or "qvac-sdk bundle".`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_HANDLER_NOT_FOUND]: {
    name: 'PLUGIN_HANDLER_NOT_FOUND',
    message: (modelType: string, handler: string, availableHandlers?: string) =>
      `Handler "${handler}" not found in plugin "${modelType}"` +
      (availableHandlers ? `. Available handlers: ${availableHandlers}` : '')
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_REQUEST_VALIDATION_FAILED]: {
    name: 'PLUGIN_REQUEST_VALIDATION_FAILED',
    message: (handler: string, details?: string) =>
      `Request validation failed for handler "${handler}"${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_RESPONSE_VALIDATION_FAILED]: {
    name: 'PLUGIN_RESPONSE_VALIDATION_FAILED',
    message: (handler: string, details?: string) =>
      `Response validation failed for handler "${handler}"${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_ALREADY_REGISTERED]: {
    name: 'PLUGIN_ALREADY_REGISTERED',
    message: (modelType: string) => `Plugin already registered for modelType: ${modelType}`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_HANDLER_TYPE_MISMATCH]: {
    name: 'PLUGIN_HANDLER_TYPE_MISMATCH',
    message: (handlerName: string, expected: string, actual: string) =>
      `Handler "${handlerName}" is ${actual}, but was called as ${expected}. Use invokePlugin() for reply handlers and invokePluginStream() for streaming handlers.`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_LOGGING_INVALID]: {
    name: 'PLUGIN_LOGGING_INVALID',
    message: (modelType: string, reason: string) =>
      `Plugin "${modelType}" has invalid logging configuration: ${reason}`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_DEFINITION_INVALID]: {
    name: 'PLUGIN_DEFINITION_INVALID',
    message: (modelType: string, details: string) =>
      `Plugin definition invalid for "${modelType}": ${details}`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_MODEL_TYPE_RESERVED]: {
    name: 'PLUGIN_MODEL_TYPE_RESERVED',
    message: (modelType: string) => `modelType "${modelType}" is reserved for built-in plugins`
  },
  [SDK_SERVER_ERROR_CODES.PLUGIN_LOAD_CONFIG_VALIDATION_FAILED]: {
    name: 'PLUGIN_LOAD_CONFIG_VALIDATION_FAILED',
    message: (modelType: string, details: string) =>
      `modelConfig validation failed for "${modelType}": ${details}`
  },

  // Lifecycle (53,600-53,610)
  [SDK_SERVER_ERROR_CODES.LIFECYCLE_SUSPEND_FAILED]: {
    name: 'LIFECYCLE_SUSPEND_FAILED',
    message: (details?: string) => `Runtime suspend failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.LIFECYCLE_RESUME_FAILED]: {
    name: 'LIFECYCLE_RESUME_FAILED',
    message: (details?: string) => `Runtime resume failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.LIFECYCLE_OPERATION_BLOCKED]: {
    name: 'LIFECYCLE_OPERATION_BLOCKED',
    message: (requestType: string, lifecycleState: string) =>
      `Operation "${requestType}" is blocked while runtime state is "${lifecycleState}"`
  },

  // Caller sessions and model leases (53,620-53,649)
  [SDK_SERVER_ERROR_CODES.SESSION_ID_CONFLICT]: {
    name: 'SESSION_ID_CONFLICT',
    message: (sessionId: string) => `Session id "${sessionId}" is already open`
  },
  [SDK_SERVER_ERROR_CODES.SESSION_NOT_OPEN]: {
    name: 'SESSION_NOT_OPEN',
    message: (sessionId: string) => `Session "${sessionId}" is not open`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_LEASED]: {
    name: 'MODEL_LEASED',
    message: (modelId: string, leaseCount: string) =>
      `Model "${modelId}" is held by ${leaseCount} other session(s); it cannot be reconfigured while another session uses it`
  },
  [SDK_SERVER_ERROR_CODES.OWNER_ONLY]: {
    name: 'OWNER_ONLY',
    message: (operation: string, sessionId: string) =>
      `Operation "${operation}" is reserved for the runtime owner; session "${sessionId}" cannot call it`
  },
  [SDK_SERVER_ERROR_CODES.MODEL_RECONFIGURED]: {
    name: 'MODEL_RECONFIGURED',
    message: (modelId: string) =>
      `Model "${modelId}" was reconfigured after it was loaded and no longer has the configuration this load asks for; load it again once it is unloaded`
  },
  [SDK_SERVER_ERROR_CODES.CAPABILITY_NOT_GRANTED]: {
    name: 'CAPABILITY_NOT_GRANTED',
    message: (operation: string, sessionId: string, required: string) =>
      `Session "${sessionId}" may not call "${operation}": ${required}`
  },
  [SDK_SERVER_ERROR_CODES.SESSION_GRANT_INVALID]: {
    name: 'SESSION_GRANT_INVALID',
    message: (sessionId: string, details: string) =>
      `Session "${sessionId}" was not opened: its grant is invalid: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE]: {
    name: 'ENDPOINT_PROTOCOL_INCOMPATIBLE',
    message: (offered: string, supported: string) =>
      `Runtime endpoint protocol ${offered} is not supported; this side supports ${supported}`
  },
  [SDK_SERVER_ERROR_CODES.SESSION_TOKEN_REJECTED]: {
    name: 'SESSION_TOKEN_REJECTED',
    message: 'The session token is unknown, expired or already used'
  },
  [SDK_SERVER_ERROR_CODES.SESSION_ENDPOINT_UNAVAILABLE]: {
    name: 'SESSION_ENDPOINT_UNAVAILABLE',
    message: (details: string) => `The runtime cannot accept session connections: ${details}`
  },
  [SDK_SERVER_ERROR_CODES.ENDPOINT_CONNECTION_LOST]: {
    name: 'ENDPOINT_CONNECTION_LOST',
    message: (sessionId: string) =>
      `The connection of session "${sessionId}" to the runtime ended; the session is gone`
  },
  [SDK_SERVER_ERROR_CODES.ENDPOINT_CONNECT_FAILED]: {
    name: 'ENDPOINT_CONNECT_FAILED',
    message: (reason: string, details: string) =>
      `Could not connect to the runtime (${reason}): ${details}`
  },
  [SDK_SERVER_ERROR_CODES.SESSION_LIMIT_EXCEEDED]: {
    name: 'SESSION_LIMIT_EXCEEDED',
    message: (sessionId: string, details: string) =>
      `Session "${sessionId}" cannot start another request now: ${details}`
  },

  // Security (53,900-53,949)
  [SDK_SERVER_ERROR_CODES.PATH_TRAVERSAL]: {
    name: 'PATH_TRAVERSAL',
    message: (component: string, basePath: string) =>
      `Path traversal detected: "${component}" escapes base directory "${basePath}"`
  },

  // QVAC Model Registry Operations (53,950-54,000)
  // Note: Registry client errors (19,001-20,000) are re-thrown directly
  [SDK_SERVER_ERROR_CODES.QVAC_MODEL_REGISTRY_QUERY_FAILED]: {
    name: 'QVAC_MODEL_REGISTRY_QUERY_FAILED',
    message: (details?: string) =>
      `QVAC model registry query failed${details ? `: ${details}` : ''}`
  },
  [SDK_SERVER_ERROR_CODES.QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND]: {
    name: 'QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND',
    message: (registrySource: string, registryPath: string) =>
      `QVAC model registry has no model at ${registrySource}/${registryPath}`
  },
  // Owned by @qvac/inference, which registers it first; kept here for the contract export.
  [SDK_SERVER_ERROR_CODES.QVAC_MODEL_REGISTRY_BUSY]: {
    name: 'QVAC_MODEL_REGISTRY_BUSY',
    message: modelRegistryBusyMessage
  }
}

const serverDefinitionsToRegister: ErrorCodesMap = Object.fromEntries(
  Object.entries(serverErrorDefinitions).filter(([code]) => !isCodeRegistered(Number(code)))
)
addCodes(serverDefinitionsToRegister, { name: 'qvac-sdk-server', version: '1.1.0' })

export { serverErrorDefinitions as SDK_SERVER_ERROR_DEFINITIONS }
