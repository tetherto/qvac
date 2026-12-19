import { WorldGround3D, type CleanPose } from '@qvac/classification-ggml'
import Buffer from 'bare-buffer'
import { ModelOperationNotSupportedError, InferenceCancelledError } from '@/errors/index'
import { nowMs } from '@/profiling/index'
import { buildUnaryResult } from '@/profiling/model-execution'
import { getModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import {
  type EstimateObjectPoseRequest,
  type EstimateObjectPoseResponse,
  type ObjectPoseStats
} from '@/schemas/object-pose'
import { ModelType } from '@/schemas/model-types'
import { requestParent, type PluginHandlerContext } from '@/schemas/plugin'
import { base64ToOwnedBytes, typedArrayToBase64 } from '@/utils/encoding'

// The ImageNet channel statistics CleanPose's RGB branch expects.
const MEAN = [0.485, 0.456, 0.406] as const
const STD = [0.229, 0.224, 0.225] as const

/**
 * Converts a packed 8-bit RGB crop into the planar tensor CleanPose takes:
 * each channel scaled to [0, 1], minus its mean, divided by its deviation.
 */
export function normalizeObjectPoseCrop(image: Uint8Array): Float32Array {
  const pixels = image.length / 3
  const rgb = new Float32Array(image.length)
  for (let channel = 0; channel < 3; channel++) {
    const mean = MEAN[channel]!
    const std = STD[channel]!
    const plane = channel * pixels
    for (let i = 0; i < pixels; i++) {
      rgb[plane + i] = (image[i * 3 + channel]! / 255 - mean) / std
    }
  }
  return rgb
}

export async function estimateObjectPose(
  request: EstimateObjectPoseRequest,
  context?: PluginHandlerContext
) {
  const { modelId, requestId, sessionId, image, rgb, points, pixels, category, bankIndices } =
    request
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'objectPose',
    modelId
  })
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const model = getModel(modelId) as unknown as CleanPose | WorldGround3D
  if (model instanceof WorldGround3D) {
    throw new ModelOperationNotSupportedError(
      modelId,
      ModelType.ggmlObjectPose,
      'estimateObjectPose',
      ['ground3D'],
      []
    )
  }
  const decode = (value: string, elementSize: number) =>
    base64ToOwnedBytes(value, elementSize, Buffer).buffer
  const started = nowMs()
  try {
    const pose = await model.infer({
      rgb:
        image !== undefined
          ? normalizeObjectPoseCrop(new Uint8Array(decode(image, 1)))
          : new Float32Array(decode(rgb!, 4)),
      points: new Float32Array(decode(points, 4)),
      pixels: new Int32Array(decode(pixels, 4)),
      category,
      ...(bankIndices !== undefined && { bankIndices: new Int32Array(decode(bankIndices, 4)) })
    })
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
    const native = model.getRuntimeStats()
    const stats: ObjectPoseStats = {
      ...(native.total_time_ms !== undefined && { totalTime: native.total_time_ms }),
      ...(native.backend_id !== undefined && { backendId: native.backend_id }),
      ...(native.cpu_fallback_nodes !== undefined && {
        cpuFallbackNodes: native.cpu_fallback_nodes
      }),
      ...(native.weight_bytes !== undefined && { weightBytes: native.weight_bytes })
    }
    const response: EstimateObjectPoseResponse = {
      type: 'estimateObjectPose',
      rotation: typedArrayToBase64(pose.rotation, Buffer),
      translation: typedArrayToBase64(pose.translation, Buffer),
      size: typedArrayToBase64(pose.size, Buffer),
      keypoints: typedArrayToBase64(pose.keypoints, Buffer),
      nocs: typedArrayToBase64(pose.nocs, Buffer)
    }
    return buildUnaryResult(response, nowMs() - started, stats)
  } catch (error) {
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId, {}, error)
    ctx.state = 'failed'
    throw error
  }
}
