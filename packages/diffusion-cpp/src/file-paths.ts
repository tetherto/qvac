/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules expose CommonJS export shapes. */
import path = require('bare-path')
import os = require('bare-os')
/* eslint-enable @typescript-eslint/no-require-imports */

import type { DiffusionFiles } from './index'

/** The keys a video file set adds on top of `DiffusionFiles`. */
export interface DiffusionVideoFiles {
  clipVision?: string
  audioVae?: string
  embeddingsConnectors?: string
}

const COMPANION_FILE_KEYS = [
  'clipL',
  'clipG',
  't5Xxl',
  'llm',
  'llmVision',
  'tokenizer',
  'vae',
  'taesd',
  'coremlDiffusion',
  'coremlTextEncoder',
  'coremlUnet',
  'coremlTaeDecoder',
  'esrgan',
  'highNoiseDiffusionModel',
  'uncondModel',
  'clipVision',
  'audioVae',
  'embeddingsConnectors'
] as const

export function assertAbsolute(key: string, value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`files.${key} must be an absolute path string`)
  }
  if (!path.isAbsolute(value)) {
    throw new TypeError(`files.${key} must be an absolute path (got: ${value})`)
  }
}

/**
 * Rejects a file set the engine could only report as an opaque error. Shared
 * so a fit refuses the same paths a load refuses.
 */
export function assertFilePaths(
  files: DiffusionFiles & DiffusionVideoFiles,
  hostPlatform: string = os.platform()
): void {
  assertAbsolute('model', files.model)
  for (const key of COMPANION_FILE_KEYS) {
    if (files[key] !== undefined) {
      assertAbsolute(key, files[key])
    }
  }
  if (hostPlatform !== 'darwin' && hostPlatform !== 'ios') {
    for (const key of [
      'coremlDiffusion',
      'coremlTextEncoder',
      'coremlUnet',
      'coremlTaeDecoder'
    ] as const) {
      if (files[key] !== undefined) {
        throw new TypeError(`files.${key} is supported only on macOS and iOS`)
      }
    }
  }
  if (files.coremlDiffusion && files.coremlUnet) {
    throw new TypeError('files.coremlDiffusion and files.coremlUnet are aliases; provide only one')
  }
}

/** The file-path half of `SdConfigurationParams`, without `config`. */
export interface DiffusionFilePaths {
  path: string
  diffusionModelPath: string
  highNoiseDiffusionModelPath: string
  uncondDiffusionModelPath: string
  clipLPath: string
  clipGPath: string
  t5XxlPath: string
  llmPath: string
  llmVisionPath: string
  tokenizerPath: string
  taesdPath: string
  coremlDiffusionPath: string
  coremlTextEncoderPath: string
  coremlUnetPath: string
  coremlTaeDecoderPath: string
  vaePath: string
  clipVisionPath: string
  esrganPath: string
  audioVaePath: string
  embeddingsConnectorsPath: string
}

/**
 * Maps a file set onto the keys the engine reads. A split layout carries the
 * diffusion weights under their own key and leaves `path` empty, which is how
 * the engine tells the two layouts apart.
 *
 * Shared with the image load so a fit of the same files describes them the
 * same way. The video load maps its own, keeping the weights under
 * `diffusionModelPath` whatever the companion set holds.
 */
export function toFilePaths(files: DiffusionFiles & DiffusionVideoFiles): DiffusionFilePaths {
  const isSplitLayout = !!files.llm || !!files.t5Xxl || !!files.clipL || !!files.clipG

  return {
    path: isSplitLayout ? '' : files.model,
    diffusionModelPath: isSplitLayout ? files.model : '',
    highNoiseDiffusionModelPath: files.highNoiseDiffusionModel || '',
    uncondDiffusionModelPath: files.uncondModel || '',
    clipLPath: files.clipL || '',
    clipGPath: files.clipG || '',
    t5XxlPath: files.t5Xxl || '',
    llmPath: files.llm || '',
    llmVisionPath: files.llmVision || '',
    tokenizerPath: files.tokenizer || '',
    vaePath: files.vae || '',
    taesdPath: files.taesd || '',
    coremlDiffusionPath: files.coremlDiffusion || '',
    coremlTextEncoderPath: files.coremlTextEncoder || '',
    coremlUnetPath: files.coremlUnet || '',
    coremlTaeDecoderPath: files.coremlTaeDecoder || '',
    clipVisionPath: files.clipVision || '',
    esrganPath: files.esrgan || '',
    audioVaePath: files.audioVae || '',
    embeddingsConnectorsPath: files.embeddingsConnectors || ''
  }
}
