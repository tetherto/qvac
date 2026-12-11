import type { CleanPoseInput } from '@qvac/classification-ggml'
import path from 'bare-path'
import test from 'brittle'
import { close, estimateObjectPose, registerPlugin, unregisterPlugin } from '@/index'
import { summarizeRequest } from '@/logging/utils'
import { objectPosePlugin } from '@/plugins/builtin/ggml-object-pose/plugin'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import {
  ModelType,
  encodeObjectPoseRequest,
  loadModelOptionsToRequestSchema,
  loadModelSrcRequestSchema,
  requestSchema,
  type ObjectPose
} from '@/schemas/index'

const modelId = 'object-pose-test'
const modelType = ModelType.ggmlObjectPose
const modelSrc = 'models/cleanpose.gguf'
const modelConfig = { backend: 'Vulkan0', threads: 4 }

test('CleanPose load and fit use the same local checkpoint and device', (t) => {
  const request = loadModelOptionsToRequestSchema.parse({ modelSrc, modelType, modelConfig })
  t.ok(loadModelSrcRequestSchema.safeParse(request).success)
  t.is(request.modelType, modelType)
  t.alike(request.modelConfig, modelConfig)
  t.alike(
    objectPosePlugin.fitRequest?.({ modelPath: modelSrc, modelConfig, isShardedModel: false }),
    { request: { modelPath: path.resolve(modelSrc), ...modelConfig } }
  )
  t.absent(loadModelOptionsToRequestSchema.safeParse({ modelType }).success)
})

test('CleanPose dispatch preserves tensors and tracks the request', async (t) => {
  const rgb = new Float32Array(3 * 224 * 224 + 1).subarray(1)
  rgb[0] = -1.25
  const points = new Float32Array(1024 * 3)
  points[3071] = 0.125
  const pixels = new Int32Array(1024)
  pixels[1023] = 50175
  const bankIndices = Int32Array.from({ length: 12 }, (_, i) => i + 2)
  const input = { rgb, points, pixels, category: 4, bankIndices }
  const nativeResult: ObjectPose = {
    rotation: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
    translation: Float32Array.of(0.25, -0.5, 1),
    size: Float32Array.of(0.125, 0.25, 0.5),
    keypoints: new Float32Array(288).fill(0.25),
    nocs: new Float32Array(288).fill(-0.25)
  }
  let received: CleanPoseInput | undefined
  registerPlugin(objectPosePlugin)
  t.teardown(async () => {
    unregisterModel(modelId)
    unregisterPlugin(modelType)
    await close()
  })
  registerModel(modelId, {
    model: {
      async infer(parsed: CleanPoseInput) {
        received = parsed
        return nativeResult
      }
    } as unknown as AnyModel,
    path: modelSrc,
    config: modelConfig,
    modelType
  })
  const call = estimateObjectPose({ modelId, ...input })
  t.ok(call.requestId)
  t.alike(await call, nativeResult)
  t.alike(received, input)
  t.absent(getRequestRegistry().get(call.requestId))

  const request = encodeObjectPoseRequest({ modelId, ...input }, call.requestId)
  t.ok(requestSchema.safeParse(request).success)
  t.absent(requestSchema.safeParse({ ...request, points: request.points.slice(4) }).success)
  t.absent(requestSchema.safeParse({ ...request, category: 10 }).success)
  t.is(summarizeRequest(request)['rgb'], `[${request.rgb.length} base64 chars]`)
})
