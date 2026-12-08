'use strict'

const test = require('brittle')
const binding = require('../../binding.js')
const VlaModel = require('../../index.js')
const { ERR_CODES } = VlaModel

// A run refused by the JS validator never reaches native, which clears the
// depth map at the start of every run it receives, so lastDepthBins() must not
// report the previous run's map. A placeholder handle and hand-set hparams
// stand in for a loaded MolmoAct2-Think model, and the native getter is
// replaced by one that still holds a map.
const IMAGE_SIZE = 4
const PATCH_ELEMS = 3 * IMAGE_SIZE * IMAGE_SIZE
const TOKENS = 5
const STALE_BINS = [1, 2, 3]

const HPARAMS = {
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
  model._hparams = HPARAMS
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
