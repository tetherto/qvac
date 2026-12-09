'use strict'

const process = require('bare-process')

require('@qvac/fabric')
const binding = require.addon(process.env.QVAC_ASR_CONVERSATION_ADDON)
const missing = './missing-conversation-model.gguf'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForLoad(session) {
  const deadline = Date.now() + 1000
  while (Date.now() < deadline) {
    const { events } = binding.pollLiveConversation(session)
    if (events.some((event) => JSON.parse(event).state === 'loading')) return
    await wait(10)
  }
  binding.stopLiveConversation(session)
  throw new Error('The session did not enter model loading')
}

async function main() {
  let session = binding.openLiveConversation({
    asrModelPath: missing,
    llmModelPath: missing,
    ttsModelPath: missing,
    testDelayModelLoad: true
  })
  await waitForLoad(session)
  const weak = new WeakRef(session)
  session = null
  // WeakRef keeps its target alive until this JS job ends.
  await wait(0)

  const start = Date.now()
  const timer = wait(20)
  globalThis.gc()
  await timer
  if (weak.deref() !== undefined) throw new Error('The session handle was not collected')
  if (Date.now() - start >= 1000) throw new Error('The native finalizer blocked a JavaScript timer')
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
