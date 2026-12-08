# Convert RTMDet-Ins-m to GGUF

The converter takes the 80-class COCO instance segmentation checkpoint from
LibreYOLO. Its [model card](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/blob/db50eb6ea02341d0a3708ff3e71f93f59d07b83c/README.md)
identifies the exact OpenMMLab source checkpoint, its SHA-256, and the Apache-2.0
license. LibreYOLO retains the upstream EMA parameters and repackages the
state dictionary. The converter verifies the input SHA-256 before deserialization.

Download `LibreRTMDetm-seg.pt` from the
[pinned release](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c).
Use Python 3.11 or newer with CPU PyTorch, NumPy, and `gguf` installed. Run the
converter from `packages/classification-ggml`.

```sh
python scripts/convert-rtmdet-ins.py LibreRTMDetm-seg.pt rtmdet-ins-m-f16.gguf
```

The converter folds batch normalization into convolution weights and biases.
It stores the shared classification and box prediction tower once. It stores
kernels in FP16 and biases in FP32. Use `--precision f32` for a
full-precision reference. The resulting GGUF records the checkpoint and source
revision, image size, class count, and tensor format version. Keep the
[license and notices](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c)
with any redistributed conversion.

## Run instance segmentation

```js
const { RtmDetIns } = require('@qvac/classification-ggml')
const model = new RtmDetIns({ modelPath: 'rtmdet-ins-m-f16.gguf' })
await model.load()
try {
  const { width, instances } = await model.infer(jpegBytes)
  if (instances.length > 0) {
    const pixel = 10 * width + 10
    const inside = (instances[0].mask[pixel >> 3] & (1 << (pixel & 7))) !== 0
  }
} finally {
  await model.destroy()
}
```

`infer()` accepts JPEG, PNG, or packed RGB with `rawRgb: { width, height, channels: 3 }`. Images
may have up to 2,073,600 pixels and sides up to 4,096 pixels. The result
contains the original dimensions and up to 100 instances, ordered by score.
Each instance has a zero-based COCO class ID, a confidence score, a box in
original image coordinates, and a row-major bit-packed mask. The lowest bit
in each byte holds the first pixel. The addon loads the FP16 conversion.

The desktop integration test zero-fills a GGUF prefix with synthetic
weights and three test biases. Regenerate the prefix with
`python test/fixtures/generate-rtmdet-ins-fixture.py rtmdet-ins-m-f16.gguf`.
The generator takes tensor names and shapes from the conversion.
