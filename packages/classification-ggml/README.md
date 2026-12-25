# @qvac/classification-ggml

GGML-powered vision addon for QVAC. `ImageClassifier` runs a MobileNetV3-Small triage model on CPU from a weights path you pass in. `MegaLoc` produces visual place descriptors using a local GGUF on CPU or a Fabric GPU backend. `BridgeDepth` estimates stereo disparity from a rectified image pair, also from a local GGUF. Through `@qvac/inference`, pass `modelSrc: MOBILENETV3_3CLASS_V3_FP16` to `loadModel` and the engine downloads the classifier from the registry.

`RtmDetIns` returns a label index, box, and pixel mask for each detected object. Its FP16 model is available from QVAC's P2P Registry. [Download and run RTMDet](docs/rtmdet-ins-conversion.md)

`WorldGround3D` returns a 2D and a 3D box for each object a category, a phrase or a visual prompt asks for, from a local WorldGround3D-2B bundle. [Run WorldGround3D](docs/worldground3d.md)

## MegaLoc image embeddings

**Detailed MegaLoc guide: [API, quantization tradeoffs, GGUF conversion and tests](docs/megaloc.md).**

```js
const { MegaLoc } = require('@qvac/classification-ggml')

const model = new MegaLoc({ modelPath: './megaloc-f16.gguf' })
await model.load()
const descriptor = await model.embed(jpegBuffer) // Float32Array(8448), L2-normalized
await model.destroy()
```

**F16 is the default conversion format.** F16 body + Q6_K projection is the other
supported format. MegaLoc weights are supplied separately; the package includes
a local conversion script and does not download or redistribute these GGUFs.

## BridgeDepth stereo disparity

**Detailed BridgeDepth guide: [API, accuracy, GGUF conversion and tests](docs/bridgedepth.md).**

```js
const { BridgeDepth } = require('@qvac/classification-ggml')

const model = new BridgeDepth({ modelPath: './bridgedepth-vits-f32.gguf' })
await model.load()
const { width, height, disparity } = await model.infer(leftPng, rightPng) // left-view disparity in pixels
await model.destroy()
```

BridgeDepth weights are supplied separately; the package includes a local
conversion script and does not download or redistribute the GGUF.

## CleanPose object pose

`CleanPose` estimates rotation, translation, and size from a preprocessed
RGB crop and its corresponding depth points. Use a local CleanPose GGUF.
See the [CleanPose guide](docs/cleanpose.md) for input formats and conversion.

## WorldGround3D 3D grounding

**Detailed WorldGround3D guide: [queries, outputs, accuracy and memory](docs/worldground3d.md).**

`WorldGround3D` finds the objects a query asks for and returns a 2D box and a
3D box in camera coordinates for each one. A query is a category, a phrase
describing one object, or points and boxes on the image.

```js
const { WorldGround3D } = require('@qvac/classification-ggml')

const model = new WorldGround3D({ modelPath: headPath, textModelPath, mmprojPath })
await model.load()
const { detections } = await model.infer(jpegBuffer, { kind: 'category', text: 'chair' }, { intrinsics })
await model.destroy()
```

The model runs from three GGUFs: a detection head, a Qwen3.5-2B text model and
its vision projector. The package includes the conversion scripts and does not
download or redistribute the GGUFs
([conversion guide](docs/worldground3d-conversion.md)). Desktop only.

## Check model fit

`assessFit` checks whether a MobileNet, MegaLoc, BridgeDepth, CleanPose, RTMDet or WorldGround3D GGUF fits in the
memory that is free now. It reads only GGUF metadata: it builds the same
graphs the load and one inference build and sizes their buffers without
reading weight data or allocating them. The model kind comes from the file.

For CleanPose, pass either local GGUF and the backend you would use for inference.
The estimate covers one 224×224 crop with 1,024 points. It includes the model
buffers, CPU workspace when applicable, and host staging. Driver and runtime
overhead still needs headroom.

```js
const { assessFit } = require('@qvac/classification-ggml')

const fit = await assessFit({
  modelPath: '/abs/path/bridgedepth-vits-f32.gguf',
  backend: 'MTL0', // optional, as MegaLoc and BridgeDepth take it
  threads: 8, // optional, the CPU threads the model will use
  marginBytes: 512 * 1024 * 1024, // optional, 256 MiB when omitted
  workload: { width: 1280, height: 720 } // BridgeDepth input size, optional
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // [{ id, name, unified, usedBytes, freeBytes, totalBytes }]
fit.stats // {}
```

`devices` holds the selected device, then the host CPU. The device row carries
the weights and the compute buffer, and for WorldGround3D the text model's KV
cache and recurrent state; the CPU row carries the compute buffer and
workspace of graph parts that fall back to the CPU, plus the host memory the
addon stages while loading and running. A load on the CPU, which is every
MobileNet load, is one row, and `unknown` has none. `id` is the PCI bus ID when
the backend reports one, the device name otherwise. `unified` is true for
memory the host owns: the CPU, an integrated GPU, a GPU that shares the host's
memory, Android's OpenCL GPU, and a device that reports no memory of its own,
which takes the host's figures.

The sizes are measured, so the verdict is direct: `fits` when every memory pool
holds what the load takes with `marginBytes` left free, `does-not-fit`
otherwise. Unified rows and the host row are one pool, judged against the
lowest free figure among them; a GPU with its own memory is a pool alone.
`unknown` means a device's memory could not be read or there is no CPU device.
`marginBytes` defaults to 256 MiB. On
iOS every unified row is first capped at the app's memory limit,
`os_proc_available_memory()`.

`workload` sets the source image size for MegaLoc, BridgeDepth, RTMDet and
WorldGround3D. MegaLoc includes the peak host memory for decoding and resizing
the source image to 322×322. Pass the original image dimensions for this estimate.

BridgeDepth compute
buffers grow with the input up to 1280×720, the default workload. A 720×1280
portrait pair uses the same memory. A larger input is downsampled
to fit inside it, so the graph is sized as the downsampled run. The host row
also counts the buffers at the input size: both views copied from JS, counted
as raw RGB, decoding one view at the stb_image worst case, 16 B/px, the
disparity resized back and its copy to JS. A PNG input larger than its raw
RGB is not covered. `threads` accepts 1 through 512 and defaults to 8.

RTMDet sizes the fixed 640×640 graph and the host memory for an image and its
masks. The workload defaults to 1280×720 and 100 masks. Use the same
`maxInstances` in the workload and in `infer()` to estimate your request.
[RTMDet memory example](docs/rtmdet-ins-conversion.md#check-memory-before-loading)

WorldGround3D takes the head GGUF as `modelPath` and the bundle's
`textModelPath` and `mmprojPath`, all three as absolute paths; the
constructor also accepts relative paths, resolved against the working
directory when you call `load()`. It measures the head, the text model with its 4,096-token context and the vision
encoder at the canvas size, sizing the graphs and per-token buffers for the
longest prompt it accepts, 4,096 tokens. The host row also counts the image
prefix kept between calls (the canvas, its layer inputs and a context
snapshot) and the source image at the `workload` size, copied from JS and
decoded. Both are counted for the costliest input, an interlaced 16-bit RGBA
PNG that barely compresses: about 52 bytes a pixel while it decodes. That
covers files up to 9 bytes a pixel; a larger file, such as a PNG split into
many small chunks, can need up to 4 more bytes for each extra byte. With the
Q8_0 text model on Apple silicon that is about 4.0 GB on the GPU and 1.2 GB on
the host.

Tensor data is not read, so a file whose weights `load()` rejects can still be
reported as fitting. The verdict covers one input size. BridgeDepth keeps a
slot for each padded input size between calls, up to 4 sizes, least recently
used out: the memory its graph is built in, about 15 MB, and the size's masks
and indices, about 13 MB at 1280x720. The host row counts the slot of the
`workload` size only, so a caller that cycles through k sizes should add one
slot for each size past the first, up to 3 more, about 29 MB each at 1280x720.
BridgeDepth also keeps the resized position embedding of up to 8 input sizes,
a little more host memory per size. Each call initializes the selected backend,
so it costs about what a backend init costs.

`assessFit` returns a Promise and concurrent calls run one at a time. A request
with a relative `modelPath`, `textModelPath` or `mmprojPath`, an option of the
wrong type, a string holding a
NUL character or an out-of-range number rejects with a
`TypeError` or `RangeError` before the addon is called. A model that cannot be
read, a GGUF of another model, an unavailable backend, a BridgeDepth size
inference would reject, or an otherwise invalid request rejects with an
`InvalidArgument` error, and a backend that fails to initialize or a graph that
cannot be sized rejects with an `InternalError`.

`backendsDir` is deprecated and ignored for both load and fit. Fabric discovers
the backend modules shipped with its runtime.

## MobileNet classification


| Property      | Value                                           |
| ------------- | ----------------------------------------------- |
| Model         | MobileNetV3-Small (3 classes)                   |
| Parameters    | ~2.5 M                                          |
| Weights       | FP16 GGUF, **2.94 MB**, downloaded from the registry |
| Input         | JPEG, PNG, or raw RGB bytes                     |
| Resize target | 224 × 224 (bilinear)                            |
| Normalization | ImageNet mean/std                               |
| Backend       | `libggml` CPU (no GPU dependency)               |


Package name: `@qvac/classification-ggml`  
Directory: `packages/classification-ggml`

## Install

This addon is published to the `@qvac` scope and consumed like any other QVAC native addon. When used from the monorepo, `npm install` resolves `@qvac/infer-base` and `@qvac/logging` via the workspace.

## Quickstart

```js
const ImageClassifier = require('@qvac/classification-ggml')

const classifier = new ImageClassifier({
  modelPath: '/path/to/mobilenetv3_3class_v3_fp16.gguf'
})
await classifier.load()

const imageBuffer = fs.readFileSync('./my-image.jpg')
const result = await classifier.classify(imageBuffer)
// [ { label: 'food',   confidence: 0.93 },
//   { label: 'other',  confidence: 0.05 },
//   { label: 'report', confidence: 0.02 } ]

await classifier.unload()
```

### Raw RGB input

```js
const result = await classifier.classify(rgbBuffer, {
  width: 320,
  height: 240,
  channels: 3,
})
```

### topK filter

By default `classify()` returns one entry per class, sorted from most likely to least likely. Pass `topK: N` to keep only the top `N` results — for example `topK: 1` returns just the single highest-scoring class:

```js
const best = await classifier.classify(buf, { topK: 1 })
```

## API


| Method                             | Description                                                             |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `new ImageClassifier(opts?)`       | `opts = { modelPath?, logger?, nativeLogger? }`                         |
| `await load()`                     | Initialises the GGML backend and loads weights. Idempotent.             |
| `await classify(buffer, options?)` | Runs inference. Returns `[{ label, confidence }, …]` sorted descending. |
| `await unload()`                   | Releases native resources. Safe to call again.                          |
| `await destroy()`                  | Releases resources and marks the instance as destroyed.                 |
| `getState()`                       | Returns `{ configLoaded, destroyed }`.                                  |


See `index.d.ts` for the full TypeScript surface.

### Parameters

#### `new ImageClassifier(opts?)`

All constructor options are optional.


| Option         | Type                | Default                                               | Description                                                                                                                                                                                                                                                                                                                            |
| -------------- | ------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modelPath`    | `string`            | none (or `QVAC_CLASSIFICATION_MODEL_PATH`)            | Absolute path to an FP16 GGUF file. Required for `new ImageClassifier()`. Through `@qvac/inference`, pass `modelSrc: MOBILENETV3_3CLASS_V3_FP16` to `loadModel` and the engine downloads it.                                                                                                                                           |
| `logger`       | `QvacLogger`-shaped | `null`                                                | A sink with optional `error / warn / info / debug(msg)` methods (compatible with `@qvac/logging`). Receives JS-side `info` from a successful `load()` and `error` from a failed `load()`. With `nativeLogger: true`, also receives forwarded native `LogMsg` events at `info` level. Always honoured, regardless of `nativeLogger`.    |
| `nativeLogger` | `boolean`           | `false`                                               | When `true`, native C++ `QLOG(...)` lines from inside the addon's model-loading and graph code are forwarded to `logger`. Disabled by default because the underlying `qvac-lib-inference-addon-cpp` logger is a process-wide singleton with a static `uv_async_t` that is not safe across rapid create/destroy cycles (e.g. in tests). |


#### `await classify(imageInput, options?)`


| Parameter                 | Type     | Default                   | Description                                                                                                                                                     |
| ------------------------- | -------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `imageInput` *(required)* | `Buffer` | `Uint8Array`              | —                                                                                                                                                               |
| `options.topK`            | `number` | `undefined` (all classes) | If set, the returned array is truncated to this many entries (top-K highest confidences). Must be a positive integer. Passing a value ≥ class count is a no-op. |
| `options.width`           | `number` | —                         | **Required** for raw RGB input. Integer > 0. The underlying buffer must be exactly `width × height × channels` bytes; any mismatch throws a structured error.   |
| `options.height`          | `number` | —                         | **Required** for raw RGB input. Integer > 0.                                                                                                                    |
| `options.channels`        | `3`      | —                         | **Required** for raw RGB input. Must be exactly `3`. Grayscale and RGBA are not supported — decode or drop the alpha channel on the caller side.                |


Returns `Promise<ClassificationResult[]>` where each entry is `{ label: string; confidence: number }`. The array is sorted by `confidence` descending, confidences are softmax probabilities in `[0, 1]` summing to ≈ 1, and `label` comes from the loaded GGUF's `mobilenet.class_N` metadata (so a future fine-tune can introduce new label strings without a code change).

#### `await load()` / `await unload()` / `await destroy()`

None take arguments. `load()` is idempotent — calling it twice is a no-op (check `getState().configLoaded` if you want to verify). `unload()` safely tears down the native handle and may be called multiple times. `destroy()` is equivalent to `unload()` plus a sticky `destroyed` flag in `getState()` — useful if your code wants to refuse reuse of a released instance.

## Output contract

- An array of `{ label: string, confidence: number }`.
- Sorted by `confidence` descending.
- `confidence` values are softmax probabilities in `[0, 1]` and sum to ≈ 1.
- Labels come from the GGUF metadata (`mobilenet.class_0/1/2`). For the default registry weights these are `food`, `report`, `other`.

## Build (from source, monorepo)

CMake fetches the Fabric revision pinned in [vision-source.json](cmake/vision-source.json)
and verifies the archive's SHA-512 digest. It builds `engines/vision` against the
installed `@qvac/fabric` runtime. For an offline engine build, point
`FETCHCONTENT_SOURCE_DIR_QVAC_VISION` at a checkout of that revision.

Prerequisites: clang (LLVM ≥ 19) with matching `libc++-dev`, vcpkg, bare ≥ 1.24, bare-make. CI pins the exact LLVM major via the shared `setup-llvm` action; locally any recent clang works.

```bash
cd packages/classification-ggml
npm install
bare-make generate
bare-make build
bare-make install
```

One-liner: `npm install && bare-make generate && bare-make build && bare-make install`.

## Testing

```bash
npm run test:integration     # brittle + bare JS integration tests (desktop)
npm run test:cpp             # GoogleTest C++ unit tests
npm run test:mobile:generate # regenerate test/mobile/integration.auto.cjs
npm run test:mobile:validate # verify mobile test file structure
```

Integration tests live in `test/integration/*.test.js`. MobileNet uses the 6
sample images under `test/images/` (two images per class). Before running the
suite, manually convert both MegaLoc formats as described in
[docs/megaloc.md](docs/megaloc.md#local-gguf-conversion). Put them in
`test/fixtures/` or set `QVAC_MEGALOC_F16_MODEL_PATH` and
`QVAC_MEGALOC_MIXED_MODEL_PATH` to your converted files. These weights are not
bundled with the addon.

BridgeDepth tests need `QVAC_BRIDGEDEPTH_MODEL_PATH`, see
[docs/bridgedepth.md](docs/bridgedepth.md#tests); without it, the tests that
need weights are skipped.

### Mobile tests

Mobile tests use the shared `qvac-test-addon-mobile` framework. The `test/mobile/integration.auto.cjs` file is auto-generated by `scripts/generate-mobile-integration-tests.js` from every `*.test.js` under `test/integration/`, so adding a new integration test automatically exposes it on mobile too.

Before the mobile harness can be built, convert both MegaLoc models as above, then run

```bash
npm run mobile:copy-prebuilds
```

to populate `test/mobile/testAssets/` (driven by `scripts/copy-mobile-test-assets.js`). The script (a) fans out the single arm64 prebuild into the per-flavour directories the framework expects under `prebuilds/`, (b) copies the FP16 GGUF weights with a `.gguf.bin` suffix so the React Native bundler treats them as a binary asset, and (c) copies every `test/images/*.{jpg,jpeg,png}` into `testAssets/` so the integration tests can resolve them via `global.assetPaths` on-device. None of these copied files are checked into git. See [test/mobile/README.md](test/mobile/README.md) for the lifecycle note about the shared native logger.

## Platform support


| Platform            | CPU | Notes            |
| ------------------- | --- | ---------------- |
| Linux x64           | ✅   |                  |
| Linux arm64         | ✅   |                  |
| macOS arm64 (Apple) | ✅   |                  |
| macOS x64 (Intel)   | ✅   |                  |
| Windows x64         | ✅   |                  |
| Android arm64       | ✅   | `c++_shared` STL |
| iOS arm64           | ✅   |                  |


All platforms are built by the CI contract's `_build.yml`, one job per
`build` configuration in `project.json`, and merged into a single
`prebuilds-classification-ggml` bundle for downstream consumption. GPU (Vulkan / Metal / CUDA) is not currently supported.

## Performance

Depending on the platform, one call to `classifier.classify(buffer)` takes from a few tens to a couple of hundred milliseconds.

### What affects `classify()` latency

- **CPU thread pool** — libggml sizes its internal CPU worker pool to `std::thread::hardware_concurrency` on every platform. The addon does not expose a tuning knob for this; if a future need arises, raise an issue and we can add one.
- **Input size** — the JPEG/PNG decode and the `stb_image_resize2` bilinear pass scale with source pixel count. The 224×224 tensor pass is fixed-cost; a 12 MP phone photo adds real overhead vs. a 640×480 webcam frame.
- **First-call overhead** — `load()` already runs a full-pipeline warmup (synthetic-pattern pass through preprocess + GGML compute + output read) before returning, so the GGML compute buffers, weight buffer, and worker thread are fully materialised when the first `classify()` is dispatched. Even so, the first user-supplied call is typically a few tens of milliseconds slower than the steady-state average.
- **Re-use** — `load()` once, `classify()` many times. Tearing down and rebuilding the model for each image is roughly 4–6× slower end-to-end and is never necessary outside of tests.

### Memory footprint


| Component                                                  | Size            |
| ---------------------------------------------------------- | --------------- |
| FP16 weights (mmapped)                                     | 2.94 MB         |
| Backend weight buffer (FP16 + folded BN + FP32 classifier) | ≈ 5.5 MB        |
| Intermediate activations (compute buffer)                  | single-digit MB |
| **Total resident** during inference                        | **~8–10 MB**    |


All GGML compute buffers (input tensor, intermediate activations, output) are allocated **once** at `load()` time and reused on every `classify()` call — `ggml_backend_tensor_set` / `_get` are the only operations that touch them per request. Per-call C++ allocations are bounded: one input-buffer copy across the bare-runtime boundary, the decoded RGB buffer, the resized 224×224 RGB buffer, the WHCN F32 tensor, and the 3-element softmax + result vectors. Multiple `ImageClassifier` instances each keep their own compute buffer and worker thread — you pay the ~8 MB once per instance.

### Why FP16 weights?

FP16 was chosen because it matches FP32 top-1 accuracy on the internal validation set while halving the on-disk footprint (≈3 MB vs ≈6 MB) and giving a measurable inference speed-up on every CPU backend we ship. More aggressive quantizations (Q8_0, Q4_K and below) were evaluated on the same validation set and showed noticeable accuracy degradation, which for a 3-class triage model is not acceptable. If you fine-tune your own MobileNetV3-Small, keep FP16 as the publish format unless you re-run the full validation suite at the lower precision.

### Measuring locally

The integration suite hooks the shared `scripts/test-utils/performance-reporter.js` via `test/integration/utils.js`. Running

```bash
npm run test:integration
```

writes `test/results/performance-report.json` with one `total_time_ms` entry per sample image, and in GitHub Actions also emits a Markdown step summary.

## Architecture

See `[docs/architecture.md](docs/architecture.md)` for the MobileNetV3-Small layer breakdown and graph construction notes, and `[docs/data-flow.md](docs/data-flow.md)` for the end-to-end request flow.

### Why a custom GGML graph?

`llama-cpp` doesn't support CNN architectures, so this addon bypasses `llama.cpp` entirely and talks to the stable `ggml_*` / `ggml_backend_*` public API.

For this MobileNetV3-Small the GGML CPU backend is, in most configurations, slower per call than the same network running on a mature PyTorch or ONNX Runtime build with their hand-tuned convolution kernels. Because the model is very small (≈2.5 M params, single-digit-millisecond compute on a modern phone), the absolute gap is negligible for a triage workload and is dominated by image decode and JS↔native marshalling. If a substantially larger classifier is ever added on top of this same scaffolding, expect to invest extra effort in graph-level optimisations (operator fusion, matmul tiling, FP16 SIMD kernels, threadpool sizing) before the GGML path is competitive.

## Converting a new model

If you fine-tune or swap the underlying MobileNetV3 model, follow `[docs/onnx-to-gguf-conversion.md](docs/onnx-to-gguf-conversion.md)`. The graph construction is parameterised by `BLOCKS` in `MobileNetGraph.hpp` — only classes and weights change between fine-tunes.

## Troubleshooting

- **“MobileNet GGUF modelPath is required”**: pass `new ImageClassifier({ modelPath })` or set `QVAC_CLASSIFICATION_MODEL_PATH`. Through `@qvac/inference`, pass `modelSrc: MOBILENETV3_3CLASS_V3_FP16` to `loadModel`.
- **“MobileNet GGUF weights not found”**: `modelPath` does not point at a file on disk.
- **All predictions look wrong**: verify the BN epsilon is still `0.001` (see the guarded unit test) — the architecture is unusually sensitive to this constant.
- **Build fails looking for `stb_image.h`**: make sure the `stb` vcpkg port is installed. The `vcpkg-configuration.json` pins it.
- **Build fails resolving `qvac__fabric-<host>@0.bare`**: the shared ggml runtime ships in the `@qvac/fabric-<host>` platform package that `@qvac/fabric` installs as an optional dependency, and is not bundled into this addon. Run `npm install` (without `--omit=optional`) before `bare-make generate`/`build`. Android and iOS builds link against the `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` devDependencies.
- **Runtime error “no backends are loaded” on desktop Linux**: the ggml backend `.so` files are loaded directly from the fabric runtime (`@qvac/fabric-<host>/prebuilds/<host>/qvac__fabric-<host>/`), not from this addon. Ensure `@qvac/fabric` and its platform package are installed and not pruned.

## License

Apache-2.0. See `[LICENSE](LICENSE)` and `[NOTICE](NOTICE)`.
