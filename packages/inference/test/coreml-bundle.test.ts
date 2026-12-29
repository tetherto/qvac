import test from 'brittle'
import type { QVACModelEntry, QVACRegistryClient } from '@qvac/registry-client'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import type { RegistryItem } from '@/models/registry/models'
import {
  downloadCoremlBundleFromRegistry,
  findCachedCoremlBundle,
  findCatalogCoremlBundleSet,
  findRegistryCoremlBundleSet,
  getCoremlBundle,
  getCoremlBundleDir,
  getCoremlBundleSetKey,
  isCoremlModelSpec,
  readCachedCoremlBundleSet,
  writeCachedCoremlBundleSet,
  writeCoremlFolderManifest
} from '@/handlers/load-model/coreml-bundle'
import { coremlBundleNameOf, coremlDirectoryOf } from '@/utils/cache/layout'
import { calculateFileChecksum } from '@/utils/checksum'
import { useTestCacheDir } from './fixtures/test-cache'

const ROOT = 'qvac_models_compiled/ggml/stable-diffusion/2026-11-19/'
const FLUX_ROOT = 'qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'
const SD_COMPONENTS = [
  'analytics/coremldata.bin',
  'coremldata.bin',
  'metadata.json',
  'model.mil',
  'weights/weight.bin'
]
// The SDXL chunk bundles carry no metadata.json.
const CHUNK_COMPONENTS = [
  'analytics/coremldata.bin',
  'coremldata.bin',
  'model.mil',
  'weights/weight.bin'
]

function entries(bundlePath: string, components = SD_COMPONENTS, source = 's3'): QVACModelEntry[] {
  return components.map((component, index) => ({
    path: `${bundlePath}/${component}`,
    source,
    engine: '@qvac/diffusion-cpp',
    license: 'MIT',
    name: component,
    sizeBytes: index + 1,
    sha256: 'b'.repeat(64),
    blobBinding: {
      coreKey: 'bundle-core',
      blockOffset: index,
      blockLength: 1,
      byteOffset: index,
      byteLength: index + 1,
      sha256: 'c'.repeat(64)
    }
  }))
}

function client(list: QVACModelEntry[]): Pick<QVACRegistryClient, 'findModels'> {
  return {
    findModels: async (query) =>
      list.filter(
        (entry) => entry.path >= (query?.gte?.path ?? '') && entry.path <= (query?.lte?.path ?? '')
      )
  } as Pick<QVACRegistryClient, 'findModels'>
}

function catalogItem(registryPath: string, registrySource = 's3'): RegistryItem {
  return {
    name: 'TEST_COMPONENT',
    registryPath,
    registrySource,
    modelId: registryPath.split('/').pop()!,
    addon: 'diffusion',
    engine: 'sdcpp-generation',
    quantization: '',
    params: '',
    expectedSize: 7,
    sha256Checksum: 'd'.repeat(64),
    blobCoreKey: 'catalog-core',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0
  }
}

test('Core ML bundle: a source names a bundle only by its .mlmodelc directory', (t) => {
  t.is(coremlBundleNameOf(`${ROOT}sdxs_unet_fp16.mlmodelc`), 'sdxs_unet_fp16.mlmodelc')
  t.is(coremlBundleNameOf(`${ROOT}sdxs_unet_fp16.mlmodelc/`), 'sdxs_unet_fp16.mlmodelc')
  t.is(coremlBundleNameOf('C:\\models\\unet.mlmodelc\\'), 'unet.mlmodelc')
  t.is(coremlBundleNameOf('unet.mlmodelc'), 'unet.mlmodelc')
  t.absent(coremlBundleNameOf(`${ROOT}sdxs_unet_fp16.mlmodelc/coremldata.bin`))
  t.absent(coremlBundleNameOf(`${ROOT}taesd.safetensors`))
  t.absent(coremlBundleNameOf('/models/.mlmodelc'))
  t.absent(coremlBundleNameOf('/models/unet.mlpackage'))
})

test('Core ML bundle: a folder of chunk bundles is named by its trailing slash', (t) => {
  t.alike(coremlDirectoryOf(`${FLUX_ROOT}klein4b_512/`), { name: 'klein4b_512', kind: 'folder' })
  t.alike(coremlDirectoryOf('/models/sdxl_unet_p6//'), { name: 'sdxl_unet_p6', kind: 'folder' })
  t.alike(coremlDirectoryOf(`${ROOT}sdxs_unet_fp16.mlmodelc/`), {
    name: 'sdxs_unet_fp16.mlmodelc',
    kind: 'bundle'
  })
  t.absent(coremlDirectoryOf(`${FLUX_ROOT}klein4b_512`), 'without the slash it may be a file')
  t.absent(coremlDirectoryOf(`${ROOT}taesd.safetensors`))
  t.absent(coremlDirectoryOf('/'))

  t.alike(getCoremlBundle('s3', `${FLUX_ROOT}klein4b_512/`), {
    registrySource: 's3',
    bundlePath: `${FLUX_ROOT}klein4b_512`,
    bundleName: 'klein4b_512',
    kind: 'folder'
  })
  t.absent(getCoremlBundle('s3', `${FLUX_ROOT}klein4b_512`))
})

test('Core ML bundle: registry paths name the bundle directory without its trailing slash', (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}sd21base_unet_p6.mlmodelc/`)
  t.alike(bundle, {
    registrySource: 's3',
    bundlePath: `${ROOT}sd21base_unet_p6.mlmodelc`,
    bundleName: 'sd21base_unet_p6.mlmodelc',
    kind: 'bundle'
  })
  t.is(
    getCoremlBundleSetKey(bundle!),
    getCoremlBundleSetKey(getCoremlBundle('s3', `${ROOT}sd21base_unet_p6.mlmodelc`)!),
    'one set directory for either spelling'
  )
  t.absent(getCoremlBundle('s3', `${ROOT}taesd.safetensors`))
})

test('Core ML bundle: the live registry listing stages every component under the bundle name', async (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}sdxs_unet_fp16.mlmodelc`)!
  const set = await findRegistryCoremlBundleSet(
    client([
      ...entries(bundle.bundlePath),
      // Neighbours whose paths share the prefix without the separator.
      ...entries(`${ROOT}sdxs_unet_fp16.mlmodelc_old`),
      ...entries(`${ROOT}sdxs_tae_decoder.mlmodelc`)
    ]),
    bundle
  )

  t.ok(set)
  t.is(set!.setKey, getCoremlBundleSetKey(bundle))
  t.is(set!.primaryKey, 'coremldata.bin')
  t.alike(
    set!.files.map((file) => file.targetName),
    [...SD_COMPONENTS].sort().map((component) => `sdxs_unet_fp16.mlmodelc/${component}`)
  )
  const root = set!.files.find((file) => file.key === 'coremldata.bin')!
  t.is(root.primary, true)
  t.is(root.registryPath, `${bundle.bundlePath}/coremldata.bin`)
  t.is(root.expectedSize, 2, 'sizes come from the blob binding')
  t.is(root.sha256Checksum, 'c'.repeat(64))
  t.is(root.blobCoreKey, 'bundle-core')
})

test('Core ML bundle: a bundle with other components still stages', async (t) => {
  const bundle = getCoremlBundle(
    's3',
    'qvac_models_compiled/ggml/stable-diffusion/2026-11-23/taesdxl_decoder_768.mlmodelc'
  )!
  const set = await findRegistryCoremlBundleSet(
    client(entries(bundle.bundlePath, CHUNK_COMPONENTS)),
    bundle
  )
  t.is(set?.files.length, CHUNK_COMPONENTS.length)
})

test('Core ML bundle: a listing without the root coremldata.bin is not a bundle', async (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}sdxs_unet_fp16.mlmodelc`)!
  const partial = entries(bundle.bundlePath).filter(
    (entry) => !entry.path.endsWith('/coremldata.bin') || entry.path.includes('analytics')
  )

  t.absent(await findRegistryCoremlBundleSet(client(partial), bundle))
  t.absent(await findRegistryCoremlBundleSet(client([]), bundle))
  t.absent(
    await findRegistryCoremlBundleSet(
      client(entries(bundle.bundlePath, SD_COMPONENTS, 'hf')),
      bundle
    ),
    'another source does not publish this bundle'
  )
})

test('Core ML bundle: components without a checksum or with path tricks are left out', async (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}sdxs_unet_fp16.mlmodelc`)!
  const list = entries(bundle.bundlePath)
  const unbound = { ...list[4]!, blobBinding: undefined } as unknown as QVACModelEntry
  const escaping = { ...list[2]!, path: `${bundle.bundlePath}/../escape.bin` }
  const set = await findRegistryCoremlBundleSet(
    client([...list.slice(0, 2), escaping, list[3]!, unbound]),
    bundle
  )

  t.alike(
    set?.files.map((file) => file.key),
    ['analytics/coremldata.bin', 'coremldata.bin', 'model.mil']
  )
})

test('Core ML bundle: the catalog listing is used once the catalog carries the components', (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}taesd_decoder.mlmodelc`)!
  const catalog = [
    ...SD_COMPONENTS.map((component) => catalogItem(`${bundle.bundlePath}/${component}`)),
    catalogItem(`${ROOT}taesd.safetensors`),
    catalogItem(`${bundle.bundlePath}/coremldata.bin`, 'hf')
  ]

  const set = findCatalogCoremlBundleSet(bundle, catalog)
  t.is(set?.files.length, SD_COMPONENTS.length)
  t.ok(
    set?.files.every(
      (file) => file.registrySource === 's3' && file.sha256Checksum === 'd'.repeat(64)
    )
  )
  t.absent(findCatalogCoremlBundleSet(bundle, []), 'an uncatalogued bundle comes from the registry')
})

test('Core ML bundle: a staged bundle is found again without the registry', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreml-bundle-'))
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const bundle = getCoremlBundle('s3', `${ROOT}sd21base_unet_p6.mlmodelc`)!
  const set = await findRegistryCoremlBundleSet(client(entries(bundle.bundlePath)), bundle)

  t.absent(await readCachedCoremlBundleSet(bundle, cacheDir), 'nothing saved yet')
  await writeCachedCoremlBundleSet(set!, cacheDir)
  t.alike(await readCachedCoremlBundleSet(bundle, cacheDir), set)

  const other = getCoremlBundle('s3', `${ROOT}sdxs_unet_fp16.mlmodelc`)!
  t.absent(await readCachedCoremlBundleSet(other, cacheDir), 'another bundle has its own record')

  const tampered = {
    ...set!,
    files: set!.files.map((file) => ({ ...file, targetName: `elsewhere/${file.key}` }))
  }
  await writeCachedCoremlBundleSet(tampered, cacheDir)
  t.absent(
    await readCachedCoremlBundleSet(bundle, cacheDir),
    'a record for another layout is ignored'
  )
})

function chunkEntries(folderPath: string, chunks: number, source = 's3'): QVACModelEntry[] {
  const list: QVACModelEntry[] = []
  for (let chunk = 1; chunk <= chunks; chunk++) {
    list.push(...entries(`${folderPath}/chunk${chunk}.mlmodelc`, CHUNK_COMPONENTS, source))
  }
  return list
}

test('Core ML bundle: a folder stages every chunk under the folder name', async (t) => {
  const folder = getCoremlBundle('s3', `${FLUX_ROOT}klein4b_512/`)!
  const set = await findRegistryCoremlBundleSet(
    client([
      ...chunkEntries(folder.bundlePath, 5),
      // Neighbours: a folder sharing the prefix, and the other denoiser.
      ...chunkEntries(`${FLUX_ROOT}klein4b_512_old`, 1),
      ...chunkEntries(`${FLUX_ROOT}klein4b_mf`, 5)
    ]),
    folder
  )

  t.ok(set)
  t.is(set!.setKey, getCoremlBundleSetKey(folder))
  t.is(set!.primaryKey, 'chunk1.mlmodelc/coremldata.bin', 'the first chunk opens the folder')
  t.is(set!.files.length, 5 * CHUNK_COMPONENTS.length)
  t.ok(set!.files.every((file) => /^klein4b_512\/chunk[1-5]\.mlmodelc\//.test(file.targetName)))
  t.is(set!.files.filter((file) => file.primary).length, 1)
  t.is(
    getCoremlBundleDir(folder, '/cache/models'),
    path.join('/cache/models', 'sets', getCoremlBundleSetKey(folder), 'klein4b_512')
  )
})

test('Core ML bundle: a folder needs whole chunks and nothing else', async (t) => {
  const folder = getCoremlBundle('s3', `${FLUX_ROOT}qwen3_te_512/`)!
  const whole = chunkEntries(folder.bundlePath, 4)
  t.ok(await findRegistryCoremlBundleSet(client(whole), folder))

  const rootless = whole.filter(
    (entry) => entry.path !== `${folder.bundlePath}/chunk3.mlmodelc/coremldata.bin`
  )
  t.absent(await findRegistryCoremlBundleSet(client(rootless), folder), 'a chunk lacks its root')
  t.absent(await findRegistryCoremlBundleSet(client([]), folder))

  // A date directory holds whole models in subfolders, not chunks.
  const date = getCoremlBundle('s3', FLUX_ROOT)!
  t.is(date.kind, 'folder')
  t.absent(
    await findRegistryCoremlBundleSet(
      client([
        ...chunkEntries(`${FLUX_ROOT}klein4b_512`, 5),
        ...entries(`${FLUX_ROOT}taef2_decoder_512.mlmodelc`, CHUNK_COMPONENTS)
      ]),
      date
    ),
    'a folder holding anything but .mlmodelc chunks is refused'
  )
})

test('Core ML bundle: a folder holds the chunks the engine loads, numbered from 1 without a gap', async (t) => {
  const folder = getCoremlBundle('s3', `${FLUX_ROOT}klein4b_512/`)!
  const chunk = (name: string) => entries(`${folder.bundlePath}/${name}`, CHUNK_COMPONENTS)
  const staged = async (...names: string[]) =>
    findRegistryCoremlBundleSet(client(names.flatMap(chunk)), folder)

  t.ok(await staged('chunk1.mlmodelc', 'chunk2.mlmodelc', 'chunk3.mlmodelc'))
  t.ok(await staged('klein_Chunk1.mlmodelc', 'klein_Chunk2.mlmodelc'), 'any one prefix, any case')
  t.absent(await staged('chunk1.mlmodelc', 'chunk3.mlmodelc'), 'a missing middle chunk')
  t.absent(await staged('chunk2.mlmodelc', 'chunk3.mlmodelc'), 'no chunk 1')
  t.absent(await staged('chunk1.mlmodelc', 'chunk01.mlmodelc'), 'a chunk numbered twice')
  t.absent(await staged('a_chunk1.mlmodelc', 'b_chunk2.mlmodelc'), 'chunks of two models')
  t.absent(await staged('chunk1.mlmodelc', 'decoder.mlmodelc'), 'a bundle that is not a chunk')
})

test('Core ML bundle: the catalog lists the SDXL chunk folder', (t) => {
  const folder = getCoremlBundle(
    's3',
    'qvac_models_compiled/ggml/stable-diffusion/2026-11-23/sdxl_unet_p6/'
  )!
  const set = findCatalogCoremlBundleSet(folder)
  t.ok(set, 'the published catalog carries the chunks')
  t.is(set!.primaryKey, 'sdxl_unet_p6_chunk1.mlmodelc/coremldata.bin')
  t.alike(
    [...new Set(set!.files.map((file) => file.key.split('/')[0]))],
    ['sdxl_unet_p6_chunk1.mlmodelc', 'sdxl_unet_p6_chunk2.mlmodelc']
  )
})

test('Core ML bundle: a staged folder is found again without the registry', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreml-folder-'))
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const folder = getCoremlBundle('s3', `${FLUX_ROOT}klein4b_mf/`)!
  const set = await findRegistryCoremlBundleSet(client(chunkEntries(folder.bundlePath, 5)), folder)

  await writeCachedCoremlBundleSet(set!, cacheDir)
  t.alike(await readCachedCoremlBundleSet(folder, cacheDir), set)

  const rootless = {
    ...set!,
    files: set!.files.filter((file) => file.key !== 'chunk5.mlmodelc/coremldata.bin')
  }
  await writeCachedCoremlBundleSet(rootless, cacheDir)
  t.absent(await readCachedCoremlBundleSet(folder, cacheDir), 'a chunk without its root is refused')

  const wrongPrimary = { ...set!, primaryKey: 'chunk2.mlmodelc/coremldata.bin' }
  await writeCachedCoremlBundleSet(wrongPrimary, cacheDir)
  t.absent(await readCachedCoremlBundleSet(folder, cacheDir), 'the first chunk is the primary')

  // Whole chunks, but the engine would refuse the folder at chunk 3.
  const missingMiddle = {
    ...set!,
    files: set!.files.filter((file) => !file.key.startsWith('chunk3.mlmodelc/'))
  }
  await writeCachedCoremlBundleSet(missingMiddle, cacheDir)
  t.absent(await readCachedCoremlBundleSet(folder, cacheDir), 'a missing middle chunk is refused')
})

test('Core ML bundle: the loader returns the bundle directory inside its set', (t) => {
  const bundle = getCoremlBundle('s3', `${ROOT}sdxs_tae_decoder.mlmodelc`)!
  t.is(
    getCoremlBundleDir(bundle, '/cache/models'),
    path.join('/cache/models', 'sets', getCoremlBundleSetKey(bundle), 'sdxs_tae_decoder.mlmodelc')
  )
})

// The diffusion fitter checks a FLUX.2 folder's chunks against this list when
// it is there, so the load-time check needs it in the loader's folder too.
test('Core ML bundle: a staged folder carries its file list for the fitter', async (t) => {
  const cacheDir = useTestCacheDir()
  const folder = getCoremlBundle(
    's3',
    'qvac_models_compiled/coreml/test-only/2026-12-17/manifest_512/'
  )!
  const directory = getCoremlBundleDir(folder, cacheDir)
  t.teardown(() =>
    fs.rmSync(path.join(cacheDir, 'sets', getCoremlBundleSetKey(folder)), {
      recursive: true,
      force: true
    })
  )
  // Already in the cache, as a folder downloaded before the list existed.
  const list: QVACModelEntry[] = []
  for (let chunk = 1; chunk <= 2; chunk++) {
    for (const component of CHUNK_COMPONENTS) {
      const key = `chunk${chunk}.mlmodelc/${component}`
      const file = path.join(directory, key)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, key)
      const sha256 = await calculateFileChecksum(file)
      list.push({
        path: `${folder.bundlePath}/${key}`,
        source: 's3',
        engine: '@qvac/diffusion-cpp',
        license: 'MIT',
        name: component,
        sizeBytes: key.length,
        sha256,
        blobBinding: {
          coreKey: 'bundle-core',
          blockOffset: 0,
          blockLength: 1,
          byteOffset: 0,
          byteLength: key.length,
          sha256
        }
      })
    }
  }
  const set = await findRegistryCoremlBundleSet(client(list), folder)
  t.ok(set)

  const staged = await downloadCoremlBundleFromRegistry({
    bundle: folder,
    downloadKey: 'manifest-test',
    findInRegistry: async () => set
  })

  t.is(staged, directory)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(directory, '.coreml-bundle.json'), 'utf8')
  ) as {
    files: { key: string; expectedSize: number }[]
  }
  t.alike(
    manifest.files.map((file) => [file.key, file.expectedSize]),
    set!.files.map((file) => [file.key, file.expectedSize])
  )
})

test('Core ML bundle: the root coremldata.bin of a bundle or chunk is its model spec', (t) => {
  const bundle = { kind: 'bundle' as const }
  const folder = { kind: 'folder' as const }
  t.ok(isCoremlModelSpec(bundle, 'coremldata.bin'))
  t.absent(isCoremlModelSpec(bundle, 'analytics/coremldata.bin'))
  t.absent(isCoremlModelSpec(bundle, 'model.mil'))
  t.ok(isCoremlModelSpec(folder, 'chunk1.mlmodelc/coremldata.bin'))
  t.absent(isCoremlModelSpec(folder, 'chunk1.mlmodelc/analytics/coremldata.bin'))
  t.absent(isCoremlModelSpec(folder, 'chunk1.mlmodelc/weights/weight.bin'))
  t.absent(isCoremlModelSpec(folder, 'coremldata.bin'))
})

// A list cut short or written for other files would leave the fitter unable
// to confirm the folder's last chunk, so such a folder is staged afresh.
test('Core ML bundle: a cached folder counts only with a whole file list of its files', async (t) => {
  const cacheDir = useTestCacheDir()
  const folder = getCoremlBundle(
    's3',
    'qvac_models_compiled/coreml/test-only/2026-12-18/list_512/'
  )!
  const list: QVACModelEntry[] = []
  for (let chunk = 1; chunk <= 2; chunk++) {
    list.push(...entries(`${folder.bundlePath}/chunk${chunk}.mlmodelc`, CHUNK_COMPONENTS))
  }
  const set = (await findRegistryCoremlBundleSet(client(list), folder))!
  t.ok(set)
  await writeCachedCoremlBundleSet(set, cacheDir)
  t.teardown(() =>
    fs.rmSync(path.join(cacheDir, 'sets', set.setKey), { recursive: true, force: true })
  )
  const directory = getCoremlBundleDir(folder, cacheDir)
  for (const file of set.files) {
    const target = path.join(directory, file.key)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, 'x'.repeat(file.expectedSize))
  }
  const listPath = path.join(directory, '.coreml-bundle.json')

  t.is((await findCachedCoremlBundle(folder, cacheDir)).directory, undefined, 'no list')

  const whole = JSON.stringify(set)
  fs.writeFileSync(listPath, whole.slice(0, Math.floor(whole.length / 2)))
  t.is((await findCachedCoremlBundle(folder, cacheDir)).directory, undefined, 'a truncated list')

  const other = { ...set, files: set.files.slice(1) }
  fs.writeFileSync(listPath, JSON.stringify(other))
  t.is(
    (await findCachedCoremlBundle(folder, cacheDir)).directory,
    undefined,
    'a list of other files'
  )

  await writeCoremlFolderManifest(directory, set)
  t.is((await findCachedCoremlBundle(folder, cacheDir)).directory, directory, 'the whole list')
  t.alike(
    fs.readdirSync(directory).filter((name) => name.startsWith('.coreml-bundle.json')),
    ['.coreml-bundle.json'],
    'the list replaced the broken one through a temporary file that is gone'
  )
})
