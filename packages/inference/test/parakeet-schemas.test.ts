import test from 'brittle'
import {
  parakeetRuntimeConfigSchema,
  parakeetConfigSchema,
  parakeetLoadConfigSchema,
  parakeetSpeakerAttributionConfigSchema,
  LEGACY_PARAKEET_ONNX_MODEL_CONFIG_FIELDS
} from '@/schemas/transcription-config'

test('parakeetRuntimeConfigSchema: accepts empty config', (t) => {
  const result = parakeetRuntimeConfigSchema.parse({})
  t.alike(result, {})
})

test('parakeetRuntimeConfigSchema: accepts streaming + GPU options', (t) => {
  const result = parakeetRuntimeConfigSchema.parse({
    useGpu: true,
    streaming: true,
    streamingChunkMs: 1000,
    streamingHistoryMs: 30000,
    streamingEmitPartials: false,
    threads: 4,
    seed: 42
  })
  t.is(result.useGpu, true)
  t.is(result.streaming, true)
  t.is(result.streamingChunkMs, 1000)
  t.is(result.streamingHistoryMs, 30000)
  t.is(result.streamingEmitPartials, false)
  t.is(result.threads, 4)
  t.is(result.seed, 42)
})

test('parakeetConfigSchema: accepts an empty config (modelSrc supplied at top level)', (t) => {
  // Parakeet 0.4+ takes only a single GGUF, and it is supplied via
  // `loadModel({ modelSrc })` rather than a per-engine field on
  // `modelConfig`. Empty `{}` must therefore round-trip cleanly.
  const result = parakeetConfigSchema.parse({})
  t.alike(result, {})
})

test('parakeetConfigSchema: rejects unknown fields under .strict()', (t) => {
  // The base public schema has NO knowledge of the legacy ONNX field
  // names; .strict() must reject arbitrary unknowns including legacy
  // ones. This is the schema users see in their TypeScript type for
  // `ParakeetConfig`.
  const result = parakeetConfigSchema.strict().safeParse({ parakeetModelSrc: 'pear://x/y.gguf' })
  t.ok(!result.success, 'legacy `parakeetModelSrc` is rejected — use top-level modelSrc')
})

test('parakeetLoadConfigSchema: allow-lists every legacy ONNX field', (t) => {
  // The internal load schema (used by `loadModel` and the parakeet
  // plugin's `loadConfigSchema`) explicitly permits the deprecated
  // ONNX field names so the plugin's `resolveConfig` can raise a
  // structured `LegacyParakeetModelDeprecatedError` instead of an
  // opaque Zod "Unrecognized key" error.
  for (const name of LEGACY_PARAKEET_ONNX_MODEL_CONFIG_FIELDS) {
    const result = parakeetLoadConfigSchema.safeParse({
      [name]: 'pear://x/y.bin'
    })
    t.ok(
      result.success,
      `legacy field "${name}" must pass schema (caught at runtime in resolveConfig)`
    )
  }
})

test('parakeetLoadConfigSchema: omission selects the native streaming window', (t) => {
  t.alike(parakeetLoadConfigSchema.parse({ streaming: true }), { streaming: true })
  t.is(parakeetLoadConfigSchema.parse({ streamingChunkMs: 30000 }).streamingChunkMs, 30000)
  t.exception(() => parakeetLoadConfigSchema.parse({ streamingChunkMs: 0 }))
})

test('parakeetLoadConfigSchema: still rejects truly unknown fields under .strict()', (t) => {
  const result = parakeetLoadConfigSchema.safeParse({
    notAParakeetField: 'anything'
  })
  t.ok(!result.success, 'non-legacy unknown fields remain strictly rejected')
})

test('parakeetRuntimeConfigSchema: accepts streaming + AOSC knobs', (t) => {
  const result = parakeetRuntimeConfigSchema.parse({
    streaming: true,
    streamingChunkMs: 2000,
    streamingChunkRightContextMs: 560,
    streamingSpkCacheEnable: true,
    streamingSpkCacheLen: 188,
    streamingFifoLen: 188,
    streamingChunkLeftContextMs: 80,
    streamingSpkCacheUpdatePeriod: 144
  })
  t.is(result.streaming, true)
  t.is(result.streamingSpkCacheLen, 188)
})

test('parakeetRuntimeConfigSchema: accepts the OpenCL cache directory', (t) => {
  const result = parakeetRuntimeConfigSchema.parse({ openclCacheDir: '/tmp/qvac-opencl-cache' })
  t.is(result.openclCacheDir, '/tmp/qvac-opencl-cache')
})

test('parakeetRuntimeConfigSchema: accepts Indic ids, Nemotron locale aliases and the TranscribePsy EU route', (t) => {
  // `other` selects TranscribePsy-250M-EU's non-English adapters; `en` its
  // English trunk and `auto` the model's own routing.
  for (const language of ['hi', 'ta', 'en-US', 'hi-IN', 'auto', 'other', ''] as const) {
    const result = parakeetRuntimeConfigSchema.parse({ language })
    t.is(result.language, language)
  }
})

test('parakeetRuntimeConfigSchema: rejects invalid language values', (t) => {
  for (const language of ['english', 'en_US', 'en-US-extra', 'auto-US', 'others', 'other-EU']) {
    t.exception(() => parakeetRuntimeConfigSchema.parse({ language }), language)
  }
})

test('parakeetRuntimeConfigSchema: rejects negative streamingSpkCacheLen', (t) => {
  t.exception(() => parakeetRuntimeConfigSchema.parse({ streamingSpkCacheLen: -1 }))
})

test('Nemotron diarization load and streaming controls preserve defaults and explicit context', (t) => {
  const config = {
    diarizationThreshold: 0.5,
    diarizationMinSegmentMs: 200,
    streamingSpeakerVad: true,
    streamingChunkLeftContextMs: 80
  }
  t.alike(parakeetRuntimeConfigSchema.parse(config), config)
  t.alike(parakeetRuntimeConfigSchema.parse({}), {})
  for (const config of [
    { diarizationThreshold: -0.1 },
    { diarizationThreshold: 1.1 },
    { diarizationMinSegmentMs: -1 },
    { diarizationMinSegmentMs: 0.5 }
  ]) {
    t.exception(() => parakeetRuntimeConfigSchema.parse(config))
  }
})

test('parakeetRuntimeConfigSchema: accepts the long-form window and context frames', (t) => {
  // TranscribePsy recommends 60 s windows with 25 % overlap: 750 encoder
  // frames with 94 frames of context on each side. `0` leaves the window to
  // the model, a negative window is one pass, `-1` context is no context.
  const explicit = parakeetRuntimeConfigSchema.parse({
    longFormWindowFrames: 750,
    longFormContextFrames: 94
  })
  t.is(explicit.longFormWindowFrames, 750)
  t.is(explicit.longFormContextFrames, 94)

  const sentinels = parakeetRuntimeConfigSchema.parse({
    longFormWindowFrames: -1,
    longFormContextFrames: -1
  })
  t.is(sentinels.longFormWindowFrames, -1)
  t.is(sentinels.longFormContextFrames, -1)

  t.absent(
    parakeetRuntimeConfigSchema.safeParse({ longFormWindowFrames: 37.5 }).success,
    'frames are whole encoder frames'
  )
  t.ok(parakeetLoadConfigSchema.safeParse({ longFormWindowFrames: 375 }).success)
})

test('parakeetRuntimeConfigSchema: accepts TranscribePsy 2 Clean Mode', (t) => {
  t.is(parakeetRuntimeConfigSchema.parse({ cleanMode: true }).cleanMode, true)
  t.is(parakeetLoadConfigSchema.parse({ cleanMode: false }).cleanMode, false)
  t.absent(parakeetRuntimeConfigSchema.parse({}).cleanMode, 'off unless asked for')
  t.absent(parakeetLoadConfigSchema.safeParse({ cleanMode: 'yes' }).success)
})

test('parakeetRuntimeConfigSchema: accepts the energy-VAD tuning controls', (t) => {
  const config = {
    streaming: true,
    streamingEnergyVad: true,
    streamingEnergyVadThresholdDb: -40,
    streamingEnergyVadWindowMs: 50,
    streamingEnergyVadHangoverMs: 300
  }
  t.alike(parakeetRuntimeConfigSchema.parse(config), config)
  t.ok(parakeetLoadConfigSchema.safeParse(config).success)

  // The threshold is a dBFS level, so it takes fractions; the window is a
  // positive whole number of ms and the hangover a non-negative one.
  t.is(
    parakeetRuntimeConfigSchema.parse({ streamingEnergyVadThresholdDb: -27.5 })
      .streamingEnergyVadThresholdDb,
    -27.5
  )
  t.is(
    parakeetRuntimeConfigSchema.parse({ streamingEnergyVadHangoverMs: 0 })
      .streamingEnergyVadHangoverMs,
    0
  )
  for (const invalid of [
    { streamingEnergyVadWindowMs: 0 },
    { streamingEnergyVadWindowMs: 12.5 },
    { streamingEnergyVadHangoverMs: -1 },
    { streamingEnergyVadHangoverMs: 0.5 }
  ]) {
    t.exception(() => parakeetRuntimeConfigSchema.parse(invalid), JSON.stringify(invalid))
  }
})

test('parakeetRuntimeConfigSchema: accepts prewarm and the length of its pass', (t) => {
  const config = { prewarm: true, prewarmAudioSeconds: 2.5 }
  t.alike(parakeetRuntimeConfigSchema.parse(config), config)
  t.ok(parakeetLoadConfigSchema.safeParse(config).success)
  // The addon refuses a prewarm pass of no audio, so the schema does too.
  for (const seconds of [0, -1]) {
    t.exception(
      () => parakeetRuntimeConfigSchema.parse({ prewarmAudioSeconds: seconds }),
      `prewarmAudioSeconds ${seconds}`
    )
  }
})

test('parakeetRuntimeConfigSchema: accepts the native backend selector', (t) => {
  for (const backend of ['auto', 'cpu', 'cuda', 'vulkan', 'opencl', 'metal', 'CUDA0', 'MTL0']) {
    t.is(parakeetRuntimeConfigSchema.parse({ backend }).backend, backend)
  }
  t.exception(() => parakeetRuntimeConfigSchema.parse({ backend: 1 }), 'a non-string selector')
  t.ok(
    parakeetLoadConfigSchema.safeParse({ useGpu: false, backend: 'cuda' }).success,
    'the strict load schema accepts the selector'
  )
})

test('parakeetSpeakerAttributionConfigSchema: mirrors the addon vocabulary', (t) => {
  const full = {
    modelSrc: 'sortformer-4spk-v1.q8_0.gguf',
    mergeSameSpeaker: false,
    minSegmentMs: 0,
    padSegmentMs: 250
  }
  t.alike(parakeetSpeakerAttributionConfigSchema.parse(full), full)
  t.alike(
    parakeetSpeakerAttributionConfigSchema.parse({ modelSrc: { src: 'pear://x/nemotron.gguf' } }),
    { modelSrc: { src: 'pear://x/nemotron.gguf' } },
    'a structured model source is accepted'
  )
  t.exception(() => parakeetSpeakerAttributionConfigSchema.parse({}), 'modelSrc is required')
  t.exception(
    () => parakeetSpeakerAttributionConfigSchema.parse({ modelSrc: 'd.gguf', minSegmentMs: -1 }),
    'durations are non-negative'
  )
  t.exception(
    () => parakeetSpeakerAttributionConfigSchema.parse({ modelSrc: 'd.gguf', padSegmentMs: 1.5 }),
    'durations are integers'
  )
  t.exception(
    () =>
      parakeetSpeakerAttributionConfigSchema.parse({ modelSrc: 'd.gguf', padSegmentMs: 2 ** 31 }),
    'durations fit the native integer'
  )
  t.exception(
    () => parakeetSpeakerAttributionConfigSchema.parse({ modelPath: '/d.gguf' }),
    'the addon-side modelPath is not the SDK vocabulary'
  )
})

test('parakeetLoadConfigSchema: speakerAttribution is a batch-only load', (t) => {
  const speakerAttribution = { modelSrc: 'nemotron-3-diarization.q8_0.gguf' }
  const accepted = parakeetLoadConfigSchema.safeParse({ backend: 'cpu', speakerAttribution })
  t.ok(accepted.success, 'an attributed batch load parses')
  if (accepted.success) t.alike(accepted.data.speakerAttribution, speakerAttribution)

  const rejected = parakeetLoadConfigSchema.safeParse({ streaming: true, speakerAttribution })
  t.absent(rejected.success, 'streaming and speakerAttribution are refused together')
  if (!rejected.success) {
    t.alike(rejected.error.issues[0]?.path, ['speakerAttribution'])
  }
  t.ok(
    parakeetConfigSchema.partial().safeParse({ streaming: true, speakerAttribution }).success,
    'the public schema stays refinement-free so device defaults can still take .partial()'
  )
})
