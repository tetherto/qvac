'use strict'

// Native boundary checks for the public numeric inputs that reach a C++ cast:
// ACE-Step run options and assessFit request fields. A double outside the
// target type is an undefined conversion, so the bridge must refuse it before
// any model work. Neither path loads a model.

const test = require('brittle')
const os = require('bare-os')
const { AudioGenInterface } = require('../../audiogen.js')
const binding = require('../../binding.js')
const { assessFit } = require('../../index.js')

const isMobile = os.platform() === 'android' || os.platform() === 'ios'

// Beyond float32's range, but a finite double that passes the JS checks.
const FLOAT32_OVERFLOW = 1e39
const INT32_OVERFLOW = 2147483648

const MISSING_MODELS = '/models/not-loaded'

// The raw native config has no defaults, so this passes the required keys
// with the values the JS wrapper sends when the caller leaves them out.
function createAcestepAddon() {
  return new AudioGenInterface(
    binding,
    {
      engineType: 'acestep',
      modelDir: MISSING_MODELS,
      inferenceSteps: 0,
      shift: 0,
      threads: 0,
      useGPU: false,
      nGpuLayers: 99
    },
    () => {}
  )
}

test('AudioGen native ACE-Step bridge rejects out-of-range run options', async (t) => {
  const addon = createAcestepAddon()
  t.teardown(() => addon.destroyInstance())

  const reject = (options, pattern) =>
    t.exception(() => addon.runJob({ type: 'text', input: 'test', ...options }), pattern)

  await reject({ lmTopK: INT32_OVERFLOW }, /lmTopK must be an int32 integer/)
  await reject({ lmTopK: -INT32_OVERFLOW - 1 }, /lmTopK must be an int32 integer/)
  await reject({ lmTopK: 1.5 }, /lmTopK must be a safe integer/)
  await reject({ lmTopK: Number.MAX_VALUE }, /lmTopK must be a safe integer/)

  // Finite float32 values the engine would cast to int before its 600 s cap.
  const duration = /duration must be 0 \(the LM decides\) or between 0 and 600 seconds/
  await reject({ duration: 1e6 }, duration)
  await reject({ duration: 3e9 }, duration)
  await reject({ duration: 600.5 }, duration)
  await reject({ duration: -1 }, duration)
  await reject({ duration: FLOAT32_OVERFLOW }, duration)

  for (const key of [
    'lmTemperature',
    'lmTopP',
    'lmCfgScale',
    'guidanceScale',
    'audioCoverStrength',
    'coverNoiseStrength'
  ]) {
    const pattern = new RegExp(`${key} must be a finite float32 number`)
    await reject({ [key]: FLOAT32_OVERFLOW }, pattern)
    await reject({ [key]: -Number.MAX_VALUE }, pattern)
  }
})

test('assessFit rejects out-of-range ACE-Step request fields', async (t) => {
  const fit = (request) => assessFit({ modelsDir: MISSING_MODELS, ...request })

  await t.exception(fit({ threads: INT32_OVERFLOW }), /assessFit: threads must be an int32 integer/)
  await t.exception(fit({ threads: 1.5 }), /assessFit: threads must be a safe integer/)
  await t.exception(
    fit({ gpuLayers: Number.MAX_VALUE }),
    /assessFit: gpuLayers must be a safe integer/
  )
  await t.exception(
    fit({ marginBytes: Number.MAX_VALUE }),
    /assessFit: marginBytes must be a safe integer/
  )
  await t.exception(
    fit({ durationSeconds: FLOAT32_OVERFLOW }),
    /assessFit: durationSeconds must be a finite float32 number/
  )
  await t.exception(
    fit({ guidanceScale: FLOAT32_OVERFLOW }),
    /assessFit: guidanceScale must be a finite float32 number/
  )
})

test('assessFit rejects out-of-range MiniMax request fields', { skip: isMobile }, async (t) => {
  const fit = (request) => assessFit({ engine: 'minimax', modelsDir: MISSING_MODELS, ...request })

  await t.exception(fit({ threads: INT32_OVERFLOW }), /assessFit: threads must be an int32 integer/)
  await t.exception(
    fit({ marginBytes: Number.MAX_VALUE }),
    /assessFit: marginBytes must be a safe integer/
  )
})
