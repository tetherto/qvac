'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { compareCatalogIds, formatDrift } = require('../check-models-dev-catalog.cjs')

test('matching id lists report no drift, whatever their order', () => {
  const drift = compareCatalogIds(['qwen3.5-9b', 'gpt-oss-20b'], ['gpt-oss-20b', 'qwen3.5-9b'])
  assert.deepEqual(drift, { missingFromModelsDev: [], missingFromCatalog: [] })
  assert.deepEqual(formatDrift(drift), [])
})

test('an id only in the provider catalog is reported as missing from models.dev', () => {
  const drift = compareCatalogIds(['qwen3.5-9b', 'qwen3.6-27b'], ['qwen3.5-9b'])
  assert.deepEqual(drift.missingFromModelsDev, ['qwen3.6-27b'])
  assert.deepEqual(drift.missingFromCatalog, [])
  assert.deepEqual(formatDrift(drift), ['In @qvac/ai-sdk-provider but not on models.dev: qwen3.6-27b'])
})

test('an id only on models.dev is reported as missing from the provider catalog', () => {
  const drift = compareCatalogIds(['qwen3.5-9b'], ['qwen3.5-9b', 'gpt-oss-120b'])
  assert.deepEqual(drift.missingFromModelsDev, [])
  assert.deepEqual(drift.missingFromCatalog, ['gpt-oss-120b'])
  assert.deepEqual(formatDrift(drift), ['On models.dev but not in @qvac/ai-sdk-provider: gpt-oss-120b'])
})

test('drift on both sides is reported sorted, one line per side', () => {
  const drift = compareCatalogIds(['b', 'a', 'shared'], ['shared', 'z', 'y'])
  assert.deepEqual(formatDrift(drift), [
    'In @qvac/ai-sdk-provider but not on models.dev: a, b',
    'On models.dev but not in @qvac/ai-sdk-provider: y, z'
  ])
})
