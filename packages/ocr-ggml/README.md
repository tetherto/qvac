# @qvac/ocr-ggml

GGML-backed OCR addon for [QVAC](https://github.com/tetherto/qvac).

EasyOCR model loading rejects detector output shapes, recognizer class counts, malformed prediction bias vectors, and convolution bias sizes that do not match the expected tensors.
Provides two inference pipelines on **`ggml` / `.gguf`** — no Python, no
PyTorch, and no ONNX Runtime at runtime:

| Pipeline | Detector | Recognizer | Notes |
|---|---|---|---|
| `easyocr` (default) | CRAFT | CRNN gen-2 (English / Latin) | Port of [EasyOCR](https://github.com/JaidedAI/EasyOCR) |
| `doctr` | DBNet (MobileNetV3-Large) | CRNN (MobileNetV3-Small) | Port of [doctr](https://github.com/mindee/doctr) |

Select the pipeline at construction time via `params.pipelineType`
(default `'easyocr'`). Both pipelines emit the same output shape.

Successor of `@qvac/ocr-onnx` (retired and removed from the monorepo —
browse it in git history at tag `ocr-onnx-v0.7.2`). Same input/output
shape, same public surface — only the inference engine differs.

| | `@qvac/ocr-onnx` | `@qvac/ocr-ggml` |
|---|---|---|
| Inference backend | ONNX Runtime | GGML |
| Weight format | `.onnx` | `.gguf` |
| Pre/post-processing | C++ + OpenCV (EasyOCR) | C++ + OpenCV (EasyOCR + doctr, lifted) |
| Quantization | per-EP (limited) | block-quantized (Q8_0, Q4_K, …) out of the box |
| Pipelines | EasyOCR | EasyOCR + Doctr |

The C++ implementation is lifted from
[`EasyOcr-ggml`](https://github.com/tetherto/easy-ocr-ggml); GGML is pulled
from the `@qvac/fabric` runtime (instead of the upstream submodule), matching
how the sibling `translation-nmtcpp` addon consumes ggml.

## Install

```bash
npm install @qvac/ocr-ggml
```

The package ships a Bare addon. Build prerequisites (clang-22, libc++,
vcpkg, bare-make) match the rest of the QVAC monorepo — see the
[root README](../../README.md) for the canonical setup.

### Supported platforms

Prebuilds are produced by CI for the following targets (see the `build`
configurations in [`project.json`](project.json)):

| Platform | Architectures |
|---|---|
| Linux | x64, arm64 |
| macOS (`darwin`) | arm64, x64 |
| Windows (`win32`) | x64 |
| Android | arm64 |
| iOS (device + simulator) | arm64 (simulator also x64) |

On other targets the package can still be built from source with the
monorepo toolchain (`bare-make generate && bare-make build && bare-make
install`).

```bash
cd packages/ocr-ggml
npm install
bare-make generate
bare-make build
bare-make install   # produces prebuilds/
```

## Usage

```js
const { OcrGgml } = require('@qvac/ocr-ggml')

const ocr = new OcrGgml({
  params: {
    pathDetector: '/abs/path/craft_mlt_25k.gguf',
    pathRecognizer: '/abs/path/english_g2.gguf',
    langList: ['en'],
    magRatio: 1.5
  },
  opts: { stats: true }
})

await ocr.load()

const response = await ocr.run({
  path: '/abs/path/photo.jpg',
  options: { paragraph: false }
})

response.onUpdate(rows => {
  for (const [box, text, conf] of rows) {
    console.log(`[${conf.toFixed(2)}] ${text}`, box)
  }
})

await response.await() // resolves with the full output rows
console.log(response.stats) // RuntimeStats (populated when opts.stats: true)

await ocr.unload()
```

### Check model weight fit

`assessFit` reads the detector and recognizer GGUF tensor metadata without
loading their weights. It checks a conservative weight-load estimate against
the selected backend's currently free memory. It does **not** assess image
decoding, detection or recognition graphs, or the number of text regions in a
future image. A `fits` result therefore covers model weights only; `unknown`
means the check could not reach a reliable capacity verdict.

```js
const { assessFit } = require('@qvac/ocr-ggml')

const fit = await assessFit({
  pathDetector: '/abs/path/craft_mlt_25k.gguf',
  pathRecognizer: '/abs/path/latin_g2.gguf',
  backendDevice: 'cpu',
  marginBytes: 1024 * 1024 * 1024
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // [{ id, name, unified, usedBytes, freeBytes, totalBytes }]
fit.stats // {}
```

`devices` holds the selected device, then the host CPU. The selected device
carries the conservative weight-load estimate. For a discrete GPU the host row
carries it too, since the host holds the GGUF staging copies while the weights
load; for a GPU that shares host memory the host row carries 0, as the copies
are the same memory. A load on the CPU is one row, and `unknown` has none. `id`
is the PCI bus ID when the backend reports one, and the device name otherwise.
`unified` is true for memory the host owns: the CPU, an integrated GPU, a GPU
that shares the host's memory, Android's OpenCL GPU, and a device that reports
no memory of its own, which takes the host's figures.

`fits` means the estimate fits every row with `marginBytes` left free.
`does-not-fit` means a CPU load whose source tensors alone do not fit. Anything
between is `unknown`.

On an iOS device every unified row's free memory is capped at the app's own
memory limit, `os_proc_available_memory()`, before the verdict. A limit of 0
means the app has none left.

`assessFit` returns a Promise. Concurrent calls run one at a time. A model that
cannot be read, or an invalid request, rejects with an `InvalidArgument` error,
and a host with no backend device rejects with an `InternalError`.

Use the same `pipelineType`, `backendDevice`, `gpuDevice`, and `main-gpu`
settings intended for the eventual `OcrGgml` load. DocTR configurations that
place stages on different devices are `unknown`, since the weight estimate
covers a single device.

The `doctr` pipeline is language-agnostic, so `langList` can be omitted
entirely:

```js
const ocr = new OcrGgml({
  params: {
    pathDetector: '/abs/path/db_mobilenet_v3_large.gguf',
    pathRecognizer: '/abs/path/crnn_mobilenet_v3_small.gguf',
    pipelineType: 'doctr'
  }
})
```

### Runnable examples

```bash
# EasyOCR quickstart
bare examples/quickstart.js \
  --image samples/english.png \
  --detector models/craft_mlt_25k.gguf \
  --recognizer models/english_g2.gguf \
  --lang en

# DocTR pipeline (DBNet + doctr CRNN; no langList)
bare examples/doctr.js \
  --detector models/db_mobilenet_v3_large.gguf \
  --recognizer models/crnn_mobilenet_v3_small.gguf

# GPU backend selection with transparent CPU fallback
bare examples/backend-device.js --backend metal
```

## API

### `new OcrGgml({ params, opts?, logger? })`

| Field | Type | Required | Default | Description |
|---|---|:-:|---|---|
| `params.pathDetector` | `string` | ✓ | — | detector `.gguf` (CRAFT for `easyocr`, DBNet for `doctr`) |
| `params.pathRecognizer` | `string` | ✓ | — | recognizer `.gguf` (`english_g2`/`latin_g2` for `easyocr`, doctr CRNN for `doctr`) |
| `params.langList` | `string[]` | ✓ (`easyocr`) | — | language codes (`['en']`, `['en','fr']`, …). Required for `easyocr` and validated by the **native** pipeline against its language registry and the loaded recognizer's character set (an incompatible list rejects `load()` with `ERR_CODES.UNSUPPORTED_LANGUAGE`, preserving the native error message). Optional and ignored for the language-agnostic `doctr` pipeline |
| `params.pipelineType` | `'easyocr'` \| `'doctr'` | | `'easyocr'` | which pipeline backs the addon |
| `params.magRatio` | `number` | | `1.5` | CRAFT input-image magnification (`easyocr` only) |
| `params.canvasSize` | `number` | | `2560` | detection canvas cap (long side, px) applied after `magRatio` scaling — EasyOCR's `canvas_size`. Bounds CRAFT peak memory on dense/high-resolution pages; lower it (e.g. `1280`) on memory-constrained targets such as mobile (`easyocr` only) |
| `params.defaultRotationAngles` | `number[]` | | `[90, 270]` | rotations tried on low-confidence boxes (`easyocr` only) |
| `params.contrastRetry` | `boolean` | | `false` | retry low-confidence boxes with contrast adjustment (`easyocr` only) |
| `params.lowConfidenceThreshold` | `number` | | `0.4` | retry threshold (`easyocr` only) |
| `params.recognizerBatchSize` | `number` | | `32` | recognizer batch size (`easyocr` only) |
| `params.nThreads` | `number` | | `0` (auto) | CPU thread count for GGML; `<0` leaves the GGML default |
| `params.backendsDir` | `string` | | fabric's backends | Deprecated and ignored; `@qvac/fabric` discovers its backend modules automatically. |
| `params.backendDevice` | `'cpu'` \| `'vulkan'` \| `'metal'` \| `'opencl'` | | `'metal'` for EasyOCR on Apple-silicon macOS, else `'cpu'` | ggml backend device. `'vulkan'` (Linux/Windows/Android), `'metal'` (Apple) and `'opencl'` (Android/Adreno) opt in to GPU inference with transparent CPU fallback — see [Backend device](#backend-device-cpu--vulkan--metal--opencl) |
| `params.main-gpu` / `params.main_gpu` | `number` \| `string` | | _prefer dedicated_ | Raw ggml registry index or strict GPU class; requires GPU `backendDevice`. See below. |
| `params.gpuDevice` | `number` | | _prefer discrete_ | 0-based index into the matching GPU/iGPU devices for `'vulkan'`/`'metal'`/`'opencl'`; out-of-range → CPU fallback — see [Selecting a specific GPU](#selecting-a-specific-gpu-gpudevice) |
| `opts.stats` | `boolean` | | `false` | emit timing stats on `finish` |
| `logger` | `Object` | | `null` | optional `{ info, warn, error, debug }` — receives C++ log lines |

### Methods

- `load(): Promise<void>` — loads both models, registers ggml backends, activates the addon
- `run(input): Promise<QvacResponse>` — serialised; one job at a time
- `unload(): Promise<void>` — frees the addon (destroys ggml contexts + backends)
- `destroy(): Promise<void>` — marks the instance as destroyed (no further use)
- `getState(): InferenceClientState`
- `getBackendInfo(): BackendInfo | null` — backend device resolved at `load()` (`{ requested, backendDevice, backendName, deviceIndex, backendDescription, fallbackReason }`); `null` before `load()` / after `unload()`. `deviceIndex` is the ggml device index of the selected device (or `-1` on CPU); `backendDescription` is the human-readable model (e.g. `'NVIDIA GeForce RTX 4090'`, `'Apple M3'`)
- `OcrGgml.getModelKey(): string` — `"ocr-ggml"`, used by the inference manager

### Errors

Failures reject with a structured `QvacErrorAddonOcrGgml` (extends
`QvacErrorBase` from `@qvac/error`; the original error is preserved as
`cause` where one exists). Both the error class and the `ERR_CODES` map are
part of the public surface:

```js
const { QvacErrorAddonOcrGgml, ERR_CODES } = require('@qvac/ocr-ggml')

try {
  await ocr.run({ path })
} catch (err) {
  if (err instanceof QvacErrorAddonOcrGgml && err.code === ERR_CODES.NOT_LOADED) {
    await ocr.load() // …and retry
  }
}
```

The allocated code range is `8101..8200`:

| Code | Name | Thrown when |
|---|---|---|
| 8101 | `FAILED_TO_LOAD_WEIGHTS` | creating the native instance failed for a non-language reason (e.g. bad/unreadable model file). The native error message is preserved in the wrapper's message and `cause` |
| 8102 | `FAILED_TO_CANCEL` | cancelling an in-flight job failed |
| 8103 | `FAILED_TO_RUN_JOB` | submitting a job to the native addon failed |
| 8104 | `FAILED_TO_GET_STATUS` | reserved |
| 8105 | `FAILED_TO_DESTROY` | releasing the native instance failed |
| 8106 | `FAILED_TO_ACTIVATE` | native activation failed (after the instance was created) |
| 8107 | `MISSING_REQUIRED_PARAMETER` | `load()` called without `pathDetector` / `pathRecognizer` / a non-empty `langList` (the latter only for `easyocr`) |
| 8108 | `UNSUPPORTED_LANGUAGE` | the native pipeline rejected `langList` (unknown language, or a mix the recognizer does not support). The native message is preserved in the wrapper's message and `cause` |
| 8109 | `INVALID_IMAGE_OR_INSUFFICIENT_DATA` | the input file is empty, truncated, or a malformed BMP |
| 8110 | `UNSUPPORTED_IMAGE_FORMAT` | the input is not JPEG / PNG / BMP (or an unsupported BMP variant) |
| 8111 | `NOT_LOADED` | `run()` called before `load()` |

### Backend device (CPU / Vulkan / Metal / OpenCL)

By default the EasyOCR pipeline runs on **Metal** on Apple-silicon macOS and
everything else (DocTR, iOS, Intel Macs, Linux, Windows, Android) runs on the
**CPU** ggml backend, which is always available. Set `params.backendDevice` to
`'cpu'` to keep EasyOCR on the CPU on a Mac, or to `'vulkan'`
(Linux/Windows/Android), `'metal'` (Apple) or `'opencl'` (Android/Adreno) to opt
in to GPU inference:

```js
const ocr = new OcrGgml({
  params: {
    pathDetector: '/abs/path/craft_mlt_25k.gguf',
    pathRecognizer: '/abs/path/english_g2.gguf',
    langList: ['en'],
    backendDevice: 'metal'   // 'cpu' | 'vulkan' | 'metal' | 'opencl'
  }
})
await ocr.load()
console.log(ocr.getBackendInfo())
// Vulkan available → { requested: 'vulkan', backendDevice: 'GPU', backendName: 'Vulkan0', deviceIndex: 1, backendDescription: 'NVIDIA GeForce RTX 4090', fallbackReason: '' }
// no Vulkan device → { requested: 'vulkan', backendDevice: 'CPU', backendName: 'CPU', deviceIndex: -1, backendDescription: '…', fallbackReason: 'Vulkan backend requested but no Vulkan-capable GPU device was found; falling back to CPU' }
// Metal available  → { requested: 'metal',  backendDevice: 'GPU', backendName: 'MTL0', deviceIndex: 1, backendDescription: 'Apple M3 Ultra', fallbackReason: '' }  // device name; 'MTL1'… on a multi-GPU host
// no Metal device  → { requested: 'metal',  backendDevice: 'CPU', backendName: 'CPU', deviceIndex: -1, backendDescription: '…', fallbackReason: 'Metal backend requested but no Metal-capable GPU device was found; falling back to CPU' }
// OpenCL available (Adreno) → { requested: 'opencl', backendDevice: 'GPU', backendName: 'GPUOpenCL', deviceIndex: 1, backendDescription: 'QUALCOMM Adreno(TM) 830', fallbackReason: '' }
// no OpenCL device → { requested: 'opencl', backendDevice: 'CPU', backendName: 'CPU', deviceIndex: -1, backendDescription: '…', fallbackReason: 'OpenCL backend requested but no OpenCL-capable GPU device was found; falling back to CPU' }
```

Behaviour and expectations:

- **Transparent CPU fallback.** When `'vulkan'` / `'metal'` / `'opencl'` is
  requested but no matching GPU device is registered, the pipeline falls back
  to CPU and records a non-empty `fallbackReason` (also reflected by the numeric
  `backendIsGpu` stat). It never silently does the wrong thing.
- **Required backend libs.** Vulkan execution needs the Vulkan backend
  shipped by `@qvac/fabric`, a working Vulkan driver/ICD, and a Vulkan-capable
  GPU on the host. **OpenCL** likewise needs Fabric's OpenCL backend and a working OpenCL
  runtime (`libOpenCL.so`); it is built primarily for **Android** (the `opencl`
  vcpkg dependency is Android-only). **Metal** is compiled into the addon (no
  extra shared library), and is available whenever ggml was built with the
  qvac-fabric `gpu-backends` feature (the default on Apple). These GPU backends
  are only produced on platforms/feature sets where the upstream ggml port
  builds them; on other hosts the request quietly falls back to CPU.
- **OpenCL is the Adreno GPU path.** Qualcomm **Adreno** GPUs are *skipped* on
  the auto Vulkan path (their Vulkan compute is numerically broken) but are the
  intended target for `'opencl'` (OpenCL is Adreno's sound GPU family). As of
  `qvac-fabric` `8828.1.2` the OpenCL backend implements the vision ops the OCR
  graphs need (`POOL_2D`, `CONV_2D_DW`, `HARDSWISH`, `HARDSIGMOID`, …), so
  **both the EasyOCR and DocTR pipelines now run end-to-end on Adreno via
  OpenCL** — the EasyOCR CRAFT/CRNN and DocTR graphs take a backend-aware
  `ggml_conv_2d_direct` path on OpenCL (see the **Direct conv path** section
  below). Selection still runs a `POOL_2D` op-support probe on the chosen GPU
  device as a safety net: any backend that cannot run a required op transparently
  falls back to CPU with a `fallbackReason` instead of aborting at inference
  (`GGML_ABORT`). On a build that ships the `libggml-opencl` backend lib,
  requesting `'opencl'` on an Adreno device resolves to the **GPU**.
- **DocTR recognizer.** The MobileNetV3 feature-extractor graph **and** the
  bidirectional LSTM + linear classifier run on the selected ggml device as a
  batched ggml graph (set `OCR_DOCTR_LSTM_CPU=1` to force the scalar CPU LSTM
  path). On Mali, where the CPU would otherwise sit idle next to the Vulkan
  recognizer, a CPU work-stealing assist runs a second feature extractor on
  disjoint crop chunks concurrently and the LSTM is split across CPU + GPU.
- **Threads.** `nThreads` only affects the CPU backend; it is ignored when a
  Vulkan, Metal or OpenCL device is selected.
- **Performance guidance (Metal).** The win depends on the detector. The
  EasyOCR pipeline's CRAFT detector is dense-convolution and benefits strongly
  from the GPU (≈4.5× faster on Metal on an Apple M3 Ultra vs CPU). The DocTR
  detector is MobileNetV3 (depthwise-separable convolutions) — a low-arithmetic
  -intensity, GPU-unfriendly workload that runs *slower* on Metal than on CPU;
  output is identical either way. The default is **EasyOCR → `'metal'`, DocTR →
  `'cpu'`** on Apple-silicon macOS. Since `backendDevice` is per-instance, you
  can mix both. (Numbers are workload/hardware dependent — measure for your
  case.)
- **macOS virtual machines.** In an Apple-silicon macOS VM the GPU shows up as
  `Apple Paravirtual device`; set `backendDevice: 'cpu'` there.
- **Performance guidance (Mali, DocTR).** On Arm **Mali / Immortalis** GPUs the
  DBNet detector's many `conv2d` dispatches are pathologically slow under Vulkan,
  so a plain `backendDevice: 'vulkan'` request on a Mali GPU auto-routes
  **detection to the CPU** while keeping **recognition on Vulkan** (detected from
  the GPU description at load time; no API change). On a Pixel 9 Pro (Mali-G715)
  the `clinical_chemistry` page drops from ~11.9 s to ~2.7 s warm GPU end-to-end
  with identical output. Other GPUs (Adreno OpenCL, Apple Metal, NVIDIA/Intel
  Vulkan) keep full-GPU detection.

### Shared GPU selection (`main-gpu`)

With a GPU `backendDevice`, set `'main-gpu': N` (or `main_gpu: N`) to select
that **raw ggml registry index before backend filtering**. For example, with
`[ROCm0, Vulkan0]`, `'main-gpu': 0` and `backendDevice: 'vulkan'` falls back to
CPU; it never renumbers Vulkan0 to index 0. An in-range CPU, unsupported,
or safety-excluded target also falls back to CPU. An out-of-range integer
(including negative values) emits a warning and uses normal selection.

`'dedicated'` selects only a dedicated GPU; `'integrated'` selects only an
integrated GPU. If that class is unavailable, selection falls back to CPU.
Without a selector, GPU selection prefers dedicated devices. Adreno Vulkan
and required OCR-op safety checks apply to all `main-gpu` requests.
`backendDevice: 'cpu'` remains CPU, regardless of this selector. An unset
`backendDevice` is `'metal'` for EasyOCR on Apple-silicon macOS, so the selector
applies there.

Use only one of `main-gpu`, `main_gpu`, or legacy `gpuDevice`. The new selector
accepts signed 32-bit integer numbers or integer strings, and case-insensitive
class strings. Null, booleans, fractions, overflow, and other strings are rejected.
`gpuDevice` retains its existing index into the filtered backend list.

### Selecting a specific GPU (`gpuDevice`)

On a host with more than one GPU (e.g. a discrete GPU plus an integrated GPU,
or two discrete GPUs) the backend resolves which device to use as follows:

- **Default (no `gpuDevice`): prefer discrete.** Selection enumerates every
  GPU/iGPU device that matches the requested backend (Vulkan or Metal) and
  picks the first **discrete** GPU (`GGML_BACKEND_DEVICE_TYPE_GPU`); if none is
  discrete it uses the first **integrated** GPU. This avoids accidentally
  pinning inference to a weaker iGPU on laptops/APUs.
- **Explicit `gpuDevice: N`.** Pass a 0-based index to pin a specific device.
  The index counts only the **matching** devices, in ggml enumeration order
  (so `gpuDevice: 0` is the first matching device, `gpuDevice: 1` the second,
  …). An **out-of-range** index transparently falls back to CPU and records a
  `fallbackReason` naming the requested index and how many matching devices
  were found. The resolved ggml device index is reported as
  `getBackendInfo().deviceIndex` (and `-1` on CPU).

```js
const ocr = new OcrGgml({
  params: {
    pathDetector: '/abs/path/craft_mlt_25k.gguf',
    pathRecognizer: '/abs/path/english_g2.gguf',
    langList: ['en'],
    backendDevice: 'vulkan',
    gpuDevice: 1            // pin the 2nd matching Vulkan device
  }
})
await ocr.load()
console.log(ocr.getBackendInfo())
// → { requested: 'vulkan', backendDevice: 'GPU', backendName: 'Vulkan1',
//     deviceIndex: 1, backendDescription: 'NVIDIA GeForce RTX 4090', fallbackReason: '' }
// out-of-range gpuDevice (e.g. 99) →
//   { requested: 'vulkan', backendDevice: 'CPU', backendName: 'CPU', deviceIndex: -1,
//     backendDescription: '…',
//     fallbackReason: 'Vulkan backend requested with gpuDevice index 99 but only N matching device(s) were found; falling back to CPU' }
```

`gpuDevice` applies to **both** Vulkan and Metal (the prefer-discrete default
and the index selection share one code path).

- **Interim env lever (`GGML_VK_VISIBLE_DEVICES`).** For pinning or reordering
  Vulkan devices *without code*, ggml's Vulkan backend honours the
  `GGML_VK_VISIBLE_DEVICES` environment variable — a comma-separated list of
  device indices (e.g. `GGML_VK_VISIBLE_DEVICES=1,0`) that restricts and
  reorders the Vulkan devices ggml exposes. Because this is applied by ggml
  *before* the addon enumerates devices, it composes with `gpuDevice`: the
  addon's index counts the (already filtered/reordered) visible devices. Use it
  as an interim lever (e.g. in CI or a launcher script) when you cannot pass
  `gpuDevice` through the API. It does not affect Metal.

### Kernel precision (`OCR_GGML_CRAFT_KERNEL_F32/F16` / `OCR_GGML_CRNN_KERNEL_F32/F16`)

The EasyOCR pipeline can store its convolution kernels as **F16** in the
weights buffer, which lets ggml take the faster F16 im2col→GEMM conv path (and
run on GPU backends). Kernels are cast F32→F16 at model-load time from the F32
GGUF — no separate F16 model file is needed, and biases plus the
BatchNorm-fold math stay F32 (the recognizer's LSTM / linear / Prediction
weights also stay F32).

F16 only helps where the **resolved backend** has a fast F16 GEMM, so the
default is **backend-aware** (decided at model-load time from the selected ggml
device):

| Resolved backend / device | Default |
|---|---|
| GPU / iGPU with fast F16 (NVIDIA, Apple Metal, Intel, AMD…) | **F16** |
| Mali GPU (Vulkan) | **F32** (its F16 GEMM is ~4× slower) |
| Apple-Silicon CPU (native FP16) | **F16** |
| Other CPUs — x86, non-Apple ARM (F16 emulated) | **F32** |

> Adreno Vulkan is already skipped by backend selection (it runs on CPU), so it
> follows the CPU rule above.

Per-pipeline env vars override the backend-aware default (read once when the
model is loaded; only the exact value `1` applies; `_F32` wins if both are set):

| Env var | Affects | Effect |
|---|---|---|
| `OCR_GGML_CRAFT_KERNEL_F32=1` | CRAFT **detector** conv kernels | force F32 |
| `OCR_GGML_CRAFT_KERNEL_F16=1` | CRAFT **detector** conv kernels | force F16 |
| `OCR_GGML_CRNN_KERNEL_F32=1` | CRNN gen-2 **recognizer** feature-extractor conv kernels | force F32 |
| `OCR_GGML_CRNN_KERNEL_F16=1` | CRNN gen-2 **recognizer** feature-extractor conv kernels | force F16 |

These are useful for A/B-benchmarking the F16 fast path or bisecting an accuracy
regression. None of them affect the DocTR pipeline.

### 1×1 conv path (backend-aware; `OCR_GGML_CONV1X1_MULMAT` / `OCR_GGML_CONV1X1_CONV2D`)

A 1×1 convolution is a per-pixel linear map over channels — i.e. a plain matrix
multiply. The EasyOCR pipeline can run a **1×1, stride-1, no-padding** conv
either through `ggml_conv_2d` (im2col → GEMM) or a direct `ggml_mul_mat` that
skips the im2col lowering and its materialised buffer. This mainly affects the
CRAFT detector's 1×1 convs (the `upconv*.conv.0` legs, `basenet.slice5.2`, and
`conv_cls.6/.8`).

Skipping im2col helps GPU GEMM backends but adds permute/cont overhead that does
not pay off on CPU, so the default is **backend-aware**, resolved once at
model-load time (mirrors the F16 kernel decision):

| Resolved backend | 1×1 conv default |
|---|---|
| GPU / accelerator (NVIDIA Vulkan, Apple Metal, Mali Vulkan) | **`mul_mat`** (~−19% total / −43% detection on NVIDIA, ~−10% on Metal, ~neutral on Mali — output verified identical) |
| **Adreno** on **Vulkan** | **`conv_2d`** — Adreno's Vulkan compute is numerically fragile (and is already auto-skipped to CPU). Keyed on the backend API, so the Adreno-**OpenCL** path is not affected and follows the GPU `mul_mat` default. |
| Any CPU (x86, Apple-Silicon, non-Apple ARM) | **`conv_2d`** (`mul_mat` is neutral-to-slower there) |

Two env vars override the default (read once at model load; only the exact value
`1` applies; `CONV2D` wins if both are set):

| Env var | Effect |
|---|---|
| `OCR_GGML_CONV1X1_MULMAT=1` | force the `mul_mat` path on every backend |
| `OCR_GGML_CONV1X1_CONV2D=1` | force the `ggml_conv_2d` path on every backend |

These are useful for A/B-benchmarking the two paths or as an escape hatch if a
backend's `mul_mat` path ever misbehaves. They do not affect the DocTR pipeline.

### Direct conv path (backend-aware; `OCR_GGML_DIRECT_CONV` / `OCR_GGML_IM2COL_CONV`)

The non-pointwise (e.g. 3×3) convs can run either through `ggml_conv_2d`
(im2col → GEMM) or the fused `ggml_conv_2d_direct` (`GGML_OP_CONV_2D`). On the
**OpenCL** backend (Adreno) the im2col path rides a slow f16×f16 GEMV, so the
direct kernel is much faster there (the EasyOCR counterpart of the DocTR
`doctrConv2d` work). On CPU/Vulkan/Metal the im2col path is kept (direct is
~2× slower on Metal). The default is therefore **backend-aware**, resolved once
at model-load time:

| Resolved backend | non-1×1 conv default |
|---|---|
| OpenCL (Adreno) | **`ggml_conv_2d_direct`** |
| CPU / Vulkan / Metal | **`ggml_conv_2d`** (im2col) |

Two env vars override the default (read once at model load; `IM2COL` wins if both
are set):

| Env var | Effect |
|---|---|
| `OCR_GGML_DIRECT_CONV=1` | force `ggml_conv_2d_direct` on every backend |
| `OCR_GGML_IM2COL_CONV=1` | force the `ggml_conv_2d` (im2col) path on every backend |

> Note: `ggml_conv_2d_direct` is only implemented on some backends; forcing it
> on a backend without `GGML_OP_CONV_2D` will abort. It does not affect the
> DocTR pipeline.

If the im2col detection graph for an input does not fit the device (the
allocation fails, or on Metal it leaves no free working-set memory), EasyOCR
rebuilds that input size once with `ggml_conv_2d_direct`, when the backend
supports every op in it. This also applies under `OCR_GGML_IM2COL_CONV=1`. The
next input size starts from the default again. If the direct graph does not fit
either, detection fails with `ggml_gallocr_alloc_graph failed`; use
`backendDevice: 'cpu'` or a smaller `canvasSize`.

### DocTR direct conv path (backend-aware; `OCR_DOCTR_FUSED_CONV`)

The DocTR pipeline has its own counterpart of the switch above: its DBNet
detection and CRNN recognition graphs run their regular (non-depthwise)
convolutions either through `ggml_conv_2d` (im2col → GEMM) or the fused
`ggml_conv_2d_direct` (`GGML_OP_CONV_2D`). The default is **backend-aware**,
resolved at graph-build time from the compute backend:

| Resolved backend | DocTR regular-conv default |
|---|---|
| OpenCL (Adreno) / Vulkan (Mali) | **`ggml_conv_2d_direct`** (avoids the im2col path that is slow on those GPUs) |
| CPU / Metal | **`ggml_conv_2d`** (im2col — faster on the tuned Metal GEMM) |

`OCR_DOCTR_FUSED_CONV` overrides the default for A/B testing (read at
graph-build time; only the exact values `1` / `0` apply):

| Env var | Effect |
|---|---|
| `OCR_DOCTR_FUSED_CONV=1` | force `ggml_conv_2d_direct` on every backend |
| `OCR_DOCTR_FUSED_CONV=0` | force the `ggml_conv_2d` (im2col) path on every backend |

Depthwise convolutions always use `ggml_conv_2d_dw_direct` regardless of
this setting, and the EasyOCR pipeline is unaffected (it has its own
`OCR_GGML_DIRECT_CONV` / `OCR_GGML_IM2COL_CONV` switches above).

### Conv bias broadcast (`OCR_GGML_CRAFT_BIAS_REPEAT`)

Each convolution adds a per-output-channel bias. By default the EasyOCR
pipeline adds the `[OC]` bias via `ggml_add`'s implicit broadcast
(`ggml_add(x, bias_reshaped[1,1,OC,1])`), so the `[W,H,OC,N]` activation never
has to materialise a full repeated copy of the bias — a small memory/op saving
on every conv. This is numerically identical to the older `ggml_repeat` path
(`ggml_add` broadcasts its second operand on CPU/Vulkan/Metal; verified equal on
all three and ~8-15% faster on CPU).

Set `OCR_GGML_CRAFT_BIAS_REPEAT=1` to fall back to the legacy `ggml_repeat`
broadcast — an escape hatch to recover without a code change if a backend's
broadcast-add ever misbehaves (read once at graph-build time; only the exact
value `1` enables it). It does not affect the DocTR pipeline.

### CRNN recognizer bias broadcast (`OCR_GGML_CRNN_BIAS_REPEAT`)

The EasyOCR **recognizer** applies the same broadcast to its sequence biases:
the BiLSTM `Linear` and the final `Prediction` add their `[F]` bias via
`ggml_add`'s implicit broadcast over the `(T, N)` axes, instead of materialising
a full `[F, T, N]` `ggml_repeat` copy. Numerically identical to the legacy path.

Set `OCR_GGML_CRNN_BIAS_REPEAT=1` to fall back to the legacy `ggml_repeat`
broadcast — the recognizer-side counterpart of `OCR_GGML_CRAFT_BIAS_REPEAT`
(read once at graph-build time; only the exact value `1` enables it). It does
not affect the DocTR pipeline.

### `run(input)` shape

```ts
{
  path: string,                    // JPEG / PNG / BMP file
  options?: {
    paragraph?: boolean,           // merge nearby boxes
    boxMarginMultiplier?: number,  // padding around boxes
    rotationAngles?: number[]      // override defaults for this call
  }
}
```

Output rows (delivered via `response.onUpdate`):

```ts
type InferredText = [
  [[number, number], [number, number], [number, number], [number, number]],  // 4-point box
  string,                                                                    // text
  number                                                                     // confidence [0..1]
]
```

This is byte-for-byte the same shape `@qvac/ocr-onnx` returns.

### Stats (when `opts.stats=true`)

```ts
{
  totalTime: number,        // seconds
  detectionTime: number,    // seconds (CRAFT inference)
  recognitionTime: number,  // seconds (CRNN inference)
  numBoxes: number,         // total boxes (aligned + unaligned)
  backendIsGpu: number      // 1 if inference ran on a GPU (Vulkan / Metal / OpenCL) device, else 0
}
```

## Models

The addon consumes GGUF weight files. Each pipeline expects its own
detector + recognizer pair:

### EasyOCR pipeline (`pipelineType: 'easyocr'`)

| GGUF | Role |
|---|---|
| `craft_mlt_25k.gguf` / `*_q8_0.gguf` / `*_q4_k.gguf` | CRAFT detector |
| `english_g2.gguf` / `*_q8_0.gguf` / `*_q4_k.gguf` | English recognizer (gen-2) |
| `latin_g2.gguf` | Latin-script recognizer (gen-2; fr/de/it/es/pt/…) |

Produce these from EasyOCR PyTorch `.pth` checkpoints with the converter
that ships in this package (`scripts/pth_to_gguf.py`, wrapped by
`scripts/convert-model.sh` — full usage in
[`scripts/README.md`](./scripts/README.md)):

```bash
npm run setup:venv       # one-time: provision ./venv (torch, easyocr, gguf, numpy)
npm run convert-model -- \
    ~/.EasyOCR/model/english_g2.pth \
    models/english_g2.q8_0.gguf \
    --quantize Q8_0
```

This first release ships the **gen-2 recognizer family only** (English /
Latin). Other language groups (Arabic, Bengali, Cyrillic, Devanagari, CJK)
will land as GGUFs are produced.

### Doctr pipeline (`pipelineType: 'doctr'`)

| GGUF | Role |
|---|---|
| `db_mobilenet_v3_large.gguf` | DBNet detector (MobileNetV3-Large backbone) |
| `crnn_mobilenet_v3_small.gguf` | doctr recognizer (MobileNetV3-Small backbone) |

Doctr is language-agnostic: it recognises any Latin-script text the
underlying CRNN was trained on, so it ignores `langList`, `magRatio` and
the contrast-retry / rotation knobs.

### Registry-hosted models (`@qvac/inference`)

The QVAC model registry hosts ready-made GGUFs for both pipelines, and the
[`@qvac/inference`](../inference) package consumes this addon through its
`ggml-ocr` engine plugin — it downloads the registry weights and drives
`OcrGgml` for you:

| Registry constant | File | Role |
|---|---|---|
| `OCR_CRAFT` | `craft_mlt_25k.gguf` | EasyOCR CRAFT detector |
| `OCR_LATIN` | `latin_g2.gguf` | EasyOCR Latin recognizer (gen-2) |
| `OCR_DOCTR_DETECTOR` | `db_mobilenet_v3_large.gguf` | Doctr DBNet detector |
| `OCR_DOCTR_RECOGNIZER` | `crnn_mobilenet_v3_small.gguf` | Doctr CRNN recognizer |

```js
import { registerPlugin, loadModel, ocr, unloadModel, OCR_LATIN } from '@qvac/inference'
import { ocrPlugin } from '@qvac/inference/ggml-ocr/plugin'

registerPlugin(ocrPlugin)

const modelId = await loadModel({
  modelSrc: OCR_LATIN,
  modelConfig: { langList: ['en'] }
})
const { blocks } = ocr({ modelId, image: '/abs/path/photo.jpg' })
for (const block of await blocks) console.log(block.text)
await unloadModel({ modelId, autoClose: true })
```

See [`packages/inference/examples/ocr.ts`](../inference/examples/ocr.ts)
for the full runnable example. Direct use of this addon (paths to local
GGUF files, as in [Usage](#usage)) stays fully supported.

### CI distribution

CI pulls pinned snapshots of both the EasyOCR and Doctr GGUFs from S3
(see [`.github/workflows/integration-test-ocr-ggml.yml`](../../.github/workflows/integration-test-ocr-ggml.yml))
and exposes them to the integration suite via the
`OCR_GGML_DETECTOR` + `OCR_GGML_RECOGNIZER` env vars (EasyOCR) and
`OCR_GGML_DOCTR_DETECTOR` + `OCR_GGML_DOCTR_RECOGNIZER` env vars
(Doctr). Both pipelines are exercised end-to-end on every PR.

## CLI

A development-time CLI ships at the package root, `ocr-ggml-cli`, modelled
on `@qvac/translation-nmtcpp`'s `nmt-cli`. It is **not** included in the
npm artifact (same convention as `nmt-cli`); run it directly from the
repository checkout:

```bash
# Default: OCR samples/english.png with bundled English weights (easyocr)
bare ocr-ggml-cli

# Doctr pipeline (DBNet detector + doctr recognizer)
bare ocr-ggml-cli --pipeline-type doctr \
                  --detector models/db_mobilenet_v3_large.gguf \
                  --recognizer models/crnn_mobilenet_v3_small.gguf \
                  --image /tmp/photo.jpg

# Detail mode (index + confidence + box per recognised line)
bare ocr-ggml-cli --detail 1

# JSON output (matches EasyOCR Python's readtext shape)
bare ocr-ggml-cli --output-format json | jq .

# Custom image + Q8_0 quantized EasyOCR models
bare ocr-ggml-cli --image /tmp/photo.jpg \
                  --detector models/craft_mlt_25k_q8_0.gguf \
                  --recognizer models/english_g2_q8_0.gguf

# Force a specific CPU thread count, with verbose C++ logs
bare ocr-ggml-cli --n-threads 8 --verbose

# Show help / version
bare ocr-ggml-cli --help
bare ocr-ggml-cli --version
```

The CLI is functionally equivalent to upstream `EasyOcr-ggml`'s `ocr-cli`
binary — same flag surface (`--image`, `--detector`, `--recognizer`,
`--lang`, `--paragraph`, `--mag-ratio`, `--detail`, `--output-format`,
`--n-threads`) plus `--pipeline-type {easyocr,doctr}` for the second
pipeline, and the `nmt-cli` ergonomics (env-var fallbacks
`OCR_GGML_{IMAGE,DETECTOR,RECOGNIZER,PIPELINE_TYPE}`, `-h/--help`,
`-v/--version`, `--verbose` for C++ log forwarding). One deliberate
omission for v1: `--debug-png` (annotated overlay) — print boxes via
`--detail 1` or `--output-format json` and render externally instead.

## Scripts

| Script | Purpose |
|---|---|
| [`scripts/check_ggml_backends.sh`](./scripts/check_ggml_backends.sh) | Probe shipped ggml backends + BLAS/Vulkan/OpenCL paths in the installed `@qvac/fabric` runtime |
| [`scripts/pth_to_gguf.py`](./scripts/pth_to_gguf.py) | Weight converter: EasyOCR PyTorch `.pth` → `.gguf` (optionally `Q8_0` / `Q4_K` quantized) |
| [`scripts/convert-model.sh`](./scripts/convert-model.sh) | Wrapper around the converter (`npm run convert-model`) — venv discovery, sanity checks |
| [`scripts/setup-venv.sh`](./scripts/setup-venv.sh) | One-time provisioning of the converter venv (`npm run setup:venv`) |

Full usage in [`scripts/README.md`](./scripts/README.md).

## Testing

```bash
npm run lint
npm run test:unit          # JS unit tests (no models required)
npm run test:integration   # end-to-end smoke; soft-skips when models absent
npm run test:cpp           # C++ GoogleTest (BUILD_TESTING=ON)
```

The integration smoke test reads the following env vars and runs each
case only when the corresponding GGUFs are present on disk:

| Env var | Pipeline | Required for which test |
|---|---|---|
| `OCR_GGML_DETECTOR` | EasyOCR | EasyOCR case |
| `OCR_GGML_RECOGNIZER` | EasyOCR | EasyOCR case (CI uses `latin_g2.gguf`) |
| `OCR_GGML_DOCTR_DETECTOR` | Doctr | Doctr case |
| `OCR_GGML_DOCTR_RECOGNIZER` | Doctr | Doctr case |
| `OCR_GGML_IMAGE` | — | overrides the default sample image |
| `OCR_GGML_BACKEND` | — | manual ggml backend override for the whole suite: `cpu`, `vulkan`, `metal` or `opencl` (otherwise auto-detected, see below) |

CI sets these automatically; locally you can:

```bash
OCR_GGML_DETECTOR=$PWD/models/craft_mlt_25k.gguf \
OCR_GGML_RECOGNIZER=$PWD/models/latin_g2.gguf \
npm run test:integration
```

### Image decoder fuzzing (Linux)

The encoded-image and raw-bitmap fuzz properties run without OCR models or
linking the Fabric runtime, with full ASan and LeakSanitizer enabled.

```bash
npm run fuzz             # Build and run bounded properties and regression seeds
npm run fuzz:build       # Build bounded mode only
npm run fuzz:run         # Test the runner and run an existing bounded build
npm run fuzz:continuous -- --fuzz_for 30m
npm run fuzz:continuous -- OcrDecodeImageFuzz.RawNeverCrashes --fuzz_for=30m
```

Use the repository's locked Bare toolchain and vcpkg setup, as for C++ tests.
Fuzz-only builds configure `BUILD_FUZZING=ON` and `BUILD_TESTING=OFF` in `build/`.
`fuzz:build:continuous` builds coverage-guided mode without running it; continuous
runs continue until interrupted unless `--fuzz_for` sets a duration. Put a custom
property selector before binary flags. Both `--flag=value` and `--flag value`
are forwarded; a second `--` after npm's separator passes all remaining arguments
unchanged to the binary.

Shared Linux C++ CI runs the existing unit tests first, then builds and runs the
bounded fuzz target. Re-run `test:cpp:build` to switch the tree back to unit-test
mode after fuzzing, or `build:native` to rebuild and install the native addon. Both
commands explicitly reset `BUILD_FUZZING=OFF`. See [Native Addon Fuzz Testing](../../docs/architecture/ADDON-FUZZING.md).

### Running the suite on Vulkan (GPU)

The harness **auto-detects** the backend. When the package ships a
`ggml-vulkan` backend lib in `prebuilds/` (as the merged desktop CI prebuilds
do), the whole integration suite — every EasyOCR + DocTR case, with the same
expected-text / quality assertions as CPU — automatically runs through the
ggml Vulkan backend. This means the existing desktop `test-<platform>-<arch>`
integration job exercises Vulkan on the Vulkan-capable GPU runner (e.g.
`qvac-ubuntu2404-x64-gpu`) with no separate CI job.

On a host without a Vulkan-capable GPU (or without the `ggml-vulkan` backend
lib — e.g. local dev with unmerged prebuilds), the suite stays on CPU: when no
lib is present it never requests Vulkan, and when the lib is present but no GPU
is available the request transparently falls back to CPU. Either way the suite
still passes, and the recorded `execution_provider` reflects the backend
actually used (driven by the `backendIsGpu` stat), not the request.

`OCR_GGML_BACKEND` remains a manual override that takes precedence over
auto-detection — force the GPU path (or force CPU) with:

```bash
OCR_GGML_BACKEND=vulkan \
OCR_GGML_DETECTOR=$PWD/models/craft_mlt_25k.gguf \
OCR_GGML_RECOGNIZER=$PWD/models/latin_g2.gguf \
npm run test:integration
```

### Android Vulkan (mobile suite)

Android is the primary mobile Vulkan target, and the `android-arm64` prebuild
ships the Vulkan backend lib (`libqvac-ggml-vulkan.so`). The mobile suite runs
on AWS Device Farm (see `test/mobile/test-groups.json`), where the harness
defaults to **CPU** — so a dedicated test,
[`test/integration/android-vulkan.test.js`](./test/integration/android-vulkan.test.js)
(`runAndroidVulkanTest`, in the `android` → `regularB` shard), explicitly
requests `backendDevice: 'vulkan'`. It asserts the addon either runs on a
Vulkan device or reports an explicit CPU fallback, **and** — whichever backend
is resolved — that the OCR output is correct (an accuracy gate, not just an
"it executed" check). The test runs only on Android and is a clean skip on
desktop and iOS (iOS has no Vulkan).

> **Adreno caveat.** Adreno Vulkan is numerically broken (cos-sim ~0.73 vs
> reference on Adreno 830 / Galaxy S25, while Mali / Metal / NVIDIA sit above
> 0.999 — see `vla-ggml`). `OcrBackendSelection` therefore **auto-skips Adreno
> GPUs for Vulkan** and falls back to CPU (an explicit `gpuDevice` index still
> overrides this to force an Adreno device on purpose). The accuracy gate above
> is the backstop that catches a numerically-broken Vulkan device that slips
> through.

### Android OpenCL (mobile suite)

OpenCL is Adreno's sound GPU path (the inverse of the Vulkan Adreno guard above),
and the `android-arm64` prebuild ships the OpenCL backend lib
(`libqvac-ggml-opencl.so`). Two tests exercise it:

- [`test/integration/android-opencl.test.js`](./test/integration/android-opencl.test.js)
  (`runAndroidOpenclTest`, `android` → `regularB` shard) requests
  `backendDevice: 'opencl'` on real Device Farm devices and asserts the addon
  either runs on an OpenCL device **or** reports an explicit CPU fallback —
  with a correctness (accuracy) gate either way. Android-only; clean skip on
  desktop and iOS.
- [`test/integration/opencl-backend.test.js`](./test/integration/opencl-backend.test.js)
  (`runOpenclBackendTest`) covers the desktop opt-in path and skips cleanly on
  any host that did not ship a `libggml-opencl` backend lib.

Because the OCR vision ops are now implemented on OpenCL, an Adreno device that
ships the OpenCL backend lib resolves `'opencl'` to the **GPU** and runs both
pipelines on-device (rather than falling back to CPU).

### CPU-vs-Vulkan benchmark

The `Benchmark Performance (OCR-GGML)` workflow reuses the integration suites,
which already record **both** a Vulkan (`[GPU]`) and a forced-CPU (`[CPU]`) pass
for each test on a GPU host (`runOcrComparison` / `runDoctrComparison`, tagged
via the `backendIsGpu` stat). The shared perf-report aggregator
(`scripts/perf-report/aggregate.js`) pairs those rows per device + test and
renders a **"CPU → Vulkan Speedup"** section (markdown + HTML) showing
`speedup = CPU mean / Vulkan mean` for total / detection / recognition time.
The section only appears when a test ran on both backends, so non-GPU runs are
unaffected.

On mobile, Android attempts a GPU pass per device family: **Mali** devices
(e.g. Pixel) run on **Vulkan**, while **Adreno** devices — auto-skipped on
Vulkan — run the GPU pass on **OpenCL** instead, so both families fill the GPU
column (the harness probes the device once and picks Vulkan or OpenCL
accordingly). To compare **output quality** (not just speed) across backends,
the Python quality benchmark takes a `--backend` flag:

```bash
python benchmarks/quality_eval/benchmark_100.py \
  --pipeline easyocr \
  --detector models/craft_mlt_25k.gguf \
  --recognizer models/latin_g2.gguf \
  --backend vulkan   # cpu (default) | vulkan — falls back to CPU when unavailable
```

## Repository layout

```
packages/ocr-ggml/
├── package.json             # @qvac/ocr-ggml (bare addon)
├── CMakeLists.txt           # bare_module(ocr-ggml), Fabric headers + opencv4
├── vcpkg.json               # opencv4, inference-addon-cpp
├── vcpkg-configuration.json
├── ocr-ggml-cli             # dev-time CLI (mirrors nmt-cli), not shipped to npm
├── binding.js               # require.addon() entry
├── src/                     # TypeScript sources (index.ts, ocr-ggml.ts, addonLogging.ts, lib/error.ts)
├── index.{js,d.ts}          # generated public JS surface (OcrGgml class)
├── ocr-ggml.{js,d.ts}       # generated thin wrapper over the bare binding
├── addonLogging.{js,d.ts}   # generated setLogger / releaseLogger surface
├── lib/error.{js,d.ts}      # generated QvacErrorAddonOcrGgml + ERR_CODES
├── examples/                # runnable examples: quickstart.js, doctr.js, backend-device.js
├── samples/                 # sample fixture images (english.png)
├── benchmarks/              # quality / performance benchmarks
├── scripts/                 # converter + diagnostics (see scripts/README.md)
├── test/{unit,integration,mobile}
└── addon/src/
    ├── js-interface/binding.cpp    # BARE_MODULE entry
    ├── addon/AddonJs.hpp           # createInstance / runJob / output handler
    └── model-interface/
        ├── OcrTypes.hpp            # shared OcrInput/OcrConfig + PipelineMode enum
        ├── Pipeline.{hpp,cpp}      # unified IModel adapter (EasyOCR + DocTR via mode)
        ├── OcrBackendSelection.*   # CPU/Vulkan/Metal/OpenCL device resolution
        ├── OcrLazyInitializeBackend.*
        ├── easyocr/                # lifted EasyOCR code: craft, crnn, ops, gguf_loader + pipeline/ steps (lang, step_*)
        └── doctr/                  # DocTR DBNet/CRNN steps + MobileNetGraph
```

## Provenance

- **C++ pipeline + GGML graph code** lifted from
  [`tetherto/easy-ocr-ggml`](https://github.com/tetherto/easy-ocr-ggml)
  (Apache-2.0).
- **Build / addon plumbing** modelled on
  [`@qvac/translation-nmtcpp`](../translation-nmtcpp) (ggml from
  `@qvac/fabric`, `cmake-bare` + `cmake-vcpkg`, `inference-addon-cpp` base
  classes).
- **Public JS surface** modelled on `@qvac/ocr-onnx` (retired; git tag
  `ocr-onnx-v0.7.2`) so callers can swap engines transparently.

## License

Apache-2.0 (matches upstream EasyOCR, `EasyOcr-ggml`, `@qvac/ocr-onnx`, and
`@qvac/translation-nmtcpp`).
