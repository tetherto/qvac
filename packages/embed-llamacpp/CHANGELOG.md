# Changelog

## [0.68.0] - 2026-12-29

### Changed

- `@qvac/fabric` dependency bumped `^0.41.0` -> `^0.42.0`, which carries
  `qvac-fabric` `12429.5.0` -> `12429.6.0` ([#6496](https://github.com/tetherto/qvac/pull/6496)).
  The runtime improves Qwen4 and DFlash2 on Metal and Vulkan, fixes BF16
  copies and unaligned CUDA inputs, and packages Bergamot and IndicTrans.
  The source release also updates speech and diffusion engines. Mobile
  development and peer dependencies move to `^0.42.0` together.
- Rebuild native addons for the changes to `common_params` and
  `common_speculative_deferred_seq`. All addons in a process must use the
  same Fabric minor. Update RPC clients and servers together from protocol
  124 to 126. Mobile apps must update `@qvac/fabric` and the matching
  Android or iOS package together.
- This package needed no code change for the new Fabric runtime.

## [0.67.0] - 2026-12-22

### Changed

- `@qvac/fabric` dependency bumped `^0.40.0` -> `^0.41.0`, which carries
  `qvac-fabric` `12429.4.0` -> `12429.5.0`
  ([#6445](https://github.com/tetherto/qvac/pull/6445)): Qwen4-35B-A3B with a
  DFlash2 draft on Apple GPUs and on Strix Halo (RADV GFX11) Vulkan, with the
  deferred gated delta net commit and ragged ubatches; DFlash2 taps, graph
  slots and per-sequence width rules, and ngram-copy and prompt-copy drafts;
  Cohere Transcribe 2.0 and Core ML parts of Qwen3-TTS in mtmd; the Core ML
  FFN sidecar for the Qwen3.5-0.8B and 9B vision encoders and Qwen3.5 batched
  decode; `mtmd_get_memory_usage()` keeps the application's log callback; and
  CPU `GET_ROWS` uses all threads for large inputs. The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.41.0` with it.
- `@qvac/fabric` 0.41 changes the `common_speculative_*` signatures and the
  `common_params_speculative*`, `common_speculative_draft_params` and
  `mtmd_context_params` structs, so native code built against its headers
  needs the 0.41 runtime. Every addon loaded in one process must resolve the
  same `@qvac/fabric` minor. The RPC protocol moves from 123 to 124, so
  `ggml-rpc-server` and its clients must come from the same release. Mobile
  apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.41.0` together.
- This package needed no code change for the new fabric.

## [0.66.0] - 2026-12-17

### Changed

- `@qvac/fabric` dependency bumped `^0.39.0` -> `^0.40.0`, which carries
  `qvac-fabric` `12429.3.0` -> `12429.4.0`
  ([#6386](https://github.com/tetherto/qvac/pull/6386)): dense Qwen3.5 GGUFs
  with merged `attn_qkv_gate` weights no longer abort on the ragged ubatch
  path; two equal-sized images in one Qwen-VL encoder batch no longer assert;
  fit measurements match the allocated context and cover Qwen-VL's real
  encode; the Adreno OpenCL Q8_0 mat-vec kernel honours view offsets and `SUM`
  runs as `SUM_ROWS`; the CPU backend accepts grouped FP16 outer products;
  mtmd gains Qwen3-TTS; `LLAMA_MMAP_NORMAL=1` on Android maps models without
  startup prefetch; and the `gemma4` and `qwen3-coder` chat parsers report
  their tool markers. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.40.0` with it.
- `@qvac/fabric` 0.40 adds fields to `common_chat_params`,
  `common_chat_parser_params`, `common_chat_session_params`, `common_params`
  and `mtmd_context_params`, and adds ggml tensor flags, so native code built
  against its headers needs the 0.40 runtime. Every addon loaded in one process
  must resolve the same `@qvac/fabric` minor. The RPC protocol is unchanged.
  Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.40.0` together.
- This package needed no code change for the new fabric.

## [0.65.0] - 2026-12-11

### Changed

- `@qvac/fabric` dependency bumped `^0.38.0` -> `^0.39.0`, which carries
  `qvac-fabric` `12429.2.0` -> `12429.3.0`
  ([#6286](https://github.com/tetherto/qvac/pull/6286)): the Linux arm64 CUDA
  module adds the DGX Spark MiniMax-H3 flash attention and BF16 projections,
  both off unless enabled, and ships their license notices; Core ML FFN can run
  part of the Qwen3.5-2B/4B vision encoder (`--coreml-ffn-vision`, off by
  default), gains `--no-coreml-ffn` and stays off when Metal compute buffers
  are private; `LLAMA_ARG_NO_<X> = true` in a preset disables `<X>`; and an
  Inkling response format accepts at most one thinking block before the JSON.
  The mobile dev and peer dependencies `@qvac/fabric-android-arm64` /
  `@qvac/fabric-ios` move to `^0.39.0` with it.
- `@qvac/fabric` 0.39 raises `GGML_MAX_NAME` 128 -> 160, which changes
  `struct ggml_tensor`, moves the RPC protocol 122 -> 123, and adds
  `coreml_ffn_cache` to `mtmd_context_params` and `coreml_ffn_vision` to
  `common_params`, so native code built against its headers needs the 0.39
  runtime. Every addon loaded in one process must resolve the same
  `@qvac/fabric` minor, and RPC peers must run the same release. Mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.39.0` together.
- This package needed no code change for the new fabric.

## [0.64.0] - 2026-12-10

### Breaking

- Removed Laya decision models from this package: `LayaDecisions`,
  `LayaInterface`, `mapLayaEvent`, the `Laya*` types, the `laya.js` /
  `laya.d.ts` entry and the native `createLayaInstance`. Laya runs in
  `@qvac/decision-ggml`, through `DecisionEngine`, which needs GGUFs from
  upstream llama.cpp's converter: the fabric-format Laya files this package
  loaded (`general.architecture` `laya`) do not load there. Its answers have
  no `answer_confidence` or `action` (`action.act_probability`), so code that
  reads either must change; `confidence` is still reported. See
  [Laya models](../decision-ggml/README.md#laya-models) in the decision-ggml
  README ([#6203](https://github.com/tetherto/qvac/pull/6203)).

## [0.63.0] - 2026-12-08

### Changed

- `@qvac/fabric` dependency bumped `^0.36.0` -> `^0.38.0`, which carries
  `qvac-fabric` `12429.1.0` -> `12429.2.0`
  ([#6205](https://github.com/tetherto/qvac/pull/6205)): the memory fit counts
  the host weights a load keeps resident (CPU-repacked weights, and mapped
  weights next to a GPU that shares host memory); CUDA flash attention compiles
  four more K/V type pairs, and the Windows CUDA module runs NVRTC fusion, which
  needs `nvrtc64_*.dll` in the CUDA toolkit or backend selection falls back to
  Vulkan; macOS arm64 and iOS builds can run the Core ML FFN sidecar; and
  `ggml_farthest_point_sample` and split-half Flux RoPE are added. It includes
  0.37's runtime exports for upstream `server-context` and its record of the
  `qvac-fabric` port it is built from
  ([#6183](https://github.com/tetherto/qvac/pull/6183)). The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.38.0` with it.
- `@qvac/fabric` 0.38 moves the RPC protocol 121 -> 122 (it appends
  `GGML_OP_FARTHEST_POINT_SAMPLE`; no existing op id moves) and adds
  `model_copied` and `model_wrapped` to `common_device_memory_data` in
  `common/fit.h`, so native code built against its headers needs the 0.38
  runtime. Every addon loaded in one process must resolve the same
  `@qvac/fabric` minor, and RPC peers must run the same release. Mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.38.0` together.
- `assessFit()` follows the fabric's fit, which now counts the host weights a
  load keeps resident, so some verdicts change. The host row's `usedBytes`
  counts the same weights as the verdict: evictable mapped pages stay out,
  while weights the CPU repacks, weights a load reads or locks into memory,
  and mapped weights next to a GPU that shares host memory (as on Apple
  silicon) count.

## [0.62.0] - 2026-12-04

### Changed

- `@qvac/fabric` dependency bumped `^0.35.0` -> `^0.36.0`, which carries
  `qvac-fabric` `12032.4.0` -> `12429.0.0`
  ([#6139](https://github.com/tetherto/qvac/pull/6139)): the fabric moves to
  upstream llama.cpp `b12429` and shares one ggml core between the fabric and
  its dynamically loaded backends on Linux, Windows and Android; Metal runs
  NVFP4 weights; and speculative decoding on recurrent and hybrid models keeps
  a sequence's rollback snapshots when a ubatch moves its cell. The mobile dev
  and peer dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move
  to `^0.36.0` with it.
- `@qvac/fabric` 0.36 moves the RPC protocol 119 -> 121 (upstream removed
  `GGML_OP_ADD1` and `GGML_OP_DIAG_MASK_*`, so later op ids move) and drops or
  changes functions in `ggml.h`, `llama.h` and `common/fit.h`, so native code
  built against its headers needs the 0.36 runtime. Every addon loaded in one
  process must resolve the same `@qvac/fabric` minor, and RPC peers must run
  the same release. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.36.0` together.
- The memory fit calls the `b12429` fit API, which takes the model paths as
  a list (`paths_model`) and reports `hp_ngl_skip`.

## [0.61.0] - 2026-12-02

### Added

- `assessFit` takes `kind`, typed as `EmbedFitKind`: `embedding` (the
  default) or `rerank`. A `rerank` fit applies the `Reranker` load's own
  context setup, so its context is the batch size
  ([#6071](https://github.com/tetherto/qvac/pull/6071)).
- An `unknown` `assessFit` result carries `reason`, typed as
  `EmbedFitUnknownReason`: `cpu-load`, `lora-adapter`, `projector`,
  `fit-disabled`, `measurement-failed` or `host-device-unavailable`
  ([#6070](https://github.com/tetherto/qvac/pull/6070)).

### Changed

- `@qvac/fabric` dependency bumped `^0.34.0` -> `^0.35.0`, which carries
  `qvac-fabric` `12032.2.0` -> `12032.4.0`
  ([#6101](https://github.com/tetherto/qvac/pull/6101)): Inkling 2 speed-ups on
  Vulkan, Metal and CUDA, RDNA3 Vulkan mat-mul and MoE paths, the Paravirtual
  GPU of Intel macOS VMs skipped by Metal so work runs on CPU instead of
  returning wrong results, and CUDA `IM2COL_3D` on strided inputs. The
  server-context build option, Hexagon and `engines/speech` changes are not
  built into `@qvac/fabric`. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.35.0` with it.
- `@qvac/fabric` 0.35 gives `common_json_error` an out-of-line virtual
  destructor, so native code built against its headers needs the 0.35
  runtime. The RPC protocol stays at 119. Every addon loaded in one process
  must resolve the same `@qvac/fabric` minor. Mobile apps must move
  `@qvac/fabric` and `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to
  `0.35.0` together.
- This package needed no code change for the new fabric.
- An `embedding` fit runs the `GGMLBert` load's own context setup, so it
  rejects rank pooling, from `pooling: 'rank'` or the GGUF, as the load does
  ([#6071](https://github.com/tetherto/qvac/pull/6071)).

## [0.60.0] - 2026-12-01

### Changed

- With `files.projectionModel`, the load caps the per-image token budget
  (`image-max-tokens`, or the projector's default) to half of `batch_size`,
  with a warning, as llama-server does. A large image now embeds with a small
  `batch_size` instead of failing with `InputTokensExceedBatchSize`. At the
  default `batch_size` of 2048, EmbeddingGemma 2's budget goes from 1120 to
  1024 tokens, so the embeddings of the largest images change slightly
  ([#5645](https://github.com/tetherto/qvac/pull/5645)).

## [0.59.1] - 2026-11-27

### Changed

- `@qvac/fabric` dependency bumped `^0.33.0` -> `^0.34.0`, which carries
  `qvac-fabric` `12032.0.1` -> `12032.2.0`
  ([#6016](https://github.com/tetherto/qvac/pull/6016)): Inkling 2 and
  Inkling 2 Mini with the DSpark and DFlash2 speculative drafters, qwen4exp
  sparse attention over per-token K/V rows, and Vulkan fusions and RDNA3 and
  RDNA4 matmul tuning. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.34.0` with it.
- `@qvac/fabric` 0.34 changes the RPC protocol from 118 to 119 and the
  `common.h` structs, so it is not ABI-compatible with 0.33.x. Every addon
  loaded in one process must resolve the same `@qvac/fabric` minor.
  This is a patch release, so existing caret ranges pick it up: mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.34.0` together.
- This package needed no code change for the new fabric.

## [0.59.0] - 2026-11-23

### Changed

- `@qvac/fabric` dependency bumped `^0.31.0` -> `^0.33.0`, which carries
  `qvac-fabric` `11739.5.0` -> `12032.0.0`
  ([#5923](https://github.com/tetherto/qvac/pull/5923)): fabric rebased onto
  upstream b12032, faster few-row CUDA and Vulkan mat-muls, CUTLASS FP4 matmuls
  for compute capability 12.x GPUs, and WebGPU fixes. It also brings 0.32's
  Linux x64 CUDA package split
  ([#5824](https://github.com/tetherto/qvac/pull/5824)), which installs CUDA
  automatically. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.33.0` with it.
- `@qvac/fabric` 0.33 changes the RPC protocol from 117 to 118 and the
  `common.h` and `mtmd` structs, so it is not ABI-compatible with 0.31.x or
  0.32.x. Every addon loaded in one process must resolve the same
  `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.33.0` together.
- This package needed no code change for the new fabric.

## [0.58.1] - 2026-11-23

### Changed

- `audio-max-seconds` and `image-max-megapixels` are now enforced by fabric's
  mtmd-helper, against the length and size its own decoders read, before it
  allocates the decoded output
  ([#5782](https://github.com/tetherto/qvac/pull/5782)). The addon's own audio
  header parser (`AudioLengthLimit`) is gone: it had to match each decoder by
  hand and could not size a free-format MP3, so it rejected every one. Audio
  over the limit is still rejected with `UnsupportedMedia`, and a free-format
  MP3 within it now embeds. Audio whose length cannot be read before decoding
  (e.g. a FLAC without a sample count) is still rejected, now with
  `cannot decode the audio`. Images keep the header check that rejects formats
  stb_image cannot read (WebP, video).

## [0.58.0] - 2026-11-19

### Changed

- `@qvac/fabric` dependency bumped `^0.30.1` -> `^0.31.0`, which carries
  `qvac-fabric` `11739.3.0#1` -> `11739.4.0`
  ([#5831](https://github.com/tetherto/qvac/pull/5831)): opt-in WebGPU builds,
  mtmd-helper decode limits, Core ML FFN prefill for Qwen3.5 0.8B and 2B,
  OpenCL fixes for device-side uploads, GROUP_NORM and long flash-attention
  chunks, the XDNA fused decode and host-decode fallback, and TurboVec IVF
  lists stored contiguously. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.31.0` with it.
- `@qvac/fabric` 0.31 adds fields to `common_params_speculative_draft` and the
  `mtmd_helper_*` structs, so it is not ABI-compatible with 0.30.x. The RPC
  protocol stays at 117. Every addon loaded in one process must resolve the
  same `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.31.0` together.
- This package needed no code change for the new fabric.
- `qvac-lib-inference-addon-cpp` dependency floor raised `1.5.0` -> `1.7.0`
  ([#5812](https://github.com/tetherto/qvac/pull/5812)). 1.6.0 lets runtime
  stat values be strings (`RuntimeStatValue`), and 1.7.0 adds
  `JsAsyncTask::runOn` for running async work on an addon-owned executor.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.57.0] - 2026-11-16

### Changed

- `@qvac/fabric` dependency bumped `^0.29.0` -> `^0.30.1`, which carries
  `qvac-fabric` `11739.2.1` -> `11739.3.0#1`
  ([#5781](https://github.com/tetherto/qvac/pull/5781),
  [#5787](https://github.com/tetherto/qvac/pull/5787)): the fused Flux RoPE,
  logical buffer-capacity queries with a Vulkan provider, DSpine draft models,
  Metal `IM2COL_3D`, OpenCL (Adreno) ops for the speech engines, and fixes for
  the RPC device's ragged ops, the CPU AMX matmul and CPU `IM2COL_3D`. 0.30.0
  was not published for every platform, so the range starts at `0.30.1`. The
  mobile dev and peer dependencies `@qvac/fabric-android-arm64` /
  `@qvac/fabric-ios` move to `^0.30.1` with it.
- `@qvac/fabric` 0.30 shifts the `common_params` layout and moves the RPC
  protocol from 116 to 117, so it is not ABI-compatible with 0.29.x. Every
  addon loaded in one process must resolve the same `@qvac/fabric` minor.
  Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.30.1` together.
- This package needed no code change for the new fabric.

## [0.56.1] - 2026-11-11

### Changed

- `@qvac/fabric` dependency bumped `^0.28.0` -> `^0.29.0`, which carries
  `qvac-fabric` `11739.1.1` -> `11739.2.0`
  ([#5706](https://github.com/tetherto/qvac/pull/5706)): FP8 E4M3 weights and
  KV cache with CUDA FP8 matmuls, the ConvRot ops, ragged ubatches for
  qwen35 recurrent layers, a fix for speculative-draft sampling chains that
  shared buffers, and XDNA and Metal decode work. A caret on a `0.x` version
  locks the minor, so `^0.28.0` would not have resolved `0.29.0` on its own.
  The mobile dev and peer dependencies `@qvac/fabric-android-arm64` /
  `@qvac/fabric-ios` move to `^0.29.0` with it.
- `@qvac/fabric` 0.29.0 renumbers the TurboQuant and PolarQuant KV-cache types
  (43-50 -> 52-59) and moves the RPC protocol from 113 to 116, so it is not
  ABI-compatible with 0.28.x. Every addon loaded in one process must resolve
  the same `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.29.0` together.
- This package needed no code change for the new fabric.

## [0.56.0] - 2026-11-09

### Fixed

- `./binding.js` is now in the package `exports`, so mobile test apps can bundle
  the integration tests that require it (`model-loading.test.js`). Without it,
  the mobile test-app bundle failed with `PACKAGE_PATH_NOT_EXPORTED`
  ([#5638](https://github.com/tetherto/qvac/pull/5638)).

### Changed

- `@qvac/fabric` dependency bumped `^0.26.0` -> `^0.28.0`, which carries
  `qvac-fabric` `11739.0.0` -> `11739.1.1`
  ([#5574](https://github.com/tetherto/qvac/pull/5574),
  [#5658](https://github.com/tetherto/qvac/pull/5658)): the Linux x64 package
  ships the AMD XDNA backend (system XRT 2.25 or newer to load it), which falls
  back to the CPU on any setup error, plus OpenCL, TurboQuant and mtmd fixes.
  A caret on a `0.x` version locks the minor, so `^0.26.0` would not have
  resolved `0.28.0` on its own. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.28.0` with it.
- `@qvac/fabric` 0.28.0 adds four fields to `common_params`, which this addon
  uses, so it is rebuilt against the 0.28.0 headers and is not ABI-compatible
  with 0.26.x. Every addon loaded in one process must resolve the same
  `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.28.0` together.

## [0.55.0] - 2026-11-04

### Breaking

- Removed model-weight streaming from `GGMLBert`, `LayaDecisions` and `Reranker`.
  `files.model` now accepts exactly one absolute disk path: a single GGUF or
  only its first shard. All shards must already be in the same directory.
  Multiple paths and weight buffers are rejected; the `loadWeights()` API
  has been removed ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Renamed `pickPrimaryGgufPath` to `validateModelPath`. `files.model` is typed
  as a one-element tuple so TypeScript also rejects multi-path model inputs
  ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Removed addon-side shard-name expansion. Fabric discovers and reads disk
  shards from the first GGUF, preventing excessive allocation from a shard
  count embedded in a filename. Tensor-name companion files are not needed
  ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Reranker classifier checks still inspect all disk shards, using the bounded
  shard count in the GGUF header ([#5398](https://github.com/tetherto/qvac/pull/5398)).

### Changed

- `@qvac/fabric` dependency bumped `^0.25.0` -> `^0.26.0`, which carries
  `qvac-fabric` `11259.2.0` -> `11739.0.0`
  ([#5331](https://github.com/tetherto/qvac/pull/5331)):
  a rebase onto upstream llama.cpp b11739, TurboVec 1.1.2, an mtmd
  image-resize fix, and Linux CUDA, Jetson and HIP backend modules that load
  in hosts without libstdc++ (such as `bare-sidecar`) instead of falling back
  to the CPU. A caret on a `0.x` version locks the minor, so `^0.25.0`
  would not have resolved `0.26.0` on its own. The mobile dev dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.26.0` with it.
- `@qvac/fabric` 0.26.0 changes the `common` library's API and is not
  ABI-compatible with 0.25.x, so every addon loaded in one process must resolve
  the same `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.26.0` together.
- The addon fills its `llama_batch` with its own helpers, since fabric's
  `common` library dropped `common_batch_clear` and `common_batch_add`
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).

### Fixed

- With a projector that resizes images dynamically, half-way image dimensions
  round to even, as the reference implementation does, so such an image can
  get a different token count and embedding than on 0.54.0
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).

## [0.54.0] - 2026-11-03

### Breaking

- `assessFit` returns `{ status, devices, stats }`: a row per device, then the
  host CPU, and the resolved `ctxSize` and `gpuLayers`. `status` is `fits`,
  `does-not-fit` or `unknown`. An unreadable model or an invalid request
  rejects ([#5470](https://github.com/tetherto/qvac/pull/5470)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5470](https://github.com/tetherto/qvac/pull/5470)).

## [0.53.1] - 2026-10-29

### Changed

- `@qvac/fabric` dependency bumped `^0.24.0` -> `^0.25.0`, which carries
  `qvac-fabric` `11259.1.0` -> `11259.2.0`
  ([#5435](https://github.com/tetherto/qvac/pull/5435)): a bound on the PNG
  zlib decode, an RPC server graph-cache fix, DeepSeek V4.1 Flash and CUDA
  top-k fixes. A caret on a `0.x` version locks the minor, so `^0.24.0` would
  not have resolved `0.25.0` on its own. The mobile dev dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.25.0` with it.
- `@qvac/fabric` 0.25.0 changes the layout of `common_params` and
  `common_chat_msg`, so every addon loaded in one process must resolve the
  same `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.25.0` together.
- The Core ML embedding sidecar API added in this fabric is not built into the
  shared runtime, so embeddings keep running on ggml. No API change for this
  package.

## [0.53.0] - 2026-10-27

### Changed

- `@qvac/fabric` dependency bumped `^0.23.1` -> `^0.24.0`, which carries
  `qvac-fabric` `11259.0.1` -> `11259.1.0`
  ([#5374](https://github.com/tetherto/qvac/pull/5374)): an opt-in deferred
  gated delta net state commit for Qwen3.5 / Qwen3.5-MoE speculative decoding
  and the two ggml ops it adds. A caret on a `0.x` version locks the minor, so
  `^0.23.1` would not have resolved `0.24.0` on its own. The mobile dev
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.24.0` with it.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.24.0` together.
- No API change for this package.

## [0.52.1] - 2026-10-26

### Added

- Image and audio embeddings for multimodal embedding models such as
  EmbeddingGemma 2 ([#5237](https://github.com/tetherto/qvac/pull/5237)).
  `files.projectionModel` takes the model's mmproj; `run()` then also takes
  `{ inputs: [...] }`, each input a string or an ordered array of text and
  `{ media: Uint8Array }` parts, one embedding per input. Inputs without
  media keep the text path.
- Projector options `image-max-tokens`, `image-min-tokens`,
  `mmproj-no-audio`, `mmproj-use-gpu`, `image-max-megapixels` and
  `audio-max-seconds` (default 600), each also in its underscore form. Set
  without `files.projectionModel`, they fail the load with
  `InvalidConfiguration`.
- Error codes `UnableToLoadProjectionModel`, `UnsupportedMedia` and
  `MediaEncodeFailed`.
- `assessFit` takes the load's `projectionModel` and refuses a multimodal
  load with `unsupported-config`, since the fitter does not count a
  projector. An `error` result now carries a `message` naming the cause.

### Changed

- `@qvac/fabric` dependency bumped `^0.23.0` -> `^0.23.1`, which carries
  `qvac-fabric` `11259.0.0` -> `11259.0.1`
  ([#5339](https://github.com/tetherto/qvac/pull/5339)). `@qvac/fabric` 0.23.1
  requires the matching `@qvac/fabric-android-arm64` / `@qvac/fabric-ios`, so
  the mobile dev dependencies move to `^0.23.1`. They now take a caret, so a
  later fabric patch no longer needs a manifest change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.23.1` together.

### Fixed

- Embeddings are sized with `llama_model_n_embd_out`, so a model whose
  output width differs from its hidden size (EmbeddingGemma 2: 512 hidden,
  768-d output) no longer returns truncated vectors.

## [0.52.0] - 2026-10-20

### Changed

- `@qvac/fabric` dependency bumped `^0.22.0` -> `^0.23.0`, which carries
  `qvac-fabric` `11018.2.0` -> `11259.0.0`, a rebase onto upstream llama.cpp
  b11259 ([#5171](https://github.com/tetherto/qvac/pull/5171)). A caret on a
  `0.x` version locks the minor, so `^0.22.0` would not have resolved `0.23.0`
  on its own. The native API changes, so the native addon is rebuilt against
  the 0.23.0 headers.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.23.0` together.
- No API change for this package.

### Removed

- The RAG with TurboVec example and its desktop integration test, with the
  `@qvac/turbovec-ggml` dev dependency they needed
  ([#5259](https://github.com/tetherto/qvac/pull/5259)). Both packages pin
  `@qvac/fabric` by minor, so the dev dependency held this package on the
  previous fabric until `@qvac/turbovec-ggml` was released. Neither was
  published, and `IdMapIndex` still lives in `@qvac/turbovec-ggml`.

### Fixed

- Embedding loads with `n_parallel` 1 admit every prompt in a batch again on
  fabric b11259, which no longer lifts the sequence limit for a unified KV
  cache. The limit is `min(256, batch_size, ctx_size)`, so a `batch_size`
  below 256 no longer aborts the process, and a batch of many short prompts
  is split at the limit instead of failing to decode. The context reserves
  one output row per sequence, so a short-query workload now holds up to
  256 vocabulary-sized output rows.

## [0.51.0] - 2026-10-19

### Breaking

- `pooling: "rank"` is no longer a `GGMLBert` option, and a model whose GGUF
  defaults to rank pooling no longer loads in `GGMLBert`
  ([#4995](https://github.com/tetherto/qvac/pull/4995)). Rank pooling returns
  one classifier score per sequence, not an embedding, so `GGMLBert` read past
  the end of the result: the vectors were mostly zeros that changed on every
  run, and the process could crash. The load now fails with
  `UnsupportedEmbeddings` before the weights load. Load reranker models with
  `Reranker`.

### Added

- `Reranker` scores documents by relevance to a query with a reranker
  (cross-encoder) GGUF such as jina-reranker, bge-reranker or Qwen3-Reranker
  ([#4995](https://github.com/tetherto/qvac/pull/4995)).
  `run({ query, documents })` resolves to one score per document, in the
  order given; higher is more relevant. The query is paired with each
  document as llama-server's `/rerank` does, and the scores match fabric's
  `llama-embedding --pooling rank`. A GGUF that declares another pooling or
  has no classifier head is rejected before its weights load.
- Bounded FuzzTest coverage for `parseMainGpu` and
  `preferredBackendTypeFromString`. Linux C++ CI runs the suite after unit
  tests. The parsers compile without `@qvac/fabric`, so ASan and LeakSanitizer
  stay at full strength. No public addon API changes.

## [0.50.0] - 2026-10-16

### Breaking

- `IdMapIndex` and `IdMapIndexFilter` moved to the new `@qvac/turbovec-ggml`
  addon, with the same API, error names and snapshot formats. The
  `@qvac/embed-llamacpp/idMapIndex` subpath and the root `IdMapIndex` /
  `IdMapIndexFilter` exports are gone, and the vector index is no longer
  compiled into this addon. Replace
  `require('@qvac/embed-llamacpp/idMapIndex')` with
  `require('@qvac/turbovec-ggml/idMapIndex')`.

### Added

- `poll` and `poll-batch` are now documented public JavaScript load options.
  They control the main and batch GGML threadpool busy-wait levels; both
  default to `0`, `poll-batch` inherits an explicit `poll` when omitted, and
  values outside `0`–`100` are rejected
  ([#5083](https://github.com/tetherto/qvac/pull/5083)).

### Fixed

- Both GGML threadpools now default to `poll=0`, so GPU-offloaded embedding no
  longer keeps CPU workers busy-spinning between graph work
  ([#5083](https://github.com/tetherto/qvac/pull/5083)).

## [0.48.1] - 2026-10-15

### Fixed

- On Windows, `assessFit` no longer fails with `0xC06D007E` when it is the
  first fabric call in the process ([#5121](https://github.com/tetherto/qvac/pull/5121)). The addon now binds the
  delay-loaded `@qvac/fabric` runtime when it loads, and loading throws an
  error naming the fabric module if that fails.

## [0.48.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = EmbedLlamacpp.assessFit(request)` to `const fit = await EmbedLlamacpp.assessFit(request)`.

### Changed

- `@qvac/fabric` dependency bumped `^0.21.1` -> `^0.22.0`, which carries
  `qvac-fabric` `11018.1.0#1` -> `11018.2.0`
  ([#5064](https://github.com/tetherto/qvac/pull/5064)). A caret on a `0.x`
  version locks the minor, so `^0.21.1` would not have resolved `0.22.0` on
  its own. `GGML_MAX_NAME` is now 128, so the native addon is rebuilt against
  the 0.22.0 headers.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.22.0` together.
- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5070](https://github.com/tetherto/qvac/pull/5070)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

## [0.47.0] - 2026-10-14

### Breaking

- An explicit `backendsDir` is scanned as given. It is no longer a prebuilds
  root with `<host>/qvac__fabric` appended. Omit it and `@qvac/fabric` locates
  the backends it ships, next to its runtime.
- `resolveBackendsDir()` is removed.

### Changed

- `@qvac/fabric` dependency bumped `^0.20.0` -> `^0.21.1`, whose platform
  packages are now ordinary addons. This package declares them itself: the
  desktop ones as `optionalDependencies`, and `@qvac/fabric-android-arm64` and
  `@qvac/fabric-ios` as optional `peerDependencies`.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.21.1` together.

## [0.46.1] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.46.0] - 2026-10-09

### Added

- CUDA backend selection on Linux x64, Linux arm64 and Windows x64 NVIDIA
  hosts ([#4917](https://github.com/tetherto/qvac/pull/4917)). The CUDA module
  ships in `@qvac/fabric` 0.20.2+, and Windows needs a CUDA 13 install, whose
  runtime DLLs load from `%CUDA_PATH%\bin\x64`. If the module, driver or
  runtime is missing, selection falls through to Vulkan, then CPU.
- `backend` load option: a comma-separated GPU priority list of `cuda`,
  `vulkan`, `metal`, `opencl` or `auto`, for example `backend: 'vulkan'` to
  force Vulkan on an NVIDIA machine. An unrecognised name fails the load; a
  recognised name with no device present is skipped. `backend` cannot be
  combined with `split-mode`.

### Changed

- The default GPU order now puts CUDA before Vulkan, so an NVIDIA host that
  ran on Vulkan before now runs on CUDA. `CUDA_VISIBLE_DEVICES=-1` or
  `backend: 'vulkan'` restores Vulkan.
- An integer `main-gpu` indexes ggml's full device list, so the CUDA devices
  shift the indices an existing config was written against.
- A single-device load no longer auto-selects an RPC device; split loads still
  use RPC.
- In a split, one card registered by two backends is kept once.

## [0.45.0] - 2026-10-08

### Added

- `LayaDecisions` runs Laya decision models (`laya`, `laya-multilingual`,
  `laya-typed-decisions`): an encoder with a decision head that answers
  `choice`, `score` and `noul` questions about a text, a structured state or a
  conversation, one forward pass per question. Requests and responses are
  Laya's own JSON, typed in TypeScript; `states` answers several states in one
  call ([#4848](https://github.com/tetherto/qvac/pull/4848)).

  ```js
  const { LayaDecisions } = require('@qvac/embed-llamacpp')
  const laya = new LayaDecisions({ files: { model: [path] }, config: { device: 'gpu' } })
  await laya.load()
  const [result] = await (await laya.run({ state, questions })).await()
  ```

- Laya load options are an allowlist: `device` is required, `threads` and
  `threads-batch` may not exceed the CPU count, and any other key fails with
  `InvalidConfiguration`.
- New error codes `UnsupportedModel`, for a GGUF that is not a Laya checkpoint
  (detected before its weights load), and `InvalidRequest`.
- `LayaInterface`, `mapLayaEvent` and `pickPrimaryGgufPath` are exported.

### Changed

- The load path `GGMLBert` uses moved into a `LlamaModelLoader` shared with
  Laya. Embeddings are unchanged; native log lines about the load
  configuration now start with `[LlamaModelLoader]` instead of `[BertModel]`.

## [0.44.0] - 2026-10-06

### Breaking

- `assessFit` takes `config`, the map `loadModel` takes, in place of `params`,
  and resolves it with the load's own code. `config` names a device, as every
  load does ([#4841](https://github.com/tetherto/qvac/pull/4841)).

  ```js
  // before
  EmbedLlamacpp.assessFit({ modelPath, params: { 'ctx-size': '4096', 'gpu-layers': '0' } })
  // after
  EmbedLlamacpp.assessFit({ modelPath, config: { device: 'gpu', 'ctx-size': '4096', 'gpu-layers': '0' } })
  ```

- `assessFit` byte figures can differ: with `flash-attn` unset the resolver
  settles on `on`, which is what the load runs.
- `main-gpu: 'dedicated'`, `rpc-servers`, `flash-attn: 'auto'`,
  `prefetch-weights` and `tensor-read-lazy` now produce verdicts where they
  answered `unsupported-config`, and a LoRA adapter or a `cpu` device is
  refused.

### Changed

- `@qvac/fabric` dependency bumped `^0.19.0` -> `^0.20.0`, which carries
  `qvac-fabric` `10549.5.0` -> `11018.0.0`, the rebase onto upstream llama.cpp
  b11018. This package consumes the shared runtime via npm rather than building
  the vcpkg port, so the range bump is what picks up the new fabric. A caret on
  a `0.x` version locks the minor, so `^0.19.0` would not have resolved `0.20.0`
  on its own.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.20.0` together.

### Fixed

- The deprecated load flags `mmap`, `no-mmap`, `direct-io`, `no-direct-io`
  and `mlock` keep working with qvac-fabric 11018, which no longer accepts
  them. The addon maps them to `load-mode` for both loads and `assessFit`.

## [0.43.1] - 2026-09-30

### Changed

- `@qvac/fabric` dependency bumped `^0.18.0` -> `^0.19.0`, which carries
  `qvac-fabric` `10549.4.0` -> `10549.5.0` (CUDA and Metal fusion fixes, MoE
  expert caching defaulting to CUDA only, GLM-5 Next support). This package
  consumes the shared runtime via npm rather than building the vcpkg port, so
  the range bump is what picks up the new fabric. A caret on a `0.x` version
  locks the minor, so `^0.18.0` would not have resolved `0.19.0` on its own.
  No API change.
- MoE models on Metal and Vulkan no longer get an automatic expert cache.
  Set `moe-cache-mib: auto` to opt back in on those backends.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.19.0` together.

### Fixed

- `assessFit` now honours `moe-cache-mib: auto` the way the load does. The
  load's fit received that choice but the projection did not, so on Metal or
  Vulkan a MoE model's projected `gpuLayers` and `deviceBytes` could differ
  from the load.
## [0.43.0] - 2026-09-28

### Added

- `assessFit` projects an embedding load's memory demand against the memory
  free right now, without loading weights. It reads GGUF metadata only and
  applies the embedding load's own normalization: the micro-batch follows
  `batch-size`, a single sequence uses a unified KV cache, and the context is
  pinned to the model's trained context or capped at it. Exported from the
  package root with `EmbedFitRequest`, `EmbedFitResult`, `EmbedFitStatus` and
  `EmbedFitDevice` types ([#4664](https://github.com/tetherto/qvac/pull/4664)).

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and `resolveBackendsDir()` now takes the root from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.42.0] - 2026-09-23

### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, distributed-load improvements, MTP and fit correctness fixes,
  Windows backend loading fixes, and CUDA FP4 optimizations. No API change for
  this package.

## [0.41.3] - 2026-09-18

### Changed

- `@qvac/fabric` dependency bumped `^0.16.0` -> `^0.16.1`. Another hard floor: Android consumers built against `0.16.0` fail to load. That release named the ELF version node `QVAC_FABRIC_ABI_1` on every ELF target, so an Android addon records a `DT_VERNEED` that bionic cannot satisfy — `dlopen` fails and `bare` reports `ADDON_NOT_FOUND: Cannot find addon '.'` from `binding.js` before any model work. `0.16.1` names the node only where fabric owns the C++ runtime (Linux embedding libc++); Android keeps the anonymous node it had through `0.15.0`. An Android binary linked against `0.16.0` keeps the versioned imports and still fails, so this package has to be rebuilt. A caret on a `0.x` version locks the minor, so `^0.16.0` could still resolve `0.16.0`. Released as a patch rather than a minor so consumers already tracking the `0.41.x` line pick this up without a range change of their own. Linux binaries built against `0.16.0` are unaffected. Desktop was unaffected. No API change. Rationale: fabric `0.16.1` ([#4566](https://github.com/tetherto/qvac/pull/4566)).

## [0.41.2] - 2026-09-17

### Changed

- `@qvac/fabric` dependency bumped `^0.15.0` -> `^0.16.0`. Another hard floor, for the reason the last one turned out not to be enough on its own: `0.15.0` exported the C++ runtime, but nothing bound this addon to it. `bare`'s executable links GNU `libstdc++.so.6`, which puts a second complete C++ runtime in the process' **global** lookup scope — searched ahead of a `dlopen`'d module's own `DT_NEEDED` chain — so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolved from libstdc++ while fabric's exports went unused. `0.16.0` names its version node `QVAC_FABRIC_ABI_1`, which makes this module record a `DT_VERNEED` that libstdc++ cannot satisfy, and that is what completes the migration `0.41.0` started. A caret on a `0.x` version locks the minor, so `^0.15.0` could not have resolved `0.16.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.41.x` line pick this up without a range change of their own.
- The build now proves the pin instead of assuming it: `qvac_addon_finalize` reads the linked module with `readelf` and fails if any C++ runtime symbol is imported without the `QVAC_FABRIC_ABI_1` requirement. That check exists because the built ELF is the only place the invariant is observable — paired with a fabric that does not stamp the node, this module links and loads exactly as before and merely stops matching typed catches.
- The module now exports the two `bare_*` entry points the runtime resolves by name and nothing else, down from about 1985 symbols: its own and nlohmann's typeinfo, and the whole of `inference-addon-cpp`, are no longer exported. `bare` loads modules `RTLD_LOCAL`, so nothing could reach those anyway; the addon and fabric are now a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.

### Fixed

- The behaviour `0.41.1` described takes effect only now: a load setting that only fabric can reject surfaces with llama's own message rather than being flattened. With the runtime unpinned, this addon's `catch (const std::exception&)` handlers and `JSCATCH`'s arm at the JS boundary still saw a fabric throw as foreign, so that entry's claim did not hold on Linux. The gap was also wider than the two static libc++ copies it described: `std::exception_ptr` split down the same seam, with `std::current_exception` binding to libstdc++ and `std::rethrow_exception` to fabric's libc++, which re-raises the exception with a class GNU's personality routine matches only against `catch (...)`. `inference-addon-cpp`'s `JsAsyncTask` round-trips errors through exactly that path, so an error raised inside fabric and rethrown across an async boundary — a model load among them — reached JS as `INTERNAL_ERROR` / `"Unknown error"` whatever handler was in place. Measured on `llm-llamacpp`; the mechanism is in shared code rather than in any one addon. Linux only; macOS, Windows, Android and iOS already share one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4519](https://github.com/tetherto/qvac/pull/4519)).

## [0.41.1] - 2026-09-16

### Changed

- `@qvac/fabric` dependency bumped `^0.14.0` -> `^0.15.0`. This is a hard floor rather than a courtesy bump: on Linux this addon's module and its C++ test binaries no longer embed a libc++ of their own — they link `-nostdlib++` and resolve the C++ runtime from `qvac__fabric@0.bare`, which first exports it in `0.15.0`. Paired with an older fabric the module still links, because ELF shared objects tolerate undefined symbols, and then fails to load on the first missing typeinfo. A caret on a `0.x` version locks the minor, so `^0.14.0` could not have resolved `0.15.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.41.x` line pick this up without a range change of their own. This continues the migration `0.41.0` started: the runtime now supplies the addon's C++ library as well as llama, ggml and the vector-index API.
- One C++ runtime per process means one copy of every `std::` typeinfo, and RTTI matches typeinfo by address rather than by name. A load setting that only fabric can reject therefore surfaces with llama's own message instead of being flattened: this addon's `catch (const std::exception&)` handlers, and `JSCATCH`'s equivalent arm at the JS boundary, now match a throw that came from fabric, where before it fell through to the catch-all and reached JS as `INTERNAL_ERROR` / `"Unknown error"`. Linux only; macOS, Windows, Android and iOS already shared one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4477](https://github.com/tetherto/qvac/pull/4477)).

## [0.41.0] - 2026-09-15

This release migrates the addon off its bundled, statically-linked `qvac-fabric` vcpkg build and onto the shared `@qvac/fabric` npm runtime. llama.cpp, ggml and the vector-index API are now loaded once per process from the single `@qvac/fabric` install instead of being duplicated inside every fabric consumer.

### Changed

- The llama/ggml runtime, its compute backends and the `ggml_vec_index_*` vector-index API are now provided by the `@qvac/fabric` npm dependency (`^0.14.0`) rather than the static `qvac-fabric` vcpkg port. The addon no longer bundles them; on desktop it resolves the single `@qvac/fabric` install and loads the backend modules from `node_modules/@qvac/fabric/prebuilds/<host>/qvac__fabric/`, falling back to this addon's own `prebuilds/` on mobile (where the package tree isn't resolvable from the packed worklet bundle). `@qvac/fabric` carries the prebuilt runtime inside its own tarball, so run `npm install` before `bare-make generate`/`build` and do not prune the dependency at runtime.
- The range is a hard floor, not a courtesy bump: `0.12.0` first shipped the `vector-index` feature, and `0.13.0` is the first build that actually exports the `ggml_vec_index_*` symbols on Darwin and iOS (the visibility fix against `CXX_VISIBILITY_PRESET hidden`). Against `0.12.0` a Darwin consumer links cleanly and then SIGSEGVs on the first call. `^0.14.0` raises the floor further to pick up `qvac-fabric` `10549.1.0` (an out-of-bounds tensor write in the MoE copy path, uninitialized ggml views after oversized MoE cache banks, the `mtmd` audio-encoder skip, native MTP compute-buffer sharing, and qwen4exp correctness backports). A caret on a `0.x` version locks the minor, so a `^0.13.0` range would not have resolved `0.14.0` on its own. BERT embedding touches none of `10549.1.0`'s MoE, multimodal-projector or speculative-decoding paths, so that part of the bump keeps this package on the current shared runtime rather than a superseded one.
- `CMakeLists.txt` now builds on the shared `cmake/qvac-addon` template, replacing the hand-rolled preamble (vcpkg triplet overlay, libc++ flags, lint-cpp config sync, C++20 block, Windows lean-header defines, `--exclude-libs,ALL`, `JS_LOGGER`/`BACKENDS_SUBDIR`). This also picks up the Android 16 KB page-size link flags and the Apple compiler-rt `force_load` that the template applies to every addon.
- `BACKENDS_SUBDIR` moved from `<host>/embed-llamacpp` to `<host>/qvac__fabric`, matching where the shared runtime stages its backends.
- The `vk-profiling` build feature is gone. Vulkan profiling is now a property of the shared runtime, selected when building `@qvac/fabric`.

### Breaking

- `split-mode` no longer accepts `'row'` ([#4328](https://github.com/tetherto/qvac/pull/4328)). Previously `'row'` was degraded to `'layer'` at load with a warning, because no shipped backend provides the required split buffers; it is now rejected outright, and the declared type is `'none' | 'layer'`. GPU backend selection is also an explicit allowlist of Vulkan, Metal, OpenCL and CUDA rather than "any non-CPU ggml device". Callers passing `'row'` must pass `'layer'`.

### Fixed

- `IdMapIndex` module-isolation assertions are made from a fresh process instead of by evicting `require.cache` entries ([#4464](https://github.com/tetherto/qvac/pull/4464)), which stopped working from `bare@1.31.1`. Test-only; no shipped code changes.
- iOS test-harness work from [#4399](https://github.com/tetherto/qvac/pull/4399) — hardlinked pre-staged models and iOS crash-report capture. `test/` only.

### Removed

- `qvac-fabric` from `vcpkg.json`. The addon's remaining vcpkg dependencies are `opencl` (Android), `qvac-lib-inference-addon-cpp` and `qvac-lint-cpp`.

## [0.40.0] - 2026-09-10

### Changed

- `qvac-fabric` dependency bumped `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). Carries the fix that keeps the `ggml_vec_index_*` C API exportable under hidden visibility — this package is the only consumer of that API — plus metadata-only GGUF loading under `no_alloc`; no API change for this package.

## [0.39.0] - 2026-09-08

### Changed

- `qvac-fabric` dependency bumped `10297.1.1` -> `10297.1.2` (mtmd temporal merge is now opt-in per bitmap; no API change for this package).

## [0.38.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.37.x` adopt the new build floor deliberately rather than automatically.

## [0.37.0] - 2026-08-29

### Changed

- `qvac-fabric` dependency bumped `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next perf follow-ups and the Vulkan top-k radix-select shader; no API change for this package).

## [0.36.0] - 2026-08-24

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime and vector-index support; no API change for this package).

## [0.35.0] - 2026-08-21

This release first updates `@qvac/embed-llamacpp` to the `qvac-fabric` runtime
with TurboVec CPU support. It then exposes that capability through the new
`IdMapIndex` API, giving consumers a native path for local vector search with
TurboVec-backed storage modes while keeping CommonJS and ESM entrypoints aligned.

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).
- Fabric vector-index support is enabled for embed builds, with lifecycle and
  filter invalidation behavior aligned to the current TurboVec CPU contract.

### Added

- `IdMapIndex` and `IdMapIndexFilter` exports for building and querying native
  vector indexes from JavaScript and TypeScript.
- Native f32, q4, q8, `turbovec-q2`, and `turbovec-q4` index storage modes with
  exact search, filtered search, IVF support, snapshots, mmap loading, and delta
  log persistence where supported.
- Integration, mobile registration, type-consumer coverage, and a TurboVec CPU
  benchmark covering the new vector-index surface.

### Pull Requests

- [#3786](https://github.com/tetherto/qvac/pull/3786) - QVAC-20631 feat[api]:
  add TurboVec CPU vector indexing

## [0.34.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (Adreno OpenCL MoE
  repack fix; no API change for this package).

## [0.33.0] - 2026-08-17

### Changed

- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule; no API change for this package).

## [0.32.0] - 2026-08-10

### Changed

- `qvac-fabric` dependency bumped `9840.1.1` -> `10069.0.0`.

- **`split-mode: 'row'` is no longer effective on any shipped backend.** Row
  split needs a backend exposing `ggml_backend_split_buffer_type`, and at
  qvac-fabric v10069 only SYCL still does — CUDA dropped it and moved tensor
  parallelism to a separate `LLAMA_SPLIT_MODE_TENSOR` this package does not
  expose. Vulkan, Metal and OpenCL never provided it. qvac-fabric also stopped
  treating `row` as `layer` on those backends and now **fails the model load**
  with `device <name> does not support split buffers`, so the addon degrades
  `row` -> `layer` itself before loading and logs a `WARNING`. Models keep
  loading and `row` keeps behaving like `layer` as it did on Vulkan/Metal
  before, but the fallback is now explicit rather than implicit in qvac-fabric.
  Callers who set `split-mode: 'row'` for real tensor parallelism no longer get
  it. See `docs/architecture.md`.

## [0.31.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.30.1] - 2026-07-30

### Changed

- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.

## [0.30.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1` (training weight-repack
  disable, Metal `acc`/`set` threadgroup dispatch fix, and MoE/hybrid training
  loss scaling; no API change for this package).

## [0.29.0] - 2026-07-24

This release makes TypeScript the source of truth for the embed-llamacpp
runtime wrapper and its public declarations.

### Changed

#### TypeScript-authored runtime wrapper and declarations

The BERT wrapper, native-addon bridge, and logging wrapper are now authored in
TypeScript. The published JavaScript entrypoints (`index.js`, `addon.js`,
`addonLogging.js`) and their `.d.ts` declarations are generated from those
sources and committed, guarded by a generated-output freshness check in CI. The
CommonJS export shape, public API, and runtime behavior are unchanged for SDK
and Bare consumers, while strict type checking and linting reduce the risk of
the runtime drifting from the public types.

### Pull Requests

- [#3433](https://github.com/tetherto/qvac/pull/3433) - QVAC-22460 chore[notask]: migrate embed-llamacpp wrapper to TypeScript

## [0.28.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - QVAC-22385 rebase qvac-fabric to b9840 (9840.0.0)

## [0.27.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.26.2] - 2026-07-08

### Changed

- `qvac-fabric` dependency bumped `9341.1.5` → `9341.1.6` (clip flash-attention AUTO fallback on non-coopmat GPUs + bounded ggml-opencl driver submissions — fixes Android vision-encoder crashes on very large encodes; no API change for this package).

## [0.26.1] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.26.0] - 2026-07-07

### Changed

- `qvac-fabric` dependency bumped `9341.1.4` → `9341.1.5` (Mali/Vulkan GPU projector optimizations — vendor-aware flash-attention gate, Valhall warptile tuning, layernorm fusion — plus OpenCL bidirectional-encoder attention and Adreno vision-encoder fixes; no API change for this package).

## [0.25.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.3` → `9341.1.4` (Qwen3-VL grid selection rewrite + CPU CLIP vision-encoder weight repacking for i8mm/AVX2 GEMM; no API change for this package).

## [0.24.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.0` → `9341.1.3` (Gemma-4 E2B vision-encoder Arm Mali/Vulkan attention speedup + encoder token-count fix; no API change for this package).

### Pull Requests

- [#3067](https://github.com/tetherto/qvac/pull/3067) - QVAC-21361 feat[api]: bump qvac-fabric to 9341.1.3 across consumers

## [0.23.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [0.23.0] - 2026-06-24

### Changed

- `qvac-fabric` dependency bumped `9341.0.0` → `9341.1.0` (Qwen3.5-VL multi-tile batching; no API change for this package).

## Pull Requests

- [#2837](https://github.com/tetherto/qvac/pull/2837) - QVAC-19119 feat[api]: bump qvac-fabric to 9341.1.0 (embed-llamacpp)

## [0.22.1] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.22.0] - 2026-06-22

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `9341.0.0`, which enables `GGML_BACKEND_DL` dynamic backend loading on desktop Linux: the Vulkan GPU backend and runtime-dispatched CPU micro-architecture variants now load as standalone modules from `prebuilds`. No public API change.

## Pull Requests

- [#2733](https://github.com/tetherto/qvac/pull/2733) - QVAC-20827 feat[api]: GGML_BACKEND_DL desktop backends (Vulkan) across fabric consumers

## [0.21.0] - 2026-06-18

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.2` (adds the OpenCL DocTR ops — `CONV_2D_DW`, `POOL_2D`, `HARDSWISH`, `HARDSIGMOID` — for the Adreno OpenCL backend; no behavioral change for this package).

## Pull Requests

- [#2617](https://github.com/tetherto/qvac/pull/2617) - feat[api]: DocTR Adreno OpenCL — direct regular conv (~0.72s on S25) + qvac-fabric 8828.1.2

## [0.20.0] - 2026-06-12

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.1` (adds the direct Metal `CONV_2D_DW` depthwise-convolution kernel).

## Pull Requests

- [#2536](https://github.com/tetherto/qvac/pull/2536) - feat[api]: DocTR depthwise convs via direct Metal CONV_2D_DW kernel

## [0.19.1] - 2026-06-06

### Changed

- Pinned the Fabric revision used by the M-RoPE/iM-RoPE sliding-context work.

## Pull Requests

- [#2438](https://github.com/tetherto/qvac/pull/2438) - feat[notask]: add M-RoPE sliding context support

## [0.19.0] - 2026-06-02

### Changed

- `feat[bc]`: `RuntimeStats.context_size` now reports the active runtime llama context size. Use the new `RuntimeStats.trained_context_size` field for the model's trained context size.
- The embed runtime now defaults `ctx_size` to the model's trained context size and caps oversized `ctx_size` requests to that value before creating the llama context. The cap also applies on streamed loads (single-GGUF and sharded) by parsing GGUF metadata from the first streamed chunk before the weights engine consumes it, mirroring the `ModelMetaData` pattern used by `llm-llamacpp`.

### Fixed

- Context overflow validation now compares tokenized inputs against the active runtime context size (`llama_n_ctx`), which is itself capped to the trained context.
- `BertModel::setWeightsForFile` now tracks fulfilled GGUF shards in a per-instance `std::atomic<int>` instead of a function-local `static int`, so multiple concurrent `BertInterface` instances no longer share (and miscount) shard-fulfillment state.
- `BertModel` now resolves sharded model basenames to absolute paths relative to the model directory before metadata inspection and disk-shards loading, so the trained-context cap and `llama_model_load_from_splits` work correctly when the working directory differs from the model directory.
- `readTrainedContextSize` now logs an `ERROR`-level diagnostic when GGUF metadata cannot be read on either streamed or non-streaming loads (previously failed silently and reverted to llama.cpp's default `ctx_size`).

## [0.18.2] - 2026-06-03

### Fixed

- **Multi-GPU params rejected on Android/iOS**: passing `split-mode` (non-`none`), `main-gpu`, or `tensor-split` on a mobile device now throws `InvalidArgument` immediately in `setupParams`, before any backend selection occurs. Previously these parameters could silently cause undefined behaviour on mobile. Use single-GPU config on mobile.

## Pull Requests

- [#2352](https://github.com/tetherto/qvac/pull/2352) - QVAC-18802: reject multi-GPU config on Android/iOS

## [0.18.1] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.18.0] - 2026-05-29

### Fixed

- **Structured cancellation error on mid-decode cancel**: When an embed request was cancelled mid-decode, the addon threw a generic `"Failed to get sequence embeddings"` error instead of the structured `"Job cancelled"` message that the SDK maps to `InferenceCancelledError` (code 52419). The addon now throws `"Job cancelled"` on all cancel paths — matching the behaviour of the completion addon (`llm-llamacpp`). Additionally, `batchDecode` now throws immediately when `llama_decode` fails instead of continuing to read stale/null embeddings.

## [0.17.1] - 2026-05-26

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.2`.

## [0.17.0] - 2026-05-23

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.1`, matching the fabric pin used by the related addons in this PR.
- Reduced the iOS large-batch embedding stress-test size so the test still exercises the failure path without being killed by the platform memory limit.

## [0.16.0] - 2026-05-10

### Changed

- **`qvac-fabric` >= 8189.0.2**: Mali/Adreno F16 coopmat1 NaN fix, Vulkan VMA migration, accumulated upstream fixes since `7248.x`.
- **OpenCL backends default `flash-attn=off`** (not reliably supported on OpenCL); user `flash-attn`/`flash_attn` overrides are honored.

### Internals (no behaviour change)

- ABI port: `common_init_result` → `common_init_result_ptr`.

## [0.15.0] - 2026-04-30

### Added

#### Multi-GPU pipeline parallelism via `split-mode` config

- New `split-mode` (`'none'` | `'layer'` | `'row'`) and `tensor-split` config options enable distributing an embedding model across multiple GPUs via pipeline or tensor parallelism.
- When `split-mode` is `'layer'` or `'row'` and a GPU backend is available, the `--device` flag is omitted so llama.cpp distributes layers/rows across all available GPUs rather than pinning to a single device.
- When no GPU backend is available the addon falls back to CPU and silently drops `split-mode`, `tensor-split`, and `main-gpu`.
- `main_gpu` underscore variant is now accepted alongside `main-gpu`; providing both simultaneously throws `InvalidArgument`.
- `split_mode` underscore variant is accepted alongside `split-mode`; providing both simultaneously throws `InvalidArgument`.

## [0.14.0] - 2026-04-10

This release migrates the embed addon off `BaseInference` inheritance and the `WeightsProvider` download layer onto the composable `createJobHandler` + `exclusiveRunQueue` utilities from `@qvac/infer-base@^0.4.0`. The constructor signature is replaced with a single object whose `files.model` field is an ordered array of absolute paths, mirroring the parallel LLM and diffusion addon refactors. This is a breaking change — every caller must update.

## Breaking Changes

### Constructor signature: single object with `files`, no `Loader`

`GGMLBert` now takes a single `{ files, config?, logger?, opts? }` object. The old `Loader` + `diskPath` + `modelName` + two-arg `(args, config)` shape is gone — callers pre-resolve absolute paths and supply them as `files.model`.

```js
// BEFORE (≤ 0.13.x)
const FilesystemDL = require('@qvac/dl-filesystem')
const loader = new FilesystemDL({ dirPath: '/models' })
const model = new GGMLBert({
  loader,
  modelName: 'bge-small-en-v1.5-q4_0.gguf',
  diskPath: '/models',
  logger: console,
  opts: { stats: true }
}, { device: 'gpu', batch_size: '512' })

// AFTER (0.14.0)
const model = new GGMLBert({
  files: {
    model: ['/models/bge-small-en-v1.5-q4_0.gguf']
  },
  config: { device: 'gpu', batch_size: '512' },
  logger: console,
  opts: { stats: true }
})
```

For sharded models the caller passes the full ordered list — the `<basename>.tensors.txt` companion first, followed by every `<basename>-NNNNN-of-MMMMM.gguf` shard in ascending order:

```js
const model = new GGMLBert({
  files: {
    model: [
      '/models/big-embed-model.tensors.txt',
      '/models/big-embed-model-00001-of-00003.gguf',
      '/models/big-embed-model-00002-of-00003.gguf',
      '/models/big-embed-model-00003-of-00003.gguf'
    ]
  },
  config: { device: 'gpu' }
})
```

### `BaseInference` inheritance and `WeightsProvider` removed

`GGMLBert` no longer extends `BaseInference` and no longer touches the `WeightsProvider` download layer. The class composes `createJobHandler` and `exclusiveRunQueue` from `@qvac/infer-base@^0.4.0` directly. Public lifecycle methods (`load` / `run` / `cancel` / `unload` / `getState`) are unchanged in shape, but `downloadWeights` and the loader-based progress callbacks are gone — the caller is responsible for placing files on disk before constructing the model.

In-memory streaming from network sources (URLs, Hyperdrive) is no longer supported in the current API. The SDK does not currently use it (models are stored to disk first); this can be re-added when/if the SDK plans to support that feature. Before, it was possible through the `Loader` abstraction.

### Dependency changes

- `@qvac/infer-base` bumped from `^0.2.2` to `^0.4.0`.
- `bare-fs` is now a runtime dependency (used to stream shards from disk).
- `@qvac/dl-filesystem` and `@qvac/dl-hyperdrive` are no longer used by this package and have been removed from `devDependencies` / `peerDependencies`.

### `getState()` returns a narrower shape

`getState()` previously returned `{ configLoaded, weightsLoaded, destroyed }` (the three-field shape inherited from `BaseInference`). It now returns `{ configLoaded }` only. The `weightsLoaded` and `destroyed` fields are gone — `weightsLoaded` collapsed into `configLoaded` because the refactored `load()` does both in one step, and `destroyed` is no longer tracked since `unload()` resets `configLoaded` and nulls the addon handle instead. Callers reading `state.weightsLoaded` or `state.destroyed` must switch to `state.configLoaded`.

### Public methods removed from `GGMLBert`

`GGMLBert` previously exposed these methods via `BaseInference` inheritance, all of which are now gone:

- `downloadWeights(onDownloadProgress, opts)` — the download layer is removed; the caller places files on disk and passes absolute paths in `files.model`.
- `pause()` / `unpause()` / `stop()` — BaseInference job-lifecycle helpers. The refactor uses `createJobHandler` directly; use `cancel()` to terminate an in-flight run.
- `status()` — replaced by `getState()` for the static readiness flag; per-job state is observed via the `QvacResponse` returned by `run()`.
- `destroy()` — folded into `unload()`, which now both releases native resources and nulls `this.addon`.
- `getApiDefinition()` — no longer exposed; consumers should import types from `index.d.ts`.

### `load()` takes no arguments

`load()` previously forwarded `...args` through `BaseInference.load` into embed's `_load(closeLoader, reportProgressCallback)`. Both arguments are gone — `closeLoader` is meaningless without a `Loader`, and `reportProgressCallback` is superseded by the caller owning download-and-placement before construction. Call `await model.load()` with no arguments.

### Type exports removed from `index.d.ts`

The following exports are no longer part of the package's public type surface because the loader/download layer they described is gone: `ReportProgressCallback`, `Loader`, `GGMLArgs`, `DownloadWeightsOptions`, `DownloadResult`. TypeScript consumers importing any of these must update to the new `GGMLBertArgs` / `files` shape.

### `BertInterface` `outputCb` signature: `jobId` dropped

The exported `BertInterface` class's constructor still takes `(binding, configurationParams, outputCb)`, but the `outputCb` signature changed:

```ts
// BEFORE
(addon: unknown, event: string, jobId: number, data: unknown, error?: Error) => void
// AFTER
(addon: unknown, event: string, data: unknown, error?: Error) => void
```

The `jobId: number` argument is gone because `createJobHandler` owns the single active job directly; the wrapper no longer needs a per-job identifier in the callback chain. External callers constructing `BertInterface` with a custom `outputCb` must drop the third argument.

### `BertInterface.runJob` return type

`BertInterface.runJob(input)` previously returned `Promise<void>`. It now returns `Promise<boolean>` — `true` if the job was accepted, `false` if the addon was already busy. `GGMLBert` uses this return to surface a busy error to the caller instead of silently dropping the job.

## Features

### Constructor input validation

The constructor now throws `TypeError('files.model must be a non-empty array of absolute paths')` when `files` or `files.model` is missing or empty. This produces a clear error for callers porting old code instead of a confusing `Cannot read properties of undefined`.

### `run()`-before-`load()` guard

Calling `run()` before `load()` now throws `Error('Addon not initialized. Call load() first.')` instead of dereferencing `null` and crashing.

### `load()` is now idempotent when already loaded

A second `load()` call on an already-loaded instance is now a silent no-op instead of unloading and reloading. This aligns with the ReadyResource pattern used elsewhere in QVAC and prevents accidental double-loads from triggering expensive work. Callers that intentionally want to swap weights must call `unload()` first (which clears `configLoaded`) and then `load()` again.

### Crash-safe shard streaming

If `_streamShards()` or `addon.activate()` throws mid-load (for example a corrupted shard file or a native init failure), the partially-initialized addon is now best-effort-unloaded and `this.addon` is reset to `null`. A subsequent `load()` call starts cleanly instead of leaking a zombie native instance.

## Bug Fixes

### `unload()` clears the addon reference

`unload()` now sets `this.addon = null` after `await this.addon.unload()`, so post-unload `cancel()` / `run()` calls hit the explicit guards rather than dereferencing a disposed native handle. `cancel()` and the job-handler cancel closure both use optional chaining for the same reason.

### Unknown addon events no longer pollute the output stream

`_addonOutputCallback` previously fed any non-stats / non-error event payload into `response.output`, including unknown events. It now logs unknown events at warn level (these indicate a native-layer change worth surfacing) and only forwards `Embeddings` payloads to the active response.

### `load()` is serialized through the exclusive run queue

`load()` is now routed through the same `exclusiveRunQueue` used by `run()` and `unload()`. Previously two overlapping `load()` calls on the same instance could both pass the `configLoaded` guard before it flipped to `true`, both stream shards into and activate the native addon, and clobber `this.addon` — leaking one native handle. Concurrent `load()` on a single instance is now safe.

### Constructor rejects non-absolute path entries

Each entry in `files.model` is now validated with `path.isAbsolute()` (matching the existing error-message contract). Relative paths are rejected at construction time instead of bubbling up from `bare-fs` or the native load.

## Pull Requests

- [#1493](https://github.com/tetherto/qvac/pull/1493) - chore[bc]: embed addon interface refactor — remove BaseInference and WeightsProvider

## [0.13.4] - 2026-04-03

### Changed

- Updated qvac-fabric dependency from 7248.2.1 to 7248.2.3, which fixes OpenCL kernel cache support on Android.
- Removed qvac-fabric overlay port; now resolved from the vcpkg registry.

### Added

- `openclCacheDir` option in `GGMLConfig` (`index.d.ts`): writable directory for OpenCL kernel binary cache, required on Android for fast GPU startup.

## [0.13.3] - 2026-04-07

### Added

#### `backendDevice` runtime stat
- `runtimeStats()` now includes `backendDevice` (`"cpu"` or `"gpu"`) reporting the actual resolved device used for inference.
- Reflects the device after backend selection and fallback logic, not the user-configured preference.
- Captured as numeric `int64_t` (0/1) at the C++ level, mapped to a string in the JS layer.

## [0.13.2] - 2026-04-07

This patch release updates the qvac-fabric native dependency.

### Changed

#### qvac-fabric dependency bump

Updated qvac-fabric from 7248.2.1#1 to 7248.2.2, aligning all llamacpp-based addons on the same fabric version.

### Pull Requests

- [#1358](https://github.com/tetherto/qvac/pull/1358) - Qvac 16779 qvac fabric lockstep


## [0.13.1] - 2026-04-02

### Changed

- Updated inference-addon-cpp dependancy from 1.1.2 to 1.1.5
- Reason for the version update:
    - addon-cpp v1.1.2's cancelJob() unconditionally set the model's stop flag whenever a job existed, even if that job was only queued and never started processing. Since the queued job never entered process(), the flag was never consumed or reset.
    - In the embed addon, this meant that cancelling a request and then submitting a new one would cause the new request to abort instantly on entry — returning no results — because it inherited the stale stop flag from the previous cancel.

## [0.13.0] - 2026-03-20

### Fixed

- Updated qvac-fabric dependency to 7248.2.1#1, which disables BLAS and Accelerate for iOS builds. Fixes CMake configure failures and linker errors on CI where macOS SDK frameworks were resolved instead of the iOS sysroot.

## [0.12.1] - 2026-03-18

### Added

#### `RuntimeStats` TypeScript interface

Added a `RuntimeStats` type to `index.d.ts` covering all stats keys returned by the C++ addon: `total_tokens`, `total_time_ms`, `tokens_per_second` (optional — only present when processing time > 0), `batch_size`, and `context_size`.

## [0.12.0] - 2026-03-13

### Changed

- Updated qvac-fabric dependency from 7248.1.3 to 7248.1.4.

## [0.11.3] - 2026-03-06

### Fixed

- The `GGMLConfig` type now exposes `embd_normalize` instead of `embed_normalize` in `index.d.ts`. This fixes a mismatch where TypeScript users could be guided toward an incorrect property name, reducing configuration mistakes and autocomplete friction.

## [0.11.2] - 2026-03-03

### Fixed

- **Deterministic busy detection:** Replaced the timing-based `_lastJobResult` + 30ms timeout with a synchronous `_hasActiveResponse` boolean flag. On fast hardware (iPhone Metal GPU), short embedding jobs could complete in under 30ms, causing the timeout-based race to be won by the resolved promise instead of the busy guard — allowing a second `run()` through. The flag is now checked synchronously inside `_withExclusiveRun` before any `await`, and cleared via a chained `response.await()` promise so ordering is structurally explicit.
- **Concurrency test made deterministic:** The `run | run` concurrency test now uses `Promise.race` to handle the case where the first job finishes before the second `run()` is rejected, preventing flaky failures on fast hardware.

## [0.11.1] - 2026-02-23
- Use patched version of addon-cpp to reduce logging noise.

## [0.11.0] - 2026-02-18

- Use new addon-cpp architecture for simplified Js Addon creation and usage.
- Use AddonCpp on test executable (to mimick JsAddon behavior/usage).
- Add inference stopping feature

---

### Breaking Changes

**BertInterface / Addon (native addon surface):**

- **Constructor:** The 4th argument `transitionCb` (state-change callback) was removed. The addon no longer reports LISTENING / IDLE / STOPPED etc.
- **Removed methods:** `pause()`, `stop()`, `status()`, **`destroyInstance()`** — single-job addon no longer exposes queue/state or pause/stop. Use **`unload()`** instead of `destroyInstance()` to release the addon and clear resources.
- **`runJob(input)`:** Input remains a single object `{ type: 'text' | 'sequences', input }` (one string or array of sequences). **No longer returns a job ID** (only one job per instance); it now returns a boolean accepted flag (false when busy).
- **`cancel(jobId?)` → `cancel()`:** No `jobId` argument (only one job). **Behavior:** `await addon.cancel()` (and thus `await response.cancel()`) now **waits until the job is actually finished** (future-based cancel in C++); previously `await` did not guarantee the job had stopped.

**GGMLBert usage:**

- **Single job per run:** Each `run(text)` sends one `runJob(input)` and uses a fixed job id `'job'`. Queueing multiple jobs or using multiple job IDs is no longer supported.
- **Full input in one call:** The full input (single string or array of sequences) is sent in one `runJob()` call.

#### BEFORE

```typescript
// Old: constructor with state callback
const addon = new BertInterface(binding, config, outputCb, (state) => logger.info(state))

// Old: runJob returned job ID; cancel by job ID
const jobId = await addon.runJob({ type: 'text', input: singleString })
// or
const jobId = await addon.runJob({ type: 'sequences', input: stringArray })
// ...
await addon.cancel(jobId)  // jobId optional; await did NOT guarantee job finished

// Old: state and control
await addon.status()
await addon.pause()
await addon.stop()
```

#### AFTER

```typescript
// New: no state callback
const addon = new BertInterface(binding, config, outputCb)

// New: single run with one input object; returns boolean accepted (no job ID); cancel with no args and proper completion
const accepted = await addon.runJob({ type: 'text', input: singleString })
if (!accepted) throw new Error('Addon busy')
// or
const acceptedSeq = await addon.runJob({ type: 'sequences', input: stringArray })
if (!acceptedSeq) throw new Error('Addon busy')
// ...
await addon.cancel()  // no jobId; Promise resolves when job is actually finished

// status / pause / stop removed
```

### API Changes

**Addon (BertInterface):**

- **`runJob(input)`** — Runs one embedding job. `input` is `{ type: 'text', input: string }` or `{ type: 'sequences', input: string[] }`. Returns Promise<boolean> (true if accepted, false if busy). No job ID is returned.
- **`cancel()`** — Cancels the current job. No arguments. Returns a Promise that resolves when the job has finished (async cancel backed by futures in C++).
- **Constructor** — `(binding, configurationParams, outputCb)` only; `transitionCb` removed.
- **Removed:** `pause`, `stop`, `status`, **`destroyInstance`** (use `unload()` only).

**Usage from GGMLBert (unchanged for callers):**

- `model.run(text)` still returns a `QvacResponse` (single string or array of sequences).
- `response.cancel()` still takes no arguments; the only change is that **`await response.cancel()`** now waits until the underlying job has actually stopped.

```typescript
// New API usage: single job per run, cancel waits for completion
await model.run(text)  // text: string | string[]
// … optionally cancel and wait until job is really finished
await model.cancel()
```

## [0.10.7] - 2026-02-11
This release updates the qvac-fabric-llm.cpp vcpkg dependency from v7248.1.1 to v7248.1.2. This brings the fix for apple A19 devices when loading models using Metal backend.

## [0.10.6] - 2026-02-05
This release updates the underlying llama.cpp native library to v7248.1.2, bringing upstream improvements and fixes.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Other

### Native Library Update

Updated the llama-cpp vcpkg dependency from v7248.1.1 to v7248.1.2. This brings the latest upstream llama.cpp improvements, optimizations, and bug fixes to the embeddings inference addon.

## [0.10.5] - 2026-02-01
This release fixes a critical crash that occurred when processing large embedding outputs, such as high-dimensional embeddings or large batch sizes.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Bug Fixes

### Large Embedding Output Crash Resolved

Fixed a `RangeError: Invalid string length` crash that occurred when processing large embedding datasets. The issue manifested when running inference on many sequences (e.g., 39,024 sequences from a 10MB text file with 256-character chunks and batch size of 512).

The root cause was in the base inference class, where debug logging attempted to `JSON.stringify` the entire embedding output data. JavaScript strings have a maximum length limit (~2^30-1 characters), which large embedding arrays can exceed.

This is fixed by updating the `@qvac/infer-base` dependency to v0.2.2, which removes the problematic debug logging while preserving all functional behavior. The `response.updateOutput(data)` call continues to work correctly—only the debug log that caused crashes was removed.

## [0.10.4] - 2026-02-01
This release fixes a library conflict issue affecting certain Linux systems and improves documentation with comprehensive platform support tables and build requirements.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Bug Fixes

### System-Wide Library Conflicts Resolved

Fixed a critical issue where the addon could crash on systems with globally-installed llama.cpp libraries. The runtime's `dlopen()` calls were resolving `libggml-*.so` to system-wide installations (e.g., `/usr/lib/libggml-vulkan.so`) instead of the SDK's bundled backends, causing version mismatches and crashes like:

```
/usr/lib/libggml-base.so.0: GGML_ASSERT(prev != ggml_uncaught_exception) failed
```

This is fixed by updating the inference engine (qvac-fabric-llm.cpp 7248.1.0 → 7248.1.1) which introduces two changes:

1. **Namespaced backend libraries**: Backend libraries are now prefixed with `qvac-` (e.g., `libqvac-ggml-vulkan.so`), ensuring the runtime never accidentally loads incompatible system libraries.

2. **Eliminated unnecessary `dlopen()` calls**: On platforms using statically-linked backends (Linux, macOS, iOS, Windows), `dlopen()` is now skipped entirely, removing any risk of loading external libraries.

| Platform | Dynamic Backends | Behavior |
|----------|------------------|----------|
| Android | ON | Searches for `libqvac-ggml-*.so` (isolated from system) |
| Linux/macOS/iOS/Windows | OFF | No `dlopen()` - uses statically linked backends |

## [0.10.3] - 2026-02-01
This release expands platform support by providing prebuilt binaries for Ubuntu 22.04 on ARM64 systems. Users on older ARM64 Linux distributions can now install the addon without compiling from source.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Features

### Ubuntu 22.04 ARM64 prebuilt binaries

Linux ARM64 prebuilds now target Ubuntu 22.04 instead of Ubuntu 24.04. This broadens compatibility for users running ARM64 servers or devices on the more widely deployed Ubuntu 22.04 LTS release. The prebuilt binaries will work on Ubuntu 22.04 and newer, whereas previously ARM64 users on 22.04 would need to build from source due to glibc version requirements.

## Bug Fixes

There are no user-facing bug fixes in this release.

## [0.10.2] - 2026-02-01
This release focuses on improving distribution quality for prebuilt artifacts without changing the public API surface. Prebuilds are now leaner, which reduces download size and speeds up installation for supported platforms.

## Breaking Changes
There are no breaking changes in this release.

## New APIs
There are no new public APIs in this release.

## Features
The prebuild workflow now removes debug symbols by applying platform-specific stripping tools, using the Android NDK’s `llvm-strip` on Android, `strip -S` on Apple platforms, and `strip --strip-debug` on Linux, which reduces package size and improves download times while keeping runtime behavior unchanged.

## Bug Fixes
There are no user-facing bug fixes in this release.

## [0.10.1] - 2026-02-01
This release improves Linux compatibility by ensuring the addon builds and runs on Ubuntu 22.04 LTS, the oldest currently supported LTS version. This change ensures broader compatibility with older Linux distributions while maintaining support for newer versions.

## Compatibility Improvements

### Enhanced Linux LTS Support

The Linux x64 prebuilds are now built on Ubuntu 22.04 LTS instead of Ubuntu 24.04, ensuring compatibility with the oldest currently supported LTS version. This means the addon will work reliably on systems running Ubuntu 22.04 and later, providing better support for users on older but still-supported Linux distributions. The build process has been updated to install the necessary compiler toolchain (g++-13) on Ubuntu 22.04 to meet build requirements, and integration tests now verify compatibility on both Ubuntu 22.04 and 24.04 to ensure the addon works correctly across the supported LTS range.

## [0.10.0] - 2025-01-15
### Changed 
- Upgraded llm fabric to 7248.1.0, which containes new Vulkan implementation improvements (VMA, shaders).

## [0.9.3] - 2025-01-14
### Changed
- Cleaned up package.json by removing unused packages and scripts

## [0.9.2] - 2026-01-12
### Added
- TypeScript type declarations for `addonLogging` subpath export (`addonLogging.d.ts`)
- Conditional `types` exports in `package.json` for both main and `./addonLogging` entries
- `modelPath` property to `EmbedLlamacppArgs` interface
- Re-export of `ReportProgressCallback` and `QvacResponse` types from `@qvac/infer-base`

### Changed
- Updated `tsconfig.dts.json` to validate both `index.d.ts` and `addonLogging.d.ts`

## [0.9.1] - 2025-01-12
### Changed
- remove unnecessary package dependency from package.json

## [0.9.0] - 2025-01-08
### Added
- Linux ARM 64 platform support - added ubuntu-24.04-arm build target to prebuild and integration test workflows

## [0.8.0] - 2025-01-07
### Added
- TypeScript type declarations (`index.d.ts`) - migrated from `@qvac/sdk` and aligned with runtime API
- CI job for type declaration validation (`ts-checks`)
- `test:dts` script for type checking

## [0.7.7] - 2025-12-19
### Changed
- Upgrade llm fabric to 7248

## [0.7.6] - 2025-12-2
### Changed
- This PR is for updating the llama-cpp port after the repository name change.

## [0.7.5] - 2025-11-28
### Changed
- updated llama.cpp port to 7028.0.1#0

## [0.7.4] - 2025-11-27
### Changed
- support 16KB pages in android with NDK = 29

## [0.7.3] - 2025-11-26
### Added
- Add "./addonLogging": "./addonLogging.js" for Node.js extensionless imports
- Add "./addonLogging.js": "./addonLogging.js" for Bare runtime (auto-appends .js)


## [0.7.2] - 2025-11-25
### Added
- export addonLogging.js in package.json. 
- Added verbosity parameter from 0 (error)  to 3 (debug). Default is 0.
```
config = '-ngl\t25\n--batch_size\t1024\nverbosity\t3' 
```

## [0.7.1] - 2025-11-25
### Added 
IGPU/GPU backend selection logic:

| Scenario                       | main-gpu not specified                | main-gpu: `"dedicated"`             | main-gpu: `"integrated"`           |
|---------------------------------|---------------------------------------|-------------------------------------|-------------------------------------|
| Devices considered              | All GPUs (dedicated + integrated)     | Only dedicated GPUs                 | Only integrated GPUs                |
| System with iGPU only           | ✅ Uses iGPU                          | ❌ Falls back to CPU                | ✅ Uses iGPU                        |
| System with dedicated GPU only  | ✅ Uses dedicated GPU                 | ✅ Uses dedicated GPU               | ❌ Falls back to CPU                |
| System with both                | ✅ Uses dedicated GPU (preferred)     | ✅ Uses dedicated GPU               | ✅ Uses integrated GPU              |


## [0.7.0] - 2025-11-21
### Changed
Enable dynamic backends for Linux instead of static backends.

## [0.6.2] - 2025-11-18
### Changed
- bump llama.cpp portfile version to 6469.1.2#1

## [0.6.1] - 2025-11-14
### Changed
- using QvacResponse imported from @qvac/infer-base

## [0.6.0] - 2025-11-11

### Added
- Enable dynamic backends for Android,  solving the issue related to device crashing when OpenCL not supported. 
- Improve back-end selection logic (automatic fallback to CPU)

### Breaking:  
 - bare-runtime=^1.24.1, react-native-bare-kit=^0.10.4, bare-link=1.5.0 are required.



## [0.5.0] - 2025-11-6

### Added
- Support for passing an **array of sequences** as input to `model.run()` along with text input.  
  You can now pass `query = ["text1", "text2", ...]` to generate batched embeddings in a single call.  
  Returns a `1×n` embedding matrix when an array of `n` sequences is provided.

### Changed
- **Input handling**: Model now accepts `std::variant<std::string, std::vector<std::string>>` instead of just `std::string`.  
  Internal processing uses `std::visit` to handle both single strings and sequence arrays uniformly.
- **Batching behavior**:  
  - A single input string (even with newlines) is now treated as **one sequence** and produces **one embedding**.  
  - Multiple embeddings are only returned when an **array** is explicitly passed.
- **Context size**:  
  - Fixed context length is now enforced using the model's trained context size (default: 512 tokens).  
  - Custom context sizes are **no longer supported**.  
  - Pass `batch_size` directly as a parameter instead of relying on context configuration.
- **Batch size**: 
  - Typically `1024` tokens (configurable via `--batch_size\t1024` in config string).
  - Sequences from array inputs are accumulated token-by-token until total tokens reach `batch_size`, then processed together in one forward pass. Larger values = more sequences per batch (better throughput, more memory); smaller values = fewer sequences per batch (less memory, more passes).
- **JavaScript API**:  
  - `run()` now detects array inputs and sends them with `type: 'sequences'`. Text input is sent with `type: 'text'`.

### Removed
- Removed automatic splitting by delimiters (e.g., `\n`). 

### Fixed
- **Batch decoding crash when `n_parallel = 1`**  
  Previously, setting `n_parallel = 1` caused `n_seq_max = 1`, triggering "Sequence Id does not exist" in `llama_batch_init`.  
  Now fixed by forcing `kv_unified = true` when `n_parallel == 1`, allowing up to 64 sequences in a batch.  

### Security
- **Context overflow protection**:  
  An error is now thrown if any input sequence exceeds 512 tokens:  
  - Single string > 512 tokens → error  
  - Any string in input array > 512 tokens → error
- **Batch overflow**: Any input sequence > `batch_size` → error (even if ≤ 512)  
- Both checks run independently for robust validation.
 

---

## How to Update This Changelog

When releasing a new version:

1. Move items from `[Unreleased]` to a new version section
2. Add the version number and date: `## [X.Y.Z] - YYYY-MM-DD`
3. Keep the `[Unreleased]` section at the top for ongoing changes
4. Group changes by category: Added, Changed, Deprecated, Removed, Fixed, Security

### Categories

- **Added** for new features
- **Changed** for changes in existing functionality
- **Deprecated** for soon-to-be removed features
- **Removed** for now removed features
- **Fixed** for any bug fixes
- **Security** in case of vulnerabilities
