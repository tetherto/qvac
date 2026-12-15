'use strict'

// Checks the Bergamot model the C++ tests load from models/unit-test/berg-en-it
// (BergamotValidation) before they run. In CI the models-download action
// stages it from the pinned registry snapshot (models.manifest.json,
// bergamot-enit-unit-test, target cpp:tests); a missing or renamed file fails
// here instead of letting those tests skip. Locally, --fetch first downloads
// the Firefox Translations en→it model into the same directory.
//
// Usage: bare ci/cpp-models.js [--fetch]

const fs = require('bare-fs')
const path = require('bare-path')

const dest = path.join(__dirname, '..', 'models', 'unit-test', 'berg-en-it')
// The files BergamotValidation loads.
const REQUIRED = ['model.enit.intgemm.alphas.bin', 'vocab.enit.spm']

function missingFiles() {
  return REQUIRED.filter((name) => !fs.existsSync(path.join(dest, name)))
}

async function main() {
  if (Bare.argv.includes('--fetch') && missingFiles().length > 0) {
    const { ensureBergamotModelFiles } = require('../lib/bergamot-model-fetcher')
    await ensureBergamotModelFiles('en', 'it', dest)
  }
  const missing = missingFiles()
  if (missing.length > 0) {
    throw new Error(`${dest} lacks ${missing.join(', ')}; the Bergamot C++ tests would skip`)
  }
  console.log(`[cpp-models] Bergamot en-it model at ${dest}`)
}

main().catch((err) => {
  console.error(`[cpp-models] ${err.message}`)
  Bare.exitCode = 1
})
