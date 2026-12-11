'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const process = require('bare-process')

const fixturePath = process.env.QVAC_COHERE_FIXTURE
if (!fixturePath) throw new Error('QVAC_COHERE_FIXTURE must name a Cohere test fixture JSON file')
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
const { transcribeCohere } = require('../../index.js')

test('Cohere transcribes audio and returns timestamped words', async (t) => {
  const chunks = await transcribeCohere(fixture.options)
  t.is(chunks.map((chunk) => chunk.text.trim()).join(' '), fixture.transcript)
  t.alike(
    chunks.flatMap((chunk) => chunk.words),
    fixture.words
  )
})

test('Cohere aligns reference text through the addon', async (t) => {
  const chunks = await transcribeCohere({ ...fixture.options, referenceText: fixture.transcript })
  t.alike(chunks, [{ text: fixture.transcript, words: fixture.words }])
})

test('Cohere returns native errors as Promise rejections', async (t) => {
  await t.exception.all(
    transcribeCohere({ ...fixture.options, audio: `${fixture.options.audio}.missing` }),
    /cannot load audio/
  )
})
