import type { Step, TestDefinition } from '@qvac/test-suite'

type ParakeetDependency =
  | 'parakeet-tdt'
  | 'parakeet-ctc'
  | 'parakeet-sortformer'
  | 'parakeet-indic-conformer'
  | 'parakeet-unified'
  | 'parakeet-transcribepsy'
  | 'parakeet-transcribepsy-windowed'
  | 'parakeet-transcribepsy-coreml'
  | 'parakeet-transcribepsy-eu'
  | 'parakeet-transcribepsy-eu-en'
  | 'parakeet-transcribepsy2'
  | 'parakeet-transcribepsy2-0-6b'

/**
 * One parakeet transcription. Same shape as the whisper ones; the difference is which model the
 * test names, which the resource key already says.
 */
const parakeetSteps = (dependency: string): Step[] => [
  { useModel: { deps: [dependency], as: 'model' } },
  { asset: { kind: 'audio', file: '$params.audioFileName', form: 'path', as: 'audio' } },
  {
    call: {
      method: 'transcribe',
      params: { modelId: '$model', audioChunk: '$audio' },
      as: 'run'
    }
  },
  { project: { from: '$run', path: 'text', as: 'text' } },
  { assert: { on: '$text', use: 'expectation' } }
]

/** A parakeet call the test expects to be refused. */
const parakeetRejects = (dependency: string): Step[] => [
  { useModel: { deps: [dependency], as: 'model' } },
  { asset: { kind: 'audio', file: '$params.audioFileName', form: 'path', as: 'audio' } },
  {
    callError: {
      method: 'transcribe',
      params: { modelId: '$model', audioChunk: '$audio' },
      as: 'err'
    }
  },
  { project: { from: '$err', path: 'message', as: 'message' } },
  { assert: { on: '$message', use: 'expectation' } }
]

/** A metadata transcription. */
const parakeetMetadataSteps = (dependency: string): Step[] => [
  { useModel: { deps: [dependency], as: 'model' } },
  { asset: { kind: 'audio', file: '$params.audioFileName', form: 'path', as: 'audio' } },
  {
    call: {
      method: 'transcribe',
      params: { modelId: '$model', audioChunk: '$audio', metadata: true },
      as: 'run'
    }
  },
  { project: { from: '$run', path: 'segments', as: 'segments' } },
  {
    assert: {
      on: '$segments',
      named: 'transcriptSegmentsShape',
      with: { flags: ['isEndOfTurn', 'startsWord'] }
    }
  }
]

const createParakeetTest = (
  testId: string,
  dependency: ParakeetDependency,
  audioFileName: string,
  expectation:
    | { validation: 'contains-all' | 'contains-any'; contains: string[] }
    | { validation: 'regex'; pattern: string }
    | { validation: 'type'; expectedType: 'string' | 'number' | 'array' }
    | { validation: 'throws-error'; errorContains: string },
  estimatedDurationMs: number = 60000,
  suites?: string[]
): TestDefinition => ({
  testId,
  params: { audioFileName },
  expectation,
  ...(suites && { suites }),
  metadata: {
    category: 'parakeet',
    dependency,
    estimatedDurationMs
  }
})

// ── TDT INT8 tests ────────────────────────────────────────────────────────────
// Parakeet TDT 0.6B INT8 — multilingual speech-to-text

export const parakeetTdtWav = createParakeetTest(
  'parakeet-tdt-wav',
  'parakeet-tdt',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000, // download ~700 MB
  ['smoke']
)

export const parakeetTdtMp3 = createParakeetTest(
  'parakeet-tdt-mp3',
  'parakeet-tdt',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

export const parakeetTdtM4a = createParakeetTest(
  'parakeet-tdt-m4a',
  'parakeet-tdt',
  'transcription-short-m4a.m4a',
  { validation: 'contains-all', contains: ['test'] },
  120000
)

export const parakeetTdtSilence = createParakeetTest(
  'parakeet-tdt-silence',
  'parakeet-tdt',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Multi-segment: audio longer than a single processing chunk
export const parakeetTdtMultiSegment = createParakeetTest(
  'parakeet-tdt-multi-segment',
  'parakeet-tdt',
  'diarization-sample-16k.wav',
  { validation: 'type', expectedType: 'string' },
  180000
)

// Music-only MP3 with cover art: the decoder skips the picture stream
export const parakeetTdtMusic = createParakeetTest(
  'parakeet-tdt-music',
  'parakeet-tdt',
  'only-music.mp3',
  { validation: 'type', expectedType: 'string' },
  60000
)

// Corrupted WAV — decoder throws a codec-level error
export const parakeetTdtCorruptedWav = createParakeetTest(
  'parakeet-tdt-corrupted-wav',
  'parakeet-tdt',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000,
  ['smoke']
)

// ── CTC tests ─────────────────────────────────────────────────────────────────
// Parakeet CTC FP32 — faster inference, no punctuation/capitalisation

export const parakeetCtcWav = createParakeetTest(
  'parakeet-ctc-wav',
  'parakeet-ctc',
  'transcription-short-wav.wav',
  { validation: 'type', expectedType: 'string' },
  600000 // CTC model download
)

export const parakeetCtcMp3 = createParakeetTest(
  'parakeet-ctc-mp3',
  'parakeet-ctc',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  200000,
  ['smoke']
)

export const parakeetCtcSilence = createParakeetTest(
  'parakeet-ctc-silence',
  'parakeet-ctc',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Corrupted WAV on CTC path
export const parakeetCtcCorruptedWav = createParakeetTest(
  'parakeet-ctc-corrupted-wav',
  'parakeet-ctc',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

// ── Unified RNN-T tests ───────────────────────────────────────────────────────
// Parakeet Unified 0.6B — English batch + low-latency streaming from one
// checkpoint (standard RNN-T with punctuation and capitalization). The engine
// auto-detects the model type from the GGUF metadata.

export const parakeetUnifiedWav = createParakeetTest(
  'parakeet-unified-wav',
  'parakeet-unified',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000, // download ~400 MB (q4_0)
  ['smoke']
)

// iOS-only: verifies that the registry GGUF and all five Core ML bundle
// components land together in the device's cache before batch inference.
export const parakeetUnifiedCoremlIos: TestDefinition = {
  testId: 'parakeet-unified-coreml-ios',
  params: { audioFileName: 'transcription-short-wav.wav' },
  expectation: { validation: 'contains-all', contains: ['test', 'automation'] },
  metadata: {
    category: 'parakeet',
    dependency: 'parakeet-unified',
    estimatedDurationMs: 300000
  }
}

export const parakeetUnifiedMp3 = createParakeetTest(
  'parakeet-unified-mp3',
  'parakeet-unified',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

export const parakeetUnifiedSilence = createParakeetTest(
  'parakeet-unified-silence',
  'parakeet-unified',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Corrupted WAV on the Unified path
export const parakeetUnifiedCorruptedWav = createParakeetTest(
  'parakeet-unified-corrupted-wav',
  'parakeet-unified',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

// ── TranscribePsy tests ───────────────────────────────────────────────────────
// TranscribePsy-250M-EU-sub: a 254M Parakeet-TDT distilled for Dutch, English,
// French, German, Italian, Polish, Portuguese and Spanish, published by QVAC on
// Hugging Face. It loads as a TDT model and detects the language itself; long
// recordings are encoded in the 60 s / 25 % windows the model recommends.

export const parakeetTranscribePsyWav = createParakeetTest(
  'parakeet-transcribepsy-wav',
  'parakeet-transcribepsy',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000, // download ~305 MB
  ['smoke']
)

export const parakeetTranscribePsyMp3 = createParakeetTest(
  'parakeet-transcribepsy-mp3',
  'parakeet-transcribepsy',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

export const parakeetTranscribePsySilence = createParakeetTest(
  'parakeet-transcribepsy-silence',
  'parakeet-transcribepsy',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Corrupted WAV on the TranscribePsy path
export const parakeetTranscribePsyCorruptedWav = createParakeetTest(
  'parakeet-transcribepsy-corrupted-wav',
  'parakeet-transcribepsy',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

// Explicit long-form windows: the resource loads the same GGUF with 15 s
// windows and 1.28 s of context, so the 17 s fixture is encoded as two windows
// and the transcript still carries the words that straddle them.
export const parakeetTranscribePsyWindowed = createParakeetTest(
  'parakeet-transcribepsy-windowed',
  'parakeet-transcribepsy-windowed',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

// macOS / iOS only: the Core ML distribution is an encoder-less GGUF whose
// encoder and decoder bundles the loader stages beside it, and the batch run
// has to report that its encoder ran on Core ML rather than on ggml.
export const parakeetTranscribePsyCoremlWav: TestDefinition = {
  testId: 'parakeet-transcribepsy-coreml-wav',
  params: { audioFileName: 'transcription-short-wav.wav' },
  expectation: { validation: 'contains-all', contains: ['test', 'automation'] },
  metadata: {
    category: 'parakeet',
    dependency: 'parakeet-transcribepsy-coreml',
    estimatedDurationMs: 300000
  },
  steps: [
    ...parakeetSteps('parakeet-transcribepsy-coreml'),
    { project: { from: '$run', path: 'stats.encoderUsedCoreml', as: 'encoderUsedCoreml' } },
    { assert: { on: '$encoderUsedCoreml', named: 'valueIn', with: { values: [1] } } }
  ]
}

// ── TranscribePsy EU tests ────────────────────────────────────────────────────
// TranscribePsy-250M-EU: the full 25-language model, one GGUF with its CAFE
// language adapters and gate embedded, published from the S3 registry. It runs
// on ggml on every platform, and on macOS and iOS the loader also stages its
// shared-weight Core ML encoder and decoder. Without `language` the gate
// routes each recording itself; the English fixtures must come out the same on
// the automatic route and on the English trunk picked explicitly.

export const parakeetTranscribePsyEuWav = createParakeetTest(
  'parakeet-transcribepsy-eu-wav',
  'parakeet-transcribepsy-eu',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000, // download ~307 MB
  ['smoke']
)

export const parakeetTranscribePsyEuMp3 = createParakeetTest(
  'parakeet-transcribepsy-eu-mp3',
  'parakeet-transcribepsy-eu',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

export const parakeetTranscribePsyEuSilence = createParakeetTest(
  'parakeet-transcribepsy-eu-silence',
  'parakeet-transcribepsy-eu',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Corrupted WAV on the TranscribePsy EU path
export const parakeetTranscribePsyEuCorruptedWav = createParakeetTest(
  'parakeet-transcribepsy-eu-corrupted-wav',
  'parakeet-transcribepsy-eu',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

// A German clip on the automatic route: the gate has to pick the non-English
// adapters, which is what the full model adds over EU-sub. The fixture is a
// native speaker reading "Deutschland ist ein bundesstaatlich verfasstes Land
// in Mitteleuropa, das aus den 16 deutschen Ländern gebildet wird." (Wikimedia
// Commons, File:DE-Deutschland-sentence-Labtec-AM-232-external-mic.flac by
// MartinThoma, CC0; resampled to 16 kHz mono); any one of its distinctive
// words in the transcript shows the adapters decoded German.
export const parakeetTranscribePsyEuDeWav = createParakeetTest(
  'parakeet-transcribepsy-eu-de-wav',
  'parakeet-transcribepsy-eu',
  'transcription-short-de.wav',
  {
    validation: 'contains-any',
    contains: ['deutschland', 'mitteleuropa', 'bundesstaatlich', 'ländern', 'land']
  },
  120000
)

// `language: "en"` skips the gate and decodes on the English trunk; the
// resource loads the same GGUF with that route pinned.
export const parakeetTranscribePsyEuEnWav = createParakeetTest(
  'parakeet-transcribepsy-eu-en-wav',
  'parakeet-transcribepsy-eu-en',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

// macOS 15 / iOS 18 or later: the same constant stages the model's own
// shared-weight Core ML encoder and its decoder, and the batch run has to
// report that it encoded on Core ML rather than on ggml.
export const parakeetTranscribePsyEuCoremlWav: TestDefinition = {
  testId: 'parakeet-transcribepsy-eu-coreml-wav',
  params: { audioFileName: 'transcription-short-wav.wav' },
  expectation: { validation: 'contains-all', contains: ['test', 'automation'] },
  metadata: {
    category: 'parakeet',
    dependency: 'parakeet-transcribepsy-eu',
    estimatedDurationMs: 300000
  },
  steps: [
    ...parakeetSteps('parakeet-transcribepsy-eu'),
    { project: { from: '$run', path: 'stats.encoderUsedCoreml', as: 'encoderUsedCoreml' } },
    { assert: { on: '$encoderUsedCoreml', named: 'valueIn', with: { values: [1] } } }
  ]
}

// ── TranscribePsy 2 tests ─────────────────────────────────────────────────────
// TranscribePsy2-250M-EU-sub (the same eight languages and size as the first
// EU-sub, with lower word error rates) and TranscribePsy2-0.6B (the 25
// languages of Parakeet TDT 0.6B v3), published by QVAC as GGUFs on Hugging
// Face. Both load as TDT models with no language to set; long recordings use
// the 60 s / 25 % windows the models recommend. On macOS and iOS the loader
// also stages each model's encoder and decoder Core ML bundles from the
// registry. The German fixture is the one the TranscribePsy EU tests use.

export const parakeetTranscribePsy2Wav = createParakeetTest(
  'parakeet-transcribepsy2-wav',
  'parakeet-transcribepsy2',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000, // download ~305 MB
  ['smoke']
)

export const parakeetTranscribePsy2Mp3 = createParakeetTest(
  'parakeet-transcribepsy2-mp3',
  'parakeet-transcribepsy2',
  'transcription-short-mp3.mp3',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  120000
)

export const parakeetTranscribePsy2Silence = createParakeetTest(
  'parakeet-transcribepsy2-silence',
  'parakeet-transcribepsy2',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

// Corrupted WAV on the TranscribePsy 2 path
export const parakeetTranscribePsy2CorruptedWav = createParakeetTest(
  'parakeet-transcribepsy2-corrupted-wav',
  'parakeet-transcribepsy2',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

export const parakeetTranscribePsy2DeWav = createParakeetTest(
  'parakeet-transcribepsy2-de-wav',
  'parakeet-transcribepsy2',
  'transcription-short-de.wav',
  {
    validation: 'contains-any',
    contains: ['deutschland', 'mitteleuropa', 'bundesstaatlich', 'ländern', 'land']
  },
  120000
)

export const parakeetTranscribePsy2Large = createParakeetTest(
  'parakeet-transcribepsy2-0-6b-wav',
  'parakeet-transcribepsy2-0-6b',
  'transcription-short-wav.wav',
  { validation: 'contains-all', contains: ['test', 'automation'] },
  300000 // download ~516 MB
)

export const parakeetTranscribePsy2LargeDeWav = createParakeetTest(
  'parakeet-transcribepsy2-0-6b-de-wav',
  'parakeet-transcribepsy2-0-6b',
  'transcription-short-de.wav',
  {
    validation: 'contains-any',
    contains: ['deutschland', 'mitteleuropa', 'bundesstaatlich', 'ländern', 'land']
  },
  120000
)

// macOS / iOS only: the EU-sub GGUF with its Core ML bundles staged beside it,
// and the batch run has to report that it encoded on Core ML rather than on
// ggml. On macOS the bundles load in the background and a call runs on ggml
// until they are ready, so a first call checks the transcript only.
const [usePsy2, psy2Audio, ...psy2Run] = parakeetSteps('parakeet-transcribepsy2')

export const parakeetTranscribePsy2CoremlWav: TestDefinition = {
  testId: 'parakeet-transcribepsy2-coreml-wav',
  params: { audioFileName: 'transcription-short-wav.wav' },
  expectation: { validation: 'contains-all', contains: ['test', 'automation'] },
  metadata: {
    category: 'parakeet',
    dependency: 'parakeet-transcribepsy2',
    estimatedDurationMs: 300000
  },
  steps: [
    usePsy2,
    psy2Audio,
    {
      call: {
        method: 'transcribe',
        params: { modelId: '$model', audioChunk: '$audio' },
        as: 'firstRun'
      }
    },
    { project: { from: '$firstRun', path: 'text', as: 'firstText' } },
    { assert: { on: '$firstText', use: 'expectation' } },
    ...psy2Run,
    { project: { from: '$run', path: 'stats.encoderUsedCoreml', as: 'encoderUsedCoreml' } },
    { assert: { on: '$encoderUsedCoreml', named: 'valueIn', with: { values: [1] } } }
  ]
}

// ── Indic Conformer CTC (desktop-only) ────────────────────────────────────────
// Multilingual CTC with a required `modelConfig.language` mask. Happy path
// uses the asr-ggml Hindi sample (`sample_hi.raw` wrapped as WAV) and asserts
// Devanagari rather than a brittle token list. Not tagged smoke: mobile is
// skipped, and smoke must be stable on both desktop and mobile.

export const parakeetIndicConformerHi = createParakeetTest(
  'parakeet-indic-conformer-hi',
  'parakeet-indic-conformer',
  'sample-hi.wav',
  { validation: 'regex', pattern: '[\\u0900-\\u097F]' },
  600000
)

export const parakeetIndicConformerSilence = createParakeetTest(
  'parakeet-indic-conformer-silence',
  'parakeet-indic-conformer',
  'silence.m4a',
  { validation: 'type', expectedType: 'string' },
  120000
)

export const parakeetIndicConformerCorruptedWav = createParakeetTest(
  'parakeet-indic-conformer-corrupted-wav',
  'parakeet-indic-conformer',
  'corrupted-wav.wav',
  { validation: 'throws-error', errorContains: '' },
  60000
)

// ── Sortformer v2.1 (diarization) tests ───────────────────────────────────────
// Batch `transcribe` on PARAKEET_SORTFORMER_4SPK_V2_1_Q8_0 — expect "Speaker …"

export const parakeetSortformerSingle = createParakeetTest(
  'parakeet-sortformer-single',
  'parakeet-sortformer',
  'diarization-sample-16k.wav',
  { validation: 'contains-any', contains: ['Speaker'] },
  600000, // Sortformer model download
  ['smoke']
)

export const parakeetSortformerTwoSpeakers = createParakeetTest(
  'parakeet-sortformer-two-speakers',
  'parakeet-sortformer',
  'two-speakers-16k.wav',
  { validation: 'contains-any', contains: ['Speaker'] },
  180000
)

// Per-segment metadata: the executor validates the segment shape and the
// parakeet-only `isEndOfTurn` / `startsWord` flags, so the expectation here
// is only the pass-through.
export const parakeetTdtMetadata: TestDefinition = {
  testId: 'parakeet-tdt-metadata',
  params: { audioFileName: 'transcription-short-wav.wav', metadata: true },
  expectation: { validation: 'function', fn: () => true },
  metadata: { category: 'parakeet', dependency: 'parakeet-tdt', estimatedDurationMs: 30000 }
}

export const parakeetTdtTests = [
  parakeetTdtWav,
  parakeetTdtMp3,
  parakeetTdtM4a,
  parakeetTdtSilence,
  parakeetTdtMultiSegment,
  parakeetTdtMusic,
  parakeetTdtCorruptedWav,
  parakeetTdtMetadata
]

export const parakeetCtcTests = [
  parakeetCtcWav,
  parakeetCtcMp3,
  parakeetCtcSilence,
  parakeetCtcCorruptedWav
]

export const parakeetUnifiedTests = [
  parakeetUnifiedWav,
  parakeetUnifiedCoremlIos,
  parakeetUnifiedMp3,
  parakeetUnifiedSilence,
  parakeetUnifiedCorruptedWav
]

export const parakeetTranscribePsyTests = [
  parakeetTranscribePsyWav,
  parakeetTranscribePsyMp3,
  parakeetTranscribePsySilence,
  parakeetTranscribePsyCorruptedWav,
  parakeetTranscribePsyWindowed,
  parakeetTranscribePsyCoremlWav
]

export const parakeetTranscribePsyEuTests = [
  parakeetTranscribePsyEuWav,
  parakeetTranscribePsyEuMp3,
  parakeetTranscribePsyEuSilence,
  parakeetTranscribePsyEuCorruptedWav,
  parakeetTranscribePsyEuDeWav,
  parakeetTranscribePsyEuEnWav,
  parakeetTranscribePsyEuCoremlWav
]

export const parakeetTranscribePsy2Tests = [
  parakeetTranscribePsy2Wav,
  parakeetTranscribePsy2Mp3,
  parakeetTranscribePsy2Silence,
  parakeetTranscribePsy2CorruptedWav,
  parakeetTranscribePsy2DeWav,
  parakeetTranscribePsy2Large,
  parakeetTranscribePsy2LargeDeWav,
  parakeetTranscribePsy2CoremlWav
]

export const parakeetIndicConformerTests = [
  parakeetIndicConformerHi,
  parakeetIndicConformerSilence,
  parakeetIndicConformerCorruptedWav
]

export const parakeetSortformerTests = [parakeetSortformerSingle, parakeetSortformerTwoSpeakers]

export const parakeetTests = [
  ...parakeetTdtTests,
  ...parakeetCtcTests,
  ...parakeetUnifiedTests,
  ...parakeetTranscribePsyTests,
  ...parakeetTranscribePsyEuTests,
  ...parakeetTranscribePsy2Tests,
  ...parakeetIndicConformerTests,
  ...parakeetSortformerTests
]

/**
 * Attach a body to every parakeet definition, branching exactly where the executor branched:
 * metadata mode returns segments instead of a transcript, and a `throws-error` expectation asserts
 * on the refusal instead of a result.
 */
for (const test of parakeetTests) {
  if (test.steps) continue
  const dependency = String(test.metadata?.dependency ?? 'parakeet-tdt')
  if ((test.params as { metadata?: boolean }).metadata === true) {
    test.steps = parakeetMetadataSteps(dependency)
    continue
  }
  test.steps =
    test.expectation.validation === 'throws-error'
      ? parakeetRejects(dependency)
      : parakeetSteps(dependency)
}
