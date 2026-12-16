import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { sdkCommand, setCommandName } from '@/cli/command-name'

describe('sdkCommand', () => {
  afterEach(() => setCommandName('qvac-sdk'))

  it('names qvac-sdk by default', () => {
    assert.equal(sdkCommand(), 'qvac-sdk')
    assert.equal(sdkCommand('serve --openai'), 'qvac-sdk serve --openai')
  })

  it('names the command the tools ran as', () => {
    setCommandName('qvac sdk')
    assert.equal(sdkCommand(), 'qvac sdk')
    assert.equal(sdkCommand('doctor'), 'qvac sdk doctor')
  })
})
