// Image classification with the MobileNetV3 triage model, which sorts an image
// into "food", "report" or "other". The engine downloads the model from the
// registry on first use.
//
// Run: bare examples/classify.ts <image-file>
// Requires: npm install @qvac/inference @qvac/classification-ggml

import fs from 'bare-fs'
import type Buffer from 'bare-buffer'
import {
  registerPlugin,
  loadModel,
  classify,
  unloadModel,
  MOBILENETV3_3CLASS_V3_FP16
} from '@qvac/inference'
import { classificationPlugin } from '@qvac/inference/ggml-classification/plugin'

registerPlugin(classificationPlugin)

const imagePath = Bare.argv.slice(2)[0]
if (!imagePath) {
  console.error('Usage: bare examples/classify.ts <image-file>')
} else {
  try {
    const modelId = await loadModel({ modelSrc: MOBILENETV3_3CLASS_V3_FP16 })
    console.log(`▸ Model loaded: ${modelId}`)

    const image = fs.readFileSync(imagePath) as Buffer
    const results = await classify({ modelId, image })
    for (const { label, confidence } of results) {
      console.log(`▸ ${label}: ${(confidence * 100).toFixed(1)}%`)
    }

    await unloadModel({ modelId, autoClose: true })
  } catch (error) {
    console.error('✖', error)
  }
}
