'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const path = require('bare-path')

const files = {
  decoder: '/models/decoder.gguf',
  encoder: '/models/encoder.gguf',
  tokenizer: '/models/alignment_tokenizer/tokenizer.json',
  audio: '/audio/sample.wav'
}
const expected = [
  {
    text: 'Hola.',
    words: [{ text: 'Hola.', start: 0.1, end: 0.3, ctc_start: 0.08, ctc_end: 0.32, refined: true }]
  }
]

function loadCohere(binding) {
  const filename = path.resolve(__dirname, '../../lib/cohere.js')
  const exports = {}
  new Function('exports', 'require', fs.readFileSync(filename, 'utf8'))(exports, () => binding)
  return exports.transcribeCohere
}

test('Cohere sends model files and preserves word timing fields', async (t) => {
  const requests = []
  const transcribeCohere = loadCohere({
    async transcribeCohere(request) {
      requests.push(request)
      return JSON.stringify(expected)
    }
  })

  t.alike(await transcribeCohere(files), expected)
  t.alike(requests[0], { ...files, language: 'auto', mode: 'verbatim', useGPU: false })
  t.alike(
    await transcribeCohere({
      ...files,
      language: 'es',
      mode: 'clean',
      useGPU: true,
      referenceText: 'Hola.'
    }),
    expected
  )
  t.alike(requests[1], {
    ...files,
    language: 'es',
    mode: 'clean',
    useGPU: true,
    referenceText: 'Hola.'
  })
})

test('Cohere rejects invalid options before calling the binding', async (t) => {
  const transcribeCohere = loadCohere({
    transcribeCohere() {
      t.fail('unexpected native call')
    }
  })
  await t.exception.all(transcribeCohere({ ...files, audio: '' }), /audio must be a non-empty path/)
  await t.exception.all(transcribeCohere({ ...files, language: 'english' }), /two-letter code/)
  await t.exception.all(transcribeCohere({ ...files, mode: 'raw' }), /verbatim or clean/)
  await t.exception.all(transcribeCohere({ ...files, useGPU: 'yes' }), /boolean/)
  await t.exception.all(transcribeCohere({ ...files, referenceText: 'a\0b' }), /null characters/)
})

test('Cohere reports a Fabric runtime without the binding', async (t) => {
  await t.exception.all(loadCohere({})(files), /runtime does not support Cohere/)
})
