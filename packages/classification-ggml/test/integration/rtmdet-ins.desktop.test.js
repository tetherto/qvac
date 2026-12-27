'use strict'

const test = require('brittle')
const env = require('bare-env')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const { assessFit, RtmDetIns } = require('../../index')
const { recordMetric, TEST_TIMEOUT } = require('./utils')

const checkpointPath = path.join(__dirname, '../fixtures/rtmdet-ins-m-coco-f16.gguf')
const side = 640
// The synthetic GGUF omits provenance metadata. The fixture generator reports
// the full zero-filled size for its own header and tensor layout.
const SYNTHETIC_GGUF_BYTES = 57830976
const syntheticImage = { width: 9, height: 5, channels: 3 }
// generate-rtmdet-ins-fixture.py sets the class logit and stride-8 box bias.
const syntheticClassId = 7
const syntheticScore = 1 / (1 + Math.exp(-4))
const syntheticBoxEdge = 160
const syntheticResizedHeight = Math.round((syntheticImage.height * side) / syntheticImage.width)

test('RTMDet runs the segmentation graph and returns masks through Bare', async function (t) {
  t.timeout(TEST_TIMEOUT)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-rtmdet-'))
  const modelPath = path.join(dir, 'fixture.gguf')
  const model = new RtmDetIns({ modelPath, backend: 'CPU', threads: 4 })
  try {
    const prefix = fs.readFileSync(path.join(__dirname, '../fixtures/rtmdet-ins-prefix.bin'))
    fs.writeFileSync(modelPath, prefix)
    await t.exception(model.load(), /GGUF tensor exceeds file bounds|could not read GGUF metadata/)
    await t.exception(
      assessFit({ modelPath, backend: 'CPU' }),
      /GGUF tensor exceeds file bounds|could not read GGUF metadata/
    )
    const fd = fs.openSync(modelPath, 'r+')
    try {
      fs.ftruncateSync(fd, SYNTHETIC_GGUF_BYTES)
    } finally {
      fs.closeSync(fd)
    }

    const rawRgb = syntheticImage
    const image = new Uint8Array(rawRgb.width * rawRgb.height * rawRgb.channels)
    await model.load()
    await t.exception(model.infer(image, { rawRgb, maxInstances: 0 }), /maxInstances/)
    await t.exception(model.infer(image, { rawRgb, scoreThreshold: 1 }), /scoreThreshold/)
    await t.exception(model.infer(image.subarray(1), { rawRgb }), /RGB|rgb|length|size/)
    const result = await model.infer(image, { rawRgb, scoreThreshold: 0.9, maxInstances: 1 })
    t.is(result.width, syntheticImage.width)
    t.is(result.height, syntheticImage.height)
    t.is(result.instances.length, 1)
    const [instance] = result.instances
    t.is(instance.classId, syntheticClassId)
    t.ok(Math.abs(instance.score - syntheticScore) < 1e-6)
    t.ok(instance.box instanceof Float32Array)
    t.is(instance.box[2], (syntheticBoxEdge * syntheticImage.width) / side)
    t.ok(
      Math.abs(
        instance.box[3] - (syntheticBoxEdge * syntheticImage.height) / syntheticResizedHeight
      ) < 1e-6
    )
    t.alike([...instance.mask], [255, 255, 255, 255, 255, 31])
    t.is(model.getRuntimeStats().backend_id, 0)

    const second = await model.infer(image, { rawRgb, scoreThreshold: 0.99 })
    t.alike(second.instances, [])
  } finally {
    await model.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('RTMDet rejects OpenCL when loading or estimating memory', async function (t) {
  t.timeout(TEST_TIMEOUT)
  const unsupported = /RTMDet-Ins-m does not support OpenCL.*CPU/i
  for (const backend of ['opencl', 'GPUOpenCL']) {
    const options = { modelPath: checkpointPath, backend }
    const model = new RtmDetIns(options)
    try {
      await t.exception.all(() => model.load(), unsupported, `${backend} load rejects`)
      t.is(model.getState().configLoaded, false)
      await t.exception.all(() => assessFit(options), unsupported, `${backend} assessFit rejects`)
    } finally {
      await model.destroy()
    }
  }
})

const pixels = side * side
const fullMask = [[0, pixels]]
const backendIds = { CPU: 0, MTL0: 1, CUDA0: 2, Vulkan0: 3, Vulkan1: 3 }

// PyTorch FP32 outputs for the pinned checkpoint on the generated RGB image.
const reference = [
  { classId: 6, score: 0.125579, box: [0, 0, 640, 640], ranges: fullMask },
  { classId: 5, score: 0.074715, box: [0, 0, 640, 640], ranges: fullMask },
  {
    classId: 25,
    score: 0.056301,
    box: [215.42004, 621.51288, 250.28085, 639.63782],
    ranges: [
      [397683, 397689],
      [398322, 398330],
      [398961, 398970],
      [399600, 399610],
      [400239, 400250],
      [400877, 400890],
      [401515, 401530],
      [402153, 402170],
      [402791, 402810],
      [403429, 403450],
      [404067, 404090],
      [404706, 404730],
      [405344, 405370],
      [405981, 406010],
      [406618, 406650],
      [407256, 407290],
      [407896, 407930],
      [408536, 408570],
      [409176, 409210]
    ]
  }
]

// FP32 PyTorch outputs from the pinned checkpoint on the CC0 photo in NOTICE.
// The 385x257 PNG resizes to 640x427 before bottom padding. Both masks are from
// stride-32 anchors, with one box clipped at the right image edge.
const photoWidth = 385
const photoHeight = 257
const photoReference = [
  { classId: 16, score: 0.818342, box: [134.97993, 95.14247, 210.66336, 167.85274] },
  { classId: 16, score: 0.748736, box: [203.58667, 91.54243, 385, 181.06207] }
]

function referenceImage() {
  const image = new Uint8Array(pixels * 3)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const offset = (y * side + x) * 3
      image[offset] = x % 251
      image[offset + 1] = y % 239
      image[offset + 2] = (3 * x + 5 * y) % 256
    }
  }
  return image
}

function maskIoU(mask, ranges) {
  let rangeIndex = 0
  let intersection = 0
  let union = 0
  for (let pixel = 0; pixel < pixels; pixel++) {
    if (ranges[rangeIndex]?.[1] === pixel) rangeIndex++
    const expected = rangeIndex < ranges.length && pixel >= ranges[rangeIndex][0]
    const actual = (mask[pixel >> 3] & (1 << (pixel & 7))) !== 0
    if (expected || actual) union++
    if (expected && actual) intersection++
  }
  return intersection / union
}

function packedMaskIoU(actual, expected) {
  let intersection = 0
  let union = 0
  for (let byte = 0; byte < actual.length; byte++) {
    const shared = actual[byte] & expected[byte]
    const either = actual[byte] | expected[byte]
    for (let bit = 0; bit < 8; bit++) {
      intersection += (shared >> bit) & 1
      union += (either >> bit) & 1
    }
  }
  return intersection / union
}

const backends = new Set([
  'CPU',
  ...(env.QVAC_RTMDET_TEST_BACKENDS || '').split(',').filter(Boolean)
])
for (const backend of backends) {
  test(`RTMDet COCO checkpoint on ${backend} matches PyTorch`, async function (t) {
    t.timeout(TEST_TIMEOUT)
    const options = { modelPath: checkpointPath, backend, threads: 4 }
    const model = new RtmDetIns(options)
    try {
      const workload = { width: side, height: side, maxInstances: reference.length }
      const fit = await assessFit({ ...options, workload, marginBytes: 0 })
      t.is(fit.status, 'fits', 'the model fits before loading')
      t.is(fit.devices.length, backend === 'CPU' ? 1 : 2, 'expected memory pools')
      const host = fit.devices.at(-1)
      t.is(host?.name, 'CPU', 'host is last')
      const largerImage = await assessFit({
        ...options,
        workload: { ...workload, width: 1920, height: 1080 },
        marginBytes: 0
      })
      t.ok(
        largerImage.devices.at(-1).usedBytes > host.usedBytes,
        'larger images need more host memory'
      )
      if (backend !== 'CPU')
        t.is(
          largerImage.devices[0].usedBytes,
          fit.devices[0].usedBytes,
          'the GPU graph stays fixed'
        )
      if (backend === 'CPU') {
        const moreMasks = await assessFit({
          ...options,
          workload: { ...workload, maxInstances: 100 },
          marginBytes: 0
        })
        t.ok(moreMasks.devices[0].usedBytes > host.usedBytes, 'more masks need more host memory')
        const reserved = await assessFit({
          ...options,
          workload,
          marginBytes: Number.MAX_SAFE_INTEGER
        })
        t.is(reserved.status, 'does-not-fit', 'respects the free memory margin')
        await t.exception(
          assessFit({ ...options, workload: { ...workload, width: 4097 } }),
          /RTMDet-Ins-m image dimensions/
        )
        await t.exception(
          assessFit({ ...options, workload: { ...workload, maxInstances: 101 } }),
          /workload.maxInstances/
        )
      }
      await model.load()
      const image = referenceImage()
      const inference = {
        rawRgb: { width: side, height: side, channels: 3 },
        scoreThreshold: 0.03,
        maxInstances: reference.length
      }
      const result = await model.infer(image, inference)
      t.is(result.width, side, 'original image width')
      t.is(result.height, side, 'original image height')
      t.alike(
        result.instances.map((instance) => instance.classId),
        reference.map((instance) => instance.classId),
        'class IDs and order'
      )
      for (const [i, instance] of result.instances.entries()) {
        const expected = reference[i]
        t.ok(Math.abs(instance.score - expected.score) < 0.01, `instance ${i} score`)
        t.ok(
          instance.box.every((value, j) => Math.abs(value - expected.box[j]) < 2),
          `instance ${i} box within 2 pixels`
        )
        const overlap = maskIoU(instance.mask, expected.ranges)
        t.ok(overlap >= 0.95, `instance ${i} mask IoU ${overlap.toFixed(5)}`)
      }
      const stats = model.getRuntimeStats()
      t.is(stats.backend_id, backendIds[backend], 'requested backend ran')
      t.ok(stats.weight_bytes > 0 && stats.compute_bytes > 0, 'model buffers were allocated')
      t.ok(
        fit.devices.reduce((total, row) => total + row.usedBytes, 0) >
          stats.weight_bytes + stats.compute_bytes,
        'the fit includes host staging'
      )

      const photo = fs.readFileSync(path.join(__dirname, '../fixtures/rtmdet-ins-two-dogs.png'))
      const photoMasks = fs.readFileSync(
        path.join(__dirname, '../fixtures/rtmdet-ins-two-dogs-masks.bin')
      )
      const maskBytes = Math.ceil((photoWidth * photoHeight) / 8)
      const photoResult = await model.infer(photo, { scoreThreshold: 0.5 })
      t.is(photoResult.width, photoWidth, 'original photo width')
      t.is(photoResult.height, photoHeight, 'original photo height')
      t.is(photoResult.instances.length, photoReference.length, 'confident objects in the photo')
      t.is(photoMasks.length, photoReference.length * maskBytes, 'complete PyTorch reference masks')
      // Match the dogs by their left box edge without depending on score order.
      const dogs = [...photoResult.instances].sort((a, b) => a.box[0] - b.box[0])
      for (const [i, expected] of photoReference.entries()) {
        const instance = dogs[i]
        t.is(instance?.classId, expected.classId, `photo dog ${i} class`)
        t.ok(Math.abs(instance?.score - expected.score) < 0.02, `photo dog ${i} score`)
        t.ok(
          instance?.box.every((value, j) => Math.abs(value - expected.box[j]) < 2),
          `photo dog ${i} box within 2 pixels`
        )
        const expectedMask = photoMasks.subarray(i * maskBytes, (i + 1) * maskBytes)
        const overlap = instance ? packedMaskIoU(instance.mask, expectedMask) : 0
        t.ok(overlap >= 0.95, `photo dog ${i} mask IoU ${overlap.toFixed(5)}`)
      }

      const timings = []
      for (let i = 0; i < 3; i++) {
        await model.infer(image, inference)
        timings.push(model.getRuntimeStats().total_time_ms)
      }
      t.ok(
        timings.every((ms) => Number.isFinite(ms) && ms > 0),
        'inference time recorded'
      )
      const median = timings.sort((a, b) => a - b)[1]
      t.comment(`RTMDet ${backend} median inference ${median.toFixed(2)} ms`)
      recordMetric(
        `rtmdet-ins-m:${backend}`,
        median,
        `${side}x${side} RGB, ${reference.length} masks`
      )
    } finally {
      await model.destroy()
    }
  })
}
