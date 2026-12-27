import { models, type RegistryItem } from '@/models/registry/models'

// Where the models cache keeps each registry model. Pure (no fs or bare-*
// imports) so Node can load it; the loader uses the same rules.

/** detectShardedModel's filename pattern: `<base>-00001-of-00004.gguf`. */
export const SHARD_FILENAME_PATTERN = /^(.+)-(\d{5})-of-(\d{5})(\.\w+)$/

// Apple Core ML sidecars for registry GGUFs. A native addon runs a stage on a
// compiled `.mlmodelc` bundle when one sits next to the GGUF and falls back to
// ggml otherwise, so on macOS and iOS the bundle is downloaded with its GGUF
// into one companion-set directory. The registry publishes a bundle as its
// individual component files, none of which is a model constant of its own.
// TranscribePsy's Core ML distribution goes further: its GGUF carries no
// encoder weights, so that GGUF only loads with its bundles beside it.

export const COREML_COMPONENTS = [
  'analytics/coremldata.bin',
  'coremldata.bin',
  'metadata.json',
  'model.mil',
  'weights/weight.bin'
] as const

// `metadata.json` describes a compiled bundle, but Core ML loads one without
// it, and some published bundles (full TranscribePsy EU) leave it out.
const OPTIONAL_COREML_COMPONENTS: ReadonlySet<string> = new Set(['metadata.json'])

/**
 * The components of one bundle to stage, each with what `find` returned for
 * it, or `undefined` when a component Core ML needs is missing: a partial
 * `.mlmodelc` is not usable. An optional component is staged when present.
 */
export function coremlBundleComponents<T>(
  find: (component: string) => T | undefined
): { component: string; entry: T }[] | undefined {
  const staged: { component: string; entry: T }[] = []
  for (const component of COREML_COMPONENTS) {
    const entry = find(component)
    if (entry !== undefined) staged.push({ component, entry })
    else if (!OPTIONAL_COREML_COMPONENTS.has(component)) return undefined
  }
  return staged
}

/**
 * The name of the compiled Core ML bundle a source or registry path names (a
 * `.mlmodelc` directory, with or without a trailing slash), or `undefined`
 * when it names anything else. Such a source is staged as a directory: the
 * diffusion addon takes its Core ML sidecars by path instead of finding them
 * beside the GGUF.
 */
export function coremlBundleNameOf(location: string): string | undefined {
  const name = location
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop()
  return name !== undefined && name.length > '.mlmodelc'.length && name.endsWith('.mlmodelc')
    ? name
    : undefined
}

/**
 * The compiled Core ML directory a source or registry path names, or
 * `undefined` when it names anything else: a `.mlmodelc` bundle, or a folder
 * of them written with a trailing slash. A model too large for one Core ML
 * program ships as such a folder of chunk bundles (SDXL's UNet, FLUX.2-klein's
 * denoiser and Qwen3 text encoder), and the diffusion addon takes the folder.
 */
export function coremlDirectoryOf(
  location: string
): { name: string; kind: 'bundle' | 'folder' } | undefined {
  const bundleName = coremlBundleNameOf(location)
  if (bundleName !== undefined) return { name: bundleName, kind: 'bundle' }
  if (!/[\\/]$/.test(location)) return undefined
  const name = location
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop()
  return name ? { name, kind: 'folder' } : undefined
}

type BundleSpec = {
  sourceName: string
  targetSuffix: string
  /**
   * Set on a bundle that stands in for others: the target suffixes of the
   * bundles it replaces. It is staged in their place where the OS can load it
   * (see `minDarwinMajor`) and is left out everywhere else.
   */
  replaces?: readonly string[]
  /** The oldest Darwin kernel major that loads the bundle: 24 is macOS 15 and iOS 18. */
  minDarwinMajor?: number
}

/**
 * A model family whose GGUFs the native addon pairs with compiled Core ML
 * bundles staged beside them. The addon finds a bundle by name next to the
 * GGUF, as `<modelStem><targetSuffix>.mlmodelc`.
 */
type SidecarFamily = {
  /** Registry source that publishes the family's GGUFs and bundles. */
  source: 's3' | 'hf'
  /**
   * Registry source of the bundles, set when it differs from the GGUFs'
   * `source`. The bundles then always come from `root`.
   */
  bundleSource?: 's3' | 'hf'
  /**
   * Registry directory holding the family's published `.mlmodelc` bundles.
   * Omitted when the bundles sit in the GGUF's own directory, as the files of
   * one Hugging Face repository revision do.
   */
  root?: string
  /** Selects the family from a GGUF's registry path. */
  pathPattern: RegExp
  /** Captures the model stem (the filename without its quantization tier). */
  stemPattern: RegExp
  /** Bundles the pinned addon actually uses, keyed by model stem. */
  bundlesByStem: Record<string, readonly BundleSpec[]>
  /**
   * Set when the family's GGUF carries no encoder and loads only with its
   * bundles beside it: the model constant to load where the bundles cannot be
   * staged, which is every platform but macOS and iOS.
   */
  withoutBundlesUse?: string
}

export type CoremlSidecarSpec = {
  /** Registry source of the bundles. */
  source: string
  root: string
  modelStem: string
  bundles: readonly BundleSpec[]
  withoutBundlesUse?: string
}

const SIDECAR_FAMILIES: readonly SidecarFamily[] = [
  {
    // The pinned ASR addon supports these encoder sidecars. The other bundles
    // in the registry (CTC, Indic CTC, Nemotron, and TDT 1.1B) must not be
    // downloaded until the addon can actually use them. Nor is the EOU bundle:
    // it is compiled for one fixed 1101-frame (11 s) input, and the engine
    // runs an EOU encoder sidecar only on an input of exactly that length.
    // No default stream window has it (the addon's 2 s chunk gives 1401
    // frames). From qvac-fabric 500f177d4 on, staging it would also do harm:
    // with a Core ML cache directory set, the engine builds a 1301-frame EOU
    // encoder from the GGUF for 1 s chunks, and a bundle beside the GGUF
    // outranks that encoder.
    source: 's3',
    root: 'qvac_models_compiled/ggml/parakeet/2026-09-28/',
    pathPattern: /\/ggml\/parakeet\//,
    stemPattern: /^(.+)\.(?:f16|q4_0|q8_0)\.gguf$/,
    bundlesByStem: {
      'parakeet-tdt-0.6b-v3': [
        { sourceName: 'parakeet-tdt-0.6b-v3-encoder', targetSuffix: '-encoder' }
      ],
      'parakeet-unified-en-0.6b': [
        { sourceName: 'parakeet-unified-en-0.6b-encoder', targetSuffix: '-encoder' }
      ],
      'diar_streaming_sortformer_4spk-v2.1': [
        { sourceName: 'diar_streaming_sortformer_4spk-v2.1-encoder', targetSuffix: '-encoder' },
        {
          sourceName: 'diar_streaming_sortformer_4spk-v2.1-encoder-bypass-pre-encode',
          targetSuffix: '-encoder-bypass-pre-encode'
        }
      ]
    }
  },
  {
    // TranscribePsy EU-sub's Core ML distribution is published on Hugging Face
    // as an encoder-less GGUF with its encoder and decoder bundles beside it;
    // the ASR addon runs both stages on the Neural Engine. The full EU-sub GGUF
    // (`transcribepsy-250m-eu-sub.gguf`) has no sidecar and runs on ggml. The
    // 25-language TranscribePsy-250M-EU has a family of its own below: these
    // bundles lack its CAFE adapters and language gate, and the addon rejects
    // them for it.
    source: 'hf',
    pathPattern: /^qvac\/TranscribePsy-250M-EU-sub-coreml\/resolve\//,
    stemPattern: /^(transcribepsy-250m-eu-sub-coreml)\.gguf$/,
    bundlesByStem: {
      'transcribepsy-250m-eu-sub-coreml': [
        { sourceName: 'transcribepsy-250m-eu-sub-coreml-encoder', targetSuffix: '-encoder' },
        { sourceName: 'transcribepsy-250m-eu-sub-coreml-decoder', targetSuffix: '-decoder' }
      ]
    },
    withoutBundlesUse: 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0'
  },
  {
    // The 25-language TranscribePsy-250M-EU GGUF keeps every encoder weight, so
    // each bundle is optional and the addon falls back to ggml without them. It
    // runs `run()` on three fixed 15 s programs (the English trunk, the CAFE
    // adapter route and the language gate), or on one shared-weight bundle on
    // macOS 15 and iOS 18 or later; the decoder bundle batches long offline
    // inputs; streaming and unwindowed runs need the FP32 `-flexible` programs.
    // The registry publishes the shared encoder and the decoder, without
    // `metadata.json`, in a later directory than the GGUF; the other bundles
    // are staged too once they are published there. The optional macOS-only
    // `-fp32-<frames>` programs carry their capacity in their names and are
    // not staged.
    source: 's3',
    root: 'qvac_models_compiled/ggml/transcribe-psy/2026-11-25/',
    pathPattern: /\/ggml\/transcribepsy\//,
    stemPattern: /^(transcribepsy-250m-eu)\.gguf$/,
    bundlesByStem: {
      'transcribepsy-250m-eu': [
        { sourceName: 'transcribepsy-250m-eu-encoder', targetSuffix: '-encoder' },
        { sourceName: 'transcribepsy-250m-eu-encoder-other', targetSuffix: '-encoder-other' },
        { sourceName: 'transcribepsy-250m-eu-encoder-gate', targetSuffix: '-encoder-gate' },
        {
          sourceName: 'transcribepsy-250m-eu-encoder-shared',
          targetSuffix: '-encoder-shared',
          replaces: ['-encoder', '-encoder-other', '-encoder-gate'],
          minDarwinMajor: 24
        },
        { sourceName: 'transcribepsy-250m-eu-decoder', targetSuffix: '-decoder' },
        {
          sourceName: 'transcribepsy-250m-eu-encoder-flexible',
          targetSuffix: '-encoder-flexible'
        },
        {
          sourceName: 'transcribepsy-250m-eu-encoder-other-flexible',
          targetSuffix: '-encoder-other-flexible'
        },
        {
          sourceName: 'transcribepsy-250m-eu-encoder-gate-flexible',
          targetSuffix: '-encoder-gate-flexible'
        }
      ]
    }
  },
  {
    // TranscribePsy 2 publishes its GGUFs on Hugging Face and its Neural Engine
    // encoder and decoder bundles in the registry's own directory. Every
    // quantization tier of a model shares one pair: the ASR addon strips the
    // tier (`-q8_0`, `-q5_0-imat`) from the GGUF name and looks for
    // `<stem>-encoder.mlmodelc` and `<stem>-decoder.mlmodelc` beside it. The
    // GGUFs keep every weight, so a model without its bundles runs on ggml.
    source: 'hf',
    bundleSource: 's3',
    root: 'qvac_models_compiled/ggml/transcribe-psy/2026-12-16/',
    pathPattern: /^qvac\/TranscribePsy2-[^/]+-ggufs\/resolve\//,
    stemPattern: /^(transcribepsy2-.+?)-(?:f16|q8_0|q5_0|q4_0)(?:-imat)?\.gguf$/,
    bundlesByStem: {
      'transcribepsy2-0.6b': [
        { sourceName: 'transcribepsy2-0.6b-coreml-encoder', targetSuffix: '-encoder' },
        { sourceName: 'transcribepsy2-0.6b-coreml-decoder', targetSuffix: '-decoder' }
      ],
      'transcribepsy2-250m-eu-sub': [
        { sourceName: 'transcribepsy2-250m-eu-sub-coreml-encoder', targetSuffix: '-encoder' },
        { sourceName: 'transcribepsy2-250m-eu-sub-coreml-decoder', targetSuffix: '-decoder' }
      ]
    }
  },
  {
    // The TTS addon runs the Audio8 codec's synthesis stack on this bundle when
    // it sits beside the codec decoder GGUF. Every quantization tier shares the
    // one bundle, which is why its name drops the tier.
    source: 's3',
    root: 'qvac_models_compiled/ggml/audio8/2026-09-30/',
    pathPattern: /\/ggml\/audio-?8\//,
    stemPattern: /^(.+)-(?:f16|f32|q8_0)\.gguf$/,
    bundlesByStem: {
      'audio8-codec-decoder': [{ sourceName: 'audio8-codec-decoder', targetSuffix: '' }]
    }
  },
  {
    // The AudioGen addon decodes ACE-Step's latent on this bundle when it sits
    // beside the VAE GGUF as `vae-decoder.mlmodelc`, and on ggml otherwise.
    // The bundle was published after the GGUF, in a later registry directory.
    source: 's3',
    root: 'qvac_models_compiled/ggml/acestep/2026-10-28/',
    pathPattern: /\/ggml\/acestep\//,
    stemPattern: /^(vae)-BF16\.gguf$/,
    bundlesByStem: {
      vae: [{ sourceName: 'vae-decoder', targetSuffix: '-decoder' }]
    }
  }
]

/**
 * Every bundle a family stages from its pinned registry directory. The catalog
 * generator checks each pin against the newest build the registry publishes.
 */
export function listPinnedCoremlBundles(): { source: string; root: string; sourceName: string }[] {
  return SIDECAR_FAMILIES.flatMap(({ source, bundleSource, root, bundlesByStem }) =>
    root === undefined
      ? []
      : Object.values(bundlesByStem).flatMap((bundles) =>
          bundles.map(({ sourceName }) => ({ source: bundleSource ?? source, root, sourceName }))
        )
  )
}

function basename(registryPath: string): string {
  return registryPath.split('/').pop() || registryPath
}

export function getCoremlSidecarSpec(
  registryPath: string,
  registrySource: string,
  platform: string | undefined
): CoremlSidecarSpec | undefined {
  if (platform !== 'darwin' && platform !== 'ios') return undefined

  const filename = registryPath.split('/').pop() || ''
  for (const family of SIDECAR_FAMILIES) {
    if (family.source !== registrySource || !family.pathPattern.test(registryPath)) continue
    const modelStem = filename.match(family.stemPattern)?.[1]
    const bundles = modelStem ? family.bundlesByStem[modelStem] : undefined
    if (modelStem && bundles) {
      return {
        source: family.bundleSource ?? family.source,
        root: family.root ?? registryPath.slice(0, registryPath.length - filename.length),
        modelStem,
        bundles,
        ...(family.withoutBundlesUse !== undefined && {
          withoutBundlesUse: family.withoutBundlesUse
        })
      }
    }
  }
  return undefined
}

/**
 * The bundles to stage, given which of them are published completely. A
 * bundle that replaces others is staged in their place when it is complete
 * and the OS loads it, and is left out otherwise, so a device never downloads
 * both. `darwinMajor` is the Darwin kernel major of the device that loads the
 * model; when it is unknown the OS is taken to load every bundle.
 */
export function selectCoremlBundles(
  bundles: readonly BundleSpec[],
  isComplete: (bundle: BundleSpec) => boolean,
  darwinMajor?: number
): BundleSpec[] {
  const complete = bundles.filter(isComplete)
  const replaced = new Set<string>()
  const staged: BundleSpec[] = []
  for (const bundle of complete) {
    if (!bundle.replaces) continue
    if (osLoads(bundle, darwinMajor)) bundle.replaces.forEach((suffix) => replaced.add(suffix))
    else replaced.add(bundle.targetSuffix)
  }
  for (const bundle of complete) {
    if (!replaced.has(bundle.targetSuffix)) staged.push(bundle)
  }
  return staged
}

function osLoads(bundle: BundleSpec, darwinMajor: number | undefined): boolean {
  return (
    bundle.minDarwinMajor === undefined ||
    darwinMajor === undefined ||
    darwinMajor >= bundle.minDarwinMajor
  )
}

/**
 * The part of the bundle selection that depends on the OS: the replacing
 * bundles this OS loads, or `''` for a family with none. A set staged under
 * one selection is stale under another, such as after an upgrade to macOS 15.
 */
export function coremlOsSelection(bundles: readonly BundleSpec[], darwinMajor?: number): string {
  return bundles
    .filter((bundle) => bundle.replaces && osLoads(bundle, darwinMajor))
    .map((bundle) => bundle.targetSuffix)
    .join(',')
}

/** The string a Core ML companion set's key is the short hash of. */
export function getCoremlSetKeySource(model: RegistryItem, spec: CoremlSidecarSpec): string {
  return `${model.registrySource}:${model.registryPath}:coreml:${spec.root}`
}

/**
 * The catalog entries of every bundle the loader stages from the catalog, each
 * with the name it takes in the set directory. A bundle missing a component
 * is left out: a partial `.mlmodelc` is not usable. `darwinMajor` picks
 * between a shared-weight bundle and the ones it replaces, as
 * `selectCoremlBundles` describes.
 */
export function getCatalogCoremlSidecars(
  spec: CoremlSidecarSpec,
  darwinMajor?: number
): { key: string; targetName: string; entry: RegistryItem }[] {
  const componentsOf = (bundle: BundleSpec) => {
    const registryPrefix = `${spec.root}${bundle.sourceName}.mlmodelc/`
    return coremlBundleComponents((component) =>
      models.find(
        (entry) =>
          entry.registrySource === spec.source && entry.registryPath === registryPrefix + component
      )
    )
  }
  const sidecars: { key: string; targetName: string; entry: RegistryItem }[] = []
  const staged = selectCoremlBundles(
    spec.bundles,
    (bundle) => componentsOf(bundle) !== undefined,
    darwinMajor
  )
  for (const bundle of staged) {
    for (const { component, entry } of componentsOf(bundle)!) {
      sidecars.push({
        key: `${bundle.sourceName}/${component}`,
        targetName: `${spec.modelStem}${bundle.targetSuffix}.mlmodelc/${component}`,
        entry
      })
    }
  }
  return sidecars
}

/**
 * Whether the loader also accepts a companion set kept in the legacy flat
 * cache, one file per registry path. Only translation sets: their runtime
 * takes each file by its own path.
 */
export function acceptsLegacyFlatCache(addon: RegistryItem['addon']): boolean {
  return addon === 'nmt'
}

const MAX_APP_FOLDER_LENGTH = 100
const APP_NAME_PART = /^[a-z0-9_-](?:[a-z0-9._-]*[a-z0-9_-])?$/
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i
// Windows reserves these before any extension, so `aux.py-<hash>` is still refused.
const WINDOWS_RESERVED_STEM = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

/**
 * The folder an app's storage sits in under `<home>/.qvac/apps/`. A lowercase
 * package name is its own folder, and `@scope/name` becomes `scope+name`. Any
 * other name keeps a readable, path-safe prefix followed by a hash of the name,
 * so names that differ only in case or unsafe characters never share a folder.
 */
export function getAppFolderName(appName: string): string {
  const name = appName.trim()
  const scoped = /^@([^/]+)\/([^/]+)$/.exec(name)
  const parts = scoped ? [scoped[1]!, scoped[2]!] : [name]
  const readable = parts.join('+')
  if (
    readable.length <= MAX_APP_FOLDER_LENGTH &&
    parts.every((part) => APP_NAME_PART.test(part) && !WINDOWS_RESERVED_NAME.test(part))
  ) {
    return readable
  }
  const hash = `-${fnv1a(name)}`
  const safe = readable.replace(/[^A-Za-z0-9._+-]/g, '_').replace(/^\./, '_')
  const prefix = (WINDOWS_RESERVED_STEM.test(safe) ? `_${safe}` : safe).slice(
    0,
    MAX_APP_FOLDER_LENGTH - hash.length
  )
  return `${prefix || '_'}${hash}`
}

// Pure on purpose: this module stays free of bare-crypto.
function fnv1a(input: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193) >>> 0
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

/** A single-file model's name in the models cache directory. */
export function getSingleFileCacheName(
  registryPath: string,
  shortHash: (input: string) => string
): string {
  return `${shortHash(registryPath)}_${basename(registryPath)}`
}

export type ModelCacheLayout = {
  /** The model's file or set directory, relative to the models cache directory. */
  path: string
  /** Every registry-pinned file the model needs, relative to the models cache directory. */
  files: { path: string; size: number; sha256: string }[]
}

/**
 * Where the loader keeps `model`, or `undefined` for a sharded model (its
 * `sharded/` directory is not described here) or a Core ML model whose bundles
 * the catalog lacks (the loader asks the live registry). `shortHash` is
 * generateShortHash, passed in to avoid bare-crypto. `darwinMajor` is the
 * Darwin kernel major of the Apple device, which picks between a shared-weight
 * Core ML bundle and the bundles it replaces; leave it out to assume an OS that
 * loads the shared one (macOS 15 and iOS 18 or later).
 */
export function getModelCacheLayout(
  model: RegistryItem,
  platform: string | undefined,
  shortHash: (input: string) => string,
  darwinMajor?: number
): ModelCacheLayout | undefined {
  const filename = basename(model.registryPath)
  if (SHARD_FILENAME_PATTERN.test(filename)) return undefined

  const set = (setKey: string, files: { targetName: string; size: number; sha256: string }[]) => ({
    path: `sets/${setKey}`,
    files: files.map((file) => ({
      path: `sets/${setKey}/${file.targetName}`,
      size: file.size,
      sha256: file.sha256
    }))
  })

  const spec = getCoremlSidecarSpec(model.registryPath, model.registrySource, platform)
  if (spec) {
    const sidecars = getCatalogCoremlSidecars(spec, darwinMajor)
    if (sidecars.length === 0) return undefined
    return set(shortHash(getCoremlSetKeySource(model, spec)), [
      { targetName: filename, size: model.expectedSize, sha256: model.sha256Checksum },
      ...sidecars.map(({ targetName, entry }) => ({
        targetName,
        size: entry.expectedSize,
        sha256: entry.sha256Checksum
      }))
    ])
  }

  if (model.companionSet) {
    return set(
      model.companionSet.setKey,
      model.companionSet.files.map((file) => ({
        targetName: file.targetName,
        size: file.expectedSize,
        sha256: file.sha256Checksum
      }))
    )
  }

  const single = getSingleFileCacheName(model.registryPath, shortHash)
  return {
    path: single,
    files: [{ path: single, size: model.expectedSize, sha256: model.sha256Checksum }]
  }
}
