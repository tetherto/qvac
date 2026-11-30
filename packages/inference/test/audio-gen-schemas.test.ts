import test from 'brittle'
import {
  AudioEditOperationType,
  ENGINE_ACESTEP,
  ENGINE_MINIMAX,
  OUTPUT_FORMATS,
  RepaintMode
} from '@qvac/audiogen-ggml'
import {
  AUDIOGEN_EDIT_OPERATIONS,
  AUDIOGEN_ENGINES,
  AUDIOGEN_MAX_AUDIO_CODES,
  AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS,
  AUDIOGEN_OUTPUT_FORMATS,
  AUDIOGEN_REPAINT_MODES,
  AUDIOGEN_TASK_TYPES,
  AUDIOGEN_TRACKS,
  audioEditClientParamsSchema,
  audioEditStreamRequestSchema,
  audioEditStreamResponseSchema,
  audioGenClientParamsSchema,
  audioGenConfigSchema,
  audioGenProgressSchema,
  audioGenRuntimeConfigSchema,
  audioGenStatsSchema,
  audioGenStreamRequestSchema,
  audioGenStreamResponseSchema,
  audioGenUnderstandResultSchema,
  audioUnderstandClientParamsSchema,
  audioUnderstandRequestSchema,
  audioUnderstandResponseSchema
} from '@/schemas/audio-gen'
import {
  LEGACY_AUDIO_DESCRIPTION_KEYS,
  withLegacyResponseKeys
} from '@/schemas/legacy-response-keys'
import { loadModelOptionsToRequestSchema } from '@/schemas/load-model'
import { ModelType, normalizeModelType } from '@/schemas/model-types'

const modelConfig = {
  textEncModelSrc: 'text-encoder.gguf',
  lmModelSrc: 'lm.gguf',
  ditModelSrc: 'dit.gguf',
  vaeModelSrc: 'vae.gguf'
}

test('AudioGen model type supports canonical value and alias', (t) => {
  t.is(ModelType.audiogenGgml, 'audiogen-ggml')
  t.is(normalizeModelType('audiogen'), ModelType.audiogenGgml)
})

test('audioGenConfigSchema requires all four model sources', (t) => {
  t.ok(audioGenConfigSchema.safeParse(modelConfig).success)
  t.is(
    audioGenConfigSchema.safeParse({
      textEncModelSrc: 'text-encoder.gguf',
      lmModelSrc: 'lm.gguf',
      ditModelSrc: 'dit.gguf'
    }).success,
    false
  )
})

test('audioGenConfigSchema accepts MiniMax model pairs and rejects mixed engine files', (t) => {
  t.alike([...AUDIOGEN_ENGINES], [ENGINE_ACESTEP, ENGINE_MINIMAX])
  t.ok(
    audioGenConfigSchema.safeParse({
      engine: 'minimax',
      lmModelSrc: 'minimax-lm.gguf',
      synthModelSrc: 'minimax-synth.gguf',
      useGpu: true,
      inferenceSteps: 12,
      cfgScale: 1.8
    }).success
  )
  t.is(
    audioGenConfigSchema.safeParse({
      engine: 'minimax',
      lmModelSrc: 'minimax-lm.gguf'
    }).success,
    false,
    'both MiniMax models are required'
  )
  t.is(
    audioGenConfigSchema.safeParse({
      engine: 'minimax',
      lmModelSrc: 'minimax-lm.gguf',
      synthModelSrc: 'minimax-synth.gguf',
      ditModelSrc: 'acestep-dit.gguf'
    }).success,
    false,
    'ACE-Step files cannot be mixed into MiniMax config'
  )
})

test('audioGenConfigSchema reports errors from the selected engine branch', (t) => {
  const result = audioGenConfigSchema.safeParse({
    engine: 'minimax',
    lmModelSrc: 'minimax-lm.gguf',
    synthesisModelSrc: 'minimax-synth.gguf'
  })

  t.is(result.success, false)
  if (result.success) return

  t.ok(result.error.issues.some((issue) => issue.path[0] === 'synthModelSrc'))
  t.ok(result.error.issues.some((issue) => issue.message.includes('synthesisModelSrc')))
  t.ok(
    !result.error.issues.some((issue) =>
      ['textEncModelSrc', 'ditModelSrc', 'vaeModelSrc'].includes(String(issue.path[0]))
    ),
    'MiniMax errors do not include requirements from the ACE-Step branch'
  )
})

test('AudioGen runtime config rejects controls from the other engine', (t) => {
  t.ok(audioGenRuntimeConfigSchema.safeParse({ shift: 1, nGpuLayers: 99 }).success)
  t.ok(
    audioGenRuntimeConfigSchema.safeParse({
      engine: 'minimax',
      inferenceSteps: 12,
      cfgScale: 1.8
    }).success
  )
  t.is(
    audioGenRuntimeConfigSchema.safeParse({
      engine: 'minimax',
      shift: 1,
      nGpuLayers: 99
    }).success,
    false
  )
  t.is(
    audioGenRuntimeConfigSchema.safeParse({
      engine: 'acestep',
      cfgScale: 1.8
    }).success,
    false
  )
  t.is(
    audioGenRuntimeConfigSchema.safeParse({
      engine: 'minimax',
      inferenceSteps: 1001
    }).success,
    false
  )
  t.is(audioGenConfigSchema.safeParse({ ...modelConfig, cfgScale: 1.8 }).success, false)
})

test('AudioGen ACE-Step load config holds the addon step and shift ranges', (t) => {
  const accepts = (config: Record<string, unknown>) =>
    audioGenRuntimeConfigSchema.safeParse(config).success &&
    audioGenConfigSchema.safeParse({ ...modelConfig, ...config }).success

  t.ok(accepts({ inferenceSteps: 0 }), '0 lets the engine pick')
  t.ok(accepts({ inferenceSteps: 1000 }))
  t.absent(accepts({ inferenceSteps: 1001 }), 'steps are capped at 1000')
  t.absent(accepts({ inferenceSteps: 7.5 }), 'steps are an integer')
  t.ok(accepts({ shift: 0 }), '0 lets the engine pick')
  t.ok(accepts({ shift: 3 }))
  t.absent(accepts({ shift: -1 }), 'shift is non-negative')
  t.absent(accepts({ shift: 1e-50 }), 'a positive shift that rounds to a float32 zero')
  t.absent(accepts({ shift: 1e39 }), 'shift is within the float32 range')
})

test('AudioGen MiniMax load config names a device instead of useGpu', (t) => {
  const minimax = {
    engine: 'minimax',
    lmModelSrc: 'minimax-lm.gguf',
    synthModelSrc: 'minimax-synth.gguf'
  }
  for (const device of ['cpu', 'gpu', 'auto']) {
    t.ok(audioGenConfigSchema.safeParse({ ...minimax, device }).success, device)
    t.ok(audioGenRuntimeConfigSchema.safeParse({ engine: 'minimax', device }).success, device)
  }
  t.absent(audioGenConfigSchema.safeParse({ ...minimax, device: 'metal' }).success)

  const both = audioGenConfigSchema.safeParse({ ...minimax, useGpu: true, device: 'gpu' })
  t.absent(both.success, 'the addon takes useGpu or device, not both')
  t.alike(
    both.error?.issues.map((issue) => issue.path),
    [['device']]
  )
  t.absent(
    audioGenRuntimeConfigSchema.safeParse({ engine: 'minimax', useGpu: false, device: 'cpu' })
      .success
  )
  t.absent(
    audioGenConfigSchema.safeParse({ ...modelConfig, device: 'gpu' }).success,
    'ACE-Step takes useGpu and nGpuLayers, not device'
  )
})

test('AudioGen load transform permits omitted primary modelSrc', (t) => {
  const request = loadModelOptionsToRequestSchema.parse({
    modelType: 'audiogen',
    modelConfig
  })

  t.is(request.modelType, ModelType.audiogenGgml)
  t.is(request.modelSrc, '')
  t.alike(request.modelConfig, modelConfig)
})

test('audioGen client params validate generation controls', (t) => {
  t.ok(
    audioGenClientParamsSchema.safeParse({
      modelId: 'model-1',
      caption: 'ambient electronic music',
      seed: 42,
      bpm: 120,
      duration: 10
    }).success
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      modelId: 'model-1',
      caption: ' ',
      bpm: 0
    }).success,
    false
  )
})

test('audioGen progress accepts indeterminate integer totals', (t) => {
  t.ok(audioGenProgressSchema.safeParse({ stage: 'lm', step: 1, total: -1 }).success)
  t.ok(audioGenProgressSchema.safeParse({ stage: 'lm', step: 0, total: 0 }).success)
  t.is(audioGenProgressSchema.safeParse({ stage: 'lm', step: -1, total: -1 }).success, false)
  t.is(audioGenProgressSchema.safeParse({ stage: 'lm', step: 0.5, total: -1 }).success, false)
  t.is(audioGenProgressSchema.safeParse({ stage: 'lm', step: 1, total: -1.5 }).success, false)
})

test('audioGen client params validate MiniMax frame and flow controls', (t) => {
  t.ok(
    audioGenClientParamsSchema.safeParse({
      modelId: 'minimax-model',
      caption: 'warm cinematic piano',
      maxFrames: 250,
      inferenceSteps: 12,
      cfgScale: 1.8
    }).success
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      modelId: 'minimax-model',
      caption: 'warm cinematic piano',
      duration: 10,
      maxFrames: 250
    }).success,
    false,
    'duration and maxFrames are mutually exclusive'
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      modelId: 'minimax-model',
      caption: 'warm cinematic piano',
      inferenceSteps: 1001
    }).success,
    false
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      modelId: 'minimax-model',
      caption: 'warm cinematic piano',
      cfgScale: 1e-100
    }).success,
    false
  )
})

test('audioGen client params validate ACE-Step 0.2.1 sampling, DCW, and cover controls', (t) => {
  t.ok(
    audioGenClientParamsSchema.safeParse({
      modelId: 'model-1',
      caption: 'slow blues with warm electric guitar',
      lmTemperature: 0.85,
      lmTopP: 0.9,
      lmTopK: 0,
      lmCfgScale: 2,
      lmPhase1: true,
      dcwEnabled: true,
      dcwScaler: 0.05,
      dcwHighScaler: 0.02,
      taskType: 'text2music',
      audioCoverStrength: 1,
      coverNoiseStrength: 0.75
    }).success
  )
  t.is(
    audioGenClientParamsSchema.safeParse({ modelId: 'model-1', caption: 'x', lmTopP: 1.5 }).success,
    false,
    'lmTopP is bounded to [0, 1]'
  )
  t.is(
    audioGenClientParamsSchema.safeParse({ modelId: 'model-1', caption: 'x', lmTopK: 2.5 }).success,
    false,
    'lmTopK must be an integer'
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      modelId: 'model-1',
      caption: 'x',
      coverNoiseStrength: -0.1
    }).success,
    false,
    'coverNoiseStrength is bounded to [0, 1]'
  )
  t.is(
    audioGenClientParamsSchema.safeParse({ modelId: 'model-1', caption: 'x', taskType: 'cover' })
      .success,
    false,
    'the reserved FSQ cover task is not offered'
  )
})

test('audioGen client params accept caption augmentation and normalize frozen codes', (t) => {
  const base = { modelId: 'model-1', caption: 'energetic cumbia with brass stabs' }
  t.ok(
    audioGenClientParamsSchema.safeParse({ ...base, bpm: 98, augmentCaptionWithMetadata: true })
      .success
  )
  t.is(
    audioGenClientParamsSchema.safeParse({ ...base, augmentCaptionWithMetadata: 'yes' }).success,
    false
  )

  const fromTyped = audioGenClientParamsSchema.parse({
    ...base,
    audioCodes: new Int32Array([12095, 63487, 12741])
  })
  t.alike(fromTyped.audioCodes, [12095, 63487, 12741], 'Int32Array becomes a plain int array')
  const fromArray = audioGenClientParamsSchema.parse({ ...base, audioCodes: [1, 2, 3] })
  t.alike(fromArray.audioCodes, [1, 2, 3])

  t.is(audioGenClientParamsSchema.safeParse({ ...base, audioCodes: [] }).success, false)
  t.is(audioGenClientParamsSchema.safeParse({ ...base, audioCodes: [1.5] }).success, false)
  t.is(
    audioGenClientParamsSchema.safeParse({ ...base, audioCodes: [2147483648] }).success,
    false,
    'codes are bounded to int32'
  )
  t.is(
    audioGenClientParamsSchema.safeParse({
      ...base,
      audioCodes: new Int32Array(AUDIOGEN_MAX_AUDIO_CODES + 1)
    }).success,
    false,
    'oversized code arrays are rejected'
  )
  t.ok(
    audioGenClientParamsSchema.safeParse({
      ...base,
      audioCodes: new Int32Array(AUDIOGEN_MAX_AUDIO_CODES)
    }).success
  )

  t.ok(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      ...base,
      augmentCaptionWithMetadata: false,
      audioCodes: [12095, 63487]
    }).success,
    'the wire form carries a plain int array'
  )
  t.is(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      ...base,
      audioCodes: ['12095']
    }).success,
    false
  )
})

test('audioGen takes ACE-Step steps and shift per run, within the addon ranges', (t) => {
  const base = { modelId: 'model-1', caption: 'slow blues with warm electric guitar' }
  const parsed = audioGenClientParamsSchema.parse({ ...base, inferenceSteps: 50, shift: 1.5 })
  t.is(parsed.inferenceSteps, 50)
  t.is(parsed.shift, 1.5)
  t.ok(
    audioGenStreamRequestSchema.safeParse({ type: 'audioGenStream', ...base, shift: 0 }).success,
    'the wire form carries shift'
  )

  const rejects = (params: Record<string, unknown>, message: string) => {
    t.absent(audioGenClientParamsSchema.safeParse({ ...base, ...params }).success, message)
  }
  rejects({ inferenceSteps: 1001 }, 'steps are capped at 1000')
  rejects({ shift: -0.5 }, 'shift is non-negative')
  rejects({ shift: 1e-50 }, 'a positive shift that rounds to a float32 zero')
  rejects({ shift: 1e39 }, 'shift is within the float32 range')
})

test('audioGen shared ACE-Step controls follow the addon ranges', (t) => {
  const base = { modelId: 'model-1', caption: 'energetic cumbia with brass stabs' }
  const accepts = (params: Record<string, unknown>) =>
    audioGenClientParamsSchema.safeParse({ ...base, ...params }).success

  t.ok(accepts({ bpm: 0 }), 'bpm 0 lets the LM infer it')
  t.ok(accepts({ bpm: 2147483647 }))
  t.absent(accepts({ bpm: 2147483648 }), 'bpm is an int32')
  t.absent(accepts({ bpm: -1 }), 'bpm is non-negative')
  t.absent(accepts({ bpm: 98.5 }), 'bpm is an integer')
  t.ok(accepts({ seed: Number.MAX_SAFE_INTEGER }))
  t.ok(accepts({ seed: -Number.MAX_SAFE_INTEGER }))
  t.absent(accepts({ seed: 2 ** 53 }), 'seed is a safe integer')
  t.ok(accepts({ dcwScaler: 0.05, dcwHighScaler: 3.4e38 }))
  t.absent(accepts({ dcwScaler: 1e39 }), 'DCW scalers are within the float32 range')
  t.absent(accepts({ dcwHighScaler: 1e39 }), 'DCW scalers are within the float32 range')
})

test('audioGenStatsSchema carries ACE-Step metadata, the GPU fallback code and the MiniMax stage timings', (t) => {
  const metadata = withLegacyResponseKeys(
    {
      caption: 'a hopeful indie track with jangly guitars',
      lyrics: '[verse]\nopen roads',
      bpm: 112,
      keyScale: 'D major',
      beatsPerBar: 4,
      vocalLanguage: 'en',
      seed: 4_294_967_296,
      codeFrames: 150,
      qualityReport: 'caption 0.71, lyrics 0.64'
    },
    LEGACY_AUDIO_DESCRIPTION_KEYS
  )
  const acestep = audioGenStatsSchema.parse({ totalTimeMs: 900, metadata })
  t.alike(acestep.metadata, metadata)
  const { qualityReport: _report, ...withoutReport } = metadata
  t.alike(
    audioGenStatsSchema.parse({ metadata: withoutReport }).metadata,
    withoutReport,
    'qualityReport is present only with computeQualityScore'
  )

  const minimax = audioGenStatsSchema.parse({
    totalTimeMs: 74_000,
    emittedFrames: 3000,
    arMs: 41_000,
    conditionMs: 120,
    flowMs: 28_000,
    vocoderMs: 4_000,
    gpuFallbackReason: 0
  })
  t.alike(minimax, {
    totalTimeMs: 74_000,
    emittedFrames: 3000,
    arMs: 41_000,
    conditionMs: 120,
    flowMs: 28_000,
    vocoderMs: 4_000,
    gpuFallbackReason: 0
  })
})

test('audioEdit vocabularies match the addon enums', (t) => {
  t.alike([...AUDIOGEN_EDIT_OPERATIONS], Object.values(AudioEditOperationType))
  t.alike([...AUDIOGEN_REPAINT_MODES], Object.values(RepaintMode))
})

test('audioEdit client params normalize the source and validate the pipeline', (t) => {
  const pcm = new Float32Array([0.25, -0.25])
  const parsed = audioEditClientParamsSchema.parse({
    modelId: 'model-1',
    sourceAudio: new Uint8Array(pcm.buffer),
    seed: 7,
    operations: [
      {
        type: 'flow-edit',
        from: { caption: 'original pop song', lyrics: 'la la' },
        to: { caption: 'guitar pop-rock' },
        nMin: 0.1,
        nMax: 0.9,
        nAvg: 2
      },
      { type: 'repaint', caption: 'analog synth solo', start: 10, end: 20, mode: 'balanced' },
      { type: 'repaint', caption: 'through the end', start: 30, strength: 0.75 }
    ]
  })
  t.is(parsed.sourceAudio.type, 'base64')
  t.is(parsed.operations.length, 3)
  t.is(parsed.seed, 7)
  t.alike(
    audioEditClientParamsSchema.parse({
      modelId: 'model-1',
      sourceAudio: '/tmp/song.wav',
      operations: [{ type: 'repaint', caption: 'drum fill', start: 0 }]
    }).sourceAudio,
    { type: 'filePath', value: '/tmp/song.wav' }
  )

  const rejects = (params: Record<string, unknown>, message: string) => {
    t.is(
      audioEditClientParamsSchema.safeParse({
        modelId: 'model-1',
        sourceAudio: '/tmp/song.wav',
        ...params
      }).success,
      false,
      message
    )
  }
  rejects({ operations: [] }, 'at least one operation is required')
  rejects({ operations: [{ type: 'lego', caption: 'x', start: 0 }] }, 'unknown operations')
  rejects(
    { operations: [{ type: 'flow-edit', from: { caption: ' ' }, to: { caption: 'b' } }] },
    'blank prompts'
  )
  rejects(
    {
      operations: [
        { type: 'flow-edit', from: { caption: 'a' }, to: { caption: 'b' }, nMin: 0.8, nMax: 0.2 }
      ]
    },
    'nMin must not exceed nMax'
  )
  rejects(
    { operations: [{ type: 'flow-edit', from: { caption: 'a' }, to: { caption: 'b' }, nAvg: 0 }] },
    'nAvg is at least 1'
  )
  rejects(
    { operations: [{ type: 'repaint', caption: 'x', start: 5, end: 5 }] },
    'end must exceed start'
  )
  rejects({ operations: [{ type: 'repaint', caption: 'x', start: -1 }] }, 'start is non-negative')
  rejects(
    { operations: [{ type: 'repaint', caption: 'x', start: 0, mode: 'wild' }] },
    'mode is one of the repaint modes'
  )
  rejects(
    { operations: [{ type: 'repaint', caption: 'x', start: 0, strength: 1.5 }] },
    'strength is bounded to [0, 1]'
  )
  rejects(
    { operations: [{ type: 'repaint', caption: 'x', start: 0 }], seed: 1.5 },
    'seed is an integer'
  )
  t.is(
    audioEditClientParamsSchema.safeParse({
      modelId: 'model-1',
      operations: [{ type: 'repaint', caption: 'x', start: 0 }]
    }).success,
    false,
    'sourceAudio is required'
  )
})

test('audioEdit client params take the edit-run controls the addon reads', (t) => {
  const base = {
    modelId: 'model-1',
    sourceAudio: '/tmp/song.wav',
    operations: [{ type: 'repaint', caption: 'analog synth solo', start: 10, end: 20 }]
  }
  const parsed = audioEditClientParamsSchema.parse({
    ...base,
    referenceAudio: '/tmp/reference.mp3',
    vocalLanguage: 'en',
    bpm: 120,
    keyScale: 'C minor',
    timeSignature: '4/4',
    augmentCaptionWithMetadata: true,
    dcwEnabled: false,
    dcwScaler: 0.04,
    dcwHighScaler: 0.01,
    inferenceSteps: 16,
    shift: 2
  })
  t.alike(parsed.referenceAudio, { type: 'filePath', value: '/tmp/reference.mp3' })
  t.is(parsed.bpm, 120)
  t.is(parsed.inferenceSteps, 16)
  t.is(parsed.shift, 2)
  t.is(
    audioEditClientParamsSchema.parse({ ...base, referenceAudio: new Uint8Array(8) }).referenceAudio
      ?.type,
    'base64',
    'raw PCM bytes become the wire base64 form'
  )

  const rejects = (params: Record<string, unknown>, message: string) => {
    t.absent(audioEditClientParamsSchema.safeParse({ ...base, ...params }).success, message)
  }
  rejects({ bpm: -1 }, 'bpm is non-negative')
  rejects({ bpm: 2147483648 }, 'bpm is an int32')
  rejects({ seed: 2 ** 53 }, 'seed is a safe integer')
  rejects({ dcwScaler: 1e39 }, 'DCW scalers are within the float32 range')
  rejects({ inferenceSteps: 1001 }, 'steps are capped at 1000')
  rejects({ shift: 1e-50 }, 'a positive shift that rounds to a float32 zero')
  rejects({ keyScale: '' }, 'prompt metadata strings are not empty')
  rejects({ referenceAudio: 42 }, 'a reference is a path or PCM bytes')

  t.ok(
    audioEditStreamRequestSchema.safeParse({
      type: 'audioEditStream',
      ...base,
      sourceAudio: { type: 'filePath', value: '/tmp/song.wav' },
      referenceAudio: { type: 'filePath', value: '/tmp/reference.mp3' },
      timeSignature: '3/4'
    }).success,
    'the wire form carries the reference and the prompt metadata'
  )
})

test('audioEditStreamRequestSchema takes the wire audio form and an optional requestId', (t) => {
  const request = audioEditStreamRequestSchema.parse({
    type: 'audioEditStream',
    requestId: 'audio-edit-request-1',
    modelId: 'model-1',
    sourceAudio: { type: 'filePath', value: '/tmp/song.wav' },
    operations: [{ type: 'repaint', caption: 'drum fill', start: 0 }]
  })
  t.is(request.requestId, 'audio-edit-request-1')
  t.ok(
    audioEditStreamRequestSchema.safeParse({
      type: 'audioEditStream',
      modelId: 'model-1',
      sourceAudio: { type: 'base64', value: 'AAAAAAAAAAA=' },
      operations: [{ type: 'flow-edit', from: { caption: 'a' }, to: { caption: 'b' } }]
    }).success
  )
  t.is(
    audioEditStreamRequestSchema.safeParse({
      type: 'audioEditStream',
      modelId: 'model-1',
      sourceAudio: '/tmp/song.wav',
      operations: [{ type: 'repaint', caption: 'drum fill', start: 0 }]
    }).success,
    false,
    'the client audio form is not accepted on the wire'
  )
  t.is(
    audioEditStreamRequestSchema.safeParse({
      type: 'audioEditStream',
      modelId: 'model-1',
      sourceAudio: { type: 'filePath', value: '/tmp/song.wav' },
      operations: [{ type: 'repaint', caption: 'x', start: 2, end: 1 }]
    }).success,
    false,
    'the wire schema enforces the same pipeline rules'
  )
})

test('audioEditStreamResponseSchema mirrors the audioGen frames under its own type', (t) => {
  t.ok(
    audioEditStreamResponseSchema.safeParse({
      type: 'audioEditStream',
      progress: { stage: 'dit', step: 2, total: 8 }
    }).success
  )
  t.ok(
    audioEditStreamResponseSchema.safeParse({
      type: 'audioEditStream',
      data: 'AAECAw==',
      sampleRate: 48000,
      channels: 2,
      bitsPerSample: 16
    }).success
  )
  const terminal = audioEditStreamResponseSchema.parse({
    type: 'audioEditStream',
    done: true,
    stopReason: 'completed',
    stats: { audioDurationMs: 10000, backendDevice: 0, backendId: 0 },
    diagnostics: { selectedBackend: 'cpu', selectedDevice: 'cpu' }
  })
  t.alike(terminal.stats, { audioDurationMs: 10000, backendDevice: 0, backendId: 0 })
  t.is(
    audioEditStreamResponseSchema.safeParse({ type: 'audioGenStream', done: true }).success,
    false,
    'the generation type does not parse as an edit frame'
  )
})

test('audioGen client params normalize reference and source audio inputs', (t) => {
  const fromPaths = audioGenClientParamsSchema.parse({
    modelId: 'model-1',
    caption: 'orchestral arrangement with dramatic strings',
    taskType: 'cover-nofsq',
    sourceAudio: '/tmp/source.wav',
    referenceAudio: '/tmp/reference.mp3'
  })
  t.alike(fromPaths.sourceAudio, { type: 'filePath', value: '/tmp/source.wav' })
  t.alike(fromPaths.referenceAudio, { type: 'filePath', value: '/tmp/reference.mp3' })

  const pcm = new Float32Array([0.25, -0.25])
  const fromBytes = audioGenClientParamsSchema.parse({
    modelId: 'model-1',
    caption: 'slow blues with warm electric guitar',
    referenceAudio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  })
  t.is(fromBytes.referenceAudio?.type, 'base64')
  t.is(fromBytes.referenceAudio?.value, Buffer.from(pcm.buffer).toString('base64'))

  const fromUint8Array = audioGenClientParamsSchema.parse({
    modelId: 'model-1',
    caption: 'slow blues with warm electric guitar',
    referenceAudio: new Uint8Array(pcm.buffer)
  })
  t.alike(fromUint8Array.referenceAudio, fromBytes.referenceAudio, 'plain Uint8Array is accepted')

  t.is(
    audioGenClientParamsSchema.safeParse({ modelId: 'model-1', caption: 'x', referenceAudio: '' })
      .success,
    false,
    'empty path is rejected'
  )
})

test('cover tasks require sourceAudio on both client and wire schemas', (t) => {
  const missingSource = audioGenClientParamsSchema.safeParse({
    modelId: 'model-1',
    caption: 'orchestral arrangement with dramatic strings',
    taskType: 'cover-nofsq'
  })
  t.is(missingSource.success, false)
  t.ok(
    !missingSource.success &&
      missingSource.error.issues.some(
        (issue) => issue.path[0] === 'sourceAudio' && /requires sourceAudio/.test(issue.message)
      )
  )
  t.is(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      modelId: 'model-1',
      caption: 'orchestral arrangement with dramatic strings',
      taskType: 'cover-nofsq'
    }).success,
    false
  )
  t.ok(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      modelId: 'model-1',
      caption: 'orchestral arrangement with dramatic strings',
      taskType: 'cover-nofsq',
      sourceAudio: { type: 'filePath', value: '/tmp/source.wav' },
      referenceAudio: { type: 'base64', value: 'AAAAAAAAAAA=' }
    }).success
  )
})

test('cover-nofsq only accepts audioCoverStrength 1 while the engine lacks context switching', (t) => {
  const base = {
    modelId: 'model-1',
    caption: 'orchestral arrangement with dramatic strings',
    taskType: 'cover-nofsq',
    sourceAudio: '/tmp/source.wav'
  }
  t.ok(audioGenClientParamsSchema.safeParse(base).success, 'omitted strength is accepted')
  t.ok(
    audioGenClientParamsSchema.safeParse({ ...base, audioCoverStrength: 1 }).success,
    'explicit 1 is accepted'
  )
  const partial = audioGenClientParamsSchema.safeParse({ ...base, audioCoverStrength: 0.5 })
  t.is(partial.success, false, 'values below 1 are rejected for cover-nofsq')
  t.ok(
    !partial.success &&
      partial.error.issues.some(
        (issue) =>
          issue.path[0] === 'audioCoverStrength' &&
          /requires audioCoverStrength 1/.test(issue.message)
      )
  )
  t.ok(
    audioGenClientParamsSchema.safeParse({
      modelId: 'model-1',
      caption: 'ambient electronic music',
      audioCoverStrength: 0.5
    }).success,
    'text2music is not constrained by the cover-only rule'
  )
  t.is(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      modelId: 'model-1',
      caption: 'orchestral arrangement with dramatic strings',
      taskType: 'cover-nofsq',
      sourceAudio: { type: 'filePath', value: '/tmp/source.wav' },
      audioCoverStrength: 0.25
    }).success,
    false,
    'the wire schema enforces the same rule'
  )
})

test('audioGenStreamRequestSchema accepts an optional requestId', (t) => {
  const request = audioGenStreamRequestSchema.parse({
    type: 'audioGenStream',
    modelId: 'model-1',
    caption: 'ambient electronic music',
    requestId: 'audio-request-1'
  })

  t.is(request.requestId, 'audio-request-1')
  t.ok(
    audioGenStreamRequestSchema.safeParse({
      type: 'audioGenStream',
      modelId: 'model-1',
      caption: 'ambient electronic music'
    }).success
  )
})

test('audioGenStreamResponseSchema accepts progress, PCM, and terminal frames', (t) => {
  t.ok(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      progress: { stage: 'dit', step: 2, total: 8 }
    }).success
  )
  t.ok(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      data: 'AAECAw==',
      sampleRate: 44100,
      channels: 2,
      bitsPerSample: 16
    }).success
  )
  const terminal = audioGenStreamResponseSchema.parse({
    type: 'audioGenStream',
    done: true,
    stopReason: 'completed',
    stats: {
      audioDurationMs: 10000,
      totalTimeMs: 5000,
      realTimeFactor: 0.5,
      backendDevice: 1,
      backendId: 1
    }
  })
  t.alike(terminal.stats, {
    audioDurationMs: 10000,
    totalTimeMs: 5000,
    realTimeFactor: 0.5,
    backendDevice: 1,
    backendId: 1
  })
  t.ok(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      done: true,
      stopReason: 'cancelled'
    }).success
  )
})

test('audioGenStreamResponseSchema carries backend diagnostics on the terminal frame', (t) => {
  const terminal = audioGenStreamResponseSchema.parse({
    type: 'audioGenStream',
    done: true,
    stopReason: 'completed',
    stats: { backendDevice: 0, backendId: 0 },
    diagnostics: {
      selectedBackend: 'cpu',
      selectedDevice: 'cpu'
    }
  })

  t.alike(terminal.diagnostics, {
    selectedBackend: 'cpu',
    selectedDevice: 'cpu'
  })
  t.absent(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      done: true,
      diagnostics: { selectedBackend: 'vulkan', selectedDevice: 'tpu' }
    }).success,
    'selectedDevice is limited to the backend device enum'
  )
})

// ---------------------------------------------------------------------------
// 0.4.0 generation controls and their cross-field rules
// ---------------------------------------------------------------------------

const generationBase = { modelId: 'audiogen', caption: 'dark synthwave' }

function parseGeneration(overrides: Record<string, unknown>) {
  return audioGenClientParamsSchema.safeParse({ ...generationBase, ...overrides })
}

/** The first issue path, which is what a caller sees pointed at. */
function issuePaths(result: ReturnType<typeof parseGeneration>) {
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))
}

test('audioGen accepts the 0.4.0 generation controls', (t) => {
  const parsed = audioGenClientParamsSchema.parse({
    ...generationBase,
    lyrics: 'a real verse',
    simpleMode: false,
    rewriteQuery: true,
    generateLrc: true,
    computeQualityScore: true,
    normalizeLoudness: false,
    guidanceScale: 7
  })
  t.is(parsed.rewriteQuery, true)
  t.is(parsed.generateLrc, true)
  t.is(parsed.computeQualityScore, true)
  t.is(parsed.normalizeLoudness, false)
  t.is(parsed.guidanceScale, 7)
  t.absent(parseGeneration({ guidanceScale: -1 }).success, 'guidanceScale is a non-negative scale')
})

test('audioGen rejects Simple Mode combined with Query Rewriting', (t) => {
  t.ok(parseGeneration({ simpleMode: true }).success)
  t.ok(parseGeneration({ rewriteQuery: true }).success)
  const both = parseGeneration({ simpleMode: true, rewriteQuery: true })
  t.absent(both.success, 'the LM cannot both write and rewrite the lyrics')
  t.alike(issuePaths(both), ['rewriteQuery'])
  t.ok(
    parseGeneration({ simpleMode: true, rewriteQuery: false }).success,
    'an explicit false is not a conflict'
  )
})

test('audioGen restricts the LM controls to the text2music task', (t) => {
  for (const control of ['simpleMode', 'rewriteQuery', 'generateLrc', 'computeQualityScore']) {
    t.ok(parseGeneration({ [control]: true }).success, `${control} on the default task`)
    t.ok(
      parseGeneration({ [control]: true, taskType: 'text2music' }).success,
      `${control} on an explicit text2music`
    )
    const onLego = parseGeneration({ ...legoBase, [control]: true })
    t.absent(onLego.success, `${control} is rejected on lego`)
    t.alike(issuePaths(onLego), [control])
  }
  t.ok(
    parseGeneration({ ...legoBase, generateLrc: false }).success,
    'an unset control never blocks another task'
  )
})

/** A lego request needs both a layer to rebuild and a source to rebuild it from. */
const legoBase = { taskType: 'lego', track: 'drums', sourceAudio: '/tmp/song.wav' }

test('audioGen binds track to the lego task', (t) => {
  t.ok(AUDIOGEN_TASK_TYPES.includes('lego'), 'lego is a published task type')
  t.ok(parseGeneration({ ...legoBase, track: AUDIOGEN_TRACKS[0] }).success)

  const missingTrack = parseGeneration({ taskType: 'lego', sourceAudio: '/tmp/song.wav' })
  t.absent(missingTrack.success, 'lego has nothing to rebuild without a track')
  t.alike(issuePaths(missingTrack), ['track'])

  const strayTrack = parseGeneration({ track: AUDIOGEN_TRACKS[0] })
  t.absent(strayTrack.success, 'a track outside lego is silently ignored by the engine')
  t.alike(issuePaths(strayTrack), ['track'])

  t.absent(
    parseGeneration({ ...legoBase, track: 'kazoo' }).success,
    'track is limited to the published vocabulary'
  )
})

test('audioGen requires a source for the lego task', (t) => {
  const missingSource = parseGeneration({ taskType: 'lego', track: 'drums' })
  t.absent(missingSource.success, 'the engine rejects a lego run with no source')
  t.alike(issuePaths(missingSource), ['sourceAudio'])
  t.ok(
    !missingSource.success &&
      missingSource.error.issues.some((issue) => /requires sourceAudio/.test(issue.message)),
    'the message names what is missing'
  )
  t.ok(parseGeneration(legoBase).success, 'a source settles it')
})

test('audioGen keeps the LM rewrites away from pre-supplied codes', (t) => {
  const audioCodes = [1, 2, 3]
  for (const control of ['simpleMode', 'rewriteQuery'] as const) {
    const withCodes = parseGeneration({ [control]: true, audioCodes, lyrics: 'a line to keep' })
    t.absent(withCodes.success, `${control} cannot take pre-supplied audioCodes`)
    t.ok(
      !withCodes.success &&
        withCodes.error.issues.some((issue) => /pre-supplied audioCodes/.test(issue.message)),
      `${control} says why`
    )
    t.ok(
      parseGeneration({ [control]: false, audioCodes }).success,
      `${control} left off never blocks codes`
    )
  }
})

// ---------------------------------------------------------------------------
// audioUnderstand
// ---------------------------------------------------------------------------

const understandResult = withLegacyResponseKeys(
  {
    caption: 'downtempo synthwave',
    bpm: 96,
    duration: 12.5,
    keyScale: 'F minor',
    timeSignature: '4/4',
    vocalLanguage: 'en',
    audioCodes: [7, -3, 2048],
    seed: 11
  },
  LEGACY_AUDIO_DESCRIPTION_KEYS
)

test('audioUnderstandClientParamsSchema normalizes the source audio and LM knobs', (t) => {
  const parsed = audioUnderstandClientParamsSchema.parse({
    modelId: 'audiogen',
    sourceAudio: '/tmp/song.wav',
    seed: 11,
    vocalLanguage: 'es',
    lmTemperature: 0.7,
    lmTopP: 0.85,
    lmTopK: 40
  })
  t.alike(parsed.sourceAudio, { type: 'filePath', value: '/tmp/song.wav' })
  t.is(parsed.seed, 11)
  t.absent(
    audioUnderstandClientParamsSchema.safeParse({ modelId: 'audiogen' }).success,
    'sourceAudio is required'
  )
  t.absent(
    audioUnderstandClientParamsSchema.safeParse({
      modelId: 'audiogen',
      sourceAudio: '/tmp/song.wav',
      caption: 'not a generation'
    }).success,
    'generation-only options are rejected'
  )
})

test('audioUnderstandRequestSchema is a distinct wire type', (t) => {
  const parsed = audioUnderstandRequestSchema.parse({
    type: 'audioUnderstand',
    requestId: 'req-1',
    modelId: 'audiogen',
    sourceAudio: { type: 'filePath', value: '/tmp/song.wav' }
  })
  t.is(parsed.type, 'audioUnderstand')
  t.absent(
    audioUnderstandRequestSchema.safeParse({
      type: 'audioGenStream',
      modelId: 'audiogen',
      sourceAudio: { type: 'filePath', value: '/tmp/song.wav' }
    }).success
  )
})

test('audioGenUnderstandResultSchema takes plain integer codes within the input bound', (t) => {
  t.alike(audioGenUnderstandResultSchema.parse(understandResult), understandResult)
  const { seed: _seed, ...unseeded } = understandResult
  t.absent(
    audioGenUnderstandResultSchema.safeParse(unseeded).success,
    'the description carries the seed the LM decode used'
  )
  t.absent(
    audioGenUnderstandResultSchema.safeParse({
      ...understandResult,
      audioCodes: new Int32Array([1, 2])
    }).success,
    'the addon Int32Array must be normalized before it reaches the wire'
  )
  t.absent(
    audioGenUnderstandResultSchema.safeParse({
      ...understandResult,
      audioCodes: [1.5]
    }).success,
    'codes are integers'
  )
  t.absent(
    audioGenUnderstandResultSchema.safeParse({
      ...understandResult,
      audioCodes: new Array(AUDIOGEN_MAX_AUDIO_CODES + 1).fill(0)
    }).success,
    'recovered codes are bounded like an audioCodes input'
  )
})

test('audioUnderstandResponseSchema streams the description and repeats it on stats', (t) => {
  const streamed = audioUnderstandResponseSchema.parse({
    type: 'audioUnderstand',
    understand: understandResult
  })
  t.is(streamed.done, false, 'done defaults to false')
  t.alike(streamed.understand, understandResult)

  const terminal = audioUnderstandResponseSchema.parse({
    type: 'audioUnderstand',
    done: true,
    stopReason: 'completed',
    stats: { audioDurationMs: 12_500, understand: understandResult },
    diagnostics: { selectedBackend: 'cpu', selectedDevice: 'cpu' }
  })
  t.alike(terminal.stats?.understand, understandResult)
  t.ok(
    audioUnderstandResponseSchema.safeParse({
      type: 'audioUnderstand',
      done: true,
      stopReason: 'cancelled'
    }).success
  )
  t.absent(
    audioUnderstandResponseSchema.safeParse({
      type: 'audioUnderstand',
      done: true,
      data: 'AAECAw=='
    }).success,
    'the reverse pipeline never carries PCM'
  )
})

test('AudioGen MiniMax load config takes the Core ML profile and its compute units as a pair', (t) => {
  const minimax = {
    engine: 'minimax',
    lmModelSrc: 'minimax-lm.gguf',
    synthModelSrc: 'minimax-synth.gguf'
  }
  t.alike(
    [...AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS],
    ['CPU_ONLY', 'CPU_AND_GPU', 'CPU_AND_NE', 'ALL']
  )
  for (const coremlComputeUnits of AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS) {
    const config = { ...minimax, coremlProfileDir: '/models/minimax-coreml', coremlComputeUnits }
    t.ok(audioGenConfigSchema.safeParse(config).success, coremlComputeUnits)
    t.ok(
      audioGenRuntimeConfigSchema.safeParse({
        engine: 'minimax',
        coremlProfileDir: '/models/minimax-coreml',
        coremlComputeUnits
      }).success,
      coremlComputeUnits
    )
  }

  const profileOnly = audioGenConfigSchema.safeParse({
    ...minimax,
    coremlProfileDir: '/models/minimax-coreml'
  })
  t.absent(profileOnly.success)
  t.alike(
    profileOnly.error?.issues.map((issue) => issue.path),
    [['coremlComputeUnits']]
  )
  const unitsOnly = audioGenConfigSchema.safeParse({ ...minimax, coremlComputeUnits: 'ALL' })
  t.absent(unitsOnly.success)
  t.alike(
    unitsOnly.error?.issues.map((issue) => issue.path),
    [['coremlProfileDir']]
  )

  const pair = { coremlProfileDir: '/models/minimax-coreml', coremlComputeUnits: 'CPU_AND_NE' }
  t.absent(
    audioGenConfigSchema.safeParse({ ...minimax, ...pair, coremlComputeUnits: 'NPU' }).success
  )
  t.absent(audioGenConfigSchema.safeParse({ ...minimax, ...pair, coremlProfileDir: '' }).success)
  t.absent(
    audioGenConfigSchema.safeParse({ ...minimax, ...pair, coremlProfileDir: '/models/a\0b' })
      .success,
    'the addon refuses a NUL in the path'
  )
  t.ok(
    audioGenConfigSchema.safeParse({ ...minimax, ...pair, device: 'gpu' }).success,
    'the Core ML route takes precedence over device rather than conflicting with it'
  )
  t.absent(
    audioGenConfigSchema.safeParse({ ...modelConfig, ...pair }).success,
    'Core ML is a MiniMax route'
  )
})

test('AudioGen ACE-Step load config names its backends and a stage dump directory', (t) => {
  const accepts = (config: Record<string, unknown>) =>
    audioGenRuntimeConfigSchema.safeParse(config).success &&
    audioGenConfigSchema.safeParse({ ...modelConfig, ...config }).success

  t.ok(accepts({ backend: 'CUDA0', lmBackend: 'cpu' }), 'the two are chosen independently')
  t.ok(accepts({ lmBackend: 'MTL0' }), 'the LM backend alone')
  t.ok(accepts({ useGpu: true, nGpuLayers: 99, backend: 'auto' }), 'auto keeps useGpu placement')
  t.ok(accepts({ dumpStagesDir: '/tmp/acestep-stages' }))

  for (const key of ['backend', 'lmBackend', 'dumpStagesDir']) {
    t.absent(accepts({ [key]: '' }), `${key}: omit it instead of passing an empty string`)
    t.absent(accepts({ [key]: 'a\0b' }), `${key}: the addon refuses a NUL`)
    t.absent(accepts({ [key]: 0 }), `${key}: a string`)
    t.absent(
      audioGenRuntimeConfigSchema.safeParse({ engine: 'minimax', [key]: 'cpu' }).success,
      `${key} is an ACE-Step control`
    )
  }
})

test('AudioGen MiniMax load config takes a Core ML conditioner on its own', (t) => {
  const minimax = {
    engine: 'minimax',
    lmModelSrc: 'minimax-lm.gguf',
    synthModelSrc: 'minimax-synth.gguf'
  }
  const coremlConditionerPath = '/models/minimax-conditioner.mlmodelc'

  t.ok(
    audioGenConfigSchema.safeParse({ ...minimax, coremlConditionerPath }).success,
    'it does not need the full profile pair'
  )
  t.ok(
    audioGenConfigSchema.safeParse({ ...minimax, coremlConditionerPath, device: 'gpu' }).success,
    'the other stages keep their device'
  )
  t.ok(audioGenRuntimeConfigSchema.safeParse({ engine: 'minimax', coremlConditionerPath }).success)
  t.absent(audioGenConfigSchema.safeParse({ ...minimax, coremlConditionerPath: '' }).success)
  t.absent(
    audioGenConfigSchema.safeParse({ ...minimax, coremlConditionerPath: '/models/a\0b' }).success,
    'the addon refuses a NUL in the path'
  )
  t.absent(
    audioGenConfigSchema.safeParse({ ...modelConfig, coremlConditionerPath }).success,
    'the conditioner is a MiniMax stage'
  )
})

test('audioGen and audioEdit take an outputFormat from the addon encoder list', (t) => {
  t.alike(
    [...AUDIOGEN_OUTPUT_FORMATS],
    ['wav', 'flac', 'alac', 'aiff', 'caf', 'm4a', 'aac', 'opus', 'ogg', 'ac3', 'wma', 'mp2']
  )
  // The SDK list is the addon's, minus the raw `pcm` every run already returns.
  t.alike(
    [...AUDIOGEN_OUTPUT_FORMATS],
    OUTPUT_FORMATS.filter((format) => format !== 'pcm')
  )

  const generation = { modelId: 'audio-model', caption: 'ambient electronic music' }
  const edit = {
    modelId: 'audio-model',
    sourceAudio: '/path/to/song.wav',
    operations: [{ type: 'repaint', caption: 'drum fill', start: 0 }]
  }
  for (const outputFormat of AUDIOGEN_OUTPUT_FORMATS) {
    t.is(
      audioGenClientParamsSchema.parse({ ...generation, outputFormat }).outputFormat,
      outputFormat
    )
    t.ok(
      audioGenStreamRequestSchema.safeParse({ ...generation, type: 'audioGenStream', outputFormat })
        .success,
      outputFormat
    )
    // The wire form of the source differs from the client one, so the wire
    // request is built from what the client schema produced.
    const parsedEdit = audioEditClientParamsSchema.parse({ ...edit, outputFormat })
    t.is(parsedEdit.outputFormat, outputFormat)
    t.ok(
      audioEditStreamRequestSchema.safeParse({ ...parsedEdit, type: 'audioEditStream' }).success,
      outputFormat
    )
  }
  t.is(audioGenClientParamsSchema.parse(generation).outputFormat, undefined)
  for (const outputFormat of ['mp3', 'pcm', 'WAV', '']) {
    t.absent(
      audioGenClientParamsSchema.safeParse({ ...generation, outputFormat }).success,
      outputFormat
    )
    t.absent(audioEditClientParamsSchema.safeParse({ ...edit, outputFormat }).success, outputFormat)
  }
})

test('audioGen and audioEdit frames carry the encoded file', (t) => {
  const encoded = { data: 'UklGRg==', format: 'wav', mimeType: 'audio/wav', extension: 'wav' }
  t.alike(audioGenStreamResponseSchema.parse({ type: 'audioGenStream', encoded }).encoded, encoded)
  t.alike(
    audioEditStreamResponseSchema.parse({ type: 'audioEditStream', encoded }).encoded,
    encoded
  )
  t.absent(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      encoded: { ...encoded, format: 'mp3' }
    }).success
  )
  t.absent(
    audioGenStreamResponseSchema.safeParse({
      type: 'audioGenStream',
      encoded: { data: 'UklGRg==', format: 'wav' }
    }).success,
    'the MIME type and extension travel with the bytes'
  )
})
