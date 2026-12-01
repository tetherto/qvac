'use strict'
require('./integration-runtime.cjs')

/* global runIntegrationModule */

async function runBergamotTargetPrefix (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/bergamot-target-prefix.test.js', options)
}

async function runBergamot (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/bergamot.test.js', options)
}

async function runEsmDefaultExport (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/esm-default-export.test.js', options)
}

async function runFit (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/fit.test.js', options)
}

async function runIndictrans (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/indictrans.test.js', options)
}

async function runOpenclCache (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/opencl-cache.test.js', options)
}

async function runPivotBergamot (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/pivot-bergamot.test.js', options)
}
