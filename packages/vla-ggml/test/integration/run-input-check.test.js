'use strict'

const test = require('brittle')
const binding = require('../../binding.js')
const VlaModel = require('../../index.js')
const { ERR_CODES } = VlaModel

// The run() noise check is JS-only (validateRunInput -> requireExactNoise), so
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
  }
}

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
