import { CleanPose, type WorldGround3D, type Ground3DResult } from '@qvac/classification-ggml'
import Buffer from 'bare-buffer'
import {
  ModelOperationNotSupportedError,
  InferenceCancelledError,
  InvalidResponseError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { nowMs } from '@/profiling/index'
import { buildUnaryResult } from '@/profiling/model-execution'
import { getRequestRegistry, withRequestContext } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import { getModel } from '@/runtime/model-registry'
import {
  ground3DResponseFor,
  ground3DRequestSchema,
  type Ground3DRequest,
  type Ground3DStats
} from '@/schemas/grounding-3d'
import { ModelType } from '@/schemas/model-types'
import { requestParent, type PluginHandlerContext } from '@/schemas/plugin'

function responseFor(request: Ground3DRequest, result: Ground3DResult) {
  try {
    return ground3DResponseFor(request).parse({
      type: 'ground3D',
      ...result,
      intrinsics: Array.from(result.intrinsics),
      detections: result.detections.map((d) => ({
        score: d.score,
        box2d: Array.from(d.box2d),
        ...(d.promptIndex !== undefined && { promptIndex: d.promptIndex }),
        ...(d.center && { center: Array.from(d.center) }),
        ...(d.dimensions && { dimensions: Array.from(d.dimensions) }),
        ...(d.rotation && { rotation: Array.from(d.rotation) }),
        ...(d.rpy && { rpy: Array.from(d.rpy) }),
        ...(d.corners && { corners: Array.from(d.corners) })
      }))
    })
  } catch (error) {
    throw new InvalidResponseError('ground3D', error)
  }
}

export async function ground3D(request: Ground3DRequest, context?: PluginHandlerContext) {
  const parsed = ground3DRequestSchema.parse(request)
  const { modelId, requestId, sessionId, image, query, rawRgb, intrinsics, scoreThreshold, topK } =
    parsed
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'grounding3D',
    modelId
  })
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const model = getModel(modelId) as unknown as WorldGround3D | CleanPose
  if (model instanceof CleanPose) {
    throw new ModelOperationNotSupportedError(
      modelId,
      ModelType.ggmlObjectPose,
      'ground3D',
      ['estimateObjectPose'],
      []
    )
  }
  let cancelling: Promise<void> | undefined
  const onAbort = () => {
    cancelling = model.cancel().catch((error: unknown) => {
      withRequestContext(getEngineLogger(), ctx).warn(
        `WorldGround3D cancel failed: ${String(error)}`
      )
    })
  }
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  ctx.scope.defer(async () => {
    ctx.signal.removeEventListener('abort', onAbort)
    // Keep the model slot until the native cancel has reached the running job.
    await cancelling
  })
  const started = nowMs()
  try {
    const nativeQuery =
      query.kind === 'visual'
        ? { kind: query.kind, prompts: query.prompts, units: query.units ?? 'norm1000' }
        : query
    const result = await model.infer(Buffer.from(image, 'base64'), nativeQuery, {
      ...(rawRgb && { rawRgb }),
      ...(intrinsics && { intrinsics }),
      ...(query.kind !== 'visual' && scoreThreshold !== undefined && { scoreThreshold }),
      ...(query.kind !== 'visual' && topK !== undefined && { topK })
    })
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
    const native = model.getRuntimeStats()
    const stats: Ground3DStats = {
      ...(native.total_time_ms !== undefined && { totalTime: native.total_time_ms }),
      ...(native.backend_id !== undefined && { backendId: native.backend_id }),
      ...(native.prompt_tokens !== undefined && { promptTokens: native.prompt_tokens }),
      ...(native.image_reused !== undefined && { imageReused: native.image_reused !== 0 }),
      ...(native.kept_image_bytes !== undefined && { keptImageBytes: native.kept_image_bytes }),
      ...(native.head_weight_bytes !== undefined && { headWeightBytes: native.head_weight_bytes })
    }
    return buildUnaryResult(responseFor(parsed, result), nowMs() - started, stats)
  } catch (error) {
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId, {}, error)
    ctx.state = 'failed'
    throw error
  }
}
