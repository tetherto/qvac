import fs from 'bare-fs'
import crypto from 'bare-crypto'
import path from 'bare-path'
import { nowMs } from '@/profiling/clock'
import type { DownloadHooks } from '@/handlers/load-model/types'
import { type Buffer } from 'bare-buffer'
import { ChecksumInvalidError, ChecksumValidationFailedError } from '@/errors/index'

/** A SHA-256 digest as hex, either case. */
export const SHA256_HEX = /^[0-9a-f]{64}$/i

export async function calculateFileChecksum(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const hash = crypto.createHash('sha-256')
      const stream = fs.createReadStream(filePath)

      stream.on('data', (chunk) => {
        hash.update(chunk as Buffer)
      })

      stream.on('end', () => {
        resolve(hash.digest('hex'))
      })

      stream.on('error', (error: Error) => {
        reject(new Error(`Checksum calculation error: ${error.message}`))
      })
    } catch (error) {
      reject(
        error instanceof Error ? error : new Error(`Checksum calculation error: ${String(error)}`)
      )
    }
  })
}

// Process-local only: a new engine process must establish its own verification.
// Bound retention so applications visiting many model paths do not grow forever.
const checksumCache = new Map<string, CachedChecksum>()
const MAX_CACHED_CHECKSUMS = 256
// A file another load links while it is hashed changes its ctime but not its bytes.
const HASH_ATTEMPTS = 3

async function fileFingerprint(filePath: string): Promise<string | undefined> {
  const stats = await fs.promises.stat(filePath)
  const fields = [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs]
  // Runtimes/filesystems without usable identity metadata always hash the file.
  if (!stats.isFile() || !stats.ino || !fields.every(Number.isFinite)) return undefined
  return fields.join(':')
}

/** Reuse a digest only while the file's identity and change metadata match. */
export async function calculateCachedFileChecksum(filePath: string): Promise<string> {
  const key = path.resolve(filePath)
  try {
    for (let attempt = 1; ; attempt++) {
      const before = await fileFingerprint(key)
      const cached = checksumCache.get(key)
      if (before !== undefined && cached?.fingerprint === before) return cached.checksum

      checksumCache.delete(key)
      const checksum = await calculateFileChecksum(key)
      const after = await fileFingerprint(key)
      if (before !== after) {
        if (attempt < HASH_ATTEMPTS) continue
        throw new Error(`File changed during checksum calculation: ${key}`)
      }
      if (after !== undefined) {
        if (checksumCache.size >= MAX_CACHED_CHECKSUMS) {
          checksumCache.delete(checksumCache.keys().next().value!)
        }
        checksumCache.set(key, { fingerprint: after, checksum })
      }
      return checksum
    }
  } catch (error) {
    checksumCache.delete(key)
    throw error
  }
}

/**
 * Rename a file, keeping its cached digest if it is unchanged since hashing; the
 * rename itself can update ctime, which would otherwise force a re-hash.
 */
export async function renameWithCachedChecksum(fromPath: string, toPath: string): Promise<void> {
  const from = path.resolve(fromPath)
  const to = path.resolve(toPath)
  const cached = checksumCache.get(from)
  const unchanged =
    cached !== undefined && cached.fingerprint === (await fileFingerprint(from).catch(() => null))
  checksumCache.delete(from)
  checksumCache.delete(to)

  await fs.promises.rename(from, to)

  if (!unchanged) return
  const after = await fileFingerprint(to).catch(() => undefined)
  if (after !== undefined) checksumCache.set(to, { fingerprint: after, checksum: cached.checksum })
}

type CachedChecksum = { fingerprint: string; checksum: string }

/** The file's cached digest, when it still describes the file. */
export async function currentCachedChecksum(filePath: string): Promise<CachedChecksum | undefined> {
  const key = path.resolve(filePath)
  const cached = checksumCache.get(key)
  if (!cached) return undefined
  const fingerprint = await fileFingerprint(key).catch(() => undefined)
  return fingerprint === cached.fingerprint ? cached : undefined
}

/**
 * Keeps a digest taken by `currentCachedChecksum` for each of `names` after the file
 * was given another name. A new link changes the file's ctime, but its identity,
 * size and mtime must be unchanged.
 */
export async function keepCachedChecksum(
  kept: CachedChecksum | undefined,
  names: string[]
): Promise<void> {
  if (!kept) return
  const first = path.resolve(names[0]!)
  const after = await fileFingerprint(first).catch(() => undefined)
  if (after === undefined || withoutCtime(after) !== withoutCtime(kept.fingerprint)) return
  for (const name of names) {
    checksumCache.delete(path.resolve(name))
    if (checksumCache.size >= MAX_CACHED_CHECKSUMS) {
      checksumCache.delete(checksumCache.keys().next().value!)
    }
    checksumCache.set(path.resolve(name), { fingerprint: after, checksum: kept.checksum })
  }
}

function withoutCtime(fingerprint: string): string {
  return fingerprint.slice(0, fingerprint.lastIndexOf(':'))
}

export async function measureChecksum(filePath: string, hooks?: DownloadHooks): Promise<string> {
  const start = nowMs()
  const checksum = await calculateCachedFileChecksum(filePath)
  hooks?.addChecksumValidationTimeMs?.(nowMs() - start)
  return checksum
}

/** Caches a digest taken while the file was written, so later checks need not read it. */
export async function rememberChecksum(filePath: string, checksum: string): Promise<void> {
  const key = path.resolve(filePath)
  const fingerprint = await fileFingerprint(key).catch(() => undefined)
  if (fingerprint === undefined) return
  if (checksumCache.size >= MAX_CACHED_CHECKSUMS) {
    checksumCache.delete(checksumCache.keys().next().value!)
  }
  checksumCache.set(key, { fingerprint, checksum })
}

/** The digest in the lower case `measureChecksum` returns. */
export function parseExpectedChecksum(value: string, source: string): string {
  if (!SHA256_HEX.test(value)) throw new ChecksumInvalidError(source, value)
  return value.toLowerCase()
}

export async function verifyFile(
  filePath: string,
  expected: string,
  source: string,
  hooks?: DownloadHooks
): Promise<void> {
  const actual = await measureChecksum(filePath, hooks)
  if (actual !== expected) {
    throw new ChecksumValidationFailedError(source, { expected, actual })
  }
}
