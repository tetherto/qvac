import type { ModelProgressUpdate, ShardUrl } from '@/schemas/index'
import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { Readable, type Writable } from 'bare-stream'
import { AbortController, type AbortSignal } from 'bare-abort-controller'
import Buffer from 'bare-buffer'
import {
  getModelsCacheDir,
  getShardedModelCacheDir,
  generateShortHash,
  detectShardedModel,
  parsePatternBasedShardUrl,
  calculatePercentage,
  isArchiveUrl,
  assertArchiveSupported,
  sanitizePathComponent,
  extractAndValidateShardedArchive,
  isShardedExtractionComplete,
  generateShardFilenames,
  hasValidGGUFHeader
} from '@/utils/index'
import { safeFetch, type SafeFetchResponse } from '@/handlers/load-model/safe-fetch'
import { completeMarkerPath } from '@/utils/cache/paths'
import {
  shouldEnforceSecureTransport,
  verifyHttpModelFile
} from '@/handlers/load-model/http-verify'
import { getConfig } from '@/runtime/state'
import { REGISTRY_ERROR_CODES } from '@/schemas/errors'
import { getLifecycleState, onResume } from '@/runtime/runtime-lifecycle'
import {
  createHttpDownloadKey,
  startOrJoinDownload,
  applyJoinedDownloadStats
} from '@/handlers/load-model/download-manager'
import {
  acquireDownloadLock,
  partialDownloadPath,
  publishDownload
} from '@/handlers/load-model/download-lock'
import {
  ChecksumUnavailableError,
  ChecksumValidationFailedError,
  DownloadCancelledError,
  HTTPError,
  HuggingFaceTokenRejectedError,
  HuggingFaceTokenRequiredError,
  InsecureModelSourceError,
  NoResponseBodyError,
  PartialDownloadOfflineError,
  ResponseBodyNotReadableError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { joinWithinBase } from '@/utils/path-security'
import { verifyFile } from '@/utils/checksum'
import type { DownloadHooks, DownloadSecurityOptions } from '@/handlers/load-model/types'

const logger = getEngineLogger()

const DEFAULT_CONCURRENCY = 3

// Resolve the effective download-security flags: a per-call override wins,
// otherwise the engine config, otherwise off.
function resolveDownloadSecurity(security?: DownloadSecurityOptions) {
  const config = getConfig()
  return {
    requireChecksum: security?.requireHttpChecksum ?? config.requireHttpChecksum ?? false,
    requireSecureTransport:
      security?.requireSecureTransport ?? config.requireSecureTransport ?? false
  }
}

interface ShardDownloadState {
  index: number
  shard: ShardUrl
  shardPath: string
  expectedSize: number
  downloadedBytes: number
  isComplete: boolean
}

const DEFAULT_HTTP_CONNECTION_TIMEOUT_MS = 10_000
// If no bytes arrive for this long mid-stream, treat the transfer as stalled
// (dead socket after a suspend or network drop that didn't surface an error)
// and abort so the caller can resume from the partial via a Range request.
const HTTP_STREAM_STALL_TIMEOUT_MS = 10_000

function extractFilenameFromUrl(url: string): string {
  // Parse URL to get the filename from the path
  const urlParts = url.split('/')
  const filename = urlParts[urlParts.length - 1] || 'model.gguf'

  // Remove query parameters if present
  const cleanFilename = filename.split('?')[0] || 'model.gguf'

  // Sanitize to prevent path traversal via crafted URLs
  return sanitizePathComponent(cleanFilename)
}

// The marker holds the size of a verified download. Offline it is the only proof
// a non-GGUF file (a whisper.cpp .bin, say) is whole.
async function markDownloadComplete(modelPath: string, size: number): Promise<void> {
  if (size <= 0) return
  try {
    await fsPromises.writeFile(completeMarkerPath(modelPath), String(size))
  } catch (error) {
    logger.warn('Failed to write download complete marker', { path: modelPath, error })
  }
}

async function isMarkedComplete(modelPath: string, size: number): Promise<boolean> {
  if (size <= 0) return false
  try {
    const marker = await fsPromises.readFile(completeMarkerPath(modelPath), 'utf8')
    return String(marker).trim() === String(size)
  } catch {
    return false
  }
}

// A cache hit is served after a freshness check only — size against the server,
// or, offline, a complete marker or GGUF header — and is not re-hashed (that would cost a
// full-file SHA-256 on every load). Verification happens at download time, so a
// cache entry from before this shipped, or one written down the warn-and-proceed
// path, is served as-is: tightening requireHttpChecksum does not retroactively
// verify the cache — clear it to force a fresh, verified download.
//
// Downloads land here only once verified (see `publishDownload`), but a partial
// an older SDK wrote in place can still pass the offline header check.
async function validateCachedFile(
  modelPath: string,
  url: string,
  requireSecureTransport: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    await fsPromises.access(modelPath)
  } catch {
    await assertPartialCanResume(modelPath, url, requireSecureTransport, signal)
    return null
  }

  try {
    const localStats = await fsPromises.stat(modelPath)
    const localSize = localStats.size

    const config = getConfig()
    const connectionTimeout = config.httpConnectionTimeoutMs ?? DEFAULT_HTTP_CONNECTION_TIMEOUT_MS
    let expectedSize = 0
    try {
      const response = await safeFetch(url, {
        method: 'HEAD',
        timeoutMs: connectionTimeout,
        enforceSecureTransport: shouldEnforceSecureTransport(url, requireSecureTransport),
        ...(signal && { signal })
      })
      response.body.resume()
      // Without a token the Hub does not report the size of a gated file, so a
      // verified download is served as it is when offline.
      if (response.tokenRefusal !== undefined && (await isMarkedComplete(modelPath, localSize))) {
        logger.info(`✅ Hub refused the size check, download marked complete: ${modelPath}`)
        return modelPath
      }
      const ok = response.status >= 200 && response.status <= 299
      expectedSize = ok ? parseInt(String(response.headers['content-length'] ?? '0') || '0') : 0
    } catch (headError) {
      // A refused insecure Hugging Face hop is terminal, not an offline fallback.
      if (headError instanceof InsecureModelSourceError) throw headError
      logger.warn(
        `⚠️ HEAD request failed: ${headError instanceof Error ? headError.message : String(headError)}`
      )
      if (await isMarkedComplete(modelPath, localSize)) {
        logger.info(`✅ Offline - download marked complete, using cached file: ${modelPath}`)
        return modelPath
      }

      logger.info(`📴 Falling back to GGUF header validation...`)

      const hasValidHeader = await hasValidGGUFHeader(modelPath)
      if (hasValidHeader) {
        logger.info(`✅ Offline - GGUF header valid, using cached file: ${modelPath}`)
        return modelPath
      }

      if (localSize > 0) {
        logger.error(
          `❌ Offline with partial download (${localSize} bytes). Cannot resume without network.`
        )
        throw new PartialDownloadOfflineError(url, localSize)
      }

      logger.warn(`⚠️ Offline and GGUF validation failed - file may be incomplete`)
      return null
    }

    // Without a size from the server an empty file would match, so let the Range request decide.
    if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
      logger.info(`📥 Server gave no size for the cached file. Checking it with a Range request...`)
      return null
    }

    if (localSize !== expectedSize) {
      logger.info(
        `📥 Cached file size mismatch. Expected: ${expectedSize}, Found: ${localSize}. Re-downloading...`
      )
      return null
    }

    // Also marks files cached before the marker existed, so they load offline next time.
    if (!(await isMarkedComplete(modelPath, localSize))) {
      await markDownloadComplete(modelPath, localSize)
    }
    logger.info(`✅ Using cached HTTP model: ${modelPath}`)
    return modelPath
  } catch (error) {
    // A refused insecure hop and an offline partial are terminal; everything
    // else (missing file, access error) just means "no usable cache" → re-download.
    if (error instanceof PartialDownloadOfflineError || error instanceof InsecureModelSourceError) {
      throw error
    }
    return null
  }
}

// Only the `.part` of an interrupted download is on disk. Resuming it needs the
// network, so offline this fails as an offline partial instead of retrying.
async function assertPartialCanResume(
  modelPath: string,
  url: string,
  requireSecureTransport: boolean,
  signal?: AbortSignal
): Promise<void> {
  const partialSize = await fsPromises.stat(partialDownloadPath(modelPath)).then(
    (stats) => stats.size,
    () => 0
  )
  if (partialSize === 0) return
  try {
    const response = await safeFetch(url, {
      method: 'HEAD',
      timeoutMs: getConfig().httpConnectionTimeoutMs ?? DEFAULT_HTTP_CONNECTION_TIMEOUT_MS,
      enforceSecureTransport: shouldEnforceSecureTransport(url, requireSecureTransport),
      ...(signal && { signal })
    })
    response.body.resume()
  } catch (error) {
    if (signal?.aborted || error instanceof InsecureModelSourceError) throw error
    logger.error(
      `❌ Offline with partial download (${partialSize} bytes). Cannot resume without network.`
    )
    throw new PartialDownloadOfflineError(url, partialSize)
  }
}

interface HttpDownloadMeta {
  hubSha256?: string | undefined
  // The size the server announced, when it did.
  totalBytes?: number | undefined
}

/**
 * Whether a transfer that ended without an error is short of its total. Only a
 * 206 can: it ends at the end of its range, which may stop short of its
 * Content-Range total. A cut 200 errors instead, natively and in a browser,
 * where fetch() may also decode a body so its Content-Length does not count it.
 */
export function transferEndedEarly(
  response: Pick<SafeFetchResponse, 'status'>,
  totalBytes: number,
  downloadedBytes: number
): boolean {
  return response.status === 206 && totalBytes > 0 && downloadedBytes !== totalBytes
}

/** The start and total of a `bytes <start>-<end>/<total>` Content-Range. */
export function parseContentRange(
  header: string | string[] | number | undefined
): { start: number; total: number } | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(String(header ?? '').trim())
  if (!match) return null
  const [start, end, total] = [match[1]!, match[2]!, match[3]!].map(Number) as [
    number,
    number,
    number
  ]
  // An impossible range proves nothing about where the file ends.
  if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total) return null
  return { start, total }
}

async function performHttpDownload(
  url: string,
  modelPath: string,
  downloadKey: string,
  requireSecureTransport: boolean,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  signal?: AbortSignal
): Promise<HttpDownloadMeta> {
  if (signal?.aborted) {
    throw new DownloadCancelledError()
  }

  logger.info(`📥 Downloading model from HTTP: ${url}`)

  // Check if file exists for resuming
  let startOffset = 0
  let downloadedBytes = 0

  try {
    const existingStats = await fsPromises.stat(modelPath)
    startOffset = existingStats.size
    downloadedBytes = startOffset
    logger.info(`📥 Resuming download from byte ${startOffset}`)
  } catch {
    logger.info(`📥 Starting fresh download`)
  }

  // Prepare headers for resume if needed. Request identity encoding: the raw
  // client streams bytes straight to disk with no Content-Encoding decode, and
  // Range resume assumes unencoded bytes.
  const headers: Record<string, string> = { 'User-Agent': 'qvac', 'Accept-Encoding': 'identity' }

  if (startOffset > 0) {
    headers['Range'] = `bytes=${startOffset}-`
  }

  const config = getConfig()
  const connectionTimeout = config.httpConnectionTimeoutMs ?? DEFAULT_HTTP_CONNECTION_TIMEOUT_MS

  const enforceSecureTransport = shouldEnforceSecureTransport(url, requireSecureTransport)

  let response
  try {
    response = await safeFetch(url, {
      method: 'GET',
      headers,
      timeoutMs: connectionTimeout,
      enforceSecureTransport,
      ...(signal && { signal })
    })
  } catch (error) {
    // A refused insecure hop or a real cancel is terminal; everything else is a
    // connection/network failure the caller can resume from.
    if (signal?.aborted || error instanceof DownloadCancelledError) {
      throw error instanceof DownloadCancelledError ? error : new DownloadCancelledError()
    }
    if (error instanceof InsecureModelSourceError) {
      throw error
    }
    const errorMsg = error instanceof Error ? error.message : String(error)
    logger.error(`❌ Connection failed: ${errorMsg}. URL: ${url}`)
    throw new HTTPError(0, `Connection failed: ${errorMsg}`, error)
  }

  const meta: HttpDownloadMeta = { hubSha256: response.hubSha256 }
  const isOk = response.status >= 200 && response.status <= 299

  if (!isOk) {
    // 416 Range Not Satisfiable — the partial on disk is the whole file, or longer than it.
    if (response.status === 416 && startOffset > 0) {
      response.body.destroy()
      const unsatisfied = /^bytes \*\/(\d+)$/.exec(String(response.headers['content-range'] ?? ''))
      let serverSize = unsatisfied?.[1] === undefined ? undefined : parseInt(unsatisfied[1])
      // Only the server's size tells the two apart. Hugging Face and Apache leave it out of a 416.
      if (serverSize === undefined) {
        delete headers['Range']
        try {
          const head = await safeFetch(url, {
            method: 'HEAD',
            headers,
            timeoutMs: connectionTimeout,
            enforceSecureTransport,
            ...(signal && { signal })
          })
          head.body.resume()
          const length = parseInt(String(head.headers['content-length']))
          if (head.status >= 200 && head.status <= 299 && length > 0) serverSize = length
        } catch (error) {
          // The size stays unknown, as when HEAD is refused. A cancel or an insecure hop is terminal.
          if (signal?.aborted || error instanceof InsecureModelSourceError) throw error
          logger.warn(
            `⚠️ HEAD request failed: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
      if (serverSize !== undefined && serverSize !== startOffset) {
        logger.warn(`⚠️ Partial does not match the file size, starting fresh download`)
        await fsPromises.unlink(modelPath)
        return performHttpDownload(
          url,
          modelPath,
          downloadKey,
          requireSecureTransport,
          progressCallback,
          signal
        )
      }
      logger.info(`✅ File already completely downloaded`)
      if (serverSize !== undefined) meta.totalBytes = startOffset
      // Send 100% progress for already complete file
      if (progressCallback) {
        progressCallback({
          type: 'modelProgress',
          downloaded: startOffset,
          total: startOffset,
          percentage: 100,
          downloadKey
        })
      }
      return meta
    }

    response.body.destroy()
    if (response.tokenRefusal === 'required') {
      throw new HuggingFaceTokenRequiredError(url, response.status)
    }
    if (response.tokenRefusal === 'rejected') {
      throw new HuggingFaceTokenRejectedError(url, response.status)
    }
    throw new HTTPError(response.status, response.statusText)
  }

  // A resume sent a Range header but the server ignored it and returned the
  // whole file (200 instead of 206). The write stream truncates in that case
  // (append is keyed on 206 below), so reset the byte counter to 0 or progress
  // would be measured from the discarded partial's size.
  if (startOffset > 0 && response.status !== 206) {
    logger.warn(`⚠️ Server doesn't support resume, starting fresh download`)
    startOffset = 0
    downloadedBytes = 0
  }

  // Get total size from headers
  let totalBytes = 0
  const contentLength =
    response.headers['content-length'] === undefined
      ? null
      : String(response.headers['content-length'])

  if (response.status === 206) {
    // Appending is safe only when the range starts where the partial ends and
    // names the file's size. A browser hides Content-Range across origins unless
    // the server exposes it; without it, a short range could be published as
    // the whole file. Start again from the first byte instead.
    const range = parseContentRange(response.headers['content-range'])
    if (!range || range.start !== startOffset) {
      response.body.destroy()
      if (startOffset === 0) {
        throw new HTTPError(response.status, 'Partial response to a request for the whole file')
      }
      logger.warn(`⚠️ Cannot verify the resumed range, starting fresh download`)
      await fsPromises.unlink(modelPath)
      return performHttpDownload(
        url,
        modelPath,
        downloadKey,
        requireSecureTransport,
        progressCallback,
        signal
      )
    }
    totalBytes = range.total
  } else {
    // For fresh downloads
    totalBytes = contentLength ? parseInt(contentLength) : 0
  }

  logger.info(`📏 Total size: ${totalBytes} bytes (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`)
  if (totalBytes > 0) meta.totalBytes = totalBytes

  // Create write stream (append if resuming)
  const writeStreamOptions =
    startOffset > 0 && response.status === 206 ? { flags: 'a' as const } : {}
  const writeStream = fs.createWriteStream(modelPath, writeStreamOptions)
  const writeStreamClosed = new Promise<void>((resolve) => writeStream.once('close', resolve))

  // Get the response body
  const body = response.body

  if (!body) {
    throw new NoResponseBodyError()
  }

  try {
    // Check if body has pipe method (it's a Node/Bare stream)
    const isReadable =
      body instanceof Readable ||
      (typeof (body as unknown as Readable).pipe === 'function' &&
        typeof (body as unknown as Readable).on === 'function')

    if (isReadable) {
      // Wait for download to complete
      await new Promise((resolve, reject) => {
        let stallTimer: ReturnType<typeof setTimeout> | undefined
        const clearStall = () => {
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = undefined
          }
        }
        // Reset on every chunk; if it ever fires, the socket went quiet
        // mid-stream (suspend/drop) — abort so the caller resumes via Range.
        const armStall = () => {
          clearStall()
          stallTimer = setTimeout(() => {
            ;(body as Readable).destroy()
            writeStream.destroy()
            reject(new Error(`HTTP stream stalled: no data for ${HTTP_STREAM_STALL_TIMEOUT_MS}ms`))
          }, HTTP_STREAM_STALL_TIMEOUT_MS)
        }

        const abortHandler = () => {
          clearStall()
          ;(body as Readable).destroy()
          writeStream.destroy()
          reject(new DownloadCancelledError())
        }

        if (signal) {
          if (signal.aborted) {
            abortHandler()
            return
          }
          signal.addEventListener('abort', abortHandler)
        }

        // Track progress + keep the stall watchdog fed
        ;(body as Readable).on('data', (chunk) => {
          armStall()
          downloadedBytes += (chunk as Buffer).length
          if (progressCallback) {
            progressCallback({
              type: 'modelProgress',
              downloaded: downloadedBytes,
              total: totalBytes,
              percentage: calculatePercentage(downloadedBytes, totalBytes),
              downloadKey
            })
          }
        })

        // Pipe directly to file
        ;(body as Readable).pipe(writeStream as unknown as Writable)
        armStall()

        writeStream.on('finish', () => {
          clearStall()
          logger.info(`✅ Model downloaded successfully to ${modelPath}`)
          if (signal) {
            signal.removeEventListener('abort', abortHandler)
          }
          resolve(undefined)
        })
        writeStream.on('error', (error) => {
          clearStall()
          reject(error)
        })
        ;(body as Readable).on('error', (error) => {
          clearStall()
          reject(error)
        })
      })
    } else {
      throw new ResponseBodyNotReadableError()
    }
  } catch (error) {
    // Let an in-flight write land before the caller can release its lock.
    writeStream.destroy()
    await writeStreamClosed
    logger.error('Error during download:', error instanceof Error ? error.message : String(error))
    throw error instanceof Error ? error : new Error(String(error))
  }

  if (transferEndedEarly(response, totalBytes, downloadedBytes)) {
    throw new Error(
      `HTTP transfer ended early: expected ${totalBytes} bytes, received ${downloadedBytes}`
    )
  }

  return meta
}

const DEFAULT_HTTP_DOWNLOAD_MAX_RETRIES = 5
const HTTP_RETRY_BASE_DELAY_MS = 500
const LIFECYCLE_WAIT_POLL_MS = 200
const LIFECYCLE_WAIT_MAX_MS = 5 * 60_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// A browser reports full storage as a QuotaExceededError DOMException; a
// native file write fails with an ENOSPC or EDQUOT code. RocksDB wraps its
// status text, which has no errno code, in the cause of "Batch was not applied".
const TERMINAL_STORAGE_ERRORS = new Set(['QuotaExceededError'])
const TERMINAL_STORAGE_CODES = new Set<unknown>([
  'ENOSPC',
  'EDQUOT',
  REGISTRY_ERROR_CODES.STORAGE_FULL
])
const TERMINAL_STORAGE_MESSAGE =
  /No space left on device|Dis[ck] quota exceeded|not enough space on the disk/i

export function isStorageFullError(error: unknown, depth = 0): boolean {
  if (!error || depth > 8) return false
  if (error instanceof Error && TERMINAL_STORAGE_ERRORS.has(error.name)) return true
  const { code, message, cause, errors } = error as {
    code?: unknown
    message?: unknown
    cause?: unknown
    errors?: unknown
  }
  if (TERMINAL_STORAGE_CODES.has(code)) return true
  if (typeof message === 'string' && TERMINAL_STORAGE_MESSAGE.test(message)) return true
  if (Array.isArray(errors) && errors.some((inner) => isStorageFullError(inner, depth + 1))) {
    return true
  }
  return isStorageFullError(cause, depth + 1)
}

export function getHttpModelCachePath(url: string): string {
  return `${getModelsCacheDir()}/${generateShortHash(url)}_${extractFilenameFromUrl(url)}`
}

/**
 * A mid-stream socket/body error, a connection failure (HTTP status 0, no
 * response), or our own resume-triggered abort is recoverable by resuming from
 * the partial. A real HTTP status (4xx/5xx) or a missing/unreadable body is not.
 *
 * `DownloadCancelledError` is intentionally NOT excluded here: this is only
 * reached after the caller's consumer-cancel gate, so a cancellation at this
 * point is our per-attempt abort (resume interrupt), which must be retried.
 */
export function isResumableTransferError(error: unknown): boolean {
  if (
    error instanceof NoResponseBodyError ||
    error instanceof ResponseBodyNotReadableError ||
    error instanceof PartialDownloadOfflineError ||
    error instanceof InsecureModelSourceError ||
    // Integrity failures are terminal — resuming would range-append onto bad
    // bytes. Verification runs after the retry loop today, so these are belt-and-
    // suspenders, but they keep the guarantee if verification ever moves inline.
    error instanceof ChecksumValidationFailedError ||
    error instanceof ChecksumUnavailableError ||
    error instanceof HuggingFaceTokenRequiredError ||
    error instanceof HuggingFaceTokenRejectedError
  ) {
    return false
  }
  if (error instanceof HTTPError) return error.httpStatus === 0
  // Full storage stays full; a retry would only download again.
  if (isStorageFullError(error)) return false
  return error instanceof Error
}

/**
 * Block until the runtime is active again before retrying. After a suspend the
 * socket is dead and the process can't service the transfer; resuming the fetch
 * only makes sense once `resume()` has run. Bounded and abort-aware.
 */
async function waitForLifecycleActive(signal?: AbortSignal): Promise<void> {
  if (getLifecycleState() === 'active') return
  const start = Date.now()
  while (getLifecycleState() !== 'active') {
    if (signal?.aborted) throw new DownloadCancelledError()
    if (Date.now() - start > LIFECYCLE_WAIT_MAX_MS) return
    await sleep(LIFECYCLE_WAIT_POLL_MS)
  }
}

/**
 * Run `performHttpDownload` with bounded retry. On a recoverable interruption
 * (mid-stream socket drop, or a dead socket after suspend/network loss) it
 * waits for the runtime to be active and re-issues the request, which resumes
 * from the on-disk partial via a Range header. No consumer-side babysitting.
 *
 * Each attempt runs on its own AbortController that is aborted either by the
 * consumer `signal` (a real cancel — terminal) or by `resume()` (a proactive
 * recovery — the in-flight socket is dead after a background, so abort and
 * range-resume immediately instead of waiting for the stall watchdog).
 */
async function performHttpDownloadWithResume(
  url: string,
  modelPath: string,
  downloadKey: string,
  requireSecureTransport: boolean,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  signal?: AbortSignal
): Promise<HttpDownloadMeta> {
  const maxRetries = DEFAULT_HTTP_DOWNLOAD_MAX_RETRIES

  let attempt = 0
  for (;;) {
    const attemptController = new AbortController()
    const forwardCancel = () => attemptController.abort(undefined)
    if (signal) {
      if (signal.aborted) attemptController.abort(undefined)
      else signal.addEventListener('abort', forwardCancel, { once: true })
    }
    // resume() → abort this attempt so it range-resumes now, not after the stall.
    const offResume = onResume(() => attemptController.abort(undefined))

    try {
      return await performHttpDownload(
        url,
        modelPath,
        downloadKey,
        requireSecureTransport,
        progressCallback,
        attemptController.signal
      )
    } catch (error) {
      // A real consumer cancel is terminal; anything else (resume abort, stall,
      // network error) is recoverable from the partial.
      if (signal?.aborted) {
        throw error instanceof DownloadCancelledError ? error : new DownloadCancelledError()
      }
      attempt++
      if (attempt > maxRetries || !isResumableTransferError(error)) throw error

      logger.warn(
        `⚠️ HTTP download interrupted (attempt ${attempt}/${maxRetries}), resuming from partial: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      await waitForLifecycleActive(signal)
      await sleep(HTTP_RETRY_BASE_DELAY_MS * attempt)
    } finally {
      if (signal) signal.removeEventListener('abort', forwardCancel)
      offResume()
    }
  }
}

/** Download to the partial path, resuming it, then verify and publish. Callers hold the lock. */
async function downloadVerifyAndPublish(
  url: string,
  finalPath: string,
  downloadKey: string,
  requireSecureTransport: boolean,
  requireChecksum: boolean,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  signal: AbortSignal,
  hooks?: DownloadHooks,
  appChecksum?: string
): Promise<void> {
  const partialPath = partialDownloadPath(finalPath)
  await fsPromises.unlink(completeMarkerPath(finalPath)).catch(() => {})
  const meta = await performHttpDownloadWithResume(
    url,
    partialPath,
    downloadKey,
    requireSecureTransport,
    progressCallback,
    signal
  )
  await verifyHttpModelFile(url, partialPath, meta.hubSha256, requireChecksum, hooks, appChecksum)
  // Unchecked sources can end early without an error, so the size must match too.
  const { size } = await fsPromises.stat(partialPath)
  await publishDownload(finalPath)
  if (size === meta.totalBytes) await markDownloadComplete(finalPath, size)
}

export interface HttpFileDownloadOptions {
  url: string
  finalPath: string
  downloadKey: string
  expectedSize: number
  expectedChecksum: string
  progressCallback?: ((progress: ModelProgressUpdate) => void) | undefined
  signal?: AbortSignal | undefined
  hooks?: DownloadHooks | undefined
}

/** Download one known file through the normal resumable HTTP path, then publish it. */
export async function downloadHttpFileToPath(options: HttpFileDownloadOptions): Promise<void> {
  const partialPath = partialDownloadPath(options.finalPath)
  await performHttpDownloadWithResume(
    options.url,
    partialPath,
    options.downloadKey,
    true,
    options.progressCallback,
    options.signal
  )

  const size = (await fsPromises.stat(partialPath)).size
  if (options.expectedSize > 0 && size !== options.expectedSize) {
    if (size > options.expectedSize) await fsPromises.unlink(partialPath).catch(() => {})
    throw new Error(
      `Downloaded file size mismatch: expected ${options.expectedSize} bytes, received ${size}`
    )
  }

  try {
    await verifyFile(partialPath, options.expectedChecksum, options.url, options.hooks)
  } catch (error) {
    await fsPromises.unlink(partialPath).catch(() => {})
    throw error
  }
  await publishDownload(options.finalPath)
}

export async function downloadModelFromHttp(
  url: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  hooks?: DownloadHooks,
  security?: DownloadSecurityOptions,
  appChecksum?: string
) {
  const filename = extractFilenameFromUrl(url)

  if (isArchiveUrl(url)) {
    assertArchiveSupported(url)
    return downloadShardedModelFromArchive(url, progressCallback, hooks, security)
  }

  const shardInfo = detectShardedModel(filename)

  if (shardInfo.isSharded && shardInfo.totalShards) {
    return downloadShardedModelFromHttp(url, progressCallback, hooks, security)
  }

  const downloadKey = createHttpDownloadKey(url)
  hooks?.onDownloadKey?.(downloadKey)
  const modelPath = getHttpModelCachePath(url)
  const { requireChecksum, requireSecureTransport } = resolveDownloadSecurity(security)

  const result = startOrJoinDownload(
    downloadKey,
    async (ctx) => {
      await using _downloadLock = await acquireDownloadLock(downloadKey, ctx.signal)
      try {
        // Check if already cached
        const cached = await validateCachedFile(modelPath, url, requireSecureTransport, ctx.signal)
        if (cached) {
          hooks?.markCacheHit?.()
          ctx.setCacheHit(true)
          try {
            const stats = await fsPromises.stat(cached)
            ctx.broadcastProgress({
              type: 'modelProgress',
              downloaded: stats.size,
              total: stats.size,
              percentage: 100,
              downloadKey
            })
          } catch (error) {
            logger.debug('Failed to get file stats for progress callback', {
              path: cached,
              error
            })
          }
          return cached
        }

        // Download the file
        hooks?.markCacheMiss?.()
        ctx.setCacheHit(false)
        await downloadVerifyAndPublish(
          url,
          modelPath,
          downloadKey,
          requireSecureTransport,
          requireChecksum,
          ctx.broadcastProgress,
          ctx.signal,
          hooks,
          appChecksum
        )

        try {
          const stats = await fsPromises.stat(modelPath)
          ctx.broadcastProgress({
            type: 'modelProgress',
            downloaded: stats.size,
            total: stats.size,
            percentage: 100,
            downloadKey
          })
        } catch (error) {
          logger.debug('Failed to get file stats for final progress update', {
            path: modelPath,
            error
          })
        }

        return modelPath
      } catch (error) {
        logger.error(
          '❌ Error downloading model:',
          error instanceof Error ? error.message : String(error)
        )

        // Check if we should delete the partial file (clearCache was requested)
        if (error instanceof DownloadCancelledError) {
          if (ctx.shouldClearCache()) {
            logger.info('🗑️ Clearing cache - deleting partial file')
            const partialPath = partialDownloadPath(modelPath)
            try {
              await fsPromises.unlink(partialPath)
              logger.info(`✅ Deleted partial file: ${partialPath}`)
            } catch (error) {
              logger.debug('Failed to delete partial file during cleanup', {
                path: partialPath,
                error
              })
            }
          } else {
            logger.info('📥 Download paused - partial file preserved for resume')
          }
        }

        const errorToThrow = error instanceof Error ? error : new Error(String(error))
        throw errorToThrow
      }
    },
    progressCallback,
    hooks?.requestBinding
  )

  return applyJoinedDownloadStats(result, hooks)
}

async function downloadShardedModelFromHttp(
  shardUrl: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  hooks?: DownloadHooks,
  security?: DownloadSecurityOptions
) {
  const config = getConfig()
  const concurrency = config.httpDownloadConcurrency ?? DEFAULT_CONCURRENCY
  const connectionTimeout = config.httpConnectionTimeoutMs ?? DEFAULT_HTTP_CONNECTION_TIMEOUT_MS
  const { requireChecksum, requireSecureTransport } = resolveDownloadSecurity(security)
  const { shardUrls: shardInfos, cacheKey } = parsePatternBasedShardUrl(shardUrl)
  const shardDir = getShardedModelCacheDir(cacheKey)
  // Shard names come from the URL, so each must stay inside the shard directory.
  const shardPaths = shardInfos.map((shard) => joinWithinBase(shardDir, shard.filename))
  const downloadKey = `http-sharded:${cacheKey}`
  hooks?.onDownloadKey?.(downloadKey)

  logger.info(`📥 HTTP sharded download: ${shardInfos.length} shards detected from ${shardUrl}`)

  const result = startOrJoinDownload(
    downloadKey,
    async (ctx) => {
      await using _downloadLock = await acquireDownloadLock(downloadKey, ctx.signal)
      try {
        // The previous holder may have cleared the cache while this one waited.
        await fsPromises.mkdir(shardDir, { recursive: true })
        const shardStates: ShardDownloadState[] = await Promise.all(
          shardInfos.map(async (shard, index) => {
            const shardPath = shardPaths[index]!
            let expectedSize = 0

            try {
              const response = await safeFetch(shard.url, {
                method: 'HEAD',
                timeoutMs: connectionTimeout,
                enforceSecureTransport: shouldEnforceSecureTransport(
                  shard.url,
                  requireSecureTransport
                ),
                signal: ctx.signal
              })
              response.body.resume()
              expectedSize = parseInt(String(response.headers['content-length'] ?? '0') || '0')
            } catch (error) {
              // A refused insecure hop is terminal; fail fast instead of logging a
              // misleading "failed to get shard size" and hitting it again on GET.
              if (error instanceof InsecureModelSourceError) throw error
              logger.warn('Failed to get shard size via HEAD request', {
                url: shard.url,
                error
              })
            }

            return {
              index,
              shard,
              shardPath,
              expectedSize,
              downloadedBytes: 0,
              isComplete: false
            }
          })
        )

        const overallTotal = shardStates.reduce((sum, s) => sum + s.expectedSize, 0)

        logger.info(
          `📏 Total size: ${overallTotal} bytes (${(overallTotal / 1024 / 1024).toFixed(2)} MB)`
        )

        const cacheChecks = await Promise.all(
          shardStates.map(async (state) => {
            const cached = await validateCachedFile(
              state.shardPath,
              state.shard.url,
              requireSecureTransport,
              ctx.signal
            )
            return { state, isCached: cached !== null }
          })
        )

        const shardsToDownload = cacheChecks.filter((c) => !c.isCached).map((c) => c.state)

        for (const check of cacheChecks) {
          if (check.isCached) {
            check.state.isComplete = true
            check.state.downloadedBytes = check.state.expectedSize
          }
        }

        logger.info(`📥 ${shardsToDownload.length} of ${shardInfos.length} shards need downloading`)

        if (shardsToDownload.length === 0) {
          hooks?.markCacheHit?.()
          ctx.setCacheHit(true)
        } else {
          hooks?.markCacheMiss?.()
          ctx.setCacheHit(false)
        }

        await downloadShardsWithConcurrency(
          shardsToDownload,
          shardStates,
          concurrency,
          ctx.signal,
          downloadKey,
          overallTotal,
          requireSecureTransport,
          ctx.broadcastProgress,
          requireChecksum,
          hooks
        )

        logger.info(`✅ All ${shardInfos.length} shards downloaded successfully`)

        return shardPaths[0]!
      } catch (error) {
        logger.error(
          '❌ Error during sharded download:',
          error instanceof Error ? error.message : String(error)
        )

        if (error instanceof DownloadCancelledError) {
          if (ctx.shouldClearCache()) {
            logger.info('🗑️ Clearing cache - deleting partial shard files')
            try {
              await fsPromises.rm(shardDir, { recursive: true, force: true })
              logger.info(`✅ Deleted shard directory: ${shardDir}`)
            } catch (cleanupError) {
              logger.debug('Failed to delete shard directory during cleanup', {
                path: shardDir,
                error: cleanupError
              })
            }
          }
        }

        throw error
      }
    },
    progressCallback,
    hooks?.requestBinding
  )

  return applyJoinedDownloadStats(result, hooks)
}

async function downloadShardedModelFromArchive(
  archiveUrl: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  hooks?: DownloadHooks,
  security?: DownloadSecurityOptions
) {
  const filename = extractFilenameFromUrl(archiveUrl)
  const sourceHash = generateShortHash(archiveUrl)
  const downloadKey = `http-archive:${sourceHash}`
  hooks?.onDownloadKey?.(downloadKey)
  const { requireChecksum, requireSecureTransport } = resolveDownloadSecurity(security)

  logger.info(`📦 HTTP archive download: ${filename}`)

  const extractDir = getShardedModelCacheDir(sourceHash)
  const archivePath = path.join(extractDir, `${sourceHash}_${filename}`)

  const result = startOrJoinDownload(
    downloadKey,
    async (ctx) => {
      await using _downloadLock = await acquireDownloadLock(downloadKey, ctx.signal)
      try {
        await fsPromises.mkdir(extractDir, { recursive: true })

        const files = await fsPromises.readdir(extractDir)
        const shardedFile = files.find((f) => detectShardedModel(String(f)).isSharded)

        if (!shardedFile) {
          hooks?.markCacheMiss?.()
          ctx.setCacheHit(false)
          return await downloadAndExtractArchive()
        }

        const shardFilename = String(shardedFile)
        if (!(await isShardedExtractionComplete(extractDir, shardFilename))) {
          logger.warn(`⚠️ Incomplete extraction found, re-downloading archive`)
          hooks?.markCacheMiss?.()
          ctx.setCacheHit(false)
          return await downloadAndExtractArchive()
        }

        const shardFilenames = generateShardFilenames(shardFilename)
        logger.info(`✅ Archive already extracted: ${extractDir}`)
        hooks?.markCacheHit?.()
        ctx.setCacheHit(true)
        ctx.broadcastProgress({
          type: 'modelProgress',
          downloaded: 1,
          total: 1,
          percentage: 100,
          downloadKey
        })
        return path.join(extractDir, shardFilenames[0]!)
      } catch (error) {
        logger.error('❌ Error downloading/extracting archive:', error)

        if (error instanceof DownloadCancelledError) {
          if (ctx.shouldClearCache()) {
            logger.info('🗑️ Clearing cache - deleting archive extract directory')
            try {
              await fsPromises.rm(extractDir, {
                recursive: true,
                force: true
              })
              logger.info(`✅ Deleted extract directory: ${extractDir}`)
            } catch (cleanupError) {
              logger.debug('Failed to delete extract directory during cleanup', {
                path: extractDir,
                error: cleanupError
              })
            }
          }
        }

        throw error
      }

      async function downloadAndExtractArchive() {
        // Verify the downloaded archive before extraction so tampered bytes
        // never reach the extractor.
        await downloadVerifyAndPublish(
          archiveUrl,
          archivePath,
          downloadKey,
          requireSecureTransport,
          requireChecksum,
          ctx.broadcastProgress,
          ctx.signal,
          hooks
        )

        logger.info(`✅ Archive downloaded, extracting to: ${extractDir}`)

        const firstShardPath = await extractAndValidateShardedArchive(
          archivePath,
          extractDir,
          ctx.signal
        )

        try {
          await fsPromises.unlink(archivePath)
          logger.info(`🗑️ Cleaned up archive file: ${archivePath}`)
        } catch (cleanupError) {
          logger.debug('Failed to delete archive file during cleanup', {
            path: archivePath,
            error: cleanupError
          })
        }

        return firstShardPath
      }
    },
    progressCallback,
    hooks?.requestBinding
  )

  return applyJoinedDownloadStats(result, hooks)
}

async function downloadShardsWithConcurrency(
  shardsToDownload: ShardDownloadState[],
  allShards: ShardDownloadState[],
  concurrency: number,
  signal: AbortSignal,
  downloadKey: string,
  overallTotal: number,
  requireSecureTransport: boolean,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  requireChecksum = false,
  hooks?: DownloadHooks
) {
  const queue = [...shardsToDownload]
  const inFlight = new Set<Promise<void>>()
  // A failed or cancelled shard stops the rest, and all settle before this
  // returns, so nothing writes after the caller releases its lock.
  const shardsController = new AbortController()
  const stopShards = () => shardsController.abort(undefined)
  signal.addEventListener('abort', stopShards, { once: true })
  const stopAndSettle = async () => {
    stopShards()
    signal.removeEventListener('abort', stopShards)
    await Promise.allSettled([...inFlight])
  }

  while (queue.length > 0 || inFlight.size > 0) {
    if (signal.aborted) {
      await stopAndSettle()
      throw new DownloadCancelledError()
    }

    while (queue.length > 0 && inFlight.size < concurrency) {
      const state = queue.shift()!

      const downloadPromise = (async () => {
        logger.info(`📥 Downloading shard ${state.index + 1}: ${state.shard.filename}`)

        await downloadVerifyAndPublish(
          state.shard.url,
          state.shardPath,
          downloadKey,
          requireSecureTransport,
          requireChecksum,
          (progress) => {
            state.downloadedBytes = progress.downloaded

            if (progressCallback) {
              const overallDownloaded = allShards.reduce((sum, s) => sum + s.downloadedBytes, 0)

              progressCallback({
                type: 'modelProgress',
                downloaded: state.downloadedBytes,
                total: state.expectedSize,
                percentage: calculatePercentage(state.downloadedBytes, state.expectedSize),
                downloadKey,
                shardInfo: {
                  currentShard: state.index + 1,
                  totalShards: allShards.length,
                  shardName: state.shard.filename,
                  overallDownloaded,
                  overallTotal,
                  overallPercentage: calculatePercentage(overallDownloaded, overallTotal)
                }
              })
            }
          },
          shardsController.signal,
          hooks
        )

        logger.info(`✅ Shard ${state.index + 1} complete: ${state.shard.filename}`)
      })().finally(() => {
        inFlight.delete(downloadPromise)
      })

      inFlight.add(downloadPromise)
    }

    if (inFlight.size > 0) {
      try {
        await Promise.race(inFlight)
      } catch (error) {
        await stopAndSettle()
        throw error
      }
    }
  }
  signal.removeEventListener('abort', stopShards)

  // Mark all downloaded shards as complete
  for (const state of shardsToDownload) {
    state.isComplete = true
    state.downloadedBytes = state.expectedSize
  }

  if (progressCallback) {
    progressCallback({
      type: 'modelProgress',
      downloaded: overallTotal,
      total: overallTotal,
      percentage: 100,
      downloadKey,
      shardInfo: {
        currentShard: allShards.length,
        totalShards: allShards.length,
        shardName: allShards[allShards.length - 1]!.shard.filename,
        overallDownloaded: overallTotal,
        overallTotal,
        overallPercentage: 100
      }
    })
  }
}
