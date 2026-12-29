import {
  AudioEditOperationType,
  AudioGen,
  ENGINE_MINIMAX,
  ERR_CODES,
  QvacErrorAudioGen,
  RepaintMode,
  assessFit,
  detectEngineType,
  type AudioGenEngine,
  type AudiogenFitDevice,
  type AudiogenFitRequest,
  type AudiogenFitResult,
  type AudiogenFitStats,
  type AudiogenFitStatus,
  type AudiogenGenerationMetadata,
  type AudiogenMinimaxDevice,
  type AudiogenMinimaxCoreMLComputeUnits,
  type AudiogenOutputChunk,
  type AudiogenStats,
  type AudiogenCoremlConfig,
  type AudiogenCoremlGroupResult,
  type AudiogenCoremlOptions,
  type AudiogenCoremlStatus,
  type AudiogenFitCoreml,
  type AudiogenVaeBackend
} from '../../index'

type InvalidEngineIsAllowed = 'invalid-engine' extends Parameters<typeof detectEngineType>[1]
  ? true
  : false

const audioGen = new AudioGen()
const errorCode: number = ERR_CODES.INVALID_INPUT
const errorConstructor: typeof QvacErrorAudioGen = QvacErrorAudioGen
const engine: AudioGenEngine = ENGINE_MINIMAX
const invalidEngineIsAllowed: InvalidEngineIsAllowed = false
const minimax = new AudioGen({
  engine,
  files: {
    lmModel: '/models/mm3-lm.gguf',
    synthModel: '/models/mm3-synth.gguf'
  }
})
const output: AudiogenOutputChunk = {
  outputArray: new Int16Array(0),
  sampleRate: 48000,
  channels: 2
}
const editSession = audioGen
  .edit({
    pcm: new Int16Array([0, 0]),
    sampleRate: 48000,
    channels: 2
  })
  .edit({
    from: { caption: 'original pop' },
    to: { caption: 'guitar pop-rock' }
  })
  .repaint({
    caption: 'analog synth solo',
    start: 0,
    end: 1,
    mode: RepaintMode.Balanced
  })
const operationType: AudioEditOperationType = AudioEditOperationType.FlowEdit
const editResponse = editSession.run({
  seed: 22883,
  referenceAudio: new Float32Array(2),
  vocalLanguage: 'en',
  bpm: 120,
  keyscale: 'C major',
  timesignature: '4/4',
  augmentCaptionWithMetadata: true,
  dcwEnabled: false,
  dcwScaler: 0.05,
  dcwHighScaler: 0.02,
  inferenceSteps: 8,
  shift: 3
})
const device: AudiogenMinimaxDevice = 'gpu'
const strictMinimax = new AudioGen({
  engine: ENGINE_MINIMAX,
  files: { modelDir: '/models/minimax' },
  config: { device }
})
const perRunSchedule = audioGen.run('lo-fi', { inferenceSteps: 12, shift: 2.5 })
const minimaxFit: AudiogenFitRequest = {
  engine: ENGINE_MINIMAX,
  lmPath: '/models/mm3-lm.gguf',
  synthPath: '/models/mm3-synth.gguf',
  device,
  maxFrames: 300,
  promptTokens: 900
}
const pendingFit: Promise<AudiogenFitResult> = assessFit(minimaxFit)
async function minimaxVerdict(): Promise<AudiogenFitStatus> {
  return (await assessFit(minimaxFit)).status
}
// @ts-expect-error assessFit returns a Promise of the result.
const unawaitedVerdict: AudiogenFitStatus = assessFit(minimaxFit).status
async function minimaxRows(): Promise<AudiogenFitDevice[]> {
  const fit = await assessFit(minimaxFit)
  const stats: AudiogenFitStats = fit.stats
  void stats
  return fit.devices
}
function readMetadata(stats: AudiogenStats): number | undefined {
  const metadata: AudiogenGenerationMetadata | undefined = stats.metadata
  return metadata === undefined
    ? stats.emittedFrames
    : metadata.seed + metadata.beatsPerBar + metadata.codeFrames
}

void audioGen
void errorCode
void errorConstructor
void minimax
void output
void invalidEngineIsAllowed
void editSession
void editResponse
void strictMinimax
void perRunSchedule
void pendingFit
void minimaxVerdict
void minimaxRows
void unawaitedVerdict
void readMetadata
void operationType

const coremlUnits: AudiogenMinimaxCoreMLComputeUnits = 'CPU_AND_NE'
const coremlMinimax = new AudioGen({
  engine: ENGINE_MINIMAX,
  files: { modelDir: '/models/minimax' },
  config: { coremlProfileDir: '/models/coreml', coremlComputeUnits: coremlUnits }
})
void coremlMinimax
// @ts-expect-error Apple does not offer a GPU_ONLY Core ML policy
const invalidCoreML: AudiogenMinimaxCoreMLComputeUnits = 'GPU_ONLY'
void invalidCoreML

const selectedAcestep = new AudioGen({
  files: { modelDir: '/models/acestep' },
  config: { backend: 'CPU', lmBackend: 'WebGPU', dumpStagesDir: '/existing/dumps' }
})
const selectedFit: Promise<AudiogenFitResult> = assessFit({
  modelsDir: '/models/acestep',
  backend: 'CPU',
  lmBackend: 'WebGPU'
})
const conditionerMinimax = new AudioGen({
  engine: ENGINE_MINIMAX,
  files: { modelDir: '/models/minimax' },
  config: { coremlConditionerPath: '/models/conditioner.mlmodelc', device: 'gpu' }
})
const conditionerFit: Promise<AudiogenFitResult> = assessFit({
  engine: ENGINE_MINIMAX,
  coremlConditionerPath: '/models/conditioner.mlmodelc'
})
void selectedAcestep
void selectedFit
void conditionerMinimax
void conditionerFit

const coremlOptions: AudiogenCoremlOptions = {
  coremlUse: 'require',
  coremlGenerate: 'background',
  coremlWait: 'construct',
  coremlPrewarm: 'all',
  coremlComputeUnits: 'cpu_and_ane',
  coremlStrictWaitMs: 0,
  coremlMemoryBudgetBytes: 1024,
  coremlMemoryDegrade: false
}
const generatedAcestep = new AudioGen({
  files: { modelDir: '/models/acestep' },
  config: { coreml: true, coremlCache: '/cache/coreml', ...coremlOptions }
})
const ggmlOnlyAcestep = new AudioGen({
  files: { modelDir: '/models/acestep' },
  config: { coreml: false }
})
// @ts-expect-error compute units use the engine's lower-case vocabulary
const invalidAcestepUnits: AudiogenCoremlOptions = { coremlComputeUnits: 'CPU_AND_NE' }
// @ts-expect-error the advanced options are flat keys, not a coreml object
const nestedCoreml: AudiogenCoremlConfig = { coreml: { coremlWait: 'call' } }
async function coremlReport(): Promise<[AudiogenCoremlStatus | null, AudiogenCoremlGroupResult | null]> {
  return [await generatedAcestep.getCoremlStatus(), await generatedAcestep.getCoremlConstruction()]
}
function vaeOf(stats: AudiogenStats): [AudiogenVaeBackend | undefined, boolean | undefined] {
  return [stats.vaeBackend, stats.coremlPending]
}
async function coremlFit(): Promise<AudiogenFitCoreml | undefined> {
  const fit = await assessFit({
    modelsDir: '/models/acestep',
    coreml: true,
    coremlCache: '/cache/coreml',
    coremlMemoryBudgetBytes: 1024
  })
  return fit.coreml
}
void generatedAcestep
void ggmlOnlyAcestep
void invalidAcestepUnits
void nestedCoreml
void coremlReport
void vaeOf
void coremlFit
