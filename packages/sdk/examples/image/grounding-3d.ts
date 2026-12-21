import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { close, ground3D, loadModel, ModelType, unloadModel } from '@qvac/sdk'

let modelId: string | undefined
try {
  const [photo, head, category = 'chair'] = process.argv.slice(2)
  if (!photo || !head) throw new Error('Usage: grounding-3d <photo.jpg> <head.gguf> [category]')
  const image = await readFile(photo)
  modelId = await loadModel({
    modelType: ModelType.ggmlObjectPose,
    modelSrc: resolve(head),
    modelConfig: { mode: 'grounding' }
  })
  const result = await ground3D({ modelId, image, query: { kind: 'category', text: category } })
  console.log(result)
  const first = result.detections[0]
  if (first) {
    // Reuse the image encoding to refine the first detection with a box prompt.
    const [left, top, right, bottom] = first.box2d
    const visual = await ground3D({
      modelId,
      image,
      intrinsics: result.intrinsics,
      query: {
        kind: 'visual',
        units: 'pixel',
        prompts: [{ type: 'box', left: left!, top: top!, right: right!, bottom: bottom! }]
      }
    })
    console.log(visual.detections)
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
