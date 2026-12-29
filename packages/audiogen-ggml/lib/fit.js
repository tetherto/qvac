'use strict'

const {
  COREML_CONFIG_KEYS,
  firstAcestepOnlyCoremlKey,
  resolveCoremlOptions
} = require('./coreml.js')
const { ERR_CODES, QvacErrorAudioGen } = require('../error.js')

/**
 * Projects one model set against the memory free right now, reading GGUF
 * metadata and never weight data. The registry's weightless copy of each stage
 * answers the same as the stage itself, so this can run before anything is
 * downloaded.
 *
 * `engine` defaults to `acestep`; `minimax` projects a MiniMax-Music3 pair on
 * desktop builds.
 *
 * An engine the build carries no fitter for, a model set the engine cannot
 * read, a broken request, or a host with no native binding rejects. Fits run
 * one at a time within the addon.
 */
async function assessFit(request) {
  const native = nativeRequest(request)
  const binding = require('../binding.js')

  return await binding.assessFit(native)
}

// The ACE-Step VAE decoder's Core ML keys resolve as a load resolves them
// (lib/coreml.js), so the projection charges the route the load would take; a
// request without them projects `coremlGenerate: 'never'`, as such a load
// runs. MiniMax keeps its own Core ML keys (`coremlComputeUnits` among them)
// and rejects the rest.
function nativeRequest(request) {
  if (typeof request !== 'object' || request === null) return request
  const engine = request.engine === undefined ? 'acestep' : request.engine
  if (engine !== 'acestep') {
    const key = firstAcestepOnlyCoremlKey(request)
    if (key !== undefined) {
      throw invalidInput(`${key} is an ACE-Step option`)
    }
    return request
  }
  let coreml
  try {
    coreml = resolveCoremlOptions(request)
  } catch (error) {
    throw invalidInput(error.message)
  }
  const native = { ...request }
  for (const key of COREML_CONFIG_KEYS) delete native[key]
  return Object.assign(native, coreml)
}

function invalidInput(message) {
  return new QvacErrorAudioGen({ code: ERR_CODES.INVALID_INPUT, adds: `assessFit: ${message}` })
}

module.exports = { assessFit }
