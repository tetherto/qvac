'use strict'

const { talk, reportError } = require('../../../examples/conversation-mic.js')

async function main() {
  const binding = {
    runConversationTurn() {
      return Promise.resolve({
        transcript: 'Captured\u001b[2Jspeech',
        reply: 'Model\u001b[31mreply',
        pcm: new Float32Array()
      })
    }
  }
  await talk(binding, {}, new Float32Array())
  throw new Error('Playback failed\u001b[0m')
}

main().catch(reportError)
