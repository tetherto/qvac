import type { RtmDetIns } from '@qvac/classification-ggml'
import Buffer from 'bare-buffer'
import { InferenceCancelledError, InvalidResponseError } from '@/errors/index'
import { nowMs } from '@/profiling/index'
import { buildUnaryResult, hasDefinedValues } from '@/profiling/model-execution'
import { getRequestRegistry } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import { getModel } from '@/runtime/model-registry'
import {
  defaultMaxInstances,
  segmentImageNativeResultSchema,
  segmentImageRequestSchema,
  type SegmentImageRequest
} from '@/schemas/instance-segmentation'
import { requestParent, type PluginHandlerContext } from '@/schemas/plugin'
import { rawRgbDimensions } from '@/schemas/raw-rgb'
import { typedArrayToBase64 } from '@/utils/encoding'

export async function segmentImage(request: SegmentImageRequest, context?: PluginHandlerContext) {
  const parsed = segmentImageRequestSchema.parse(request)
  const { modelId, requestId, sessionId, scoreThreshold, maxInstances } = parsed
  const rawRgb = rawRgbDimensions(parsed)
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'instanceSegmentation',
    modelId
  })
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const model = getModel(modelId) as unknown as RtmDetIns
  const started = nowMs()
  try {
    const result = await model.infer(Buffer.from(parsed.image, 'base64'), {
      ...(rawRgb !== undefined && { rawRgb }),
      ...(scoreThreshold !== undefined && { scoreThreshold }),
      maxInstances: maxInstances ?? defaultMaxInstances
    })
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
    if (rawRgb && (result.width !== rawRgb.width || result.height !== rawRgb.height)) {
      throw new InvalidResponseError(
        'segmentImage',
        new Error('Mask dimensions differ from the input image')
      )
    }
    const native = model.getRuntimeStats()
    const stats = {
      ...(native.total_time_ms !== undefined && { totalTime: native.total_time_ms }),
      ...(native.backend_id !== undefined && { backendId: native.backend_id }),
      ...(native.weight_bytes !== undefined && { weightBytes: native.weight_bytes }),
      ...(native.compute_bytes !== undefined && { computeBytes: native.compute_bytes })
    }
    const response = segmentImageNativeResultSchema.safeParse({
      type: 'segmentImage',
      width: result.width,
      height: result.height,
      instances: result.instances.map(({ classId, score, box, mask }) => ({
        classId,
        score,
        box: Array.from(box),
        mask
      })),
      ...(hasDefinedValues(stats) && { stats })
    })
    if (!response.success) throw new InvalidResponseError('segmentImage', response.error)
    const instances = response.data.instances.map(({ mask, ...detection }) => ({
      ...detection,
      mask: typedArrayToBase64(mask, Buffer)
    }))
    return buildUnaryResult({ ...response.data, instances }, nowMs() - started)
  } catch (error) {
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId, {}, error)
    ctx.state = 'failed'
    throw error
  }
}
