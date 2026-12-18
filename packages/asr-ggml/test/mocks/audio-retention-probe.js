'use strict'

// Run as `bare --expose-gc audio-retention-probe.js <whisper|parakeet>`: starts
// one job on the browser binding over a fake engine and reports, on stdout as
// JSON, whether the job's audio was still reachable while the engine ran it.
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { FakeFile, fakeEngines } = require('./browserEngine.js')

const kind = Bare.argv[Bare.argv.length - 1]
let ref = null
let alive = null
fakeEngines(binding, {
  backendInfo: { backendDevice: 'GPU', backendId: 5, backendName: 'WebGPU' },
  answer: (name, args, engine) => {
    // The fake's call log would otherwise keep the staged chunk itself.
    engine.calls.length = 0
    if (name === 'qvac_web_stage_audio' || name === 'qvac_web_stage_floats') {
      ref ??= new WeakRef(args[2].buffer)
      return 0
    }
    return undefined
  },
  run: async (options, [native, jobId]) => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      globalThis.gc()
    }
    alive = ref.deref() !== undefined
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify({ totalTime: 1 }))
    return 0
  }
})

async function main() {
  ;(globalThis[MOUNTED_FILES_KEY] ??= new Map()).set('/models/m.bin', new FakeFile('m.bin', 1))
  let ended
  const done = new Promise((resolve) => (ended = resolve))
  const params =
    kind === 'parakeet'
      ? { engineType: 'parakeet', modelPath: '/models/m.bin' }
      : { engineType: 'whisper', contextParams: { model: '/models/m.bin' } }
  const handle = binding.createInstance({}, params, (_owner, event) => {
    if (event === 'JobEnded' || event === 'Error') ended(event)
  })
  await binding.activate(handle)
  // Staged in more than one chunk, so the probe sees a staged buffer while the
  // caller's input is no longer referenced here.
  let input = kind === 'parakeet' ? new Float32Array(1 << 19) : new Uint8Array(1 << 21)
  binding.runJob(handle, { type: 'audio', input, audio_format: 'f32le' })
  input = null
  const event = await done
  console.log(JSON.stringify({ kind, event, alive }))
  await binding.destroyInstance(handle)
}

main()
