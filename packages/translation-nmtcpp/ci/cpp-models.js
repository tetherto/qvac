'use strict'

// Stages the Bergamot model the C++ tests load from models/unit-test/berg-en-it
// (BergamotValidation): the Firefox Translations en→it model, fetched the same
// way the integration tests fetch it. Without it those tests skip, so CI would
// not check that loading a model keeps the host's error handlers.
//
// Usage: bare ci/cpp-models.js

const path = require('bare-path')
const { ensureBergamotModelFiles } = require('../lib/bergamot-model-fetcher')

const dest = path.join(__dirname, '..', 'models', 'unit-test', 'berg-en-it')

ensureBergamotModelFiles('en', 'it', dest).then(
  (dir) => console.log(`[cpp-models] Bergamot en-it model at ${dir}`),
  (err) => {
    console.error(`[cpp-models] ${err.stack || err.message}`)
    Bare.exitCode = 1
  }
)
