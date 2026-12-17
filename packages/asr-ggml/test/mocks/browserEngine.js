'use strict'

// A fake of the WebAssembly engine binding.browser.js drives, for unit tests:
// it records every engine call and mount, and answers the job runs through
// `run`. The engine itself is checked in Chrome (docs/browser.md).

class FakeFile {
  constructor(name, size) {
    this.name = name
    this.size = size
  }

  slice() {
    return new FakeFile(this.name, 0)
  }
}

// Installs a factory that makes one fake engine per load and returns the list
// they are added to. `run(options, args, engine)` answers qvac_web_run,
// qvac_web_run_parakeet and qvac_web_run_moss; qvac_web_backend_info reports
// `backendInfo`.
// `answer(name, args, engine)`, when it returns a status, answers that call
// instead.
function fakeEngines(binding, { run, backendInfo, answer = () => undefined }) {
  const engines = []
  binding._setEngineFactoryForTest((options) => {
    const engine = {
      options,
      calls: [],
      staged: [],
      mounts: new Set(),
      result: '{}',
      nextNative: 7,
      FS: {
        filesystems: { WORKERFS: { stream_ops: { read: () => 0 } } },
        mkdirTree() {},
        mount: (_fs, { files }, mountpoint) => {
          engine.mounts.add(mountpoint)
          engine.calls.push(['mount', mountpoint, files.map((file) => file.name)])
        },
        unmount: (mountpoint) => {
          engine.mounts.delete(mountpoint)
          engine.calls.push(['unmount', mountpoint])
        },
        rmdir() {}
      },
      ccall(name, _returnType, _types, args = []) {
        engine.calls.push([name, ...args])
        const status = answer(name, args, engine)
        if (status !== undefined) return status
        // Unique per model, as the engine's handles are.
        if (name === 'qvac_web_create') return engine.nextNative++
        if (name === 'qvac_web_result') return engine.result
        if (name === 'qvac_web_backend_info') {
          engine.result = JSON.stringify(backendInfo)
          return 0
        }
        if (name === 'qvac_web_stage_audio' || name === 'qvac_web_stage_floats') {
          // Which path staged it: the engine reads Parakeet audio only from
          // the float staging, and Whisper audio only from the byte staging.
          const chunk = Uint8Array.from(args[2])
          chunk.floats = name === 'qvac_web_stage_floats'
          engine.staged.push(chunk)
          return 0
        }
        if (
          (name === 'qvac_web_run_parakeet' || name === 'qvac_web_run_moss') &&
          engine.staged.some((chunk) => !chunk.floats)
        ) {
          engine.result = JSON.stringify({ error: 'Parakeet audio was staged as bytes' })
          return -1
        }
        if (name === 'qvac_web_run' && engine.staged.some((chunk) => chunk.floats)) {
          engine.result = JSON.stringify({ error: 'Whisper audio was staged as floats' })
          return -1
        }
        if (name === 'qvac_web_fit') {
          // A fitter that sizes the load.
          engine.result = JSON.stringify({ sized: true, reason: 'fits' })
          return 0
        }
        if (
          name === 'qvac_web_run' ||
          name === 'qvac_web_run_parakeet' ||
          name === 'qvac_web_run_moss'
        ) {
          return run(options, args, engine)
        }
        return 0
      }
    }
    engines.push(engine)
    return engine
  })
  return engines
}

module.exports = { FakeFile, fakeEngines }
