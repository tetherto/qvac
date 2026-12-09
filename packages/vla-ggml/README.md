# @qvac/vla-ggml

**Technology Stack:** C++20, CMake, vcpkg, Bare Runtime, ggml
**Package Type:** Native Bare addon

A vision-language-action (VLA) inference addon for the Bare runtime, running
[SmolVLA](https://huggingface.co/HuggingFaceVLA/smolvla_libero), Physical
Intelligence [π₀.₅](https://www.physicalintelligence.company/blog/pi05),
NVIDIA [GR00T N1.7](https://huggingface.co/nvidia/GR00T-N1.7-3B), and Ai2
[MolmoAct2](https://huggingface.co/allenai/MolmoAct2) on ggml. Given
camera frames and a natural-language instruction, it produces a chunk of robot
actions ready to dispatch to a manipulator. The model architecture is selected
automatically from the GGUF `general.architecture` key, so the same `VlaModel`
API serves all of them.

## Key Features

- **Four VLA architectures on ggml**: *SmolVLA* (SigLIP-B/16 vision encoder,
  SmolLM2 language tower, action expert, 10-step flow-matching ODE), *π₀.₅*
  (SigLIP vision + PaliGemma/Gemma-1 VLM + action expert, same flow-matching
  ODE), *GR00T N1.7* (Qwen3-VL backbone + VL-fusion + a 32-layer
  AlternateVLDiT action head driven by a Euler flow-matching loop), and
  *MolmoAct2* (SigLIP-class vision tower + Qwen3-shaped language model +
  flow-matching action expert, with an optional depth-reasoning Think
  variant). The polymorphic `IVlaModel` interface dispatches on the GGUF
  `general.architecture` key; legacy weights without the key load as SmolVLA.
  Every sub-graph of SmolVLA, π₀.₅ and GR00T is parity-tested against a
  PyTorch reference at cos > 0.999. For MolmoAct2, CI stages the f16 base
  GGUF and gates every stage at cos >= 0.99 and the end-to-end action chunk
  at cos >= 0.999 and max abs error 0.02 in normalised units; Think is
  parity-tested by hand, not in CI.
- **Cross-platform GPU acceleration** — Vulkan on Linux/Windows/Android-Mali,
  Metal on Apple, OpenCL on Adreno 800+, CPU fallback everywhere else under
  `'auto'`. On Adreno the backend selector picks OpenCL (the path
  Qualcomm/qvac-fabric actively maintain) and skips Vulkan because the Adreno
  Vulkan driver produces numerically incorrect ggml output; older Adreno
  (< 800) falls back to CPU under `'auto'` and fails `load()` with a named
  backend. See `addon/src/utils/BackendSelection.cpp`.
- **Q8_0-quantized vision encoder** — vision-tower linear weights ship as Q8_0
  (~4× smaller than F32) with no measurable task-accuracy loss on LIBERO
  closed-loop eval. Other towers stay F32.
- **Bare async API** — model loading and inference run off the JS event loop.

## Models

Both architectures ship as a single unified GGUF (vision tower, language
model, action expert, and flow-matching projections in one file) and are
loaded through the same `VlaModel` API; `getVlaHparams()` reports the
per-architecture shape so callers can adapt.

| Model | GGUF `general.architecture` | Cameras | Robot state | Default fixture |
|---|---|---|---|---|
| **SmolVLA** | `smolvla` (or no key — legacy) | 2 | continuous (`state` Float32Array) | `HuggingFaceVLA/smolvla_libero`, ~1.9 GB |
| **π₀.₅** | `pi05` | 3 | discrete — encoded as text in the prompt (`state` arg ignored) | `pi05_base.gguf` |
| **GR00T N1.7** | `groot` | per embodiment (LIBERO 2, DROID 4) | continuous (`state` Float32Array) | `groot-q8_vf16.gguf`, ~3.76 GB |
| **MolmoAct2** | `molmoact2` | 1 up to the norm tag's count (`franka_droid` 3) | discrete, written into the prompt (`state` arg ignored) | `molmoact2-f16.gguf`, ~10.5 GB |

For π₀.₅ the prompt is **not** just the instruction: following the openpi /
PaliGemma-VLA convention, the caller builds a templated prompt
(`Task: <instruction>, State: <state>;\nAction:`) where the quantile-normalised
robot state is discretised and rendered as text into the `State:` segment, then
tokenises the whole string. That token array is passed as the usual
`tokens`/`mask` input; the addon's separate `state` argument is **ignored** for
π₀.₅ (pass an empty `Float32Array`). SmolVLA, by contrast, takes the instruction
as the prompt and the robot state as the continuous `state` vector. For
converting LeRobot / openpi π₀.₅ checkpoints to GGUF and the quantization
profiles, see [`scripts/README-pi05-converter.md`](./scripts/README-pi05-converter.md).

GR00T N1.7 takes the instruction as the prompt and the robot state as the
continuous `state` vector (like SmolVLA), and is **multi-embodiment**: a single
GGUF can carry many embodiments, one of which is active at a time. Name the one
you want in `config.embodiment` — a tag string, its numeric `cat_id`, or
`{ tag | catId, numCameras }`. Omitting it selects the GGUF's own default
embodiment, and is a no-op for single-embodiment or non-GR00T GGUFs; naming one
explicitly on a SmolVLA or π₀.₅ GGUF is rejected rather than ignored, since a
caller who asked for an embodiment by name has almost certainly pointed `files`
at the wrong model. The number
of cameras follows the selected embodiment (LIBERO 2, DROID 4), so read
`hparams.numCameras` after `load()` rather than hard-coding it;
`hparams.selectedEmbodimentTag` / `hparams.selectedEmbodimentCatId` report what
was resolved — on every GR00T GGUF, including a single-embodiment one, which
reports its baked tag and still rejects `setEmbodiment()`. Neither field is a
"can this switch" check. Many tags share one `cat_id` — all `oxe_droid_*` are 24 — so an
id-based selection reports that id's canonical tag, which may be a different
alias than the one you would have passed; the id is the stable identity.

```js
new VlaModel({ files, config: { embodiment: 'libero_sim' } })     // by tag
new VlaModel({ files, config: { embodiment: 24 } })               // by cat_id
new VlaModel({ files, config: { embodiment: { catId: 3, numCameras: 2 } } })
```

`numCameras` overrides the camera count stored in the GGUF for that embodiment.
It is **required** for an embodiment the GGUF has no count for: `num_cameras` is a
data-config property that isn't in the checkpoint, so a ship set can contain rows
whose view count was unknown at conversion time. Those rows are still selectable
— just not without being told the count, because inheriting another embodiment's
count would build the wrong image-token layout and infer silently wrong. (The
converter's `--embodiment-cameras TAG=N` can stamp counts into the GGUF instead.)

A loaded model can switch embodiments without reloading, taking the same
selector:

```js
const hparams = await model.setEmbodiment('oxe_droid_relative_eef_relative_joint')
console.log(hparams.numCameras, hparams.selectedEmbodimentTag) // 4, 'oxe_droid_...'
await model.setEmbodiment(24)                        // same embodiment, by id
await model.setEmbodiment({ catId: 3, numCameras: 2 })
```

Only that embodiment's weight rows are re-read (~20 MB); the vision tower,
backbone, VL fusion and DiT are shared and untouched. It resolves to the
refreshed hparams, and later `run()` calls must pass `hparams.numCameras` images.
It rejects an unknown tag or cat_id, one not stored in this GGUF, an embodiment
with no known camera count and no `numCameras`, and single-embodiment models,
leaving the active embodiment in place. It also rejects a switch while an
inference is dispatched but not yet awaited: `run()` returns as soon as the job
reaches the worker, so switching in that window would infer on the new
embodiment's weights against input validated against the old `numCameras`. Await
the response first. For the converter (`--embodiments` /
`--default-embodiment` / `--embodiment-cameras`), the `groot.embodiment.*` GGUF
metadata, and the quantization profiles, see
[`scripts/README-groot-converter.md`](./scripts/README-groot-converter.md#multi-embodiment).

MolmoAct2 is a SigLIP-class vision tower, a Qwen3-shaped language model and a
flow-matching action expert. `hparams.architecture` is `'molmoact2'`. One GGUF
carries several robots as **norm tags** (`franka_droid` is the default), each
with its own action shape and statistics. Pick one with `config.embodiment` or
`setEmbodiment`, by tag only:

```js
new VlaModel({ files, config: { embodiment: 'widowx_bridge' } })
new VlaModel({ files, config: { embodiment: { tag: 'so100_so101_molmoact2', numCameras: 2 } } })
await model.setEmbodiment('franka_droid')
```

A numeric `cat_id`, an unknown tag, or a tag that stores no camera count and
gets no `numCameras` (`so100_so101_molmoact2` in the base checkpoint) rejects
with `INVALID_CONFIG`. `hparams.selectedEmbodimentTag` reports the active tag,
and `chunkSize`, `actionDim` and `numCameras` follow it.

Its inputs:

- `images`: 1 to `hparams.numCameras` patch buffers, each
  `hparams.imagePatchElems` floats (729 patches of 588). Build one per camera
  with `preprocessMolmoAct2Image(rgbBytes, width, height)`, which stretches the
  frame to 378x378 (bilinear, no letterbox), maps it to `[-1, 1]` and cuts it
  into 14x14 patches, as the checkpoint's image processor does.
  `imgWidth`/`imgHeight` are `hparams.visionImageSize` (378).
- `tokens`: the full prompt, tokenised by the caller with the checkpoint's
  tokenizer; `mask` is the same length and not read. The prompt has one
  `Image n<im_start><im_patch>x196<im_end>` block per camera, then the chat turn
  with the task, the setup, the robot state and the control mode. The state is
  quantile-normalised and written as 256-bin `<state_k>` tokens, so the `state`
  argument is ignored (pass an empty `Float32Array`). The exact template and the
  token ids are in
  [`scripts/README-molmoact2-converter.md`](./scripts/README-molmoact2-converter.md).
- The number of image blocks in the prompt must equal `images.length`. A
  mismatch fails the run with `INFERENCE_FAILED` and a message naming both
  counts; more images than `numCameras` is `INVALID_INPUT`.
- `noise`: exactly `hparams.chunkSize * hparams.maxActionDim` floats, the start
  of the flow. The model has no sampler of its own.

`actions` comes back unnormalised, `n_action_steps x actionDim` row-major (15x8
for `franka_droid`).

**MolmoAct2-Think** is the same model with depth reasoning: before the actions,
`run()` decodes a depth map as text tokens and the action expert reads it too.
A Think GGUF sets `hparams.depthReasoning` to `true`; other models leave the key
out. Inputs and outputs are as above. After awaiting a run, read the map with
`model.lastDepthBins()`:

```js
const { actions, stats } = await (await model.run(input)).await()
if (model.hparams.depthReasoning) {
  const bins = model.lastDepthBins() // Int32Array, one depth code per cell
  console.log(bins.length, stats.depth_ms)
}
```

`lastDepthBins()` returns an `Int32Array` with one code per depth cell,
row-major over the depth grid (100 codes, each in `0..127`, for the released
checkpoint). It is empty before the first run and after a run that failed,
and replaced by each later run.
It returns `null` on a model without depth reasoning or before `load()`.
`stats.depth_ms` is the time spent decoding the depth tokens (0 on other
models). The converter writes the extra Think tensors and keys on its own, see
[`scripts/README-molmoact2-converter.md`](./scripts/README-molmoact2-converter.md).

Adaptive depth is on by default, as the checkpoint recommends: the reference
`predict_action` with `enable_adaptive_depth=True`. To use it, pass the first
camera's RGB frame as `depthImage`, and from the second run of a stream on,
the previous run's `model.lastDepthCache()` as `depthCache`. The run then
compares the frame with the cached one cell by cell over the depth grid and
decodes only the depth codes of the cells that changed; the other cells reuse
the cached codes, so `stats.depth_ms` drops with the share of the scene that
stayed still. The cache belongs to the caller: keep one per camera stream,
and start a stream with no cache.

```js
let cache = null // one per camera stream
for (const frame of stream) {
  const input = {
    images: [preprocessMolmoAct2Image(frame.agentview, 256, 256), wrist],
    depthImage: { pixels: frame.agentview, width: 256, height: 256 },
    depthCache: cache,
    tokens, mask, state: new Float32Array(0), noise
  }
  const { actions } = await (await model.run(input)).await()
  cache = model.lastDepthCache() // { image, depthBins }, null if the run failed
}
```

Without `depthImage` every cell is decoded and `lastDepthCache()` is `null`.
`adaptiveDepth: false` decodes the whole depth map greedily on every run, the
reference's `enable_adaptive_depth=False`. A cell counts as changed when the
cosine similarity of its pixels, after both frames are resized to 320x320 as
the reference does, is below 0.996. `depthCache` needs `depthImage`, and its
`depthBins` must hold `hparams.depthCodes` codes; otherwise the run is
`INVALID_INPUT`. These inputs are `INVALID_INPUT` on a model without depth
reasoning.

Only checkpoints with a per-layer depth gate convert, such as MolmoAct2-Think-LIBERO; the base
MolmoAct2-Think checkpoint (`action_expert_depth_gate=false`) is rejected by
the converter.

## Installation

```bash
npm install @qvac/vla-ggml
```

The package ships prebuilt native binaries for linux-x64, linux-arm64,
darwin-arm64, darwin-x64, ios-arm64 (+ simulator), android-arm64, and
win32-x64. No build step required for consumers.

## Usage

```js
const { VlaModel, preprocessImage, padState } = require('@qvac/vla-ggml')

const model = new VlaModel({
  files: { model: ['/path/to/smolvla-libero-vision-q8.gguf'] },
  opts: { stats: true } // populate per-stage timings on the response
})
await model.load() // backend defaults to 'auto' (GPU when available, CPU otherwise)

const { hparams } = model
const size = hparams.visionImageSize // 512

// Note: `imgWidth` and `imgHeight` passed to `model.run` MUST equal
// `hparams.visionImageSize`. Resize / letterbox up front with
// `preprocessImage(..., { size })`; the addon rejects mismatches.
const front = preprocessImage(frontPixels, frontW, frontH, { size })
const wrist = preprocessImage(wristPixels, wristW, wristH, { size })

const tokens = new Int32Array(hparams.tokenizerMaxLength)
const mask = new Uint8Array(hparams.tokenizerMaxLength)
// ... tokenize the instruction with SmolVLM2 tokenizer (consumer-side) ...

const state = padState(robotEefAndGripperState, hparams.maxStateDim)
const noise = new Float32Array(hparams.chunkSize * hparams.maxActionDim)
crypto.getRandomValues(new Uint8Array(noise.buffer)) // or your seeded prior

const response = await model.run({
  images: [front, wrist],
  imgWidth: size,
  imgHeight: size,
  state,
  tokens,
  mask,
  noise
})
const { actions, stats } = await response.await()
// actions: Float32Array, length = chunkSize * actionDim (50 × 7 by default)
```

The example above is SmolVLA (2 cameras, continuous `state` vector). π₀.₅ takes
1 to `hparams.numCameras` images, positionally the leading cameras, and ignores
the `state` argument — the caller instead encodes robot state as text inside
the prompt (`Task: …, State: …;\nAction:`) before tokenising (see
[Models](#models)). A checkpoint fine-tuned with an empty camera slot, such as
`lerobot/pi05_libero_finetuned_v044` with its `empty_camera_0` third view,
runs by passing only the real views. Check `hparams.numCameras` /
`hparams.stateInputMode` after `load()` rather than hard-coding the input shape.

## JavaScript API

| Export | What |
|---|---|
| `VlaModel` | Async model wrapper. Constructor takes `{ files, config?, logger?, opts? }`. `config.embodiment` (GR00T, and MolmoAct2 by tag) selects a row from a multi-embodiment GGUF and takes the full `VlaEmbodimentSelector`: a tag string, a numeric `cat_id` (`0..31`), or `{ tag \| catId, numCameras }` where `numCameras` overrides the stored view count (`''` / omitted = GGUF default). Call `await model.load({ backend? })` then `await (await model.run(input)).await()`. `await model.setEmbodiment(selector)` takes the same shape, switches embodiment on a loaded GR00T or MolmoAct2 model and returns the refreshed hparams. |
| `preprocessImage(pixels, w, h, { size, layout, scale })` | Resize + letterbox + normalize a camera frame to `(3, size, size)` Float32 in `[-1, 1]`. `scale` accepts `1` (already 0..1), `1/255` (input is 0..255), or `'auto'` (default heuristic). |
| `padState(state, targetDim)` | Zero-pad a robot-state vector to the model's `maxStateDim`. |
| `preprocessMolmoAct2Image(pixels, w, h)` | Turn one RGB `Uint8Array` frame (`h x w x 3`) into a MolmoAct2 patch buffer: stretch to 378x378, normalize to `[-1, 1]`, patchify to `729 x 588`. |
| `MOLMOACT2_IMAGE_SIZE`, `MOLMOACT2_PATCH_SIZE` | MolmoAct2 input image side (378) and vision patch side (14), the sizes `preprocessMolmoAct2Image` uses. |
| `model.lastDepthBins()` | MolmoAct2-Think only: the depth map the last `run()` decoded, an `Int32Array` of depth codes. Empty before the first run and after a failed run, `null` on other models or before `load()`. |
| `model.lastDepthCache()` | MolmoAct2-Think only: `{ image, depthBins }`, the last run's `depthImage` and depth map, to pass as `depthCache` to the next run of the same camera stream. `null` when the last run had no `depthImage` or failed. |
Full TypeScript types in [`index.d.ts`](./index.d.ts).

## Backend Selection

The addon picks a GPU at load time when `backend: 'auto'` (the default).
Non-Adreno GPUs are accepted. On Adreno hardware:

- **Adreno >= 800 + OpenCL** is accepted (Qualcomm/qvac-fabric actively
  maintain this path; integration test asserts cos sim > 0.99 vs PyTorch
  on the LIBERO fixture).
- **Adreno >= 800 + Vulkan** is skipped — the Vulkan driver on Adreno 830
  produced cos sim ~0.73 vs PyTorch on the LIBERO fixture (vs ~0.999 on
  every other accepted Vulkan target), so any Adreno Vulkan device is
  rejected even when OpenCL isn't loaded.
- **Adreno < 800** is rejected (older Qualcomm OpenCL ICDs have incomplete
  OpenCL 3.0 support, kernel-compile failures on several ggml ops, and
  shared-memory OOMs).

Under `'auto'`, when no acceptable GPU is found the addon falls back to CPU;
to force CPU regardless, pass `backend: 'cpu'` to `load()`.

Among accepted devices the order is CUDA, then HIP/ROCm, then anything else
(Vulkan or Metal). CUDA ships as a dynamically loaded module alongside Vulkan
on Linux x64, Linux arm64, and Windows x64. Linux arm64 includes separate CUDA
13 and CUDA 12 modules for DGX Spark and Jetson. On Windows it needs a CUDA 13
install: the runtime DLLs are loaded from `%CUDA_PATH%\bin\x64`. If the CUDA module, driver, or runtime is missing, the
device never registers and selection simply continues down that order.

`backend` also takes a comma-separated GPU priority list, so
`backend: 'vulkan'` forces Vulkan on an NVIDIA machine and
`backend: 'cuda,vulkan'` states the default order explicitly. Accepted names
are `cuda`, `vulkan`, `metal`, `opencl`, `hip`, `rocm` and `sycl`. A name whose
device is absent is skipped and selection continues; an unrecognised name is
rejected. The Adreno rules above still apply, so an override can never
resurrect a device they rejected. Setting `CUDA_VISIBLE_DEVICES=-1` in the
environment is an equivalent way to force Vulkan without touching the config.

A GPU list never ends on CPU, unlike `'auto'`, unless it also names `auto`,
as in `'cuda,auto'`. A named family that is absent still falls through to
another accepted GPU, so `'cuda'` on a Mac runs on Metal; check
`model.backendName` after `load()` for the device in use. If the host has no
usable GPU at all, the backend fails to init, or the weights fail to load on
the device (Jetson Orin 8GB, `cudaMalloc` of the 3.7 GB weight buffer fails
with NvMap error 12), `load()` rejects with `FAILED_TO_LOAD_WEIGHTS` instead
of running on CPU at 50x the latency.

## Built With

- [qvac-lib-inference-addon-cpp](https://github.com/tetherto/qvac-lib-inference-addon-cpp) — foundational Bare-addon framework.
- [ggml](https://github.com/ggml-org/ggml) — tensor / inference primitives. We use raw ggml directly (not llama.cpp) because SmolVLA's flow-matching ODE and dual-VLM-with-expert architecture aren't representable in any existing higher-level wrapper.
- [SmolVLA](https://huggingface.co/HuggingFaceVLA/smolvla_libero) by LeRobot / HuggingFace — one of the two upstream model architectures.
- [SmolVLM2](https://huggingface.co/HuggingFaceTB/SmolVLM2-500M-Video-Instruct) by HuggingFaceTB — the underlying VLM SmolVLA's action expert attaches to.
- [π₀.₅](https://www.physicalintelligence.company/blog/pi05) by Physical Intelligence — the second supported architecture (SigLIP vision + PaliGemma/Gemma-1 VLM + action expert).

## Development

Build from source:

```bash
npm install
bare-make generate
bare-make build
bare-make install
```

Tests:

```bash
npm run test:unit          # brittle JS unit tests
npm run test:integration   # end-to-end with a real GGUF (set QVAC_VLA_MODEL)
npm run test:cpp           # GoogleTest C++ unit tests
```

LIBERO closed-loop simulation eval (PyTorch reference vs QVAC GGUF):
see [`sim/README.md`](./sim/README.md).

## License

@qvac/vla-ggml itself is Apache-2.0. Bundled third-party components are governed
by their respective licenses; see [`NOTICE`](./NOTICE).
