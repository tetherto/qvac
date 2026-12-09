'use strict'

const test = require('brittle')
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
