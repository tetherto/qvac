'use strict'

// Run as `bare --expose-gc audio-retention-probe.js <mode>`: hands audio to the
// browser binding over a fake engine and reports, on stdout as JSON, whether
// the audio staged for an engine call was still reachable while the engine
// ran it. Modes: whisper and parakeet (one batch job), whisper-stream and
// parakeet-stream (one stream step).
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { FakeFile, fakeEngines } = require('./browserEngine.js')

const mode = Bare.argv[Bare.argv.length - 1]
let ref = null
let alive = null
// The caller's own input, in batch mode: it must not be kept either.
let inputRef = null
let inputAlive = null

// Collects garbage while the engine "runs", then records whether the staged
// buffer survived.
async function whileRunning() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    globalThis.gc()
  }
  alive = ref.deref() !== undefined
  if (inputRef) inputAlive = inputRef.deref() !== undefined
}

fakeEngines(binding, {
  backendInfo: { backendDevice: 'GPU', backendId: 5, backendName: 'WebGPU' },
  answer: (name, args, engine) => {
    // The fake's call log would otherwise keep the staged chunk itself.
    engine.calls.length = 0
    if (name === 'qvac_web_stage_audio' || name === 'qvac_web_stage_floats') {
      ref ??= new WeakRef(args[2].buffer)
      return 0
    }
    if (name === 'qvac_web_stream_start') {
      engine.result = JSON.stringify({ maxBufferSamples: 30 * 16000 })
      return Promise.resolve(0)
    }
    if (name === 'qvac_web_stream_step') {
      const [native, jobId, , end] = args
      return whileRunning().then(() => {
        if (end === 1) {
          engine.options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify({ totalTime: 1 }))
        }
        return 0
      })
    }
    return undefined
  },
  run: async (options, [native, jobId]) => {
    await whileRunning()
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify({ totalTime: 1 }))
    return 0
  }
})

async function main() {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set('/models/m.bin', new FakeFile('m.bin', 1))
  files.set('/models/vad.bin', new FakeFile('vad.bin', 1))
  let ended
  const done = new Promise((resolve) => (ended = resolve))
  const params =
    mode === 'parakeet' || mode === 'parakeet-stream'
      ? { engineType: 'parakeet', modelPath: '/models/m.bin' }
      : {
          engineType: 'whisper',
          contextParams: { model: '/models/m.bin' },
          whisperConfig: { vad_model_path: '/models/vad.bin' }
        }
  const handle = binding.createInstance({}, params, (_owner, event) => {
    if (event === 'JobEnded' || event === 'Error') ended(event)
  })
  await binding.activate(handle)
  if (mode === 'whisper-stream') {
    binding.startStreaming(handle, { vadModelPath: '/models/vad.bin', jobId: 1 })
    binding.appendStreamingAudio(handle, {
      type: 'audio',
      input: new Uint8Array(new Float32Array(1 << 19).buffer),
      audio_format: 'f32le'
    })
    binding.endStreaming(handle)
  } else if (mode === 'parakeet-stream') {
    const started = binding.startStreaming(handle, {})
    await started
    await binding.appendStreamingAudio(handle, {
      type: 'audio',
      input: new Float32Array(1 << 18)
    })
    binding.endStreaming(handle)
  } else {
    // Staged in more than one chunk, so the probe sees a staged buffer while
    // the caller's input is no longer referenced here.
    let input = mode === 'parakeet' ? new Float32Array(1 << 19) : new Uint8Array(1 << 21)
    inputRef = new WeakRef(input.buffer)
    binding.runJob(handle, { type: 'audio', input, audio_format: 'f32le' })
    input = null
  }
  const event = await done
  console.log(JSON.stringify({ mode, event, alive, inputAlive }))
  await binding.destroyInstance(handle)
}

main()
