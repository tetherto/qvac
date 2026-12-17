/**
 * Live voice conversation (`startConversation`): microphone → TranscribePsy →
 * Qwen → Supertonic → speakers, with interruption and tool calls.
 *
 * Usage:
 *   npx tsx examples/conversation/live-conversation.ts
 *   QVAC_CONVERSATION_LLM=qwen3.8 npx tsx examples/conversation/live-conversation.ts
 *
 * Talk to it. Speak over a reply to interrupt it. Ask "What time is it?" or
 * "Roll a twenty-sided die" to make it call a tool; it keeps talking while the
 * tool runs. Press Ctrl+C to stop.
 *
 * The default language model is Qwen3 4B (about 2.5 GB). `qwen3.8` selects
 * Qwen 3.8 27B (about 18 GB), which needs a machine with enough memory.
 *
 * AmphionLive barge-in, which ignores coughs and humming during a reply, is
 * optional. Set QVAC_CONVERSATION_AMPHIONLIVE_ENCODER and
 * QVAC_CONVERSATION_AMPHIONLIVE_YIELD to local Fabric-converted GGUF files.
 *
 * Requirements: a desktop @qvac/asr-ggml prebuild with the conversation
 * engine, a microphone and speakers. Use headphones to keep the reply out of
 * the microphone.
 */
import {
  loadModel,
  unloadModel,
  startConversation,
  type Conversation,
  type ConversationModelConfig,
  QWEN3_4B_INST_Q4_K_M,
  QWEN3_8_27B_MULTIMODAL_UD_Q4_K_XL,
  PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
  TTS_MULTILINGUAL_SUPERTONIC3_Q8_0,
  VAD_SILERO_5_1_2
} from '@qvac/sdk'

const { env } = process
const llm =
  env['QVAC_CONVERSATION_LLM'] === 'qwen3.8'
    ? QWEN3_8_27B_MULTIMODAL_UD_Q4_K_XL
    : QWEN3_4B_INST_Q4_K_M

const modelConfig: ConversationModelConfig = {
  asrModelSrc: PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
  ttsModelSrc: TTS_MULTILINGUAL_SUPERTONIC3_Q8_0,
  speechVadModelSrc: VAD_SILERO_5_1_2,
  asrLanguage: 'en',
  useGpu: true,
  systemPrompt:
    'You are a friendly voice assistant. Answer in one or two short spoken sentences. ' +
    'Use the tools for the time and for dice rolls.'
}
const encoder = env['QVAC_CONVERSATION_AMPHIONLIVE_ENCODER']
const yieldHead = env['QVAC_CONVERSATION_AMPHIONLIVE_YIELD']
if (encoder && yieldHead) {
  modelConfig.amphionLiveEncoderModelSrc = encoder
  modelConfig.amphionLiveYieldModelSrc = yieldHead
}

let modelId: string | null = null
let conversation: Conversation | null = null

async function cleanup() {
  console.log('\n▸ Stopping...')
  await conversation?.stop().catch(() => {})
  await conversation?.done.catch(() => {})
  if (modelId) await unloadModel({ modelId })
  console.log('▸ Done.')
}

process.on('SIGINT', () => {
  void cleanup().finally(() => process.exit(0))
})

try {
  console.log('▸ Loading the conversation models...')
  modelId = await loadModel({
    modelSrc: llm,
    modelType: 'ggml-conversation',
    modelConfig,
    onProgress: (p) => {
      const mb = (n: number) => (n / 1e6).toFixed(1)
      const line = `▸ Downloading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (p.percentage >= 100) process.stderr.write('\n')
    }
  })

  conversation = startConversation({
    modelId,
    tools: [
      {
        name: 'get_current_time',
        description: 'Get the current local date and time.',
        readOnly: true,
        handler: () => ({ now: new Date().toString() })
      },
      {
        name: 'roll_die',
        description: 'Roll a die with the given number of sides.',
        parameters: {
          type: 'object',
          properties: { sides: { type: 'integer', minimum: 2, maximum: 100 } },
          required: ['sides'],
          additionalProperties: false
        },
        handler: async ({ sides }: { sides: number }) => {
          // A slow tool: the assistant keeps speaking its preamble meanwhile.
          await new Promise((resolve) => setTimeout(resolve, 2000))
          return { sides, result: 1 + Math.floor(Math.random() * sides) }
        }
      }
    ]
  })

  for await (const event of conversation) {
    switch (event.type) {
      case 'state':
        if (event.state === 'listening' && event.turn === 0) {
          console.log('▸ Listening. Say something.')
        }
        if (event.state === 'error') console.error(`✖ ${event.message ?? 'Conversation failed'}`)
        break
      case 'transcript':
        console.log(`You: ${event.text}`)
        break
      case 'assistant_text':
        console.log(`Bot: ${event.text}`)
        break
      case 'tool_call':
        console.log(`▸ Tool ${event.name}(${JSON.stringify(event.arguments)})`)
        break
      case 'tool_result':
        console.log(`▸ Tool ${event.name} → ${event.result}`)
        break
      case 'turn_end':
        if (event.interrupted) console.log('▸ Interrupted.')
        break
      case 'notice':
        if (event.actionable) console.log(`▸ ${event.message}`)
        break
    }
  }
  await conversation.done
  await cleanup()
} catch (error) {
  console.error('✖', error instanceof Error ? error.message : error)
  await cleanup()
  process.exit(1)
}
