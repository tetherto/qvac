'use strict'

// Parler's DAC on the shared Core ML runtime (macOS arm64): on-device
// generation with `coreml: true`, the per-call backend label and coremlPending, a
// construction wait, getCoremlStatus(), coremlPrewarm() and assessFit's Core
// ML projection. The GGUF is linked into an empty directory so no prebuilt
// sidecar sits next to it, and each test run gets its own cache directory,
// removed when the test ends. Generation needs macOS 15: on an earlier
// release the generation checks give way to the ggml ones.

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const test = require('brittle')

const TTSGgml = require('@qvac/tts-ggml')
const { ensureParlerModel } = require('../utils/downloadModel')
const { TTS_TEST_THREADS } = require('../utils/testThreads')

const platform = os.platform()
const SKIP = !(platform === 'darwin' && os.arch() === 'arm64')
const TEXT = 'Core ML decodes this sentence once its sidecar is ready.'
const CORE_ML_LABEL = /^coreml-(all|ane|gpu|cpu)$/
const NO_GENERATION_STATES = ['unsupported', 'disabled', 'absent', 'no_template']
// Generation needs macOS 15, which is Darwin 24.
const DARWIN_MAJOR = Number.parseInt(String(os.release()).split('.')[0], 10)
const MACOS_GENERATES = DARWIN_MAJOR >= 24

// A directory of its own, removed once the test ends (its models unload in
// the test body, before the teardown runs).
function freshDir(t, name) {
  const dir = path.join(
    os.tmpdir(),
    `tts-ggml-${name}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  )
  fs.mkdirSync(dir, { recursive: true })
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// The GGUF alone in a directory of its own, so the route is generation.
async function isolatedParlerModel(t) {
  const download = await ensureParlerModel({ targetDir: path.join('.', 'models') })
  if (!download.success) {
    t.fail('Parler GGUF not available; stage it or set TTS_GGML_LOCAL_MODELS_DIR')
    return null
  }
  const dir = freshDir(t, 'parler-model')
  const linked = path.join(dir, path.basename(download.path))
  fs.symlinkSync(path.resolve(download.path), linked)
  return linked
}

async function synthesize(model) {
  const response = await model.run({ input: TEXT, type: 'text' })
  let samples = 0
  await response
    .onUpdate((data) => {
      if (data && data.outputArray) samples += data.outputArray.length
    })
    .await()
  return { samples, stats: response.stats || {} }
}

function parlerModel(modelPath, cacheDir, extra = {}) {
  return new TTSGgml({
    engine: TTSGgml.ENGINE_PARLER,
    files: { parlerModel: modelPath },
    threads: TTS_TEST_THREADS,
    seed: 42,
    config: { useGPU: true },
    opts: { stats: true },
    coreml: true,
    coremlCache: cacheDir,
    ...extra
  })
}

function dacStage(status) {
  const stages = (status && status.stages) || []
  return stages.find((stage) => /dac/i.test(`${stage.stage} ${stage.function}`)) || stages[0]
}

// Why this host will not generate the DAC sidecar, or null when it will. The
// runtime reports it: generation.supported is false before macOS 15, and the
// DAC stage is unsupported when, for example, its compute units are not
// validated.
function generationUnavailable(status) {
  const generation = (status && status.generation) || {}
  if (generation.supported !== true) {
    return `generation is not supported here (${generation.reason})`
  }
  const stage = dacStage(status)
  if (!stage) return 'the status lists no DAC stage'
  // A state may carry its reason, as in unsupported(unvalidated_units).
  if (NO_GENERATION_STATES.includes(String(stage.state).split('(')[0])) {
    return `the DAC stage is ${stage.state}`
  }
  return null
}

test(
  'Parler Core ML: a cold coreml load decodes on ggml while the DAC sidecar is generated',
  { timeout: 1800000, skip: SKIP },
  async (t) => {
    const modelPath = await isolatedParlerModel(t)
    if (!modelPath) return
    const cacheDir = freshDir(t, 'coreml-cache')

    const cold = parlerModel(modelPath, cacheDir)
    await cold.load()
    let unavailable = null
    try {
      const status = await cold.getCoremlStatus()
      t.is(status.schema, 1, 'status schema 1')
      t.is(status.cache_dir, cacheDir, 'status reports the configured cache directory')
      t.ok(dacStage(status), 'status lists the DAC stage')
      unavailable = generationUnavailable(status)
      if (unavailable) t.comment(`${unavailable}: checking the ggml path only`)

      const first = await synthesize(cold)
      t.ok(first.samples > 0, 'the cold call produced audio')
      t.comment(
        `cold call: dacBackend=${first.stats.dacBackend} coremlPending=${first.stats.coremlPending}`
      )
      if (unavailable) {
        t.is(first.stats.dacBackend, 'ggml', 'without generation the DAC runs on ggml')
        t.is(first.stats.coremlPending, 0, 'nothing is being prepared')
      } else {
        t.ok(
          first.stats.dacBackend === 'ggml' || CORE_ML_LABEL.test(first.stats.dacBackend),
          'dacBackend is a backend label'
        )
        if (first.stats.dacBackend === 'ggml') {
          t.is(first.stats.coremlPending, 1, 'a ggml decode on a cold cache reports coremlPending')
        }
      }
      t.is(first.stats.dacOnCoreml, first.stats.dacBackend === 'ggml' ? 0 : 1, 'the flag agrees')

      t.is(await cold.coremlPrewarm('all', false), null, 'Parler has no prewarm entry point')
    } finally {
      await cold.unload()
    }
    if (unavailable) return

    // coremlWait: 'construct' makes load() wait for the sidecar (generated by
    // now, or generated during this load), so the first call runs on it.
    const warm = parlerModel(modelPath, cacheDir, { coremlWait: 'construct' })
    await warm.load()
    try {
      const status = await warm.getCoremlStatus()
      const stage = dacStage(status)
      t.comment(`after construct wait: ${JSON.stringify(stage)}`)
      t.is(stage && stage.state, 'ready', 'the DAC sidecar is ready after load()')
      t.ok(
        stage && (stage.route === 'cached' || stage.route === 'generated'),
        'the sidecar comes from the cache, not a prebuilt file'
      )

      const result = await synthesize(warm)
      t.ok(result.samples > 0, 'the warm call produced audio')
      t.ok(CORE_ML_LABEL.test(result.stats.dacBackend), 'the DAC ran on its Core ML sidecar')
      t.is(result.stats.coremlPending, 0, 'nothing was pending')
      t.is(result.stats.dacOnCoreml, 1)
    } finally {
      await warm.unload()
    }
  }
)

test(
  'Parler Core ML: coreml false is ggml only; unset generates nothing; coremlUse off keeps ggml',
  { timeout: 900000, skip: SKIP },
  async (t) => {
    const modelPath = await isolatedParlerModel(t)
    if (!modelPath) return
    const cacheDir = freshDir(t, 'coreml-cache-off')

    const off = parlerModel(modelPath, cacheDir, { coreml: false, coremlWait: 'construct' })
    await off.load()
    try {
      const result = await synthesize(off)
      t.is(result.stats.dacBackend, 'ggml', 'coreml: false runs the DAC on ggml')
      t.is(result.stats.coremlPending, 0, 'nothing is being prepared')
      t.alike(fs.readdirSync(cacheDir), [], 'nothing is written to the cache')
    } finally {
      await off.unload()
    }

    const unset = parlerModel(modelPath, cacheDir, { coreml: undefined, coremlWait: 'construct' })
    await unset.load()
    try {
      const result = await synthesize(unset)
      t.is(result.stats.dacBackend, 'ggml', 'no prebuilt sidecar and no generation: ggml')
      t.is(result.stats.coremlPending, 0, 'nothing is being prepared')
      t.is(fs.readdirSync(cacheDir).filter((name) => name.endsWith('.mlmodelc')).length, 0)
    } finally {
      await unset.unload()
    }

    const useOff = parlerModel(modelPath, cacheDir, { coreml: undefined, coremlUse: 'off' })
    await useOff.load()
    try {
      const result = await synthesize(useOff)
      t.is(result.stats.dacBackend, 'ggml')
      t.is(result.stats.coremlPending, 0)
    } finally {
      await useOff.unload()
    }
  }
)

test(
  'Parler Core ML: assessFit projects the generated DAC sidecar',
  { timeout: 300000, skip: SKIP },
  async (t) => {
    const modelPath = await isolatedParlerModel(t)
    if (!modelPath) return
    const request = {
      engineType: 'parler',
      parlerModelPath: modelPath,
      useGPU: true,
      coreml: true,
      coremlCache: freshDir(t, 'coreml-fit')
    }
    const fit = await TTSGgml.assessFit(request)
    t.comment(
      `fit: ${JSON.stringify({ status: fit.status, reason: fit.reason, coreml: fit.coreml })}`
    )
    if (!MACOS_GENERATES) {
      t.comment(`Darwin ${DARWIN_MAJOR} is before macOS 15: no generation route`)
      t.absent(fit.coreml, 'no Core ML part without a generation route')
      return
    }
    t.ok(fit.coreml, 'the projection carries a Core ML part')
    if (!fit.coreml) return
    t.is(fit.coreml.route, 'generate', 'no prebuilt sidecar: the route is generation')
    t.ok(fit.coreml.bytes > 0, 'the envelope has a size')
    t.is(typeof fit.coreml.ggmlOnlyFits, 'boolean')
    t.is(typeof fit.coreml.validated, 'boolean')
    t.absent(fit.coreml.disabledReason, 'no budget, so Core ML is not dropped for memory')
  }
)
