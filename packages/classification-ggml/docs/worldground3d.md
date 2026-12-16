# WorldGround3D 3D grounding

WorldGround3D-2B finds objects in a photo and returns a 3D box for each one:
where it sits in front of the camera, how big it is and how it is turned.
Ask for a category ("chair"), describe one object in words ("the red mug left
of the laptop"), or point at objects on the image. It is a Qwen3.5-2B
vision-language model with a 3D detection head.
[Model card](https://huggingface.co/VCLab-PolyU/WorldGround3D-2B) ·
[Code](https://github.com/PolyU-VCLab/WorldGround3D)

## Get the model

The model runs from three GGUFs made by one conversion: the detection head,
the Qwen3.5 text model and its vision projector (mmproj). Convert them from
the checkpoint with the scripts in this package:
[conversion guide](./worldground3d-conversion.md). The package does not
include or download them.

Use the Q8_0 text model with the F16 head and mmproj. Q8_0 detections match
the reference as closely as F16 at about half the size. Smaller text models
cost accuracy (see [Accuracy](#accuracy)).

## Run 3D grounding

```js
const { WorldGround3D } = require('@qvac/classification-ggml')

const model = new WorldGround3D({
  modelPath: '/models/worldground3d-2b-head-f16.gguf',
  textModelPath: '/models/worldground3d-2b-text-q8_0.gguf',
  mmprojPath: '/models/worldground3d-2b-mmproj-f16.gguf'
})
await model.load()
try {
  const result = await model.infer(jpegBytes, { kind: 'category', text: 'chair' }, {
    intrinsics: [fx, 0, cx, 0, fy, cy, 0, 0, 1]
  })
  for (const d of result.detections) {
    console.log(d.score, [...d.box2d], [...d.center], [...d.dimensions])
  }
} finally {
  await model.destroy()
}
```

The constructor, like the package's other models, resolves relative paths
against the working directory; `assessFit()` takes absolute paths only. The
three files must come from the same conversion: `load()` rejects a set whose
bundle ids differ. The conversion scripts write that id; it guards against
mixing files from different conversions, not against a file converted from
other weights and stamped by hand (see the
[conversion guide](./worldground3d-conversion.md)).

`infer(image, query, options)` takes JPEG, PNG, or packed RGB with
`options.rawRgb: { width, height, channels: 3 }`, at most 67,108,864 pixels
(8192 × 8192). The image is resized, keeping its aspect ratio, onto the model's
1024 × 1024 canvas.

| Query | What it finds |
| --- | --- |
| `{ kind: 'category', text: 'chair' }` | Every object of one category. A blank category is sent as `target`, as upstream does. |
| `{ kind: 'referring', text: 'the red mug left of the laptop' }` | The object the phrase describes. The text must not be blank. |
| `{ kind: 'visual', prompts }` | One object per prompt, from 1 to 100 prompts. A prompt is `{ type: 'point', x, y }` or `{ type: 'box', left, top, right, bottom }`. |

Visual prompt coordinates run from 0 to 1000 across the image by default, or
use `units: 'pixel'` for source-image pixels. A point must lie on the image. A
pixel box must overlap it; a part that overhangs is clipped to the model's
canvas, as upstream does. `norm1000` coordinates must all lie in 0 to 1000, so
only pixel boxes can overhang.

Options:

- `intrinsics`: the camera's row-major 3 × 3 pinhole matrix in source-image
  pixels, finite in float32 and without skew: the model decodes boxes from
  fx, fy, cx and cy alone. Scaled to the canvas, each focal length must be at
  least 1e-6 and their product between 1e-12 and float32's maximum: the model
  cannot use a camera outside that range. Pass it when you know it: without
  it the model predicts the camera, and the 3D boxes inherit any error in
  that prediction.
- `scoreThreshold` (default 0.35) and `topK` (default 100) filter category and
  referring results. Visual queries return one detection per prompt, except
  for a prompt whose score or 2D box is not finite: that prompt is left out,
  and `promptIndex` names the prompt of each detection that remains.

## What inference returns

`infer()` returns the source image `width` and `height`, the `intrinsics` the
boxes were decoded with, `intrinsicsSource` (`'input'` or `'predicted'`), and
`detections`, by descending score, or in prompt order for a visual query.

| Field | What it means |
| --- | --- |
| `score` | Confidence from 0 to 1. |
| `promptIndex` | Visual queries only: the prompt this detection answers. |
| `box2d` | `[x1, y1, x2, y2]` in source-image pixels. |
| `center` | Box centre in the camera frame, in metres: x right, y down, z forward. |
| `dimensions` | Length, width and height along the box's own x, y and z axes, in metres. |
| `rotation` | Row-major 3 × 3 rotation from the box's axes to the camera's. |
| `rpy` | Roll, pitch and yaw in radians, with rotation = Rz(yaw) Ry(pitch) Rx(roll). |
| `corners` | The eight `[x, y, z]` corners, 24 values. |

All fields are `Float64Array`s except `score` and `promptIndex`. The 3D fields
are present together. For a visual prompt the model cannot place, they are
all absent and only the score and 2D box remain.

## Several queries on one image

The last image's encoding is kept, about 80 MB of host memory. Another query
on the same image at the same size skips the vision encoder and the image
tokens, which is most of the work, and returns the same result as encoding
the image again. `getRuntimeStats().image_reused` is 1 when a call reused it.

`cancel()` stops the running `infer()`, which rejects with `Job cancelled`.
Calls queued behind it still run, once the cancel has reached the model. A
cancel that arrives after the detection head finished can come too late, and
the call then resolves.

## Memory

`assessFit()` measures the bundle before you load it. Pass the head as
`modelPath` and the two companion paths, as for the constructor; see
[Check model fit](../README.md#check-model-fit). With the Q8_0 text model on
Apple silicon the bundle needs about 4.0 GB of GPU memory and 1.2 GB of host
memory. The host figure grows with the `workload` size: the fit counts the
costliest image to decode, an interlaced 16-bit RGBA PNG that barely
compresses, at about 52 bytes a pixel, so an 8192 × 8192 workload adds about
3.3 GB. That covers image files up to 9 bytes a pixel; a larger file, such as
a PNG split into many small chunks, can need up to 4 more bytes for each
extra byte.

## Accuracy

The checks compare against the upstream PyTorch model on 21 reference runs
that cover all three query kinds. Every run returns the same number of
detections as the reference. Median differences per detection:

| Setup | Score | 2D box | 3D box | Angle |
| --- | ---: | ---: | ---: | ---: |
| Metal, Q8_0 text | 0.0017 | 0.50 px | 1.1% | 0.011 rad |
| CPU, F16 text | 0.0003 | 0.07 px | 0.13% | 0.0014 rad |

The 3D box column is the relative difference of the centre, dimensions and
corners. Metal rounds some matrix products to half precision, so its results
drift further from the reference than the CPU's. The largest differences are
on borderline detections that differ as much between the BF16 and FP32
PyTorch runs of the same checkpoint.

Text model quantization, compared on the same runs:

- F16 and Q8_0 stay within the BF16 PyTorch noise.
- Q6_K flips two borderline detections (scores 0.37 and 0.40, near the 0.35
  threshold).
- Q4_K_M is clearly worse: box centres move by up to 22 cm.

To run the full WorldGround3D-Bench through the addon and score it with the
benchmark's official scorer, see
[benchmarks/worldground3d](../benchmarks/worldground3d/README.md).

## Platform support

Desktop only for now. The addon is tested on macOS with Metal and on CPU.
Pass `backend` to choose a device; OpenCL is not supported.

## Licenses

The WorldGround3D-2B code and checkpoint and the Qwen3.5-2B backbone are
released under Apache-2.0. The image resize follows Pillow's bilinear
resampling, under the MIT-CMU license in `LICENSE-Pillow`. See `NOTICE`.
