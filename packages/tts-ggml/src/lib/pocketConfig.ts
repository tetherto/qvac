import path from 'bare-path'
import type { TTSConfigurationParams } from '../tts'
import { resolveFabricOptions, validateBackendOption } from './fabricOptions'

interface PocketFiles {
  modelDir?: string
  pocketFlowModel?: string
  pocketMimiModel?: string
  pocketFrontend?: string
  pocketVoice?: string
}

type PocketOptions = Record<string, unknown>
const DEFAULT_SAMPLING_STEPS = 1
const UNSUPPORTED_OPTIONS = [
  'voice',
  'voiceName',
  'voiceDir',
  'speed',
  'noiseNpyPath',
  'kvCacheType',
  'streamChunkTokens',
  'streamFirstChunkTokens',
  'cfmSteps',
  'cfgRate',
  'streamLeftContextTokens',
  'promptText',
  'referenceText',
  'instruct',
  'description',
  'voiceDescription',
  'emotion',
  'pace',
  'pitch',
  'expressivity',
  'noise',
  'reverb',
  'quality',
  'greedy',
  'topK',
  'topP',
  'maxFrames',
  'minNewTokens',
  'normalizeNumbers',
  'coremlDecoder',
  'coremlStrict',
  'coreml',
  'coremlCache',
  'coremlUse',
  'coremlGenerate',
  'coremlWait',
  'coremlComputeUnits',
  'coremlPrewarm',
  'coremlStrictWaitMs',
  'coremlMemoryBudgetBytes',
  'enhancer',
  'denoiser'
]
const NUMERIC_OPTIONS: Record<string, [number, number, boolean?]> = {
  threads: [1, 1024],
  nCtx: [1, 8192],
  maxTokens: [1, 1024],
  steps: [1, 64],
  framesAfterEos: [-1, 100],
  seed: [0, 4294967295],
  temperature: [0, 10, false],
  noiseClamp: [0, 3.402823466e38, false],
  eosThreshold: [-3.402823466e38, 3.402823466e38, false],
  outputSampleRate: [8000, 192000]
}

function resolveAsset(root: string | undefined, value: string | undefined, name: string): string {
  return value || (root ? path.join(root, name) : '')
}

function resolveModelFiles(files: PocketFiles, options: PocketOptions): TTSConfigurationParams {
  return {
    engineType: 'pocket',
    pocketFlowModelPath: resolveAsset(files.modelDir, files.pocketFlowModel, 'flow-lm.gguf'),
    pocketMimiModelPath: resolveAsset(files.modelDir, files.pocketMimiModel, 'mimi.gguf'),
    pocketFrontendPath: resolveAsset(files.modelDir, files.pocketFrontend, 'frontend.json'),
    pocketVoicePath:
      files.pocketVoice ||
      (options.referenceAudio ? '' : resolveAsset(files.modelDir, undefined, 'voice.gguf')),
    referenceAudio: typeof options.referenceAudio === 'string' ? options.referenceAudio : '',
    language: 'en',
    useGPU: false,
    steps: DEFAULT_SAMPLING_STEPS
  }
}

function validateEngineOptions(options: PocketOptions, config: PocketOptions): void {
  resolveFabricOptions('pocket', options)
  validateBackendOption('pocket', config.backend)
  if (config.useGPU !== undefined && typeof config.useGPU !== 'boolean')
    throw new Error('Pocket useGPU must be a boolean')
  if (options.nGpuLayers !== undefined &&
      (typeof options.nGpuLayers !== 'number' || !Number.isInteger(options.nGpuLayers) ||
       options.nGpuLayers < -2147483648 || options.nGpuLayers > 2147483647))
    throw new Error('Pocket nGpuLayers must be a 32-bit integer')
  if (typeof config.useGPU === 'boolean' && typeof options.nGpuLayers === 'number' &&
      config.useGPU !== (options.nGpuLayers !== 0))
    throw new Error('Pocket useGPU conflicts with nGpuLayers')
  if (options.referenceAudio !== undefined && typeof options.referenceAudio !== 'string')
    throw new Error('Pocket referenceAudio must be a path string')
  if (config.language !== undefined && config.language !== 'en')
    throw new Error('Pocket currently supports English (en) only')
  if (
    options.steps !== undefined &&
    options.numInferenceSteps !== undefined &&
    options.steps !== options.numInferenceSteps
  )
    throw new Error('Pocket steps conflicts with numInferenceSteps')
}

function rejectUnsupportedOptions(options: PocketOptions): void {
  for (const key of UNSUPPORTED_OPTIONS) {
    if (options[key] !== undefined) throw new Error('Pocket does not support ' + key)
  }
}

function numericOptionValue(key: string, options: PocketOptions, config: PocketOptions): unknown {
  if (key === 'outputSampleRate') return config.outputSampleRate
  if (key === 'steps')
    return options.steps === undefined ? options.numInferenceSteps : options.steps
  return options[key]
}

function validateNumericOption(
  key: string,
  value: unknown,
  min: number,
  max: number,
  integer: boolean
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  ) {
    throw new Error(
      'Invalid Pocket ' +
        key +
        ': expected ' +
        (integer ? 'an integer' : 'a number') +
        ' between ' +
        min +
        ' and ' +
        max
    )
  }
  return value
}

function applyNumericOptions(
  params: TTSConfigurationParams,
  options: PocketOptions,
  config: PocketOptions
): void {
  for (const [key, [min, max, integer = true]] of Object.entries(NUMERIC_OPTIONS)) {
    const value = numericOptionValue(key, options, config)
    if (value !== undefined) params[key] = validateNumericOption(key, value, min, max, integer)
  }
}

function validateRequiredFiles(params: TTSConfigurationParams): void {
  for (const key of ['pocketFlowModelPath', 'pocketMimiModelPath', 'pocketFrontendPath']) {
    if (typeof params[key] !== 'string' || !params[key]) throw new Error('Pocket requires ' + key)
  }
}

function validateVoiceConditioning(params: TTSConfigurationParams): void {
  if (
    typeof params.pocketVoicePath !== 'string' ||
    typeof params.referenceAudio !== 'string' ||
    !!params.pocketVoicePath === !!params.referenceAudio
  ) {
    throw new Error('Pocket requires exactly one prepared voice file or referenceAudio WAV')
  }
}

export function buildPocketParams(
  files: PocketFiles,
  optionInput: object,
  configInput: object
): TTSConfigurationParams {
  const options = optionInput as PocketOptions
  const config = configInput as PocketOptions
  validateEngineOptions(options, config)
  rejectUnsupportedOptions(options)
  const params = resolveModelFiles(files, options)
  if (config.useGPU !== undefined) params.useGPU = config.useGPU as boolean
  if (options.nGpuLayers !== undefined) params.nGpuLayers = options.nGpuLayers as number
  if (options.nGpuLayers !== undefined && config.useGPU === undefined)
    params.useGPU = options.nGpuLayers !== 0
  if (config.backendsDir !== undefined) params.backendsDir = config.backendsDir as string
  if (options.backendsDir !== undefined) params.backendsDir = options.backendsDir as string
  if (config.backend !== undefined) params.backend = config.backend as string
  applyNumericOptions(params, options, config)
  validateRequiredFiles(params)
  validateVoiceConditioning(params)
  return params
}
