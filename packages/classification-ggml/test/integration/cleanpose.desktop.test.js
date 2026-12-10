'use strict'

const test = require('brittle')
const env = require('bare-env')
const fs = require('bare-fs')
const path = require('bare-path')
const { assessFit, CleanPose } = require('../../index')
const { isMobile, TEST_TIMEOUT } = require('./utils')

const fixtures = path.join(__dirname, '..', 'fixtures')
const backends = (env.QVAC_CLEANPOSE_TEST_BACKENDS || 'CPU').split(',')
const backendIds = { CPU: 0, MTL0: 1, CUDA0: 2, Vulkan0: 3, Vulkan1: 3 }
const outputLengths = { rotation: 9, translation: 3, size: 3, keypoints: 288, nocs: 288 }
const componentTolerance = { translation: 0.002, size: 0.003, keypoints: 0.004, nocs: 0.015 }

function readFixture(name) {
  const buffer = fs.readFileSync(path.join(fixtures, 'cleanpose', name))
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let offset = 0

  function read(Type, length, get) {
    const values = new Type(length)
    for (let i = 0; i < length; i++, offset += 4) {
      values[i] = view[get](offset, true)
    }
    return values
  }

  return {
    floats: (length) => read(Float32Array, length, 'getFloat32'),
    ints: (length) => read(Int32Array, length, 'getInt32'),
    remaining: () => view.byteLength - offset
  }
}

function rotationError(actual, expected) {
  // The trace of the relative rotation is the dot product of the two matrices.
  const trace = actual.reduce((sum, value, i) => sum + value * expected[i], 0)
  const cosine = Math.max(-1, Math.min(1, (trace - 1) / 2))
  return (Math.acos(cosine) * 180) / Math.PI
}

function maxDifference(actual, expected) {
  return actual.reduce((max, value, i) => Math.max(max, Math.abs(value - expected[i])), 0)
}

function checkPose(t, actual) {
  for (const [field, length] of Object.entries(outputLengths)) {
    t.ok(actual[field] instanceof Float32Array, `${field} type`)
    t.is(actual[field].length, length, `${field} length`)
    t.ok(actual[field].every(Number.isFinite), `${field} is finite`)
  }
}

if (!isMobile) {
  const rgbd = readFixture('cleanpose-rgbd.bin')
  const input = {
    rgb: rgbd.floats(3 * 224 * 224),
    pixels: rgbd.ints(1024),
    points: rgbd.floats(1024 * 3)
  }
  const reference = readFixture('cleanpose-reference.bin')
  const cases = ['real275', 'housecat6d'].map((profile) => {
    const category = reference.ints(1)[0]
    const bankIndices = reference.ints(12)
    const expected = Object.fromEntries(
      Object.entries(outputLengths).map(([field, length]) => [field, reference.floats(length)])
    )
    return { profile, input: { ...input, category, bankIndices }, expected }
  })
  if (rgbd.remaining() !== 0 || reference.remaining() !== 0) {
    throw new Error('Unexpected CleanPose test fixture length')
  }

  for (const fixture of cases) {
    const { profile, input, expected } = fixture
    const modelPath = path.join(fixtures, `cleanpose-${profile}-f16.gguf`)
    for (const backend of backends) {
      const required = Boolean(env.QVAC_CLEANPOSE_TEST_BACKENDS) || env.CI === 'true'
      test(
        `CleanPose ${profile} F16 on ${backend} fits and matches PyTorch`,
        {
          skip: !required && !fs.existsSync(modelPath)
        },
        async function (t) {
          t.timeout(TEST_TIMEOUT)
          const options = { modelPath, backend, threads: 4 }
          const fit = await assessFit(options)
          t.is(fit.status, 'fits', 'memory fits before loading')
          t.is(fit.devices.length, backend === 'CPU' ? 1 : 2, 'expected memory pools')
          t.is(fit.devices.at(-1)?.name, 'CPU', 'host memory row')
          t.comment(JSON.stringify(fit))
          if (backend === 'CPU') {
            const reserved = await assessFit({
              ...options,
              workload: { width: 1280, height: 720 },
              marginBytes: Number.MAX_SAFE_INTEGER
            })
            t.is(reserved.status, 'does-not-fit', 'respects the free memory margin')
            t.is(reserved.devices[0]?.usedBytes, fit.devices[0]?.usedBytes, 'fixed workload')
          }
          const model = new CleanPose(options)
          try {
            await model.load()
            if (backend === 'CPU') {
              const points = input.points.slice()
              points[0] = NaN
              await t.exception(
                model.infer({ ...input, points }),
                /expected 1024 finite XYZ points/
              )
              const rgb = input.rgb.slice()
              rgb[0] = Infinity
              await t.exception(model.infer({ ...input, rgb }), /expected 224x224 normalized RGB/)
              const categoryCount = profile === 'real275' ? 6 : 10
              await t.exception(model.infer({ ...input, category: categoryCount }), /category/)
              const bankIndices = input.bankIndices.slice()
              bankIndices[1] = bankIndices[0]
              await t.exception(
                model.infer({ ...input, bankIndices }),
                /repeated feature-bank index/
              )
              bankIndices[1] = profile === 'real275' ? 80 : 100
              await t.exception(model.infer({ ...input, bankIndices }), /invalid or repeated/)
            }
            const actual = await model.infer(input)
            checkPose(t, actual)
            const degrees = rotationError(actual.rotation, expected.rotation)
            t.ok(degrees <= 1, `rotation error ${degrees} degrees`)
            for (const [field, limit] of Object.entries(componentTolerance)) {
              const error = maxDifference(actual[field], expected[field])
              t.ok(error <= limit, `${field} max error ${error}, limit ${limit}`)
            }
            const stats = model.getRuntimeStats()
            t.is(stats.backend_id, backendIds[backend], 'requested backend ran')
            t.is(stats.cpu_fallback_nodes, 0, 'no CPU fallback')
            t.ok(stats.weight_bytes > 0, 'weights loaded')
            t.ok(stats.compute_bytes > 0, 'compute buffer allocated')
            const allocatedBytes = stats.weight_bytes + stats.compute_bytes
            if (backend === 'CPU') {
              t.ok(fit.devices[0]?.usedBytes >= allocatedBytes, 'host fit covers loaded buffers')
            } else {
              t.is(fit.devices[0]?.usedBytes, allocatedBytes, 'GPU fit matches loaded buffers')
            }
            t.ok(stats.total_time_ms > 0, 'inference time recorded')
            t.comment(JSON.stringify(stats))
            const repeated = await model.infer(input)
            for (const field of Object.keys(outputLengths)) {
              t.ok(maxDifference(repeated[field], actual[field]) <= 1e-6, `${field} is repeatable`)
            }
            const randomInput = { ...input }
            delete randomInput.bankIndices
            checkPose(t, await model.infer(randomInput))
          } finally {
            await model.destroy()
          }
        }
      )
    }
  }
}
