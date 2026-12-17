'use strict'

const test = require('brittle')
const path = require('bare-path')
const TTSGgml = require('../../index.js')
const { TTSInterface } = require('../../tts.js')
const MockedBinding = require('../mock/MockedBinding.js')
const { normalizeGgmlFiles } = require('../../lib/modelFiles.js')
const process = require('bare-process')

global.process = process

const TALKER = './models/Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf'
const PROJECTOR = './models/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf'
const PREDICTOR = './models/qwen3-tts-code-predictor.mlmodelc'

/** MockedBinding that records every runJob payload (per-call field checks). */
class RecordingBinding extends MockedBinding {
  constructor(opts) {
    super(opts)
    this.jobs = []
  }

  runJob(handle, data) {
    this.jobs.push(data)
    return super.runJob(handle, data)
  }
}

const FRAMES_PER_MOCK_JOB = 9
const COREML_FELL_BACK = 3
const INT32_MAX = 2147483647

/** MockedBinding that adds `extraStats` to every job's RuntimeStats. */
class StatsReportingBinding extends MockedBinding {
  constructor(extraStats, opts) {
    super(opts)
    this.extraStats = extraStats
  }

  _callCallbacks(type, data, error) {
    if (type !== 'RuntimeStats') return super._callCallbacks(type, data, error)
    return super._callCallbacks(type, { ...data, ...this.extraStats }, error)
  }
}

/** MockedBinding that reports codec frames the way the qwen3-tts engine does. */
class FrameReportingBinding extends StatsReportingBinding {
  constructor(opts) {
    super({ generatedFrames: FRAMES_PER_MOCK_JOB }, opts)
  }
}

// Integers past the native signed 32-bit range, which `| 0` would wrap.
const OUT_OF_INT32_RANGE = [
  [
    { maxReferenceSeconds: 4294967326 },
    /maxReferenceSeconds must be an integer >= 1 and <= 2147483647/
  ],
  [{ nCtx: INT32_MAX + 1 }, /nCtx must be an integer >= 1 and <= 2147483647/],
  [{ topK: 2 ** 32 + 50 }, /topK must be an integer >= 1 and <= 2147483647/],
  [{ maxFrames: 2 ** 32 }, /maxFrames must be an integer >= 0 and <= 2147483647/],
  [{ seed: INT32_MAX + 1 }, /seed must be an integer >= 0 and <= 2147483647/],
  [{ threads: 2 ** 32 + 4 }, /threads must be an integer >= 1 and <= 2147483647/]
]

function createMockedQwenModel({ binding, files, extra = {} } = {}) {
  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_QWEN3_TTS,
    files: files || { qwen3TtsModel: TALKER, qwen3TtsCodec: PROJECTOR },
    opts: { stats: true },
    ...extra
  })
  model._createAddon = (configurationParams, outputCb) =>
    new TTSInterface(binding || new MockedBinding(), configurationParams, outputCb)
  return model
}

function withTempDir(name, body) {
  const fs = require('bare-fs')
  const os = require('bare-os')
  const root = path.join(os.tmpdir(), `${name}-${Date.now()}`)
  fs.mkdirSync(root, { recursive: true })
  try {
    return body(root, fs)
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch (_e) {}
  }
}

test('Qwen3-TTS: the talker or the projector alone routes to qwen3-tts', (t) => {
  t.is(createMockedQwenModel({ extra: { engine: undefined } })._setup.engineType, 'qwen3-tts')
  for (const files of [{ qwen3TtsModel: TALKER }, { qwen3TtsCodec: PROJECTOR }]) {
    const model = new TTSGgml({ files })
    t.is(model._setup.engineType, TTSGgml.ENGINE_QWEN3_TTS)
  }
  t.is(TTSGgml.ENGINE_QWEN3_TTS, 'qwen3-tts')
})

test('Qwen3-TTS: the *Path file aliases normalize onto the canonical keys', (t) => {
  const files = normalizeGgmlFiles({
    qwen3TtsModelPath: TALKER,
    qwen3TtsCodecPath: PROJECTOR,
    qwen3TtsCoremlModelPath: PREDICTOR
  })
  t.is(files.qwen3TtsModel, TALKER)
  t.is(files.qwen3TtsCodec, PROJECTOR)
  t.is(files.qwen3TtsCoreml, PREDICTOR)
})

test('Qwen3-TTS: modelDir discovery pairs the talker with its projector', (t) => {
  withTempDir('tts-ggml-qwen3-dir', (root, fs) => {
    const talker = 'Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf'
    const projector = 'mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf'
    fs.writeFileSync(path.join(root, talker), 'talker')
    fs.writeFileSync(path.join(root, projector), 'projector')
    const model = new TTSGgml({ files: { modelDir: root } })
    t.is(model._setup.engineType, TTSGgml.ENGINE_QWEN3_TTS, 'the talker selects the engine')
    t.is(model._setup.paths.qwen3TtsModelPath, path.join(root, talker))
    t.is(model._setup.paths.qwen3TtsCodecPath, path.join(root, projector))
    t.absent(model._setup.paths.qwen3TtsCoremlModelPath, 'the predictor is never discovered')

    const explicit = new TTSGgml({ files: { modelDir: root, qwen3TtsCodec: '/x/codec.gguf' } })
    t.is(explicit._setup.paths.qwen3TtsCodecPath, '/x/codec.gguf', 'an explicit file wins')
    t.is(explicit._setup.paths.qwen3TtsModelPath, path.join(root, talker))
  })
})

test('Qwen3-TTS: two talkers in one modelDir are an error, not a guess', (t) => {
  withTempDir('tts-ggml-qwen3-two', (root, fs) => {
    fs.writeFileSync(path.join(root, 'qwen3-tts-0.6b-q8_0.gguf'), 'a')
    fs.writeFileSync(path.join(root, 'qwen3-tts-1.7b-q4_k_m.gguf'), 'b')
    t.exception(
      () => new TTSGgml({ engine: 'qwen3-tts', files: { modelDir: root } }),
      /several Qwen3-TTS candidates for files.qwen3TtsModel/
    )
  })
})

test('Qwen3-TTS: ttsParams forward the full config surface', (t) => {
  const model = createMockedQwenModel({
    files: { qwen3TtsModel: TALKER, qwen3TtsCodec: PROJECTOR, qwen3TtsCoreml: PREDICTOR },
    extra: {
      referenceAudio: '/abs/voice.wav',
      referenceText: 'What the recording says.',
      instruct: 'Speak slowly.',
      interleaveText: true,
      maxReferenceSeconds: 12,
      repeatPenalty: 1.1,
      temperature: 0.8,
      topK: 40,
      topP: 0.95,
      maxFrames: 300,
      seed: 7,
      threads: 2,
      nCtx: 2048,
      coremlStrict: true,
      config: { language: 'en', outputSampleRate: 24000, backend: 'MTL0' }
    }
  })
  const params = model._buildTtsParams()
  t.is(params.engineType, 'qwen3-tts')
  t.is(params.qwen3TtsModelPath, TALKER)
  t.is(params.qwen3TtsCodecPath, PROJECTOR)
  t.is(params.qwen3TtsCoremlModelPath, PREDICTOR)
  t.is(params.referenceAudio, '/abs/voice.wav')
  t.is(params.referenceText, 'What the recording says.')
  t.is(params.instruct, 'Speak slowly.')
  t.is(params.language, 'en')
  t.is(params.interleaveText, true)
  t.is(params.maxReferenceSeconds, 12)
  t.is(params.repeatPenalty, 1.1)
  t.is(params.temperature, 0.8)
  t.is(params.topK, 40)
  t.is(params.topP, 0.95)
  t.is(params.maxFrames, 300)
  t.is(params.seed, 7)
  t.is(params.threads, 2)
  t.is(params.nCtx, 2048)
  t.is(params.coremlStrict, true)
  t.is(params.outputSampleRate, 24000)
  t.is(params.backend, 'MTL0')
  t.is(params.useGPU, false, 'useGPU defaults to false and forwards')
  t.absent(params.voice, 'no preset speaker alongside a recording')
})

test('Qwen3-TTS: a bare config omits every optional key', (t) => {
  const params = createMockedQwenModel()._buildTtsParams()
  for (const key of [
    'qwen3TtsCoremlModelPath',
    'voice',
    'instruct',
    'referenceAudio',
    'referenceText',
    'language',
    'interleaveText',
    'maxReferenceSeconds',
    'repeatPenalty',
    'nCtx',
    'coremlStrict'
  ]) {
    t.absent(params[key], `${key} stays omitted`)
  }
})

test('Qwen3-TTS: a CustomVoice speaker and a VoiceDesign description forward', (t) => {
  const custom = createMockedQwenModel({ extra: { voice: 'ryan', instruct: 'Cheerful.' } })
  t.is(custom._buildTtsParams().voice, 'ryan')
  t.is(custom._buildTtsParams().instruct, 'Cheerful.')
  const alias = createMockedQwenModel({ extra: { voiceName: 'vivian' } })
  t.is(alias._buildTtsParams().voice, 'vivian', 'voiceName is the voice alias')
  const design = createMockedQwenModel({ extra: { instruct: '  A warm low voice.  ' } })
  t.is(design._buildTtsParams().instruct, 'A warm low voice.', 'the instruction is trimmed')
})

test('Qwen3-TTS: constructor guards mirror the native validation', (t) => {
  const cases = [
    [{ voice: 'ryan', referenceAudio: '/abs/a.wav' }, /two speaker sources/],
    [{ referenceText: 'No recording.' }, /referenceText needs a referenceAudio/],
    [{ instruct: { dialect: 'cantonese' } }, /qwen3-tts instruct must be a string/],
    [{ config: { language: 'tlh' } }, /unsupported qwen3-tts language 'tlh'/],
    [{ config: { outputSampleRate: 16000 } }, /must be 24000 for qwen3-tts/],
    [{ temperature: -0.1 }, /temperature must be a finite number >= 0/],
    [{ topK: 0 }, /topK must be an integer >= 1/],
    [{ topP: 0 }, /topP must be in \(0, 1\]/],
    [{ maxFrames: 1.5 }, /maxFrames must be an integer >= 0/],
    [{ repeatPenalty: 0.9 }, /repeatPenalty must be a finite number >= 1/],
    [{ maxReferenceSeconds: 0 }, /maxReferenceSeconds must be an integer >= 1/],
    [{ nCtx: 0 }, /nCtx must be an integer >= 1/],
    [{ seed: -1 }, /seed must be an integer >= 0/],
    [{ threads: 0 }, /threads must be an integer >= 1/],
    [{ interleaveText: 'yes' }, /interleaveText must be a boolean/],
    [{ voice: 7 }, /qwen3-tts voice must be a string/],
    [{ referenceAudio: true }, /qwen3-tts referenceAudio must be a string/],
    ...OUT_OF_INT32_RANGE,
    [{ coremlStrict: true }, /coremlStrict needs a Core ML code predictor/],
    [{ coremlDecoder: true }, /coremlDecoder is parler-only/],
    [{ emotion: 'happy' }, /does not support `emotion`/],
    [{ description: 'A calm voice' }, /parler-only/],
    [{ streamChunkTokens: 4 }, /not supported by the qwen3-tts engine/],
    [{ greedy: true }, /audio8-only/],
    [{ promptText: 'hello' }, /cosyvoice3-only/]
  ]
  for (const [extra, expected] of cases) {
    t.exception(() => createMockedQwenModel({ extra }), expected, JSON.stringify(extra))
  }
  t.exception(
    () =>
      createMockedQwenModel({
        extra: { enhancer: { type: 'lavasr', enhancerPath: '/abs/lavasr.gguf' } }
      }),
    /LavaSR enhancer\/denoiser are not supported with the qwen3-tts engine/
  )
})

test('Qwen3-TTS: the integer knobs reach native unwrapped up to the 32-bit limit', (t) => {
  const model = createMockedQwenModel({
    extra: { maxReferenceSeconds: INT32_MAX, nCtx: INT32_MAX, seed: INT32_MAX, topK: INT32_MAX }
  })
  const params = model._buildTtsParams()
  t.is(params.maxReferenceSeconds, INT32_MAX)
  t.is(params.nCtx, INT32_MAX)
  t.is(params.seed, INT32_MAX)
  t.is(params.topK, INT32_MAX)
})

test('Qwen3-TTS: accepted language spellings and the Core ML predictor', (t) => {
  for (const language of ['auto', 'en', 'English', 'ZH', 'japanese']) {
    t.execution(() => createMockedQwenModel({ extra: { config: { language } } }), language)
  }
  t.execution(() =>
    createMockedQwenModel({
      files: { qwen3TtsModel: TALKER, qwen3TtsCodec: PROJECTOR, qwen3TtsCoreml: PREDICTOR },
      extra: { coremlStrict: true }
    })
  )
  t.is(
    createMockedQwenModel({ extra: { coremlStrict: false } })._buildTtsParams().coremlStrict,
    false
  )
})

test('Qwen3-TTS: its own options are rejected on other engines', (t) => {
  for (const extra of [{ interleaveText: true }, { maxReferenceSeconds: 10 }]) {
    t.exception(
      () =>
        new TTSGgml({
          engine: TTSGgml.ENGINE_SUPERTONIC,
          files: { supertonicModel: './models/supertonic.gguf' },
          ...extra
        }),
      /qwen3-tts-only options \(engine is supertonic\)/
    )
  }
})

test('Qwen3-TTS: per-call voice fields land on the jobData', async (t) => {
  const binding = new RecordingBinding()
  const model = createMockedQwenModel({
    binding,
    extra: { referenceAudio: '/abs/configured.wav', referenceText: 'Configured.' }
  })
  await model.load()

  const preset = await model.run({ input: 'A preset speaker.', voice: 'ryan', instruct: 'Calm.' })
  await preset.await()
  t.is(binding.jobs[0].voice, 'ryan', 'a per-call speaker replaces the configured recording')
  t.is(binding.jobs[0].instruct, 'Calm.')

  const transcript = await model.run({ input: 'Same speaker.', referenceText: 'Corrected.' })
  await transcript.await()
  t.is(
    binding.jobs[1].referenceText,
    'Corrected.',
    'a transcript alone corrects the configured one'
  )
  t.absent(binding.jobs[1].referenceAudio, 'the configured recording is not re-sent')

  const plain = await model.run({ input: 'Plain run.' })
  await plain.await()
  for (const key of ['voice', 'instruct', 'referenceAudio', 'referenceText']) {
    t.absent(binding.jobs[2][key], `no leftover ${key} on a plain run`)
  }
  await model.unload()
})

test('Qwen3-TTS: per-call fields other engines own are rejected before queueing', async (t) => {
  const binding = new RecordingBinding()
  const model = createMockedQwenModel({ binding })
  await model.load()
  const cases = [
    [{ voice: 'ryan', referenceAudio: '/abs/a.wav' }, /two speaker sources/],
    [{ referenceText: 'No recording.' }, /referenceText needs a referenceAudio/],
    [{ instruct: { emotion: 'happy' } }, /qwen3-tts instruct must be a string/],
    [{ voice: 7 }, /qwen3-tts voice must be a string/],
    [{ emotion: 'happy' }, /does not support `emotion`/],
    [{ description: 'A calm voice' }, /parler-only/],
    [{ pitch: 'high' }, /parler-only/],
    [{ steps: 8 }, /moss-sfx-only options/],
    [{ coremlStrict: true }, /must be set in the constructor or reload\(\), not per call/]
  ]
  for (const [fields, expected] of cases) {
    await t.exception(model.run({ input: 'x', ...fields }), expected, JSON.stringify(fields))
  }
  t.is(binding.jobs.length, 0, 'no job queued')
  await model.unload()
})

for (const method of ['runStream', 'runStreaming', 'streamOutput']) {
  test(`Qwen3-TTS: ${method} enables native PCM streaming without changing batch jobs`, async (t) => {
    const binding = new RecordingBinding()
    const model = createMockedQwenModel({ binding })
    await model.load()
    const text = 'The first audio should arrive while the rest is generated.'
    async function* source() {
      yield text
    }
    const response =
      method === 'runStream'
        ? await model.runStream(text)
        : method === 'runStreaming'
          ? await model.runStreaming(source(), { accumulateSentences: false })
          : await model.run({ input: text, streamOutput: true })
    await response.onUpdate(() => {}).await()
    t.ok(binding.jobs.length > 0)
    t.ok(binding.jobs.every((job) => job.streamOutput === true))
    binding.jobs.length = 0
    const batch = await model.run({ input: text })
    await batch.onUpdate(() => {}).await()
    t.is(binding.jobs.length, 1)
    t.absent(binding.jobs[0].streamOutput)
    await model.unload()
  })
}

test('Qwen3-TTS: runStream pins the per-call voice on every chunk', async (t) => {
  const binding = new RecordingBinding()
  const model = createMockedQwenModel({ binding })
  await model.load()
  const r = await model.runStream('First chunk sentence. Second chunk sentence.', {
    maxChunkScalars: 20,
    referenceAudio: '/abs/voice.wav',
    referenceText: 'What the recording says.',
    instruct: 'Whisper.'
  })
  await r.onUpdate(() => {}).await()
  t.ok(binding.jobs.length >= 2, `stream ran multiple jobs (got ${binding.jobs.length})`)
  for (const job of binding.jobs) {
    t.is(job.referenceAudio, '/abs/voice.wav')
    t.is(job.referenceText, 'What the recording says.')
    t.is(job.instruct, 'Whisper.')
  }
  await model.unload()
})

test('Qwen3-TTS: streaming keeps tokensPerSecond on the codec frame grid', async (t) => {
  const model = createMockedQwenModel({ binding: new FrameReportingBinding() })
  await model.load()
  const r = await model.runStream('First chunk sentence. Second chunk sentence.', {
    maxChunkScalars: 20
  })
  await r.onUpdate(() => {}).await()
  const stats = r.stats
  t.ok(stats.generatedFrames > 0, 'the frame count survives the aggregation')
  t.is(stats.tokensPerSecond, stats.generatedFrames / stats.totalTime)
  await model.unload()
})

test('Qwen3-TTS: a sentence stream keeps the Core ML predictor status', async (t) => {
  const model = createMockedQwenModel({
    binding: new StatsReportingBinding({ coremlStatus: COREML_FELL_BACK })
  })
  await model.load()
  const r = await model.runStream('First chunk sentence. Second chunk sentence.', {
    maxChunkScalars: 20
  })
  await r.onUpdate(() => {}).await()
  t.is(r.stats.coremlStatus, COREML_FELL_BACK, 'the last reported status survives the aggregation')
  await model.unload()
})

test('Qwen3-TTS: reload merges the voice, the knobs and coremlStrict', async (t) => {
  const model = createMockedQwenModel({
    files: { qwen3TtsModel: TALKER, qwen3TtsCodec: PROJECTOR, qwen3TtsCoreml: PREDICTOR },
    extra: { voice: 'ryan', temperature: 0.7 }
  })
  await model.load()
  await model.reload({
    referenceAudio: '/abs/voice.wav',
    referenceText: 'What the recording says.',
    instruct: 'Brighter.',
    temperature: 0.5,
    interleaveText: true,
    maxReferenceSeconds: 8,
    coremlStrict: true,
    language: 'de'
  })
  const params = model._buildTtsParams()
  t.absent(params.voice, 'a new recording replaces the preset speaker')
  t.is(params.referenceAudio, '/abs/voice.wav')
  t.is(params.referenceText, 'What the recording says.')
  t.is(params.instruct, 'Brighter.')
  t.is(params.temperature, 0.5)
  t.is(params.interleaveText, true)
  t.is(params.maxReferenceSeconds, 8)
  t.is(params.coremlStrict, true)
  t.is(params.language, 'de')
  await model.unload()
})

test('Qwen3-TTS: a refused reload leaves the instance as it was', async (t) => {
  const model = createMockedQwenModel({
    extra: { referenceAudio: '/abs/alice.wav', temperature: 0.7, config: { language: 'en' } }
  })
  await model.load()
  const before = model._buildTtsParams()
  const refused = [
    [{ voice: 'ryan', referenceAudio: '/abs/bob.wav' }, /two speaker sources/],
    [{ temperature: -1, topK: 10 }, /temperature must be/],
    [{ instruct: { dialect: 'cantonese' } }, /qwen3-tts instruct must be a string/],
    [{ language: 'tlh', topK: 10 }, /unsupported qwen3-tts language/],
    [{ outputSampleRate: 44100 }, /must be 24000 for qwen3-tts/],
    [{ coremlStrict: true }, /coremlStrict needs a Core ML code predictor/],
    [{ coremlDecoder: true }, /parler-only/],
    ...OUT_OF_INT32_RANGE
  ]
  for (const [config, expected] of refused) {
    await t.exception(model.reload(config), expected, JSON.stringify(config))
    t.alike(model._buildTtsParams(), before, 'the refused reload changed nothing')
  }
  await model.unload()
})

test('Qwen3-TTS: a malformed reload voice keeps the configured preset', async (t) => {
  const model = createMockedQwenModel({ extra: { voice: 'ryan' } })
  await model.load()
  for (const voice of [false, 0, null, ['vivian'], { name: 'vivian' }]) {
    await t.exception(
      model.reload({ voice }),
      /reload: qwen3-tts voice must be a string \('' clears it\)/,
      JSON.stringify({ voice })
    )
    t.is(model._buildTtsParams().voice, 'ryan', 'the preset is still configured')
  }
  await t.exception(model.reload({ referenceText: 42 }), /referenceText must be a string/)
  t.is(model._buildTtsParams().voice, 'ryan')

  await model.reload({ voice: '' })
  t.absent(model._buildTtsParams().voice, "'' still clears the preset")
  await model.unload()
})

test('Qwen3-TTS: clearing an unused voice field on reload keeps the active speaker', async (t) => {
  const preset = createMockedQwenModel({ extra: { voice: 'ryan' } })
  await preset.load()
  await preset.reload({ referenceAudio: '' })
  t.is(preset._buildTtsParams().voice, 'ryan', 'the preset survives clearing the unused recording')
  await preset.unload()

  const recording = createMockedQwenModel({
    extra: { referenceAudio: '/abs/alice.wav', referenceText: 'What Alice says.' }
  })
  await recording.load()
  await recording.reload({ voice: '' })
  let params = recording._buildTtsParams()
  t.is(params.referenceAudio, '/abs/alice.wav', 'the recording survives clearing the unused preset')
  t.is(params.referenceText, 'What Alice says.')

  await recording.reload({ referenceAudio: '' })
  params = recording._buildTtsParams()
  t.absent(params.referenceAudio, 'clearing the recording removes it')
  t.absent(params.referenceText, 'and the transcript that described it')
  await recording.unload()
})

test('Qwen3-TTS: runStream checks the voice fields before they are stringified', async (t) => {
  const binding = new RecordingBinding()
  const model = createMockedQwenModel({ binding })
  await model.load()
  const refused = [
    [{ voice: 7 }, /qwen3-tts voice must be a string/],
    [{ referenceAudio: {} }, /qwen3-tts referenceAudio must be a string/],
    [{ referenceText: ['a'] }, /qwen3-tts referenceText must be a string/]
  ]
  for (const [options, expected] of refused) {
    await t.exception(model.runStream('One sentence.', options), expected, JSON.stringify(options))
  }
  t.is(binding.jobs.length, 0, 'nothing was queued')
  await model.unload()
})
