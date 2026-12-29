'use strict'

// unload(), reload() and destroy() stop a coremlPrewarm(scope, true) that is
// still waiting for its sidecar: the prewarm rejects, and the teardown
// resolves only once it has, so the model the prewarm held is released before
// a replacement loads. Runs on macOS arm64 with Supertonic's vocoder, which
// the prewarm has to generate into an empty cache.

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const test = require('brittle')

const TTSGgml = require('@qvac/tts-ggml')
const { ensureSupertonicModel } = require('../utils/downloadModel')
const { TTS_TEST_THREADS } = require('../utils/testThreads')

const SKIP = !(os.platform() === 'darwin' && os.arch() === 'arm64')
const NO_GENERATION_STATES = ['unsupported', 'disabled', 'absent', 'no_template']

// A directory of its own, removed once the test ends (after its models
// unloaded).
function freshDir(t, name) {
  const dir = path.join(
    os.tmpdir(),
    `tts-ggml-${name}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  )
  fs.mkdirSync(dir, { recursive: true })
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// The GGUF alone in a directory of its own, so the vocoder's route is
// generation rather than a prebuilt sidecar.
async function isolatedSupertonicModel(t) {
  const download = await ensureSupertonicModel({ targetDir: path.join('.', 'models') })
  if (!download.success) {
    t.fail('Supertonic GGUF not available; stage it or set TTS_GGML_LOCAL_MODELS_DIR')
    return null
  }
  const linked = path.join(freshDir(t, 'supertonic-model'), path.basename(download.path))
  fs.symlinkSync(path.resolve(download.path), linked)
  return linked
}

// Why this host will not generate the vocoder sidecar, or null when it will:
// generation needs macOS 15 and a chip the template is enabled for, and the
// runtime reports both in the status.
function generationUnavailable(status) {
  const generation = (status && status.generation) || {}
  if (generation.supported !== true) {
    return `generation is not supported here (${generation.reason})`
  }
  const stage = ((status && status.stages) || []).find((s) => s.stage === 'vocoder')
  if (!stage) return 'the status lists no vocoder stage'
  // A state may carry its reason, as in unsupported(unvalidated_units).
  if (NO_GENERATION_STATES.includes(String(stage.state).split('(')[0])) {
    return `the vocoder stage is ${stage.state}`
  }
  return null
}

test(
  'Core ML prewarm: unload, reload and destroy stop a waiting prewarm before they resolve',
  { timeout: 1800000, skip: SKIP },
  async (t) => {
    const modelPath = await isolatedSupertonicModel(t)
    if (!modelPath) return

    for (const teardown of ['unload', 'reload', 'destroy']) {
      // An empty cache each round, and no construction prewarm: the explicit
      // prewarm has to generate and compile the vocoder, which takes seconds.
      const model = new TTSGgml({
        engine: TTSGgml.ENGINE_SUPERTONIC,
        files: { supertonicModel: modelPath },
        voice: 'F1',
        threads: TTS_TEST_THREADS,
        config: { language: 'en', useGPU: true },
        coreml: true,
        coremlCache: freshDir(t, `coreml-prewarm-${teardown}`),
        coremlPrewarm: 'none'
      })
      let prewarm = null
      try {
        await model.load()
        const unavailable = generationUnavailable(await model.getCoremlStatus())
        if (unavailable) {
          t.comment(`${unavailable}; skipping the prewarm checks`)
          return
        }

        let settledAt = 0
        prewarm = model
          .coremlPrewarm('all', true)
          .then(
            (result) => ({ result }),
            (error) => ({ error })
          )
          .finally(() => {
            settledAt = Date.now()
          })
        // Let the prewarm's worker reach its wait.
        await new Promise((resolve) => setTimeout(resolve, 500))
        t.is(settledAt, 0, `${teardown}: the prewarm is still waiting when the teardown starts`)

        const started = Date.now()
        if (teardown === 'reload') await model.reload({})
        else await model[teardown]()
        const resolvedAt = Date.now()
        t.comment(`${teardown}() took ${resolvedAt - started} ms`)
        t.ok(
          settledAt !== 0 && settledAt <= resolvedAt,
          `${teardown}: the prewarm settled before ${teardown}() resolved`
        )

        const outcome = await prewarm
        t.comment(
          `${teardown}: the prewarm settled ${settledAt - started} ms after the teardown ` +
            `started: ${outcome.error ? outcome.error.message : JSON.stringify(outcome.result)}`
        )
        t.ok(
          outcome.error && /model was unloaded/.test(outcome.error.message),
          `${teardown}: the prewarm reports the teardown`
        )
        t.is(
          outcome.error && outcome.error.code,
          TTSGgml.ERR_CODES.FAILED_TO_GET_STATUS,
          `${teardown}: the prewarm rejects with FAILED_TO_GET_STATUS`
        )
      } finally {
        if (prewarm) await prewarm
        await model.destroy().catch(() => {})
      }
    }
  }
)
