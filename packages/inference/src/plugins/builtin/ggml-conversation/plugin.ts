import {
  ModelLoadFailedError,
  ModelTypeMismatchError,
  PluginRequestValidationFailedError
} from '@/errors/index'
import { getModel, getModelEntry } from '@/runtime/model-registry'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import type { PluginHandlerContext } from '@/schemas/plugin'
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

/**
 * The conversation model a call acts on. The invoke is tracked on the model
 * it names, so params naming another model are refused: the work then always
 * runs on the model whose unload cancels it.
 */
function conversationModel(
  handler: string,
  request: { modelId: string },
  context: PluginHandlerContext | undefined
): ConversationModel {
  const { modelId } = request
  if (context?.modelId !== undefined && context.modelId !== modelId) {
    throw new PluginRequestValidationFailedError(
      handler,
      `params.modelId "${modelId}" must be the invoked model "${context.modelId}"`
    )
  }
  const model = getModel(modelId)
  if (!(model instanceof ConversationModel)) {
    throw new ModelTypeMismatchError(
      CONVERSATION_MODEL_TYPE,
      getModelEntry(modelId)?.local.modelType ?? typeof model
    )
  }
  return model
}

/** The stream a reply or stop names, in the caller's session. */
function ownerOf(request: { requestId: string }, context: PluginHandlerContext | undefined) {
  return { requestId: request.requestId, sessionId: context?.sessionId }
}

function createConversationModel(params: CreateModelParams): ConversationModel {
  const artifacts = params.artifacts ?? {}
  const asrModelPath = artifacts['asrModelPath']
  const ttsModelPath = artifacts['ttsModelPath']
  if (!asrModelPath || !ttsModelPath) {
    throw new ModelLoadFailedError('A conversation needs resolved ASR and TTS models')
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
        conversationModel('conversation', request, context).run(request, {
          signal: context?.signal,
          requestId: context?.requestId,
          sessionId: context?.sessionId,
          modelId: request.modelId
        })
    }),
    // A reply and a stop act on the running stream: they run as its child, so
    // a session with one active place can still answer and stop it.
    conversationToolResult: defineHandler({
      requestSchema: conversationToolResultRequestSchema,
      responseSchema: conversationToolResultResponseSchema,
      streaming: false,
      actsOn: (request) => request.requestId,
      handler: async (request, _inputStream, context) => ({
        accepted: conversationModel('conversationToolResult', request, context).respondToTool(
          ownerOf(request, context),
          request.id,
          request.result
        )
      })
    }),
    conversationStop: defineHandler({
      requestSchema: conversationStopRequestSchema,
      responseSchema: conversationStopResponseSchema,
      streaming: false,
      actsOn: (request) => request.requestId,
      handler: async (request, _inputStream, context) => ({
        stopped: conversationModel('conversationStop', request, context).stop(
          ownerOf(request, context)
        )
      })
    }),
    conversationDevices: defineHandler({
      requestSchema: conversationModelRequestSchema,
      responseSchema: conversationDevicesResponseSchema,
      streaming: false,
      handler: async (request, _inputStream, context) =>
        conversationModel('conversationDevices', request, context).devices()
    })
  }
})
