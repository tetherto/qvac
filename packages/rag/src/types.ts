import type { Corestore } from './db/db-types.js'

/** How two vectors are compared: dot product or cosine similarity. */
export type EmbeddingMetric = 'dot' | 'cosine'

/**
 * Everything that decides whether two vectors are comparable. `spaceId` is a
 * hash of this record, so dimensions alone never make two spaces match. Change
 * it whenever the vectors change.
 */
export interface EmbeddingSpace {
  /** Name of the embedding model. It can't be empty. */
  model: string
  /** Revision of the model, such as its version or quantization. */
  revision: string
  /** Number of values in each vector. */
  dimensions: number
  /** How vectors are compared. It sets how `score` is computed. */
  metric: EmbeddingMetric
  /** Whether the vectors have length 1. It only identifies the space: `@qvac/rag` doesn't normalize or check. */
  normalized: boolean
  /** Prefix or template the model needs on documents. It only identifies the space: `@qvac/rag` never applies it. */
  documentEncoding: string
  /** Prefix or template the model needs on queries. It only identifies the space: `@qvac/rag` never applies it. */
  queryEncoding: string
  /** Any other step applied to the text before embedding. It only identifies the space: `@qvac/rag` never applies it. */
  preprocessing: string
}

/**
 * The embedding model a RAG uses for text, supplied by the host. `@qvac/rag`
 * never applies the space's encodings; the port does.
 */
export interface EmbeddingsPort {
  /** The space of the vectors the port returns. It must be the space of the namespaces it is used with. */
  space: EmbeddingSpace
  /**
   * Embeds the chunks of documents. Returns one row per text, in order, in a
   * single array of `texts.length * space.dimensions` values.
   *
   * @param texts The texts to embed, at most 32 per call.
   * @param options.signal The signal of the `ingest` call.
   */
  embedDocuments(texts: string[], options?: { signal?: AbortSignal }): Promise<Float32Array>
  /**
   * Embeds the text of a search. Returns `space.dimensions` values.
   *
   * @param text The query.
   * @param options.signal The signal of the `search` call.
   */
  embedQuery(text: string, options?: { signal?: AbortSignal }): Promise<Float32Array>
}

/** How text documents are split into chunks. Passed to `rag-extract/chunk`. */
export interface ChunkingOptions {
  /**
   * Size of a chunk, in tokens.
   * @default 256
   */
  chunkSize?: number
  /**
   * Tokens shared by two consecutive chunks. It must be smaller than `chunkSize`.
   * @default 50
   */
  chunkOverlap?: number
}

/**
 * How a namespace's vector index stores vectors: `f32` in full precision, `q8`
 * in 8 bits, `turbovec-q4` and `turbovec-q2` in 4 and 2 bits. `f32` and `q8`
 * work for any dimension; the TurboVec modes need dimensions divisible by 8 and
 * at most 1,024.
 */
export type IndexStorage = 'f32' | 'q8' | 'turbovec-q4' | 'turbovec-q2'

/**
 * How chunk vectors are stored in the database and in exports. 'f16' halves
 * their size; scores are computed from the rounded values.
 */
export type VectorEncoding = 'f32' | 'f16'

/**
 * How the vector indexes of a RAG are kept and which implementation runs them.
 * An index is derived from the database: deleting its snapshots is always safe.
 */
export interface IndexOptions {
  /**
   * Directory for index snapshots, which make later opens faster. Without it,
   * indexes stay in memory and are rebuilt from the database the first time
   * each namespace is searched after `ready()`. RAGs open on the same store and
   * directory must use the same `provider` and `fs`.
   */
  dir?: string
  /**
   * Committed batches between snapshots. A snapshot is also written on `close()`.
   * @default 256
   */
  snapshotEvery?: number
  /**
   * Index implementation to use instead of `@qvac/turbovec-ggml`. Snapshots
   * need its `load` and the `write` of its indexes.
   */
  provider?: IndexProvider
  /**
   * File system for snapshots, instead of the one of the runtime: `bare-fs` on
   * Bare, `fs` on Node.
   */
  fs?: SnapshotFileSystem
}

/** What an index returns for a search. One row per query. */
export interface IndexSearchResult {
  /** Scores of each row, best first. */
  scores: Float32Array
  /** Ids of each row, in the order of `scores`. Ids past the last hit are 2^64 - 1. */
  ids: BigUint64Array
  /** Number of results in each row. */
  k: number
}

/**
 * The index of one namespace, as a provider implements it. An index runs its
 * calls in call order, and `length` counts finished calls only. It only has to
 * rank candidates well: every hit is scored again from the database.
 */
export interface IndexHandle {
  /** Number of vectors in the index. */
  readonly length: number
  /** Number of values in each vector. */
  readonly dim: number
  /** Bits per value. Checked against the namespace's storage when a snapshot loads. */
  readonly bitWidth?: number
  /**
   * Adds vectors to the index.
   *
   * @param vectors The vectors, one after the other. They have length 1 when the metric of the namespace is `cosine`.
   * @param ids The id of each vector.
   */
  addWithIds(vectors: Float32Array, ids: BigUint64Array): Promise<void>
  /**
   * Removes a vector. Resolves whether the id was present.
   *
   * @param id The id of the vector.
   */
  remove(id: bigint): Promise<boolean>
  /**
   * Resolves whether the index has a vector with this id.
   *
   * @param id The id of the vector.
   */
  contains(id: bigint): Promise<boolean>
  /**
   * Finds the nearest vectors. Best first, by dot product.
   *
   * @param queries The query vectors, one after the other.
   * @param k Number of results for each query.
   * @param options.signal Aborts the search.
   */
  search(
    queries: Float32Array,
    k: number,
    options?: { signal?: AbortSignal }
  ): Promise<IndexSearchResult>
  /**
   * Like `search`, but only among some vectors. Without it, scoped searches
   * over-fetch from `search` and filter.
   *
   * @param queries The query vectors, one after the other.
   * @param k Number of results for each query.
   * @param allowedIds The ids that can be in the result.
   * @param options.signal Aborts the search.
   */
  searchFiltered?(
    queries: Float32Array,
    k: number,
    allowedIds: BigUint64Array,
    options?: { signal?: AbortSignal }
  ): Promise<IndexSearchResult>
  /** Frees removed rows. Without it, they stay until the index is rebuilt. */
  compact?(): Promise<void>
  /** A hint to warm up before searches. */
  prepare?(): Promise<void>
  /**
   * Writes the index to a file. With the provider's `load`, enables snapshots.
   *
   * @param path The file to write.
   */
  write?(path: string): Promise<void>
  /** Frees the index. It is not used again. */
  dispose(): Promise<void>
}

/** A vector index implementation to use instead of `@qvac/turbovec-ggml`. */
export interface IndexProvider {
  /**
   * Creates an empty index.
   *
   * @param dim Number of values in each vector.
   * @param storage The `index.storage` of the namespace. The provider may ignore it.
   */
  create(dim: number, storage: IndexStorage): IndexHandle | Promise<IndexHandle>
  /**
   * Loads an index from a file that `write` created. Without it, `dir` is
   * ignored and there are no snapshots.
   *
   * @param path The file to read.
   */
  load?(path: string): Promise<IndexHandle>
}

/** The subset of `fs.promises` snapshots use. */
export interface SnapshotFileSystem {
  /**
   * Creates a directory.
   *
   * @param path The directory to create.
   * @param options.recursive Whether to create its parents too.
   */
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>
  /** Reads a text file. */
  readFile(path: string, encoding: 'utf8'): Promise<string>
  /** Writes a text file. */
  writeFile(path: string, data: string): Promise<unknown>
  /** Moves a file. */
  rename(from: string, to: string): Promise<unknown>
  /** Deletes a file. */
  unlink(path: string): Promise<unknown>
  /** Lists the names in a directory. Without it, old snapshot files are left behind. */
  readdir?(path: string): Promise<string[]>
}

/** Options of `createRag`. */
export interface CreateRagOptions {
  /** The Corestore that holds the data. The caller opens and closes it. Use one Corestore per folder in a process. */
  corestore: Corestore
  /**
   * The embedding model. Needed for text and pre-chunked ingest and for text
   * query search. Without it, supply vectors.
   */
  embeddings?: EmbeddingsPort
  /** How text is split. Applies to text documents only; pre-chunked input keeps its chunks. */
  chunking?: ChunkingOptions
  /**
   * Options of the vector indexes. Used only when `@qvac/turbovec-ggml` is
   * installed, which needs Bare, or `provider` is given; without an index,
   * search scans the database.
   */
  index?: IndexOptions
  /**
   * Called when a namespace's searches switch to the scan, and again only if
   * the reason changes. A throw or a rejected promise from it is ignored.
   */
  onIndexFallback?: (event: IndexFallbackEvent) => void
  /**
   * Called when a namespace's snapshot can't be read or written. Searches still
   * use the index. A throw or a rejected promise from it is ignored.
   */
  onSnapshotError?: (event: SnapshotErrorEvent) => void
}

/**
 * Why a namespace is searched by scan instead of its index: the addon is not
 * installed or the runtime is not Bare (`addon-missing`), the addon failed to
 * load (`addon-load-failed`), or the index failed while it was built
 * (`rebuild-failed`) or searched (`search-failed`).
 */
export type IndexFallbackReason =
  'addon-missing' | 'addon-load-failed' | 'rebuild-failed' | 'search-failed'

/** A namespace whose searches switched from its index to the scan. */
export interface IndexFallbackEvent {
  /** Name of the namespace. */
  namespace: string
  /** Why the index is not used. */
  reason: IndexFallbackReason
  /** The original failure, when there is one. */
  error?: unknown
}

/**
 * A snapshot that couldn't be read or written. The index stays in memory and in
 * index mode; only reopening is slower.
 */
export interface SnapshotErrorEvent {
  /** Name of the namespace. */
  namespace: string
  /** The original failure. */
  error: unknown
}

/** Parameters of `compact`. */
export interface CompactParams {
  /**
   * Also compacts the Corestore's storage once the last RAG on it closes, which
   * is what returns the disk space. The Corestore must still be open then. It
   * covers every core in the Corestore, so that close takes longer on a store
   * with other data. If it fails, that close() rejects with
   * DB_OPERATION_FAILED, the RAG closed.
   * @default false
   */
  storage?: boolean
}

/** Parameters of `indexStatus`. */
export interface IndexStatusParams {
  /** Name of the namespace. */
  namespace: string
}

/**
 * How a namespace is searched: by its index (`index`), by reading every chunk in
 * scope (`scan`), or not decided yet because nothing searched it since `ready()`
 * (`unopened`).
 */
export type IndexStatus =
  | {
      /** The namespace is searched by its index. */
      mode: 'index'
      /** The namespace revision the index is at. */
      revision: number
      /**
       * State of the snapshots: `off` without `index.dir` or when the provider
       * has no `load`, `none` before one was loaded or written, `ok` after, or
       * the failure of the last read or write.
       */
      snapshot:
        | 'off'
        | 'none'
        | 'ok'
        | {
            /** The original failure. */
            error: unknown
          }
    }
  | {
      /** The namespace is searched by scan. After a failure of the index, until the RAG is reopened. */
      mode: 'scan'
      /** Why the index is not used. */
      reason: IndexFallbackReason
      /** The original failure, when there is one. */
      error?: unknown
    }
  | {
      /** The index is not built yet. The next search builds it. */
      mode: 'unopened'
    }

/** Parameters of `createNamespace`. */
export interface CreateNamespaceParams {
  /** Name of the namespace. It can't be empty. */
  name: string
  /** The embedding space of every vector in the namespace. */
  space: EmbeddingSpace
  /** How the namespace's index stores vectors. Fixed at creation. Defaults to `{ storage: 'q8' }`. */
  index?: {
    /** Storage mode of the index. */
    storage?: IndexStorage
  }
  /**
   * How chunk vectors are stored in the database and in exports. Fixed at creation.
   * @default 'f32'
   */
  vectorEncoding?: VectorEncoding
}

/** A namespace, as `createNamespace` returns it. */
export interface NamespaceInfo {
  /** Name of the namespace. */
  name: string
  /** Hash of the embedding space. Pass it with each vector. */
  spaceId: string
  /** Revision of the namespace. It grows with each write, and starts at 0. */
  revision: number
  /** How the namespace's index stores vectors. */
  index: {
    /** Storage mode of the index. */
    storage: IndexStorage
  }
  /** How chunk vectors are stored in the database and in exports. */
  vectorEncoding: VectorEncoding
}

/** A chunk that already has its vector. */
export interface EmbeddedChunkInput {
  /** ID of the chunk, unique in the document. Defaults to `<documentId>:<ordinal>`. */
  id?: string
  /** Text of the chunk. */
  content: string
  /** Metadata of the chunk, as a JSON string. Search returns it. It can't be empty. */
  metadataJson?: string
  /** Vector of the chunk, with the dimensions of the namespace's space. */
  embedding: Float32Array | ReadonlyArray<number>
  /** The space the chunk was embedded in. It must be the namespace's. Falls back to the document's `spaceId`. */
  spaceId?: string
}

/**
 * A document whose chunks already have vectors. It needs no embeddings port. A
 * `rag-extract` artifact's chunks go in as-is with the `spaceId` set here.
 */
export interface EmbeddedDocumentInput {
  /** ID of the document, unique in the namespace. Ingesting an existing ID replaces the document. */
  id: string
  /** Metadata of the document, as JSON values. Search returns it, and builds `citation` from it. */
  metadata?: Record<string, unknown>
  /** The space the chunks were embedded in. Required unless every chunk has its own. */
  spaceId?: string
  /** Chunks of the document, in order. It may be empty: the document is stored, and no search returns it. */
  chunks: EmbeddedChunkInput[]
}

/** A document given as text. Chunked with `rag-extract/chunk`, then embedded through the port. */
export interface TextDocument {
  /** ID of the document, unique in the namespace. Ingesting an existing ID replaces the document. */
  id: string
  /** Text of the document. Empty text, or only whitespace, gives a document without chunks, which no search returns. */
  text: string
  /** Metadata of the document, as JSON values. Search returns it, and builds `citation` from it. */
  metadata?: Record<string, unknown>
}

/** A chunk given as text. A `rag-extract` chunk goes in as-is. */
export interface TextChunkInput {
  /** ID of the chunk, unique in the document. Defaults to `<documentId>:<ordinal>`. */
  id?: string
  /** Text of the chunk. */
  content: string
  /** Metadata of the chunk, as a JSON string. Search returns it. It can't be empty. */
  metadataJson?: string
  /** Accepted because `rag-extract` chunks have it, and ignored. */
  tokenCount?: number
}

/**
 * A document already split into chunks. Keeps its segmentation and chunk IDs;
 * only the embeddings come from the port.
 */
export interface ChunkedDocument {
  /** ID of the document, unique in the namespace. Ingesting an existing ID replaces the document. */
  id: string
  /** Metadata of the document, as JSON values. Search returns it, and builds `citation` from it. */
  metadata?: Record<string, unknown>
  /** Chunks of the document, in order. It may be empty: the document is stored, and no search returns it. */
  chunks: TextChunkInput[]
}

/**
 * A document to ingest: with vectors, as text, or as chunks of text. In one
 * document, either every chunk has an `embedding` or none does.
 */
export type DocumentInput = EmbeddedDocumentInput | TextDocument | ChunkedDocument

/** Parameters of `ingest`. */
export interface IngestParams {
  /** Name of the namespace. */
  namespace: string
  /** Documents to ingest, at least one. IDs can't repeat. */
  documents: DocumentInput[]
}

/** A step of `ingest`: splitting text, embedding chunks, or writing documents. */
export type IngestStage = 'chunk' | 'embed' | 'commit'

/**
 * Progress of one stage of `ingest`. `chunk` counts text documents, `embed`
 * counts chunks sent to the port and `commit` counts documents written or found
 * unchanged.
 */
export interface IngestProgress {
  /** The stage that advanced. */
  stage: IngestStage
  /** Items finished in the stage. */
  done: number
  /** Items in the stage. It can grow while documents are embedded. */
  total: number
}

/** Options of `ingest`. */
export interface IngestOptions {
  /** Aborts the ingest. Checked between embedding batches and before each document's commit. */
  signal?: AbortSignal
  /** Called each time a stage advances. */
  onProgress?: (progress: IngestProgress) => void
}

/**
 * A document that `ingest` committed. `unchanged`: the stored generation already
 * has the same content, so nothing was written. Content covers the chunks after
 * chunking, their vectors when precomputed, and the document metadata.
 */
export type IngestedDocument = {
  /** ID of the document. */
  id: string
  /** Version of the document. Each replacement increases it. */
  generation: number
  /** Number of chunks in the document. */
  chunkCount: number
} & (
  | {
      /** Whether the document is new or had the same content. */
      status: 'created' | 'unchanged'
    }
  | {
      /** The document replaced a previous version. */
      status: 'replaced'
      /** Number of chunks the previous generation had. */
      removedChunks: number
    }
)

/** Result of `ingest`. */
export interface IngestResult {
  /** Documents committed, in input order. */
  documents: IngestedDocument[]
  /** IDs of the documents not committed because the signal aborted, in input order. */
  skipped: string[]
  /** Whether the signal aborted the ingest. */
  cancelled: boolean
  /** Revision of the namespace after the last document committed. */
  revision: number
}

/** Parameters of `deleteDocuments`. */
export interface DeleteDocumentsParams {
  /** Name of the namespace. */
  namespace: string
  /** IDs of the documents to delete. Unknown IDs are ignored. */
  documentIds: string[]
}

/** Result of `deleteDocuments`. */
export interface DeleteDocumentsResult {
  /** IDs of the documents deleted. Only the IDs that existed. */
  deleted: string[]
  /** Revision of the namespace after the delete. */
  revision: number
}

/** Where to search. Unknown keys are refused, so a typo never widens a search. */
export interface SearchScope {
  /** Name of the namespace. */
  namespace: string
  /** IDs of the documents to search. Without it, the whole namespace. An empty list gives no hits. */
  documentIds?: string[]
}

/** A search by vector. */
export interface VectorQuery {
  /** Vector of the query, with the dimensions of the namespace's space. */
  vector: Float32Array | number[]
  /** The `spaceId` the query was embedded in; it must match the namespace's. */
  spaceId: string
  /** Not allowed with `vector`. */
  query?: never
}

/** A search by text. Embedded with the port's `embedQuery`, in the port's space. */
export interface TextQuery {
  /** Text of the query. It can't be empty. */
  query: string
  /** Not allowed with `query`. */
  vector?: never
  /** Not allowed with `query`: the space is the port's. */
  spaceId?: never
}

/** Parameters of `search`: a vector or a text, and how to choose the hits. */
export type SearchParams = (VectorQuery | TextQuery) & {
  /** Where to search. */
  scope: SearchScope
  /** Maximum number of hits to return. */
  k: number
  /**
   * Spreads the hits across documents. Every document's best hit is seated
   * before any document gets a second one, and no document gets more than this
   * number. When `scope.documentIds` lists at most `k` documents, each one that
   * has chunks gets a hit. Without it, hits are chosen by score only.
   */
  perDocument?: number
  /**
   * Drops the hits scoring below it, before `perDocument` and `k` apply, so a
   * result can hold fewer than `k`.
   */
  minScore?: number
  /** Aborts the search, which then fails with OPERATION_CANCELLED. Checked between scan batches. */
  signal?: AbortSignal
}

/** Parameters of the `search` of a scoped handle. */
export type ScopedSearchParams = (VectorQuery | TextQuery) & {
  /** Intersected with the bound scope; it can narrow it, never widen it. */
  scope?: Partial<SearchScope>
  /** Maximum number of hits to return. */
  k: number
  /**
   * Spreads the hits across documents. Every document's best hit is seated
   * before any document gets a second one, and no document gets more than this
   * number. Without it, hits are chosen by score only.
   */
  perDocument?: number
  /**
   * Drops the hits scoring below it, before `perDocument` and `k` apply, so a
   * result can hold fewer than `k`.
   */
  minScore?: number
  /** Aborts the search, which then fails with OPERATION_CANCELLED. Checked between scan batches. */
  signal?: AbortSignal
}

/**
 * Where a hit comes from. Lifted from the document's `metadata`, else from the
 * chunk's `metadataJson` (the rag-extract chunk format). A key is absent unless
 * it holds a non-empty string, or for `page` an integer >= 1.
 */
export interface SearchCitation {
  /** Title of the source. */
  title?: string
  /** Page of the chunk in the source. Only comes from the chunk. */
  page?: number
  /** URL of the source. */
  sourceUrl?: string
  /** Path of the source file. */
  sourcePath?: string
  /** Media type of the source. */
  mimeType?: string
}

/** A chunk found by a search. */
export interface SearchHit {
  /** Name of the namespace. */
  namespace: string
  /** ID of the document the chunk belongs to. */
  documentId: string
  /** ID of the chunk. */
  chunkId: string
  /** Position of the chunk in the document, from 0. */
  ordinal: number
  /** The document's generation the chunk belongs to; re-ingest bumps it. */
  generation: number
  /** Chunks in that generation. */
  chunkCount: number
  /** Text of the chunk. */
  content: string
  /** The chunk's `metadataJson` from ingest, when it had any. */
  metadataJson?: string
  /** The document's `metadata` from ingest, when it had any. */
  documentMetadata?: Record<string, unknown>
  /** Where the chunk comes from. */
  citation: SearchCitation
  /** Dot product with the query, or cosine similarity when the metric of the space is `cosine`. Higher is better. */
  score: number
}

/** Parameters of `readDocument`. */
export interface ReadDocumentParams {
  /** Name of the namespace. */
  namespace: string
  /** ID of the document. */
  documentId: string
  /**
   * The generation to read. Pass the first page's `generation` on later pages: a
   * document re-ingested or deleted since then fails with DOCUMENT_CHANGED
   * instead of mixing generations. Without it, reads the current generation.
   */
  generation?: number
  /**
   * Position of the first chunk to read.
   * @default 0
   */
  fromOrdinal?: number
  /**
   * Maximum number of chunks in the page, at most 1,024.
   * @default 64
   */
  limit?: number
}

/** Parameters of the `readDocument` of a scoped handle: the ones of `readDocument`, without `namespace`. */
export type ScopedReadDocumentParams = Omit<ReadDocumentParams, 'namespace'>

/** A chunk read from a document, without its vector. */
export interface DocumentChunk {
  /** ID of the chunk. */
  chunkId: string
  /** Position of the chunk in the document, from 0. */
  ordinal: number
  /** Text of the chunk. */
  content: string
  /** The chunk's `metadataJson` from ingest, when it had any. */
  metadataJson?: string
}

/** One page of the chunks of a document, all from one generation. */
export interface DocumentPage {
  /** Name of the namespace. */
  namespace: string
  /** ID of the document. */
  documentId: string
  /** The generation the page was read from. */
  generation: number
  /** Number of chunks in the document. */
  chunkCount: number
  /** The document's `metadata` from ingest, when it had any. */
  metadata?: Record<string, unknown>
  /** Chunks of the page, in order. */
  chunks: DocumentChunk[]
  /** The `fromOrdinal` of the next page; null after the last chunk. */
  nextOrdinal: number | null
}

/** Parameters of `listDocuments`. */
export interface ListDocumentsParams {
  /** Name of the namespace. */
  namespace: string
  /** The previous page's `next`. Without it, starts from the first document. */
  after?: string
  /**
   * Maximum number of documents in the page, at most 1,024.
   * @default 100
   */
  limit?: number
}

/** Parameters of the `listDocuments` of a scoped handle: the ones of `listDocuments`, without `namespace`. */
export type ScopedListDocumentsParams = Omit<ListDocumentsParams, 'namespace'>

/** A document in a list, without its chunks. */
export interface DocumentSummary {
  /** ID of the document. */
  documentId: string
  /** Version of the document. Each replacement increases it. */
  generation: number
  /** Number of chunks in the document. */
  chunkCount: number
  /**
   * The namespace revision that committed this generation, so sorting by it
   * gives ingest order. 0 for documents written before revisions were recorded.
   */
  revision: number
  /** The document's `metadata` from ingest, when it had any. */
  metadata?: Record<string, unknown>
}

/** One page of the documents of a namespace, in document ID order. */
export interface DocumentListPage {
  /** Documents of the page. */
  documents: DocumentSummary[]
  /** The `after` of the next page; null on the last one. */
  next: string | null
}

/** Parameters of `exportNamespace`. */
export interface ExportNamespaceParams {
  /** Name of the namespace. */
  namespace: string
  /**
   * IDs of the documents to export, with their delete records. An ID the
   * namespace doesn't have is left out. Without it, the whole namespace.
   */
  documentIds?: string[]
}

/** Options of `exportNamespace`. */
export interface ExportOptions {
  /** Aborts the export, which then fails with OPERATION_CANCELLED. Checked before each frame. */
  signal?: AbortSignal
}

/** Parameters of `importNamespace`. */
export interface ImportNamespaceParams {
  /** Name of the namespace to import into. It is created when it doesn't exist. */
  namespace: string
  /** The bytes of an `exportNamespace` stream, in any chunking. */
  source: AsyncIterable<Uint8Array>
  /**
   * How the namespace's index stores vectors. Used only when the import creates
   * the namespace. Defaults to `{ storage: 'q8' }`.
   */
  index?: {
    /** Storage mode of the index. */
    storage?: IndexStorage
  }
}

/** Progress of `importNamespace`. Counts the documents and delete records read so far. */
export interface ImportProgress {
  /** Documents read. */
  documents: number
  /** Delete records read. */
  deletes: number
}

/** Options of `importNamespace`. */
export interface ImportOptions {
  /** Aborts the import. Checked before each document commits; also ends a wait on the source. */
  signal?: AbortSignal
  /** Called after each document and delete record. */
  onProgress?: (progress: ImportProgress) => void
}

/** A document or delete record that `importNamespace` applied. */
export interface ImportedDocument {
  /** ID of the document. */
  id: string
  /** Generation of the document in the export. */
  generation: number
  /**
   * What happened to the target's document. `unchanged`: the target holds the
   * same generation and content. `deleted`: a delete record in the stream
   * removed the target's document.
   */
  status: 'created' | 'replaced' | 'unchanged' | 'deleted'
}

/** A document or delete record that `importNamespace` didn't apply. The target keeps its own. */
export interface ImportSkip {
  /** ID of the document. */
  id: string
  /** Generation of the document in the export. */
  generation: number
  /**
   * `superseded`: the target holds a newer generation. `deleted`: the target
   * deleted that generation or a later one. `conflict`: the target holds the
   * same generation with other content.
   */
  reason: 'superseded' | 'deleted' | 'conflict'
}

/** Result of `importNamespace`. */
export interface ImportResult {
  /** Documents and delete records applied, in the order of the stream. */
  documents: ImportedDocument[]
  /** Documents and delete records not applied, in the order of the stream. */
  skipped: ImportSkip[]
  /** Whether the signal or `close()` stopped the import. */
  cancelled: boolean
  /** Revision of the namespace after the import. */
  revision: number
}

/** A namespace in a list, with its size. */
export interface NamespaceSummary {
  /** Name of the namespace. */
  name: string
  /** Hash of the embedding space. */
  spaceId: string
  /** The embedding space of every vector in the namespace. */
  space: EmbeddingSpace
  /** How the namespace's index stores vectors. */
  index: {
    /** Storage mode of the index. */
    storage: IndexStorage
  }
  /** How chunk vectors are stored in the database and in exports. */
  vectorEncoding: VectorEncoding
  /** Revision of the namespace. It grows with each write. */
  revision: number
  /** Number of documents in the namespace. */
  documentCount: number
  /** Number of chunks in the namespace. */
  chunkCount: number
}

/** Parameters of `dropNamespace`. */
export interface DropNamespaceParams {
  /** Name of the namespace to delete. */
  name: string
}

/** Result of `dropNamespace`. */
export interface DropNamespaceResult {
  /** Name of the namespace deleted. */
  name: string
  /** Number of documents it had. */
  documentCount: number
  /** Number of chunks it had. */
  chunkCount: number
}

/** A handle that can only read a part of a namespace. `scoped` creates it. */
export interface ScopedRag {
  /**
   * Like `search` of the RAG, inside the bound scope. Documents of the scope
   * that the namespace doesn't have are skipped, not an error.
   *
   * @returns The hits, best first.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid, such as an empty `query` or a `k` below 1.
   * @throws {QvacErrorRAG} `INVALID_SCOPE` if `scope` names another namespace, or has an unknown key.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if `query` is given and the RAG has no embeddings port.
   * @throws {QvacErrorRAG} `EMBEDDING_SPACE_MISMATCH` if `spaceId`, or the space of the port, is not the namespace's.
   * @throws {QvacErrorRAG} `EMBEDDING_DIMENSION_MISMATCH` if the vector doesn't have the dimensions of the space, or the port returns the wrong number of values.
   * @throws {QvacErrorRAG} `EMBEDDING_FAILED` if the port throws, or returns something that is not a `Float32Array` of finite values.
   * @throws {QvacErrorRAG} `OPERATION_CANCELLED` if the signal aborts.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  search(params: ScopedSearchParams): Promise<SearchHit[]>
  /**
   * Like `readDocument` of the RAG. A document outside the bound scope fails
   * like one that doesn't exist.
   *
   * @returns One page of the document.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DOCUMENT_OUT_OF_SCOPE` if the document is outside the bound scope, or the namespace doesn't have it and no `generation` is given.
   * @throws {QvacErrorRAG} `DOCUMENT_CHANGED` if `generation` is given and the document was replaced or deleted.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  readDocument(params: ScopedReadDocumentParams): Promise<DocumentPage>
  /**
   * Like `listDocuments` of the RAG. Lists only the documents of the bound
   * scope that exist.
   *
   * @returns One page of the list.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  listDocuments(params?: ScopedListDocumentsParams): Promise<DocumentListPage>
}

/** A RAG instance on one Corestore. `createRag` creates it. */
export interface Rag {
  /**
   * Opens the database, and loads the index implementation and the file system
   * for snapshots. Call it before any other method. If it fails, it can be
   * called again.
   *
   * @throws {QvacErrorRAG} `INVALID_INPUT` if another open RAG on the same store uses the same `index.dir` with another `provider` or `fs`.
   * @throws {QvacErrorRAG} `NOT_READY` if the RAG is closed.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the store or the database can't be opened.
   */
  ready(): Promise<void>
  /**
   * Closes the RAG. Waits for the calls in progress, ends the open exports,
   * stops the running imports and writes the last index snapshots. The Corestore
   * stays open: close it after. The RAG can't be opened again.
   *
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the storage compaction that `compact({ storage: true })` asked for fails. The RAG is closed all the same.
   */
  close(): Promise<void>
  /**
   * Creates a namespace bound to one embedding space: it only accepts vectors
   * from that space. If the namespace already exists with the same space,
   * returns it unchanged.
   *
   * @returns The namespace, with its `spaceId` and the storage it uses.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid, or if a TurboVec storage is asked for dimensions that are not divisible by 8 or are over 1,024.
   * @throws {QvacErrorRAG} `NAMESPACE_EXISTS` if the namespace exists with another space, or with another `index.storage` or `vectorEncoding` than the ones given.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if the runtime has no `crypto` implementation.
   */
  createNamespace(params: CreateNamespaceParams): Promise<NamespaceInfo>
  /**
   * Adds documents to a namespace, or replaces the ones whose ID already exists.
   * A document with the same content as the stored one is not written again.
   *
   * The whole call is checked, and text is split, before anything is written.
   * Then each document commits on its own, in input order, once its chunks are
   * embedded. If one fails, the call rejects and the documents before it stay
   * committed: list the namespace to see them. An abort doesn't reject: the
   * result has `cancelled: true` and the rest in `skipped`.
   *
   * Strings must be well-formed UTF-16, `metadata` can't have a `__proto__` key,
   * and each stored row, a chunk with its vector or a document with its
   * metadata, can have at most 8 MiB.
   *
   * @returns The documents committed and skipped.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter, an option or a document is invalid or over a limit, if `signal` is not an `AbortSignal`, if a vector has a value that the namespace's storage can't hold, or if a document is already at generation 2^32.
   * @throws {QvacErrorRAG} `DUPLICATE_DOCUMENT_ID` if two documents have the same ID.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist, or is dropped during the call.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if a document needs the embeddings port and the RAG has none, or if the runtime has no `crypto` implementation.
   * @throws {QvacErrorRAG} `EMBEDDING_SPACE_MISMATCH` if the `spaceId` of a document or chunk, or the space of the port, is not the namespace's.
   * @throws {QvacErrorRAG} `EMBEDDING_DIMENSION_MISMATCH` if a vector doesn't have the dimensions of the space, or the port returns the wrong number of values.
   * @throws {QvacErrorRAG} `EMBEDDING_FAILED` if the port throws, or returns something that is not a `Float32Array` of finite values.
   * @throws {QvacErrorRAG} `NATIVE_ID_EXHAUSTED` if the namespace has no internal IDs left for new chunks.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   */
  ingest(params: IngestParams, options?: IngestOptions): Promise<IngestResult>
  /**
   * Deletes documents and their chunks, in one batch. Ingesting the same ID
   * later continues from the next generation.
   *
   * @returns The IDs deleted.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   */
  deleteDocuments(params: DeleteDocumentsParams): Promise<DeleteDocumentsResult>
  /**
   * Finds the chunks of a namespace nearest to a vector or a text. Uses the
   * index of the namespace when there is one, and an exact scan otherwise.
   * Scores are always computed from the stored vectors. Hits with the same score
   * come in the order of `scope.documentIds`, or else of document ID.
   *
   * @returns The hits, best first.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid, such as an empty `query` or a `k` below 1.
   * @throws {QvacErrorRAG} `INVALID_SCOPE` if `scope` has no `namespace`, or has an unknown key.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DOCUMENT_OUT_OF_SCOPE` if the namespace doesn't have a document of `scope.documentIds`.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if `query` is given and the RAG has no embeddings port.
   * @throws {QvacErrorRAG} `EMBEDDING_SPACE_MISMATCH` if `spaceId`, or the space of the port, is not the namespace's.
   * @throws {QvacErrorRAG} `EMBEDDING_DIMENSION_MISMATCH` if the vector doesn't have the dimensions of the space, or the port returns the wrong number of values.
   * @throws {QvacErrorRAG} `EMBEDDING_FAILED` if the port throws, or returns something that is not a `Float32Array` of finite values.
   * @throws {QvacErrorRAG} `OPERATION_CANCELLED` if the signal aborts.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  search(params: SearchParams): Promise<SearchHit[]>
  /**
   * Reads the chunks of a document in order, one page at a time.
   *
   * @returns One page, with the `nextOrdinal` to read the following one.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DOCUMENT_OUT_OF_SCOPE` if the namespace doesn't have the document and no `generation` is given.
   * @throws {QvacErrorRAG} `DOCUMENT_CHANGED` if `generation` is given and the document was replaced or deleted.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  readDocument(params: ReadDocumentParams): Promise<DocumentPage>
  /**
   * Lists the documents of a namespace in document ID order, one page at a time.
   *
   * @returns One page, with the `next` to read the following one.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  listDocuments(params: ListDocumentsParams): Promise<DocumentListPage>
  /**
   * Exports a namespace, with its documents, vectors and delete records, in the
   * `QVRAGX1` format. The stream reads one snapshot of the database, so later
   * writes don't appear in it, and holds one chunk in memory at a time. Indexes
   * are not exported.
   *
   * Bad input throws at the call. Any other failure comes from the iteration.
   *
   * An `f16` namespace exports format 2, which `@qvac/rag` 0.11 can't import;
   * nor can it import a document without chunks.
   *
   * @returns The bytes of the export.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid, or, from the iteration, if a document or chunk takes more than 64 MiB in the stream.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed, also during the iteration.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `OPERATION_CANCELLED` if the signal aborts.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if the runtime has no `crypto` implementation.
   */
  exportNamespace(params: ExportNamespaceParams, options?: ExportOptions): AsyncIterable<Uint8Array>
  /**
   * Imports the stream of an `exportNamespace`. Creates the namespace when it
   * doesn't exist. An existing one must have the same space and
   * `vectorEncoding`, and be empty or come from the same original namespace.
   *
   * Documents keep their generation and commit one at a time: if the import
   * fails, the ones before stay. For each document, the newest generation wins.
   * An abort keeps what is committed and returns `cancelled: true`; before the
   * header of the stream is read, it rejects instead. Exports of `@qvac/rag`
   * 0.11 can be imported.
   *
   * @returns The documents applied and skipped.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid, or if `index.storage` doesn't accept the dimensions of the export.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed before the header of the stream is read.
   * @throws {QvacErrorRAG} `IMPORT_INVALID` if the stream is not an export, is damaged or incomplete, or holds a document that the namespace can't store.
   * @throws {QvacErrorRAG} `IMPORT_SOURCE_FAILED` if `source` throws.
   * @throws {QvacErrorRAG} `EMBEDDING_SPACE_MISMATCH` if the namespace exists with another space.
   * @throws {QvacErrorRAG} `NAMESPACE_EXISTS` if the namespace exists with another `vectorEncoding`.
   * @throws {QvacErrorRAG} `IMPORT_LINEAGE_MISMATCH` if the namespace has documents and doesn't come from the same original namespace as the export.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace is dropped during the import.
   * @throws {QvacErrorRAG} `OPERATION_CANCELLED` if the signal aborts before the header of the stream is read.
   * @throws {QvacErrorRAG} `NATIVE_ID_EXHAUSTED` if the namespace has no internal IDs left for new chunks.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if the runtime has no `crypto` implementation.
   */
  importNamespace(params: ImportNamespaceParams, options?: ImportOptions): Promise<ImportResult>
  /**
   * Lists every namespace, by name. Reads one row per document to count them.
   *
   * @returns The namespaces, with their sizes.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  listNamespaces(): Promise<NamespaceSummary[]>
  /**
   * Deletes a namespace with its documents, chunks, delete records and index
   * snapshot. It can't be undone, except by importing an earlier export.
   *
   * @returns What the namespace had.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read or written.
   */
  dropNamespace(params: DropNamespaceParams): Promise<DropNamespaceResult>
  /**
   * Reports how a namespace is searched, without building its index.
   *
   * @returns The current mode, and the reason when it is the scan.
   * @throws {QvacErrorRAG} `INVALID_INPUT` if a parameter is invalid.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `NAMESPACE_NOT_FOUND` if the namespace doesn't exist.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the database can't be read.
   */
  indexStatus(params: IndexStatusParams): Promise<IndexStatus>
  /**
   * Clears the blocks of replaced and deleted rows, which otherwise stay on disk
   * forever. Files only shrink with `storage: true`. Other writes wait for it,
   * and so does an export that is starting. Searches and reads don't wait, and
   * return the same as before. Its time grows with every write the store ever
   * had. A store that has been compacted can no longer be replicated to a peer.
   *
   * @throws {QvacErrorRAG} `INVALID_INPUT` if `storage` is not a boolean.
   * @throws {QvacErrorRAG} `NOT_READY` if `ready()` has not resolved, or the RAG is closed.
   * @throws {QvacErrorRAG} `DB_OPERATION_FAILED` if the store is closed, or the blocks can't be cleared.
   */
  compact(params?: CompactParams): Promise<void>
  /**
   * Creates a handle that can only search, read and list inside a scope. The
   * scope can't be changed later.
   *
   * @param scope The namespace, and optionally the documents, that the handle can read.
   * @returns The handle.
   * @throws {QvacErrorRAG} `INVALID_SCOPE` if `scope` has no `namespace`, or has an unknown key.
   */
  scoped(scope: SearchScope): ScopedRag
}
