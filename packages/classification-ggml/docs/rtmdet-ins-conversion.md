# RTMDet-M Instance Segmentation (COCO)

RTMDet-Ins-m is OpenMMLab's medium-size YOLO-style object detector with
instance segmentation. Give it a photo of two people riding bicycles and it
can identify each person and bicycle separately. It draws a rectangle around
each object and returns a pixel mask that follows its outline. It fills the
same role as a COCO-trained YOLO segmentation model such as YOLO26m-seg.
[RTMDet paper](https://arxiv.org/abs/2212.07784) · [YOLO segmentation guide](https://docs.ultralytics.com/tasks/segment/)

## Get the model

Download the published FP16 GGUF from QVAC's P2P Registry. The `s3`
argument identifies the model's source in the registry.

```sh
npm exec --yes --package=@qvac/registry-client -- qvac-registry download \
  qvac_models_compiled/ggml/rtmdet-ins-m/2026-12-09/rtmdet-ins-m-coco-f16.gguf s3 \
  --output ./rtmdet-ins-m-coco-f16.gguf --timeout 120000
```

Use the downloaded file as `modelPath` when constructing `RtmDetIns`.

## What inference returns

`infer()` returns the original image `width` and `height` and an `instances`
array sorted from highest to lowest score. Every returned instance has all
four fields.

| Field | What it means |
| --- | --- |
| `classId` | A zero-based index into the 80 COCO class names. |
| `score` | Confidence in the predicted class, from 0 to 1. |
| `box` | A `Float32Array` with `[left, top, right, bottom]` in original image pixels. |
| `mask` | A `Uint8Array` with one bit per original image pixel. A set bit marks a pixel predicted to belong to this object. |

The mask covers the full image and is packed row by row. The first pixel
uses the lowest bit of the first byte. Every returned object has a mask
buffer, which can contain zero set bits. Images with no retained detections
return an empty `instances` array.

`classId` runs from 0 to 79. For example, 0 is `person`, 1 is `bicycle`, 2 is
`car`, and 16 is `dog`. Use the position in the `classes` tuple as the class
index when displaying labels. COCO's annotation files use a separate set of
category IDs. [Complete class order used by the checkpoint](https://github.com/open-mmlab/mmdetection/blob/cfd5d3a985b0249de009b67d04f37263e11cdf3d/mmdet/datasets/coco.py#L18-L31)

## Run instance segmentation

The addon accepts JPEG, PNG, or packed RGB with
`rawRgb: { width, height, channels: 3 }`. The image limit is 2,073,600 pixels
and 4,096 pixels on either side. Use `scoreThreshold` to filter results
(default 0.05) and `maxInstances` to cap the result count (default 100).

Automatic backend selection skips OpenCL. An explicit OpenCL request is
rejected by both `load()` and `assessFit()`. You can select `CPU` or
an available Metal, CUDA, or Vulkan backend.

```js
const { RtmDetIns } = require('@qvac/classification-ggml')
const model = new RtmDetIns({ modelPath: './rtmdet-ins-m-coco-f16.gguf' })
await model.load()
try {
  const { width, height, instances } = await model.infer(imageBytes)
  const instance = instances[0]
  if (instance) {
    const x = Math.floor(width / 2)
    const y = Math.floor(height / 2)
    const pixel = y * width + x
    const inside = (instance.mask[pixel >> 3] & (1 << (pixel & 7))) !== 0
    console.log(instance.classId, instance.score, [...instance.box], inside)
  }
} finally {
  await model.destroy()
}
```

## Performance

In desktop CI, warmed FP16 inference took about **1,000–2,800 ms on CPU**
and **90–800 ms on GPU**. The tests used 640×640 packed RGB, four CPU
threads, and up to three masks. Timings include preprocessing and mask
generation.

In a separate CPU comparison using eight threads on the same host, the
original FP32 PyTorch checkpoint took about 400 ms and the FP16 GGML port
took about 1,000 ms on the same two images.

Use an available GPU backend when latency matters. If CPU speed matters,
profile convolution and mask generation separately. The results can guide
whether to optimize the convolution path, reduce the number of decoded
masks, or test weight-only INT8. Compare box and mask accuracy on COCO
val2017 before choosing a lower-precision variant.

## Check memory before loading

Call `assessFit()` with the absolute GGUF path, the backend you plan to use,
and the input image size and mask limit. It sizes the model from GGUF
metadata and returns a verdict using the memory currently available.

```js
const { assessFit } = require('@qvac/classification-ggml')
const fit = await assessFit({
  modelPath: '/abs/path/rtmdet-ins-m-coco-f16.gguf',
  backend: 'CPU',
  workload: { width: 1920, height: 1080, maxInstances: 20 }
})
console.log(fit.status, fit.devices)
```

Default workload is 1280×720 with up to 100 masks. The 640×640 compute
graph stays fixed, and the host estimate grows with the image and mask
count. It includes preprocessing, graph outputs, mask construction, and
copying results to JavaScript. The copied input is sized as packed RGB.
Use additional margin for unusually large encoded images or for results
your app keeps across calls. The default margin is 256 MiB.

## Optional conversion from the checkpoint

Use the converter to reproduce the registry GGUF or build an offline FP32
reference. It takes the official COCO checkpoint repackaged by LibreYOLO.
Its model card identifies the OpenMMLab source checkpoint, SHA-256, and
Apache-2.0 license. The converter checks the input SHA-256 before loading it.
[Checkpoint model card](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg)

Download `LibreRTMDetm-seg.pt` from the
[pinned release](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c).
Use Python 3.11 or newer with CPU PyTorch, NumPy, and `gguf` installed. Run the
converter from `packages/classification-ggml`.

```sh
python scripts/convert-rtmdet-ins.py LibreRTMDetm-seg.pt rtmdet-ins-m-coco-f16.gguf
```

The converter folds batch normalization into convolution weights and biases.
It stores the shared classification and box prediction tower once. It stores
kernels in FP16 and biases in FP32. The addon loads only the FP16 variant.
Use `--precision f32` for offline full-precision comparisons. The GGUF records
the checkpoint and source revision, image size, class count, and tensor
format version. Keep the
[license and notices](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c)
with any redistributed conversion.

The desktop integration test zero-fills a GGUF prefix with synthetic
weights and three test biases. Regenerate the prefix with
`python test/fixtures/generate-rtmdet-ins-fixture.py rtmdet-ins-m-coco-f16.gguf`.
The generator takes tensor names and shapes from the GGUF.
