# Model fit assessment

`assessModelFit` answers one question before anything is downloaded: do these
models fit in this device's memory when loaded together? For every model it runs
the engine's own fitter, against the model where it is already on disk and
otherwise against the registry's weightless description of it, tens of KB, the
tensor list and the settings with no data section. Each fitter reports the memory
its load takes on each device. The SDK sums that memory per memory pool and
compares each total against the memory available in the pool, its free or
total memory minus a reserve. The engine's own fits-or-not answer is reported
and plays no part. It never downloads weights and never loads a model.

The answer is **advisory**. A model that does not fit may still load and run,
and a model that fits may still fail when other software takes memory first. It
does not reserve memory, choose a model for you, or make any claim about speed.
Only a load under `modelFit.policy: 'refuse'` acts on it.

## Usage

```typescript
import { assessModelFit, QWEN3_8B_INST_Q4_K_M, WHISPER_EN_SMALL_Q8_0 } from '@qvac/sdk'

const result = await assessModelFit({
  models: [
    {
      modelSrc: QWEN3_8B_INST_Q4_K_M,
      modelType: 'llamacpp-completion',
      modelConfig: { ctxSize: 8192 }
    },
    { modelSrc: WHISPER_EN_SMALL_Q8_0, modelType: 'whispercpp-transcription' }
  ]
})

if (result.verdict === 'does-not-fit') {
  // offer a smaller model, or a smaller context
}

for (const pool of result.pools) {
  console.log(pool.id, pool.usedBytes, pool.limitBytes)
}

for (const model of result.models) {
  console.log(model.status, model.engineStatus, model.devices)
}
```

### Each model is a load

A model takes the same parameters as `loadModel`: `modelSrc`, optional
`modelType`, and an optional `modelConfig`. `modelType` is inferred from
`modelSrc` when omitted. The engine's own plugin resolves that config, with the
same handling and the same artifact keys a real load gets, so the fitter reads
the settings the load would run with, and a compound load names its companion
files through `modelConfig` the way `loadModel` does.

Each source resolves to the registry's weightless description of the model, or
to the file itself where it is already on disk. Two fit-only fields describe a
workload the load does not carry: `transcriptionWorkload` for MOSS-Transcribe and
`ttsWorkload` for MOSS-TTS/TTSD and MOSS-SoundEffect.

### Settings

Two optional settings decide how fit is judged, per call or in the config's
`modelFit` group. A value on the call wins over the config, and the config over
the default.

- `strategy`: `use-free-memory` (default) measures against what is free right
  now; `use-total-memory` against all the memory the device has.
- `reserveBytes`: the memory to keep free in every pool, in bytes. Unset, each
  pool keeps the smaller of 1 GiB and 10% of its base figure
  (`defaultReserveBytes` in `src/schemas/model-fit-settings.ts`); 1 GiB is the
  margin llama.cpp keeps free on each device by default, so an unset reserve
  never holds back more than the llama.cpp planner leaves free. When set, the
  engine's load step hands the value to `createModel` and `fitRequest` as
  `reserveBytes`; the llama.cpp completion and rerank plugins pass it to the
  addon as `fit-target` in whole MiB, rounded up, under every policy, so the
  planner leaves the same memory free that the check holds back. Unset, they
  pass no `fit-target`. A completion config's own `fitTarget` is left as set.
  Embedding loads pin `gpuLayers`, so the planner does not place them. The
  diffusion engine places a load that is not pinned with its own fixed
  headroom and never sees the reserve.

`modelFit.stubBudgetMs` in the config, default 40000, bounds the registry fetch
of each model's description. The deprecated top-level keys `modelFitPolicy` and
`fitStubBudgetMs` still validate. The engine's `setConfig` moves them into
`modelFit` unless `modelFit` sets them, and logs a warning. A load's deprecated
`modelFitPolicy` is folded into `modelFit.policy` the same way in the engine's
load step, so it takes effect for every client.

## Result

```typescript
{
  verdict: 'fits' | 'does-not-fit' | 'unknown',
  settings: { strategy, reserveBytes? },
  pools: [{ id, unified, usedBytes, freeBytes?, totalBytes?, reserveBytes?, limitBytes? }],
  models: [
    {
      status: 'fits' | 'does-not-fit' | 'unknown',
      engineStatus: 'fits' | 'does-not-fit' | 'unknown',
      devices: [{ id, name, unified, usedBytes, freeBytes?, totalBytes? }],
      stats: { ctxSize, gpuLayers } | {}
    }
  ]
}
```

`verdict` is the answer for every model loaded together. `settings` holds the
settings it was judged with, after the call, the config and the defaults are
combined; `reserveBytes` is there only when the call or the config sets it.
`pools` holds the memory pools it was judged on: `host` for the host's memory,
and one pool per GPU with its own memory, keyed by the GPU's `id`. Each carries
what the set takes from it, the lowest free and total figures reported for it,
`reserveBytes`, the memory it keeps free, and `limitBytes`, the memory
available to the models there.

`models` holds one entry per model, in input order: the engine addon's
`assessFit` result. `status` is that model's verdict alone, `engineStatus` is the
engine's own answer, reported only, `devices` has one row
per device its load uses with the host last. For a llama.cpp model with a
verdict, `stats` holds the context size and GPU layers the load resolves to: the
ones the fitter settled on when it fits, the ones the load asked for when it does
not. It is empty for every other model. A model the SDK cannot size has
`status: 'unknown'`, no rows, empty `stats` and a `reason` saying why. A model
that does not fit also carries a `reason`, naming the pool, what it needs, and
how much more that is than it has available.

`unknown` means the SDK cannot say. Show it as "can't say", never as "no". It is
the answer for a load that would start but cannot be sized: an engine with no
fitter, a load the fitter cannot project, a model with no registry description
that is not on disk, or a device that reported no memory figure to judge
against.

A load that `loadModel` would refuse makes `assessModelFit` throw the same
error: no plugin for the model type, or a config the plugin's schema or
`resolveConfig` refuses. An engine fitter that cannot assess the load, such as a
model it cannot read or an engine that fails to run it, throws
`MODEL_FIT_REJECTED` with the underlying message. A companion file, such as a
projector, VAE or codec, does not load on its own and fails this way; assess the
model that loads it, with the companion in its `modelConfig`.

## How the verdict is reached

Each addon's `assessFit` returns its own verdict and one row per device its load
uses, with the fields `id`, `name`, `unified`, `usedBytes`, `freeBytes` and
`totalBytes`. A fit request that takes a `marginBytes` gets 0
(`FIT_MARGIN_BYTES` in `src/model-fit/margin.ts`), so the rows add no extra
headroom on top of an engine's internal reserves. `freeBytes` and `totalBytes`
are the device figures with no margin taken off, so the reserve is counted once,
in the limit. The addon's own verdict is kept as `engineStatus` and is not read
again.

Translation and OCR are the exception. Their rows charge a padded allowance, and
they answer `unknown` with no rows when only the allowance is short. Their fit
requests take the reserve in force as `marginBytes`, or 1 GiB when it is unset,
at least the reserve any pool keeps (`allowanceMarginBytes`). A load that fits
only by using the allowance's padding then stays `unknown`, and rows only come
back when the allowance fits within the check's limit.

`id` is the device's PCI bus ID where the backend reports one, and its name
otherwise, so the same GPU matches across addons built on different backends.
`unified` marks memory the host owns: the CPU, an integrated GPU, Apple's Metal
GPU, Android's OpenCL GPU, and any device that reports no memory of its own. The
host row comes last, and its free memory is what the OS would grant a new
allocation; on iOS it is the memory the app may still take.

The SDK groups the rows of every model into pools. Every unified row joins the
host pool; any other row joins the pool of its `id`. A pool's use is the sum of
its rows' `usedBytes`. Its free and total memory are the lowest figures reported
for it. A total of 0 counts as missing. A free figure of 0 counts when the row
reports its total: on iOS the addons cap free memory at what the app may still
take, which can be 0.

The memory available in each pool, `limitBytes`, is `max(0, base - reserve)`.
The base is the pool's free memory under `use-free-memory`, and its total
memory under `use-total-memory`. On iOS the base is always the free memory,
because the system ends an app that takes more than it is given. The reserve is
`reserveBytes` when set, the same in every pool, and otherwise
`min(1 GiB, floor(base × 10%))`, worked out per pool from its own base. A pool
with no figure for its base has no `reserveBytes` or `limitBytes`. The reserve
is taken once per pool, however many models share it.

The same rule gives each model's `status`, over its own rows, and the set's
`verdict`, over every row:

```text
any pool needs more than it has available       → does-not-fit
otherwise, no rows, any model unknown, or any
  pool with no base figure                      → unknown
otherwise                                       → fits
```

For a single model, `verdict` is that model's `status`. `does-not-fit` wins over
`unknown`: the use known so far is a lower bound, so a pool already short stays
short whatever an unknown model adds.

The engine judges each device apart, so a model whose rows share one pool, such
as a Metal GPU and the CPU drawing on the host's memory, can fit every device by
the engine's count and still need more than the pool has. Summing per pool
catches that even for one model.

## Supported surface

The fitter runs for `llamacpp-completion`, `llamacpp-embedding`,
`llamacpp-rerank`, `whispercpp-transcription`, `parakeet-transcription`,
`moss-transcribe`, `bci-whispercpp-transcription`, `tts-ggml`, `audiogen-ggml`,
`sdcpp-generation`, `ggml-ocr`, `nmtcpp-translation`, `ggml-classification`,
`ggml-image-embedding`, `ggml-stereo-depth`, `ggml-object-pose` and
`ggml-instance-segmentation`, on every platform the engine's addon is built for.

What each engine's rows cover:

- **llama.cpp completion and embedding**: model, context and compute memory on
  each device the model is assigned to, then the host. With `loadMode: 'mmap'`
  the host row leaves out the mapped weights, which the OS can evict. A CPU
  load, a LoRA adapter, a multimodal projector, or `fit` turned off is
  `unknown`.
- **llama.cpp rerank**: the embedding engine's rows, sized with the rerank
  load's own context setup. One pass scores the whole batch, so the context is
  the batch size. A CPU load is `unknown`, and a model the load would refuse,
  such as an embedding model, throws.
- **whisper, parakeet, MOSS-Transcribe, BCI and TTS**: the device and the host.
  A CPU load is one host row. Parakeet's Core ML diarizer bundles are host
  memory. The BCI host row includes the embedder, read from `bci-embedder.bin`
  beside the model or from the load's `embedderModelSrc`.
- **audiogen**: each device's peak across the pipeline phases, then the host.
- **diffusion**: the placement stable-diffusion.cpp measures, per device and for
  the host, for image generation, video, standalone `mode: 'upscale'` and
  `mode: 'world'`. A configured ESRGAN `upscaler` is fitted together with its
  model. A world load needs its `taehvModelSrc` and a pre-built `sceneSrc`, and
  `world.fitSteps` (default 100) sets how many walk steps the fit covers. For a
  load the engine can place only by moving modules between backends, the addon
  answers `does-not-fit` and its rows describe the placement it found; the
  check judges those rows like any other, so the answer can be `fits`. The
  engine plans with its own fixed headroom, 512 MiB, or 1 GiB on Windows with
  CUDA, not the reserve: when the reserve is larger, a card with just enough
  free memory gets every module and the check answers `does-not-fit`, while a
  card with a little less gets a module moved to the host and `fits`. A load
  pinned to one device, by `mainGpu`, a `device` of `cpu`, or a module-specific
  `paramsBackend`, is `unknown`.
- **OCR**: the weights alone, leaving the memory an image needs uncounted. The
  addon is asked to keep the reserve free beyond its estimate.
- **translation**: one padded allowance for the whole load, from the model and
  vocabulary files themselves, so it answers for files on disk only; it is asked
  to keep the reserve free beyond the allowance.
- **image classification and image embeddings**: the measured weights and the
  compute one image takes. MobileNet always runs on the CPU, so a
  classification load is one host row. A MegaLoc load is the selected device,
  then the host. Both read the model file itself, so they answer for files on
  disk only.
- **stereo depth**: the measured weights and the compute one 1280x720 pair
  takes, on the selected device and then the host. That is the largest size
  BridgeDepth runs the model at, since a larger pair is downsampled first. A
  larger pair still needs bigger host buffers, which the rows leave out. It
  reads the model file itself, so it answers for files on disk only.
- **object pose**: the measured weights and the compute one CleanPose input
  takes, on the selected device and then the host. The input size is fixed, so
  the rows cover every call. It reads the model file itself, so it answers for
  files on disk only.
- **instance segmentation**: the measured weights, the fixed 640x640 RTMDet
  graph, and the host memory for a 1280x720 image with up to 100 masks, on the
  selected device and then the host. A larger image needs more host memory than
  the rows count. It reads the model file itself, so it answers for files on
  disk only.

Everything else is `unknown`: `onnx-tts`, `ggml-vla`, a translation,
classification, image-embedding, stereo-depth, object-pose or
instance-segmentation model not yet downloaded, MOSS-Speech, a TTS load with a
LavaSR enhancer or denoiser, a diffusion world load without a `sceneSrc`, a load
naming an ESRGAN checkpoint not yet downloaded (the catalog's `.pth` checkpoints
have no registry description), a split model, a multimodal completion load
naming a projection model, and any model whose registry description cannot be
fetched within `modelFit.stubBudgetMs`.

## Relationship to the load-time check

`assessModelFit` answers before the weights exist locally. The check `loadModel`
runs reads the real files once they are downloaded and uses the same calculation
for that one load. `getLoadedModelInfo` reports it as `fitProbe`, in the same
shape as an `assessModelFit` result with one model. Its verdicts
appear on the SDK log stream as `[advisory-fit:…]` lines, which name why a load
is `unknown` and list every pool and every device row. `assessModelFit` logs the
same accounting as a `[model-fit]` line. Unlike `assessModelFit`, the load check never throws: a fitter
that rejects the load is logged and the verdict is `unknown`.

`loadModel` takes a `modelFit` group, merged key by key over the config's.
`modelFit.policy` decides what the load check's verdict does: `log` (the
default) reports it, `refuse` rejects a `does-not-fit` load with
`MODEL_FIT_REFUSED` before the addon allocates anything, and `off` skips the
check. The refusal names the pool that is short, by how much, and the settings
it was judged with. `strategy` and `reserveBytes` judge the load as they judge
an `assessModelFit` call.
