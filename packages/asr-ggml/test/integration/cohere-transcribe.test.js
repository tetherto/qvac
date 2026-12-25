'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const process = require('bare-process')
const test = require('brittle')
const {
  binding,
  ASRGgml,
  setupJsLogger,
  getTestPaths,
  validateAccuracy
} = require('./parakeet-helpers.js')

const { samplesDir } = getTestPaths()
const modelPath = process.env.QVAC_TEST_COHERE_TRANSCRIBE_GGUF || ''
const encoderPath = process.env.QVAC_TEST_COHERE_TRANSCRIBE_ENCODER || ''
const TEST_TIMEOUT_MS = 900000
const SAMPLE_RATE = 16000
const INT16_SCALE = 32768
const MAX_CHUNK_SECONDS = 35
const LONG_AUDIO_SECONDS = 60
const WER_THRESHOLD = 0.3
const ENGLISH =
  'Alice was beginning to get very tired of sitting by her sister on the bank and of having nothing to do. Once or twice she had peeped into the book her sister was reading but it had no pictures or conversations in it. And what is the use of a book thought Alice without pictures or conversations?'
const SPANISH =
  'se recomienda enfáticamente a los viajeros que se informen sobre cualquier riesgo de clima extremo en el área que visitan dado que ello puede afectar sus planes de viaje'

function readSamples(name, maxSeconds = Infinity) {
  const raw = fs.readFileSync(path.join(samplesDir, name))
  const samples = Math.min(raw.byteLength / 2, maxSeconds * SAMPLE_RATE)
  const pcm = new Int16Array(raw.buffer, raw.byteOffset, samples)
  return Float32Array.from(pcm, (value) => value / INT16_SCALE)
}

async function transcribe(model, audio, options) {
  const segments = []
  const response = await model.run(audio, options)
  await response.onUpdate((output) => segments.push(...output)).await()
  return { segments, text: segments.map((segment) => segment.text).join(' ') }
}

function assertAccuracy(t, label, expected, actual) {
  const { wer } = validateAccuracy(expected, actual, WER_THRESHOLD)
  t.ok(wer <= WER_THRESHOLD, `${label}: word error rate ${wer} is at most ${WER_THRESHOLD}`)
}

test('Cohere Transcribe 2.0: text per audio chunk', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  if (!fs.existsSync(modelPath) || !fs.existsSync(encoderPath)) {
    t.pass('QVAC_TEST_COHERE_TRANSCRIBE_GGUF and _ENCODER are not available - skipping')
    return
  }

  const logger = setupJsLogger(binding)
  const model = new ASRGgml({
    files: { model: modelPath, encoder: encoderPath },
    config: {
      engine: 'cohere-transcribe',
      cohereTranscribeConfig: { useGPU: process.env.NO_GPU !== 'true' }
    }
  })
  try {
    await model.load()
    t.is(model.getBackendInfo().modelType, 'cohere-transcribe')

    const english = await transcribe(model, readSamples('sample.raw'), { language: 'en' })
    assertAccuracy(t, 'English', ENGLISH, english.text)

    const spanish = await transcribe(model, readSamples('sample_es.raw'))
    assertAccuracy(t, 'Spanish, detected', SPANISH, spanish.text)

    const long = await transcribe(
      model,
      readSamples('LastQuestion_long_ES.raw', LONG_AUDIO_SECONDS),
      { language: 'es' }
    )
    t.ok(long.segments.length > 1, 'a long recording is split into several segments')
    t.ok(
      long.segments.every(({ start, end }) => start < end && end - start <= MAX_CHUNK_SECONDS + 1),
      'every segment covers at most one chunk'
    )
    t.ok(
      long.segments.every(({ start }, i) => i === 0 || start >= long.segments[i - 1].end),
      'segments are in order'
    )
  } finally {
    await model.unload().catch(() => {})
    logger.releaseLogger()
  }
})
