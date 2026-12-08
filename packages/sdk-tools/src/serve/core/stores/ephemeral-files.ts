import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'

export interface EphemeralFileRecord {
  data: Buffer
  fileName: string
  purpose: string
  /** MIME type for `GET /v1/files/{id}/content`. Defaults to `application/octet-stream`. */
  contentType: string
  createdAtMs: number
  /** Wall-clock ms at which this record becomes eligible for eviction; null when TTL is disabled. */
  expiresAtMs: number | null
}

/**
 * A file served from disk instead of memory, such as a fine-tuning adapter.
 * Outside the byte/count caps and TTL; removing it deletes `path`.
 */
export interface DiskFileRecord {
  path: string
  bytes: number
  fileName: string
  purpose: string
  contentType: string
  createdAtMs: number
}

export type FileEntry =
  | ({ kind: 'memory'; bytes: number } & EphemeralFileRecord)
  | ({ kind: 'disk'; expiresAtMs: null } & DiskFileRecord)

export type EphemeralFileEvictReason = 'ttl' | 'max_files' | 'max_bytes'

export interface EphemeralFilesStoreOptions {
  /** Hard cap on total bytes across the store; oldest records evicted first when exceeded. */
  maxBytes?: number
  /** Hard cap on number of records. */
  maxFiles?: number
  /** Records older than this (ms) are evicted on every put. */
  ttlMs?: number
  /** Optional callback fired for each evicted record (lets operators surface eviction in logs). */
  onEvict?: (id: string, reason: EphemeralFileEvictReason) => void
}

export interface EphemeralFilesStore {
  /** Store bytes and return an OpenAI-shaped `file-…` id. */
  put: (
    record: Omit<EphemeralFileRecord, 'createdAtMs' | 'expiresAtMs' | 'contentType'> & {
      contentType?: string
    }
  ) => string
  /** Register a file already on disk and return its id. */
  link: (
    record: Omit<DiskFileRecord, 'createdAtMs' | 'contentType'> & { contentType?: string }
  ) => string
  /** The in-memory record if present; disk files return null. Does not remove. */
  get: (id: string) => EphemeralFileRecord | null
  /** Any file, in memory or on disk, for the `/v1/files` routes. */
  entry: (id: string) => FileEntry | null
  /** Every current file, newest first. */
  list: () => Array<{ id: string; entry: FileEntry }>
  /** Remove a file by id; a disk file is deleted too. Returns whether it existed. */
  remove: (id: string) => boolean
}

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024
const DEFAULT_MAX_FILES = 256
const DEFAULT_TTL_MS = 60 * 60 * 1000

export function createEphemeralFilesStore(
  nowMs: () => number = () => Date.now(),
  options: EphemeralFilesStoreOptions = {}
): EphemeralFilesStore {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const onEvict = options.onEvict

  const map = new Map<string, EphemeralFileRecord>()
  const disk = new Map<string, DiskFileRecord>()

  function newId(): string {
    return `file-${randomBytes(12).toString('hex')}`
  }

  function memoryEntry(rec: EphemeralFileRecord): FileEntry {
    return { kind: 'memory', bytes: rec.data.length, ...rec }
  }

  function diskEntry(rec: DiskFileRecord): FileEntry {
    return { kind: 'disk', expiresAtMs: null, ...rec }
  }

  function liveMemory(id: string): EphemeralFileRecord | null {
    const rec = map.get(id)
    if (!rec) return null
    if (rec.expiresAtMs !== null && nowMs() > rec.expiresAtMs) {
      evict(id, 'ttl')
      return null
    }
    return rec
  }

  function totalBytes(): number {
    let n = 0
    for (const rec of map.values()) n += rec.data.length
    return n
  }

  function evict(id: string, reason: EphemeralFileEvictReason): void {
    if (!map.delete(id)) return
    if (onEvict) onEvict(id, reason)
  }

  function evictExpired(now: number): void {
    if (ttlMs <= 0) return
    for (const [id, rec] of map.entries()) {
      if (now - rec.createdAtMs > ttlMs) evict(id, 'ttl')
    }
  }

  function evictOldestUntil(predicate: () => boolean, reason: EphemeralFileEvictReason): void {
    if (predicate()) return
    const ids = Array.from(map.entries())
      .sort((a, b) => a[1].createdAtMs - b[1].createdAtMs)
      .map(([id]) => id)
    for (const id of ids) {
      if (predicate()) return
      evict(id, reason)
    }
  }

  return {
    put(record) {
      const now = nowMs()
      evictExpired(now)
      const id = newId()
      map.set(id, {
        data: record.data,
        fileName: record.fileName,
        purpose: record.purpose,
        contentType: record.contentType ?? 'application/octet-stream',
        createdAtMs: now,
        expiresAtMs: ttlMs > 0 ? now + ttlMs : null
      })
      evictOldestUntil(() => map.size <= maxFiles, 'max_files')
      evictOldestUntil(() => totalBytes() <= maxBytes, 'max_bytes')
      return id
    },
    link(record) {
      const id = newId()
      disk.set(id, {
        path: record.path,
        bytes: record.bytes,
        fileName: record.fileName,
        purpose: record.purpose,
        contentType: record.contentType ?? 'application/octet-stream',
        createdAtMs: nowMs()
      })
      return id
    },
    get: liveMemory,
    entry(id) {
      const rec = disk.get(id)
      if (rec) return diskEntry(rec)
      const mem = liveMemory(id)
      return mem ? memoryEntry(mem) : null
    },
    list() {
      return [
        ...Array.from(map.entries()).map(([id, rec]) => ({ id, entry: memoryEntry(rec) })),
        ...Array.from(disk.entries()).map(([id, rec]) => ({ id, entry: diskEntry(rec) }))
      ].sort((a, b) => b.entry.createdAtMs - a.entry.createdAtMs)
    },
    remove(id) {
      const rec = disk.get(id)
      if (rec) {
        disk.delete(id)
        void rm(rec.path, { force: true }).catch(() => {})
        return true
      }
      return map.delete(id)
    }
  }
}
