# @qvac/ocr-ggml — Changelog

All notable changes to this package will be documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- EasyOCR now runs on Metal by default on Apple-silicon macOS when
  `backendDevice` is not set. On an 8 GB Apple M2, the package's test images
  ran 2.7x-3.2x faster than on the CPU (median of 3 runs), and 14 other
  document images 3.2x-3.9x faster. The text matched the CPU on all of them
  except `ct_scan_report.png`, where 2 of 82 low-confidence blocks differ by
  one character. DocTR, iOS, Intel Macs and every other platform keep the CPU
  default, a set `backendDevice` always wins, and `assessFit` follows the same
  default. Set `backendDevice: 'cpu'` to keep the previous behaviour,
  including `nThreads`-limited CPU inference.

### Fixed

- EasyOCR detection on Metal no longer fails or returns empty text when a
  large input does not fit the GPU. On an 8 GB Apple M2 at the default
  `canvasSize` 2560, the 1414x2000 `lab_results.png` threw
  `ggml_gallocr_alloc_graph failed`, and a 3840x2160 page allocated past the
  Metal working set, read back no text and left the instance failing every
  later run. Two instances sharing the GPU in one process hit the same failure
  on ordinary pages. Detection now retries such an input once with direct
  convolutions on the same device, when the device supports them, and returns
  the same text as the CPU. Other GPU backends that build im2col convolutions
  take the same retry when graph allocation fails. Inputs that fit keep the
  existing path and give the same output as before.

## [0.43.0] - 2026-12-29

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

## [0.42.0] - 2026-12-22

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

## [0.41.0] - 2026-12-17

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

## [0.40.0] - 2026-12-11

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
- `backendsDir` is deprecated and ignored; `@qvac/fabric` discovers the
  backend modules ([#6142](https://github.com/tetherto/qvac/pull/6142)).
- This package needed no code change for the new fabric.

## [0.39.0] - 2026-12-08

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

## [0.38.0] - 2026-12-04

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

## [0.37.0] - 2026-12-02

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

## [0.36.1] - 2026-11-27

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

## [0.36.0] - 2026-11-23

### Security

- Native OpenCV moves from `opencv4` 4.11.0 to 4.14.0. The PNG decoder in
  4.11.0 does not bounds-check animated PNG (APNG) frames, so a crafted image
  passed to OCR can overflow the heap. The fixes ship from OpenCV 4.12.0
  ([opencv#26739](https://github.com/opencv/opencv/pull/26739),
  [opencv#26782](https://github.com/opencv/opencv/pull/26782),
  [opencv#26854](https://github.com/opencv/opencv/pull/26854),
  [opencv#27138](https://github.com/opencv/opencv/pull/27138)), and
  `vcpkg.json` now requires `opencv4` `>= 4.12.0`. Existing binaries require a
  rebuild.
- The `microsoft/vcpkg` registry block that owns OpenCV moves from
  `16c71a39` (June 2025) to the `2026.10.16` release, which also updates the
  image codecs OpenCV links: libpng 1.6.47 -> 1.6.59, libjpeg-turbo 3.1.0 ->
  3.2.0, libwebp 1.5.0 -> 1.6.0, tiff 4.7.0 -> 4.7.2, liblzma 5.8.1 -> 5.8.4
  and zlib 1.3.1 -> 1.3.2. libjpeg-turbo 3.2 depends on `libspng` and OpenCV
  4.14 on `cpu-features` (Android), so both now resolve from that block. Brotli
  keeps its own baseline.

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

- The image-decode FuzzTest seeds a two-frame animated PNG, so bounded fuzzing
  reaches the APNG frame-control path.

## [0.35.0] - 2026-11-19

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

### Fixed

- Build against `qvac-lib-inference-addon-cpp` 1.7.0, where a runtime stat
  value can also hold a string. The runtime stats use `RuntimeStatValue`, and
  the dependency floor is now `1.7.0`
  ([#5731](https://github.com/tetherto/qvac/pull/5731)).

## [0.34.0] - 2026-11-16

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

## [0.33.1] - 2026-11-11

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

## [0.33.0] - 2026-11-09

### Fixed

- Reject encoded images whose byte length would truncate when cast to `int`,
  and raw bitmaps whose width × height × bpp overflows `size_t`, instead of
  wrapping into an undersized `cv::Mat`. Empty encoded buffers are rejected
  before OpenCV `imdecode` ([#4597](https://github.com/tetherto/qvac/pull/4597)).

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

## [0.32.0] - 2026-11-04

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the selected device, then
  the host CPU. `fits` needs every row to fit. An unreadable model or an
  invalid request rejects
  ([#5475](https://github.com/tetherto/qvac/pull/5475)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5475](https://github.com/tetherto/qvac/pull/5475)).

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

## [0.31.1] - 2026-10-29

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

## [0.31.0] - 2026-10-27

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

## [0.30.1] - 2026-10-26

### Security

- Resolve native Brotli from a dedicated vcpkg registry baseline with version
  1.2.1 to address CVE-2026-111497 if a dependency enables Brotli. Other native
  dependency baselines are unchanged. Existing binaries require a rebuild.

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

## [0.30.0] - 2026-10-20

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

## [0.29.1] - 2026-10-15

### Fixed

- On Windows, `assessFit` no longer fails with `0xC06D007E` when it is the
  first fabric call in the process ([#5121](https://github.com/tetherto/qvac/pull/5121)). The addon now binds the
  delay-loaded `@qvac/fabric` runtime when it loads, and loading throws an
  error naming the fabric module if that fails.

## [0.29.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = assessFit(request)` to `const fit = await assessFit(request)`.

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
  ([#5072](https://github.com/tetherto/qvac/pull/5072)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

## [0.28.0] - 2026-10-14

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

## [0.27.3] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.27.2] - 2026-10-09

### Added

- Add `assessFit` to estimate whether EasyOCR or DocTR detector and recognizer
  weights fit on the selected backend at model load time. The estimate excludes
  image-dependent inference memory; unsupported split-device configurations
  return an unavailable verdict.

## [0.27.1] - 2026-10-08

### Fixed

- Rebuild Android prebuilds with NDK 29 to restore compatibility with the app's
  C++ runtime and fix addon loading failures caused by the missing
  `std::__ndk1::__hash_memory` symbol in the NDK 30 builds published in `0.27.0`.

## [0.27.0] - 2026-10-06

### Changed

- `@qvac/fabric` dependency bumped `^0.19.0` -> `^0.20.0`, which carries
  `qvac-fabric` `10549.5.0` -> `11018.0.0`, the rebase onto upstream llama.cpp
  b11018. This package consumes the shared runtime via npm rather than building
  the vcpkg port, so the range bump is what picks up the new fabric. A caret on
  a `0.x` version locks the minor, so `^0.19.0` would not have resolved `0.20.0`
  on its own. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.20.0` together.

## [0.26.1] - 2026-09-30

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

## [0.26.0] - 2026-09-28

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and the backends root now comes from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.25.1] - 2026-09-25

### Fixed

- Reject malformed EasyOCR model tensor shapes, vocabulary indexes, and bias tensors, including prediction biases with extra dimensions, before unsafe reads or writes.

## [0.25.0] - 2026-09-23

### Added

- Add `main-gpu` (alias `main_gpu`) to select a GPU by raw registry index or
  `dedicated` / `integrated` class when a GPU backend is requested. Unavailable
  classes and refused devices fall back to CPU; out-of-range indices warn and
  use automatic selection. Cannot be combined with `gpuDevice`.

### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, distributed-load improvements, MTP and fit correctness fixes,
  Windows backend loading fixes, and CUDA FP4 optimizations.

### Fixed

- Mobile integration imports now resolve through package-scoped entry points,
  so the generated mobile bundle no longer depends on repository-relative
  paths.

## [0.24.3] - 2026-09-18

### Changed

- `@qvac/fabric` dependency bumped `^0.16.0` -> `^0.16.1`. Another hard floor: Android consumers built against `0.16.0` fail to load. That release named the ELF version node `QVAC_FABRIC_ABI_1` on every ELF target, so an Android addon records a `DT_VERNEED` that bionic cannot satisfy — `dlopen` fails and `bare` reports `ADDON_NOT_FOUND: Cannot find addon '.'` from `binding.js` before any model work. `0.16.1` names the node only where fabric owns the C++ runtime (Linux embedding libc++); Android keeps the anonymous node it had through `0.15.0`. An Android binary linked against `0.16.0` keeps the versioned imports and still fails, so this package has to be rebuilt. A caret on a `0.x` version locks the minor, so `^0.16.0` could still resolve `0.16.0`. Released as a patch rather than a minor so consumers already tracking the `0.24.x` line pick this up without a range change of their own. Linux binaries built against `0.16.0` are unaffected. Desktop was unaffected. No API change. Rationale: fabric `0.16.1` ([#4566](https://github.com/tetherto/qvac/pull/4566)).

## [0.24.2] - 2026-09-17

### Changed

- `@qvac/fabric` dependency bumped `^0.15.0` -> `^0.16.0`. Another hard floor, for the reason the last one turned out not to be enough on its own: `0.15.0` exported the C++ runtime, but nothing bound this addon to it. `bare`'s executable links GNU `libstdc++.so.6`, which puts a second complete C++ runtime in the process' **global** lookup scope — searched ahead of a `dlopen`'d module's own `DT_NEEDED` chain — so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolved from libstdc++ while fabric's exports went unused. `0.16.0` names its version node `QVAC_FABRIC_ABI_1`, which makes this module record a `DT_VERNEED` that libstdc++ cannot satisfy, and that is what completes the pin. A caret on a `0.x` version locks the minor, so `^0.15.0` could not have resolved `0.16.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.24.x` line pick this up without a range change of their own.
- The build now proves the pin instead of assuming it: `qvac_addon_finalize` reads the linked module with `readelf` and fails if any C++ runtime symbol is imported without the `QVAC_FABRIC_ABI_1` requirement. That check exists because the built ELF is the only place the invariant is observable — paired with a fabric that does not stamp the node, this module links and loads exactly as before and merely stops matching typed catches.
- The module now exports the two `bare_*` entry points the runtime resolves by name and nothing else, down from about 1985 symbols: its own and nlohmann's typeinfo, and the whole of `inference-addon-cpp`, are no longer exported. `bare` loads modules `RTLD_LOCAL`, so nothing could reach those anyway; the addon and fabric are now a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.
- The EasyOCR and DocTR pipelines define no `std::exception` handler of their own, so no behavioural change is expected here — for this package the release is the completed link model and the floor. Linux only; macOS, Windows, Android and iOS already share one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4519](https://github.com/tetherto/qvac/pull/4519)).

## [0.24.1] - 2026-09-16

### Changed

- `@qvac/fabric` dependency bumped `^0.14.0` -> `^0.15.0`. This is a hard floor rather than a courtesy bump: on Linux this addon's module and its C++ test binaries no longer embed a libc++ of their own — they link `-nostdlib++` and resolve the C++ runtime from `qvac__fabric@0.bare`, which first exports it in `0.15.0`. Paired with an older fabric the module still links, because ELF shared objects tolerate undefined symbols, and then fails to load on the first missing typeinfo. A caret on a `0.x` version locks the minor, so `^0.14.0` could not have resolved `0.15.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.24.x` line pick this up without a range change of their own.
- One C++ runtime per process means one copy of every `std::` typeinfo, and RTTI matches typeinfo by address rather than by name. Where this addon surfaces an exception raised inside the shared runtime, it now arrives with its own message, because `JSCATCH`'s `catch (const std::exception&)` arm matches the throw instead of falling through to the catch-all that reports `INTERNAL_ERROR` / `"Unknown error"`. The EasyOCR and DocTR pipelines define no `std::exception` handler of their own, so no behavioural change is expected here — for this package the release is the link model and the floor. Linux only; macOS, Windows, Android and iOS already shared one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4477](https://github.com/tetherto/qvac/pull/4477)).

## [0.24.0] - 2026-09-15

### Changed

- `@qvac/fabric` dependency bumped `^0.13.0` -> `^0.14.0`, which carries `qvac-fabric` `10549.0.0#1` -> `10549.1.0` (an out-of-bounds tensor write in the MoE copy path, uninitialized ggml views after oversized MoE cache banks, the `mtmd` audio-encoder skip, native MTP compute-buffer sharing, and qwen4exp correctness backports). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.13.0` would not have resolved `0.14.0` on its own. No API change for this package.
- OCR inference touches none of 10549.1.0's MoE, multimodal-projector or speculative-decoding paths, so the bump keeps this package on the current shared runtime rather than a superseded one.
- Also ships two changes that landed after `0.23.0` with no version bump of their own, neither of which alters shipped code: the iOS test-harness work in [#4399](https://github.com/tetherto/qvac/pull/4399) (hardlinked pre-staged models, iOS crash-report capture — `test/` only) and the agent-configuration unification in [#4353](https://github.com/tetherto/qvac/pull/4353) (`.agent/` only).

## [0.23.0] - 2026-09-10

### Changed

- `@qvac/fabric` dependency bumped `^0.10.0` -> `^0.13.0`, which carries `qvac-fabric` `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.10.0` would not have resolved `0.13.0` on its own. No API change for this package.
- Also ships work that landed after `0.22.0` with no version bump of its own: removal of the co-load smoke workflows, actions and code (#4345), and the pnpm+nx monorepo foundation (#3543).

## [0.22.0] - 2026-09-07

### Fixed

- Route OCR JS array construction through `js::Array::set` so the addon compiles against libjs 1.32's `js_set_array_elements` const placement. Requires `qvac-lib-inference-addon-cpp` 1.4.0 and libjs 1.32 headers (`bare-headers` >= 1.32).

## [0.21.0] - 2026-08-29

### Changed

- `qvac-fabric` dependency bumped `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next perf follow-ups and the Vulkan top-k radix-select shader; no API change for this package).

## [0.20.0] - 2026-08-24

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime; no API change for this package).

### Fixed

- Declared the runtime modules used by the published integration and mobile test files.

## [0.19.0] - 2026-08-20

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).

## [0.18.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (Adreno OpenCL MoE
  repack fix; no API change for this package).

## [0.17.0] - 2026-08-17

### Changed

- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule; no API change for this package).

## [0.16.0] - 2026-08-11

### Added

- `langList` is now optional for the language-agnostic DocTR pipeline
  (`pipelineType: 'doctr'`). An explicitly provided list is still validated
  and forwarded unchanged.
- New runnable examples: `examples/doctr.js` and `examples/backend-device.js`.

### Changed

- Language validation is deferred to the native pipeline, which checks the
  requested languages against its registry and the loaded recognizer's
  character set — Latin-only lists such as `['fr']` with `latin_g2.gguf` now
  load. Native language-validation failures still reject `load()` with
  `ERR_CODES.UNSUPPORTED_LANGUAGE`, now carrying the native error message.
- Other model-creation failures (e.g. a bad model file) reject `load()` with
  `ERR_CODES.FAILED_TO_LOAD_WEIGHTS`, preserving the native error message.
- Documentation refresh: `canvasSize`, `OCR_DOCTR_FUSED_CONV`, `backendIsGpu`
  (all GPU backends incl. OpenCL), vendored model converter, registry-hosted
  models via `@qvac/inference`, supported platforms, error codes, corrected
  repository layout, and DocTR in the package description/keywords.

### Fixed

- `load()` no longer leaks the native instance and the C++ → JS logger bridge
  when activation fails.
- Removed unconditional native-loading console diagnostics from `binding.js`.
- `bare-fs` and `bare-path` are now runtime dependencies (required at import
  time by the published entrypoints).
- Examples and the README read `RuntimeStats` from `response.stats` instead of
  the `response.await()` result.

### Pull Requests

- [#3740](https://github.com/tetherto/qvac/pull/3740) - fix[api]: address
  ocr-ggml package-review findings

## [0.15.0] - 2026-08-10

### Changed

- `qvac-fabric` dependency bumped `9840.1.1` -> `10069.0.0` (b10069 rebase; no
  API change for this package).

### Pull Requests

- [#3621](https://github.com/tetherto/qvac/pull/3621) - Sync all addons with
  fabric v10069.0.0

## [0.14.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.13.1] - 2026-07-30

### Changed

- Migrated the runtime wrapper and type declarations to TypeScript. Sources now live under `src/` and the published root JavaScript entrypoints (`index.js`, `ocr-ggml.js`, `addonLogging.js`, `lib/error.js`) and `.d.ts` declarations are generated from them and committed. Public API, CommonJS export shape, and OCR output are unchanged.
- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.

## [0.13.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1` (training weight-repack
  disable, Metal `acc`/`set` threadgroup dispatch fix, and MoE/hybrid training
  loss scaling; no API change for this package).

## [0.12.2] - 2026-07-21

### Fixed

- The C++ → JS logger callback in `ocr-ggml.js` invoked the logger method detached from its instance (`const write = transitionCb[level]; write(message)`), introduced by the TypeScript-wrapper migration. `QvacLogger` methods use `this` internally, so the first native-side log line crashed with `Cannot read properties of undefined (reading '_log')`. The callback now invokes `transitionCb[level](message)` as a method, restoring the pre-migration behavior (same bug class as the translation-nmtcpp Bergamot e2e failure).

## [0.12.1] - 2026-07-20

### Fixed

- `addonLogging.d.ts` now exports the `AddonLogging` interface. The TypeScript-wrapper migration left it unexported behind an `export =` value, so consumers that embed the logging surface in an exported declaration (such as an SDK plugin returning it from `definePlugin`) failed declaration emit with TS4023. The wrapper now exports the value with `export default` and an explicit `module.exports = addonLogging`, matching the other migrated addon wrappers and keeping the bare CommonJS runtime shape unchanged.

## [0.12.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - QVAC-22385 rebase qvac-fabric to b9840 (9840.0.0)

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

- [#2841](https://github.com/tetherto/qvac/pull/2841) - QVAC-19119 feat[api]: bump qvac-fabric to 9341.1.0 (ocr-ggml)

## [0.6.0] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.5.0] - 2026-06-22

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `9341.0.0`, which enables `GGML_BACKEND_DL` dynamic backend loading on desktop Linux: the Vulkan GPU backend and runtime-dispatched CPU micro-architecture variants now load as standalone modules from `prebuilds`. No public API change. (PR [#2733](https://github.com/tetherto/qvac/pull/2733))

## [0.4.0] - 2026-06-19

### Added
- **DocTR now runs efficiently on Arm Mali / Immortalis GPUs via an automatic
  CPU/Vulkan hybrid.** On Mali the DBNet detector's many `conv2d` dispatches are
  pathologically slow under Vulkan, so a plain `backendDevice: 'vulkan'` request
  on a Mali/Immortalis GPU now auto-routes **detection to the CPU** while keeping
  **recognition on Vulkan** — no API change, detected from the GPU description at
  load time. On a Pixel 9 Pro (Mali-G715) the `clinical_chemistry` page drops
  from **11.86 s to 3.26 s cold / 2.72 s warm** GPU end-to-end (CI device-farm,
  identical output — 12/12 clinical keywords, 203 boxes). Other GPUs (Adreno,
  Xclipse, Apple/Metal) keep full-GPU detection and are unaffected.
- **Recognition CPU+GPU work-stealing for DocTR** (auto-enabled on Mali): a CPU
  feature-extractor instance claims crop chunks concurrently with the Vulkan
  recognizer, with a double-buffered preprocess so chunk N+1 overlaps the
  compute of chunk N. Paired with an LSTM GPU/CPU split, warm recognition lands
  at ~0.88 s.
- **Warm DocTR clinical profile test** (`doctr-warm.test.js`) — loads the
  pipeline once and loops so steady-state inference is measured, guards 12/12
  clinical keywords on every warm run, and records the fastest warm run to the
  performance report. Asserts correctness only (no timing threshold).

### Changed
- **DocTR uses the fused `GGML_OP_CONV_2D` (direct conv) on Vulkan** for the
  detection and recognition graphs, avoiding the per-conv `im2col` dispatch that
  is slow on Mali; `im2col` + `mul_mat` is kept elsewhere (faster on the tuned
  Metal GEMM). The choice is resolved automatically from the compute backend,
  with `OCR_DOCTR_FUSED_CONV` as an A/B override.
- **Backend-aware DocTR recognizer batch size** (32 on Vulkan) to cut per-crop
  dispatch overhead.
- No `qvac-fabric` change required — this builds against the registry version
  (`8828.1.2`) already in use. The further Arm-CPU detection kernels (KleidiAI
  i8mm) that would cut CPU detection below ~1 s land in a follow-up once they are
  cut to the registry.

## [0.3.0] - 2026-06-18

### Added
- **DocTR now runs end-to-end on Qualcomm Adreno GPUs via the OpenCL backend.**
  The detection and recognition graphs use a backend-aware direct convolution
  path (`ggml_conv_2d_direct`) on OpenCL, replacing the `im2col` f16×f16 GEMV
  that dominated runtime on Adreno — detection drops from ~1.35 s to ~0.5–0.85 s
  at identical accuracy (12/12 clinical-chemistry keywords; ~0.72 s warm total on
  a Galaxy S25 / Adreno 830). Other backends keep the `im2col` path (faster on
  Metal); the choice is resolved automatically from the compute backend, with
  the `OCR_DOCTR_FUSED_CONV` env var as an override for A/B testing.

### Changed
- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.2`,
  which ships the OpenCL kernels DocTR needs to run end-to-end on Adreno instead
  of aborting on an unsupported op: `CONV_2D_DW`, `POOL_2D`, `HARDSWISH`, and
  `HARDSIGMOID`.

## [0.2.2] - 2026-06-15

### Changed
- **CRAFT detector adds its convolution bias by implicit broadcast** instead of
  first materializing a full-size bias tensor with `ggml_repeat`. The bias is
  reshaped to `[1, 1, out_channels, 1]` and added directly via `ggml_add`,
  which broadcasts on every backend (CPU, Vulkan, Metal). This removes a
  per-conv allocation and copy from the detection graph — the dominant phase of
  the EasyOCR pipeline — for a measured detection-time improvement (~6% on x86
  CPU and a larger win on NVIDIA Vulkan GPU) with byte-for-byte identical
  output across all backends. The previous `ggml_repeat` path remains available
  as an escape hatch by setting `OCR_GGML_CRAFT_BIAS_REPEAT=1`.

## [0.2.1] - 2026-06-15

### Changed
- Bumped the `bare-fetch` dependency to the latest major (`^3.0.1`), aligning
  with the rest of the monorepo and removing the duplicate older `bare-fetch`
  major from the dependency tree.

## [0.2.0] - 2026-06-12

### Added
- Opt-in **Metal** GPU backend on Apple via `params.backendDevice: 'metal'`,
  extending the existing `backendDevice` option (`'cpu'` | `'vulkan'`). The
  Metal backend is compiled into the addon (no extra shared library); requested
  Metal transparently falls back to CPU — with an explicit `fallbackReason` —
  when no Metal-capable device is present. Enabled by requesting the
  `qvac-fabric` `gpu-backends` feature, which builds ggml with Metal on Apple.
  Validated CPU↔Metal output parity on Apple M3 Ultra for both the EasyOCR and
  DocTR pipelines.

### Changed
- **DocTR depthwise convolutions now run on the direct Metal `CONV_2D_DW` kernel**
  (via `qvac-fabric` `8828.1.1`), replacing the `im2col` + per-channel matmul
  lowering that was pathologically slow on Metal. Cuts recognition latency
  ~30–45% on Apple GPUs (M4 and real iOS devices) with identical output;
  detection and recognition feature extractors both switch to
  `ggml_conv_2d_dw_direct`, and depthwise weights load as F32 so the kernel runs
  on every backend.
- **Vulkan auto-selection now skips Adreno GPUs** and falls back to CPU — with
  an explicit `fallbackReason` — instead of silently using Adreno's
  numerically-broken Vulkan compute path (cos-sim ~0.73 vs reference on Adreno
  830 / Galaxy S25, vs >0.999 on Mali / Metal / NVIDIA). An explicit
  `params.gpuDevice` index still selects a specific device — including an Adreno
  one — for deliberate use (e.g. benchmarking / driver bring-up). Metal
  selection is unaffected.

## [0.1.1] - 2026-06-02

### Changed
- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.1.0] - 2026-05-25

Initial release.

### Added
- Bare addon (`@qvac/ocr-ggml`) wrapping the
  [`tetherto/easy-ocr-ggml`](https://github.com/tetherto/easy-ocr-ggml)
  CRAFT detector + CRNN gen-2 recognizer pipeline.
- `OcrGgml` JS class with the same surface as `@qvac/ocr-onnx`:
  `load() / run() / unload() / destroy() / getState()`.
- C++ `Pipeline` `IModel` adapter (composes EasyOCR steps
  `StepDetectionInference`, `StepBoundingBox`, `StepRecognizeText`, or
  DocTR steps `StepDoctrDetectionGGML`, `StepDoctrRecognitionGGML`,
  selected at load time via `OcrConfig::mode` / `PipelineMode`).
- Single bare module that ships `ggml::ggml` plus every dynamic ggml
  backend exported by `qvac-fabric` (CPU + GPU backend `.so` files
  installed under `prebuilds/`).
- Optional config knobs: `magRatio`, `defaultRotationAngles`,
  `contrastRetry`, `lowConfidenceThreshold`, `recognizerBatchSize`,
  `nThreads`, `backendsDir`.
- Runtime stats (`totalTime`, `detectionTime`, `recognitionTime`,
  `numBoxes`).
- BMP-in-JS / JPEG-PNG-in-C++ image decoding (same convention as
  `@qvac/ocr-onnx`).
- Examples (`examples/quickstart.js`), JS unit tests
  (`test/unit/api.test.js`), and per-pipeline integration tests
  (`test/integration/easyocr.test.js`, `test/integration/doctr.test.js`)
  sharing a `test/integration/helpers.js` utility module.
