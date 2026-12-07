'use strict'

// Engines whose models no default lane stages (MOSS-TTS, MOSS-Speech,
// MOSS-SFX, Pocket) gate their integration tests on an environment variable
// and skip without it. A lane that stages one lists it in
// QVAC_TTS_GGML_REQUIRED_FIXTURES (comma-separated: moss, moss-speech,
// moss-sfx, pocket); a missing fixture then fails instead of skipping, so that
// lane cannot pass without exercising the engine. Without the variable a
// missing fixture stays a reported skip.

const proc = require('bare-process')
const test = require('brittle')

const REQUIRED_FIXTURES_ENV = 'QVAC_TTS_GGML_REQUIRED_FIXTURES'
const KNOWN_FIXTURES = ['moss', 'moss-speech', 'moss-sfx', 'pocket']

const reported = new Set()

function requiredFixtures(env = proc.env || {}) {
  return new Set(
    String(env[REQUIRED_FIXTURES_ENV] || '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
  )
}

function unknownRequiredFixtures(env = proc.env || {}) {
  return [...requiredFixtures(env)].filter((name) => !KNOWN_FIXTURES.includes(name))
}

// The failure a missing fixture reports, or null when it is present or not
// required.
function missingFixtureMessage(name, present, hint, env = proc.env || {}) {
  if (present || !requiredFixtures(env).has(name)) return null
  return `${REQUIRED_FIXTURES_ENV} requires the ${name} fixture: ${hint}`
}

// Call beside the tests a fixture gates. When the fixture is required and
// missing it registers one failing test (once per process, as every
// integration file shares one); the gated tests still skip. Returns whether
// the fixture is present.
function requireFixture(name, present, hint) {
  const unknown = unknownRequiredFixtures()
  if (unknown.length > 0 && !reported.has('#unknown')) {
    reported.add('#unknown')
    test(`${REQUIRED_FIXTURES_ENV} names known fixtures`, (t) => {
      t.fail(`unknown fixtures ${unknown.join(', ')}; known: ${KNOWN_FIXTURES.join(', ')}`)
    })
  }
  const message = missingFixtureMessage(name, present, hint)
  if (message && !reported.has(name)) {
    reported.add(name)
    test(`${name} fixture is provisioned`, (t) => {
      t.fail(message)
    })
  }
  return present
}

module.exports = {
  REQUIRED_FIXTURES_ENV,
  KNOWN_FIXTURES,
  requiredFixtures,
  unknownRequiredFixtures,
  missingFixtureMessage,
  requireFixture
}
