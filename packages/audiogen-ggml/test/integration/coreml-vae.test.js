'use strict'

// ACE-Step VAE decoder Core ML generation on darwin-arm64 (macOS 15 or later):
// a cold `coreml: true` load decodes on ggml while the sidecar is generated, a
// waited install-time preparation then reports success, and a fresh instance
// that waits for the cached sidecar decodes on Core ML. Each run uses a fresh
// cache directory, so the first decode is always cold. The clip is short, so
// without `coremlWait: 'call'` the engine would not wait for the warm reload (it
// only waits when the reload beats the ggml decode). Needs the four GGUFs and
// no prebuilt `vae-decoder.mlmodelc` next to the VAE; AUDIOGEN_TEST_DIT_VARIANT
// picks the DiT (default turbo-q4).

const test = require('brittle')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const proc = require('bare-process')
const { ensureAudiogenModels, getBaseDir } = require('../utils/downloadModel')
const { runAudioGen, INTEGRATION_TIMEOUT_MS } = require('../utils/runAudioGen')
const { AudioGen, assessFit, modelFilenames } = require('@qvac/audiogen-ggml')

const VARIANT = proc.env.AUDIOGEN_TEST_DIT_VARIANT || 'turbo-q4'
const DARWIN_MACOS_15 = 24
const FROZEN_AUDIO_CODES = new Int32Array([
  12095, 63487, 12741, 54319, 52716, 20464, 2469, 515, 22717, 2326, 62840, 61416, 18896, 55746,
  54256, 12095, 63935, 12741, 54319, 52716
])
const RUN_OPTS = { audioCodes: FROZEN_AUDIO_CODES, seed: 7, inferenceSteps: 2 }
const CAPTION = 'mellow lo-fi piano'
const COREML_LABEL = /^coreml-(all|ane|gpu|cpu)$/

const supported =
  os.platform() === 'darwin' &&
  os.arch() === 'arm64' &&
  Number(os.release().split('.')[0]) >= DARWIN_MACOS_15

function freshCacheDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'audiogen-coreml-'))
}

async function provision(t) {
  const download = await ensureAudiogenModels({
    targetDir: path.join(getBaseDir(), 'models'),
    variant: VARIANT
  })
  if (!download.success) {
    t.fail(`ACE-Step ${VARIANT} models unavailable`)
    return null
  }
  const vae = path.join(download.modelDir, modelFilenames(VARIANT).vae)
  if (fs.existsSync(path.join(download.modelDir, 'vae-decoder.mlmodelc'))) {
    t.comment(`a prebuilt sidecar sits next to ${vae}: generation is not exercised`)
    return null
  }
  return download.modelDir
}

async function loaded(modelDir, config) {
  const gen = new AudioGen({
    files: { modelDir, ditVariant: VARIANT },
    config: { useGPU: true, ...config }
  })
  await gen.load()
  return gen
}

test(
  'Core ML VAE: cold decode falls back to ggml, a waited warm decode runs on Core ML',
  { timeout: INTEGRATION_TIMEOUT_MS, skip: !supported },
  async (t) => {
    const modelDir = await provision(t)
    if (modelDir === null) return
    const coremlCache = freshCacheDir()
    t.teardown(() => fs.rmSync(coremlCache, { recursive: true, force: true }))

    const fit = await assessFit({
      modelsDir: modelDir,
      ditPath: path.join(modelDir, modelFilenames(VARIANT).dit),
      gpuLayers: 99,
      durationSeconds: 4,
      coreml: true,
      coremlCache
    })
    t.is(fit.coreml && fit.coreml.route, 'generate', 'fit charges the generated decoder')
    t.ok(fit.coreml && fit.coreml.bytes > 0, `envelope ${fit.coreml && fit.coreml.bytes} bytes`)

    const cold = await loaded(modelDir, { coreml: true, coremlCache })
    const status = await cold.getCoremlStatus()
    t.is(status.schema, 1)
    t.is(status.cache_dir, coremlCache)
    t.is(status.generation.supported, true, `generation supported (${status.generation.reason})`)
    const coldRun = await runAudioGen(cold, { caption: CAPTION, opts: RUN_OPTS })
    t.ok(coldRun.data.sampleCount > 0, 'the cold run produced audio')
    t.is(coldRun.data.stats.vaeBackend, 'ggml', 'the cold decode ran on ggml')
    t.is(coldRun.data.stats.coremlPending, true, 'because the sidecar was not ready')
    await cold.destroy()

    const prepared = await loaded(modelDir, {
      coreml: true,
      coremlCache,
      coremlPrewarm: 'all',
      coremlWait: 'construct'
    })
    const construction = await prepared.getCoremlConstruction()
    t.is(construction.success, true, 'the waited preparation succeeded')
    t.is(construction.nothing_to_prepare, false)
    const stage = (await prepared.getCoremlStatus()).stages[0]
    t.ok(['generated', 'cached'].includes(stage.route), `decoder route ${stage.route}`)
    t.ok(stage.hint !== null, 'a warm-load hint was written')
    await prepared.destroy()

    const warm = await loaded(modelDir, {
      coreml: true,
      coremlCache,
      coremlWait: 'call'
    })
    const warmRun = await runAudioGen(warm, { caption: CAPTION, opts: RUN_OPTS })
    t.ok(
      COREML_LABEL.test(warmRun.data.stats.vaeBackend),
      `a fresh instance decoded on ${warmRun.data.stats.vaeBackend} from the cache`
    )
    t.is(warmRun.data.stats.coremlPending, false)
    await warm.destroy()
  }
)

test(
  'Core ML VAE: unset coreml generates nothing; coreml false is ggml only and leaves the cache empty',
  { timeout: INTEGRATION_TIMEOUT_MS, skip: !supported },
  async (t) => {
    const modelDir = await provision(t)
    if (modelDir === null) return
    const coremlCache = freshCacheDir()
    t.teardown(() => fs.rmSync(coremlCache, { recursive: true, force: true }))

    const gen = await loaded(modelDir, { coremlCache })
    const run = await runAudioGen(gen, { caption: CAPTION, opts: RUN_OPTS })
    t.is(run.data.stats.vaeBackend, 'ggml')
    t.is(run.data.stats.coremlPending, false, 'no sidecar was pending')
    const stage = (await gen.getCoremlStatus()).stages[0]
    t.is(stage.route, 'none', `decoder route ${stage.route} (${stage.state})`)
    t.is(stage.reason, 'generate=never', 'the status says why nothing is generated')
    const construction = await gen.getCoremlConstruction()
    t.is(construction.success, true)
    t.is(construction.nothing_to_prepare, true)
    await gen.destroy()

    const offCache = freshCacheDir()
    t.teardown(() => fs.rmSync(offCache, { recursive: true, force: true }))
    const off = await loaded(modelDir, { coreml: false, coremlCache: offCache })
    const offRun = await runAudioGen(off, { caption: CAPTION, opts: RUN_OPTS })
    t.is(offRun.data.stats.vaeBackend, 'ggml', 'coreml false decodes on ggml')
    t.is(offRun.data.stats.coremlPending, false)
    const offStage = (await off.getCoremlStatus()).stages[0]
    t.is(offStage.route, 'none')
    t.is(offStage.reason, 'use=off', 'the status says Core ML is off')
    await off.destroy()
    t.alike(fs.readdirSync(offCache), [], 'nothing was written to the cache')
  }
)
