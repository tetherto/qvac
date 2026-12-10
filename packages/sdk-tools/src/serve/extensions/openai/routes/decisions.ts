import { HttpError } from '@/serve/lib/http-error'
import {
  decide,
  getLoadedModelInfo,
  RequestValidationFailedError,
  SDK_CLIENT_ERROR_CODES
} from '@qvac/sdk'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { requireModel } from '@/serve/core/plugins/require-model'
import { decisionsBody, decisionsResult } from '@/serve/extensions/openai/schemas/decisions'
import { openaiState } from '@/serve/extensions/openai/state'
import { toDecideParams, toDecisionsResult } from '@/serve/extensions/openai/adapters/decisions'

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/decisions',
    {
      schema: {
        body: decisionsBody,
        response: { 200: decisionsResult },
        tags: ['Decisions'],
        summary: 'Create a decision',
        description:
          'Answer ordered predicate, choice, and score questions using a local decision model. Text and image inputs. Returns JSON without streaming.'
      },
      preHandler: requireModel('decision')
    },
    async (req) => {
      const { sdkModelId, alias } = req.qvacModel!
      const state = openaiState(app.qvac)
      const params = toDecideParams(req.body, sdkModelId)
      const predicates = req.body.questions.some((question) => question.type === 'predicate')
      if (predicates || params.files !== undefined) {
        const info = await (state.getLoadedModelInfoOverride ?? getLoadedModelInfo)({
          modelId: sdkModelId
        })
        // The SDK leaves `decision` out when the addon fails to report it.
        if (!info.decision) {
          throw new HttpError(
            500,
            'decision_info_failed',
            'Failed to read the decision model capabilities.'
          )
        }
        // A LEV model answers a predicate with a normalized rating, not a probability.
        if (predicates && info.decision.noul !== 'probability') {
          throw new HttpError(
            400,
            'unsupported_question',
            'This decision model does not return predicate probabilities.'
          )
        }
        if (params.files !== undefined && !info.decision.images) {
          throw new HttpError(
            400,
            'unsupported_input',
            'This decision model does not accept images. Its config needs a projectionModelSrc that reads images.'
          )
        }
      }
      const run = (state.decideOverride ?? decide)(params)
      req.bindCancel(run.requestId)
      app.qvac.logger.info(`  decisions model=${alias} questions=${req.body.questions.length}`)
      return toDecisionsResult(await run.catch(rethrow), req.body, alias)
    }
  )
}

// The model rejects questions it cannot take, such as more score levels than it supports.
function rethrow(err: unknown): never {
  const code = (err as { code?: unknown } | null)?.code
  if (
    err instanceof RequestValidationFailedError ||
    code === SDK_CLIENT_ERROR_CODES.REQUEST_VALIDATION_FAILED
  ) {
    throw new HttpError(400, 'invalid_question', (err as Error).message)
  }
  throw err
}

export default plugin
