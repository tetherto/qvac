import test from 'brittle'
import path from 'bare-path'
import { assessFit } from '@qvac/classification-ggml'
import { InferenceCancelledError, InvalidResponseError, ModelLoadFailedError } from '@/errors/index'
import { ground3D } from '@/plugins/builtin/ggml-grounding-3d/ops/ground-3d'
import { grounding3DPlugin } from '@/plugins/builtin/ggml-grounding-3d/plugin'
import { grounding3DFitRequest } from '@/plugins/builtin/ggml-grounding-3d/fit'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import { ground3DRequestSchema, grounding3DConfigSchema } from '@/schemas/grounding-3d'
import { ModelType } from '@/surface'

const modelType = ModelType.ggmlGrounding3D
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

function install(
  t: { teardown(cleanup: () => void): void },
  infer: (image: Uint8Array, query: object, options: object) => Promise<unknown>,
  cancel?: () => Promise<void>
) {
  registerModel(request.modelId, {
    model: { infer, cancel } as unknown as AnyModel,
    path: '/models/head.gguf',
    config: {},
    modelType
  })
  t.teardown(() => {
    unregisterModel(request.modelId)
  })
}

test('grounding fits all three local files with the requested backend or automatic placement', (t) => {
  const modelPath = path.resolve('models/head.gguf')
  t.is(grounding3DPlugin.assessFit, assessFit)
  for (const config of [
    {},
    { backend: 'CPU', threads: 4, textModelPath: 'text.gguf', mmprojPath: 'proj.gguf' }
  ]) {
    t.alike(grounding3DFitRequest({ modelPath, modelConfig: config, isShardedModel: false }), {
      request: {
        ...config,
        modelPath,
        textModelPath: path.resolve(
          config.textModelPath ?? 'models/worldground3d-2b-text-q8_0.gguf'
        ),
        mmprojPath: path.resolve(config.mmprojPath ?? 'models/worldground3d-2b-mmproj-f16.gguf')
      }
    })
  }
  t.absent(grounding3DConfigSchema.safeParse({ backend: 'OpenCL0' }).success)
})

test('grounding refuses mobile loads', async (t) => {
  for (const platform of ['android', 'ios'] as const) {
    await t.exception(
      grounding3DPlugin.resolveConfig!(
        {},
        {
          modelType,
          platform,
          modelSrc: 'head.gguf',
          resolveModelPath: async () => {
            throw new Error('unexpected download')
          }
        }
      ),
      ModelLoadFailedError as unknown as new () => Error
    )
  }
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
    { image: 'ab*=' },
    { image: 'AA==' },
    { rawRgb: { ...request.rawRgb, width: 8192, height: 8193 } },
    { scoreThreshold: 1.01 },
    { topK: 0 },
    { topK: 601 }
  ]) {
    t.absent(accepts(fields))
  }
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
  for (const invalid of [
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

test('queued cancellation stays local and active cancellation reaches the addon once', async (t) => {
  const registry = getRequestRegistry()
  let calls = 0
  let cancels = 0
  let start!: () => void
  let stop!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  install(
    t,
    async () => {
      if (++calls > 1) return result
      start()
      await stopped
      throw new Error('Job cancelled')
    },
    async () => {
      cancels++
      stop()
    }
  )
  const active = ground3D({ ...request, requestId: 'running' })
  await started
  const queued = ground3D({ ...request, requestId: 'waiting' })
  registry.cancel({ requestId: 'waiting' })
  await t.exception(queued, InferenceCancelledError as unknown as new () => Error)
  t.is(cancels, 0)
  t.is(calls, 1)
  registry.cancel({ requestId: 'running' })
  await t.exception(active, InferenceCancelledError as unknown as new () => Error)
  t.is(cancels, 1)
  t.absent(registry.get('running'))
  t.is((await ground3D(request)).detections.length, 1)
})
