# CleanPose

CleanPose estimates a segmented object's rotation, translation, and size from aligned RGB and depth samples. Use the converter to create a local REAL275 or HouseCat6D GGUF. The model accepts one preprocessed object at a time.

```js
const { CleanPose } = require('@qvac/classification-ggml')

const model = new CleanPose({ modelPath, backend: 'CUDA0' })
await model.load()
try {
  const { rotation, translation, size, keypoints, nocs } = await model.infer({
    rgb,
    points,
    pixels,
    category
  })
} finally {
  await model.unload()
}
```

- `rgb` is a planar RGB `Float32Array` of shape [3, 224, 224]. Scale the RGB bytes to [0, 1], subtract [0.485, 0.456, 0.406], and divide by [0.229, 0.224, 0.225] per channel.
- `points` is a `Float32Array` of shape [1024, 3]. Each row is an XYZ point in camera coordinates in meters.
- `pixels` is an `Int32Array` of length 1024. Each entry is the row-major pixel index of the corresponding point in the resized RGB crop.
- `category` is the checkpoint's zero-based object class. REAL275 has six classes and HouseCat6D has ten. Follow the [upstream evaluation pipeline](https://github.com/chrislin0621/CleanPose) for the label mapping and how it prepares the RGB crop and samples depth.
- Optional `bankIndices` is an `Int32Array` of 12 distinct row indices within that category. Supply it to reproduce an inference. The default samples those rows without replacement.

Rotation is a row-major 3 × 3 object-to-camera matrix. Translation and size are three-element vectors in meters. Keypoints and NOCS each contain 96 XYZ triplets. The graph runs on one CPU, CUDA, Metal, or Vulkan device. Load fails when the selected device cannot place an operation.

The [conversion instructions](./cleanpose-conversion.md) document checkpoint sources and licenses.
