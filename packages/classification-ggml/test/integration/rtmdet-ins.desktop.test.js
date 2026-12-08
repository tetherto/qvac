'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const { RtmDetIns } = require('../../index')
const { TEST_TIMEOUT } = require('./utils')

test('RTMDet runs the segmentation graph and returns masks through Bare', async function (t) {
  t.timeout(TEST_TIMEOUT)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-rtmdet-'))
  const modelPath = path.join(dir, 'fixture.gguf')
  const model = new RtmDetIns({ modelPath, backend: 'CPU', threads: 4 })
  try {
    const prefix = fs.readFileSync(path.join(__dirname, '../fixtures/rtmdet-ins-prefix.bin'))
    fs.writeFileSync(modelPath, prefix)
    await t.exception(model.load(), /GGUF tensor exceeds file bounds|could not read GGUF metadata/)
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
