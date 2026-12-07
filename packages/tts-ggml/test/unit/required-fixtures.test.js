'use strict'

const test = require('brittle')
const {
  REQUIRED_FIXTURES_ENV,
  requiredFixtures,
  unknownRequiredFixtures,
  missingFixtureMessage
} = require('../utils/requiredFixtures')

test('required fixtures: the variable lists fixtures, comma-separated', (t) => {
  t.alike([...requiredFixtures({})], [])
  t.alike(
    [...requiredFixtures({ [REQUIRED_FIXTURES_ENV]: ' moss , pocket,,' })],
    ['moss', 'pocket']
  )
})

test('required fixtures: a missing optional fixture is a skip, not a failure', (t) => {
  t.is(missingFixtureMessage('moss', false, 'set X', {}), null)
  t.is(missingFixtureMessage('moss', false, 'set X', { [REQUIRED_FIXTURES_ENV]: 'pocket' }), null)
})

test('required fixtures: a missing required fixture names the variable to set', (t) => {
  const message = missingFixtureMessage('moss', false, 'set QVAC_TEST_MOSS_MODEL_DIR', {
    [REQUIRED_FIXTURES_ENV]: 'moss'
  })
  t.ok(message.includes(REQUIRED_FIXTURES_ENV))
  t.ok(message.includes('QVAC_TEST_MOSS_MODEL_DIR'))
})

test('required fixtures: a present required fixture passes', (t) => {
  t.is(missingFixtureMessage('moss', true, 'set X', { [REQUIRED_FIXTURES_ENV]: 'moss' }), null)
})

test('required fixtures: an unknown name is reported rather than ignored', (t) => {
  t.alike(unknownRequiredFixtures({ [REQUIRED_FIXTURES_ENV]: 'moss,mos-speech' }), ['mos-speech'])
})
