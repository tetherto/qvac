import assert from 'node:assert/strict'
import test from 'node:test'

import * as packageRoot from '../src/index.js'
import {
  catalogEntriesWithUnknownConstant,
  findCatalogEntry,
  isCatalogId,
  qvacCatalog,
  resolveModelConstant
} from '../src/models/catalog.js'

test('every catalog entry resolves to a real SDK constant (no drift)', () => {
  const orphans = catalogEntriesWithUnknownConstant()
  assert.deepEqual(
    orphans,
    [],
    `catalog ids point at constants missing from allModels: ${orphans.map((e) => `${e.id} -> ${e.constant}`).join(', ')}`
  )
})

test('catalog ids are unique and stay lowercase/models.dev-shaped', () => {
  const ids = qvacCatalog.map((e) => e.id)
  assert.equal(new Set(ids).size, ids.length, 'duplicate catalog id')
  for (const id of ids) assert.match(id, /^[a-z0-9.\-]+$/, `id "${id}" is not models.dev-shaped`)
})

test('resolveModelConstant maps a public id to its constant', () => {
  assert.equal(resolveModelConstant('qwen3.5-9b'), 'QWEN3_5_9B_MULTIMODAL_Q4_K_M')
  assert.equal(resolveModelConstant('qwen3.6-27b'), 'QWEN3_6_27B_MULTIMODAL_Q4_K_XL')
  assert.equal(resolveModelConstant('qwen3.6-35b-a3b'), 'QWEN3_6_35B_A3B_MULTIMODAL_Q4_K_M')
  assert.equal(resolveModelConstant('gpt-oss-20b'), 'GPT_OSS_20B_INST_Q4_K_M')
  assert.equal(resolveModelConstant('gemma4-31b'), 'GEMMA4_31B_MULTIMODAL_Q4_K_M')
})

test('resolveModelConstant passes a bare constant through unchanged', () => {
  assert.equal(resolveModelConstant('QWEN3_5_9B_MULTIMODAL_Q4_K_M'), 'QWEN3_5_9B_MULTIMODAL_Q4_K_M')
  // An unknown / non-catalog constant is left untouched (back-compat).
  assert.equal(resolveModelConstant('QWEN3_600M_INST_Q4'), 'QWEN3_600M_INST_Q4')
})

test('findCatalogEntry resolves by id or by constant to the same entry', () => {
  const byId = findCatalogEntry('qwen3.5-9b')
  const byConstant = findCatalogEntry('QWEN3_5_9B_MULTIMODAL_Q4_K_M')
  assert.ok(byId)
  assert.equal(byId, byConstant)
  assert.equal(byId?.name, 'Qwen3.5 9B')
  assert.equal(findCatalogEntry('nope'), undefined)
})

test('findCatalogEntry includes larger agent-friendly model families', () => {
  assert.equal(findCatalogEntry('gpt-oss-20b')?.name, 'GPT-OSS 20B')
  assert.equal(findCatalogEntry('gemma4-31b')?.name, 'Gemma4 31B')
})

test('resolveModelConstant maps the newer and larger chat models', () => {
  assert.equal(resolveModelConstant('qwen3.8-27b'), 'QWEN3_8_27B_MULTIMODAL_UD_Q4_K_XL')
  assert.equal(resolveModelConstant('qwen4-35b-a3b'), 'QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD')
  assert.equal(resolveModelConstant('inkling-2-mini'), 'INKLING2_MINI_26B_A3B_MULTIMODAL_UD_Q4_K_M')
  assert.equal(
    resolveModelConstant('muse-glimmer-1.5-30b'),
    'MUSE_GLIMMER_1_5_30B_MULTIMODAL_INT4_Q4_K'
  )
  assert.equal(resolveModelConstant('kat-coder-v2.5-dev'), 'MOE_35B_INST_Q4_K_M')
  assert.equal(
    resolveModelConstant('ternary-bonsai-2.5-27b'),
    'TERNARY_BONSAI_2_5_27B_MULTIMODAL_Q2_0'
  )
})

test('a friendly id for a multi-file model resolves to its first shard', () => {
  assert.equal(resolveModelConstant('gpt-oss-120b'), 'GPT_OSS_120B_INST_Q4_K_M_SHARD')
  assert.equal(
    resolveModelConstant('qwen3.8-flash-next'),
    'QWEN3_8_FLASH_NEXT_177B_MULTIMODAL_UD_Q4_K_XL_SHARD'
  )
  assert.equal(
    resolveModelConstant('glm-5.3-flash'),
    'GLM_5_3_FLASH_320B_A18B_MULTIMODAL_Q4_K_M_SHARD'
  )
  assert.equal(resolveModelConstant('deepseek-v4-flash'), 'DEEPSEEK_V4_304B_INST_UD_IQ2_M_SHARD')
  assert.equal(
    resolveModelConstant('deepseek-v4.1-flash'),
    'DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD'
  )
})

test('isCatalogId is true only for public ids, not constants', () => {
  assert.equal(isCatalogId('qwen3.5-9b'), true)
  assert.equal(isCatalogId('gpt-oss-20b'), true)
  assert.equal(isCatalogId('gemma4-31b'), true)
  assert.equal(isCatalogId('QWEN3_5_9B_MULTIMODAL_Q4_K_M'), false)
  assert.equal(isCatalogId('nope'), false)
})

test('the catalog is reachable from the public `models` namespace', () => {
  assert.ok('qvacCatalog' in packageRoot.models, 'models namespace should export qvacCatalog')
  assert.ok('resolveModelConstant' in packageRoot.models)
})
