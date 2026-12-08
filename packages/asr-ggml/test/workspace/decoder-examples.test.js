'use strict'

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const test = require('brittle')
const decodeToFile = require('../../examples/example.decoder.js')
const { transcribeAudio } = require('../../examples/parakeet-decode-audio.js')

const fixture = path.join(__dirname, '../../examples/parakeet-samples/sample_mp3.mp3')

test('both decoder examples deliver non-silent audio from the same compressed fixture', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-decoder-example-'))
  const output = path.join(directory, 'sample.s16le')
  t.teardown(() => {
    if (fs.existsSync(output)) fs.unlinkSync(output)
    fs.rmdirSync(directory)
  })

  await decodeToFile(fixture, output)
  const pcm = fs.readFileSync(output)
  t.ok(pcm.length > 0 && pcm.length % 2 === 0, 'the standalone example wrote PCM frames')
  t.ok(
    pcm.some((byte) => byte !== 0),
    'the PCM contains audible samples'
  )

  let audio
  const model = {
    run(samples) {
      audio = samples
      return { onUpdate: () => ({ await: () => Promise.resolve() }) }
    }
  }
  await transcribeAudio(model, fixture)
  t.ok(audio instanceof Float32Array, 'Parakeet received Float32 samples')
  t.is(audio.length * 2, pcm.length)
  t.ok(
    audio.every((sample, i) => sample === pcm.readInt16LE(i * 2) / 32768),
    'Parakeet received the same decoded samples as the PCM file'
  )
})
