'use strict'

// JS integration test for MolmoAct2 (allenai/MolmoAct2 base, f16 GGUF).
//
// Loads the GGUF through the public VlaModel surface and replays the PyTorch
// fp32 reference dump twice: once from the processor's own patches
// (`proc.pixel_values`) and once from the raw camera frames
// (`fixture.images_u8`) through preprocessMolmoAct2Image. Both must match
// `out.actions_unnormalised`. Covers what the C++ parity tests cannot: the JS
// validator's molmoact2 branch, binding.runJob marshalling of patch buffers,
// the native refusal path surfacing as INFERENCE_FAILED, and the load() /
// setEmbodiment() / unload() lifecycle.
//
// Skips cleanly when none of the env vars are set, fails when some are set but
// point at missing files (CI sets them, so a silent skip would hide a broken
// download):
//   MOLMOACT2_TEST_GGUF        - molmoact2-f16.gguf
//   MOLMOACT2_TEST_FIXTURE     - dump/fixture.safetensors
//   MOLMOACT2_TEST_ACTIVATIONS - dump/activations.safetensors
//
// Runs on `auto` and then forced CPU, the CPU pass skipped when `auto` already
// resolved to CPU: one CPU inference took 16.5 s on an M-series Mac (Metal
// 0.6 s), so the 10.5 GB model is held only once per backend.
//
// Desktop only: the mobile runner is deferred in test/mobile/test-groups.json.

const test = require('brittle')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const process = require('bare-process')
const { VlaModel, ERR_CODES, preprocessMolmoAct2Image } = require('../..')

const _platform = os.platform()
const _isMobile = _platform === 'ios' || _platform === 'android'

// Shapes of the base checkpoint with its default norm tag (franka_droid, the
// tag the dump was made with): a 15 x 8 action chunk, noise padded to 32
// action dims, three cameras at most, 378 px images cut into 27 x 27 patches
// of 14 x 14 x 3.
const MODEL_ARCH = 'molmoact2'
const DEFAULT_NORM_TAG = 'franka_droid'
const ACTION_HORIZON = 15
const ACTION_DIM = 8
const MAX_ACTION_DIM = 32
const NUM_CAMERAS = 3
const IMAGE_SIZE = 378
const PATCHES_PER_IMAGE = 27 * 27
const PATCH_ELEMS = 14 * 14 * 3
const IMAGE_PATCH_ELEMS = PATCHES_PER_IMAGE * PATCH_ELEMS
const ACTION_ELEMS = ACTION_HORIZON * ACTION_DIM
const NOISE_ELEMS = ACTION_HORIZON * MAX_ACTION_DIM
// The dump's prompt has two image blocks (fixture.images_u8 is 2 frames).
const DUMP_CAMERAS = 2

// The f16 end-to-end gate, the same as the C++ one (MIN_COS_F16 in
// molmoact2_test_util.hpp).
const ACTION_COS_BAR = 0.999
// The same chunk gated in the model's normalised [-1, 1] units, as
// MAX_ABS_NORMALISED in molmoact2_test_util.hpp: on robot units the cosine
// barely rejects a chunk that repeats the per-dim mean on every row (0.9989 on
// this dump), in normalised units that chunk is off by 0.77 at its worst.
const ACTION_MAX_ABS_NORMALISED = 0.02

// Printed per backend after each parity run; ci/run-integration.mjs looks for
// the cpu one, which every host prints, and for the GPU ones its host expects.
const QUALITY_PREFIX = '[VLA QUALITY molmoact2/'

// Set per host by ci/run-integration.mjs: the backend `auto` must resolve to
// (so a GPU host that silently falls back to CPU fails), and the extra
// backends to run parity on, comma separated. Unset locally: no assertion.
const PARITY_AUTO_BACKEND = process.env.QVAC_VLA_PARITY_AUTO_BACKEND || ''
const PARITY_EXTRA_BACKENDS = (process.env.QVAC_VLA_PARITY_EXTRA_BACKENDS || '')
  .split(',')
  .filter(Boolean)

let _perfReporter = null
if (!_isMobile) {
  try {
    const mod = require(
      path.join('..', '..', '..', '..', 'scripts', 'test-utils', 'performance-reporter')
    )
    mod.configure({ fs, path, process, os })
    _perfReporter = mod.createPerformanceReporter({ addon: 'vla', addonType: 'molmoact2' })
  } catch (_) {
    _perfReporter = null
  }
}
const _reportPath = path.resolve('.', 'test/results/performance-report-molmoact2.json')

process.on('exit', () => {
  if (!_perfReporter || _perfReporter.length === 0) return
  try {
    _perfReporter.writeReport(_reportPath)
    _perfReporter.writeStepSummary()
    _perfReporter.writeToConsole()
  } catch (err) {
    console.log('[perf-reporter] flush failed: ' + (err && err.message))
  }
})

const ENV_KEYS = ['MOLMOACT2_TEST_GGUF', 'MOLMOACT2_TEST_FIXTURE', 'MOLMOACT2_TEST_ACTIVATIONS']

const _assetsState = (() => {
  const values = ENV_KEYS.map((k) => process.env[k])
  if (values.every((v) => !v)) return { state: 'SKIP' }
  const missing = ENV_KEYS.filter((k, i) => !values[i] || !fs.existsSync(values[i]))
  if (missing.length > 0) {
    return {
      state: 'FAIL',
      reason:
        'Some MOLMOACT2_TEST_* env vars point at missing files: ' +
        missing.map((k) => `${k}=${process.env[k] || '<unset>'}`).join(', ')
    }
  }
  return { state: 'HAVE_DESKTOP' }
})()

const SKIP_REASON = 'set MOLMOACT2_TEST_GGUF / MOLMOACT2_TEST_FIXTURE / MOLMOACT2_TEST_ACTIVATIONS'

// One tensor out of a safetensors v1 file (8-byte LE header length, JSON
// header, data) without reading the rest: activations.safetensors is 238 MB
// and only a few of its tensors are needed.
const SAFETENSORS_HEADER_LEN_BYTES = 8
const DTYPE_BYTES = { F32: 4, I64: 8, U8: 1, BOOL: 1 }

function readTensor(file, name) {
  const fd = fs.openSync(file, 'r')
  try {
    const lenBuf = Buffer.alloc(SAFETENSORS_HEADER_LEN_BYTES)
    fs.readSync(fd, lenBuf, 0, SAFETENSORS_HEADER_LEN_BYTES, 0)
    const headerLen = Number(lenBuf.readBigUInt64LE(0))
    const headerBuf = Buffer.alloc(headerLen)
    fs.readSync(fd, headerBuf, 0, headerLen, SAFETENSORS_HEADER_LEN_BYTES)
    const rec = JSON.parse(headerBuf.toString('utf8'))[name]
    if (!rec) throw new Error(`safetensors: missing tensor '${name}' in ${file}`)
    if (!DTYPE_BYTES[rec.dtype]) {
      throw new Error(`safetensors: '${name}' has unsupported dtype ${rec.dtype}`)
    }
    const byteLen = rec.data_offsets[1] - rec.data_offsets[0]
    // A fresh ArrayBuffer, so typed views over it are aligned.
    const data = new Uint8Array(byteLen)
    fs.readSync(
      fd,
      data,
      0,
      byteLen,
      SAFETENSORS_HEADER_LEN_BYTES + headerLen + rec.data_offsets[0]
    )
    return { shape: rec.shape, dtype: rec.dtype, data }
  } finally {
    fs.closeSync(fd)
  }
}

function asF32(tensor) {
  if (tensor.dtype !== 'F32') throw new Error(`expected F32, got ${tensor.dtype}`)
  return new Float32Array(tensor.data.buffer, 0, tensor.data.byteLength / DTYPE_BYTES.F32)
}

// Token ids are well inside int32; checked anyway so a bad dump cannot wrap.
function i64ToI32(tensor) {
  if (tensor.dtype !== 'I64') throw new Error(`expected I64, got ${tensor.dtype}`)
  const src = new BigInt64Array(tensor.data.buffer, 0, tensor.data.byteLength / DTYPE_BYTES.I64)
  const out = new Int32Array(src.length)
  for (let i = 0; i < src.length; i++) {
    const v = Number(src[i])
    if (v !== (v | 0)) throw new Error(`token id ${v} at ${i} does not fit int32`)
    out[i] = v
  }
  return out
}

function cosineSim(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}

function maxAbsDiff(a, b) {
  let m = 0
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]))
  return m
}

// Unnormalisation is affine per action dim (q01/q99 scaling, or identity for
// a pass-through dim), and the GGUF's statistics are not exposed to JS, so
// the map is recovered from the dump, which holds the chunk both ways: per
// dim, from the two rows with the lowest and highest normalised value. The
// dump's chunk stays inside [-1, 1], so the clip does not hide the map.
function normaliserFrom(normalised, unnormalised) {
  const scale = new Float64Array(ACTION_DIM)
  const offset = new Float64Array(ACTION_DIM)
  for (let d = 0; d < ACTION_DIM; d++) {
    let lo = d
    let hi = d
    for (let i = d; i < normalised.length; i += ACTION_DIM) {
      if (normalised[i] < normalised[lo]) lo = i
      if (normalised[i] > normalised[hi]) hi = i
    }
    if (!(normalised[hi] > normalised[lo])) {
      throw new Error(`out.actions_normalised dim ${d} is constant, cannot recover its scale`)
    }
    scale[d] = (unnormalised[hi] - unnormalised[lo]) / (normalised[hi] - normalised[lo])
    offset[d] = unnormalised[lo] - scale[d] * normalised[lo]
  }
  return (actions) => {
    const out = new Float32Array(actions.length)
    for (let i = 0; i < actions.length; i++) {
      const d = i % ACTION_DIM
      out[i] = (actions[i] - offset[d]) / scale[d]
    }
    return out
  }
}

// The same inputs as EndToEndInferMatchesReference in test_molmoact2_expert.cpp:
// the processor's patches, `tokens.input_ids`, and the unmasked
// `fixture.noise_raw` the flow starts from.
function loadInputs() {
  const fixture = process.env.MOLMOACT2_TEST_FIXTURE
  const activations = process.env.MOLMOACT2_TEST_ACTIVATIONS
  const pixels = readTensor(activations, 'proc.pixel_values')
  const [numImages, patches, patchElems] = pixels.shape
  const flat = asF32(pixels)
  const patchImages = []
  for (let c = 0; c < numImages; c++) {
    patchImages.push(flat.subarray(c * patches * patchElems, (c + 1) * patches * patchElems))
  }

  const frames = readTensor(fixture, 'fixture.images_u8')
  const [numFrames, height, width, channels] = frames.shape
  const frameBytes = height * width * channels
  const rawImages = []
  for (let c = 0; c < numFrames; c++) {
    const src = new Uint8Array(frames.data.buffer, c * frameBytes, frameBytes)
    rawImages.push(preprocessMolmoAct2Image(src, width, height))
  }

  const tokens = i64ToI32(readTensor(activations, 'tokens.input_ids'))
  const expected = readTensor(activations, 'out.actions_unnormalised')
  const expectedNormalised = asF32(readTensor(activations, 'out.actions_normalised'))
  return {
    patchImages,
    rawImages,
    frameShape: frames.shape,
    tokens,
    // MolmoAct2 does not read the mask; it only has to match tokens in length.
    mask: new Uint8Array(tokens.length).fill(1),
    noise: asF32(readTensor(fixture, 'fixture.noise_raw')),
    expected: asF32(expected),
    expectedShape: expected.shape,
    expectedNormalised,
    normalise: normaliserFrom(expectedNormalised, asF32(expected))
  }
}

function baseInput(inputs, images) {
  return {
    images,
    imgWidth: IMAGE_SIZE,
    imgHeight: IMAGE_SIZE,
    // The prompt already carries the discretised state.
    state: new Float32Array(0),
    tokens: inputs.tokens,
    mask: inputs.mask,
    noise: inputs.noise
  }
}

function newModel(config = {}) {
  return new VlaModel({
    files: { model: [process.env.MOLMOACT2_TEST_GGUF] },
    config: { verbosity: 1, ...config }
  })
}

async function expectRejection(t, name, fn, code, pattern) {
  let err = null
  try {
    await fn()
  } catch (e) {
    err = e
  }
  t.ok(err, `${name}: rejected`)
  t.is(err && err.code, code, `${name}: code ${err && err.code}`)
  if (pattern) {
    t.ok(err && pattern.test(err.message), `${name}: message (${err && err.message})`)
  }
}

function checkHparams(t, tag, hp) {
  t.is(hp.architecture, MODEL_ARCH, `[${tag}] architecture`)
  t.is(hp.chunkSize, ACTION_HORIZON, `[${tag}] chunk_size`)
  t.is(hp.actionDim, ACTION_DIM, `[${tag}] action_dim`)
  t.is(hp.maxActionDim, MAX_ACTION_DIM, `[${tag}] max_action_dim`)
  t.is(hp.visionImageSize, IMAGE_SIZE, `[${tag}] vision_image_size`)
  t.is(hp.imagePatchElems, IMAGE_PATCH_ELEMS, `[${tag}] image_patch_elems`)
  t.is(hp.numCameras, NUM_CAMERAS, `[${tag}] num_cameras (norm tag maximum)`)
  t.is(hp.imageInputMode, 'patches', `[${tag}] image_input_mode`)
  t.is(hp.stateInputMode, 'discrete', `[${tag}] state_input_mode`)
  t.is(hp.selectedEmbodimentTag, DEFAULT_NORM_TAG, `[${tag}] default norm tag`)
  t.ok(!('depthReasoning' in hp), `[${tag}] depthReasoning omitted without depth reasoning`)
}

// One run, gated against the reference; `source` names the image path.
async function runParity(t, model, inputs, tag, source, images) {
  const response = await model.run(baseInput(inputs, images))
  const { actions, stats } = await response.await()
  t.ok(actions instanceof Float32Array, `[${tag} ${source}] actions is Float32Array`)
  t.is(actions.length, ACTION_ELEMS, `[${tag} ${source}] actions length`)
  for (const key of ['vision_ms', 'ode_ms', 'depth_ms', 'total_ms']) {
    t.ok(typeof stats[key] === 'number' && stats[key] >= 0, `[${tag} ${source}] stats.${key}`)
  }
  t.is(stats.depth_ms, 0, `[${tag} ${source}] no depth decode`)
  t.is(model.lastDepthBins(), null, `[${tag} ${source}] no depth map`)
  const cos = cosineSim(actions, inputs.expected)
  const diff = maxAbsDiff(actions, inputs.expected)
  const normalised = inputs.normalise(actions)
  const normCos = cosineSim(normalised, inputs.expectedNormalised)
  const normDiff = maxAbsDiff(normalised, inputs.expectedNormalised)
  console.log(
    `${QUALITY_PREFIX}${tag.split('/')[1]}] source=${source} backend=${model.backendName} ` +
      `cos=${cos.toFixed(6)} max|d|=${diff.toFixed(5)} ` +
      `norm_cos=${normCos.toFixed(6)} norm_max|d|=${normDiff.toFixed(5)} ` +
      `vision=${stats.vision_ms.toFixed(0)}ms ` +
      `expert=${stats.ode_ms.toFixed(0)}ms total=${stats.total_ms.toFixed(0)}ms`
  )
  t.ok(cos > ACTION_COS_BAR, `[${tag} ${source}] action cos ${cos} > ${ACTION_COS_BAR}`)
  t.ok(
    normCos > ACTION_COS_BAR,
    `[${tag} ${source}] normalised action cos ${normCos} > ${ACTION_COS_BAR}`
  )
  t.ok(
    normDiff <= ACTION_MAX_ABS_NORMALISED,
    `[${tag} ${source}] normalised max |d| ${normDiff} <= ${ACTION_MAX_ABS_NORMALISED}`
  )
  if (_perfReporter) {
    _perfReporter.record(
      `end-to-end inference (${tag}, ${source})`,
      {
        total_time_ms: stats.total_ms,
        vision_time_ms: stats.vision_ms,
        ode_time_ms: stats.ode_ms
      },
      {
        execution_provider: model.backendName || null,
        quality: {
          model: 'allenai/MolmoAct2',
          compared: inputs.expected.length,
          action_max_abs_diff: diff,
          action_cos_sim: cos
        }
      }
    )
  }
  return cos
}

// Inputs the JS validator must refuse before anything reaches native.
async function checkValidatorRejections(t, model, inputs) {
  const good = baseInput(inputs, inputs.patchImages)
  const extra = Array.from({ length: NUM_CAMERAS + 1 }, () => inputs.patchImages[0])
  const cases = [
    ['too many images', { images: extra }, /molmoact2 takes 1\.\./],
    [
      'short patch buffer',
      { images: [inputs.patchImages[0].subarray(0, IMAGE_PATCH_ELEMS - 1)] },
      /\(patches\) length/
    ],
    ['missing noise', { noise: undefined }, /molmoact2 requires input\.noise/],
    ['noise one short', { noise: good.noise.subarray(0, NOISE_ELEMS - 1) }, /input\.noise length/],
    ['noise one long', { noise: new Float32Array(NOISE_ELEMS + 1) }, /input\.noise length/],
    [
      'empty tokens',
      { tokens: new Int32Array(0), mask: new Uint8Array(0) },
      /molmoact2 requires a non-empty tokens/
    ]
  ]
  for (const [name, patch, pattern] of cases) {
    await expectRejection(
      t,
      name,
      () => model.run({ ...good, ...patch }),
      ERR_CODES.INVALID_INPUT,
      pattern
    )
  }
}

test(
  'molmoact2 integration: VlaModel.run() matches PyTorch out.actions_unnormalised, refusals leave the model usable',
  { timeout: 1800000, skip: _isMobile },
  async (t) => {
    if (_assetsState.state === 'SKIP') {
      t.comment('skipping: ' + SKIP_REASON)
      return
    }
    if (_assetsState.state === 'FAIL') {
      t.fail(_assetsState.reason)
      return
    }
    const inputs = loadInputs()
    t.is(inputs.patchImages.length, DUMP_CAMERAS, 'dump patch image count')
    t.is(inputs.rawImages.length, DUMP_CAMERAS, 'fixture frame count')
    for (const img of [...inputs.patchImages, ...inputs.rawImages]) {
      t.is(img.length, IMAGE_PATCH_ELEMS, 'patch buffer length')
    }
    t.is(inputs.noise.length, NOISE_ELEMS, 'noise length')
    t.alike(inputs.expectedShape, [1, ACTION_HORIZON, ACTION_DIM], 'reference is 15 x 8')

    let cpuDone = false
    for (const backend of ['auto', ...PARITY_EXTRA_BACKENDS, 'cpu']) {
      if (cpuDone) break
      const model = newModel()
      try {
        await model.load({ backend })
        const backendName = (model.backendName || '').toLowerCase()
        const isCpu = backendName === 'cpu'
        cpuDone = isCpu
        const tag = `molmoact2/${isCpu ? 'cpu' : backend === 'auto' ? 'gpu' : backend}`
        const expected = backend === 'auto' ? PARITY_AUTO_BACKEND : backend
        if (expected) {
          t.ok(
            backendName.includes(expected),
            `[${tag}] backend ${model.backendName} is ${expected}`
          )
        }
        checkHparams(t, tag, model.hparams)

        await runParity(t, model, inputs, tag, 'dump-patches', inputs.patchImages)
        await runParity(t, model, inputs, tag, 'raw-images', inputs.rawImages)

        await checkValidatorRejections(t, model, inputs)

        // One image fewer than the prompt's <im_patch> blocks passes the JS
        // validator (it cannot count image blocks in token ids) and is refused
        // natively before any compute.
        await expectRejection(
          t,
          'image count != prompt image blocks',
          async () => {
            const response = await model.run(baseInput(inputs, inputs.patchImages.slice(0, 1)))
            await response.await()
          },
          ERR_CODES.INFERENCE_FAILED,
          /im_patch/
        )

        // A norm tag switch to an unknown tag or by cat_id is a config error
        // and leaves the current tag active.
        await expectRejection(
          t,
          'setEmbodiment unknown tag',
          () => model.setEmbodiment('no_such_robot'),
          ERR_CODES.INVALID_CONFIG,
          /molmoact2ResolveNormTag:/
        )
        await expectRejection(
          t,
          'setEmbodiment by cat_id',
          () => model.setEmbodiment(0),
          ERR_CODES.INVALID_CONFIG,
          /molmoact2ResolveNormTag:/
        )
        t.is(model.hparams.selectedEmbodimentTag, DEFAULT_NORM_TAG, `[${tag}] tag unchanged`)

        const response = await model.run(baseInput(inputs, inputs.patchImages))
        const { actions } = await response.await()
        t.is(actions.length, ACTION_ELEMS, `[${tag}] a valid run still succeeds after refusals`)
        t.ok(
          cosineSim(actions, inputs.expected) > ACTION_COS_BAR,
          `[${tag}] and still matches the reference`
        )
      } finally {
        await model.unload().catch(() => {})
      }
    }
  }
)

test(
  'molmoact2 integration: a bad embodiment at load is INVALID_CONFIG before the weights are read',
  { timeout: 600000, skip: _isMobile },
  async (t) => {
    if (_assetsState.state === 'SKIP') {
      t.comment('skipping: ' + SKIP_REASON)
      return
    }
    if (_assetsState.state === 'FAIL') {
      t.fail(_assetsState.reason)
      return
    }
    // The tag is resolved before the multi-GB weight read (molmoact2.cpp
    // loadModel), so both cases are cheap.
    const cases = [
      ['unknown tag', 'no_such_robot', /molmoact2ResolveNormTag:/],
      ['cat_id', 0, /molmoact2ResolveNormTag:/]
    ]
    for (const [name, embodiment, pattern] of cases) {
      const model = newModel({ embodiment })
      try {
        await expectRejection(
          t,
          `load with ${name}`,
          () => model.load({ backend: 'cpu' }),
          ERR_CODES.INVALID_CONFIG,
          pattern
        )
      } finally {
        await model.unload().catch(() => {})
      }
    }
  }
)

// ── MolmoAct2-Think: the adaptive depth cache through the public API ────────
//
// The C++ suites drive the depth request natively; this checks the JS half
// end to end: run() hands depthImage and depthCache to native under the keys
// AddonJs.hpp reads, and lastDepthBins() / lastDepthCache() return what native
// decoded. Gated on its own env vars, the same three-state way as above:
//   MOLMOACT2_THINK_TEST_GGUF        - molmoact2-think-libero-f16.gguf
//   MOLMOACT2_THINK_TEST_FIXTURE     - think dump/fixture.safetensors
//   MOLMOACT2_THINK_TEST_ACTIVATIONS - think dump/activations.safetensors

const THINK_ENV_KEYS = [
  'MOLMOACT2_THINK_TEST_GGUF',
  'MOLMOACT2_THINK_TEST_FIXTURE',
  'MOLMOACT2_THINK_TEST_ACTIVATIONS'
]

const _thinkAssetsState = (() => {
  const values = THINK_ENV_KEYS.map((k) => process.env[k])
  if (values.every((v) => !v)) return { state: 'SKIP' }
  const missing = THINK_ENV_KEYS.filter((k, i) => !values[i] || !fs.existsSync(values[i]))
  if (missing.length > 0) {
    return {
      state: 'FAIL',
      reason:
        'Some MOLMOACT2_THINK_TEST_* env vars point at missing files: ' +
        missing.map((k) => `${k}=${process.env[k] || '<unset>'}`).join(', ')
    }
  }
  return { state: 'HAVE_DESKTOP' }
})()

const THINK_SKIP_REASON =
  'set MOLMOACT2_THINK_TEST_GGUF / MOLMOACT2_THINK_TEST_FIXTURE / MOLMOACT2_THINK_TEST_ACTIVATIONS'

// Printed per backend after the first run; the tag follows the base suite's.
const THINK_QUALITY_PREFIX = '[VLA QUALITY molmoact2-think/'

// The depth image is camera 0 of the fixture's RGB frames, as the reference
// compares the first image of the prompt.
const DEPTH_CAMERA = 0
const RGB_CHANNELS = 3

function loadThinkInputs() {
  const fixture = process.env.MOLMOACT2_THINK_TEST_FIXTURE
  const activations = process.env.MOLMOACT2_THINK_TEST_ACTIVATIONS
  const pixels = readTensor(activations, 'proc.pixel_values')
  const [numImages, patches, patchElems] = pixels.shape
  const flat = asF32(pixels)
  const patchImages = []
  for (let c = 0; c < numImages; c++) {
    patchImages.push(flat.subarray(c * patches * patchElems, (c + 1) * patches * patchElems))
  }
  const frames = readTensor(fixture, 'fixture.images_u8')
  const [, height, width, channels] = frames.shape
  if (channels !== RGB_CHANNELS) throw new Error(`fixture.images_u8 has ${channels} channels`)
  const frameBytes = height * width * channels
  const depthImage = {
    pixels: new Uint8Array(frames.data.buffer, DEPTH_CAMERA * frameBytes, frameBytes).slice(),
    width,
    height
  }
  const tokens = i64ToI32(readTensor(activations, 'tokens.input_ids'))
  const bins = readTensor(activations, 'depth.bins')
  const refBins = Int32Array.from(new BigInt64Array(bins.data.buffer), (v) => Number(v))
  return {
    patchImages,
    depthImage,
    tokens,
    mask: new Uint8Array(tokens.length).fill(1),
    noise: asF32(readTensor(fixture, 'fixture.noise_raw')),
    expected: asF32(readTensor(activations, 'out.actions_unnormalised')),
    refBins
  }
}

function thinkInput(inputs, extra) {
  return {
    images: inputs.patchImages,
    imgWidth: IMAGE_SIZE,
    imgHeight: IMAGE_SIZE,
    state: new Float32Array(0),
    tokens: inputs.tokens,
    mask: inputs.mask,
    noise: inputs.noise,
    depthImage: inputs.depthImage,
    ...extra
  }
}

test(
  'molmoact2-think integration: the depth cache round-trips through run() and lastDepthCache()',
  { timeout: 1800000, skip: _isMobile },
  async (t) => {
    if (_thinkAssetsState.state === 'SKIP') {
      t.comment('skipping: ' + THINK_SKIP_REASON)
      return
    }
    if (_thinkAssetsState.state === 'FAIL') {
      t.fail(_thinkAssetsState.reason)
      return
    }
    const inputs = loadThinkInputs()
    for (const backend of ['auto', ...PARITY_EXTRA_BACKENDS]) {
      const model = new VlaModel({
        files: { model: [process.env.MOLMOACT2_THINK_TEST_GGUF] },
        config: { verbosity: 1 }
      })
      try {
        await model.load({ backend })
        const backendName = (model.backendName || '').toLowerCase()
        const isCpu = backendName === 'cpu'
        const tag = `molmoact2-think/${isCpu ? 'cpu' : backend === 'auto' ? 'gpu' : backend}`
        const expected = backend === 'auto' ? PARITY_AUTO_BACKEND : backend
        if (expected) {
          t.ok(
            backendName.includes(expected),
            `[${tag}] backend ${model.backendName} is ${expected}`
          )
        }
        const hp = model.hparams
        t.is(hp.depthReasoning, true, `[${tag}] depthReasoning`)
        t.is(hp.depthCodes, inputs.refBins.length, `[${tag}] depthCodes matches the reference grid`)

        // First run: no cache, so every cell is decoded.
        const first = await model.run(thinkInput(inputs))
        const { actions, stats } = await first.await()
        t.ok(stats.depth_ms > 0, `[${tag}] stats.depth_ms ${stats.depth_ms} > 0`)
        const bins = model.lastDepthBins()
        t.is(bins && bins.length, hp.depthCodes, `[${tag}] lastDepthBins() has depthCodes bins`)
        t.alike(Array.from(bins), Array.from(inputs.refBins), `[${tag}] bins match the reference`)
        const cos = cosineSim(actions, inputs.expected)
        console.log(
          `${THINK_QUALITY_PREFIX}${tag.split('/')[1]}] backend=${model.backendName} ` +
            `cos=${cos.toFixed(6)} depth=${stats.depth_ms.toFixed(0)}ms total=${stats.total_ms.toFixed(0)}ms`
        )
        t.ok(cos > ACTION_COS_BAR, `[${tag}] action cos ${cos} > ${ACTION_COS_BAR}`)
        const cache = model.lastDepthCache()
        t.ok(cache, `[${tag}] lastDepthCache() after a run with a depthImage`)
        t.alike(
          Array.from(cache.image.pixels),
          Array.from(inputs.depthImage.pixels),
          `[${tag}] the cache holds the run's depthImage`
        )

        // Second run on the same frame: no cell changes, so native replays the
        // cached map. One bin edited proves the cache reached native: a fresh
        // decode of that cell would give the reference value back.
        const edited = Int32Array.from(cache.depthBins)
        edited[0] = edited[0] === 0 ? 1 : 0
        const second = await model.run(
          thinkInput(inputs, { depthCache: { image: cache.image, depthBins: edited } })
        )
        await second.await()
        t.alike(
          Array.from(model.lastDepthBins()),
          Array.from(edited),
          `[${tag}] an unchanged frame replays the cached bins`
        )
      } finally {
        await model.unload().catch(() => {})
      }
    }
  }
)
