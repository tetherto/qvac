// Browser replacement for handlers/load-model/safe-fetch.ts. fetch() follows
// redirects itself and hides the intermediate responses, so redirect hops are
// not individually checked, and the Hub SHA-256 that native safeFetch reads
// from the Hugging Face hop is never available: hubSha256 stays undefined
// rather than trusting whatever ETag the final (CDN) response exposes.
import { Readable } from 'bare-stream'
import Buffer from 'bare-buffer'
import { isSecureDownloadUrl } from '@/utils/url-security'
import {
  DownloadCancelledError,
  InsecureModelSourceError,
  NoResponseBodyError
} from '@/errors/index'
import type { SafeFetchOptions, SafeFetchResponse } from '@/handlers/load-model/safe-fetch'
import {
  browser,
  type FetchResponse,
  type WebAbortController,
  type WebReadableStream
} from './globals'

export type { SafeFetchOptions, SafeFetchResponse }

function assertSecure(url: URL, original: string): void {
  if (!isSecureDownloadUrl(url)) {
    throw new InsecureModelSourceError(
      original,
      'plaintext HTTP is only allowed for loopback hosts'
    )
  }
}

// Destroying the stream (the caller's stall watchdog, a cancel) aborts the
// fetch at once, which also ends a read that is waiting on a silent connection.
function bodyStream(
  body: WebReadableStream | null,
  controller: WebAbortController,
  cleanup: () => void
): Readable {
  const reader = body?.getReader() ?? null
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    cleanup()
    controller.abort()
    reader?.cancel().catch(() => {})
  }
  let reading = false
  const stream: Readable = new Readable({
    read() {
      if (!reader) {
        stream.push(null)
        return
      }
      if (reading) return
      reading = true
      reader.read().then(
        (result) => {
          reading = false
          if (result.done) stream.push(null)
          else {
            const { buffer, byteOffset, byteLength } = result.value
            stream.push(Buffer.from(buffer, byteOffset, byteLength))
          }
        },
        (error: Error) => stream.destroy(error)
      )
    },
    predestroy: finish,
    destroy(_error, callback) {
      finish()
      callback(null)
    }
  })
  return stream
}

export async function safeFetch(
  input: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  const enforceSecureTransport = options.enforceSecureTransport ?? false

  let url: URL
  try {
    url = new URL(input)
  } catch (error) {
    throw new InsecureModelSourceError(input, 'invalid URL', error)
  }
  if (enforceSecureTransport) assertSecure(url, input)
  if (options.signal?.aborted) throw new DownloadCancelledError()

  const controller = new browser.AbortController()
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = options.timeoutMs === undefined ? undefined : setTimeout(onAbort, options.timeoutMs)

  let response: FetchResponse
  try {
    response = await browser.fetch(url.href, {
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      redirect: 'follow',
      // The file lands in OPFS. A partial entry in the HTTP cache would also be
      // joined with a later Range request, which fails for a compressed body.
      cache: 'no-store',
      signal: controller.signal as never
    })
  } catch (error) {
    options.signal?.removeEventListener('abort', onAbort)
    if (options.signal?.aborted) throw new DownloadCancelledError()
    if (controller.signal.aborted) {
      throw new Error(`HTTP connection timeout after ${options.timeoutMs}ms`)
    }
    throw error
  } finally {
    // The connection timeout ends with the headers. The caller's signal keeps
    // aborting the request while the body streams.
    if (timer !== undefined) clearTimeout(timer)
  }

  const finalUrl = new URL(response.url || url.href)
  try {
    if (enforceSecureTransport) assertSecure(finalUrl, input)
  } catch (error) {
    options.signal?.removeEventListener('abort', onAbort)
    controller.abort()
    throw error
  }

  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    headers[key] = value
  })
  // The browser ignores Accept-Encoding: identity and fetch() decodes the body,
  // so Content-Length counts encoded bytes the stream never yields. When CORS
  // hides the encoding, endsOnlyWhenComplete keeps the length from being checked.
  const encoding = headers['content-encoding']
  if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') {
    delete headers['content-length']
    delete headers['content-encoding']
  }

  if ((options.method ?? 'GET') === 'GET' && !response.body) {
    options.signal?.removeEventListener('abort', onAbort)
    throw new NoResponseBodyError()
  }

  return {
    status: response.status,
    statusText: response.statusText,
    headers,
    body: bodyStream(response.body, controller, () =>
      options.signal?.removeEventListener('abort', onAbort)
    ),
    finalUrl: finalUrl.href,
    redirected: response.redirected,
    endsOnlyWhenComplete: true
  }
}
