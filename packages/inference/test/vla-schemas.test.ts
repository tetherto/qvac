import test from 'brittle'
import { z } from 'zod'
import { VlaModel } from '@qvac/vla-ggml'
import {
  vlaConfigSchema,
  vlaEmbodimentSelectorSchema,
  vlaHparamsSchema,
  vlaRunRequestSchema,
  vlaRunResponseSchema,
  vlaHparamsRequestSchema,
  vlaHparamsResponseSchema,
  vlaSetEmbodimentRequestSchema,
  vlaSetEmbodimentResponseSchema,
  vlaStatsSchema,
  modelInfoSchema,
  ModelType
} from '@/schemas'
import { loadModelSrcRequestSchema, loadModelOptionsBaseSchema } from '@/schemas/load-model'
import {
  vlaPreprocessImage,
  vlaPreprocessMolmoAct2Image,
  vlaPadState,
  VLA_DEFAULT_IMAGE_SIZE,
  VLA_MOLMOACT2_IMAGE_SIZE,
  VLA_MOLMOACT2_PATCH_SIZE
} from '@/api/vla-helpers'
import { vla } from '@/api/vla'
import { clearPlugins, registerPlugin, hasPlugin, unregisterPlugin } from '@/plugins'
import { vlaPlugin } from '@/plugins/builtin/ggml-vla/plugin'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { handlePluginInvoke } from '@/handlers/plugin-invoke'
import { vlaRun } from '@/plugins/builtin/ggml-vla/ops/vla-run'
import { vlaGetHparams } from '@/plugins/builtin/ggml-vla/ops/vla-hparams'
import { vlaSetEmbodiment } from '@/plugins/builtin/ggml-vla/ops/vla-set-embodiment'
import { decodeBase64, encodeBase64 } from '@/utils/encoding'

// ============================================
// vlaConfigSchema
// ============================================

test('vlaConfigSchema: accepts empty config', (t) => {
  const result = vlaConfigSchema.safeParse({})
  t.is(result.success, true)
})

test('vlaConfigSchema: accepts ordered backend names', (t) => {
  for (const backend of [
    ['auto'],
    ['cpu'],
    ['cuda'],
    ['vulkan'],
    ['cuda', 'vulkan'],
    ['hip', 'rocm', 'sycl'],
    ['metal', 'opencl']
  ]) {
    t.alike(vlaConfigSchema.parse({ backend }).backend, backend)
  }
})

test('vlaConfigSchema: rejects invalid backend arrays', (t) => {
  for (const backend of [
    '',
    'cpu',
    'cuda,vulkan',
    1,
    null,
    [],
    [''],
    ['unknown'],
    ['CUDA'],
    [1],
    ['cpu', 'cuda']
  ]) {
    t.is(vlaConfigSchema.safeParse({ backend }).success, false)
  }
})

test('vlaConfigSchema: accepts verbosity integer', (t) => {
  const result = vlaConfigSchema.safeParse({ verbosity: 3 })
  t.is(result.success, true)
})

test('vlaConfigSchema: rejects non-integer verbosity', (t) => {
  const result = vlaConfigSchema.safeParse({ verbosity: 2.5 })
  t.is(result.success, false)
})

test('vlaConfigSchema.strict(): rejects unknown keys', (t) => {
  const result = vlaConfigSchema.strict().safeParse({ unknown: true })
  t.is(result.success, false)
})

// ============================================
// vlaEmbodimentSelectorSchema / config.embodiment (GR00T)
// ============================================

test('vlaEmbodimentSelectorSchema: accepts a tag string', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse('libero_sim').success, true)
})

test('vlaEmbodimentSelectorSchema: rejects an empty tag', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse('').success, false)
})

test('vlaEmbodimentSelectorSchema: caps tag length at 256', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse('a'.repeat(256)).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse('a'.repeat(257)).success, false)
})

test('vlaEmbodimentSelectorSchema: accepts cat_id bounds 0 and 31', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse(0).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse(31).success, true)
})

test('vlaEmbodimentSelectorSchema: rejects cat_id outside 0..31', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse(32).success, false)
  t.is(vlaEmbodimentSelectorSchema.safeParse(-1).success, false)
  t.is(vlaEmbodimentSelectorSchema.safeParse(1.5).success, false)
})

test('vlaEmbodimentSelectorSchema: accepts object spellings', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse({ tag: 'real_droid' }).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse({ catId: 24 }).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse({ tag: 'real_g1', numCameras: 2 }).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse({ catId: 3, numCameras: 4 }).success, true)
})

test('vlaEmbodimentSelectorSchema: rejects tag and catId together', (t) => {
  const result = vlaEmbodimentSelectorSchema.safeParse({ tag: 'libero_sim', catId: 24 })
  t.is(result.success, false)
})

test('vlaEmbodimentSelectorSchema: load path allows naming neither (numCameras-only override)', (t) => {
  // On the load path the GGUF's default embodiment is used, so an object
  // carrying only the camera-count override is valid.
  t.is(vlaEmbodimentSelectorSchema.safeParse({ numCameras: 2 }).success, true)
  t.is(vlaEmbodimentSelectorSchema.safeParse({}).success, true)
})

test('vlaEmbodimentSelectorSchema: rejects numCameras outside 1..64', (t) => {
  t.is(vlaEmbodimentSelectorSchema.safeParse({ tag: 'real_g1', numCameras: 0 }).success, false)
  t.is(vlaEmbodimentSelectorSchema.safeParse({ tag: 'real_g1', numCameras: 65 }).success, false)
  t.is(vlaEmbodimentSelectorSchema.safeParse({ tag: 'real_g1', numCameras: 2.5 }).success, false)
})

test('vlaConfigSchema: accepts embodiment in every selector spelling', (t) => {
  t.is(vlaConfigSchema.safeParse({ embodiment: 'libero_sim' }).success, true)
  t.is(vlaConfigSchema.safeParse({ embodiment: 24 }).success, true)
  t.is(vlaConfigSchema.safeParse({ embodiment: { catId: 3, numCameras: 2 } }).success, true)
})

test('vlaConfigSchema: rejects invalid embodiment selectors', (t) => {
  t.is(vlaConfigSchema.safeParse({ embodiment: '' }).success, false)
  t.is(vlaConfigSchema.safeParse({ embodiment: 32 }).success, false)
  t.is(vlaConfigSchema.safeParse({ embodiment: { tag: 'a', catId: 1 } }).success, false)
})

test('vlaConfigSchema: accepts MolmoAct2 norm-tag selectors', (t) => {
  // MolmoAct2 picks a norm tag by tag only; numCameras is the tag's maximum.
  t.is(vlaConfigSchema.safeParse({ embodiment: 'widowx_bridge' }).success, true)
  t.is(
    vlaConfigSchema.safeParse({ embodiment: { tag: 'so100_so101_molmoact2', numCameras: 2 } })
      .success,
    true
  )
})

test('vlaConfigSchema: accepts a boolean centerCrop', (t) => {
  t.is(vlaConfigSchema.parse({ centerCrop: false }).centerCrop, false)
  t.is(vlaConfigSchema.parse({ centerCrop: true }).centerCrop, true)
})

test('vlaConfigSchema: rejects a non-boolean centerCrop', (t) => {
  t.is(vlaConfigSchema.safeParse({ centerCrop: 'false' }).success, false)
  t.is(vlaConfigSchema.safeParse({ centerCrop: 0 }).success, false)
})

// ============================================
// vlaHparamsSchema
// ============================================

test('vlaHparamsSchema: accepts canonical SmolVLA-LIBERO shape', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 50,
    actionDim: 7,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 48,
    visionImageSize: 512
  })
  t.is(result.success, true)
})

test('vlaHparamsSchema: rejects negative dims', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: -1,
    actionDim: 7,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 48,
    visionImageSize: 512
  })
  t.is(result.success, false)
})

test('vlaHparamsSchema: accepts canonical π₀.₅ shape (numCameras + discrete state)', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 50,
    actionDim: 32,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 200,
    visionImageSize: 224,
    numCameras: 3,
    stateInputMode: 'discrete'
  })
  t.is(result.success, true)
  if (result.success) {
    t.is(result.data.numCameras, 3)
    t.is(result.data.stateInputMode, 'discrete')
  }
})

test('vlaHparamsSchema: accepts canonical GR00T shape (patches image mode + continuous state)', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    numCameras: 2,
    stateInputMode: 'continuous',
    imageInputMode: 'patches',
    imagePatchElems: 262144
  })
  t.is(result.success, true)
  if (result.success) {
    t.is(result.data.numCameras, 2)
    t.is(result.data.imageInputMode, 'patches')
    t.is(result.data.imagePatchElems, 262144)
  }
})

test('vlaHparamsSchema: keeps the architecture of a Diffusion Policy shape', (t) => {
  const result = vlaHparamsSchema.safeParse({
    architecture: 'diffusion_policy',
    chunkSize: 16,
    actionDim: 10,
    maxActionDim: 10,
    maxStateDim: 32,
    tokenizerMaxLength: 0,
    visionImageSize: 224,
    numCameras: 1,
    stateInputMode: 'continuous',
    imageInputMode: 'pixels'
  })
  t.is(result.success, true)
  if (result.success) {
    t.is(result.data.architecture, 'diffusion_policy')
    t.is(result.data.tokenizerMaxLength, 0)
  }
})

const MOLMOACT2_THINK_HPARAMS = {
  architecture: 'molmoact2',
  chunkSize: 15,
  actionDim: 8,
  maxActionDim: 32,
  maxStateDim: 32,
  tokenizerMaxLength: 0,
  visionImageSize: 378,
  numCameras: 3,
  stateInputMode: 'discrete' as const,
  imageInputMode: 'patches' as const,
  imagePatchElems: 729 * 588,
  selectedEmbodimentTag: 'franka_droid',
  depthReasoning: true,
  depthCodes: 100
}

test('vlaHparamsSchema: keeps the MolmoAct2-Think depth fields', (t) => {
  const result = vlaHparamsSchema.safeParse(MOLMOACT2_THINK_HPARAMS)
  t.is(result.success, true)
  if (result.success) t.alike(result.data, MOLMOACT2_THINK_HPARAMS)
})

test('vlaHparamsSchema: rejects a non-positive or fractional depthCodes', (t) => {
  for (const depthCodes of [0, -1, 1.5]) {
    t.is(
      vlaHparamsSchema.safeParse({ ...MOLMOACT2_THINK_HPARAMS, depthCodes }).success,
      false,
      `depthCodes ${depthCodes}`
    )
  }
})

test('vlaHparamsSchema: rejects unknown imageInputMode', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    imageInputMode: 'tiles'
  })
  t.is(result.success, false)
})

test('vlaHparamsSchema: accepts GR00T selectedEmbodiment fields', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    numCameras: 2,
    imageInputMode: 'patches',
    imagePatchElems: 262144,
    selectedEmbodimentTag: 'libero_sim',
    selectedEmbodimentCatId: 24
  })
  t.is(result.success, true)
  if (result.success) {
    t.is(result.data.selectedEmbodimentTag, 'libero_sim')
    t.is(result.data.selectedEmbodimentCatId, 24)
  }
})

test('vlaHparamsSchema: rejects selectedEmbodimentCatId outside 0..31', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    selectedEmbodimentCatId: 32
  })
  t.is(result.success, false)
})

test('vlaHparamsSchema: rejects unknown stateInputMode', (t) => {
  const result = vlaHparamsSchema.safeParse({
    chunkSize: 50,
    actionDim: 32,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 200,
    visionImageSize: 224,
    stateInputMode: 'tokenised'
  })
  t.is(result.success, false)
})

// ============================================
// vlaStatsSchema
// ============================================

test('vlaStatsSchema: accepts the full timing set', (t) => {
  const result = vlaStatsSchema.safeParse({
    visionMs: 12.3,
    prefillComputeMs: 4.5,
    prefillTotalMs: 7.1,
    odeMs: 2.2,
    totalTime: 25.6,
    backendDevice: 1
  })
  t.is(result.success, true)
})

test('vlaStatsSchema: accepts the MolmoAct2-Think depth time', (t) => {
  const result = vlaStatsSchema.safeParse({ depthMs: 31.5, totalTime: 90 })
  t.is(result.success, true)
  if (result.success) t.is(result.data.depthMs, 31.5)
})

test('vlaStatsSchema: accepts empty stats', (t) => {
  const result = vlaStatsSchema.safeParse({})
  t.is(result.success, true)
})

// ============================================
// vlaRunRequestSchema
// ============================================

function makeValidRunRequest() {
  const float = encodeBase64(new Uint8Array(new Float32Array([1, 2, 3]).buffer))
  const int = encodeBase64(new Uint8Array(new Int32Array([1, 2]).buffer))
  const u8 = encodeBase64(new Uint8Array([1, 1]))
  return {
    type: 'vlaRun' as const,
    modelId: 'model-1',
    images: [float],
    imgWidth: 256,
    imgHeight: 256,
    state: float,
    tokens: int,
    mask: u8
  }
}

test('vlaRunRequestSchema: accepts valid request', (t) => {
  const result = vlaRunRequestSchema.safeParse(makeValidRunRequest())
  t.is(result.success, true)
})

test('vlaRunRequestSchema: accepts optional noise field', (t) => {
  const req = makeValidRunRequest()
  const noise = encodeBase64(new Uint8Array(new Float32Array([0, 0]).buffer))
  const result = vlaRunRequestSchema.safeParse({ ...req, noise })
  t.is(result.success, true)
})

test('vlaRunRequestSchema: rejects missing modelId', (t) => {
  const req = makeValidRunRequest() as Record<string, unknown>
  delete req['modelId']
  const result = vlaRunRequestSchema.safeParse(req)
  t.is(result.success, false)
})

test('vlaRunRequestSchema: rejects empty images array', (t) => {
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    images: []
  })
  t.is(result.success, false)
})

test('vlaRunRequestSchema: rejects non-positive imgWidth', (t) => {
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    imgWidth: 0
  })
  t.is(result.success, false)
})

test('vlaRunRequestSchema: rejects state with invalid base64 characters', (t) => {
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    state: 'not valid base64!!!'
  })
  t.is(result.success, false)
})

test('vlaRunRequestSchema: accepts empty state (discrete-state π₀.₅ path)', (t) => {
  // π₀.₅ ignores `state` (it's tokenised into the prompt). The caller encodes
  // an empty Float32Array, which base64-encodes to "". The wire schema must
  // accept it.
  const empty = encodeBase64(new Uint8Array(new Float32Array(0).buffer))
  t.is(empty, '')
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    state: empty
  })
  t.is(result.success, true)
})

test('vlaRunRequestSchema: accepts empty tokens and mask (Diffusion Policy path)', (t) => {
  // Diffusion Policy takes no instruction and reports tokenizerMaxLength 0,
  // so the client encodes empty Int32Array / Uint8Array buffers as "".
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    tokens: encodeBase64(new Uint8Array(new Int32Array(0).buffer)),
    mask: encodeBase64(new Uint8Array(0))
  })
  t.is(result.success, true)
})

function makeRgbWire(width: number, height: number) {
  return { pixels: encodeBase64(new Uint8Array(width * height * 3).fill(7)), width, height }
}

test('vlaRunRequestSchema: accepts the MolmoAct2-Think depth inputs', (t) => {
  const result = vlaRunRequestSchema.safeParse({
    ...makeValidRunRequest(),
    adaptiveDepth: true,
    depthImage: makeRgbWire(4, 2),
    depthCache: {
      image: makeRgbWire(4, 2),
      depthBins: encodeBase64(new Uint8Array(new Int32Array([1, 2, 3]).buffer))
    }
  })
  t.is(result.success, true)
})

test('vlaRunRequestSchema: rejects malformed depth inputs', (t) => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['non-boolean adaptiveDepth', { adaptiveDepth: 'yes' }],
    ['empty depthImage pixels', { depthImage: { ...makeRgbWire(4, 2), pixels: '' } }],
    ['zero depthImage width', { depthImage: { ...makeRgbWire(4, 2), width: 0 } }],
    ['fractional depthImage height', { depthImage: { ...makeRgbWire(4, 2), height: 1.5 } }],
    ['depthCache without depthBins', { depthCache: { image: makeRgbWire(4, 2) } }],
    [
      'depthCache with empty depthBins',
      { depthCache: { image: makeRgbWire(4, 2), depthBins: '' } }
    ],
    [
      'depthCache with depthBins not a multiple of 4 bytes',
      { depthCache: { image: makeRgbWire(4, 2), depthBins: encodeBase64(new Uint8Array(6)) } }
    ]
  ]
  for (const [name, patch] of cases) {
    t.is(vlaRunRequestSchema.safeParse({ ...makeValidRunRequest(), ...patch }).success, false, name)
  }
})

// ============================================
// vlaRunResponseSchema
// ============================================

test('vlaRunResponseSchema: accepts minimal response', (t) => {
  const actions = encodeBase64(new Uint8Array(new Float32Array([0.1, 0.2]).buffer))
  const result = vlaRunResponseSchema.safeParse({
    actions,
    actionDim: 7,
    chunkSize: 50
  })
  t.is(result.success, true)
})

test('vlaRunResponseSchema: accepts response with stats', (t) => {
  const actions = encodeBase64(new Uint8Array(new Float32Array([0.1, 0.2]).buffer))
  const result = vlaRunResponseSchema.safeParse({
    actions,
    actionDim: 7,
    chunkSize: 50,
    stats: { totalTime: 200 }
  })
  t.is(result.success, true)
})

test('vlaRunResponseSchema: accepts MolmoAct2-Think depth outputs', (t) => {
  const actions = encodeBase64(new Uint8Array(new Float32Array([0.1, 0.2]).buffer))
  const result = vlaRunResponseSchema.safeParse({
    actions,
    actionDim: 2,
    chunkSize: 1,
    stats: { depthMs: 12 },
    depthBins: encodeBase64(new Uint8Array(new Int32Array([5, 6]).buffer)),
    depthCacheReady: true
  })
  t.is(result.success, true)
})

// ============================================
// vlaHparams request/response schemas
// ============================================

test('vlaHparamsRequestSchema: accepts request', (t) => {
  const result = vlaHparamsRequestSchema.safeParse({
    type: 'vlaHparams',
    modelId: 'model-1'
  })
  t.is(result.success, true)
})

test('vlaHparamsResponseSchema: accepts response', (t) => {
  const result = vlaHparamsResponseSchema.safeParse({
    hparams: {
      chunkSize: 50,
      actionDim: 7,
      maxActionDim: 32,
      maxStateDim: 32,
      tokenizerMaxLength: 48,
      visionImageSize: 512
    },
    backendName: 'Vulkan'
  })
  t.is(result.success, true)
})

test('vlaHparamsResponseSchema: accepts null backendName', (t) => {
  const result = vlaHparamsResponseSchema.safeParse({
    hparams: {
      chunkSize: 50,
      actionDim: 7,
      maxActionDim: 32,
      maxStateDim: 32,
      tokenizerMaxLength: 48,
      visionImageSize: 512
    },
    backendName: null
  })
  t.is(result.success, true)
})

// ============================================
// vlaSetEmbodiment request/response schemas
// ============================================

test('vlaSetEmbodimentRequestSchema: accepts every selector spelling that names an embodiment', (t) => {
  const base = { type: 'vlaSetEmbodiment' as const, modelId: 'model-1' }
  t.is(vlaSetEmbodimentRequestSchema.safeParse({ ...base, embodiment: 'real_droid' }).success, true)
  t.is(vlaSetEmbodimentRequestSchema.safeParse({ ...base, embodiment: 24 }).success, true)
  t.is(
    vlaSetEmbodimentRequestSchema.safeParse({
      ...base,
      embodiment: { tag: 'real_g1', numCameras: 2 }
    }).success,
    true
  )
})

test('vlaSetEmbodimentRequestSchema: rejects a selector that names no embodiment', (t) => {
  // A switch must name a tag or a catId — the load path's numCameras-only
  // spelling is not a valid switch target (mirrors the addon's validation).
  const base = { type: 'vlaSetEmbodiment' as const, modelId: 'model-1' }
  t.is(vlaSetEmbodimentRequestSchema.safeParse({ ...base, embodiment: {} }).success, false)
  t.is(
    vlaSetEmbodimentRequestSchema.safeParse({ ...base, embodiment: { numCameras: 2 } }).success,
    false
  )
})

test('vlaSetEmbodimentRequestSchema: rejects missing embodiment', (t) => {
  const result = vlaSetEmbodimentRequestSchema.safeParse({
    type: 'vlaSetEmbodiment',
    modelId: 'model-1'
  })
  t.is(result.success, false)
})

test('vlaSetEmbodimentResponseSchema: accepts refreshed GR00T hparams', (t) => {
  const result = vlaSetEmbodimentResponseSchema.safeParse({
    hparams: {
      chunkSize: 40,
      actionDim: 32,
      maxActionDim: 132,
      maxStateDim: 64,
      tokenizerMaxLength: 148,
      visionImageSize: 224,
      numCameras: 4,
      selectedEmbodimentTag: 'real_droid',
      selectedEmbodimentCatId: 17
    }
  })
  t.is(result.success, true)
})

// ============================================
// load-model integration (modelType: 'vla' / canonical 'ggml-vla')
// ============================================

test('loadModelSrcRequestSchema: accepts vla request with canonical type', (t) => {
  const result = loadModelSrcRequestSchema.safeParse({
    type: 'loadModel',
    modelType: ModelType.ggmlVla,
    modelSrc: 'smolvla.gguf',
    modelConfig: { backend: ['cpu'] }
  })
  t.is(result.success, true)
  if (result.success) {
    t.is(result.data.modelType, ModelType.ggmlVla)
  }
})

test('loadModelOptionsBaseSchema: accepts vla alias', (t) => {
  const result = loadModelOptionsBaseSchema.safeParse({
    modelSrc: 'smolvla.gguf',
    modelType: 'vla',
    modelConfig: { backend: ['auto'] }
  })
  t.is(result.success, true)
})

test('loadModelOptionsBaseSchema: rejects vla config with unknown key (strict)', (t) => {
  const result = loadModelOptionsBaseSchema.safeParse({
    modelSrc: 'smolvla.gguf',
    modelType: 'ggml-vla',
    modelConfig: { backend: ['cpu'], unknownKey: true }
  })
  t.is(result.success, false)
})

// ============================================
// modelInfoSchema — addon enum includes 'vla'
// ============================================

test("modelInfoSchema: accepts addon 'vla'", (t) => {
  const result = modelInfoSchema.safeParse({
    name: 'smolvla-libero',
    modelId: 'smolvla-libero.gguf',
    expectedSize: 1900000000,
    sha256Checksum: 'abc123',
    addon: 'vla',
    isCached: true,
    isLoaded: false,
    cacheFiles: []
  })
  t.is(result.success, true)
})

// ============================================
// vlaPreprocessImage — pure-JS helper
// ============================================

test('vlaPreprocessImage: produces a Float32Array of length 3*size*size', (t) => {
  const w = 64
  const h = 64
  const pixels = new Uint8Array(w * h * 3).fill(128)
  const out = vlaPreprocessImage(pixels, w, h, { size: 32 })
  t.ok(out instanceof Float32Array)
  t.is(out.length, 3 * 32 * 32)
})

test('vlaPreprocessImage: rejects wrong-sized pixel buffer', (t) => {
  let err: unknown
  try {
    vlaPreprocessImage(new Uint8Array(10), 4, 4, { size: 8 })
  } catch (e) {
    err = e
  }
  t.ok(err instanceof RangeError)
})

test('vlaPreprocessImage: maps mid-gray (0-255) to ~0 in [-1,1]', (t) => {
  const w = 8
  const h = 8
  const pixels = new Uint8Array(w * h * 3).fill(128)
  const out = vlaPreprocessImage(pixels, w, h, { size: 8 })
  // Mid-gray (128/255 ≈ 0.5) maps to ~0 in [-1, 1]. Center pixel of channel 0.
  const center = out[0 * 8 * 8 + 4 * 8 + 4]
  t.ok(center !== undefined && Math.abs(center) < 0.05, `center pixel ~ 0 (got: ${center})`)
})

test('vlaPreprocessImage: pad region filled with -1', (t) => {
  // 16-wide, 8-tall — letterbox-pad in a square output. The addon places
  // content at the bottom-right (`padTop = size - newH`), so the pad rows
  // sit at the top. For w=16,h=8,size=16 the resized content occupies
  // rows 8-15 and the top row (row 0) is pad.
  const w = 16
  const h = 8
  const pixels = new Uint8Array(w * h * 3).fill(128)
  const out = vlaPreprocessImage(pixels, w, h, { size: 16 })
  // The top row should be in the pad region (-1).
  const top = out[0 * 16 * 16 + 0 * 16 + 0]
  t.is(top, -1)
})

// ============================================
// vlaPreprocessMolmoAct2Image — pure-JS helper
// ============================================

function randomRgb(width: number, height: number, seed: number): Uint8Array {
  const out = new Uint8Array(width * height * 3)
  let x = seed
  for (let i = 0; i < out.length; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  return out
}

test('vlaPreprocessMolmoAct2Image: constants match the addon', (t) => {
  t.is(VLA_MOLMOACT2_IMAGE_SIZE, VlaModel.MOLMOACT2_IMAGE_SIZE)
  t.is(VLA_MOLMOACT2_PATCH_SIZE, VlaModel.MOLMOACT2_PATCH_SIZE)
})

test("vlaPreprocessMolmoAct2Image: byte-identical to the addon's preprocessMolmoAct2Image", (t) => {
  // Downscale, upscale, a non-square aspect ratio, one pixel, and 378x378
  // (torch's copy path, no resampling).
  const sizes: Array<[number, number]> = [
    [320, 180],
    [640, 480],
    [37, 23],
    [1, 1],
    [VLA_MOLMOACT2_IMAGE_SIZE, VLA_MOLMOACT2_IMAGE_SIZE]
  ]
  for (const [w, h] of sizes) {
    const pixels = randomRgb(w, h, w * 31 + h)
    const ours = vlaPreprocessMolmoAct2Image(pixels, w, h)
    const addon = VlaModel.preprocessMolmoAct2Image(pixels, w, h)
    t.is(ours.length, 729 * 588, `${w}x${h} length`)
    t.alike(
      new Uint8Array(ours.buffer),
      new Uint8Array(addon.buffer),
      `${w}x${h} bytes match the addon`
    )
  }
})

test('vlaPreprocessMolmoAct2Image: accepts Uint8ClampedArray input', (t) => {
  const pixels = randomRgb(8, 6, 3)
  const clamped = new Uint8ClampedArray(pixels)
  t.alike(vlaPreprocessMolmoAct2Image(clamped, 8, 6), vlaPreprocessMolmoAct2Image(pixels, 8, 6))
})

test('vlaPreprocessMolmoAct2Image: rejects bad input', (t) => {
  t.exception.all(
    () => vlaPreprocessMolmoAct2Image(new Float32Array(12) as unknown as Uint8Array, 2, 2),
    /Uint8Array or Uint8ClampedArray/,
    'float pixels'
  )
  t.exception.all(() => vlaPreprocessMolmoAct2Image(new Uint8Array(12), 0, 2), /positive integers/)
  t.exception.all(
    () => vlaPreprocessMolmoAct2Image(new Uint8Array(12), 2.5, 2),
    /positive integers/
  )
  t.exception.all(
    () => vlaPreprocessMolmoAct2Image(new Uint8Array(11), 2, 2),
    /expected 12 pixel values/
  )
})

// ============================================
// vlaPadState — pure-JS helper
// ============================================

test('vlaPadState: pads short vectors with zeros', (t) => {
  const out = vlaPadState([1, 2, 3], 6)
  t.is(out.length, 6)
  t.is(out[0], 1)
  t.is(out[1], 2)
  t.is(out[2], 3)
  t.is(out[3], 0)
  t.is(out[4], 0)
  t.is(out[5], 0)
})

test('vlaPadState: throws when input exceeds targetDim', (t) => {
  let err: unknown
  try {
    vlaPadState([1, 2, 3, 4, 5], 3)
  } catch (e) {
    err = e
  }
  t.ok(err instanceof RangeError)
})

test('vlaPadState: defaults targetDim to 32', (t) => {
  const out = vlaPadState([1, 2, 3])
  t.is(out.length, 32)
  t.is(out[0], 1)
  t.is(out[2], 3)
  t.is(out[3], 0)
  t.is(out[31], 0)
})

test('VLA_DEFAULT_IMAGE_SIZE matches SmolVLA-LIBERO', (t) => {
  t.is(VLA_DEFAULT_IMAGE_SIZE, 512)
})

// ============================================
// Plugin registration & handler dispatch (mock plugin)
// ============================================

// Mirrors the diffusion-plugin test pattern: register a mock plugin with
// the canonical VLA modelType, register a mock model, dispatch through the
// real plugin-invoke handler, and assert on what the handler sees.
async function withMockVlaPlugin<T>(
  runHandler: (request: unknown) => Promise<unknown>,
  hparamsHandler: (request: unknown) => Promise<unknown>,
  body: (modelId: string) => Promise<T>
): Promise<T> {
  clearPlugins()
  const modelId = `test-vla-mock-${Math.random().toString(36).slice(2, 10)}`
  const mockPlugin = {
    modelType: ModelType.ggmlVla,
    displayName: 'VLA (mock)',
    addonPackage: '@qvac/vla-ggml',
    loadConfigSchema: vlaConfigSchema,
    createModel: function () {
      return { model: { load: async function () {} } }
    },
    handlers: {
      vlaRun: {
        requestSchema: vlaRunRequestSchema as z.ZodType,
        responseSchema: vlaRunResponseSchema as z.ZodType,
        streaming: false,
        handler: runHandler
      },
      vlaHparams: {
        requestSchema: vlaHparamsRequestSchema as z.ZodType,
        responseSchema: vlaHparamsResponseSchema as z.ZodType,
        streaming: false,
        handler: hparamsHandler
      }
    }
  }
  try {
    registerPlugin(mockPlugin)
    registerModel(modelId, {
      model: {} as unknown as AnyModel,
      path: '/tmp/smolvla.gguf',
      config: {},
      modelType: ModelType.ggmlVla
    })
    return await body(modelId)
  } finally {
    unregisterModel(modelId)
    clearPlugins()
  }
}

test('vla plugin: registers and dispatches vlaRun', async function (t) {
  const actions = encodeBase64(new Uint8Array(new Float32Array([0.1, 0.2, 0.3]).buffer))
  await withMockVlaPlugin(
    async function () {
      return {
        actions,
        actionDim: 3,
        chunkSize: 1,
        stats: { totalTime: 42 }
      }
    },
    async function () {
      throw new Error('hparams not exercised in this test')
    },
    async (modelId) => {
      t.ok(hasPlugin(ModelType.ggmlVla))

      const result = await handlePluginInvoke({
        type: 'pluginInvoke',
        modelId,
        handler: 'vlaRun',
        params: { ...makeValidRunRequest(), modelId }
      })

      t.is(result.type, 'pluginInvoke')
      const data = result.result as Record<string, unknown>
      t.is(data['actions'], actions)
      t.is(data['actionDim'], 3)
      t.is(data['chunkSize'], 1)
    }
  )
})

test('vla plugin: dispatches vlaHparams', async function (t) {
  const hp = {
    chunkSize: 50,
    actionDim: 7,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 48,
    visionImageSize: 512
  }
  await withMockVlaPlugin(
    async function () {
      throw new Error('run not exercised in this test')
    },
    async function () {
      return { hparams: hp, backendName: 'CPU' }
    },
    async (modelId) => {
      const result = await handlePluginInvoke({
        type: 'pluginInvoke',
        modelId,
        handler: 'vlaHparams',
        params: { type: 'vlaHparams', modelId }
      })
      const data = result.result as Record<string, unknown>
      t.alike(data['hparams'], hp)
      t.is(data['backendName'], 'CPU')
    }
  )
})

// ============================================
// vlaRun op — base64 round-trip & model.run wiring
// ============================================

async function withRegisteredVlaModel<T>(
  options: {
    runImpl: (input: unknown) => Promise<{
      await(): Promise<{ actions: Float32Array; stats?: Record<string, number> }>
    }>
    hparams: { actionDim: number; chunkSize: number }
  },
  body: (modelId: string) => Promise<T>
): Promise<T> {
  const modelId = `test-vla-${Math.random().toString(36).slice(2, 10)}`
  const fakeModel = {
    load: async function () {},
    run: options.runImpl,
    hparams: options.hparams,
    backendName: 'CPU'
  } as unknown as AnyModel

  try {
    registerModel(modelId, {
      model: fakeModel,
      path: '/tmp/smolvla.gguf',
      config: {},
      modelType: ModelType.ggmlVla
    })
    return await body(modelId)
  } finally {
    unregisterModel(modelId)
  }
}

test('vlaRun op: decodes base64 inputs and forwards typed arrays to model.run', async function (t) {
  let observedInput: Record<string, unknown> | undefined
  const expectedActions = new Float32Array([0.5, -0.25, 1.0])
  await withRegisteredVlaModel(
    {
      runImpl: async function (input: unknown) {
        observedInput = input as Record<string, unknown>
        return {
          await: async () => ({
            actions: expectedActions,
            stats: { total_ms: 100, prefill_total_ms: 7, smollm2_total_ms: 7 }
          })
        }
      },
      hparams: { actionDim: 3, chunkSize: 1 }
    },
    async (modelId) => {
      const imageBytes = new Float32Array([0.1, 0.2, 0.3, 0.4])
      const stateBytes = new Float32Array([0, 0, 0])
      const tokensBytes = new Int32Array([1, 0, 0])
      const maskBytes = new Uint8Array([1, 0, 0])

      const result = await vlaRun({
        type: 'vlaRun',
        modelId,
        images: [encodeBase64(new Uint8Array(imageBytes.buffer))],
        imgWidth: 2,
        imgHeight: 2,
        state: encodeBase64(new Uint8Array(stateBytes.buffer)),
        tokens: encodeBase64(new Uint8Array(tokensBytes.buffer)),
        mask: encodeBase64(maskBytes)
      })

      t.ok(observedInput, 'model.run was called')
      const images = observedInput?.['images'] as Float32Array[]
      t.is(images.length, 1)
      t.is(images[0]?.length, 4)
      // Float32 round-trip loses precision; expect within 1e-6 of source.
      t.ok(Math.abs((images[0]?.[0] ?? NaN) - 0.1) < 1e-6)

      t.is((observedInput?.['state'] as Float32Array).length, 3)
      t.is((observedInput?.['tokens'] as Int32Array)[0], 1)
      t.is((observedInput?.['mask'] as Uint8Array)[0], 1)
      t.is(observedInput?.['imgWidth'], 2)

      t.is(result.actionDim, 3)
      t.is(result.chunkSize, 1)
      t.alike(result.stats, {
        totalTime: 100,
        prefillTotalMs: 7
      })
      // Round-trip the actions base64 by decoding here (mirrors what the
      // client does).
      const actionsB64 = result.actions
      t.ok(typeof actionsB64 === 'string' && actionsB64.length > 0)
    }
  )
})

test('vlaRun op: forwards optional noise when provided', async function (t) {
  let observedInput: Record<string, unknown> | undefined
  await withRegisteredVlaModel(
    {
      runImpl: async function (input: unknown) {
        observedInput = input as Record<string, unknown>
        return {
          await: async () => ({ actions: new Float32Array([0]) })
        }
      },
      hparams: { actionDim: 1, chunkSize: 1 }
    },
    async (modelId) => {
      const noise = new Float32Array([0.7])
      await vlaRun({
        type: 'vlaRun',
        modelId,
        images: [encodeBase64(new Uint8Array(new Float32Array([0]).buffer))],
        imgWidth: 1,
        imgHeight: 1,
        state: encodeBase64(new Uint8Array(new Float32Array([0]).buffer)),
        tokens: encodeBase64(new Uint8Array(new Int32Array([0]).buffer)),
        mask: encodeBase64(new Uint8Array([0])),
        noise: encodeBase64(new Uint8Array(noise.buffer))
      })

      const observedNoise = observedInput?.['noise'] as Float32Array
      t.ok(observedNoise instanceof Float32Array)
      t.ok(Math.abs((observedNoise[0] ?? NaN) - 0.7) < 1e-6)
    }
  )
})

test('vlaRun op: omits noise when not provided', async function (t) {
  let observedInput: Record<string, unknown> | undefined
  await withRegisteredVlaModel(
    {
      runImpl: async function (input: unknown) {
        observedInput = input as Record<string, unknown>
        return {
          await: async () => ({ actions: new Float32Array([0]) })
        }
      },
      hparams: { actionDim: 1, chunkSize: 1 }
    },
    async (modelId) => {
      await vlaRun({
        type: 'vlaRun',
        modelId,
        images: [encodeBase64(new Uint8Array(new Float32Array([0]).buffer))],
        imgWidth: 1,
        imgHeight: 1,
        state: encodeBase64(new Uint8Array(new Float32Array([0]).buffer)),
        tokens: encodeBase64(new Uint8Array(new Int32Array([0]).buffer)),
        mask: encodeBase64(new Uint8Array([0]))
      })
      t.absent(observedInput?.['noise'], 'noise omitted from forwarded input')
    }
  )
})

test('vlaRun op: forwards GR00T patch-buffer images (imageInputMode patches)', async function (t) {
  // GR00T supplies pre-patchified image buffers of hparams.imagePatchElems
  // floats per camera, not 3*w*h pixel planes. The op must base64-decode and
  // forward each patch buffer to model.run intact — the pixel-length contract
  // does not apply on the patch path (patch/pixel dispatch is addon-side via
  // hparams.imageInputMode).
  let observedInput: Record<string, unknown> | undefined
  const patchElems = 8 // stand-in for hparams.imagePatchElems (real: e.g. 262144)
  const cam0 = new Float32Array(patchElems).fill(0.1)
  const cam1 = new Float32Array(patchElems).fill(0.2)
  await withRegisteredVlaModel(
    {
      runImpl: async function (input: unknown) {
        observedInput = input as Record<string, unknown>
        return {
          await: async () => ({ actions: new Float32Array([0]), stats: { total_ms: 1 } })
        }
      },
      hparams: { actionDim: 32, chunkSize: 40 }
    },
    async (modelId) => {
      await vlaRun({
        type: 'vlaRun',
        modelId,
        // Two cameras (LIBERO GR00T), each a patch buffer, not a pixel plane.
        images: [
          encodeBase64(new Uint8Array(cam0.buffer)),
          encodeBase64(new Uint8Array(cam1.buffer))
        ],
        imgWidth: 224,
        imgHeight: 224,
        state: encodeBase64(new Uint8Array(new Float32Array(64).buffer)),
        tokens: encodeBase64(new Uint8Array(new Int32Array(148).buffer)),
        mask: encodeBase64(new Uint8Array(148))
      })

      const images = observedInput?.['images'] as Float32Array[]
      t.is(images.length, 2, 'two camera patch buffers forwarded')
      t.is(images[0]?.length, patchElems, 'patch buffer length preserved (not 3*w*h)')
      t.ok(Math.abs((images[0]?.[0] ?? NaN) - 0.1) < 1e-6)
      t.ok(Math.abs((images[1]?.[0] ?? NaN) - 0.2) < 1e-6)
    }
  )
})

// A MolmoAct2-Think stand-in: records the run input and serves the depth map
// the way the addon's lastDepthBins() / lastDepthCache() do.
function fakeThinkModel(opts: { bins: Int32Array | null; cacheReady: boolean }) {
  const seen: { input?: Record<string, unknown>; cacheReads: number } = { cacheReads: 0 }
  const model = {
    load: async function () {},
    hparams: MOLMOACT2_THINK_HPARAMS,
    backendName: 'CPU',
    run: async function (input: unknown) {
      seen.input = input as Record<string, unknown>
      return {
        await: async () => ({
          actions: new Float32Array(15 * 8).fill(0.25),
          stats: { vision_ms: 10, depth_ms: 42, ode_ms: 5, total_ms: 70 }
        }),
        cancel: async () => {}
      }
    },
    lastDepthBins: () => opts.bins,
    lastDepthCache: () => {
      seen.cacheReads++
      return opts.cacheReady && opts.bins
        ? { image: { pixels: new Uint8Array(3), width: 1, height: 1 }, depthBins: opts.bins }
        : null
    }
  }
  return { model, seen }
}

function makeThinkRunRequest(modelId: string, extra: Record<string, unknown> = {}) {
  return {
    ...makeValidRunRequest(),
    modelId,
    noise: encodeBase64(new Uint8Array(new Float32Array(15 * 32).buffer)),
    ...extra
  }
}

async function withThinkModel<T>(
  model: unknown,
  body: (modelId: string) => Promise<T>
): Promise<T> {
  const modelId = `test-vla-think-${Math.random().toString(36).slice(2, 10)}`
  registerModel(modelId, {
    model: model as AnyModel,
    path: '/tmp/molmoact2-think.gguf',
    config: {},
    modelType: ModelType.ggmlVla
  })
  try {
    return await body(modelId)
  } finally {
    unregisterModel(modelId)
  }
}

test('vlaRun op: forwards MolmoAct2-Think depth inputs as addon types', async function (t) {
  const { model, seen } = fakeThinkModel({ bins: new Int32Array(100).fill(9), cacheReady: true })
  await withThinkModel(model, async (modelId) => {
    const cacheBins = new Int32Array(100).fill(3)
    await vlaRun(
      makeThinkRunRequest(modelId, {
        adaptiveDepth: true,
        depthImage: makeRgbWire(4, 2),
        depthCache: {
          image: makeRgbWire(4, 2),
          depthBins: encodeBase64(new Uint8Array(cacheBins.buffer))
        }
      })
    )
    const input = seen.input!
    t.is(input['adaptiveDepth'], true)
    const depthImage = input['depthImage'] as { pixels: Uint8Array; width: number; height: number }
    t.ok(depthImage.pixels instanceof Uint8Array, 'depthImage pixels decoded to bytes')
    t.is(depthImage.pixels.length, 4 * 2 * 3)
    t.is(depthImage.pixels[0], 7)
    t.is(depthImage.width, 4)
    t.is(depthImage.height, 2)
    const depthCache = input['depthCache'] as {
      image: { pixels: Uint8Array }
      depthBins: Int32Array
    }
    t.ok(depthCache.depthBins instanceof Int32Array, 'cache bins decoded to Int32Array')
    t.alike(depthCache.depthBins, cacheBins)
    t.is(depthCache.image.pixels.length, 4 * 2 * 3)
  })
})

test('vlaRun op: leaves the depth inputs out when not given', async function (t) {
  const { model, seen } = fakeThinkModel({ bins: new Int32Array(100), cacheReady: false })
  await withThinkModel(model, async (modelId) => {
    await vlaRun(makeThinkRunRequest(modelId))
    const input = seen.input!
    t.absent('adaptiveDepth' in input)
    t.absent('depthImage' in input)
    t.absent('depthCache' in input)
  })
})

test('vlaRun op: forwards adaptiveDepth false', async function (t) {
  const { model, seen } = fakeThinkModel({ bins: new Int32Array(100), cacheReady: false })
  await withThinkModel(model, async (modelId) => {
    await vlaRun(makeThinkRunRequest(modelId, { adaptiveDepth: false }))
    t.is(seen.input!['adaptiveDepth'], false)
  })
})

test('vlaRun op: returns depthBins, depthCacheReady and depthMs for a Think model', async function (t) {
  const bins = Int32Array.from({ length: 100 }, (_, i) => i)
  const { model } = fakeThinkModel({ bins, cacheReady: true })
  await withThinkModel(model, async (modelId) => {
    const result = await vlaRun(makeThinkRunRequest(modelId, { depthImage: makeRgbWire(4, 2) }))
    t.is(result.stats?.depthMs, 42)
    t.is(result.depthCacheReady, true)
    const bytes = decodeBase64(result.depthBins!)
    t.alike(new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), bins)
  })
})

test('vlaRun op: depthCacheReady is false when the addon has no cache', async function (t) {
  const { model } = fakeThinkModel({ bins: new Int32Array(100), cacheReady: false })
  await withThinkModel(model, async (modelId) => {
    const result = await vlaRun(makeThinkRunRequest(modelId))
    t.is(result.depthCacheReady, false)
    t.ok(result.depthBins, 'depth map still returned')
  })
})

test('vlaRun op: no depth outputs without depthReasoning', async function (t) {
  const { model, seen } = fakeThinkModel({ bins: new Int32Array(100), cacheReady: true })
  const plain = { ...model, hparams: { ...MOLMOACT2_THINK_HPARAMS, depthReasoning: undefined } }
  await withThinkModel(plain, async (modelId) => {
    const result = await vlaRun(makeThinkRunRequest(modelId))
    t.absent(result.depthBins)
    t.absent(result.depthCacheReady)
    t.is(seen.cacheReads, 0, 'depth cache not read')
  })
})

// The public in-process entry: vla() through dispatch, the real plugin and
// the op, so the depth cache a consumer gets back is the one it passes on.
async function withRealVlaPlugin<T>(model: unknown, body: (modelId: string) => Promise<T>) {
  const registeredHere = !hasPlugin(vlaPlugin.modelType)
  if (registeredHere) registerPlugin(vlaPlugin)
  try {
    return await withThinkModel(model, body)
  } finally {
    if (registeredHere) unregisterPlugin(vlaPlugin.modelType)
  }
}

function thinkClientParams(modelId: string) {
  return {
    modelId,
    images: [new Float32Array(4)],
    imgWidth: 378,
    imgHeight: 378,
    state: new Float32Array(0),
    tokens: new Int32Array([1, 2]),
    mask: new Uint8Array([1, 1]),
    noise: new Float32Array(15 * 32)
  }
}

test('vla(): returns depthBins and a depthCache built from depthImage', async function (t) {
  const bins = Int32Array.from({ length: 100 }, (_, i) => i % 7)
  const { model, seen } = fakeThinkModel({ bins, cacheReady: true })
  await withRealVlaPlugin(model, async (modelId) => {
    const frame = new Uint8ClampedArray(4 * 2 * 3).fill(200)
    const first = await vla({
      ...thinkClientParams(modelId),
      depthImage: { pixels: frame, width: 4, height: 2 }
    })
    t.alike(first.depthBins, bins)
    t.is(first.stats?.depthMs, 42)
    t.ok(first.depthCache, 'depthCache returned')
    const cache = first.depthCache!
    t.ok(cache.image.pixels instanceof Uint8Array, 'frame copied as bytes')
    t.alike(Array.from(cache.image.pixels), Array.from(frame))
    t.is(cache.image.width, 4)
    t.is(cache.image.height, 2)
    t.alike(cache.depthBins, bins)

    // The cache is a copy: reusing the frame buffer does not change it.
    frame.fill(0)
    t.is(cache.image.pixels[0], 200)

    // Passing it back forwards the same frame and codes to the addon.
    await vla({
      ...thinkClientParams(modelId),
      adaptiveDepth: true,
      depthImage: { pixels: frame, width: 4, height: 2 },
      depthCache: cache
    })
    const forwarded = seen.input!['depthCache'] as {
      image: { pixels: Uint8Array; width: number }
      depthBins: Int32Array
    }
    t.alike(forwarded.depthBins, bins)
    t.is(forwarded.image.pixels[0], 200)
    t.is(forwarded.image.width, 4)
    t.is(seen.input!['adaptiveDepth'], true)
  })
})

test('vla(): depthCache keeps the frame sent, even if the caller reuses its buffer mid-run', async function (t) {
  const bins = Int32Array.from({ length: 100 }, (_, i) => i % 5)
  const { model } = fakeThinkModel({ bins, cacheReady: true })
  await withRealVlaPlugin(model, async (modelId) => {
    const frame = new Uint8Array(4 * 2 * 3).fill(200)
    const pending = vla({
      ...thinkClientParams(modelId),
      depthImage: { pixels: frame, width: 4, height: 2 }
    })
    // The next camera frame lands in the same buffer before the run returns.
    frame.fill(9)
    const result = await pending
    t.ok(result.depthCache, 'depthCache returned')
    t.alike(Array.from(result.depthCache!.image.pixels), new Array(4 * 2 * 3).fill(200))
  })
})

test('vla(): depthCache is not sent when adaptiveDepth is false', async function (t) {
  const bins = new Int32Array(100).fill(3)
  const { model, seen } = fakeThinkModel({ bins, cacheReady: true })
  await withRealVlaPlugin(model, async (modelId) => {
    const depthImage = { pixels: new Uint8Array(4 * 2 * 3).fill(1), width: 4, height: 2 }
    await vla({
      ...thinkClientParams(modelId),
      adaptiveDepth: false,
      depthImage,
      depthCache: { image: depthImage, depthBins: bins }
    })
    t.is(seen.input!['adaptiveDepth'], false)
    t.absent(seen.input!['depthCache'], 'cache left out of the request')
    t.ok(seen.input!['depthImage'], 'depthImage still sent')
  })
})

test('vla(): no depthCache without depthImage or when the addon has none', async function (t) {
  const bins = new Int32Array(100).fill(1)
  const noFrame = fakeThinkModel({ bins, cacheReady: true })
  await withRealVlaPlugin(noFrame.model, async (modelId) => {
    const result = await vla(thinkClientParams(modelId))
    t.alike(result.depthBins, bins)
    t.absent(result.depthCache, 'no depthImage, no cache')
  })
  const notReady = fakeThinkModel({ bins, cacheReady: false })
  await withRealVlaPlugin(notReady.model, async (modelId) => {
    const result = await vla({
      ...thinkClientParams(modelId),
      depthImage: { pixels: new Uint8Array(3), width: 1, height: 1 }
    })
    t.absent(result.depthCache, 'addon reported no cache')
  })
})

// ============================================
// vlaGetHparams op
// ============================================

test("vlaGetHparams op: returns the model's hparams + backend", async function (t) {
  const hp = {
    chunkSize: 50,
    actionDim: 7,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 48,
    visionImageSize: 512
  }
  await withRegisteredVlaModel(
    {
      runImpl: async function () {
        throw new Error('run not exercised')
      },
      hparams: hp as { actionDim: number; chunkSize: number }
    },
    async (modelId) => {
      const result = await vlaGetHparams({ type: 'vlaHparams', modelId })
      t.alike(result.hparams, hp)
      t.is(result.backendName, 'CPU')
    }
  )
})

test('vlaGetHparams op: surfaces π₀.₅ numCameras + stateInputMode', async function (t) {
  const hp = {
    chunkSize: 50,
    actionDim: 32,
    maxActionDim: 32,
    maxStateDim: 32,
    tokenizerMaxLength: 200,
    visionImageSize: 224,
    numCameras: 3,
    stateInputMode: 'discrete' as const
  }
  await withRegisteredVlaModel(
    {
      runImpl: async function () {
        throw new Error('run not exercised')
      },
      hparams: hp as unknown as { actionDim: number; chunkSize: number }
    },
    async (modelId) => {
      const result = await vlaGetHparams({ type: 'vlaHparams', modelId })
      t.alike(result.hparams, hp)
      t.is(result.hparams.numCameras, 3)
      t.is(result.hparams.stateInputMode, 'discrete')
    }
  )
})

test('vlaGetHparams op: surfaces GR00T imageInputMode + imagePatchElems', async function (t) {
  // The patch-input hparams must survive the vlaHparamsSchema.parse() in the
  // hparams path (they were being stripped before they were added to the
  // schema), so a consumer can discover patch mode + size the patch buffer.
  const hp = {
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    numCameras: 2,
    stateInputMode: 'continuous' as const,
    imageInputMode: 'patches' as const,
    imagePatchElems: 262144
  }
  await withRegisteredVlaModel(
    {
      runImpl: async function () {
        throw new Error('run not exercised')
      },
      hparams: hp as unknown as { actionDim: number; chunkSize: number }
    },
    async (modelId) => {
      const result = await vlaGetHparams({ type: 'vlaHparams', modelId })
      t.alike(result.hparams, hp)
      t.is(result.hparams.imageInputMode, 'patches')
      t.is(result.hparams.imagePatchElems, 262144)
    }
  )
})

// ============================================
// vlaSetEmbodiment op
// ============================================

test('vlaSetEmbodiment op: forwards the selector and returns refreshed hparams', async function (t) {
  const refreshedHp = {
    chunkSize: 40,
    actionDim: 32,
    maxActionDim: 132,
    maxStateDim: 64,
    tokenizerMaxLength: 148,
    visionImageSize: 224,
    numCameras: 4,
    stateInputMode: 'continuous' as const,
    imageInputMode: 'patches' as const,
    imagePatchElems: 262144,
    selectedEmbodimentTag: 'real_droid',
    selectedEmbodimentCatId: 17
  }
  let observedSelector: unknown
  const modelId = `test-vla-${Math.random().toString(36).slice(2, 10)}`
  const fakeModel = {
    load: async function () {},
    setEmbodiment: async function (embodiment: unknown) {
      observedSelector = embodiment
      return refreshedHp
    }
  } as unknown as AnyModel

  try {
    registerModel(modelId, {
      model: fakeModel,
      path: '/tmp/groot-multi.gguf',
      config: {},
      modelType: ModelType.ggmlVla
    })
    const result = await vlaSetEmbodiment({
      type: 'vlaSetEmbodiment',
      modelId,
      embodiment: { tag: 'real_droid', numCameras: 4 }
    })
    t.alike(observedSelector, { tag: 'real_droid', numCameras: 4 })
    t.alike(result.hparams, refreshedHp)
    t.is(result.hparams.selectedEmbodimentTag, 'real_droid')
    t.is(result.hparams.numCameras, 4)
  } finally {
    unregisterModel(modelId)
  }
})

test('vlaSetEmbodiment op: surfaces the addon rejection', async function (t) {
  // The addon rejects e.g. an unknown tag, a single-embodiment GGUF, or a
  // switch while a run() response is pending. The op must let that error
  // propagate rather than swallow it.
  const modelId = `test-vla-${Math.random().toString(36).slice(2, 10)}`
  const fakeModel = {
    load: async function () {},
    setEmbodiment: async function () {
      throw new Error('grootResolveEmbodiment: unknown embodiment tag')
    }
  } as unknown as AnyModel

  try {
    registerModel(modelId, {
      model: fakeModel,
      path: '/tmp/groot-single.gguf',
      config: {},
      modelType: ModelType.ggmlVla
    })
    let err: unknown
    try {
      await vlaSetEmbodiment({ type: 'vlaSetEmbodiment', modelId, embodiment: 'nope' })
    } catch (e) {
      err = e
    }
    t.ok(err instanceof Error)
    t.ok((err as Error).message.includes('grootResolveEmbodiment'))
  } finally {
    unregisterModel(modelId)
  }
})
