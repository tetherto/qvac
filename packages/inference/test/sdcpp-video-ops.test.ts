import test from 'brittle'
import { VideoStableDiffusion } from '@qvac/diffusion-cpp'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import type { VideoStreamResponse } from '@/schemas/sdcpp-config'
import type { VideoOpResult } from '@/plugins/builtin/sdcpp-generation/ops/video'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUg=='
const JPEG_B64 = '/9j/4AAQSkZJRgABAQEASABIAAA='

let idCounter = 0
function makeId(prefix: string): string {
  idCounter++
  return `${prefix}-${idCounter}-${Date.now()}`
}

async function collectVideo(stream: AsyncGenerator<VideoStreamResponse, VideoOpResult>) {
  const chunks: VideoStreamResponse[] = []
  let result = await stream.next()
  while (!result.done) {
    chunks.push(result.value)
    result = await stream.next()
  }
  return { chunks, stats: result.value.stats }
}

async function withRegisteredVideoModel<T>(
  runImpl: (params: unknown) => Promise<unknown>,
  body: (modelId: string) => Promise<T>,
  cancelImpl: () => Promise<void> = async function () {},
  isLtx = false,
  isMoeCapable = false,
  modelConfig: Record<string, unknown> = {},
  isH3 = false
) {
  const [
    { registerModel, unregisterModel },
    { ModelType },
    { markLtxVideoModel, markMoeCapableVideoModel, markH3VideoModel }
  ] = await Promise.all([
    import('@/runtime/model-registry'),
    import('@/schemas'),
    import('@/plugins/builtin/sdcpp-generation/ops/video')
  ])
  const modelId = makeId('test-video')
  const fakeModel = Object.create(VideoStableDiffusion.prototype) as Record<string, unknown>
  fakeModel['load'] = async function () {}
  fakeModel['run'] = runImpl
  fakeModel['cancel'] = cancelImpl
  if (isLtx) markLtxVideoModel(fakeModel as unknown as VideoStableDiffusion)
  if (isH3) markH3VideoModel(fakeModel as unknown as VideoStableDiffusion)
  if (isMoeCapable) markMoeCapableVideoModel(fakeModel as unknown as VideoStableDiffusion)

  try {
    registerModel(modelId, {
      model: fakeModel as never,
      path: '/tmp/video-model.safetensors',
      config: modelConfig,
      modelType: ModelType.sdcppGeneration
    } as never)
    return await body(modelId)
  } finally {
    unregisterModel(modelId)
  }
}

test('video op: H3 validates before native execution and preserves audio results', async (t) => {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  const { PluginRequestValidationFailedError } = await import('@/errors')
  const observed: Record<string, unknown>[] = []
  await withRegisteredVideoModel(
    async (params) => {
      observed.push(params as Record<string, unknown>)
      return {
        stats: { videoFrames: 124, fps: 24, hasAudio: 1, audioSampleRate: 32000 },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      const base = { modelId, mode: 'txt2vid' as const, prompt: 'Steam rises from coffee.' }
      for (const params of [
        { videoFrames: 121 },
        { width: 944 },
        { height: 528 },
        { fps: 16 },
        { cfgScale: 0 },
        { scheduler: 'simple' as const },
        { vaceStrength: 0 },
        { strength: 0 },
        { stgScale: 0 },
        { stgBlock: 0 },
        { loraStrength: 0 },
        { referenceAttentionStrength: 0 },
        { highNoiseCfgScale: 0 },
        { moeBoundary: 0 }
      ]) {
        await t.exception(
          async () => videoOp({ ...base, ...params }).next(),
          PluginRequestValidationFailedError as unknown as new () => Error
        )
      }
      t.is(observed.length, 0, 'invalid H3 requests never reach native execution')
      for (const params of [
        { videoFrames: 124 },
        { videoFrames: 22 },
        {},
        { scheduler: 'discrete' as const }
      ]) {
        const { chunks, stats } = await collectVideo(videoOp({ ...base, ...params }))
        t.is(chunks[0]?.data, 'UklGRg==')
        t.is(stats?.hasAudio, true)
        t.is(stats?.audioSampleRate, 32000)
      }
      t.is(observed[0]?.['video_frames'], 124)
      t.is(observed[1]?.['video_frames'], 22)
      for (const field of [
        'video_frames',
        'width',
        'height',
        'fps',
        'steps',
        'cfg_scale',
        'scheduler'
      ]) {
        t.is(observed[2]?.[field], undefined, `${field} remains omitted`)
      }
      const { stats: i2vStats } = await collectVideo(
        videoOp({ ...base, mode: 'img2vid', initImage: PNG_B64 })
      )
      t.is(i2vStats?.hasAudio, true)
      t.is(observed[4]?.['mode'], 'img2vid')
      t.alike(observed[4]?.['init_image'], Buffer.from(PNG_B64, 'base64'))
    },
    async () => {},
    false,
    false,
    {},
    true
  )
})

test('video op: Wan still rejects invalid frames at the loaded-model boundary', async (t) => {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  const { PluginRequestValidationFailedError } = await import('@/errors')
  let calls = 0
  await withRegisteredVideoModel(
    async () => {
      calls++
      return {}
    },
    async (modelId) => {
      for (const videoFrames of [1, 6, 22, 124]) {
        await t.exception(
          async () => videoOp({ modelId, mode: 'txt2vid', prompt: 'Coffee', videoFrames }).next(),
          PluginRequestValidationFailedError as unknown as new () => Error
        )
      }
      t.is(calls, 0)
    }
  )
})

test('video op: decodes base64 inputs, forwards mode, and emits stream responses', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        stats: {
          generationMs: 900,
          totalVideos: 1,
          totalVideoFrames: 5,
          videoFrames: 5,
          fps: 16
        },
        iterate: async function* () {
          yield JSON.stringify({ step: 2, total: 5, elapsed_ms: 250 })
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      const { chunks, stats } = await collectVideo(
        videoOp({
          modelId,
          mode: 'txt2vid',
          prompt: 'a running fox',
          controlFrames: [PNG_B64, JPEG_B64],
          videoFrames: 5,
          fps: 16
        })
      )

      t.ok(observed, 'model.run was called')
      t.is(observed?.['mode'], 'txt2vid')
      t.ok(Array.isArray(observed?.['control_frames']))
      t.is((observed?.['control_frames'] as Uint8Array[]).length, 2)
      for (const field of [
        'lora',
        'lora_strength',
        'stg_scale',
        'stg_block',
        'reference_images',
        'reference_attention_strength',
        'reference_downscale_factor'
      ]) {
        t.is(field in (observed ?? {}), false, `${field} is omitted instead of forwarded undefined`)
      }

      t.alike(chunks[0], {
        type: 'videoStream',
        step: 2,
        totalSteps: 5,
        elapsedMs: 250
      })
      t.is(chunks[1]?.type, 'videoStream')
      t.is(chunks[1]?.outputIndex, 0)
      t.is(chunks.length, 2, 'the handler emits the terminal frame after the op returns')
      t.alike(stats, {
        generationMs: 900,
        totalVideos: 1,
        totalVideoFrames: 5,
        videoFrames: 5,
        fps: 16
      })
    }
  )
})

test('video op: maps addon numeric hasAudio to a boolean in final stats', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')

  await withRegisteredVideoModel(
    async function () {
      return {
        // Addon reports hasAudio as a 1/0 flag; the op must surface a boolean.
        stats: {
          generationMs: 1200,
          totalVideos: 1,
          videoFrames: 121,
          fps: 24,
          hasAudio: 1,
          audioSampleRate: 48000
        },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      const { chunks, stats } = await collectVideo(
        videoOp({
          modelId,
          mode: 'txt2vid',
          prompt: 'a jazz band with synced audio',
          videoFrames: 121
        })
      )

      t.is(chunks.length, 1)
      t.is(stats?.hasAudio, true, 'numeric 1 → boolean true')
      t.is(stats?.audioSampleRate, 48000)
    }
  )
})

test('video op: silent video maps hasAudio 0 to false', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')

  await withRegisteredVideoModel(
    async function () {
      return {
        stats: {
          generationMs: 1200,
          totalVideos: 1,
          videoFrames: 121,
          fps: 24,
          hasAudio: 0,
          audioSampleRate: 0
        },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      const { stats } = await collectVideo(
        videoOp({
          modelId,
          mode: 'txt2vid',
          prompt: 'a silent clip',
          videoFrames: 121
        })
      )

      t.is(stats?.hasAudio, false, 'numeric 0 → boolean false')
    }
  )
})

test('video op: forwards img2vid initImage and strength to model.run', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        stats: { generationMs: 1, totalVideos: 1 },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'img2vid',
        prompt: 'gentle head turn',
        initImage: PNG_B64,
        strength: 0.9,
        videoFrames: 5
      })) {
        // drain
      }

      t.ok(observed, 'model.run was called')
      t.is(observed?.['mode'], 'img2vid')
      t.is(observed?.['strength'], 0.9)
      t.ok(observed?.['init_image'] instanceof Uint8Array)
      t.is((observed?.['init_image'] as Uint8Array).length > 0, true)
    }
  )
})

test('video op: LTX-2 img2vid forwards initImage, strength, and temporalTiling', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        stats: { generationMs: 1, totalVideos: 1 },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'img2vid',
        prompt: 'the subject slowly turns and smiles',
        initImage: PNG_B64,
        strength: 0.85,
        videoFrames: 121,
        temporalTiling: true
      })) {
        // drain
      }

      t.ok(observed, 'model.run was called')
      t.is(observed?.['mode'], 'img2vid')
      t.ok(observed?.['init_image'] instanceof Uint8Array)
      t.is(observed?.['strength'], 0.85)
      t.is(observed?.['temporal_tiling'], true)
    }
  )
})

test('video op: forwards temporalTiling to model.run (LTX-2 video VAE knob)', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        stats: { generationMs: 1, totalVideos: 1 },
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'txt2vid',
        prompt: 'a claymation cat playing jazz',
        videoFrames: 121,
        temporalTiling: true
      })) {
        // drain
      }

      t.ok(observed, 'model.run was called')
      t.is(observed?.['temporal_tiling'], true)
    }
  )
})

test('video op: forwards the full LTX Ingredients request to model.run', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async function (modelId) {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'txt2vid',
        prompt: 'Reference sheet: an explorer. Generated video: the explorer crosses a ridge.',
        lora: '/models/ltx-2-ingredients.safetensors',
        loraStrength: 1.37,
        stgScale: 1,
        stgBlock: 29,
        referenceImages: [PNG_B64],
        referenceAttentionStrength: 1,
        referenceDownscaleFactor: 1,
        videoFrames: 217,
        scheduler: 'ltx2'
      })) {
        // drain
      }

      t.is(observed?.['lora'], '/models/ltx-2-ingredients.safetensors')
      t.is(observed?.['lora_strength'], 1.37)
      t.is(observed?.['stg_scale'], 1)
      t.is(observed?.['stg_block'], 29)
      t.ok(Array.isArray(observed?.['reference_images']))
      const referenceImages = observed?.['reference_images'] as Uint8Array[]
      t.is(referenceImages.length, 1)
      t.ok(referenceImages[0] instanceof Uint8Array)
      t.is(observed?.['reference_attention_strength'], 1)
      t.is(observed?.['reference_downscale_factor'], 1)
      t.is(observed?.['scheduler'], 'ltx2')
    },
    async function () {},
    true
  )
})

test('video op: warns when the configured LoRA mode may persist the adapter', async function (t) {
  const [{ video: videoOp }, { getEngineLogger }] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/ops/video'),
    import('@/logging')
  ])
  const logger = getEngineLogger()
  const originalWarn = logger.warn
  const warnings: string[] = []
  logger.warn = function (...args: unknown[]) {
    warnings.push(args.map(String).join(' '))
  }

  async function runWithConfig(modelConfig: Record<string, unknown>) {
    await withRegisteredVideoModel(
      async function () {
        return {
          iterate: async function* () {}
        }
      },
      async function (modelId) {
        for await (const _chunk of videoOp({
          modelId,
          mode: 'txt2vid',
          prompt: 'a reference-conditioned explorer',
          lora: '/models/ltx-2-ingredients.safetensors',
          videoFrames: 97
        })) {
          // drain
        }
      },
      async function () {},
      true,
      false,
      modelConfig
    )
  }

  try {
    await runWithConfig({})
    t.is(
      warnings.some((message) => message.includes('loraApplyMode="auto" may persist')),
      true
    )

    warnings.length = 0
    await runWithConfig({ loraApplyMode: 'at_runtime' })
    t.is(warnings.length, 0, 'at_runtime applies LoRA per call without a persistence warning')
  } finally {
    logger.warn = originalWarn
  }
})

test('video op: validates LoRA paths using provider filesystem semantics', async function (t) {
  const [{ video: videoOp }, { PluginRequestValidationFailedError }] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/ops/video'),
    import('@/errors')
  ])
  const windowsLoraPath = 'C:\\models\\ltx-2-ingredients.safetensors'
  let runCalls = 0

  await withRegisteredVideoModel(
    async function () {
      runCalls++
      return {
        iterate: async function* () {}
      }
    },
    async function (modelId) {
      const request = {
        modelId,
        mode: 'txt2vid' as const,
        prompt: 'a reference-conditioned explorer',
        lora: windowsLoraPath,
        videoFrames: 97
      }

      if (path.isAbsolute(windowsLoraPath)) {
        for await (const _chunk of videoOp(request)) {
          // drain
        }
      } else {
        await t.exception(
          async function () {
            await videoOp(request).next()
          },
          PluginRequestValidationFailedError as unknown as new () => Error
        )
      }

      t.is(runCalls, path.isAbsolute(windowsLoraPath) ? 1 : 0)
    },
    async function () {},
    true,
    false,
    { loraApplyMode: 'at_runtime' }
  )
})

test('video op: rejects LTX-only fields on non-LTX models', async function (t) {
  const [{ video: videoOp }, { PluginRequestValidationFailedError }] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/ops/video'),
    import('@/errors')
  ])
  let runCalls = 0

  await withRegisteredVideoModel(
    async function () {
      runCalls++
      return {
        iterate: async function* () {}
      }
    },
    async function (modelId) {
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            lora: '/models/adapter.safetensors'
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            scheduler: 'ltx2'
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      t.is(runCalls, 0, 'non-LTX requests never reach model.run')
    }
  )
})

test('video op: rejects invalid LTX-2 dimensions and frame counts before generation', async function (t) {
  const [{ video: videoOp }, { PluginRequestValidationFailedError }] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/ops/video'),
    import('@/errors')
  ])
  let runCalls = 0

  await withRegisteredVideoModel(
    async function () {
      runCalls++
      return {
        iterate: async function* () {}
      }
    },
    async function (modelId) {
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            width: 528,
            height: 320,
            videoFrames: 121
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            width: 512,
            height: 496,
            videoFrames: 121
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            width: 512,
            height: 320,
            videoFrames: 13
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'a fox',
            width: 512,
            height: 320,
            videoFrames: 265
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      t.is(runCalls, 0, 'invalid LTX-2 requests never reach model.run')
    },
    async function () {},
    true
  )
})

test('video op: rejects Wan 2.2 MoE parameters on a single-expert model', async function (t) {
  const [{ video: videoOp }, { PluginRequestValidationFailedError }] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/ops/video'),
    import('@/errors')
  ])
  let runCalls = 0

  await withRegisteredVideoModel(
    async function () {
      runCalls++
      return {
        iterate: async function* () {}
      }
    },
    async function (modelId) {
      // Wan 2.2 TI2V-5B Turbo has no high-noise expert to route to, so the
      // A14B-only knobs must be refused before any generation work starts.
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'steam curling from an espresso cup',
            width: 1280,
            height: 704,
            videoFrames: 121,
            highNoiseSteps: 8
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      await t.exception(
        async function () {
          await videoOp({
            modelId,
            mode: 'txt2vid',
            prompt: 'steam curling from an espresso cup',
            moeBoundary: 0.875
          }).next()
        },
        PluginRequestValidationFailedError as unknown as new () => Error
      )
      t.is(runCalls, 0, 'MoE requests never reach model.run on a single-expert model')
    }
  )
})

test('video op: single-expert guard forwards the non-MoE Wan 2.2 TI2V knobs', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async function (modelId) {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'txt2vid',
        prompt: 'steam curling from an espresso cup',
        width: 1280,
        height: 704,
        videoFrames: 121,
        fps: 24,
        steps: 4,
        samplingMethod: 'euler',
        scheduler: 'simple',
        cfgScale: 1.0,
        flowShift: 5.0
      })) {
        // drain
      }

      // Every sampling knob here has a `highNoise*` twin that the guard does
      // reject, so a refinement that matched by prefix — or listed the base
      // name by mistake — would fail the request instead of forwarding it.
      t.is(observed?.['width'], 1280)
      t.is(observed?.['height'], 704)
      t.is(observed?.['video_frames'], 121)
      t.is(observed?.['steps'], 4)
      t.is(observed?.['sampling_method'], 'euler')
      t.is(observed?.['scheduler'], 'simple')
      t.is(observed?.['cfg_scale'], 1.0)
      t.is(observed?.['flow_shift'], 5.0)
    }
  )
})

test('video op: forwards Wan 2.2 MoE parameters when a high-noise expert is loaded', async function (t) {
  const { video: videoOp } = await import('@/plugins/builtin/sdcpp-generation/ops/video')
  let observed: Record<string, unknown> | undefined

  await withRegisteredVideoModel(
    async function (params: unknown) {
      observed = params as Record<string, unknown>
      return {
        iterate: async function* () {
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async function (modelId) {
      for await (const _chunk of videoOp({
        modelId,
        mode: 'txt2vid',
        prompt: 'a running fox',
        highNoiseSteps: 8,
        highNoiseCfgScale: 6.0,
        moeBoundary: 0.875
      })) {
        // drain
      }

      t.is(observed?.['high_noise_steps'], 8)
      t.is(observed?.['high_noise_cfg_scale'], 6.0)
      t.is(observed?.['moe_boundary'], 0.875)
    },
    async function () {},
    false,
    true
  )
})

test('video op: broad cancel routes through registry and calls model.cancel', async function (t) {
  const [{ getRequestRegistry }, { video: videoOp }] = await Promise.all([
    import('@/runtime'),
    import('@/plugins/builtin/sdcpp-generation/ops/video')
  ])
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let cancelCalls = 0
  const requestId = makeId('video-req')

  await withRegisteredVideoModel(
    async function () {
      return {
        stats: {
          generationMs: 900,
          totalVideos: 1,
          totalVideoFrames: 5,
          videoFrames: 5,
          fps: 16
        },
        iterate: async function* () {
          await gate
          yield new Uint8Array([82, 73, 70, 70])
        }
      }
    },
    async (modelId) => {
      const gen = videoOp({
        modelId,
        requestId,
        mode: 'txt2vid',
        prompt: 'a running fox',
        videoFrames: 5
      })
      const firstChunk = gen.next()
      await Promise.resolve()
      await Promise.resolve()

      const ctx = getRequestRegistry().get(requestId)
      t.ok(ctx !== null, 'video op registered the request')
      t.is(ctx?.kind, 'diffusion')
      t.is(ctx?.modelId, modelId)

      const cancelled = getRequestRegistry().cancel({ modelId })
      t.is(cancelled, 1, 'registry cancelled the video generation')
      t.is(cancelCalls, 1, 'registry abort forwarded to model.cancel()')

      release()
      const result = await firstChunk
      t.is(result.done, true, 'the cancelled op returns after cleanup')
      t.is(result.value?.stats?.totalVideos, 1)
      t.is(getRequestRegistry().get(requestId), null, 'registry slot was freed')
    },
    async function () {
      cancelCalls++
    }
  )
})

test('video op: early consumer exit settles native work before releasing admission', async (t) => {
  const [{ diffusionPlugin }, { video: videoOp }, { RequestRejectedByPolicyError }] =
    await Promise.all([
      import('@/plugins/builtin/sdcpp-generation/plugin'),
      import('@/plugins/builtin/sdcpp-generation/ops/video'),
      import('@/errors')
    ])
  let cancelCalls = 0
  let awaitCalls = 0
  let settleStarted: () => void = () => {}
  let release: () => void = () => {}
  const settling = new Promise<void>((resolve) => {
    settleStarted = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })

  await withRegisteredVideoModel(
    async () => ({
      iterate: async function* () {
        yield '{"step":1,"total":2}'
        yield new Uint8Array([82, 73, 70, 70])
      },
      await: async () => {
        awaitCalls++
        settleStarted()
        await gate
        throw new Error('Native generation cancelled')
      }
    }),
    async (modelId) => {
      const request = {
        modelId,
        mode: 'txt2vid' as const,
        prompt: 'A running fox.',
        videoFrames: 5
      }
      const stream = diffusionPlugin.handlers.videoStream.handler(
        request
      ) as AsyncGenerator<VideoStreamResponse>
      try {
        const first = await stream.next()
        t.is(first.value?.step, 1, 'the consumer receives a progress frame')
        const closing = stream.return(undefined as never)
        const cleanupStarted = await Promise.race([
          settling.then(() => true),
          closing.then(() => false)
        ])
        t.ok(cleanupStarted, 'closing the stream waits for native settlement')
        if (!cleanupStarted) return

        t.is(cancelCalls, 1, 'early exit cancels native generation once')
        t.is(awaitCalls, 1, 'early exit awaits the native response')
        await t.exception(
          () => videoOp(request).next(),
          RequestRejectedByPolicyError as unknown as new () => Error
        )

        release()
        await closing
        const { chunks } = await collectVideo(videoOp(request))
        t.is(chunks[1]?.data, 'UklGRg==', 'the model admits a request after cleanup')
        t.is(cancelCalls, 1, 'a completed generation needs no cancellation')
      } finally {
        release()
        await stream.return(undefined as never)
      }
    },
    async () => {
      cancelCalls++
    }
  )
})

test('video outputs allow an immediate next generation on the same model', async (t) => {
  const [
    { diffusionPlugin },
    { registerPlugin },
    { video },
    { close },
    { useTestCacheDir },
    { getRequestRegistry }
  ] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/plugin'),
    import('@/plugins'),
    import('@/api/video'),
    import('@/dispatch'),
    import('./fixtures/test-cache'),
    import('@/runtime')
  ])
  useTestCacheDir()
  registerPlugin(diffusionPlugin)
  const bytes = Buffer.from([82, 73, 70, 70])
  let runCalls = 0
  let cancelCalls = 0
  try {
    await withRegisteredVideoModel(
      async () => {
        runCalls++
        return {
          iterate: async function* () {
            yield bytes
          }
        }
      },
      async (modelId) => {
        for (let i = 0; i < 4; i++) {
          const outputs = await video({
            modelId,
            mode: 'txt2vid',
            prompt: 'A running fox.',
            videoFrames: 5
          }).outputs
          t.alike(
            outputs.map((output) => Array.from(output)),
            [Array.from(bytes)]
          )
          t.is(
            getRequestRegistry()
              .list()
              .filter((ctx) => ctx.modelId === modelId).length,
            0
          )
        }
      },
      async () => {
        cancelCalls++
      }
    )
    t.is(runCalls, 4)
    t.is(cancelCalls, 0, 'completed videos do not trigger native cancellation')
  } finally {
    await close()
  }
})

test('videoStream accepts a session request with a deadline on LTX and non-LTX models', async (t) => {
  const [
    { diffusionPlugin },
    { registerPlugin },
    { stream, close },
    { useTestCacheDir },
    { openSession, closeSession }
  ] = await Promise.all([
    import('@/plugins/builtin/sdcpp-generation/plugin'),
    import('@/plugins'),
    import('@/dispatch'),
    import('./fixtures/test-cache'),
    import('@/runtime/session-registry')
  ])
  useTestCacheDir()
  registerPlugin(diffusionPlugin)
  const sessionId = makeId('video-session')
  openSession(sessionId)
  try {
    for (const isLtx of [true, false]) {
      await withRegisteredVideoModel(
        async () => ({
          iterate: async function* () {
            yield new Uint8Array([82, 73, 70, 70])
          }
        }),
        async (modelId) => {
          const frames: unknown[] = []
          for await (const frame of stream({
            type: 'videoStream',
            modelId,
            mode: 'txt2vid',
            prompt: 'A running fox.',
            width: 512,
            height: 512,
            videoFrames: isLtx ? 9 : 5,
            requestId: makeId('video-request'),
            sessionId,
            deadline: { runMs: 60_000 }
          })) {
            frames.push(frame)
          }
          t.ok(frames.length > 0, `${isLtx ? 'LTX' : 'non-LTX'} video runs`)
        },
        async () => {},
        isLtx
      )
    }
  } finally {
    closeSession(sessionId)
    await close()
  }
})
