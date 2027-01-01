'use strict'

// Run as `bare --expose-gc audio-retention-probe.js <mode>`: hands audio to the
// browser binding over a fake engine and reports, on stdout as JSON, whether
// the audio staged for an engine call was still reachable while the engine
// ran it. Modes: whisper-stream.
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')

class FakeFile {
  constructor(name, size) {
    this.name = name
    this.size = size
  }

  slice() {
    return new FakeFile(this.name, 0)
  }
}

// A minimal fake engine: `answer(name, args, engine)` handles the calls the
// probe cares about; everything else succeeds.
function fakeEngines(binding, { answer }) {
  binding._setEngineFactoryForTest((options) => {
    const engine = {
      options,
      calls: [],
      result: '{}',
      nextNative: 7,
      FS: {
        filesystems: { WORKERFS: { stream_ops: { read: () => 0 } } },
        mkdirTree() {},
        mount() {},
        unmount() {},
        rmdir() {}
      },
      ccall(name, _returnType, _types, args = []) {
        engine.calls.push([name, ...args])
        const status = answer(name, args, engine)
        if (status !== undefined) return status
        if (name === 'qvac_web_create') return engine.nextNative++
        if (name === 'qvac_web_result') return engine.result
        if (name === 'qvac_web_backend_info') {
          engine.result = JSON.stringify({ backendName: 'WebGPU' })
          return 0
        }
        return 0
      }
    }
    return engine
  })
}

const mode = Bare.argv[Bare.argv.length - 1]
let ref = null
let alive = null

// Collects garbage while the engine "runs", then records whether the staged
// buffer survived.
async function whileRunning() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    globalThis.gc()
  }
  alive = ref.deref() !== undefined
}

fakeEngines(binding, {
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
  }
})

async function main() {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set('/models/m.bin', new FakeFile('m.bin', 1))
  files.set('/models/vad.bin', new FakeFile('vad.bin', 1))
  let ended
  const done = new Promise((resolve) => (ended = resolve))
  const handle = binding.createInstance(
    {},
    {
      engineType: 'whisper',
      contextParams: { model: '/models/m.bin' },
      whisperConfig: { vad_model_path: '/models/vad.bin' }
    },
    (_owner, event) => {
      if (event === 'JobEnded' || event === 'Error') ended(event)
    }
  )
  await binding.activate(handle)
  if (mode === 'whisper-stream') {
    binding.startStreaming(handle, { vadModelPath: '/models/vad.bin', jobId: 1 })
    binding.appendStreamingAudio(handle, {
      type: 'audio',
      input: new Uint8Array(new Float32Array(1 << 19).buffer),
      audio_format: 'f32le'
    })
    binding.endStreaming(handle)
  }
  const event = await done
  console.log(JSON.stringify({ mode, event, alive }))
  await binding.destroyInstance(handle)
}

main()
