import type { ModelSrcInput, SdcppConfig } from '@/schemas/index'
import { registryUrlSchema } from '@/schemas/load-model'
import { modelInputToSrcSchema } from '@/schemas/model-src-utils'
import { coremlDirectoryOf } from '@/utils/cache/layout'

/** What each Core ML sidecar replaces, for the refusal off Apple platforms. */
const SIDECARS = {
  coremlDiffusionModelSrc: "the GGUF's own denoiser",
  coremlUnetModelSrc: "the GGUF's own UNet",
  coremlTextEncoderModelSrc: 'the ggml text encoder',
  coremlTaeDecoderModelSrc: 'the ggml decoder'
} as const

type SidecarKey = keyof typeof SIDECARS

const IMAGE_ONLY_SOURCES = ['taesdModelSrc', ...(Object.keys(SIDECARS) as SidecarKey[])] as const

/**
 * The registry address of a Core ML sidecar, spelled so the registry loader
 * stages a directory: a folder of chunk bundles gets the trailing slash that
 * marks it, which callers may leave out because these sources are always
 * directories. A `.mlmodelc` bundle, a path with a file extension and any
 * other source are returned unchanged.
 */
export function coremlSidecarSource(src: ModelSrcInput): ModelSrcInput {
  const location = modelInputToSrcSchema.parse(src)
  if (!location.startsWith('registry://') || /\/$/.test(location)) return src
  const last = location.split('/').pop() ?? ''
  if (coremlDirectoryOf(location) !== undefined || last.includes('.')) return src
  return typeof src === 'string' ? `${location}/` : { ...src, src: `${location}/` }
}

/**
 * Why the load's Core ML sidecars or tiny autoencoder cannot load, or
 * `undefined` when they can. It applies the addon's own refusals before any
 * companion is downloaded, and refuses a source that cannot deliver a
 * directory: a compiled `.mlmodelc` bundle, or a folder of chunk bundles, is
 * one, so it comes from a local path or the registry, never a single-file
 * HTTP or Hyperdrive download.
 */
export function coremlSidecarRefusal(
  config: Pick<SdcppConfig, 'mode' | 'llmModelSrc' | (typeof IMAGE_ONLY_SOURCES)[number]>,
  platform: string | undefined
): string | undefined {
  const imageOnly = IMAGE_ONLY_SOURCES.find((key) => config[key] !== undefined)
  if (imageOnly && (config.mode ?? 'diffusion') !== 'diffusion') {
    return `modelConfig.${imageOnly} is image diffusion only. Use mode: 'diffusion' or remove it.`
  }

  if (config.coremlDiffusionModelSrc !== undefined && config.coremlUnetModelSrc !== undefined) {
    return (
      'modelConfig.coremlUnetModelSrc is an alias of modelConfig.coremlDiffusionModelSrc. ' +
      'Provide only one of them.'
    )
  }

  for (const [key, replaced] of Object.entries(SIDECARS) as [SidecarKey, string][]) {
    const src = config[key]
    if (src === undefined) continue

    if (platform !== undefined && platform !== 'darwin' && platform !== 'ios') {
      return (
        `modelConfig.${key} is an Apple Core ML sidecar, which loads on macOS and iOS only. ` +
        `Omit it on ${platform} to run ${replaced} instead.`
      )
    }

    const location = modelInputToSrcSchema.parse(coremlSidecarSource(src))
    const scheme = location.match(/^(https?|pear):\/\//)?.[1]
    if (scheme) {
      return (
        `modelConfig.${key} takes a local .mlmodelc directory, a folder of them, or a ` +
        `registry:// Core ML bundle. A ${scheme}:// source downloads a single file, and a ` +
        'compiled bundle is a directory.'
      )
    }
    if (location.startsWith('registry://')) {
      const url = registryUrlSchema.safeParse(location)
      if (!url.success || coremlDirectoryOf(url.data.registryPath) === undefined) {
        return (
          `modelConfig.${key} must name a compiled .mlmodelc bundle directory, or a folder ` +
          `of them ending in /, in the registry, not a file: ${location}`
        )
      }
    }
  }

  // The engine still tokenizes the prompt with the Qwen3 GGUF, without loading
  // its weights, and FLUX.2 cannot load without it.
  if (config.coremlTextEncoderModelSrc !== undefined && config.llmModelSrc === undefined) {
    return (
      'modelConfig.coremlTextEncoderModelSrc requires modelConfig.llmModelSrc: the engine ' +
      'tokenizes the prompt with the Qwen3 GGUF and skips its weights.'
    )
  }
  return undefined
}
