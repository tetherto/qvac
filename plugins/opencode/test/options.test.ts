import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { InvalidOptionError } from '../src/errors.ts'
import {
  managedServeOptions,
  resolveManagedServeHostConfig,
  type ManagedServeHostConfig
} from '../src/managed-serve-config.ts'
import { findProjectionModel } from '../src/projection-model.ts'
import {
  DEFAULT_OPTIONS,
  hostEnv,
  mergeOptions,
  optionsFromEnv,
  resolveOptions
} from '../src/options.ts'

test('mergeOptions returns the defaults when given nothing', () => {
  assert.deepEqual(mergeOptions(), DEFAULT_OPTIONS)
})

test('mergeOptions applies later sources over earlier ones', () => {
  const out = mergeOptions({ model: 'qwen3.5-2b', ctxSize: 8192 }, { ctxSize: 16384 })
  assert.equal(out.model, 'qwen3.5-2b')
  assert.equal(out.ctxSize, 16384)
})

test('mergeOptions coerces string numbers and booleans (from env-style values)', () => {
  const out = mergeOptions({ ctxSize: '4096', reasoningBudget: '0', tools: 'false', shim: '0' })
  assert.equal(out.ctxSize, 4096)
  assert.equal(out.reasoningBudget, 0)
  assert.equal(out.tools, false)
  assert.equal(out.shim, false)
})

test('mergeOptions rejects a non-numeric number option', () => {
  assert.throws(() => mergeOptions({ ctxSize: 'lots' }), InvalidOptionError)
})

test('mergeOptions rejects a non-boolean boolean option', () => {
  assert.throws(() => mergeOptions({ tools: 'maybe' }), InvalidOptionError)
})

test('mergeOptions rejects a non-string or relative serveBinPath', () => {
  assert.throws(() => mergeOptions({ serveBinPath: 42 }), InvalidOptionError)
  assert.throws(() => mergeOptions({ serveBinPath: 'bin/qvac' }), InvalidOptionError)
})

test('an empty serveBinPath counts as unset', () => {
  const out = mergeOptions({ serveBinPath: '/opt/qvac-wrapper.sh' }, { serveBinPath: '' })
  assert.equal(out.serveBinPath, undefined)
  assert.equal('QVAC_SERVE_BIN_PATH' in hostEnv(out), false)
})

test('optionsFromEnv maps only the set QVAC_* vars', () => {
  const raw = optionsFromEnv({ QVAC_MODEL: 'qwen3.5-4b', QVAC_DEBUG: '1' })
  assert.deepEqual(raw, { model: 'qwen3.5-4b', debug: '1' })
})

test('optionsFromEnv maps QVAC_SERVE_BIN_PATH to serveBinPath', () => {
  const raw = optionsFromEnv({ QVAC_SERVE_BIN_PATH: '/opt/qvac-wrapper.sh' })
  assert.deepEqual(raw, { serveBinPath: '/opt/qvac-wrapper.sh' })
})

test('resolveOptions precedence: env over plugin options over qvac.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-opt-'))
  try {
    writeFileSync(join(dir, 'qvac.json'), JSON.stringify({ model: 'qwen3.5-0.8b', ctxSize: 2048 }))
    const out = resolveOptions({
      projectDir: dir,
      pluginOptions: { model: 'qwen3.5-2b' },
      env: { QVAC_MODEL: 'qwen3.5-9b' }
    })
    assert.equal(out.model, 'qwen3.5-9b') // env wins
    assert.equal(out.ctxSize, 2048) // from qvac.json, untouched by higher sources
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveOptions tolerates a missing qvac.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-opt-'))
  try {
    const out = resolveOptions({ projectDir: dir, env: {} })
    assert.equal(out.model, DEFAULT_OPTIONS.model)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveOptions rejects a malformed qvac.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-opt-'))
  try {
    writeFileSync(join(dir, 'qvac.json'), '{ not json')
    assert.throws(() => resolveOptions({ projectDir: dir, env: {} }), InvalidOptionError)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hostEnv carries the resolved model-loading subset as strings', () => {
  const env = hostEnv(
    mergeOptions({ model: 'qwen3.5-9b', ctxSize: 32768, tools: true, shim: false })
  )
  assert.equal(env['QVAC_MODEL'], 'qwen3.5-9b')
  assert.equal(env['QVAC_CTX_SIZE'], '32768')
  assert.equal(env['QVAC_TOOLS'], 'true')
  assert.equal(env['QVAC_SHIM'], 'false')
  assert.equal(env['QVAC_IMAGES'], 'true')
})

// Unset must stay absent, not become the string "undefined".
test('hostEnv carries serveBinPath only when it is set', () => {
  assert.equal('QVAC_SERVE_BIN_PATH' in hostEnv(mergeOptions()), false)
  const env = hostEnv(mergeOptions({ serveBinPath: '/opt/qvac-wrapper.sh' }))
  assert.equal(env['QVAC_SERVE_BIN_PATH'], '/opt/qvac-wrapper.sh')
})

test('a resolved serveBinPath reaches the host config through hostEnv', () => {
  const options = mergeOptions({ serveBinPath: '/opt/qvac-wrapper.sh' })
  const config = resolveManagedServeHostConfig(hostEnv(options))
  assert.equal(config.serveBinPath, '/opt/qvac-wrapper.sh')
})

test('resolveManagedServeHostConfig is derived from the host env', () => {
  const config = resolveManagedServeHostConfig({
    QVAC_MODEL: 'qwen3.5-4b',
    QVAC_CTX_SIZE: '8192',
    QVAC_REASONING_BUDGET: '0',
    QVAC_TOOLS: 'false',
    QVAC_SHIM: 'false',
    QVAC_DEBUG: '1',
    QVAC_READY_TIMEOUT_MS: '1234',
    QVAC_UPSTREAM_TIMEOUT_MS: '5678',
    QVAC_HOST_LOG: '/tmp/qvac-host.log'
  })
  assert.equal(config.modelId, 'qwen3.5-4b')
  assert.equal(config.ctxSize, 8192)
  assert.equal(config.reasoningBudget, 0)
  assert.equal(config.tools, false)
  assert.equal(config.openAICompatTransforms, false)
  assert.equal(config.debug, true)
  assert.equal(config.readyTimeoutMs, 1234)
  assert.equal(config.upstreamTimeoutMs, 5678)
  assert.equal(config.logFile, '/tmp/qvac-host.log')
  assert.equal(config.serveBinPath, undefined)
})

function serveModelConfig(config: ManagedServeHostConfig): Record<string, unknown> {
  const model = managedServeOptions(config).models[0]
  return typeof model === 'object' ? (model.config ?? {}) : {}
}

test('a multimodal model is served with its projection model unless images are off', () => {
  const config = resolveManagedServeHostConfig({ QVAC_MODEL: 'qwen3.5-9b' })
  assert.equal(config.projectionModel, 'MMPROJ_QWEN3_5_9B_MULTIMODAL_F16')
  assert.equal(serveModelConfig(config)['projectionModelSrc'], 'MMPROJ_QWEN3_5_9B_MULTIMODAL_F16')

  const noShim = resolveManagedServeHostConfig({ QVAC_MODEL: 'qwen3.5-9b', QVAC_SHIM: 'false' })
  assert.equal(noShim.projectionModel, undefined)

  const off = resolveManagedServeHostConfig({ QVAC_MODEL: 'qwen3.5-9b', QVAC_IMAGES: 'false' })
  assert.equal(off.projectionModel, undefined)
  assert.equal('projectionModelSrc' in serveModelConfig(off), false)
})

test('a raw multimodal constant resolves its projection model too', () => {
  const config = resolveManagedServeHostConfig({ QVAC_MODEL: 'QWEN3_5_2B_MULTIMODAL_Q4_K_M' })
  assert.equal(config.projectionModel, 'MMPROJ_QWEN3_5_2B_MULTIMODAL_F16')
})

test('a projection model outside the preferred quantizations is still found', () => {
  assert.equal(
    findProjectionModel('QWEN3VL_2B_MULTIMODAL_Q4_K'),
    'MMPROJ_QWEN3VL_2B_MULTIMODAL_Q4_K'
  )
})

test('a model that reuses another model projection file is paired with it', () => {
  assert.equal(
    findProjectionModel('TERNARY_BONSAI_2_5_27B_MULTIMODAL_Q2_0'),
    'MMPROJ_TERNARY_BONSAI_2_27B_MULTIMODAL_Q8_0'
  )
  assert.equal(
    findProjectionModel('TERNARY_BONSAI_2_5_27B_MULTIMODAL_Q2_0', new Set(['OTHER'])),
    undefined
  )
})

test('a model variant gets its own projection model, not a sibling variant one', () => {
  const names = new Set([
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0',
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0'
  ])
  assert.equal(
    findProjectionModel('VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M', names),
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0'
  )
  assert.equal(
    findProjectionModel('VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0', names),
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0'
  )
})

test('a numbered copy of a model gets the projection model with the same number', () => {
  const names = new Set([
    'MMPROJ_SAMPLE_VISION_1B_MULTIMODAL_Q8_0',
    'MMPROJ_SAMPLE_VISION_1B_MULTIMODAL_Q8_0_1'
  ])
  assert.equal(
    findProjectionModel('SAMPLE_VISION_1B_MULTIMODAL_Q4_K_M_1', names),
    'MMPROJ_SAMPLE_VISION_1B_MULTIMODAL_Q8_0_1'
  )
  assert.equal(
    findProjectionModel('SAMPLE_VISION_1B_MULTIMODAL_Q8_0_1', names),
    'MMPROJ_SAMPLE_VISION_1B_MULTIMODAL_Q8_0_1'
  )
  assert.equal(
    findProjectionModel('SAMPLE_VISION_1B_MULTIMODAL_Q8_0', names),
    'MMPROJ_SAMPLE_VISION_1B_MULTIMODAL_Q8_0'
  )
})

test('a text-only model gets no projection model', () => {
  assert.equal(findProjectionModel('GPT_OSS_20B_INST_Q4_K_M'), undefined)
  assert.equal(findProjectionModel('MMPROJ_QWEN3_5_9B_MULTIMODAL_F16'), undefined)
  assert.equal(
    resolveManagedServeHostConfig({ QVAC_MODEL: 'gpt-oss-20b' }).projectionModel,
    undefined
  )
})

test('managedServeOptions passes serveBinPath to the provider only when set', () => {
  const config = resolveManagedServeHostConfig({ QVAC_MODEL: 'qwen3.5-0.8b' })
  assert.equal('serveBinPath' in managedServeOptions(config), false)
  const wrapped = managedServeOptions({ ...config, serveBinPath: '/opt/qvac-wrapper.sh' })
  assert.equal(wrapped.serveBinPath, '/opt/qvac-wrapper.sh')
  assert.equal(wrapped.mode, 'managed')
})
