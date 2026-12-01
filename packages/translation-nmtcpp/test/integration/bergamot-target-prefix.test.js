'use strict'

/* global Bare */

/**
 * Bergamot target prefix — real-addon tests
 *
 * Bergamot splits each input into sentences and wraps sentences over 127
 * tokens into separate segments, then decodes every piece on its own. A target
 * tag that selects the output language therefore has to be on every piece,
 * not only at the start of the input. With `target_prefix` set, the addon
 * splits and wraps inputs itself and tags each piece.
 *
 * Covered with real models:
 *   - TranslatePsy-EuroNano en-xx (Tiny), `##DE` tag, `##FR` per-input override
 *   - Firefox Translations en→pt, whose `>>por<<` token the wrapper sets
 *
 * Usage:
 *   bare test/integration/bergamot-target-prefix.test.js
 */

// Same unhandled-rejection guard as bergamot.test.js: a network failure while
// fetching a model must fail the run rather than abort the process.
let _targetPrefixUnhandledRejection = null
if (typeof Bare !== 'undefined' && Bare.on) {
  Bare.on('unhandledRejection', (err) => {
    console.error('[target-prefix] Unhandled rejection:', err && (err.stack || err.message || err))
    if (!_targetPrefixUnhandledRejection) _targetPrefixUnhandledRejection = err
  })
  Bare.on('beforeExit', () => {
    if (_targetPrefixUnhandledRejection) {
      console.error('[target-prefix] FATAL: tests had unhandled rejections, exiting with code 1')
      if (typeof Bare.exit === 'function') Bare.exit(1)
      else if (typeof process !== 'undefined' && process.exit) process.exit(1)
    }
  })
}

const test = require('brittle')
const path = require('bare-path')
const fs = require('bare-fs')
const TranslationNmtcpp = require('@qvac/translation-nmtcpp')
const {
  ensureBergamotPairModel,
  ensureTranslatePsyEuroNanoEnXx,
  createLogger,
  TEST_TIMEOUT
} = require('./utils')

const SENTENCES = [
  'The weather was cold this morning.',
  'My sister bought fresh bread at the market.',
  'We will travel to the mountains next summer.'
]
const MULTI_SENTENCE = SENTENCES.join(' ')

// One sentence of well over 128 SentencePiece tokens: Bergamot wraps it into
// several segments, and the last ones are where an untagged piece used to
// land.
const LONG_SENTENCE =
  'The small village by the river has an old stone bridge, a bakery that ' +
  'opens before sunrise, a school with a garden where the children grow ' +
  'tomatoes and beans, a library that lends books to everyone who lives in ' +
  'the valley, and a market square where farmers sell cheese, honey, apples ' +
  'and potatoes every Saturday, while the older people sit on wooden benches ' +
  'under the trees and talk about the weather, the harvest and the news from ' +
  'the city, and in the evening the families walk along the river to watch ' +
  'the sun go down behind the hills, and the fishermen bring their boats back ' +
  'to the harbour and repair their nets for the next day, and the teacher ' +
  'prepares the lessons for the morning while the baker goes to sleep early ' +
  'because he has to wake up in the middle of the night to bake the bread ' +
  'that the whole village will eat for breakfast with butter and jam'

// Frequent function words that belong to one of these languages only, enough
// to tell the targets apart (no "in", "was", "das", "que", "da": shared).
const STOPWORDS = {
  en: ['the', 'and', 'of', 'to', 'is', 'that', 'with', 'for', 'who', 'their'],
  de: ['der', 'die', 'das', 'und', 'den', 'dem', 'ist', 'mit', 'ein', 'eine', 'von', 'zu', 'auf'],
  fr: ['le', 'la', 'les', 'et', 'une', 'dans', 'pour', 'qui', 'sur', 'est'],
  pt: ['o', 'os', 'e', 'do', 'dos', 'uma', 'para', 'com', 'no', 'na', 'ao', 'pelo', 'pela']
}

function stopwordCounts(text) {
  const words = text.toLowerCase().match(/[\p{L}']+/gu) || []
  const counts = {}
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    counts[lang] = words.filter((w) => list.includes(w)).length
  }
  return counts
}

// The language with strictly the most function words, or null on a tie.
function dominantLanguage(text) {
  const counts = stopwordCounts(text)
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a])
  return counts[ranked[0]] > counts[ranked[1]] ? ranked[0] : null
}

// The last third of a text, by words: where the wrapped segments of a long
// sentence end up.
function tail(text) {
  const words = text.trim().split(/\s+/)
  return words.slice(Math.floor((words.length * 2) / 3)).join(' ')
}

function lastWords(text, count) {
  return text.trim().split(/\s+/).slice(-count).join(' ')
}

function wordCount(text) {
  return text.trim().split(/\s+/).filter(Boolean).length
}

async function translate(model, input) {
  const response = await model.run(input)
  let output = ''
  await response
    .onUpdate((data) => {
      output += data
    })
    .await()
  return output
}

async function withModel(args, fn) {
  const model = new TranslationNmtcpp(args)
  try {
    await model.load()
    await fn(model)
  } finally {
    try {
      await model.unload()
    } catch (_) {}
  }
}

async function euroNanoArgs(targetPrefix) {
  const files = await ensureTranslatePsyEuroNanoEnXx()
  return {
    files: { model: files.model, srcVocab: files.vocab, dstVocab: files.vocab },
    params: { srcLang: 'en', dstLang: 'de' },
    config: {
      modelType: TranslationNmtcpp.ModelTypes.Bergamot,
      beamsize: 1,
      normalize: 1,
      target_prefix: targetPrefix
    },
    logger: createLogger()
  }
}

async function enPtArgs() {
  const modelDir = await ensureBergamotPairModel('en', 'pt')
  const allFiles = fs.readdirSync(modelDir)
  const modelFile = allFiles.find((f) => f.includes('.intgemm') && f.includes('.bin'))
  const vocabFile = allFiles.find((f) => f.includes('.spm'))
  const vocab = path.join(modelDir, vocabFile)
  return {
    files: { model: path.join(modelDir, modelFile), srcVocab: vocab, dstVocab: vocab },
    params: { srcLang: 'en', dstLang: 'pt' },
    config: { modelType: TranslationNmtcpp.ModelTypes.Bergamot, beamsize: 1, normalize: 1 },
    logger: createLogger()
  }
}

// ---------------------------------------------------------------------------
// TranslatePsy-EuroNano en-xx
// ---------------------------------------------------------------------------

test(
  'TranslatePsy-EuroNano en-xx - every sentence of a multi-sentence input gets the tag',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    await withModel(await euroNanoArgs('##DE'), async (model) => {
      const whole = await translate(model, MULTI_SENTENCE)
      const separate = await model.runBatch(SENTENCES)
      t.comment(`whole:    "${whole}"`)
      t.comment(`separate: ${JSON.stringify(separate)}`)

      // The batch decodes the same three tagged sentences in one Bergamot
      // call, so the multi-sentence run must match it piece for piece. An
      // untagged second or third sentence would decode differently.
      t.is(whole, separate.join(' '), 'multi-sentence output equals its tagged sentences joined')
      for (let i = 0; i < separate.length; i++) {
        t.is(dominantLanguage(separate[i]), 'de', `sentence ${i + 1} is German`)
      }
      t.absent(/##[A-Z]{2,3}/.test(whole), 'no tag in the output')
    })
  }
)

test(
  'TranslatePsy-EuroNano en-xx - a sentence over 128 tokens is tagged in every wrapped segment',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    await withModel(await euroNanoArgs('##DE'), async (model) => {
      const german = await translate(model, LONG_SENTENCE)
      const french = await translate(model, `##FR ${LONG_SENTENCE}`)
      t.comment(`##DE: "${german}"`)
      t.comment(`##FR: "${french}"`)
      t.comment(`##DE tail stopwords: ${JSON.stringify(stopwordCounts(tail(german)))}`)
      t.comment(`##FR tail stopwords: ${JSON.stringify(stopwordCounts(tail(french)))}`)

      t.ok(
        wordCount(german) >= wordCount(LONG_SENTENCE) / 2,
        'the whole sentence is translated, not only its first segment'
      )
      t.is(dominantLanguage(tail(german)), 'de', 'the last wrapped segments are German')
      // Bergamot decodes each segment on its own: an untagged last segment
      // decodes to the same words whichever tag the input started with.
      t.not(
        lastWords(german, 5),
        lastWords(french, 5),
        'the last wrapped segment follows the tag of its input'
      )
      t.is(
        dominantLanguage(tail(french)),
        'fr',
        'an input that starts with ##FR keeps French through its last segment'
      )
      t.absent(/##[A-Z]{2,3}/.test(german + french), 'no tag in the output')
    })
  }
)

test(
  'TranslatePsy-EuroNano en-xx - a batch mixes per-input tags with the default',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    await withModel(await euroNanoArgs('##DE'), async (model) => {
      const [french, german] = await model.runBatch([`##FR ${MULTI_SENTENCE}`, MULTI_SENTENCE])
      t.comment(`##FR: "${french}"`)
      t.comment(`##DE: "${german}"`)

      const frenchSentences = await model.runBatch(SENTENCES.map((s) => `##FR ${s}`))
      t.is(
        french,
        frenchSentences.join(' '),
        'the ##FR input carries its own tag on every sentence'
      )
      t.is(dominantLanguage(tail(french)), 'fr', 'the overridden input ends in French')
      t.is(dominantLanguage(tail(german)), 'de', 'the default input ends in German')
    })
  }
)

test(
  'TranslatePsy-EuroNano en-xx - load() rejects a prefix too long for one Bergamot segment',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    // Whitespace-free, so it passes the format check, but several hundred
    // tokens: no room is left in a 128-token segment for the source.
    const longPrefix = Array.from({ length: 300 }, (_, i) => String(i)).join('|')
    const model = new TranslationNmtcpp(await euroNanoArgs(longPrefix))
    try {
      await t.exception(model.load(), /target_prefix/, 'load() names the oversized target_prefix')
    } finally {
      try {
        await model.unload()
      } catch (_) {}
    }
  }
)

// ---------------------------------------------------------------------------
// Firefox Translations en→pt (>>por<< set by the wrapper)
// ---------------------------------------------------------------------------

test(
  'Bergamot en→pt - a blank entry keeps its place and the rest are translated',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    await withModel(await enPtArgs(), async (model) => {
      const results = await model.runBatch(['Hello.', '', 'Goodbye.', '   '])
      t.comment(`results: ${JSON.stringify(results)}`)
      t.is(results.length, 4, 'one result per input')
      t.is(results[1], '', 'the empty entry translates to an empty string')
      t.is(results[3], '', 'the whitespace-only entry translates to an empty string')
      t.is(results[0], await translate(model, 'Hello.'), 'the first entry is in its own place')
      t.is(results[2], await translate(model, 'Goodbye.'), 'the third entry is in its own place')
      t.ok(results[0].length > 0 && results[2].length > 0, 'the non-blank entries are translated')
    })
  }
)

test(
  'Bergamot en→pt - >>por<< reaches every sentence and wrapped segment',
  { timeout: TEST_TIMEOUT },
  async function (t) {
    await withModel(await enPtArgs(), async (model) => {
      const whole = await translate(model, MULTI_SENTENCE)
      const separate = await model.runBatch(SENTENCES)
      t.comment(`whole:    "${whole}"`)
      t.comment(`separate: ${JSON.stringify(separate)}`)
      t.is(whole, separate.join(' '), 'multi-sentence output equals its tagged sentences joined')
      t.is(dominantLanguage(separate[separate.length - 1]), 'pt', 'the last sentence is Portuguese')

      const long = await translate(model, LONG_SENTENCE)
      t.comment(`long: "${long}"`)
      t.comment(`long tail stopwords: ${JSON.stringify(stopwordCounts(tail(long)))}`)
      t.ok(wordCount(long) >= wordCount(LONG_SENTENCE) / 2, 'the whole long sentence is translated')
      t.is(dominantLanguage(tail(long)), 'pt', 'the last wrapped segments are Portuguese')
      t.absent(/>>\s*[a-z_]+\s*<</i.test(whole + long), 'no >>xxx<< token in the output')
    })
  }
)
