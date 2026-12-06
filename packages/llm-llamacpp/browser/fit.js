'use strict'

// The request's shape, checked before anything else as native parses it.
function validateFitRequest(request) {
  if (!request || typeof request !== 'object') {
    throw new TypeError('assessFit: request must be an object')
  }
  if (typeof request.modelPath !== 'string' || request.modelPath.length === 0) {
    throw new TypeError('assessFit: modelPath must be a non-empty string')
  }
  if (request.config !== undefined && (!request.config || typeof request.config !== 'object')) {
    throw new TypeError('assessFit: config must be an object when provided')
  }
  for (const [key, value] of Object.entries(request.config ?? {})) {
    if (typeof value !== 'string') {
      throw new TypeError(`assessFit: config.${key} must be a string`)
    }
  }
  for (const key of ['minCtxSize', 'marginBytes']) {
    if (request[key] !== undefined && typeof request[key] !== 'number') {
      throw new TypeError(`assessFit: ${key} must be a number`)
    }
  }
}

// As natively, the budget is checked only for a load the fit would project.
function validateFitBudget(request) {
  for (const [key, unit] of [
    ['minCtxSize', 'count'],
    ['marginBytes', 'byte count']
  ]) {
    const value = request[key]
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      throw new TypeError(`assessFit: ${key} must be a non-negative ${unit}`)
    }
  }
}

module.exports = { validateFitBudget, validateFitRequest }
