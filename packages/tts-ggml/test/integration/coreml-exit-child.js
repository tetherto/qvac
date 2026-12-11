'use strict'

// Child process of coreml-exit.test.js. Loads Parler with QVAC_COREML_CACHE_DIR
// set, so the engine generates and compiles its DAC Core ML model in the
// background, then unloads and exits after a delay while that job may still
// run: unloading does not wait for a Core ML load that has started. (An
// instance still loaded keeps the event loop alive, so Bare.exit() would not
// return.)
//
//   bare coreml-exit-child.js <parler.gguf> <delay-ms> exit|shutdown
//
// `shutdown` awaits TTSGgml.coremlShutdownForExit() before exiting. Prints
// `loaded`, `unloaded`, `drained <bool>` and `exiting` lines for the parent.

const process = require('bare-process')
const TTSGgml = require('../../index.js')

const [modelPath, delayArg, mode] = Bare.argv.slice(2)

async function main() {
  const options = {
    engine: TTSGgml.ENGINE_PARLER,
    files: { parlerModel: modelPath }
  }
  if (process.env.NO_GPU === 'true') options.config = { useGPU: false }

  const model = new TTSGgml(options)
  await model.load()
  console.log('loaded')

  await new Promise((resolve) => setTimeout(resolve, Number(delayArg)))
  await model.unload()
  console.log('unloaded')
  if (mode === 'shutdown') {
    const drained = await TTSGgml.coremlShutdownForExit(60000)
    console.log(`drained ${drained}`)
  }
  console.log('exiting')
  Bare.exit(0)
}

main().catch((err) => {
  console.error(err)
  Bare.exit(2)
})
