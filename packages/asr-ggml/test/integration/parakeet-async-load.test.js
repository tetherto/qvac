'use strict'

// Parakeet builds its engine on a worker thread: load() must leave the event
// loop free. On Apple, `coreml: true` lets a Nemotron 3 Diarization GGUF without
// staged sidecars generate them into a cache directory (cold load), and a
// later load picks them up from that directory (warm load).

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const process = require('bare-process')
const test = require('brittle')
const {
  binding,
  ASRGgml,
  setupJsLogger,
  getTestPaths,
  linkOrCopySync,
  loadGgufOrSkip,
  platform
} = require('./parakeet-helpers.js')

const { samplesDir } = getTestPaths()
const TICK_MS = 10

function loadAudioSample(filename = 'sample.raw') {
  const samplePath = path.join(samplesDir, filename)
  if (!fs.existsSync(samplePath)) return null
  const rawBuffer = fs.readFileSync(samplePath)
  const pcm = new Int16Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.length / 2)
  const audio = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) audio[i] = pcm[i] / 32768.0
  return audio
}

async function diarize(model, audio) {
  const segments = []
  const response = await model.run(audio)
  await response
    .onUpdate((out) => {
      for (const seg of Array.isArray(out) ? out : [out]) {
        if (seg && seg.text) segments.push(seg)
      }
    })
    .await()
  return { segments, stats: response.stats || {} }
}

function tempDir(name) {
  const dir = path.join(global.testDir || os.tmpdir(), `${name}-${Date.now()}-${Math.random()}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (_) {}
}

// One stage per diarizer capacity: `diarizer-<frames>`.
function diarizerStages(status) {
  return ((status && status.model && status.model.stages) || []).filter((stage) =>
    String(stage.stage).startsWith('diarizer')
  )
}

test('Parakeet load() keeps the event loop running', { timeout: 600000 }, async (t) => {
  const modelPath = await loadGgufOrSkip(t, 'tdt')
  if (!modelPath) return

  const loggerBinding = setupJsLogger(binding)
  const model = new ASRGgml({
    files: { model: modelPath },
    config: { engine: 'parakeet', parakeetConfig: { maxThreads: 4, useGPU: false } }
  })
  const ticks = []
  const timer = setInterval(() => ticks.push(Date.now()), TICK_MS)
  try {
    const started = Date.now()
    await model.load()
    const finished = Date.now()
    clearInterval(timer)

    // With a load on the JS thread no tick lands inside [started, finished]:
    // the timer callbacks queue up and run only after load() resolves.
    const marks = [started, ...ticks.filter((at) => at >= started && at <= finished), finished]
    let longestGap = 0
    for (let i = 1; i < marks.length; i++) {
      longestGap = Math.max(longestGap, marks[i] - marks[i - 1])
    }
    const loadMs = finished - started
    t.comment(
      `load() took ${loadMs} ms; ${marks.length - 2} timer ticks fired during it, ` +
        `longest gap ${longestGap} ms`
    )
    t.ok(marks.length > 2, 'the timer fired while the model loaded')
    t.ok(longestGap < Math.max(250, loadMs / 2), 'no single stall of the event loop spans the load')
    t.is(await model.status(), 'listening')
  } finally {
    clearInterval(timer)
    await model.unload().catch(() => {})
    loggerBinding.releaseLogger()
  }
})

test(
  'Nemotron 3 diarizer: coreml generates its sidecar cold and reuses it warm',
  { timeout: 900000 },
  async (t) => {
    if (platform !== 'darwin' && platform !== 'ios') {
      t.pass(`Core ML runs on Apple only (platform ${platform}) - skipping`)
      return
    }
    const sourceModel = process.env.QVAC_TEST_NEMOTRON_DIARIZATION_GGUF
    if (!sourceModel || !fs.existsSync(sourceModel)) {
      t.pass('Set QVAC_TEST_NEMOTRON_DIARIZATION_GGUF to run this model test')
      return
    }
    const audio = loadAudioSample()
    if (!audio) {
      t.pass('sample.raw not found - skipping')
      return
    }

    // A model directory without staged sidecars, so the cold load has to
    // generate them, and an empty cache directory to generate them into.
    const modelDir = tempDir('asr-ggml-nemotron')
    const cacheDir = tempDir('asr-ggml-coreml-cache')
    const modelPath = path.join(modelDir, path.basename(sourceModel))
    linkOrCopySync({ src: sourceModel, dest: modelPath })

    const loggerBinding = setupJsLogger(binding)
    const makeModel = (extra) =>
      new ASRGgml({
        files: { model: modelPath },
        config: {
          engine: 'parakeet',
          parakeetConfig: { maxThreads: 4, coreml: true, coremlCache: cacheDir, ...extra }
        }
      })

    try {
      // Cold: the sidecar is generated in the background while calls run on
      // ggml; coremlPrewarm waits for it.
      const cold = makeModel({})
      try {
        const coldStarted = Date.now()
        await cold.load()
        t.comment(`cold load() took ${Date.now() - coldStarted} ms`)

        const status = cold.getCoremlStatus()
        t.ok(status && status.model, 'getCoremlStatus() reports the loaded model')
        // The engine may report the resolved path (/private/var/... on macOS).
        t.ok(
          String(status.model.cache_dir).endsWith(cacheDir),
          `the engine uses coremlCache (${status.model.cache_dir})`
        )
        t.ok(
          status.model.generation && status.model.generation.supported,
          `generation is supported (${JSON.stringify(status.model.generation)})`
        )
        t.ok(diarizerStages(status).length > 0, 'a diarizer sidecar is requested')

        const first = await diarize(cold, audio)
        t.ok(first.segments.length > 0, 'cold diarization returns speaker turns')
        t.comment(
          `cold call: diarizerBackend=${first.stats.diarizerBackend} ` +
            `coremlPending=${first.stats.coremlPending}`
        )
        t.ok(
          typeof first.stats.diarizerBackend === 'string',
          'the job reports where the diarizer ran'
        )
        if (first.stats.diarizerBackend === 'ggml') {
          t.is(first.stats.coremlPending, 1, 'a ggml call during generation is marked pending')
        }

        const prewarmStarted = Date.now()
        const prewarm = await cold.coremlPrewarm({ scope: 'minimal', wait: true })
        t.comment(
          `generation + load finished ${Date.now() - prewarmStarted} ms after the first call: ` +
            JSON.stringify(prewarm.model.slots.map((s) => [s.stage, s.state, s.route]))
        )
        t.ok(prewarm.model.success, 'coremlPrewarm({ wait: true }) ends with a ready sidecar')

        const second = await diarize(cold, audio)
        t.ok(
          /^coreml-/.test(second.stats.diarizerBackend),
          `the next call runs on Core ML (${second.stats.diarizerBackend})`
        )
        t.is(second.stats.coremlPending, 0)
      } finally {
        await cold.unload().catch(() => {})
      }

      // Warm: wait 'construct' makes load() wait for the cached sidecar, so
      // the first call already runs on Core ML.
      const warm = makeModel({ coremlWait: 'construct' })
      try {
        const warmStarted = Date.now()
        await warm.load()
        t.comment(`warm load() took ${Date.now() - warmStarted} ms`)

        const stages = diarizerStages(warm.getCoremlStatus())
        t.comment(`warm stages: ${JSON.stringify(stages.map((s) => [s.state, s.route]))}`)
        t.ok(
          stages.some((stage) => stage.state === 'ready' && stage.route === 'cached'),
          'the diarizer sidecar loads from the cache directory'
        )

        const run = await diarize(warm, audio)
        t.ok(run.segments.length > 0, 'warm diarization returns speaker turns')
        t.ok(
          /^coreml-/.test(run.stats.diarizerBackend),
          `the first warm call runs on Core ML (${run.stats.diarizerBackend})`
        )
        t.is(run.stats.coremlPending, 0)
      } finally {
        await warm.unload().catch(() => {})
      }
    } finally {
      loggerBinding.releaseLogger()
      removeDir(modelDir)
      removeDir(cacheDir)
    }
  }
)

test(
  'unload() stops a waiting coremlPrewarm({ wait: true }) before it returns',
  { timeout: 900000 },
  async (t) => {
    if (platform !== 'darwin' && platform !== 'ios') {
      t.pass(`Core ML runs on Apple only (platform ${platform}) - skipping`)
      return
    }
    const sourceModel = process.env.QVAC_TEST_NEMOTRON_DIARIZATION_GGUF
    if (!sourceModel || !fs.existsSync(sourceModel)) {
      t.pass('Set QVAC_TEST_NEMOTRON_DIARIZATION_GGUF to run this model test')
      return
    }

    // No staged sidecars, an empty cache directory and no construction
    // prewarm: the explicit prewarm has to generate and compile the
    // diarizer, which takes seconds.
    const modelDir = tempDir('asr-ggml-nemotron-prewarm')
    const cacheDir = tempDir('asr-ggml-coreml-prewarm-cache')
    const modelPath = path.join(modelDir, path.basename(sourceModel))
    linkOrCopySync({ src: sourceModel, dest: modelPath })

    const loggerBinding = setupJsLogger(binding)
    const model = new ASRGgml({
      files: { model: modelPath },
      config: {
        engine: 'parakeet',
        parakeetConfig: {
          maxThreads: 4,
          coreml: true,
          coremlCache: cacheDir,
          coremlPrewarm: 'none'
        }
      }
    })
    let prewarm = null
    try {
      await model.load()
      let settledAt = 0
      prewarm = model
        .coremlPrewarm({ scope: 'all', wait: true })
        .then(
          (report) => ({ report }),
          (error) => ({ error })
        )
        .finally(() => {
          settledAt = Date.now()
        })
      // Let the prewarm's worker reach its wait.
      await new Promise((resolve) => setTimeout(resolve, 500))
      t.is(settledAt, 0, 'the prewarm is still waiting when unload() starts')

      const unloadStarted = Date.now()
      await model.unload()
      const unloadedAt = Date.now()
      const prewarmSettled = settledAt !== 0 && settledAt <= unloadedAt
      t.comment(`unload() took ${unloadedAt - unloadStarted} ms`)
      t.ok(prewarmSettled, 'the prewarm settled before unload() resolved')

      const outcome = await prewarm
      t.comment(
        `the prewarm settled ${settledAt - unloadStarted} ms after unload() started: ` +
          (outcome.error ? outcome.error.message : `success=${outcome.report.model.success}`)
      )
      t.ok(
        outcome.error && /model was unloaded/.test(outcome.error.message),
        'the prewarm reports the teardown'
      )
    } finally {
      if (prewarm) await prewarm
      await model.unload().catch(() => {})
      loggerBinding.releaseLogger()
      removeDir(modelDir)
      removeDir(cacheDir)
    }
  }
)
