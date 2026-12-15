'use strict'

const fs = require('bare-fs')
const process = require('bare-process')
const { loadConversationBinding, reportError } = require('./conversation-mic.js')

const POLL_INTERVAL_MS = 25
const STDOUT_FD = 1

function writeEvent(line) {
  fs.writeSync(STDOUT_FD, line + '\n')
}

async function streamConversation(binding, options) {
  const session = binding.openLiveConversation({ ...options, emitInputLevel: true })
  const controls = process.stdin
  const stop = () => binding.stopLiveConversation(session)
  try {
    controls.once('data', stop)
    controls.once('end', stop)
    process.once('SIGINT', stop)
    for (;;) {
      const { events, done } = binding.pollLiveConversation(session)
      for (const event of events) writeEvent(event.trimEnd())
      if (done) break
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }
  } finally {
    process.removeListener('SIGINT', stop)
    controls.destroy()
    stop()
  }
}

async function main() {
  const binding = loadConversationBinding()
  const [command, encodedOptions] = process.argv.slice(2)
  if (command === '--list-devices') writeEvent(binding.listLiveConversationDevices().trimEnd())
  else if (command === '--session' && encodedOptions) {
    await streamConversation(binding, JSON.parse(encodedOptions))
  } else {
    throw new Error(
      'Usage: bare examples/conversation-events.js --list-devices | --session options'
    )
  }
}

main().catch(reportError)
