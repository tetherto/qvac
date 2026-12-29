'use strict'

// The conversation verbs of the shipped prebuild. Nothing here opens an audio
// device: the phone test app declares no microphone permission, and iOS kills
// an app that opens the microphone without a usage description.
const fs = require('bare-fs')
const path = require('bare-path')
const test = require('brittle')
const {
  binding,
  ensureMobileManifestModel,
  getTestPaths,
  isMobile,
  loadGgufOrSkip,
  platform
} = require('./parakeet-helpers.js')

const SAMPLE_RATE = 16000
// The first load also registers every Fabric backend.
const LOAD_TIMEOUT_MS = 2 * 60 * 1000
const TURN_TIMEOUT_MS = 10 * 60 * 1000
// CPU mode rejects a loaded Vulkan backend on Windows before any model loads.
const loadOptions = { skip: platform === 'win32', timeout: LOAD_TIMEOUT_MS }

const missingPath = path.join(getTestPaths().modelsDir, 'missing-conversation-model.gguf')
const missingModels = {
  asrModelPath: missingPath,
  llmModelPath: missingPath,
  ttsModelPath: missingPath
}

function readSpeech() {
  const bytes = fs.readFileSync(path.join(getTestPaths().samplesDir, 'sample.raw'))
  const pcm = new Float32Array(Math.floor(bytes.length / 2))
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2) / 32768
  return pcm
}

async function collectEvents(session) {
  const collected = []
  try {
    for (;;) {
      const { events, done } = binding.pollLiveConversation(session)
      for (const line of events) collected.push(JSON.parse(line))
      if (done) return collected
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  } finally {
    binding.stopLiveConversation(session)
  }
}

test('the prebuild exports the conversation verbs', (t) => {
  for (const verb of [
    'runConversationTurn',
    'openLiveConversation',
    'pollLiveConversation',
    'stopLiveConversation',
    'respondLiveConversationTool',
    'listLiveConversationDevices'
  ]) {
    t.is(typeof binding[verb], 'function', verb)
  }
})

test('conversation validates requests before loading models', (t) => {
  const pcm = new Float32Array(1)
  t.exception(() => binding.runConversationTurn(), /conversation options/)
  t.exception(
    () => binding.runConversationTurn({ pcm: new Float32Array(SAMPLE_RATE * 30 + 1) }),
    /utterance limit/
  )
  t.exception(
    () => binding.runConversationTurn({ ...missingModels, pcm, useGpu: true, llmGpuLayers: 0 }),
    /useGpu requires a positive llmGpuLayers/
  )
  t.exception(
    () => binding.openLiveConversation({ ...missingModels, captureDevice: 0.5 }),
    /captureDevice must be a device index/
  )
  t.exception(() => binding.pollLiveConversation({}), /live conversation handle/)
})

test('a recorded turn reports a missing model', loadOptions, async (t) => {
  await t.exception(
    binding.runConversationTurn({ ...missingModels, pcm: new Float32Array(1) }),
    /failed to load GGUF/
  )
})

test('a live session reports a missing model and closes', loadOptions, async (t) => {
  const events = await collectEvents(binding.openLiveConversation(missingModels))
  t.alike(
    events.map((event) => event.state),
    ['loading', 'error', 'stopped']
  )
  t.ok(/failed to load GGUF/.test(events[1].message))
})

// Desktop covers a full turn in test/conversation, with models from the
// environment.
test(
  'a phone answers recorded speech with synthesized speech',
  { skip: !isMobile, timeout: TURN_TIMEOUT_MS },
  async (t) => {
    const asrModelPath = await loadGgufOrSkip(t, 'tdt', { quant: 'q4_0' })
    if (!asrModelPath) return
    const started = Date.now()
    const turn = await binding.runConversationTurn({
      asrModelPath,
      llmModelPath: await ensureMobileManifestModel('botpsy-0.8b-q4_k_m-imat.gguf'),
      ttsModelPath: await ensureMobileManifestModel('supertonic3-q4_0.gguf'),
      llmContextTokens: 2048,
      llmMaxTokens: 48,
      pcm: readSpeech()
    })
    console.log(`[conversation] turn took ${Date.now() - started} ms`)
    console.log(`[conversation] transcript: ${turn.transcript}`)
    console.log(`[conversation] reply: ${turn.reply}`)
    t.ok(turn.transcript.trim(), 'recognized the recording')
    t.ok(turn.reply.trim(), 'generated a reply')
    t.ok(turn.sampleRate > 0, 'reported the reply sample rate')
    t.ok(
      turn.pcm.some((sample) => sample !== 0),
      'synthesized audible speech'
    )
  }
)
