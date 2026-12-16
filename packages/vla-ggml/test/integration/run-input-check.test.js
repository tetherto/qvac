'use strict'

const test = require('brittle')
const binding = require('../../binding.js')
const VlaModel = require('../../index.js')
const { ERR_CODES } = VlaModel

// The run() noise check is JS-only (validateRunInput and requireNoise), so
// these cases never reach the native side: a placeholder handle and hand-set
// hparams stand in for a loaded model.
const IMAGE_SIZE = 4
const CHUNK_SIZE = 3
const MAX_ACTION_DIM = 2
const EXPECTED_NOISE = CHUNK_SIZE * MAX_ACTION_DIM
const STATE_DIM = 2
const TOKENS = 5

const HPARAMS = {
  pi05: {
    stateInputMode: 'discrete',
    imageInputMode: 'pixels',
    visionImageSize: IMAGE_SIZE,
    numCameras: 1,
    tokenizerMaxLength: TOKENS,
    chunkSize: CHUNK_SIZE,
    maxActionDim: MAX_ACTION_DIM
  },
  groot: {
    stateInputMode: 'continuous',
    imageInputMode: 'patches',
    imagePatchElems: 3 * IMAGE_SIZE * IMAGE_SIZE,
    visionImageSize: IMAGE_SIZE,
    numCameras: 1,
    maxStateDim: STATE_DIM,
    chunkSize: CHUNK_SIZE,
    maxActionDim: MAX_ACTION_DIM
  },
  smolvla: {
    stateInputMode: 'continuous',
    imageInputMode: 'pixels',
    visionImageSize: IMAGE_SIZE,
    numCameras: 1,
    maxStateDim: STATE_DIM,
    chunkSize: CHUNK_SIZE,
    maxActionDim: MAX_ACTION_DIM
  }
}

// SmolVLA samples its own noise, so missing or empty noise is legal for it.
const OPTIONAL_NOISE_ARCHS = new Set(['smolvla'])
const MISSING_NOISE_CASES = new Set(['missing', 'empty'])

function fakeLoadedModel(hparams) {
  const model = new VlaModel({ files: { model: ['/placeholder.gguf'] } })
  model._handle = {}
  model._hparams = hparams
  return model
}

function inputWith(noise) {
  return {
    images: [new Float32Array(3 * IMAGE_SIZE * IMAGE_SIZE)],
    imgWidth: IMAGE_SIZE,
    imgHeight: IMAGE_SIZE,
    state: new Float32Array(STATE_DIM),
    tokens: new Int32Array(TOKENS),
    mask: new Uint8Array(TOKENS),
    noise
  }
}

const BAD_NOISE = {
  missing: undefined,
  empty: new Float32Array(0),
  short: new Float32Array(EXPECTED_NOISE - 1),
  long: new Float32Array(EXPECTED_NOISE + 1),
  'not a Float32Array': new Array(EXPECTED_NOISE).fill(0)
}

for (const [arch, hparams] of Object.entries(HPARAMS)) {
  for (const [what, noise] of Object.entries(BAD_NOISE)) {
    if (OPTIONAL_NOISE_ARCHS.has(arch) && MISSING_NOISE_CASES.has(what)) {
      continue
    }
    test(`${arch}: run rejects ${what} noise with INVALID_INPUT`, async (t) => {
      const model = fakeLoadedModel(hparams)
      try {
        await model.run(inputWith(noise))
        t.fail('run resolved')
      } catch (err) {
        t.is(err.code, ERR_CODES.INVALID_INPUT, err.message)
        t.ok(/noise/.test(err.message), err.message)
      }
    })
  }
}

// A run refused by the JS validator never reaches native, which clears the
// depth map at the start of every run it receives, so lastDepthBins() must not
// report the previous run's map. Hand-set hparams stand in for a loaded
// MolmoAct2-Think model, and the native getter is replaced by one that still
// holds a map.
const PATCH_ELEMS = 3 * IMAGE_SIZE * IMAGE_SIZE
const STALE_BINS = [1, 2, 3]

const THINK_HPARAMS = {
  architecture: 'molmoact2',
  stateInputMode: 'discrete',
  imageInputMode: 'patches',
  imagePatchElems: PATCH_ELEMS,
  visionImageSize: IMAGE_SIZE,
  numCameras: 1,
  chunkSize: 1,
  maxActionDim: 1,
  depthReasoning: true
}

test('molmoact2: a run refused before native leaves lastDepthBins() empty', async (t) => {
  const original = binding.getVlaDepthBins
  binding.getVlaDepthBins = () => Int32Array.from(STALE_BINS)
  t.teardown(() => {
    binding.getVlaDepthBins = original
  })

  const model = new VlaModel({ files: { model: ['/placeholder.gguf'] } })
  model._handle = {}
  model._hparams = THINK_HPARAMS
  t.alike(Array.from(model.lastDepthBins()), STALE_BINS, 'native map before any refusal')

  try {
    await model.run({
      images: [new Float32Array(PATCH_ELEMS - 1)],
      imgWidth: IMAGE_SIZE,
      imgHeight: IMAGE_SIZE,
      state: new Float32Array(0),
      tokens: new Int32Array(TOKENS),
      mask: new Uint8Array(TOKENS),
      noise: new Float32Array(1)
    })
    t.fail('run resolved')
  } catch (err) {
    t.is(err.code, ERR_CODES.INVALID_INPUT, err.message)
  }
  const bins = model.lastDepthBins()
  t.ok(bins instanceof Int32Array, 'still an Int32Array')
  t.is(bins.length, 0, 'empty after the refused run')
})

// Adaptive depth inputs are checked in JS, before anything reaches native.
const DEPTH_CODES = 4
const FRAME_SIDE = 2
// Bytes per pixel of an RGB frame.
const RGB_CHANNELS = 3
const FRAME_BYTES = FRAME_SIDE * FRAME_SIDE * RGB_CHANNELS
const frame = () => ({
  pixels: new Uint8Array(FRAME_BYTES),
  width: FRAME_SIDE,
  height: FRAME_SIDE
})
const cache = () => ({ image: frame(), depthBins: new Int32Array(DEPTH_CODES) })

function thinkInput(extra) {
  return {
    images: [new Float32Array(PATCH_ELEMS)],
    imgWidth: IMAGE_SIZE,
    imgHeight: IMAGE_SIZE,
    state: new Float32Array(0),
    tokens: new Int32Array(TOKENS),
    mask: new Uint8Array(TOKENS),
    noise: new Float32Array(1),
    ...extra
  }
}

const BAD_DEPTH_INPUT = {
  'adaptiveDepth that is not a boolean': { adaptiveDepth: 1 },
  'a depthImage of the wrong length': {
    depthImage: { ...frame(), pixels: new Uint8Array(FRAME_BYTES - 1) }
  },
  'a depthImage with a zero width': { depthImage: { ...frame(), width: 0 } },
  'a depthImage of floats': {
    depthImage: { ...frame(), pixels: new Float32Array(FRAME_BYTES) }
  },
  'a depthCache without a depthImage': { depthCache: cache() },
  'a depthCache with too few codes': {
    depthImage: frame(),
    depthCache: { ...cache(), depthBins: new Int32Array(DEPTH_CODES - 1) }
  },
  'a depthCache with codes that are not an Int32Array': {
    depthImage: frame(),
    depthCache: { ...cache(), depthBins: new Array(DEPTH_CODES).fill(0) }
  },
  'a depthCache without its image': {
    depthImage: frame(),
    depthCache: { depthBins: new Int32Array(DEPTH_CODES) }
  }
}

for (const [what, extra] of Object.entries(BAD_DEPTH_INPUT)) {
  test(`molmoact2-think: run rejects ${what} with INVALID_INPUT`, async (t) => {
    const model = fakeLoadedModel({ ...THINK_HPARAMS, depthCodes: DEPTH_CODES })
    try {
      await model.run(thinkInput(extra))
      t.fail('run resolved')
    } catch (err) {
      t.is(err.code, ERR_CODES.INVALID_INPUT, err.message)
      t.ok(/depth|Depth/.test(err.message), err.message)
    }
  })
}

test('molmoact2: depth inputs on a model without depth reasoning are INVALID_INPUT', async (t) => {
  const { depthReasoning, ...base } = THINK_HPARAMS
  t.ok(depthReasoning)
  for (const extra of [{ adaptiveDepth: false }, { depthImage: frame() }]) {
    const model = fakeLoadedModel(base)
    try {
      await model.run(thinkInput(extra))
      t.fail('run resolved')
    } catch (err) {
      t.is(err.code, ERR_CODES.INVALID_INPUT, err.message)
      t.ok(/depth reasoning/.test(err.message), err.message)
    }
  }
})

// The stubbed runJob never sends the events that end a job; this stands in
// for the response settling.
function finishRun(model) {
  model._hasActiveResponse = false
}

// The native job gets the frame, the cache and the mode; lastDepthCache()
// then pairs a copy of the frame with the map native decoded.
test('molmoact2-think: run passes the depth request and lastDepthCache() returns its frame', async (t) => {
  const BINS = [3, 2, 1, 0]
  const originalRun = binding.runJob
  const originalBins = binding.getVlaDepthBins
  let job = null
  binding.runJob = (handle, j) => {
    job = j
    return true
  }
  binding.getVlaDepthBins = () => Int32Array.from(BINS)
  t.teardown(() => {
    binding.runJob = originalRun
    binding.getVlaDepthBins = originalBins
  })

  const model = fakeLoadedModel({ ...THINK_HPARAMS, depthCodes: DEPTH_CODES })
  const current = frame()
  current.pixels.fill(7)
  const previous = cache()
  await model.run(thinkInput({ depthImage: current, depthCache: previous }))
  t.is(job.input.adaptiveDepth, undefined, 'adaptive is left to the native default')
  t.alike(Array.from(job.input.depthFrame.pixels), Array.from(current.pixels))
  t.alike(Array.from(job.input.depthCacheFrame.pixels), Array.from(previous.image.pixels))
  t.is(job.input.depthCacheBins, previous.depthBins)

  // Native still holds the previous map until the run ends.
  t.is(model.lastDepthCache(), null, 'no cache while the run is in flight')
  finishRun(model)

  current.pixels.fill(0)
  const next = model.lastDepthCache()
  t.alike(Array.from(next.depthBins), BINS)
  t.is(next.image.width, FRAME_SIDE)
  t.ok(
    next.image.pixels.every((p) => p === 7),
    'the cache keeps the frame as it was passed'
  )
  next.image.pixels.fill(0)
  t.ok(
    model.lastDepthCache().image.pixels.every((p) => p === 7),
    'changing a returned cache does not change the next one'
  )

  finishRun(model)
  await model.run(thinkInput({ adaptiveDepth: false }))
  t.is(job.input.adaptiveDepth, false)
  t.is(model.lastDepthCache(), null, 'no depthImage, no cache')
})

// adaptiveDepth: false never reads the cache, so a stale or partial one left in
// the input is neither checked nor sent to native.
test('molmoact2-think: adaptiveDepth false ignores the depthCache', async (t) => {
  const originalRun = binding.runJob
  let job = null
  binding.runJob = (handle, j) => {
    job = j
    return true
  }
  t.teardown(() => {
    binding.runJob = originalRun
  })

  const model = fakeLoadedModel({ ...THINK_HPARAMS, depthCodes: DEPTH_CODES })
  const partial = { ...cache(), depthBins: new Int32Array(DEPTH_CODES - 1) }
  await model.run(thinkInput({ adaptiveDepth: false, depthCache: partial }))
  t.is(job.input.adaptiveDepth, false)
  t.is(job.input.depthCacheFrame, undefined)
  t.is(job.input.depthCacheBins, undefined)
  finishRun(model)
})

// Records the jobs runJob gets; getVlaDepthBins returns `stub.bins`.
function stubDepthBinding(t, bins) {
  const originalRun = binding.runJob
  const originalBins = binding.getVlaDepthBins
  const stub = { jobs: [], bins }
  binding.runJob = (handle, j) => {
    stub.jobs.push(j)
    return true
  }
  binding.getVlaDepthBins = () => Int32Array.from(stub.bins)
  t.teardown(() => {
    binding.runJob = originalRun
    binding.getVlaDepthBins = originalBins
  })
  return stub
}

// The binding reads frames as Uint8Array only, and a Uint8ClampedArray fails
// that check, so both frames must reach native as Uint8Array copies.
test('molmoact2-think: Uint8ClampedArray frames reach native as Uint8Array', async (t) => {
  const PIXEL = 5
  const { jobs } = stubDepthBinding(t, new Array(DEPTH_CODES).fill(0))
  const model = fakeLoadedModel({ ...THINK_HPARAMS, depthCodes: DEPTH_CODES })
  const clamped = () => ({ ...frame(), pixels: new Uint8ClampedArray(FRAME_BYTES).fill(PIXEL) })
  const previous = { image: clamped(), depthBins: new Int32Array(DEPTH_CODES) }
  await model.run(thinkInput({ depthImage: clamped(), depthCache: previous }))
  const { depthFrame, depthCacheFrame } = jobs[0].input
  for (const [name, f] of [
    ['depthFrame', depthFrame],
    ['depthCacheFrame', depthCacheFrame]
  ]) {
    t.is(f.pixels.constructor, Uint8Array, name)
    t.ok(
      f.pixels.every((p) => p === PIXEL),
      `${name} keeps the pixels`
    )
    t.is(f.width, FRAME_SIDE)
    t.is(f.height, FRAME_SIDE)
  }
})

// A map that is not a full depthCodes grid would be refused by the next run.
test('molmoact2-think: lastDepthCache() is null when the map is not depthCodes long', async (t) => {
  const stub = stubDepthBinding(t, [])
  for (const length of [DEPTH_CODES - 1, DEPTH_CODES + 1]) {
    stub.bins = new Array(length).fill(0)
    const model = fakeLoadedModel({ ...THINK_HPARAMS, depthCodes: DEPTH_CODES })
    await model.run(thinkInput({ adaptiveDepth: false, depthImage: frame() }))
    finishRun(model)
    t.is(model.lastDepthCache(), null, `${length} codes`)
  }
})
