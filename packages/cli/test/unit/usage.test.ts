import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { usageError } from '@/usage'

describe('usage error', () => {
  it('points a top-level SDK command to qvac sdk', () => {
    assert.equal(usageError(['doctor']), 'error: `qvac doctor` is now `qvac sdk doctor`.\n')
    assert.equal(
      usageError(['serve', 'openai', '--api-key', 'secret']),
      'error: `qvac serve` is now `qvac sdk serve`, with the same arguments.\n'
    )
  })

  it('points help for a top-level SDK command to qvac sdk', () => {
    assert.equal(
      usageError(['help', 'serve']),
      'error: `qvac help serve` is now `qvac sdk serve --help`.\n'
    )
    assert.equal(
      usageError(['--help', 'fit']),
      'error: `qvac --help fit` is now `qvac sdk fit --help`.\n'
    )
  })

  it('leaves out flags and their values', () => {
    const message = usageError(['--api-key', 'secret'])
    assert.match(message, /unknown command/)
    assert.doesNotMatch(message, /secret/)
  })

  it('leaves out a first argument that is not a command', () => {
    const message = usageError(['sk-secret', 'serve'])
    assert.match(message, /unknown command/)
    assert.doesNotMatch(message, /sk-secret/)
    assert.doesNotMatch(usageError(['help', 'sk-secret']), /sk-secret/)
  })
})
