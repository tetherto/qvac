'use strict'

/**
 * Target-Language Tag Example (multilingual Bergamot)
 *
 * TranslatePsy-EuroNano en-xx is one English-to-many Bergamot model that picks
 * its output language from a tag such as `##DE`. `config.target_prefix` puts
 * that tag on every sentence and wrapped segment Bergamot decodes. An input
 * that starts with its own tag (`##FR`) keeps it on all of its sentences, so
 * one batch can mix target languages.
 *
 * The Tiny model (~18 MB) is downloaded from Hugging Face on the first run.
 *
 * Usage:
 *   bare examples/target-prefix.example.js
 *   EURONANO_PATH=/path/to/en-xx/Tiny/intgemm bare examples/target-prefix.example.js
 *
 * Environment Variables:
 *   EURONANO_PATH - Directory holding model.intgemm.alphas.bin and vocab.spm
 *                   (default: ./model/TranslatePsy-EuroNano/en-xx/Tiny/intgemm)
 *
 * Enable verbose C++ logging:
 *   VERBOSE=1 bare examples/target-prefix.example.js
 */

const TranslationNmtcpp = require('..')
const fs = require('bare-fs')
const path = require('bare-path')
const process = require('bare-process')

const VERBOSE = process.env.VERBOSE === '1' || process.env.VERBOSE === 'true'

const logger = VERBOSE
  ? {
      info: (msg) => console.log('[C++ INFO]', msg),
      warn: (msg) => console.warn('[C++ WARN]', msg),
      error: (msg) => console.error('[C++ ERROR]', msg),
      debug: (msg) => console.log('[C++ DEBUG]', msg)
    }
  : null // null = suppress all C++ logs

// A fixed Hub revision, so the example always runs the same weights.
const REVISION = '3a5e1e4e2f7001ff5cfd79785bef03cf19281b73'
const FILES = ['model.intgemm.alphas.bin', 'vocab.spm']

async function ensureModel(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const fetch = require('bare-fetch')
  for (const name of FILES) {
    const dest = path.join(dir, name)
    if (fs.existsSync(dest)) continue
    const url = `https://huggingface.co/qvac/TranslatePsy-EuroNano/resolve/${REVISION}/en-xx/Tiny/intgemm/${name}`
    console.log(`Downloading ${name}...`)
    const response = await fetch(url, { redirect: 'follow', follow: 5 })
    if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${url}`)
    const partial = `${dest}.download`
    fs.writeFileSync(partial, Buffer.from(await response.arrayBuffer()))
    fs.renameSync(partial, dest)
  }
  return dir
}

async function main() {
  const dir = await ensureModel(
    process.env.EURONANO_PATH || './model/TranslatePsy-EuroNano/en-xx/Tiny/intgemm'
  )
  const vocab = path.join(dir, 'vocab.spm')

  const model = new TranslationNmtcpp({
    files: { model: path.join(dir, 'model.intgemm.alphas.bin'), srcVocab: vocab, dstVocab: vocab },
    params: { srcLang: 'en', dstLang: 'de' },
    config: {
      modelType: TranslationNmtcpp.ModelTypes.Bergamot,
      // Every input without a tag of its own is translated to German.
      target_prefix: '##DE'
    },
    logger
  })

  await model.load()
  try {
    const inputs = [
      'The weather was cold this morning. We will travel to the mountains next summer.',
      '##FR The weather was cold this morning. We will travel to the mountains next summer.',
      '##IT The weather was cold this morning. We will travel to the mountains next summer.'
    ]
    const outputs = await model.runBatch(inputs)
    for (let i = 0; i < inputs.length; i++) {
      console.log(`\n${inputs[i]}\n→ ${outputs[i]}`)
    }
  } finally {
    await model.unload()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
