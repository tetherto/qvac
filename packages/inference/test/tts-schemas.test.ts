import test from 'brittle'
import {
  ttsRequestSchema,
  ttsResponseSchema,
  textToSpeechStreamRequestSchema,
  textToSpeechStreamResponseSchema,
  ttsConfigSchema,
  ttsRuntimeConfigSchema,
  ttsParlerLoadConfigSchema,
  ttsChatterboxRuntimeConfigSchema,
  ttsParlerRuntimeConfigSchema,
  ttsSupertonicRuntimeConfigSchema,
  TTS_CHATTERBOX_LANGUAGES,
  TTS_PARLER_EMOTIONS,
  TTS_COSYVOICE3_EMOTIONS,
  TTS_PACES,
  TTS_SUPERTONIC_LANGUAGES,
  TTS_ENGINES,
  TTS_SENTENCE_DELIMITER_PRESETS,
  TTS_PARLER_COREML_COMPUTE_UNITS,
  TTS_LAVASR_COREML_COMPUTE_UNITS,
  TTS_SUPERTONIC_PRECISIONS,
  TTS_QWEN3_TTS_LANGUAGES,
  ttsQwen3TtsRuntimeConfigSchema,
  LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS
} from '@/schemas/text-to-speech'

test('ttsConfigSchema: accepts GGML chatterbox load config', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///qvac_models_compiled/chatterbox/2026-05-08/chatterbox-s3gen.gguf'
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: accepts Chatterbox multilingual tokenizer assets', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'ja',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    mecabDictSrc: {
      src: 'registry://s3/qvac_models_compiled/chatterbox/mecab-ipadic/char.bin',
      name: 'TTS_MECAB_IPADIC_CHATTERBOX'
    },
    cangjieTsvSrc: {
      src: 'registry://s3/qvac_models_compiled/ggml/chatterbox/2026-07-03/Cangjie5_TC.tsv',
      name: 'TTS_CANGJIE_ZH_CHATTERBOX'
    }
  })

  t.is(r.success, true)
})

test('ttsConfigSchema: requires MeCab dictionary for Chatterbox Japanese', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'ja',
    s3genModelSrc: 's3:///example/s3gen.gguf'
  })

  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'mecabDictSrc')
    t.is(r.error.issues[0]?.message, 'mecabDictSrc is required when Chatterbox language is "ja".')
  }
})

test('ttsConfigSchema: requires Cangjie TSV for Chatterbox Chinese', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'zh',
    s3genModelSrc: 's3:///example/s3gen.gguf'
  })

  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'cangjieTsvSrc')
    t.is(r.error.issues[0]?.message, 'cangjieTsvSrc is required when Chatterbox language is "zh".')
  }
})

test('ttsConfigSchema: accepts Chatterbox native constructor options', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    streamChunkTokens: 25,
    streamFirstChunkTokens: 10,
    cfmSteps: 1,
    cfgRate: 0.7,
    threads: 8,
    nGpuLayers: 99,
    seed: 42
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['streamChunkTokens'], 25)
    t.is(data['streamFirstChunkTokens'], 10)
    t.is(data['cfmSteps'], 1)
    t.is(data['cfgRate'], 0.7)
    t.is(data['threads'], 8)
    t.is(data['nGpuLayers'], 99)
    t.is(data['seed'], 42)
  }
})

test('ttsConfigSchema: rejects invalid Chatterbox constructor option ranges', (t) => {
  const invalidConfigs = [
    { streamChunkTokens: -1 },
    { streamFirstChunkTokens: -1 },
    { cfmSteps: -1 },
    { cfgRate: -0.1 },
    { threads: 0 },
    { nGpuLayers: 1.5 },
    { seed: 1.5 }
  ]

  for (const invalidConfig of invalidConfigs) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 's3:///example/s3gen.gguf',
      ...invalidConfig
    })
    t.is(r.success, false, JSON.stringify(invalidConfig))
  }
})

test('ttsConfigSchema: accepts LavaSR enhancer/denoiser (chatterbox)', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
    lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf'
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: accepts outputSampleRate for chatterbox', (t) => {
  // Chatterbox does resample: @qvac/tts-ggml forwards outputSampleRate for it
  // through _assignCommonNativeParams, and JSAdapter::buildChatterboxConfig
  // reads it. This used to assert a rejection, which contradicted both the
  // addon and the SDK's own published sample-rate table.
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    outputSampleRate: 48000
  })
  t.is(r.success, true, 'chatterbox must accept outputSampleRate')
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['outputSampleRate'], 48000)
  }
})

test('ttsConfigSchema: rejects outputSampleRate outside 8000-192000 for chatterbox', (t) => {
  for (const outputSampleRate of [7999, 192001]) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 's3:///example/s3gen.gguf',
      outputSampleRate
    })
    t.is(r.success, false, `chatterbox outputSampleRate ${outputSampleRate} must be rejected`)
  }
})

test('ttsConfigSchema: accepts LavaSR enhancer/denoiser + outputSampleRate (supertonic)', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'en',
    lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
    lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf',
    outputSampleRate: 24000,
    vulkanCacheDir: '/data/qvac/vulkan-cache'
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['outputSampleRate'], 24000)
    t.is(data['vulkanCacheDir'], '/data/qvac/vulkan-cache')
  }
})

test('ttsConfigSchema: rejects outputSampleRate outside 8000-192000', (t) => {
  for (const outputSampleRate of [7999, 192001, 44100.5]) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'supertonic',
      language: 'en',
      outputSampleRate
    })
    t.is(r.success, false, `outputSampleRate ${outputSampleRate} must be rejected`)
  }
})

test('ttsConfigSchema: accepts inclusive outputSampleRate boundaries', (t) => {
  for (const outputSampleRate of [8000, 192000]) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'supertonic',
      language: 'en',
      outputSampleRate
    })
    t.is(r.success, true, `outputSampleRate ${outputSampleRate} must be accepted`)
    if (r.success && r.data.ttsEngine === 'supertonic') {
      t.is(r.data.outputSampleRate, outputSampleRate)
    }
  }
})

test('ttsConfigSchema: rejects Chatterbox-only native streaming options for supertonic', (t) => {
  // Supertonic streams natively since @qvac/tts-ggml 0.10, so the chunk-size
  // knobs are shared; the CFM / S3Gen / T3-cache controls stay Chatterbox-only.
  for (const chatterboxOnly of [
    { cfmSteps: 1 },
    { cfgRate: 0.7 },
    { nCtx: 1000 },
    { kvCacheType: 'q8_0' },
    { streamLeftContextTokens: 32 }
  ]) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'supertonic',
      language: 'en',
      ...chatterboxOnly
    })
    t.is(r.success, false, JSON.stringify(chatterboxOnly))
  }
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', streamChunkTokens: 25 })
      .success,
    true
  )
})

test('ttsConfigSchema: accepts GGML supertonic load config', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'en',
    voice: 'F1'
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: accepts the full Parler load-time config surface', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    voice: 'Rohit',
    emotion: 'happy',
    pitch: 'high',
    pace: 'slow',
    expressivity: 'expressive',
    noise: 'clear',
    reverb: 'close',
    quality: 'very high',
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
  })

  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['emotion'], 'happy')
    t.is(data['outputSampleRate'], 44100)
    t.is(data['maxFrames'], 860)
  }
})

test('ttsConfigSchema: accepts a free-text Parler voice description', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    voiceDescription: 'A calm female voice with very clear audio.'
  })

  t.is(r.success, true)
})

test('ttsConfigSchema: rejects conflicting Parler description and template fields', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    description: 'A calm female voice.',
    emotion: 'happy'
  })

  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'emotion')
  }
})

test('ttsParlerRuntimeConfigSchema: validates Parler option ranges', (t) => {
  const invalidConfigs = [
    { emotion: 'angry' },
    { emotion: 'HAPPY' },
    { temperature: -0.1 },
    { topK: -1 },
    { topP: 0 },
    { topP: 1.1 },
    { maxFrames: 9 },
    { minNewTokens: -2 },
    { outputSampleRate: 7999 },
    { outputSampleRate: 16000, streamChunkTokens: 43 },
    { streamChunkTokens: 2147483648 },
    { streamFirstChunkTokens: 2147483648 },
    { threads: 2147483648 },
    { nGpuLayers: -2147483649 },
    { seed: 2147483648 },
    { topK: 2147483648 },
    { maxFrames: 2147483648 },
    { minNewTokens: 2147483648 }
  ]

  for (const invalidConfig of invalidConfigs) {
    const r = ttsParlerRuntimeConfigSchema.safeParse({
      ttsEngine: 'parler',
      ...invalidConfig
    })
    t.is(r.success, false, JSON.stringify(invalidConfig))
  }
})

test('ttsParlerRuntimeConfigSchema: allows resampling with only first-chunk tuning', (t) => {
  const r = ttsParlerRuntimeConfigSchema.safeParse({
    ttsEngine: 'parler',
    outputSampleRate: 16000,
    streamFirstChunkTokens: 20
  })

  t.is(r.success, true)
})

test('TTS_PARLER_EMOTIONS: exposes all 12 trained styles', (t) => {
  t.is(TTS_PARLER_EMOTIONS.length, 12)
  t.ok(TTS_PARLER_EMOTIONS.includes('proper noun'))
  t.ok(TTS_PARLER_EMOTIONS.includes('surprise'))
})

test('TTS_CHATTERBOX_LANGUAGES: exposes all 23 supported languages', (t) => {
  t.is(TTS_CHATTERBOX_LANGUAGES.length, 23)
  const expected = [
    'en',
    'es',
    'fr',
    'de',
    'it',
    'ja',
    'pt',
    'nl',
    'pl',
    'tr',
    'sv',
    'da',
    'fi',
    'no',
    'el',
    'ms',
    'sw',
    'ar',
    'ko',
    'he',
    'ru',
    'zh',
    'hi'
  ]
  t.alike([...TTS_CHATTERBOX_LANGUAGES], expected)
})

test('ttsChatterboxRuntimeConfigSchema: accepts all 23 chatterbox languages', (t) => {
  for (const language of TTS_CHATTERBOX_LANGUAGES) {
    const r = ttsChatterboxRuntimeConfigSchema.safeParse({
      ttsEngine: 'chatterbox',
      language
    })
    t.is(r.success, true, `chatterbox should accept ${language}`)
  }
})

test('ttsSupertonicRuntimeConfigSchema: accepts all 31 supertonic languages', (t) => {
  t.is(TTS_SUPERTONIC_LANGUAGES.length, 31)
  t.alike(
    [...TTS_SUPERTONIC_LANGUAGES],
    [
      'en',
      'ko',
      'ja',
      'ar',
      'bg',
      'cs',
      'da',
      'de',
      'el',
      'es',
      'et',
      'fi',
      'fr',
      'hi',
      'hr',
      'hu',
      'id',
      'it',
      'lt',
      'lv',
      'nl',
      'pl',
      'pt',
      'ro',
      'ru',
      'sk',
      'sl',
      'sv',
      'tr',
      'uk',
      'vi'
    ]
  )
  for (const language of TTS_SUPERTONIC_LANGUAGES) {
    const r = ttsSupertonicRuntimeConfigSchema.safeParse({
      ttsEngine: 'supertonic',
      language
    })
    t.is(r.success, true, `supertonic should accept ${language}`)
  }
})

test('Supertonic accepts auto as a mode, not as another language', (t) => {
  const config = { ttsEngine: 'supertonic', language: 'auto' }
  t.alike(ttsConfigSchema.parse(config), config)
  t.alike(ttsRuntimeConfigSchema.parse(config), config)
  t.absent(
    ttsChatterboxRuntimeConfigSchema.safeParse({ ...config, ttsEngine: 'chatterbox' }).success
  )
})

test('ttsSupertonicRuntimeConfigSchema: rejects chatterbox-only languages', (t) => {
  // 'no' (Norwegian) is supported by chatterbox but not supertonic.
  const r = ttsSupertonicRuntimeConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'no'
  })
  t.is(r.success, false, "supertonic must reject 'no'")
})

test('ttsConfigSchema: accepts a chatterbox-only language for chatterbox', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'he',
    s3genModelSrc: 's3:///example/s3gen.gguf'
  })
  t.is(r.success, true, "chatterbox load config accepts 'he'")
})

test('ttsSupertonicRuntimeConfigSchema: strips removed ttsSupertonicMultilingual', (t) => {
  const r = ttsSupertonicRuntimeConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'es',
    ttsSupertonicMultilingual: true
  })
  t.is(r.success, true)
  if (r.success) {
    t.is('ttsSupertonicMultilingual' in r.data, false)
  }
})

test('ttsConfigSchema: accepts real legacy ONNX Chatterbox shape without s3genModelSrc', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    ttsSpeechEncoderSrc: 's3:///legacy/speech_encoder.onnx',
    ttsEmbedTokensSrc: 's3:///legacy/embed_tokens.onnx',
    ttsConditionalDecoderSrc: 's3:///legacy/conditional_decoder.onnx',
    ttsLanguageModelSrc: 's3:///legacy/language_model.onnx'
  })
  t.is(
    r.success,
    true,
    'legacy ONNX Chatterbox config must pass schema (plugin rejects at resolveConfig)'
  )
})

test('ttsConfigSchema: accepts legacy ONNX field names for migration errors', (t) => {
  for (const name of LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS) {
    const r = ttsConfigSchema.safeParse({
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 's3:///example/s3gen.gguf',
      [name]: 'legacy-value'
    })
    t.is(r.success, true, `${name} should parse (plugin rejects at resolveConfig)`)
  }
})

test('ttsConfigSchema: rejects truly unknown fields under .strict()', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    notATtsField: 'anything'
  })
  t.is(r.success, false, 'non-legacy unknown fields remain strictly rejected')
})

test('ttsRequestSchema: accepts sentenceStream options', (t) => {
  const r = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'm1',
    text: 'Hello. World.',
    stream: true,
    sentenceStream: true,
    sentenceStreamLocale: 'en-US',
    sentenceStreamMaxChunkScalars: 200
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.sentenceStream, true)
    t.is(r.data.sentenceStreamLocale, 'en-US')
    t.is(r.data.sentenceStreamMaxChunkScalars, 200)
  }
})

test('ttsRequestSchema: accepts per-call Parler voice conditioning', (t) => {
  const r = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'parler',
    text: 'Hello.',
    stream: false,
    voice: 'Laura',
    emotion: 'news'
  })

  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.voice, 'Laura')
    t.is(r.data.emotion, 'news')
  }
})

test('ttsRequestSchema: rejects conflicting per-call Parler descriptions', (t) => {
  const conflicts = [
    { description: 'A calm voice.', emotion: 'happy' },
    { description: 'A calm voice.', voiceDescription: 'A second description.' }
  ]

  for (const conflict of conflicts) {
    const r = ttsRequestSchema.safeParse({
      type: 'textToSpeech',
      modelId: 'parler',
      text: 'Hello.',
      ...conflict
    })
    t.is(r.success, false, JSON.stringify(conflict))
  }
})

test('textToSpeechStreamRequestSchema: rejects conflicting Parler descriptions', (t) => {
  const r = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'parler',
    description: 'A calm voice.',
    pace: 'fast'
  })

  t.is(r.success, false)
})

test('ttsResponseSchema: accepts optional chunk metadata', (t) => {
  const r = ttsResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [1, 2, 3],
    done: false,
    chunkIndex: 0,
    sentenceChunk: 'Hello.'
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.chunkIndex, 0)
    t.is(r.data.sentenceChunk, 'Hello.')
  }
})

test('ttsResponseSchema: accepts LavaSR enhancer and denoiser backend stats', (t) => {
  const r = ttsResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [],
    done: true,
    stats: {
      enhancerBackendDevice: 1,
      enhancerBackendId: 3,
      denoiserBackendDevice: -1,
      denoiserBackendId: -1
    }
  })

  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.stats?.enhancerBackendDevice, 1)
    t.is(r.data.stats?.enhancerBackendId, 3)
    t.is(r.data.stats?.denoiserBackendDevice, -1)
    t.is(r.data.stats?.denoiserBackendId, -1)
  }
})

// =============================================================================
// textToSpeechStreamResponseSchema
// =============================================================================

test('textToSpeechStreamResponseSchema: accepts minimal valid response', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeechStream',
    buffer: [1, 2, 3]
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.type, 'textToSpeechStream')
    t.alike(r.data.buffer, [1, 2, 3])
    t.is(r.data.done, false, 'done defaults to false')
  }
})

test('textToSpeechStreamResponseSchema: accepts done response with stats', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeechStream',
    buffer: [],
    done: true,
    stats: { audioDuration: 1200, totalSamples: 48000 }
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.done, true)
    t.is(r.data.stats?.audioDuration, 1200)
    t.is(r.data.stats?.totalSamples, 48000)
  }
})

test('textToSpeechStreamResponseSchema: accepts optional chunk metadata', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeechStream',
    buffer: [10, 20],
    chunkIndex: 3,
    sentenceChunk: 'World.'
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.chunkIndex, 3)
    t.is(r.data.sentenceChunk, 'World.')
  }
})

test('textToSpeechStreamResponseSchema: rejects wrong type literal', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [1, 2, 3]
  })
  t.is(r.success, false, 'wrong type literal is rejected')
})

test('textToSpeechStreamResponseSchema: rejects missing buffer', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeechStream'
  })
  t.is(r.success, false, 'missing buffer is rejected')
})

// === CosyVoice3 ===

test('ttsConfigSchema: accepts the full CosyVoice3 load surface', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    emotion: 'happy',
    useGpu: true,
    outputSampleRate: 24000,
    streamChunkTokens: 25,
    streamFirstChunkTokens: 10,
    threads: 4,
    nGpuLayers: 99,
    seed: 42,
    lavasrEnhancerModelSrc: 's3:///example/lavasr-enhancer.gguf',
    lavasrDenoiserModelSrc: 's3:///example/lavasr-denoiser.gguf'
  })
  t.is(r.success, false, 'denoiser is batch-only, native streaming conflicts')

  const withoutDenoiser = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    emotion: 'happy',
    useGpu: true,
    outputSampleRate: 24000,
    streamChunkTokens: 25,
    streamFirstChunkTokens: 10,
    threads: 4,
    nGpuLayers: 99,
    seed: 42,
    lavasrEnhancerModelSrc: 's3:///example/lavasr-enhancer.gguf'
  })
  t.is(withoutDenoiser.success, true)
})

test('ttsConfigSchema: accepts CosyVoice3 structured and raw-string instruct', (t) => {
  const structured = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    instruct: { dialect: 'cantonese' }
  })
  t.is(structured.success, true)

  const raw = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    instruct: '请用广东话表达。'
  })
  t.is(raw.success, true)
})

test('ttsConfigSchema: rejects empty or unknown CosyVoice3 instruct controls', (t) => {
  const empty = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    instruct: {}
  })
  t.is(empty.success, false, 'instruct object requires at least one control')

  // The addon trims raw-string instructions, so a whitespace-only string would
  // silently disengage conditioning (zero-shot) instead of erroring.
  const whitespace = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    instruct: '   '
  })
  t.is(whitespace.success, false, 'whitespace-only instruct strings are rejected')

  const unknown = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    instruct: { emotion: 'happy' }
  })
  t.is(unknown.success, false, 'emotion is a top-level option, not an instruct key')
})

test('ttsConfigSchema: enforces the CosyVoice3 one-instruction rule', (t) => {
  const emotionAndInstruct = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    emotion: 'happy',
    instruct: { volume: 'loud' }
  })
  t.is(emotionAndInstruct.success, false)
  if (!emotionAndInstruct.success) {
    t.ok(emotionAndInstruct.error.issues[0]?.message.includes('one conditioning control'))
  }

  const emotionAndPace = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    emotion: 'sad',
    pace: 'slow'
  })
  t.is(emotionAndPace.success, false)

  const moderatePaceDisengages = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    emotion: 'sad',
    pace: 'moderate'
  })
  t.is(moderatePaceDisengages.success, true, 'pace "moderate" disengages the pace channel')
})

test('ttsConfigSchema: restricts CosyVoice3 emotions to the supported subset', (t) => {
  for (const emotion of TTS_COSYVOICE3_EMOTIONS) {
    const r = ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', emotion })
    t.is(r.success, true, `emotion "${emotion}" is accepted`)
  }

  const unsupported = ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', emotion: 'fear' })
  t.is(unsupported.success, false, 'cross-engine emotion outside the CosyVoice3 subset is rejected')
})

test('ttsConfigSchema: pins CosyVoice3 native streaming to 24 kHz without the enhancer', (t) => {
  const mismatch = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    streamChunkTokens: 25,
    outputSampleRate: 48000
  })
  t.is(mismatch.success, false)
  if (!mismatch.success) {
    t.is(mismatch.error.issues[0]?.path.join('.'), 'outputSampleRate')
  }

  const withEnhancer = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    streamChunkTokens: 25,
    outputSampleRate: 48000,
    lavasrEnhancerModelSrc: 's3:///example/lavasr-enhancer.gguf'
  })
  t.is(withEnhancer.success, true, 'the enhancer resamples seam-free')

  const batchResample = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    outputSampleRate: 16000
  })
  t.is(batchResample.success, true, 'batch synthesis resamples freely')
})

test('ttsConfigSchema: rejects sampling options on CosyVoice3', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    temperature: 0.7
  })
  t.is(r.success, false, 'temperature is a Parler/Audio8 option')
})

test('TTS_COSYVOICE3_EMOTIONS and TTS_PACES expose the canonical vocabularies', (t) => {
  t.alike([...TTS_COSYVOICE3_EMOTIONS], ['anger', 'happy', 'neutral', 'sad'])
  t.alike([...TTS_PACES], ['slow', 'moderate', 'fast'])
  for (const emotion of TTS_COSYVOICE3_EMOTIONS) {
    t.ok(
      (TTS_PARLER_EMOTIONS as readonly string[]).includes(emotion),
      `"${emotion}" is part of the cross-engine vocabulary`
    )
  }
})

test('ttsRequestSchema: rejects free-form pace strings', (t) => {
  const r = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'parler',
    text: 'Hello.',
    pace: 'very fast'
  })
  t.is(r.success, false, 'pace uses the canonical vocabulary since tts-ggml 0.7')

  const ok = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'parler',
    text: 'Hello.',
    pace: 'fast'
  })
  t.is(ok.success, true)
})

// === Audio8 ===

test('ttsConfigSchema: accepts the full Audio8 load surface', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/audio8-codec-decoder-q8_0.gguf',
    audio8CodecEncoderModelSrc: 's3:///example/audio8-codec-encoder-q8_0.gguf',
    referenceAudioSrc: 's3:///example/voice.wav',
    referenceText: 'Exactly what the recording says.',
    greedy: true,
    temperature: 0.7,
    topK: 50,
    topP: 0.9,
    maxFrames: 430,
    useGpu: true,
    outputSampleRate: 44100,
    threads: 4,
    nGpuLayers: 99,
    seed: 42
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: requires the Audio8 codec decoder source', (t) => {
  const r = ttsConfigSchema.safeParse({ ttsEngine: 'audio8' })
  t.is(r.success, false, 'audio8CodecDecoderModelSrc is required')
})

test('ttsConfigSchema: rejects a whitespace-only Audio8 referenceText', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    audio8CodecEncoderModelSrc: 's3:///example/encoder.gguf',
    referenceAudioSrc: 's3:///example/voice.wav',
    referenceText: '   '
  })
  t.is(r.success, false, 'a whitespace-only transcript must not reach the engine')
})

test('ttsConfigSchema: enforces the Audio8 voice-cloning pairing rules', (t) => {
  const missingTranscript = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    audio8CodecEncoderModelSrc: 's3:///example/encoder.gguf',
    referenceAudioSrc: 's3:///example/voice.wav'
  })
  t.is(missingTranscript.success, false)
  if (!missingTranscript.success) {
    t.is(missingTranscript.error.issues[0]?.path.join('.'), 'referenceText')
  }

  const missingRecording = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    referenceText: 'A transcript without a recording.'
  })
  t.is(missingRecording.success, false)
  if (!missingRecording.success) {
    t.is(missingRecording.error.issues[0]?.path.join('.'), 'referenceAudioSrc')
  }

  const missingEncoder = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    referenceAudioSrc: 's3:///example/voice.wav',
    referenceText: 'Exactly what the recording says.'
  })
  t.is(missingEncoder.success, false)
  if (!missingEncoder.success) {
    t.is(missingEncoder.error.issues[0]?.path.join('.'), 'audio8CodecEncoderModelSrc')
  }
})

test('ttsConfigSchema: rejects conditioning and LavaSR options on Audio8', (t) => {
  const emotion = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    emotion: 'happy'
  })
  t.is(emotion.success, false, 'Audio8 has no emotion vocabulary')

  const lavasr = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    lavasrEnhancerModelSrc: 's3:///example/lavasr-enhancer.gguf'
  })
  t.is(lavasr.success, false, 'Audio8 emits native 44.1 kHz, LavaSR is rejected')

  const streaming = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    streamChunkTokens: 25
  })
  t.is(streaming.success, false, 'Audio8 has no native chunk streaming')
})

test('ttsConfigSchema: validates Audio8 sampling ranges', (t) => {
  const badTopP = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    topP: 1.5
  })
  t.is(badTopP.success, false)

  const negativeTemperature = ttsConfigSchema.safeParse({
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
    temperature: -1
  })
  t.is(negativeTemperature.success, false)
})

// === MOSS ===

function moss(extra: Record<string, unknown>) {
  return ttsConfigSchema.safeParse({
    ttsEngine: 'moss',
    mossCodecDecoderModelSrc: 's3:///example/moss-codec-decoder-f16.gguf',
    ...extra
  })
}

test('ttsConfigSchema: accepts the full MOSS load surface', (t) => {
  const r = moss({
    mossCodecEncoderModelSrc: 's3:///example/moss-codec-encoder-f16.gguf',
    referenceAudioSrc: '/voices/speaker-24k.wav',
    language: 'en',
    durationTokens: 38,
    streamChunkTokens: 25,
    useGpu: true,
    threads: 8,
    nGpuLayers: 99,
    seed: 7
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: accepts a MOSS-TTSD dialogue config', (t) => {
  const r = moss({
    mossCodecEncoderModelSrc: 's3:///example/moss-codec-encoder-f16.gguf',
    dialogueReferenceSrcs: ['/voices/alice-24k.wav', { src: '/voices/bob-24k.wav', name: 'bob' }],
    streamChunkTokens: 25
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: requires the MOSS codec decoder source', (t) => {
  const r = ttsConfigSchema.safeParse({ ttsEngine: 'moss' })
  t.is(r.success, false, 'mossCodecDecoderModelSrc is required')
})

test('ttsConfigSchema: MOSS cloning and dialogue need the codec encoder', (t) => {
  const clone = moss({ referenceAudioSrc: '/voices/speaker-24k.wav' })
  t.is(clone.success, false)
  if (!clone.success) {
    t.is(clone.error.issues[0]?.path.join('.'), 'mossCodecEncoderModelSrc')
    t.ok(clone.error.issues[0]?.message.startsWith('referenceAudioSrc requires'))
  }

  const dialogue = moss({ dialogueReferenceSrcs: ['/voices/alice-24k.wav'] })
  t.is(dialogue.success, false)
  if (!dialogue.success) {
    t.is(dialogue.error.issues[0]?.path.join('.'), 'mossCodecEncoderModelSrc')
    t.ok(dialogue.error.issues[0]?.message.startsWith('dialogueReferenceSrcs requires'))
  }

  t.is(
    moss({ mossCodecEncoderModelSrc: 's3:///example/encoder.gguf' }).success,
    true,
    'an encoder without a recording is unused but harmless, as in the addon'
  )
})

test('ttsConfigSchema: MOSS referenceAudioSrc and dialogueReferenceSrcs are exclusive', (t) => {
  const r = moss({
    mossCodecEncoderModelSrc: 's3:///example/encoder.gguf',
    referenceAudioSrc: '/voices/speaker-24k.wav',
    dialogueReferenceSrcs: ['/voices/alice-24k.wav']
  })
  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'dialogueReferenceSrcs')
  }
})

test('ttsConfigSchema: bounds the MOSS dialogue reference list to one-five speakers', (t) => {
  const speakers = (count: number) =>
    moss({
      mossCodecEncoderModelSrc: 's3:///example/encoder.gguf',
      dialogueReferenceSrcs: Array.from({ length: count }, (_, i) => `/voices/s${i + 1}.wav`)
    })
  t.is(speakers(0).success, false, 'the addon needs at least one speaker reference')
  t.is(speakers(1).success, true)
  t.is(speakers(5).success, true)
  const six = speakers(6)
  t.is(six.success, false, 'each entry is a source to resolve, so the list is capped')
  if (!six.success) {
    t.is(six.error.issues[0]?.path.join('.'), 'dialogueReferenceSrcs')
  }
})

test('ttsConfigSchema: bounds MOSS durationTokens to the generation budget', (t) => {
  t.is(moss({ durationTokens: 0 }).success, true, '0 keeps the length free')
  t.is(moss({ durationTokens: 2015 }).success, true)
  t.is(moss({ durationTokens: 2016 }).success, false)
  t.is(moss({ durationTokens: -1 }).success, false)
  t.is(moss({ durationTokens: 1.5 }).success, false)
})

test('ttsConfigSchema: rejects options the MOSS engine does not take', (t) => {
  // The addon rejects each of these for MOSS at construction.
  t.is(moss({ outputSampleRate: 48000 }).success, false, 'MOSS emits 24 kHz only')
  t.is(moss({ streamFirstChunkTokens: 5 }).success, false, 'MOSS streams fixed-size chunks')
  t.is(moss({ lavasrEnhancerModelSrc: 's3:///example/lavasr.gguf' }).success, false)
  t.is(moss({ lavasrDenoiserModelSrc: 's3:///example/denoiser.gguf' }).success, false)
  t.is(moss({ openclCacheDir: '/cache/opencl' }).success, false, 'desktop only')
  t.is(moss({ emotion: 'happy' }).success, false, 'MOSS has no conditioning vocabulary')
  t.is(moss({ referenceText: 'A transcript.' }).success, false, 'MOSS clones without one')
  t.is(moss({ language: '  ' }).success, false, 'a blank language hint must not reach the prompt')
})

test('ttsConfigSchema: rejects a MOSS useGpu that contradicts nGpuLayers', (t) => {
  t.is(moss({ useGpu: false, nGpuLayers: 99 }).success, false)
  t.is(moss({ useGpu: true, nGpuLayers: 0 }).success, false)
  t.is(moss({ useGpu: true, nGpuLayers: 1 }).success, true)
})

// === Chatterbox parity with @qvac/tts-ggml ===

function chatterbox(extra: Record<string, unknown>) {
  return ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    ...extra
  })
}

test('ttsConfigSchema: accepts Chatterbox ttsSpeed inside the WSOLA range', (t) => {
  for (const ttsSpeed of [0.25, 1, 4]) {
    t.is(chatterbox({ ttsSpeed }).success, true, `ttsSpeed ${ttsSpeed} must be accepted`)
  }
})

test('ttsConfigSchema: rejects Chatterbox ttsSpeed outside the WSOLA range', (t) => {
  // ChatterboxModel.cpp rejects anything outside [0.25, 4.0]; catching it here
  // turns a native throw into a field-level validation error.
  for (const ttsSpeed of [0.2, 4.1, 0]) {
    t.is(chatterbox({ ttsSpeed }).success, false, `ttsSpeed ${ttsSpeed} must be rejected`)
  }
})

test('ttsConfigSchema: accepts Chatterbox nCtx and kvCacheType', (t) => {
  const r = chatterbox({ nCtx: 1000, kvCacheType: 'q8_0' })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['nCtx'], 1000)
    t.is(data['kvCacheType'], 'q8_0')
  }

  t.is(chatterbox({ nCtx: -1 }).success, false, 'negative nCtx must be rejected')
  t.is(chatterbox({ kvCacheType: 'q4_0' }).success, false, 'unknown kvCacheType must be rejected')
})

test('ttsConfigSchema: rejects the Chatterbox LavaSR denoiser with native chunk streaming', (t) => {
  // The addon's guard is engine-agnostic; it was previously mirrored for
  // CosyVoice3 only, so this combination reached a raw addon throw.
  const r = chatterbox({
    lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf',
    streamChunkTokens: 25
  })
  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'lavasrDenoiserModelSrc')
  }

  t.is(
    chatterbox({ lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf' }).success,
    true,
    'batch synthesis still accepts the denoiser'
  )
})

// === Supertonic parity with @qvac/tts-ggml ===

function supertonic(extra: Record<string, unknown>) {
  return ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', ...extra })
}

test('ttsConfigSchema: accepts the Supertonic backend knobs the addon honours', (t) => {
  const r = supertonic({ threads: 4, nGpuLayers: 99, seed: 7 })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['threads'], 4)
    t.is(data['nGpuLayers'], 99)
    t.is(data['seed'], 7)
  }
})

test('ttsConfigSchema: accepts Supertonic pace', (t) => {
  for (const pace of TTS_PACES) {
    t.is(supertonic({ pace }).success, true, `pace ${pace} must be accepted`)
  }
})

test('ttsConfigSchema: rejects Supertonic pace together with ttsSpeed', (t) => {
  // SupertonicConfig.hpp: "Exact rate multiplier. Mutually exclusive with
  // `pace` (engine rejects)."
  const r = supertonic({ pace: 'fast', ttsSpeed: 1.2 })
  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'pace')
  }
})

test('ttsConfigSchema: rejects a negative Supertonic ttsSpeed', (t) => {
  t.is(supertonic({ ttsSpeed: -1 }).success, false)
})

// === Parler LavaSR ===

test('ttsConfigSchema: accepts the LavaSR sources for Parler', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf',
    lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf'
  })
  t.is(r.success, true, 'Parler is one of the four engines whose native config reads LavaSR')
})

test('ttsConfigSchema: pins Parler native streaming to 44.1 kHz only without the enhancer', (t) => {
  // ParlerModel.cpp waives the pin when enhancerGgufPath is set: the enhancer's
  // overlap-reprocess window resamples seam-free. Mirror of the CosyVoice3 rule.
  for (const schema of [ttsConfigSchema, ttsParlerLoadConfigSchema]) {
    const pinned = schema.safeParse({
      ttsEngine: 'parler',
      streamChunkTokens: 20,
      outputSampleRate: 48000
    })
    t.is(pinned.success, false, 'without the enhancer the pin applies')
    if (!pinned.success) {
      t.is(pinned.error.issues[0]?.path.join('.'), 'outputSampleRate')
    }

    for (const outputSampleRate of [48000, 16000]) {
      const waived = schema.safeParse({
        ttsEngine: 'parler',
        streamChunkTokens: 20,
        outputSampleRate,
        lavasrEnhancerModelSrc: 'registry://s3/lavasr/enhancer.gguf'
      })
      t.is(waived.success, true, `with the enhancer ${outputSampleRate} Hz is accepted`)
    }
  }
})

test('ttsConfigSchema: bounds the Chatterbox and Supertonic integer knobs to int32', (t) => {
  // The addon narrows every integer knob with `| 0`; a wider value would wrap
  // silently (nGpuLayers 2^32 -> 0, contradicting the derived useGPU).
  t.is(chatterbox({ nCtx: 2147483648 }).success, false)
  t.is(chatterbox({ nGpuLayers: 4294967296 }).success, false)
  t.is(chatterbox({ streamChunkTokens: 2147483648 }).success, false)
  t.is(supertonic({ nGpuLayers: 4294967296 }).success, false)
  t.is(supertonic({ seed: 2147483648 }).success, false)
  t.is(chatterbox({ nCtx: 2147483647, nGpuLayers: 99, seed: -2147483648 }).success, true)
})

test('ttsConfigSchema: bounds Supertonic ttsNumInferenceSteps like the native check', (t) => {
  // SupertonicModel::validateConfig rejects negatives with 'steps must be >= 0'
  // and the addon narrows with `| 0`, so a fraction would silently truncate.
  for (const ttsNumInferenceSteps of [-1, 2.7]) {
    const r = supertonic({ ttsNumInferenceSteps })
    t.is(r.success, false, `ttsNumInferenceSteps ${ttsNumInferenceSteps} must be rejected`)
    if (!r.success) t.is(r.error.issues[0]?.path.join('.'), 'ttsNumInferenceSteps')
  }
  for (const ttsNumInferenceSteps of [0, 4]) {
    t.is(supertonic({ ttsNumInferenceSteps }).success, true)
  }
})

test('ttsResponseSchema: carries stopReason on the terminal frame', (t) => {
  for (const stopReason of ['completed', 'cancelled']) {
    const r = ttsResponseSchema.safeParse({
      type: 'textToSpeech',
      buffer: [],
      done: true,
      stopReason
    })
    t.is(r.success, true, stopReason)
  }
  t.is(
    ttsResponseSchema.safeParse({ type: 'textToSpeech', buffer: [], done: true, stopReason: 'x' })
      .success,
    false
  )
})

test('ttsConfigSchema: rejects the Parler LavaSR denoiser with native chunk streaming', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    lavasrDenoiserModelSrc: 'registry://s3/lavasr/denoiser.gguf',
    streamChunkTokens: 25
  })
  t.is(r.success, false)
})

// === CosyVoice3 voice cloning ===

function cosyvoice3(extra: Record<string, unknown>) {
  return ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', ...extra })
}

test('ttsConfigSchema: accepts a complete CosyVoice3 zero-shot cloning config', (t) => {
  const r = cosyvoice3({
    referenceAudioSrc: 's3:///example/reference.wav',
    cosyvoice3S3tokModelSrc: 'registry://s3/cosyvoice3-s3tok-f16.gguf',
    cosyvoice3CampplusModelSrc: 'registry://s3/cosyvoice3-campplus-f32.gguf',
    promptText: 'the verbatim transcript of the recording'
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['promptText'], 'the verbatim transcript of the recording')
  }
})

test('ttsConfigSchema: accepts CosyVoice3 cross-lingual cloning (no promptText)', (t) => {
  // Omitting promptText is what selects cross-lingual mode, so it must not be
  // required alongside the reference recording.
  const r = cosyvoice3({
    referenceAudioSrc: 's3:///example/reference.wav',
    cosyvoice3S3tokModelSrc: 'registry://s3/cosyvoice3-s3tok-f16.gguf',
    cosyvoice3CampplusModelSrc: 'registry://s3/cosyvoice3-campplus-f32.gguf'
  })
  t.is(r.success, true)
})

test('ttsConfigSchema: rejects CosyVoice3 reference audio without the cloning GGUFs', (t) => {
  // The addon fails the native load rather than falling back to the baked
  // voice, so the incomplete set has to be caught here.
  const noS3tok = cosyvoice3({
    referenceAudioSrc: 's3:///example/reference.wav',
    cosyvoice3CampplusModelSrc: 'registry://s3/cosyvoice3-campplus-f32.gguf'
  })
  t.is(noS3tok.success, false)
  if (!noS3tok.success) {
    t.is(noS3tok.error.issues[0]?.path.join('.'), 'cosyvoice3S3tokModelSrc')
  }

  const noCampplus = cosyvoice3({
    referenceAudioSrc: 's3:///example/reference.wav',
    cosyvoice3S3tokModelSrc: 'registry://s3/cosyvoice3-s3tok-f16.gguf'
  })
  t.is(noCampplus.success, false)
  if (!noCampplus.success) {
    t.is(noCampplus.error.issues[0]?.path.join('.'), 'cosyvoice3CampplusModelSrc')
  }
})

test('ttsConfigSchema: rejects CosyVoice3 cloning GGUFs without a reference recording', (t) => {
  const r = cosyvoice3({ cosyvoice3S3tokModelSrc: 'registry://s3/cosyvoice3-s3tok-f16.gguf' })
  t.is(r.success, false)
  if (!r.success) {
    t.is(r.error.issues[0]?.path.join('.'), 'referenceAudioSrc')
  }
})

test('ttsConfigSchema: accepts CosyVoice3 promptText without a reference recording', (t) => {
  // Without referenceAudioSrc it still overrides the baked voice's transcript
  // metadata for the LM prompt.
  t.is(cosyvoice3({ promptText: 'baked voice transcript' }).success, true)
  t.is(cosyvoice3({ promptText: '   ' }).success, false, 'whitespace-only must be rejected')
})

// === ggml backend knobs ===

test('ttsConfigSchema: accepts and ignores backendsDir on every engine', (t) => {
  t.is(chatterbox({ backendsDir: '/opt/backends' }).success, true)
  t.is(supertonic({ backendsDir: '/opt/backends' }).success, true)
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'parler', backendsDir: '/o' }).success, true)
  t.is(cosyvoice3({ backendsDir: '/opt/backends' }).success, true)
  t.is(
    ttsConfigSchema.safeParse({
      ttsEngine: 'audio8',
      audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
      backendsDir: '/opt/backends'
    }).success,
    true
  )
})

test('ttsConfigSchema: exposes openclCacheDir only where the native config reads it', (t) => {
  t.is(chatterbox({ openclCacheDir: '/cache/opencl' }).success, true)
  t.is(supertonic({ openclCacheDir: '/cache/opencl' }).success, true)
  t.is(cosyvoice3({ openclCacheDir: '/cache/opencl' }).success, true)

  // JSAdapter's Parler and Audio8 builders never read openclCacheDir, so the
  // SDK must not pretend they do.
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'parler', openclCacheDir: '/cache/opencl' }).success,
    false
  )
  t.is(
    ttsConfigSchema.safeParse({
      ttsEngine: 'audio8',
      audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
      openclCacheDir: '/cache/opencl'
    }).success,
    false
  )
})

// === GPU intent ===

test('ttsConfigSchema: rejects a useGpu that contradicts nGpuLayers', (t) => {
  // Mirrors the addon's assertGpuIntentConsistent, which throws at construction.
  t.is(chatterbox({ useGpu: false, nGpuLayers: 99 }).success, false)
  t.is(chatterbox({ useGpu: true, nGpuLayers: 0 }).success, false)
  t.is(supertonic({ useGpu: false, nGpuLayers: 99 }).success, false)
  t.is(cosyvoice3({ useGpu: true, nGpuLayers: 0 }).success, false)
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'parler', useGpu: false, nGpuLayers: 1 }).success,
    false
  )
  t.is(
    ttsConfigSchema.safeParse({
      ttsEngine: 'audio8',
      audio8CodecDecoderModelSrc: 's3:///example/decoder.gguf',
      useGpu: false,
      nGpuLayers: 99
    }).success,
    false
  )
})

test('ttsConfigSchema: accepts agreeing or partial GPU intent', (t) => {
  t.is(chatterbox({ useGpu: true, nGpuLayers: 99 }).success, true)
  t.is(chatterbox({ useGpu: false, nGpuLayers: 0 }).success, true)
  t.is(chatterbox({ nGpuLayers: 99 }).success, true, 'nGpuLayers alone states the intent')
  t.is(chatterbox({ useGpu: true }).success, true, 'useGpu alone states the intent')
})

// === Response surface ===

test('ttsResponseSchema: carries sampleRate and isLast', (t) => {
  const r = ttsResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [1, 2, 3],
    sampleRate: 48000,
    chunkIndex: 0,
    sentenceChunk: 'Hello.',
    isLast: true
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.sampleRate, 48000)
    t.is(r.data.isLast, true)
  }

  t.is(
    ttsResponseSchema.safeParse({ type: 'textToSpeech', buffer: [], sampleRate: 0 }).success,
    false,
    'a zero sample rate is not a rate'
  )
})

test('textToSpeechStreamResponseSchema: carries sampleRate and isLast', (t) => {
  const r = textToSpeechStreamResponseSchema.safeParse({
    type: 'textToSpeechStream',
    buffer: [1],
    sampleRate: 24000,
    isLast: false
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.sampleRate, 24000)
    t.is(r.data.isLast, false)
  }
})

test('ttsStatsSchema: carries the addon RuntimeStats surface', (t) => {
  const r = ttsResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [],
    done: true,
    stats: {
      audioDuration: 1200,
      totalTime: 400,
      realTimeFactor: 0.33,
      tokensPerSecond: 75,
      totalSamples: 28800,
      generatedFrames: 26,
      backendDevice: 1,
      backendId: 1,
      gpuUnsupported: 0,
      enhancerBackendDevice: 0,
      enhancerBackendId: 0,
      denoiserBackendDevice: 0,
      denoiserBackendId: 0
    }
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.stats?.realTimeFactor, 0.33)
    t.is(r.data.stats?.backendId, 1)
    t.is(r.data.stats?.generatedFrames, 26)
    t.is(r.data.stats?.denoiserBackendDevice, 0)
    t.is(r.data.stats?.denoiserBackendId, 0)
  }
})

test('ttsStatsSchema: keeps the Audio8 Core ML codec flags', (t) => {
  // The stats object strips unknown keys, so a flag missing here never reaches a caller.
  const r = ttsResponseSchema.safeParse({
    type: 'textToSpeech',
    buffer: [],
    done: true,
    stats: { codecSidecarLoaded: 1, codecOnCoreml: 0 }
  })
  t.is(r.success, true)
  if (r.success) {
    t.is(r.data.stats?.codecSidecarLoaded, 1)
    t.is(r.data.stats?.codecOnCoreml, 0)
  }
})

test('TTS_ENGINES matches the ttsEngine discriminator of every config arm', (t) => {
  // The exported constant is the machine-readable engine list; it must not
  // drift from the discriminated union it describes — derive the arms from the
  // union itself so adding an engine to one side without the other fails here.
  const armEngines = ttsRuntimeConfigSchema.options.map(
    (arm) => (arm.shape as { ttsEngine: { value: string } }).ttsEngine.value
  )
  t.alike(armEngines, [...TTS_ENGINES], 'one arm per exported engine, in addon order')
  for (const engine of TTS_ENGINES) {
    const r = ttsConfigSchema.safeParse({ ttsEngine: engine })
    // Some arms need required companions; what matters is that the
    // discriminator itself is recognised, i.e. no "invalid union" issue.
    const unrecognised =
      !r.success && r.error.issues.some((issue) => issue.path.join('.') === 'ttsEngine')
    t.is(unrecognised, false, `${engine} must be a recognised ttsEngine`)
  }
})

test('TTS_SENTENCE_DELIMITER_PRESETS drives the stream request schema', (t) => {
  for (const preset of TTS_SENTENCE_DELIMITER_PRESETS) {
    const r = textToSpeechStreamRequestSchema.safeParse({
      type: 'textToSpeechStream',
      modelId: 'm',
      sentenceDelimiterPreset: preset
    })
    t.is(r.success, true, `${preset} must be accepted`)
  }
  const bad = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'm',
    sentenceDelimiterPreset: 'cyrillic'
  })
  t.is(bad.success, false)
})

test('ttsConfigSchema: accepts the Chatterbox sampling, prosody and length controls', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf',
    temperature: 0.8,
    topK: 1000,
    topP: 0.95,
    repeatPenalty: 1.2,
    exaggeration: -0.2,
    cfgWeight: 0.5,
    minP: 0.05,
    nPredict: 1500,
    maxSentenceChars: 180,
    crossfadeMs: 30,
    batchCfmSteps: 4,
    streamLeftContextTokens: 32,
    voiceDir: '/voices/me'
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['temperature'], 0.8)
    t.is(data['topK'], 1000)
    t.is(data['topP'], 0.95)
    t.is(data['repeatPenalty'], 1.2)
    t.is(data['exaggeration'], -0.2)
    t.is(data['cfgWeight'], 0.5)
    t.is(data['minP'], 0.05)
    t.is(data['nPredict'], 1500)
    t.is(data['maxSentenceChars'], 180)
    t.is(data['crossfadeMs'], 30)
    t.is(data['batchCfmSteps'], 4)
    t.is(data['streamLeftContextTokens'], 32)
    t.is(data['voiceDir'], '/voices/me')
  }
})

test('ttsConfigSchema: bounds the Chatterbox sampling and length controls', (t) => {
  const base = {
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: 's3:///example/s3gen.gguf'
  }
  for (const bad of [
    { temperature: -0.1 },
    { topK: -1 },
    { topP: 0 },
    { topP: 1.5 },
    { repeatPenalty: 0 },
    { cfgWeight: -1 },
    { minP: -0.1 },
    { minP: 1.5 },
    { nPredict: 0 },
    { maxSentenceChars: -1 },
    { crossfadeMs: 1.5 },
    { batchCfmSteps: -1 },
    { streamLeftContextTokens: 2147483648 },
    { voiceDir: '' }
  ]) {
    t.is(ttsConfigSchema.safeParse({ ...base, ...bad }).success, false, JSON.stringify(bad))
  }
  // Exaggeration is signed: below zero means flatter prosody.
  t.is(ttsConfigSchema.safeParse({ ...base, exaggeration: -1 }).success, true)
})

test('ttsConfigSchema: rejects the Chatterbox-only controls on other engines', (t) => {
  for (const bad of [
    { ttsEngine: 'supertonic', language: 'en', repeatPenalty: 1.1 },
    { ttsEngine: 'supertonic', language: 'en', voiceDir: '/voices/me' },
    { ttsEngine: 'cosyvoice3', nPredict: 500 },
    { ttsEngine: 'audio8', audio8CodecDecoderModelSrc: 's3:///a/dec.gguf', exaggeration: 0.5 }
  ]) {
    t.is(ttsConfigSchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
})

test('ttsConfigSchema: accepts the Supertonic streaming, voice and deployment controls', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'en',
    voice: 'F1',
    voiceJsonSrc: 's3:///voices/cloned.json',
    noiseNpySrc: { src: 's3:///voices/noise.npy', name: 'TTS_SUPERTONIC_NOISE' },
    prewarmText: 'A sentence of representative length for the warm-up.',
    vulkanDevice: -1,
    streamChunkTokens: 50,
    streamFirstChunkTokens: 20,
    streamChunkTolerancePct: 20,
    streamMinChunkTokens: 30
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['voiceJsonSrc'], 's3:///voices/cloned.json')
    t.alike(data['noiseNpySrc'], { src: 's3:///voices/noise.npy', name: 'TTS_SUPERTONIC_NOISE' })
    t.is(data['prewarmText'], 'A sentence of representative length for the warm-up.')
    t.is(data['vulkanDevice'], -1)
    t.is(data['streamChunkTokens'], 50)
    t.is(data['streamFirstChunkTokens'], 20)
    t.is(data['streamChunkTolerancePct'], 20)
    t.is(data['streamMinChunkTokens'], 30)
  }
  // Whitespace-only pre-warm text would reach the engine as a non-empty prompt.
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', prewarmText: '   ' })
      .success,
    false
  )
})

test('ttsConfigSchema: rejects Supertonic native streaming with either LavaSR stage', (t) => {
  const base = { ttsEngine: 'supertonic', language: 'en', streamChunkTokens: 50 }
  for (const field of ['lavasrEnhancerModelSrc', 'lavasrDenoiserModelSrc'] as const) {
    const r = ttsConfigSchema.safeParse({ ...base, [field]: 's3:///lavasr/stage.gguf' })
    t.is(r.success, false, field)
    if (!r.success) {
      t.is(r.error.issues[0]?.path.join('.'), field)
      t.ok(r.error.issues[0]?.message.includes('Supertonic native chunk streaming'))
    }
  }
  // Both stages at once name both fields.
  const both = ttsConfigSchema.safeParse({
    ...base,
    lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
    lavasrDenoiserModelSrc: 's3:///lavasr/denoiser.gguf'
  })
  t.is(both.success, false)
  if (!both.success) t.is(both.error.issues.length, 2)
  // 0 means batch; a first-chunk size alone enables nothing, so the stages stay reachable.
  t.is(
    ttsConfigSchema.safeParse({
      ttsEngine: 'supertonic',
      language: 'en',
      streamChunkTokens: 0,
      streamFirstChunkTokens: 20,
      lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
      lavasrDenoiserModelSrc: 's3:///lavasr/denoiser.gguf'
    }).success,
    true
  )
})

test('ttsConfigSchema: keeps the Supertonic rate-control rule on the load schema', (t) => {
  // The load schema is built from the runtime shape, so it has to re-run the
  // runtime refinement rather than inherit it.
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'supertonic',
    language: 'en',
    ttsSpeed: 1.2,
    pace: 'fast',
    lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf'
  })
  t.is(r.success, false)
  if (!r.success) t.is(r.error.issues[0]?.path.join('.'), 'pace')
})

test('ttsConfigSchema: bounds vulkanDevice to -1 and above on the engines that read it', (t) => {
  for (const device of [-1, 0, 3]) {
    t.is(
      ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', vulkanDevice: device })
        .success,
      true
    )
    t.is(ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', vulkanDevice: device }).success, true)
  }
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', vulkanDevice: -2 })
      .success,
    false
  )
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', vulkanDevice: 1.5 }).success, false)
  // Audio8 always auto-picks and Chatterbox has no Vulkan adapter control.
  t.is(
    ttsConfigSchema.safeParse({
      ttsEngine: 'chatterbox',
      language: 'en',
      s3genModelSrc: 's3:///example/s3gen.gguf',
      vulkanDevice: 0
    }).success,
    false
  )
})

test('ttsConfigSchema: accepts CosyVoice3 flowCutPrompt', (t) => {
  const r = ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', flowCutPrompt: true })
  t.is(r.success, true)
  if (r.success) t.is((r.data as Record<string, unknown>)['flowCutPrompt'], true)
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', flowCutPrompt: 'yes' }).success, false)
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'supertonic', language: 'en', flowCutPrompt: true })
      .success,
    false
  )
})

test('ttsRequestSchema: accepts a per-request CosyVoice3 instruct and the Audio8 reference pair', (t) => {
  const structured = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'cosyvoice3',
    text: 'Hello.',
    instruct: { dialect: 'cantonese' }
  })
  t.is(structured.success, true)
  if (structured.success) t.alike(structured.data.instruct, { dialect: 'cantonese' })

  const raw = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'cosyvoice3',
    text: 'Hello.',
    instruct: '  请用四川话表达。 '
  })
  t.is(raw.success, true)
  if (raw.success) t.is(raw.data.instruct, '请用四川话表达。', 'raw instruction is trimmed')

  const reference = ttsRequestSchema.safeParse({
    type: 'textToSpeech',
    modelId: 'audio8',
    text: 'Hello.',
    referenceAudioSrc: '/voices/someone-else.wav',
    referenceText: ' What that recording says. '
  })
  t.is(reference.success, true)
  if (reference.success) {
    t.is(reference.data.referenceAudioSrc, '/voices/someone-else.wav')
    t.is(reference.data.referenceText, 'What that recording says.')
  }
})

// === Qwen3-TTS ===

const QWEN3_TTS_PROJECTOR = 's3:///example/mmproj-qwen3-tts-12hz-1.7b-base-q8_0.gguf'

test('ttsConfigSchema: accepts the full Qwen3-TTS load surface', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR,
    referenceAudioSrc: 's3:///example/voice.wav',
    referenceText: ' Exactly what the recording says. ',
    instruct: 'Speak warmly.',
    language: 'english',
    temperature: 0,
    topK: 50,
    topP: 1,
    repeatPenalty: 1.05,
    maxFrames: 0,
    maxReferenceSeconds: 30,
    nCtx: 2048,
    interleaveText: true,
    useGpu: true,
    threads: 4,
    nGpuLayers: 99,
    seed: 0,
    backend: 'metal'
  })
  t.is(r.success, true)
  if (r.success && r.data.ttsEngine === 'qwen3-tts') {
    t.is(r.data.referenceText, 'Exactly what the recording says.', 'transcript is trimmed')
  }
})

test('ttsConfigSchema: Qwen3-TTS needs its projector and takes a preset voice', (t) => {
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'qwen3-tts' }).success, false)
  const preset = ttsConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR,
    voice: 'Vivian'
  })
  t.is(preset.success, true)
  const recordingOnly = ttsConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR,
    referenceAudioSrc: 's3:///example/voice.wav'
  })
  t.is(recordingOnly.success, true, 'a recording without its transcript clones by embedding')
})

test('ttsConfigSchema: enforces the Qwen3-TTS speaker rules', (t) => {
  const both = ttsConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR,
    voice: 'Vivian',
    referenceAudioSrc: 's3:///example/voice.wav'
  })
  t.is(both.success, false)
  if (!both.success) t.is(both.error.issues[0]?.path.join('.'), 'voice')

  const transcriptOnly = ttsConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR,
    referenceText: 'A transcript without a recording.'
  })
  t.is(transcriptOnly.success, false)
  if (!transcriptOnly.success) {
    t.is(transcriptOnly.error.issues[0]?.path.join('.'), 'referenceAudioSrc')
  }
})

test('ttsConfigSchema: Qwen3-TTS refuses what the engine does not have', (t) => {
  const base = { ttsEngine: 'qwen3-tts', qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR }
  const refused: Array<Record<string, unknown>> = [
    { outputSampleRate: 44100 },
    { lavasrEnhancerModelSrc: 's3:///example/enhancer.gguf' },
    { lavasrDenoiserModelSrc: 's3:///example/denoiser.gguf' },
    { streamChunkTokens: 25 },
    { streamFirstChunkTokens: 10 },
    { greedy: true },
    { emotion: 'happy' },
    { instruct: { dialect: 'cantonese' } },
    { instruct: '   ' },
    { voice: '' },
    { language: 'klingon' },
    { language: 'EN' },
    { backend: 'webgpu' }
  ]
  for (const fields of refused) {
    t.is(ttsConfigSchema.safeParse({ ...base, ...fields }).success, false, JSON.stringify(fields))
  }
})

test('ttsConfigSchema: Qwen3-TTS sampling ranges mirror the addon', (t) => {
  const base = { ttsEngine: 'qwen3-tts', qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR }
  const rejected: Array<Record<string, unknown>> = [
    { temperature: -0.1 },
    { topK: 0 },
    { topK: 2.5 },
    { topP: 0 },
    { topP: 1.01 },
    { repeatPenalty: 0.99 },
    { maxFrames: -1 },
    { maxFrames: 2 ** 31 },
    { maxReferenceSeconds: 0 },
    { nCtx: 0 },
    { nCtx: 2 ** 31 },
    { threads: 0 },
    { seed: -1 },
    { seed: 2 ** 31 },
    { nGpuLayers: 2 ** 31 },
    { interleaveText: 'yes' }
  ]
  for (const fields of rejected) {
    t.is(ttsConfigSchema.safeParse({ ...base, ...fields }).success, false, JSON.stringify(fields))
  }
  const edges: Array<Record<string, unknown>> = [
    { temperature: 0 },
    { topP: 1 },
    { repeatPenalty: 1 },
    { maxFrames: 2 ** 31 - 1 },
    { seed: 2 ** 31 - 1 },
    { nGpuLayers: 0 }
  ]
  for (const fields of edges) {
    t.is(ttsConfigSchema.safeParse({ ...base, ...fields }).success, true, JSON.stringify(fields))
  }
})

test('ttsConfigSchema: Qwen3-TTS useGpu and nGpuLayers must agree', (t) => {
  const base = { ttsEngine: 'qwen3-tts', qwen3TtsCodecModelSrc: QWEN3_TTS_PROJECTOR }
  const conflict = ttsConfigSchema.safeParse({ ...base, useGpu: true, nGpuLayers: 0 })
  t.is(conflict.success, false)
  if (!conflict.success) t.is(conflict.error.issues[0]?.path.join('.'), 'nGpuLayers')
  t.is(ttsConfigSchema.safeParse({ ...base, useGpu: false, nGpuLayers: 99 }).success, false)
  t.is(ttsConfigSchema.safeParse({ ...base, backend: 'cpu' }).success, true)
  t.is(ttsConfigSchema.safeParse({ ...base, backend: 'MTL0', useGpu: true }).success, true)
})

test('ttsRuntimeConfigSchema: carries the Qwen3-TTS runtime arm', (t) => {
  const r = ttsRuntimeConfigSchema.safeParse({
    ttsEngine: 'qwen3-tts',
    language: 'zh',
    voice: 'Vivian',
    seed: 7
  })
  t.is(r.success, true)
  t.is(
    ttsQwen3TtsRuntimeConfigSchema.safeParse({ ttsEngine: 'qwen3-tts', backend: 'webgpu' }).success,
    false
  )
})

test('TTS_QWEN3_TTS_LANGUAGES: auto plus a code and a name per language', (t) => {
  t.is(TTS_QWEN3_TTS_LANGUAGES[0], 'auto')
  t.is(TTS_QWEN3_TTS_LANGUAGES.length, 21)
  t.ok(TTS_ENGINES.includes('qwen3-tts'))
})

test('ttsRequestSchema: enforces the per-request voice rules', (t) => {
  const base = { type: 'textToSpeech', modelId: 'm', text: 'Hello.' }
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ referenceAudioSrc: '/voices/x.wav', referenceText: '   ' }, 'referenceText'],
    [{ instruct: { dialect: 'cantonese' }, emotion: 'happy' }, 'emotion'],
    [{ instruct: 'loud please', pace: 'fast' }, 'pace'],
    [{ instruct: '' }, 'instruct'],
    [{ instruct: {} }, 'instruct'],
    [{ instruct: { dialekt: 'cantonese' } }, 'instruct']
  ]
  for (const [fields, path] of cases) {
    const r = ttsRequestSchema.safeParse({ ...base, ...fields })
    t.is(r.success, false, JSON.stringify(fields))
    if (!r.success) {
      t.ok(
        r.error.issues.some((issue) => issue.path[0] === path),
        `${path} named`
      )
    }
  }
  // `moderate` disengages the pace channel, so it never conflicts.
  t.is(
    ttsRequestSchema.safeParse({ ...base, instruct: { style: 'robot' }, pace: 'moderate' }).success,
    true
  )
  // A transcript alone is allowed: it corrects the loaded recording's transcript.
  t.is(ttsRequestSchema.safeParse({ ...base, referenceText: 'corrected' }).success, true)
  // A recording alone passes the schema: Qwen3-TTS clones from it without a
  // transcript, and the op refuses it on Audio8 once the engine is known.
  t.is(ttsRequestSchema.safeParse({ ...base, referenceAudioSrc: '/voices/x.wav' }).success, true)
})

test('textToSpeechStreamRequestSchema: carries the per-request voice fields and rules', (t) => {
  const ok = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'm',
    instruct: { volume: 'soft' },
    referenceAudioSrc: { src: 's3:///voices/x.wav', name: 'VOICE' },
    referenceText: 'What it says.'
  })
  t.is(ok.success, true)
  if (ok.success) {
    t.alike(ok.data.instruct, { volume: 'soft' })
    t.alike(ok.data.referenceAudioSrc, { src: 's3:///voices/x.wav', name: 'VOICE' })
    t.is(ok.data.referenceText, 'What it says.')
  }
  // The transcript requirement is Audio8's, checked by the op (see
  // tts-voice-options); Qwen3-TTS takes a recording alone.
  const recordingOnly = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'm',
    referenceAudioSrc: '/voices/x.wav'
  })
  t.is(recordingOnly.success, true)
  const blankTranscript = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'm',
    referenceAudioSrc: '/voices/x.wav',
    referenceText: '   '
  })
  t.is(blankTranscript.success, false)
  if (!blankTranscript.success) {
    t.is(blankTranscript.error.issues[0]?.path.join('.'), 'referenceText')
  }
  const twoControls = textToSpeechStreamRequestSchema.safeParse({
    type: 'textToSpeechStream',
    modelId: 'm',
    instruct: 'softly',
    emotion: 'sad'
  })
  t.is(twoControls.success, false)
  if (!twoControls.success) t.is(twoControls.error.issues[0]?.path.join('.'), 'emotion')
})

test('ttsStatsSchema: carries the engines’ stage timings and counters', (t) => {
  const stats = {
    firstAudioMs: 180,
    t3Ms: 410,
    s3genMs: 220,
    t3Tokens: 125,
    stageTotalMs: 900,
    lmPrefillMs: 30,
    lmDecodeMs: 400,
    flowFrontendMs: 5,
    ditEulerMs: 300,
    hiftF0Ms: 10,
    hiftSourceMs: 20,
    hiftStftMs: 15,
    hiftDecodeMs: 120,
    decodeSteps: 100,
    speechTokens: 98,
    flowFrames: 240,
    melFrames: 200,
    textIds: 12,
    promptSpeechTokens: 140,
    voiceEncodeMs: 0,
    promptMs: 2,
    prefillMs: 40,
    sampleMs: 350,
    fastDecodeMs: 200,
    slowDecodeMs: 150,
    codecLatentMs: 60,
    codecSynthMs: 90,
    resampleMs: 4
  }
  for (const [type, schema] of [
    ['textToSpeech', ttsResponseSchema],
    ['textToSpeechStream', textToSpeechStreamResponseSchema]
  ] as const) {
    const r = schema.safeParse({ type, buffer: [], done: true, stats })
    t.is(r.success, true, type)
    if (r.success) t.alike(r.data.stats, stats)
  }
})

// === @qvac/tts-ggml 0.15 surface: backend selector, Fabric controls, Core ML ===

// Minimal valid load config per engine, for the shared `backend` field.
const ENGINE_BASES: Record<string, Record<string, unknown>> = {
  chatterbox: { ttsEngine: 'chatterbox', language: 'en', s3genModelSrc: 's3:///a/s3gen.gguf' },
  supertonic: { ttsEngine: 'supertonic', language: 'en' },
  parler: { ttsEngine: 'parler' },
  cosyvoice3: { ttsEngine: 'cosyvoice3' },
  audio8: { ttsEngine: 'audio8', audio8CodecDecoderModelSrc: 's3:///a/dec.gguf' },
  moss: { ttsEngine: 'moss', mossCodecDecoderModelSrc: 's3:///a/dec.gguf' },
  'moss-sfx': { ttsEngine: 'moss-sfx' },
  'moss-speech': { ttsEngine: 'moss-speech', mossSpeechCodecModelSrc: 's3:///a/codec.gguf' }
}

test('ttsConfigSchema: accepts the explicit backend selector on every engine', (t) => {
  for (const [engine, base] of Object.entries(ENGINE_BASES)) {
    for (const backend of ['auto', 'cpu', 'MTL0', 'CUDA0', 'Vulkan0']) {
      const r = ttsConfigSchema.safeParse({ ...base, backend })
      t.is(r.success, true, `${engine} backend ${backend}`)
      if (r.success) t.is((r.data as Record<string, unknown>)['backend'], backend)
    }
    // A blank selector would reach the addon as an unknown backend name.
    t.is(ttsConfigSchema.safeParse({ ...base, backend: '  ' }).success, false, `${engine} blank`)
  }
})

test('ttsConfigSchema: accepts WebGPU only on the engines the native library supports it for', (t) => {
  // Mirrors the addon's validateBackendOption / WEBGPU_ENGINES.
  for (const engine of ['supertonic', 'parler', 'cosyvoice3', 'audio8']) {
    t.is(
      ttsConfigSchema.safeParse({ ...ENGINE_BASES[engine], backend: 'webgpu' }).success,
      true,
      engine
    )
  }
  for (const engine of ['chatterbox', 'moss', 'moss-sfx', 'moss-speech']) {
    for (const backend of ['webgpu', 'WebGPU0']) {
      const r = ttsConfigSchema.safeParse({ ...ENGINE_BASES[engine], backend })
      t.is(r.success, false, `${engine} ${backend}`)
      if (!r.success) {
        t.is(r.error.issues[0]?.path.join('.'), 'backend')
        t.ok(r.error.issues[0]?.message.includes(engine))
      }
    }
  }
})

test('ttsConfigSchema: accepts the Supertonic precision, environment and in-memory voice controls', (t) => {
  const r = supertonic({
    precision: 'q8_0',
    f16Attn: 1,
    f16Weights: -1,
    kvAttnType: 0,
    f16WeightsDenyList: ['vocoder.*', 'dp.*'],
    vulkanEnvOverrides: { GGML_VK_PIPELINE_CACHE_DIR: '/cache/vk' },
    voiceStyleTtl: [0.1, 0.2, 0.3],
    voiceStyleDp: [0.4, 0.5]
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['precision'], 'q8_0')
    t.is(data['f16Attn'], 1)
    t.is(data['f16Weights'], -1)
    t.is(data['kvAttnType'], 0)
    t.alike(data['f16WeightsDenyList'], ['vocoder.*', 'dp.*'])
    t.alike(data['vulkanEnvOverrides'], { GGML_VK_PIPELINE_CACHE_DIR: '/cache/vk' })
    t.alike(data['voiceStyleTtl'], [0.1, 0.2, 0.3])
    t.alike(data['voiceStyleDp'], [0.4, 0.5])
  }
  for (const precision of TTS_SUPERTONIC_PRECISIONS) {
    t.is(supertonic({ precision }).success, true, precision)
  }
  t.alike([...TTS_SUPERTONIC_PRECISIONS], ['auto', 'f32', 'f16', 'q8_0'])
})

test('ttsConfigSchema: bounds the Supertonic Fabric controls like the addon', (t) => {
  t.is(supertonic({ precision: 'q4_0' }).success, false, 'not a precision the engine loads at')
  t.is(supertonic({ f16Attn: 1.5 }).success, false, 'int32')
  t.is(supertonic({ kvAttnType: 2147483648 }).success, false, 'int32')
  t.is(supertonic({ f16WeightsDenyList: ['', 'x'] }).success, false, 'empty pattern')
  t.is(supertonic({ vulkanEnvOverrides: { A: 1 } }).success, false, 'string values only')
  t.is(supertonic({ vulkanEnvOverrides: ['A=1'] }).success, false, 'an object, not a list')
  t.is(supertonic({ voiceStyleTtl: [] }).success, false, 'an empty tensor is not a voice')
})

test('ttsConfigSchema: requires the Supertonic voice tensors as a pair', (t) => {
  for (const [half, other] of [
    ['voiceStyleTtl', 'voiceStyleDp'],
    ['voiceStyleDp', 'voiceStyleTtl']
  ] as const) {
    for (const schema of [ttsConfigSchema, ttsSupertonicRuntimeConfigSchema]) {
      const r = schema.safeParse({ ttsEngine: 'supertonic', language: 'en', [half]: [0.1] })
      t.is(r.success, false, `${half} alone`)
      if (!r.success) t.is(r.error.issues[0]?.path.join('.'), other)
    }
  }
})

test('ttsConfigSchema: rejects the Supertonic Fabric controls on other engines', (t) => {
  for (const bad of [
    { ...ENGINE_BASES['chatterbox'], precision: 'f16' },
    { ...ENGINE_BASES['parler'], f16Weights: 1 },
    { ...ENGINE_BASES['cosyvoice3'], vulkanEnvOverrides: { A: 'b' } },
    { ...ENGINE_BASES['audio8'], voiceStyleTtl: [0.1], voiceStyleDp: [0.2] }
  ]) {
    t.is(ttsConfigSchema.safeParse(bad).success, false, JSON.stringify(bad))
  }
})

test('ttsConfigSchema: accepts the Parler Core ML sidecar controls', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'parler',
    coremlDecoder: true,
    coremlComputeUnits: 'cpu_and_ane',
    coremlStrict: false
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['coremlDecoder'], true)
    t.is(data['coremlComputeUnits'], 'cpu_and_ane')
    t.is(data['coremlStrict'], false)
  }
  for (const coremlComputeUnits of TTS_PARLER_COREML_COMPUTE_UNITS) {
    t.is(
      ttsConfigSchema.safeParse({ ttsEngine: 'parler', coremlComputeUnits }).success,
      true,
      coremlComputeUnits
    )
  }
  t.alike([...TTS_PARLER_COREML_COMPUTE_UNITS], ['all', 'cpu_and_ane', 'cpu_and_gpu', 'cpu_only'])
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'parler', coremlComputeUnits: 'ane' }).success, false)
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'parler', coremlDecoder: 'yes' }).success, false)
  // Parler-only: the addon rejects them by name on every other engine.
  t.is(supertonic({ coremlDecoder: true }).success, false)
  t.is(ttsConfigSchema.safeParse({ ...ENGINE_BASES['audio8'], coremlStrict: true }).success, false)
})

test('ttsConfigSchema: accepts CosyVoice3 greedy decoding and a forced speech-token trajectory', (t) => {
  const r = ttsConfigSchema.safeParse({
    ttsEngine: 'cosyvoice3',
    greedy: true,
    forceSpeechTokens: [12, 480, 3, 0]
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['greedy'], true)
    t.alike(data['forceSpeechTokens'], [12, 480, 3, 0])
  }
  // An empty trajectory restores generation, so it is a valid value.
  t.is(ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', forceSpeechTokens: [] }).success, true)
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', forceSpeechTokens: [1.5] }).success,
    false,
    'token ids are integers'
  )
  t.is(
    ttsConfigSchema.safeParse({ ttsEngine: 'cosyvoice3', forceSpeechTokens: [2147483648] }).success,
    false,
    'int32'
  )
  t.is(supertonic({ forceSpeechTokens: [1] }).success, false, 'CosyVoice3-only')
  t.is(supertonic({ greedy: true }).success, false, 'Audio8 / CosyVoice3 only')
})

test('ttsConfigSchema: accepts the MOSS text and audio sampling controls and budgets', (t) => {
  const r = moss({
    nCtx: 8192,
    maxNewTokens: 4096,
    textTemperature: 0.7,
    textTopP: 0.9,
    textTopK: 40,
    audioTemperature: 0.8,
    audioTopP: 0.95,
    audioTopK: 50,
    audioRepetitionPenalty: 1.1
  })
  t.is(r.success, true)
  if (r.success) {
    const data = r.data as Record<string, unknown>
    t.is(data['nCtx'], 8192)
    t.is(data['maxNewTokens'], 4096)
    t.is(data['textTemperature'], 0.7)
    t.is(data['textTopP'], 0.9)
    t.is(data['textTopK'], 40)
    t.is(data['audioTemperature'], 0.8)
    t.is(data['audioTopP'], 0.95)
    t.is(data['audioTopK'], 50)
    t.is(data['audioRepetitionPenalty'], 1.1)
  }
  // The addon requires positive 32-bit counts and finite samplers.
  t.is(moss({ nCtx: 0 }).success, false)
  t.is(moss({ maxNewTokens: 0 }).success, false)
  t.is(moss({ maxNewTokens: 2147483648 }).success, false)
  t.is(moss({ textTopK: -1 }).success, false)
  t.is(moss({ textTopK: 1.5 }).success, false)
  t.is(moss({ audioTopP: 0 }).success, false)
  t.is(moss({ audioTopP: 1.5 }).success, false)
  t.is(moss({ textTemperature: -0.1 }).success, false)
  t.is(moss({ audioRepetitionPenalty: 0 }).success, false)
  // MOSS-only: the addon rejects them by name elsewhere.
  t.is(supertonic({ textTemperature: 0.7 }).success, false)
  t.is(ttsConfigSchema.safeParse({ ...ENGINE_BASES['moss-sfx'], audioTopK: 5 }).success, false)
  t.is(ttsConfigSchema.safeParse({ ...ENGINE_BASES['audio8'], maxNewTokens: 10 }).success, false)
})

test('ttsConfigSchema: bounds MOSS durationTokens by the configured generation budget', (t) => {
  // maxNewTokens less the 33 delay/EOS rows, 2048 - 33 = 2015 by default.
  t.is(moss({ maxNewTokens: 1024, durationTokens: 991 }).success, true)
  const over = moss({ maxNewTokens: 1024, durationTokens: 992 })
  t.is(over.success, false)
  if (!over.success) {
    t.is(over.error.issues[0]?.path.join('.'), 'durationTokens')
    t.ok(over.error.issues[0]?.message.includes('991'))
  }
  t.is(moss({ maxNewTokens: 4096, durationTokens: 4063 }).success, true, 'a larger budget')
  t.is(moss({ maxNewTokens: 4096, durationTokens: 4064 }).success, false)
  t.is(moss({ maxNewTokens: 1024, durationTokens: 0 }).success, true, '0 keeps the length free')
  // A budget too small for any audio leaves only 0.
  t.is(moss({ maxNewTokens: 10, durationTokens: 1 }).success, false)
})

test('ttsConfigSchema: accepts the LavaSR Core ML models on the engines that run LavaSR', (t) => {
  const coreml = {
    lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
    lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
    lavasrEnhancerCoremlComputeUnits: 'CPU_AND_NE',
    lavasrDenoiserModelSrc: 's3:///lavasr/denoiser.gguf',
    lavasrDenoiserCoremlModelPath: '/models/denoiser.mlmodelc',
    lavasrDenoiserCoremlComputeUnits: 'ALL'
  }
  for (const engine of ['chatterbox', 'supertonic', 'parler', 'cosyvoice3']) {
    const r = ttsConfigSchema.safeParse({ ...ENGINE_BASES[engine], ...coreml })
    t.is(r.success, true, engine)
    if (r.success) {
      const data = r.data as Record<string, unknown>
      t.is(data['lavasrEnhancerCoremlModelPath'], '/models/enhancer.mlmodelc')
      t.is(data['lavasrEnhancerCoremlComputeUnits'], 'CPU_AND_NE')
      t.is(data['lavasrDenoiserCoremlModelPath'], '/models/denoiser.mlmodelc')
      t.is(data['lavasrDenoiserCoremlComputeUnits'], 'ALL')
    }
  }
  for (const units of TTS_LAVASR_COREML_COMPUTE_UNITS) {
    t.is(
      ttsConfigSchema.safeParse({
        ttsEngine: 'parler',
        lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
        lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
        lavasrEnhancerCoremlComputeUnits: units
      }).success,
      true,
      units
    )
  }
  t.alike([...TTS_LAVASR_COREML_COMPUTE_UNITS], ['CPU_ONLY', 'CPU_AND_GPU', 'CPU_AND_NE', 'ALL'])
  // Audio8 and MOSS take no LavaSR stage, so no Core ML model for one either.
  for (const engine of ['audio8', 'moss']) {
    t.is(ttsConfigSchema.safeParse({ ...ENGINE_BASES[engine], ...coreml }).success, false, engine)
  }
})

test('ttsConfigSchema: enforces the LavaSR Core ML pairing rules', (t) => {
  // Mirrors the addon's validateLavaSRCoreML: path and policy together, and a
  // stage to attach to.
  const base = ENGINE_BASES['cosyvoice3']
  const noUnits = ttsConfigSchema.safeParse({
    ...base,
    lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
    lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc'
  })
  t.is(noUnits.success, false)
  if (!noUnits.success) {
    t.is(noUnits.error.issues[0]?.path.join('.'), 'lavasrEnhancerCoremlComputeUnits')
  }
  const noPath = ttsConfigSchema.safeParse({
    ...base,
    lavasrDenoiserModelSrc: 's3:///lavasr/denoiser.gguf',
    lavasrDenoiserCoremlComputeUnits: 'CPU_ONLY'
  })
  t.is(noPath.success, false)
  if (!noPath.success) {
    t.is(noPath.error.issues[0]?.path.join('.'), 'lavasrDenoiserCoremlModelPath')
  }
  const noGguf = ttsConfigSchema.safeParse({
    ...base,
    lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
    lavasrEnhancerCoremlComputeUnits: 'ALL'
  })
  t.is(noGguf.success, false)
  if (!noGguf.success) {
    t.is(noGguf.error.issues[0]?.path.join('.'), 'lavasrEnhancerModelSrc')
  }
  t.is(
    ttsConfigSchema.safeParse({
      ...base,
      lavasrEnhancerModelSrc: 's3:///lavasr/enhancer.gguf',
      lavasrEnhancerCoremlModelPath: '/models/enhancer.mlmodelc',
      lavasrEnhancerCoremlComputeUnits: 'cpu_only'
    }).success,
    false,
    'the LavaSR policy spelling is upper case'
  )
})

test('ttsResponseSchema / textToSpeechStreamResponseSchema: carry CosyVoice3 speechTokenIds', (t) => {
  for (const [type, schema] of [
    ['textToSpeech', ttsResponseSchema],
    ['textToSpeechStream', textToSpeechStreamResponseSchema]
  ] as const) {
    const withPcm = schema.safeParse({
      type,
      buffer: [1, 2],
      done: false,
      speechTokenIds: [12, 480, 3]
    })
    t.is(withPcm.success, true, `${type} with PCM`)
    if (withPcm.success) t.alike(withPcm.data.speechTokenIds, [12, 480, 3])
    // Native chunk streaming hands the trajectory over on an empty final chunk.
    const final = schema.safeParse({
      type,
      buffer: [],
      done: false,
      isLast: true,
      speechTokenIds: [12, 480, 3]
    })
    t.is(final.success, true, `${type} final chunk`)
    t.is(
      schema.safeParse({ type, buffer: [], done: false, speechTokenIds: [1.5] }).success,
      false,
      `${type} token ids are integers`
    )
  }
})

test('ttsStatsSchema: keeps the Parler Core ML sidecar flags', (t) => {
  const stats = { decoderSidecarLoaded: 1, dacSidecarLoaded: 1, decoderOnCoreml: 0, dacOnCoreml: 1 }
  for (const [type, schema] of [
    ['textToSpeech', ttsResponseSchema],
    ['textToSpeechStream', textToSpeechStreamResponseSchema]
  ] as const) {
    const r = schema.safeParse({ type, buffer: [], done: true, stats })
    t.is(r.success, true, type)
    if (r.success) t.alike(r.data.stats, stats)
  }
})
