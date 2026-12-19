import { createHash, randomBytes } from 'node:crypto'
import {
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Corestore from 'corestore'
import {
  createRag,
  type DocumentSummary,
  type EmbeddingSpace,
  type EmbeddingsPort,
  type Rag
} from '@qvac/rag'
import { ContextOverflowError, embedBatch } from '@qvac/sdk'

const NAMESPACE = 'files'
const RECORD_FILE = 'store.json'
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
// Not a valid store id, so a folder being deleted is never listed as a store.
const DELETED_PREFIX = '.deleted-'
const IDLE_CLOSE_MS = 60_000
const LIST_PAGE_SIZE = 1024

/**
 * The SDK's default model cache, read when it is needed because serve sets
 * QVAC_HOME_DIR from the config's homeDirectory after this module loads. The
 * home order is the SDK's: QVAC_HOME_DIR, then SNAP_USER_COMMON (Snap's HOME
 * can be revision-scoped), then the user's home folder.
 */
function defaultCacheDirectory(): string {
  const home = process.env['QVAC_HOME_DIR'] || (process.env['SNAP_USER_COMMON'] ?? os.homedir())
  return path.join(home, '.qvac', 'models')
}

/** Vector stores live next to the SDK's model cache, like the rest of its data. */
export function vectorStoreDirFor(cacheDirectory: string | undefined): string {
  return path.join(
    path.dirname(cacheDirectory ?? defaultCacheDirectory()),
    'serve',
    'vector-stores'
  )
}

export interface EmbeddingModelRef {
  alias: string
  sdkModelId: string
  /** Stable identity of the weights behind the alias: their source and checksum. */
  model: string
  revision: string
  /** Load config the vectors depend on (pooling, normalization, ...), as stable JSON. */
  config: string
  /** Most tokens one input can take, when known. */
  maxInputTokens?: number
}

/** Resolves the embedding model only when an operation needs it. */
export type ModelSource = () => Promise<EmbeddingModelRef>

/** The store was ingested with other weights or settings than the alias now has. */
export class EmbeddingModelChangedError extends Error {
  constructor(
    readonly storeId: string,
    readonly recorded: string,
    readonly requested: string
  ) {
    super(
      `Vector store "${storeId}" was ingested with embedding model ${recorded}, ` +
        `but the alias now resolves to ${requested}.`
    )
    this.name = 'EmbeddingModelChangedError'
  }
}

/** Chunks of this size do not fit the embedding model's input. */
export class ChunkTooLargeError extends Error {
  constructor(
    readonly chunkSize: number,
    readonly alias: string,
    readonly limit: number | null
  ) {
    super(
      `Chunks of up to ${chunkSize} tokens are too long for embedding model "${alias}"` +
        (limit === null ? '.' : `, which takes at most ${limit} tokens per input.`) +
        ' Attach with a smaller chunking_strategy.static.max_chunk_size_tokens.'
    )
    this.name = 'ChunkTooLargeError'
  }
}

/** Another server on the same directory has the store open. */
export class VectorStoreInUseError extends Error {
  constructor(readonly storeId: string) {
    super(`Vector store "${storeId}" is in use by another server.`)
    this.name = 'VectorStoreInUseError'
  }
}

export interface VectorStoreFile {
  fileId: string
  fileName: string
}

/** Chunk size and overlap in tokens. `null` stands for the `@qvac/rag` defaults. */
export interface Chunking {
  chunkSize: number
  chunkOverlap: number
}

export const DEFAULT_CHUNKING: Chunking = { chunkSize: 256, chunkOverlap: 50 }

export interface AttachOptions {
  /** The store's default, recorded when this attach creates the store. */
  storeChunking?: Chunking | null
  /** This file only. Without it the file gets the store's default. */
  chunking?: Chunking | null
}

export interface VectorStoreFileInfo {
  fileId: string
  fileName: string
  /** Milliseconds; 0 for files attached before attach times were recorded. */
  createdAt: number
  usageBytes: number
  chunking: Chunking
  chunkCount: number
}

export interface VectorStoreHit {
  fileId: string
  fileName: string
  content: string
  score: number
}

export type EmbedTexts = (sdkModelId: string, texts: string[]) => Promise<number[][]>

export interface RagBackend {
  /** Ids of the stores that hold files. */
  list: () => Promise<string[]>
  /** Whether the store holds files. Throws when its record cannot be read. */
  exists: (id: string) => Promise<boolean>
  /** Embedding alias the store was ingested with, or null when it holds no files. */
  embeddingAlias: (id: string) => Promise<string | null>
  attach: (
    id: string,
    model: EmbeddingModelRef,
    file: VectorStoreFile & { text: string; usageBytes?: number },
    options?: AttachOptions
  ) => Promise<VectorStoreFileInfo>
  /**
   * The store's files in attach order; empty when the store holds none. The
   * model is resolved only for a record that needs reconciling with RAG.
   */
  listFiles: (id: string, model: ModelSource) => Promise<VectorStoreFileInfo[]>
  /** One file of the store, or null when the store does not have it. */
  getFile: (id: string, model: ModelSource, fileId: string) => Promise<VectorStoreFileInfo | null>
  /** Removes one file's chunks. Returns false when the store does not have it. */
  deleteFile: (id: string, model: EmbeddingModelRef, fileId: string) => Promise<boolean>
  search: (
    id: string,
    model: EmbeddingModelRef,
    query: string,
    k: number
  ) => Promise<VectorStoreHit[]>
  /**
   * Deletes the store and its data. Returns false when it held none, and
   * throws VectorStoreInUseError while another server has it open.
   */
  delete: (id: string) => Promise<boolean>
  close: () => Promise<void>
}

type ModelIdentity = Pick<EmbeddingModelRef, 'model' | 'revision' | 'config'>

interface StoreRecord {
  embeddingAlias: string
  embeddingModel: ModelIdentity
  /** Folder inside the store that holds its Corestore and index. */
  dataDir: string
  files: Record<string, string>
  /** Default for files attached without their own; absent means the rag defaults. */
  chunking?: Chunking | null
  /** Absent for files attached before these were recorded. */
  fileDetails?: Record<string, FileDetails>
}

interface FileDetails {
  createdAt: number
  usageBytes: number
  chunking: Chunking | null
  /** Attach order within the store; every attach takes a new one. */
  seq?: number
  /** Set once the ingest lands; cleared while the file is being deleted. */
  chunkCount?: number
}

type IngestFile = VectorStoreFile & { text: string; usageBytes?: number }

interface OpenRag {
  dataDir: string
  chunkingKey: string
  rag: Rag
  corestore: Corestore
  port: EmbeddingsPort & { sdkModelId: string }
}

async function embedTextsWithSdk(sdkModelId: string, texts: string[]): Promise<number[][]> {
  const { embedding } = await embedBatch({ modelId: sdkModelId, inputs: texts })
  return embedding
}

function isLockError(err: unknown): boolean {
  return err instanceof Error && /could not be locked/i.test(err.message)
}

const INPUT_TOO_LONG = /exceeds (?:effective context size|batch size) \((\d+)\)/

// The embedding engine refuses an input over its context or batch size. The
// limit it names is the one to report; null when the error does not say.
function inputTooLong(err: unknown): { limit: number | null } | null {
  let current: unknown = err
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const match = INPUT_TOO_LONG.exec(current.message)
    if (match) return { limit: Number(match[1]) }
    if (current instanceof ContextOverflowError) return { limit: null }
    current = current.cause
  }
  return null
}

function chunkSizeOf(chunking: Chunking | null): number {
  return (chunking ?? DEFAULT_CHUNKING).chunkSize
}

// A chunk of N word tokens is at least N model tokens plus the special ones.
function assertChunkFits(chunking: Chunking | null, model: EmbeddingModelRef): void {
  const size = chunkSizeOf(chunking)
  if (model.maxInputTokens !== undefined && size >= model.maxInputTokens) {
    throw new ChunkTooLargeError(size, model.alias, model.maxInputTokens)
  }
}

function flatten(rows: number[][]): Float32Array {
  const dim = rows[0]?.length ?? 0
  const out = new Float32Array(rows.length * dim)
  rows.forEach((row, i) => out.set(row, i * dim))
  return out
}

function chunkingKey(chunking: Chunking | null): string {
  return chunking ? `${chunking.chunkSize}:${chunking.chunkOverlap}` : 'default'
}

function withoutFile(record: StoreRecord, fileId: string): StoreRecord {
  const files = { ...record.files }
  delete files[fileId]
  const next: StoreRecord = { ...record, files }
  if (record.fileDetails) {
    const details = { ...record.fileDetails }
    delete details[fileId]
    next.fileDetails = details
  }
  return next
}

function withoutChunkCount(record: StoreRecord, fileId: string): StoreRecord {
  const details = record.fileDetails?.[fileId]
  if (!details) return record
  const pending = { ...details }
  delete pending.chunkCount
  return { ...record, fileDetails: { ...record.fileDetails, [fileId]: pending } }
}

// Null for a file whose ingest has not landed or whose delete is under way.
function fileInfo(record: StoreRecord, fileId: string): VectorStoreFileInfo | null {
  const details = record.fileDetails?.[fileId]
  const fileName = record.files[fileId]
  if (fileName === undefined || details?.chunkCount === undefined) return null
  return {
    fileId,
    fileName,
    createdAt: details.createdAt,
    usageBytes: details.usageBytes,
    chunking: details.chunking ?? DEFAULT_CHUNKING,
    chunkCount: details.chunkCount
  }
}

function filesInOrder(record: StoreRecord): VectorStoreFileInfo[] {
  return Object.keys(record.files)
    .map((fileId) => ({ fileId, seq: record.fileDetails?.[fileId]?.seq ?? 0 }))
    .sort((a, b) => a.seq - b.seq)
    .map(({ fileId }) => fileInfo(record, fileId))
    .filter((info): info is VectorStoreFileInfo => info !== null)
}

function nextSeq(record: StoreRecord): number {
  const seqs = Object.values(record.fileDetails ?? {}).map((d) => d.seq ?? 0)
  return Math.max(0, ...seqs) + 1
}

function hasLegacyFiles(record: StoreRecord): boolean {
  return Object.keys(record.files).some((id) => record.fileDetails?.[id]?.seq === undefined)
}

// Legacy files, and attaches or deletes that stopped before the record caught up.
function needsReconcile(record: StoreRecord): boolean {
  return Object.keys(record.files).some((id) => {
    const details = record.fileDetails?.[id]
    return details?.seq === undefined || details.chunkCount === undefined
  })
}

// Takes attach order and chunk counts from RAG and keeps them in the record.
// Files without an order go first, in RAG's ingest order, then the ones
// attached since in their own order. Files RAG does not have are dropped.
function reconciled(record: StoreRecord, docs: DocumentSummary[]): StoreRecord {
  const files: Record<string, string> = {}
  const fileDetails: Record<string, FileDetails> = {}
  const ordered = [...docs].sort((a, b) => {
    const sa = record.fileDetails?.[a.documentId]?.seq
    const sb = record.fileDetails?.[b.documentId]?.seq
    if (sa === undefined && sb === undefined) return a.revision - b.revision
    if (sa === undefined) return -1
    if (sb === undefined) return 1
    return sa - sb
  })
  let seq = 0
  for (const doc of ordered) {
    const filename = doc.metadata?.['filename']
    files[doc.documentId] =
      typeof filename === 'string' ? filename : (record.files[doc.documentId] ?? doc.documentId)
    fileDetails[doc.documentId] = {
      createdAt: 0,
      usageBytes: 0,
      chunking: null,
      ...record.fileDetails?.[doc.documentId],
      seq: ++seq,
      chunkCount: doc.chunkCount
    }
  }
  return { ...record, files, fileDetails }
}

function identityOf(model: ModelIdentity): ModelIdentity {
  return { model: model.model, revision: model.revision, config: model.config }
}

function sameIdentity(a: ModelIdentity, b: ModelIdentity): boolean {
  return a.model === b.model && a.revision === b.revision && a.config === b.config
}

function describeModel(model: ModelIdentity): string {
  const name = model.revision ? `${model.model}@${model.revision}` : model.model
  return `"${name}" with config ${model.config}`
}

// The space a RAG instance is bound to. The revision carries the config, so
// two configs of the same weights never share an index.
function spaceRevision(model: ModelIdentity): string {
  const config = createHash('sha256').update(model.config).digest('hex').slice(0, 16)
  return model.revision ? `${model.revision}+${config}` : config
}

// Each store has its own folder: its record and a data folder with its
// Corestore and index. Stores never contend for one Corestore lock.
export function createRagBackend(
  options: { dir?: string; embedTexts?: EmbedTexts; idleMs?: number } = {}
): RagBackend {
  const baseDir = options.dir ?? vectorStoreDirFor(undefined)
  const embedTexts = options.embedTexts ?? embedTextsWithSdk
  const idleMs = options.idleMs ?? IDLE_CLOSE_MS
  const storesDir = path.join(baseDir, 'stores')
  const open = new Map<string, OpenRag>()
  const queues = new Map<string, Promise<unknown>>()
  const idleTimers = new Map<string, NodeJS.Timeout>()

  function cancelIdleClose(id: string): void {
    clearTimeout(idleTimers.get(id))
    idleTimers.delete(id)
  }

  // An open store holds its Corestore lock, which keeps other servers on the
  // same directory out of it, so a store nothing is using gets closed.
  function scheduleIdleClose(id: string): void {
    cancelIdleClose(id)
    if (!open.has(id)) return
    const timer = setTimeout(() => {
      idleTimers.delete(id)
      void serialize(id, () => closeOpen(id)).catch(() => {})
    }, idleMs)
    timer.unref()
    idleTimers.set(id, timer)
  }

  // One operation per store at a time; other stores and the record reads
  // (list, embeddingAlias) are not held up.
  function serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    cancelIdleClose(id)
    const previous = queues.get(id) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.catch(() => {})
    queues.set(id, tail)
    void tail.then(() => {
      if (queues.get(id) !== tail) return
      queues.delete(id)
      scheduleIdleClose(id)
    })
    return run
  }

  function storeDir(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error(`Invalid vector store id "${id}".`)
    return path.join(storesDir, id)
  }

  function recordPath(id: string): string {
    return path.join(storeDir(id), RECORD_FILE)
  }

  async function readStore(id: string): Promise<StoreRecord | null> {
    try {
      return JSON.parse(await readFile(recordPath(id), 'utf8')) as StoreRecord
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }

  async function writeStore(id: string, record: StoreRecord): Promise<void> {
    await mkdir(storeDir(id), { recursive: true })
    const tmp = `${recordPath(id)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, JSON.stringify(record, null, 2))
    await rename(tmp, recordPath(id))
  }

  // Fails with EEXIST when another server published the store first.
  async function publishStore(id: string, record: StoreRecord): Promise<void> {
    const tmp = `${recordPath(id)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, JSON.stringify(record, null, 2))
    try {
      await link(tmp, recordPath(id))
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }

  function dataPath(id: string, record: Pick<StoreRecord, 'dataDir'>): string {
    return path.join(storeDir(id), record.dataDir)
  }

  function assertModel(id: string, record: StoreRecord, model: EmbeddingModelRef): void {
    if (sameIdentity(record.embeddingModel, model)) return
    throw new EmbeddingModelChangedError(
      id,
      describeModel(record.embeddingModel),
      describeModel(identityOf(model))
    )
  }

  async function closeOpen(id: string): Promise<void> {
    const current = open.get(id)
    if (!current) return
    open.delete(id)
    await current.rag.close()
    await current.corestore.close()
  }

  // Returns null when the store was deleted or recreated before this server
  // took its lock. `published: false` is for a store this server is creating.
  // Chunking is fixed per RAG instance, so asking for other chunking reopens
  // the store; without `chunking` any open instance will do.
  async function openRag(
    id: string,
    record: StoreRecord,
    model: EmbeddingModelRef,
    { published = true, chunking }: { published?: boolean; chunking?: Chunking | null } = {}
  ): Promise<OpenRag | null> {
    const current = open.get(id)
    const wanted = chunking === undefined ? undefined : chunkingKey(chunking)
    if (
      current &&
      current.dataDir === record.dataDir &&
      (wanted === undefined || current.chunkingKey === wanted)
    ) {
      current.port.sdkModelId = model.sdkModelId
      return current
    }
    // Other chunking, or another server deleted and recreated the store since
    // this one opened it.
    await closeOpen(id)
    const useChunking = chunking === undefined ? (record.chunking ?? null) : chunking

    const probe = await embedTexts(model.sdkModelId, ['dimension probe'])
    const space: EmbeddingSpace = {
      model: record.embeddingModel.model,
      revision: spaceRevision(record.embeddingModel),
      dimensions: probe[0]?.length ?? 0,
      metric: 'cosine',
      normalized: false,
      documentEncoding: '',
      queryEncoding: '',
      preprocessing: 'none'
    }
    const ref = { sdkModelId: model.sdkModelId }
    const port: OpenRag['port'] = {
      space,
      get sdkModelId() {
        return ref.sdkModelId
      },
      set sdkModelId(value: string) {
        ref.sdkModelId = value
      },
      async embedDocuments(texts) {
        return flatten(await embedTexts(ref.sdkModelId, texts))
      },
      async embedQuery(text) {
        return flatten(await embedTexts(ref.sdkModelId, [text]))
      }
    }

    const dir = dataPath(id, record)
    const corestore = new Corestore(path.join(dir, 'corestore'))
    const rag = createRag({
      corestore,
      embeddings: port,
      ...(useChunking ? { chunking: useChunking } : {}),
      index: { dir: path.join(dir, 'index') }
    })
    try {
      await rag.ready()
      if (published) {
        const latest = await readStore(id)
        if (!latest || latest.dataDir !== record.dataDir) {
          await rag.close()
          await corestore.close()
          // Opening recreated the deleted folder; nothing else uses it.
          await rm(dir, { recursive: true, force: true })
          await rmdir(storeDir(id)).catch(() => {})
          return null
        }
      }
      await rag.createNamespace({ name: NAMESPACE, space })
    } catch (err) {
      await rag.close().catch(() => {})
      await corestore.close().catch(() => {})
      if (isLockError(err)) throw new VectorStoreInUseError(id)
      throw err
    }
    const opened = {
      dataDir: record.dataDir,
      chunkingKey: chunkingKey(useChunking),
      rag,
      corestore,
      port
    }
    open.set(id, opened)
    return opened
  }

  // A Corestore has one opener at a time, so holding it keeps other servers
  // out of the store. Returns null when the store was deleted or recreated
  // before the lock was taken. Any other open failure leaves a broken store
  // deletable, so it does not stop the delete.
  async function lockStore(id: string, seen: StoreRecord) {
    const corestore = new Corestore(path.join(dataPath(id, seen), 'corestore'))
    try {
      await corestore.ready()
    } catch (err) {
      await corestore.close().catch(() => {})
      if (isLockError(err)) throw new VectorStoreInUseError(id)
    }
    const record = await readStore(id).catch(async (err: unknown) => {
      await corestore.close().catch(() => {})
      throw err
    })
    if (!record || record.dataDir !== seen.dataDir) {
      await corestore.close().catch(() => {})
      return null
    }
    return corestore
  }

  // Under the lock, moves the record out first: a server that opens the data
  // afterwards finds no record and leaves it. The data is removed only once
  // the lock is released, since Windows cannot rename a folder with open files.
  async function removeStore(id: string): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const record = await readStore(id)
      if (!record) return false
      await closeOpen(id)
      const lock = await lockStore(id, record)
      if (!lock) continue
      const tag = `${DELETED_PREFIX}${id}-${randomBytes(4).toString('hex')}`
      try {
        await rename(recordPath(id), path.join(storesDir, `${tag}.json`))
      } finally {
        await lock.close().catch(() => {})
      }
      const deleted = path.join(storesDir, tag)
      await rename(dataPath(id, record), deleted)
      // Fails harmlessly when another server already created the id again.
      await rmdir(storeDir(id)).catch(() => {})
      await rm(`${deleted}.json`, { force: true })
      await rm(deleted, { recursive: true, force: true })
      return true
    }
    throw new VectorStoreInUseError(id)
  }

  function effectiveChunking(
    record: Pick<StoreRecord, 'chunking'>,
    options: AttachOptions
  ): Chunking | null {
    return options.chunking !== undefined ? options.chunking : (record.chunking ?? null)
  }

  function withFile(record: StoreRecord, file: IngestFile, options: AttachOptions): StoreRecord {
    const details: FileDetails = {
      createdAt: Date.now(),
      usageBytes: file.usageBytes ?? Buffer.byteLength(file.text),
      chunking: effectiveChunking(record, options),
      seq: nextSeq(record)
    }
    return {
      ...record,
      files: { ...record.files, [file.fileId]: file.fileName },
      fileDetails: { ...record.fileDetails, [file.fileId]: details }
    }
  }

  async function ingest(
    rag: Rag,
    record: StoreRecord,
    file: IngestFile,
    model: EmbeddingModelRef
  ): Promise<VectorStoreFileInfo> {
    const details = record.fileDetails?.[file.fileId]
    let result: Awaited<ReturnType<Rag['ingest']>>
    try {
      result = await rag.ingest({
        namespace: NAMESPACE,
        documents: [{ id: file.fileId, text: file.text, metadata: { filename: file.fileName } }]
      })
    } catch (err) {
      const tooLong = inputTooLong(err)
      if (!tooLong) throw err
      const limit = tooLong.limit ?? model.maxInputTokens ?? null
      throw new ChunkTooLargeError(chunkSizeOf(details?.chunking ?? null), model.alias, limit)
    }
    return {
      fileId: file.fileId,
      fileName: file.fileName,
      createdAt: details?.createdAt ?? Date.now(),
      usageBytes: details?.usageBytes ?? 0,
      chunking: details?.chunking ?? DEFAULT_CHUNKING,
      chunkCount: result.documents[0]?.chunkCount ?? 0
    }
  }

  function withChunkCount(record: StoreRecord, info: VectorStoreFileInfo): StoreRecord {
    const details = record.fileDetails?.[info.fileId]
    if (!details) return record
    return {
      ...record,
      fileDetails: {
        ...record.fileDetails,
        [info.fileId]: { ...details, chunkCount: info.chunkCount }
      }
    }
  }

  // Opens a fresh data folder, which takes its Corestore lock, before the
  // record is published. Until then no other server can find the folder, so a
  // failure only removes what this attempt created. Returns null when another
  // server published the store first.
  async function createStore(
    id: string,
    model: EmbeddingModelRef,
    file: IngestFile,
    options: AttachOptions
  ) {
    const empty: StoreRecord = {
      embeddingAlias: model.alias,
      embeddingModel: identityOf(model),
      dataDir: `data-${randomBytes(6).toString('hex')}`,
      files: {},
      chunking: options.storeChunking ?? null
    }
    const record = withFile(empty, file, options)
    const dir = dataPath(id, record)
    await mkdir(dir, { recursive: true })
    let rag: Rag
    try {
      const opened = await openRag(id, record, model, {
        published: false,
        chunking: effectiveChunking(record, options)
      })
      if (!opened) throw new Error('unreachable: an unpublished store is never stale')
      rag = opened.rag
      await publishStore(id, record)
    } catch (err) {
      await closeOpen(id).catch(() => {})
      await rm(dir, { recursive: true, force: true })
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null
      throw err
    }
    let info: VectorStoreFileInfo
    try {
      info = await ingest(rag, record, file, model)
    } catch (err) {
      // This server still holds the lock, so nothing else was added.
      await closeOpen(id).catch(() => {})
      await unlink(recordPath(id)).catch(() => {})
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      throw err
    }
    await writeStore(id, withChunkCount(record, info))
    return info
  }

  // Takes the store's lock before changing its record. Returns null when the
  // store was deleted or recreated meanwhile.
  async function attachToStore(
    id: string,
    seen: StoreRecord,
    model: EmbeddingModelRef,
    file: IngestFile,
    options: AttachOptions
  ) {
    const opened = await openRag(id, seen, model, { chunking: effectiveChunking(seen, options) })
    if (!opened) return null
    const { rag } = opened
    const record = await readStore(id)
    if (!record || record.dataDir !== seen.dataDir) {
      await closeOpen(id)
      return null
    }
    assertModel(id, record, model)
    // Record the file before ingesting it, so a half-landed ingest is still
    // covered by the store's delete. A failed ingest keeps RAG's previous
    // document, so the previous record goes back with it.
    const updated = withFile(record, file, options)
    await writeStore(id, updated)
    let info: VectorStoreFileInfo
    try {
      info = await ingest(rag, updated, file, model)
    } catch (err) {
      await writeStore(id, record).catch(() => {})
      throw err
    }
    await writeStore(id, withChunkCount(updated, info))
    return info
  }

  // The record the file routes read. Only a record that needs reconciling
  // with RAG needs the model, to open RAG once.
  async function fileRecord(id: string, source: ModelSource): Promise<StoreRecord | null> {
    const record = await readStore(id)
    if (!record || !needsReconcile(record)) return record
    const model = await source()
    assertModel(id, record, model)
    let opened: OpenRag | null
    try {
      opened = await openRag(id, record, model)
    } catch (err) {
      // Another server is attaching; its unfinished file stays hidden until it lands.
      if (err instanceof VectorStoreInUseError && !hasLegacyFiles(record)) return record
      throw err
    }
    if (!opened) return null
    const docs: DocumentSummary[] = []
    let after: string | undefined
    for (;;) {
      const page = await opened.rag.listDocuments({
        namespace: NAMESPACE,
        limit: LIST_PAGE_SIZE,
        ...(after !== undefined ? { after } : {})
      })
      docs.push(...page.documents)
      if (page.next === null) break
      after = page.next
    }
    const latest = await readStore(id)
    if (!latest || latest.dataDir !== record.dataDir) return null
    const next = reconciled(latest, docs)
    await writeStore(id, next)
    return next
  }

  return {
    async list() {
      let names: string[]
      try {
        names = await readdir(storesDir)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw err
      }
      // Finish the deletes whose folder could not be removed at the time.
      await Promise.all(
        names
          .filter((name) => name.startsWith(DELETED_PREFIX))
          .map((name) => rm(path.join(storesDir, name), { recursive: true, force: true }))
      ).catch(() => {})
      const ids = await Promise.all(
        names.map(async (name) => (SAFE_ID.test(name) && (await readStore(name)) ? name : null))
      )
      return ids.filter((id): id is string => id !== null)
    },

    exists: async (id) => (await readStore(id)) !== null,

    embeddingAlias: async (id) => (await readStore(id))?.embeddingAlias ?? null,

    attach: (id, model, file, options = {}) =>
      serialize(id, async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const existing = await readStore(id)
          if (existing) assertModel(id, existing, model)
          assertChunkFits(
            existing
              ? effectiveChunking(existing, options)
              : effectiveChunking({ chunking: options.storeChunking ?? null }, options),
            model
          )
          const result = existing
            ? await attachToStore(id, existing, model, file, options)
            : await createStore(id, model, file, options)
          if (result) return result
        }
        throw new VectorStoreInUseError(id)
      }),

    search: (id, model, query, k) =>
      serialize(id, async () => {
        const record = await readStore(id)
        if (!record) return []
        assertModel(id, record, model)
        const opened = await openRag(id, record, model)
        if (!opened) return []
        const hits = await opened.rag.search({ scope: { namespace: NAMESPACE }, query, k })
        return hits.map((hit) => {
          const filename = hit.documentMetadata?.['filename']
          return {
            fileId: hit.documentId,
            fileName:
              typeof filename === 'string'
                ? filename
                : (record.files[hit.documentId] ?? hit.documentId),
            content: hit.content,
            score: hit.score
          }
        })
      }),

    listFiles: (id, model) =>
      serialize(id, async () => {
        const record = await fileRecord(id, model)
        return record ? filesInOrder(record) : []
      }),

    getFile: (id, model, fileId) =>
      serialize(id, async () => {
        const record = await fileRecord(id, model)
        return record && Object.hasOwn(record.files, fileId) ? fileInfo(record, fileId) : null
      }),

    deleteFile: (id, model, fileId) =>
      serialize(id, async () => {
        const record = await readStore(id)
        if (!record) return false
        assertModel(id, record, model)
        const opened = await openRag(id, record, model)
        if (!opened) return false
        // Hidden and due for reconciling until the delete is recorded, so one
        // cut short after RAG drops the file does not leave it listed.
        const current = await readStore(id)
        const pending =
          current !== null &&
          current.dataDir === record.dataDir &&
          Object.hasOwn(current.files, fileId)
        if (pending) await writeStore(id, withoutChunkCount(current, fileId))
        let deleted: string[]
        try {
          ;({ deleted } = await opened.rag.deleteDocuments({
            namespace: NAMESPACE,
            documentIds: [fileId]
          }))
        } catch (err) {
          if (pending) await writeStore(id, current).catch(() => {})
          throw err
        }
        // A file whose ingest failed half way is in the record only.
        const latest = await readStore(id)
        const recorded =
          latest !== null &&
          latest.dataDir === record.dataDir &&
          Object.hasOwn(latest.files, fileId)
        if (recorded) await writeStore(id, withoutFile(latest, fileId))
        return deleted.length > 0 || recorded
      }),

    // The store is gone once its record moves, even if removing its data
    // fails; the next listing retries the removal.
    delete: (id) => serialize(id, () => removeStore(id)),

    async close() {
      await Promise.all([...open.keys()].map((id) => serialize(id, () => closeOpen(id))))
      for (const id of [...idleTimers.keys()]) cancelIdleClose(id)
    }
  }
}
