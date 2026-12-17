import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const example = new URL('../examples/generate-image-sd-turbo-coreml.js', import.meta.url)
const source = readFileSync(example, 'utf8')
const MODELS_DIR = path.resolve('/models/sd-turbo')

function modelPath(name) {
  return path.join(MODELS_DIR, name)
}

function fakeModel(result, failRun) {
  return class Model {
    constructor(options) {
      result.options = options
    }
    load() {
      result.loaded = true
      return Promise.resolve()
    }
    unload() {
      result.unloaded = true
      return Promise.resolve()
    }
    run(params) {
      if (failRun) throw new Error('fixture generation failure')
      result.request = params
      return {
        onUpdate(callback) {
          callback(new Uint8Array([137, 80, 78, 71]))
          return this
        },
        await() {
          return Promise.resolve()
        }
      }
    }
  }
}

function fakeFs(result, existing) {
  return {
    existsSync: (file) => existing(file),
    mkdirSync() {},
    writeFileSync(file, data) {
      result.writes.push({ file, data })
    }
  }
}

async function runExample({ args = [], env = {}, failRun = false, existing = () => true } = {}) {
  const result = { errors: [], logs: [], loaded: false, unloaded: false, writes: [] }
  const process = { env: { SDTURBO_MODELS_DIR: MODELS_DIR, ...env }, argv: ['bare', 'x', ...args] }
  const modules = {
    'bare-path': path,
    'bare-process': process,
    'bare-fs': fakeFs(result, existing),
    '../index': fakeModel(result, failRun)
  }
  await vm.runInNewContext(source, {
    __dirname: path.dirname(fileURLToPath(example)),
    Uint8Array,
    console: { log: (line) => result.logs.push(line), error: (error) => result.errors.push(error) },
    require(name) {
      assert.ok(Object.hasOwn(modules, name), `Unexpected import: ${name}`)
      return modules[name]
    }
  })
  return { ...result, exitCode: process.exitCode }
}

test('defaults use the p8 UNet, the tiny decoder and SD-Turbo four-step sampling', async () => {
  const result = await runExample()
  assert.deepEqual(result.errors, [])
  assert.deepEqual(
    { ...result.options.files },
    {
      model: modelPath('sdturbo-Q8_0.gguf'),
      taesd: modelPath('taesd.safetensors'),
      coremlUnet: modelPath('sdturbo_unet_p8.mlmodelc'),
      coremlTaeDecoder: modelPath('taesd_decoder.mlmodelc')
    }
  )
  assert.equal(result.options.config.prediction, 'eps')
  assert.equal(result.request.width, 512)
  assert.equal(result.request.height, 512)
  assert.equal(result.request.steps, 4)
  assert.equal(result.request.cfg_scale, 1)
  assert.equal(result.request.sampling_method, 'euler')
  assert.equal(result.request.scheduler, 'simple')
  assert.equal(result.writes.length, 1)
  assert.equal(result.unloaded, true)
})

test('SDTURBO_UNET and SDTURBO_STEPS select the fp16 UNet and one step', async () => {
  const result = await runExample({ env: { SDTURBO_UNET: 'fp16', SDTURBO_STEPS: '1' } })
  assert.deepEqual(result.errors, [])
  assert.equal(result.options.files.coremlUnet, modelPath('sdturbo_unet_fp16.mlmodelc'))
  assert.equal(result.request.steps, 1)
})

test('invalid settings fail before loading the native model', async () => {
  for (const env of [
    { SDTURBO_UNET: 'p6' },
    { SDTURBO_STEPS: '0' },
    { SDTURBO_STEPS: '5' },
    { SDTURBO_SEED: '-1' }
  ]) {
    const result = await runExample({ env })
    assert.equal(result.exitCode, 1, JSON.stringify(env))
    assert.equal(result.loaded, false)
    assert.equal(result.writes.length, 0)
  }
})

test('missing exported files name them and the export command', async () => {
  const result = await runExample({ existing: (file) => !file.endsWith('.mlmodelc') })
  assert.equal(result.exitCode, 1)
  assert.equal(result.loaded, false)
  assert.match(result.errors[0].message, /sdturbo_unet_p8\.mlmodelc, .*taesd_decoder\.mlmodelc/)
  assert.match(result.errors[0].message, /export_artifacts\.py --models sdturbo/)
})

test('--help prints usage without loading', async () => {
  const result = await runExample({ args: ['--help'] })
  assert.equal(result.loaded, false)
  assert.match(result.logs.join('\n'), /SD_COREML_COMPUTE_UNITS=cpu_gpu/)
})

test('generation failures unload the model without writing an output', async () => {
  const result = await runExample({ failRun: true })
  assert.equal(result.exitCode, 1)
  assert.equal(result.unloaded, true)
  assert.equal(result.writes.length, 0)
  assert.match(result.errors[0].message, /fixture generation failure/)
})
