import test from 'brittle'
import http from 'bare-http1'
import fs from 'bare-fs'
import path from 'bare-path'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import AbortController from 'bare-abort-controller'
import {
  downloadHttpFileToPath,
  downloadModelFromHttp,
  transferEndedEarly,
  parseContentRange,
  isResumableTransferError,
  isStorageFullError
} from '@/handlers/load-model/http'
import { partialDownloadPath } from '@/handlers/load-model/download-lock'
import {
  ChecksumUnavailableError,
  ChecksumValidationFailedError,
  DownloadCancelledError,
  HTTPError,
  InsecureModelSourceError,
  PartialDownloadOfflineError
} from '@/errors/index'
import { unloadModel } from '@/plugins/ops/unload-model'
import { registerModel, unregisterModel } from '@/runtime/model-registry'
import { ModelType } from '@/schemas/index'
import { completeMarkerPath } from '@/utils/cache/paths'
import { useTestCacheDir } from './fixtures/test-cache'

// Deterministic, offline coverage of the hand-rolled download client driving the
// real http.ts path (redirect walk -> pipe-to-file, and Range/206 resume) over a
// loopback bare-http1 server. Loopback plaintext is allowed, so no TLS is needed;
// the actual bare-https/TLS path is covered by the real Hugging Face e2e.

const CONTENT = Buffer.alloc(200_000)
for (let i = 0; i < CONTENT.length; i++) CONTENT[i] = i % 251

function bytesEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

interface Server {
  base: string
  served206: () => boolean
  requestedRange: () => boolean
  shortRangeRequests: () => number
  served416: () => boolean
  // Requests answered with the whole file by the default route.
  fullRequests: () => number
  rangeRequests: () => number
  headRequests: () => number
  close: () => Promise<void>
}

async function startServer(onUnansweredHead?: () => void): Promise<Server> {
  let sent206 = false
  let sawRange = false
  let shortRangeRequests = 0
  let sent416 = false
  let fullRequests = 0
  let rangeRequests = 0
  let headRequests = 0
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (req.method === 'HEAD') headRequests++
    if (url === '/redirect') {
      res.writeHead(302, { location: '/model.gguf' })
      res.end()
      return
    }
    if (req.method === 'HEAD' && url === '/unstated-416-refused.bin') {
      res.writeHead(405)
      res.end()
      return
    }
    if (req.method === 'HEAD' && url === '/unstated-416-dropped.bin') {
      req.socket?.destroy()
      return
    }
    if (req.method === 'HEAD' && url === '/unstated-416-unanswered.bin') {
      onUnansweredHead?.()
      return
    }
    if (
      req.method === 'HEAD' &&
      (url === '/head-unsized.bin' || url === '/unstated-416-unsized.bin')
    ) {
      // A HEAD with no size never matches the cache, so the client re-requests with a Range.
      res.writeHead(200)
      res.end()
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': String(CONTENT.length) })
      res.end()
      return
    }
    if (url === '/unsized.bin') {
      // No content-length, so the client can't tell a whole body from a cut one.
      res.writeHead(200)
      res.write(CONTENT)
      res.end()
      return
    }
    const range = req.headers['range']
    if (range !== undefined) {
      sawRange = true
      rangeRequests++
    }
    if (url === '/ignore-range') {
      res.writeHead(200, { 'content-length': String(CONTENT.length) })
      res.end(CONTENT)
      return
    }
    if (url === '/short-range-once' && range !== undefined) {
      shortRangeRequests++
      const match = /bytes=(\d+)-/.exec(String(range))
      const start = match && match[1] ? parseInt(match[1]) : 0
      // The first reply ends cleanly at half of what is left: its Content-Range
      // still names the whole file, so the transfer is short of its total.
      const end = shortRangeRequests === 1 ? start + (CONTENT.length - start) / 2 : CONTENT.length
      res.writeHead(206, {
        'content-range': `bytes ${start}-${end - 1}/${CONTENT.length}`,
        'content-length': String(end - start)
      })
      res.end(CONTENT.subarray(start, end))
      return
    }
    if (url === '/capped-range' && range !== undefined) {
      // A cross-origin browser sees no Content-Range, and this range stops short.
      const start = parseInt(/bytes=(\d+)-/.exec(String(range))![1]!)
      const end = start + (CONTENT.length - start) / 2
      res.writeHead(206, { 'content-length': String(end - start) })
      res.end(CONTENT.subarray(start, end))
      return
    }
    if (url === '/unknown-total-range' && range !== undefined) {
      // The start matches, but `*` does not say where the file ends, and this range stops short.
      const start = parseInt(/bytes=(\d+)-/.exec(String(range))![1]!)
      const end = start + (CONTENT.length - start) / 2
      res.writeHead(206, {
        'content-range': `bytes ${start}-${end - 1}/*`,
        'content-length': String(end - start)
      })
      res.end(CONTENT.subarray(start, end))
      return
    }
    if (url === '/always-partial.gguf') {
      // A 206 even to a request for the whole file.
      res.writeHead(206, { 'content-length': String(CONTENT.length) })
      res.end(CONTENT)
      return
    }
    if (url === '/zero-total-range' && range !== undefined) {
      // A start that matches, with a total no file can have.
      const start = parseInt(/bytes=(\d+)-/.exec(String(range))![1]!)
      res.writeHead(206, {
        'content-range': `bytes ${start}-${start + 9}/0`,
        'content-length': '10'
      })
      res.end(CONTENT.subarray(start, start + 10))
      return
    }
    if (url === '/wrong-start-range' && range !== undefined) {
      // A range that starts at the beginning, not where the partial ends.
      res.writeHead(206, {
        'content-range': `bytes 0-${CONTENT.length - 1}/${CONTENT.length}`,
        'content-length': String(CONTENT.length)
      })
      res.end(CONTENT)
      return
    }
    if (url === '/slow-cancel' && range === undefined) {
      res.writeHead(200, { 'content-length': String(CONTENT.length) })
      res.write(CONTENT.subarray(0, CONTENT.length / 2))
      setTimeout(() => res.end(CONTENT.subarray(CONTENT.length / 2)), 100)
      return
    }
    if (range !== undefined) {
      const match = /bytes=(\d+)-/.exec(String(range))
      const start = match && match[1] ? parseInt(match[1]) : 0
      if (start >= CONTENT.length) {
        sent416 = true
        // Hugging Face's CDN and Apache send no Content-Range with a 416.
        if (url.startsWith('/unstated-416')) res.writeHead(416)
        else res.writeHead(416, { 'content-range': `bytes */${CONTENT.length}` })
        res.end()
        return
      }
      const chunk = CONTENT.subarray(start)
      sent206 = true
      res.writeHead(206, {
        'content-range': `bytes ${start}-${CONTENT.length - 1}/${CONTENT.length}`,
        'content-length': String(chunk.length)
      })
      res.end(chunk)
      return
    }
    fullRequests++
    res.writeHead(200, { 'content-length': String(CONTENT.length) })
    res.end(CONTENT)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address()!
  return {
    base: `http://127.0.0.1:${port}`,
    served206: () => sent206,
    requestedRange: () => sawRange,
    shortRangeRequests: () => shortRangeRequests,
    served416: () => sent416,
    fullRequests: () => fullRequests,
    rangeRequests: () => rangeRequests,
    headRequests: () => headRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function sha256(bytes: Uint8Array): string {
  const hash = crypto.createHash('sha-256')
  hash.update(Buffer.from(bytes))
  return hash.digest('hex')
}

test('downloadModelFromHttp: follows a redirect and streams the body to disk intact', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const modelPath = await downloadModelFromHttp(`${server.base}/redirect`)
  t.ok(
    bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT),
    'downloaded bytes match the served content'
  )
})

test('downloadModelFromHttp: resumes a partial download via a Range/206 request', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/range-model.gguf`
  const modelPath = await downloadModelFromHttp(url)

  // An interrupted download's partial forces a Range request answered with 206.
  fs.rmSync(modelPath)
  fs.writeFileSync(partialDownloadPath(modelPath), CONTENT.subarray(0, CONTENT.length / 2))
  const resumedPath = await downloadModelFromHttp(url)

  t.ok(server.served206(), 'server answered a Range request with 206')
  t.ok(
    bytesEqual(fs.readFileSync(resumedPath) as Buffer, CONTENT),
    'resumed file is complete and correct'
  )
  t.absent(fs.existsSync(partialDownloadPath(modelPath)), 'the partial file was moved into place')
})

test('downloadModelFromHttp: replaces a partial when the server ignores Range with 200', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/ignore-range`
  const modelPath = await downloadModelFromHttp(url)
  fs.rmSync(modelPath)
  fs.writeFileSync(partialDownloadPath(modelPath), CONTENT.subarray(0, CONTENT.length / 2))
  await downloadModelFromHttp(url)

  t.ok(server.requestedRange(), 'the existing partial caused a Range request')
  t.ok(
    bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT),
    'the 200 body replaced the partial'
  )
})

test('downloadModelFromHttp: resumes a range reply that ends short of its total instead of publishing it', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/short-range-once`
  const modelPath = await downloadModelFromHttp(url)
  fs.rmSync(modelPath)
  fs.writeFileSync(partialDownloadPath(modelPath), CONTENT.subarray(0, 50_000))
  await downloadModelFromHttp(url)

  t.is(server.shortRangeRequests(), 2, 'the short reply was resumed with a second range request')
  t.ok(bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT), 'the whole file was published')
})

for (const [route, what] of [
  ['/capped-range', 'without a Content-Range'],
  ['/wrong-start-range', 'starting elsewhere than the partial ends'],
  ['/unknown-total-range', 'with an unknown total'],
  ['/zero-total-range', 'with an impossible total']
] as const) {
  test(`downloadModelFromHttp: a range reply ${what} restarts the download from the first byte`, async (t) => {
    const cacheDir = useTestCacheDir()
    fs.rmSync(cacheDir, { recursive: true, force: true })
    const server = await startServer()
    t.teardown(async () => {
      await server.close()
      fs.rmSync(cacheDir, { recursive: true, force: true })
    })

    const url = `${server.base}${route}`
    const modelPath = await downloadModelFromHttp(url)
    fs.rmSync(modelPath)
    fs.writeFileSync(partialDownloadPath(modelPath), CONTENT.subarray(0, 50_000))
    await downloadModelFromHttp(url)

    t.ok(server.requestedRange(), 'the partial caused a Range request')
    t.ok(bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT), 'the whole file was published')
    t.absent(fs.existsSync(partialDownloadPath(modelPath)))
  })
}

test('downloadModelFromHttp: a 206 to a request for the whole file fails instead of looping', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })
  await t.exception(downloadModelFromHttp(`${server.base}/always-partial.gguf`), /206|Partial/)
})

test('parseContentRange: reads the start and total of a byte range only', (t) => {
  t.alike(parseContentRange('bytes 100-199/200'), { start: 100, total: 200 })
  t.alike(parseContentRange('Bytes 100-199/200'), { start: 100, total: 200 }, 'units ignore case')
  t.is(parseContentRange(undefined), null)
  t.is(parseContentRange('bytes */200'), null)
  t.is(parseContentRange('bytes 100-199/*'), null, 'an unknown total cannot be checked')
  t.is(parseContentRange('bytes 100-109/0'), null, 'a total of zero')
  t.is(parseContentRange('bytes 100-199/150'), null, 'a range past the total')
  t.is(parseContentRange('bytes 200-100/300'), null, 'a range that ends before it starts')
  t.is(parseContentRange('bytes 0-1/99999999999999999999'), null, 'a total beyond safe integers')
})

test('downloadHttpFileToPath: resumes a range reply that ends short of its declared total', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const finalPath = path.join(cacheDir, 'short-range.gguf')
  fs.writeFileSync(partialDownloadPath(finalPath), CONTENT.subarray(0, 50_000))
  await downloadHttpFileToPath({
    url: `${server.base}/short-range-once`,
    finalPath,
    downloadKey: 'short-range',
    expectedSize: CONTENT.length,
    expectedChecksum: sha256(CONTENT)
  })

  t.is(server.shortRangeRequests(), 2, 'the short reply was resumed with a second range request')
  t.ok(
    bytesEqual(fs.readFileSync(finalPath) as Buffer, CONTENT),
    'only the verified file was published'
  )
})

test('downloadHttpFileToPath: rejects an invalid digest and publishes nothing', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const finalPath = path.join(cacheDir, 'invalid-digest.gguf')
  let error: unknown
  try {
    await downloadHttpFileToPath({
      url: `${server.base}/model.gguf`,
      finalPath,
      downloadKey: 'invalid-digest',
      expectedSize: CONTENT.length,
      expectedChecksum: '0'.repeat(64)
    })
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof ChecksumValidationFailedError, 'the digest mismatch is typed')
  t.absent(fs.existsSync(finalPath), 'the rejected file was never published')
  t.absent(fs.existsSync(partialDownloadPath(finalPath)), 'the rejected partial was deleted')
})

test('downloadHttpFileToPath: cancellation publishes nothing and a later call resumes', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const finalPath = path.join(cacheDir, 'cancel-resume.gguf')
  const controller = new AbortController()
  let cancelled = false
  await t.exception(
    downloadHttpFileToPath({
      url: `${server.base}/slow-cancel`,
      finalPath,
      downloadKey: 'cancel-resume',
      expectedSize: CONTENT.length,
      expectedChecksum: sha256(CONTENT),
      signal: controller.signal,
      progressCallback: () => {
        if (cancelled) return
        cancelled = true
        // Cancel once the first bytes are on disk, so there is a partial to resume.
        const partial = partialDownloadPath(finalPath)
        const abortOnceWritten = () => {
          if (fs.existsSync(partial) && fs.statSync(partial).size > 0) controller.abort(undefined)
          else setTimeout(abortOnceWritten, 1)
        }
        abortOnceWritten()
      }
    }),
    DownloadCancelledError
  )
  t.absent(fs.existsSync(finalPath), 'a cancelled partial is not published')

  await downloadHttpFileToPath({
    url: `${server.base}/slow-cancel`,
    finalPath,
    downloadKey: 'cancel-resume',
    expectedSize: CONTENT.length,
    expectedChecksum: sha256(CONTENT)
  })
  t.ok(server.requestedRange(), 'the later call resumed from the cancelled partial')
  t.ok(bytesEqual(fs.readFileSync(finalPath) as Buffer, CONTENT))
})

test('downloadHttpFileToPath: streams, verifies, and publishes 20 times in one process', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  for (let iteration = 0; iteration < 20; iteration++) {
    const finalPath = path.join(cacheDir, `stress-${iteration}.gguf`)
    await downloadHttpFileToPath({
      url: `${server.base}/model.gguf`,
      finalPath,
      downloadKey: `stress-${iteration}`,
      expectedSize: CONTENT.length,
      expectedChecksum: sha256(CONTENT)
    })
    t.ok(bytesEqual(fs.readFileSync(finalPath) as Buffer, CONTENT))
    t.absent(fs.existsSync(partialDownloadPath(finalPath)))
  }
})

test('downloadModelFromHttp: offline with only a partial download fails as an offline partial', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const server = await startServer()
  const url = `${server.base}/offline-model.gguf`
  const modelPath = await downloadModelFromHttp(url)
  await server.close()

  // An interrupted download left only its partial, and the server is gone.
  fs.rmSync(modelPath)
  const partial = CONTENT.subarray(0, CONTENT.length / 2)
  fs.writeFileSync(partialDownloadPath(modelPath), partial)

  let error: unknown
  try {
    await downloadModelFromHttp(url)
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof PartialDownloadOfflineError, 'fails as an offline partial download')
  t.is(
    fs.statSync(partialDownloadPath(modelPath)).size,
    partial.length,
    'the partial is kept for a later resume'
  )
})

test('downloadModelFromHttp: replaces an incomplete file at the model path instead of appending', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/in-place-model.gguf`
  const modelPath = await downloadModelFromHttp(url)

  // A half file at the model path may be an older SDK's download in progress;
  // appending to it corrupted shared caches, so it is replaced instead.
  fs.writeFileSync(modelPath, CONTENT.subarray(0, CONTENT.length / 2))
  const replacedPath = await downloadModelFromHttp(url)

  t.absent(server.served206(), 'no Range request was made against the in-place file')
  t.ok(
    bytesEqual(fs.readFileSync(replacedPath) as Buffer, CONTENT),
    'the model path now holds the complete file'
  )
})

test('downloadModelFromHttp: serves a finished non-GGUF download from cache when offline', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  // CONTENT has no GGUF header, like a whisper.cpp .bin.
  const url = `${server.base}/ggml-model.bin`
  const modelPath = await downloadModelFromHttp(url)
  await server.close()

  t.is(await downloadModelFromHttp(url), modelPath, 'offline load uses the cached file')
})

test('downloadModelFromHttp: an offline partial is still refused', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/ggml-partial.bin`
  const modelPath = await downloadModelFromHttp(url)
  await server.close()
  fs.writeFileSync(modelPath, CONTENT.subarray(0, CONTENT.length / 2))

  await t.exception(() => downloadModelFromHttp(url), /Cannot resume partial download/)
})

test('downloadModelFromHttp: a download of unknown size is not trusted offline', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/unsized.bin`
  await downloadModelFromHttp(url)
  await server.close()

  await t.exception(() => downloadModelFromHttp(url), /Cannot resume partial download/)
})

test('downloadModelFromHttp: an unmarked cache is marked on an online load, then loads offline', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/ggml-legacy.bin`
  const modelPath = await downloadModelFromHttp(url)
  // A file cached before the marker existed.
  fs.rmSync(completeMarkerPath(modelPath))

  await downloadModelFromHttp(url)
  t.ok(fs.existsSync(completeMarkerPath(modelPath)), 'the online size check wrote the marker')
  await server.close()

  t.is(await downloadModelFromHttp(url), modelPath, 'offline load uses the cached file')
})

test('downloadModelFromHttp: a 416 for the whole file marks it complete', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/ggml-whole-part.bin`
  const modelPath = await downloadModelFromHttp(url)
  // A download stopped before publish: the whole file is still in the partial.
  fs.renameSync(modelPath, partialDownloadPath(modelPath))
  fs.rmSync(completeMarkerPath(modelPath))

  // The Range starts past the end, so the server answers 416.
  await downloadModelFromHttp(url)
  t.ok(server.served416(), 'the server answered 416')
  t.ok(fs.existsSync(completeMarkerPath(modelPath)), 'the 416 load wrote the marker')
  await server.close()

  t.is(await downloadModelFromHttp(url), modelPath, 'offline load uses the cached file')
})

test('downloadModelFromHttp: an empty cache is not marked when HEAD gives no size', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/head-unsized.bin`
  const modelPath = await downloadModelFromHttp(url)
  // An empty file an older SDK left at the model path.
  fs.writeFileSync(modelPath, Buffer.alloc(0))
  fs.rmSync(completeMarkerPath(modelPath))

  await downloadModelFromHttp(url)
  t.ok(
    bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT),
    'the empty file was downloaded again'
  )
  t.is(
    fs.readFileSync(completeMarkerPath(modelPath), 'utf8'),
    String(CONTENT.length),
    'the marker has the real size'
  )
  await server.close()
})

test('downloadModelFromHttp: an empty file with a 0 marker is not used offline', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const url = `${server.base}/head-unsized.bin`
  const modelPath = await downloadModelFromHttp(url)
  // A marker some older build wrote for an empty file.
  fs.writeFileSync(modelPath, Buffer.alloc(0))
  fs.writeFileSync(completeMarkerPath(modelPath), '0')
  await server.close()

  await t.exception(() => downloadModelFromHttp(url))
})

test('downloadModelFromHttp: a 416 for a file longer than the server has is downloaded again', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/ggml-long.bin`
  const modelPath = await downloadModelFromHttp(url)
  fs.rmSync(modelPath)
  fs.rmSync(completeMarkerPath(modelPath))
  fs.writeFileSync(partialDownloadPath(modelPath), Buffer.concat([CONTENT, Buffer.alloc(10)]))

  await downloadModelFromHttp(url)
  t.ok(server.served416(), 'the server answered 416')
  t.ok(bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT), 'the file matches the server')
  t.ok(fs.existsSync(completeMarkerPath(modelPath)), 'the new download wrote the marker')
})

test('downloadModelFromHttp: a 416 with no size replaces a longer partial', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/unstated-416.bin`
  const modelPath = await downloadModelFromHttp(url)
  fs.rmSync(modelPath)
  fs.rmSync(completeMarkerPath(modelPath))
  fs.writeFileSync(partialDownloadPath(modelPath), Buffer.concat([CONTENT, Buffer.alloc(10)]))

  await downloadModelFromHttp(url)
  t.ok(server.served416(), 'the server answered 416')
  t.ok(bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT), 'the file matches the server')
})

test('downloadModelFromHttp: a 416 with no size keeps a whole partial', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const url = `${server.base}/unstated-416.bin`
  const modelPath = await downloadModelFromHttp(url)
  fs.renameSync(modelPath, partialDownloadPath(modelPath))
  fs.rmSync(completeMarkerPath(modelPath))

  await downloadModelFromHttp(url)
  t.ok(server.served416(), 'the server answered 416')
  t.is(server.fullRequests(), 1, 'the whole file was fetched only the first time')
  t.ok(fs.existsSync(completeMarkerPath(modelPath)), 'the size from HEAD wrote the marker')
})

for (const reply of ['refused', 'unsized']) {
  test(`downloadModelFromHttp: a 416 with no size and an ${reply} HEAD publishes a whole partial unmarked`, async (t) => {
    const cacheDir = useTestCacheDir()
    fs.rmSync(cacheDir, { recursive: true, force: true })
    const server = await startServer()
    t.teardown(async () => {
      await server.close()
      fs.rmSync(cacheDir, { recursive: true, force: true })
    })

    const url = `${server.base}/unstated-416-${reply}.bin`
    const modelPath = await downloadModelFromHttp(url)
    fs.renameSync(modelPath, partialDownloadPath(modelPath))
    fs.rmSync(completeMarkerPath(modelPath))

    await downloadModelFromHttp(url)
    t.ok(server.served416(), 'the server answered 416')
    t.is(server.fullRequests(), 1, 'the whole file was fetched only the first time')
    t.ok(bytesEqual(fs.readFileSync(modelPath) as Buffer, CONTENT), 'the partial was published')
    t.absent(fs.existsSync(completeMarkerPath(modelPath)), 'no marker for an unconfirmed size')
  })
}

test('downloadHttpFileToPath: a 416 with no size publishes a whole partial when HEAD fails', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const finalPath = path.join(cacheDir, 'dropped-head.gguf')
  fs.writeFileSync(partialDownloadPath(finalPath), CONTENT)
  await downloadHttpFileToPath({
    url: `${server.base}/unstated-416-dropped.bin`,
    finalPath,
    downloadKey: 'dropped-head',
    expectedSize: CONTENT.length,
    expectedChecksum: sha256(CONTENT)
  })

  t.is(server.rangeRequests(), 1, 'the download was not retried')
  t.is(server.headRequests(), 1, 'the size was asked for once')
  t.ok(bytesEqual(fs.readFileSync(finalPath) as Buffer, CONTENT), 'the partial was published')
})

test('downloadHttpFileToPath: a cancel during the HEAD after a 416 publishes nothing', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const controller = new AbortController()
  const server = await startServer(() => controller.abort(undefined))
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const finalPath = path.join(cacheDir, 'cancelled-head.gguf')
  fs.writeFileSync(partialDownloadPath(finalPath), CONTENT)
  await t.exception(
    downloadHttpFileToPath({
      url: `${server.base}/unstated-416-unanswered.bin`,
      finalPath,
      downloadKey: 'cancelled-head',
      expectedSize: CONTENT.length,
      expectedChecksum: sha256(CONTENT),
      signal: controller.signal
    }),
    DownloadCancelledError
  )
  t.absent(fs.existsSync(finalPath), 'a cancelled partial is not published')
})

test('unloadModel: clearStorage removes the complete marker with the model', async (t) => {
  const cacheDir = useTestCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })
  const server = await startServer()
  t.teardown(async () => {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const modelPath = await downloadModelFromHttp(`${server.base}/ggml-cleared.bin`)
  t.ok(fs.existsSync(completeMarkerPath(modelPath)), 'the download wrote the marker')

  const modelId = 'test-clear-storage-marker'
  registerModel(modelId, {
    model: { unload: async () => {} },
    path: modelPath,
    config: {},
    modelType: ModelType.whispercppTranscription
  } as never)
  t.teardown(() => unregisterModel(modelId))

  await unloadModel({ modelId, clearStorage: true })
  t.absent(fs.existsSync(modelPath), 'the model file is gone')
  t.absent(fs.existsSync(completeMarkerPath(modelPath)), 'and so is its marker')
})

test('isResumableTransferError: integrity and insecure failures are terminal, transient network errors resume', (t) => {
  // A verification failure must never resume — resuming would range-append onto
  // already-rejected bytes.
  t.absent(isResumableTransferError(new ChecksumValidationFailedError('u')))
  t.absent(isResumableTransferError(new ChecksumUnavailableError('u')))
  t.absent(isResumableTransferError(new InsecureModelSourceError('u', 'r')))
  // A real HTTP status is terminal; a connection failure (status 0) resumes.
  t.absent(isResumableTransferError(new HTTPError(404, 'Not Found')))
  t.ok(isResumableTransferError(new HTTPError(0, 'Connection failed')))
  t.ok(isResumableTransferError(new Error('socket hang up')))
  // Full storage stays full; retrying only downloads again.
  const quota = new Error('storage')
  quota.name = 'QuotaExceededError'
  t.absent(isResumableTransferError(quota), 'a full quota')
  const diskFull = Object.assign(new Error('ENOSPC: no space left on device, write'), {
    code: 'ENOSPC'
  })
  t.absent(isResumableTransferError(diskFull), 'a full disk')
  const rocksdbFull = new Error('Batch was not applied', {
    cause: new Error('IO error: No space left on device')
  })
  t.ok(isStorageFullError(rocksdbFull), 'a full disk in an error cause')
  t.ok(isStorageFullError(new Error('There is not enough space on the disk.')), 'Windows wording')
  t.ok(isStorageFullError(new Error('Disc quota exceeded')), 'BSD quota wording')
  // OPFS reports a file another writer holds this way; that holder lets go.
  const locked = new Error('locked')
  locked.name = 'NoModificationAllowedError'
  t.ok(isResumableTransferError(locked), 'a file locked by another writer')
})

test('transferEndedEarly: only a 206 is measured against its total', (t) => {
  t.absent(transferEndedEarly({ status: 200 }, 100, 50), 'a cut 200 errors instead of ending')
  t.absent(
    transferEndedEarly({ status: 200 }, 51, 16384),
    'a decoded browser body is not measured against an encoded length'
  )
  t.ok(transferEndedEarly({ status: 206 }, 200000, 125000), 'a 206 short of its total')
  t.absent(transferEndedEarly({ status: 206 }, 200000, 200000))
  t.absent(transferEndedEarly({ status: 206 }, 0, 50), 'no total, nothing to measure')
  t.ok(transferEndedEarly({ status: 206 }, 200000, 125000))
})
