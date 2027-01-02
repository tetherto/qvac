import { QvacErrorBase, addCodes, type ErrorCodesMap } from '@qvac/error'

/**
 * Every error of `@qvac/rag`. Compare its `code` with `ERR_CODES` to tell them
 * apart. Both are exported by `@qvac/rag` and by `@qvac/rag/errors`.
 */
export class QvacErrorRAG extends QvacErrorBase {}

/** The codes of `QvacErrorRAG`. */
// Codes retired in 0.10 are not reused; see RETIRED_ERR_CODES.
export const ERR_CODES = Object.freeze({
  /** A parameter or an option is not valid. */
  INVALID_INPUT: 14008,
  /** Two documents of one `ingest` have the same ID. */
  DUPLICATE_DOCUMENT_ID: 14010,
  /** The Corestore or the database failed. The original error is in `cause`. */
  DB_OPERATION_FAILED: 14014,
  /** Something the call needs is missing: the embeddings port, or a `crypto` implementation. */
  DEPENDENCY_REQUIRED: 14015,
  /** The signal aborted the call. */
  OPERATION_CANCELLED: 14016,
  /** A vector doesn't have the dimensions of the namespace, or the port returned the wrong number of values. */
  EMBEDDING_DIMENSION_MISMATCH: 14018,
  /** `ready()` has not resolved yet, or the RAG is closed. */
  NOT_READY: 14019,
  /** The namespace doesn't exist. */
  NAMESPACE_NOT_FOUND: 14020,
  /** The namespace exists with another space, index storage or vector encoding. */
  NAMESPACE_EXISTS: 14021,
  /** The scope of a search or of a handle is not valid. */
  INVALID_SCOPE: 14022,
  /** The document is not in the namespace, or is outside the scope of the handle. */
  DOCUMENT_OUT_OF_SCOPE: 14023,
  /** A vector, the port or an export is from another embedding space. */
  EMBEDDING_SPACE_MISMATCH: 14024,
  /** The namespace has no internal IDs left for new chunks. */
  NATIVE_ID_EXHAUSTED: 14025,
  /** The embeddings port failed or returned invalid values. */
  EMBEDDING_FAILED: 14027,
  /** The document was replaced or deleted since the generation asked for. */
  DOCUMENT_CHANGED: 14028,
  /** The import stream is damaged, incomplete or not an export. */
  IMPORT_INVALID: 14029,
  /** The namespace has documents and comes from another original namespace than the export. */
  IMPORT_LINEAGE_MISMATCH: 14030,
  /** The `source` of an import failed. The original error is in `cause`. */
  IMPORT_SOURCE_FAILED: 14031
} as const)

// Codes 0.9 raised and 0.10 does not. They stay registered: @qvac/error keeps
// only the newest version's codes, so dropping them would turn a 0.9 error in
// the same app into UNKNOWN_ERROR_CODE once 0.10 loads.
const RETIRED_ERR_CODES = Object.freeze({
  ABSTRACT_CLASS: 14001,
  DB_ADAPTER_NOT_INITIALIZED: 14002,
  DB_ADAPTER_REQUIRED: 14003,
  CENTROIDS_INITIALIZATION_FAILURE: 14004,
  LLM_REQUIRED: 14005,
  EMBEDDING_FUNCTION_REQUIRED: 14006,
  NOT_IMPLEMENTED: 14007,
  INVALID_PARAMS: 14009,
  GENERATION_FAILED: 14011,
  CHUNKING_FAILED: 14012,
  INVALID_CHUNKER: 14013,
  EMBEDDING_MODEL_MISMATCH: 14017
} as const)

const definitions: ErrorCodesMap = {
  [RETIRED_ERR_CODES.ABSTRACT_CLASS]: {
    name: 'ABSTRACT_CLASS',
    message: 'Abstract class cannot be instantiated directly'
  },
  [RETIRED_ERR_CODES.DB_ADAPTER_NOT_INITIALIZED]: {
    name: 'DB_ADAPTER_NOT_INITIALIZED',
    message: 'Adapter not initialized'
  },
  [RETIRED_ERR_CODES.DB_ADAPTER_REQUIRED]: {
    name: 'DB_ADAPTER_REQUIRED',
    message: 'Database adapter required'
  },
  [RETIRED_ERR_CODES.CENTROIDS_INITIALIZATION_FAILURE]: {
    name: 'CENTROIDS_INITIALIZATION_FAILURE',
    message: 'Centroids initialization failure'
  },
  [RETIRED_ERR_CODES.LLM_REQUIRED]: {
    name: 'LLM_REQUIRED',
    message: 'LLM required'
  },
  [RETIRED_ERR_CODES.EMBEDDING_FUNCTION_REQUIRED]: {
    name: 'EMBEDDING_FUNCTION_REQUIRED',
    message: 'Embedding function required'
  },
  [RETIRED_ERR_CODES.NOT_IMPLEMENTED]: {
    name: 'NOT_IMPLEMENTED',
    message: 'Not implemented'
  },
  [RETIRED_ERR_CODES.INVALID_PARAMS]: {
    name: 'INVALID_PARAMS',
    message: 'Invalid params'
  },
  [RETIRED_ERR_CODES.GENERATION_FAILED]: {
    name: 'GENERATION_FAILED',
    message: (message) => `Failed to generate, error: ${message}`
  },
  [RETIRED_ERR_CODES.CHUNKING_FAILED]: {
    name: 'CHUNKING_FAILED',
    message: (message) => `Failed to chunk document: ${message}`
  },
  [RETIRED_ERR_CODES.INVALID_CHUNKER]: {
    name: 'INVALID_CHUNKER',
    message: 'Invalid chunker instance provided'
  },
  [RETIRED_ERR_CODES.EMBEDDING_MODEL_MISMATCH]: {
    name: 'EMBEDDING_MODEL_MISMATCH',
    message: (message) => `Embedding model mismatch: ${message}`
  },
  [ERR_CODES.INVALID_INPUT]: {
    name: 'INVALID_INPUT',
    message: (message) => `Invalid input: ${message}`
  },
  [ERR_CODES.DUPLICATE_DOCUMENT_ID]: {
    name: 'DUPLICATE_DOCUMENT_ID',
    message: (id) => `Duplicate document id detected: ${id}`
  },
  [ERR_CODES.DB_OPERATION_FAILED]: {
    name: 'DB_OPERATION_FAILED',
    message: (message) => `Database operation failed: ${message}`
  },
  [ERR_CODES.DEPENDENCY_REQUIRED]: {
    name: 'DEPENDENCY_REQUIRED',
    message: (message) => `Required dependency missing: ${message}`
  },
  [ERR_CODES.OPERATION_CANCELLED]: {
    name: 'OPERATION_CANCELLED',
    message: 'Operation was cancelled'
  },
  [ERR_CODES.EMBEDDING_DIMENSION_MISMATCH]: {
    name: 'EMBEDDING_DIMENSION_MISMATCH',
    message: (message) => `Embedding dimension mismatch: ${message}`
  },
  [ERR_CODES.NOT_READY]: {
    name: 'NOT_READY',
    message: (message) => `RAG is not open: ${message}`
  },
  [ERR_CODES.NAMESPACE_NOT_FOUND]: {
    name: 'NAMESPACE_NOT_FOUND',
    message: (name) => `Namespace not found: ${name}`
  },
  [ERR_CODES.NAMESPACE_EXISTS]: {
    name: 'NAMESPACE_EXISTS',
    message: (message) => `Namespace already exists: ${message}`
  },
  [ERR_CODES.INVALID_SCOPE]: {
    name: 'INVALID_SCOPE',
    message: (message) => `Invalid search scope: ${message}`
  },
  [ERR_CODES.DOCUMENT_OUT_OF_SCOPE]: {
    name: 'DOCUMENT_OUT_OF_SCOPE',
    message: (message) => `Document is not in the namespace: ${message}`
  },
  [ERR_CODES.EMBEDDING_SPACE_MISMATCH]: {
    name: 'EMBEDDING_SPACE_MISMATCH',
    message: (message) => `Embedding space mismatch: ${message}`
  },
  [ERR_CODES.NATIVE_ID_EXHAUSTED]: {
    name: 'NATIVE_ID_EXHAUSTED',
    message: (name) => `Native ID range exhausted for namespace: ${name}`
  },
  [ERR_CODES.EMBEDDING_FAILED]: {
    name: 'EMBEDDING_FAILED',
    message: (message) => `Embedding failed: ${message}`
  },
  [ERR_CODES.DOCUMENT_CHANGED]: {
    name: 'DOCUMENT_CHANGED',
    message: (message) => `Document changed: ${message}`
  },
  [ERR_CODES.IMPORT_INVALID]: {
    name: 'IMPORT_INVALID',
    message: (message) => `Invalid import stream: ${message}`
  },
  [ERR_CODES.IMPORT_LINEAGE_MISMATCH]: {
    name: 'IMPORT_LINEAGE_MISMATCH',
    message: (message) => `Import lineage mismatch: ${message}`
  },
  [ERR_CODES.IMPORT_SOURCE_FAILED]: {
    name: 'IMPORT_SOURCE_FAILED',
    message: (message) => `Import source failed: ${message}`
  }
}

// Errors from Corestore and HyperDB surface as DB_OPERATION_FAILED, with the
// original kept as `cause`.
export function toRagError(error: unknown): QvacErrorRAG {
  if (error instanceof QvacErrorRAG) return error
  return new QvacErrorRAG({
    code: ERR_CODES.DB_OPERATION_FAILED,
    adds: error instanceof Error ? error.message : String(error),
    cause: error instanceof Error ? error : undefined
  })
}

addCodes(definitions, { name: '@qvac/rag', version: '0.15.0' })
