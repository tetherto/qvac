'use strict'

const process = require('bare-process')

require('@qvac/fabric')
const binding = require.addon(process.env.QVAC_ASR_CONVERSATION_ADDON)
const missing = './missing-conversation-model.gguf'

async function main() {
  globalThis.retainedConversation = binding.openLiveConversation({
    asrModelPath: missing,
    llmModelPath: missing,
    ttsModelPath: missing,
    testWaitForStop: true
  })
  for (;;) {
    const { events } = binding.pollLiveConversation(globalThis.retainedConversation)
    if (events.some((event) => JSON.parse(event).state === 'listening')) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  console.log('Retaining the idle session while exiting')
  Bare.exit(0)
}

main().catch((error) => {
  console.error(error.message)
  Bare.exit(1)
})
