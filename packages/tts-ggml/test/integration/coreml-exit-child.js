'use strict'

// Child process of coreml-exit.test.js. Loads Parler with QVAC_COREML_CACHE_DIR
// set, so the engine generates and compiles its DAC Core ML model in the
// background, then exits after a delay while that job may still run.
//
//   bare coreml-exit-child.js <parler.gguf> <delay-ms> exit|shutdown
//
// `shutdown` awaits TTSGgml.coremlShutdownForExit() before exiting. Prints
// `loaded`, `drained <bool>` and `exiting` lines for the parent.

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

  setTimeout(async () => {
    if (mode === 'shutdown') {
      const drained = await TTSGgml.coremlShutdownForExit(60000)
      console.log(`drained ${drained}`)
    }
    console.log('exiting')
    Bare.exit(0)
  }, Number(delayArg))
}

main().catch((err) => {
  console.error(err)
  Bare.exit(2)
})
