'use strict'

const test = require('brittle')
const env = require('bare-env')
const fs = require('bare-fs')
const path = require('bare-path')
const { WorldGround3D, assessFit } = require('../../index')
const { TEST_TIMEOUT } = require('./utils')

// The bundle is not published as a test fixture yet: the end-to-end test
// runs when QVAC_WORLDGROUND3D_HEAD, _TEXT and _MMPROJ name its three GGUFs.
const bundle = {
  modelPath: env.QVAC_WORLDGROUND3D_HEAD,
  textModelPath: env.QVAC_WORLDGROUND3D_TEXT,
  mmprojPath: env.QVAC_WORLDGROUND3D_MMPROJ
}
const hasBundle = Boolean(bundle.modelPath && bundle.textModelPath && bundle.mmprojPath)
const backend = env.QVAC_WORLDGROUND3D_BACKEND || undefined
const image = path.join(__dirname, '../images/meal_1.jpg')
const imageSize = { width: 768, height: 1344 }
const box3dLengths = { center: 3, dimensions: 3, rotation: 9, rpy: 3, corners: 24 }

function checkDetection(t, detection, visual) {
  t.ok(detection.score >= 0 && detection.score <= 1, 'score is a probability')
  t.ok(detection.box2d instanceof Float64Array && detection.box2d.length === 4)
  t.is(typeof detection.promptIndex === 'number', visual)
  if (!('center' in detection)) return
  for (const [field, length] of Object.entries(box3dLengths)) {
    t.ok(detection[field] instanceof Float64Array && detection[field].length === length, field)
    t.ok(detection[field].every(Number.isFinite), `${field} is finite`)
  }
  t.ok(
    detection.dimensions.every((value) => value > 0),
    'dimensions are positive'
  )
}

test('WorldGround3D checks its options and queries before loading', async function (t) {
  t.exception.all(() => new WorldGround3D({ modelPath: 'head.gguf' }), /textModelPath is required/)
  t.exception.all(
    () => new WorldGround3D({ modelPath: 'head.gguf', textModelPath: 'text.gguf' }),
    /mmprojPath is required/
  )
  const model = new WorldGround3D({
    modelPath: 'head.gguf',
    textModelPath: 'text.gguf',
    mmprojPath: 'mmproj.gguf'
  })
  try {
    const content = new Uint8Array(3)
    await t.exception.all(model.infer(content, { kind: 'shape' }), /query kind/)
    await t.exception.all(model.infer(content, { kind: 'category' }), /needs text/)
    await t.exception.all(
      model.infer(content, { kind: 'visual', prompts: [{ type: 'line' }] }),
      /point or a box/
    )
    await t.exception(model.infer(content, { kind: 'category', text: 'cup' }), /not loaded/)
    await t.exception(model.load(), /GGUF weights not found at: head\.gguf/)
  } finally {
    await model.destroy()
  }
})

test(
  'WorldGround3D grounds text and visual queries end to end',
  { skip: !hasBundle },
  async function (t) {
    t.timeout(TEST_TIMEOUT)
    const model = new WorldGround3D({ ...bundle, backend })
    try {
      await model.load()
      const jpeg = fs.readFileSync(image)

      const category = await model.infer(
        jpeg,
        { kind: 'category', text: 'plate' },
        { scoreThreshold: 0.05 }
      )
      t.is(category.width, imageSize.width)
      t.is(category.height, imageSize.height)
      t.is(category.intrinsicsSource, 'predicted')
      t.ok(category.intrinsics[0] > 0 && category.intrinsics[4] > 0, 'predicted focal lengths')
      t.ok(category.detections.length <= 100)
      category.detections.forEach((detection, index) => {
        checkDetection(t, detection, false)
        t.ok(detection.score >= 0.05)
        if (index > 0) {
          t.ok(detection.score <= category.detections[index - 1].score, 'sorted by score')
        }
      })
      const stats = model.getRuntimeStats()
      t.ok(stats.prompt_tokens > 0, 'prompt tokens reported')
      t.ok(stats.total_time_ms > 0, 'time reported')
      t.is(stats.image_reused, 0)
      t.ok(stats.kept_image_bytes > 0, 'image kept for reuse')

      // A second query on the image reuses its encoding.
      const again = await model.infer(
        jpeg,
        { kind: 'category', text: 'plate' },
        { scoreThreshold: 0.05 }
      )
      t.is(model.getRuntimeStats().image_reused, 1)
      t.alike(again, category)

      // Visual prompts give one detection each, in order, whatever the score.
      const intrinsics = [900, 0, 384, 0, 900, 672, 0, 0, 1]
      const prompts = [
        { type: 'point', x: 500, y: 500 },
        { type: 'box', left: 200, top: 300, right: 600, bottom: 900 }
      ]
      const visual = await model.infer(
        jpeg,
        { kind: 'visual', prompts, units: 'pixel' },
        { intrinsics }
      )
      t.is(visual.intrinsicsSource, 'input')
      // The given K, mapped onto the model's canvas and back.
      t.ok(
        intrinsics.every(
          (value, i) => Math.abs(visual.intrinsics[i] - value) <= 1e-6 * Math.max(1, value)
        ),
        'returns the given intrinsics'
      )
      t.is(visual.detections.length, prompts.length)
      visual.detections.forEach((detection, index) => {
        checkDetection(t, detection, true)
        t.is(detection.promptIndex, index)
      })

      const rgb = new Uint8Array(32 * 24 * 3).fill(128)
      const raw = await model.infer(
        rgb,
        { kind: 'referring', text: 'the grey wall' },
        { rawRgb: { width: 32, height: 24, channels: 3 }, topK: 1, scoreThreshold: 0 }
      )
      t.is(raw.width, 32)
      t.is(raw.height, 24)
      t.is(raw.detections.length, 1)

      await t.exception(model.infer(jpeg, { kind: 'category', text: 'cup' }, { topK: 0 }), /topK/)
      await t.exception(
        model.infer(jpeg, { kind: 'category', text: 'cup' }, { scoreThreshold: 1.5 }),
        /scoreThreshold/
      )
      // The nearest values outside [0, 1] are rejected, not rounded onto it.
      for (const scoreThreshold of [1 + Number.EPSILON, -Number.MIN_VALUE]) {
        await t.exception(
          model.infer(jpeg, { kind: 'category', text: 'cup' }, { scoreThreshold }),
          /scoreThreshold must be between 0 and 1/
        )
      }
      const strict = await model.infer(
        jpeg,
        { kind: 'category', text: 'cup' },
        { scoreThreshold: 1 }
      )
      t.ok(strict.detections.every((detection) => detection.score >= 1))
      await t.exception(
        model.infer(jpeg, { kind: 'category', text: 'cup' }, { intrinsics: [1, 2, 3] }),
        /9 values/
      )
      // A cancel stops the running job only.
      await model.cancel()
      const other = path.join(__dirname, '../images/meal_2.jpg')
      const cancelled = t.exception(
        model.infer(fs.readFileSync(other), { kind: 'category', text: 'cup' }),
        /Job cancelled/
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      await model.cancel()
      await cancelled
      const afterCancel = await model.infer(
        jpeg,
        { kind: 'category', text: 'plate' },
        { scoreThreshold: 0.05 }
      )
      t.alike(afterCancel, category)

      const tooMany = Array.from({ length: 101 }, () => ({ type: 'point', x: 1, y: 1 }))
      await t.exception(model.infer(jpeg, { kind: 'visual', prompts: tooMany }), /prompt/)
    } finally {
      await model.destroy()
    }
  }
)

// Published packages exclude GGUF fixtures. Use a supplied head there.
const tinyHead = path.join(__dirname, '../fixtures/worldground3d-head-tiny.gguf')
const head = fs.existsSync(tinyHead) ? tinyHead : bundle.modelPath
test(
  'WorldGround3D load and fit reject a head passed as the text model',
  { skip: !head },
  async function (t) {
    const paths = { modelPath: head, textModelPath: head, mmprojPath: head }
    const model = new WorldGround3D(paths)
    try {
      await t.exception(model.load(), /text GGUF: expected architecture qwen35/)
      await t.exception(assessFit(paths), /text GGUF: expected architecture qwen35/)
    } finally {
      await model.destroy()
    }
  }
)

test('assessFit checks the WorldGround3D companion paths', async function (t) {
  const modelPath = path.resolve('head.gguf')
  await t.exception.all(
    assessFit({ modelPath, textModelPath: 'text.gguf' }),
    /textModelPath must be an absolute path/
  )
  await t.exception.all(
    assessFit({ modelPath, mmprojPath: 'mmproj.gguf' }),
    /mmprojPath must be an absolute path/
  )
  await t.exception.all(
    assessFit({ modelPath, textModelPath: path.resolve('text\0.gguf') }),
    /must not contain a NUL/
  )
})

test('assessFit measures a WorldGround3D bundle', { skip: !hasBundle }, async function (t) {
  t.timeout(TEST_TIMEOUT)
  const request = backend ? { ...bundle, backend } : { ...bundle }
  await t.exception(
    assessFit({ modelPath: bundle.modelPath, backend }),
    /needs textModelPath and mmprojPath/
  )

  const fit = await assessFit(request)
  t.comment(JSON.stringify(fit))
  t.is(fit.status, 'fits', 'the bundle fits on this host')
  t.alike(fit.stats, {})
  const host = fit.devices[fit.devices.length - 1]
  t.is(host.name, 'CPU', 'the host CPU row is last')
  t.is(fit.devices.length, fit.devices[0].name === 'CPU' ? 1 : 2)
  for (const row of fit.devices) {
    t.ok(Number.isSafeInteger(row.usedBytes) && row.usedBytes > 0, `${row.name} is used`)
  }

  // Only the image copied from JS and its decoding depend on the source
  // size. The copy is counted as the costliest file, an uncompressed 16-bit
  // RGBA PNG at 9 bytes a pixel. At this size what follows the decode is
  // larger than decoding, and adds the decoded RGB, 3 bytes a pixel.
  const larger = await assessFit({ ...request, workload: { width: 1920, height: 1080 } })
  const pixels = 1920 * 1080 - 1280 * 720
  t.is(
    larger.devices[larger.devices.length - 1].usedBytes - host.usedBytes,
    (9 + 3) * pixels,
    'a larger source image adds its copy and its decoded RGB'
  )
  // A large image is bounded by its decode: that PNG, interlaced, peaks at
  // 43 bytes a pixel and 3 a row in stb_image.
  const hostBytes = async (side) => {
    const result = await assessFit({ ...request, workload: { width: side, height: side } })
    return result.devices[result.devices.length - 1].usedBytes
  }
  t.is(
    (await hostBytes(8192)) - (await hostBytes(6144)),
    (9 + 43) * (8192 * 8192 - 6144 * 6144) + 3 * (8192 - 6144),
    'a large source image adds its decode peak'
  )
  if (fit.devices.length === 2) {
    t.is(larger.devices[0].usedBytes, fit.devices[0].usedBytes, 'the device does not depend on it')
  }

  const reserved = await assessFit({ ...request, marginBytes: Number.MAX_SAFE_INTEGER })
  t.is(reserved.status, 'does-not-fit', 'a margin above the free memory does not fit')
})
