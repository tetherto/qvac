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
const WORKER_FLAG = '--conversation-worker'
const STOP_MESSAGE = 'stop'
const YOU_LABEL = 'You: '
const BOT_LABEL = 'Bot: '
const ERASE_LINE = '\r\x1b[2K'
const PREVIEW_ELLIPSIS = '... '

function terminalText(text) {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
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
  const result = await binding.runConversationTurn({ ...options, pcm })
  if (!result.transcript) return
  console.log(`You: ${terminalText(result.transcript)}`)
  console.log(`Bot: ${terminalText(result.reply)}`)
  if (result.pcm.length) await playReply(result)
}

function loadConversationBinding() {
  require('@qvac/fabric')
  const addon = process.env.QVAC_ASR_CONVERSATION_ADDON
  const binding = addon ? require.addon(addon) : require('../binding.js')
  if (typeof binding.openLiveConversation !== 'function') {
    throw new Error('Use an ASR addon built with ASR_BUILD_CONVERSATION=ON.')
  }
  return binding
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

  const binding = loadConversationBinding()
  const gpuLayers = env.QVAC_ASR_CONVERSATION_LLM_GPU_LAYERS
  const options = {
    ...modelPaths,
    useGpu: env.QVAC_ASR_CONVERSATION_GPU === '1',
    ttsPace: env.QVAC_ASR_CONVERSATION_TTS_PACE
  }
  if (gpuLayers !== undefined) options.llmGpuLayers = Number(gpuLayers)
  return { binding, options }
}

function fitPreview(text, columns) {
  const bytes = Buffer.from(text)
  if (bytes.length <= columns) return text
  // Bound the preview to one terminal row and start at a UTF-8 character boundary.
  let start = bytes.length - columns + PREVIEW_ELLIPSIS.length
  while ((bytes[start] & 0xc0) === 0x80) start++
  return PREVIEW_ELLIPSIS + bytes.subarray(start).toString()
}

function createDisplay(output) {
  const interactive = output.isTTY && process.env.TERM !== 'dumb'
  const printLine = interactive ? (line) => output.write(line + '\n') : (line) => console.log(line)
  let ready = false
  let preview
  let previewVisible = false
  let replyOpen = false
  const replyParts = []
  let failure

  function erasePreview() {
    if (previewVisible) output.write(ERASE_LINE)
    previewVisible = false
  }

  function drawPreview() {
    if (!interactive || replyOpen || !preview) return
    // Leave the last column free so autowrap cannot move the cursor to another row.
    const available = output.columns - YOU_LABEL.length - 1
    if (available <= PREVIEW_ELLIPSIS.length) return
    output.write(YOU_LABEL + fitPreview(preview.text, available))
    previewVisible = true
  }

  function updatePreview(event) {
    if (!interactive || (!event.text && preview?.turn !== event.turn)) return
    erasePreview()
    preview = event.text ? { turn: event.turn, text: terminalText(event.text) } : undefined
    drawPreview()
  }

  function writeReply(text) {
    if (interactive) {
      erasePreview()
      output.write((replyOpen ? ' ' : BOT_LABEL) + text)
      replyOpen = true
    } else {
      replyParts.push(text)
    }
  }

  function finishReply() {
    if (replyOpen) output.write('\n')
    if (replyParts.length) printLine(BOT_LABEL + replyParts.join(' '))
    replyOpen = false
    replyParts.length = 0
  }

  return {
    show(event) {
      if (event.type === 'assistant_text') {
        writeReply(terminalText(event.text))
      } else if (event.type === 'transcript_partial') {
        updatePreview(event)
      } else if (event.type === 'transcript') {
        erasePreview()
        finishReply()
        if (preview?.turn === event.turn) preview = undefined
        printLine(YOU_LABEL + terminalText(event.text))
      } else if (event.type === 'turn_end') {
        erasePreview()
        finishReply()
        if (preview?.turn === event.turn) preview = undefined
        drawPreview()
      } else if (event.type === 'notice' && event.actionable) {
        erasePreview()
        finishReply()
        printLine(terminalText(event.message))
        drawPreview()
      } else if (event.type === 'state') {
        if (event.state === 'error') failure = event.message
        else if (event.state === 'listening' && !ready) {
          ready = true
          printLine('Ready. Listening now.')
        }
      }
    },
    finish() {
      erasePreview()
      finishReply()
      if (failure) throw new Error(failure)
    }
  }
}

// A read-only tool for trying tool calls: "What time is it?"
const DEMO_TOOLS = [
  {
    name: 'get_current_time',
    description: 'Get the current local date and time.',
    parameters: JSON.stringify({ type: 'object', properties: {} }),
    readOnly: true
  }
]

function runDemoTool(event) {
  if (event.name === 'get_current_time') return JSON.stringify({ now: new Date().toString() })
  return JSON.stringify({ error: `Unknown tool ${event.name}` })
}

function liveOptions(env) {
  const options = {}
  if (env.QVAC_ASR_CONVERSATION_TOOLS === '1') options.tools = DEMO_TOOLS
  if (env.QVAC_ASR_CONVERSATION_AMPHIONLIVE_YIELD) {
    options.amphionLiveEncoderModelPath = env.QVAC_ASR_CONVERSATION_AMPHIONLIVE_ENCODER
    options.amphionLiveYieldModelPath = env.QVAC_ASR_CONVERSATION_AMPHIONLIVE_YIELD
  }
  if (env.QVAC_ASR_CONVERSATION_SYSTEM_PROMPT) {
    options.systemPrompt = env.QVAC_ASR_CONVERSATION_SYSTEM_PROMPT
  }
  return options
}

async function runLive(binding, models, { parent, output = process.stdout } = {}) {
  const { env } = process
  const session = binding.openLiveConversation({
    ...models,
    ...liveOptions(env),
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
  parent?.once('message', stop)
  parent?.once('disconnect', stop)
  const display = createDisplay(output)
  try {
    for (;;) {
      const { events, done } = binding.pollLiveConversation(session)
      for (const line of events) {
        const event = JSON.parse(line)
        if (event.type === 'tool_call') {
          binding.respondLiveConversationTool(session, event.id, runDemoTool(event))
        }
        display.show(event)
      }
      if (done) break
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }
    display.finish()
  } finally {
    process.removeListener('SIGINT', stop)
    parent?.removeListener('message', stop)
    parent?.removeListener('disconnect', stop)
    stop()
  }
}

async function main(args, parent) {
  if (args.length === 2 && args[0] === '--file') {
    const file = localAudioFile(args[1])
    const { binding, options } = loadConversation()
    const pcm = await readAudio(['-protocol_whitelist', 'file', '-i', file], MAX_RECORD_SECONDS)
    await talk(binding, options, pcm)
  } else if (args.length === 0) {
    const { binding, options } = loadConversation()
    await runLive(binding, options, { parent })
  } else {
    throw new Error('Usage: bare examples/conversation-mic.js [--file audio-file]')
  }
}

function reportError(error) {
  console.error(terminalText(error.message))
  process.exitCode = 1
}

async function runWorker(args) {
  const ParentChannel = require('bare-subprocess/parent')
  const parent = new ParentChannel()
  try {
    await main(args, parent)
  } catch (error) {
    process.exitCode = 1
    if (parent.connected) {
      await new Promise((resolve) => {
        parent.once('disconnect', resolve)
        parent.send(error.message)
      })
    }
  } finally {
    parent.disconnect()
    parent.unref()
  }
}

function runDemo(args) {
  return new Promise((resolve, reject) => {
    // Fabric writes native diagnostics directly to stderr. Report demo errors over IPC.
    const child = spawn(process.execPath, [__filename, WORKER_FLAG, ...args], {
      stdio: ['ignore', 'inherit', 'ignore', 'ipc']
    })
    let failure
    const stop = () => child.send(STOP_MESSAGE)
    process.on('SIGINT', stop)
    child.on('message', (message) => {
      failure = message
      child.disconnect()
    })
    child.once('error', (error) => {
      process.removeListener('SIGINT', stop)
      reject(error)
    })
    child.once('exit', (status, signal) => {
      process.removeListener('SIGINT', stop)
      if (status === 0) resolve()
      else reject(new Error(failure || `Conversation worker exited with ${signal || status}`))
    })
  })
}

module.exports = { talk, runLive, reportError, loadConversationBinding }

if (require.main === module) {
  const args = process.argv.slice(2)
  const run = args[0] === WORKER_FLAG ? runWorker(args.slice(1)) : runDemo(args)
  run.catch(reportError)
}
