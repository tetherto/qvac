import TranslationNmtcpp, { type TranslationNmtcppFiles } from '@qvac/translation-nmtcpp'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import { requestParams } from '@/schemas/request-base'
import {
  definePlugin,
  defineHandler,
  translateRequestSchema,
  translateResponseSchema,
  ModelType,
  nmtConfigBaseSchema,
  ADDON_NMT,
  type ModelSrcInput,
  type CreateModelParams,
  type PluginModelResult,
  type NmtConfig,
  type ResolveContext,
  type ResolveResult
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { translate } from '@/plugins/ops/translate'
import { attachModelExecutionMs } from '@/profiling/model-execution'
import {
  nmtConfigFor,
  nmtFilesFor,
  nmtParamsFor
} from '@/plugins/builtin/nmtcpp-translation/load-files'
import { nmtFitRequest } from '@/plugins/builtin/nmtcpp-translation/fit'
import {
  resolveBergamotVocab,
  type PivotModelConfig
} from '@/plugins/builtin/nmtcpp-translation/resolve-vocab'
import {
  assertTranslatePsyNanoLanguages,
  assertTranslatePsyNanoPivot,
  resolveTranslatePsyNanoPack
} from '@/plugins/builtin/nmtcpp-translation/translatepsy-nano'

function createNmtModel(modelId: string, files: TranslationNmtcppFiles, nmtConfig: NmtConfig) {
  const logger = createStreamLogger(modelId, ModelType.nmtcppTranslation)
  registerAddonLogger(modelId, ModelType.nmtcppTranslation, logger)

  const model = new TranslationNmtcpp({
    files,
    params: nmtParamsFor(nmtConfig),
    config: nmtConfigFor(nmtConfig, files.pivotModel),
    logger,
    opts: { stats: true }
  })

  return { model }
}

export const nmtPlugin = definePlugin({
  modelType: ModelType.nmtcppTranslation,
  displayName: 'NMT (nmtcpp)',
  addonPackage: ADDON_NMT,
  loadConfigSchema: nmtConfigBaseSchema,
  fitRequest: nmtFitRequest,
  assessFit: TranslationNmtcpp.assessFit,

  async resolveConfig(
    cfg: Record<string, unknown>,
    ctx: ResolveContext
  ): Promise<ResolveResult<Record<string, unknown>>> {
    const { srcVocabSrc, dstVocabSrc, pivotModel, ...nmtConfig } = cfg as {
      srcVocabSrc?: ModelSrcInput
      dstVocabSrc?: ModelSrcInput
      pivotModel?: PivotModelConfig
    } & NmtConfig

    if (nmtConfig.engine !== 'Bergamot') {
      return { config: nmtConfig }
    }

    // TranslatePsy Nano packs are told apart by their source path, which only
    // this hook sees: the resolved path of a registry download is a cache set
    // directory. A detected en-xx pack resolves to `targetTag: true`, which
    // createModel and the translate op read.
    const nanoPack = resolveTranslatePsyNanoPack({
      targetTag: nmtConfig.targetTag,
      modelSrc: ctx.modelSrc
    })
    if (nanoPack) {
      assertTranslatePsyNanoLanguages(nanoPack, nmtConfig.from, nmtConfig.to, !!pivotModel)
    }
    if (pivotModel) {
      assertTranslatePsyNanoPivot(pivotModel.modelSrc, nmtConfig.to)
    }

    const bergamotConfig = {
      ...nmtConfig,
      ...(nanoPack?.direction === 'en-xx' && { targetTag: true }),
      ...(pivotModel && { pivotModel })
    }

    return resolveBergamotVocab(bergamotConfig, ctx, srcVocabSrc, dstVocabSrc, pivotModel)
  },

  createModel(params: CreateModelParams): PluginModelResult {
    const nmtConfig = (params.modelConfig ?? {}) as NmtConfig
    const files = nmtFilesFor(params.modelPath, params.artifacts ?? {})

    const { model } = createNmtModel(params.modelId, files, nmtConfig)

    return { model }
  },

  provides: [CAPABILITY_CONTRACTS.translation],
  handlers: {
    translate: defineHandler({
      requestSchema: translateRequestSchema,
      responseSchema: translateResponseSchema,
      streaming: true,
      // nmtcpp 0.7.0 exposes response.cancel(), but the translate op is not
      // wired for addon-level cancellation yet — we keep soft-cancel (stop
      // yielding, drop result, skip post-processing; the C++ work may run to
      // completion).
      cancel: { scope: 'none' },

      handler: async function* (request, _inputStream, context) {
        const stream = translate(
          requestParams(request),
          request.requestId,
          request.sessionId,
          context
        )
        try {
          let result = await stream.next()

          while (!result.done) {
            yield {
              type: 'translate' as const,
              token: result.value
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats } = result.value
          yield attachModelExecutionMs(
            {
              type: 'translate' as const,
              token: '',
              done: true,
              ...(stats && { stats })
            },
            modelExecutionMs
          )
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    })
  },

  logging: {
    module: () => import('@qvac/translation-nmtcpp/addonLogging'),
    namespace: ModelType.nmtcppTranslation
  }
})
