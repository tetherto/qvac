# CleanPose

CleanPose uses a color image and depth points to estimate where an object is, how it is turned, and how big it is. It accepts one preprocessed object at a time. Choose the REAL275 or HouseCat6D GGUF for the category set you need. Each GGUF contains the matching checkpoint and feature bank.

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
- `points` is a `Float32Array` of shape [1024, 3]. Each row is a finite XYZ point in camera coordinates in meters.
- `pixels` is an `Int32Array` of length 1024. Each entry is the row-major pixel index of the corresponding point in the resized RGB crop.
- `category` is the checkpoint's zero-based object class. REAL275 has six classes and HouseCat6D has ten. Follow the [upstream evaluation pipeline](https://github.com/chrislin0621/CleanPose) for the label mapping and how it prepares the RGB crop and samples depth.
- Optional `bankIndices` is an `Int32Array` of 12 distinct row indices within that category. Supply it to reproduce an inference. The default samples those rows without replacement.

Rotation is a row-major 3 × 3 object-to-camera matrix. Translation and size are three-element vectors in meters. Keypoints and NOCS each contain 96 XYZ triplets. The graph runs on one CPU, CUDA, Metal, or Vulkan device. Load fails when the selected device cannot place an operation.

Backend rounding can change which points are sampled when distances nearly tie. In the 48-input synthetic sweep, one Vulkan output differed from the PyTorch rotation by 7.26° in both F16 and F32. The cause of that difference is unverified. Use the same backend and fixed bank indices when comparing runs, and validate pose tolerances on inputs representative of your workload.

The [conversion instructions](./cleanpose-conversion.md) document checkpoint sources and licenses.

## Desktop parity fixtures

`test/fixtures/cleanpose/cleanpose-rgbd.bin` contains one synthetic RGB-D crop shared by both profiles. It stores the normalized RGB crop, 1,024 pixel indices, and 1,024 XYZ points in that order. The input was generated locally with seed 29040.

`test/fixtures/cleanpose/cleanpose-reference.bin` contains one expected result per profile in REAL275, HouseCat6D order. Each record stores the category, 12 fixed feature-bank row indices, rotation, translation, size, keypoints, and NOCS. The reference outputs were produced by the official PyTorch checkpoints and their banks. Both fixture files use little-endian 32-bit values and total 623,328 bytes in Git.

Desktop CI downloads the F16 GGUFs from the internal model bucket and verifies their SHA-256 checksums. The test runs both checkpoints through the public addon API, compares every output with the PyTorch references, and checks that inference ran on the requested device without CPU fallback.
