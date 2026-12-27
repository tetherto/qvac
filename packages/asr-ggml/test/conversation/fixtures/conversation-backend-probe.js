'use strict'

const fs = require('bare-fs')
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

async function gpuTurn(useGpu) {
  const bytes = fs.readFileSync(process.env.QVAC_ASR_CONVERSATION_PCM)
  const pcm = new Float32Array(bytes.length / Float32Array.BYTES_PER_ELEMENT)
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = bytes.readFloatLE(i * Float32Array.BYTES_PER_ELEMENT)
  }
  const result = await binding.runConversationTurn({
    ...request,
    llmModelPath: process.env.QVAC_ASR_CONVERSATION_LLM,
    ttsModelPath: process.env.QVAC_ASR_CONVERSATION_TTS,
    ...(useGpu ? { useGpu } : { llmGpuLayers: 99 }),
    pcm
  })
  if (!result.transcript || !result.reply || !result.pcm.some((sample) => sample !== 0)) {
    throw new Error('Expected a transcript and a spoken reply from the GPU turn')
  }
}

async function checkCpuBackendOverride() {
  const initialFailure = process.argv[2] === 'live' ? liveFailure : recordedFailure
  const initialError = await initialFailure(request)
  if (!initialError.includes('Failed to load language model')) throw new Error(initialError)

  const nextError = await recordedFailure({ ...request, asrModelPath: missing })
  if (!nextError.includes('failed to load GGUF')) throw new Error(nextError)
}

const mode = process.argv[2]
const run =
  mode === 'gpu' || mode === 'speech-gpu'
    ? gpuTurn(mode === 'speech-gpu')
    : checkCpuBackendOverride()
run.catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
