'use strict'

const process = require('bare-process')

require('@qvac/fabric')
const binding = require.addon(process.env.QVAC_ASR_CONVERSATION_ADDON)
const missing = './missing-conversation-model.gguf'
const request = {
  asrModelPath: process.env.QVAC_ASR_CONVERSATION_ASR,
  llmModelPath: missing,
  ttsModelPath: missing,
  pcm: new Float32Array(1)
}

async function recordedFailure(options) {
  try {
    await binding.runConversationTurn(options)
  } catch (error) {
    return error.message
  }
  throw new Error('Expected a recorded model load failure')
}

async function liveFailure(options) {
  const session = binding.openLiveConversation(options)
  let failure
  try {
    for (;;) {
      const { events, done } = binding.pollLiveConversation(session)
      for (const line of events) {
        const event = JSON.parse(line)
        if (event.state === 'error') failure = event.message
      }
      if (done) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  } finally {
    binding.stopLiveConversation(session)
  }
  if (!failure) throw new Error('Expected a live model load failure')
  return failure
}

async function main() {
  const initialFailure = process.argv[2] === 'live' ? liveFailure : recordedFailure
  const initialError = await initialFailure(request)
  if (!initialError.includes('Failed to load language model')) throw new Error(initialError)

  const nextError = await recordedFailure({ ...request, asrModelPath: missing })
  if (!nextError.includes('failed to load GGUF')) throw new Error(nextError)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
