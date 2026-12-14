/**
 * A smoke run takes JS and only the clients a PR reaches: a change to a client's package, to its e2e runner, or to
 * what every client is generated from. A change to a runner alone must still run that client.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { smokeTakes } from '../../../packages/sdk/ci/e2e-report.mjs'

const CLIENTS = ['python', 'kotlin', 'swift']

test('a change to a client e2e runner takes only that client', () => {
  for (const language of CLIENTS) {
    const changed = [`packages/sdk-e2e/runners/${language}/README.md`]
    for (const other of CLIENTS) {
      assert.equal(smokeTakes(other, changed), other === language, `${language} runner, ${other} client`)
    }
  }
})

test('a change to a client package takes only that client', () => {
  assert.equal(smokeTakes('swift', ['packages/sdk-swift/Sources/QvacSDK/Features.swift']), true)
  assert.equal(smokeTakes('kotlin', ['packages/sdk-swift/Sources/QvacSDK/Features.swift']), false)
})

test('a change to what every client is generated from takes every client', () => {
  for (const language of CLIENTS) {
    assert.equal(smokeTakes(language, ['packages/sdk/src/schemas/completion.ts']), true)
  }
})

test('a change elsewhere takes no client, and JS always runs', () => {
  const changed = ['packages/sdk-e2e/runners/js/README.md', 'packages/sdk-e2e/catalog/completion-tests.ts']
  for (const language of CLIENTS) assert.equal(smokeTakes(language, changed), false)
  assert.equal(smokeTakes('js', changed), true)
})
