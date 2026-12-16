import { QvacErrorRAG, ERR_CODES } from '../errors.js'
import {
  DEFAULT_VECTOR_ENCODING,
  decodeNativeId,
  decodeVectorInto,
  encodingOf,
  unpackNativeIds
} from '../db/encoding.js'
import {
  CHUNKS,
  MUTATIONS,
  NAMESPACES,
  NATIVE_IDS,
  SPACES,
  type ChunkRecord,
  type MutationRecord,
  type NamespaceRecord,
  type NativeIdRecord,
  type SpaceRecord
} from '../db/records.js'
import { checkStoredVector, throwIfAborted } from '../search.js'
import { withTransaction } from '../db/transactions.js'
import {
  BIT_WIDTHS,
  PADDING_ID,
  type NativeIndex,
  type NativeIndexLoad,
  type NativeIndexModule,
  type NativeSearchResult
} from './native.js'
import {
  createSnapshotStore,
  type FileSystem,
  type SnapshotIdentity,
  type SnapshotStore
} from './snapshots.js'
import type { HyperDBInstance, HyperDBReader, HyperDBTransaction } from '../db/db-types.js'
import type { IndexStatus, IndexStorage, SnapshotErrorEvent, VectorEncoding } from '../types.js'

// Rows decoded per native add while rebuilding; memory stays bounded by this.
export const REBUILD_BATCH_SIZE = 1024
export const DEFAULT_SNAPSHOT_EVERY = 256
export const DEFAULT_INDEX_STORAGE: IndexStorage = 'q8'
// TurboVec's remove() only tombstones a row; compact once removed rows reach
// this share of the live ones, so replacing documents doesn't grow memory.
export const COMPACT_SHARE = 0.25
// Without `searchFiltered`, a scoped search fetches unfiltered rows; once a
// fetch would pass this share of the index, the exact scan of the scope
// answers instead.
export const OVERFETCH_SHARE = 1 / 8

export interface IndexConfig {
  // Where snapshots go. Without it the index lives in memory and is rebuilt
  // from HyperDB on every open.
  dir?: string
  // Committed mutations between snapshots.
  snapshotEvery: number
  // Replaces TurboVec.
  provider?: NativeIndexModule
  // Replaces the runtime file system.
  fs?: FileSystem
}

// What `ready()` loaded, before a host can seal module loading.
export interface IndexRuntime {
  native: NativeIndexLoad
  // Null without the index module, or when the file system failed to load.
  files: FileSystem | null
  filesError?: unknown
}

// A namespace index caught up to at least the revision a search reads.
export interface OpenIndex {
  normalize: boolean
  storage: IndexStorage
  // -1 once the index is replaced or dropped.
  revision(): number
  // Upper bound on rows; TurboVec's `length` lags pending calls.
  rows(): number
  // 'stale' if the index moved past `revision` or was replaced meanwhile.
  search(
    revision: number,
    query: Float32Array,
    k: number,
    allowlist: BigUint64Array | null,
    signal?: AbortSignal
  ): Promise<NativeSearchResult | 'stale' | 'unavailable'>
}

interface Entry {
  namespace: string
  dir: string | undefined
  // The provider whose index this is; a directory's release forgets only its own.
  provider: NativeIndexModule | null
  store: SnapshotStore | null
  snapshotEvery: number
  native: NativeIndex | null
  identity: SnapshotIdentity | null
  normalize: boolean
  // How the namespace stores its vectors.
  encoding: VectorEncoding
  revision: number
  rows: number
  // False once a mutation failed and left the index half-applied.
  settled: Promise<boolean>
  persistedRevision: number
  // Rows removed since the index was built, loaded or last compacted.
  tombstones: number
  // Set while the index is loading, replaying or rebuilding; commits skip the
  // entry then and the next search replays them from `mutations`.
  syncing: Promise<void> | null
  // Set when the index could not be built or searched. The index is derived,
  // so searches scan instead of failing, until the RAG is reopened.
  failure: { reason: 'rebuild-failed' | 'search-failed'; error: unknown } | null
  // The last snapshot read or write failure; the index stays in memory.
  snapshotError: { error: unknown } | null
  // The `onSnapshotError` callbacks of the RAGs that claimed the directory.
  listeners: Set<SnapshotErrorListener> | null
  // The listeners already told about the current `snapshotError`.
  heard: Set<SnapshotErrorListener>
  // Set once a snapshot was loaded or written.
  snapshotSaved: boolean
  // The last snapshot write; writes share a sidecar temp file, so they chain.
  persisting: Promise<void>
  needsPrepare: boolean
}

export type SnapshotErrorListener = (event: SnapshotErrorEvent) => void

export interface IndexRegistry {
  open(namespace: string, config: IndexConfig, runtime: IndexRuntime): Promise<OpenIndex | null>
  // Reports the namespace's index without opening it.
  status(namespace: string, config: IndexConfig, runtime: IndexRuntime): IndexStatus
  // Called inside a namespace's committing transaction, before its flush:
  // deletes the mutations a written snapshot no longer needs.
  prune(tx: HyperDBTransaction, namespace: string): Promise<void>
  // Called after the commit's flush. `vectors` is only built when an open
  // index takes the commit.
  apply(
    namespace: string,
    revision: number,
    added: bigint[],
    vectors: () => Float32Array,
    removed: bigint[]
  ): Promise<void>
  // Forgets a dropped namespace's index and deletes its snapshot. A snapshot
  // left behind never loads: a re-created namespace has another identity.
  drop(namespace: string, createdAt: number): Promise<void>
  // Reserves the snapshot directory for this provider and file system until
  // the returned release runs; another pair on the same core is refused. The
  // last release snapshots and forgets the directory's indexes. `listener`
  // hears the directory's snapshot failures until its release resolves.
  claim(
    config: IndexConfig,
    runtime: IndexRuntime,
    listener?: SnapshotErrorListener
  ): () => Promise<void>
  close(): Promise<void>
}

// One registry per shared HyperDB, so every RAG on a core sees one index per
// namespace and snapshot directory.
export function createIndexRegistry(db: HyperDBInstance, coreKey: string): IndexRegistry {
  const entries = new Map<string, Entry>()
  // Per namespace, the newest snapshot revision; mutations up to it can go. A
  // flush ends a HyperDB transaction, so pruning rides on the next one instead
  // of the commit that triggered the snapshot.
  const prunable = new Map<string, number>()
  // A dropped entry's late write must not prune a re-created namespace.
  const dropped = new WeakSet<Entry>()
  // Snapshot writes and removals of one namespace run in order, so a removal
  // never reads one sidecar and deletes another written in between.
  const disk = new Map<string, Promise<unknown>>()
  const retiring = new Set<Promise<void>>()
  // Prunes a search started and did not wait for.
  const pruning = new Set<Promise<void>>()
  let closed = false

  function onDisk<T>(namespace: string, run: () => Promise<T>): Promise<T> {
    const next = (disk.get(namespace) ?? Promise.resolve()).then(run)
    const settled = next.catch(() => {})
    disk.set(namespace, settled)
    void settled.then(() => {
      if (disk.get(namespace) === settled) disk.delete(namespace)
    })
    return next
  }

  // Snapshot directories in use, so two providers or file systems never write
  // the same files.
  const claims = new Map<
    string,
    {
      provider: NativeIndexModule
      files: FileSystem | null
      refs: number
      listeners: Set<SnapshotErrorListener>
    }
  >()
  // Every snapshot directory claimed on this core, with the fs it was last
  // claimed with, so a drop still finds snapshots after their RAG closed.
  const snapshotDirs = new Map<string, FileSystem>()

  function claim(
    config: IndexConfig,
    runtime: IndexRuntime,
    listener?: SnapshotErrorListener
  ): () => Promise<void> {
    const { dir } = config
    const provider = runtime.native.module
    if (dir === undefined || !provider?.load) return () => Promise.resolve()
    let held = claims.get(dir)
    if (held && (held.provider !== provider || held.files !== runtime.files)) {
      throw new QvacErrorRAG({
        code: ERR_CODES.INVALID_INPUT,
        adds: `index directory '${dir}' is used by another RAG on this core with a different provider or fs`
      })
    }
    if (!held) {
      held = { provider, files: runtime.files, refs: 0, listeners: new Set() }
      claims.set(dir, held)
    }
    if (runtime.files) snapshotDirs.set(dir, runtime.files)
    const claimed = held
    claimed.refs++
    // A Set keeps one entry per function; wrap so two RAGs passing the same
    // callback each keep theirs until their own release.
    const own: SnapshotErrorListener | null = listener ? (event) => listener(event) : null
    if (own) {
      claimed.listeners.add(own)
      // A RAG joining indexes that are already failing hears it now.
      for (const entry of entries.values()) {
        if (entry.listeners === claimed.listeners) tellListeners(entry)
      }
    }
    function unlisten(list: Iterable<Entry>): void {
      if (!own) return
      claimed.listeners.delete(own)
      for (const entry of list) {
        if (entry.listeners === claimed.listeners) entry.heard.delete(own)
      }
    }
    let released = false
    return async () => {
      if (released) return
      released = true
      if (--claimed.refs > 0 || claims.get(dir) !== claimed) {
        unlisten(entries.values())
        return
      }
      claims.delete(dir)
      // Entries leave the map before any await, so the next claim of the
      // directory, with any fs, starts from fresh ones.
      const detached: Entry[] = []
      for (const [key, entry] of entries) {
        if (entry.dir !== dir || entry.provider !== claimed.provider) continue
        entries.delete(key)
        detached.push(entry)
      }
      try {
        await retireEntries(detached)
      } finally {
        unlisten(detached)
      }
    }
  }

  // RAGs on one core share an index only with the same provider and directory.
  const providerIds = new WeakMap<NativeIndexModule, number>()
  let nextProviderId = 1
  function keyOf(namespace: string, config: IndexConfig, runtime: IndexRuntime): string {
    const module = runtime.native.module
    let id = 0
    if (module) {
      id = providerIds.get(module) ?? nextProviderId++
      providerIds.set(module, id)
    }
    return `${id}\0${config.dir ?? ''}\0${namespace}`
  }

  function entryFor(namespace: string, config: IndexConfig, runtime: IndexRuntime): Entry {
    const key = keyOf(namespace, config, runtime)
    let entry = entries.get(key)
    if (!entry) {
      const { files } = runtime
      // A provider that can't load a snapshot keeps its index in memory.
      const snapshots = config.dir !== undefined && runtime.native.module?.load !== undefined
      entry = {
        namespace,
        dir: config.dir,
        provider: runtime.native.module,
        store:
          snapshots && files ? createSnapshotStore(config.dir as string, coreKey, files) : null,
        snapshotEvery: config.snapshotEvery,
        native: null,
        identity: null,
        normalize: false,
        encoding: DEFAULT_VECTOR_ENCODING,
        revision: 0,
        rows: 0,
        settled: SETTLED,
        persistedRevision: 0,
        tombstones: 0,
        syncing: null,
        failure: null,
        snapshotError: null,
        listeners: config.dir === undefined ? null : (claims.get(config.dir)?.listeners ?? null),
        heard: new Set(),
        snapshotSaved: false,
        persisting: Promise.resolve(),
        needsPrepare: true
      }
      entries.set(key, entry)
      if (snapshots && !files) snapshotFailed(entry, runtime.filesError)
    }
    return entry
  }

  // Each listener hears a run of failures once; a write that succeeds re-arms it.
  function snapshotFailed(entry: Entry, error: unknown): void {
    entry.snapshotError = { error }
    tellListeners(entry)
  }

  function tellListeners(entry: Entry): void {
    if (!entry.snapshotError || !entry.listeners) return
    const { error } = entry.snapshotError
    for (const listener of entry.listeners) {
      if (entry.heard.has(listener)) continue
      entry.heard.add(listener)
      try {
        listener({ namespace: entry.namespace, error })
      } catch {}
    }
  }

  async function open(
    namespace: string,
    config: IndexConfig,
    runtime: IndexRuntime
  ): Promise<OpenIndex | null> {
    const module = runtime.native.module
    if (!module || closed) return null
    const entry = entryFor(namespace, config, runtime)
    // Another call's sync may finish below the revision this one needs.
    for (;;) {
      while (entry.syncing) await entry.syncing.catch(() => {})
      if (entry.failure) return null
      const reader = db.snapshot()
      let target: number
      try {
        target = (await getNamespace(reader, namespace)).revision
      } finally {
        await reader.close()
      }
      if (entry.native && entry.revision >= target) break
      // Another call may have started a sync while this one awaited.
      if (entry.syncing) continue
      const syncing = sync(entry, module)
      entry.syncing = syncing
      try {
        await syncing
      } catch (error) {
        entry.failure = { reason: 'rebuild-failed', error }
        return null
      } finally {
        entry.syncing = null
      }
    }
    const native = entry.native as NativeIndex
    if (entry.needsPrepare) {
      entry.needsPrepare = false
      void native.prepare?.().catch(() => {})
    }
    return {
      normalize: entry.normalize,
      storage: entry.identity?.storage ?? DEFAULT_INDEX_STORAGE,
      revision: () => (entry.native === native ? entry.revision : -1),
      rows: () => (entry.native === native ? entry.rows : 0),
      search: (revision, query, k, allowlist, signal) =>
        searchAt(entry, native, revision, query, k, allowlist, signal)
    }
  }

  async function searchAt(
    entry: Entry,
    native: NativeIndex,
    revision: number,
    query: Float32Array,
    k: number,
    allowlist: BigUint64Array | null,
    signal?: AbortSignal
  ): Promise<NativeSearchResult | 'stale' | 'unavailable'> {
    // Check and call in one synchronous step, so no mutation slips between.
    if (entry.native !== native || entry.revision !== revision) return 'stale'
    const settled = entry.settled
    const options = signal ? { signal } : undefined
    let result: NativeSearchResult | 'stale' | 'unavailable'
    try {
      if (!allowlist) result = await native.search(query, k, options)
      else if (native.searchFiltered) {
        result = await native.searchFiltered(query, k, allowlist, options)
      } else {
        result = await searchAllowed(entry, native, revision, query, k, allowlist, options)
      }
    } catch (error) {
      throwIfAborted(signal)
      // Disposed by a rebuild or close while the call waited.
      if (entry.native !== native) return 'stale'
      entry.failure = { reason: 'search-failed', error }
      discard(entry)
      return 'unavailable'
    }
    if (result === 'unavailable') return result
    if (result === 'stale' || !(await settled)) return 'stale'
    return result
  }

  // For a provider without `searchFiltered`: over-fetches by the share of rows
  // the allowlist covers, doubling until `k` allowed hits come back or the
  // index runs out of rows. Returns 'unavailable', for the scan, before a fetch
  // past OVERFETCH_SHARE of the index. The first call is issued synchronously.
  async function searchAllowed(
    entry: Entry,
    native: NativeIndex,
    revision: number,
    query: Float32Array,
    k: number,
    allowlist: BigUint64Array,
    options: { signal?: AbortSignal } | undefined
  ): Promise<NativeSearchResult | 'stale' | 'unavailable'> {
    const allowed = new Set(allowlist)
    const rows = entry.rows
    let want = Math.min(rows, Math.max(k, Math.ceil((k * rows) / allowlist.length)))
    for (let round = 0; ; round++) {
      // A later round must not see a mutation the first one didn't.
      if (round > 0 && (entry.native !== native || entry.revision !== revision)) return 'stale'
      const ids = new BigUint64Array(k).fill(PADDING_ID)
      const scores = new Float32Array(k)
      if (want === 0) return { scores, ids, k }
      if (want > rows * OVERFETCH_SHARE) return 'unavailable'
      const result = await native.search(query, want, options)
      let found = 0
      let returned = 0
      while (returned < result.k && result.ids[returned] !== PADDING_ID) {
        const id = result.ids[returned]
        if (found < k && allowed.has(id)) {
          ids[found] = id
          scores[found++] = result.scores[returned]
        }
        returned++
      }
      if (found === k || returned < want || want >= rows) return { scores, ids, k }
      want = Math.min(rows, want * 2)
    }
  }

  async function sync(entry: Entry, module: NativeIndexModule): Promise<void> {
    const reader = db.snapshot()
    try {
      const ns = await getNamespace(reader, entry.namespace)
      const space = await reader.get<SpaceRecord>(SPACES, { spaceId: ns.spaceId })
      if (!space) {
        throw new QvacErrorRAG({
          code: ERR_CODES.DB_OPERATION_FAILED,
          adds: `embedding space ${ns.spaceId} of namespace '${entry.namespace}' is missing`
        })
      }
      const identity: SnapshotIdentity = {
        namespace: ns.name,
        createdAt: ns.createdAt.getTime(),
        spaceId: ns.spaceId,
        storage: (ns.indexStorage as IndexStorage | undefined) ?? DEFAULT_INDEX_STORAGE,
        dimensions: space.dimensions
      }
      entry.normalize = space.metric === 'cosine'
      entry.encoding = encodingOf(ns)

      if (entry.native && !sameIdentity(entry.identity, identity)) discard(entry)
      entry.identity = identity
      if (!entry.native) await load(entry, module, identity, ns.revision)
      if (entry.native && entry.revision < ns.revision) {
        const replayed = await replay(entry, reader, ns.revision).catch(() => false)
        if (!replayed) discard(entry)
      }
      if (!entry.native) await rebuild(entry, module, reader, identity, ns.revision)
    } catch (error) {
      discard(entry)
      throw error
    } finally {
      await reader.close()
    }
    if (entry.store && entry.revision - entry.persistedRevision >= entry.snapshotEvery) {
      await persist(entry).catch(() => {})
      // The prune is a write, so it queues behind every other one, a compaction
      // included. The search that synced does not wait for it; close() does.
      const pruned = pruneSnapshotted(entry.namespace)
      pruning.add(pruned)
      void pruned.then(() => pruning.delete(pruned))
    }
  }

  async function load(
    entry: Entry,
    module: NativeIndexModule,
    identity: SnapshotIdentity,
    revision: number
  ): Promise<void> {
    if (!entry.store) return
    let stored: Awaited<ReturnType<SnapshotStore['read']>>
    try {
      const store = entry.store
      stored = await onDisk(entry.namespace, async () => {
        await store.clean(identity.namespace)
        return await store.read(identity)
      })
    } catch (error) {
      snapshotFailed(entry, error)
      return
    }
    // A snapshot ahead of the database belongs to a state this store never
    // reached, so it can't be trusted.
    if (!stored || stored.revision > revision) return
    let native: NativeIndex
    try {
      if (!module.load) return
      native = await module.load(stored.path)
    } catch (error) {
      snapshotFailed(entry, error)
      return
    }
    const bitWidth = native.bitWidth ?? BIT_WIDTHS[identity.storage]
    if (native.dim !== identity.dimensions || bitWidth !== BIT_WIDTHS[identity.storage]) {
      retire(native)
      return
    }
    install(entry, native, stored.revision)
    entry.persistedRevision = stored.revision
    entry.snapshotSaved = true
  }

  // Applies the mutations after the index's revision, reading added vectors
  // from the current chunks. Returns false when a mutation row is missing,
  // which means it was pruned after a newer snapshot and only a rebuild can
  // reach the database's state.
  async function replay(entry: Entry, reader: HyperDBReader, target: number): Promise<boolean> {
    const namespace = entry.namespace
    const native = entry.native as NativeIndex
    let expected = entry.revision + 1
    const stream = reader.find<MutationRecord>(MUTATIONS, {
      gte: { namespace, revision: expected },
      lte: { namespace, revision: target }
    })
    for await (const mutation of stream) {
      if (mutation.revision !== expected) return false
      const added = unpackNativeIds(mutation.added)
      const present = await Promise.all(added.map((id) => native.contains(id)))
      const ids: bigint[] = []
      const vectors: Float32Array[] = []
      for (let i = 0; i < added.length; i++) {
        if (present[i]) continue
        // Absent rows were removed by a later mutation in this range.
        const vector = await readVector(reader, namespace, added[i], native.dim, entry.encoding)
        if (vector) {
          ids.push(added[i])
          vectors.push(vector)
        }
      }
      const removed = unpackNativeIds(mutation.removed)
      await applyRows(entry, native, mutation.revision, removed, ids, concat(vectors, native.dim))
      if (entry.native !== native) return false
      expected++
    }
    return entry.revision === target
  }

  async function rebuild(
    entry: Entry,
    module: NativeIndexModule,
    reader: HyperDBReader,
    identity: SnapshotIdentity,
    revision: number
  ): Promise<void> {
    const native = await module.create(identity.dimensions, identity.storage)
    try {
      const dims = identity.dimensions
      const vectors = new Float32Array(REBUILD_BATCH_SIZE * dims)
      const ids = new BigUint64Array(REBUILD_BATCH_SIZE)
      let rows = 0
      const flush = async () => {
        if (rows === 0) return
        const batch = vectors.subarray(0, rows * dims)
        if (entry.normalize) normalizeRows(batch, dims)
        await native.addWithIds(batch, ids.subarray(0, rows))
        rows = 0
      }
      const namespace = entry.namespace
      const stream = reader.find<ChunkRecord>(CHUNKS, { gte: { namespace }, lte: { namespace } })
      for await (const chunk of stream) {
        checkStoredVector(chunk, dims, entry.encoding)
        decodeVectorInto(chunk.vector, vectors, rows * dims, dims, entry.encoding)
        ids[rows++] = decodeNativeId(chunk.nativeId)
        if (rows === REBUILD_BATCH_SIZE) await flush()
      }
      await flush()
    } catch (error) {
      retire(native)
      throw error
    }
    install(entry, native, revision)
    entry.persistedRevision = 0
  }

  async function apply(
    namespace: string,
    revision: number,
    added: bigint[],
    vectors: () => Float32Array,
    removed: bigint[]
  ): Promise<void> {
    let rows: Float32Array | null = null
    for (const entry of entries.values()) {
      if (entry.namespace !== namespace || !entry.native || entry.syncing) continue
      if (entry.revision !== revision - 1) continue
      const native = entry.native
      try {
        rows ??= vectors()
        await applyRows(
          entry,
          native,
          revision,
          removed,
          added,
          entry.normalize ? rows.slice() : rows
        )
      } catch {
        // The commit is durable; the next search rebuilds from HyperDB.
        if (entry.native === native) discard(entry)
        continue
      }
      if (entry.native !== native) continue
      if (entry.revision - entry.persistedRevision >= entry.snapshotEvery) {
        await persist(entry).catch(() => {})
      }
    }
  }

  // Snapshot failures are not fatal: the mutations stay, and the next open
  // replays them.
  function persist(entry: Entry): Promise<boolean> {
    const next = entry.persisting.then(() => write(entry))
    entry.persisting = next.then(
      (wrote) => {
        if (!wrote) return
        entry.snapshotError = null
        entry.heard.clear()
        entry.snapshotSaved = true
      },
      (error: unknown) => {
        snapshotFailed(entry, error)
      }
    )
    return next
  }

  // Resolves whether a snapshot was written.
  async function write(entry: Entry): Promise<boolean> {
    const { store, native, identity } = entry
    if (!store || !native || !identity) return false
    if (entry.revision <= entry.persistedRevision) return false
    const revision = await onDisk(entry.namespace, () =>
      store.write(identity, (pathFor) => {
        // A rebuild may swap the index while the store awaits the filesystem.
        if (entry.native !== native) throw new Error('index replaced during snapshot')
        const revision = entry.revision
        return { revision, written: writeSettled(native, pathFor(revision), entry.settled) }
      })
    )
    if (entry.native !== native || dropped.has(entry)) return true
    entry.persistedRevision = Math.max(entry.persistedRevision, revision)
    prunable.set(entry.namespace, Math.max(prunable.get(entry.namespace) ?? 0, revision))
    return true
  }

  async function persistAndPrune(entry: Entry): Promise<void> {
    try {
      await persist(entry)
    } catch {
      return
    }
    await pruneSnapshotted(entry.namespace)
  }

  async function pruneSnapshotted(namespace: string): Promise<void> {
    if (!prunable.has(namespace)) return
    try {
      await withTransaction(db, async (tx) => {
        await prune(tx, namespace)
        await tx.flush()
      })
    } catch {}
  }

  async function prune(tx: HyperDBTransaction, namespace: string): Promise<void> {
    const revision = prunable.get(namespace)
    if (revision === undefined) return
    const stale = await tx
      .find<MutationRecord>(MUTATIONS, { gte: { namespace }, lte: { namespace, revision } })
      .toArray()
    for (const mutation of stale) {
      await tx.delete(MUTATIONS, { namespace, revision: mutation.revision })
    }
    // If this transaction never flushes, the rows stay until the next
    // snapshot. Replay starts after a snapshot's revision and never reads them.
    prunable.delete(namespace)
  }

  // Entries leave the map before any await, so a namespace re-created while
  // an old snapshot write finishes gets a fresh entry, never the old index.
  async function drop(namespace: string, createdAt: number): Promise<void> {
    const detached: Entry[] = []
    for (const [key, entry] of entries) {
      if (entry.namespace !== namespace) continue
      entries.delete(key)
      dropped.add(entry)
      detached.push(entry)
    }
    prunable.delete(namespace)
    for (const entry of detached) {
      while (entry.syncing) await entry.syncing.catch(() => {})
      await entry.persisting
      discard(entry)
    }
    // Every directory an index of this namespace used or a RAG on the core
    // claimed, each through the file system that writes it.
    const stores = new Map<string, SnapshotStore>()
    for (const entry of detached) {
      if (entry.dir !== undefined && entry.store) stores.set(entry.dir, entry.store)
    }
    for (const [dir, files] of snapshotDirs) {
      if (!stores.has(dir)) stores.set(dir, createSnapshotStore(dir, coreKey, files))
    }
    for (const store of stores.values()) {
      await onDisk(namespace, () => store.remove(namespace, createdAt))
    }
  }

  async function close(): Promise<void> {
    closed = true
    const all = Array.from(entries.values())
    entries.clear()
    await retireEntries(all)
    await Promise.all(pruning)
    await Promise.all(retiring)
  }

  // Snapshots each entry's index, then disposes it.
  async function retireEntries(list: Entry[]): Promise<void> {
    for (const entry of list) {
      while (entry.syncing) await entry.syncing.catch(() => {})
      if (entry.store && entry.native) await persistAndPrune(entry)
      discard(entry)
    }
  }

  function retire(native: NativeIndex): void {
    const done = native.dispose().catch(() => {})
    retiring.add(done)
    void done.then(() => retiring.delete(done))
  }

  // Swap before disposing, so a search never finds a disposed index.
  function install(entry: Entry, native: NativeIndex, revision: number): void {
    const previous = entry.native
    entry.native = native
    entry.revision = revision
    entry.rows = native.length
    entry.settled = SETTLED
    entry.tombstones = 0
    entry.needsPrepare = true
    if (previous && previous !== native) retire(previous)
  }

  function discard(entry: Entry): void {
    const previous = entry.native
    entry.native = null
    entry.revision = 0
    entry.rows = 0
    entry.settled = SETTLED
    entry.persistedRevision = 0
    entry.tombstones = 0
    if (previous) retire(previous)
  }

  function status(namespace: string, config: IndexConfig, runtime: IndexRuntime): IndexStatus {
    const { native } = runtime
    if (!native.module) {
      return native.error === undefined
        ? { mode: 'scan', reason: native.reason }
        : { mode: 'scan', reason: native.reason, error: native.error }
    }
    const entry = entries.get(keyOf(namespace, config, runtime))
    if (entry?.failure) return { mode: 'scan', ...entry.failure }
    if (!entry?.native) return { mode: 'unopened' }
    let snapshot: Extract<IndexStatus, { mode: 'index' }>['snapshot'] = 'off'
    if (entry.snapshotError) snapshot = { error: entry.snapshotError.error }
    else if (entry.store) snapshot = entry.snapshotSaved ? 'ok' : 'none'
    return { mode: 'index', revision: entry.revision, snapshot }
  }

  return { open, status, prune, apply, drop, claim, close }
}

const SETTLED = Promise.resolve(true)

// Issues `calls` in one synchronous step and moves the entry to `revision`,
// so a later search sees all of them and an earlier one none.
function issue(
  entry: Entry,
  native: NativeIndex,
  revision: number,
  calls: Array<() => Promise<unknown>>,
  adds = 0
): Promise<unknown[]> {
  const outcomes = Promise.allSettled(calls.map((call) => call()))
  if (entry.native === native) {
    entry.revision = revision
    entry.rows += adds
    const previous = entry.settled
    entry.settled = outcomes.then(
      async (results) => (await previous) && results.every((r) => r.status === 'fulfilled')
    )
  }
  return outcomes.then((results) =>
    results.map((result) => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
  )
}

async function applyRows(
  entry: Entry,
  native: NativeIndex,
  revision: number,
  removed: bigint[],
  added: bigint[],
  vectors: Float32Array
): Promise<void> {
  const calls: Array<() => Promise<unknown>> = removed.map((id) => () => native.remove(id))
  if (added.length > 0) {
    if (entry.normalize) normalizeRows(vectors, native.dim)
    calls.push(() => native.addWithIds(vectors, BigUint64Array.from(added)))
  }
  const results = await issue(entry, native, revision, calls, added.length)
  if (entry.native !== native) return
  if (entry.revision === revision) entry.rows = native.length
  for (let i = 0; i < removed.length; i++) {
    if (results[i] === true) entry.tombstones++
  }
  if (calls.length > 0) entry.needsPrepare = true
  const compact = native.compact?.bind(native)
  if (!compact) return
  if (entry.tombstones === 0 || entry.tombstones < native.length * COMPACT_SHARE) return
  await issue(entry, native, entry.revision, [compact])
  if (entry.native !== native) return
  entry.tombstones = 0
  entry.needsPrepare = true
}

async function writeSettled(
  native: NativeIndex,
  path: string,
  settled: Promise<boolean>
): Promise<void> {
  if (!native.write) throw new Error('the index provider has no write()')
  await native.write(path)
  if (!(await settled)) throw new Error('a mutation before the snapshot failed')
}

async function readVector(
  reader: HyperDBReader,
  namespace: string,
  id: bigint,
  dims: number,
  encoding: VectorEncoding
): Promise<Float32Array | null> {
  const nativeId = new Uint8Array(8)
  new DataView(nativeId.buffer).setBigUint64(0, id, false)
  const row = await reader.get<NativeIdRecord>(NATIVE_IDS, { namespace, nativeId })
  if (!row) return null
  const chunk = await reader.get<ChunkRecord>(CHUNKS, {
    namespace,
    documentId: row.documentId,
    generation: row.generation,
    ordinal: row.ordinal
  })
  if (!chunk) return null
  checkStoredVector(chunk, dims, encoding)
  const vector = new Float32Array(dims)
  decodeVectorInto(chunk.vector, vector, 0, dims, encoding)
  return vector
}

function concat(rows: Float32Array[], dims: number): Float32Array {
  const out = new Float32Array(rows.length * dims)
  rows.forEach((row, i) => out.set(row, i * dims))
  return out
}

// Cosine namespaces index unit vectors, so the native dot product is the cosine.
export function normalizeRows(vectors: Float32Array, dims: number): void {
  for (let offset = 0; offset < vectors.length; offset += dims) {
    let sum = 0
    for (let i = offset; i < offset + dims; i++) sum += vectors[i] * vectors[i]
    if (sum === 0) continue
    const scale = 1 / Math.sqrt(sum)
    for (let i = offset; i < offset + dims; i++) vectors[i] *= scale
  }
}

function sameIdentity(a: SnapshotIdentity | null, b: SnapshotIdentity): boolean {
  return (
    a !== null &&
    a.namespace === b.namespace &&
    a.createdAt === b.createdAt &&
    a.spaceId === b.spaceId &&
    a.storage === b.storage &&
    a.dimensions === b.dimensions
  )
}

async function getNamespace(reader: HyperDBReader, name: string): Promise<NamespaceRecord> {
  const ns = await reader.get<NamespaceRecord>(NAMESPACES, { name })
  if (!ns) throw new QvacErrorRAG({ code: ERR_CODES.NAMESPACE_NOT_FOUND, adds: name })
  return ns
}
