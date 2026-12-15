/**
 * Estimate an object's pose and size from an RGB-D crop with CleanPose.
 *
 * CleanPose is not in the model registry, so pass the path to a converted GGUF
 * (`cleanpose-real275-f16.gguf` or `cleanpose-housecat6d-f16.gguf`).
 * Prepare the object's inputs the way the upstream CleanPose pipeline does:
 *
 * - crop.rgb: the 224x224 crop as packed 8-bit RGB, 150528 bytes
 * - points.f32: 1024 camera-space XYZ points in metres, little-endian float32
 * - pixels.i32: each point's row-major index in the crop, little-endian int32
 */
import { readFile } from 'node:fs/promises'
import { loadModel, estimateObjectPose, unloadModel, close, ModelType } from '@qvac/sdk'

const usage =
  'Usage: cleanpose <cleanpose-f16.gguf> <crop.rgb> <points.f32> <pixels.i32> <category>'

// A typed array over its own copy of the file, so the view is aligned.
async function readTyped<T>(path: string, View: new (buffer: ArrayBuffer) => T): Promise<T> {
  const bytes = await readFile(path)
  return new View(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

let modelId: string | undefined
try {
  const [modelPath, cropPath, pointsPath, pixelsPath, categoryArg] = process.argv.slice(2)
  if (!modelPath || !cropPath || !pointsPath || !pixelsPath || categoryArg === undefined) {
    throw new Error(usage)
  }

  console.log('▸ Loading CleanPose')
  modelId = await loadModel({ modelSrc: modelPath, modelType: ModelType.ggmlObjectPose })

  console.log('▸ Estimating the pose')
  const { rotation, translation, size, stats } = await estimateObjectPose({
    modelId,
    image: await readFile(cropPath),
    points: await readTyped(pointsPath, Float32Array),
    pixels: await readTyped(pixelsPath, Int32Array),
    category: Number(categoryArg)
  })

  const rows = [0, 3, 6].map((start) => Array.from(rotation.subarray(start, start + 3)))
  console.log(
    JSON.stringify(
      {
        rotation: rows,
        translationMetres: Array.from(translation),
        sizeMetres: Array.from(size),
        stats
      },
      null,
      2
    )
  )
} catch (error) {
  console.error('✖', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  try {
    if (modelId) await unloadModel({ modelId })
  } finally {
    await close()
  }
}
