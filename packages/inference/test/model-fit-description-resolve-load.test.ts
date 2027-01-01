import test from 'brittle'
import { z } from 'zod'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'

import { PluginNotFoundError } from '@/errors/index'
import { registerPlugin, clearPlugins } from '@/plugins/registry'
import { definePlugin, type ResolveContext } from '@/schemas/plugin'
import { ModelType, type RuntimeContext } from '@/schemas/index'
import { resolveLoadFromStubs } from '@/model-fit/description/resolve-load'
import { audioGenPlugin } from '@/plugins/builtin/audiogen-ggml/plugin'
import { objectPosePlugin } from '@/plugins/builtin/ggml-object-pose/plugin'
import { assessModelFit } from '@/model-fit/assess'
import {
  getModelByPath,
  models,
  WORLDGROUND3D_2B_HEAD_F16,
  type RegistryItem
} from '@/models/registry/models'
import { getRuntimeContext } from '@/runtime/state'
import {
  getCoremlSidecarSpec,
  getModelCacheLayout,
  getSingleFileCacheName,
  type ModelCacheLayout
} from '@/utils/cache/layout'
import { getCoremlOnlyAlternative } from '@/handlers/load-model/coreml-sidecars'
import { generateShortHash } from '@/utils/formatting'
import {
  getCoremlBundle,
  getCoremlBundleDir,
  getCoremlBundleSetKey,
  writeCachedCoremlBundleSet,
  type CoremlBundle
} from '@/handlers/load-model/coreml-bundle'
import { calculateFileChecksum } from '@/utils/checksum'
import type { FitBlobBinding } from '@/model-fit/description/fetch'
import { useTestCacheDir } from './fixtures/test-cache'

function scratchFile(name: string): string {
  const dir = path.join(os.tmpdir(), `fit-load-${Math.random().toString(36).slice(2)}`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(fs.realpathSync(dir), name)
  fs.writeFileSync(file, 'weights')
  return file
}

type CoremlCompanionSet = NonNullable<RegistryItem['companionSet']>

function layoutOf(entry: RegistryItem): ModelCacheLayout {
  const layout = getModelCacheLayout(entry, getRuntimeContext().platform, generateShortHash)
  if (layout === undefined) throw new Error(`${entry.name} has no cache layout`)
  return layout
}

function smallestEntry(matches: (entry: RegistryItem) => boolean): RegistryItem {
  const entry = (models as readonly RegistryItem[])
    .filter(matches)
    .sort((a, b) => a.expectedSize - b.expectedSize)[0]
  if (entry === undefined) throw new Error('no catalog entry matches')
  return entry
}

/**
 * Lays out a catalog model in the test models cache the way the loader does,
 * as sparse files of the registry sizes, and removes them on teardown.
 */
function cacheCatalogModel(
  t: { teardown(fn: () => void): void },
  entry: RegistryItem,
  sizeOf: (size: number) => number = (size) => size
): string {
  const cacheDir = useTestCacheDir()
  const layout = layoutOf(entry)
  for (const file of layout.files) sparseFile(path.join(cacheDir, file.path), sizeOf(file.size))
  t.teardown(() => fs.rmSync(path.join(cacheDir, layout.path), { recursive: true, force: true }))
  return cacheDir
}

/**
 * Lays out a companion set in the legacy flat cache, one file per registry
 * path, and removes the files on teardown. Returns the primary file's path.
 */
function cacheLegacyFlatSet(t: { teardown(fn: () => void): void }, entry: RegistryItem): string {
  const cacheDir = useTestCacheDir()
  const { files, primaryKey } = entry.companionSet!
  const paths = files.map((file) =>
    path.join(cacheDir, getSingleFileCacheName(file.registryPath, generateShortHash))
  )
  files.forEach((file, index) => sparseFile(paths[index]!, file.expectedSize))
  t.teardown(() => paths.forEach((file) => fs.rmSync(file, { force: true })))
  return paths[files.findIndex((file) => file.key === primaryKey)]!
}

const OFF_CATALOG_ROOT = 'qvac_models_compiled/coreml/test-only/2026-12-17/'

/** What the fake registry serves for a blob: its length in 0x01 bytes. */
function servedBytes(length: number): Buffer {
  return Buffer.alloc(length, 1)
}

/** A registry that serves `servedBytes` for every blob. */
const fakeRegistry = {
  downloadBlob: async (binding: { byteLength: number }, outputFile: string) => {
    fs.writeFileSync(outputFile, servedBytes(binding.byteLength))
  }
}

async function digestOf(bytes: Buffer): Promise<string> {
  const file = scratchFile('digest.bin')
  try {
    fs.writeFileSync(file, bytes)
    return await calculateFileChecksum(file)
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  }
}

/**
 * A Core ML bundle the catalog does not list, with the listing the loader
 * saves when it downloads one. The files themselves are left to the test; the
 * listing's root `coremldata.bin` digest is that of `servedBytes`.
 */
async function offCatalogBundle(
  t: { teardown(fn: () => void): void },
  name: string
): Promise<{ bundle: CoremlBundle; set: CoremlCompanionSet; cacheDir: string }> {
  const cacheDir = useTestCacheDir()
  const bundle = getCoremlBundle('s3', `${OFF_CATALOG_ROOT}${name}`)!
  const keys = ['analytics/coremldata.bin', 'coremldata.bin', 'model.mil', 'weights/weight.bin']
  const specDigest = await digestOf(servedBytes(32))
  const set: CoremlCompanionSet = {
    setKey: getCoremlBundleSetKey(bundle),
    primaryKey: 'coremldata.bin',
    files: keys.map((key, index) => ({
      key,
      registryPath: `${bundle.bundlePath}/${key}`,
      registrySource: 's3',
      targetName: `${bundle.bundleName}/${key}`,
      expectedSize: 16 * (index + 1),
      sha256Checksum: key === 'coremldata.bin' ? specDigest : 'a'.repeat(64),
      blobCoreKey: 'test-core',
      blobBlockOffset: index,
      blobBlockLength: 1,
      blobByteOffset: 0,
      primary: key === 'coremldata.bin'
    }))
  }
  await writeCachedCoremlBundleSet(set, cacheDir)
  t.teardown(() =>
    fs.rmSync(path.join(cacheDir, 'sets', set.setKey), { recursive: true, force: true })
  )
  return { bundle, set, cacheDir }
}

function sparseFile(target: string, size: number): void {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const fd = fs.openSync(target, 'w')
  fs.ftruncateSync(fd, size)
  fs.closeSync(fd)
}

function catalogSrc(entry: RegistryItem) {
  return {
    src: `registry://${entry.registrySource}/${entry.registryPath}`,
    sha256Checksum: entry.sha256Checksum,
    registryPath: entry.registryPath,
    registrySource: entry.registrySource
  }
}

const isTranslationSet = (entry: RegistryItem) =>
  entry.addon === 'nmt' && entry.companionSet !== undefined

const isSingleFile = (entry: RegistryItem) => {
  const layout = getModelCacheLayout(entry, getRuntimeContext().platform, generateShortHash)
  return layout?.files.length === 1 && layout.files[0]?.path === layout.path
}

/**
 * Stands in for a real engine plugin: strips its companion source the way every
 * builtin does, and returns the artifact under the key its addon reads.
 */
function companionPlugin(modelType: string) {
  return definePlugin({
    modelType,
    displayName: 'test',
    addonPackage: '@qvac/test',
    loadConfigSchema: z.record(z.string(), z.unknown()),
    createModel: (() => {
      throw new Error('not loaded in this test')
    }) as never,
    handlers: {},
    async resolveConfig(config: Record<string, unknown>, ctx: ResolveContext) {
      const { companionSrc, ...rest } = config
      if (companionSrc === undefined) return { config: rest }
      return {
        config: rest,
        artifacts: { companionPath: await ctx.resolveModelPath(companionSrc as never) }
      }
    }
  } as never)
}

test('resolve load: reads a source already on disk rather than fetching a stub', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const model = scratchFile('model.gguf')

  const resolved = await resolveLoadFromStubs({
    modelSrc: model,
    modelType: ModelType.llamacppCompletion,
    modelConfig: { ctxSize: 4096 }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, model, 'the file itself describes the load better than a stub')
  await resolved.release()
})

test('resolve load: a relative source on disk resolves to an absolute path', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const model = scratchFile('model.gguf')
  const companion = scratchFile('companion.gguf')

  const resolved = await resolveLoadFromStubs({
    modelSrc: path.relative(os.cwd(), model),
    modelType: ModelType.llamacppCompletion,
    modelConfig: { companionSrc: path.relative(os.cwd(), companion) }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, model)
  t.is(resolved.artifacts['companionPath'], companion)
  await resolved.release()
})

test('resolve load: takes the config and artifact keys from the plugin', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const model = scratchFile('model.gguf')
  const companion = scratchFile('companion.gguf')

  const resolved = await resolveLoadFromStubs({
    modelSrc: model,
    modelType: ModelType.llamacppCompletion,
    modelConfig: { ctxSize: 4096, companionSrc: companion }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.alike(resolved.artifacts, { companionPath: companion }, 'keyed as the engine reads it')
  t.alike(resolved.modelConfig, { ctxSize: 4096 }, 'the source field is stripped')
  await resolved.release()
})

test('resolve load: a load whose sources are all config fields needs no primary', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.audiogenGgml))
  const companion = scratchFile('stage.gguf')

  const resolved = await resolveLoadFromStubs({
    modelType: ModelType.audiogenGgml,
    modelConfig: { companionSrc: companion }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, '', 'nothing to resolve a primary path from')
  t.alike(resolved.artifacts, { companionPath: companion })
  await resolved.release()
})

test('resolve load: a model type with no plugin throws as the load does', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)

  await t.exception(
    resolveLoadFromStubs({
      modelSrc: scratchFile('model.gguf'),
      modelType: ModelType.llamacppCompletion,
      modelConfig: {}
    }),
    PluginNotFoundError as never
  )
})

// A source naming neither a local file nor registry coordinates has no stub to
// fetch, so the load cannot be described at all.
test('resolve load: a source with no registry coordinates resolves no stub', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))

  const resolved = await resolveLoadFromStubs({
    modelSrc: 'https://example.invalid/model.gguf',
    modelType: ModelType.llamacppCompletion,
    modelConfig: {}
  })

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'unresolvable-ref')
})

// No fitter reads a compiled Core ML bundle, and the registry has no stub of a
// directory: the plugin's fit request answers for the load instead.
test('resolve load: a Core ML bundle source is passed through without a stub', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const model = scratchFile('model.gguf')
  const looked: string[] = []

  for (const bundle of [
    'registry://s3/qvac_models_compiled/ggml/stable-diffusion/2026-11-19/sdxs_unet_fp16.mlmodelc',
    '/missing/models/taesd_decoder.mlmodelc/',
    // A folder of chunk bundles, as the FLUX.2 Core ML sidecars publish them.
    'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/klein4b_512/'
  ]) {
    const resolved = await resolveLoadFromStubs(
      {
        modelSrc: model,
        modelType: ModelType.llamacppCompletion,
        modelConfig: { companionSrc: bundle }
      },
      {
        getEntry: async (registryPath) => {
          looked.push(registryPath)
          return null
        }
      }
    )

    t.is(resolved.status, 'resolved', bundle)
    if (resolved.status !== 'resolved') continue
    t.alike(resolved.artifacts, { companionPath: bundle })
    await resolved.release()
  }
  t.alike(looked, [], 'the registry is never asked for a bundle stub')
})

test('resolve load: a registry address names its catalog entry to the registry', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const entry = smallestEntry(isSingleFile)
  const looked: string[][] = []

  const resolved = await resolveLoadFromStubs(
    {
      modelSrc: `registry://${entry.registrySource}/${entry.registryPath}`,
      modelType: ModelType.llamacppCompletion,
      modelConfig: {}
    },
    {
      getEntry: async (registryPath, registrySource) => {
        looked.push([registryPath, registrySource])
        return null
      }
    }
  )

  t.alike(looked, [[entry.registryPath, entry.registrySource]])
  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'not-in-registry')
})

test('resolve load: a minimax pair on disk resolves to the artifacts its plugin loads', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(audioGenPlugin)
  const lm = scratchFile('mm3-lm-q8.gguf')
  const synth = scratchFile('mm3-synth-q8.gguf')

  const resolved = await resolveLoadFromStubs({
    modelType: ModelType.audiogenGgml,
    modelConfig: { engine: 'minimax', lmModelSrc: lm, synthModelSrc: synth, device: 'gpu' }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.alike(resolved.artifacts, { lmModelPath: lm, synthModelPath: synth })
  await resolved.release()
})

test('resolve load: a minimax load naming both useGpu and device throws as the load does', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(audioGenPlugin)

  await t.exception(
    resolveLoadFromStubs({
      modelType: ModelType.audiogenGgml,
      modelConfig: {
        engine: 'minimax',
        lmModelSrc: scratchFile('mm3-lm-q8.gguf'),
        synthModelSrc: scratchFile('mm3-synth-q8.gguf'),
        useGpu: true,
        device: 'gpu'
      }
    }),
    Error as never
  )
})

test('assessModelFit rejects mobile grounding even before the bundle is cached', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(objectPosePlugin)
  useTestCacheDir()
  onPlatform(t, 'android')
  const candidate = {
    modelSrc: WORLDGROUND3D_2B_HEAD_F16,
    modelConfig: { mode: 'grounding' }
  }
  const desktopOnly = /WorldGround3D is available on desktop only/
  await t.exception(assessModelFit([candidate]), desktopOnly, 'uncached')
  cacheCatalogModel(t, getModelByPath(candidate.modelSrc.registryPath)!)
  await t.exception(assessModelFit([candidate]), desktopOnly, 'cached')
})

test('resolve load: a translation source not on disk fetches no stub', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.nmtcppTranslation))

  const resolved = await resolveLoadFromStubs({
    modelSrc: {
      src: 'registry://s3/models/model.enfr.intgemm.alphas.bin',
      sha256Checksum: 'a'.repeat(64),
      registryPath: 'models/model.enfr.intgemm.alphas.bin',
      registrySource: 's3'
    },
    modelType: ModelType.nmtcppTranslation,
    modelConfig: {}
  })

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'files-only-engine')
})

test('resolve load: a translation model in the legacy flat cache is read from there', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.nmtcppTranslation))
  const entry = smallestEntry(isTranslationSet)
  const primary = cacheLegacyFlatSet(t, entry)

  const resolved = await resolveLoadFromStubs({
    modelSrc: catalogSrc(entry),
    modelType: ModelType.nmtcppTranslation,
    modelConfig: {}
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, primary)
  await resolved.release()
})

test('resolve load: a downloaded translation model is read from the models cache', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.nmtcppTranslation))
  const entry = smallestEntry(isTranslationSet)
  const cacheDir = cacheCatalogModel(t, entry)
  const primary = entry.companionSet!.files.find(
    (file) => file.key === entry.companionSet!.primaryKey
  )!

  const resolved = await resolveLoadFromStubs({
    modelSrc: catalogSrc(entry),
    modelType: ModelType.nmtcppTranslation,
    modelConfig: {}
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, path.join(cacheDir, layoutOf(entry).path, primary.targetName))
  await resolved.release()
})

test('resolve load: a downloaded single-file model is read from the models cache', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.llamacppCompletion))
  const entry = smallestEntry(isSingleFile)
  const cacheDir = cacheCatalogModel(t, entry)

  const resolved = await resolveLoadFromStubs({
    modelSrc: catalogSrc(entry),
    modelType: ModelType.llamacppCompletion,
    modelConfig: {}
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, path.join(cacheDir, layoutOf(entry).path))
  await resolved.release()
})

function onPlatform(
  t: { teardown(fn: () => void): void },
  target: RuntimeContext['platform']
): void {
  const context = getRuntimeContext()
  const platform = context.platform
  context.platform = target
  t.teardown(() => {
    if (platform === undefined) delete context.platform
    else context.platform = platform
  })
}

/** A Parakeet GGUF whose catalog lists its Core ML bundles, and that loads without them. */
const isCoremlFamilyGguf = (entry: RegistryItem) =>
  entry.addon === 'parakeet' &&
  getCoremlSidecarSpec(entry.registryPath, entry.registrySource, 'darwin') !== undefined &&
  getCoremlOnlyAlternative(entry.registryPath, entry.registrySource) === undefined &&
  (getModelCacheLayout(entry, 'darwin', generateShortHash)?.files.length ?? 0) > 1

/** The encoder-less GGUF of a Core ML distribution, which loads only with its bundles. */
const isCoremlOnlyGguf = (entry: RegistryItem) =>
  entry.addon === 'parakeet' &&
  getCoremlOnlyAlternative(entry.registryPath, entry.registrySource) !== undefined

/**
 * Caches a catalog GGUF alone in the single-file cache, as the loader does
 * when none of its bundles could be staged. Returns the file's path.
 */
function cacheGgufAlone(t: { teardown(fn: () => void): void }, entry: RegistryItem): string {
  const cacheDir = useTestCacheDir()
  const gguf = path.join(cacheDir, getSingleFileCacheName(entry.registryPath, generateShortHash))
  sparseFile(gguf, entry.expectedSize)
  t.teardown(() => fs.rmSync(gguf, { force: true }))
  return gguf
}

/** Resolves a Parakeet load offline, recording each registry path the fit asks about. */
async function resolveParakeetOffline(entry: RegistryItem, looked: string[]) {
  return await resolveLoadFromStubs(
    { modelSrc: catalogSrc(entry), modelType: ModelType.parakeetTranscription, modelConfig: {} },
    {
      getEntry: async (registryPath) => {
        looked.push(registryPath)
        throw new Error('offline')
      }
    }
  )
}

test('resolve load: a Core ML model downloaded with its bundles is read from its set', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.parakeetTranscription))
  onPlatform(t, 'darwin')
  const entry = smallestEntry(isCoremlFamilyGguf)
  const cacheDir = cacheCatalogModel(t, entry)
  const layout = layoutOf(entry)
  const looked: string[] = []

  const resolved = await resolveParakeetOffline(entry, looked)

  t.alike(looked, [], 'the registry is not asked')
  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, path.join(cacheDir, layout.path, path.basename(entry.registryPath)))
  await resolved.release()
})

// When a bundle fails to stage, the loader caches and loads the GGUF alone. The
// next online load stages the bundles the catalog lists beside it, so that GGUF
// leaves out their memory: the fit answers `unknown` rather than size a load
// smaller than the one that runs, and asks the registry nothing.
test('resolve load: a Core ML model cached without its listed bundles is unknown', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.parakeetTranscription))
  onPlatform(t, 'darwin')
  const entry = smallestEntry(isCoremlFamilyGguf)
  cacheGgufAlone(t, entry)
  const looked: string[] = []

  const resolved = await resolveParakeetOffline(entry, looked)

  t.alike(looked, [], 'the registry is not asked')
  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'coreml-bundles-not-cached')
  t.ok(resolved.message?.includes('the next load stages its Core ML bundles'), resolved.message)
})

test('resolve load: an encoder-less GGUF cached without its bundles is unknown', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.parakeetTranscription))
  onPlatform(t, 'darwin')
  const entry = smallestEntry(isCoremlOnlyGguf)
  cacheGgufAlone(t, entry)
  const looked: string[] = []

  const resolved = await resolveParakeetOffline(entry, looked)

  t.alike(looked, [], 'the registry is not asked')
  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'coreml-bundles-not-cached')
  t.ok(resolved.message?.includes('loads only with its Core ML bundles'), resolved.message)
})

test('resolve load: a partly downloaded model in the cache is not read', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.nmtcppTranslation))
  const entry = smallestEntry(isTranslationSet)
  cacheCatalogModel(t, entry, (size) => size - 1)

  const resolved = await resolveLoadFromStubs({
    modelSrc: catalogSrc(entry),
    modelType: ModelType.nmtcppTranslation,
    modelConfig: {}
  })

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'files-only-engine')
})

for (const modelType of [
  ModelType.ggmlClassification,
  ModelType.ggmlImageEmbedding,
  ModelType.ggmlStereoDepth,
  ModelType.ggmlObjectPose,
  ModelType.ggmlInstanceSegmentation
]) {
  test(`resolve load: a ${modelType} source not on disk fetches no stub`, async (t) => {
    clearPlugins()
    t.teardown(clearPlugins)
    registerPlugin(companionPlugin(modelType))

    const resolved = await resolveLoadFromStubs({
      modelSrc: {
        src: 'registry://s3/models/model.gguf',
        sha256Checksum: 'a'.repeat(64),
        registryPath: 'models/model.gguf',
        registrySource: 's3'
      },
      modelType,
      modelConfig: {}
    })

    t.is(resolved.status, 'no-stub')
    if (resolved.status !== 'no-stub') return
    t.is(resolved.reason, 'files-only-engine')
  })
}

test('resolve load: a translation source on disk is read directly', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.nmtcppTranslation))
  const model = scratchFile('model.enfr.intgemm.alphas.bin')

  const resolved = await resolveLoadFromStubs({
    modelSrc: model,
    modelType: ModelType.nmtcppTranslation,
    modelConfig: {}
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.modelPath, model)
  await resolved.release()
})

test('resolve load: diffusion can size every catalog Core ML bundle from metadata alone', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const model = scratchFile('model.gguf')
  const cacheDir = path.dirname(model)
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  // Records each placeholder rather than sizing it: the catalog's weights add
  // up to gigabytes, which a file system without sparse files would allocate.
  const staged = new Map<string, number>()
  const stageFile = async (target: string, size: number) => {
    staged.set(target, size)
    fs.writeFileSync(target, '')
  }
  // The catalog's model specs cannot be served here with their real digests,
  // so the fetch is recorded: the verified download is covered below.
  const fetched = new Map<string, FitBlobBinding>()
  const fetchCoremlModelSpec = async (binding: FitBlobBinding, target: string) => {
    fetched.set(target, binding)
    fs.writeFileSync(target, '')
    return undefined
  }
  const directories = new Set<string>()
  const weights = (models as readonly RegistryItem[]).filter(
    (m) => m.addon === 'diffusion' && m.registryPath.endsWith('.mlmodelc/weights/weight.bin')
  )
  t.ok(weights.length > 0)
  for (const weight of weights) {
    const bundle = weight.registryPath.slice(0, -'/weights/weight.bin'.length)
    const dir = bundle.replace(/[^/]*chunk\d+\.mlmodelc$/i, '')
    if (directories.has(dir)) continue
    directories.add(dir)
    staged.clear()
    fetched.clear()
    const resolved = await resolveLoadFromStubs(
      {
        modelSrc: model,
        modelType: ModelType.sdcppGeneration,
        modelConfig: { companionSrc: `registry://${weight.registrySource}/${dir}` }
      },
      { cacheDir, stageFile, fetchCoremlModelSpec }
    )
    t.is(resolved.status, 'resolved', dir)
    if (resolved.status !== 'resolved') continue
    const directory = resolved.artifacts['companionPath']!
    t.ok(path.isAbsolute(directory))
    const prefix = dir.replace(/\/$/, '') + '/'
    const components = (models as readonly RegistryItem[]).filter(
      (m) => m.registrySource === weight.registrySource && m.registryPath.startsWith(prefix)
    )
    t.is(staged.size + fetched.size, components.length, `${dir} stages every component`)
    for (const entry of components) {
      const key = entry.registryPath.slice(prefix.length)
      const file = path.join(directory, key)
      if (/(^|\.mlmodelc\/)coremldata\.bin$/.test(key)) {
        // Core ML reads the model's description from it, so it is the real file.
        t.alike(
          fetched.get(file),
          {
            coreKey: entry.blobCoreKey,
            blockOffset: entry.blobBlockOffset,
            blockLength: entry.blobBlockLength,
            byteOffset: entry.blobByteOffset,
            byteLength: entry.expectedSize,
            sha256: entry.sha256Checksum
          },
          `${entry.registryPath} fetched from its registry blob`
        )
      } else {
        t.is(staged.get(file), entry.expectedSize, `${entry.registryPath} at its catalog size`)
      }
    }
    if (dir.endsWith('/')) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(directory, '.coreml-bundle.json'), 'utf8')
      ) as {
        files: { key: string; expectedSize: number }[]
      }
      const sizes = new Map(manifest.files.map((f) => [f.key, f.expectedSize]))
      for (const entry of components) {
        t.is(sizes.get(entry.registryPath.slice(prefix.length)), entry.expectedSize)
      }
    }
    await resolved.release()
    t.absent(fs.existsSync(directory))
  }
})

test('resolve load: a Core ML bundle is staged with its fetched model spec and placeholders', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const { bundle, set } = await offCatalogBundle(t, 'staged_unet.mlmodelc')
  const model = scratchFile('model.gguf')
  const cacheDir = path.dirname(model)
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const resolved = await resolveLoadFromStubs(
    {
      modelSrc: model,
      modelType: ModelType.sdcppGeneration,
      modelConfig: { companionSrc: `registry://s3/${bundle.bundlePath}` }
    },
    { cacheDir, ...fakeRegistry }
  )

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  const directory = resolved.artifacts['companionPath']!
  t.ok(directory.startsWith(cacheDir), 'staged under the fit-stub directory')
  for (const file of set.files) {
    t.is(fs.statSync(path.join(directory, file.key)).size, file.expectedSize, file.key)
  }
  t.alike(
    fs.readFileSync(path.join(directory, 'coremldata.bin')),
    servedBytes(32),
    'the model spec holds the registry bytes'
  )
  t.alike(
    fs.readFileSync(path.join(directory, 'analytics/coremldata.bin')),
    Buffer.alloc(16),
    'every other file is a placeholder'
  )
  await resolved.release()
  t.absent(fs.existsSync(directory))
})

test('resolve load: a Core ML model spec that fails its digest leaves the load unsized', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const { bundle } = await offCatalogBundle(t, 'corrupt_spec.mlmodelc')
  const model = scratchFile('model.gguf')
  const cacheDir = path.dirname(model)
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))

  const resolved = await resolveLoadFromStubs(
    {
      modelSrc: model,
      modelType: ModelType.sdcppGeneration,
      modelConfig: { companionSrc: `registry://s3/${bundle.bundlePath}` }
    },
    {
      cacheDir,
      downloadBlob: async (binding, outputFile) => {
        fs.writeFileSync(outputFile, Buffer.alloc(binding.byteLength, 2))
      }
    }
  )

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'download-failed')
  t.ok(/hashes to/.test(resolved.message ?? ''), resolved.message)
  t.alike(
    fs.readdirSync(cacheDir).filter((name) => name.startsWith('stub-')),
    [],
    'nothing staged is left'
  )
})

test('resolve load: a Core ML model spec past the budget leaves the load unsized', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const { bundle } = await offCatalogBundle(t, 'slow_spec.mlmodelc')
  const model = scratchFile('model.gguf')
  const cacheDir = path.dirname(model)
  t.teardown(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  let settled: () => void = () => {}
  const finished = new Promise<void>((resolve) => {
    settled = resolve
  })

  const resolved = await resolveLoadFromStubs(
    {
      modelSrc: model,
      modelType: ModelType.sdcppGeneration,
      modelConfig: { companionSrc: `registry://s3/${bundle.bundlePath}` }
    },
    {
      cacheDir,
      budgetMs: 50,
      // Answers only once the budget aborts it, as a stalled download does.
      fetchCoremlModelSpec: (_binding, _target, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            resolve({ status: 'unavailable', reason: 'timed-out' })
            setTimeout(settled, 50)
          })
        })
    }
  )

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'timed-out')
  await finished
  t.alike(
    fs.readdirSync(cacheDir).filter((name) => name.startsWith('stub-')),
    [],
    'the late staging removed what it staged'
  )
})

test('resolve load: a downloaded off-catalog Core ML bundle is read from the models cache', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const { bundle, set, cacheDir } = await offCatalogBundle(t, 'downloaded_unet.mlmodelc')
  const directory = getCoremlBundleDir(bundle, cacheDir)
  for (const file of set.files) sparseFile(path.join(directory, file.key), file.expectedSize)
  const model = scratchFile('model.gguf')
  const stubs = path.dirname(model)
  t.teardown(() => fs.rmSync(stubs, { recursive: true, force: true }))
  const load = {
    modelSrc: model,
    modelType: ModelType.sdcppGeneration,
    modelConfig: { companionSrc: `registry://s3/${bundle.bundlePath}` }
  }

  const resolved = await resolveLoadFromStubs(load, {
    cacheDir: stubs,
    stageFile: async () => {
      t.fail('a cached bundle stages no placeholder')
    }
  })

  t.is(resolved.status, 'resolved')
  if (resolved.status !== 'resolved') return
  t.is(resolved.artifacts['companionPath'], directory, "the loader's own directory")
  await resolved.release()
  t.ok(fs.existsSync(directory), 'releasing the assessment leaves the models cache alone')

  // One file short of its listing: the saved listing still sizes it.
  sparseFile(path.join(directory, set.files[0]!.key), set.files[0]!.expectedSize + 1)
  const partial = await resolveLoadFromStubs(load, { cacheDir: stubs, ...fakeRegistry })
  t.is(partial.status, 'resolved')
  if (partial.status !== 'resolved') return
  const staged = partial.artifacts['companionPath']!
  t.not(staged, directory, 'an incomplete bundle is sized from placeholders')
  t.is(fs.statSync(path.join(staged, set.files[0]!.key)).size, set.files[0]!.expectedSize)
  await partial.release()
})

test('resolve load: an unwritable fit-stub directory leaves a Core ML load unsized', async (t) => {
  clearPlugins()
  t.teardown(clearPlugins)
  registerPlugin(companionPlugin(ModelType.sdcppGeneration))
  const model = scratchFile('model.gguf')
  t.teardown(() => fs.rmSync(path.dirname(model), { recursive: true, force: true }))
  const weight = (models as readonly RegistryItem[]).find(
    (m) => m.addon === 'diffusion' && m.registryPath.endsWith('.mlmodelc/weights/weight.bin')
  )!
  const bundle = weight.registryPath.slice(0, -'/weights/weight.bin'.length)

  const resolved = await resolveLoadFromStubs(
    {
      modelSrc: model,
      modelType: ModelType.sdcppGeneration,
      modelConfig: { companionSrc: `registry://${weight.registrySource}/${bundle}` }
    },
    // A regular file where the staging directory should be.
    { cacheDir: model }
  )

  t.is(resolved.status, 'no-stub')
  if (resolved.status !== 'no-stub') return
  t.is(resolved.reason, 'download-failed')
})
