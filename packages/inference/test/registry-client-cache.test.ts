import test from 'brittle'
import crypto from 'bare-crypto'
import fs from 'bare-fs'
import os from 'bare-os'
import Buffer from 'bare-buffer'
import path from 'bare-path'
import { AbortController } from 'bare-abort-controller'
import { downloadSingleFileFromRegistry } from '@/handlers/load-model/registry-download-utils'
import { handleDeleteCache } from '@/handlers/delete-cache'
import { downloadModelFromRegistry, reuseSidecarSetGguf } from '@/handlers/load-model/registry'
import { getCoremlBundle, getCoremlBundleDir } from '@/handlers/load-model/coreml-bundle'
import { stubClient } from './fixtures/registry-client-stub'
import {
  getShardedModelCacheDir,
  getShardPath,
  getSingleFileCachePath,
  getCompanionSetCacheDir
} from '@/utils/cache/paths'
import { generateShortHash } from '@/utils/index'
import {
  BCI_EMBEDDER,
  BCI_WINDOWED,
  QWEN3_600M_INST_Q4,
  models,
  type RegistryItem
} from '@/models/registry/index'
import {
  cancelTransfer,
  createRegistryCacheKey,
  createRegistryDownloadKey,
  startOrJoinDownload
} from '@/handlers/load-model/download-manager'
import { acquireDownloadLock } from '@/handlers/load-model/download-lock'
import { createResolveSession } from '@/handlers/load-model/resolve-session'
import { attachModelFileHolds, releaseModelFileHolds } from '@/runtime/model-file-holds'

type DownloadOptions = { signal?: { aborted: boolean }; clearBlocksOnCancel?: () => boolean }

const binding = {
  coreKey: 'a'.repeat(64),
  blockOffset: 0,
  blockLength: 1,
  byteOffset: 0,
  byteLength: 4,
  sha256: 'b'.repeat(64)
}

test('downloadSingleFileFromRegistry: clearCache reaches the client as clearBlocksOnCancel', async (t) => {
  let clearCache = false
  let seen: boolean | undefined
  const ac = new AbortController()
  const home = stubClient(t, {
    downloadBlob: async (_binding: unknown, opts: DownloadOptions) => {
      // The SDK flags clearCache on the transfer before it aborts.
      clearCache = true
      ac.abort(undefined)
      seen = opts.clearBlocksOnCancel?.()
      throw new Error('Download cancelled')
    }
  })

  await t.exception(
    downloadSingleFileFromRegistry(
      'model.gguf',
      's3',
      path.join(home, 'models', 'model.gguf'),
      'model.gguf',
      'key',
      4,
      '',
      undefined,
      ac.signal,
      binding,
      undefined,
      () => clearCache
    )
  )
  t.is(seen, true, 'client reads clearCache at cancel time')
})

test('downloadSingleFileFromRegistry: the digest the client returns decides without reading the file', async (t) => {
  const contents = Buffer.from('data')
  const good = crypto.createHash('sha-256').update(contents).digest('hex') as string
  let digest = 'c'.repeat(64)
  const home = stubClient(t, {
    downloadBlob: async (_binding: unknown, opts: { outputFile: string }) => {
      fs.writeFileSync(opts.outputFile, contents)
      return { artifact: { path: opts.outputFile, totalSize: contents.length, sha256: digest } }
    }
  })
  const modelPath = path.join(home, 'models', 'model.gguf')
  const createReadStream = fs.createReadStream
  let reads = 0
  fs.createReadStream = (...args: Parameters<typeof createReadStream>) => {
    reads++
    return createReadStream(...args)
  }
  t.teardown(() => {
    fs.createReadStream = createReadStream
  })
  const download = () =>
    downloadSingleFileFromRegistry(
      'model.gguf',
      's3',
      modelPath,
      'model.gguf',
      'key',
      contents.length,
      good,
      undefined,
      undefined,
      binding
    )

  await t.exception(download(), /checksum/i)
  t.absent(fs.existsSync(modelPath), 'a wrong digest publishes nothing')
  t.absent(fs.existsSync(`${modelPath}.part`), 'and removes the partial file')

  digest = good
  await download()
  t.ok(fs.existsSync(modelPath))
  t.is(reads, 0)
})

test('downloadModelFromRegistry: a bad cached shard is reported once', async (t) => {
  const { getEngineLogger } = await import('@/logging/index')
  const sharded = (models as readonly RegistryItem[]).find((model) => model.shardMetadata?.length)!
  const firstShard = sharded.shardMetadata![0]!
  const warnings: string[] = []
  let capturing = true
  getEngineLogger().addTransport((level, _namespace, message) => {
    if (capturing && level === 'warn' && message.includes(firstShard.filename)) {
      warnings.push(message)
    }
  })
  t.teardown(() => {
    capturing = false
  })
  stubClient(t, {
    downloadBlob: async () => {
      throw new Error('registry unreachable')
    }
  })
  const shardPath = getShardPath(generateShortHash(sharded.registryPath), firstShard.filename)
  fs.mkdirSync(path.dirname(shardPath), { recursive: true })
  fs.writeFileSync(shardPath, 'not the shard')

  await t.exception(downloadModelFromRegistry(sharded.registryPath, sharded.registrySource))
  t.is(warnings.length, 1, 'the shard is checked once per load')
})

test('downloadModelFromRegistry: a cancelled load stops checking cached shards', async (t) => {
  const { getEngineLogger } = await import('@/logging/index')
  const sharded = (models as readonly RegistryItem[]).find(
    (model) => (model.shardMetadata?.length ?? 0) >= 2
  )!
  const [firstShard, secondShard] = sharded.shardMetadata!
  const downloadKey = createRegistryDownloadKey(sharded.registrySource, sharded.registryPath)
  const checked: string[] = []
  let capturing = true
  getEngineLogger().addTransport((level, _namespace, message) => {
    if (!capturing || level !== 'warn') return
    for (const shard of [firstShard!, secondShard!]) {
      if (message.includes(shard.filename)) checked.push(shard.filename)
    }
    cancelTransfer(downloadKey)
  })
  t.teardown(() => {
    capturing = false
  })
  stubClient(t, {})
  for (const shard of [firstShard!, secondShard!]) {
    const shardPath = getShardPath(generateShortHash(sharded.registryPath), shard.filename)
    fs.mkdirSync(path.dirname(shardPath), { recursive: true })
    fs.writeFileSync(shardPath, 'not the shard')
  }

  await t.exception(downloadModelFromRegistry(sharded.registryPath, sharded.registrySource))
  await using _settled = await acquireDownloadLock(
    createRegistryCacheKey(sharded.registryPath),
    new AbortController().signal
  )
  t.alike(checked, [firstShard!.filename], 'no shard is checked after the cancel')
})

test('deleteCache({ modelSrc }): clears the catalogued blob and deletes the cached file', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })
  const modelPath = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  fs.mkdirSync(path.dirname(modelPath), { recursive: true })
  fs.writeFileSync(modelPath, 'partial')

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: QWEN3_600M_INST_Q4.src
  })

  t.is(response.success, true)
  t.alike(
    cleared.map((blob) => (blob as { blockOffset: number }).blockOffset),
    [QWEN3_600M_INST_Q4.blobBlockOffset],
    'cleared the model blob'
  )
  t.absent(fs.existsSync(modelPath), 'cached file deleted')
})

test('deleteCache({ modelSrc }): an uncatalogued model resolves its blob from the registry', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    getModel: async () => ({ blobBinding: binding }),
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: 'registry://s3/not/in/catalog.gguf'
  })

  t.is(response.success, true)
  t.alike(cleared, [binding], 'cleared the blob the registry reported')
})

// A compiled Core ML bundle the catalog does not list, as the live registry publishes it.
const BUNDLE_PATH = 'test/coreml/2026-11-24/unet.mlmodelc'
const BUNDLE_COMPONENTS = ['coremldata.bin', 'model.mil', 'weights/weight.bin']
const componentBytes = (component: string) => `bytes of ${component}`
const bundleListing = BUNDLE_COMPONENTS.map((component, index) => ({
  path: `${BUNDLE_PATH}/${component}`,
  source: 's3',
  blobBinding: {
    ...binding,
    blockOffset: index,
    byteLength: componentBytes(component).length,
    sha256: crypto.createHash('sha-256').update(componentBytes(component)).digest('hex')
  }
}))
const blockOffsets = (blobs: unknown[]) =>
  blobs.map((blob) => (blob as { blockOffset: number }).blockOffset).sort((a, b) => a - b)

test('deleteCache({ modelSrc }): a downloaded Core ML bundle leaves no files, listing or blocks', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    findModels: async () => bundleListing,
    getModel: async () => null,
    downloadBlob: async (blob: { blockOffset: number }, opts: { outputFile: string }) => {
      fs.writeFileSync(opts.outputFile, componentBytes(BUNDLE_COMPONENTS[blob.blockOffset]!))
    },
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })

  const bundleDir = await downloadModelFromRegistry(BUNDLE_PATH, 's3')
  t.is(bundleDir, getCoremlBundleDir(getCoremlBundle('s3', BUNDLE_PATH)!))
  t.ok(fs.existsSync(path.join(bundleDir, 'weights', 'weight.bin')), 'the bundle was staged')

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${BUNDLE_PATH}`
  })

  t.is(response.success, true)
  t.absent(fs.existsSync(path.dirname(bundleDir)), 'the bundle and its saved listing are gone')
  t.alike(blockOffsets(cleared), [0, 1, 2], 'cleared every component block')
})

test('deleteCache({ modelSrc }): an unfinished Core ML bundle download clears the blocks the registry lists', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    findModels: async () => bundleListing,
    getModel: async () => null,
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })
  const bundleDir = getCoremlBundleDir(getCoremlBundle('s3', BUNDLE_PATH)!)
  fs.mkdirSync(bundleDir, { recursive: true })
  fs.writeFileSync(path.join(bundleDir, 'coremldata.bin'), 'partial')

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${BUNDLE_PATH}`
  })

  t.is(response.success, true)
  t.absent(fs.existsSync(path.dirname(bundleDir)), 'the partly staged bundle is gone')
  t.alike(blockOffsets(cleared), [0, 1, 2], 'cleared the blocks kept for resume')
})

// A FLUX.2-style folder of chunk bundles, addressed with its trailing slash.
const FOLDER_PATH = 'test/coreml/2026-12-03/klein4b_512'
const FOLDER_COMPONENTS = [
  'chunk1.mlmodelc/coremldata.bin',
  'chunk1.mlmodelc/weights/weight.bin',
  'chunk2.mlmodelc/coremldata.bin',
  'chunk2.mlmodelc/weights/weight.bin'
]
const folderListing = FOLDER_COMPONENTS.map((component, index) => ({
  path: `${FOLDER_PATH}/${component}`,
  source: 's3',
  blobBinding: {
    ...binding,
    blockOffset: index,
    byteLength: componentBytes(component).length,
    sha256: crypto.createHash('sha-256').update(componentBytes(component)).digest('hex')
  }
}))

test('deleteCache({ modelSrc }): a downloaded folder of Core ML chunks leaves no files, listing or blocks', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    findModels: async () => folderListing,
    getModel: async () => null,
    downloadBlob: async (blob: { blockOffset: number }, opts: { outputFile: string }) => {
      fs.writeFileSync(opts.outputFile, componentBytes(FOLDER_COMPONENTS[blob.blockOffset]!))
    },
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })

  const folderDir = await downloadModelFromRegistry(`${FOLDER_PATH}/`, 's3')
  t.is(folderDir, getCoremlBundleDir(getCoremlBundle('s3', `${FOLDER_PATH}/`)!))
  t.is(path.basename(folderDir), 'klein4b_512', 'the loader returns the folder')
  for (const component of FOLDER_COMPONENTS) {
    t.is(
      fs.readFileSync(path.join(folderDir, component), 'utf8'),
      componentBytes(component),
      `${component} was staged in its chunk`
    )
  }

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${FOLDER_PATH}/`
  })

  t.is(response.success, true)
  t.absent(fs.existsSync(path.dirname(folderDir)), 'the folder and its saved listing are gone')
  t.alike(blockOffsets(cleared), [0, 1, 2, 3], 'cleared every chunk block')
})

test('deleteCache({ modelSrc }): a Core ML sidecar folder of a loaded model is kept until it unloads', async (t) => {
  stubClient(t, {
    findModels: async () => folderListing,
    getModel: async () => null,
    downloadBlob: async (blob: { blockOffset: number }, opts: { outputFile: string }) => {
      fs.writeFileSync(opts.outputFile, componentBytes(FOLDER_COMPONENTS[blob.blockOffset]!))
    },
    clearBlob: async () => {}
  })
  const { diffusionPlugin } = await import('@/plugins/builtin/sdcpp-generation/plugin')

  // The load handler resolves the sidecars through its session and keeps the
  // session's marks with the loaded model until it unloads.
  const session = createResolveSession({ profilingEnabled: false })
  const resolved = await diffusionPlugin.resolveConfig!(
    {
      mode: 'diffusion',
      prediction: 'flux2_flow',
      // The source a caller writes: the plugin adds the folder's trailing slash.
      coremlDiffusionModelSrc: `registry://s3/${FOLDER_PATH}`
    },
    {
      ...session.createResolveContext('registry://hf/flux-2-klein-4b.gguf', 'sdcpp-generation'),
      platform: 'darwin'
    }
  )
  const folderDir = (resolved.artifacts as Record<string, string>)['coremlDiffusionModelPath']!
  t.ok(fs.existsSync(path.join(folderDir, 'chunk1.mlmodelc', 'coremldata.bin')), 'staged')
  attachModelFileHolds('flux-coreml-model', session.takeFileHolds())
  t.teardown(() => releaseModelFileHolds('flux-coreml-model'))

  const whileLoaded = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${FOLDER_PATH}/`
  })
  t.absent(whileLoaded.success, 'refused while the model is loaded')
  t.ok(whileLoaded.error?.includes('is loaded'), whileLoaded.error)
  t.ok(fs.existsSync(path.join(folderDir, 'chunk2.mlmodelc', 'coremldata.bin')), 'nothing removed')

  releaseModelFileHolds('flux-coreml-model')
  const afterUnload = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${FOLDER_PATH}/`
  })
  t.ok(afterUnload.success, afterUnload.error)
  t.absent(fs.existsSync(folderDir), 'removed once unloaded')
})

test('downloadModelFromRegistry: a folder of Core ML chunks and a file of its name never share a download', async (t) => {
  stubClient(t, {
    findModels: async () => folderListing,
    getModel: async () => null,
    downloadBlob: async (blob: { blockOffset: number }, opts: { outputFile: string }) => {
      fs.writeFileSync(opts.outputFile, componentBytes(FOLDER_COMPONENTS[blob.blockOffset]!))
    }
  })
  const folderDir = getCoremlBundleDir(getCoremlBundle('s3', `${FOLDER_PATH}/`)!)
  const request = (kind: 'folder' | 'file') =>
    downloadModelFromRegistry(kind === 'folder' ? `${FOLDER_PATH}/` : FOLDER_PATH, 's3').then(
      (resolved) => ({ kind, resolved }),
      (error: Error) => ({ kind, error: error.message })
    )

  for (const order of [['folder', 'file'] as const, ['file', 'folder'] as const]) {
    // Both start in the same tick, so a shared key would join them.
    const results = await Promise.all(order.map(request))
    const folder = results.find((result) => result.kind === 'folder')!
    const file = results.find((result) => result.kind === 'file')!
    t.is(
      'resolved' in folder ? folder.resolved : folder.error,
      folderDir,
      `${order.join(' then ')}: the folder request stages the folder`
    )
    t.ok('error' in file, `${order.join(' then ')}: the file request does not get the folder`)
  }
})

test('deleteCache({ modelSrc }): rejects a source that is not registry://', async (t) => {
  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: 'https://example.com/m.gguf'
  })
  t.is(response.success, false)
})

test('deleteCache({ modelSrc }): an uncatalogued sharded model clears every shard', async (t) => {
  const cleared: unknown[] = []
  const shard = (n: number) => ({
    path: `x/model-0000${n}-of-00002.gguf`,
    source: 's3',
    blobBinding: { ...binding, blockOffset: n }
  })
  stubClient(t, {
    findModels: async () => [
      shard(1),
      shard(2),
      { path: 'x/model-extra-00001-of-00002.gguf', source: 's3', blobBinding: binding },
      { ...shard(1), source: 'hf' }
    ],
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })
  const registryPath = 'x/model-00001-of-00002.gguf'
  const shardDir = getShardedModelCacheDir(generateShortHash(registryPath))
  fs.writeFileSync(path.join(shardDir, 'model-00001-of-00002.gguf'), 'partial')

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${registryPath}`
  })

  t.is(response.success, true)
  t.is(cleared.length, 2, "cleared both shards and no other model's")
  t.absent(fs.existsSync(shardDir), 'shard directory deleted')
})

test('deleteCache({ modelSrc }): removes the legacy flat cache of an NMT companion set', async (t) => {
  stubClient(t, { clearBlob: async () => {} })
  const model = models.find((m) => m.name === 'BERGAMOT_AR_EN')!
  const flatFiles = model.companionSet!.files.map((file) =>
    getSingleFileCachePath(file.registryPath)
  )
  for (const file of flatFiles) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'legacy')
  }
  const setDir = getCompanionSetCacheDir(model.companionSet!.setKey)

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://${model.registrySource}/${model.registryPath}`
  })

  t.is(response.success, true)
  t.absent(
    flatFiles.some((file) => fs.existsSync(file)),
    'legacy flat files deleted'
  )
  t.absent(fs.existsSync(setDir), 'companion set directory deleted')
})

test('deleteCache({ modelSrc }): a download of the model is refused while deletion runs', async (t) => {
  let release!: () => void
  let clearing!: () => void
  const started = new Promise<void>((resolve) => (clearing = resolve))
  stubClient(t, {
    clearBlob: () => {
      clearing()
      return new Promise<void>((resolve) => (release = resolve))
    }
  })

  const deletion = handleDeleteCache({ type: 'deleteCache', modelSrc: QWEN3_600M_INST_Q4.src })
  await started

  const key = createRegistryDownloadKey(
    QWEN3_600M_INST_Q4.registrySource,
    QWEN3_600M_INST_Q4.registryPath
  )
  let downloadStarted = false
  const download = startOrJoinDownload(key, async () => {
    downloadStarted = true
    return 'path'
  })
  await t.exception(download.promise, /being deleted/)
  t.absent(downloadStarted, 'download did not start')

  release()
  t.is((await deletion).success, true)
})

test('deleteCache({ modelSrc }): a download of the same path from another source is refused', async (t) => {
  let release!: () => void
  let clearing!: () => void
  const started = new Promise<void>((resolve) => (clearing = resolve))
  stubClient(t, {
    getModel: async () => ({ blobBinding: binding }),
    clearBlob: () => {
      clearing()
      return new Promise<void>((resolve) => (release = resolve))
    }
  })

  const deletion = handleDeleteCache({
    type: 'deleteCache',
    modelSrc: 'registry://s3/review/shared-model.gguf'
  })
  await started

  let downloadStarted = false
  const download = startOrJoinDownload(
    createRegistryDownloadKey('hf', 'review/shared-model.gguf'),
    async () => {
      downloadStarted = true
      return 'path'
    }
  )
  await t.exception(download.promise, /being deleted/)
  t.absent(downloadStarted, 'download did not start')

  release()
  t.is((await deletion).success, true)
})

test('deleteCache({ modelSrc }): refused while another source downloads the same path', async (t) => {
  stubClient(t, {})
  let finish!: () => void
  const download = startOrJoinDownload(
    createRegistryDownloadKey('hf', 'review/active-model.gguf'),
    () => new Promise<string>((resolve) => (finish = () => resolve('path')))
  )

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: 'registry://s3/review/active-model.gguf'
  })
  t.is(response.success, false)
  t.ok(response.error?.includes('downloading'), 'reports the active download')

  finish()
  await download.promise
})

test('deleteCache({ modelSrc }): refused while a Core ML bundle downloads under its trailing-slash spelling', async (t) => {
  stubClient(t, {})
  let finish!: () => void
  const download = startOrJoinDownload(
    createRegistryDownloadKey('s3', `${BUNDLE_PATH}/`),
    () => new Promise<string>((resolve) => (finish = () => resolve('path')))
  )

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: `registry://s3/${BUNDLE_PATH}`
  })
  t.is(response.success, false)
  t.ok(response.error?.includes('downloading'), 'reports the active download')

  const joined = startOrJoinDownload(
    createRegistryDownloadKey('s3', BUNDLE_PATH),
    async () => 'second'
  )
  t.ok(joined.joined, 'the other spelling joins the download instead of writing the same files')

  finish()
  await download.promise
  await joined.promise
})

test('deleteCache({ modelSrc }): a model sharing a companion file cannot download during deletion', async (t) => {
  let release: (() => void) | undefined
  let clearing!: () => void
  const started = new Promise<void>((resolve) => (clearing = resolve))
  stubClient(t, {
    clearBlob: () => {
      if (release) return Promise.resolve()
      clearing()
      return new Promise<void>((resolve) => (release = resolve))
    }
  })

  const deletion = handleDeleteCache({ type: 'deleteCache', modelSrc: BCI_WINDOWED.src })
  await started

  let downloadStarted = false
  const download = startOrJoinDownload(
    createRegistryDownloadKey(BCI_EMBEDDER.registrySource, BCI_EMBEDDER.registryPath),
    async () => {
      downloadStarted = true
      return 'path'
    }
  )
  await t.exception(download.promise, /being deleted/)
  t.absent(downloadStarted, 'download did not start')

  release!()
  t.is((await deletion).success, true)
})

test('deleteCache({ modelSrc }): refused while a model sharing the file downloads', async (t) => {
  const cleared: unknown[] = []
  stubClient(t, {
    clearBlob: async (blob: unknown) => {
      cleared.push(blob)
    }
  })
  let finish!: () => void
  const download = startOrJoinDownload(
    createRegistryDownloadKey(BCI_WINDOWED.registrySource, BCI_WINDOWED.registryPath),
    () => new Promise<string>((resolve) => (finish = () => resolve('path')))
  )

  const response = await handleDeleteCache({ type: 'deleteCache', modelSrc: BCI_EMBEDDER.src })
  t.is(response.success, false)
  t.ok(response.error?.includes('downloading'), 'reports the active download')
  t.is(cleared.length, 0, 'cleared nothing')

  finish()
  await download.promise
})

test('reuseSidecarSetGguf: a complete GGUF in the Core ML set becomes the cached GGUF', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-sidecar-gguf-'))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  const bytes = Buffer.from('gguf-weights')
  const checksum = crypto.createHash('sha-256').update(bytes).digest('hex')
  const setGguf = path.join(dir, 'set-model.gguf')
  fs.writeFileSync(setGguf, bytes)

  const linked = path.join(dir, 'model.gguf')
  await reuseSidecarSetGguf(setGguf, linked, 'model.gguf', bytes.length, checksum)
  t.is(fs.statSync(linked).ino, fs.statSync(setGguf).ino, 'hard-linked, so it takes no space')

  const wrongSize = path.join(dir, 'wrong-size.gguf')
  await reuseSidecarSetGguf(setGguf, wrongSize, 'model.gguf', bytes.length + 1, checksum)
  t.absent(fs.existsSync(wrongSize), 'an incomplete set GGUF is not reused')

  const wrongHash = path.join(dir, 'wrong-hash.gguf')
  await reuseSidecarSetGguf(setGguf, wrongHash, 'model.gguf', bytes.length, 'c'.repeat(64))
  t.absent(fs.existsSync(wrongHash), 'a set GGUF with another hash is not reused')

  const stale = path.join(dir, 'stale.gguf')
  fs.writeFileSync(stale, 'older version')
  await reuseSidecarSetGguf(setGguf, stale, 'model.gguf', bytes.length, checksum)
  t.is(fs.statSync(stale).ino, fs.statSync(setGguf).ino, 'a stale cached file is replaced')

  const left = fs.readdirSync(dir).filter((name) => name.endsWith('.reuse'))
  t.alike(left, [], 'no temporary link is left behind')
})
