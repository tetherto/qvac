'use strict'

const test = require('brittle')
const { isMobile, getImagePath, ensureModelPath, createOcrGgml, safeUnload } = require('./utils')

// 5 minutes: one dense page on the GPU (about 70-90 s on an 8 GB Apple M2).
const TEST_TIMEOUT = 300 * 1000

// A dense page at the default canvasSize (2560) needs a CRAFT graph larger
// than the GPU can hold on smaller devices. On an 8 GB Apple M2 with Metal,
// lab_results.png made ggml_gallocr_alloc_graph fail. Detection now retries
// such an input with direct convs, so the GPU run must return the page's text
// instead of an error. Runs only when the load resolved a GPU: on a CPU host
// the same page at canvasSize 2560 takes minutes and peaks near 9 GB, and
// canvas-size.test.js already covers the CPU path. Desktop-only for the same
// reason as canvas-size.test.js.
test(
  'dense page at the default canvasSize returns text on the GPU',
  { timeout: TEST_TIMEOUT, skip: isMobile },
  async function (t) {
    const ocr = createOcrGgml(
      {
        pathDetector: await ensureModelPath('detector_craft'),
        pathRecognizer: await ensureModelPath('recognizer_latin'),
        langList: ['en']
      },
      { stats: true }
    )
    await ocr.load()
    try {
      const info = ocr.getBackendInfo()
      if (!info || (info.backendDevice !== 'GPU' && info.backendDevice !== 'IGPU')) {
        t.comment('no GPU backend resolved (' + JSON.stringify(info) + '); skipping')
        return
      }

      let output = []
      const response = await ocr.run({
        path: getImagePath('/test/images/lab_results.png'),
        options: { paragraph: false, rotationAngles: [] }
      })
      await response
        .onUpdate((o) => {
          output = o
        })
        .onError((error) => {
          t.fail('unexpected error: ' + JSON.stringify(error))
        })
        .await()

      t.ok(output.length > 50, 'dense page should produce many text regions')
      const texts = output.map((o) => String(o[1]).toLowerCase())
      const expected = ['medivista', 'hospital', 'clinical', 'biochemistry', 'patient']
      const matched = expected.filter((w) => texts.some((line) => line.includes(w)))
      t.comment('Detected ' + output.length + ' regions; matched ' + JSON.stringify(matched))
      t.ok(matched.length >= 3, 'should recognize the report header keywords')
    } finally {
      await safeUnload(ocr)
    }
  }
)
