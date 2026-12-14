import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { deprecationNotice } from '@/deprecation'

describe('deprecation notice', () => {
  it('names the subcommand and its qvac-sdk replacement', () => {
    assert.equal(
      deprecationNotice(['serve', '--openai']),
      'warning: `qvac serve` is deprecated and will be removed from @qvac/cli. ' +
        'Install @qvac/sdk-tools and run `qvac-sdk serve` instead.\n'
    )
  })

  it('leaves out flags and their values', () => {
    const notice = deprecationNotice(['--api-key', 'secret'])
    assert.match(notice, /`qvac` is deprecated/)
    assert.doesNotMatch(notice, /secret/)
  })

  it('leaves out a first argument that is not a command', () => {
    const notice = deprecationNotice(['sk-secret', 'serve'])
    assert.match(notice, /`qvac` is deprecated/)
    assert.doesNotMatch(notice, /sk-secret/)
  })

  it('handles no arguments', () => {
    assert.match(deprecationNotice([]), /run `qvac-sdk` instead/)
  })
})
