'use strict'
// Multi-image prompt test, split from image-elephant.test.js. Desktop-only:
// skipped everywhere for now, kept out of the mobile groups.

const test = require('brittle')
const fs = require('bare-fs')
// prestage-uses: multimodal-large — LARGE_MULTIMODAL_CONFIG, passed explicitly below
const {
  DEVICE_CONFIGS,
  LARGE_MULTIMODAL_CONFIG,
  TEST_CONSTANTS,
  checkKeywordsInText,
  describeMultipleImages,
  setupMultimodalInference
} = require('./_image-common.js')
const { getMediaPath } = require('./utils')

// TODO: Fix multi-image for smaller models? Seems like an image per separate message works
// TODO: on smaller models, rather than all images on same message.
// TODO: Discussion at: https://github.com/tetherto/qvac/pull/172#discussion_r2807275659
test(
  'llama addon can handle multiple images in one prompt',
  { timeout: TEST_CONSTANTS.timeout, skip: true },
  async (t) => {
    const imageFiles = ['elephant.jpg', 'fruitPlate.png']
    const imagePaths = imageFiles.map((f) => getMediaPath(f))
    const prompt = 'What is in these two images?'

    for (const deviceConfig of DEVICE_CONFIGS) {
      const label = `[${deviceConfig.id.toUpperCase()}]`

      const { inference } = await setupMultimodalInference(
        t,
        deviceConfig.device,
        LARGE_MULTIMODAL_CONFIG
      )

      for (const p of imagePaths) {
        t.ok(fs.existsSync(p), `${label} image file should exist: ${p}`)
      }

      const { generatedText } = await describeMultipleImages(inference, imagePaths, prompt)

      t.comment(`${label} Generated text: ${generatedText}`)
      t.ok(generatedText.length > 0, `${label} Should generate some text for multiple images`)

      const elephantKeywords = ['elephant', 'elephants']
      const fruitKeywords = ['fruit', 'fruits', 'plate', 'apple', 'apples']
      const { hasMatch: hasElephant } = checkKeywordsInText(generatedText, elephantKeywords)
      const { hasMatch: hasFruit } = checkKeywordsInText(generatedText, fruitKeywords)

      t.ok(
        hasElephant && hasFruit,
        `${label} Output should mention both images (elephant and fruit). ` +
          `Full output: "${generatedText}"`
      )
    }
  }
)
