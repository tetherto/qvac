'use strict'

const Buffer = require('bare-buffer')
const fs = require('bare-fs')
const path = require('bare-path')
const process = require('bare-process')
const { spawn } = require('bare-subprocess')

const SAMPLE_RATE = 16000
const PCM_FORMAT = 'f32le'
const MAX_RECORD_SECONDS = 30
const POLL_INTERVAL_MS = 25

function terminalText(text) {
  return text.replace(/\p{Cc}/gu, ' ')
}

function localAudioFile(input) {
  const resolved = path.resolve(input)
  const remote = (file) => process.platform === 'win32' && /^[\\/]{2}/.test(file)
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(input) || remote(resolved)) {
    throw new Error('--file requires a local audio file')
  }
  const file = fs.realpathSync(resolved)
  if (remote(file) || !fs.statSync(file).isFile()) {
    throw new Error('--file requires a local audio file')
  }
  return file
}

function runAudioTool(tool, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, {
      stdio: [input ? 'pipe' : 'ignore', input ? 'ignore' : 'pipe', 'inherit'],
      windowsHide: true
    })
    const chunks = []
    const stop = () => child.kill('SIGTERM')
    process.once('SIGINT', stop)
    child.on('error', reject)
    child.on('close', (code, signal) => {
      process.removeListener('SIGINT', stop)
      if (code === 0) resolve(Buffer.concat(chunks))
      else reject(new Error(`${tool} exited with ${signal || code}`))
    })
    if (input) {
      child.stdin.on('error', reject)
      child.stdin.end(input)
    } else {
      child.stdout.on('data', (chunk) => chunks.push(chunk))
      child.stdout.on('error', reject)
    }
  })
}

async function readAudio(input, seconds) {
  const bytes = await runAudioTool('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    ...input,
    '-t',
    String(seconds),
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(SAMPLE_RATE),
    '-f',
    PCM_FORMAT,
    'pipe:1'
  ])
  const pcm = new Float32Array(bytes.length / Float32Array.BYTES_PER_ELEMENT)
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = bytes.readFloatLE(i * Float32Array.BYTES_PER_ELEMENT)
  }
  if (pcm.length === 0) throw new Error('FFmpeg returned no audio')
  return pcm
}

async function playReply({ pcm, sampleRate }) {
  const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  await runAudioTool(
    'ffplay',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nodisp',
      '-autoexit',
      '-f',
      PCM_FORMAT,
      '-ar',
      String(sampleRate),
      '-ch_layout',
      'mono',
      'pipe:0'
    ],
    bytes
  )
}

async function talk(binding, options, pcm) {
  console.log('Thinking...')
  const result = await binding.runConversationTurn({ ...options, pcm })
  if (!result.transcript) {
    console.log('No speech recognized.')
    return
  }
  console.log(`You: ${terminalText(result.transcript)}`)
  console.log(`Assistant: ${terminalText(result.reply)}`)
  if (result.pcm.length) await playReply(result)
}

function loadConversation() {
  const { env } = process
  const modelPaths = {
    asrModelPath: env.QVAC_ASR_CONVERSATION_ASR,
    llmModelPath: env.QVAC_ASR_CONVERSATION_LLM,
    ttsModelPath: env.QVAC_ASR_CONVERSATION_TTS
  }
  if (!Object.values(modelPaths).every(Boolean)) {
    throw new Error(
      'Set QVAC_ASR_CONVERSATION_ASR, QVAC_ASR_CONVERSATION_LLM and QVAC_ASR_CONVERSATION_TTS.'
    )
  }

  require('@qvac/fabric')
  const binding = env.QVAC_ASR_CONVERSATION_ADDON
    ? require.addon(env.QVAC_ASR_CONVERSATION_ADDON)
    : require('../binding.js')
  if (typeof binding.openLiveConversation !== 'function') {
    throw new Error('Use an ASR addon built with ASR_BUILD_CONVERSATION=ON.')
  }
  return { binding, options: modelPaths }
}

function createDisplay() {
  let answering = false
  let failure
  function finishLine() {
    if (answering) process.stdout.write('\n')
    answering = false
  }
  return {
    show(event) {
      if (event.type === 'assistant_text') {
        process.stdout.write((answering ? ' ' : 'Assistant: ') + terminalText(event.text))
        answering = true
      } else if (event.type === 'transcript') {
        finishLine()
        console.log(`You: ${terminalText(event.text)}`)
      } else if (event.type === 'notice' || event.type === 'turn_end') {
        finishLine()
        if (event.type === 'notice') console.log(terminalText(event.message))
      } else if (event.type === 'state') {
        if (event.state === 'error') failure = event.message
        else if (event.message) console.log(terminalText(event.message))
      }
    },
    finish() {
      finishLine()
      if (failure) throw new Error(failure)
    }
  }
}

async function runLive(binding, models) {
  const { env } = process
  const session = binding.openLiveConversation({
    ...models,
    speechVadModelPath: env.QVAC_ASR_CONVERSATION_VAD,
    captureDevice:
      env.QVAC_ASR_CONVERSATION_CAPTURE_DEVICE === undefined
        ? undefined
        : Number(env.QVAC_ASR_CONVERSATION_CAPTURE_DEVICE),
    playbackDevice:
      env.QVAC_ASR_CONVERSATION_PLAYBACK_DEVICE === undefined
        ? undefined
        : Number(env.QVAC_ASR_CONVERSATION_PLAYBACK_DEVICE)
  })
  const stop = () => binding.stopLiveConversation(session)
  process.on('SIGINT', stop)
  const display = createDisplay()
  try {
    for (;;) {
      const { events, done } = binding.pollLiveConversation(session)
      for (const event of events) display.show(JSON.parse(event))
      if (done) break
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }
    display.finish()
  } finally {
    process.removeListener('SIGINT', stop)
    stop()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 2 && args[0] === '--file') {
    const file = localAudioFile(args[1])
    const { binding, options } = loadConversation()
    const pcm = await readAudio(['-protocol_whitelist', 'file', '-i', file], MAX_RECORD_SECONDS)
    await talk(binding, options, pcm)
  } else if (args.length === 0) {
    const { binding, options } = loadConversation()
    await runLive(binding, options)
  } else {
    throw new Error('Usage: bare examples/conversation-mic.js [--file audio-file]')
  }
}

function reportError(error) {
  console.error(terminalText(error.message))
  process.exitCode = 1
}

module.exports = { talk, reportError }

if (require.main === module) main().catch(reportError)
