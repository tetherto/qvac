'use strict'

// Core ML options of the ACE-Step VAE decoder.
//
// `useCoreML`, `coremlCacheDir` and `coreml` resolve here into the one object
// the native side reads (`configuration.coreml`, and the `coreml` field of an
// `assessFit` request), so a load and its fit resolve the same route. The
// native side maps that object 1:1 onto `tts_cpp::acestep::CoremlOptions`.

const COREML_CONFIG_KEYS = ['useCoreML', 'coremlCacheDir', 'coreml']

const USE_VALUES = ['auto', 'off', 'require']
const GENERATE_VALUES = ['never', 'background']
const WAIT_VALUES = ['none', 'construct', 'call']
const PREWARM_VALUES = ['none', 'minimal', 'predicted', 'all']
const COMPUTE_UNIT_VALUES = ['all', 'cpu_and_ane', 'cpu_and_gpu', 'cpu_only']
const OPTION_KEYS = [
  'use',
  'generate',
  'wait',
  'prewarm',
  'computeUnits',
  'strictWaitMs',
  'memoryBudgetBytes',
  'memoryDegrade'
]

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

function readOptions(value) {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('coreml must be an object')
  }
  for (const key of Object.keys(value)) {
    if (!OPTION_KEYS.includes(key)) {
      throw new TypeError(`coreml.${key} is not a Core ML option (${OPTION_KEYS.join(', ')})`)
    }
  }
  if (value.memoryDegrade !== undefined && typeof value.memoryDegrade !== 'boolean') {
    throw new TypeError('coreml.memoryDegrade must be a boolean')
  }
  const options = {
    use: optionalEnum(value.use, 'coreml.use', USE_VALUES),
    generate: optionalEnum(value.generate, 'coreml.generate', GENERATE_VALUES),
    wait: optionalEnum(value.wait, 'coreml.wait', WAIT_VALUES),
    prewarm: optionalEnum(value.prewarm, 'coreml.prewarm', PREWARM_VALUES),
    computeUnits: optionalEnum(value.computeUnits, 'coreml.computeUnits', COMPUTE_UNIT_VALUES),
    strictWaitMs: optionalSafeInteger(value.strictWaitMs, 'coreml.strictWaitMs', 0),
    memoryBudgetBytes: optionalSafeInteger(value.memoryBudgetBytes, 'coreml.memoryBudgetBytes', 1),
    memoryDegrade: value.memoryDegrade
  }
  if (options.memoryDegrade !== undefined && options.memoryBudgetBytes === undefined) {
    throw new TypeError('coreml.memoryDegrade requires coreml.memoryBudgetBytes')
  }
  return options
}

function hasCoremlConfig(config) {
  return COREML_CONFIG_KEYS.some((key) => config[key] !== undefined)
}

function resolveCoremlOptions(config) {
  const useCoreML = config.useCoreML
  if (useCoreML !== undefined && typeof useCoreML !== 'boolean') {
    throw new TypeError('useCoreML must be a boolean')
  }
  const cacheDir = optionalPath(config.coremlCacheDir, 'coremlCacheDir')
  const options = readOptions(config.coreml)
  if (useCoreML === true) {
    if (cacheDir === undefined) {
      throw new TypeError('useCoreML requires coremlCacheDir')
    }
    if (options.use === 'off') {
      throw new TypeError("coreml.use 'off' contradicts useCoreML: true")
    }
  } else if (options.generate === 'background') {
    throw new TypeError("coreml.generate 'background' requires useCoreML: true")
  }
  // Without useCoreML a decode waits for the sidecar (`call`): the engine
  // loads even a prebuilt one in the background and, in low-memory mode,
  // releases it after each decode, so with `none` and no warm hint a prebuilt
  // sidecar would never be used.
  const resolved = { generate: options.generate ?? (useCoreML === true ? 'background' : 'never') }
  const wait = options.wait ?? (useCoreML === true ? undefined : 'call')
  if (options.use !== undefined) resolved.use = options.use
  if (wait !== undefined) resolved.wait = wait
  if (options.prewarm !== undefined) resolved.prewarm = options.prewarm
  if (cacheDir !== undefined) resolved.cacheDir = cacheDir
  if (options.computeUnits !== undefined) resolved.computeUnits = options.computeUnits
  if (options.strictWaitMs !== undefined) resolved.strictWaitMs = options.strictWaitMs
  if (options.memoryBudgetBytes !== undefined) {
    resolved.memoryBudgetBytes = options.memoryBudgetBytes
  }
  if (options.memoryDegrade !== undefined) resolved.memoryDegrade = options.memoryDegrade
  return resolved
}

module.exports = { COREML_CONFIG_KEYS, hasCoremlConfig, resolveCoremlOptions }
