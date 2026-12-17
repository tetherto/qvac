import test from 'brittle'
import fs from 'bare-fs'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { deleteRegistryModelCache } from '@/handlers/load-model/registry-delete'
import {
  ChecksumConflictError,
  ChecksumUnavailableError,
  ChecksumValidationFailedError,
  DeleteCacheFailedError,
  ModelNotFoundError
} from '@/errors/index'
import {
  createRegistryDownloadKey,
  startOrJoinDownload
} from '@/handlers/load-model/download-manager'
import { models, type RegistryItem } from '@/models/registry/index'
import { resetModelLinksForTest } from '@/utils/cache/model-links'
import { sleep, useTempHome } from './fixtures/app-home'
import { stubClient } from './fixtures/registry-client-stub'

const CONTENT = Buffer.alloc(50_000)
for (let i = 0; i < CONTENT.length; i++) CONTENT[i] = i % 251
const FLIPPED = Buffer.from(CONTENT)
FLIPPED[25_000] = FLIPPED[25_000]! ^ 1

const CONTENT_SHA = crypto.createHash('sha-256').update(CONTENT).digest('hex')
const UNCATALOGUED = 'registry://content-address-test/not-in-catalog'
const BY_SHA256 = `registry://content-address-test/sha256/${CONTENT_SHA}`

function sha256Of(filePath: string): string {
  return crypto
    .createHash('sha-256')
    .update(fs.readFileSync(filePath) as Buffer)
    .digest('hex')
}

type Record = { sha256?: string; byteLength?: number }

/** A registry that delivers `bytes` through a record carrying `record`. */
function registryDelivering(
  t: Parameters<typeof stubClient>[0],
  bytes: () => Buffer,
  record?: Record
) {
  const seen = { downloads: 0 }
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      seen.downloads++
      fs.writeFileSync(options.outputFile, bytes())
      return record === undefined ? undefined : { model: { blobBinding: record } }
    }
  })
  return seen
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
    return undefined
  } catch (error) {
    return error
  }
}

test('registry: an uncatalogued path loads when the bytes match the record checksum', async (t) => {
  registryDelivering(t, () => CONTENT, { sha256: CONTENT_SHA, byteLength: CONTENT.length })
  const loaded = await resolveModelPath(`${UNCATALOGUED}/right.gguf`)
  t.is(sha256Of(loaded), CONTENT_SHA, 'the loaded file holds the right bytes')
})

test('registry: an uncatalogued path is refused when one bit differs from the record', async (t) => {
  const seen = registryDelivering(t, () => FLIPPED, {
    sha256: CONTENT_SHA,
    byteLength: CONTENT.length
  })
  const src = `${UNCATALOGUED}/flipped.gguf`
  const error = await rejection(resolveModelPath(src))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok((error as Error).message.includes(`expected ${CONTENT_SHA}`))

  await rejection(resolveModelPath(src))
  t.is(seen.downloads, 2, 'the refused file was not kept as a cached model')
})

test('registry: an uncatalogued path is refused when the file is shorter than the record', async (t) => {
  registryDelivering(t, () => Buffer.from(CONTENT.subarray(0, 30_000)), {
    sha256: CONTENT_SHA,
    byteLength: CONTENT.length
  })
  const error = await rejection(resolveModelPath(`${UNCATALOGUED}/short.gguf`))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok((error as Error).message.includes('expected 50000 bytes, got 30000 bytes'))
})

test('registry: a download with nothing to check against is refused', async (t) => {
  registryDelivering(t, () => CONTENT)
  const error = await rejection(resolveModelPath(`${UNCATALOGUED}/unchecked.gguf`))
  t.ok(error instanceof ChecksumUnavailableError, (error as Error)?.message)
  t.ok((error as Error).message.includes('pass sha256Checksum'), 'the message says what to do')
})

test('registry: an app hash still decides when the record carries none', async (t) => {
  registryDelivering(t, () => CONTENT)
  t.ok(await resolveModelPath({ src: `${UNCATALOGUED}/pinned.gguf`, sha256Checksum: CONTENT_SHA }))
})

/** A registry whose model list is `records`, and whose blobs all hold `bytes`. */
function registryHolding(
  t: Parameters<typeof stubClient>[0],
  bytes: () => Buffer,
  records: { path: string; source: string; sha256: string }[]
) {
  const seen = { downloads: 0, lookups: 0, asked: [] as string[] }
  stubClient(t, {
    findBy: async () => {
      seen.lookups++
      return records.map((record) => ({
        path: record.path,
        source: record.source,
        blobBinding: { sha256: record.sha256, byteLength: CONTENT.length }
      }))
    },
    downloadBlob: async (binding: { sha256: string }, options: { outputFile: string }) => {
      seen.downloads++
      seen.asked.push(binding.sha256)
      fs.writeFileSync(options.outputFile, bytes())
    }
  })
  return seen
}

const HELD = { path: 'some-org/some-model/model.gguf', source: 'content-address-test' }

test('checksum path: loads the record that holds these bytes, and checks its cached file', async (t) => {
  const seen = registryHolding(t, () => CONTENT, [
    { ...HELD, path: 'other/other.gguf', sha256: 'ab'.repeat(32) },
    { ...HELD, sha256: CONTENT_SHA }
  ])
  const loaded = await resolveModelPath(BY_SHA256)
  t.is(sha256Of(loaded), CONTENT_SHA, 'the loaded file holds the right bytes')
  t.alike(seen.asked, [CONTENT_SHA], 'the blob of the matching record was fetched')

  t.is(await resolveModelPath(BY_SHA256), loaded)
  t.is(seen.downloads, 1, 'the second load uses the cached file')
  t.is(seen.lookups, 1, 'and does not ask the registry')

  fs.writeFileSync(loaded, FLIPPED)
  await resolveModelPath(BY_SHA256)
  t.is(seen.downloads, 2, 'a cached file that no longer matches its path is fetched again')
  t.is(sha256Of(loaded), CONTENT_SHA)
})

test('checksum path: refuses bytes that are not the ones it names', async (t) => {
  // The record claims this checksum; the bytes behind it are different.
  const seen = registryHolding(t, () => FLIPPED, [{ ...HELD, sha256: CONTENT_SHA }])
  const error = await rejection(resolveModelPath(BY_SHA256))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
  t.ok((error as Error).message.includes(`expected ${CONTENT_SHA}`))

  await rejection(resolveModelPath(BY_SHA256))
  t.is(seen.downloads, 2, 'the refused file was not kept as a cached model')
})

test('checksum path: no record with that checksum, or only under another source, is not found', async (t) => {
  const seen = registryHolding(t, () => CONTENT, [
    { ...HELD, sha256: 'ab'.repeat(32) },
    { ...HELD, source: 'another-source', sha256: CONTENT_SHA }
  ])
  const error = await rejection(resolveModelPath(BY_SHA256))
  t.ok(error instanceof ModelNotFoundError, (error as Error)?.message)
  t.is(seen.downloads, 0)
})

test('checksum path: an app hash that disagrees with the path is refused, cached or not', async (t) => {
  const seen = registryHolding(t, () => CONTENT, [{ ...HELD, sha256: CONTENT_SHA }])
  const load = () => rejection(resolveModelPath({ src: BY_SHA256, sha256Checksum: '0'.repeat(64) }))
  t.ok((await load()) instanceof ChecksumConflictError, 'before anything is downloaded')
  t.is(seen.downloads, 0)
  await resolveModelPath(BY_SHA256)
  t.ok((await load()) instanceof ChecksumConflictError, 'and once the file is cached')
})

test('checksum path: an app hash and size that agree with the path load', async (t) => {
  registryHolding(t, () => CONTENT, [{ ...HELD, sha256: CONTENT_SHA }])
  const loaded = await resolveModelPath({
    src: BY_SHA256,
    sha256Checksum: CONTENT_SHA,
    expectedSize: CONTENT.length
  })
  t.is(sha256Of(loaded), CONTENT_SHA)
})

test('checksum path: without hard links, a change to the app copy is caught', async (t) => {
  useTempHome(t)
  const original = fs.promises.link
  fs.promises.link = (async () => {
    throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
  }) as typeof fs.promises.link
  t.teardown(() => {
    fs.promises.link = original
    resetModelLinksForTest()
  })
  registryHolding(t, () => CONTENT, [{ ...HELD, sha256: CONTENT_SHA }])
  const copy = await resolveModelPath(BY_SHA256)
  t.is(fs.statSync(copy).nlink, 1, 'the app path is a copy')

  fs.writeFileSync(copy, FLIPPED)
  // Digests are reused while size and times match.
  const hourAgo = new Date(Date.now() - 3_600_000)
  fs.utimesSync(copy, hourAgo, hourAgo)
  const error = await rejection(resolveModelPath(BY_SHA256))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
})

test('registry: a caller with no hash that joins a pinned download is checked against the record', async (t) => {
  const recordSha = 'ab'.repeat(32)
  let downloads = 0
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      downloads++
      await sleep(50)
      fs.writeFileSync(options.outputFile, CONTENT)
      return { model: { blobBinding: { sha256: recordSha, byteLength: CONTENT.length } } }
    }
  })
  const src = `${UNCATALOGUED}/joined-by-record.gguf`
  const [pinned, unpinned, sized] = await Promise.all([
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA })),
    rejection(resolveModelPath(src)),
    rejection(resolveModelPath({ src, expectedSize: CONTENT.length }))
  ])
  t.is(downloads, 1, 'one download for all three')
  t.ok(sized instanceof ChecksumValidationFailedError, 'a size does not replace the hash')
  t.is(pinned, undefined, 'the caller whose own hash matches loads')
  t.ok(unpinned instanceof ChecksumValidationFailedError, (unpinned as Error)?.message)
  t.ok((unpinned as Error)?.message.includes(`expected ${recordSha}`))
})

test('registry: a caller with no hash or size that joins a cached load downloads for itself', async (t) => {
  const seen = registryDelivering(t, () => CONTENT, {
    sha256: CONTENT_SHA,
    byteLength: CONTENT.length
  })
  const src = `${UNCATALOGUED}/joined-cached.gguf`
  const sized = { src, expectedSize: CONTENT.length }
  fs.writeFileSync(await resolveModelPath(sized), FLIPPED)
  const [, loaded] = await Promise.all([resolveModelPath(sized), resolveModelPath(src)])
  t.is(seen.downloads, 2, 'the cached file was not enough')
  t.is(sha256Of(loaded), CONTENT_SHA)
})

test('checksum path: deleting by address also clears the blocks of a stopped download', async (t) => {
  const cleared: string[] = []
  stubClient(t, {
    findBy: async () => [{ ...HELD, blobBinding: { sha256: CONTENT_SHA, byteLength: 1 } }],
    clearBlob: async (binding: { sha256: string }) => void cleared.push(binding.sha256)
  })
  await deleteRegistryModelCache(BY_SHA256)
  t.alike(cleared, [CONTENT_SHA])
})

test('registry: a caller with the right hash is not refused because the record is wrong', async (t) => {
  let downloads = 0
  stubClient(t, {
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) => {
      downloads++
      await sleep(50)
      fs.writeFileSync(options.outputFile, CONTENT)
      return { model: { blobBinding: { sha256: 'ab'.repeat(32), byteLength: CONTENT.length } } }
    }
  })
  const src = `${UNCATALOGUED}/wrong-record.gguf`
  const [first, second, pinned] = await Promise.all([
    rejection(resolveModelPath(src)),
    rejection(resolveModelPath(src)),
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
  ])
  t.ok(first instanceof ChecksumValidationFailedError, (first as Error)?.message)
  t.ok(second instanceof ChecksumValidationFailedError, (second as Error)?.message)
  t.is(pinned, undefined, 'the caller whose own hash matches loads')
  t.is(downloads, 2, 'only the caller with a hash downloads again')
})

test('registry: a right hash loads after joining callers with two different wrong ones', async (t) => {
  registryDelivering(t, () => CONTENT)
  const src = `${UNCATALOGUED}/two-wrong.gguf`
  const [one, two, right] = await Promise.all([
    rejection(resolveModelPath({ src, sha256Checksum: 'ab'.repeat(32) })),
    rejection(resolveModelPath({ src, sha256Checksum: 'cd'.repeat(32) })),
    rejection(resolveModelPath({ src, sha256Checksum: CONTENT_SHA }))
  ])
  t.ok(one instanceof ChecksumValidationFailedError, (one as Error)?.message)
  t.ok(two instanceof ChecksumValidationFailedError, (two as Error)?.message)
  t.is(right, undefined, (right as Error)?.message)
})

test('checksum path: a download of the same file blocks deletion, by path and by address', async (t) => {
  const byPath = `${UNCATALOGUED}/shared-blocks.gguf`
  const record = {
    ...HELD,
    path: 'not-in-catalog/shared-blocks.gguf',
    blobBinding: { sha256: CONTENT_SHA, byteLength: CONTENT.length }
  }
  let cleared = 0
  const deliver = async (options: { outputFile: string }) => {
    await sleep(200)
    fs.writeFileSync(options.outputFile, CONTENT)
    return { model: record }
  }
  stubClient(t, {
    findBy: async () => [record],
    getModel: async () => record,
    downloadModel: async (_path: string, _source: string, options: { outputFile: string }) =>
      deliver(options),
    downloadBlob: async (_binding: unknown, options: { outputFile: string }) => deliver(options),
    clearBlob: async () => void cleared++
  })
  for (const [loading, deleting] of [
    [byPath, BY_SHA256],
    [BY_SHA256, byPath]
  ] as const) {
    const load = resolveModelPath(loading)
    await sleep(50)
    const error = await rejection(deleteRegistryModelCache(deleting))
    t.ok(error instanceof DeleteCacheFailedError, (error as Error)?.message)
    t.is(cleared, 0, 'no block of the running download is cleared')
    t.is(sha256Of(await load), CONTENT_SHA)
  }
})

test('checksum path: deleting one shard by address is refused while its model downloads', async (t) => {
  const catalogued = (models as readonly RegistryItem[]).find(
    (model) => (model.shardMetadata?.length ?? 0) > 1
  )!
  const directory = catalogued.registryPath.slice(0, catalogued.registryPath.lastIndexOf('/') + 1)
  const cases: Array<[string, string, string]> = [
    ['catalogued', catalogued.registryPath, directory + catalogued.shardMetadata![1]!.filename],
    ['uncatalogued', 'a-org/split-00001-of-00003.gguf', 'a-org/split-00002-of-00003.gguf'],
    ['uncatalogued, named by its last shard', 'b/m-00003-of-00003.gguf', 'b/m-00002-of-00003.gguf']
  ]
  let held = ''
  let cleared = 0
  stubClient(t, {
    findBy: async () => [
      { ...HELD, path: held, blobBinding: { sha256: CONTENT_SHA, byteLength: CONTENT.length } }
    ],
    clearBlob: async () => void cleared++
  })
  for (const [name, downloading, shard] of cases) {
    held = shard
    cleared = 0
    let finish = () => {}
    const running = startOrJoinDownload(
      createRegistryDownloadKey(HELD.source, downloading),
      () => new Promise<string>((resolve) => (finish = () => resolve('done')))
    )
    const error = await rejection(deleteRegistryModelCache(BY_SHA256))
    t.ok(error instanceof DeleteCacheFailedError, `${name}: ${(error as Error)?.message}`)
    t.is(cleared, 0, `${name}: no block of the running download is cleared`)
    finish()
    await running.promise
    await deleteRegistryModelCache(BY_SHA256)
    t.is(cleared, 1, `${name}: the shard can be deleted afterwards`)
  }
})
