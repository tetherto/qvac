// Public stock-voice integration test. Run in an installed consumer after configure.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import * as sdk from '@qvac/sdk'
import { PIPER_MODEL_TYPE, createPiperClient, pcm16Wav, phonemesToIds } from 'qvac-tts-piper'

const [model, config] = process.argv.slice(2).map((name) => path.resolve(name))
if (!model || !config) throw new Error('Usage: node check.mjs MODEL CONFIG')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piper-integration-'))
const voice = JSON.parse(fs.readFileSync(config, 'utf8'))
const ids = phonemesToIds('həlˈoʊ', new Map(Object.entries(voice.phoneme_id_map)))
const options = {
  configSrc: config,
  noiseScale: 0,
  noiseW: 0,
  wavDirectory: dir,
  frameSamples: 768
}
const report = { completedRuns: [], loadedRssMiB: [], settledRssMiB: [], peakRssMiB: 0, cancel: {} }
const piper = createPiperClient(sdk)
function workerRss() {
  const children = fs
    .readFileSync(`/proc/self/task/${process.pid}/children`, 'utf8')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  for (const child of children) {
    const status = fs.readFileSync(`/proc/${child}/status`, 'utf8')
    if (/^Name:\s*bare\s*$/m.test(status)) {
      const peak = Number(status.match(/^VmHWM:\s+(\d+)/m)[1]) / 1024
      report.peakRssMiB = Math.max(report.peakRssMiB, peak)
      return Number(status.match(/^VmRSS:\s+(\d+)/m)[1]) / 1024
    }
  }
  throw new Error('Could not measure the live Linux Bare worker')
}
let modelId
try {
  if (sdk.getRuntimeCapabilities) {
    const caps = await sdk.getRuntimeCapabilities()
    assert(caps.some((c) => c.id === 'text-to-speech' && c.version === 1))
    report.speechCapabilityVersion = 1
  }
  for (let pass = 0; pass < 36; pass++) {
    const begin = performance.now()
    modelId = await sdk.loadModel({
      modelSrc: model,
      modelType: PIPER_MODEL_TYPE,
      modelConfig: options
    })
    const ready = performance.now()
    report.loadedRssMiB.push(workerRss())
    const info = await piper.getVoiceInfo({ modelId })
    const requested = performance.now()
    const result = sdk.textToSpeech({
      modelId,
      inputType: 'phonemes',
      text: 'həlˈoʊ',
      stream: false
    })
    const pcm = await result.buffer
    const inferenceMs = performance.now() - requested
    assert.equal(info.sampleRate, voice.audio.sample_rate)
    assert(pcm.length > 1000 && pcm.some((sample) => Math.abs(sample) > 64))
    if (pass === 0) {
      const chunks = sdk.textToSpeech({
        modelId,
        inputType: 'phoneme_ids',
        text: JSON.stringify(ids),
        stream: true
      })
      const full = []
      if (chunks.chunkStream) {
        for await (const frame of chunks.chunkStream) full.push(...frame)
      } else {
        // SDK 0.17 exposes sample-wise iteration.
        for await (const sample of chunks.bufferStream) full.push(sample)
      }
      assert.deepEqual(full, pcm)
      if (chunks.sampleRate) assert.equal(await chunks.sampleRate, info.sampleRate)
      const file = await piper.synthesizeToFile({
        modelId,
        requestId: 'complete',
        ids,
        pauseMs: 50
      })
      assert.deepEqual(
        fs.readFileSync(file.wavPath),
        Buffer.from(pcm16Wav(pcm, info.sampleRate, 50))
      )
      await assert.rejects(
        sdk.textToSpeech({ modelId, inputType: 'phoneme_ids', text: '[999999]', stream: false })
          .buffer
      )
      const many = phonemesToIds(
        'həlˈoʊ '.repeat(38),
        new Map(Object.entries(voice.phoneme_id_map))
      )
      const standard = sdk.textToSpeech({
        modelId,
        inputType: 'phoneme_ids',
        text: JSON.stringify(many),
        stream: false
      })
      const standardStopped = assert.rejects(standard.buffer, /cancel/i)
      await delay(45)
      const queued = sdk.textToSpeech({
        modelId,
        inputType: 'phonemes',
        text: 'həlˈoʊ',
        stream: false
      })
      const queuedSpeech = Promise.allSettled([queued.buffer])
      const stop = await piper.cancelSpeech({ modelId })
      assert.equal(stop.interrupted, true)
      await standardStopped
      const [survivor] = await queuedSpeech
      assert.equal(survivor.status, 'fulfilled', survivor.reason?.message)
      assert.deepEqual(survivor.value, pcm)
      report.cancel.standardSpeechInterrupted = true
      report.cancel.queuedSpeechCompleted = true
      const running = piper.synthesizeToFile({ modelId, requestId: 'interrupt', ids: many })
      await delay(45)
      const heartbeatStart = performance.now()
      await sdk.heartbeat()
      report.cancel.heartbeatMs = performance.now() - heartbeatStart
      const cancelled = await piper.cancelRequest({ modelId, requestId: 'interrupt' })
      assert.equal(cancelled.nativeRunInterrupted, true)
      assert.equal((await running).cancelled, true)
      await delay(80)
      assert.deepEqual(fs.readdirSync(dir), ['complete.wav'])
      report.cancel.interrupted = true
    }
    await sdk.unloadModel({ modelId, autoClose: false })
    modelId = undefined
    await delay(50)
    report.settledRssMiB.push(workerRss())
    report.completedRuns.push({
      coldLoadMs: ready - begin,
      newTextMs: inferenceMs,
      samples: pcm.length
    })
  }
  // ORT and the C allocator initialize arenas on several worker threads. Keep every
  // measurement, bound the whole run, then check for growth across the last six unloads.
  const settled = report.settledRssMiB.slice(-6)
  report.rssSpreadMiB = Math.max(...settled) - Math.min(...settled)
  report.steadyGrowthMiB = settled.at(-1) - settled[0]
  const largestRise = Math.max(
    ...settled.map((value, i) => value - Math.min(...settled.slice(0, i + 1)))
  )
  report.steadyMaxRiseMiB = largestRise
  console.log(JSON.stringify(report))
  assert(
    Math.max(...report.settledRssMiB) < 650,
    'Stock-voice worker exceeded the 650 MiB regression ceiling'
  )
  assert(
    report.peakRssMiB < 900,
    'Stock-voice worker exceeded the 900 MiB high-water regression ceiling'
  )
  assert(
    largestRise < 48 && report.steadyGrowthMiB < 20,
    'Steady RSS grew across the final six unloads'
  )
} finally {
  try {
    if (modelId) await sdk.unloadModel({ modelId })
  } finally {
    await sdk.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
