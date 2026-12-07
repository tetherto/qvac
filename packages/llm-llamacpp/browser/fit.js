'use strict'

// As natively, null reads as absent.
function absent(value) {
  return value === undefined || value === null
}

// The request's shape, checked before anything else as native parses it.
function validateFitRequest(request) {
  if (!request || typeof request !== 'object') {
    throw new TypeError('assessFit: request must be an object')
  }
  if (typeof request.modelPath !== 'string' || request.modelPath.length === 0) {
    throw new TypeError('assessFit: modelPath must be a non-empty string')
  }
  if (!absent(request.config) && typeof request.config !== 'object') {
    throw new TypeError('assessFit: config must be an object when provided')
  }
  for (const [key, value] of Object.entries(request.config ?? {})) {
    if (typeof value !== 'string') {
      throw new TypeError(`assessFit: config.${key} must be a string`)
    }
  }
  for (const key of ['minCtxSize', 'marginBytes']) {
    if (!absent(request[key]) && typeof request[key] !== 'number') {
      throw new TypeError(`assessFit: ${key} must be a number`)
    }
  }
}

module.exports = { absent, validateFitRequest }
