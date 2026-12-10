'use strict'
require('./integration-runtime.cjs')

// AUTO-GENERATED FILE. Run `npm run test:mobile:generate` to update.
// Each function mirrors a single file under test/integration/.
// Functions are invoked dynamically by the mobile test runner framework.

/* global runIntegrationModule */

/* global __shouldRunTest */

const __FILTERED = { modulePath: 'filtered', summary: { total: 0, passed: 0, failed: 0 } }

async function runAddonTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runAddonTest')) return __FILTERED
  return runIntegrationModule('../integration/addon.test.js', options)
}

async function runBackendSelectionTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runBackendSelectionTest')) return __FILTERED
  return runIntegrationModule('../integration/backend-selection.test.js', options)
}

async function runDiffusionPolicyTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runDiffusionPolicyTest')) return __FILTERED
  return runIntegrationModule('../integration/diffusion-policy.test.js', options)
}

async function runEsmNamedExportsTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runEsmNamedExportsTest')) return __FILTERED
  return runIntegrationModule('../integration/esm-named-exports.test.js', options)
}

async function runGrootTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runGrootTest')) return __FILTERED
  return runIntegrationModule('../integration/groot.test.js', options)
}

async function runMolmoact2Test (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runMolmoact2Test')) return __FILTERED
  return runIntegrationModule('../integration/molmoact2.test.js', options)
}

async function runPi05Test (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runPi05Test')) return __FILTERED
  return runIntegrationModule('../integration/pi05.test.js', options)
}

async function runRunInputCheckTest (options = {}) { // eslint-disable-line no-unused-vars
  if (typeof __shouldRunTest === 'function' && !__shouldRunTest('runRunInputCheckTest')) return __FILTERED
  return runIntegrationModule('../integration/run-input-check.test.js', options)
}
