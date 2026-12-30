# llm-llamacpp

This package simplifies running Large Language Models (LLMs) within QVAC applications. It uses a native C++ addon on Bare and a WebAssembly build with WebGPU in browsers, while exposing the same JavaScript API.

## Table of Contents
- [Supported platforms](#supported-platforms)
- [Installation](#installation)
- [Building from Source](#building-from-source)
- [Usage](#usage)
  - [1. Import the Model Class](#1-import-the-model-class)
  - [2. Create the `args` obj](#2-create-the-args-obj)
    - [Sharded models](#sharded-models)
  - [3. Create the `config` obj](#3-create-the-config-obj)
  - [4. Create Model Instance](#4-create-model-instance)
  - [5. Load Model](#5-load-model)
  - [6. Run Inference](#6-run-inference)
    - [Tool calling](#tool-calling)
    - [Ordered text and media](#ordered-text-and-media)
    - [Batch inference](#batch-inference)
  - [7. Release Resources](#7-release-resources)
- [API behavior by state](#api-behavior-by-state)
- [Assessing fit](#assessing-fit)
- [Fine-tuning](#fine-tuning)
- [Quickstart Example](#quickstart-example)
- [Other Examples](#other-examples)
- [Architecture](#architecture)
- [Benchmarking](#benchmarking)
- [Tests](#tests)
  - [Fuzzing](#fuzzing)
- [Glossary](#glossary)
- [License](#license)

## Supported platforms

| Platform | Architecture | Min Version | Status | GPU Support |
|----------|-------------|-------------|--------|-------------|
| macOS | arm64, x64 | 14.0+ | ✅ Tier 1 | Metal |
| iOS | arm64 | 17.0+ | ✅ Tier 1 | Metal |
| Linux | arm64, x64 | Ubuntu-22+ | Tier 1 | CUDA (NVIDIA), Vulkan, XDNA NPU (x64, opt-in) |
| Android | arm64 | 12+ | ✅ Tier 1 | Vulkan, OpenCL (Adreno 700+) |
| Windows | x64 | 10+ | Tier 1 | CUDA (NVIDIA), Vulkan |
| Browser | wasm32, wasm64 | WebGPU browser | Experimental | WebGPU — see [docs/browser.md](docs/browser.md) |


**Note on CUDA (Linux and Windows, NVIDIA):**
The CUDA backend ships as a dynamically loaded module alongside Vulkan, and is preferred over
Vulkan when an NVIDIA device is present. On Windows it needs a CUDA 13 install: the runtime DLLs
are loaded from `%CUDA_PATH%\bin\x64`, not from `PATH`.

- If the CUDA module, driver, or required runtime DLL is missing, the device never registers and selection
  falls through to Vulkan, then CPU. Nothing needs configuring for that.
- `backend: "vulkan"` forces Vulkan on an NVIDIA machine. Setting `CUDA_VISIBLE_DEVICES=-1` in the
  environment has the same effect without touching the load config.
- TurboQuant / PolarQuant KV-cache types (`tbq3_0`, `tbq4_0`, `pq3_0`, `pq4_0`) are **not**
  supported on CUDA and are rejected during model configuration. Use a Vulkan GPU or CPU for those.
  Standard quantized types (`q4_0`, `q8_0`, …) work normally.
- BitNet (TQ1_0 / TQ2_0) and some LoRA finetuning kernels are not yet available on CUDA. Use
  `backend: "vulkan"` for those workloads until the kernels land.

**Note on the AMD XDNA NPU (Linux x64):**
On an XDNA2 NPU (Strix Point, Strix Halo, Krackan) with XRT 2.25 or newer installed, and an
`@qvac/fabric` build that ships the XDNA backend, the NPU registers as `XDNA0` when the
process can read and write its `/dev/accel` node; otherwise fabric logs that it is not listed.

- The NPU is its own device class, beside `gpu` and `cpu`, and `device: "gpu"` never picks it.
  Select it with `device: "npu"`, which takes the first NPU fabric lists. When none is listed it
  warns and falls back to the normal GPU order, then the CPU. `device: "npu"` cannot be combined
  with `backend`, `devices`, `split-mode`, `main-gpu`, `rpc-servers` or finetuning; only the
  defaults `backend: "auto"`, `devices: ""` and `split-mode: "none"` are accepted with it.
  Runtime stats report `backendDevice: "npu"`.
- `device: "gpu"` with `devices: "XDNA0"` also runs on the NPU alone and reports
  `backendDevice: "npu"`; a mixed list such as `XDNA0,Vulkan0` is a GPU load. Finetuning is
  rejected for any load with `XDNA0` in `devices`, alone or in a mixed split. `backend` takes
  GPU families only.
- Fabric lists the NPU without opening it. The first load that uses `XDNA0` opens it and
  registers its kernels, and the process then holds an NPU context. An NPU that fails to open
  stays listed but takes no work: the load runs on the CPU and fabric logs
  `the NPU did not open`.
- The NPU kernels (`.xclbin` and `.insts.bin` files) are prebuilt and ship in
  `@qvac/fabric-linux-x64` next to `libqvac-ggml-xdna.so`; nothing is compiled at install or
  load time. Fabric looks for them in `GGML_XDNA_KERNEL_DIR` when set, then next to that
  library. If they are missing, fabric logs `no GEMM kernels found` and the matrix
  multiplications run on the CPU.
- On an XDNA load the NPU runs the ops it supports and the CPU runs the rest. The LLM layers do
  not use the GPU; a vision model's projector does by default (see below), and
  `mmproj-use-gpu: false` keeps the GPU free. All loads in a process share one NPU context and
  take turns on it.
- With `device: "npu"`, or `XDNA0` first in `devices`, a vision model's projector runs on a GPU:
  one in `devices` if the list has one, else the first local GPU the multi-GPU split would use
  (RPC devices do not count). With no GPU it runs on the CPU; it is untested on the NPU.
  `mmproj-use-gpu: false` keeps it on the CPU, and `mmproj-use-gpu: true` on a host with no GPU
  moves it to the NPU.
- The backend is built around Qwen3.5. Its fused decode layers take `Q4_K` FFN gate and up;
  `Q4_K`/`Q6_K` FFN down; `Q4_K`/`Q5_K`/`Q6_K` `attn_qkv`, `attn_gate` and `attn_output`; and,
  with the shipped kernels, `Q5_K`/`Q6_K` `ssm_out`. A model with other types there, such as a
  Qwen3.5-0.8B `Q4_K_M` with part of its `ssm_out` at `Q8_0`, still loads: fabric logs one
  warning naming the weight, and by default the decode runs on the host CPU while the prefill
  keeps the NPU. Requantize those weights to keep the decode on the NPU.
- Keep flash attention on (the default) and the KV cache at `f16` (the default on XDNA); the
  NPU's attention kernels need both. `poll: 0` (the default) stops the threadpool busy-waiting
  while the NPU works.
- The NPU reports the host's available memory as free, as the CPU backend does, so fit and
  memory accounting are nominal.
- Splitting one model across `XDNA0` and a GPU (`devices: "XDNA0,Vulkan0"`) with
  `split-mode: "layer"` is accepted but untested. `split-mode: "tensor"` with `XDNA0` is rejected:
  it never gives the NPU a whole layer.

**Note — BitNet models (TQ1_0 / TQ2_0 quantization):**
BitNet models require special backend handling on Adreno GPUs. When a BitNet model is detected and no explicit `main-gpu` is set:
- **Adreno 800+** (e.g. Adreno 830): Vulkan is used instead of OpenCL.
- **Adreno < 800** (e.g. Adreno 740): Falls back to CPU, as TQ kernels are not yet optimized for older Adreno OpenCL/Vulkan.
- **Non-Adreno GPUs**: Normal GPU selection applies (no special behavior).

**Dependencies:**
- inference-addon-cpp (≥1.3.3): C++ addon framework (multi-job scheduler)
- @qvac/fabric (^0.18.0): Shared llama.cpp/ggml/mtmd inference engine. The desktop runtime ships in the `@qvac/fabric-<host>` platform package that `@qvac/fabric` installs as an optional dependency, so install without `--omit=optional` and keep both present before `bare-make generate`/`build`. Android and iOS apps add `@qvac/fabric` and `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` as direct dependencies at the same exact version.
- Bare Runtime (≥1.24.0): JavaScript runtime
- Linux requires Clang/LLVM 22 with libc++
## Installation

### Prerequisites

Ensure that the Bare Runtime is installed globally on your system. If it's not already installed, you can install it using:

```bash
npm install -g bare@latest
```
### Installing the Package

```bash
npm install @qvac/llm-llamacpp@latest
```

## Building from Source

See [build.md](./build.md) for detailed instructions on how to build the addon from source.

## Usage

### 1. Import the Model Class

```js
const LlmLlamacpp = require('@qvac/llm-llamacpp')
const path = require('bare-path')
```

### 2. Create the `args` obj

```js
const dirPath = path.resolve('./models')
const modelName = 'Llama-3.2-1B-Instruct-Q4_0.gguf'

const args = {
  files: {
    model: [path.join(dirPath, modelName)]
    // projectionModel: path.join(dirPath, 'mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf') // for multimodal support pass the projection model path
  },
  config,
  opts: { stats: true },
  logger: console
}
```

The `args` obj contains the following properties:

* `files.model`: Exactly one absolute model path: the single GGUF file or only the first shard. Fabric reads the remaining shards from the same directory.
* `files.projectionModel`: Optional. Absolute path to the projection model file. This is required for multimodal support.
* `config`: The model configuration object (see next section).
* `logger`: This property is used to create a [`QvacLogger`](../logging) instance, which handles all logging functionality.
* `opts.stats`: This flag determines whether to calculate inference stats.

#### Sharded models

Models load from disk only. Pass exactly one absolute path in `files.model`:
the single GGUF file, or the first shard (`*-00001-of-000NN.gguf`). All shards
must already be in the same directory with their original names. Fabric reads
the GGUF metadata, discovers the remaining shards and reads their weights.
No JavaScript weight buffers or `.tensors.txt` file are needed.

Passing multiple paths or weight buffers is rejected. Migrate an old all-files
list to `[firstShardPath]`. The `loadWeights()` API has been removed.
This removes model-weight streaming, while generated output still streams as before.

```js
const model = new LlmLlamacpp({
  files: { model: ['/absolute/models/model-00001-of-00003.gguf'] },
  config
})
await model.load()
```

### 3. Create the `config` obj

The `config` obj consists of a set of hyper-parameters which can be used to tweak the behaviour of the model.  
*All parameters must by strings.*

```js
// an example of possible configuration
const config = {
  gpu_layers: '99', // number of model layers offloaded to GPU.
  ctx_size: '1024', // context length
  device: 'cpu', // must be specified: 'gpu' or 'cpu' else it will throw an error
  load_mode: 'none' // read fully into memory: no mmap, mlock or direct I/O
}
```

| Parameter         | Range / Type                                | Default                      | Description                                           |
|-------------------|---------------------------------------------|------------------------------|-------------------------------------------------------|
| device            | `"gpu"`, `"cpu"` or `"npu"`                 | — (required)                 | Device class to run inference on. `"npu"` is the AMD XDNA NPU on Linux x64 (see the note on the AMD XDNA NPU above) |
| gpu_layers        | integer                                     | 0                            | Number of model layers to offload to GPU              |
| ctx_size          | 0 – model-dependent                         | 0 (the model's trained context, shortened down to `fit-ctx` when it does not fit) | Context window size                                   |
| poll              | integer 0 – 100                             | 0                            | Main GGML threadpool busy-wait level. `0` sleeps while idle; higher values can reduce wake latency but consume CPU during GPU work |
| poll-batch        | integer 0 – 100                             | `poll`                       | Batch GGML threadpool busy-wait level                  |
| lora              | string                                      | —                            | Path to LoRA adapter file                             |
| temp              | 0.00 – 2.00                                 | 0.8                          | Sampling temperature                                  |
| top_p             | 0 – 1                                       | 0.9                          | Top-p (nucleus) sampling                              |
| top_k             | 0 – 128                                     | 40                           | Top-k sampling                                        |
| predict         | integer (-1 = infinity)                     | -1                           | Maximum tokens to predict                             |
| seed              | integer                                     | -1 (random)                  | Random seed for sampling                              |
| load_mode         | `"none"`, `"mmap"`, `"mlock"`, `"mmap+mlock"`, or `"dio"` | `"mmap"`                     | Select the model loading mode                          |
| reverse_prompt    | string (comma-separated)                    | —                            | Stop generation when these strings are encountered    |
| repeat_penalty    | float                                       | 1.1                          | Repetition penalty                                    |
| presence_penalty  | float                                       | 0                            | Presence penalty for sampling                         |
| frequency_penalty | float                                       | 0                            | Frequency penalty for sampling                        |
| tools             | `"true"` or `"false"`                       | `"false"`                    | Enable tool calling with jinja templating             |
| verbosity         | 0 – 3 (0=ERROR, 1=WARNING, 2=INFO, 3=DEBUG) | 0                            | Logging verbosity level                               |
| image-max-megapixels | positive integer                            | 50                           | Maximum reported image pixel count in millions, checked before decode. Alias: `image_max_megapixels`. |
| main-gpu          | integer, `"integrated"`, or `"dedicated"`   | —                            | GPU selection for multi-GPU systems                   |
| backend           | comma-separated list of `cuda`, `vulkan`, `metal`, `opencl`, `webgpu`, or `auto` | N/A | Overrides which GPU backend is used, in priority order (e.g. `"cuda,vulkan"`). `auto` means no preference. An unrecognised name is rejected; a recognised one with no device present is skipped. Use `device: "cpu"` to run on CPU. Cannot be combined with `split-mode` or `devices`. Use `device: "npu"` for the AMD XDNA NPU |
| split-mode        | `"none"`, `"layer"`, or `"tensor"` | `"none"`                     | How to split the model across GPUs. `"tensor"` is EXPERIMENTAL and desktop-only; `"row"` is rejected ([details](./docs/multi-gpu.md)) |
| tensor-split      | comma-separated proportions (e.g. `"1,1"`)  | —                            | GPU split ratios for the multi-GPU split modes ([details](./docs/multi-gpu.md)) |
| parallel          | integer                                     | 1                            | Concurrent sequence slots for continuous batching. Values `>= 2` enable batch `run()`; the slots share one KV cache, each limited to `ctx_size / parallel` tokens ([details](./docs/continuous-batching.md#one-shared-kv-pool)) |
| cache_checkpoints | 0 – 1024                                    | 1                            | Per-sequence cap on process-local checkpoints kept for cached requests on hybrid / recurrent models, DeepSeek V4 and sliding-window models (Gemma 3/4, gpt-oss), one per committed request at the end of its history. Each holds only the state a tail trim cannot rebuild (about 20 MB on Qwen3.5-0.8B; on sliding-window models the window cells, which reach hundreds of MB on larger models). `1` serves the next turn and a regenerate; editing the user message k-th from the end (1 = the last) without reprocessing the whole conversation needs `k + 1`, so `2` for the last one; `0` disables them. The newest one ending at a user message is kept on top of this count, so the next user turn after a tool loop can restore it. The newest one, and the newest one ending at a user message, are also saved in the `cacheKey` file, so a conversation loaded in a new process continues from them. Also accepted as `cache-checkpoints` ([details](./docs/cache-api.md), [how it works](./docs/cache-lifecycle.md)) |
| cache_checkpoints_max_bytes | integer (bytes)                 | 0 (unlimited)                | Byte budget for those checkpoints, enforced before the count. The load fails with `InvalidArgument` when it cannot hold `cache_checkpoints` checkpoints of the largest size the context allows (on a sliding-window model, a full window). Also accepted as `cache-checkpoints-max-bytes` |
| cache_checkpoint_storage | `"memory"` or `"disk"`             | `"memory"`                   | Where checkpoints and the per-request rollback snapshot live. `"memory"` keeps them in host RAM so a cached chat never touches the disk; `"disk"` writes them to a private directory inside `cache_checkpoint_dir`, which it requires. Also accepted as `cache-checkpoint-storage` |
| cache_checkpoint_dir | directory path                              | none                         | **Required with `cache_checkpoint_storage: "disk"`**, and refused without it: where checkpoint files go, inside a private directory the addon creates in it (mode 0700; on Windows, the directory itself). On mobile, pass the app's cache directory. The load fails with `InvalidArgument` when it is missing, empty, or unusable. Also accepted as `cache-checkpoint-dir` |
| cache_ram_mib | 0 – 1048576 (MiB)                               | 0 (off)                      | Host-RAM budget for conversations that are not running. A `cacheKey` switch or a batch slot eviction moves the conversation there instead of writing its file, and the next request on that key restores it; unless `cache_share_across_keys` is `"false"`, a request on another key that shares its prompt prefix starts from a copy of it. A write-back cache: unsaved turns reach the file on `saveCache()`, when the budget pushes the entry out, or at unload; ephemeral entries are dropped instead. Also accepted as `cache-ram-mib` ([details](./docs/cache-api.md#keep-switched-away-conversations-in-ram)) |
| cache_share_across_keys | `"true"`/`"on"`/`"1"`, `"false"`/`"off"`/`"0"` | `"true"`                     | Whether a request on a decoder-only model may start from state another conversation left (keyless memory, another key's state, a `cacheKey` file the model used). `"false"` keeps every request to its own key's state, for callers who must not learn through `cacheTokens` or timing whether another conversation shares their prompt. Also accepted as `cache-share-across-keys` ([details](./docs/cache-api.md#keep-conversations-apart)) |
| flash-attn        | `"on"`/`"enabled"`/`"true"`/`"1"`, `"off"`/`"disabled"`/`"false"`/`"0"`, or `"auto"` | `"on"`, except when finetuning or on a BitNet model, where it is forced off | Flash attention. The four truthy and four falsey spellings are equivalent; `"auto"` is a third state that defers to qvac-fabric's runtime capability probe. Lower-case only — matching is case-sensitive and any other value is rejected. Affects the KV-cache auto-default — see below. Also accepted as `flash_attn`; supplying both spellings is an error |
| cache-type-k      | `f16`, `f32`, `bf16`, `q8_0`, `q4_0`, `f8_e4m3`, … | auto (see below)       | KV-cache **key** quantization type. Unset = auto-default (see KV-cache type below). `f8_e4m3` has GPU kernels only on CUDA |
| cache-type-v      | `f16`, `f32`, `bf16`, `q8_0`, `q4_0`, `f8_e4m3`, … | auto (see below)       | KV-cache **value** quantization type. Quantizing V requires `flash-attn` on. `f8_e4m3` has GPU kernels only on CUDA |
| mmproj-use-gpu    | `"true"`/`"on"`/`"1"` or `"false"`/`"off"`/`"0"` | auto (see below)         | Run the multimodal projector (mmproj / vision encoder) on the GPU. Only honoured when a GPU or NPU backend is selected (ignored with a warning on CPU / GPU-fallback). Unset = auto-default (see mmproj backend below) |
| spec-type         | `"none"`, `"draft-mtp"`, `"draft-dflash"`, `"draft-dspark"` or `"auto"` | `"none"` | Speculative decoding, as llama-server's `--spec-type`: `draft-mtp` drafts with the model's own multi-token-prediction head, `draft-dflash` with the DFlash model in `spec-draft-model`, `draft-dspark` with the DSpark model in `spec-draft-model`, `auto` with whichever of the three the `spec-draft-model` header names (see [Speculative decoding](#speculative-decoding-mtp-dflash-dspark) below). Also accepted as `spec_type` |
| spec-draft-model  | absolute path                               | –                            | Draft model, as llama-server's `--spec-draft-model` (`-md`): the DFlash or DSpark model, required by `spec-type: "draft-dflash"` and `"draft-dspark"`, or an external MTP head for `spec-type: "draft-mtp"`. Placed like the model (`device`, `gpu-layers`). Also accepted as `spec_draft_model` |
| spec-draft-n-max  | 1 – 64                                      | 3, or 5 for `draft-dflash`   | Longest draft per step. Also accepted as `spec_draft_n_max` |
| spec-draft-n-min  | 0 – `spec-draft-n-max`                      | 0                            | Drafts shorter than this are not verified. Also accepted as `spec_draft_n_min` |
| spec-draft-p-min  | 0 – 1                                       | 0                            | Minimum draft-head probability for a token to extend the draft; with `draft-dspark`, the confidence head's threshold. Also accepted as `spec_draft_p_min` |
| spec-draft-n-short | 0, or `spec-draft-n-min` – 64              | 0 (off)                      | Lattice drafters only (DFlash2, DSpine and LiliCorr drafts, with `draft-dflash` or `auto`): keep this many drafted tokens unless the full draft's expected accepted tokens pay for `spec-draft-long-cost`. Greedy drafts only. A nonzero value fails the load with `InvalidArgument` (and `assessFit` rejects it) when the type, including the one `auto` detects, is not `draft-dflash`. With a nonzero value, any error fabric throws while initializing the speculative state, such as for a draft that is not a lattice drafter, also fails the load with `InvalidArgument`, where llama-server logs it and decodes without speculation. A model whose context cannot remove sequence tails still loads without speculation, with a warning. Also accepted as `spec_draft_n_short` |
| spec-draft-long-cost | number above 0                           | 1                            | Cost of a step that verifies the full draft relative to one that verifies `spec-draft-n-short` tokens. Also accepted as `spec_draft_long_cost` |
| spec-draft-type-k / spec-draft-type-v | the `cache-type-k` / `-v` values | `f16`                  | KV-cache types of the draft context (MTP, DFlash, DSpark), as llama-server's `--spec-draft-type-k` / `-v`. They do not follow `cache-type-k` / `-v`, and the addon's KV-cache checks below cover only the model's cache |
| repack            | `"true"`/`"on"`/`"1"`, `"false"`/`"off"`/`"0"` | `"true"`                  | CPU weight repacking. `"false"` (or `no-repack`) keeps CPU weights in their file layout; a DSpine draft needs it when the model's output head stays on the CPU, since fabric cannot read a repacked head |
| moe-cache-cpu-share | 0 – 1                                     | 0                            | For the GPU cache of MoE experts kept on the CPU (`moe-cache-mib`), the share of cache misses the CPU computes from the host experts instead of uploading them once the cache is full |
| coreml-ffn-vision | `""`/`"true"`/`"on"`/`"enabled"`/`"1"`, `"false"`/`"off"`/`"disabled"`/`"0"` | `"false"` | Run part of the vision encoder's FFN through a Core ML sidecar on macOS arm64 and iOS: Qwen3.5-2B and 4B projectors, images of 256 or more patches. `""` turns it on. Other vision encoders and builds keep the normal FFN, with a warning. The programs are compiled into `coreml-ffn-cache`. Lower-case only. Also accepted as `coreml_ffn_vision`, and negated as `no-coreml-ffn-vision` / `no_coreml_ffn_vision`, where `""` or a true value turns it off; supplying more than one spelling is an error |
| coreml-ffn-cache  | directory path                              | `$LLAMA_CACHE/coreml-ffn`, else `~/Library/Caches/llama.cpp/coreml-ffn` | Where the Core ML FFN sidecars (`coreml-ffn-vision`, and fabric's `coreml-ffn`) keep their compiled programs. Programs already in it are loaded without verification, so use a directory only the app can write to; on mobile, the app's cache directory |


#### KV-cache type & auto-default

The addon picks a safe KV-cache type when `cache-type-k`/`cache-type-v` are unset, and validates any explicit choice per backend:

- **Auto-default:** on a **Metal / Vulkan GPU** (with flash attention on) both K and V default to **`q8_0`** — quality-neutral vs `f16` and ~47% smaller KV cache. **CPU**, **OpenCL (Adreno)** and the **XDNA NPU** keep **`f16`** (ARM CPU `q8_0` has a quality/throughput cost; quantized KV is unsafe on OpenCL — see below; the NPU's attention kernels take only `f16` K/V). Finetuning manages its own KV types and is left untouched.
- **`flash-attn: 'auto'` keeps `f16`.** "Flash attention on" above means a truthy `flash-attn` — `on`, `enabled`, `true` or `1`, or the `on` default when the key is unset. `'auto'` is deliberately excluded: quantizing the V cache forces qvac-fabric to promote AUTO to ENABLED, which skips the runtime capability probe that `'auto'` exists to run. So `'auto'` trades the ~47% KV-cache saving for letting qvac-fabric decide. To get both, set `cache-type-k`/`-v` explicitly alongside `'auto'`, or use `'on'`. **`split-mode: 'tensor'` is the exception:** qvac-fabric promotes AUTO to ENABLED unconditionally for that mode, so there is no probe to preserve and `'auto'` takes the q8_0 default there exactly as `'on'` does.
- **OpenCL (Adreno) accepts only `f16`/`f32`/`bf16`:** any other cache type — quantized (`q8_0`, `q4_0`, `q4_1`, `q5_0`, …) or unrecognized — throws a `StatusError`. A quantized K or V cache aborts in `llama_kv_cache::update` during state restore because ggml-opencl has no `F32→quantized` requantize kernel. Use `f16`/`f32`/`bf16`, or a Vulkan GPU / CPU.
- **Mixed K≠V is a warning, not an error:** if K and V differ and at least one is quantized, the addon logs a warning (asymmetric quantized K/V falls off the fused flash-attention path — a notable GPU decode penalty — for no quality benefit, and is unsupported on Adreno OpenCL) but proceeds. Prefer a symmetric type. (This may be relaxed once qvac-fabric handles asymmetric quantized K/V efficiently.)


#### IGPU/GPU  selection logic:

| Scenario                       | main-gpu not specified                | main-gpu: `"dedicated"`             | main-gpu: `"integrated"`           |
|---------------------------------|---------------------------------------|-------------------------------------|-------------------------------------|
| Devices considered              | All GPUs (dedicated + integrated)     | Only dedicated GPUs                 | Only integrated GPUs                |
| System with iGPU only           | ✅ Uses iGPU                          | ❌ Falls back to CPU                | ✅ Uses iGPU                        |
| System with dedicated GPU only  | ✅ Uses dedicated GPU                 | ✅ Uses dedicated GPU               | ❌ Falls back to CPU                |
| System with both                | ✅ Uses dedicated GPU (preferred)     | ✅ Uses dedicated GPU               | ✅ Uses integrated GPU              |

For multi-GPU setups using `split-mode` and `tensor-split`, see the **[Multi-GPU Inference guide](./docs/multi-gpu.md)**.


#### Multimodal projector (mmproj) backend & auto-default

For vision (VLM) models, the projector / image-encoder backend is auto-selected per device class when
`mmproj-use-gpu` is unset (QVAC-21867):

| Device class | Projector default | Why |
|---|---|---|
| Desktop & iOS | **GPU** | Metal / Vulkan projector encode is faster than CPU. |
| Android — Adreno 800+ (e.g. Adreno 830) | **GPU** | The only mobile GPU class benchmarked (QVAC-21257) to encode the projector faster than on CPU. |
| Android — Arm Mali | **CPU** | Projector encode measured slower on the Mali GPU than on CPU (QVAC-21257). |
| Android — Adreno < 800 (e.g. Adreno 740) | **CPU** | Weaker tiers not yet benchmarked; conservative default (may be relaxed once benchmarked). |
| Android — undetectable Adreno tier | **CPU** | Conservative default when the GPU's Adreno version can't be parsed. |
| Linux x64 — AMD XDNA NPU (`XDNA0`) | **GPU** beside the NPU, else **CPU** | The projector is untested on the NPU; the LLM layers stay on the NPU. |

In every Android **CPU** case above the LLM layers still run on the GPU — only the projector stays on CPU.

An explicit `mmproj-use-gpu` value always wins over the auto-default, in either direction. When the model
itself runs on the CPU backend (`device: "cpu"` or GPU fallback), the key is ignored with a warning and the
projector runs on CPU. The resolved choice is logged at verbosity ≥ 2 as
`[LlamaModel] multimodal projector backend: …`.


#### Speculative decoding (MTP, DFlash, DSpark)

`spec-type: 'draft-mtp'` turns on llama-server's multi-token-prediction speculative decoding for models that ship their MTP layers (`blk.N.nextn.*`, e.g. Qwen3.5 / Qwen3.6 GGUFs that keep them; quantizations that strip them fail to load with this option unless an external head is given, see below). Every step the MTP head drafts up to `spec-draft-n-max` tokens from the model's own hidden states, the model verifies the sampled token and the draft in one decode, and the longest matching prefix plus one new token is kept. The sampler decides every kept token, so sampling settings, grammars and stop conditions behave as without speculation. The implementation follows llama-server step by step: the same draft limits, rollback by trimming or by a checkpoint for memory that cannot trim, and the same replay.

For a model without MTP layers, give an external MTP head as `spec-draft-model` (llama-server's `--spec-type draft-mtp -md <head>`): a GGUF with MTP layers for the same model, such as the MTP quantization of it, or a Gemma 4 assistant for its Gemma 4 model. The head is loaded next to the model and placed like it (`device`, `gpu-layers`), and the load's fit and `assessFit` count its weights as well as its context. A head without MTP layers fails the load, and `assessFit` rejects it. A head for another model, with a different hidden width or vocabulary, also fails the load, and `assessFit` rejects it the same way. A Gemma 4 assistant reads the model's own tensors, so fabric measures it next to the model, as the load creates it.

`spec-type: 'draft-dflash'` drafts with a separate DFlash model instead, given as `spec-draft-model` (an absolute path; llama-server's `-md`). The DFlash model reads the hidden states of the target layers it was trained on and denoises a whole block of draft tokens in one pass, so a step drafts up to its block size minus one tokens (`spec-draft-n-max` caps it further; without it, 5, as llama-server's default for `draft-dflash`, also when `auto` detects a DFlash model). It is loaded next to the model and placed like it (`device`, `gpu-layers`). The load's fit and `assessFit` count its weights and context, measured next to the model when the drafter borrows the model's embeddings and output head. A draft model fabric still cannot measure is left out of both, and fabric logs `failed to measure the memory of the extra model, fitting without it`. Everything else (verification, rollback, batching, caches, stats) is the same as for MTP.

`spec-type: 'draft-dspark'` drafts with a DSpark model, given as `spec-draft-model` like a DFlash model (llama-server's `--spec-type draft-dspark -md <model>`). A DSpark model is a DFlash model with a Markov head, which conditions each drafted token on the one before it, and a confidence head; some, such as LiquidAI's LFM2.5 DSpark GGUFs, borrow the model's embeddings and output head. A step drafts up to its block size tokens, and `spec-draft-p-min` sets the confidence head's threshold: the draft stops at the first token below it (0, the default, keeps the whole block). The model is loaded, placed, fitted and run like a DFlash model. A DFlash or DSpark model for another model (another vocabulary or hidden width, or a target layer past the model's last) fails the load, and `assessFit` rejects it, by fabric's header check. With `spec-draft-p-min` above 0 and a DSpark model that has no confidence head, fabric refuses to draft, and the model decodes without speculation, as llama-server does.

`spec-type: 'auto'` reads the type from the `spec-draft-model` header, as llama-server does for `-md` without `--spec-type`, using fabric's own detection: a `dflash` model drafts as `draft-dflash`, and a model whose last block has an MTP projection (`blk.N.nextn.eh_proj.weight`) as `draft-mtp`. `draft-dflash` runs any DFlash-family model with the driver its head names, so a model with a Markov head (`markov_w1.weight`) runs as DSpark and keeps DSpark's default draft length. The load logs the type it detected, and the draft then runs exactly as with that type given explicitly. The load fails with `InvalidArgument`, and `assessFit` rejects, when it detects none of the three. A Gemma 4 assistant is not detected, as in llama-server: its MTP tensors are named differently, so give it `spec-type: 'draft-mtp'`.

`draft-dflash` and `auto` also run DFlash2, DSpine and LiliCorr drafts, the lattice drafters. For them, `spec-draft-n-short` cuts a step's draft to that many tokens unless the full draft's expected accepted tokens, weighed by `spec-draft-long-cost`, make the longer verification step worth it (greedy drafts only). A DSpine draft reads the model's output head row by row, so a head that stays on the CPU must not be repacked: load the model with `repack: 'false'`, since fabric refuses a repacked head.

MTP, DFlash and DSpark work on single prompts, multimodal prompts and continuous batching (`parallel >= 2`), together with `cacheKey` conversations: the draft context's state travels with checkpoints and the RAM tier, and a `cacheKey` file (target state only, like llama-server's slot files) restarts drafting from the next decoded token.

- Runtime stats gain `draftTokens` and `draftAcceptedTokens` (llama-server's `draft_n` / `draft_n_accepted`); per-position acceptance rates are logged at debug level.
- `spec-draft-n-max` is lowered at load, with a warning, so the sampled token and the draft fit one `ubatch-size` and each sequence's share of `batch-size` (`batch-size / parallel`); a batch too small for even one draft token fails the load.
- `spec-draft-model` must be a regular local file.
- On Linux and Windows, a load that places the model on Vulkan devices only sets `LLAMA_GDN_DEFERRED=1` for fabric while fabric creates its contexts, and removes it afterwards. On `qwen35` and `qwen35moe` models such as Qwen3.5, and on `qwen4exp` models, a verify step then writes one recurrent state per sequence and replays the accepted tokens, instead of one state per draft position. On `qwen4exp` the deferred commit also splits speculative batches per sequence (ragged ubatches), so parallel requests are batched differently. A `gpu_layers` count that leaves a block on the CPU keeps the per-position states; with the default automatic fit, blocks that the fit leaves on the CPU run the deferred commit there. A load or `assessFit` that needs the other setting waits until a load in progress has created its contexts. A value the process sets itself is kept and is the one fabric reads, including one set with Bare's `os.setEnv` on Windows; set `LLAMA_GDN_DEFERRED=0` to keep the per-position states. Saving such a state, as a cache checkpoint does, replays its pending rows on the CPU, so a greedy reply that starts from a restored checkpoint (a repeated prompt, a `cacheKey` turn) can differ from a fresh run where two tokens are nearly tied.
- Greedy output can differ from plain decoding where two tokens are nearly tied: the verification batch evaluates several positions at once, which changes floating-point rounding.
- The gain depends on the device being bandwidth bound. On a Radeon 8060S, Qwen3.6-27B-MTP Q4_K_M decodes a single prompt at about 30 t/s instead of 13 t/s with 80% of the drafts accepted; with four concurrent sequences the larger verification batches cost more than they save, as they do in llama-server.

### 4. Create Model Instance

```js
const model = new LlmLlamacpp(args)
```

### 5. Load Model

```js
await model.load()
```

Loads the model file(s) passed in `files.model` and activates the engine. If a projection model was provided (`files.projectionModel`), it is loaded as part of the same step.

### 6. Run Inference

Pass an array of messages (following the chat completion format) to the `run` method. Process the generated tokens asynchronously:

```javascript
try {
  const messages = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'What is the capital of France?' }
  ]

  const response = await model.run(messages)
  const buffer = []

  // Option 1: Process streamed output using async iterator
  for await (const token of response.iterate()) {
    process.stdout.write(token) // Write token directly to output
    buffer.push(token)
  }

  // Option 2: Process streamed output using callback
  await response.onUpdate(token => { /* ... */ }).await()

  console.log('\n--- Full Response ---\n', buffer.join(''))

} catch (error) {
  console.error('Inference failed:', error)
}
```

When `opts.stats` is enabled, `response.stats` includes runtime metrics such as `TTFT`, `TPS`, token counters, and `backendDevice` (`"cpu"`, `"gpu"` or `"npu"`). `backendDevice` reflects the resolved device used at runtime after backend selection/fallback logic, not only the requested config.

#### Tool calling

Load with `config.tools: 'true'` and declare tools as `{ type: 'function', ... }` entries in the message array. The model answers a tool request with a tool-call block in its own format (`<tool_call>` for Qwen). To continue the conversation, put the call on an assistant turn as `tool_calls` and the result on a `tool` turn; the chat template renders both natively, so neither needs to be written into `content`.

```javascript
const response = await model.run([
  {
    type: 'function',
    name: 'get_weather',
    description: 'Get the weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
  },
  { role: 'user', content: 'Weather in Paris?' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Paris' } }] },
  { role: 'tool', content: '18C', tool_call_id: 'call_1', name: 'get_weather' }
])
```

`arguments` is an object or the text of a JSON object, and `content` may be empty on the assistant turn. A malformed tool turn is rejected with `InvalidInputFormat`. [`examples/toolCalling.js`](./examples/toolCalling.js) shows a full round trip.

The tool grammar holds the model to the order of `parameters`. Inside an object it accepts the required properties first, in declared order, then the optional ones, also in declared order. When the model writes a property out of that order, the call isn't rejected with an error: the model drops a field, writes a broken value or never finishes the call. Declare `required` properties before optional ones at every level, and declare each group in the order the model is likely to write it. This applies to nested objects, and to every argument in formats that write the arguments as one JSON object (Qwen3). Qwen3.5's top-level `<parameter=...>` arguments are less strict: up to six required arguments in any order, then the optional ones in any order. An optional argument before a required one is still rejected there.

#### Ordered text and media

A user message's `content` is either a string or an ordered array of parts. Use the array when the position of an image inside the text matters — multiple-choice options that are pictures, illustrated forms, steps — so the model sees the text and every image in one turn, in order:

```javascript
const response = await model.run([{
  role: 'user',
  content: [
    { type: 'text', text: 'Which image shows the same place as ' },
    { type: 'media', content: '/images/place.jpg' },
    { type: 'text', text: '?\nA. ' },
    { type: 'media', content: imageABytes }, // raw bytes work too
    { type: 'text', text: '\nB. ' },
    { type: 'media', content: '/images/option-b.jpg' }
  ]
}])
```

Each media part becomes an `<__media__>` marker at its own position in the rendered turn — the same prompt llama-server builds from an OpenAI content-parts request. A part's `content` is an absolute path or a `Uint8Array`; media parts are only valid on user messages, and an unknown part type is rejected with `InvalidInputFormat`.

The alternative — one `{ role: 'user', type: 'media' }` message per part — keeps the order but renders each text part as its own user turn, so text that refers to "this image" ends up in a different turn from the image.

#### Batch inference

Load the model with `parallel >= 2`, then pass an array of prompts. Each chunk arrives tagged with the id of the sequence that produced it; `await()` returns results in input order.

```javascript
const model = new LlmLlamacpp({
  files: { model: ['/path/to/model.gguf'] },
  config: { device: 'gpu', gpu_layers: '99', ctx_size: '8192', parallel: '4' }
})
await model.load()

const prompts = [
  [{ role: 'user', content: 'Name a fruit.' }],
  [{ role: 'user', content: 'Name a country.' }],
  [{ role: 'user', content: 'Name a color.' }]
]

const response = await model.run(prompts)

// Stream tokens as they arrive, tagged by sequence id
response.onUpdate(({ id, chunk }) => {
  process.stdout.write(`[${id}] ${chunk}`)
})

// Ordered results once all sequences finish
const results = await response.await()
// Prompts passed as plain Message[] arrays get auto-minted ids: batch-1, batch-2, batch-3
// results: [ { id: 'batch-1', output: 'Apple' }, { id: 'batch-2', output: 'France' }, { id: 'batch-3', output: 'Blue' } ]
```

Pass `BatchPrompt` objects to supply a caller-assigned id or per-prompt `runOptions`. The `batch-` prefix is reserved for auto-minted ids and rejected on caller-assigned ones:

```javascript
const response = await model.run([
  { id: 'fruit',   prompt: [{ role: 'user', content: 'Name a fruit.' }] },
  { id: 'country', prompt: [{ role: 'user', content: 'Name a country.' }], runOptions: { generationParams: { temp: 0.2 } } }
])
```

#### Counting tokens

`calcTokens` returns how many tokens an input takes on the loaded model, without running it:

```javascript
const raw = await model.calcTokens({ text: 'Hello, world!' })

const prompt = await model.calcTokens({
  history: [{ role: 'system', content: 'You are a helpful assistant.' }],
  tools: [{ type: 'function', name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } }],
  text: 'Weather in Paris?'
})
```

- `text` alone is counted raw, with no chat template and no BOS.
- `history` takes the `Message[]` that `run()` takes, and `tools` takes tool definitions. Either one is rendered by the chat template as the opening request of a fresh conversation, with `text` (even empty) appended as the last user turn. The count includes BOS, and the generation prompt when the last turn is a user or tool turn, so it equals the `promptTokens` a fresh `run()` of the same conversation reports. Tools the template drops are not counted. On an encoder-decoder model `run()` encodes the prompt separately, so its `promptTokens` differs from this count.
- `tools` needs `text` or `history`, as `run()` can't render tools without a message.
- It never queues behind `run()`, so it answers while requests are generating.
- Errors:
  - A wrong-typed argument rejects with a `TypeError`.
  - Before `load()` or after `unload()` it rejects with `Model is not loaded`.
  - Other invalid input, media included, rejects with an error whose `code` is `InvalidArgument` and whose message starts with `calcTokens:`.
  - A conversation the chat template cannot render at all fails as it would in `run()`.

#### Continuing a reply and reading token log-probabilities

`generationParams.continue_final_message: true` leaves the last message, which must be an assistant message, open, so generation continues right after its `content`. `generationParams.top_logprobs: k` (1 to 50) emits a `logprobs` event for each sampled token, before any text it adds, with the sampled token and the `k` most likely tokens as `{ id, text, logprob }`. They are computed from the raw logits (log-softmax over the whole vocabulary), before temperature, grammar or any other sampler:

```javascript
const response = await model.run(
  [
    { role: 'user', content: 'Which agent should answer: "fix my Java build"?' },
    { role: 'assistant', content: '{"agent": "' }
  ],
  { generationParams: { continue_final_message: true, top_logprobs: 50, predict: 1, reasoning_budget: 0 } }
)
await response.await()

// An option's score: the probability of the top tokens whose text is the start of exactly one option name.
const options = ['coding', 'research', 'writing']
const scores = Object.fromEntries(options.map((name) => [name, 0]))
for (const { text, logprob } of response.logprobs[0].topLogprobs) {
  const matches = options.filter((name) => text.length > 0 && name.startsWith(text))
  if (matches.length === 1) scores[matches[0]] += Math.exp(logprob)
}
```

This needs options whose names do not share their first token, and whose first token is a complete character: each token's `text` is decoded on its own, so a character split across tokens arrives as U+FFFD and matches no option.

Every entry is also emitted live as `response.on('logprobs', cb)`. Events that fire before a listener is attached are not replayed, so read `response.logprobs` when the run may have produced them already. `response.logprobs` keeps every entry for the life of the response, listener or not, so a long `predict` with a large `top_logprobs` holds many entries. Entries and output text do not match one to one: an end-of-generation token has an entry but no text, an incomplete UTF-8 character's text is held back until it completes, and a reasoning opener the template forces open is text with no entry.

- `continue_final_message` is rejected when the last message is not an assistant message, carries `tool_calls` or has empty `content` (also once an inline reasoning block is moved out of it), when its `content` opens a reasoning block and does not close it, when the conversation can only be rendered by the legacy (non-Jinja) renderer, which cannot leave a message open, and together with `grammar`, `json_schema` or a `tool_choice` that demands a call, or with a grammar or JSON schema set at load, whose grammar would apply from the start of the reply instead of after the kept text. With reasoning on, the kept text follows a closed reasoning block that holds the message's `reasoning_content`, so the model does not reason before continuing.
- `top_logprobs` is rejected in a batch `run()`, with speculative decoding and with backend sampling (llama.cpp's `--backend-sampling`, passed through as the `backend-sampling` config key at load), which keeps only the sampler's candidates instead of the raw logits.

### 7. Release Resources

Unload the model when finished:

```javascript
try {
  await model.unload()
} catch (error) {
  console.error('Failed to unload model:', error)
}
```

### API behavior by state

The following table describes the expected behavior of `run`, `cancel` and `calcTokens` depending on the current state (idle vs jobs running). The two cancel entry points have different scopes:

- `response.cancel()` — **targeted**: cancels only the job (or batch group) that `run()` call produced, leaving other concurrent jobs running.
- `model.cancel()` — **global**: cancels every live job (in-flight and queued) at the moment of the call, plus any finetuning in progress.

| Current state | Action called | What happens |
|---------------|----------------|----------------------------------------------------------------|
| idle          | run            | **Allowed** — starts inference, returns `QvacResponse`        |
| idle          | cancel         | **Allowed** — no-op (no job to cancel); Promise resolves      |
| busy, `parallel: 1` (or `rejectWhenBusy: true`) | run | **Throw** — an `Error` with `code === 'RUN_BUSY'` (message `"Cannot set new job: a job is already set or being processed"`) the moment the slot pool is full. Branch on the code; the message is prose and may change |
| busy, `parallel >= 2` (default `rejectWhenBusy: false`) | run | **Allowed** — the job is admitted concurrently (continuous batching) or queued until a slot frees; each call gets its own independent `QvacResponse` |
| busy          | `response.cancel()` | **Allowed** — cancels only that response's job/group; Promise resolves when it has stopped |
| busy          | `model.cancel()`    | **Allowed** — cancels all live jobs; Promise resolves when they have stopped |
| idle or busy  | `calcTokens` | **Allowed** — counts without running and never queues behind a job; see [Counting tokens](#counting-tokens) |

Admission is controlled by `rejectWhenBusy` (instance-level `opts.rejectWhenBusy`, overridable per call via `runOptions.rejectWhenBusy`). Its default follows `parallel`: `true` for `parallel: 1` (busy runs fail fast, preserving the historical single-job contract) and `false` for `parallel >= 2` (busy runs queue behind the pool and start as slots free). With `parallel >= 2`, separate top-level `run()` calls are batched together into the same decode loop — see [Continuous Batching](./docs/continuous-batching.md).

"Full" is counted in slots, not calls: a batch run of N prompts is one job that occupies up to N slots, so with `parallel: 4` a single in-flight `run([p, p, p, p])` is enough to fail-fast a following run. An active finetune counts as full at any `parallel`, since it holds the model exclusively.

#### Prefill (cache warming) with `parallel >= 2`

A prefill-only run (`runOptions.prefill: true`) is admitted on a parallel model only when its product survives the slot teardown, i.e. it has a `cacheKey`: the warmed conversation stays in its slot for the next request on that key. A keyless prefill warms state no later request can count on (at most parked anonymously, first to be evicted), so it is rejected with `InvalidArgument`; run it on a `parallel: 1` model instead. The same rule applies per item in batch runs. See [cache-api.md](./docs/cache-api.md).

#### Cancelling a batch

`response.cancel()` on a `BatchResponse` cancels only that batch group — other concurrent runs (single or batch) keep going; `model.cancel()` cancels every live job. Within the cancelled group, when more prompts were submitted than the configured `parallel` slots the overflow prompts wait in an internal queue until a slot frees up, and cancel treats the two subsets differently, mirroring how cancelling a single request behaves:

- **In-flight prompts** (already decoding in a slot) are cancelled gracefully: they keep whatever they generated so far and the call resolves normally — no error.
- **Queued prompts** (still waiting, never admitted to a slot) had no chance to run and produced nothing. These are surfaced as an error rather than silent empty results: the batch call rejects with a `Cancelled` `StatusError`.

So a cancelled batch that contained queued prompts rejects with `Cancelled`; callers should handle that rejection rather than expecting empty strings for the un-run prompts. A single (non-batch) run resolves with an empty string once it has started, but rejects with `Cancelled` if it was still waiting in the scheduler's queue and so never ran at all — see [Cancellation semantics](./docs/continuous-batching.md#cancellation-semantics). Either way the rejection is an `Error` carrying the native **message** with no `code`: a job's asynchronous terminal is forwarded through addon-cpp's `Output::Error`, which keeps only the text, so `err.code` is not available here (unlike `RUN_BUSY`, which is built in JS and does carry one). Match on `err.message` for now.

Cancelling a queued job resolves immediately, whether or not the slots it was waiting for are held by an unrelated run — you never wait out someone else's generation to cancel your own queued work.


## Assessing fit

`assessFit` projects a load against the memory free right now. It reads GGUF metadata and never weight data, so the registry's weightless copy of a model answers the same as the model itself and the projection can run before anything is downloaded.

```js
const LlmLlamacpp = require('@qvac/llm-llamacpp')

const fit = await LlmLlamacpp.assessFit({
  modelPath: '/models/model.gguf',
  config: { device: 'gpu', 'ctx-size': '4096' }
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // one row per device the model is assigned to, then the host CPU
fit.devices[0] // { id, name, unified, usedBytes, freeBytes, totalBytes }
fit.stats // { ctxSize, gpuLayers }
fit.reason // set when `unknown`, e.g. 'cpu-load'
```

Each device row gives the memory the load takes on that device, as `usedBytes`, and the device's free and total memory. `id` is the PCI bus ID when the backend reports one, and the device name otherwise. `unified` is true for memory the host owns: the CPU, an integrated GPU, a GPU that shares the host's memory, Android's OpenCL GPU, and a device that reports no memory of its own, which takes the host's figures. With `load_mode: 'mmap'`, the host row leaves out the mapped weights, which the OS can evict.

On an iOS device every unified row shares the app's own memory limit, `os_proc_available_memory()`. Each such row's free memory is capped at that limit, and a load whose unified rows together take more than the limit less the margin does not fit. A limit of 0 means the app has none left.

`stats` is the load as the fit resolved it. On `fits`, `ctxSize` and `gpuLayers` are the context and GPU layer count the fitter settled on, which can be smaller than the load asked for. On `does-not-fit` they are the ones the load asked for.

`status` is `unknown` for a load the fitter cannot project, and `reason` names why: `cpu-load` for one placed on the CPU, `lora-adapter` or `projector` for one carrying a LoRA adapter or a multimodal projector, `fit-disabled` for one with `fit` turned off, `measurement-failed` when the fitter cannot break the load down per device, and `host-device-unavailable` when there is no host CPU row to report. `devices` is then empty and `stats` is `{}`.

The projection reads the model's vocabulary, and llama asserts on a vocabulary it finds inconsistent. An assert aborts the process instead of rejecting, so take the model from a source you trust, or call `assessFit` behind a process boundary.

`config` is the load, exactly as `loadModel` takes it. The projection resolves it with the same code that load runs, so every setting reaches the fitter the way it would reach the engine, and a load the engine would refuse rejects here. A setting left out takes llama's default.

With `spec-type: 'draft-mtp'` the MTP draft context is fitted next to the model, as the load fits it, and its memory is in the verdict and in the device rows; on a model or head without MTP layers the load fails, so the projection rejects. A DFlash or DSpark draft model or a Gemma 4 assistant is fitted the same way, measured next to the model since it reads the model's tensors, and is in the verdict and the rows too (see [Speculative decoding](#speculative-decoding-mtp-dflash-dspark)).

Pinning `gpu-layers` fixes the placement: the fitter keeps layers on the devices the load claimed, so the answer is for that exact placement. Leave it unset for a projection that can place the model itself.

`minCtxSize` sets a floor the fitter may not reduce the context below, defaulting to llama's own `fit-ctx` of 4096. `marginBytes` is the memory to leave free on every device. The load's own `fit-target`, 1 GiB per device by default, applies too, and the larger of the two binds. `backendsDir` is deprecated and ignored; `@qvac/fabric` discovers its backends automatically.

`assessFit` returns a Promise. Concurrent calls run one at a time within this addon.

A model the fitter cannot read, an invalid request, or a machine with no backend device rejects with an error whose message starts with `assessFit:` and names the cause.

## Fine-tuning

The library supports **LoRA finetuning** of GGUF models: train small adapter weights on top of a base model, then save the adapter and load it at inference time via the `lora` config option. You can pause and resume training from checkpoints.

For the full API, dataset format, parameters, and examples, see the **[Finetuning guide](docs/finetuning.md)**.

### Smart Home Showcase

A hands-on example that finetunes Qwen3-0.6B to act as a smart home tool-calling specialist. The base model tends to drift into conversational text or exhaust its token budget on reasoning — the finetuned adapter fixes both problems.

1. **Train** — [`smart-home-finetune.js`](./examples/finetune/showcase/smart-home-finetune.js) runs a 1-epoch causal LoRA finetune on a [215-sample dataset](./examples/input/smart_home_specialist_train.jsonl) of user requests paired with `<tool_call>` responses.
2. **Evaluate** — [`smart-home-finetuned-test.js`](./examples/finetune/showcase/smart-home-finetuned-test.js) runs the same prompts against the base model and the finetuned model, then prints a side-by-side comparison report (strictness, accuracy, thinking token usage, multi-turn stability).

> **Note on dataset diversity:** The training dataset intentionally includes tool-calling samples from many domains (medical, irrigation, quantum, etc.), not just the 4 smart-home tools used in evaluation. The goal is to teach the model the general *behavioral pattern* — produce structured `<tool_call>` output instead of conversational text — rather than memorize specific tool names. The evaluation then tests whether that pattern transfers to smart-home prompts the model wasn't explicitly drilled on.

```bash
# Train the adapter
bare examples/finetune/showcase/smart-home-finetune.js

# Compare baseline vs finetuned
bare examples/finetune/showcase/smart-home-finetuned-test.js
```


## Quickstart Example

Clone the repository and navigate to it:
```bash
cd llm-llamacpp
```

Install dependencies:
```bash
npm install
```

Run the quickstart example (uses examples/quickstart.js):
```bash
npm run quickstart
```


## Other examples

-   [SalamandraTA](./examples/salamandraTA.js) – Demonstrates SalamandraTA model usage.
-   [Multimodal](./examples/multiModal.js) – Demonstrates how to run multimodal inference.
-   [Multi-Cache](./examples/multiCache.js) – Demonstrates session handling and caching capabilities.
-   [Native Logging](./examples/nativelog.js) – Demonstrates C++ addon logging integration.
-   [Tool Calling](./examples/toolCalling.js) – Demonstrates tool calling capabilities.
-   [LoRA Finetuning](./examples/finetune/simple-lora-finetune.js) – Basic LoRA finetuning.
-   [LoRA Finetuning Pause/Resume](./examples/finetune/simple-lora-finetune-pause-resume.js) – Pause and resume finetuning.
-   [LoRA Inference](./examples/simple-lora-inference.js) – Inference with a finetuned LoRA adapter.
-   [Smart Home Finetune Showcase](./examples/finetune/showcase/smart-home-finetune.js) – Train a smart home tool-calling specialist, then [evaluate](./examples/finetune/showcase/smart-home-finetuned-test.js) baseline vs finetuned.
-   [Multi-GPU Benchmark](./examples/multiGpuBenchmark.js) – Compares single-GPU, layer-parallel, and tensor-parallel split modes.

## OCR with Vision-Language Models

In addition to pipeline-based OCR (`@qvac/ocr-ggml`), you can use vision-language models through `@qvac/llm-llamacpp` for OCR tasks. This is useful for structured document understanding (tables, forms, multi-column layouts) where traditional OCR pipelines struggle.

### Supported OCR Models

| Model | Params | Quantization | Description |
|-------|--------|-------------|-------------|
| LightON OCR-2 1B | 0.6B (LLM) + ~550M (vision) | Q4_K_M | OCR-specialized, full-page transcription, 11 languages |
| Unlimited-OCR | 3B (DeepseekV2 MoE) + SAM+CLIP vision | Q4_K_M | OCR-specialized, full-page document parsing with layout boxes + HTML tables |
| SmolVLM2-500M | 500M | Q8_0 | General vision-language, can follow targeted extraction prompts |

### LightON OCR-2

[LightON OCR-2](https://huggingface.co/noctrex/LightOnOCR-2-1B-ocr-soup-GGUF) is an OCR-specialized vision-language model (Apache 2.0) that produces detailed markdown/HTML output with tables. It supports 11 languages: English, French, German, Spanish, Italian, Dutch, Portuguese, Polish, Romanian, Czech, and Swedish.

**Characteristics:**
- Always does full-page transcription regardless of prompt
- Produces detailed structured output (markdown tables, HTML)
- Requires `--jinja` flag / jinja chat template in llama.cpp
- Requires both LLM model and F16 mmproj (vision projector)

**Performance (Pixel 10 Pro, CPU-only, Q4_K_M + F16 mmproj):**
- Image encode: ~30s (768x1024 image)
- Prompt eval: 26.6 t/s
- Generation: 4.14 t/s

**Usage Example:**

```js
const LlmLlamacpp = require('@qvac/llm-llamacpp')
const fs = require('bare-fs')
const path = require('bare-path')

const dirPath = path.resolve('./models')

const model = new LlmLlamacpp({
  files: {
    model: [path.join(dirPath, 'LightOnOCR-2-1B-ocr-soup-Q4_K_M.gguf')],
    projectionModel: path.join(dirPath, 'mmproj-F16.gguf')
  },
  config: {
    device: 'cpu',
    gpu_layers: '0',
    ctx_size: '4096',
    temp: '0.1',
    predict: '2048'
  },
  logger: console
})

await model.load()

const imageBytes = new Uint8Array(fs.readFileSync('./document.png'))

const messages = [
  { role: 'user', type: 'media', content: imageBytes },
  { role: 'user', content: 'Extract all text from this image and format it as markdown.' }
]

const response = await model.run(messages)
const output = []

response.onUpdate(token => {
  output.push(token)
})

await response.await()

console.log(output.join(''))

await model.unload()
```

### Unlimited-OCR

[Unlimited-OCR](https://huggingface.co/baidu/Unlimited-OCR) is a 3B OCR-specialized vision-language model (Apache 2.0), an advancement of DeepSeek-OCR. It parses full-page documents into text with layout regions (`<|det|>` boxes) and reconstructs tables as HTML — useful for invoices, forms, and scanned reports.

**Characteristics:**
- DeepEncoder vision tower (SAM ViT-B + CLIP-L) + DeepseekV2 MoE decoder
- Emits `<|det|>type [x0,y0,x1,y1]<|/det|>` layout regions and `<table>…</table>` structure
- Requires both the LLM model and the **F16** mmproj (keep the vision projector at F16 — quantizing it hurts OCR accuracy)
- Requires `qvac-fabric >= 9840` (ships the `deepseek2-ocr` engine + `deepseekocr` clip projector)
- **Prompt matters:** use `document parsing.` (layout + tables), `Multi page parsing.` (long docs), or `Free OCR. ` (plain text). A generic "extract the text" prompt yields near-empty output.

**Usage Example:**

```js
const LlmLlamacpp = require('@qvac/llm-llamacpp')
const fs = require('bare-fs')
const path = require('bare-path')

const dirPath = path.resolve('./models')

const model = new LlmLlamacpp({
  files: {
    model: [path.join(dirPath, 'unlimited-ocr-Q4_K_M.gguf')],
    projectionModel: path.join(dirPath, 'mmproj-unlimited-ocr-F16.gguf')
  },
  config: {
    device: 'cpu',
    gpu_layers: '0',
    ctx_size: '8192',
    temp: '0',
    predict: '2048'
  },
  logger: console
})

await model.load()

const imageBytes = new Uint8Array(fs.readFileSync('./document.png'))

const messages = [
  { role: 'user', type: 'media', content: imageBytes },
  { role: 'user', content: 'document parsing.' }
]

const response = await model.run(messages)
const output = []

response.onUpdate(token => {
  output.push(token)
})

await response.await()

console.log(output.join(''))

await model.unload()
```

## Architecture

See [docs/](./docs) for a detailed explanation of the architecture and data flow logic.


## Benchmarking

Comprehensive benchmarking suite for evaluating **@qvac/llm-llamacpp addon** (native C++ GGUF) on reasoning, comprehension, and knowledge tasks. Supports single-model evaluation and comparative analysis vs **HuggingFace Transformers** (Python).

**Supported Datasets:**
- **SQuAD** (Reading Comprehension) - F1 Score
- **ARC** (Scientific Reasoning) - Accuracy
- **MMLU** (Knowledge) - Accuracy
- **GSM8K** (Math Reasoning) - Accuracy

```bash
# Single model evaluation
npm run benchmarks -- \
  --gguf-model "bartowski/Llama-3.2-1B-Instruct-GGUF:Q4_0" \
  --samples 10

# Compare addon vs transformers
npm run benchmarks -- \
  --compare \
  --gguf-model "bartowski/Llama-3.2-1B-Instruct-GGUF:Q4_0" \
  --transformers-model "meta-llama/Llama-3.2-1B-Instruct" \
  --hf-token YOUR_TOKEN \
  --samples 10
```

**Platform Support**: Unix/Linux/macOS (bash), Windows (PowerShell, Git Bash)

**→ For detailed guide, see [benchmarks/README.md](./benchmarks/README.md)**

## Tests

Integration tests are located in [`test/integration/`](./test/integration/) and cover core functionality including model loading, inference, tool calling, multimodal capabilities, and configuration parameters.  
These tests help prevent regressions and ensure the library remains stable as contributions are made to the project.

Unit tests are located in [`test/unit/`](./test/unit/) and test the C++ addon components at a lower level, including backend selection, cache management, chat templates, context handling, and UTF8 token processing.  
These tests validate the native implementation and help catch issues early in development.

**C++ unit test models** live under `models/unit-test/` (resolved from the test binary via `../../../models/unit-test`). `npm run test:cpp:run` downloads missing files automatically (cross-platform Node script). To prefetch or refresh without running tests:

```bash
npm run test:cpp:models      # every fixture referenced by test/unit (includes
                             # the optional 8-shard Llama set that CI skips)
npm run test:cpp:models:ci   # exactly what CI's cpp:tests target downloads
                             # (project.json); matches what CI exercises
```

First-run downloads pull several GB, mostly from Hugging Face. Every fixture is SHA256-verified against a digest pinned in `scripts/download-unit-test-models.js`; mismatched or partial files are re-downloaded automatically. Set `HF_TOKEN` if a repo requires authentication. Fixtures pinned by `s3Path` (currently `bitnet_b1_58-large-TQ2_0.gguf`) are copied from the QVAC model registry bucket and need `MODEL_S3_BUCKET` plus AWS credentials; if either is missing or the copy fails, a local run skips the fixture with a warning and its tests skip, while `--ci` fails. Override paths with env vars such as `SHARDED_MODEL_FIRST_SHARD_PATH` or `BITNET_MODEL_PATH` (see `test/unit/test_common.hpp`).

### Fuzzing

`forLogMessage`, `toLowerAscii`, and `matchesAnyStopString` have a
[Google FuzzTest][fuzztest] target, `llm-string-fuzz`. Fuzzing is Linux-only:
it needs clang with libFuzzer and AddressSanitizer, CMake 3.25 or newer,
[vcpkg](https://vcpkg.io/) (set `VCPKG_ROOT`) and `bare-make`. The target does
not link `@qvac/fabric`, so it runs with full ASan and LeakSanitizer.

```bash
npm install
npm run fuzz                     # bounded run of every FUZZ_TEST, as Linux CI does
npm run fuzz:continuous          # coverage-guided, one FUZZ_TEST at a time
npm run fuzz:continuous -- LlmStringFuzz.MatchesAnyStopNeverCrashes --fuzz_for=30m
```

Flags other than `--continuous` and `--build-dir` go to the fuzz binary. See
[`docs/architecture/ADDON-FUZZING.md`](../../docs/architecture/ADDON-FUZZING.md)
for the fuzzing design, the vcpkg-supplied FuzzTest stack, and how to add a
target.

[fuzztest]: https://github.com/google/fuzztest

## Glossary

• **Bare Runtime** – Small and modular JavaScript runtime for desktop and mobile. [Learn more](https://docs.pears.com/reference/bare-overview).

## License

This project is licensed under the Apache-2.0 [License](./LICENSE) – see the LICENSE file for details.

_For questions or issues, please open an issue on the GitHub repository._
