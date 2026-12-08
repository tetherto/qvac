'use strict'

const test = require('brittle')

const { toFilePaths } = require('../../file-paths.js')

const LTX_FILES = {
  model: '/models/ltx-video.gguf',
  t5Xxl: '/models/t5xxl.gguf',
  vae: '/models/ltx-vae.gguf',
  audioVae: '/models/ltx-audio-vae.gguf',
  embeddingsConnectors: '/models/ltx-connectors.gguf'
}

test('a video file set keeps its companion files', (t) => {
  const paths = toFilePaths(LTX_FILES)

  t.is(paths.audioVaePath, LTX_FILES.audioVae)
  t.is(paths.embeddingsConnectorsPath, LTX_FILES.embeddingsConnectors)
})

test('an absent companion file is an empty path', (t) => {
  const paths = toFilePaths({ model: '/models/sd.gguf' })

  t.is(paths.audioVaePath, '')
  t.is(paths.embeddingsConnectorsPath, '')
  t.is(paths.clipVisionPath, '')
})

test('Qwen vision projector is distinct from CLIP vision for load and fit', async (t) => {
  const files = {
    model: '/models/qwen-image-21.gguf',
    llm: '/models/qwen3vl.gguf',
    llmVision: '/models/mmproj.gguf',
    clipVision: '/models/clip-vision.gguf',
    vae: '/models/qwen-image-21-vae.safetensors'
  }
  const paths = toFilePaths(files)
  t.is(paths.path, '')
  t.is(paths.diffusionModelPath, files.model)
  t.is(paths.llmVisionPath, files.llmVision)
  t.is(paths.clipVisionPath, files.clipVision)
  t.is(toFilePaths({ model: '/models/sd.gguf' }).llmVisionPath, '')
  const { assertFilePaths } = require('../../file-paths.js')
  await t.exception.all(
    () => assertFilePaths({ ...files, llmVision: 'relative.gguf' }),
    /files.llmVision/
  )
  await t.exception.all(() => assertFilePaths({ ...files, llmVision: '' }), /files.llmVision/)
})

test('MOSS tokenizer is mapped and validated for load and fit', async (t) => {
  const { assertFilePaths } = require('../../file-paths.js')
  const files = {
    model: '/models/moss_image_sft_bf16.safetensors',
    llm: '/models/Qwen3.5-9B-Q4_K_M.gguf',
    vae: '/models/flux2-vae_small.safetensors',
    tokenizer: '/models/tokenizer.json'
  }
  assertFilePaths(files)
  const paths = toFilePaths(files)
  t.is(paths.path, '')
  t.is(paths.diffusionModelPath, files.model)
  t.is(paths.tokenizerPath, files.tokenizer)
  t.is(toFilePaths({ model: '/models/sd.gguf' }).tokenizerPath, '')
  for (const tokenizer of ['', 'relative/tokenizer.json']) {
    await t.exception.all(() => assertFilePaths({ ...files, tokenizer }), /files.tokenizer/)
  }
})

test('Core ML sidecars and tiny autoencoder paths are mapped and validated', async (t) => {
  const { assertFilePaths } = require('../../file-paths.js')
  const files = {
    model: '/models/sd.gguf',
    taesd: '/models/taesd.safetensors',
    coremlUnet: '/models/unet.mlmodelc',
    coremlTaeDecoder: '/models/decoder.mlmodelc'
  }
  assertFilePaths(files, 'darwin')
  const paths = toFilePaths(files)
  t.is(paths.path, files.model, 'sidecars preserve the all-in-one model layout')
  for (const key of ['taesd', 'coremlUnet', 'coremlTaeDecoder']) {
    t.is(paths[`${key}Path`], files[key])
    t.is(toFilePaths({ model: files.model })[`${key}Path`], '')
    for (const invalid of ['', 'relative.mlmodelc', null, 42]) {
      await t.exception.all(() => assertFilePaths({ ...files, [key]: invalid }), {
        message: new RegExp(`files\\.${key}`)
      })
    }
  }
})

test('image load forwards Core ML paths on Apple and rejects them on other platforms', async (t) => {
  const ImgStableDiffusion = require('../../index')
  const files = {
    model: '/models/sd.gguf',
    taesd: '/models/taesd.safetensors',
    coremlUnet: '/models/unet.mlmodelc',
    coremlTaeDecoder: '/models/decoder.mlmodelc'
  }
  if (!['darwin', 'ios'].includes(require('bare-os').platform())) {
    await t.exception.all(() => new ImgStableDiffusion({ files, logger: null }), {
      message: /supported only on macOS and iOS/
    })
    return
  }
  const model = new ImgStableDiffusion({ files, logger: null })
  let captured
  model._createAddon = (params) => {
    captured = params
    return { activate: () => Promise.resolve(), unload: () => Promise.resolve() }
  }
  try {
    await model.load()
    t.is(captured.path, files.model)
    t.is(captured.taesdPath, files.taesd)
    t.is(captured.coremlUnetPath, files.coremlUnet)
    t.is(captured.coremlTaeDecoderPath, files.coremlTaeDecoder)
  } finally {
    await model.unload()
  }
})

test('FLUX.2 Core ML diffusion and text encoder paths reach native load', async (t) => {
  const { assertFilePaths } = require('../../file-paths.js')
  const ImgStableDiffusion = require('../../index')
  const files = {
    model: '/models/flux2.gguf',
    llm: '/models/qwen3.gguf',
    vae: '/models/flux2-vae.safetensors',
    coremlDiffusion: '/models/flux2-denoiser.mlmodelc',
    coremlTextEncoder: '/models/qwen3-te.mlmodelc',
    coremlTaeDecoder: '/models/taef2.mlmodelc'
  }
  assertFilePaths(files, 'darwin')
  const paths = toFilePaths(files)
  t.is(paths.coremlDiffusionPath, files.coremlDiffusion)
  t.is(paths.coremlTextEncoderPath, files.coremlTextEncoder)
  t.is(paths.coremlUnetPath, '')
  await t.exception.all(
    () => assertFilePaths({ ...files, coremlUnet: files.coremlDiffusion }, 'darwin'),
    {
      message: /aliases; provide only one/
    }
  )
  for (const key of ['coremlDiffusion', 'coremlTextEncoder']) {
    await t.exception.all(
      () => assertFilePaths({ model: files.model, [key]: files[key] }, 'linux'),
      {
        message: `files.${key} is supported only on macOS and iOS`
      }
    )
  }
  if (!['darwin', 'ios'].includes(require('bare-os').platform())) return
  const model = new ImgStableDiffusion({ files, logger: null })
  let captured
  model._createAddon = (params) => {
    captured = params
    return { activate: () => Promise.resolve(), unload: () => Promise.resolve() }
  }
  try {
    await model.load()
    t.is(captured.coremlDiffusionPath, files.coremlDiffusion)
    t.is(captured.coremlTextEncoderPath, files.coremlTextEncoder)
  } finally {
    await model.unload()
  }
})

test('Core ML paths are rejected on unsupported platforms before native load or fit', async (t) => {
  const { assertFilePaths } = require('../../file-paths.js')
  for (const key of ['coremlUnet', 'coremlTaeDecoder']) {
    const files = { model: '/models/sd.gguf', [key]: '/models/sidecar.mlmodelc' }
    for (const platform of ['linux', 'win32', 'android']) {
      await t.exception.all(() => assertFilePaths(files, platform), {
        message: `files.${key} is supported only on macOS and iOS`
      })
    }
    for (const platform of ['darwin', 'ios']) {
      assertFilePaths(files, platform)
      t.pass(`${key} is accepted on ${platform}`)
    }
    if (!['darwin', 'ios'].includes(require('bare-os').platform())) {
      const { assessFit } = require('../../fit')
      await t.exception.all(assessFit({ files }), {
        message: `files.${key} is supported only on macOS and iOS`
      })
    }
  }
  assertFilePaths({ model: '/models/sd.gguf', taesd: '/models/taesd.safetensors' }, 'linux')
  t.pass('ggml tiny weights remain cross-platform')
})
