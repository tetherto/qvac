'use strict'

/**
 * TranscribePsy 2 Clean Mode example.
 *
 * Loads a TranscribePsy2-0.6B GGUF that carries the Clean Mode adapter and
 * transcribes one wav / raw 16 kHz PCM file twice: verbatim, then with
 * `parakeetConfig.cleanMode`, which leaves out fillers, repeated words and
 * false starts. Clean Mode is fixed when the model loads, so each pass loads
 * its own instance.
 *
 * Usage:
 *   bare examples/parakeet-clean-mode.js --model <gguf> --audio <file>
 */

/* global Bare */
const path = require('bare-path')
const process = require('bare-process')
const ASRGgml = require('../index.js')
const addonLogging = require('../addonLogging.js')
const {
  setupLogger,
  parseWavFile,
  convertRawToFloat32,
  readFileAsStream,
  validatePaths,
  printResults
} = require('./parakeet-utils.js')

const USAGE = 'Usage: bare examples/parakeet-clean-mode.js --model <gguf> --audio <file>'
const MODES = [
  { label: 'Verbatim', cleanMode: false },
  { label: 'Clean Mode', cleanMode: true }
]

function parseArguments(argv) {
  const args = { model: null, audio: null }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--model' || argument === '-m') args.model = argv[++index]
    else if (argument === '--audio' || argument === '-a') args.audio = argv[++index]
    else throw new Error(`Unknown argument: ${argument}\n${USAGE}`)
  }
  return args
}

async function loadAudio(audioPath) {
  if (path.extname(audioPath).toLowerCase() === '.wav') return parseWavFile(audioPath)
  return convertRawToFloat32(await readFileAsStream(audioPath))
}

function appendSegments(segments, output) {
  const items = Array.isArray(output) ? output : [output]
  for (const item of items) {
    if (item && item.text && item.toAppend) segments.push(item)
  }
}

async function transcribe(modelPath, audio, cleanMode) {
  const model = new ASRGgml({
    files: { model: modelPath },
    config: { engine: 'parakeet', parakeetConfig: { cleanMode } }
  })
  await model.load()
  const segments = []
  const response = await model.run(audio)
  await response.onUpdate((output) => appendSegments(segments, output)).await()
  await model.unload()
  return segments
}

async function transcribeInEachMode(modelPath, audio) {
  for (const mode of MODES) {
    console.log(`\n${mode.label}`)
    printResults(await transcribe(modelPath, audio, mode.cleanMode))
  }
}

async function main() {
  const args = parseArguments(Bare.argv.slice(2))
  if (!args.model || !args.audio) {
    console.error(USAGE)
    process.exit(1)
  }

  setupLogger(addonLogging)
  const modelPath = path.resolve(args.model)
  const audioPath = path.resolve(args.audio)
  if (!validatePaths({ model: modelPath, audio: audioPath })) {
    addonLogging.releaseLogger()
    process.exit(1)
  }

  console.log(`Model: ${modelPath}`)
  console.log(`Audio: ${audioPath}`)
  await transcribeInEachMode(modelPath, await loadAudio(audioPath))
  addonLogging.releaseLogger()
}

main().catch((err) => {
  console.error('Error:', err.message || err)
  addonLogging.releaseLogger()
  process.exit(1)
})
