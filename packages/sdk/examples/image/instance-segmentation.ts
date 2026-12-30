import { readFile } from 'node:fs/promises'
import { RTMDET_INS_M_COCO_F16, close, loadModel, segmentImage, unloadModel } from '@qvac/sdk'

let modelId: string | undefined
try {
  const imagePath = process.argv[2]
  if (!imagePath) throw new Error('Usage: instance-segmentation <image.jpg|image.png>')
  const image = await readFile(imagePath)
  modelId = await loadModel({ modelSrc: RTMDET_INS_M_COCO_F16 })
  const { width, height, instances } = await segmentImage({
    modelId,
    image,
    scoreThreshold: 0.5,
    maxInstances: 10
  })
  console.log({ width, height })
  for (const { classId, score, box, mask } of instances) {
    console.log({ classId, score, box: [...box], maskBytes: mask.byteLength })
  }
} catch (error) {
  console.error('✖', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  try {
    if (modelId !== undefined) await unloadModel({ modelId })
  } finally {
    await close()
  }
}
