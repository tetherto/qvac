'use strict'

/**
 * Cohere Transcribe 2.0 example: transcribes a whole recording in one of 14
 * languages. The model is two GGUF files: the decoder and its audio encoder
 * (`mmproj`).
 *
 * Usage:
 *   bare examples/cohere-transcribe.js --model <gguf> --encoder <mmproj.gguf>
 *        --audio <file.wav|file.raw> [--language en] [--clean] [--gpu]
 */

/* global Bare */
const path = require('bare-path')
const ASRGgml = require('../index.js')
const {
  parseWavFile,
  convertRawToFloat32,
  readFileAsStream,
  validatePaths
} = require('./parakeet-utils.js')

function parseArgs() {
  const args = { language: 'auto', clean: false, gpu: false }
  const argv = Bare.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--model') args.model = argv[++i]
    else if (arg === '--encoder') args.encoder = argv[++i]
    else if (arg === '--audio') args.audio = argv[++i]
    else if (arg === '--language') args.language = argv[++i]
    else if (arg === '--clean') args.clean = true
    else if (arg === '--gpu') args.gpu = true
  }
  return args
}

async function loadAudio(audioPath) {
  if (path.extname(audioPath).toLowerCase() === '.wav') return parseWavFile(audioPath)
  return convertRawToFloat32(await readFileAsStream(audioPath))
}

async function main() {
  const { model: modelPath, encoder, audio, language, clean, gpu } = parseArgs()
  if (!modelPath || !encoder || !audio) {
    console.error(
      'Usage: cohere-transcribe.js --model <gguf> --encoder <mmproj.gguf> --audio <file> [--language en] [--clean] [--gpu]'
    )
    Bare.exit(1)
  }
  if (!validatePaths({ model: modelPath, encoder, audio })) Bare.exit(1)

  const model = new ASRGgml({
    files: { model: modelPath, encoder },
    config: { engine: 'cohere-transcribe', cohereTranscribeConfig: { useGPU: gpu } }
  })
  try {
    await model.load()
    const response = await model.run(await loadAudio(audio), { language, clean })
    await response
      .onUpdate((segments) => {
        for (const { start, end, text } of segments) {
          console.log(`[${start.toFixed(1)}-${end.toFixed(1)}] ${text}`)
        }
      })
      .await()
    console.log('Stats:', response.stats)
  } finally {
    await model.unload()
  }
}

main().catch((error) => {
  console.error(error)
  Bare.exit(1)
})
