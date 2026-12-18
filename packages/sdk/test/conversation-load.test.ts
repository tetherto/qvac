import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ModelType,
  PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
  QWEN3_4B_INST_Q4_K_M,
  TTS_MULTILINGUAL_SUPERTONIC3_Q8_0,
  VAD_SILERO_5_1_2,
  type Request
} from '@qvac/inference/surface'

const send = mock.fn(async (_input: Request, _opts?: unknown): Promise<unknown> => ({
  type: 'loadModel',
  success: true,
  modelId: 'conversation-model'
}))
mock.module('@/client/rpc/rpc-client', { namedExports: { send, stream: mock.fn() } })
const { loadModel } = await import('@/client/api/load-model')
const { ModelSrcTypeMismatchError } = await import('@/utils/errors-client')

test('loadModel sends a conversation whose modelSrc is a registry LLM constant', async () => {
  const modelId = await loadModel({
    modelSrc: QWEN3_4B_INST_Q4_K_M,
    modelType: 'ggml-conversation',
    modelConfig: {
      asrModelSrc: PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
      ttsModelSrc: TTS_MULTILINGUAL_SUPERTONIC3_Q8_0,
      speechVadModelSrc: VAD_SILERO_5_1_2
    }
  })
  assert.equal(modelId, 'conversation-model')
  assert.equal(send.mock.callCount(), 1)
  const [request] = send.mock.calls[0]!.arguments as [Record<string, unknown>]
  assert.equal(request['type'], 'loadModel')
  assert.equal(request['modelType'], 'ggml-conversation')
  assert.equal(request['modelSrc'], QWEN3_4B_INST_Q4_K_M.src)
  assert.equal(request['modelName'], 'QWEN3_4B_INST_Q4_K_M')
})

test('loadModel still refuses a speech constant as a conversation LLM', async () => {
  send.mock.resetCalls()
  await assert.rejects(
    loadModel({
      modelSrc: PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
      modelType: 'ggml-conversation',
      modelConfig: {
        asrModelSrc: PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
        ttsModelSrc: TTS_MULTILINGUAL_SUPERTONIC3_Q8_0
      }
    }),
    ModelSrcTypeMismatchError
  )
  await assert.rejects(
    loadModel({ modelSrc: QWEN3_4B_INST_Q4_K_M, modelType: ModelType.whispercppTranscription }),
    ModelSrcTypeMismatchError,
    'only a conversation takes an LLM constant of another type'
  )
  assert.equal(send.mock.callCount(), 0)
})
