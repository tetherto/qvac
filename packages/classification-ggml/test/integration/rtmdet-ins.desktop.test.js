'use strict'

const test = require('brittle')
const env = require('bare-env')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const { assessFit, RtmDetIns } = require('../../index')
const { recordMetric, TEST_TIMEOUT } = require('./utils')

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
      fs.ftruncateSync(fd, 57830976)
    } finally {
      fs.closeSync(fd)
    }

    const image = new Uint8Array(9 * 5 * 3)
    const rawRgb = { width: 9, height: 5, channels: 3 }
    await model.load()
    await t.exception(model.infer(image, { rawRgb, maxInstances: 0 }), /maxInstances/)
    await t.exception(model.infer(image, { rawRgb, scoreThreshold: 1 }), /scoreThreshold/)
    await t.exception(model.infer(image.subarray(1), { rawRgb }), /RGB|rgb|length|size/)
    const result = await model.infer(image, { rawRgb, scoreThreshold: 0.9, maxInstances: 1 })
    t.is(result.width, 9)
    t.is(result.height, 5)
    t.is(result.instances.length, 1)
    const [instance] = result.instances
    t.is(instance.classId, 7)
    t.ok(Math.abs(instance.score - 0.9820138) < 1e-6)
    t.ok(instance.box instanceof Float32Array)
    t.is(instance.box[2], 2.25)
    t.ok(Math.abs(instance.box[3] - (160 * 5) / 356) < 1e-6)
    t.alike([...instance.mask], [255, 255, 255, 255, 255, 31])
    t.is(model.getRuntimeStats().backend_id, 0)

    const second = await model.infer(image, { rawRgb, scoreThreshold: 0.99 })
    t.alike(second.instances, [])
  } finally {
    await model.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const side = 640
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

const backends = new Set([
  'CPU',
  ...(env.QVAC_RTMDET_TEST_BACKENDS || '').split(',').filter(Boolean)
])
for (const backend of backends) {
  test(`RTMDet COCO checkpoint on ${backend} matches PyTorch`, async function (t) {
    t.timeout(TEST_TIMEOUT)
    const modelPath = path.join(__dirname, '../fixtures/rtmdet-ins-m-coco-f16.gguf')
    const options = { modelPath, backend, threads: 4 }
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
          /RTMDet image dimensions/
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
