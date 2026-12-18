import test from 'brittle'
import { ttsConfigSchema } from '@/schemas/text-to-speech'
import { LegacyTtsModelDeprecatedError } from '@/errors/index'

// TTS 0.14 groups resolved constructor state under _setup. These assertions
// check the same model paths, synthesis controls and backend options as before.
type TtsGgmlDebugModel = {
  _setup: {
    config: import('@qvac/tts-ggml').TTSGgmlRuntimeConfig
    outputSampleRate?: number | null
    paths: {
      mecabDictPath?: string
      cangjieTsvPath?: string
      parlerModelPath?: string
      cosyvoiceModelDir?: string
      cosyvoiceLlmModelPath?: string
      audio8LmPath?: string
      audio8CodecDecoderPath?: string
      audio8CodecEncoderPath?: string
      mossBackbonePath?: string
      mossCodecDecoderPath?: string
      mossCodecEncoderPath?: string
      qwen3TtsModelPath?: string
      qwen3TtsCodecPath?: string
      cosyvoiceS3tokModelPath?: string
      cosyvoiceCampplusModelPath?: string
    }
    backend: {
      enhancerGgufPath?: string
      denoiserGgufPath?: string
      enhancerCoremlModelPath?: string
      enhancerCoremlComputeUnits?: string
      denoiserCoremlModelPath?: string
      denoiserCoremlComputeUnits?: string
    }
    settings: {
      precision?: string
      f16Attn?: number
      f16Weights?: number
      kvAttnType?: number
      f16WeightsDenyList?: string[]
      vulkanEnvOverrides?: Record<string, string>
      voiceStyleTtl?: number[]
      voiceStyleDp?: number[]
      coremlDecoder?: boolean
      coremlComputeUnits?: string
      coremlStrict?: boolean
      forceSpeechTokens?: number[]
      maxNewTokens?: number
      textTemperature?: number
      textTopP?: number
      textTopK?: number
      audioTemperature?: number
      audioTopP?: number
      audioTopK?: number
      audioRepetitionPenalty?: number
      streamChunkTokens?: number
      streamFirstChunkTokens?: number
      cfmSteps?: number
      cfgRate?: number
      threads?: number
      nGpuLayers?: number
      seed?: number
      description?: string
      voice?: string
      emotion?: string
      temperature?: number
      topK?: number
      topP?: number
      maxFrames?: number
      minNewTokens?: number
      normalizeNumbers?: boolean
      instruct?: string
      pace?: string
      dialogueReferences?: string[]
      durationTokens?: number
      referenceText?: string
      greedy?: boolean
      nCtx?: number
      kvCacheType?: string
      speed?: number
      steps?: number
      referenceAudio?: string
      promptText?: string
      streamLeftContextTokens?: number
      batchCfmSteps?: number
      nPredict?: number
      maxSentenceChars?: number
      crossfadeMs?: number
      repeatPenalty?: number
      exaggeration?: number
      cfgWeight?: number
      minP?: number
      voiceDir?: string
      voiceJsonPath?: string
      noiseNpyPath?: string
      prewarmText?: string
      vulkanDevice?: number
      flowCutPrompt?: boolean
      streamChunkTolerancePct?: number
      streamMinChunkTokens?: number
      interleaveText?: boolean
      maxReferenceSeconds?: number
    }
  }
  getEngineType?: () => string
}

test('ttsPlugin resolveConfig: legacy ONNX Chatterbox shape throws LegacyTtsModelDeprecatedError', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const legacyConfig = {
    ttsEngine: 'chatterbox',
    language: 'en',
    ttsSpeechEncoderSrc: 's3:///legacy/speech_encoder.onnx',
    ttsEmbedTokensSrc: 's3:///legacy/embed_tokens.onnx',
    ttsConditionalDecoderSrc: 's3:///legacy/conditional_decoder.onnx',
    ttsLanguageModelSrc: 's3:///legacy/language_model.onnx'
  }

  const parsed = ttsConfigSchema.safeParse(legacyConfig)
  t.is(parsed.success, true, 'schema must accept legacy shape before resolveConfig')

  try {
    await ttsPlugin.resolveConfig!(legacyConfig, {
      resolveModelPath: async () => '',
      modelSrc: 's3:///legacy/model',
      modelType: 'tts-ggml'
    })
    t.ok(false, 'expected LegacyTtsModelDeprecatedError')
  } catch (err) {
    t.ok(
      err instanceof LegacyTtsModelDeprecatedError,
      'resolveConfig must throw LegacyTtsModelDeprecatedError for legacy ONNX config'
    )
  }
})

test('ttsPlugin createModel: forwards Chatterbox native constructor options', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-chatterbox-test',
    modelPath: '/tmp/chatterbox-t3.gguf',
    artifacts: { s3genPath: '/tmp/chatterbox-s3gen.gguf' },
    modelConfig: {
      ttsEngine: 'chatterbox',
      language: 'en',
      useGpu: true,
      streamChunkTokens: 25,
      streamFirstChunkTokens: 10,
      cfmSteps: 1,
      cfgRate: 0.7,
      threads: 8,
      nGpuLayers: 99,
      seed: 42
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.streamChunkTokens, 25)
  t.is(model._setup.settings.streamFirstChunkTokens, 10)
  t.is(model._setup.settings.cfmSteps, 1)
  t.is(model._setup.settings.cfgRate, 0.7)
  t.is(model._setup.settings.threads, 8)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 42)
  t.alike(model._setup.config, { language: 'en', useGPU: true })
})

test('ttsPlugin resolveConfig: keeps Parler config runtime-only', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const config = {
    ttsEngine: 'parler' as const,
    voice: 'Rohit',
    emotion: 'happy' as const,
    temperature: 0.9
  }

  const resolved = await ttsPlugin.resolveConfig!(config, {
    resolveModelPath: async () => {
      throw new Error('Parler has no companion artifacts')
    },
    modelSrc: 'registry://s3/parler-mini-v1-q8_0.gguf',
    modelType: 'tts-ggml'
  })

  t.alike(resolved.config, config)
  t.alike(resolved.artifacts, {})
})

test('ttsPlugin createModel: wires the full Parler constructor surface', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-parler-test',
    modelPath: '/tmp/parler-mini-v1-q8_0.gguf',
    modelConfig: {
      ttsEngine: 'parler',
      voice: 'Rohit',
      emotion: 'happy',
      useGpu: true,
      outputSampleRate: 44100,
      streamChunkTokens: 43,
      streamFirstChunkTokens: 20,
      threads: 2,
      nGpuLayers: 99,
      seed: 7,
      temperature: 0.9,
      topK: 40,
      topP: 0.95,
      maxFrames: 860,
      minNewTokens: -1,
      normalizeNumbers: false
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'parler')
  t.is(model._setup.paths.parlerModelPath, '/tmp/parler-mini-v1-q8_0.gguf')
  t.is(model._setup.settings.voice, 'Rohit')
  t.is(model._setup.settings.emotion, 'happy')
  t.is(model._setup.settings.temperature, 0.9)
  t.is(model._setup.settings.topK, 40)
  t.is(model._setup.settings.topP, 0.95)
  t.is(model._setup.settings.maxFrames, 860)
  t.is(model._setup.settings.minNewTokens, -1)
  t.is(model._setup.settings.normalizeNumbers, false)
  t.is(model._setup.settings.streamChunkTokens, 43)
  t.is(model._setup.settings.streamFirstChunkTokens, 20)
  t.is(model._setup.settings.threads, 2)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 7)
  t.is(model._setup.outputSampleRate, 44100)
  t.alike(model._setup.config, { useGPU: true, outputSampleRate: 44100 })
})

test('ttsPlugin resolveConfig: resolves Chatterbox multilingual tokenizer assets', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const resolved: string[] = []

  const result = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'chatterbox',
      language: 'ja',
      s3genModelSrc: 'registry://s3/s3gen.gguf',
      mecabDictSrc: 'registry://s3/qvac_models_compiled/chatterbox/mecab-ipadic/char.bin',
      cangjieTsvSrc: 'registry://s3/qvac_models_compiled/ggml/chatterbox/2026-07-03/Cangjie5_TC.tsv'
    },
    {
      resolveModelPath: async (src) => {
        const value = typeof src === 'string' ? src : src.src
        resolved.push(value)
        if (value.includes('mecab-ipadic')) {
          return '/tmp/qvac/sets/mecab-ipadic/char.bin'
        }
        if (value.includes('Cangjie5_TC')) {
          return '/tmp/qvac/Cangjie5_TC.tsv'
        }
        return '/tmp/qvac/s3gen.gguf'
      },
      modelSrc: 'registry://s3/t3.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved, [
    'registry://s3/s3gen.gguf',
    'registry://s3/qvac_models_compiled/chatterbox/mecab-ipadic/char.bin',
    'registry://s3/qvac_models_compiled/ggml/chatterbox/2026-07-03/Cangjie5_TC.tsv'
  ])
  t.alike(result.config, { ttsEngine: 'chatterbox', language: 'ja' })
  t.alike(result.artifacts, {
    s3genPath: '/tmp/qvac/s3gen.gguf',
    mecabDictPath: '/tmp/qvac/sets/mecab-ipadic',
    cangjieTsvPath: '/tmp/qvac/Cangjie5_TC.tsv'
  })
})

test('ttsPlugin resolveConfig: resolves LavaSR enhancer/denoiser to artifacts and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'supertonic',
      language: 'en',
      outputSampleRate: 48000,
      lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
      lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf'
    },
    {
      resolveModelPath: async (src: unknown) => `/cache/${String(src)}`,
      modelSrc: 'registry://s3/supertonic.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.artifacts, {
    lavasrEnhancerPath: '/cache/registry://s3/lavasr/enhancer.gguf',
    lavasrDenoiserPath: '/cache/registry://s3/lavasr/denoiser.gguf'
  })
  // *Src fields must not leak into the runtime config.
  t.is('lavasrEnhancerModelSrc' in resolved.config, false)
  t.is('lavasrDenoiserModelSrc' in resolved.config, false)
  t.is((resolved.config as { outputSampleRate?: number }).outputSampleRate, 48000)
})

test('ttsPlugin resolveConfig: resolves Chatterbox LavaSR artifacts and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 'registry://s3/chatterbox/s3gen.gguf',
      lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
      lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf'
    },
    {
      resolveModelPath: async (src: unknown) => `/cache/${String(src)}`,
      modelSrc: 'registry://s3/chatterbox/t3.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.artifacts, {
    s3genPath: '/cache/registry://s3/chatterbox/s3gen.gguf',
    lavasrEnhancerPath: '/cache/registry://s3/lavasr/enhancer.gguf',
    lavasrDenoiserPath: '/cache/registry://s3/lavasr/denoiser.gguf'
  })
  // *Src fields must not leak into the runtime config.
  t.is('s3genModelSrc' in resolved.config, false)
  t.is('lavasrEnhancerModelSrc' in resolved.config, false)
  t.is('lavasrDenoiserModelSrc' in resolved.config, false)
})

test('ttsPlugin createModel: forwards LavaSR files + outputSampleRate (supertonic)', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-supertonic-lavasr',
    modelPath: '/tmp/supertonic.gguf',
    artifacts: {
      lavasrEnhancerPath: '/tmp/lavasr-enhancer.gguf',
      lavasrDenoiserPath: '/tmp/lavasr-denoiser.gguf'
    },
    modelConfig: {
      ttsEngine: 'supertonic',
      language: 'en',
      outputSampleRate: 48000,
      vulkanCacheDir: '/tmp/vulkan-cache'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.backend.enhancerGgufPath, '/tmp/lavasr-enhancer.gguf')
  t.is(model._setup.backend.denoiserGgufPath, '/tmp/lavasr-denoiser.gguf')
  t.is(model._setup.outputSampleRate, 48000)
  t.alike(model._setup.config, {
    language: 'en',
    useGPU: false,
    outputSampleRate: 48000,
    vulkanCacheDir: '/tmp/vulkan-cache'
  })
})

test('ttsPlugin createModel: forwards LavaSR enhancer (chatterbox)', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-chatterbox-lavasr',
    modelPath: '/tmp/chatterbox-t3.gguf',
    artifacts: {
      s3genPath: '/tmp/chatterbox-s3gen.gguf',
      lavasrEnhancerPath: '/tmp/lavasr-enhancer.gguf'
    },
    modelConfig: {
      ttsEngine: 'chatterbox',
      language: 'en'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.backend.enhancerGgufPath, '/tmp/lavasr-enhancer.gguf')
  t.is(model._setup.backend.denoiserGgufPath, undefined)
  // Chatterbox does not resample; outputSampleRate is never forwarded.
  t.is(model._setup.outputSampleRate ?? null, null)
})

test('ttsPlugin createModel: forwards Chatterbox multilingual tokenizer paths', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-chatterbox-mtl-test',
    modelPath: '/tmp/chatterbox-t3-mtl.gguf',
    artifacts: {
      s3genPath: '/tmp/chatterbox-s3gen-mtl.gguf',
      mecabDictPath: '/tmp/mecab-ipadic',
      cangjieTsvPath: '/tmp/Cangjie5_TC.tsv'
    },
    modelConfig: {
      ttsEngine: 'chatterbox',
      language: 'ja'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.paths.mecabDictPath, '/tmp/mecab-ipadic')
  t.is(model._setup.paths.cangjieTsvPath, '/tmp/Cangjie5_TC.tsv')
})

test('ttsPlugin resolveConfig: resolves CosyVoice3 LavaSR artifacts and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'cosyvoice3',
      emotion: 'happy',
      seed: 42,
      lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf'
    },
    {
      resolveModelPath: async (src: unknown) => `/cache/${String(src)}`,
      modelSrc: 'registry://s3/cosy_voice/cosyvoice3-llm-q8_0.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.config, { ttsEngine: 'cosyvoice3', emotion: 'happy', seed: 42 })
  t.alike(resolved.artifacts, {
    lavasrEnhancerPath: '/cache/registry://s3/lavasr/enhancer.gguf'
  })
})

test('ttsPlugin createModel: wires the CosyVoice3 constructor surface', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-cosyvoice3-test',
    modelPath: '/tmp/qvac/sets/cosyvoice3/cosyvoice3-llm-q8_0.gguf',
    artifacts: { lavasrEnhancerPath: '/tmp/lavasr-enhancer.gguf' },
    modelConfig: {
      ttsEngine: 'cosyvoice3',
      emotion: 'happy',
      useGpu: true,
      outputSampleRate: 24000,
      streamChunkTokens: 25,
      streamFirstChunkTokens: 10,
      threads: 4,
      nGpuLayers: 99,
      seed: 42
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'cosyvoice3')
  // The companion set co-locates the model files, so the model dir is the
  // primary GGUF's containing directory.
  t.is(model._setup.paths.cosyvoiceModelDir, '/tmp/qvac/sets/cosyvoice3')
  t.is(
    model._setup.paths.cosyvoiceLlmModelPath,
    '/tmp/qvac/sets/cosyvoice3/cosyvoice3-llm-q8_0.gguf'
  )
  t.is(model._setup.settings.emotion, 'happy')
  t.is(model._setup.backend.enhancerGgufPath, '/tmp/lavasr-enhancer.gguf')
  t.is(model._setup.settings.streamChunkTokens, 25)
  t.is(model._setup.settings.streamFirstChunkTokens, 10)
  t.is(model._setup.settings.threads, 4)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 42)
  t.is(model._setup.outputSampleRate, 24000)
  t.alike(model._setup.config, { useGPU: true, outputSampleRate: 24000 })
})

test('ttsPlugin createModel: renders the CosyVoice3 structured instruct', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-cosyvoice3-instruct-test',
    modelPath: '/tmp/qvac/sets/cosyvoice3/cosyvoice3-llm-q8_0.gguf',
    modelConfig: {
      ttsEngine: 'cosyvoice3',
      instruct: { dialect: 'cantonese' }
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.instruct, '请用广东话表达。')
})

test('ttsPlugin resolveConfig: resolves Audio8 component GGUFs and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const resolved: string[] = []

  const result = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'audio8',
      greedy: true,
      referenceText: 'Exactly what the recording says.',
      audio8CodecDecoderModelSrc: 'registry://s3/audio-8/audio8-codec-decoder-q8_0.gguf',
      audio8CodecEncoderModelSrc: 'registry://s3/audio-8/audio8-codec-encoder-q8_0.gguf',
      referenceAudioSrc: 'registry://s3/audio-8/voice.wav'
    },
    {
      resolveModelPath: async (src) => {
        const value = typeof src === 'string' ? src : (src as { src: string }).src
        resolved.push(value)
        return `/cache/${value.split('/').pop()}`
      },
      modelSrc: 'registry://s3/audio-8/audio8-lm-q8_0.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved, [
    'registry://s3/audio-8/audio8-codec-decoder-q8_0.gguf',
    'registry://s3/audio-8/audio8-codec-encoder-q8_0.gguf',
    'registry://s3/audio-8/voice.wav'
  ])
  t.alike(result.config, {
    ttsEngine: 'audio8',
    greedy: true,
    referenceText: 'Exactly what the recording says.'
  })
  t.alike(result.artifacts, {
    audio8CodecDecoderPath: '/cache/audio8-codec-decoder-q8_0.gguf',
    audio8CodecEncoderPath: '/cache/audio8-codec-encoder-q8_0.gguf',
    referenceAudioPath: '/cache/voice.wav'
  })
})

test('ttsPlugin createModel: wires the Audio8 constructor surface', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-audio8-test',
    modelPath: '/tmp/audio8-lm-q8_0.gguf',
    artifacts: {
      audio8CodecDecoderPath: '/tmp/audio8-codec-decoder-q8_0.gguf',
      audio8CodecEncoderPath: '/tmp/audio8-codec-encoder-q8_0.gguf',
      referenceAudioPath: '/tmp/voice.wav'
    },
    modelConfig: {
      ttsEngine: 'audio8',
      referenceText: 'Exactly what the recording says.',
      temperature: 0.7,
      topK: 50,
      topP: 0.9,
      maxFrames: 430,
      useGpu: true,
      outputSampleRate: 44100,
      threads: 4,
      nGpuLayers: 99,
      seed: 42
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'audio8')
  t.is(model._setup.paths.audio8LmPath, '/tmp/audio8-lm-q8_0.gguf')
  t.is(model._setup.paths.audio8CodecDecoderPath, '/tmp/audio8-codec-decoder-q8_0.gguf')
  t.is(model._setup.paths.audio8CodecEncoderPath, '/tmp/audio8-codec-encoder-q8_0.gguf')
  t.is(model._setup.settings.referenceText, 'Exactly what the recording says.')
  t.is(model._setup.settings.temperature, 0.7)
  t.is(model._setup.settings.topK, 50)
  t.is(model._setup.settings.topP, 0.9)
  t.is(model._setup.settings.maxFrames, 430)
  t.is(model._setup.settings.threads, 4)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 42)
  t.is(model._setup.outputSampleRate, 44100)
  t.alike(model._setup.config, { useGPU: true, outputSampleRate: 44100 })
})

function stubResolve(resolved: string[]) {
  return async (src: unknown) => {
    const value = typeof src === 'string' ? src : (src as { src: string }).src
    resolved.push(value)
    return `/cache/${value.split('/').pop()}`
  }
}

test('ttsPlugin resolveConfig: resolves MOSS component GGUFs and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const resolved: string[] = []

  const result = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'moss',
      language: 'en',
      durationTokens: 38,
      mossCodecDecoderModelSrc: 'registry://s3/openmoss/moss-codec-decoder-f16.gguf',
      mossCodecEncoderModelSrc: 'registry://s3/openmoss/moss-codec-encoder-f16.gguf',
      referenceAudioSrc: '/voices/speaker-24k.wav'
    },
    {
      resolveModelPath: stubResolve(resolved),
      modelSrc: 'registry://s3/openmoss/moss-tts-delay-f16.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved, [
    'registry://s3/openmoss/moss-codec-decoder-f16.gguf',
    'registry://s3/openmoss/moss-codec-encoder-f16.gguf',
    '/voices/speaker-24k.wav'
  ])
  t.alike(result.config, { ttsEngine: 'moss', language: 'en', durationTokens: 38 })
  t.alike(result.artifacts, {
    mossCodecDecoderPath: '/cache/moss-codec-decoder-f16.gguf',
    mossCodecEncoderPath: '/cache/moss-codec-encoder-f16.gguf',
    referenceAudioPath: '/cache/speaker-24k.wav'
  })
})

test('ttsPlugin resolveConfig: resolves MOSS-TTSD dialogue references in speaker order', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const resolved: string[] = []

  const result = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'moss',
      mossCodecDecoderModelSrc: 'registry://s3/openmoss/moss-codec-decoder-f16.gguf',
      mossCodecEncoderModelSrc: 'registry://s3/openmoss/moss-codec-encoder-f16.gguf',
      dialogueReferenceSrcs: ['/voices/alice.wav', { src: '/voices/bob.wav' }, '/voices/carol.wav']
    },
    {
      resolveModelPath: stubResolve(resolved),
      modelSrc: '/models/moss-ttsd-f16.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(result.config, { ttsEngine: 'moss' })
  t.alike(result.artifacts, {
    mossCodecDecoderPath: '/cache/moss-codec-decoder-f16.gguf',
    mossCodecEncoderPath: '/cache/moss-codec-encoder-f16.gguf',
    mossDialogueReferencePath0: '/cache/alice.wav',
    mossDialogueReferencePath1: '/cache/bob.wav',
    mossDialogueReferencePath2: '/cache/carol.wav'
  })
})

test('ttsPlugin createModel: wires the MOSS constructor surface', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-moss-test',
    modelPath: '/tmp/moss-tts-delay-f16.gguf',
    artifacts: {
      mossCodecDecoderPath: '/tmp/moss-codec-decoder-f16.gguf',
      mossCodecEncoderPath: '/tmp/moss-codec-encoder-f16.gguf',
      referenceAudioPath: '/tmp/speaker-24k.wav'
    },
    modelConfig: {
      ttsEngine: 'moss',
      language: 'zh',
      durationTokens: 38,
      streamChunkTokens: 25,
      useGpu: true,
      threads: 8,
      nGpuLayers: 99,
      seed: 7
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'moss')
  t.is(model._setup.paths.mossBackbonePath, '/tmp/moss-tts-delay-f16.gguf')
  t.is(model._setup.paths.mossCodecDecoderPath, '/tmp/moss-codec-decoder-f16.gguf')
  t.is(model._setup.paths.mossCodecEncoderPath, '/tmp/moss-codec-encoder-f16.gguf')
  t.is(model._setup.settings.referenceAudio, '/tmp/speaker-24k.wav')
  t.is(model._setup.settings.dialogueReferences, undefined)
  t.is(model._setup.settings.durationTokens, 38)
  t.is(model._setup.settings.streamChunkTokens, 25)
  t.is(model._setup.settings.threads, 8)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 7)
  t.alike(model._setup.config, { language: 'zh', useGPU: true })
})

test('ttsPlugin createModel: hands the MOSS-TTSD references to the addon in order', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-moss-dialogue-test',
    modelPath: '/tmp/moss-ttsd-f16.gguf',
    artifacts: {
      mossCodecDecoderPath: '/tmp/moss-codec-decoder-f16.gguf',
      mossCodecEncoderPath: '/tmp/moss-codec-encoder-f16.gguf',
      mossDialogueReferencePath0: '/tmp/alice.wav',
      mossDialogueReferencePath1: '/tmp/bob.wav'
    },
    modelConfig: { ttsEngine: 'moss' }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.paths.mossBackbonePath, '/tmp/moss-ttsd-f16.gguf')
  t.alike(model._setup.settings.dialogueReferences, ['/tmp/alice.wav', '/tmp/bob.wav'])
  t.is(model._setup.settings.referenceAudio, undefined)
  t.is(model._setup.config?.language, 'en', 'the SDK defaults the language hint like Chatterbox')
})

test('ttsPlugin createModel: MOSS without its codec decoder is an artifacts error', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const { TtsArtifactsRequiredError } = await import('@/errors/index')

  try {
    ttsPlugin.createModel({
      modelId: 'tts-moss-missing-decoder',
      modelPath: '/tmp/moss-tts-delay-f16.gguf',
      artifacts: {},
      modelConfig: { ttsEngine: 'moss' }
    })
    t.fail('expected TtsArtifactsRequiredError')
  } catch (err) {
    t.ok(err instanceof TtsArtifactsRequiredError)
  }
})

test('ttsPlugin createModel: wires the Chatterbox options the addon gained', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-chatterbox-parity',
    modelPath: '/tmp/chatterbox-t3.gguf',
    artifacts: { s3genPath: '/tmp/chatterbox-s3gen.gguf' },
    modelConfig: {
      ttsEngine: 'chatterbox',
      language: 'en',
      outputSampleRate: 16000,
      ttsSpeed: 1.25,
      nCtx: 1000,
      kvCacheType: 'q8_0',
      openclCacheDir: '/cache/opencl'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  // `speed` is a top-level constructor option, not a `config` field.
  t.is(model._setup.settings.speed, 1.25)
  t.is(model._setup.settings.nCtx, 1000)
  t.is(model._setup.settings.kvCacheType, 'q8_0')
  t.is(model._setup.outputSampleRate, 16000)
  t.is(model._setup.config?.language, 'en')
  t.is(model._setup.config?.outputSampleRate, 16000)
  t.is(model._setup.config?.openclCacheDir, '/cache/opencl')
})

test('ttsPlugin createModel: wires the Supertonic options the addon honours', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-supertonic-parity',
    modelPath: '/tmp/supertonic3-q8_0.gguf',
    artifacts: {},
    modelConfig: {
      ttsEngine: 'supertonic',
      language: 'en',
      pace: 'fast',
      threads: 4,
      nGpuLayers: 99,
      seed: 7
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.pace, 'fast')
  t.is(model._setup.settings.threads, 4)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 7)
  t.is(model._setup.config?.useGPU, true, 'nGpuLayers alone states GPU intent')
})

test('ttsPlugin createModel: derives the Supertonic useGPU default from nGpuLayers', async (t) => {
  // Supertonic defaults to CPU, but the addon's assertGpuIntentConsistent
  // rejects a stated useGPU that contradicts nGpuLayers, so a bare
  // `nGpuLayers` must imply the matching useGPU rather than the CPU default.
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const cases: Array<[number | undefined, boolean]> = [
    [undefined, false],
    [0, false],
    [99, true],
    [-1, true]
  ]
  for (const [nGpuLayers, expected] of cases) {
    const result = ttsPlugin.createModel({
      modelId: `tts-supertonic-gpu-${String(nGpuLayers)}`,
      modelPath: '/tmp/supertonic3-q8_0.gguf',
      artifacts: {},
      modelConfig: {
        ttsEngine: 'supertonic',
        language: 'en',
        ...(nGpuLayers !== undefined ? { nGpuLayers } : {})
      }
    })
    const model = result.model as unknown as TtsGgmlDebugModel
    t.is(model._setup.config?.useGPU, expected, `nGpuLayers ${String(nGpuLayers)}`)
  }
})

test('ttsPlugin resolveConfig: resolves the Parler LavaSR sources', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'parler',
      lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
      lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf'
    },
    {
      resolveModelPath: async (src: unknown) =>
        String(src).includes('enhancer') ? '/tmp/enhancer.gguf' : '/tmp/denoiser.gguf',
      modelSrc: 'registry://s3/parler-mini-v1-q8_0.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.artifacts, {
    lavasrEnhancerPath: '/tmp/enhancer.gguf',
    lavasrDenoiserPath: '/tmp/denoiser.gguf'
  })
  // The sources are load-only; the runtime config must not carry them through.
  const runtime = resolved.config as Record<string, unknown>
  t.is(runtime['lavasrEnhancerModelSrc'], undefined)
  t.is(runtime['lavasrDenoiserModelSrc'], undefined)
})

test('ttsPlugin createModel: forwards the Parler LavaSR files', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-parler-lavasr',
    modelPath: '/tmp/parler-mini-v1-q8_0.gguf',
    artifacts: {
      lavasrEnhancerPath: '/tmp/enhancer.gguf',
      lavasrDenoiserPath: '/tmp/denoiser.gguf'
    },
    modelConfig: { ttsEngine: 'parler' }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'parler')
  t.is(model._setup.backend.enhancerGgufPath, '/tmp/enhancer.gguf')
  t.is(model._setup.backend.denoiserGgufPath, '/tmp/denoiser.gguf')
})

test('ttsPlugin resolveConfig: resolves the CosyVoice3 cloning artifacts', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'cosyvoice3',
      referenceAudioSrc: 's3:///example/reference.wav',
      cosyvoice3S3tokModelSrc: 'registry://s3/cosyvoice3-s3tok-f16.gguf',
      cosyvoice3CampplusModelSrc: 'registry://s3/cosyvoice3-campplus-f32.gguf',
      promptText: 'the verbatim transcript'
    },
    {
      resolveModelPath: async (src: unknown) => {
        const s = String(src)
        if (s.includes('reference')) return '/tmp/reference.wav'
        if (s.includes('s3tok')) return '/tmp/s3tok.gguf'
        return '/tmp/campplus.gguf'
      },
      modelSrc: 'registry://s3/cosyvoice3-llm-q8_0.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.artifacts, {
    referenceAudioPath: '/tmp/reference.wav',
    cosyvoiceS3tokPath: '/tmp/s3tok.gguf',
    cosyvoiceCampplusPath: '/tmp/campplus.gguf'
  })
  // promptText is conditioning, not an artifact — it rides the runtime config.
  t.is((resolved.config as Record<string, unknown>)['promptText'], 'the verbatim transcript')
})

test('ttsPlugin createModel: wires CosyVoice3 voice cloning', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-cosyvoice3-clone',
    modelPath: '/tmp/cosyvoice3/cosyvoice3-llm-q8_0.gguf',
    artifacts: {
      referenceAudioPath: '/tmp/reference.wav',
      cosyvoiceS3tokPath: '/tmp/s3tok.gguf',
      cosyvoiceCampplusPath: '/tmp/campplus.gguf'
    },
    modelConfig: { ttsEngine: 'cosyvoice3', promptText: 'the verbatim transcript' }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'cosyvoice3')
  t.is(model._setup.settings.referenceAudio, '/tmp/reference.wav')
  t.is(model._setup.settings.promptText, 'the verbatim transcript')
  // Explicit paths, not name-prefix discovery: the cloning GGUFs are separate
  // registry artifacts and do not land in the model directory.
  t.is(model._setup.paths.cosyvoiceS3tokModelPath, '/tmp/s3tok.gguf')
  t.is(model._setup.paths.cosyvoiceCampplusModelPath, '/tmp/campplus.gguf')
})

test('ttsPlugin createModel: forwards the Chatterbox sampling, prosody and length controls', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-chatterbox-controls',
    modelPath: '/tmp/chatterbox-t3-mtl.gguf',
    artifacts: { s3genPath: '/tmp/chatterbox-s3gen-mtl.gguf' },
    modelConfig: {
      ttsEngine: 'chatterbox',
      language: 'en',
      temperature: 0.8,
      topK: 1000,
      topP: 0.95,
      repeatPenalty: 1.2,
      exaggeration: 0.7,
      cfgWeight: 0.5,
      minP: 0.05,
      nPredict: 1500,
      maxSentenceChars: 180,
      crossfadeMs: 30,
      batchCfmSteps: 4,
      streamLeftContextTokens: 32,
      voiceDir: '/voices/me'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.temperature, 0.8)
  t.is(model._setup.settings.topK, 1000)
  t.is(model._setup.settings.topP, 0.95)
  t.is(model._setup.settings.repeatPenalty, 1.2)
  t.is(model._setup.settings.exaggeration, 0.7)
  t.is(model._setup.settings.cfgWeight, 0.5)
  t.is(model._setup.settings.minP, 0.05)
  t.is(model._setup.settings.nPredict, 1500)
  t.is(model._setup.settings.maxSentenceChars, 180)
  t.is(model._setup.settings.crossfadeMs, 30)
  t.is(model._setup.settings.batchCfmSteps, 4)
  t.is(model._setup.settings.streamLeftContextTokens, 32)
  t.is(model._setup.settings.voiceDir, '/voices/me')
})

test('ttsPlugin resolveConfig: resolves the Supertonic voice JSON and noise tensor and strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const resolved = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'supertonic',
      language: 'en',
      voiceJsonSrc: 'registry://s3/voices/cloned.json',
      noiseNpySrc: { src: 'registry://s3/voices/noise.npy', name: 'TTS_SUPERTONIC_NOISE' },
      prewarmText: 'Warm the pipelines up.',
      vulkanDevice: -1,
      streamChunkTokens: 50,
      lavasrEnhancerModelSrc: undefined
    },
    {
      resolveModelPath: async (src: unknown) =>
        `/cache/${typeof src === 'string' ? src : (src as { src: string }).src}`,
      modelSrc: 'registry://s3/supertonic3-q8_0.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved.artifacts, {
    voiceJsonPath: '/cache/registry://s3/voices/cloned.json',
    noiseNpyPath: '/cache/registry://s3/voices/noise.npy'
  })
  t.is('voiceJsonSrc' in resolved.config, false)
  t.is('noiseNpySrc' in resolved.config, false)
  const runtime = resolved.config as {
    prewarmText?: string
    vulkanDevice?: number
    streamChunkTokens?: number
  }
  t.is(runtime.prewarmText, 'Warm the pipelines up.')
  t.is(runtime.vulkanDevice, -1)
  t.is(runtime.streamChunkTokens, 50)
})

test('ttsPlugin createModel: forwards the Supertonic streaming, voice and deployment controls', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-supertonic-controls',
    modelPath: '/tmp/supertonic3-q8_0.gguf',
    artifacts: { voiceJsonPath: '/cache/cloned.json', noiseNpyPath: '/cache/noise.npy' },
    modelConfig: {
      ttsEngine: 'supertonic',
      language: 'en',
      voice: 'M1',
      prewarmText: 'Warm the pipelines up.',
      vulkanDevice: 1,
      streamChunkTokens: 50,
      streamFirstChunkTokens: 20,
      streamChunkTolerancePct: 15,
      streamMinChunkTokens: 25
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'supertonic')
  t.is(model._setup.settings.voice, 'M1')
  t.is(model._setup.settings.voiceJsonPath, '/cache/cloned.json')
  t.is(model._setup.settings.noiseNpyPath, '/cache/noise.npy')
  t.is(model._setup.settings.prewarmText, 'Warm the pipelines up.')
  t.is(model._setup.settings.vulkanDevice, 1)
  t.is(model._setup.settings.streamChunkTokens, 50)
  t.is(model._setup.settings.streamFirstChunkTokens, 20)
  t.is(model._setup.settings.streamChunkTolerancePct, 15)
  t.is(model._setup.settings.streamMinChunkTokens, 25)
})

test('ttsPlugin createModel: forwards CosyVoice3 flowCutPrompt and vulkanDevice', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-cosyvoice3-controls',
    modelPath: '/tmp/qvac/sets/cosyvoice3/cosyvoice3-llm-q8_0.gguf',
    modelConfig: { ttsEngine: 'cosyvoice3', flowCutPrompt: true, vulkanDevice: -1 }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.flowCutPrompt, true)
  t.is(model._setup.settings.vulkanDevice, -1)
})

// === @qvac/tts-ggml 0.15: backend selector, Fabric controls, Core ML ===

test('ttsPlugin createModel: forwards the explicit backend selector on every engine', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const cases: Array<{ config: Record<string, unknown>; artifacts: Record<string, string> }> = [
    {
      config: { ttsEngine: 'chatterbox', language: 'en' },
      artifacts: { s3genPath: '/tmp/s3gen.gguf' }
    },
    { config: { ttsEngine: 'supertonic', language: 'en' }, artifacts: {} },
    { config: { ttsEngine: 'parler' }, artifacts: {} },
    { config: { ttsEngine: 'cosyvoice3' }, artifacts: {} },
    { config: { ttsEngine: 'audio8' }, artifacts: { audio8CodecDecoderPath: '/tmp/dec.gguf' } },
    { config: { ttsEngine: 'moss' }, artifacts: { mossCodecDecoderPath: '/tmp/dec.gguf' } },
    { config: { ttsEngine: 'moss-sfx' }, artifacts: {} },
    { config: { ttsEngine: 'moss-speech' }, artifacts: { mossSpeechCodecPath: '/tmp/codec.gguf' } }
  ]
  for (const { config, artifacts } of cases) {
    const result = ttsPlugin.createModel({
      modelId: `tts-backend-${String(config['ttsEngine'])}`,
      modelPath: '/tmp/model.gguf',
      artifacts,
      modelConfig: { ...config, backend: 'MTL0' }
    })
    const model = result.model as unknown as TtsGgmlDebugModel
    // The addon reads it from `config`, beside useGPU; it is not a settings knob.
    t.is(model._setup.config.backend, 'MTL0', String(config['ttsEngine']))
  }
})

test('ttsPlugin createModel: forwards the Supertonic Fabric controls', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-supertonic-fabric',
    modelPath: '/tmp/supertonic3-q8_0.gguf',
    artifacts: {},
    modelConfig: {
      ttsEngine: 'supertonic',
      language: 'en',
      precision: 'f16',
      f16Attn: 1,
      f16Weights: -1,
      kvAttnType: 0,
      f16WeightsDenyList: ['vocoder.*'],
      vulkanEnvOverrides: { GGML_VK_PIPELINE_CACHE_DIR: '/cache/vk' },
      voiceStyleTtl: [0.1, 0.2],
      voiceStyleDp: [0.3]
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.precision, 'f16')
  t.is(model._setup.settings.f16Attn, 1)
  t.is(model._setup.settings.f16Weights, -1)
  t.is(model._setup.settings.kvAttnType, 0)
  t.alike(model._setup.settings.f16WeightsDenyList, ['vocoder.*'])
  t.alike(model._setup.settings.vulkanEnvOverrides, { GGML_VK_PIPELINE_CACHE_DIR: '/cache/vk' })
  t.alike(model._setup.settings.voiceStyleTtl, [0.1, 0.2])
  t.alike(model._setup.settings.voiceStyleDp, [0.3])
})

test('ttsPlugin createModel: forwards the Parler Core ML sidecar controls', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-parler-coreml',
    modelPath: '/tmp/parler-mini-v1-q8_0.gguf',
    artifacts: {},
    modelConfig: {
      ttsEngine: 'parler',
      coremlDecoder: true,
      coremlComputeUnits: 'cpu_and_ane',
      coremlStrict: false
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.coremlDecoder, true)
  t.is(model._setup.settings.coremlComputeUnits, 'cpu_and_ane')
  t.is(model._setup.settings.coremlStrict, false)
})

test('ttsPlugin createModel: forwards CosyVoice3 greedy decoding and a forced trajectory', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-cosyvoice3-replay',
    modelPath: '/tmp/qvac/sets/cosyvoice3/cosyvoice3-llm-q8_0.gguf',
    artifacts: {},
    modelConfig: { ttsEngine: 'cosyvoice3', greedy: true, forceSpeechTokens: [12, 480, 3] }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.greedy, true)
  t.alike(model._setup.settings.forceSpeechTokens, [12, 480, 3])
})

test('ttsPlugin createModel: forwards the MOSS budgets and channel samplers', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-moss-fabric',
    modelPath: '/tmp/moss-tts-delay-f16.gguf',
    artifacts: { mossCodecDecoderPath: '/tmp/moss-codec-decoder-f16.gguf' },
    modelConfig: {
      ttsEngine: 'moss',
      nCtx: 8192,
      maxNewTokens: 4096,
      durationTokens: 3000,
      textTemperature: 0.7,
      textTopP: 0.9,
      textTopK: 40,
      audioTemperature: 0.8,
      audioTopP: 0.95,
      audioTopK: 50,
      audioRepetitionPenalty: 1.1
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.nCtx, 8192)
  t.is(model._setup.settings.maxNewTokens, 4096)
  // Accepted by the addon only because the budget was raised above 2048.
  t.is(model._setup.settings.durationTokens, 3000)
  t.is(model._setup.settings.textTemperature, 0.7)
  t.is(model._setup.settings.textTopP, 0.9)
  t.is(model._setup.settings.textTopK, 40)
  t.is(model._setup.settings.audioTemperature, 0.8)
  t.is(model._setup.settings.audioTopP, 0.95)
  t.is(model._setup.settings.audioTopK, 50)
  t.is(model._setup.settings.audioRepetitionPenalty, 1.1)
})

test('ttsPlugin resolveConfig: moves the LavaSR Core ML fields into artifacts and strips them', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  for (const base of [
    {
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 'registry://s3/chatterbox/s3gen.gguf'
    },
    { ttsEngine: 'supertonic', language: 'en' },
    { ttsEngine: 'parler' },
    { ttsEngine: 'cosyvoice3' }
  ]) {
    const resolved = await ttsPlugin.resolveConfig!(
      {
        ...base,
        lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
        lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
        lavasrEnhancerCoremlComputeUnits: 'CPU_AND_NE',
        lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf',
        lavasrDenoiserCoremlModelPath: '/models/denoiser.mlmodelc',
        lavasrDenoiserCoremlComputeUnits: 'ALL'
      },
      {
        resolveModelPath: async (src: unknown) => `/cache/${String(src)}`,
        modelSrc: 'registry://s3/model.gguf',
        modelType: 'tts-ggml'
      }
    )
    const engine = base.ttsEngine
    const config = resolved.config as Record<string, unknown>
    for (const field of [
      'lavasrEnhancerCoremlModelPath',
      'lavasrEnhancerCoremlComputeUnits',
      'lavasrDenoiserCoremlModelPath',
      'lavasrDenoiserCoremlComputeUnits'
    ]) {
      t.is(field in config, false, `${engine}: ${field} must not leak into the runtime config`)
    }
    const artifacts = resolved.artifacts ?? {}
    t.is(artifacts['lavasrEnhancerPath'], '/cache/registry://s3/lavasr/enhancer.gguf', engine)
    t.is(artifacts['lavasrEnhancerCoremlModelPath'], '/models/enhancer.mlmodelc', engine)
    t.is(artifacts['lavasrEnhancerCoremlComputeUnits'], 'CPU_AND_NE', engine)
    t.is(artifacts['lavasrDenoiserCoremlModelPath'], '/models/denoiser.mlmodelc', engine)
    t.is(artifacts['lavasrDenoiserCoremlComputeUnits'], 'ALL', engine)
  }
})

test('ttsPlugin createModel: builds the LavaSR Core ML options beside the GGUF files', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-supertonic-lavasr-coreml',
    modelPath: '/tmp/supertonic3-q8_0.gguf',
    artifacts: {
      lavasrEnhancerPath: '/tmp/lavasr-enhancer.gguf',
      lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
      lavasrEnhancerCoremlComputeUnits: 'CPU_AND_NE',
      lavasrDenoiserPath: '/tmp/lavasr-denoiser.gguf',
      lavasrDenoiserCoremlModelPath: '/models/denoiser.mlmodelc',
      lavasrDenoiserCoremlComputeUnits: 'ALL'
    },
    modelConfig: { ttsEngine: 'supertonic', language: 'en' }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.backend.enhancerGgufPath, '/tmp/lavasr-enhancer.gguf')
  t.is(model._setup.backend.enhancerCoremlModelPath, '/models/enhancer.mlmodelc')
  t.is(model._setup.backend.enhancerCoremlComputeUnits, 'CPU_AND_NE')
  t.is(model._setup.backend.denoiserGgufPath, '/tmp/lavasr-denoiser.gguf')
  t.is(model._setup.backend.denoiserCoremlModelPath, '/models/denoiser.mlmodelc')
  t.is(model._setup.backend.denoiserCoremlComputeUnits, 'ALL')

  // Without the Core ML artifacts the stage stays on ggml, as before.
  const plain = ttsPlugin.createModel({
    modelId: 'tts-supertonic-lavasr-ggml',
    modelPath: '/tmp/supertonic3-q8_0.gguf',
    artifacts: { lavasrEnhancerPath: '/tmp/lavasr-enhancer.gguf' },
    modelConfig: { ttsEngine: 'supertonic', language: 'en' }
  })
  const plainModel = plain.model as unknown as TtsGgmlDebugModel
  t.is(plainModel._setup.backend.enhancerCoremlModelPath, undefined)
})

test('ttsPlugin resolveConfig: resolves the Qwen3-TTS projector and reference, strips *Src', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const resolved: string[] = []

  const result = await ttsPlugin.resolveConfig!(
    {
      ttsEngine: 'qwen3-tts',
      language: 'en',
      referenceText: 'Exactly what the recording says.',
      qwen3TtsCodecModelSrc: 'registry://s3/qwen3-tts/mmproj-qwen3-tts-base-q8_0.gguf',
      referenceAudioSrc: 'registry://s3/qwen3-tts/voice.wav'
    },
    {
      resolveModelPath: stubResolve(resolved) as never,
      modelSrc: 'registry://s3/qwen3-tts/qwen3-tts-base-q4_k_m.gguf',
      modelType: 'tts-ggml'
    }
  )

  t.alike(resolved, [
    'registry://s3/qwen3-tts/mmproj-qwen3-tts-base-q8_0.gguf',
    'registry://s3/qwen3-tts/voice.wav'
  ])
  t.alike(result.config, {
    ttsEngine: 'qwen3-tts',
    language: 'en',
    referenceText: 'Exactly what the recording says.'
  })
  t.alike(result.artifacts, {
    qwen3TtsCodecPath: '/cache/mmproj-qwen3-tts-base-q8_0.gguf',
    referenceAudioPath: '/cache/voice.wav'
  })
})

test('ttsPlugin createModel: wires the Qwen3-TTS constructor surface', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-qwen3-tts-test',
    modelPath: '/tmp/qwen3-tts-base-q4_k_m.gguf',
    artifacts: {
      qwen3TtsCodecPath: '/tmp/mmproj-qwen3-tts-base-q8_0.gguf',
      referenceAudioPath: '/tmp/voice.wav'
    },
    modelConfig: {
      ttsEngine: 'qwen3-tts',
      language: 'english',
      referenceText: 'Exactly what the recording says.',
      temperature: 0.8,
      topK: 40,
      topP: 0.95,
      repeatPenalty: 1.1,
      maxFrames: 400,
      maxReferenceSeconds: 12,
      nCtx: 2048,
      interleaveText: true,
      useGpu: true,
      threads: 6,
      nGpuLayers: 99,
      seed: 7,
      backend: 'MTL0'
    }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model.getEngineType?.(), 'qwen3-tts')
  t.is(model._setup.paths.qwen3TtsModelPath, '/tmp/qwen3-tts-base-q4_k_m.gguf')
  t.is(model._setup.paths.qwen3TtsCodecPath, '/tmp/mmproj-qwen3-tts-base-q8_0.gguf')
  t.is(model._setup.settings.referenceAudio, '/tmp/voice.wav')
  t.is(model._setup.settings.referenceText, 'Exactly what the recording says.')
  t.is(model._setup.settings.temperature, 0.8)
  t.is(model._setup.settings.topK, 40)
  t.is(model._setup.settings.topP, 0.95)
  t.is(model._setup.settings.repeatPenalty, 1.1)
  t.is(model._setup.settings.maxFrames, 400)
  t.is(model._setup.settings.maxReferenceSeconds, 12)
  t.is(model._setup.settings.nCtx, 2048)
  t.is(model._setup.settings.interleaveText, true)
  t.is(model._setup.settings.threads, 6)
  t.is(model._setup.settings.nGpuLayers, 99)
  t.is(model._setup.settings.seed, 7)
  t.alike(model._setup.config, { language: 'english', useGPU: true, backend: 'MTL0' })
})

test('ttsPlugin createModel: Qwen3-TTS drops backend auto so useGpu picks the device', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  // Fabric's Qwen3-TTS looks for a device literally named "auto" and fails
  // the load, so the selector must not reach the addon.
  for (const backend of ['auto', 'AUTO']) {
    const result = ttsPlugin.createModel({
      modelId: `tts-qwen3-tts-${backend}`,
      modelPath: '/tmp/qwen3-tts-base-q4_k_m.gguf',
      artifacts: { qwen3TtsCodecPath: '/tmp/mmproj-qwen3-tts-base-q8_0.gguf' },
      modelConfig: { ttsEngine: 'qwen3-tts', useGpu: true, backend }
    })
    const model = result.model as unknown as TtsGgmlDebugModel
    t.alike(model._setup.config, { useGPU: true }, `backend ${backend} is left out`)
  }
})

test('ttsPlugin createModel: a Qwen3-TTS preset voice and instruct reach the addon', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')

  const result = ttsPlugin.createModel({
    modelId: 'tts-qwen3-tts-preset',
    modelPath: '/tmp/qwen3-tts-customvoice-bf16.gguf',
    artifacts: { qwen3TtsCodecPath: '/tmp/mmproj-qwen3-tts-customvoice-bf16.gguf' },
    modelConfig: { ttsEngine: 'qwen3-tts', voice: 'Vivian', instruct: 'Speak warmly.' }
  })

  const model = result.model as unknown as TtsGgmlDebugModel
  t.is(model._setup.settings.voice, 'Vivian')
  t.is(model._setup.settings.instruct, 'Speak warmly.')
  t.is(model._setup.settings.referenceAudio, undefined)
  // The addon fills its own CPU default; the SDK sets no language or backend.
  t.alike(model._setup.config, { useGPU: false }, 'no language or backend keys unless set')
})

test('ttsPlugin createModel: Qwen3-TTS without its projector is an artifacts error', async (t) => {
  const { ttsPlugin } = await import('@/plugins/builtin/tts-ggml/plugin')
  const { TtsArtifactsRequiredError } = await import('@/errors/index')

  try {
    ttsPlugin.createModel({
      modelId: 'tts-qwen3-tts-missing',
      modelPath: '/tmp/qwen3-tts-base-q4_k_m.gguf',
      artifacts: {},
      modelConfig: { ttsEngine: 'qwen3-tts' }
    })
    t.fail('expected TtsArtifactsRequiredError')
  } catch (err) {
    t.ok(err instanceof TtsArtifactsRequiredError)
  }
})
