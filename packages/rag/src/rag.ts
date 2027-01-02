import HyperDB from 'hyperdb'

import dbSpec from './db/hyperspec/hyperdb/index.js'
import { QvacErrorRAG, ERR_CODES, toRagError } from './errors.js'
import {
  DEFAULT_VECTOR_ENCODING,
  FIRST_NATIVE_ID,
  encodeNativeId,
  roundToEncoding
} from './db/encoding.js'
import {
  DOCUMENTS,
  NAMESPACES,
  SPACES,
  TOMBSTONES,
  type DocumentRecord,
  type NamespaceRecord,
  type SpaceRecord,
  type TombstoneRecord
} from './db/records.js'
import {
  EMBED_BATCH_SIZE,
  createChunker,
  createEmbedder,
  type Chunker,
  type Embedder
} from './embeddings.js'
import {
  parseDelete,
  parseDropNamespace,
  parseCompact,
  parseIndexStatus,
  parseExport,
  parseImport,
  parseIngest,
  parseIngestOptions,
  parseListDocuments,
  parseNamespaceName,
  parseReadDocument,
  parseScopedListDocuments,
  parseScopedReadDocument,
  parseSearch,
  checkRows,
  parseVectorEncoding,
  type ParsedDocument,
  type ValidDocument,
  type ValidSearch,
  type ValidTextChunk
} from './input.js'
import { intersectScope, parseScope } from './scope.js'
import {
  appendMutation,
  checkChunks,
  deleteDocument,
  encodingOf,
  getNamespace,
  newCreatedAt,
  newLineageId,
  hashContent,
  readNamespace,
  storageOf,
  withSnapshot,
  writeGeneration
} from './writes.js'
import { clearUnlinked, withTransaction } from './db/transactions.js'
import { listDocumentPage, outOfScope, readDocumentPage } from './documents.js'
import { dropNamespaceRows, listNamespaceSummaries } from './namespaces.js'
import { exportFrames } from './transfer/export.js'
import { importStream } from './transfer/import.js'
import {
  checkQuery,
  scanSearch,
  throwIfAborted,
  type SearchOptions,
  type SearchQuery
} from './search.js'
import { MAX_GENERATION } from './limits.js'
import { computeSpaceId, parseEmbeddingSpace } from './space.js'
import { loadNativeIndex } from './vector-index/native.js'
import { parseIndexOptions, parseIndexStorage } from './vector-index/options.js'
import {
  DEFAULT_INDEX_STORAGE,
  createIndexRegistry,
  type IndexConfig,
  type IndexRegistry,
  type IndexRuntime
} from './vector-index/registry.js'
import { loadSnapshotFileSystem } from './vector-index/snapshots.js'
import { indexSearch } from './vector-index/search.js'
import type {
  Corestore,
  Hypercore,
  HyperDBInstance,
  HyperDBReader,
  HyperDBTransaction
} from './db/db-types.js'
import type {
  CreateNamespaceParams,
  CreateRagOptions,
  DeleteDocumentsParams,
  DeleteDocumentsResult,
  DocumentListPage,
  DocumentPage,
  DropNamespaceParams,
  DropNamespaceResult,
  ExportNamespaceParams,
  ExportOptions,
  ImportNamespaceParams,
  ImportOptions,
  ImportResult,
  IndexFallbackReason,
  IndexStatus,
  CompactParams,
  IndexStatusParams,
  IngestedDocument,
  IngestOptions,
  IngestParams,
  IngestResult,
  ListDocumentsParams,
  NamespaceInfo,
  NamespaceSummary,
  Rag,
  ReadDocumentParams,
  ScopedListDocumentsParams,
  ScopedRag,
  ScopedReadDocumentParams,
  ScopedSearchParams,
  SearchHit,
  SearchParams,
  SearchScope
} from './types.js'

const CORE_NAME = 'qvac-rag'
// rocksdb-native's options for a manual compaction: rewrite the last level too,
// or cleared rows that already reached it stay, and collect every blob file,
// whatever its age. Rows over 4 KiB, such as f32 chunks, are stored in those.
const STORAGE_COMPACTION = {
  bottommostLevelCompaction: 2,
  blobGarbageCollectionPolicy: 1,
  blobGarbageCollectionAgeCutoff: 1
}
const SEARCH_INDEX_ATTEMPTS = 3

interface SearchHandles {
  instance: HyperDBInstance
  indexRegistry: IndexRegistry
  indexRuntime: IndexRuntime
}

// One HyperDB per core, shared by every RAG opened on it. Separate instances
// would each serialize only their own transactions and overwrite each other.
// Databases are keyed by the state every session of one core shares, so a
// Corestore session or wrapper finds the same writer, and two directories
// holding a core with the same key do not.
interface OpenDatabase {
  db: HyperDBInstance
  indexes: IndexRegistry
}

interface SharedDatabase {
  opening: Promise<OpenDatabase>
  refs: number
  // Set by a compaction that asked for it: the storage is compacted once the
  // database closes.
  compactStorage: boolean
  // A Corestore that exposes the core's storage, from whichever RAG brought one.
  host: Corestore | null
}

const sharedDatabases = new WeakMap<object, SharedDatabase>()

interface AcquiredDatabase extends OpenDatabase {
  compact: (storage: boolean) => Promise<void>
  release: () => Promise<void>
}

async function acquireDatabase(corestore: Corestore): Promise<AcquiredDatabase> {
  const core = corestore.get({ name: CORE_NAME })
  let identity: object | null = null
  try {
    await core.ready()
    identity = core.core ?? null
    if (!identity) {
      throw new QvacErrorRAG({
        code: ERR_CODES.DB_OPERATION_FAILED,
        adds: 'the Corestore did not return a Hypercore with shared core state'
      })
    }
  } catch (error) {
    await core.close().catch(() => {})
    throw error
  }

  const key = identity
  let entry = sharedDatabases.get(key)
  const reused = entry !== undefined
  if (!entry) {
    const created: SharedDatabase = {
      opening: openDatabase(core),
      refs: 0,
      compactStorage: false,
      host: null
    }
    created.opening.catch(() => {
      if (sharedDatabases.get(key) === created) sharedDatabases.delete(key)
    })
    sharedDatabases.set(key, created)
    entry = created
  }
  const acquired = entry
  acquired.refs++
  if (typeof corestore.storage?.db?.compactRange === 'function') acquired.host ??= corestore
  try {
    if (reused) await core.close()
    const { db, indexes } = await acquired.opening
    return {
      db,
      indexes,
      compact: async (storage) => {
        await clearUnlinked(db)
        await flushStorage(acquired.host)
        if (storage) acquired.compactStorage = true
      },
      release: () => releaseDatabase(key, acquired)
    }
  } catch (error) {
    acquired.refs--
    throw error
  }
}

async function releaseDatabase(key: object, entry: SharedDatabase): Promise<void> {
  if (--entry.refs > 0) return
  if (sharedDatabases.get(key) === entry) sharedDatabases.delete(key)
  const { db, indexes } = await entry.opening
  // Snapshots on close prune mutations, which needs the database still open.
  await indexes.close()
  await db.close()
  if (entry.compactStorage && entry.host) await compactStorage(entry.host)
}

// RocksDB keeps the files of cleared blocks while a snapshot can still read
// them, and an open HyperDB always holds one, so this runs once it has closed.
// The storage is the host's: one that can't be compacted keeps its size, and
// one the host has closed is left alone, as RocksDB crashes when asked. A
// failure rejects the close, with the database already closed.
async function compactStorage(corestore: Corestore): Promise<void> {
  const storage = corestore.storage?.db
  // A store the host is closing may be destroying the column family compactRange() would use.
  if (!storage || storage.closed || (corestore.root ?? corestore).closing) return
  try {
    await storage.compactRange?.(null, null, STORAGE_COMPACTION)
  } catch (error) {
    throw toRagError(error)
  }
}

// Each cleared run is a range delete, and RocksDB checks every one still in
// memory on each read. Flushing them to a file keeps reads, and the next
// compaction, as fast as before.
async function flushStorage(corestore: Corestore | null): Promise<void> {
  const storage = corestore?.storage?.db
  if (!storage || storage.closed) return
  try {
    await storage.flush?.()
  } catch {}
}

async function openDatabase(core: Hypercore): Promise<OpenDatabase> {
  const instance = HyperDB.bee(core, dbSpec, { autoUpdate: true })
  try {
    await instance.ready()
  } catch (error) {
    await instance.close().catch(() => {})
    throw error
  }
  return { db: instance, indexes: createIndexRegistry(instance, toHex(core.key)) }
}

// The file system loads without a snapshot directory too: dropping a namespace
// deletes the snapshots other RAGs on the core wrote.
async function loadIndexRuntime(config: IndexConfig): Promise<IndexRuntime> {
  const native = config.provider ? { module: config.provider } : await loadNativeIndex()
  if (!native.module) return { native, files: null }
  if (config.fs) return { native, files: config.fs }
  try {
    return { native, files: await loadSnapshotFileSystem() }
  } catch (error) {
    return { native, files: null, filesError: error }
  }
}

// A host callback never fails the call that triggered it.
function notifyHost<T>(callback: (event: T) => void, event: T): void {
  try {
    const returned: unknown = callback(event)
    if (typeof (returned as PromiseLike<unknown> | null)?.then === 'function') {
      Promise.resolve(returned).catch(() => {})
    }
  } catch {}
}

function toHex(bytes: Uint8Array | null | undefined): string {
  if (!bytes) return 'unknown'
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Creates a RAG instance on a Corestore. Call `ready()` on it before any other
 * method.
 *
 * @returns The RAG instance, not open yet.
 * @throws {QvacErrorRAG} `INVALID_INPUT` if `corestore` is missing, or an option is invalid.
 * @throws {QvacErrorRAG} `DEPENDENCY_REQUIRED` if `embeddings` is given and the runtime has no `crypto` implementation.
 */
export function createRag(options: CreateRagOptions): Rag {
  const corestore = options?.corestore
  if (!corestore || typeof corestore.get !== 'function') {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: 'createRag needs a Corestore instance'
    })
  }
  const embedder = createEmbedder(options.embeddings)
  const chunker = createChunker(options.chunking)

  const indexConfig: IndexConfig = parseIndexOptions(options.index)
  const onIndexFallback = options.onIndexFallback
  if (onIndexFallback !== undefined && typeof onIndexFallback !== 'function') {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: 'onIndexFallback must be a function'
    })
  }
  const onSnapshotError = options.onSnapshotError
  if (onSnapshotError !== undefined && typeof onSnapshotError !== 'function') {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: 'onSnapshotError must be a function'
    })
  }
  // The last fallback reason reported per namespace, so each is reported once.
  const reported = new Map<string, IndexFallbackReason>()
  let db: HyperDBInstance | null = null
  let indexes: IndexRegistry | null = null
  let runtime: IndexRuntime | null = null
  let release: (() => Promise<void>) | null = null
  let clear: ((storage: boolean) => Promise<void>) | null = null
  let opening: Promise<void> | null = null
  let closed = false
  let closing: Promise<void> | null = null
  const inflight = new Set<Promise<unknown>>()
  // Closers for the snapshots of open exports. An export lives as long as its
  // consumer pulls, so close() ends them instead of waiting.
  const exports = new Set<() => Promise<void>>()
  // Halts for running imports: close() stops their reads instead of waiting on
  // a source that may never send again.
  const imports = new Set<() => void>()

  // A failed open is not cached, so ready() can be retried.
  function ready(): Promise<void> {
    if (closed) return Promise.reject(notReady('it has been closed'))
    if (!opening) {
      opening = open().catch((error) => {
        opening = null
        throw toRagError(error)
      })
    }
    return opening
  }

  async function open(): Promise<void> {
    // Before anything else, so a host that seals module loading once ready()
    // resolves keeps the index.
    runtime ??= await loadIndexRuntime(indexConfig)
    await corestore.ready()
    const acquired = await acquireDatabase(corestore)
    let unclaim: () => Promise<void>
    try {
      unclaim = acquired.indexes.claim(
        indexConfig,
        runtime,
        onSnapshotError && ((event) => notifyHost(onSnapshotError, event))
      )
    } catch (error) {
      await acquired.release()
      throw error
    }
    db = acquired.db
    indexes = acquired.indexes
    clear = acquired.compact
    release = async () => {
      await unclaim()
      await acquired.release()
    }
  }

  // The Corestore belongs to the caller and stays open. Every caller gets the
  // same promise, so a repeated close() also waits for the drain.
  function close(): Promise<void> {
    if (!closing) {
      closed = true
      closing = drain()
    }
    return closing
  }

  async function drain(): Promise<void> {
    if (opening) await opening.catch(() => {})
    for (const halt of imports) halt()
    await Promise.allSettled(inflight)
    await Promise.allSettled(Array.from(exports, (closeExport) => closeExport()))
    db = null
    indexes = null
    const releasing = release
    release = null
    if (releasing) await releasing()
  }

  // close() waits for every call started before it. Each call checks
  // database() before its first await, so nothing starts once close() runs.
  function track<T>(run: () => Promise<T>): Promise<T> {
    const pending = run()
    inflight.add(pending)
    const settle = () => inflight.delete(pending)
    pending.then(settle, settle)
    return pending
  }

  function database(): HyperDBInstance {
    if (closed) throw notReady('it has been closed')
    if (!db) throw notReady('call ready() first')
    return db
  }

  function registry(): IndexRegistry {
    database()
    return indexes as IndexRegistry
  }

  function searchHandles(): SearchHandles {
    return {
      instance: database(),
      indexRegistry: registry(),
      indexRuntime: runtime as IndexRuntime
    }
  }

  async function createNamespace(params: CreateNamespaceParams): Promise<NamespaceInfo> {
    const name = parseNamespaceName(params?.name)
    const space = parseEmbeddingSpace(params?.space)
    const spaceId = computeSpaceId(space)
    const requested = parseIndexStorage(params?.index, space.dimensions)
    const requestedEncoding = parseVectorEncoding(params?.vectorEncoding)

    return await withTransaction(database(), async (tx) => {
      const existing = await tx.get<NamespaceRecord>(NAMESPACES, { name })
      if (existing) {
        if (existing.spaceId !== spaceId) {
          throw new QvacErrorRAG({
            code: ERR_CODES.NAMESPACE_EXISTS,
            adds: `'${name}' is bound to embedding space ${existing.spaceId}`
          })
        }
        const storage = storageOf(existing)
        if (requested !== undefined && requested !== storage) {
          throw new QvacErrorRAG({
            code: ERR_CODES.NAMESPACE_EXISTS,
            adds: `'${name}' uses index storage '${storage}'`
          })
        }
        const vectorEncoding = encodingOf(existing)
        if (requestedEncoding !== undefined && requestedEncoding !== vectorEncoding) {
          throw new QvacErrorRAG({
            code: ERR_CODES.NAMESPACE_EXISTS,
            adds: `'${name}' stores '${vectorEncoding}' vectors`
          })
        }
        return { name, spaceId, revision: existing.revision, index: { storage }, vectorEncoding }
      }
      const storage = requested ?? DEFAULT_INDEX_STORAGE
      const vectorEncoding = requestedEncoding ?? DEFAULT_VECTOR_ENCODING
      if (!(await tx.get<SpaceRecord>(SPACES, { spaceId }))) {
        await tx.insert(SPACES, { spaceId, ...space })
      }
      await tx.insert(NAMESPACES, {
        name,
        spaceId,
        revision: 0,
        nextNativeId: encodeNativeId(FIRST_NATIVE_ID),
        createdAt: newCreatedAt(),
        indexStorage: storage,
        lineageId: newLineageId(),
        vectorEncoding
      })
      await tx.flush()
      return { name, spaceId, revision: 0, index: { storage }, vectorEncoding }
    })
  }

  // Each document commits in its own batch, in input order, as soon as all of
  // its chunks are embedded. A failure leaves earlier documents committed and
  // the failing one at its previous generation; an abort skips the rest.
  async function ingest(params: IngestParams, options?: IngestOptions): Promise<IngestResult> {
    const { namespace, documents } = parseIngest(params)
    const { signal, onProgress } = parseIngestOptions(options)
    const instance = database()
    const indexRegistry = registry()
    const { ns, space } = await withSnapshot(instance, (reader) => readNamespace(reader, namespace))
    const port = documents.some((entry) => entry.kind !== 'embedded')
      ? requireEmbedder(namespace, space)
      : null
    // Vectors are hashed and indexed as they will be stored, so an export of
    // the namespace matches its own content hashes.
    const encoding = encodingOf(ns)
    for (const entry of documents) {
      if (entry.kind !== 'embedded') continue
      checkChunks(namespace, ns, space, entry.document)
      for (const chunk of entry.document.chunks) roundToEncoding(chunk.embedding, encoding)
    }

    const jobs = prepareJobs(namespace, documents, chunker, space, onProgress)
    // The jobs hold everything still needed; committed ones are released below.
    documents.length = 0
    await withSnapshot(instance, (reader) => findUnchanged(reader, namespace, jobs))
    const queue: Array<{ job: IngestJob; ordinal: number }> = []
    let start = 0
    // Inserts at `start`: a requeued job blocks every later commit, so it is embedded next.
    function enqueue(job: IngestJob, at: number): void {
      // No spread: a document's chunk count can exceed the argument limit.
      const after = queue.splice(at)
      job.missing = 0
      job.vectors.forEach((vector, ordinal) => {
        if (vector) return
        queue.push({ job, ordinal })
        job.missing++
      })
      for (const entry of after) queue.push(entry)
    }
    for (const job of jobs) {
      if (job.missing > 0) enqueue(job, queue.length)
    }

    const results: IngestedDocument[] = []
    let revision = ns.revision
    let next = 0
    let cancelled = false

    // Returns false once the signal has aborted.
    async function commitReady(): Promise<boolean> {
      while (next < jobs.length && jobs[next].missing === 0) {
        // Checked once the lock is held, so an abort while waiting for another
        // write still skips this document.
        const job = jobs[next]
        let committed: Committed | 'changed' | null
        if (job.vectors.includes(undefined)) {
          // Found unchanged before embedding; another call may have replaced
          // or deleted the document since.
          committed = await withTransaction(instance, (tx) =>
            signal?.aborted
              ? Promise.resolve(null)
              : recheckUnchanged(tx, namespace, job.id, job.contentHash)
          )
        } else {
          const document = toValidDocument(job, space.spaceId)
          checkChunks(namespace, ns, space, document)
          // Port vectors are checked against the encoding's range before rounding.
          for (const chunk of document.chunks) roundToEncoding(chunk.embedding, encoding)
          committed = await withTransaction(instance, (tx) =>
            signal?.aborted
              ? Promise.resolve(null)
              : commitDocument(tx, indexRegistry, ns, document, job.contentHash)
          )
        }
        if (!committed) return false
        if (committed === 'changed') {
          enqueue(job, start)
          return true
        }
        // A large call would otherwise hold every vector it embedded until it returns.
        job.chunks = []
        job.vectors = []
        results.push(committed.document)
        revision = committed.revision
        next++
        onProgress?.({ stage: 'commit', done: next, total: jobs.length })
      }
      return true
    }

    try {
      cancelled = !(await commitReady())
      // commitReady can requeue a document, so the queue may grow while this runs.
      while (!cancelled && start < queue.length) {
        if (signal?.aborted) {
          cancelled = true
          break
        }
        const batch = queue.slice(start, start + EMBED_BATCH_SIZE)
        const rows = await (port as Embedder).embedDocuments(
          batch.map(({ job, ordinal }) => job.chunks[ordinal].content),
          signal
        )
        batch.forEach(({ job, ordinal }, row) => {
          job.vectors[ordinal] = rows[row]
          job.missing--
        })
        start += batch.length
        onProgress?.({ stage: 'embed', done: start, total: queue.length })
        cancelled = !(await commitReady())
      }
    } catch (error) {
      if (!(error instanceof QvacErrorRAG && error.code === ERR_CODES.OPERATION_CANCELLED)) {
        throw error
      }
      cancelled = true
    }

    const skipped = jobs.slice(next).map((job) => job.id)
    return { documents: results, skipped, cancelled, revision }
  }

  function requireEmbedder(namespace: string, space: SpaceRecord): Embedder {
    if (!embedder) {
      throw new QvacErrorRAG({
        code: ERR_CODES.DEPENDENCY_REQUIRED,
        adds: 'text ingest and query search need createRag({ embeddings })'
      })
    }
    if (embedder.spaceId !== space.spaceId) {
      throw new QvacErrorRAG({
        code: ERR_CODES.EMBEDDING_SPACE_MISMATCH,
        adds: `the embeddings port is in space ${embedder.spaceId}, namespace '${namespace}' is in ${space.spaceId}`
      })
    }
    return embedder
  }

  async function deleteDocuments(params: DeleteDocumentsParams): Promise<DeleteDocumentsResult> {
    const { namespace, documentIds } = parseDelete(params)
    const indexRegistry = registry()
    return await withTransaction(database(), async (tx) => {
      const ns = await getNamespace(tx, namespace)
      const deleted: string[] = []
      const removed: bigint[] = []
      for (const documentId of documentIds) {
        const document = await tx.get<DocumentRecord>(DOCUMENTS, { namespace, documentId })
        if (!document) continue
        // A spread push would exceed the argument limit on large documents.
        for (const nativeId of await deleteDocument(tx, document)) removed.push(nativeId)
        deleted.push(documentId)
      }
      if (deleted.length === 0) return { deleted, revision: ns.revision }

      const revision = await appendMutation(tx, ns, [], removed, ns.nextNativeId)
      await indexRegistry.prune(tx, namespace)
      await tx.flush()
      await indexRegistry.apply(namespace, revision, [], () => new Float32Array(0), removed)
      return { deleted, revision }
    })
  }

  // A direct caller names documents explicitly, so an unknown one is an error.
  async function search(params: SearchParams): Promise<SearchHit[]> {
    const request = parseSearch(params)
    const scope = parseScope(request.scope)
    const handles = searchHandles()
    const query = await resolveQuery(handles.instance, scope, request)
    if (!query) return []
    return await runSearch(handles, scope, query, request.k, {
      strict: true,
      perDocument: request.perDocument,
      minScore: request.minScore,
      signal: request.signal
    })
  }

  async function readDocument(params: ReadDocumentParams): Promise<DocumentPage> {
    const { namespace, ...request } = parseReadDocument(params)
    return await withSnapshot(database(), async (reader) => {
      await getNamespace(reader, namespace)
      return await readDocumentPage(reader, namespace, request)
    })
  }

  async function listDocuments(params: ListDocumentsParams): Promise<DocumentListPage> {
    const { namespace, ...request } = parseListDocuments(params)
    return await withSnapshot(database(), async (reader) => {
      await getNamespace(reader, namespace)
      return await listDocumentPage(reader, namespace, request)
    })
  }

  // Bad input and a closed RAG throw here; everything else surfaces from the
  // iteration. The stream reads one snapshot, so later commits don't show.
  function exportNamespace(
    params: ExportNamespaceParams,
    options?: ExportOptions
  ): AsyncIterable<Uint8Array> {
    const { namespace, documentIds, signal } = parseExport(params, options)
    const instance = database()
    return { [Symbol.asyncIterator]: () => runExport(instance, namespace, documentIds, signal) }
  }

  async function* runExport(
    instance: HyperDBInstance,
    namespace: string,
    documentIds: string[] | undefined,
    signal: AbortSignal | undefined
  ): AsyncGenerator<Uint8Array> {
    const check = () => {
      if (closed) throw notReady('it has been closed')
      throwIfAborted(signal)
    }
    check()
    let open = true
    let snapshot: HyperDBReader | null = null
    const closeSnapshot = async () => {
      if (!open || !snapshot) return
      open = false
      await snapshot.close()
    }
    let reader: HyperDBReader
    try {
      // Tracked until the snapshot is registered, so close() can't miss it.
      reader = await track(async () => {
        await ensureLineage(instance, namespace)
        check()
        const created = instance.snapshot()
        snapshot = created
        exports.add(closeSnapshot)
        return created
      })
    } catch (error) {
      throw closed ? notReady('it has been closed') : toRagError(error)
    }
    try {
      const { ns, space } = await readNamespace(reader, namespace)
      yield* exportFrames(reader, ns, space, documentIds, check)
    } catch (error) {
      throw closed ? notReady('it has been closed') : toRagError(error)
    } finally {
      exports.delete(closeSnapshot)
      await closeSnapshot().catch(() => {})
    }
  }

  async function importNamespace(
    params: ImportNamespaceParams,
    options?: ImportOptions
  ): Promise<ImportResult> {
    const request = parseImport(params, options)
    const target = {
      instance: database(),
      indexes: registry(),
      namespace: request.namespace,
      index: request.index,
      onClose: (halt: () => void) => {
        imports.add(halt)
        return () => imports.delete(halt)
      }
    }
    try {
      return await importStream(target, request.source, request.options)
    } catch (error) {
      throw closed ? notReady('it has been closed') : toRagError(error)
    }
  }

  async function listNamespaces(): Promise<NamespaceSummary[]> {
    return await withSnapshot(database(), listNamespaceSummaries)
  }

  async function dropNamespace(params: DropNamespaceParams): Promise<DropNamespaceResult> {
    const name = parseDropNamespace(params)
    const indexRegistry = registry()
    const dropped = await withTransaction(database(), (tx) => dropNamespaceRows(tx, name))
    await indexRegistry.drop(name, dropped.createdAt)
    reported.delete(name)
    return dropped.result
  }

  async function indexStatus(params: IndexStatusParams): Promise<IndexStatus> {
    const namespace = parseIndexStatus(params)
    const { instance, indexRegistry, indexRuntime } = searchHandles()
    await withSnapshot(instance, (reader) => readNamespace(reader, namespace))
    return indexRegistry.status(namespace, indexConfig, indexRuntime)
  }

  async function compact(params?: CompactParams): Promise<void> {
    const storage = parseCompact(params)
    database()
    await (clear as (storage: boolean) => Promise<void>)(storage)
  }

  function reportFallback(handles: SearchHandles, namespace: string): void {
    if (!onIndexFallback) return
    const status = handles.indexRegistry.status(namespace, indexConfig, handles.indexRuntime)
    // A scan for one query, such as one TurboVec can't quantize, is not reported.
    if (status.mode !== 'scan' || reported.get(namespace) === status.reason) return
    reported.set(namespace, status.reason)
    const { mode: _mode, ...fallback } = status
    notifyHost(onIndexFallback, { namespace, ...fallback })
  }

  // A handle's documents are granted, not chosen per request: an ID the
  // namespace no longer has is skipped, so the handle keeps working with what
  // remains and fails closed to no hits. Only the scope's shape can error.
  // Reading a document outside the scope fails like reading a missing one.
  function scoped(scope: SearchScope): ScopedRag {
    const bound = parseScope(scope)
    const { namespace, documentIds } = bound
    return {
      async readDocument(params: ScopedReadDocumentParams): Promise<DocumentPage> {
        const request = parseScopedReadDocument(params)
        const instance = database()
        if (documentIds !== undefined && !documentIds.includes(request.documentId)) {
          throw outOfScope(namespace, request.documentId)
        }
        return await withSnapshot(instance, async (reader) => {
          await getNamespace(reader, namespace)
          return await readDocumentPage(reader, namespace, request)
        })
      },
      async listDocuments(params?: ScopedListDocumentsParams): Promise<DocumentListPage> {
        const request = parseScopedListDocuments(params)
        return await withSnapshot(database(), async (reader) => {
          await getNamespace(reader, namespace)
          return await listDocumentPage(reader, namespace, request, documentIds)
        })
      },
      async search(params: ScopedSearchParams): Promise<SearchHit[]> {
        const request = parseSearch({ scope: undefined, ...params })
        const narrowed = intersectScope(bound, request.scope)
        const handles = searchHandles()
        const query = await resolveQuery(handles.instance, narrowed, request)
        if (!query) return []
        return await runSearch(handles, narrowed, query, request.k, {
          strict: false,
          perDocument: request.perDocument,
          minScore: request.minScore,
          signal: request.signal
        })
      }
    }
  }

  // A text query is embedded once, before the search, and only after the
  // namespace's space is known to match the port's. Returns null when the
  // scope is empty, since no embedding could produce a hit.
  async function resolveQuery(
    instance: HyperDBInstance,
    scope: SearchScope,
    request: ValidSearch
  ): Promise<SearchQuery | null> {
    if (request.query === undefined) return { vector: request.vector, spaceId: request.spaceId }
    const { space } = await withSnapshot(instance, (reader) =>
      readNamespace(reader, scope.namespace)
    )
    const port = requireEmbedder(scope.namespace, space)
    if (scope.documentIds?.length === 0) {
      throwIfAborted(request.signal)
      return null
    }
    return { vector: await port.embedQuery(request.query, request.signal), spaceId: port.spaceId }
  }

  // A commit landing between the reader's snapshot and the index lookup makes
  // the index stale for that reader; a few retries on a fresh snapshot usually
  // line them up, and the scan is always consistent with its reader. The
  // handles are taken before the call's first await, so close() can't drain
  // between resolving the query and the search.
  async function runSearch(
    handles: SearchHandles,
    scope: SearchScope,
    query: SearchQuery,
    k: number,
    options: SearchOptions
  ): Promise<SearchHit[]> {
    const { instance, indexRegistry, indexRuntime } = handles
    const open = () => indexRegistry.open(scope.namespace, indexConfig, indexRuntime)
    for (let attempt = 0; ; attempt++) {
      const result = await withSnapshot(instance, async (reader) => {
        const { ns, space } = await readNamespace(reader, scope.namespace)
        // A bad query fails before it can trigger an index rebuild.
        checkQuery(space, scope, query)
        const encoding = encodingOf(ns)
        const scan = () => scanSearch(reader, space, encoding, scope, query, k, options)
        if (attempt === SEARCH_INDEX_ATTEMPTS) return await scan()
        const hits = await indexSearch(
          reader,
          ns.revision,
          space,
          encoding,
          scope,
          query,
          k,
          open,
          options
        )
        if (hits === 'unavailable') {
          reportFallback(handles, scope.namespace)
          return await scan()
        }
        return hits
      })
      if (result !== 'stale') return result
    }
  }

  return {
    ready,
    close,
    createNamespace: (params) => track(() => createNamespace(params)),
    ingest: (params, options) => track(() => ingest(params, options)),
    deleteDocuments: (params) => track(() => deleteDocuments(params)),
    search: (params) => track(() => search(params)),
    readDocument: (params) => track(() => readDocument(params)),
    listDocuments: (params) => track(() => listDocuments(params)),
    exportNamespace,
    importNamespace: (params, options) => track(() => importNamespace(params, options)),
    listNamespaces: () => track(() => listNamespaces()),
    dropNamespace: (params) => track(() => dropNamespace(params)),
    indexStatus: (params) => track(() => indexStatus(params)),
    compact: (params) => track(() => compact(params)),
    scoped: (scope) => {
      const handle = scoped(scope)
      return {
        search: (params) => track(() => handle.search(params)),
        readDocument: (params) => track(() => handle.readDocument(params)),
        listDocuments: (params) => track(() => handle.listDocuments(params))
      }
    }
  }
}

interface IngestJob {
  id: string
  metadata?: Record<string, unknown>
  chunks: ValidTextChunk[]
  // Precomputed vectors are set up front; the rest are filled by the port.
  vectors: Array<Float32Array | undefined>
  missing: number
  contentHash: string
}

interface Committed {
  document: IngestedDocument
  revision: number
}

// Chunks every text document before anything is written. Text that yields no
// chunks is stored as a document without chunks.
function prepareJobs(
  namespace: string,
  documents: ParsedDocument[],
  chunker: Chunker,
  { spaceId, dimensions }: SpaceRecord,
  onProgress: IngestOptions['onProgress']
): IngestJob[] {
  const textTotal = documents.filter((entry) => entry.kind === 'text').length
  let chunked = 0
  return documents.map((entry): IngestJob => {
    const { id, metadata } = entry.document
    if (entry.kind === 'embedded') {
      const { chunks } = entry.document
      const vectors = chunks.map((chunk) => chunk.embedding)
      const contentHash = hashContent(spaceId, metadata, chunks, vectors)
      return { id, metadata, chunks, vectors, missing: 0, contentHash }
    }
    let chunks = entry.kind === 'chunked' ? entry.document.chunks : []
    if (entry.kind === 'text') {
      chunks = entry.document.text.trim() === '' ? [] : chunker(id, entry.document.text)
      chunked++
      onProgress?.({ stage: 'chunk', done: chunked, total: textTotal })
    }
    checkRows(namespace, id, metadata, chunks, dimensions)
    const vectors = chunks.map(() => undefined)
    const contentHash = hashContent(spaceId, metadata, chunks, vectors)
    return { id, metadata, chunks, vectors, missing: chunks.length, contentHash }
  })
}

// Runs before anything is embedded, so an unchanged text document costs no
// embedding calls. Its chunks are kept in case it changes before the commit.
async function findUnchanged(
  reader: HyperDBReader,
  namespace: string,
  jobs: IngestJob[]
): Promise<void> {
  for (const job of jobs) {
    const stored = await reader.get<DocumentRecord>(DOCUMENTS, { namespace, documentId: job.id })
    if (stored?.contentHash === job.contentHash) job.missing = 0
  }
}

async function recheckUnchanged(
  tx: HyperDBTransaction,
  namespace: string,
  documentId: string,
  contentHash: string
): Promise<Committed | 'changed'> {
  const ns = await getNamespace(tx, namespace)
  const stored = await tx.get<DocumentRecord>(DOCUMENTS, { namespace, documentId })
  return stored?.contentHash === contentHash
    ? { document: unchangedResult(stored), revision: ns.revision }
    : 'changed'
}

function unchangedResult(stored: DocumentRecord): IngestedDocument {
  return {
    id: stored.documentId,
    generation: stored.generation,
    chunkCount: stored.chunkCount,
    status: 'unchanged'
  }
}

function toValidDocument(job: IngestJob, spaceId: string): ValidDocument {
  return {
    id: job.id,
    metadata: job.metadata,
    spaceId,
    chunks: job.chunks.map((chunk, ordinal) => ({
      id: chunk.id,
      content: chunk.content,
      metadataJson: chunk.metadataJson,
      embedding: job.vectors[ordinal] as Float32Array,
      spaceId
    }))
  }
}

async function commitDocument(
  tx: HyperDBTransaction,
  indexes: IndexRegistry,
  started: NamespaceRecord,
  document: ValidDocument,
  contentHash: string
): Promise<Committed> {
  const namespace = started.name
  const ns = await getNamespace(tx, namespace)
  // Not the lineage: an import into the empty namespace may have adopted another.
  if (ns.createdAt.getTime() !== started.createdAt.getTime() || ns.revision < started.revision) {
    throw new QvacErrorRAG({
      code: ERR_CODES.NAMESPACE_NOT_FOUND,
      adds: `namespace '${namespace}' was dropped while the ingest ran`
    })
  }
  // The namespace may have been dropped and re-created in another space.
  const spaceId = document.chunks[0]?.spaceId ?? document.spaceId
  if (spaceId !== undefined && spaceId !== ns.spaceId) {
    throw new QvacErrorRAG({
      code: ERR_CODES.EMBEDDING_SPACE_MISMATCH,
      adds: `namespace '${namespace}' is now in space ${ns.spaceId}`
    })
  }
  const previous = await tx.get<DocumentRecord>(DOCUMENTS, { namespace, documentId: document.id })
  // A concurrent call may have written the same content since findUnchanged.
  if (previous?.contentHash === contentHash) {
    return { document: unchangedResult(previous), revision: ns.revision }
  }
  let last = previous?.generation ?? 0
  if (!previous) {
    const key = { namespace, documentId: document.id }
    const tombstone = await tx.get<TombstoneRecord>(TOMBSTONES, key)
    if (tombstone) {
      last = tombstone.generation
      await tx.delete(TOMBSTONES, key)
    }
  }
  const generation = last + 1
  if (generation > MAX_GENERATION) {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: `document '${document.id}' is at generation ${last}, the highest a document can reach`
    })
  }
  const { revision, removedChunks } = await writeGeneration(
    tx,
    indexes,
    ns,
    document,
    contentHash,
    generation,
    previous
  )
  const result = { id: document.id, generation, chunkCount: document.chunks.length }
  return {
    document: previous
      ? { ...result, status: 'replaced', removedChunks }
      : { ...result, status: 'created' },
    revision
  }
}

function notReady(reason: string): QvacErrorRAG {
  return new QvacErrorRAG({ code: ERR_CODES.NOT_READY, adds: reason })
}

// An export names its namespace's lineage, so a namespace from before lineages
// existed gets one first.
async function ensureLineage(instance: HyperDBInstance, namespace: string): Promise<void> {
  await withTransaction(instance, async (tx) => {
    const ns = await getNamespace(tx, namespace)
    if (ns.lineageId) return
    await tx.insert(NAMESPACES, { ...ns, lineageId: newLineageId() })
    await tx.flush()
  })
}
