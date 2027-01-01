# Changelog

## [0.47.0] - 2026-12-29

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

## [0.46.0] - 2026-12-22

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

## [0.45.0] - 2026-12-17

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

## [0.44.0] - 2026-12-11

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

## [0.43.0] - 2026-12-10

### Added

- Diffusion Policy, the UMI `DiffusionUnetTimmPolicy`: a CLIP ViT encoder, a 1D
  conditional U-Net and a DDIM loop, loaded from a GGUF with
  `general.architecture = "diffusion_policy"`
  ([#6178](https://github.com/tetherto/qvac/pull/6178)). It takes no
  instruction, so `tokens` and `mask` are empty. Frames are center-cropped by
  the checkpoint's `vit.crop_ratio` (0.95 for UMI, and for a GGUF without the
  key); `config.centerCrop: false` turns that off for frames already
  cropped, and setting it on another architecture is `INVALID_CONFIG`.
  `scripts/convert_diffusion_policy_to_gguf.py` converts a UMI checkpoint and
  refuses image transforms the runtime does not apply.
- MolmoAct2 and MolmoAct2-Think, loaded from a GGUF with
  `general.architecture = "molmoact2"`
  ([#6179](https://github.com/tetherto/qvac/pull/6179)). One GGUF carries
  several robots as norm tags, picked with `config.embodiment` or
  `setEmbodiment` by tag. `preprocessMolmoAct2Image()` builds the image
  patches as the checkpoint's image processor does. Think decodes a depth map
  before the actions: `hparams.depthReasoning` and `hparams.depthCodes`,
  `lastDepthBins()`, `lastDepthCache()`, the `adaptiveDepth`, `depthImage` and
  `depthCache` run inputs, and `stats.depth_ms`.
  `scripts/convert_molmoact2_to_gguf.py` converts both, and
  `npm run test:converter` runs its synthetic checkpoint tests.
- `hparams.architecture`, the architecture the GGUF was loaded as (`smolvla`,
  `pi05`, `groot`, `diffusion_policy`, `molmoact2`)
  ([#6177](https://github.com/tetherto/qvac/pull/6177)).

### Changed

- A `noise` buffer given to any model must be `chunkSize * maxActionDim`
  floats; a wrong length is now `INVALID_INPUT` from `run()` instead of
  `INFERENCE_FAILED` from native for SmolVLA. The native side also checks each
  image buffer's length against the hparams before inference, so a direct
  binding call with a short buffer is rejected instead of over-reading
  ([#6177](https://github.com/tetherto/qvac/pull/6177)).
- `config.backendsDir` is ignored; `@qvac/fabric` discovers the backend modules
  ([#6142](https://github.com/tetherto/qvac/pull/6142)).

## [0.42.0] - 2026-12-08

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
- This package needed no code change for the new fabric.

## [0.41.0] - 2026-12-04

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
- GR00T and pi0.5 set their flash-attention precision with
  `ggml_prec_set_acc`, which replaces `ggml_flash_attn_ext_set_prec`, removed
  in `b12429`. The precision is unchanged.

## [0.40.0] - 2026-12-02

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

## [0.39.1] - 2026-11-27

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

## [0.39.0] - 2026-11-23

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

## [0.38.0] - 2026-11-19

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

## [0.37.0] - 2026-11-16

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

## [0.36.1] - 2026-11-11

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

## [0.36.0] - 2026-11-09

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
- `@qvac/fabric` 0.28.0 adds four fields to `common_params` and is not
  ABI-compatible with 0.26.x, so every addon loaded in one process must resolve
  the same `@qvac/fabric` minor. Mobile apps must move `@qvac/fabric` and
  `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to `0.28.0` together.
- This package needed no code change for the new fabric.

## [0.35.0] - 2026-11-04

### Breaking

- `load({ backend })` with a GPU family list no longer falls back to CPU. When
  the host has no usable GPU at all, the backend fails to init, or the weights
  fail to load on the device, `load()` rejects with `FAILED_TO_LOAD_WEIGHTS`.
  A named family that is absent still falls through to another accepted GPU,
  as before. On Jetson Orin 8GB a failed 3.7 GB `cudaMalloc` used to leave
  `backend: 'cuda'` running on CPU at 50x the latency with only a log line to
  show for it.
  `'auto'` keeps the CPU fallback, and so does a list that names it, such as
  `'cuda,auto'`.

### Added

- Bounded FuzzTest coverage for `safetensors_lite`, the custom length-prefixed
  header parser used by the π₀.₅ / GR00T parity tests. Linux C++ CI runs the
  suite after unit tests. Boundary tests cover both file and memory readers,
  with isolated temporary fixtures for concurrent runs. No public addon API changes.

### Changed

- π₀.₅ `run()` takes 1 to `hparams.numCameras` images instead of exactly
  `numCameras`. Checkpoints fine-tuned with an empty camera slot, such as
  `lerobot/pi05_libero_finetuned_v044` with its `empty_camera_0` third view,
  run by passing only the real views. Native inference already accepted the
  range; only the JS validator rejected it.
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
- This package needed no code change for the new fabric.

### Fixed

- `sim/requirements.txt` and `scripts/requirements-pi05-oracle.txt` pinned
  `lerobot==0.5.2`, which is not on PyPI. Both pin `0.5.1` now.

- Cap the safetensors header length at 16 MiB so a corrupt length field cannot
  allocate before JSON parsing. `open()` checks that length before reading the
  payload, so a bad header on a large file is rejected without allocating it.

- Native and coverage builds reset fuzz mode when reusing the CMake build tree.

## [0.34.1] - 2026-10-29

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
- None of these fabric changes touch this package's code paths; the bump keeps
  it on the current shared runtime. No API change for this package.

## [0.34.0] - 2026-10-27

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

## [0.33.1] - 2026-10-26

### Changed

- `@qvac/fabric` dependency bumped `^0.23.0` -> `^0.23.1`, which carries
  `qvac-fabric` `11259.0.0` -> `11259.0.1`
  ([#5339](https://github.com/tetherto/qvac/pull/5339)). `@qvac/fabric` 0.23.1
  requires the matching `@qvac/fabric-android-arm64` / `@qvac/fabric-ios`, so
  the mobile dev dependencies move to `^0.23.1`. They now take a caret, so a
  later fabric patch no longer needs a manifest change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.23.1` together.
- No API change for this package.

## [0.33.0] - 2026-10-20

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

## [0.32.2] - 2026-10-15

### Fixed

- On Windows, the addon now binds the delay-loaded `@qvac/fabric` runtime
  when it loads, so a first fabric call on a worker thread cannot fail with
  `0xC06D007E` ([#5121](https://github.com/tetherto/qvac/pull/5121)). Loading throws an error naming the fabric
  module if the bind fails.

## [0.32.1] - 2026-10-14

### Changed

- `@qvac/fabric` dependency bumped `^0.21.1` -> `^0.22.0`, which carries
  `qvac-fabric` `11018.1.0#1` -> `11018.2.0`
  ([#5064](https://github.com/tetherto/qvac/pull/5064)). A caret on a `0.x`
  version locks the minor, so `^0.21.1` would not have resolved `0.22.0` on
  its own. `GGML_MAX_NAME` is now 128, so the native addon is rebuilt against
  the 0.22.0 headers.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.22.0` together.
- No API change for this package.
- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5075](https://github.com/tetherto/qvac/pull/5075)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

## [0.32.0] - 2026-10-14

### Breaking

- An explicit `backendsDir` is scanned as given. It is no longer a prebuilds
  root with `<host>/qvac__fabric` appended. Omit it and `@qvac/fabric` locates
  the backends it ships, next to its runtime.

### Changed

- `@qvac/fabric` dependency bumped `^0.20.0` -> `^0.21.1`, whose platform
  packages are now ordinary addons. This package declares them itself: the
  desktop ones as `optionalDependencies`, and `@qvac/fabric-android-arm64` and
  `@qvac/fabric-ios` as optional `peerDependencies`.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.21.1` together.

## [0.31.1] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.31.0] - 2026-10-09

### Added

- CUDA backend selection on Linux x64, Linux arm64 and Windows x64 NVIDIA
  hosts ([#4917](https://github.com/tetherto/qvac/pull/4917)). The CUDA module
  ships in `@qvac/fabric` 0.20.2+; Linux arm64 carries a CUDA 13 module for
  DGX Spark and a CUDA 12 module for Jetson Orin. Windows needs a CUDA 13
  install, whose runtime DLLs load from `%CUDA_PATH%\bin\x64`. If the module,
  driver or runtime is missing, selection continues down the default order.
- `load({ backend })` also takes a comma-separated GPU priority list, such as
  `'cuda,vulkan'` or `'vulkan'` to force Vulkan on an NVIDIA machine. Accepted
  names are `cuda`, `vulkan`, `metal`, `opencl`, `hip`, `rocm` and `sycl`. A
  name whose device is absent is skipped; an unrecognised name fails with
  `INVALID_CONFIG`. The Adreno 800+ OpenCL rules still apply.

### Changed

- The default order is now CUDA, then HIP/ROCm, then a discrete GPU before an
  integrated one, so an NVIDIA host that ran on Vulkan before now runs on CUDA.
  `CUDA_VISIBLE_DEVICES=-1` or `backend: 'vulkan'` restores Vulkan.

## [0.30.0] - 2026-10-06

### Changed

- `@qvac/fabric` dependency bumped `^0.19.0` -> `^0.20.0`, which carries
  `qvac-fabric` `10549.5.0` -> `11018.0.0`, the rebase onto upstream llama.cpp
  b11018. This package consumes the shared runtime via npm rather than building
  the vcpkg port, so the range bump is what picks up the new fabric. A caret on
  a `0.x` version locks the minor, so `^0.19.0` would not have resolved `0.20.0`
  on its own. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.20.0` together.

## [0.29.1] - 2026-09-30

### Changed

- `@qvac/fabric` dependency bumped `^0.18.0` -> `^0.19.0`, which carries
  `qvac-fabric` `10549.4.0` -> `10549.5.0` (CUDA and Metal fusion fixes, MoE
  expert caching defaulting to CUDA only, GLM-5 Next support). This package
  consumes the shared runtime via npm rather than building the vcpkg port, so
  the range bump is what picks up the new fabric. A caret on a `0.x` version
  locks the minor, so `^0.18.0` would not have resolved `0.19.0` on its own.
  No behaviour change is expected for this package; the bump keeps it on the
  current shared runtime. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.19.0` together.

## [0.29.0] - 2026-09-28

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and the backends root now comes from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.28.0] - 2026-09-23

### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, distributed-load improvements, MTP and fit correctness fixes,
  Windows backend loading fixes, and CUDA FP4 optimizations. No API change for
  this package.

## [0.27.3] - 2026-09-18

### Changed

- `@qvac/fabric` dependency bumped `^0.16.0` -> `^0.16.1`. Another hard floor: Android consumers built against `0.16.0` fail to load. That release named the ELF version node `QVAC_FABRIC_ABI_1` on every ELF target, so an Android addon records a `DT_VERNEED` that bionic cannot satisfy — `dlopen` fails and `bare` reports `ADDON_NOT_FOUND: Cannot find addon '.'` from `binding.js` before any model work. `0.16.1` names the node only where fabric owns the C++ runtime (Linux embedding libc++); Android keeps the anonymous node it had through `0.15.0`. An Android binary linked against `0.16.0` keeps the versioned imports and still fails, so this package has to be rebuilt. A caret on a `0.x` version locks the minor, so `^0.16.0` could still resolve `0.16.0`. Released as a patch rather than a minor so consumers already tracking the `0.27.x` line pick this up without a range change of their own. Linux binaries built against `0.16.0` are unaffected. Desktop was unaffected. No API change. Rationale: fabric `0.16.1` ([#4566](https://github.com/tetherto/qvac/pull/4566)).

## [0.27.2] - 2026-09-17

### Changed

- `@qvac/fabric` dependency bumped `^0.15.0` -> `^0.16.0`. Another hard floor, for the reason the last one turned out not to be enough on its own: `0.15.0` exported the C++ runtime, but nothing bound this addon to it. `bare`'s executable links GNU `libstdc++.so.6`, which puts a second complete C++ runtime in the process' **global** lookup scope — searched ahead of a `dlopen`'d module's own `DT_NEEDED` chain — so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolved from libstdc++ while fabric's exports went unused. `0.16.0` names its version node `QVAC_FABRIC_ABI_1`, which makes this module record a `DT_VERNEED` that libstdc++ cannot satisfy, and that is what completes the pin. A caret on a `0.x` version locks the minor, so `^0.15.0` could not have resolved `0.16.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.27.x` line pick this up without a range change of their own.
- The build now proves the pin instead of assuming it: `qvac_addon_finalize` reads the linked module with `readelf` and fails if any C++ runtime symbol is imported without the `QVAC_FABRIC_ABI_1` requirement. That check exists because the built ELF is the only place the invariant is observable — paired with a fabric that does not stamp the node, this module links and loads exactly as before and merely stops matching typed catches.
- The module now exports the two `bare_*` entry points the runtime resolves by name and nothing else, down from about 1985 symbols: its own and nlohmann's typeinfo, and the whole of `inference-addon-cpp`, are no longer exported. `bare` loads modules `RTLD_LOCAL`, so nothing could reach those anyway; the addon and fabric are now a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.

### Fixed

- The typed-catch behaviour `0.27.1` described takes effect only now. With the runtime unpinned, this addon's `catch (const std::exception&)` handlers in the model interface and `JSCATCH`'s arm at the JS boundary still saw a fabric throw as foreign, so that entry's claim did not hold on Linux. The gap was also wider than the two static libc++ copies it described: `std::exception_ptr` split down the same seam, with `std::current_exception` binding to libstdc++ and `std::rethrow_exception` to fabric's libc++, which re-raises the exception with a class GNU's personality routine matches only against `catch (...)`. `inference-addon-cpp`'s `JsAsyncTask` round-trips errors through exactly that path, so an error raised inside fabric and rethrown across an async boundary reached JS as `INTERNAL_ERROR` / `"Unknown error"` whatever handler was in place. Measured on `llm-llamacpp`; the mechanism is in shared code rather than in any one addon. Linux only; macOS, Windows, Android and iOS already share one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4519](https://github.com/tetherto/qvac/pull/4519)).

## [0.27.1] - 2026-09-16

### Changed

- `@qvac/fabric` dependency bumped `^0.14.0` -> `^0.15.0`. This is a hard floor rather than a courtesy bump: on Linux this addon's module and its C++ test binaries no longer embed a libc++ of their own — they link `-nostdlib++` and resolve the C++ runtime from `qvac__fabric@0.bare`, which first exports it in `0.15.0`. Paired with an older fabric the module still links, because ELF shared objects tolerate undefined symbols, and then fails to load on the first missing typeinfo. A caret on a `0.x` version locks the minor, so `^0.14.0` could not have resolved `0.15.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.27.x` line pick this up without a range change of their own.
- One C++ runtime per process means one copy of every `std::` typeinfo, and RTTI matches typeinfo by address rather than by name. An exception raised inside the shared runtime is therefore matched by type on the way out: this addon's own `catch (const std::exception&)` handlers in the model interface, and `JSCATCH`'s equivalent arm at the JS boundary, now match a throw that came from fabric, where before it fell through to the catch-all and reached JS as `INTERNAL_ERROR` / `"Unknown error"`. Linux only; macOS, Windows, Android and iOS already shared one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4477](https://github.com/tetherto/qvac/pull/4477)).

## [0.27.0] - 2026-09-15

### Changed

- `@qvac/fabric` dependency bumped `^0.13.0` -> `^0.14.0`, which carries `qvac-fabric` `10549.0.0#1` -> `10549.1.0` (an out-of-bounds tensor write in the MoE copy path, uninitialized ggml views after oversized MoE cache banks, the `mtmd` audio-encoder skip, native MTP compute-buffer sharing, and qwen4exp correctness backports). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.13.0` would not have resolved `0.14.0` on its own. No API change for this package.
- The MoE fixes are the ones that matter here: the out-of-bounds write reproduced with the persistent expert cache at large context, which a mixture-of-experts VLA checkpoint can reach.
- Also ships the iOS test-harness work from [#4399](https://github.com/tetherto/qvac/pull/4399), which landed after `0.26.0` with no version bump of its own. It hardlinks pre-staged models and captures iOS crash reports; it touches only `test/`, so no shipped code changes with it.

## [0.26.0] - 2026-09-10

### Changed

- `@qvac/fabric` dependency bumped `^0.10.0` -> `^0.13.0`, which carries `qvac-fabric` `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.10.0` would not have resolved `0.13.0` on its own. No API change for this package.
- Also ships the pnpm+nx monorepo foundation (#3543), which landed after `0.25.0` with no version bump of its own.

## [0.25.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.24.x` adopt the new build floor deliberately rather than automatically.

## [0.24.0] - 2026-09-01

### Changed

- **This package no longer builds the `qvac-fabric` vcpkg port.** It now consumes the
  shared runtime through the published npm package `@qvac/fabric`, resolving backends
  from `node_modules` on desktop and staging fabric for the C++ unit tests. The
  `qvac-fabric[hip-backend]` vcpkg dependency is gone — ROCm/HIP now arrives inside the
  fabric prebuilds. `.github/fabric-consumers.json` lists this package under
  `npm_runtime` accordingly, so it is no longer part of a `qvac-fabric` rollout.

  This migration landed in [#3998](https://github.com/tetherto/qvac/pull/3998) with its
  version bump and changelog entry deliberately deferred, so it is released here rather
  than in the release it merged during.

- `@qvac/fabric` dependency bumped `^0.9.0` -> `^0.10.0`, which carries `qvac-fabric`
  `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal
  optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next
  perf follow-ups and the Vulkan top-k radix-select shader). Following the migration
  above, the range bump is what picks up a new fabric. A caret on a `0.x` version locks
  the minor, so `^0.9.0` would not have resolved `0.10.0` on its own. No API change for
  this package.

- C++ unit tests now run through `scripts/run-cpp-tests.js` rather than invoking
  `addon-test` directly, so `ASAN_OPTIONS` relaxes `alloc-dealloc-mismatch` and leak
  detection at the `@qvac/fabric` boundary. The previous workflow env var never reached
  Linux CI.

- Mobile test groups are validated by `scripts/lib/validate-test-groups.js`, with unit
  coverage for the group definitions and the generator.

## [0.23.0] - 2026-08-24

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime; no API change for this package).

## [0.22.0] - 2026-08-20

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).

## [0.21.1] - 2026-08-19

### Fixed

- SmolVLA weight loads on a CPU backend now map the model file instead of
  allocating a private copy of it. The check that decides between the two read
  the device off the buffer type, and ggml declares the CPU buffer type with no
  device attached, so every CPU load fell back to allocate-and-copy and charged
  the whole model (~1.9 GB for the q8 LIBERO file) to the process. On iOS that
  pushed the process against its memory limit and the load failed with a bare
  `Failed to load SmolVLA model` — intermittently, and more often later in a
  long run once other models had already been resident. The check now takes the
  device from the backend being loaded onto, which is where the host-pointer
  capability the mapped path needs is actually reported. GPU loads are
  unaffected; they already resolved a device.
- A failed SmolVLA load now reports why it failed. The error carried no reason,
  so an exhausted allocation, an unreadable file and a malformed GGUF were
  indistinguishable in application logs.
- The mapped path now rejects a GGUF whose per-tensor offsets fall outside the
  mapped region or ignore the file's own declared alignment, falling back to
  allocate-and-copy rather than wiring tensors that would later be read out of
  bounds. When it bails part-way it also releases the tensors it had already
  wired before unmapping, so none is left pointing into an unmapped range.

### Pull Requests

- [#3905](https://github.com/tetherto/qvac/pull/3905) - QVAC-23327 fix: use the
  mmap weights path for CPU SmolVLA loads

## [0.21.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (Adreno OpenCL MoE
  repack fix; no API change for this package).

## [0.20.0] - 2026-08-17

### Changed

- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule; no API change for this package).

## [0.19.0] - 2026-08-10

### Changed

- `qvac-fabric` dependency bumped `9840.1.1` -> `10069.0.0` (b10069 rebase; no
  API change for this package).

### Pull Requests

- [#3621](https://github.com/tetherto/qvac/pull/3621) - Sync all addons with
  fabric v10069.0.0

## [0.18.0] - 2026-08-06

### Fixed

- The native binding now treats the shared runtime's optional job id return from
  `runJob()` as the acceptance signal, fixing the `qvac-lib-inference-addon-cpp`
  1.3.3 build failure.

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.17.0] - 2026-08-03

### Added

- GR00T multi-embodiment support: one GGUF can now carry many embodiments and select one at load time, instead of baking a single embodiment at conversion. The converter stores the 7 `CategorySpecificLinear` weights as rank-3 tensors (one row per distinct trained `cat_id`) with a `groot.embodiment.*` table; the loader resolves an embodiment tag → `cat_id` → row and slices it once at load, driving `numCameras` from the selected entry. New converter flags `--embodiments` (ship set) and `--default-embodiment`; multi-embodiment is the default, legacy single-embodiment `--embodiment-tag` still supported. The addon open path takes an optional `config.embodiment` (omit to select the GGUF default, a no-op for single-embodiment / non-GR00T GGUFs); SDK exposure of that field lands with the SDK's `@qvac/vla-ggml` range bump to this version. A multi-embodiment GGUF is NOT loadable by 0.16.1 or earlier: the back-compat `groot.embodiment_tag` / `groot.num_cameras` keys are still written, but the `embodiment.*` tensors are rank-3, and a loader with no slicing code loads the file cleanly and then aborts the process on `GGML_ASSERT` at the first `run()` (this release turns that into a catchable load error, see `grootCheckV1EmbodimentRank`). Multi files therefore ship under their own `groot-n1.7-3b-multi/` S3 family; the registry entries a released addon resolves keep pointing at the single-embodiment `groot-n1.7-3b-libero/` files, so a pinned older addon is never served one. See [`scripts/README-groot-converter.md`](./scripts/README-groot-converter.md#multi-embodiment).
- `VlaModel.setEmbodiment(tag)` switches a loaded multi-embodiment GR00T model to another embodiment shipped in the same GGUF, so one load serves any of them. Only that embodiment's weight rows are re-read (~20 MB of the 4 GB q8 model); the vision tower, backbone, VL fusion and DiT are shared and untouched. Resolves to the refreshed hparams (`numCameras`, `selectedEmbodimentTag`), rejects an unknown/unshipped tag or an embodiment with no known camera count without disturbing the active one, and is serialized against in-flight inference.
- An embodiment can be named by its numeric id as well as by tag, at load (`config.embodiment: 24`) and on a loaded model (`setEmbodiment(24)`) — the id is the checkpoint's `cat_id`, the same value `groot.embodiment.stored_cat_ids` records. `hparams.selectedEmbodimentCatId` reports the resolved id alongside `selectedEmbodimentTag`, so a selection can be round-tripped in either spelling. Naming both a tag and an id in one request is rejected rather than resolved by precedence.
- `setEmbodiment` refuses to switch while an inference has been dispatched but not awaited. `run()` releases the exclusive queue once the job reaches the worker, so a switch in that window would have run inference on the new embodiment's weights against input validated against the old `numCameras` — the native mutex serializes the two but cannot restore the caller's intended order. Await the `run()` response first; the switch is accepted as soon as it settles. Enforced natively as well as in the JS wrapper, so it also holds for callers that reach the binding directly.
- Conversion derives `num_cameras` from the checkpoint's own `processor_config.json` (cameras × video history per embodiment tag) instead of a hardcoded table, falling back to `experiment_cfg/final_processor_config.json` and then to a two-entry built-in list, with `--embodiment-cameras` overriding all of them. A lower source is only consulted for `cat_id`s the higher ones do not describe, so a historical training mix cannot contradict the live config; genuine disagreement within one source stores 0 rather than guessing. Self-describing rows go from 2 of 17 to 9 of 17 on the base checkpoint and 4 of 17 on the LIBERO one.
- `--embodiments` accepts numeric `cat_id`s as well as tags, plus `all` for every physical row of the 32-entry category bank. An explicit subset is now taken literally instead of being silently widened to include the default embodiment, and conversion fails rather than emitting a multi GGUF whose default row has no camera count, since such a file cannot be loaded without an explicit selector.
- Every stored embodiment row is now runnable. `num_cameras` is a property of the data config a row was trained or served with, not of the weight row, and one `cat_id` can be shared by rigs that disagree about it, so a ship set can carry rows whose view count is unknown or ambiguous at conversion time; selection takes an optional camera count (`config.embodiment: { catId, numCameras }`, `setEmbodiment({ tag, numCameras })`) that makes such a row selectable, and also covers a rig whose view count differs from the stored one (the override wins, with a warning). Without a stored count and without an override the selection is still rejected — the runtime never infers a view count, since the wrong one silently builds the wrong image-token layout. The converter's new `--embodiment-cameras TAG=N` stamps counts into the GGUF instead, and conversion now prints which stored rows ship without one.

### Changed

- Multi-embodiment GGUFs store the stacked `embodiment.*` weight rows as F16, where a single-embodiment (v1) GGUF stored the one baked row as F32. Biases stay F32. This halves the bank (~680 MB → ~340 MB for a 17-row ship set) and keeps the row slice a plain byte copy, since a uniform element size sidesteps quantized-block alignment; `quantize_groot_gguf.py` never touches `embodiment.*`, so F16 is what ships. Measured end-to-end against the PyTorch oracle for the same embodiment through both paths, the difference is at noise level (DROID `cat_id` 24: cos 0.999993 multi/F16 vs 0.999992 v1/F32).
- `setEmbodiment` now rejects a single-embodiment GGUF unconditionally, including a request naming the very tag that GGUF bakes in. That case previously resolved as a silent no-op, and a `numCameras` override with it rewrote the reported camera count on a model that cannot honour it. Every documented contract already said such a model is rejected.
- An unresolvable `config.embodiment` at load now surfaces as `INVALID_CONFIG` rather than `FAILED_TO_LOAD_WEIGHTS`. Embodiment resolution happens before any weight I/O, so the same root cause no longer reports two different error codes depending on whether it arrived via the constructor or `setEmbodiment()`.
- A `config.embodiment` naming an embodiment on a SmolVLA or π₀.₅ GGUF is now rejected with `INVALID_CONFIG` instead of being dropped. Only GR00T has an embodiment concept, and a caller who names one has almost certainly pointed `files` at the wrong model file — the one case where the runtime used to fail open. Omitting the field is still a no-op on those architectures.
- A `setEmbodiment()` that fails for a runtime reason rather than a bad request — the GGUF moved or was locked, a short read, a failed allocation — now reports `FAILED_TO_LOAD_WEIGHTS` instead of `INVALID_CONFIG`, matching what the load path already reports for the same failures. `INVALID_CONFIG` from a switch now means only that the request could not be resolved. The native message prefixes both paths classify on are pinned by a contract comment at each C++ throw site, so rewording one cannot silently change a public error code.

### Fixed

- GPU-backend loads no longer read the whole embodiment bank into host RAM to discard it unread. The rank-3 rows are held out of VRAM by giving them a non-null data pointer, which is all the ggml allocator inspects; the bytes were then streamed in anyway even though the selected row is read straight from the file. On a 17-row ship set that removed ~340 MB of disk read, ~340 MB of copying and a ~340 MB transient allocation from every GPU load (roughly double under `--embodiments all`), which matters most on the mobile RAM budgets the q5 build targets.
- A GGUF carrying rank-3 embodiment weights but no readable `groot.embodiment.stored_cat_ids` table is now a load-time error instead of a clean load followed by a `GGML_ASSERT` process abort on the first `run()`. Relatedly, a `groot.embodiment.*` array that is present but not an int32 array is reported as corruption rather than silently treated as absent, and `groot.embodiment.count` is cross-checked against the table length instead of being written and never read.
- The pre-transpose refill copied one matrix element per `std::memcpy` call with a runtime element size, which the compiler cannot fold into a move — about 5 million out-of-line calls per refill at `HIDDEN_SIZE` 1024. It is now a typed element copy. This ran at load before, and `setEmbodiment` puts it on a repeatable path.
- The v1 converter path no longer stamps `num_cameras = 2` when the default embodiment's view count is unknown; it fails and names `--embodiment-cameras TAG=N`, matching what multi mode already did. A wrong count fails silently at inference, so guessing it at conversion time only moved the guess. A v1 GGUF bakes one tag, so when that tag's `cat_id` is shared by rigs that disagree, the tag's own count is used rather than the row's 0 — a `cat_id` with no single answer does not make the one tag being converted ambiguous. Multi mode is unchanged there, since its per-row count would still be 0 and rescuing only the top-level key would desync the two. `--embodiments all` also reports a checkpoint whose category bank is smaller than the expected 32 rows, instead of raising a bare `IndexError`.

### Pull Requests

- [#3427](https://github.com/tetherto/qvac/pull/3427) - QVAC-22492 feat[api]: GR00T multi-embodiment support in vla-ggml

## [0.16.2] - 2026-07-31

This release fixes three regressions introduced by the 0.16.0 TypeScript migration. ESM named imports work again, a `null` config no longer breaks `load()`, and `run()` input validation is consistent for a missing `hparams`. There are no intentional API changes - the named-export surface matches 0.15.x again.

### Fixed

- ESM named imports such as `import { VlaModel } from '@qvac/vla-ggml'` failed at
  link time on both Node.js and Bare with `SyntaxError: Named export 'VlaModel'
  not found`. The generated `index.js` attached its exported members through a
  namespace-merge helper that `cjs-module-lexer` cannot see, so the CommonJS to
  ESM interop discovered no named exports. The six public members (`VlaModel`,
  `preprocessImage`, `padState`, `DEFAULT_IMAGE_SIZE`, `QvacErrorAddonVla`,
  `ERR_CODES`) are now also assigned as top-level `module.exports.X = ...`
  statements, which the lexer detects. Default imports and `require()` are
  unchanged. A runtime integration test now guards this, because the type-level
  consumer tests cannot detect lexer visibility problems.
- `load()` failed with a `TypeError` reported as `FAILED_TO_LOAD_WEIGHTS` when
  the model was constructed with `config: null`, instead of falling back to the
  default configuration: the destructuring default only applies to `undefined`,
  so the null value survived into the load path. The same failure also left the
  registered native-logger callback attached, which keeps the Bare event loop
  alive. The config is now normalized to `{}` at construction, restoring the
  pre-0.16.0 behaviour.
- Internal `run()` input validation now treats a missing `hparams` the same way
  as a `null` one, like every other guard in that function. The patch-mode check
  tested against `null` only, so a missing value would have thrown a raw
  `TypeError` instead of falling back to pixel-mode validation. This is a
  consistency fix rather than a user-visible bug: the validated value is always
  either `null` or a loaded hparams object, so the raw throw was not reachable
  through the public API.

### Pull Requests

- [#3519](https://github.com/tetherto/qvac/pull/3519) - QVAC-22177 fix: restore ESM named exports + config null-safety in vla wrapper


## [0.16.1] - 2026-07-30

### Changed

- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.

## [0.16.0] - 2026-07-29

### Changed

- Migrated the runtime wrapper and type declarations to TypeScript. Sources now live under `src/` and the published root JavaScript entrypoints (`index.js`, `addon.js`, `lib/error.js`) and `.d.ts` declarations are generated from them and committed. Public API, CommonJS export shape, and inference output are unchanged.

## [0.15.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1` (training weight-repack
  disable, Metal `acc`/`set` threadgroup dispatch fix, and MoE/hybrid training
  loss scaling; no API change for this package).

## [0.14.0] - 2026-07-20

### Added

- GR00T N1.7-3B LIBERO support as the third VLA architecture behind the `IVlaModel` interface, alongside SmolVLA and pi05. Qwen3-VL backbone with a VL-fusion and AlternateVLDiT action head driven by a Euler flow-matching loop, dispatched by GGUF `general.architecture`. Ships the GGUF converter and quantizer scripts, PyTorch-parity C++ tests, and cpp, desktop and mobile CI coverage. GPU offload is wired across all inference phases.

## [0.13.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - QVAC-22385 rebase qvac-fabric to b9840 (9840.0.0)

## [0.12.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.11.2] - 2026-07-08

### Changed

- `qvac-fabric` dependency bumped `9341.1.5` → `9341.1.6` (clip flash-attention AUTO fallback on non-coopmat GPUs + bounded ggml-opencl driver submissions — fixes Android vision-encoder crashes on very large encodes; no API change for this package).

## [0.11.1] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.11.0] - 2026-07-07

### Changed

- `qvac-fabric` dependency bumped `9341.1.4` → `9341.1.5` (Mali/Vulkan GPU projector optimizations — vendor-aware flash-attention gate, Valhall warptile tuning, layernorm fusion — plus OpenCL bidirectional-encoder attention and Adreno vision-encoder fixes; no API change for this package).

## [0.10.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.3` → `9341.1.4` (Qwen3-VL grid selection rewrite + CPU CLIP vision-encoder weight repacking for i8mm/AVX2 GEMM; no API change for this package).

## [0.9.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.0` → `9341.1.3` (Gemma-4 E2B vision-encoder Arm Mali/Vulkan attention speedup + encoder token-count fix; no API change for this package).

### Pull Requests

- [#3067](https://github.com/tetherto/qvac/pull/3067) - QVAC-21361 feat[api]: bump qvac-fabric to 9341.1.3 across consumers

## [0.8.2] - 2026-07-03

### Changed

- pi0.5 HIP warm-path inference optimized ~479 → 384 ms (**-18%**) on Strix Halo / gfx1151, accuracy-neutral (cos = 0.9994 vs PyTorch). Combines graph reuse across ODE steps, batched vision, flash-attention at the three attention sites (SigLIP, VLM prefill, expert block), batched AdaLN, a llama.cpp-style unified F16 KV cache, and a fused GeGLU + adaRMSNorm path. No public API change.

### Added

- Load-time validation on pi0.5 checkpoints: rejects non-MQA expert KV configs (`expert_n_kv_heads != 1` — the unified KV cache assumes a single K/V head so the VLM prefix is contiguous at offset 0) and validates adaRMSNorm modulation width (`3 × expert_hidden`), failing fast at load instead of silently corrupting the KV layout or reading out of bounds.

## Pull Requests

- [#2971](https://github.com/tetherto/qvac/pull/2971) - QVAC-21319 perf[vla]: pi05 HIP warm-path optimization (479->384ms, accuracy-neutral)

## [0.8.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [0.8.0] - 2026-06-30

### Added

- ROCm/HIP GPU backend for AMD GPUs on Linux (Strix Halo / gfx1151), built as a `GGML_BACKEND_DL` module (`libqvac-ggml-hip.so`) alongside Vulkan. `BackendSelection` prefers the ROCm device at runtime with Vulkan/CPU fallback; an unloadable HIP module or non-AMD target is skipped by the DL loader. Opt-in via the `qvac-fabric[hip-backend]` feature (linux-x64 only) — other consumers are unaffected and gain no ROCm dependency.

### Changed

- `default-registry` baseline raised to consume the published `qvac-fabric` `hip-backend` feature and the new `hip` port directly from the registry ([qvac-registry-vcpkg #206](https://github.com/tetherto/qvac-registry-vcpkg/pull/206)); no in-tree overlay ports.

## Pull Requests

- [#2781](https://github.com/tetherto/qvac/pull/2781) - QVAC-19291 feat[api]: vla-ggml ROCm/HIP backend (gfx1151, Strix Halo)

## [0.7.0] - 2026-06-24

### Changed

- `qvac-fabric` dependency bumped `9341.0.0` → `9341.1.0` (Qwen3.5-VL multi-tile batching; no API change for this package).

## Pull Requests

- [#2840](https://github.com/tetherto/qvac/pull/2840) - QVAC-19119 feat[api]: bump qvac-fabric to 9341.1.0 (vla-ggml)

## [0.6.1] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.6.0] - 2026-06-22

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `9341.0.0`, which enables `GGML_BACKEND_DL` dynamic backend loading on desktop Linux: the Vulkan GPU backend and runtime-dispatched CPU micro-architecture variants now load as standalone modules from `prebuilds`. No public API change.

## Pull Requests

- [#2733](https://github.com/tetherto/qvac/pull/2733) - QVAC-20827 feat[api]: GGML_BACKEND_DL desktop backends (Vulkan) across fabric consumers

## [0.5.0] - 2026-06-18

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.2` (adds the OpenCL DocTR ops — `CONV_2D_DW`, `POOL_2D`, `HARDSWISH`, `HARDSIGMOID` — for the Adreno OpenCL backend; no behavioral change for this package).

## Pull Requests

- [#2617](https://github.com/tetherto/qvac/pull/2617) - feat[api]: DocTR Adreno OpenCL — direct regular conv (~0.72s on S25) + qvac-fabric 8828.1.2

## [0.4.0] - 2026-06-12

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.1` (adds the direct Metal `CONV_2D_DW` depthwise-convolution kernel).

## Pull Requests

- [#2536](https://github.com/tetherto/qvac/pull/2536) - feat[api]: DocTR depthwise convs via direct Metal CONV_2D_DW kernel

## [0.3.2] - 2026-06-06

- Pinned to the Fabric revision used by the M-RoPE/iM-RoPE sliding-context work.

## Pull Requests

- [#2438](https://github.com/tetherto/qvac/pull/2438) - feat[notask]: add M-RoPE sliding context support

## [0.3.1] - 2026-06-02

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.3.0]

- feat: π₀.₅ support behind GGUF `general.architecture=pi05`. The addon
  now loads and runs the Physical Intelligence π₀.₅ model alongside
  existing SmolVLA — no behaviour change for SmolVLA callers. The
  polymorphic `IVlaModel` interface dispatches based on the GGUF
  architecture key; legacy v0.1.0 weights without the key keep loading
  as SmolVLA.
- `VlaModel.run()` accepts up to 3 camera images (vs SmolVLA's 2);
  `getVlaHparams()` reports `numCameras: 3` and `stateInputMode:
  'discrete'` for π₀.₅. The discrete-state path tokenises robot state
  into digit tokens inside the language prompt — the caller passes an
  empty (or any) `state` Float32Array, which π₀.₅ ignores.
- `runtimeStats()` adds architecture-neutral `prefill_compute_ms` /
  `prefill_total_ms` keys alongside the legacy `smollm2_*` aliases
  (kept for back-compat with existing JS consumers).
- Every sub-graph (SigLIP per-block, full SigLIP tower, PaliGemma
  embedder, Gemma-1 VLM block + full prefill, time-cond + adaRMSNorm
  split, expert block with joint attention, full expert pass, Euler
  step, full 10-step ODE loop, end-to-end prefill + ODE) is
  parity-tested against a PyTorch reference. All gates pass at
  cos > 0.999.
- C++ + JS integration tests drive a real `pi05_base.gguf` through
  the production `Pi05Model::infer` / `VlaModel.run()` paths and
  assert the returned action chunk vs PyTorch reference actions
  (cos > 0.999, rel-max < 5 % on CPU).
- `convert_pi05_to_gguf.py` converts LeRobot/openpi checkpoints to
  GGUF with quantization variants (q_aggressive, all-q8, all-q4).
- New JS integration test `test/integration/pi05.test.js` mirrors the
  shape of `addon.test.js` (exports surface, validator error paths,
  img-shape mismatch, end-to-end inference parity).

## [0.2.1] - 2026-05-26

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.2`.

## [0.2.0] - 2026-05-23

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.1`.
- Relaxed the `cmake-bare` dev dependency range to accept compatible patch releases.

## [0.1.0]

- Initial release of `@qvac/vla-ggml`. Ports the SmolVLA vision-language-action
  model to ggml with Vulkan / Metal / OpenCL / CPU backends. Bundles the
  full SigLIP vision encoder, SmolLM2 text tower, action expert, and
  10-step flow-matching ODE in a single Bare addon.
- `VlaModel.run()` returns `{ actions, stats }` where `stats` carries
  per-stage wall-clock timings (`vision_ms`, `smollm2_compute_ms`,
  `smollm2_total_ms`, `ode_ms`, `total_ms`).
- Input validation: `model.run()` rejects mismatched `imgWidth` /
  `imgHeight` (must equal `hparams.visionImageSize`), `n_images`,
  `lang_len`, and `state_dim` at both the JS and C++ layers.
