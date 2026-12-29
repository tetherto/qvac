import TTSGgml = require('../../index')
import DefaultTTSGgml, {
  ERR_CODES,
  QvacErrorAddonTTSGgml,
  type RuntimeStats,
  type TTSGgmlOptions,
  type TTSOutputChunk
} from '../../index'
import addonLogging = require('../../addonLogging')
import { splitTtsText, type SplitTtsTextOptions } from '../../lib/textChunker'
import {
  accumulateTextStream,
  type TextStreamAccumulatorOptions
} from '../../lib/textStreamAccumulator'

const options: TTSGgmlOptions = {
  engine: TTSGgml.ENGINE_CHATTERBOX,
  config: { language: 'en', useGPU: false },
  logger: {},
  opts: new Date()
}
const namespaceOptions: TTSGgml.TTSGgmlOptions = options
const coremlPolicy: TTSGgml.LavaSRCoreMLComputeUnits = 'CPU_AND_NE'
const lavasrCoreml: TTSGgml.TTSGgmlOptions = {
  enhancer: {
    type: 'lavasr',
    enhancerPath: '/enhancer.gguf',
    coremlModelPath: '/enhancer.mlmodelc',
    coremlComputeUnits: coremlPolicy
  },
  denoiser: {
    type: 'lavasr',
    denoiserPath: '/denoiser.gguf',
    coremlModelPath: '/denoiser.mlmodelc',
    coremlComputeUnits: 'CPU_AND_GPU'
  }
}
// @ts-expect-error Apple does not expose a GPU_ONLY Core ML policy
const invalidLavasrPolicy: TTSGgml.LavaSRCoreMLComputeUnits = 'GPU_ONLY'
void [lavasrCoreml, invalidLavasrPolicy]
const requireConstructor: typeof TTSGgml = TTSGgml
const defaultConstructor: typeof TTSGgml = DefaultTTSGgml
const model = new TTSGgml(namespaceOptions)
const output: TTSOutputChunk = {
  outputArray: new Int16Array(0)
}
const publicOutputBuffer: Int16Array = output.outputArray
const publicErrorCode: number = ERR_CODES.FAILED_TO_LOAD
const publicErrorConstructor: typeof QvacErrorAddonTTSGgml = QvacErrorAddonTTSGgml
declare const runtimeStats: RuntimeStats
const enhancerBackendDevice: number | undefined = runtimeStats.enhancerBackendDevice
const enhancerBackendId: number | undefined = runtimeStats.enhancerBackendId
type HasPerCallOutputSampleRate = 'outputSampleRate' extends keyof TTSGgml.TTSRunInput
  ? false
  : true
const excludesPerCallOutputSampleRate: HasPerCallOutputSampleRate = true
const publicLogger: object = model.logger
const publicOptions: object = model.opts
const publicAddon: unknown = model.addon
model.logger = {}
model.opts = {}
model.addon = { customAddon: true }
void model.reload({ customRuntimeOption: true })
const chunkOptions: SplitTtsTextOptions = { maxScalars: 100 }
const accumulatorOptions: TextStreamAccumulatorOptions = {
  sentenceDelimiterPreset: 'multilingual'
}

addonLogging.setLogger((_priority, _message) => {})
splitTtsText('Hello.', chunkOptions)
accumulateTextStream(
  (async function* textSource() {
    yield 'Hello.'
  })(),
  accumulatorOptions
)

void [
  requireConstructor,
  defaultConstructor,
  model,
  output,
  publicOutputBuffer,
  publicErrorCode,
  publicErrorConstructor,
  runtimeStats,
  enhancerBackendDevice,
  enhancerBackendId,
  excludesPerCallOutputSampleRate,
  publicLogger,
  publicOptions,
  publicAddon,
  TTSGgml.ENGINE_SUPERTONIC
]

const firstAudioMs: number | undefined = runtimeStats.firstAudioMs
const pocketOutput: TTSGgml.TTSOutputChunk = {
  outputArray: new Int16Array(0),
  chunkIndex: 0,
  isLast: true
}
async function pocketCompletionMetadata(pocket: TTSGgml): Promise<void> {
  const response = await pocket.run({ input: 'Hello from Pocket.' })
  for await (const chunk of response.iterate()) {
    const chunkIndex: number | undefined = chunk.chunkIndex
    const isLast: boolean | undefined = chunk.isLast
    // @ts-expect-error completion metadata is boolean, not a string
    const invalid: string = chunk.isLast
    void [chunkIndex, isLast, invalid]
  }
}
void [firstAudioMs, pocketOutput, pocketCompletionMetadata]

const mossFitWithoutDecoder = {
  engineType: 'moss' as const,
  mossBackbonePath: './moss-tts-delay-f16.gguf',
  promptRows: 128,
  referenceSamples: 0,
  streaming: false
}
const mossFitRequest: TTSGgml.MossFitRequest = {
  ...mossFitWithoutDecoder,
  mossCodecDecoderPath: './moss-codec-decoder-f16.gguf'
}
const mossFitResult: Promise<TTSGgml.TtsFitResult> = TTSGgml.assessFit(mossFitRequest)
// @ts-expect-error assessFit returns a Promise of the result
const mossFitSync: TTSGgml.TtsFitResult = TTSGgml.assessFit(mossFitRequest)
// @ts-expect-error MOSS fit requires a decoder even without reference audio
void TTSGgml.assessFit(mossFitWithoutDecoder)
void [mossFitResult, mossFitSync]

async function readFitRows(): Promise<void> {
  const fit = await TTSGgml.assessFit(mossFitRequest)
  const status: TTSGgml.TtsFitStatus = fit.status
  const rows: TTSGgml.TtsFitDevice[] = fit.devices
  const stats: TTSGgml.TtsFitStats = fit.stats
  void [status, rows, stats]
}
void readFitRows

const mossSfxWorkload = {
  engineType: 'moss-sfx' as const,
  prompt: 'Rain on a tin roof.',
  seconds: 8
}
const mossSfxFitRequest: TTSGgml.MossSoundEffectFitRequest = {
  ...mossSfxWorkload,
  mossSoundEffectPath: './moss-sfx-v2-q8_0.gguf',
  negativePrompt: 'music',
  guidance: 4,
  steps: 20,
  shift: 5
}
const mossSfxFitResult: Promise<TTSGgml.TtsFitResult> = TTSGgml.assessFit(mossSfxFitRequest)
// @ts-expect-error MOSS sound-effect fit requires a model path
void TTSGgml.assessFit(mossSfxWorkload)
const { prompt, ...mossSfxWithoutPrompt } = mossSfxFitRequest
// @ts-expect-error MOSS sound-effect fit requires a prompt
void TTSGgml.assessFit(mossSfxWithoutPrompt)
const { seconds, ...mossSfxWithoutSeconds } = mossSfxFitRequest
// @ts-expect-error MOSS sound-effect fit requires seconds
void TTSGgml.assessFit(mossSfxWithoutSeconds)
void [mossSfxFitResult, prompt, seconds]

const nativeControls: TTSGgml.TTSGgmlOptions[] = [
  { engine: 'moss', nCtx: 8192, maxNewTokens: 4096, textTemperature: 0, audioTopK: 25 },
  { engine: 'parler', coremlDecoder: true, coremlComputeUnits: 'cpu_and_ane', coremlStrict: false },
  {
    engine: 'supertonic',
    config: { backend: 'WebGPU0' },
    precision: 'f16',
    f16Attn: -1,
    voiceStyleTtl: new Float32Array(0),
    voiceStyleDp: [],
    vulkanEnvOverrides: { GGML_VK_DISABLE_GRAPH: '1' }
  },
  { engine: 'cosyvoice3', greedy: false, forceSpeechTokens: [0, 1] }
]
const warmUpCompletion: Promise<void> = model.warmUp('Speech is ready.')
const ownedSpeechTokens: number[] | undefined = output.speechTokenIds
const pocketFitRequest: TTSGgml.PocketFitRequest = {
  engineType: 'pocket',
  pocketFlowModelPath: '/models/pocket/flow-lm.gguf',
  pocketMimiModelPath: '/models/pocket/mimi.gguf',
  pocketFrontendPath: '/models/pocket/frontend.json',
  text: 'Project this sentence.',
  backend: 'MTL0',
  memoryBudgetBytes: 1024
}
const pocketFitResult: Promise<TTSGgml.TtsFitResult> = TTSGgml.assessFit(pocketFitRequest)
void [nativeControls, warmUpCompletion, ownedSpeechTokens, pocketFitResult]

const parlerCoremlOptions: TTSGgmlOptions = {
  engine: 'parler',
  coremlDecoder: false,
  coremlComputeUnits: 'cpu_and_ane',
  coremlStrict: false
}
const invalidParlerCoremlOptions: TTSGgmlOptions = {
  // @ts-expect-error compute units have a finite public vocabulary
  coremlComputeUnits: 'ane',
  // @ts-expect-error explicit boolean required
  coremlStrict: 'false'
}
const parlerFit: TTSGgml.ParlerFitRequest = {
  engineType: 'parler',
  parlerModelPath: './parler.gguf',
  coremlDecoder: false
}
const decoderSidecarLoaded: number | undefined = runtimeStats.decoderSidecarLoaded
const dacSidecarLoaded: number | undefined = runtimeStats.dacSidecarLoaded
const decoderOnCoreml: number | undefined = runtimeStats.decoderOnCoreml
const dacOnCoreml: number | undefined = runtimeStats.dacOnCoreml
type CoremlNotPerJob<T> =
  Extract<keyof T, 'coremlDecoder' | 'coremlComputeUnits' | 'coremlStrict'> extends never
    ? true
    : false
const coremlNotPerRun: CoremlNotPerJob<TTSGgml.TTSRunInput> = true
const coremlNotPerStream: CoremlNotPerJob<TTSGgml.SentenceStreamOptions> = true
const coremlNotPerTextStream: CoremlNotPerJob<TTSGgml.RunStreamingOptions> = true
void [
  parlerCoremlOptions,
  invalidParlerCoremlOptions,
  parlerFit,
  decoderSidecarLoaded,
  dacSidecarLoaded,
  decoderOnCoreml,
  dacOnCoreml,
  coremlNotPerRun,
  coremlNotPerStream,
  coremlNotPerTextStream
]

const coremlDrained: Promise<boolean> = TTSGgml.coremlShutdownForExit(5000)
// @ts-expect-error coremlShutdownForExit takes a timeout in milliseconds
void TTSGgml.coremlShutdownForExit()
void coremlDrained
