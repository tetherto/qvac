import test from 'brittle'
import fs from 'bare-fs'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import {
  ChecksumUnavailableError,
  ChecksumValidationFailedError,
  ModelNotFoundError
} from '@/errors/index'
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

test('checksum path: an app hash that disagrees with the path is refused', async (t) => {
  registryHolding(t, () => CONTENT, [{ ...HELD, sha256: CONTENT_SHA }])
  const error = await rejection(
    resolveModelPath({ src: BY_SHA256, sha256Checksum: '0'.repeat(64) })
  )
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)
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
