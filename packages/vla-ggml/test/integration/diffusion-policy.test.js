'use strict'

// JS integration test for the UMI Diffusion Policy (cup ViT-L/14 checkpoint).
//
// Loads the GGUF through the public VlaModel surface, replays the PyTorch
// fixture and checks the returned action chunk against the reference
// `action.unnormalized`. Covers what the C++ parity tests cannot: the JS
// validator's diffusion_policy branch, binding.runJob marshalling with empty
// tokens/mask, and the load() / run() / unload() lifecycle.
//
// Skips cleanly when none of the env vars are set, fails when some are set but
// point at missing files (CI sets them, so a silent skip would hide a broken
// download):
//   DP_TEST_GGUF        - dp-vitl-f16.gguf (CI: model/vla/diffusion-policy/)
//   DP_TEST_FIXTURE     - fixture.safetensors from the same checkpoint
//   DP_TEST_ACTIVATIONS - activations.safetensors from the same checkpoint
//
// Desktop only: the mobile runner is deferred in test/mobile/test-groups.json.

const test = require('brittle')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const process = require('bare-process')
const { VlaModel, ERR_CODES } = require('../..')

const _platform = os.platform()
const _isMobile = _platform === 'ios' || _platform === 'android'

// Shapes of the cup checkpoint (cup_wild_vit_l_1img.ckpt cfg): one RGB obs
// frame at 224x224, low-dim obs of 2 frames x (3 + 6 + 6 + 1) floats, and a
// 16 x 10 action chunk (position, 6D rotation, gripper).
const IMAGE_SIZE = 224
const IMAGE_CHANNELS = 3
const NUM_FRAMES = 1
const STATE_DIM = 32
const ACTION_HORIZON = 16
const ACTION_DIM = 10
const ACTION_ELEMS = ACTION_HORIZON * ACTION_DIM
const FRAME_ELEMS = IMAGE_CHANNELS * IMAGE_SIZE * IMAGE_SIZE

// Action cos gate for the f16 GGUF on every backend; measured 0.9999+ on CPU,
// Metal, CUDA and Vulkan.
const ACTION_COS_BAR = 0.999
// Max abs error on the unnormalised action, in action units (metres for xyz).
// The cos gate cannot see +2 cm on every xyz waypoint (cos 0.99966), so this
// has to fail it. Measured: 3e-4 on CPU and Metal, 1.4e-3 on CUDA.
const ACTION_MAX_ABS_BAR = 1e-2

// Set per host by ci/run-integration.mjs: the backend `auto` must resolve to
// (so a GPU host that silently falls back to CPU fails), and the extra
// backends to run parity on, comma separated. Unset locally: no assertion.
const PARITY_AUTO_BACKEND = process.env.QVAC_VLA_PARITY_AUTO_BACKEND || ''
const PARITY_EXTRA_BACKENDS = (process.env.QVAC_VLA_PARITY_EXTRA_BACKENDS || '')
  .split(',')
  .filter(Boolean)

// Fixture tensors keep the dump's batch dim: images are (1, frames, C, H, W),
// low-dim obs are (1, horizon, dim).
const LOW_DIM_RANK = 3
const FIXTURE_OBS_PREFIX = 'fixture.obs.'

let _perfReporter = null
if (!_isMobile) {
  try {
    const mod = require(
      path.join('..', '..', '..', '..', 'scripts', 'test-utils', 'performance-reporter')
    )
    mod.configure({ fs, path, process, os })
    _perfReporter = mod.createPerformanceReporter({ addon: 'vla', addonType: 'diffusion-policy' })
  } catch (_) {
    _perfReporter = null
  }
}
const _reportPath = path.resolve('.', 'test/results/performance-report-diffusion-policy.json')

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

const ENV_KEYS = ['DP_TEST_GGUF', 'DP_TEST_FIXTURE', 'DP_TEST_ACTIVATIONS']

const _assetsState = (() => {
  const values = ENV_KEYS.map((k) => process.env[k])
  if (values.every((v) => !v)) return { state: 'SKIP' }
  const missing = ENV_KEYS.filter((k, i) => !values[i] || !fs.existsSync(values[i]))
  if (missing.length > 0) {
    return {
      state: 'FAIL',
      reason:
        'Some DP_TEST_* env vars point at missing files: ' +
        missing.map((k) => `${k}=${process.env[k] || '<unset>'}`).join(', ')
    }
  }
  return { state: 'HAVE_DESKTOP' }
})()

const SKIP_REASON = 'set DP_TEST_GGUF / DP_TEST_FIXTURE / DP_TEST_ACTIVATIONS'

// Minimal safetensors v1 reader: 8-byte LE header length, JSON header, data.
function loadSafetensors(file) {
  const buf = fs.readFileSync(file)
  const headerLen = Number(buf.readBigUInt64LE(0))
  if (headerLen <= 0 || headerLen > buf.length - 8) {
    throw new Error(`safetensors: bad header length in ${file}`)
  }
  const header = JSON.parse(buf.subarray(8, 8 + headerLen).toString('utf8'))
  const blobStart = 8 + headerLen
  return {
    keys() {
      return Object.keys(header).filter((k) => k !== '__metadata__')
    },
    shape(name) {
      const rec = header[name]
      if (!rec) throw new Error(`safetensors: missing tensor '${name}' in ${file}`)
      return rec.shape
    },
    get(name) {
      const rec = header[name]
      if (!rec) throw new Error(`safetensors: missing tensor '${name}' in ${file}`)
      if (rec.dtype !== 'F32') {
        throw new Error(`safetensors: '${name}' is ${rec.dtype}, expected F32`)
      }
      const slice = buf.subarray(blobStart + rec.data_offsets[0], blobStart + rec.data_offsets[1])
      return new Float32Array(
        slice.buffer,
        slice.byteOffset,
        slice.byteLength / Float32Array.BYTES_PER_ELEMENT
      )
    }
  }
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

// The model packs low-dim obs in sorted key order, each key (horizon, dim)
// row-major, and takes one CHW image per obs frame.
function loadInputs() {
  const fixture = loadSafetensors(process.env.DP_TEST_FIXTURE)
  const activations = loadSafetensors(process.env.DP_TEST_ACTIVATIONS)
  const obsKeys = fixture
    .keys()
    .filter((k) => k.startsWith(FIXTURE_OBS_PREFIX))
    .sort()
  const rgbKeys = obsKeys.filter((k) => fixture.shape(k).length !== LOW_DIM_RANK)
  const lowDimKeys = obsKeys.filter((k) => fixture.shape(k).length === LOW_DIM_RANK)
  if (rgbKeys.length !== 1) {
    throw new Error(`expected one camera key in the fixture, got ${rgbKeys.join(', ')}`)
  }
  const rgb = fixture.get(rgbKeys[0])
  const images = []
  for (let off = 0; off < rgb.length; off += FRAME_ELEMS) {
    images.push(rgb.subarray(off, off + FRAME_ELEMS))
  }
  const parts = lowDimKeys.map((k) => fixture.get(k))
  const state = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    state.set(p, off)
    off += p.length
  }
  return {
    images,
    state,
    noise: fixture.get('fixture.noise'),
    expected: activations.get('action.unnormalized')
  }
}

function baseInput(inputs) {
  return {
    images: inputs.images,
    imgWidth: IMAGE_SIZE,
    imgHeight: IMAGE_SIZE,
    state: inputs.state,
    tokens: new Int32Array(0),
    mask: new Uint8Array(0),
    noise: inputs.noise
  }
}

// The fixture frames go to the ViT as they are in the PyTorch dump, so the
// parity runs load with the center crop off.
const PARITY_CONFIG = { verbosity: 1, centerCrop: false }

async function runParity(t, inputs, backend) {
  const tag = `diffusion-policy/${backend}`
  const model = new VlaModel({
    files: { model: [process.env.DP_TEST_GGUF] },
    config: PARITY_CONFIG
  })
  try {
    await model.load({ backend })
    const hp = model.hparams
    t.is(hp.architecture, 'diffusion_policy', `[${tag}] architecture`)
    t.is(hp.chunkSize, ACTION_HORIZON, `[${tag}] chunk_size`)
    t.is(hp.actionDim, ACTION_DIM, `[${tag}] action_dim`)
    t.is(hp.maxActionDim, ACTION_DIM, `[${tag}] max_action_dim`)
    t.is(hp.maxStateDim, STATE_DIM, `[${tag}] max_state_dim`)
    t.is(hp.visionImageSize, IMAGE_SIZE, `[${tag}] vision_image_size`)
    t.is(hp.numCameras, NUM_FRAMES, `[${tag}] num_cameras (obs frames)`)
    t.is(hp.stateInputMode, 'continuous', `[${tag}] state_input_mode`)
    t.is(hp.imageInputMode, 'pixels', `[${tag}] image_input_mode`)
    const expected = backend === 'auto' ? PARITY_AUTO_BACKEND : backend
    if (expected) {
      t.ok(
        model.backendName.toLowerCase().includes(expected),
        `[${tag}] backend ${model.backendName} is ${expected}`
      )
    }

    const response = await model.run(baseInput(inputs))
    const { actions, stats } = await response.await()
    t.ok(actions instanceof Float32Array, `[${tag}] actions is Float32Array`)
    t.is(actions.length, ACTION_ELEMS, `[${tag}] actions length`)
    for (const key of ['vision_ms', 'ode_ms', 'total_ms']) {
      t.ok(typeof stats[key] === 'number' && stats[key] >= 0, `[${tag}] stats.${key}`)
    }

    const cos = cosineSim(actions, inputs.expected)
    const diff = maxAbsDiff(actions, inputs.expected)
    console.log(
      `[VLA QUALITY ${tag}] backend=${model.backendName} cos=${cos.toFixed(6)} ` +
        `max|d|=${diff.toFixed(5)} vision=${stats.vision_ms.toFixed(0)}ms ` +
        `ddim=${stats.ode_ms.toFixed(0)}ms total=${stats.total_ms.toFixed(0)}ms`
    )
    t.ok(cos > ACTION_COS_BAR, `[${tag}] action cos ${cos} > ${ACTION_COS_BAR}`)
    t.ok(diff < ACTION_MAX_ABS_BAR, `[${tag}] action max|d| ${diff} < ${ACTION_MAX_ABS_BAR}`)

    if (_perfReporter) {
      _perfReporter.record(
        `end-to-end inference (${tag})`,
        {
          total_time_ms: stats.total_ms,
          vision_time_ms: stats.vision_ms,
          ode_time_ms: stats.ode_ms
        },
        {
          execution_provider: model.backendName || null,
          quality: {
            model: 'umi/cup_wild_vit_l_1img',
            compared: inputs.expected.length,
            action_max_abs_diff: diff,
            action_cos_sim: cos
          }
        }
      )
    }
  } finally {
    await model.unload().catch(() => {})
  }
}

test(
  'diffusion-policy integration: VlaModel.run() matches PyTorch action.unnormalized',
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
    const inputs = loadInputs()
    t.is(inputs.images.length, NUM_FRAMES, 'fixture frame count')
    t.is(inputs.state.length, STATE_DIM, 'packed state length')
    t.is(inputs.noise.length, ACTION_ELEMS, 'noise length')
    t.is(inputs.expected.length, ACTION_ELEMS, 'expected actions length')
    // `auto` picks the GPU where there is one; `cpu` forces the baseline.
    for (const backend of ['auto', 'cpu', ...PARITY_EXTRA_BACKENDS]) {
      await runParity(t, inputs, backend)
    }
  }
)

test(
  'diffusion-policy integration: malformed inputs reject with INVALID_INPUT and leave the model usable',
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
    const inputs = loadInputs()
    const model = new VlaModel({
      files: { model: [process.env.DP_TEST_GGUF] },
      config: PARITY_CONFIG
    })
    try {
      await model.load({ backend: 'cpu' })
      const good = baseInput(inputs)
      const cases = [
        ['extra image', { images: [...good.images, good.images[0]] }],
        ['state one short', { state: good.state.subarray(0, STATE_DIM - 1) }],
        ['missing noise', { noise: undefined }],
        ['noise one short', { noise: good.noise.subarray(0, ACTION_ELEMS - 1) }],
        ['noise one long', { noise: new Float32Array(ACTION_ELEMS + 1) }]
      ]
      for (const [name, patch] of cases) {
        let err = null
        try {
          await model.run({ ...good, ...patch })
        } catch (e) {
          err = e
        }
        t.ok(err, `${name}: rejected`)
        t.is(err && err.code, ERR_CODES.INVALID_INPUT, `${name}: INVALID_INPUT`)
        // These messages come from the JS validator, so the input never reached native.
        t.ok(
          err && /diffusion_policy requires|input\.noise length/.test(err.message),
          `${name}: rejected by the JS validator (${err && err.message})`
        )
      }
      const response = await model.run(good)
      const { actions } = await response.await()
      t.is(actions.length, ACTION_ELEMS, 'a valid run still succeeds after the rejections')
      t.ok(cosineSim(actions, inputs.expected) > ACTION_COS_BAR, 'and still matches the reference')
      t.ok(
        maxAbsDiff(actions, inputs.expected) < ACTION_MAX_ABS_BAR,
        'and stays within the max abs bar'
      )
    } finally {
      await model.unload().catch(() => {})
    }
  }
)

async function runOnce(inputs, config) {
  const model = new VlaModel({
    files: { model: [process.env.DP_TEST_GGUF] },
    config: { verbosity: 1, ...config }
  })
  try {
    await model.load({ backend: 'cpu' })
    const response = await model.run(baseInput(inputs))
    const { actions } = await response.await()
    return actions
  } finally {
    await model.unload().catch(() => {})
  }
}

// The center crop is on by default and `centerCrop: false` turns it off. Its
// values are checked against torchvision by the C++ crop tests; this checks the
// switch reaches the model through the JS config.
test(
  'diffusion-policy integration: centerCrop defaults on and false turns it off',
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
    const inputs = loadInputs()
    const byDefault = await runOnce(inputs, {})
    const cropOn = await runOnce(inputs, { centerCrop: true })
    const cropOff = await runOnce(inputs, { centerCrop: false })
    t.alike(byDefault, cropOn, 'default equals centerCrop: true')
    t.unlike(cropOn, cropOff, 'centerCrop: false changes the action')
    t.ok(
      maxAbsDiff(cropOff, inputs.expected) < ACTION_MAX_ABS_BAR,
      'centerCrop: false matches the full-frame reference'
    )
  }
)

test(
  'diffusion-policy integration: a non-boolean centerCrop rejects with INVALID_CONFIG',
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
    for (const centerCrop of ['false', 0, null]) {
      const model = new VlaModel({
        files: { model: [process.env.DP_TEST_GGUF] },
        config: { centerCrop }
      })
      let err = null
      try {
        await model.load({ backend: 'cpu' })
      } catch (e) {
        err = e
      } finally {
        await model.unload().catch(() => {})
      }
      t.is(
        err && err.code,
        ERR_CODES.INVALID_CONFIG,
        `${JSON.stringify(centerCrop)}: INVALID_CONFIG`
      )
      t.ok(
        err && /centerCrop must be a boolean/.test(err.message || ''),
        `${JSON.stringify(centerCrop)}: rejected by the JS check (${err && err.message})`
      )
    }
  }
)
