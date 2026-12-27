'use strict'

const fs = require('bare-fs')
const process = require('bare-process')
const { talk, runLive, reportError } = require('../../../examples/conversation-mic.js')

async function live(output) {
  const events = [
    { type: 'state', state: 'loading', message: 'Loading models.' },
    { type: 'state', state: 'warming', message: 'Warming up.' },
    { type: 'state', state: 'listening', message: 'Ready. Listening now.' },
    { type: 'transcript_partial', turn: 1, text: 'A wrong guess' },
    { type: 'transcript_partial', turn: 1, text: 'First' },
    { type: 'transcript', turn: 1, text: 'First\r\nquestion' },
    { type: 'assistant_text', text: 'First\u2028answer.' },
    { type: 'notice', message: 'Response interrupted.' },
    { type: 'transcript_partial', turn: 2, text: 'This long preview ends with a question' },
    { type: 'assistant_text', text: 'Still on the same line.' },
    { type: 'turn_end', turn: 1 },
    { type: 'state', state: 'listening', message: 'Ready. Listening now.' },
    { type: 'transcript_partial', turn: 2, text: '' },
    { type: 'notice', actionable: true, message: 'Please repeat in a shorter turn.' },
    { type: 'transcript', turn: 2, text: 'Second question' },
    { type: 'assistant_text', text: 'Second answer.' },
    { type: 'notice', actionable: true, message: 'Synthesis failed\u001b[0m.' },
    { type: 'state', state: 'stopped', message: 'Stopped.' }
  ]
  const binding = {
    openLiveConversation() {},
    pollLiveConversation() {
      const event = events.shift()
      return { events: [JSON.stringify(event)], done: events.length === 0 }
    },
    stopLiveConversation() {}
  }
  await runLive(binding, {}, { output })
}

async function main() {
  const binding = {
    runConversationTurn({ pcm }) {
      return Promise.resolve({
        transcript: pcm.length ? 'Captured\u001b[2Jspeech' : '',
        reply: 'Model\u001b[31mreply',
        pcm: new Float32Array()
      })
    }
  }
  await talk(binding, {}, new Float32Array())
  await talk(binding, {}, Float32Array.of(1))
  throw new Error('Playback failed\u001b[0m')
}

const terminal = {
  isTTY: true,
  columns: 21,
  write(text) {
    fs.writeSync(1, text)
  }
}

const mode = process.argv[2]
const isLive = mode === 'live' || mode === 'terminal'
const output = mode === 'terminal' ? terminal : undefined
const run = isLive ? live(output) : main()
run.catch(reportError)
