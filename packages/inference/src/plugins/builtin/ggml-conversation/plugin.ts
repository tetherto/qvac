import { getModel } from '@/runtime/model-registry'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  ADDON_ASR,
  CONVERSATION_MODEL_TYPE,
  conversationConfigSchema,
  conversationDevicesResponseSchema,
  conversationEventSchema,
  conversationRequestSchema,
  conversationModelRequestSchema,
  conversationStopRequestSchema,
  conversationStopResponseSchema,
  conversationToolResultRequestSchema,
  conversationToolResultResponseSchema,
  type CreateModelParams,
  type ModelSrcInput,
  type ResolveContext
} from '@/schemas/index'
import { ConversationModel } from './model'

type ArtifactKey =
  | 'asrModelPath'
  | 'ttsModelPath'
  | 'speechVadModelPath'
  | 'amphionLiveEncoderModelPath'
  | 'amphionLiveYieldModelPath'

function conversationModel(modelId: string): ConversationModel {
  const model = getModel(modelId)
  if (!(model instanceof ConversationModel)) {
    throw new Error(`Model ${modelId} is not a conversation model`)
  }
  return model
}

function createConversationModel(params: CreateModelParams): ConversationModel {
  const artifacts = params.artifacts ?? {}
  const asrModelPath = artifacts['asrModelPath']
  const ttsModelPath = artifacts['ttsModelPath']
  if (!asrModelPath || !ttsModelPath) {
    throw new Error('A conversation needs resolved ASR and TTS models')
  }
  return new ConversationModel(
    {
      llmModelPath: params.modelPath,
      asrModelPath,
      ttsModelPath,
      speechVadModelPath: artifacts['speechVadModelPath'],
      amphionLiveEncoderModelPath: artifacts['amphionLiveEncoderModelPath'],
      amphionLiveYieldModelPath: artifacts['amphionLiveYieldModelPath']
    },
    params.modelConfig ?? {}
  )
}

/**
 * Fabric's live conversation loop from `@qvac/asr-ggml`: microphone → ASR →
 * LLM → TTS → speaker, with interruption and host tools. `modelSrc` is the
 * language model; the ASR, TTS, speech classifier and AmphionLive models
 * come from the model config.
 */
export const conversationPlugin = definePlugin({
  modelType: CONVERSATION_MODEL_TYPE,
  displayName: 'Conversation (ASR, LLM and TTS through Fabric)',
  addonPackage: ADDON_ASR,
  loadConfigSchema: conversationConfigSchema,
  provides: [CAPABILITY_CONTRACTS.conversation],

  async resolveConfig(cfg: Record<string, unknown>, ctx: ResolveContext) {
    const {
      asrModelSrc,
      ttsModelSrc,
      speechVadModelSrc,
      amphionLiveEncoderModelSrc,
      amphionLiveYieldModelSrc,
      ...settings
    } = conversationConfigSchema.parse(cfg)
    const sources: [ArtifactKey, ModelSrcInput | undefined][] = [
      ['asrModelPath', asrModelSrc],
      ['ttsModelPath', ttsModelSrc],
      ['speechVadModelPath', speechVadModelSrc],
      ['amphionLiveEncoderModelPath', amphionLiveEncoderModelSrc],
      ['amphionLiveYieldModelPath', amphionLiveYieldModelSrc]
    ]
    const resolved = await Promise.all(
      sources.map(async ([key, src]) =>
        src === undefined ? undefined : ([key, await ctx.resolveModelPath(src)] as const)
      )
    )
    const artifacts: Partial<Record<ArtifactKey, string>> = Object.fromEntries(
      resolved.filter((entry) => entry !== undefined)
    )
    return { config: settings, artifacts }
  },

  createModel: (params) => ({ model: createConversationModel(params) }),

  handlers: {
    conversation: defineHandler({
      requestSchema: conversationRequestSchema,
      responseSchema: conversationEventSchema,
      streaming: true,
      cancel: { scope: 'request' },
      handler: (request, _inputStream, context) =>
        conversationModel(request.modelId).run(request, {
          signal: context?.signal,
          requestId: context?.requestId
        })
    }),
    conversationToolResult: defineHandler({
      requestSchema: conversationToolResultRequestSchema,
      responseSchema: conversationToolResultResponseSchema,
      streaming: false,
      handler: async (request) => ({
        accepted: conversationModel(request.modelId).respondToTool(
          request.requestId,
          request.id,
          request.result
        )
      })
    }),
    conversationStop: defineHandler({
      requestSchema: conversationStopRequestSchema,
      responseSchema: conversationStopResponseSchema,
      streaming: false,
      handler: async (request) => ({
        stopped: conversationModel(request.modelId).stop(request.requestId)
      })
    }),
    conversationDevices: defineHandler({
      requestSchema: conversationModelRequestSchema,
      responseSchema: conversationDevicesResponseSchema,
      streaming: false,
      handler: async (request) => conversationModel(request.modelId).devices()
    })
  }
})
