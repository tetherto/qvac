'use strict'

const { FFmpegDecoder } = require('../../decoder-audio/index.js')
const fs = require('bare-fs')
const path = require('bare-path')
const process = require('bare-process')
const { Readable } = require('bare-stream')
const { pipeline } = require('bare-stream/promises')

const defaultInput = path.join(__dirname, 'samples/LastQuestion_long_EN.mp3')
const defaultOutput = path.join(__dirname, 'samples/LastQuestion_long_EN.out.s16le')

async function* decodedChunks(response) {
  for await (const { outputArray } of response.iterate()) {
    yield Buffer.from(outputArray.buffer, outputArray.byteOffset, outputArray.byteLength)
  }
}

async function main(inputPath = defaultInput, outputPath = defaultOutput) {
  if (!(await fs.exists(inputPath))) {
    console.log(`Place a sample MP3 at ${inputPath} to run the decoding example.`)
    return
  }

  const decoder = new FFmpegDecoder({ logger: console })
  try {
    await decoder.load()
    const response = decoder.run(fs.createReadStream(inputPath), { retainOutput: false })
    await pipeline(Readable.from(decodedChunks(response)), fs.createWriteStream(outputPath))
    console.log(`Written decoded audio to ${outputPath}`)
  } finally {
    await decoder.unload()
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Example failed:', error)
    process.exitCode = 1
  })
}

module.exports = main
