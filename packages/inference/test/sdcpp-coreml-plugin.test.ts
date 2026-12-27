import test from 'brittle'
import os from 'bare-os'
import type { DiffusionFitRequest } from '@qvac/diffusion-cpp'
import { diffusionRequestSchema, sdcppConfigSchema } from '@/schemas'
import { sdcppFitRequest } from '@/plugins/builtin/sdcpp-generation/fit'
import { imageFilesFor } from '@/plugins/builtin/sdcpp-generation/load-files'
import {
  diffusion,
  markCoremlDiffusionModel
} from '@/plugins/builtin/sdcpp-generation/ops/diffusion'
import { coremlSidecarSource } from '@/plugins/builtin/sdcpp-generation/coreml'
import { registerModel, unregisterModel } from '@/runtime/model-registry'
import { ModelLoadFailedError, PluginRequestValidationFailedError } from '@/errors'

const SD21 =
  'registry://hf/gpustack/stable-diffusion-v2-1-GGUF/resolve/12ddc22724f6da35f0b6006e459fae66eaf56931/stable-diffusion-v2-1-Q8_0.gguf'
const BUNDLE_ROOT = 'registry://s3/qvac_models_compiled/ggml/stable-diffusion/2026-11-19/'
const UNET = `${BUNDLE_ROOT}sd21base_unet_p6.mlmodelc`
const TAE_DECODER = '/models/taesd_decoder.mlmodelc'
const TAESD = `${BUNDLE_ROOT}taesd.safetensors`

const FLUX2 =
  'registry://hf/unsloth/FLUX.2-klein-4B-GGUF/resolve/8342a6a97b2d18acae5d62124735c39ba23060e2/flux-2-klein-4b-Q4_0.gguf'
const QWEN3 = '/models/Qwen3-4B-Q4_K_M.gguf'
const FLUX_ROOT = 'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'
const FLUX_DENOISER = `${FLUX_ROOT}klein4b_512`
const FLUX_TEXT_ENCODER = `${FLUX_ROOT}qwen3_te_512/`
const TAEF2_DECODER = `${FLUX_ROOT}taef2_decoder_512.mlmodelc`
const TAEF2 = '/models/taef2.safetensors'

type DiffusionDebugModel = { _files?: Record<string, string | undefined> }

function resolveContext(platform?: 'darwin' | 'ios' | 'linux' | 'win32' | 'android') {
  const resolved: unknown[] = []
  return {
    resolved,
    ctx: {
      resolveModelPath: async (src: unknown) => {
        resolved.push(src)
        return `/cache/${String(src).replace(/\/+$/, '').split('/').pop()}`
      },
      modelSrc: SD21,
      modelType: 'sdcpp-generation',
      ...(platform !== undefined && { platform })
    }
  }
}

async function plugin() {
  return (await import('@/plugins/builtin/sdcpp-generation/plugin')).diffusionPlugin
}

test('sdcppConfigSchema: accepts the tiny autoencoder and Core ML sidecar sources', (t) => {
  const result = sdcppConfigSchema.safeParse({
    prediction: 'eps',
    taesdModelSrc: TAESD,
    coremlUnetModelSrc: UNET,
    coremlTaeDecoderModelSrc: { src: TAE_DECODER, name: 'taesd decoder' }
  })
  t.is(result.success, true)
  t.is(
    sdcppConfigSchema.safeParse({
      prediction: 'flux2_flow',
      llmModelSrc: QWEN3,
      taesdModelSrc: TAEF2,
      coremlDiffusionModelSrc: FLUX_DENOISER,
      coremlTextEncoderModelSrc: FLUX_TEXT_ENCODER,
      coremlTaeDecoderModelSrc: TAEF2_DECODER
    }).success,
    true
  )
})

test('coremlSidecarSource: a registry folder gets the trailing slash that marks a directory', (t) => {
  t.is(coremlSidecarSource(FLUX_DENOISER), `${FLUX_DENOISER}/`)
  t.is(coremlSidecarSource(FLUX_TEXT_ENCODER), FLUX_TEXT_ENCODER, 'an existing slash is kept')
  t.alike(
    coremlSidecarSource({ src: FLUX_DENOISER, name: 'FLUX.2 denoiser' }),
    { src: `${FLUX_DENOISER}/`, name: 'FLUX.2 denoiser' },
    'a descriptor keeps its other fields'
  )
  for (const unchanged of [
    TAEF2_DECODER,
    `${BUNDLE_ROOT}taesd.safetensors`,
    '/models/klein4b_512',
    'https://example.com/klein4b_512'
  ]) {
    t.is(coremlSidecarSource(unchanged), unchanged, unchanged)
  }
})

test('sdcpp plugin resolveConfig: resolves the FLUX.2 Core ML sidecars as directories', async (t) => {
  const diffusionPlugin = await plugin()
  for (const platform of ['darwin', 'ios'] as const) {
    const { ctx, resolved } = resolveContext(platform)
    const result = await diffusionPlugin.resolveConfig!(
      {
        mode: 'diffusion',
        prediction: 'flux2_flow',
        llmModelSrc: QWEN3,
        taesdModelSrc: TAEF2,
        coremlDiffusionModelSrc: FLUX_DENOISER,
        coremlTextEncoderModelSrc: FLUX_TEXT_ENCODER,
        coremlTaeDecoderModelSrc: TAEF2_DECODER
      },
      { ...ctx, modelSrc: FLUX2 }
    )

    t.alike(result.artifacts, {
      llmModelPath: '/cache/Qwen3-4B-Q4_K_M.gguf',
      taesdModelPath: '/cache/taef2.safetensors',
      coremlDiffusionModelPath: '/cache/klein4b_512',
      coremlTextEncoderModelPath: '/cache/qwen3_te_512',
      coremlTaeDecoderModelPath: '/cache/taef2_decoder_512.mlmodelc'
    })
    t.alike(
      resolved,
      [QWEN3, TAEF2, `${FLUX_DENOISER}/`, FLUX_TEXT_ENCODER, TAEF2_DECODER],
      `${platform}: the folders resolve with their trailing slash`
    )
    for (const key of ['coremlDiffusionModelSrc', 'coremlTextEncoderModelSrc']) {
      t.absent(key in result.config, `${platform}: ${key} stays out of the engine config`)
    }
  }
})

test('sdcpp plugin resolveConfig: refuses both names of the Core ML denoiser', async (t) => {
  const diffusionPlugin = await plugin()
  const { ctx, resolved } = resolveContext('darwin')
  const error = await diffusionPlugin.resolveConfig!(
    { mode: 'diffusion', coremlDiffusionModelSrc: UNET, coremlUnetModelSrc: UNET },
    ctx
  ).then(
    () => undefined,
    (err: unknown) => err
  )
  t.ok(error instanceof ModelLoadFailedError)
  t.ok(/coremlUnetModelSrc is an alias of modelConfig.coremlDiffusionModelSrc/.test(String(error)))
  t.is(resolved.length, 0, 'nothing is downloaded')
})

test('sdcpp plugin resolveConfig: the Core ML text encoder needs the Qwen3 GGUF', async (t) => {
  const diffusionPlugin = await plugin()
  const { ctx, resolved } = resolveContext('darwin')
  const error = await diffusionPlugin.resolveConfig!(
    {
      mode: 'diffusion',
      coremlDiffusionModelSrc: FLUX_DENOISER,
      coremlTextEncoderModelSrc: FLUX_TEXT_ENCODER
    },
    { ...ctx, modelSrc: FLUX2 }
  ).then(
    () => undefined,
    (err: unknown) => err
  )
  t.ok(error instanceof ModelLoadFailedError)
  t.ok(/coremlTextEncoderModelSrc requires modelConfig.llmModelSrc/.test(String(error)))
  t.is(resolved.length, 0, 'nothing is downloaded')
})

test('sdcpp plugin resolveConfig: resolves the sidecars on Apple and strips the sources', async (t) => {
  const diffusionPlugin = await plugin()
  for (const platform of ['darwin', 'ios'] as const) {
    const { ctx, resolved } = resolveContext(platform)
    const result = await diffusionPlugin.resolveConfig!(
      {
        mode: 'diffusion',
        prediction: 'eps',
        taesdModelSrc: TAESD,
        coremlUnetModelSrc: UNET,
        coremlTaeDecoderModelSrc: TAE_DECODER
      },
      ctx
    )

    t.alike(result.artifacts, {
      taesdModelPath: '/cache/taesd.safetensors',
      coremlUnetModelPath: '/cache/sd21base_unet_p6.mlmodelc',
      coremlTaeDecoderModelPath: '/cache/taesd_decoder.mlmodelc'
    })
    t.alike(resolved, [TAESD, UNET, TAE_DECODER], `${platform}: each source resolves once`)
    for (const key of ['taesdModelSrc', 'coremlUnetModelSrc', 'coremlTaeDecoderModelSrc']) {
      t.absent(key in result.config, `${platform}: ${key} stays out of the engine config`)
    }
    t.is(result.config.prediction, 'eps', 'an explicit prediction is kept as given')
  }
})

test('sdcpp plugin resolveConfig: leaves prediction to the caller with a Core ML UNet', async (t) => {
  const diffusionPlugin = await plugin()
  const result = await diffusionPlugin.resolveConfig!(
    { mode: 'diffusion', coremlUnetModelSrc: UNET },
    resolveContext('darwin').ctx
  )
  t.absent('prediction' in result.config, 'the export, not the SDK, decides its prediction type')
})

test('sdcpp plugin resolveConfig: refuses Core ML sidecars off Apple before any download', async (t) => {
  const diffusionPlugin = await plugin()
  for (const platform of ['linux', 'win32', 'android'] as const) {
    for (const key of [
      'coremlDiffusionModelSrc',
      'coremlUnetModelSrc',
      'coremlTextEncoderModelSrc',
      'coremlTaeDecoderModelSrc'
    ] as const) {
      const { ctx, resolved } = resolveContext(platform)
      const error = await diffusionPlugin.resolveConfig!(
        { mode: 'diffusion', llmModelSrc: QWEN3, taesdModelSrc: TAESD, [key]: UNET },
        ctx
      ).then(
        () => undefined,
        (err: unknown) => err
      )
      t.ok(error instanceof ModelLoadFailedError, `${platform} ${key}`)
      t.ok(
        new RegExp(`${key} is an Apple Core ML sidecar.*macOS and iOS only`).test(
          (error as Error).message
        ),
        `${platform} ${key}: names the platform rule`
      )
      t.is(resolved.length, 0, `${platform} ${key}: nothing is downloaded`)
    }
  }
})

test('sdcpp plugin resolveConfig: the tiny autoencoder alone loads on any platform', async (t) => {
  const diffusionPlugin = await plugin()
  const result = await diffusionPlugin.resolveConfig!(
    { mode: 'diffusion', taesdModelSrc: TAESD },
    resolveContext('linux').ctx
  )
  t.alike(result.artifacts, { taesdModelPath: '/cache/taesd.safetensors' })
})

test('sdcpp plugin resolveConfig: refuses the image-only sources in other modes', async (t) => {
  const diffusionPlugin = await plugin()
  for (const mode of ['video', 'upscale', 'world'] as const) {
    for (const key of [
      'taesdModelSrc',
      'coremlDiffusionModelSrc',
      'coremlUnetModelSrc',
      'coremlTextEncoderModelSrc',
      'coremlTaeDecoderModelSrc'
    ]) {
      const { ctx, resolved } = resolveContext('darwin')
      const error = await diffusionPlugin.resolveConfig!(
        { mode, [key]: key === 'taesdModelSrc' ? TAESD : UNET },
        ctx
      ).then(
        () => undefined,
        (err: unknown) => err
      )
      t.ok(error instanceof ModelLoadFailedError, `${mode} ${key}`)
      t.ok(
        new RegExp(`${key} is image diffusion only`).test((error as Error).message),
        `${mode} ${key}: the image-only rule rejects it`
      )
      t.is(resolved.length, 0, `${mode} ${key}: nothing is downloaded`)
    }
  }
})

test('sdcpp plugin resolveConfig: a Core ML sidecar source must be able to deliver a directory', async (t) => {
  const diffusionPlugin = await plugin()
  const refused = [
    ['https://example.com/sdxs_unet_fp16.mlmodelc', /https:\/\/ source downloads a single file/],
    [
      `pear://${'a'.repeat(64)}/sdxs_unet_fp16.mlmodelc`,
      /pear:\/\/ source downloads a single file/
    ],
    [`${BUNDLE_ROOT}sdxs_unet_fp16.mlmodelc/weights/weight.bin`, /bundle directory.*not a file/],
    [
      { src: `${BUNDLE_ROOT}taesd.safetensors`, name: 'not a bundle' },
      /bundle directory.*not a file/
    ]
  ] as const
  for (const key of ['coremlDiffusionModelSrc', 'coremlUnetModelSrc'] as const) {
    for (const [src, message] of refused) {
      const { ctx, resolved } = resolveContext('darwin')
      const error = await diffusionPlugin.resolveConfig!(
        { mode: 'diffusion', [key]: src },
        ctx
      ).then(
        () => undefined,
        (err: unknown) => err
      )
      t.ok(error instanceof ModelLoadFailedError, `${key} ${JSON.stringify(src)}`)
      t.ok(message.test((error as Error).message), `${JSON.stringify(src)}: ${String(error)}`)
      t.is(resolved.length, 0, 'nothing is downloaded')
    }
  }

  for (const src of [
    `${BUNDLE_ROOT}sdxs_unet_fp16.mlmodelc/`,
    'registry://s3/qvac_models_compiled/ggml/stable-diffusion/2026-11-23/sdxl_unet_p6',
    '/models/unet.mlpackage',
    '/models/sdxl_unet_p6',
    'unet'
  ]) {
    const { ctx } = resolveContext('darwin')
    const result = await diffusionPlugin.resolveConfig!(
      { mode: 'diffusion', coremlUnetModelSrc: src },
      ctx
    )
    t.ok(result.artifacts?.coremlUnetModelPath, `${src} resolves`)
  }
})

test('imageFilesFor: hands the FLUX.2 denoiser and text encoder sidecars to the addon', (t) => {
  t.alike(
    imageFilesFor('/models/flux2.gguf', {
      llmModelPath: '/models/qwen3.gguf',
      taesdModelPath: '/models/taef2.safetensors',
      coremlDiffusionModelPath: '/models/klein4b_512',
      coremlTextEncoderModelPath: '/models/qwen3_te_512',
      coremlTaeDecoderModelPath: '/models/taef2_decoder_512.mlmodelc'
    }),
    {
      model: '/models/flux2.gguf',
      llm: '/models/qwen3.gguf',
      taesd: '/models/taef2.safetensors',
      coremlDiffusion: '/models/klein4b_512',
      coremlTextEncoder: '/models/qwen3_te_512',
      coremlTaeDecoder: '/models/taef2_decoder_512.mlmodelc'
    }
  )
})

test('imageFilesFor: hands the sidecars and tiny autoencoder to the addon', (t) => {
  t.alike(
    imageFilesFor('/models/sd21.gguf', {
      taesdModelPath: '/models/taesd.safetensors',
      coremlUnetModelPath: '/models/unet.mlmodelc',
      coremlTaeDecoderModelPath: '/models/decoder.mlmodelc'
    }),
    {
      model: '/models/sd21.gguf',
      taesd: '/models/taesd.safetensors',
      coremlUnet: '/models/unet.mlmodelc',
      coremlTaeDecoder: '/models/decoder.mlmodelc'
    }
  )
})

test('sdcppFitRequest: passes every Core ML component to the native fitter', (t) => {
  for (const artifacts of [
    { coremlUnetModelPath: '/models/unet.mlmodelc' },
    { coremlDiffusionModelPath: '/models/klein4b_512' },
    { coremlTextEncoderModelPath: '/models/qwen3_te_512', llmModelPath: '/models/qwen3.gguf' },
    { coremlTaeDecoderModelPath: '/models/decoder.mlmodelc', taesdModelPath: '/models/taesd' }
  ]) {
    const plan = sdcppFitRequest({
      modelPath: '/models/sd21.gguf',
      modelConfig: { mode: 'diffusion' },
      artifacts,
      isShardedModel: false
    })
    t.ok('request' in plan, JSON.stringify(artifacts))
    const request = 'request' in plan ? (plan.request as DiffusionFitRequest) : undefined
    t.alike(request?.files, imageFilesFor('/models/sd21.gguf', artifacts))
  }
})

// The engine reads the image sizes a FLUX.2 Core ML denoiser accepts from its
// model description, which Core ML gives without a load from macOS 15 and
// iOS 18 on; earlier, the fitter would reject a load that runs.
test('sdcppFitRequest: a FLUX.2 Core ML denoiser is unknown before macOS 15 and iOS 18', (t) => {
  const flux2 = {
    coremlDiffusionModelPath: '/models/klein4b_512',
    llmModelPath: '/models/qwen3.gguf'
  }
  const load = (artifacts: Record<string, string>) => ({
    modelPath: '/models/flux2.gguf',
    modelConfig: { mode: 'diffusion' as const },
    artifacts,
    isShardedModel: false
  })

  const before = sdcppFitRequest(load(flux2), 23)
  t.ok('unknown' in before && /macOS 15/.test(before.unknown), JSON.stringify(before))
  const alias = sdcppFitRequest(
    load({ coremlUnetModelPath: '/models/klein4b_512', llmModelPath: '/models/qwen3.gguf' }),
    23
  )
  t.ok('unknown' in alias, 'the denoiser alias too')

  t.ok('request' in sdcppFitRequest(load(flux2), 24), 'sized from macOS 15 and iOS 18 on')
  t.ok('request' in sdcppFitRequest(load(flux2), undefined), 'sized off Apple')
  t.ok(
    'request' in sdcppFitRequest(load({ coremlUnetModelPath: '/models/unet.mlmodelc' }), 23),
    'an SD UNet, sized without its description'
  )
  t.ok(
    'request' in
      sdcppFitRequest(
        load({
          coremlTextEncoderModelPath: '/models/qwen3_te_512',
          llmModelPath: '/models/qwen3.gguf'
        }),
        23
      ),
    'a FLUX.2 load with only the Core ML text encoder'
  )
})

test('sdcppFitRequest: the tiny autoencoder alone is sized by the fitter', (t) => {
  const plan = sdcppFitRequest({
    modelPath: '/models/sd21.gguf',
    modelConfig: { mode: 'diffusion' },
    artifacts: { taesdModelPath: '/models/taesd.safetensors' },
    isShardedModel: false
  })
  const request = 'request' in plan ? (plan.request as DiffusionFitRequest) : undefined
  t.alike(request?.files, { model: '/models/sd21.gguf', taesd: '/models/taesd.safetensors' })
})

test('sdcpp plugin createModel: wires the sidecars into the addon on Apple', async (t) => {
  // The addon refuses Core ML files on any other host when it is constructed.
  if (os.platform() !== 'darwin' && os.platform() !== 'ios') {
    t.comment(`skipped on ${os.platform()}: the addon accepts Core ML files on Apple only`)
    t.pass()
    return
  }
  const diffusionPlugin = await plugin()
  const result = diffusionPlugin.createModel({
    modelId: 'sd21-coreml-test',
    modelPath: '/tmp/stable-diffusion-v2-1-Q8_0.gguf',
    modelConfig: { mode: 'diffusion', prediction: 'eps' },
    artifacts: {
      taesdModelPath: '/tmp/taesd.safetensors',
      coremlUnetModelPath: '/tmp/sd21base_unet_p6.mlmodelc',
      coremlTaeDecoderModelPath: '/tmp/taesd_decoder.mlmodelc'
    }
  })
  const files = (result.model as unknown as DiffusionDebugModel)._files ?? {}
  t.is(files['taesd'], '/tmp/taesd.safetensors')
  t.is(files['coremlUnet'], '/tmp/sd21base_unet_p6.mlmodelc')
  t.is(files['coremlTaeDecoder'], '/tmp/taesd_decoder.mlmodelc')

  const flux = diffusionPlugin.createModel({
    modelId: 'flux2-coreml-test',
    modelPath: '/tmp/flux-2-klein-4b-Q4_0.gguf',
    modelConfig: { mode: 'diffusion', prediction: 'flux2_flow' },
    artifacts: {
      llmModelPath: '/tmp/Qwen3-4B-Q4_K_M.gguf',
      coremlDiffusionModelPath: '/tmp/klein4b_512',
      coremlTextEncoderModelPath: '/tmp/qwen3_te_512'
    }
  })
  const fluxFiles = (flux.model as unknown as DiffusionDebugModel)._files ?? {}
  t.is(fluxFiles['coremlDiffusion'], '/tmp/klein4b_512')
  t.is(fluxFiles['coremlTextEncoder'], '/tmp/qwen3_te_512')
  t.absent(fluxFiles['coremlUnet'])
})

function fakeImageModel() {
  const runs: Record<string, unknown>[] = []
  const model = {
    cancel: async () => {},
    run: async (params: Record<string, unknown>) => {
      runs.push(params)
      return { iterate: async function* () {}, await: async () => {} }
    }
  }
  return { model, runs }
}

test('diffusion: a Core ML denoiser model refuses a LoRA before the native call', async (t) => {
  for (const key of ['coremlDiffusionModelSrc', 'coremlUnetModelSrc'] as const) {
    const modelId = `diffusion-coreml-lora-${key}`
    const { model, runs } = fakeImageModel()
    markCoremlDiffusionModel(model as never, key)
    registerModel(modelId, {
      model: model as never,
      path: '/models/sd21.gguf',
      config: {},
      modelType: 'sdcpp-generation'
    })
    try {
      const stream = diffusion({ modelId, prompt: 'A fox.', lora: '/models/style.safetensors' })
      const error = await stream.next().then(
        () => undefined,
        (err: unknown) => err
      )
      t.ok(error instanceof PluginRequestValidationFailedError)
      t.ok(
        new RegExp(`lora is not supported with a Core ML denoiser \\(modelConfig\\.${key}\\)`).test(
          (error as Error).message
        ),
        `${key}: names the key that loaded it`
      )
      t.is(runs.length, 0, 'the request never reaches the engine')

      const plain = diffusion({ modelId, prompt: 'A fox.' })
      while (!(await plain.next()).done);
      t.is(runs.length, 1, 'a request without a LoRA runs')
    } finally {
      unregisterModel(modelId)
    }
  }
})

test('diffusion: initImageMode reaches the engine as init_image_mode', async (t) => {
  const modelId = 'diffusion-init-image-mode'
  const { model, runs } = fakeImageModel()
  registerModel(modelId, {
    model: model as never,
    path: '/models/flux2.gguf',
    config: {},
    modelType: 'sdcpp-generation'
  })
  try {
    const initImage = 'iVBORw0KGgo='
    for (const initImageMode of ['initial', 'reference', undefined] as const) {
      const stream = diffusion({
        modelId,
        prompt: 'Make it a watercolor.',
        initImage,
        ...(initImageMode && { initImageMode })
      })
      while (!(await stream.next()).done);
    }
    t.alike(
      runs.map((params) => params['init_image_mode']),
      ['initial', 'reference', undefined]
    )
  } finally {
    unregisterModel(modelId)
  }
})

test('diffusionRequestSchema: initImageMode needs one initImage', (t) => {
  const base = { modelId: 'm', prompt: 'p' }
  t.ok(
    diffusionRequestSchema.safeParse({ ...base, initImage: 'aGk=', initImageMode: 'initial' })
      .success
  )
  t.absent(diffusionRequestSchema.safeParse({ ...base, initImageMode: 'initial' }).success)
  t.absent(
    diffusionRequestSchema.safeParse({ ...base, initImages: ['aGk='], initImageMode: 'reference' })
      .success
  )
  t.absent(
    diffusionRequestSchema.safeParse({ ...base, initImage: 'aGk=', initImageMode: 'sdedit' })
      .success
  )
})
