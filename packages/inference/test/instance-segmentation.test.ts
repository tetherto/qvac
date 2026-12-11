import test from 'brittle'
import { InferenceCancelledError, InvalidResponseError } from '@/errors/index'
import { segmentImage } from '@/plugins/builtin/ggml-instance-segmentation/ops/segment-image'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import { ModelType, RTMDET_INS_M_COCO_F16 } from '@/surface'
import { loadModelRequestSchema } from '@/schemas/load-model'
import {
  decodeSegmentImageResult,
  segmentImageRequestSchema
} from '@/schemas/instance-segmentation'

const request = {
  type: 'segmentImage' as const,
  modelId: 'segments',
  image: 'AQID',
  width: 1,
  height: 1,
  channels: 3 as const,
  scoreThreshold: 0.5,
  maxInstances: 1
}

const result = {
  width: 1,
  height: 1,
  instances: [
    {
      classId: 16,
      score: 0.8,
      box: Float32Array.of(0, 0, 1, 1),
      mask: Uint8Array.of(1)
    }
  ]
}

function installModel(
  t: { teardown(cleanup: () => void): void },
  infer: (image: Uint8Array, options: object) => Promise<typeof result>
) {
  registerModel(request.modelId, {
    model: {
      infer,
      getRuntimeStats: () => ({ total_time_ms: 10, backend_id: 0, compute_bytes: 4096 })
    } as unknown as AnyModel,
    path: '/models/rtmdet-ins-m-coco-f16.gguf',
    config: {},
    modelType: ModelType.ggmlInstanceSegmentation
  })
  t.teardown(() => {
    unregisterModel(request.modelId)
  })
}

test('RTMDet registry constant identifies a built-in engine with strict load config', (t) => {
  t.is(RTMDET_INS_M_COCO_F16.engine, ModelType.ggmlInstanceSegmentation)
  const load = {
    type: 'loadModel',
    modelSrc: RTMDET_INS_M_COCO_F16.src,
    modelType: ModelType.ggmlInstanceSegmentation
  }
  t.ok(loadModelRequestSchema.safeParse({ ...load, modelConfig: { backend: 'CPU' } }).success)
  t.absent(loadModelRequestSchema.safeParse({ ...load, modelConfig: { typo: true } }).success)
})

test('segmentation maps input, full-image masks, and native stats', async (t) => {
  installModel(t, async (image, options) => {
    t.alike(Array.from(image), [1, 2, 3])
    t.alike(options, {
      rawRgb: { width: 1, height: 1, channels: 3 },
      scoreThreshold: 0.5,
      maxInstances: 1
    })
    return result
  })
  const response = await segmentImage(request)
  t.is(response.instances[0]?.mask, 'AQ==')
  t.alike(decodeSegmentImageResult(response).instances, result.instances)
  t.alike(response.stats, { totalTime: 10, backendId: 0, computeBytes: 4096 })
})

test('segmentation rejects invalid inputs and malformed native masks', async (t) => {
  for (const change of [
    { height: undefined },
    { image: 'AQ==' },
    { width: 4096, height: 4096 },
    { scoreThreshold: 1 },
    { maxInstances: 101 }
  ]) {
    t.absent(segmentImageRequestSchema.safeParse({ ...request, ...change }).success)
  }
  installModel(t, async () => ({
    ...result,
    instances: [{ ...result.instances[0]!, mask: Uint8Array.of(1, 2) }]
  }))
  const requestId = 'bad-mask'
  await t.exception(
    () => segmentImage({ ...request, requestId }),
    InvalidResponseError as unknown as new () => Error
  )
  t.absent(getRequestRegistry().get(requestId))
})

test('cancelling a queued segmentation request never enters native inference', async (t) => {
  let release!: () => void
  let entered!: () => void
  const running = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  let calls = 0
  installModel(t, async () => {
    calls++
    entered()
    await running
    return result
  })
  const active = segmentImage({ ...request, requestId: 'segment-active' })
  try {
    await started
    const queued = segmentImage({ ...request, requestId: 'segment-queued' })
    await getRequestRegistry().cancel({ requestId: 'segment-queued' })
    await t.exception(queued, InferenceCancelledError as unknown as new () => Error)
    t.is(calls, 1)
  } finally {
    release()
    await active
  }
})
