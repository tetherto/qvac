import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { deprecationNotice } from '@/deprecation'

describe('deprecation notice', () => {
  it('names the subcommand and its qvac sdk replacement', () => {
    assert.equal(
      deprecationNotice(['serve', '--openai']),
      'warning: `qvac serve` is deprecated and will be removed from @qvac/cli. ' +
        'Run `qvac sdk serve` instead.\n'
    )
  })

  it('leaves out flags and their values', () => {
    const notice = deprecationNotice(['--api-key', 'secret'])
    assert.match(notice, /running the SDK tools as `qvac` is deprecated/)
    assert.doesNotMatch(notice, /secret/)
  })

  it('leaves out a first argument that is not a command', () => {
    const notice = deprecationNotice(['sk-secret', 'serve'])
    assert.match(notice, /running the SDK tools as `qvac` is deprecated/)
    assert.doesNotMatch(notice, /sk-secret/)
  })

  it('names the command help was asked about', () => {
    assert.equal(
      deprecationNotice(['help', 'serve']),
      'warning: `qvac help serve` is deprecated and will be removed from @qvac/cli. ' +
        'Run `qvac sdk help serve` instead.\n'
    )
    assert.doesNotMatch(deprecationNotice(['help', 'sk-secret']), /sk-secret/)
  })

  it('handles no arguments', () => {
    assert.match(deprecationNotice([]), /Run `qvac sdk` instead/)
  })
})
