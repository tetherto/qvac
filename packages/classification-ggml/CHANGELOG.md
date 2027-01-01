# Changelog

All notable changes to `@qvac/classification-ggml` will be documented in
this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.51.0] - 2026-12-29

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
- WorldGround3D now runs on the Fabric vision engine ([#6427](https://github.com/tetherto/qvac/pull/6427)).
  `infer()` drops detections with non-finite scores, reference points or 2D
  boxes. For category and referring queries, only valid 3D boxes count toward
  `topK`, so lower-ranked detections can fill previously empty slots.
- WorldGround3D rejects prompts containing Qwen control tokens such as
  `<|im_end|>` with `InvalidArgument`. Loading and `assessFit()` reject
  bundles whose image prefix leaves no room for a query.
- WorldGround3D `assessFit()` estimates the cached image from the prefix length
  instead of the full context. This can lower `usedBytes` and change the fit
  verdict.

## [0.50.0] - 2026-12-22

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
- The models except WorldGround3D run on the Fabric vision engine, built from
  the qvac-fabric revision pinned in `cmake/vision-source.json` against the
  installed `@qvac/fabric` runtime, instead of the addon's own copy
  ([#6372](https://github.com/tetherto/qvac/pull/6372)). `threads` accepts 1
  through 512, ggml's limit, instead of up to 1024, and the `workload` of a fit
  also sizes MegaLoc and WorldGround3D from the source image.
- This package needed no code change for the new fabric.

## [0.49.0] - 2026-12-17

This release adds WorldGround3D-2B, which finds the objects a query asks for
and returns a 2D box and a 3D box in camera coordinates for each one.

### Added

- `WorldGround3D` grounds a category, a phrase describing one object, or up to
  100 point and box prompts in a JPEG, PNG or packed RGB image. Each detection
  carries a score, a 2D box, and the 3D box's centre, dimensions, rotation,
  roll-pitch-yaw and corners. Pass the camera intrinsics, or the model predicts
  them. It runs on desktop, tested on macOS with Metal and on CPU, from three
  local GGUFs: the detection head, the Qwen3.5-2B text model and its vision
  projector.
- Another query on the same image reuses its encoding, which skips the vision
  encoder and gives the same result. `cancel()` stops a running `infer()`.
- `assessFit()` measures a WorldGround3D bundle: pass the head as `modelPath`
  with `textModelPath` and `mmprojPath`.
- The package ships the conversion scripts (`scripts/convert-worldground3d.py`,
  `scripts/merge-worldground3d-lora.py`, `scripts/stamp-worldground3d-bundle.py`).
  The [model guide](https://github.com/tetherto/qvac/blob/main/packages/classification-ggml/docs/worldground3d.md)
  covers queries, outputs, accuracy and memory, and the
  [conversion guide](https://github.com/tetherto/qvac/blob/main/packages/classification-ggml/docs/worldground3d-conversion.md)
  covers making the GGUFs.

### Changed

- `@qvac/fabric` dependency bumped `^0.39.0` -> `^0.40.0`, which carries
  `qvac-fabric` `12429.3.0` -> `12429.4.0`
  ([#6386](https://github.com/tetherto/qvac/pull/6386)). Native code built
  against its headers needs the 0.40 runtime, so every addon loaded in one
  process must resolve the same `@qvac/fabric` minor. The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.40.0` with it.
- This package needed no code change for the new fabric.

## [0.48.0] - 2026-12-11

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

## [0.47.0] - 2026-12-11

This release adds RTMDet-Ins-m for detecting and segmenting individual objects
across 80 COCO classes. The FP16 GGUF is available from the QVAC P2P Registry.

### Added

- `RtmDetIns` accepts JPEG, PNG, or packed RGB and returns a class, confidence
  score, bounding box, and pixel mask for each detected object. Use
  `assessFit()` with the image dimensions and instance limit to estimate memory
  before loading. The addon supports CPU, Metal, CUDA, and Vulkan for this model.
  The [model guide](https://github.com/tetherto/qvac/blob/main/packages/classification-ggml/docs/rtmdet-ins-conversion.md)
  explains how to download the checkpoint and use it in the addon.

### Changed

- Fabric now discovers native backends automatically. The deprecated
  `backendsDir` option is ignored when configuring a model or calling
  `assessFit()`. Omit it and use `backend` to select an installed device
  explicitly, or omit `backend` for automatic selection.

### Pull Requests

- [#6215](https://github.com/tetherto/qvac/pull/6215) adds RTMDet-Ins-m
  instance segmentation.
- [#6142](https://github.com/tetherto/qvac/pull/6142) changes native backend
  discovery.
- [#6257](https://github.com/tetherto/qvac/pull/6257) publishes the model in the
  QVAC P2P Registry.

## [0.46.0] - 2026-12-08

### Added

- `CleanPose` estimates a segmented object's rotation, translation and size from
  an RGB crop and its depth points, with its predicted keypoints and normalized
  object coordinates, on CPU, CUDA, Metal and Vulkan, for the REAL275 and
  HouseCat6D checkpoints. `assessFit()` covers it, and the package ships its
  GGUF converter (`scripts/convert-cleanpose.py`), license and docs
  ([#6076](https://github.com/tetherto/qvac/pull/6076)).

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
- CleanPose needs the fabric's new `ggml_farthest_point_sample`.

## [0.45.0] - 2026-12-04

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
- This package needed no code change for the new fabric.

## [0.44.0] - 2026-12-02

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

## [0.43.1] - 2026-11-27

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

## [0.43.0] - 2026-11-24

### Changed

- `@qvac/fabric` dependency bumped `^0.32.0` -> `^0.33.0`, which carries
  `qvac-fabric` `11739.5.0` -> `12032.0.0`
  ([#5923](https://github.com/tetherto/qvac/pull/5923)): fabric rebased onto
  upstream b12032, faster few-row CUDA and Vulkan mat-muls, CUTLASS FP4 matmuls
  for compute capability 12.x GPUs, and WebGPU fixes. The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.33.0` with it.
- `@qvac/fabric` 0.33 changes the RPC protocol from 117 to 118 and the
  `common.h` and `mtmd` structs, so it is not ABI-compatible with 0.32.x. Every
  addon loaded in one process must resolve the same `@qvac/fabric` minor.
  Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.33.0` together.
- This package needed no code change for the new fabric.

## [0.42.0] - 2026-11-23

MegaLoc skips OpenCL when choosing a backend automatically. This avoids an
OpenCL mixed-weight upload crash and an F16 embedding precision mismatch on
Adreno. The addon also moves to Fabric 0.32.

### Breaking Changes

- MegaLoc's `load()` and `assessFit()` reject explicit OpenCL requests for
  both F16 and mixed GGUF models. Omit `backend` for automatic selection,
  set `backend: 'CPU'`, or select another supported backend.

### Changed

- `@qvac/fabric` and its platform dependencies move from `^0.31.0` to
  `^0.32.0`. The Linux x64 CUDA backend now comes in a separate package
  that installs automatically
  ([#5824](https://github.com/tetherto/qvac/pull/5824)).

### Pull Requests

- [#5912](https://github.com/tetherto/qvac/pull/5912) - Reject OpenCL for MegaLoc.
- [#5915](https://github.com/tetherto/qvac/pull/5915) - Adopt Fabric 0.32.0 across native addons.

## [0.41.0] - 2026-11-19

### Changed

- BridgeDepth runs faster and takes less GPU memory on GPU backends. The ViT
  attention runs fused, linear weights are held as F16 on the device, the
  convs run as F16 direct convs on CUDA and Vulkan and through an F16 im2col
  on other GPUs, and the graph copies less between layouts. Each padded input
  size keeps its graph memory and host inputs between calls, up to 4 sizes,
  so a CUDA graph is captured once per size and replayed. The CPU output does
  not change. GPU output moves within the tests' 0.2 px gate
  ([#5774](https://github.com/tetherto/qvac/pull/5774)).
- `assessFit` counts the host memory a BridgeDepth input size keeps between
  calls, about 29 MB at 1280x720. The host row grows by the graph memory,
  about 15 MB, since the masks and indices were already counted for the run.
  The verdict counts the slot of one size; a caller that cycles through sizes
  holds one per size, up to 4
  ([#5774](https://github.com/tetherto/qvac/pull/5774)).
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

## [0.40.0] - 2026-11-16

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

## [0.39.0] - 2026-11-12

### Changed

- BridgeDepth downsamples a pair larger than 1280x720, or 720x1280 for a
  portrait pair, to fit inside that box, as the model authors recommend, and
  returns the disparity at the input size in input pixels. `assessFit` sizes such a workload as the
  downsampled run, and the host also counts the input copies, the decode, the
  resize of the disparity back and its copy to JS, at the input size
  ([#5735](https://github.com/tetherto/qvac/pull/5735)).
- BridgeDepth accepts sides up to 4096 pixels, up from 2048, with no pixel
  count limit, instead of at most about 2 MP. The graph only runs on the
  downsampled pair, so the limit that kept ggml from aborting is gone
  ([#5735](https://github.com/tetherto/qvac/pull/5735)).

### Pull Requests

- [#5735](https://github.com/tetherto/qvac/pull/5735) - BridgeDepth downsamples inputs above 1280x720.

## [0.38.0] - 2026-11-12

### Added

- `assessFit(request)` checks whether a MobileNet, MegaLoc or BridgeDepth GGUF
  fits in the memory free now, from the GGUF metadata alone. It returns
  `{ status, devices, stats }`: `fits`, `does-not-fit` or `unknown`, and the
  selected device, then the host CPU, each with the measured bytes the load
  and one inference take. `marginBytes` is the memory to leave free, 256 MiB
  by default. BridgeDepth is sized for `workload`, 1280x720 by
  default. On an iOS device, unified memory is capped at the app's memory
  limit. A request that fails the JS checks rejects with a `TypeError` or
  `RangeError`, an unreadable model or an otherwise invalid request with an
  `InvalidArgument` error
  ([#5705](https://github.com/tetherto/qvac/pull/5705)).

### Pull Requests

- [#5705](https://github.com/tetherto/qvac/pull/5705) - `assessFit` for MobileNet, MegaLoc and BridgeDepth.

## [0.37.0] - 2026-11-10

### Added

- `BridgeDepth`: stereo disparity from a rectified left/right pair, with the
  Depth Anything V2 ViT-S mono branch. `infer(left, right)` returns
  `{ width, height, disparity }` for inputs up to about 2 MP (1920 x 1080
  fits). Weights are converted locally with
  `scripts/convert-bridgedepth.py`; see `docs/bridgedepth.md`
  ([#5531](https://github.com/tetherto/qvac/pull/5531)).

### Pull Requests

- [#5531](https://github.com/tetherto/qvac/pull/5531) - BridgeDepth stereo disparity.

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
- Released from the 0.36 line (`classification-ggml-v0.36.0`), so it does not
  include BridgeDepth from 0.37.0. npm `latest` stays on 0.37.0; this version
  is published under the `release-0.36` dist-tag
  ([#5711](https://github.com/tetherto/qvac/pull/5711)).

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

### Pull Requests

- [#5574](https://github.com/tetherto/qvac/pull/5574) - ship the XDNA backend in `@qvac/fabric` 0.27.0.
- [#5658](https://github.com/tetherto/qvac/pull/5658) - bump `qvac-fabric` to `11739.1.1` in `@qvac/fabric` 0.28.0.
- [#5681](https://github.com/tetherto/qvac/pull/5681) - move the fabric consumers to `@qvac/fabric` `^0.28.0`.

## [0.35.0] - 2026-11-04

### Breaking

- The default MobileNetV3-Small weights are no longer published in this
  package. `ImageClassifier` requires `modelPath` or
  `QVAC_CLASSIFICATION_MODEL_PATH`. The GGUF under `weights/` stays in the
  repository for addon tests
  ([#5432](https://github.com/tetherto/qvac/pull/5432)).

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
- This package needed no code change for the new fabric.

### Pull Requests

- [#5432](https://github.com/tetherto/qvac/pull/5432) - stop publishing the default classifier weights.
- [#5331](https://github.com/tetherto/qvac/pull/5331) - sync all addons with fabric b11739.
- [#5563](https://github.com/tetherto/qvac/pull/5563) - move the fabric consumers to `@qvac/fabric` `^0.26.0`.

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

## [0.33.0] - 2026-10-21

### Added

- `MegaLoc` image embeddings for visual place recognition and image retrieval,
  with `load`, `embed`, `unload` and `destroy` lifecycle methods. `embed` accepts
  JPEG/PNG or packed RGB input and returns an L2-normalized `Float32Array(8448)`.
  Inference uses Fabric CPU/GPU backends, with CPU fallback for unsupported GPU
  operations. Loading runs on a native worker so the JS event loop stays responsive.
- Local MegaLoc GGUF support: F16 by default, or an F16 body with a Q6_K final
  projection. Includes a checkpoint-verified safetensors-to-GGUF converter,
  conversion/usage documentation and original PyTorch parity tests on CPU/GPU.

### Changed

- MobileNet and MegaLoc implementations have separate native directories and
  resources. The existing `ImageClassifier` API and bundled MobileNet default
  are retained.
- The package includes the MegaLoc entrypoint/declarations, converter,
  documentation, MIT notice and reference test fixtures. Converted MegaLoc
  GGUFs are excluded from the package; callers supply their own local files.

### Fixed

- Reject non-finite and out-of-range numeric arguments before native integer
  conversion, while preserving MobileNet's in-range fractional-number truncation.

### Pull Requests

- [#5248](https://github.com/tetherto/qvac/pull/5248) - MegaLoc integration and CI prerequisites,
  including [#5242](https://github.com/tetherto/qvac/pull/5242).

## [0.32.0] - 2026-10-20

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

## [0.31.1] - 2026-10-15

### Fixed

- On Windows, the addon now binds the delay-loaded `@qvac/fabric` runtime
  when it loads, so a first fabric call on a worker thread cannot fail with
  `0xC06D007E` ([#5121](https://github.com/tetherto/qvac/pull/5121)). Loading throws an error naming the fabric
  module if the bind fails.

## [0.31.0] - 2026-10-14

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
  ([#5067](https://github.com/tetherto/qvac/pull/5067)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.
- No API change for this package; it classifies on the CPU and none of the
  0.22.0 changes affect it.

## [0.30.0] - 2026-10-14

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

## [0.29.1] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.29.0] - 2026-10-06

### Changed

- `@qvac/fabric` dependency bumped `^0.19.0` -> `^0.20.0`, which carries
  `qvac-fabric` `10549.5.0` -> `11018.0.0`, the rebase onto upstream llama.cpp
  b11018. This package consumes the shared runtime via npm rather than building
  the vcpkg port, so the range bump is what picks up the new fabric. A caret on
  a `0.x` version locks the minor, so `^0.19.0` would not have resolved `0.20.0`
  on its own. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.20.0` together.

## [0.28.1] - 2026-09-30

### Changed

- `@qvac/fabric` dependency bumped `^0.18.0` -> `^0.19.0`, which carries
  `qvac-fabric` `10549.4.0` -> `10549.5.0` (CUDA and Metal fusion fixes, MoE
  expert caching defaulting to CUDA only, GLM-5 Next support). This package
  consumes the shared runtime via npm rather than building the vcpkg port, so
  the range bump is what picks up the new fabric. A caret on a `0.x` version
  locks the minor, so `^0.18.0` would not have resolved `0.19.0` on its own.
  Classification runs on the CPU and uses none of those paths, so the bump
  keeps it on the current shared runtime. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.19.0` together.

## [0.28.0] - 2026-09-28

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and the backends root now comes from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.27.0] - 2026-09-23

### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, distributed-load improvements, MTP and fit correctness fixes,
  Windows backend loading fixes, and CUDA FP4 optimizations. The classifier's
  CPU path does not directly exercise those features; the bump keeps it on the
  current shared runtime. No API change.

## [0.26.3] - 2026-09-18

### Changed

- `@qvac/fabric` dependency bumped `^0.16.0` -> `^0.16.1`. Another hard floor: Android consumers built against `0.16.0` fail to load. That release named the ELF version node `QVAC_FABRIC_ABI_1` on every ELF target, so an Android addon records a `DT_VERNEED` that bionic cannot satisfy — `dlopen` fails and `bare` reports `ADDON_NOT_FOUND: Cannot find addon '.'` from `binding.js` before any model work. `0.16.1` names the node only where fabric owns the C++ runtime (Linux embedding libc++); Android keeps the anonymous node it had through `0.15.0`. An Android binary linked against `0.16.0` keeps the versioned imports and still fails, so this package has to be rebuilt. A caret on a `0.x` version locks the minor, so `^0.16.0` could still resolve `0.16.0`. Released as a patch rather than a minor so consumers already tracking the `0.26.x` line pick this up without a range change of their own. Linux binaries built against `0.16.0` are unaffected. Desktop was unaffected. No API change. Rationale: fabric `0.16.1` ([#4566](https://github.com/tetherto/qvac/pull/4566)).

## [0.26.2] - 2026-09-17

### Changed

- `@qvac/fabric` dependency bumped `^0.15.0` -> `^0.16.0`. Another hard floor, for the reason the last one turned out not to be enough on its own: `0.15.0` exported the C++ runtime, but nothing bound this addon to it. `bare`'s executable links GNU `libstdc++.so.6`, which puts a second complete C++ runtime in the process' **global** lookup scope — searched ahead of a `dlopen`'d module's own `DT_NEEDED` chain — so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolved from libstdc++ while fabric's exports went unused. `0.16.0` names its version node `QVAC_FABRIC_ABI_1`, which makes this module record a `DT_VERNEED` that libstdc++ cannot satisfy, and that is what completes the pin. A caret on a `0.x` version locks the minor, so `^0.15.0` could not have resolved `0.16.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.26.x` line pick this up without a range change of their own.
- The build now proves the pin instead of assuming it: `qvac_addon_finalize` reads the linked module with `readelf` and fails if any C++ runtime symbol is imported without the `QVAC_FABRIC_ABI_1` requirement. That check exists because the built ELF is the only place the invariant is observable — paired with a fabric that does not stamp the node, this module links and loads exactly as before and merely stops matching typed catches.
- The module now exports the two `bare_*` entry points the runtime resolves by name and nothing else, down from about 1985 symbols: its own and nlohmann's typeinfo, and the whole of `inference-addon-cpp`, are no longer exported. `bare` loads modules `RTLD_LOCAL`, so nothing could reach those anyway; the addon and fabric are now a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.
- This package classifies with MobileNetV3-Small on CPU and defines no `std::exception` handler of its own, so no behavioural change is expected here — for it this release is the completed link model and the floor. Linux only; macOS, Windows, Android and iOS already share one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4519](https://github.com/tetherto/qvac/pull/4519)).

## [0.26.1] - 2026-09-16

### Changed

- `@qvac/fabric` dependency bumped `^0.14.0` -> `^0.15.0`. This is a hard floor rather than a courtesy bump: on Linux this addon's module and its C++ test binaries no longer embed a libc++ of their own — they link `-nostdlib++` and resolve the C++ runtime from `qvac__fabric@0.bare`, which first exports it in `0.15.0`. Paired with an older fabric the module still links, because ELF shared objects tolerate undefined symbols, and then fails to load on the first missing typeinfo. A caret on a `0.x` version locks the minor, so `^0.14.0` could not have resolved `0.15.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.26.x` line pick this up without a range change of their own.
- One C++ runtime per process means one copy of every `std::` typeinfo, and RTTI matches typeinfo by address rather than by name. Where this addon surfaces an exception raised inside the shared runtime, it now arrives with its own message, because `JSCATCH`'s `catch (const std::exception&)` arm matches the throw instead of falling through to the catch-all that reports `INTERNAL_ERROR` / `"Unknown error"`. This package classifies with MobileNetV3-Small on CPU and defines no `std::exception` handler of its own, so no behavioural change is expected here — for it the release is the link model and the floor. Linux only; macOS, Windows, Android and iOS already shared one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4477](https://github.com/tetherto/qvac/pull/4477)).

## [0.26.0] - 2026-09-15

### Changed

- `@qvac/fabric` dependency bumped `^0.13.0` -> `^0.14.0`, which carries `qvac-fabric` `10549.0.0#1` -> `10549.1.0` (an out-of-bounds tensor write in the MoE copy path, uninitialized ggml views after oversized MoE cache banks, the `mtmd` audio-encoder skip, native MTP compute-buffer sharing, and qwen4exp correctness backports). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.13.0` would not have resolved `0.14.0` on its own. No API change for this package.
- This package runs MobileNetV3-Small on CPU, so none of 10549.1.0's fixes reach a path it exercises — they are MoE, multimodal-projector and speculative-decoding changes. The bump keeps it on the current shared runtime rather than a superseded one.

## [0.25.0] - 2026-09-10

### Changed

- `@qvac/fabric` dependency bumped `^0.10.0` -> `^0.13.0`, which carries `qvac-fabric` `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.10.0` would not have resolved `0.13.0` on its own. No API change for this package.
- This package runs MobileNetV3-Small on CPU, so it gains nothing directly from 10549's GPU-side and vector-index work; the bump keeps it on the current shared runtime rather than a superseded one.
- Also ships the pnpm+nx monorepo foundation (#3543), which landed after `0.24.0` with no version bump of its own.

## [0.24.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.23.x` adopt the new build floor deliberately rather than automatically.

## [0.23.0] - 2026-09-01

### Changed

- `@qvac/fabric` dependency bumped `^0.8.0` -> `^0.10.0`, which carries `qvac-fabric`
  `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal
  optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next
  perf follow-ups and the Vulkan top-k radix-select shader). This package consumes the
  shared runtime via npm rather than building the vcpkg port, so the range bump is what
  picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.8.0` would
  not have resolved `0.10.0` on its own. No API change for this package.

  This bump crosses **two** fabric minors, so it also picks up `@qvac/fabric` 0.9.0's
  ROCm/HIP compute backend — shipped as a `GGML_BACKEND_DL` module in the linux-x64
  prebuild, loaded only on AMD hosts and otherwise skipped in favour of Vulkan/CPU.

  This addon runs MobileNetV3-Small on CPU and exposes no GPU or vector-index surface,
  so none of the above changes its own inference API. The bump keeps classification on
  the current shared runtime rather than leaving it two minors behind on a superseded
  fabric.

- `check:generated` now compares against `git status --porcelain` instead of
  `git diff --exit-code`, so an untracked generated wrapper is caught rather than
  silently passing. Build-script only; no runtime effect.

## [0.22.0] - 2026-08-24

### Changed

- `@qvac/fabric` dependency bumped `^0.7.0` -> `^0.8.0`, which carries `qvac-fabric`
  `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime and
  vector-index support). This package consumes the shared runtime via npm rather
  than building the vcpkg port, so the range bump is what picks up the new fabric.
  A caret on a `0.x` version locks the minor, so `^0.7.0` would not have resolved
  `0.8.0` on its own. No API change for this package.

  This addon runs MobileNetV3-Small on CPU and does not expose vector indexing,
  so the new vector-index support does not change its own inference API. The bump
  keeps classification on the current shared runtime build rather than leaving it
  on a superseded fabric.

## [0.21.0] - 2026-08-21

### Changed

- `@qvac/fabric` dependency bumped `^0.6.0` -> `^0.7.0`, which carries `qvac-fabric`
  `10069.1.1` -> `10069.2.0` (TurboVec CPU support from the fabric runtime).
  This package consumes the shared runtime via npm rather than building the vcpkg
  port, so the range bump is what picks up the new fabric. A caret on a `0.x`
  version locks the minor, so `^0.6.0` would not have resolved `0.7.0` on its
  own. No API change for this package.

  This addon runs MobileNetV3-Small on CPU and does not expose vector indexing,
  so the TurboVec addition does not change its own inference API. The bump keeps
  classification on the current shared runtime build rather than leaving it on a
  superseded fabric.

## [0.20.0] - 2026-08-19

### Changed

- `@qvac/fabric` dependency bumped `^0.5.0` -> `^0.6.0`, which carries `qvac-fabric`
  `10069.1.0` -> `10069.1.1` (fixes MoE models emitting garbage on Adreno 830 OpenCL,
  and re-enables the GPU MoE kernels that were falling back to CPU). This package
  consumes the shared runtime via npm rather than building the vcpkg port, so the range
  bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so
  `^0.5.0` would not have resolved `0.6.0` on its own. No API change for this package.

  This addon runs MobileNetV3-Small on CPU, so the Adreno fix does not change its own
  inference path — the bump keeps it on the current shared runtime build rather than
  leaving it on a superseded fabric.

## [0.19.1] - 2026-08-18

### Fixed

- The addon now actually builds against the `qvac-lib-inference-addon-cpp` `1.3.3`
  its manifest already asked for, rather than `1.2.4`. `vcpkg.json` carried both a
  `"version>=": "1.3.3"` constraint and an `overrides` entry pinning the same port
  to `1.2.4`, and a vcpkg override wins over a constraint — so this was the only one
  of the shared runtime's twelve consumers not resolving 1.3.3, and 0.17.0's note
  about aligning that floor did not describe what was built here. The pin was added
  in 0.16.0 for a narrower reason: the registry-baseline bump that made
  `abseil 20260526.0` available to the new fuzz feature would have carried the header
  library from 1.2.4 to 1.3.2 as a side effect, and 1.3.2 was unvalidated for this
  package at the time. That reason is spent — 1.3.3 is both what the constraint
  requires and the registry baseline's default version for the port, so dropping the
  override resolves exactly that version rather than leaving resolution to drift.

  No public API change. `runJob()` keeps returning a Boolean admission result on the
  untagged single-job path this addon uses, and `ClassificationModel` implements
  plain `IModel`, so none of 1.3.0's job-scheduling interfaces apply to it. What the
  addon does pick up is teardown and cancellation hardening in the shared runtime:
  `AddonCpp` destroys its scheduler before stopping the output callback, so teardown
  terminal events are still delivered; `destroyInstance` destroys the instance
  outside the instance-registry mutex, so an output callback that re-enters a binding
  during teardown cannot deadlock (both 1.3.0); `JsAsyncTask` defers environment
  teardown until queued completions finish (1.3.2), releases its work captures on the
  JavaScript loop before settling its promise, and no longer retains the model at all
  for a `cancel()` with no live jobs (both 1.3.3) — the path `unload()` takes here.

- Declared the runtime modules used by the published integration and mobile test files.

## [0.19.0] - 2026-08-18

### Changed

- `@qvac/fabric` dependency bumped `^0.4.0` -> `^0.5.0`, which carries `qvac-fabric`
  `10069.0.0` -> `10069.1.0` (VisionPsy Nano support and its Flash preprocessing rule).
  This package consumes the shared runtime via npm rather than building the vcpkg port,
  so the range bump is what picks up the new fabric. A caret on a `0.x` version locks
  the minor, so `^0.4.0` would not have resolved `0.5.0` on its own. No API change for
  this package.

## [0.18.0] - 2026-08-10

### Changed

- `@qvac/fabric` dependency bumped `^0.3.1` -> `^0.4.0`, which carries `qvac-fabric`
  `9840.1.1` -> `10069.0.0` (b10069 rebase). This package consumes the shared runtime
  via npm rather than building the vcpkg port, so the range bump is what picks up the
  new fabric. A caret on a `0.x` version locks the minor, so `^0.3.1` would not have
  resolved `0.4.0` on its own. No API change for this package.

## [0.17.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.16.0] - 2026-08-05

This release adds Google FuzzTest coverage for the image preprocessor and wires
bounded fuzz runs into the Linux C++ CI workflow. No public addon API changes.

## Features

### FuzzTest coverage for `preprocessToTensor`

The addon now ships Phase 0 fuzzing for `ImagePreprocessor::preprocessToTensor`,
exercising both the encoded-image decode path (JPEG/PNG magic detection and
`stb_image` decode) and the raw-RGB resize/normalize path. Fuzz targets compile
the preprocessor sources directly without linking `@qvac/fabric`, so they run
under full ASan + LeakSanitizer.

New npm scripts support local fuzz workflows: `fuzz` (bounded run),
`fuzz:continuous` (coverage-guided, time-boxed via `--fuzz_for`), and
`test:cpp:fuzz` (combined unit-test + fuzz configure/build/run). Production
builds pass `-D BUILD_FUZZING=OFF` explicitly so a prior fuzz configure cannot
skip the shipped `.bare` module.

Fuzz dependencies (Abseil, FuzzTest, RE2, ANTLR4, GoogleTest) resolve from
vcpkg via a new manifest `fuzz` feature. Linux CI runs a bounded fuzz stage
after C++ unit tests in `cpp-tests-classification.yml`.

## Pull Requests

- [#3527](https://github.com/tetherto/qvac/pull/3527) - QVAC-22734 infra: add FuzzTest fuzzing (Phase 0)

## [0.15.1] - 2026-07-30

### Changed

- `@qvac/fabric` dependency bumped `^0.3.0` -> `^0.3.1`, picking up
  `qvac-fabric` 9840.1.1 compatibility. No API change for this package.

## [0.15.0] - 2026-07-28

### Changed

- `@qvac/fabric` dependency bumped `^0.2.0` → `^0.3.0`, which carries `qvac-fabric`
  `9840.0.0` → `9840.0.1` (training weight-repack disable, Metal `acc`/`set`
  threadgroup dispatch fix, and MoE/hybrid training loss scaling). This package
  consumes the shared runtime via npm rather than building the vcpkg port, so the
  range bump is what picks up the new fabric. No API change for this package.

## [0.14.0] - 2026-07-23

This release migrates the addon off its bundled, statically-linked `qvac-fabric` vcpkg build and onto the shared `@qvac/fabric` npm runtime. ggml is now loaded once per process from the single `@qvac/fabric` install instead of being duplicated inside every fabric consumer.

### Changed

- The ggml runtime and its compute backends are now provided by the `@qvac/fabric` npm dependency (`^0.2.0`) rather than the static `qvac-fabric` vcpkg port. The addon no longer bundles ggml; on desktop it resolves the single `@qvac/fabric` install and loads the backend modules from `node_modules/@qvac/fabric/prebuilds/<host>/qvac__fabric/`, falling back to this addon's own `prebuilds/` on mobile (where the package tree isn't resolvable from the packed worklet bundle). Run `npm install` so `@qvac/fabric` is present before `bare-make generate`/`build`, and ensure the dependency isn't pruned at runtime.
- The ggml CPU backend is now acquired via the registry API (`ggml_backend_dev_by_type` + `ggml_backend_dev_init`) on every platform, replacing the direct `ggml_backend_cpu_init` call. `@qvac/fabric` does not export `ggml_backend_cpu_init` from its Windows DLL import library, so the previous approach failed to link `win32-x64` prebuilds; `GGML_BACKEND_DL` dlopen is retained only for loading the Linux/Android backend modules.

### Pull Requests

- [#3301](https://github.com/tetherto/qvac/pull/3301) - QVAC-22035 feat: migrate classification-ggml to shared @qvac/fabric runtime

## [0.13.1] - 2026-07-21

### Fixed

- The C++ → JS logger callback invoked the sink method detached from its instance (`const write = sink[level]; write(message)`). Logger implementations that rely on `this` internally (such as `@qvac/logging`'s `QvacLogger`) threw on every call, and the surrounding `try {} catch {}` silently dropped each native log line. The callback now invokes `sink[level](message)` as a method (same bug class fixed in ocr-ggml and translation-nmtcpp under QVAC-22177).

## [0.13.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - QVAC-22385 rebase qvac-fabric to b9840 (9840.0.0)

## [0.12.0] - 2026-07-16

### Changed

- Migrated the JavaScript wrapper to TypeScript-authored sources while continuing to publish generated JavaScript entrypoints and declarations. This keeps the runtime package shape stable for SDK and Bare consumers while making wrapper implementation and typings share one source of truth.
- Added TypeScript linting, type checking, and generated-output freshness checks for the wrapper. Publish workflows now rebuild the generated JavaScript and declarations before package publication.
- Tightened the package export boundary so the internal `addon.js` bridge and native `binding.js` loader remain packaged for relative imports but are no longer exported package subpaths. Consumers should continue to use the package root API.
- Added a small Bare example that classifies the existing `meal_1.jpg` test image.

### Pull Requests

- [#3192](https://github.com/tetherto/qvac/pull/3192) - chore[notask]: migrate classification wrapper to TypeScript

## [0.11.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.10.2] - 2026-07-08

### Changed

- `qvac-fabric` dependency bumped `9341.1.5` → `9341.1.6` (clip flash-attention AUTO fallback on non-coopmat GPUs + bounded ggml-opencl driver submissions — fixes Android vision-encoder crashes on very large encodes; no API change for this package).

## [0.10.1] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.10.0] - 2026-07-07

### Changed

- `qvac-fabric` dependency bumped `9341.1.4` → `9341.1.5` (Mali/Vulkan GPU projector optimizations — vendor-aware flash-attention gate, Valhall warptile tuning, layernorm fusion — plus OpenCL bidirectional-encoder attention and Adreno vision-encoder fixes; no API change for this package).

## [0.9.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.3` → `9341.1.4` (Qwen3-VL grid selection rewrite + CPU CLIP vision-encoder weight repacking for i8mm/AVX2 GEMM; no API change for this package).

## [0.8.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.0` → `9341.1.3` (Gemma-4 E2B vision-encoder Arm Mali/Vulkan attention speedup + encoder token-count fix; no API change for this package).

### Pull Requests

- [#3067](https://github.com/tetherto/qvac/pull/3067) - QVAC-21361 feat[api]: bump qvac-fabric to 9341.1.3 across consumers

## [0.7.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [0.7.0] - 2026-06-24

### Changed

- `qvac-fabric` dependency bumped `9341.0.0` → `9341.1.0` (Qwen3.5-VL multi-tile batching; no API change for this package).

## Pull Requests

- [#2838](https://github.com/tetherto/qvac/pull/2838) - QVAC-19119 feat[api]: bump qvac-fabric to 9341.1.0 (classification-ggml)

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

## [0.3.1] - 2026-06-06

### Changed

- Pinned to the Fabric revision used by the M-RoPE/iM-RoPE sliding-context work.

## Pull Requests

- [#2438](https://github.com/tetherto/qvac/pull/2438) - feat[notask]: add M-RoPE sliding context support

## [0.3.0] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.2.1] - 2026-05-26

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.2`.

## [0.2.0] - 2026-05-23

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.1` for mobile and desktop C++ builds.
- Switched environment access in the JS wrapper to `bare-env`, keeping default model path and native logger toggles compatible with Bare runtimes.

## [0.1.0]

### Added

- Initial release of the GGML image classification addon.
- `ImageClassifier` public API (`load`, `classify`, `unload`) orchestrated
  via `@qvac/infer-base`'s `createJobHandler` + `exclusiveRunQueue`,
  mirroring the lifecycle pattern used by `@qvac/llm-llamacpp`.
- C++ `ClassificationModel` implementing the MobileNetV3-Small architecture
  directly against `libggml` (34 conv + 2 linear layers, with depthwise
  separable convolutions, HardSwish activations, and squeeze-and-excite
  blocks). BatchNorm is folded into the preceding convolution at load time
  via `foldBn()` (`eps = 0.001`); the runtime graph evaluates only the
  resulting scale/shift, with no per-inference BN op.
- FP16 GGUF weights (2.94 MB) bundled in `weights/` and loaded with
  `gguf_init_from_file()` + `ggml_backend_tensor_set()`.
- Image preprocessing pipeline: JPEG / PNG decode via `stb_image`, bilinear
  resize to 224x224, ImageNet-normalization, WHCN tensor layout.
- Integration tests (brittle + bare) covering happy path, raw-RGB input,
  edge cases, and lifecycle errors.
- C++ unit tests (GoogleTest) covering graph construction, BN epsilon,
  softmax normalization, and FP16 weight loading.
- ONNX-to-GGUF conversion guide in `docs/onnx-to-gguf-conversion.md`.
- `nativeLogger` constructor option (default `false`) that gates the shared
  native C++→JS logger bridge; off by default because the underlying
  `qvac-lib-inference-addon-cpp` `JsLogger` singleton's static `uv_async_t`
  lifecycle is not safe across rapid create/destroy cycles. JS-level
  logging always routes through the caller's `logger`.

### Removed

- `threads` constructor option. libggml's CPU thread pool now sizes itself
  to `std::thread::hardware_concurrency` on every platform. The knob was
  unimplementable on Android (the `ggml_backend_cpu_set_n_threads` symbol
  lives inside the per-microarch CPU variant `.so` loaded via `dlopen`,
  not in the addon's statically-linked `.bare`), and exposing it only on
  desktop / iOS would have produced silently inconsistent behaviour across
  platforms. Removed for API consistency.

> **Note.** SDK plugin / schema integration (canonical model type
> `ggml-classification` with `classification` alias) is **out of scope** for
> 0.1.0 and will land in a follow-up PR; see the PR description for the
> rationale.
