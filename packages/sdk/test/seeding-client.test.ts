import test from 'brittle'
import { createSeedModelCall, getSeedingStatus, stopSeeding } from '@/client/api/seeding'
import { loadModel } from '@/client/api/load-model'
import { downloadAsset } from '@/client/api/download-asset'
import { SeedingFailedError, SeedOptionRemovedError } from '@/utils/errors-server'
import { RequestValidationFailedError } from '@/utils/errors-client'
import type { Request } from '@qvac/inference/surface'

const KEY = 'ab'.repeat(32)
const registrySrc = 'registry://hf/someone/repo/resolve/abc/model.gguf'

function seedEntry(src: string, type: 'registry' | 'dedicated') {
  return {
    modelSrc: src,
    source:
      type === 'registry'
        ? { src }
        : { src: `pear://${KEY}/model.gguf`, sha256Checksum: 'c'.repeat(64), expectedSize: 42 },
    address: type === 'registry' ? { type } : { type, name: 'mine', key: KEY },
    state: 'seeding'
  }
}

function seedReply(src: string, type: 'registry' | 'dedicated') {
  const { source, address, state } = seedEntry(src, type)
  return {
    type: 'seedModel',
    success: true,
    source,
    addressType: address.type,
    ...('name' in address && { addressName: address.name, addressKey: address.key }),
    state
  }
}

test('seedModel: a registry descriptor comes back as the caller passed it', async (t) => {
  const descriptor = { src: registrySrc, sha256Checksum: 'd'.repeat(64), name: 'Mine' }
  let request: Request | undefined
  const call = createSeedModelCall({ modelSrc: descriptor }, { timeout: 5 }, (async (
    input: Request
  ) => {
    request = input
    return seedReply(registrySrc, 'registry')
  }) as never)
  t.ok(call.requestId, 'the request id is available before the call resolves')
  const result = await call
  t.is(result.modelSrc, descriptor, 'the registry source is returned unchanged')
  t.is(result.address.type, 'registry')
  t.alike(request, {
    type: 'seedModel',
    modelSrc: registrySrc,
    sha256Checksum: 'd'.repeat(64),
    requestId: call.requestId
  })
})

test('seedModel: a dedicated address returns the pear:// descriptor to hand out', async (t) => {
  let request: Request | undefined
  const result = await createSeedModelCall(
    { modelSrc: '/models/model.gguf', address: { name: 'mine' } },
    undefined,
    (async (input: Request) => {
      request = input
      return seedReply('/models/model.gguf', 'dedicated')
    }) as never
  )
  t.alike(result.modelSrc, {
    src: `pear://${KEY}/model.gguf`,
    sha256Checksum: 'c'.repeat(64),
    expectedSize: 42
  })
  t.alike(result.address, { type: 'dedicated', name: 'mine', key: KEY })
  t.alike((request as { address?: unknown }).address, { name: 'mine' })
})

test('seedModel: key material in the address is refused before any request', async (t) => {
  let sends = 0
  const send = (async () => {
    sends++
    return seedReply('/models/model.gguf', 'dedicated')
  }) as never
  for (const address of [{ name: 'mine', key: KEY }, { name: '' }, {}]) {
    await t.exception(
      createSeedModelCall({ modelSrc: '/models/model.gguf', address } as never, undefined, send),
      RequestValidationFailedError as unknown as new () => Error
    )
  }
  t.is(sends, 0)
  await t.exception(
    createSeedModelCall({ modelSrc: '/m.gguf' }, undefined, (async () => ({
      type: 'seedModel',
      success: false,
      error: 'nope'
    })) as never),
    SeedingFailedError as unknown as new () => Error
  )
})

test('stopSeeding and getSeedingStatus: one target per call, plain results', async (t) => {
  const requests: Request[] = []
  const send = (async (input: Request) => {
    requests.push(input)
    if (input.type === 'stopSeeding') return { type: 'stopSeeding', success: true, stopped: 2 }
    return {
      type: 'getSeedingStatus',
      success: true,
      enabled: false,
      owner: true,
      uploadLimitBytesPerSecond: 1048576,
      seeds: [{ ...seedEntry(registrySrc, 'registry'), state: 'paused' }]
    }
  }) as never

  t.alike(await stopSeeding({ modelSrc: { src: registrySrc } }, undefined, send), { stopped: 2 })
  await stopSeeding({ address: { name: 'mine' } }, undefined, send)
  await stopSeeding({ all: true }, undefined, send)
  t.alike(requests, [
    { type: 'stopSeeding', modelSrc: registrySrc },
    { type: 'stopSeeding', address: { name: 'mine' } },
    { type: 'stopSeeding', all: true }
  ])

  const status = await getSeedingStatus(undefined, send)
  t.is(status.enabled, false)
  t.ok(status.owner)
  t.is(status.uploadLimitBytesPerSecond, 1048576)
  t.is(status.seeds[0]?.state, 'paused')
})

test('the seed option is rejected by name before any request', async (t) => {
  const load = await loadModel({
    modelSrc: '/models/model.gguf',
    modelType: 'llm',
    seed: true
  } as never).then(
    () => undefined,
    (error: unknown) => error
  )
  t.ok(load instanceof SeedOptionRemovedError, (load as Error)?.message)
  t.ok((load as Error).message.includes('seedModel()'))

  const download = await downloadAsset({
    assetSrc: '/models/model.gguf',
    seed: false
  } as never).then(
    () => undefined,
    (error: unknown) => error
  )
  t.ok(download instanceof SeedOptionRemovedError, (download as Error)?.message)
  t.ok((download as Error).message.includes('downloadAsset()'))
})
