'use strict'

// MiniMax-Music3 generation on desktop. The QVAC registry carries no
// MiniMax-Music3 files yet, so the CI model manifest cannot provision them:
// these tests run where AUDIOGEN_TEST_MINIMAX_MODELS_DIR names an LM and
// synthesis GGUF pair, and AUDIOGEN_TEST_MINIMAX_REQUIRED=1 turns a missing
// pair into a failure instead of a skip. On macOS,
// AUDIOGEN_TEST_MINIMAX_COREML_PROFILE_DIR adds the Core ML leg (the f16 pair
// with its compiled profile).

const test = require('brittle')
const os = require('bare-os')
const proc = require('bare-process')
const { AudioGen, ENGINE_MINIMAX, ERR_CODES } = require('@qvac/audiogen-ggml')
const { runAudioGen, NO_GPU, INTEGRATION_TIMEOUT_MS } = require('../utils/runAudioGen')

const modelDir = proc.env.AUDIOGEN_TEST_MINIMAX_MODELS_DIR
const coremlProfileDir = proc.env.AUDIOGEN_TEST_MINIMAX_COREML_PROFILE_DIR
const required = proc.env.AUDIOGEN_TEST_MINIMAX_REQUIRED === '1'
const platform = os.platform()
const isDesktop = platform !== 'android' && platform !== 'ios'
const canGenerate = isDesktop && Boolean(modelDir)

// One second of semantic frames: enough for the vocoder to render audible
// output, short enough for a CPU runner.
const FRAMES = 25
const FRAME_MS = 40
const SAMPLE_RATE = 44100
const STEPS = 4

// Silence floors rather than loudness targets: MiniMax output is not
// peak-normalized, but an all-zero or near-zero buffer is a broken render.
const MIN_PEAK = 0.01
const MIN_RMS = 0.001

const GENERATION = {
  lyrics: '[Instrumental]',
  maxFrames: FRAMES,
  seed: 7,
  inferenceSteps: STEPS,
  cfgScale: 1.7
}

async function loadMinimax(t, config) {
  const gen = new AudioGen({ engine: ENGINE_MINIMAX, files: { modelDir }, config })
  await gen.load()
  t.teardown(() => gen.destroy())
  return gen
}

function assertRender(t, data, tag) {
  t.is(data.channels, 2, `${tag}: stereo output`)
  t.is(data.sampleRate, SAMPLE_RATE, `${tag}: 44.1 kHz output`)
  const frames = data.stats.emittedFrames
  t.ok(frames >= 1 && frames <= FRAMES, `${tag}: emitted ${frames} of at most ${FRAMES} frames`)
  t.ok(
    data.durationMs >= frames * FRAME_MS * 0.5 && data.durationMs <= FRAMES * FRAME_MS * 2,
    `${tag}: ${Math.round(data.durationMs)} ms of audio for ${frames} frame(s)`
  )
  t.ok(data.peak > MIN_PEAK, `${tag}: audio is not silent (peak ${data.peak.toFixed(4)})`)
  t.ok(data.rms > MIN_RMS, `${tag}: audio carries energy (rms ${data.rms.toFixed(5)})`)
}

test('MiniMax-Music3 models are provisioned', { skip: !isDesktop || !required }, (t) => {
  t.ok(modelDir, 'AUDIOGEN_TEST_MINIMAX_MODELS_DIR names the MiniMax-Music3 GGUF pair')
})

test(
  'AudioGen (ggml): MiniMax-Music3 desktop CPU generation',
  { timeout: INTEGRATION_TIMEOUT_MS, skip: !canGenerate },
  async (t) => {
    const gen = await loadMinimax(t, { threads: 4, device: 'cpu' })

    const { data } = await runAudioGen(gen, { caption: 'A warm piano melody.', opts: GENERATION })

    assertRender(t, data, 'CPU')
    t.ok(data.stages.includes('ar'), 'MiniMax reported autoregressive progress')
    t.ok(data.stages.includes('flow'), 'MiniMax reported flow progress')
    t.is(data.stats.backendDevice, 0, "device: 'cpu' kept MiniMax on the CPU")
    t.is(data.stats.backendId, 0, 'MiniMax reported the CPU backend')
    for (const stage of ['arMs', 'conditionMs', 'flowMs', 'vocoderMs']) {
      t.ok(data.stats[stage] >= 0, `stats.${stage} reports the engine stage time`)
    }
    t.ok(data.stats.flowMs > 0, 'the flow stage took measurable time')

    const cancelledResponse = await gen.run('A longer orchestral build.', {
      maxFrames: 32,
      seed: 11
    })
    await gen.cancel()
    try {
      await cancelledResponse.await()
      t.fail('MiniMax cancellation must reject the response')
    } catch (error) {
      t.is(error.code, ERR_CODES.CANCELLED, 'MiniMax cancellation is terminal')
    }

    const recovered = await runAudioGen(gen, {
      caption: 'A short piano recovery melody.',
      opts: { ...GENERATION, seed: 13 }
    })
    assertRender(t, recovered.data, 'after cancellation')
  }
)

test(
  'AudioGen (ggml): MiniMax-Music3 desktop GPU generation',
  { timeout: INTEGRATION_TIMEOUT_MS, skip: !canGenerate || NO_GPU },
  async (t) => {
    // device 'gpu' fails the load when no GPU is usable instead of falling back.
    const gen = await loadMinimax(t, { threads: 4, device: 'gpu' })

    const { data } = await runAudioGen(gen, { caption: 'A warm piano melody.', opts: GENERATION })

    assertRender(t, data, 'GPU')
    t.not(data.stats.backendDevice, 0, 'MiniMax ran on a GPU backend')
  }
)

test(
  'AudioGen (ggml): MiniMax-Music3 Core ML generation',
  {
    timeout: INTEGRATION_TIMEOUT_MS,
    skip: !canGenerate || platform !== 'darwin' || !coremlProfileDir
  },
  async (t) => {
    const gen = await loadMinimax(t, { coremlProfileDir, coremlComputeUnits: 'CPU_AND_NE' })

    const { data } = await runAudioGen(gen, { caption: 'A warm piano melody.', opts: GENERATION })

    assertRender(t, data, 'Core ML')
  }
)
