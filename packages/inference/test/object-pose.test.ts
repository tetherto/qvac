import type { CleanPoseInput } from '@qvac/classification-ggml'
import path from 'bare-path'
import test from 'brittle'
import { InferenceCancelledError, RequestRejectedByPolicyError } from '@/errors/index'
import { close, estimateObjectPose, registerPlugin, unregisterPlugin } from '@/index'
import { summarizeRequest } from '@/logging/utils'
import { estimateObjectPose as estimateObjectPoseOp } from '@/plugins/builtin/ggml-object-pose/ops/estimate-object-pose'
import { objectPosePlugin } from '@/plugins/builtin/ggml-object-pose/plugin'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { resolveModelConfigWithContext } from '@/runtime/model-config-utils'
import { getRequestRegistry } from '@/runtime/request-context'
import {
  ModelType,
  assessModelFitInputSchema,
  devicePatternSchema,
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
  t.alike(resolveModelConfigWithContext(modelType, modelConfig, {}, []), {
    ...modelConfig,
    mode: 'pose'
  })
  t.alike(
    objectPosePlugin.fitRequest?.({ modelPath: modelSrc, modelConfig, isShardedModel: false }),
    { request: { modelPath: path.resolve(modelSrc), ...modelConfig } }
  )
  t.absent(loadModelOptionsToRequestSchema.safeParse({ modelType }).success)
})

test('a backend override preserves the object pose mode for load and fit', (t) => {
  const pattern = (defaults: object) =>
    devicePatternSchema.parse({ name: 'desktop', match: {}, defaults: { [modelType]: defaults } })
  const patterns = [pattern({ mode: 'grounding' })]
  const resolve = (config: object) =>
    resolveModelConfigWithContext(modelType, { ...config }, { platform: 'darwin' }, patterns)
  const input = { modelType, modelSrc, modelConfig: { backend: 'CPU' } }
  const load = loadModelOptionsToRequestSchema.parse(input)
  const fit = assessModelFitInputSchema.parse({ models: [input] }).models[0]!
  const expected = { backend: 'CPU', mode: 'grounding' }
  t.alike(resolve(load.modelConfig ?? {}), expected)
  t.alike(resolve(fit.modelConfig ?? {}), expected)
  t.alike(resolve({ mode: 'pose' }), { mode: 'pose' })
  patterns.push(pattern({ threads: 2 }))
  t.alike(resolve(load.modelConfig ?? {}), { ...expected, threads: 2 })
  const sources = { textModelSrc: 'custom.gguf' }
  const override = loadModelOptionsToRequestSchema.parse({ ...input, modelConfig: sources })
  t.alike(resolve(override.modelConfig ?? {}), { ...sources, threads: 2, mode: 'grounding' })
  patterns.push(pattern({ textModelSrc: 'text.gguf', projectionModelSrc: 'proj.gguf' }))
  t.alike(resolve({ mode: 'pose' }), { mode: 'pose', threads: 2 })
  t.exception(() => resolve({ mode: 'pose', ...sources }), /require mode/)
  patterns.push(pattern({ mode: 'pose' }))
  t.alike(resolve({}), { mode: 'pose', threads: 2 })
  t.alike(resolve({ mode: 'grounding' }), { mode: 'grounding', threads: 2 })
})

const nativeResult: ObjectPose = {
  rotation: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
  translation: Float32Array.of(0.25, -0.5, 1),
  size: Float32Array.of(0.125, 0.25, 0.5),
  keypoints: new Float32Array(288).fill(0.25),
  nocs: new Float32Array(288).fill(-0.25)
}
const nativeStats = { total_time_ms: 7.5, backend_id: 3, cpu_fallback_nodes: 0 }

function depthInput() {
  const points = new Float32Array(1024 * 3)
  points[3071] = 0.125
  const pixels = new Int32Array(1024)
  pixels[1023] = 50175
  return { points, pixels, category: 4 }
}

// Registers a stand-in CleanPose and returns what the op passes to it.
function registerFakeModel(t: { teardown: (fn: () => Promise<void>) => void }) {
  const calls: CleanPoseInput[] = []
  registerPlugin(objectPosePlugin)
  t.teardown(async () => {
    unregisterModel(modelId)
    unregisterPlugin(modelType)
    await close()
  })
  registerModel(modelId, {
    model: {
      async infer(parsed: CleanPoseInput) {
        calls.push(parsed)
        return nativeResult
      },
      getRuntimeStats: () => nativeStats
    } as unknown as AnyModel,
    path: modelSrc,
    config: modelConfig,
    modelType
  })
  return calls
}

test('CleanPose dispatch preserves tensors and tracks the request', async (t) => {
  const rgb = new Float32Array(3 * 224 * 224 + 1).subarray(1)
  rgb[0] = -1.25
  const bankIndices = Int32Array.from({ length: 12 }, (_, i) => i + 2)
  const input = { rgb, bankIndices, ...depthInput() }
  const calls = registerFakeModel(t)
  const call = estimateObjectPose({ modelId, ...input })
  t.ok(call.requestId)
  t.alike(await call, {
    ...nativeResult,
    stats: { totalTime: 7.5, backendId: 3, cpuFallbackNodes: 0 }
  })
  t.alike(calls, [input])
  t.absent(getRequestRegistry().get(call.requestId))

  const request = encodeObjectPoseRequest({ modelId, ...input }, call.requestId)
  t.ok(requestSchema.safeParse(request).success)
  t.absent(requestSchema.safeParse({ ...request, points: request.points.slice(4) }).success)
  t.absent(requestSchema.safeParse({ ...request, category: 10 }).success)
  t.is(summarizeRequest(request)['rgb'], `[${request.rgb!.length} base64 chars]`)
})

test('CleanPose normalizes a packed 8-bit crop into the planar ImageNet tensor', async (t) => {
  const image = new Uint8Array(224 * 224 * 3)
  image.set([255, 0, 128], 0)
  image.set([0, 255, 51], (224 * 224 - 1) * 3)
  const calls = registerFakeModel(t)
  await estimateObjectPose({ modelId, image, ...depthInput() })
  const rgb = calls[0]!.rgb
  const plane = 224 * 224
  const expect = (value: number, mean: number, std: number) =>
    Math.fround((value / 255 - mean) / std)
  t.is(rgb.length, 3 * plane)
  t.is(rgb[0], expect(255, 0.485, 0.229), 'R of the first pixel')
  t.is(rgb[plane], expect(0, 0.456, 0.224), 'G of the first pixel')
  t.is(rgb[2 * plane], expect(128, 0.406, 0.225), 'B of the first pixel')
  t.is(rgb[plane - 1], expect(0, 0.485, 0.229), 'R of the last pixel')
  t.is(rgb[2 * plane - 1], expect(255, 0.456, 0.224), 'G of the last pixel')
  t.is(rgb[3 * plane - 1], expect(51, 0.406, 0.225), 'B of the last pixel')
  t.is(rgb[1], expect(0, 0.485, 0.229), 'a black pixel')

  const request = encodeObjectPoseRequest({ modelId, image, ...depthInput() }, 'r')
  t.is(summarizeRequest(request)['image'], `[${request.image!.length} base64 chars]`)
  t.absent(requestSchema.safeParse({ ...request, image: request.image!.slice(4) }).success)
})

// Registers a stand-in CleanPose under `id` that runs `infer` for the op.
function fixture(
  t: { teardown(cleanup: () => void): void },
  id: string,
  infer: (input: CleanPoseInput) => Promise<unknown>
) {
  registerModel(id, {
    model: { infer, getRuntimeStats: () => nativeStats } as unknown as AnyModel,
    path: modelSrc,
    config: {},
    modelType
  })
  t.teardown(() => {
    unregisterModel(id)
  })
}

function opRequest(id: string, requestId: string, category = 0) {
  const rgb = new Float32Array(3 * 224 * 224)
  return encodeObjectPoseRequest({ modelId: id, rgb, ...depthInput(), category }, requestId)
}

const tick = () => new Promise<void>((resolve) => setTimeout(() => resolve(), 5))

test('CleanPose queues per model, cancels queued work and drops active cancelled results', async (t) => {
  const starts: number[] = []
  let finish: (value: unknown) => void = () => {}
  fixture(t, 'pose-queue', async (input) => {
    starts.push(input.category)
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const first = estimateObjectPoseOp(opRequest('pose-queue', 'pose-active', 1))
  const firstFailure = t.exception(
    () => first,
    InferenceCancelledError as unknown as new () => Error
  )
  await tick()
  const queued = estimateObjectPoseOp(opRequest('pose-queue', 'pose-queued', 2))
  const queuedFailure = t.exception(
    () => queued,
    InferenceCancelledError as unknown as new () => Error
  )
  t.is(getRequestRegistry().cancel({ requestId: 'pose-queued' }), 1)
  await queuedFailure
  t.alike(starts, [1])

  t.is(getRequestRegistry().cancel({ requestId: 'pose-active' }), 1)
  const next = estimateObjectPoseOp(opRequest('pose-queue', 'pose-next', 3))
  await tick()
  t.alike(starts, [1])
  finish(nativeResult)
  await firstFailure
  await tick()
  t.alike(starts, [1, 3])
  finish(nativeResult)
  t.ok((await next).rotation)
  t.absent(getRequestRegistry().get('pose-active'))
  t.absent(getRequestRegistry().get('pose-next'))
})

test('CleanPose rejects a request beyond 8 waiting per model', async (t) => {
  let finish: (value: unknown) => void = () => {}
  fixture(t, 'pose-cap', async () => {
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const active = estimateObjectPoseOp(opRequest('pose-cap', 'pose-cap-active'))
  await tick()
  const waiting = Array.from({ length: 8 }, (_, i) =>
    estimateObjectPoseOp(opRequest('pose-cap', `pose-cap-${i}`))
  )
  await t.exception(
    () => estimateObjectPoseOp(opRequest('pose-cap', 'pose-cap-overflow')),
    RequestRejectedByPolicyError as unknown as new () => Error
  )
  for (let i = 0; i < waiting.length; i++) {
    getRequestRegistry().cancel({ requestId: `pose-cap-${i}` })
  }
  await Promise.allSettled(waiting)
  finish(nativeResult)
  t.ok((await active).rotation)
})

test('CleanPose op releases the request when the addon throws', async (t) => {
  let fail = true
  fixture(t, 'pose-recovery', async () => {
    if (fail) throw new Error('category is out of range')
    return nativeResult
  })
  const request = opRequest('pose-recovery', 'pose-recovery-call')
  await t.exception(() => estimateObjectPoseOp(request), /category is out of range/)
  t.absent(getRequestRegistry().get(request.requestId!))
  fail = false
  t.ok((await estimateObjectPoseOp(request)).rotation)
})

test('CleanPose requests carry exactly one crop', (t) => {
  const image = new Uint8Array(224 * 224 * 3)
  const rgb = new Float32Array(224 * 224 * 3)
  const both = encodeObjectPoseRequest({ modelId, image, rgb, ...depthInput() }, 'r')
  const neither = encodeObjectPoseRequest({ modelId, ...depthInput() }, 'r')
  t.absent(requestSchema.safeParse(both).success, 'image and rgb')
  t.absent(requestSchema.safeParse(neither).success, 'no crop')
})
