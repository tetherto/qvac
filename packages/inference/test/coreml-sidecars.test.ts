import test from 'brittle'
import type { QVACModelEntry, QVACRegistryClient } from '@qvac/registry-client'
import { models, type RegistryItem } from '@/models/registry/models'
import fs from 'bare-fs'
import path from 'bare-path'
import os from 'bare-os'
import {
  findCoremlCompanionSet,
  findCatalogCoremlCompanionSet,
  findLocallyCachedCoremlCompanionSet,
  getCoremlOnlyAlternative,
  getCoremlSidecarSpec,
  getRegistryModelPlatformRefusal,
  readCachedCoremlCompanionSet,
  writeCachedCoremlCompanionSet,
  findCachedLiveCoremlModel,
  getCoremlOsSelection
} from '@/handlers/load-model/coreml-sidecars'
import { generateShortHash } from '@/utils/formatting'
import { getDarwinMajor } from '@/utils/darwin-version'
import {
  getCoremlSidecarSpec as getLayoutSidecarSpec,
  getSingleFileCacheName,
  listPinnedCoremlBundles,
  selectCoremlBundles
} from '@/utils/cache/layout'

const AUDIO8_ROOT = 'qvac_models_compiled/ggml/audio8/2026-09-30/'
const AUDIO8_GGUF_DIR = 'qvac_models_compiled/ggml/audio-8/2026-08-12/'
const COMPONENTS = [
  'analytics/coremldata.bin',
  'coremldata.bin',
  'metadata.json',
  'model.mil',
  'weights/weight.bin'
]

function audio8(filename: string): RegistryItem {
  return {
    name: 'TEST_AUDIO8',
    registryPath: `${AUDIO8_GGUF_DIR}${filename}`,
    registrySource: 's3',
    modelId: filename,
    addon: 'tts',
    engine: 'tts-ggml',
    quantization: 'q8_0',
    params: '0.6B',
    expectedSize: 1000,
    sha256Checksum: 'a'.repeat(64),
    blobCoreKey: 'core-key',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0
  }
}

function bundle(name: string, root = AUDIO8_ROOT): QVACModelEntry[] {
  return COMPONENTS.map((component, index) => ({
    path: `${root}${name}.mlmodelc/${component}`,
    source: 's3',
    engine: '@qvac/tts-ggml',
    license: 'Apache-2.0',
    name: component,
    sizeBytes: index + 1,
    sha256: 'b'.repeat(64),
    blobBinding: {
      coreKey: 'sidecar-core',
      blockOffset: index,
      blockLength: 1,
      byteOffset: index,
      byteLength: index + 1,
      sha256: 'b'.repeat(64)
    }
  }))
}

function client(entries: QVACModelEntry[]): Pick<QVACRegistryClient, 'findModels'> {
  return {
    findModels: async (query) =>
      entries.filter(
        (entry) => entry.path >= (query?.gte?.path ?? '') && entry.path <= (query?.lte?.path ?? '')
      )
  } as Pick<QVACRegistryClient, 'findModels'>
}

test('Core ML sidecars: the Audio8 codec decoder is staged beside its bundle on Apple', async (t) => {
  const set = await findCoremlCompanionSet(
    client(bundle('audio8-codec-decoder')),
    audio8('audio8-codec-decoder-q8_0.gguf'),
    'darwin'
  )

  t.ok(set)
  t.is(set!.primaryKey, 'modelPath')
  t.is(set!.files.length, 6)
  t.is(set!.files[0]!.targetName, 'audio8-codec-decoder-q8_0.gguf')
  t.is(set!.files[0]!.primary, true)
  // The addon looks for the bundle under the tier-less name next to the GGUF.
  t.alike(
    set!.files.slice(1).map((file) => file.targetName),
    COMPONENTS.map((component) => `audio8-codec-decoder.mlmodelc/${component}`)
  )
  t.is(
    set!.files[5]!.registryPath,
    `${AUDIO8_ROOT}audio8-codec-decoder.mlmodelc/weights/weight.bin`
  )
  t.is(set!.files[5]!.expectedSize, 5)
})

test('Core ML sidecars: every Audio8 decoder tier shares the one bundle in its own set', async (t) => {
  const registry = client(bundle('audio8-codec-decoder'))
  const q8 = await findCoremlCompanionSet(registry, audio8('audio8-codec-decoder-q8_0.gguf'), 'ios')
  const f16 = await findCoremlCompanionSet(registry, audio8('audio8-codec-decoder-f16.gguf'), 'ios')

  t.ok(q8)
  t.ok(f16)
  t.is(f16!.files[0]!.targetName, 'audio8-codec-decoder-f16.gguf')
  t.alike(
    f16!.files.slice(1).map((file) => file.registryPath),
    q8!.files.slice(1).map((file) => file.registryPath)
  )
  t.not(f16!.setKey, q8!.setKey, 'each GGUF gets its own directory')
})

test('Core ML sidecars: other Audio8 GGUFs and non-Apple platforms get no sidecar', (t) => {
  const decoder = `${AUDIO8_GGUF_DIR}audio8-codec-decoder-q8_0.gguf`
  t.ok(getCoremlSidecarSpec(decoder, 's3', 'darwin'))
  t.ok(getCoremlSidecarSpec(decoder, 's3', 'ios'))

  for (const platform of ['linux', 'win32', 'android', undefined]) {
    t.absent(getCoremlSidecarSpec(decoder, 's3', platform), `${platform}`)
  }
  t.absent(getCoremlSidecarSpec(decoder, 'hf', 'darwin'), 'only the s3 registry publishes it')
  t.absent(getCoremlSidecarSpec(`${AUDIO8_GGUF_DIR}audio8-lm-q8_0.gguf`, 's3', 'darwin'))
  t.absent(getCoremlSidecarSpec(`${AUDIO8_GGUF_DIR}audio8-codec-encoder-q8_0.gguf`, 's3', 'darwin'))
  t.absent(getCoremlSidecarSpec('other/audio8-codec-decoder-q8_0.gguf', 's3', 'darwin'))
})

test('Core ML sidecars: an incomplete bundle keeps GGUF-only loading', async (t) => {
  const model = audio8('audio8-codec-decoder-q8_0.gguf')
  const incomplete = bundle('audio8-codec-decoder').slice(0, 4)

  t.absent(await findCoremlCompanionSet(client(incomplete), model, 'darwin'))
  t.absent(await findCoremlCompanionSet(client([]), model, 'darwin'))
})

test('Core ML sidecars: a complete cached set is reused without registry discovery', async (t) => {
  const model = audio8('audio8-codec-decoder-q8_0.gguf')
  const set = await findCoremlCompanionSet(client(bundle('audio8-codec-decoder')), model, 'darwin')
  t.ok(set)

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  try {
    for (const file of set!.files) {
      const filePath = path.join(cacheDir, 'sets', set!.setKey, file.targetName)
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, Buffer.alloc(file.expectedSize))
    }
    await writeCachedCoremlCompanionSet(set!, cacheDir)

    const cached = await findLocallyCachedCoremlCompanionSet(model, 'darwin', cacheDir)
    t.is(cached?.setKey, set!.setKey)
    t.alike(
      cached?.files.map((file) => file.targetName),
      set!.files.map((file) => file.targetName)
    )
    t.absent(
      await findLocallyCachedCoremlCompanionSet(model, 'linux', cacheDir),
      'a non-Apple host ignores the set'
    )

    fs.rmSync(path.join(cacheDir, 'sets', set!.setKey, set!.files[5]!.targetName))
    t.absent(await findLocallyCachedCoremlCompanionSet(model, 'darwin', cacheDir))
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('Core ML sidecars: cached metadata for a different GGUF is not reused', async (t) => {
  const model = audio8('audio8-codec-decoder-q8_0.gguf')
  const set = await findCoremlCompanionSet(client(bundle('audio8-codec-decoder')), model, 'darwin')
  t.ok(set)

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  try {
    await writeCachedCoremlCompanionSet(set!, cacheDir)
    // Same path, republished weights: the cached set no longer describes it.
    const republished = { ...model, sha256Checksum: 'c'.repeat(64) }
    t.ok(await readCachedCoremlCompanionSet(model, 'darwin', cacheDir))
    t.absent(await readCachedCoremlCompanionSet(republished, 'darwin', cacheDir))
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('Core ML sidecars: the generated catalog describes the Audio8 bundle', (t) => {
  for (const name of ['TTS_CODEC_DECODER_AUDIO8_Q8_0', 'TTS_CODEC_DECODER_AUDIO8_FP16']) {
    const model = models.find((entry) => entry.name === name)
    t.ok(model, name)
    const set = findCatalogCoremlCompanionSet(model!, 'darwin')
    t.is(set?.files.length, 6, `${name} pairs with all five components`)
    t.is(set?.files[5]?.targetName, 'audio8-codec-decoder.mlmodelc/weights/weight.bin')
    t.absent(findCatalogCoremlCompanionSet(model!, 'android'))
  }
})

// ---------------------------------------------------------------------------
// ACE-Step: the VAE decoder bundle, published in a later registry directory
// ---------------------------------------------------------------------------

const ACESTEP_GGUF_DIR = 'qvac_models_compiled/ggml/acestep/2026-07-22/'
const ACESTEP_COREML_ROOT = 'qvac_models_compiled/ggml/acestep/2026-10-28/'

function acestep(filename: string): RegistryItem {
  return { ...audio8(filename), registryPath: `${ACESTEP_GGUF_DIR}${filename}`, addon: 'audiogen' }
}

test('Core ML sidecars: the ACE-Step VAE is staged beside its decoder bundle on Apple', async (t) => {
  const set = await findCoremlCompanionSet(
    client(bundle('vae-decoder', ACESTEP_COREML_ROOT)),
    acestep('vae-BF16.gguf'),
    'darwin'
  )

  t.ok(set)
  t.is(set!.files.length, 6)
  t.is(set!.files[0]!.targetName, 'vae-BF16.gguf')
  t.is(set!.files[0]!.primary, true)
  // The addon drops the quantization tier and looks for `vae-decoder.mlmodelc`.
  t.alike(
    set!.files.slice(1).map((file) => file.targetName),
    COMPONENTS.map((component) => `vae-decoder.mlmodelc/${component}`)
  )
  t.is(set!.files[5]!.registryPath, `${ACESTEP_COREML_ROOT}vae-decoder.mlmodelc/weights/weight.bin`)
})

test('Core ML sidecars: only the ACE-Step VAE pairs with a bundle, and only on Apple', (t) => {
  const vae = `${ACESTEP_GGUF_DIR}vae-BF16.gguf`
  t.ok(getCoremlSidecarSpec(vae, 's3', 'darwin'))
  t.ok(getCoremlSidecarSpec(vae, 's3', 'ios'))

  for (const platform of ['linux', 'win32', 'android', undefined]) {
    t.absent(getCoremlSidecarSpec(vae, 's3', platform), `${platform}`)
  }
  for (const other of [
    'acestep-v15-turbo-Q8_0.gguf',
    'acestep-5Hz-lm-0.6B-Q8_0.gguf',
    'Qwen3-Embedding-0.6B-Q8_0.gguf'
  ]) {
    t.absent(getCoremlSidecarSpec(`${ACESTEP_GGUF_DIR}${other}`, 's3', 'darwin'), other)
  }
  t.absent(getCoremlSidecarSpec('other/vae-BF16.gguf', 's3', 'darwin'))
})

test('Core ML sidecars: the generated catalog describes the ACE-Step VAE bundle', (t) => {
  const model = models.find((entry) => entry.name === 'AUDIOGEN_VAE_BF16')
  t.ok(model)
  const set = findCatalogCoremlCompanionSet(model!, 'darwin')
  t.is(set?.files.length, 6, 'the VAE pairs with all five components')
  t.is(set?.files[5]?.targetName, 'vae-decoder.mlmodelc/weights/weight.bin')
  t.is(set?.files[5]?.registryPath, `${ACESTEP_COREML_ROOT}vae-decoder.mlmodelc/weights/weight.bin`)
  t.absent(findCatalogCoremlCompanionSet(model!, 'linux'))
})

// ---------------------------------------------------------------------------
// TranscribePsy: a Hugging Face family whose GGUF needs its bundles
// ---------------------------------------------------------------------------

const TRANSCRIBEPSY_COREML_DIR =
  'qvac/TranscribePsy-250M-EU-sub-coreml/resolve/929aa4a3df0ec24232fe206dce5e933caf072897/'
const TRANSCRIBEPSY_COREML_GGUF = `${TRANSCRIBEPSY_COREML_DIR}transcribepsy-250m-eu-sub-coreml.gguf`
const TRANSCRIBEPSY_GGUF =
  'qvac/TranscribePsy-250M-EU-sub-gguf/resolve/92460e0a8e7dc20f2fb126198bdd9eebb9ba2dc7/transcribepsy-250m-eu-sub.gguf'
const TRANSCRIBEPSY_BUNDLES = [
  'transcribepsy-250m-eu-sub-coreml-encoder',
  'transcribepsy-250m-eu-sub-coreml-decoder'
]

function transcribePsy(registryPath = TRANSCRIBEPSY_COREML_GGUF): RegistryItem {
  const filename = registryPath.split('/').pop()!
  return {
    name: 'TEST_TRANSCRIBEPSY',
    registryPath,
    registrySource: 'hf',
    modelId: filename,
    addon: 'parakeet',
    engine: 'parakeet-transcription',
    quantization: 'q8_0',
    params: '250M',
    expectedSize: 1000,
    sha256Checksum: 'd'.repeat(64),
    blobCoreKey: 'core-key',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0
  }
}

function hfBundle(name: string): QVACModelEntry[] {
  return COMPONENTS.map((component, index) => ({
    path: `${TRANSCRIBEPSY_COREML_DIR}${name}.mlmodelc/${component}`,
    source: 'hf',
    engine: '@qvac/transcription-parakeet',
    license: 'Apache-2.0',
    name: component,
    sizeBytes: index + 1,
    sha256: 'e'.repeat(64),
    blobBinding: {
      coreKey: 'sidecar-core',
      blockOffset: index,
      blockLength: 1,
      byteOffset: index,
      byteLength: index + 1,
      sha256: 'e'.repeat(64)
    }
  }))
}

test('Core ML sidecars: the TranscribePsy Core ML GGUF pairs with its encoder and decoder on Apple', (t) => {
  for (const platform of ['darwin', 'ios']) {
    const spec = getCoremlSidecarSpec(TRANSCRIBEPSY_COREML_GGUF, 'hf', platform)
    t.ok(spec, platform)
    t.is(spec?.source, 'hf')
    // The bundles sit in the GGUF's own repository revision, not a dated root.
    t.is(spec?.root, TRANSCRIBEPSY_COREML_DIR)
    t.is(spec?.modelStem, 'transcribepsy-250m-eu-sub-coreml')
    t.alike(
      spec?.bundles.map((bundle) => bundle.targetSuffix),
      ['-encoder', '-decoder']
    )
  }

  for (const platform of ['linux', 'win32', 'android', undefined]) {
    t.absent(getCoremlSidecarSpec(TRANSCRIBEPSY_COREML_GGUF, 'hf', platform), `${platform}`)
  }
  t.absent(getCoremlSidecarSpec(TRANSCRIBEPSY_COREML_GGUF, 's3', 'darwin'), 'published on hf only')
  t.absent(getCoremlSidecarSpec(TRANSCRIBEPSY_GGUF, 'hf', 'darwin'), 'the full GGUF has no sidecar')
})

test('Core ML sidecars: TranscribePsy stages both bundles under the names the addon looks for', async (t) => {
  const model = transcribePsy()
  const set = await findCoremlCompanionSet(
    client(TRANSCRIBEPSY_BUNDLES.flatMap(hfBundle)),
    model,
    'darwin'
  )

  t.ok(set)
  t.is(set!.files.length, 11)
  t.is(set!.files[0]!.targetName, 'transcribepsy-250m-eu-sub-coreml.gguf')
  t.ok(set!.files.slice(1).every((file) => file.registrySource === 'hf'))
  for (const bundle of TRANSCRIBEPSY_BUNDLES) {
    for (const component of COMPONENTS) {
      const file = set!.files.find((file) => file.targetName === `${bundle}.mlmodelc/${component}`)
      t.ok(file, `${bundle}/${component}`)
      t.is(file?.registryPath, `${TRANSCRIBEPSY_COREML_DIR}${bundle}.mlmodelc/${component}`)
    }
  }

  // The decoder weights live in the GGUF, so an encoder-only publication still
  // stages a usable set, as Sortformer's two bundles do.
  const encoderOnly = await findCoremlCompanionSet(
    client(hfBundle(TRANSCRIBEPSY_BUNDLES[0]!)),
    model,
    'ios'
  )
  t.is(encoderOnly?.files.length, 6)
})

test('Core ML sidecars: a cached TranscribePsy set round-trips with its hf source', async (t) => {
  const model = transcribePsy()
  const set = await findCoremlCompanionSet(
    client(TRANSCRIBEPSY_BUNDLES.flatMap(hfBundle)),
    model,
    'darwin'
  )
  t.ok(set)

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  try {
    for (const file of set!.files) {
      const filePath = path.join(cacheDir, 'sets', set!.setKey, file.targetName)
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, Buffer.alloc(file.expectedSize))
    }
    await writeCachedCoremlCompanionSet(set!, cacheDir)

    const cached = await findLocallyCachedCoremlCompanionSet(model, 'darwin', cacheDir)
    t.is(cached?.setKey, set!.setKey)
    t.is(cached?.files.length, 11)

    // A set recorded from another registry source does not describe this model.
    const foreign = {
      ...set!,
      files: set!.files.map((file) =>
        file.key === 'modelPath' ? file : { ...file, registrySource: 's3' }
      )
    }
    await writeCachedCoremlCompanionSet(foreign, cacheDir)
    t.absent(await readCachedCoremlCompanionSet(model, 'darwin', cacheDir))
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('Core ML sidecars: the generated catalog describes the TranscribePsy distribution', (t) => {
  const coreml = models.find((entry) => entry.name === 'PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0')
  t.ok(coreml)
  const set = findCatalogCoremlCompanionSet(coreml!, 'darwin')
  t.is(set?.files.length, 11)
  t.ok(
    set?.files.some(
      (file) => file.targetName === 'transcribepsy-250m-eu-sub-coreml-decoder.mlmodelc/model.mil'
    )
  )
  t.absent(findCatalogCoremlCompanionSet(coreml!, 'linux'))

  const full = models.find((entry) => entry.name === 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0')
  t.ok(full)
  t.absent(findCatalogCoremlCompanionSet(full!, 'darwin'), 'the full GGUF runs on ggml')
})

test('Core ML sidecars: the encoder-less GGUF is refused off Apple with the ggml alternative', (t) => {
  t.is(
    getCoremlOnlyAlternative(TRANSCRIBEPSY_COREML_GGUF, 'hf'),
    'PARAKEET_TRANSCRIBEPSY_250M_Q8_0'
  )
  t.absent(getCoremlOnlyAlternative(TRANSCRIBEPSY_GGUF, 'hf'))
  t.absent(
    getCoremlOnlyAlternative(`${AUDIO8_GGUF_DIR}audio8-codec-decoder-q8_0.gguf`, 's3'),
    'a GGUF that merely gains a sidecar loads everywhere'
  )

  const coremlSrc = `registry://hf/${TRANSCRIBEPSY_COREML_GGUF}`
  for (const platform of ['linux', 'win32', 'android', undefined]) {
    const refusal = getRegistryModelPlatformRefusal(coremlSrc, platform)
    t.ok(refusal, `${platform}`)
    t.ok(refusal!.includes('transcribepsy-250m-eu-sub-coreml.gguf'))
    t.ok(refusal!.includes('PARAKEET_TRANSCRIBEPSY_250M_Q8_0'))
  }
  // A model constant object carries the same source.
  t.ok(getRegistryModelPlatformRefusal({ src: coremlSrc, name: 'X' }, 'linux'))

  t.absent(getRegistryModelPlatformRefusal(coremlSrc, 'darwin'))
  t.absent(getRegistryModelPlatformRefusal(coremlSrc, 'ios'))
  t.absent(getRegistryModelPlatformRefusal(`registry://hf/${TRANSCRIBEPSY_GGUF}`, 'linux'))
  t.absent(
    getRegistryModelPlatformRefusal('/models/transcribepsy-250m-eu-sub-coreml.gguf', 'linux')
  )
  t.absent(getRegistryModelPlatformRefusal('', 'linux'))
})

// ---------------------------------------------------------------------------
// Full TranscribePsy EU: optional bundles in a later S3 directory
// ---------------------------------------------------------------------------

const TRANSCRIBEPSY_EU = models.find(
  (model) => model.name === 'PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0'
)!
// The registry publishes the bundles in a later directory than the GGUF.
const TRANSCRIBEPSY_EU_DIR = 'qvac_models_compiled/ggml/transcribe-psy/2026-11-25/'
const EU = 'transcribepsy-250m-eu'
const EU_FIXED = [`${EU}-encoder`, `${EU}-encoder-other`, `${EU}-encoder-gate`]
const EU_FLEXIBLE = [
  `${EU}-encoder-flexible`,
  `${EU}-encoder-other-flexible`,
  `${EU}-encoder-gate-flexible`
]

function euBundles(names: string[]): QVACModelEntry[] {
  return names.flatMap((name) => bundle(name, TRANSCRIBEPSY_EU_DIR))
}

// The registry's actual full EU bundles: no `metadata.json`.
function publishedEuBundles(names: string[]): QVACModelEntry[] {
  return euBundles(names).filter((entry) => !entry.path.endsWith('/metadata.json'))
}

function stagedBundles(set: Awaited<ReturnType<typeof findCoremlCompanionSet>>): string[] {
  const names = new Set(
    (set?.files ?? []).slice(1).map((file) => file.targetName.split('.mlmodelc/')[0]!)
  )
  return [...names].sort()
}

test('Core ML sidecars: the full TranscribePsy EU GGUF looks for its bundles on Apple', (t) => {
  t.ok(TRANSCRIBEPSY_EU, 'the catalog lists the full EU GGUF')
  for (const platform of ['darwin', 'ios']) {
    const spec = getCoremlSidecarSpec(TRANSCRIBEPSY_EU.registryPath, 's3', platform)
    t.is(spec?.root, TRANSCRIBEPSY_EU_DIR, `${platform}: the bundles' registry directory`)
    t.is(spec?.modelStem, EU)
    t.alike(
      spec?.bundles.map((bundle) => bundle.targetSuffix),
      [
        '-encoder',
        '-encoder-other',
        '-encoder-gate',
        '-encoder-shared',
        '-decoder',
        '-encoder-flexible',
        '-encoder-other-flexible',
        '-encoder-gate-flexible'
      ]
    )
  }
  for (const platform of ['linux', 'win32', 'android', undefined]) {
    t.absent(getCoremlSidecarSpec(TRANSCRIBEPSY_EU.registryPath, 's3', platform), `${platform}`)
  }
  t.absent(
    getCoremlOnlyAlternative(TRANSCRIBEPSY_EU.registryPath, 's3'),
    'the GGUF keeps its encoder, so it loads everywhere'
  )
  t.absent(
    getRegistryModelPlatformRefusal(`registry://s3/${TRANSCRIBEPSY_EU.registryPath}`, 'linux'),
    'and is not refused off Apple'
  )
})

test('Core ML sidecars: the generated catalog describes the published full TranscribePsy EU bundles', (t) => {
  const modern = findCatalogCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', 24)
  t.alike(stagedBundles(modern), [`${EU}-decoder`, `${EU}-encoder-shared`], 'macOS 15 / iOS 18')
  t.is(modern?.files.length, 1 + 2 * 4, 'the GGUF and four files per bundle')
  t.ok(
    modern?.files.every((file, i) => i === 0 || file.registryPath.startsWith(TRANSCRIBEPSY_EU_DIR)),
    "the bundles come from the GGUF's later registry directory"
  )

  const older = findCatalogCoremlCompanionSet(TRANSCRIBEPSY_EU, 'ios', 23)
  t.alike(
    stagedBundles(older),
    [`${EU}-decoder`],
    'macOS 14 / iOS 17 cannot load the shared encoder'
  )
  t.absent(findCatalogCoremlCompanionSet(TRANSCRIBEPSY_EU, 'linux', 24))
})

test('Core ML sidecars: nothing published for full TranscribePsy EU keeps GGUF-only loading', async (t) => {
  t.absent(await findCoremlCompanionSet(client([]), TRANSCRIBEPSY_EU, 'darwin', 24))
  // EU-sub bundles are another model's: the addon rejects them for full EU.
  t.absent(
    await findCoremlCompanionSet(
      client(euBundles(['transcribepsy-250m-eu-sub-coreml-encoder'])),
      TRANSCRIBEPSY_EU,
      'darwin',
      24
    )
  )
})

test('Core ML sidecars: full TranscribePsy EU stages its fixed encoders, decoder and FP32 programs', async (t) => {
  const published = [...EU_FIXED, `${EU}-decoder`, ...EU_FLEXIBLE]
  const set = await findCoremlCompanionSet(
    client(euBundles(published)),
    TRANSCRIBEPSY_EU,
    'ios',
    24
  )

  t.is(set?.files[0]?.targetName, `${EU}.gguf`)
  t.is(set?.files.length, 1 + published.length * COMPONENTS.length)
  t.alike(stagedBundles(set), [...published].sort())
  for (const name of published) {
    const file = set?.files.find((file) => file.targetName === `${name}.mlmodelc/coremldata.bin`)
    t.is(file?.registryPath, `${TRANSCRIBEPSY_EU_DIR}${name}.mlmodelc/coremldata.bin`, name)
  }
})

test('Core ML sidecars: the shared-weight bundle replaces the fixed encoders where the OS loads it', async (t) => {
  const registry = client(euBundles([...EU_FIXED, `${EU}-encoder-shared`, `${EU}-decoder`]))

  const modern = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'darwin', 24)
  t.alike(stagedBundles(modern), [`${EU}-decoder`, `${EU}-encoder-shared`], 'macOS 15 / iOS 18')

  const older = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'darwin', 23)
  t.alike(stagedBundles(older), [`${EU}-decoder`, ...EU_FIXED].sort(), 'macOS 14 / iOS 17')

  // A shared-only publication leaves an older OS on the GGUF's own encoder.
  const sharedOnly = await findCoremlCompanionSet(
    client(euBundles([`${EU}-encoder-shared`, `${EU}-decoder`])),
    TRANSCRIBEPSY_EU,
    'ios',
    23
  )
  t.alike(stagedBundles(sharedOnly), [`${EU}-decoder`])
})

test('Core ML sidecars: one registry query covers every bundle of a model', async (t) => {
  const queries: { gte?: { path?: string }; lte?: { path?: string } }[] = []
  const entries = euBundles([...EU_FIXED, `${EU}-decoder`])
  const counting = {
    findModels: async (query: { gte?: { path?: string }; lte?: { path?: string } }) => {
      queries.push(query)
      return client(entries).findModels(query as never)
    }
  } as unknown as Pick<QVACRegistryClient, 'findModels'>

  const set = await findCoremlCompanionSet(counting, TRANSCRIBEPSY_EU, 'darwin', 24)
  t.is(queries.length, 1)
  t.is(queries[0]?.gte?.path, `${TRANSCRIBEPSY_EU_DIR}${EU}-`)
  t.is(stagedBundles(set).length, 4)
})

test('getDarwinMajor: reads the kernel major on Apple platforms only', (t) => {
  t.is(
    getDarwinMajor('darwin', () => '24.1.0'),
    24,
    'macOS 15'
  )
  t.is(
    getDarwinMajor('ios', () => '24.0.0'),
    24,
    'iOS 18'
  )
  t.is(
    getDarwinMajor('darwin', () => '23.6.0'),
    23,
    'macOS 14'
  )
  t.is(
    getDarwinMajor('linux', () => '6.8.0'),
    undefined
  )
  t.is(
    getDarwinMajor('darwin', () => 'unknown'),
    undefined
  )
})

test('selectCoremlBundles: an unknown OS is taken to load the shared-weight bundle', (t) => {
  const spec = getLayoutSidecarSpec(TRANSCRIBEPSY_EU.registryPath, 's3', 'darwin')!
  const published = new Set([...EU_FIXED, `${EU}-encoder-shared`, `${EU}-decoder`])
  const pick = (darwinMajor?: number) =>
    selectCoremlBundles(spec.bundles, (bundle) => published.has(bundle.sourceName), darwinMajor)
      .map((bundle) => bundle.sourceName)
      .sort()

  t.alike(pick(undefined), [`${EU}-decoder`, `${EU}-encoder-shared`], 'unknown')
  t.alike(pick(24), [`${EU}-decoder`, `${EU}-encoder-shared`], 'Darwin 24')
  t.alike(pick(23), [`${EU}-decoder`, ...EU_FIXED].sort(), 'Darwin 23')
})

test('Core ML sidecars: the published full EU bundles stage without metadata.json', async (t) => {
  // What the registry publishes: the shared encoder and the decoder, four files each.
  const registry = client(publishedEuBundles([`${EU}-encoder-shared`, `${EU}-decoder`]))

  const set = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'darwin', 24)
  t.alike(stagedBundles(set), [`${EU}-decoder`, `${EU}-encoder-shared`])
  t.is(set?.files.length, 1 + 2 * 4, 'the GGUF and four files per bundle')
  t.absent(
    set?.files.some((file) => file.targetName.endsWith('/metadata.json')),
    'no metadata.json is asked for'
  )
  t.is(
    set?.files.find((file) => file.targetName === `${EU}-encoder-shared.mlmodelc/coremldata.bin`)
      ?.registryPath,
    `${TRANSCRIBEPSY_EU_DIR}${EU}-encoder-shared.mlmodelc/coremldata.bin`
  )

  // macOS 14 and iOS 17 cannot load the shared encoder, so only the decoder is staged.
  const older = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'ios', 23)
  t.alike(stagedBundles(older), [`${EU}-decoder`])
})

test('Core ML sidecars: a bundle missing a required component is still left out', async (t) => {
  const withoutWeights = publishedEuBundles([`${EU}-encoder-shared`, `${EU}-decoder`]).filter(
    (entry) => entry.path !== `${TRANSCRIBEPSY_EU_DIR}${EU}-decoder.mlmodelc/weights/weight.bin`
  )
  const set = await findCoremlCompanionSet(client(withoutWeights), TRANSCRIBEPSY_EU, 'darwin', 24)
  t.alike(stagedBundles(set), [`${EU}-encoder-shared`])
})

test('Core ML sidecars: a cached full EU set without metadata.json is reused', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const set = await findCoremlCompanionSet(
    client(publishedEuBundles([`${EU}-encoder-shared`, `${EU}-decoder`])),
    TRANSCRIBEPSY_EU,
    'darwin',
    24
  )
  const selection = getCoremlOsSelection(TRANSCRIBEPSY_EU, 'darwin', 24)
  await writeCachedCoremlCompanionSet(set!, cacheDir, selection)
  const cached = await readCachedCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24)
  t.alike(
    cached?.files.map((file) => file.targetName),
    set!.files.map((file) => file.targetName),
    'the four-file bundles round-trip'
  )

  // A cached bundle that lost a required file is not a usable set.
  const broken = {
    ...set!,
    files: set!.files.filter((file) => file.targetName !== `${EU}-decoder.mlmodelc/model.mil`)
  }
  await writeCachedCoremlCompanionSet(broken, cacheDir, selection)
  t.absent(await readCachedCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24))
})

test('Core ML sidecars: a set staged before an OS upgrade is looked up again', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const registry = client(publishedEuBundles([`${EU}-encoder-shared`, `${EU}-decoder`]))

  // macOS 14 stages the decoder alone and saves that choice with the set.
  const older = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'darwin', 23)
  await writeCachedCoremlCompanionSet(
    older!,
    cacheDir,
    getCoremlOsSelection(TRANSCRIBEPSY_EU, 'darwin', 23)
  )
  t.ok(
    await readCachedCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 23),
    'reused on the same OS'
  )
  t.absent(
    await readCachedCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24),
    'stale after the upgrade to macOS 15, so the loader asks the registry again'
  )

  const modern = await findCoremlCompanionSet(registry, TRANSCRIBEPSY_EU, 'darwin', 24)
  await writeCachedCoremlCompanionSet(
    modern!,
    cacheDir,
    getCoremlOsSelection(TRANSCRIBEPSY_EU, 'darwin', 24)
  )
  const cached = await readCachedCoremlCompanionSet(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24)
  t.alike(stagedBundles(cached), [`${EU}-decoder`, `${EU}-encoder-shared`])
  t.is(getCoremlOsSelection(audio8('audio8-codec-decoder-q8_0.gguf'), 'darwin', 24), '')
})

test('Core ML sidecars: a model staged from live metadata is found on disk without the catalog', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const sparse = (target: string, size: number) => {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const fd = fs.openSync(target, 'w')
    fs.ftruncateSync(fd, size)
    fs.closeSync(fd)
  }

  t.absent(
    await findCachedLiveCoremlModel(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24),
    'nothing on disk'
  )

  // The set the loader staged and saved.
  const set = await findCoremlCompanionSet(
    client(publishedEuBundles([`${EU}-encoder-shared`, `${EU}-decoder`])),
    TRANSCRIBEPSY_EU,
    'darwin',
    24
  )
  for (const file of set!.files) {
    sparse(path.join(cacheDir, 'sets', set!.setKey, file.targetName), file.expectedSize)
  }
  await writeCachedCoremlCompanionSet(
    set!,
    cacheDir,
    getCoremlOsSelection(TRANSCRIBEPSY_EU, 'darwin', 24)
  )
  t.alike(
    await findCachedLiveCoremlModel(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24),
    { path: path.join(cacheDir, 'sets', set!.setKey, `${EU}.gguf`), bundles: true },
    'the staged set'
  )
  t.absent(
    await findCachedLiveCoremlModel(TRANSCRIBEPSY_EU, 'linux', cacheDir, 24),
    'no Core ML family off Apple'
  )

  // The GGUF alone, loaded while the registry had no bundles.
  fs.rmSync(path.join(cacheDir, 'sets'), { recursive: true, force: true })
  const single = path.join(
    cacheDir,
    getSingleFileCacheName(TRANSCRIBEPSY_EU.registryPath, generateShortHash)
  )
  sparse(single, TRANSCRIBEPSY_EU.expectedSize)
  t.alike(await findCachedLiveCoremlModel(TRANSCRIBEPSY_EU, 'darwin', cacheDir, 24), {
    path: single,
    bundles: false
  })
})

// ---------------------------------------------------------------------------
// TranscribePsy 2: Hugging Face GGUFs whose bundles the registry publishes
// ---------------------------------------------------------------------------

const PSY2_BUNDLE_DIR = 'qvac_models_compiled/ggml/transcribe-psy/2026-12-16/'
const PSY2_06B_DIR =
  'qvac/TranscribePsy2-0.6B-ggufs/resolve/73eabe20227ab95d3bc4610331e62758df8614a0/'
const PSY2_SUB_DIR =
  'qvac/TranscribePsy2-250M-EU-sub-ggufs/resolve/f1e93df6b578d31f9f48a74b588f3de6c7206cab/'
const PSY2_GGUFS: [string, string][] = [
  [`${PSY2_06B_DIR}transcribepsy2-0.6b-f16.gguf`, 'transcribepsy2-0.6b'],
  [`${PSY2_06B_DIR}transcribepsy2-0.6b-q8_0.gguf`, 'transcribepsy2-0.6b'],
  [`${PSY2_06B_DIR}transcribepsy2-0.6b-q5_0-imat.gguf`, 'transcribepsy2-0.6b'],
  [`${PSY2_06B_DIR}transcribepsy2-0.6b-q4_0-imat.gguf`, 'transcribepsy2-0.6b'],
  [`${PSY2_SUB_DIR}transcribepsy2-250m-eu-sub-q8_0.gguf`, 'transcribepsy2-250m-eu-sub'],
  [`${PSY2_SUB_DIR}transcribepsy2-250m-eu-sub-q5_0-imat.gguf`, 'transcribepsy2-250m-eu-sub'],
  [`${PSY2_SUB_DIR}transcribepsy2-250m-eu-sub-q4_0-imat.gguf`, 'transcribepsy2-250m-eu-sub']
]

test('Core ML sidecars: every TranscribePsy 2 GGUF pairs with its model registry bundles on Apple', (t) => {
  for (const [registryPath, stem] of PSY2_GGUFS) {
    for (const platform of ['darwin', 'ios']) {
      const spec = getCoremlSidecarSpec(registryPath, 'hf', platform)
      // The GGUF comes from Hugging Face, the bundles from the registry's S3 directory.
      t.is(spec?.source, 's3', registryPath)
      t.is(spec?.root, PSY2_BUNDLE_DIR)
      // The addon strips the tier, `-imat` included, to find `<stem>-encoder.mlmodelc`.
      t.is(spec?.modelStem, stem)
      t.alike(
        spec?.bundles.map((bundle) => [bundle.sourceName, bundle.targetSuffix]),
        [
          [`${stem}-coreml-encoder`, '-encoder'],
          [`${stem}-coreml-decoder`, '-decoder']
        ]
      )
      t.absent(spec?.withoutBundlesUse, 'the GGUF keeps its encoder')
    }
    for (const platform of ['linux', 'win32', 'android', undefined]) {
      t.absent(getCoremlSidecarSpec(registryPath, 'hf', platform), `${platform}`)
    }
    t.absent(getCoremlSidecarSpec(registryPath, 's3', 'darwin'), 'the GGUFs are on hf only')
    t.absent(getCoremlOnlyAlternative(registryPath, 'hf'))
    t.absent(getRegistryModelPlatformRefusal(`registry://hf/${registryPath}`, 'linux'))
  }
  t.is(getCoremlSidecarSpec(TRANSCRIBEPSY_GGUF, 'hf', 'darwin'), undefined, 'first generation')
})

test('Core ML sidecars: TranscribePsy 2 stages s3 bundles beside its hf GGUF', async (t) => {
  const model = transcribePsy(`${PSY2_06B_DIR}transcribepsy2-0.6b-q5_0-imat.gguf`)
  const published = ['transcribepsy2-0.6b-coreml-encoder', 'transcribepsy2-0.6b-coreml-decoder']
  const set = await findCoremlCompanionSet(
    client(published.flatMap((name) => bundle(name, PSY2_BUNDLE_DIR))),
    model,
    'darwin'
  )

  t.is(set?.files.length, 1 + published.length * COMPONENTS.length)
  t.is(set?.files[0]?.targetName, 'transcribepsy2-0.6b-q5_0-imat.gguf')
  t.is(set?.files[0]?.registrySource, 'hf')
  t.ok(set!.files.slice(1).every((file) => file.registrySource === 's3'))
  t.alike(stagedBundles(set), ['transcribepsy2-0.6b-decoder', 'transcribepsy2-0.6b-encoder'])
  const weights = set!.files.find(
    (file) => file.targetName === 'transcribepsy2-0.6b-encoder.mlmodelc/weights/weight.bin'
  )
  t.is(
    weights?.registryPath,
    `${PSY2_BUNDLE_DIR}transcribepsy2-0.6b-coreml-encoder.mlmodelc/weights/weight.bin`
  )

  // The other model's bundles in the same directory are not staged.
  const other = await findCoremlCompanionSet(
    client(
      ['transcribepsy2-250m-eu-sub-coreml-encoder'].flatMap((name) => bundle(name, PSY2_BUNDLE_DIR))
    ),
    model,
    'darwin'
  )
  t.absent(other)
})

test('Core ML sidecars: a cached TranscribePsy 2 set keeps its two registry sources', async (t) => {
  const model = transcribePsy(`${PSY2_SUB_DIR}transcribepsy2-250m-eu-sub-q8_0.gguf`)
  const published = [
    'transcribepsy2-250m-eu-sub-coreml-encoder',
    'transcribepsy2-250m-eu-sub-coreml-decoder'
  ]
  const set = await findCoremlCompanionSet(
    client(published.flatMap((name) => bundle(name, PSY2_BUNDLE_DIR))),
    model,
    'ios'
  )
  t.ok(set)

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-coreml-cache-'))
  try {
    for (const file of set!.files) {
      const filePath = path.join(cacheDir, 'sets', set!.setKey, file.targetName)
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, Buffer.alloc(file.expectedSize))
    }
    await writeCachedCoremlCompanionSet(set!, cacheDir)
    const cached = await findLocallyCachedCoremlCompanionSet(model, 'ios', cacheDir)
    t.is(cached?.setKey, set!.setKey)
    t.is(cached?.files.length, set!.files.length)

    // Bundles recorded from the GGUF's own source are not this family's.
    const foreign = {
      ...set!,
      files: set!.files.map((file) =>
        file.key === 'modelPath' ? file : { ...file, registrySource: 'hf' }
      )
    }
    await writeCachedCoremlCompanionSet(foreign, cacheDir)
    t.absent(await readCachedCoremlCompanionSet(model, 'ios', cacheDir))
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('listPinnedCoremlBundles: TranscribePsy 2 bundles are pinned in their s3 directory', (t) => {
  const pinned = listPinnedCoremlBundles().filter((entry) =>
    entry.sourceName.startsWith('transcribepsy2-')
  )
  t.alike(pinned.map((entry) => [entry.source, entry.root, entry.sourceName]).sort(), [
    ['s3', PSY2_BUNDLE_DIR, 'transcribepsy2-0.6b-coreml-decoder'],
    ['s3', PSY2_BUNDLE_DIR, 'transcribepsy2-0.6b-coreml-encoder'],
    ['s3', PSY2_BUNDLE_DIR, 'transcribepsy2-250m-eu-sub-coreml-decoder'],
    ['s3', PSY2_BUNDLE_DIR, 'transcribepsy2-250m-eu-sub-coreml-encoder']
  ])
})
