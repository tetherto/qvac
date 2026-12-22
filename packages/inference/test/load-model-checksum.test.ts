import test from 'brittle'
import http from 'bare-http1'
import fs from 'bare-fs'
import path from 'bare-path'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import {
  downloadForOwnChecksum,
  readPinnedChecksum,
  resolveModelPath,
  resolveModelPathWithStats
} from '@/handlers/load-model/resolve'
import {
  ChecksumConflictError,
  ChecksumInvalidError,
  ChecksumUnavailableError,
  ChecksumUnsupportedSourceError,
  ChecksumValidationFailedError
} from '@/errors/index'
import { QWEN3_600M_INST_Q4 } from '@/models/registry/index'
import { ERROR_CODES } from '@/schemas/errors'
import { PROFILING_KEY, type Request } from '@/schemas/index'
import { send } from '@/dispatch'
import { loadModel } from '@/api/load-model'
import { unloadModel } from '@/api/unload-model'
import { downloadAsset } from '@/api/download-asset'
import { registerPlugin, unregisterPlugin } from '@/plugins/registry'
import { resetModelLinksForTest } from '@/utils/cache/model-links'
import { sleep, useTempHome } from './fixtures/app-home'
import { makeFakePlugin } from './fixtures/fake-plugin'
import { stubClient } from './fixtures/registry-client-stub'

const CONTENT = Buffer.alloc(50_000)
for (let i = 0; i < CONTENT.length; i++) CONTENT[i] = i % 251

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha-256').update(bytes).digest('hex')
}

const CONTENT_SHA = sha256(CONTENT)
const LOCAL_BYTES = Buffer.from('local model bytes')
const LOCAL_SHA = sha256(LOCAL_BYTES)
const WRONG_SHA = '0'.repeat(64)

async function startServer(t: { teardown(fn: () => void | Promise<void>): void }) {
  let gets = 0
  const server = http.createServer((req, res) => {
    if (req.method !== 'HEAD') gets++
    res.writeHead(200, { 'content-length': String(CONTENT.length) })
    if (req.method === 'HEAD') res.end()
    else res.end(CONTENT)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.teardown(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return { base: `http://127.0.0.1:${server.address()!.port}`, gets: () => gets }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  return undefined
}

function thrown(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  return undefined
}

function pin(
  checksum: string | undefined,
  extra: Partial<Parameters<typeof readPinnedChecksum>[0]> = {}
) {
  return readPinnedChecksum({
    checksum,
    source: 'src',
    catalogChecksum: undefined,
    multiFile: false,
    ...extra
  })
}

test('readPinnedChecksum: no hash or an empty hash is no pin', (t) => {
  t.is(pin(undefined), undefined)
  t.is(pin(''), undefined)
  t.is(pin(undefined, { catalogChecksum: CONTENT_SHA }), undefined)
})

test('readPinnedChecksum: a hash that is not 64 hex characters is refused', (t) => {
  for (const value of ['abc', CONTENT_SHA.slice(1), `${CONTENT_SHA}0`, 'g'.repeat(64)]) {
    const error = thrown(() => pin(value))
    t.ok(error instanceof ChecksumInvalidError, `"${value}" is refused`)
  }
})

test('readPinnedChecksum: an upper case hash is accepted in lower case', (t) => {
  t.is(pin(CONTENT_SHA.toUpperCase()), CONTENT_SHA)
})

test('readPinnedChecksum: a catalog model must carry the catalog hash', (t) => {
  t.is(
    pin(CONTENT_SHA, { catalogChecksum: CONTENT_SHA, multiFile: true }),
    CONTENT_SHA,
    'a split catalog model with its own hash is accepted'
  )
  const error = thrown(() => pin(WRONG_SHA, { catalogChecksum: CONTENT_SHA }))
  t.ok(error instanceof ChecksumConflictError)
  t.ok((error as Error).message.includes(WRONG_SHA))
})

test('readPinnedChecksum: a hash for a model made of several files is refused', (t) => {
  const error = thrown(() => pin(CONTENT_SHA, { multiFile: true }))
  t.ok(error instanceof ChecksumUnsupportedSourceError)
})

test('resolve: a catalog model with a different hash fails before any download', async (t) => {
  useTempHome(t)
  const error = await rejection(
    resolveModelPath({ ...QWEN3_600M_INST_Q4, sha256Checksum: WRONG_SHA })
  )
  t.ok(error instanceof ChecksumConflictError)
  t.ok((error as Error).message.includes(QWEN3_600M_INST_Q4.sha256Checksum))
})

test('resolve: a malformed hash fails for a registry load', async (t) => {
  useTempHome(t)
  const error = await rejection(resolveModelPath({ ...QWEN3_600M_INST_Q4, sha256Checksum: 'abc' }))
  t.ok(error instanceof ChecksumInvalidError)
})

test('resolve: a local path loads when its hash matches', async (t) => {
  const home = useTempHome(t)
  const local = path.join(home, 'mine.gguf')
  fs.writeFileSync(local, LOCAL_BYTES)
  t.is(await resolveModelPath({ src: local, sha256Checksum: LOCAL_SHA }), local)
})

test('resolve: a local path with a different hash fails and the file stays', async (t) => {
  const home = useTempHome(t)
  const local = path.join(home, 'mine.gguf')
  fs.writeFileSync(local, LOCAL_BYTES)
  const error = await rejection(resolveModelPath({ src: local, sha256Checksum: WRONG_SHA }))
  t.ok(error instanceof ChecksumValidationFailedError)
  t.ok((error as Error).message.includes(`expected ${WRONG_SHA}, got ${LOCAL_SHA}`))
  t.ok(fs.existsSync(local), 'a file at the app path is never deleted')
})

test('resolve: a local path without a hash loads as before', async (t) => {
  const home = useTempHome(t)
  const local = path.join(home, 'mine.gguf')
  fs.writeFileSync(local, LOCAL_BYTES)
  t.is(await resolveModelPath({ src: local }), local)
  t.is(await resolveModelPath(local), local)
})

test('resolve: a hash for a split or archived local model is refused', async (t) => {
  const home = useTempHome(t)
  for (const name of ['model-00001-of-00002.gguf', 'model.tar.gz']) {
    const local = path.join(home, name)
    fs.writeFileSync(local, 'x')
    const error = await rejection(resolveModelPath({ src: local, sha256Checksum: CONTENT_SHA }))
    t.ok(error instanceof ChecksumUnsupportedSourceError, `${name} is refused`)
  }
})

test('resolve: an HTTP download loads when its hash matches', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const resolved = await resolveModelPath({
    src: `${server.base}/model.gguf`,
    sha256Checksum: CONTENT_SHA
  })
  t.is(sha256(fs.readFileSync(resolved) as Buffer), CONTENT_SHA)
})

test('downloadForOwnChecksum: a joined download refused for lacking a checksum', async (t) => {
  const joinedDownload = (attempts: { count: number }) => {
    return async (hooks: { onJoinedDownload?: () => void } | undefined) => {
      attempts.count++
      if (attempts.count === 1) {
        hooks?.onJoinedDownload?.()
        throw new ChecksumUnavailableError('https://huggingface.co/org/repo/resolve/main/m.gguf')
      }
      return '/models/m.gguf'
    }
  }

  const pinned = { count: 0 }
  const result = await downloadForOwnChecksum(CONTENT_SHA, undefined, joinedDownload(pinned))
  t.is(result, '/models/m.gguf', 'a pinned caller downloads again for itself')
  t.is(pinned.count, 2)

  const unpinned = { count: 0 }
  const error = await rejection(
    downloadForOwnChecksum(undefined, undefined, joinedDownload(unpinned))
  )
  t.ok(error instanceof ChecksumUnavailableError, 'a caller without a pin fails as before')
  t.is(unpinned.count, 1)
})

test('resolve: a pinned HTTP endpoint ending in a slash downloads as one file', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const src = `${server.base}/download/`
  const resolved = await resolveModelPath({ src, sha256Checksum: CONTENT_SHA })
  t.is(sha256(fs.readFileSync(resolved) as Buffer), CONTENT_SHA)
  const error = await rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA }))
  t.ok(error instanceof ChecksumValidationFailedError)
})

test('resolve: an HTTP download with a different hash fails and is not cached', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const error = await rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA }))
  t.ok(error instanceof ChecksumValidationFailedError)
  t.ok((error as Error).message.includes(`expected ${WRONG_SHA}, got ${CONTENT_SHA}`))

  await resolveModelPath({ src, sha256Checksum: CONTENT_SHA })
  t.is(server.gets(), 2, 'the next load downloads the file again')
})

test('resolve: a cached HTTP download is checked against a hash set later', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  await resolveModelPath(src)

  const error = await rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA }))
  t.ok(error instanceof ChecksumValidationFailedError)
  t.ok(await resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
})

test('resolve: concurrent loads of one URL, with and without a hash, share one download', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const [pinned, plain] = await Promise.all([
    resolveModelPath({ src, sha256Checksum: CONTENT_SHA }),
    resolveModelPath(src)
  ])
  t.is(pinned, plain)
  t.is(server.gets(), 1)
})

test('resolve: a wrong hash on a shared URL download fails only its own caller', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const [wrong, right, unpinned] = await Promise.all([
    rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA })),
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA })),
    rejection(resolveModelPath(src))
  ])
  t.ok(wrong instanceof ChecksumValidationFailedError, (wrong as Error)?.message)
  t.is(right, undefined, 'the caller with the right hash loads')
  t.is(unpinned, undefined, 'the caller without a hash loads')
  t.is(server.gets(), 2, 'the joined callers download once more, together')
})

test('resolve: the profile counts the time spent checking the hash after linking', async (t) => {
  const home = useTempHome(t)
  const bytes = Buffer.alloc(64 * 1024 * 1024, 7)
  const file = path.join(home, 'large.gguf')
  fs.writeFileSync(file, bytes)
  const resolved = await resolveModelPathWithStats({ src: file, sha256Checksum: sha256(bytes) })
  t.ok((resolved.downloadStats?.checksumValidationTimeMs ?? 0) > 0)
})

const FAKE_TYPE = 'checksum-fake'

function useFakePlugin(t: { teardown(fn: () => void | Promise<void>): void }) {
  registerPlugin(makeFakePlugin(FAKE_TYPE))
  t.teardown(() => {
    unregisterPlugin(FAKE_TYPE)
  })
}

function load(modelSrc: { src: string; sha256Checksum?: string }) {
  return loadModel({ modelSrc, modelType: FAKE_TYPE, modelFit: { policy: 'off' } })
}

// The SDK client marks a profiled call with this field; the engine then resolves with stats.
const PROFILED = { [PROFILING_KEY]: { enabled: true } }

async function profiledLoad(src: string, sha256Checksum: string) {
  return (await send({
    type: 'loadModel',
    modelSrc: src,
    sha256Checksum,
    modelType: FAKE_TYPE,
    modelFit: { policy: 'off' },
    ...PROFILED
  } as Request)) as { success: boolean; modelId?: string; error?: string }
}

async function profiledDownload(src: string, sha256Checksum: string) {
  return (await send({
    type: 'downloadAsset',
    assetSrc: src,
    sha256Checksum,
    ...PROFILED
  } as Request)) as { success: boolean; error?: string }
}

// Load and download failures reach the caller in the success: false envelope, so the
// public error is MODEL_LOAD_FAILED or DOWNLOAD_ASSET_FAILED carrying the engine's message.
function failed(error: unknown, expectedCode: number, ...includes: string[]): boolean {
  const { code, message } = (error ?? {}) as { code?: number; message?: string }
  return code === expectedCode && includes.every((s) => message?.includes(s))
}

test('loadModel: a malformed hash fails through the public API', async (t) => {
  const home = useTempHome(t)
  useFakePlugin(t)
  const local = path.join(home, 'mine.gguf')
  fs.writeFileSync(local, LOCAL_BYTES)
  const error = await rejection(load({ src: local, sha256Checksum: 'abc' }))
  t.ok(
    failed(error, ERROR_CODES.MODEL_LOAD_FAILED, 'must be 64 hex characters', '"abc"'),
    (error as Error)?.message
  )
})

test('loadModel: a catalog model with a different hash fails through the public API', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const error = await rejection(load({ src: QWEN3_600M_INST_Q4.src, sha256Checksum: WRONG_SHA }))
  t.ok(
    failed(error, ERROR_CODES.MODEL_LOAD_FAILED, WRONG_SHA, QWEN3_600M_INST_Q4.sha256Checksum),
    (error as Error)?.message
  )
})

test('loadModel: a local file is checked against its hash through the public API', async (t) => {
  const home = useTempHome(t)
  useFakePlugin(t)
  const local = path.join(home, 'mine.gguf')
  fs.writeFileSync(local, LOCAL_BYTES)

  const error = await rejection(load({ src: local, sha256Checksum: WRONG_SHA }))
  t.ok(
    failed(error, ERROR_CODES.MODEL_LOAD_FAILED, `expected ${WRONG_SHA}, got ${LOCAL_SHA}`),
    (error as Error)?.message
  )

  const modelId = await load({ src: local, sha256Checksum: LOCAL_SHA })
  t.ok(modelId, 'the right hash loads')
  await unloadModel({ modelId })
})

test('loadModel: an HTTP download is checked against its hash through the public API', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const error = await rejection(load({ src, sha256Checksum: WRONG_SHA }))
  t.ok(
    failed(error, ERROR_CODES.MODEL_LOAD_FAILED, `expected ${WRONG_SHA}, got ${CONTENT_SHA}`),
    (error as Error)?.message
  )

  const modelId = await load({ src, sha256Checksum: CONTENT_SHA })
  t.ok(modelId, 'the right hash loads')
  await unloadModel({ modelId })
})

async function loadTogether(sources: { src: string; sha256Checksum?: string }[]) {
  const results = await Promise.allSettled(sources.map((modelSrc) => load(modelSrc)))
  const loaded = new Set<string>()
  for (const r of results) if (r.status === 'fulfilled') loaded.add(r.value)
  for (const modelId of loaded) await unloadModel({ modelId })
  return results.map((r) => (r.status === 'rejected' ? (r.reason as unknown) : undefined))
}

test('loadModel: a wrong hash on a shared URL download fails only its own load', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const [wrong, right, unpinned] = await loadTogether([
    { src, sha256Checksum: WRONG_SHA },
    { src, sha256Checksum: CONTENT_SHA },
    { src }
  ])
  t.ok(failed(wrong, ERROR_CODES.MODEL_LOAD_FAILED, `expected ${WRONG_SHA}`), String(wrong))
  t.is(right, undefined, (right as Error)?.message)
  t.is(unpinned, undefined, (unpinned as Error)?.message)
})

test('loadModel: a wrong hash on a shared registry download fails only its own load', async (t) => {
  useFakePlugin(t)
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      await sleep(50)
      fs.writeFileSync(options.outputFile, CONTENT)
    }
  })
  const src = `${UNCATALOGUED}/public.gguf`
  const [wrong, right, unpinned] = await loadTogether([
    { src, sha256Checksum: WRONG_SHA },
    { src, sha256Checksum: CONTENT_SHA },
    { src }
  ])
  t.ok(failed(wrong, ERROR_CODES.MODEL_LOAD_FAILED, `expected ${WRONG_SHA}`), String(wrong))
  t.is(right, undefined, (right as Error)?.message)
  t.is(unpinned, undefined, (unpinned as Error)?.message)
})

test('downloadAsset: the asset is checked against its hash through the public API', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const server = await startServer(t)
  const src = `${server.base}/asset.gguf`
  const error = await rejection(downloadAsset({ assetSrc: { src, sha256Checksum: WRONG_SHA } }))
  t.ok(
    failed(error, ERROR_CODES.DOWNLOAD_ASSET_FAILED, `expected ${WRONG_SHA}, got ${CONTENT_SHA}`),
    (error as Error)?.message
  )
  t.ok(await downloadAsset({ assetSrc: { src, sha256Checksum: CONTENT_SHA } }))
})

test('loadModel: a profiled load checks a fresh and a cached file against its hash', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const mismatch = `expected ${WRONG_SHA}, got ${CONTENT_SHA}`
  const fresh = await profiledLoad(src, WRONG_SHA)
  t.ok(!fresh.success && fresh.error?.includes(mismatch), fresh.error)

  const loaded = await profiledLoad(src, CONTENT_SHA)
  t.ok(loaded.success, loaded.error)
  await unloadModel({ modelId: loaded.modelId! })
  const cached = await profiledLoad(src, WRONG_SHA)
  t.ok(!cached.success && cached.error?.includes(mismatch), cached.error)
})

test('downloadAsset: a profiled download checks a fresh and a cached asset against its hash', async (t) => {
  useTempHome(t)
  useFakePlugin(t)
  const server = await startServer(t)
  const src = `${server.base}/asset.gguf`
  const mismatch = `expected ${WRONG_SHA}, got ${CONTENT_SHA}`
  const fresh = await profiledDownload(src, WRONG_SHA)
  t.ok(!fresh.success && fresh.error?.includes(mismatch), fresh.error)

  const downloaded = await profiledDownload(src, CONTENT_SHA)
  t.ok(downloaded.success, downloaded.error)
  const cached = await profiledDownload(src, WRONG_SHA)
  t.ok(!cached.success && cached.error?.includes(mismatch), cached.error)
})

test('resolve: a pear:// catalog model with a different hash fails before any download', async (t) => {
  useTempHome(t)
  const src = `pear://${QWEN3_600M_INST_Q4.blobCoreKey}/${QWEN3_600M_INST_Q4.modelId}`
  const error = await rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA }))
  t.ok(error instanceof ChecksumConflictError, (error as Error)?.message)
  t.ok((error as Error).message.includes(QWEN3_600M_INST_Q4.sha256Checksum))
})

test('resolve: a hash on a split pear:// model outside the catalog is refused', async (t) => {
  useTempHome(t)
  const src = `pear://${'a'.repeat(64)}/model-00001-of-00002.gguf`
  const error = await rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
  t.ok(error instanceof ChecksumUnsupportedSourceError, (error as Error)?.message)
})

test('resolve: the fallback of a catalog model with its hash is checked against that hash', async (t) => {
  const unreachable = async () => {
    throw new Error('registry unreachable')
  }
  const home = stubClient(t, { downloadBlob: unreachable, downloadModel: unreachable })
  const fallback = path.join(home, 'fallback.gguf')
  fs.writeFileSync(fallback, LOCAL_BYTES)
  const error = await rejection(
    resolveModelPath(
      { ...QWEN3_600M_INST_Q4, sha256Checksum: QWEN3_600M_INST_Q4.sha256Checksum },
      undefined,
      undefined,
      undefined,
      undefined,
      fallback
    )
  )
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok(
    (error as Error).message.includes(
      `expected ${QWEN3_600M_INST_Q4.sha256Checksum}, got ${LOCAL_SHA}`
    )
  )
})

test('resolve: without hard links, a change to the app copy is caught', async (t) => {
  useTempHome(t)
  const original = fs.promises.link
  fs.promises.link = (async () => {
    throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
  }) as typeof fs.promises.link
  t.teardown(() => {
    fs.promises.link = original
    resetModelLinksForTest()
  })
  const server = await startServer(t)
  const src = `${server.base}/model.gguf`
  const copy = await resolveModelPath({ src, sha256Checksum: CONTENT_SHA })
  t.is(fs.statSync(copy).nlink, 1, 'the app path is a copy')
  t.ok(fs.existsSync(`${copy}.qvac-source`), 'the copy records its shared file')

  const changed = Buffer.from(CONTENT)
  changed[10] ^= 0xff
  fs.writeFileSync(copy, changed)
  // Digests are reused while size and times match, so a rewrite within the same
  // millisecond as the first hash would go unseen.
  const hourAgo = new Date(Date.now() - 3_600_000)
  fs.utimesSync(copy, hourAgo, hourAgo)
  const error = await rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok((error as Error).message.includes(`got ${sha256(changed)}`))
})

const UNCATALOGUED = 'registry://hf/someone/repo/resolve/abc123'

test('resolve: a hash on a split or Core ML registry model outside the catalog is refused', async (t) => {
  useTempHome(t)
  for (const name of ['model-00001-of-00002.gguf', 'Unet.mlmodelc', 'coreml/']) {
    const error = await rejection(
      resolveModelPath({ src: `${UNCATALOGUED}/${name}`, sha256Checksum: CONTENT_SHA })
    )
    t.ok(error instanceof ChecksumUnsupportedSourceError, `${name}: ${(error as Error)?.message}`)
  }
})

test('resolve: a hash on a local Core ML bundle or any directory is refused', async (t) => {
  const home = useTempHome(t)
  const bundle = path.join(home, 'Unet.mlmodelc')
  const plain = path.join(home, 'weights')
  fs.mkdirSync(bundle)
  fs.mkdirSync(plain)
  for (const src of [bundle, `${plain}/`, plain]) {
    const error = await rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
    t.ok(error instanceof ChecksumUnsupportedSourceError, `${src}: ${(error as Error)?.message}`)
  }
})

test('resolve: callers joining one registry download are each checked against their own hash', async (t) => {
  let downloads = 0
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      downloads++
      await sleep(50)
      fs.writeFileSync(options.outputFile, CONTENT)
    }
  })
  const src = `${UNCATALOGUED}/joined.gguf`
  const [right, wrong, unpinned] = await Promise.all([
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA })),
    rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA })),
    rejection(resolveModelPath(src))
  ])
  t.is(downloads, 1, 'one shared download')
  t.is(right, undefined, 'the caller with the right hash loads')
  t.is(unpinned, undefined, 'the caller without a hash loads')
  t.ok(wrong instanceof ChecksumValidationFailedError, (wrong as Error)?.message)
  t.ok((wrong as Error).message.includes(`expected ${WRONG_SHA}, got ${CONTENT_SHA}`))
})

test('resolve: a wrong hash on a cached registry file fails without a download', async (t) => {
  let downloads = 0
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      downloads++
      fs.writeFileSync(options.outputFile, CONTENT)
    }
  })
  const src = `${UNCATALOGUED}/cached.gguf`
  const expectedSize = CONTENT.length
  await resolveModelPath({ src, sha256Checksum: CONTENT_SHA, expectedSize })

  const error = await rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA, expectedSize }))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok(await resolveModelPath({ src, sha256Checksum: CONTENT_SHA, expectedSize }))
  t.is(downloads, 1, 'both later loads use the cached file')
})

test('resolve: a fresh pinned download is hashed once', async (t) => {
  useTempHome(t)
  const server = await startServer(t)
  const createReadStream = fs.createReadStream
  let reads = 0
  fs.createReadStream = (...args: Parameters<typeof createReadStream>) => {
    if (String(args[0]).includes('model.gguf')) reads++
    return createReadStream(...args)
  }
  t.teardown(() => {
    fs.createReadStream = createReadStream
  })
  await resolveModelPath({ src: `${server.base}/model.gguf`, sha256Checksum: CONTENT_SHA })
  t.is(reads, 1, 'the check after linking reuses the download check')
})

test('resolve: a wrong hash on a shared registry download fails only its own caller', async (t) => {
  let downloads = 0
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      downloads++
      await sleep(50)
      fs.writeFileSync(options.outputFile, CONTENT)
    }
  })
  const src = `${UNCATALOGUED}/joined.gguf`
  const [wrong, right, unpinned] = await Promise.all([
    rejection(resolveModelPath({ src, sha256Checksum: WRONG_SHA })),
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA })),
    rejection(resolveModelPath(src))
  ])
  t.ok(wrong instanceof ChecksumValidationFailedError, (wrong as Error)?.message)
  t.is(right, undefined, 'the caller with the right hash loads')
  t.is(unpinned, undefined, 'the caller without a hash loads')
  t.is(downloads, 2, 'the joined callers download once more, together')
})
