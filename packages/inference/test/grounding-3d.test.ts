import test from 'brittle'
import path from 'bare-path'
import { setImmediate } from 'bare-timers'
import { assessFit, CleanPose, WorldGround3D } from '@qvac/classification-ggml'
import {
  InferenceCancelledError,
  InvalidResponseError,
  ModelLoadFailedError,
  ModelOperationNotSupportedError
} from '@/errors/index'
import { ground3D } from '@/plugins/builtin/ggml-object-pose/ops/ground-3d'
import { objectPosePlugin } from '@/plugins/builtin/ggml-object-pose/plugin'
import { objectPoseFitRequest } from '@/plugins/builtin/ggml-object-pose/fit'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { WORLDGROUND3D_2B_HEAD_F16 } from '@/models/registry/index'
import { getRequestRegistry } from '@/runtime/request-context'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { ground3DClientParamsSchema, ground3DRequestSchema } from '@/schemas/grounding-3d'
import {
  ModelType,
  encodeObjectPoseRequest,
  loadModelOptionsToRequestSchema
} from '@/schemas/index'
import { estimateObjectPose } from '@/plugins/builtin/ggml-object-pose/ops/estimate-object-pose'
import { unregisterAddonLogger } from '@/logging/index'

const modelType = ModelType.ggmlObjectPose
const request = {
  type: 'ground3D' as const,
  modelId: 'ground',
  image: 'AQID',
  query: { kind: 'category' as const, text: 'chair' },
  rawRgb: { width: 1, height: 1, channels: 3 as const }
}
const camera = [900, 0, 1, 0, 900, 1, 0, 0, 1]
const detection = {
  score: 0.6,
  box2d: Float64Array.of(0, 0, 1, 1),
  center: Float64Array.of(0, 0, 2),
  dimensions: Float64Array.of(1, 2, 3),
  rotation: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
  rpy: new Float64Array(3),
  corners: new Float64Array(24)
}
const result = {
  width: 1,
  height: 1,
  intrinsics: Float64Array.from(camera),
  intrinsicsSource: 'predicted',
  detections: [detection]
}

const nativeStats = {
  total_time_ms: 7.5,
  backend_id: 1,
  prompt_tokens: 940,
  image_reused: 1,
  kept_image_bytes: 80_000_000,
  head_weight_bytes: 60_000_000
}

function install(
  t: { teardown(cleanup: () => void): void },
  infer: (image: Uint8Array, query: object, options: object) => Promise<unknown>,
  cancel?: () => Promise<void>
) {
  registerModel(request.modelId, {
    model: { infer, cancel, getRuntimeStats: () => nativeStats } as unknown as AnyModel,
    path: '/models/head.gguf',
    config: {},
    modelType
  })
  t.teardown(() => {
    unregisterModel(request.modelId)
  })
}

test('only grounding mode accepts companion sources', (t) => {
  const modelSrc = WORLDGROUND3D_2B_HEAD_F16
  const parse = (modelConfig: object) =>
    loadModelOptionsToRequestSchema.safeParse({ modelType, modelSrc, modelConfig })
  t.ok(parse({ mode: 'grounding' }).success)
  t.ok(parse({ mode: 'pose' }).success)
  t.absent(parse({ mode: 'unknown' }).success)
  for (const key of ['textModelSrc', 'projectionModelSrc']) {
    const sources = { [key]: 'other.gguf' }
    t.ok(parse({ ...sources, mode: 'grounding' }).success)
    t.absent(objectPosePlugin.loadConfigSchema.safeParse(sources).success)
    t.absent(parse({ ...sources, mode: 'pose' }).success)
  }
})

test('grounding fits all three local files with the requested backend or automatic placement', (t) => {
  const modelPath = path.resolve('models/renamed.gguf')
  t.is(objectPosePlugin.assessFit, assessFit)
  for (const { artifacts, ...config } of [
    { artifacts: undefined },
    {
      backend: 'CPU',
      threads: 4,
      artifacts: { textModelPath: 'text.gguf', projectionModelPath: 'proj.gguf' }
    }
  ]) {
    t.alike(
      objectPoseFitRequest({
        modelPath,
        modelConfig: { mode: 'grounding', ...config },
        artifacts,
        isShardedModel: false
      }),
      {
        request: {
          ...config,
          modelPath,
          textModelPath: path.resolve(
            artifacts?.textModelPath ?? 'models/worldground3d-2b-text-q8_0.gguf'
          ),
          mmprojPath: path.resolve(
            artifacts?.projectionModelPath ?? 'models/worldground3d-2b-mmproj-f16.gguf'
          )
        }
      }
    )
  }
  t.exception(
    () =>
      objectPoseFitRequest({
        modelPath,
        modelConfig: { mode: 'grounding', backend: 'OpenCL0' },
        isShardedModel: false
      }),
    /OpenCL/
  )
  t.alike(
    objectPoseFitRequest({
      modelPath: 'cleanpose.gguf',
      modelConfig: { backend: 'OpenCL0' },
      isShardedModel: false
    }),
    { request: { modelPath: path.resolve('cleanpose.gguf'), backend: 'OpenCL0' } }
  )
})

test('the object pose plugin routes each operation only to its own model', async (t) => {
  function create(modelId: string, modelPath: string, modelConfig = {}) {
    const { model } = objectPosePlugin.createModel({ modelId, modelPath, modelConfig })
    registerModel(modelId, {
      modelType,
      model: model as unknown as AnyModel,
      path: modelPath,
      config: modelConfig
    })
    t.teardown(() => {
      unregisterModel(modelId)
      unregisterAddonLogger(modelId)
    })
    return model
  }
  t.ok(create('pose', 'worldground3d-2b-head-f16.gguf') instanceof CleanPose)
  t.ok(create('head', 'renamed.gguf', { mode: 'grounding' }) instanceof WorldGround3D)
  const pose = encodeObjectPoseRequest(
    {
      modelId: 'head',
      image: new Uint8Array(224 * 224 * 3),
      points: new Float32Array(3072),
      pixels: new Int32Array(1024),
      category: 0
    },
    'wrong-operation'
  )
  await t.exception(
    estimateObjectPose(pose),
    ModelOperationNotSupportedError as unknown as new () => Error
  )
  await t.exception(
    ground3D({ ...request, modelId: 'pose' }),
    ModelOperationNotSupportedError as unknown as new () => Error
  )
})

test('grounding refuses mobile loads', async (t) => {
  for (const platform of ['android', 'ios'] as const) {
    await t.exception(
      objectPosePlugin.resolveConfig(
        { mode: 'grounding' },
        {
          modelType,
          platform,
          modelSrc: WORLDGROUND3D_2B_HEAD_F16.src,
          resolveModelPath: async () => {
            throw new Error('unexpected download')
          }
        }
      ),
      ModelLoadFailedError as unknown as new () => Error
    )
  }
})

test('object pose checks the mode, platform and backend during config resolution', async (t) => {
  const resolve = (modelSrc: string, config: object, platform: 'darwin' | 'ios' = 'darwin') =>
    objectPosePlugin.resolveConfig(objectPosePlugin.loadConfigSchema.parse(config), {
      modelType,
      platform,
      modelSrc,
      resolveModelPath: async () => {
        throw new Error('unexpected download')
      }
    })
  const { src } = WORLDGROUND3D_2B_HEAD_F16
  for (const modelSrc of [
    src,
    path.resolve('models/worldground3d-2b-head-f16.gguf'),
    'https://example.com/worldground3d-2b-head-f16.gguf?download=true'
  ]) {
    await t.exception(resolve(modelSrc, {}), /mode: 'grounding'/)
    await t.exception(resolve(modelSrc, { mode: 'pose' }), /mode: 'grounding'/)
    await t.execution(resolve(modelSrc, { mode: 'grounding' }))
  }
  await t.exception(resolve(src, {}, 'ios'), /desktop only/)
  await t.exception(resolve(src, { mode: 'grounding', backend: 'OpenCL0' }), /OpenCL/)
  await t.exception(resolve('renamed.gguf', { mode: 'grounding', backend: ' opencl0 ' }), /OpenCL/)
  await t.execution(resolve(src, { mode: 'grounding', backend: 'CPU' }))
  await t.execution(resolve('cleanpose.gguf', { backend: 'OpenCL0' }))
  await t.execution(resolve('cleanpose.gguf', {}))
})

test('grounding resolves companion sources to artifacts and keeps them out of the config', async (t) => {
  const textModelSrc = 'https://example.com/text.gguf'
  const projectionModelSrc = { src: 'registry://s3/models/mmproj.gguf' }
  const resolve = (config: object) =>
    objectPosePlugin.resolveConfig(objectPosePlugin.loadConfigSchema.parse(config), {
      modelType,
      platform: 'darwin',
      modelSrc: '/models/head.gguf',
      resolveModelPath: async (source) => {
        if (source === textModelSrc) return '/cache/text.gguf'
        t.alike(source, projectionModelSrc)
        return '/cache/mmproj.gguf'
      }
    })
  const config = { mode: 'grounding', backend: 'CPU' }
  t.alike(await resolve({ ...config, textModelSrc, projectionModelSrc }), {
    config,
    artifacts: { textModelPath: '/cache/text.gguf', projectionModelPath: '/cache/mmproj.gguf' }
  })
  t.alike(await resolve({ ...config, textModelSrc }), {
    config,
    artifacts: { textModelPath: '/cache/text.gguf' }
  })
  await t.exception(resolve({ ...config, textModelSrc, backend: 'OpenCL0' }), /OpenCL/)
})

test('grounding accepts the prompt limit, blank categories and overlapping pixel boxes', (t) => {
  const point = { type: 'point', x: 1000, y: 0 }
  const visual = { kind: 'visual', prompts: Array(100).fill(point) }
  const accepts = (fields: object) =>
    ground3DRequestSchema.safeParse({ ...request, ...fields }).success
  t.ok(accepts({ query: visual }))
  t.ok(accepts({ query: { kind: 'category', text: '' }, scoreThreshold: 0, topK: 1 }))
  t.ok(
    accepts({
      query: {
        kind: 'visual',
        units: 'pixel',
        prompts: [{ type: 'box', left: -2, top: 0, right: 2, bottom: 3 }]
      }
    })
  )
  for (const fields of [
    { query: { kind: 'referring', text: ' \t' } },
    { query: { ...visual, prompts: [] } },
    { query: { ...visual, prompts: Array(101).fill(point) } },
    { query: { ...visual, prompts: [{ ...point, x: 1001 }] } },
    { query: { ...visual, units: 'pixel' } },
    { intrinsics: [900, 1, 1, 0, 900, 1, 0, 0, 1] },
    { intrinsics: camera.slice(1) },
    { image: 'AQ*D' },
    { image: 'AA==' },
    { scoreThreshold: 1.01 },
    { topK: 0 },
    { topK: 601 }
  ]) {
    t.absent(accepts(fields))
  }
})

test('the RGB pixel limit applies even when the byte count matches', (t) => {
  const accepts = (height: number) => {
    const rawRgb = { width: 8192, height, channels: 3 }
    // Only the length matters to validation. Avoid allocating 192 MiB per case.
    const image = Object.defineProperty(new Uint8Array(1), 'byteLength', {
      value: 8192 * height * 3
    })
    return ground3DClientParamsSchema.safeParse({
      modelId: request.modelId,
      query: request.query,
      image,
      rawRgb
    }).success
  }
  t.ok(accepts(8192))
  t.absent(accepts(8193))
})

test('grounding maps RGB, text filters and all Float64 fields to RPC', async (t) => {
  install(t, async (image, query, options) => {
    t.alike([...image], [1, 2, 3])
    t.alike(query, request.query)
    t.alike(options, { rawRgb: request.rawRgb, scoreThreshold: 0, topK: 1 })
    return result
  })
  const response = await ground3D({ ...request, scoreThreshold: 0, topK: 1 })
  t.alike(response.intrinsics, camera)
  t.alike(response.stats, {
    totalTime: 7.5,
    backendId: 1,
    promptTokens: 940,
    imageReused: true,
    keptImageBytes: 80_000_000,
    headWeightBytes: 60_000_000
  })
  for (const key of ['center', 'box2d', 'dimensions', 'rotation', 'rpy', 'corners'] as const) {
    t.alike(response.detections[0]![key], Array.from(detection[key]))
  }
})

test('visual results may skip a prompt or omit a whole 3D box, regardless of text filters', async (t) => {
  const query = {
    kind: 'visual' as const,
    prompts: [
      { type: 'point' as const, x: 500, y: 500 },
      { type: 'box' as const, left: 0, top: 0, right: 1000, bottom: 1000 }
    ]
  }
  install(t, async (_image, nativeQuery, options) => {
    t.alike(nativeQuery, { ...query, units: 'norm1000' })
    t.alike(options, { intrinsics: camera, rawRgb: request.rawRgb })
    return {
      ...result,
      intrinsicsSource: 'input',
      detections: [{ promptIndex: 1, score: 0, box2d: detection.box2d }]
    }
  })
  const response = await ground3D({
    ...request,
    query,
    intrinsics: camera,
    topK: 1,
    scoreThreshold: 1
  })
  t.alike(response.detections, [{ promptIndex: 1, score: 0, box2d: [0, 0, 1, 1] }])
})

test('grounding rejects inconsistent native results', async (t) => {
  let changes: object = {}
  install(t, async () => ({ ...result, ...changes }))
  const lower = { ...detection, score: 0.3 }
  changes = { detections: [detection, lower] }
  t.is((await ground3D({ ...request, topK: 2 })).detections.length, 2)
  await t.exception(
    ground3D({ ...request, topK: 1 }),
    InvalidResponseError as unknown as new () => Error
  )
  for (const invalid of [
    { detections: [lower, detection] },
    { width: 2 },
    { intrinsicsSource: 'input' },
    { intrinsics: Float64Array.of(1) },
    ...[
      { score: NaN },
      { promptIndex: 0 },
      { corners: undefined },
      { rotation: [1] },
      { center: [0, Infinity, 1] },
      { dimensions: [0, 1, 2] },
      { box2d: [2, 0, 1, 1] }
    ].map((d) => ({ detections: [{ ...detection, ...d }] }))
  ]) {
    changes = invalid
    await t.exception(ground3D(request), InvalidResponseError as unknown as new () => Error)
  }
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('queued cancellation stays local and the next call waits for native cancellation', async (t) => {
  const registry = getRequestRegistry()
  const started = deferred()
  const stopped = deferred()
  const cancelLanded = deferred()
  let calls = 0
  let cancels = 0
  install(
    t,
    async () => {
      if (++calls > 1) return result
      started.resolve()
      await stopped.promise
      throw new Error('Job cancelled')
    },
    async () => {
      cancels++
      stopped.resolve()
      await cancelLanded.promise
    }
  )
  const active = ground3D({ ...request, requestId: 'running' })
  await started.promise
  const queued = ground3D({ ...request, requestId: 'waiting' })
  const state = (id: string) =>
    registry.sessionRequests(OWNER_SESSION_ID).find((r) => r.requestId === id)?.state
  t.is(state('waiting'), 'queued')
  registry.cancel({ requestId: 'waiting' })
  await t.exception(queued, InferenceCancelledError as unknown as new () => Error)
  t.is(cancels, 0)

  const next = ground3D({ ...request, requestId: 'next' })
  const cancelled = t.exception(active, InferenceCancelledError as unknown as new () => Error)
  registry.cancel({ requestId: 'running' })
  // Let the failed inference unwind while the addon still owns the cancellation.
  await new Promise<void>((resolve) => setImmediate(resolve))
  t.is(cancels, 1)
  t.is(calls, 1)
  t.is(state('next'), 'queued')
  cancelLanded.resolve()
  await cancelled
  t.absent(registry.get('running'))
  t.is((await next).detections.length, 1)
  t.is(calls, 2)
})
