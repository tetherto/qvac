'use strict'

// Core ML options of the ACE-Step VAE decoder.
//
// The flat `coreml*` keys of a config (or of an `assessFit` request) resolve
// here into the keys the native side reads, so a load and its fit resolve the
// same route. The native side maps them 1:1 onto
// `tts_cpp::acestep::CoremlOptions`.

const USE_VALUES = ['auto', 'off', 'require']
const GENERATE_VALUES = ['never', 'background']
const WAIT_VALUES = ['none', 'construct', 'call']
const PREWARM_VALUES = ['none', 'minimal', 'predicted', 'all']
const COMPUTE_UNIT_VALUES = ['all', 'cpu_and_ane', 'cpu_and_gpu', 'cpu_only']

const COREML_CONFIG_KEYS = [
  'coreml',
  'coremlCache',
  'coremlUse',
  'coremlGenerate',
  'coremlWait',
  'coremlComputeUnits',
  'coremlPrewarm',
  'coremlStrictWaitMs',
  'coremlMemoryBudgetBytes',
  'coremlMemoryDegrade'
]

// MiniMax takes its own `coremlComputeUnits` (and `coremlProfileDir`,
// `coremlConditionerPath`); every other key above is ACE-Step only.
const ACESTEP_ONLY_COREML_KEYS = COREML_CONFIG_KEYS.filter((key) => key !== 'coremlComputeUnits')
const MINIMAX_COREML_KEYS = ['coremlProfileDir', 'coremlConditionerPath']

function optionalEnum(value, name, values) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !values.includes(value)) {
    throw new TypeError(`${name} must be one of ${values.join(', ')}`)
  }
  return value
}

function optionalSafeInteger(value, name, minimum) {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new TypeError(`${name} must be a safe integer of at least ${minimum}`)
  }
  return value
}

function optionalPath(value, name) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new TypeError(`${name} must be a non-empty string without NUL characters`)
  }
  return value
}

// A misspelled flat key would otherwise be ignored silently.
function rejectUnknownKeys(config) {
  for (const key of Object.keys(config)) {
    if (
      key.startsWith('coreml') &&
      config[key] !== undefined &&
      !COREML_CONFIG_KEYS.includes(key) &&
      !MINIMAX_COREML_KEYS.includes(key)
    ) {
      throw new TypeError(`${key} is not a Core ML option (${COREML_CONFIG_KEYS.join(', ')})`)
    }
  }
}

function readSwitch(value) {
  if (value === undefined || typeof value === 'boolean') return value
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    throw new TypeError(
      'coreml must be a boolean; the advanced options are flat keys (coremlUse, coremlWait, ...)'
    )
  }
  throw new TypeError('coreml must be a boolean')
}

function readOptions(config) {
  if (config.coremlMemoryDegrade !== undefined && typeof config.coremlMemoryDegrade !== 'boolean') {
    throw new TypeError('coremlMemoryDegrade must be a boolean')
  }
  const options = {
    coremlUse: optionalEnum(config.coremlUse, 'coremlUse', USE_VALUES),
    coremlGenerate: optionalEnum(config.coremlGenerate, 'coremlGenerate', GENERATE_VALUES),
    coremlWait: optionalEnum(config.coremlWait, 'coremlWait', WAIT_VALUES),
    coremlPrewarm: optionalEnum(config.coremlPrewarm, 'coremlPrewarm', PREWARM_VALUES),
    coremlComputeUnits: optionalEnum(
      config.coremlComputeUnits,
      'coremlComputeUnits',
      COMPUTE_UNIT_VALUES
    ),
    coremlStrictWaitMs: optionalSafeInteger(config.coremlStrictWaitMs, 'coremlStrictWaitMs', 0),
    coremlMemoryBudgetBytes: optionalSafeInteger(
      config.coremlMemoryBudgetBytes,
      'coremlMemoryBudgetBytes',
      1
    ),
    coremlMemoryDegrade: config.coremlMemoryDegrade
  }
  if (options.coremlMemoryDegrade !== undefined && options.coremlMemoryBudgetBytes === undefined) {
    throw new TypeError('coremlMemoryDegrade requires coremlMemoryBudgetBytes')
  }
  return options
}

function firstAcestepOnlyCoremlKey(config) {
  return ACESTEP_ONLY_COREML_KEYS.find((key) => config[key] !== undefined)
}

function resolveCoremlOptions(config) {
  rejectUnknownKeys(config)
  const coreml = readSwitch(config.coreml)
  const cache = optionalPath(config.coremlCache, 'coremlCache')
  const options = readOptions(config)

  if (coreml === false) {
    if (options.coremlUse !== undefined && options.coremlUse !== 'off') {
      throw new TypeError(`coreml: false conflicts with coremlUse '${options.coremlUse}'`)
    }
    if (options.coremlGenerate === 'background') {
      throw new TypeError("coreml: false conflicts with coremlGenerate 'background'")
    }
    // ggml only: a prebuilt sidecar is ignored, and nothing is generated or
    // written to the cache. The other keys have nothing to act on (a memory
    // budget would still make the engine run a fit), so none is sent.
    return { coremlUse: 'off', coremlGenerate: 'never' }
  }
  if (coreml === true) {
    if (options.coremlUse === 'off') {
      throw new TypeError("coremlUse 'off' contradicts coreml: true")
    }
  } else if (options.coremlGenerate === 'background') {
    throw new TypeError("coremlGenerate 'background' requires coreml: true")
  }

  // Unset, a decode waits for the sidecar (`call`): the engine loads even a
  // prebuilt one in the background and, in low-memory mode, releases it after
  // each decode, so with `none` and no warm hint a prebuilt sidecar would
  // never be used.
  const resolved = {
    coremlGenerate: options.coremlGenerate ?? (coreml === true ? 'background' : 'never')
  }
  const wait = options.coremlWait ?? (coreml === true ? undefined : 'call')
  if (options.coremlUse !== undefined) resolved.coremlUse = options.coremlUse
  if (wait !== undefined) resolved.coremlWait = wait
  if (options.coremlPrewarm !== undefined) resolved.coremlPrewarm = options.coremlPrewarm
  if (cache !== undefined) resolved.coremlCache = cache
  if (options.coremlComputeUnits !== undefined) {
    resolved.coremlComputeUnits = options.coremlComputeUnits
  }
  if (options.coremlStrictWaitMs !== undefined) {
    resolved.coremlStrictWaitMs = options.coremlStrictWaitMs
  }
  if (options.coremlMemoryBudgetBytes !== undefined) {
    resolved.coremlMemoryBudgetBytes = options.coremlMemoryBudgetBytes
  }
  if (options.coremlMemoryDegrade !== undefined) {
    resolved.coremlMemoryDegrade = options.coremlMemoryDegrade
  }
  return resolved
}

module.exports = {
  COREML_CONFIG_KEYS,
  ACESTEP_ONLY_COREML_KEYS,
  firstAcestepOnlyCoremlKey,
  resolveCoremlOptions
}
