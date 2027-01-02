# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.24.0] - 2026-12-29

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

## [0.23.0] - 2026-12-22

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

## [0.22.0] - 2026-12-17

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

- The Whisper engine is built from `qvac-fabric` `ae1496bb` (was `cbba0e2e`).

### Fixed

- Transcribing with day-projection weights no longer reads past the neural
  signal buffer when the recording has fewer channels than the embedder's
  `numFeatures`. `projectTimestepRow` read `numFeatures` values from each
  `numChannels`-long timestep row; a recording whose channel count differs
  from the embedder's now fails with `InvalidNeuralSignal` instead, which also
  stops wider recordings from silently dropping channels.

## [0.21.0] - 2026-12-11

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

## [0.20.0] - 2026-12-08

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

## [0.19.0] - 2026-12-04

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

## [0.18.0] - 2026-12-02

### Added

- An `unknown` `assessFit` result carries the engine's `reason`, typed as
  `BciFitUnknownReason`: `coreml-memory-estimate-unavailable`,
  `measurement-failed`, `memory-capacity-unavailable` or
  `backend-memory-unavailable`
  ([#6070](https://github.com/tetherto/qvac/pull/6070)).

### Fixed

- Map `coreml-memory-estimate-unavailable` to an `unknown` fit result with no
  device rows instead of throwing `InternalError` on Apple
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
- The speech engines build from `engines/speech` in `qvac-fabric-llm.cpp`
  instead of `qvac-fabric-speech.cpp`
  ([#6042](https://github.com/tetherto/qvac/pull/6042)), pinned at
  [`cbba0e2ef`](https://github.com/tetherto/qvac-fabric-llm.cpp/commit/cbba0e2effc8fe3efef2c42187a0f3ed145c7511)
  ([#6082](https://github.com/tetherto/qvac/pull/6082)). The engine code is the
  previous speech revision `931b63be` with the two former local patches and
  three ggml precision-call renames in-tree. Whisper fit estimates now include an active
  Core ML encoder sidecar
  ([qvac-fabric-llm.cpp#623](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/623)).
- The README is now a short overview in the structure shared by the speech
  packages, and its reference moved to `docs/` ([#6063](https://github.com/tetherto/qvac/pull/6063)): `api.md`,
  `configuration.md`, `models.md`, `gpu-and-backends.md`, `assessing-fit.md`,
  `error-codes.md`, `development.md`, `architecture.md` and `glossary.md`. The
  npm package now includes `docs/`. The batch example and output shape now
  flatten `response.await()` with `flattenSegments()`, since it resolves to
  one array of segments per output batch.

## [0.17.1] - 2026-11-27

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
- The speech engine moves from `qvac-fabric-speech.cpp` `fa21dbb` to
  `931b63be7` ([#5962](https://github.com/tetherto/qvac/pull/5962), [#5963](https://github.com/tetherto/qvac/pull/5963),
  [#6015](https://github.com/tetherto/qvac/pull/6015)). Whisper fit reports
  `coreml-memory-estimate-unavailable` when a Core ML encoder is active
  ([qvac-fabric-speech.cpp#467](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/467)). This
  package does not map that reason yet, so on Apple a fit for such a model
  throws `InternalError` instead of returning an unsized result.

## [0.17.0] - 2026-11-23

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


### Fixed

- The `addon.test.js` integration tests that run on CPU-only lanes
  (`NO_GPU=true`) now request `use_gpu: false`, and the batch test checks that
  the CPU backend decoded. They had kept whisper's `use_gpu: true` default, so
  on the darwin-x64 runner they decoded on the VM's Metal "Apple Paravirtual
  device", where the `@qvac/fabric` runtime returns no transcription.

## [0.16.0] - 2026-11-18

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

- Share the `@qvac/fabric` runtime and backend loader, retaining addon-local
  speech engines built against its headers
  ([#5808](https://github.com/tetherto/qvac/pull/5808)).

- Build the bundled speech engine from the source published as
  `speech-cpp` `2026-11-18` (`5e1e4d34`).

### Fixed

- The core tests build against `qvac-lib-inference-addon-cpp` 1.7.0, where a
  stat value can also hold a string. They use `RuntimeStatValue`, and the
  dependency floor is now `1.7.0`
  ([#5730](https://github.com/tetherto/qvac/pull/5730)).

## [0.15.1] - 2026-11-10

## [0.15.0] - 2026-11-05

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the device the load
  resolves to, then the host CPU, whose row includes the embedder. `status` is
  `fits`, `does-not-fit` or `unknown`. An unreadable model or embedder, or an
  invalid request, rejects ([#5473](https://github.com/tetherto/qvac/pull/5473)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5473](https://github.com/tetherto/qvac/pull/5473)).

### Changed

- Update the shared `speech-cpp` native dependency to `2026-10-29`
  ([#5420](https://github.com/tetherto/qvac/pull/5420),
  [#5447](https://github.com/tetherto/qvac/pull/5447)).
- Update the shared `speech-cpp` native dependency to `2026-11-03`
  ([registry #474](https://github.com/tetherto/qvac-registry-vcpkg/pull/474)).
- `assessFit` counts Android's OpenCL GPU as sharing host memory
  ([#5447](https://github.com/tetherto/qvac/pull/5447)).

## [0.14.1] - 2026-10-28

### Changed

- Align the shared native `speech-cpp` source to `2026-10-27` across the speech
  addons ([#5397](https://github.com/tetherto/qvac/pull/5397)).
- The shared native `ggml-speech` moves to `2026-10-27` across the speech
  addons, which also speeds up single-query Metal softmax on long KV caches
  ([#5392](https://github.com/tetherto/qvac/pull/5392)).

### Fixed

- Adreno GPUs (Android, OpenCL): matrix products on every quantized weight
  type whose sums exceed the fp16 range no longer come back as infinity;
  `ggml-speech` `2026-10-23` fixed q8_0 only
  ([#5392](https://github.com/tetherto/qvac/pull/5392)).
- Metal: a fused SwiGLU mat-vec whose output overlaps its inputs, and copies
  into strided destinations, no longer produce wrong values; quantized matrix
  products keep F32 activations
  ([#5392](https://github.com/tetherto/qvac/pull/5392)).
- Vulkan: tensor views not aligned for the speech ops fall back instead of
  returning wrong data ([#5392](https://github.com/tetherto/qvac/pull/5392)).

## [0.14.0] - 2026-10-23

### Changed

- Align the shared native `speech-cpp` source pin to `2026-10-20#1` across
  the speech addons so they use the same source revision
  ([#5245](https://github.com/tetherto/qvac/pull/5245)).
- Move the shared native `speech-cpp` source pin to `2026-10-23#2` across
  the speech addons ([#5326](https://github.com/tetherto/qvac/pull/5326)).
  Whisper's `assessFit` sizes integrated and unified-memory GPUs that report
  no capacity of their own against host RAM, and returns the reason
  `memory-capacity-unavailable` when no capacity is known.

### Fixed

- Adreno GPUs (Android, OpenCL): q8_0 matrix products whose sums exceed
  the fp16 range no longer come back as infinity, and attention over 32 or
  more tokens with unpadded lengths is computed correctly. The shared native
  `ggml-speech` moves to `2026-10-23` across the speech addons
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).

## [0.13.0] - 2026-10-20

### Breaking

- An explicit `backendsDir` is now scanned as given, as in `@qvac/asr-ggml`
  and `@qvac/tts-ggml`, rather than as a prebuilds root under which
  `<host>/<module>` is appended
  ([#5235](https://github.com/tetherto/qvac/pull/5235)). Unset, the addon finds
  its ggml backends itself, next to the loaded module, for loads and for
  `assessFit`, so most callers should drop the option. A caller that keeps it
  passes the backends directory itself: change
  `backendsDir: '/app/prebuilds'` to
  `backendsDir: '/app/prebuilds/linux-x64/qvac__bci-whispercpp'`.

### Added

- Bounded FuzzTest coverage for the length-prefixed neural-signal parser
  (`readNeuralFeatures`), including the uint32×uint32×sizeof(float) overflow
  class ([#4605](https://github.com/tetherto/qvac/pull/4605)). Linux C++ CI
  runs the suite after unit tests. The parser compiles without whisper, so
  ASan and LeakSanitizer stay at full strength. No public addon API changes.

### Changed

- Align the shared native `speech-cpp` source pin to `2026-10-19` across
  the speech addons so they use the same source revision
  ([#5062](https://github.com/tetherto/qvac/pull/5062),
  [#5194](https://github.com/tetherto/qvac/pull/5194)).

### Fixed

- On Linux, BCI no longer fails to register any ggml backend when loaded from
  the SDK worker bundle ([#5235](https://github.com/tetherto/qvac/pull/5235)).
  The JavaScript side used to point the addon at `<package>/prebuilds`, which
  does not exist in the bundle, while the backends ship beside the native
  module.

## [0.12.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = assessFit(request)` to `const fit = await assessFit(request)`.

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5066](https://github.com/tetherto/qvac/pull/5066)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.
- `speech-cpp` is pinned to `2026-10-12` port-version 1, the registry
  revision that ships the merged MOSS CUDA/Vulkan backend source, the same
  pin as the other speech addons ([#5001](https://github.com/tetherto/qvac/pull/5001)).

## [0.11.2] - 2026-10-14

### Changed

- `binding.js` is now `module.exports = require.addon()`. A host with no
  prebuild throws `require.addon()`'s own error instead of a wrapped one.

## [0.11.1] - 2026-10-13

### Added

- `package.json` records the `ggml-speech` build the prebuilds ship as
  `qvac["ggml-speech"]`. The speech addons ship their ggml backends under the
  same file names, so an app that bundles several of them needs releases that
  record the same build.

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.
- Update `speech-cpp` to `2026-10-12` to keep the native speech source pin aligned across all speech addons.

- Pin `ggml-speech` to `2026-10-07#1` and `speech-cpp` to `2026-10-09`, the
  same versions as the other speech addons. `speech-cpp` moves from
  `2026-10-07#2`; its changes are in engines this package does not build, so
  published behavior is unchanged.

## [0.11.0] - 2026-10-09

### Added

- `assessFit` takes the registry's weightless descriptions of the model and
  the embedder in place of the files, and projects them identically, so a load
  can be assessed before it is downloaded.

### Changed

- Raise the `speech-cpp` floor to `2026-10-07#2` and the `ggml-speech` floor to
  `2026-10-07#1`, keeping the speech packages on one engine stack. The new
  revisions add MOSS transcription memory fit and ggml memory queries that this
  package does not use, so published behavior is unchanged.
- `assessFit` counts the embedder: the host RAM it keeps is reported as
  `embedderBytes` (replacing `embedderFileBytes`, its size on disk), is
  included in `hostBytes`, and is part of the verdict on devices that share
  system RAM. With no `embedderPath` it reads `bci-embedder.bin` next to the
  model, as a load does, and an embedder that cannot be read is an `error`
  outcome with reason `embedder-unreadable`.
- Raise the `ggml-speech` floor to `2026-10-02`. The speech ggml now includes
  the ggml changes of the QVAC LLM stack, so both build from the same backend
  code. Same models, same backends, no API change.
- Update Whisper to v1.9.4 through `speech-cpp` 2026-09-29, preserving the
  QVAC seed, BCI windowed-attention and streaming/VAD patches.
- Raise the `speech-cpp` floor to `2026-10-07#1`, whose whisper fitter reads
  the registry's weightless descriptions. Transcription is unchanged.

### Fixed

- Require `ggml-speech` `2026-09-30` directly, not only through `speech-cpp`.
  On Metal, `assessFit` no longer reports more free device memory than total
  once the process has allocated past the GPU's recommended working set, which
  made a model that does not fit report `fits`. Transcription is unchanged.

## [0.10.1] - 2026-09-29

### Changed

- Raise the `speech-cpp` floor to `2026-09-25#1`, whose ggml no longer crashes on
  Adreno GPUs when a buffer type is queried before the backend is initialized.
  Same models, same backends, no API change.

## [0.10.0] - 2026-09-25

### Added

- Add `contextParams.main-gpu` (alias `main_gpu`) to select a GPU by registry
  index or by `integrated` / `dedicated` class when `use_gpu` is enabled.
  Unavailable or refused devices fall back to CPU; out-of-range indices warn
  and use automatic selection. Cannot be combined with `gpu_device`.

### Changed

- Raise the `speech-cpp` floor to `2026-09-23#1`, which pulls in a `ggml-speech` that fixes a crash in GPU synthesis on NVIDIA GPUs with cooperative-matrix2 support.
- Raise the `speech-cpp` floor to `2026-09-18`, keeping the speech packages on
  one engine stack. Nothing in the window touches the whisper engine this
  package builds, so published behavior is unchanged.
- Raise the `speech-cpp` floor to `2026-09-16`, keeping the speech packages on
  one engine stack. Nothing in the window touches the whisper engine this
  package builds, so published behavior is unchanged.

## [0.9.1] - 2026-09-11

### Changed

- Raise the `speech-cpp` floor to 2026-09-10, aligning bci-whispercpp with
  the other speech packages on one engine stack. For the whisper engine this
  brings the silero VAD `use_gpu` crash fix on GPU builds and the whisper
  memory-fit preflight; the newer ggml-speech it pulls in adds tinyBLAS CPU
  acceleration on x86 Linux and Apple silicon.

## [0.9.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.8.x` adopt the new build floor deliberately rather than automatically.

## [0.8.2] - 2026-09-01

### Changed

- Drop CUDA from the published linux-x64 prebuild so the npm tarball stays
  under the registry size limit. `use_gpu: true` uses Vulkan on Linux. CUDA
  remains opt-in at build time via `ENABLE_CUDA=ON`.

- Raise the `speech-cpp` floor to 2026-09-01#2, which brings in ggml-speech
  2026-09-02. The CUDA backend now skips, at registration, GPUs whose
  compute capability has no compiled code in the fatbin, so a
  `use_gpu: true` run on such a card (Turing and older) falls back to
  Vulkan or CPU instead of failing at the first kernel launch. The CUDA
  fatbin now carries native code for every architecture the prebuilds
  target — Turing (7.5), Ampere (8.0, 8.6), Ada (8.9), Hopper (9.0) and
  Blackwell (12.0, 12.1) — with 8.0 PTX for anything newer, so Turing is
  supported again and Blackwell no longer pays a first-use JIT. The roll
  also brings the compute-buffer OOM handling and k-quant GET_ROWS fixes, and
  fixes two multi-GPU faults on a host that mixes supported and unsupported
  NVIDIA cards: backend initialisation no longer aborts when the unsupported
  card enumerates first, and a row-split buffer no longer allocates on the
  skipped card.

## [0.8.1] - 2026-08-28

### Added

- CUDA GPU acceleration on linux x64: the prebuild now builds with
  `ENABLE_CUDA=ON` and bundles the CUDA backend alongside Vulkan and the
  per-arch CPU variants as runtime-loaded modules; `use_gpu: true` prefers
  CUDA on NVIDIA hosts. CUDA engages where the NVIDIA driver and CUDA 13
  runtime libraries (cudart, cuBLAS) are present; on every other host the
  CUDA module is skipped and the addon behaves as before (Vulkan or CPU).

### Changed

- Raise the `speech-cpp` floor to 2026-08-28, which brings in ggml-speech
  2026-08-28. Unused IQ / Q1_0 / MXFP4 / NVFP4 and training Vulkan shader
  payloads are replaced with tiny no-ops so the published natives stay
  under the npm tarball size limit. CUDA fatbins keep Ampere and Ada
  (`80-virtual;86-real;89-real`) and drop Turing sm75 and Blackwell
  sm120/121.

### Fixed

- Vulkan device-loss and fence failures now return a graph-compute error
  instead of aborting the process or continuing with an unusable device.
  Transcription surfaces the error rather than empty output, and pending
  compute state is unwound after the failure.

## [0.8.0] - 2026-08-27

### Added

- Opt-in CUDA GPU backend on Linux / Windows (NVIDIA). `bci-whispercpp[cuda]`
  forwards to `speech-cpp[cuda]`, gated behind the new `ENABLE_CUDA` CMake
  option and the `npm run build:cuda` / `build:native:cuda` scripts. Opt-in
  because it needs `nvcc` on the build host, which the published prebuilds
  are built without; at runtime only the NVIDIA driver plus CUDA runtime
  libraries are needed. On linux-x64 the `cuda` feature flips ggml into
  hybrid dynamically-loaded backend mode: CPU-variant, Vulkan and CUDA
  backends ship as `.so` modules next to the addon, only the CUDA module
  depends on the CUDA runtime, and hosts that cannot resolve it fall back to
  Vulkan or CPU. The native backend loader now also runs on desktop Linux
  (previously Android and linux-arm64 only) so those modules register before
  `whisper_init`. ggml registers CUDA ahead of Vulkan, so `use_gpu: true`
  prefers CUDA when a supported NVIDIA device is present.

### Changed

- Renamed engine repository references from `qvac-ext-lib-whisper.cpp` to
  `qvac-fabric-speech.cpp` in the package documentation, following the
  upstream repository rename. Old GitHub links keep working via redirect.

- Raise the `speech-cpp` floor to 2026-08-26#1, aligning all speech addons
  (`asr-ggml`, `tts-ggml`, `audiogen-ggml`, `bci-whispercpp`) on the same
  port and ggml-speech cut. Relative to 2026-08-26 the bundled ggml computes
  explicit-f32-precision matmuls in true f32 on CUDA and adds CONCAT support
  for all scalar and quantized types. The earlier 2026-08-26 bump brought in
  Vulkan `im2col`/`col2im` tiling, CUDA kernels and launch guards for the
  `conv_transpose_1d`, `im2col` and `pad` paths, and Adreno OpenCL launch
  validation with GEMV work-group limits; the Whisper engine sources are
  unchanged.

## [0.7.2] - 2026-08-18

### Changed

- Raise the `speech-cpp` floor to 2026-08-18, which brings in ggml-speech
  2026-08-18. The update prevents unsupported wide OpenCL GEMV workgroups on
  Adreno devices and hardens padded DIAG_MASK_INF launches and diagnostics.

## [0.7.1] - 2026-08-17

### Changed

- Raise the `speech-cpp` floor to 2026-08-17, which brings in
  ggml-speech 2026-08-17. The engine sources for this package are unchanged; the
  ggml update fixes an uncatchable abort in the OpenCL elementwise ops on a
  non-contiguous input and speeds up pad, small-M matmul and argmax dispatches
  on Adreno.

## [0.7.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.6.0] - 2026-08-03

### Changed
- Update `ggml-speech` dependency version to align with other packages that also depend on it.

## [0.5.1] - 2026-07-20

### Changed

- Migrated the runtime wrapper and type declarations to TypeScript. Sources now live under `src/` and the published root JavaScript entrypoints (`index.js`, `bci.js`, `configChecker.js`, `addonLogging.js`, `lib/*.js`) and `.d.ts` declarations are generated from them and committed. Public API, CommonJS export shape, and transcription output are unchanged.
- Faster desktop neural-signal preprocessing on the GPU (Vulkan) and CPU paths. Public API and transcription output are unchanged.
- Desktop linux-arm64 prebuilds now ship per-arch ggml CPU variants (`whisper-cpp` override 1.9.1#3, pulling `ggml-speech` 2026-07-14): the previous armv8-a-baseline build compiled out the ARM dotprod/fp16 kernels. The addon now loads the dynamically-loadable ggml backends on linux-arm64 (previously Android-only).
- Bumped the `whisper-cpp` override from `1.9.1#3` to `1.9.1#4` (registry PR [tetherto/qvac-registry-vcpkg#253](https://github.com/tetherto/qvac-registry-vcpkg/pull/253)), consuming the QVAC-21623 Adreno OpenCL whisper base/small q8_0 decode optimization: `1.9.1#4` pins `tetherto/qvac-fabric-speech.cpp` master `d95e742b` ([#91](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/91), fused-QKV decoder repack + vocab-logits slice) and floors `ggml-speech` to `2026-07-15`, which pins `tetherto/qvac-ext-ggml` speech `d7e27ac7` ([#42](https://github.com/tetherto/qvac-ext-ggml/pull/42), ggml-opencl Adreno FLASH_ATTN partial-KV NaN fix + q8_0 SOA `get_rows` + faster f16 GEMV/GEMM; FA-on-GPU decode routing opt-in via `GGML_OPENCL_FA_ADRENO`). Registry baseline unchanged; the delta is OpenCL-only (non-Adreno / Vulkan / Metal / CPU byte-identical).
- Refactored the JS and native internals to the team coding standards: extracted loops and large functions into named helpers, replaced magic numbers and repeated string literals with named constants (shared stream-header layout and addon-event names), and removed tracker-coupled comments. Behavior-preserving; public API and transcription output are unchanged.

## [0.5.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.4.1] - 2026-07-03

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.4.0] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).
- Bumped the `whisper-cpp` vcpkg override from `1.8.5#5` to `1.9.1`, which pulls
  the latest from upstream `ggml-org/whisper.cpp` v1.9.1 into our fork
  `tetherto/qvac-fabric-speech.cpp` (master `cb91a378`,
  [#73](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/73)). The
  registry baseline is left unchanged; the override resolves the new version
  forward of the pinned baseline against
  [tetherto/qvac-registry-vcpkg#219](https://github.com/tetherto/qvac-registry-vcpkg/pull/219)
  (`whisper-cpp 1.9.1` port, REF `cb91a378`). This release ships it as `0.4.0`.

## [0.3.3] - 2026-06-24

### Changed

- Bumped the `whisper-cpp` vcpkg override from `1.8.5#3` to `1.8.5#5`, which
  refreshes the bundled `ggml-speech` from `2026-06-04` to `2026-06-15` (speech
  branch tip `7bb9f229`), keeping it consistent with the other speech-stack
  addons (`tts-cpp` already pins `ggml-speech 2026-06-15`). The `whisper-cpp`
  C++ source is unchanged between port-versions `#3` and `#5`, so this only
  moves `ggml-speech`. The registry baseline is left unchanged; the override
  resolves the new port-version forward of the pinned baseline (QVAC-21323,
  registry [tetherto/qvac-registry-vcpkg#210](https://github.com/tetherto/qvac-registry-vcpkg/pull/210)).

## Pull Requests

- [#2849](https://github.com/tetherto/qvac/pull/2849) - QVAC-21323 bci-whispercpp: consume ggml-speech 2026-06-15 (whisper-cpp 1.8.5#5)

## [0.3.2] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.3.1]

### Added

- `files.embedder` — optional path to the embedder weights file. The
  embedder location can now be supplied explicitly from JS instead of
  always being derived from a hardcoded `bci-embedder.bin` filename next to
  the GGML model. The path flows from JS (`files.embedder` →
  `configurationParams.embedderPath`) down to
  `BCIModel::loadEmbedderIfNeeded()`. Fully backward compatible: when
  `files.embedder` is omitted, the native side falls back to resolving
  `bci-embedder.bin` next to `files.model` (previous behaviour).

  ```js
  // default (unchanged) — embedder resolved next to the model
  new BCIWhispercpp({ files: { model } }, config)
  // explicit embedder location
  new BCIWhispercpp({ files: { model, embedder } }, config)
  ```

## [0.3.0]

### Changed

- `bci-whispercpp`'s `vcpkg.json` now selects `whisper-cpp[metal]` on
  **iOS** as well as macOS (QVAC-20692). The separate featureless `ios`
  dependency entry is merged into the `osx` entry as a single
  `"platform": "osx | ios"` block requesting `["metal"]`, so the Apple GPU
  backend is selected declaratively on iOS for `bci-whispercpp` — at
  parity with the same fix already landed in `transcription-whispercpp`
  (QVAC-20687). Supersedes the `bci-whispercpp` 0.2.0 note that iOS stayed
  CPU-only pending the upstream Metal/MTLCompiler XPC issue.

## [0.2.0]

Explicit per-platform GPU backend selection (QVAC-19234). Vulkan and
OpenCL GPU acceleration on Android, Vulkan on Linux/Windows, Metal on
macOS — declared as explicit `whisper-cpp` features instead of relying
on `ggml-speech`'s platform default-features.

### Changed

- `vcpkg.json`: the bare `whisper-cpp` dependency is replaced with
  per-platform feature selections mirroring `transcription-whispercpp`:
  - `whisper-cpp[opencl, vulkan]` on `android`
  - `whisper-cpp[vulkan]` on `!(osx | ios | android)` (Linux / Windows)
  - `whisper-cpp[metal]` on `osx`
  - `whisper-cpp` (no GPU feature) on `ios` — iOS stays CPU-only until
    the upstream Metal XPC issue is resolved (parity with the
    `whisper-cpp` port's iOS `GGML_METAL=OFF`).

### Why explicit (vs. relying on defaults)

`0.1.3` already pulled the Android GPU backends transitively because
`ggml-speech` lists `opencl`/`vulkan` as Android default-features. This
release makes the selection **explicit and deterministic** so
`bci-whispercpp` owns its GPU matrix: a future change to `ggml-speech`'s
default-features can no longer silently add or drop a backend, and the
desktop (Vulkan) / Apple (Metal) / iOS (CPU) choices are now intentional
and reviewer-auditable.

### Android prebuild (verified locally via NDK cross-build)

`prebuilds/android-arm64/qvac__bci-whispercpp/` ships the dynamically
loaded backend modules picked up at runtime by
`ensureBackendsLoadedAndroid()`:

```
libqvac-speech-ggml-cpu-android_armv8.0_1.so   (+ 8.2_1, 8.2_2, 8.6_1,
                                                  9.0_1, 9.2_1, 9.2_2)
libqvac-speech-ggml-opencl.so
libqvac-speech-ggml-vulkan.so
```

The active backend is reported through `RuntimeStats.backendId`
(OpenCL = 4, Vulkan = 3, CPU = 0) captured by `captureActiveBackendInfo()`,
which walks the GPU **and IGPU** device list and applies the Adreno
OpenCL preference (mirrors `transcription-whispercpp` #2343).

## [0.1.3]

vcpkg dependency consistency with `transcription-whispercpp` (QVAC-19009).
Bumps the whisper-cpp port to `1.8.5#1` (which consumes
`ggml-speech@2026-06-02`) and aligns the shared C++ dependencies. No
JS/native source changes; no public API change.

### Changed

- `vcpkg.json`: `whisper-cpp` override `1.8.4.2` → `1.8.5#1`
  (matches `transcription-whispercpp`'s current pin, which pulls
  `ggml-speech@2026-06-02`); `qvac-lint-cpp` (unpinned) → `>=1.4.4#3`.
  `qvac-lib-inference-addon-cpp` is already `>=1.2.1` on `main` (#2355).
- `vcpkg-configuration.json`: `default-registry.baseline`
  `acdd94de…` → `a9d7e924…` — the **same baseline
  `transcription-whispercpp` uses**, not registry HEAD. The newer
  `whisper-cpp` / `ggml-speech` are pulled from the registry's version
  history via the `overrides` + transitive `version>=` constraints, not
  by moving the baseline to HEAD; the baseline only had to advance far
  enough to contain a `ggml-speech` port entry (bci's previous
  `acdd94de` predated that port).
- `vcpkg-configuration.json`: route `vulkan` / `vulkan-headers` /
  `vulkan-loader` / `spirv-headers` to the Microsoft registry — required
  for baseline validation because `ggml-speech` (pulled transitively by
  `whisper-cpp`) declares a `vulkan` default-feature whose
  `spirv-headers` dependency the qvac registry does not vendor.

### Android: dynamic backend loading activates

`whisper-cpp@1.8.5#1` consumes the `ggml-speech` port, which on Android
builds ggml with `GGML_BACKEND_DL=ON` + `GGML_CPU_ALL_VARIANTS=ON`. The
android-arm64 prebuild now ships the per-arch CPU backend modules
(`libqvac-speech-ggml-cpu-android_armv8.0_1.so` …
`…_armv9.2_2.so`) loaded at runtime via `dlopen`. The loader added in
`0.1.2` (`ensureBackendsLoadedAndroid()`) is what makes this safe. No
GPU backends yet (that is `0.2.0` / QVAC-19234). Verified locally by
cross-building the android-arm64 prebuild with the NDK.

## [0.1.2]

Android dynamic-backend-loading infrastructure (QVAC-19235). Behaviour
on every platform is unchanged today because `bci-whispercpp` still
pins `whisper-cpp@1.8.4.2`, whose port builds ggml with the static-
backend registry (`GGML_BACKEND_DL=OFF`). This PR is the "safety net"
that lets the follow-up `whisper-cpp@1.8.5` bump (QVAC-19009) flip
`GGML_BACKEND_DL=ON` on Android without reproducing the `SIGABRT` on
model load that hit `transcription-whispercpp` on its PR #2124. See
`aiDocs/15-android-mobile-test-crash-fix.md` for the post-mortem.

### Added

- Native `BCIConfig::backendsDir` field plus JS-side `configurationParams.backendsDir`
  pass-through (defaults to `<addon>/prebuilds` resolved via
  `bare-path`). Surfaces on `BCIWhispercppConfig.backendsDir`.
- Android-only `ensureBackendsLoadedAndroid()` in `BCIModel::load()`
  (process-local `std::call_once`); resolves the per-arch backend
  subdir from `backendsDir / BACKENDS_SUBDIR` and dispatches to
  `ggml_backend_load_all_from_path()`.
- `captureActiveBackendInfo(useGpu, gpuDevice)` in `BCIModel::load()`:
  enumerates `ggml_backend_dev_*` after backend registration and
  snapshots the active backend identity + device memory. New
  `RuntimeStats` keys: `backendDevice`, `backendId`, `gpuMemTotalMb`,
  `gpuMemFreeMb`. The numeric mapping (CPU=0 / Metal=1 / CUDA=2 /
  Vulkan=3 / OpenCL=4 / other=99) is lock-stepped with
  `transcription-whispercpp 0.9.0` and `transcription-parakeet` for
  cross-addon Device Farm comparability. Backend selection is sourced
  from the exact `whisper_context_params` the context was built with
  (use_gpu/gpu_device), walks the `whisper_backend_init_gpu()`-filtered
  GPU **and IGPU** device list (Mali / Adreno-via-Vulkan / Intel iGPU
  report as IGPU), and applies the Adreno OpenCL preference — mirroring
  `transcription-whispercpp` PR #2270 + #2343. Inert on
  `whisper-cpp@1.8.4.2` (no GPU backends registered).
- `CMakeLists.txt`: `bare_target` + `bare_module_target` discovery,
  `BACKENDS_SUBDIR` compile define, `BACKEND_DL_LIBS` (IMPORTED
  `ggml::*` targets) + `BACKEND_DL_LOOSE_SOS` (loose
  `libqvac-speech-ggml-*.so` staging) plumbing, parity with
  `transcription-whispercpp` / `transcription-parakeet`. Inactive
  today (no MODULE backends produced at `whisper-cpp@1.8.4.2`);
  activates on the QVAC-19009 bump.

### Added (tests)

- `BCIConfig.backendsDirDefaultsEmpty`, `BCIConfig.backendsDirRoundTrip`:
  guard the new config field's defaults and copy semantics.
- `BCIModel.runtimeStatsExposesBackendIdentityKeys`,
  `BCIModel.backendIdentityDefaultsToCPU`: guard the new
  `RuntimeStats` keys + default-CPU contract without requiring a
  loaded model (mirrors transcription-whispercpp's `BackendInfo`
  unit-test pattern).
## [0.1.1] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.1.0]

Initial POC release of `@qvac/bci-whispercpp`, a brain-computer-interface neural
signal transcription addon powered by a BCI-patched fork of whisper.cpp.

### Added

- `BCIWhispercpp` client class (standalone, built on `createJobHandler` +
  `exclusiveRunQueue` from `@qvac/infer-base`) with `load()`, `transcribe()`,
  `transcribeFile()`, `unload()`, `destroy()`, `cancel()`, `getState()`.
- Low-level `BCIInterface` (`./bci` subpath export) for users that need direct
  control over the native addon lifecycle.
- `./addonLogging` subpath exposing `setLogger` / `releaseLogger` for wiring a
  native log handler.
- C++ native addon (`NeuralProcessor`, `BCIModel`, `BCIConfig`) using the
  `inference-addon-cpp` framework, with BCI-specific preprocessing
  (Gaussian smoothing, low-rank day projection, softsign non-linearity) and
  mel-layout injection into a patched whisper.cpp encoder.
- Integration tests for load/destroy, batch transcription, and a 5-sample
  WER measurement (avg 6.0% on the reference fixtures).
- GoogleTest C++ unit tests covering mel shape, gaussian smoothing, padded
  frames, truncation handling, invalid-config rejection, and range validation.
- `scripts/convert-model.py` to convert a BrainWhisperer checkpoint into the
  GGML model + embedder binary pair consumed at runtime.
- `scripts/download-models.sh` to fetch the reference model and test fixtures
  from the `bci-test-assets-v0.1.0` GitHub release.

### Streaming Transcription API

`BCIWhispercpp#transcribeStream(neuralStream, streamOpts)` alongside the
existing batch `transcribe()`. Returns the standard `QvacResponse` shape, so
consumers use `response.onUpdate(cb)` for incremental outputs and
`response.await()` for the final transcript. Input can be an async iterable of
`Uint8Array` chunks, a single `Uint8Array`, or a chunk array.

```js
const response = await bci.transcribeStream(neuralChunkStream, {
  windowTimesteps: 1500, // ~30s window
  hopTimesteps: 500,     // ~10s hop
  emit: 'delta'          // or 'full'
})
response.onUpdate(segments => {
  for (const s of segments) console.log(s.windowStartTimestep, s.t0, s.t1, s.text)
})
```

- `emit:'delta'` (default) emits the trimmed native segments for the
  newly-discovered tail; native fields (`text`, `t0`, `t1`, ...) are preserved
  and each segment is annotated with `windowStartTimestep` so window-local
  timestamps can be mapped to the stream timeline.
- `emit:'full'` emits a single `{ text }` entry with the full running
  transcript (no per-segment timing).

Streaming is mutually exclusive with `transcribe()`. `cancel()` / `unload()` /
`destroy()` are stream-aware and fully unwind any in-flight window decode
before tearing down the addon. Implemented entirely in JavaScript as a
sliding-window driver over the existing `runJob` entrypoint — no native addon
or binding changes.

### New Error Codes

`STREAM_ALREADY_ACTIVE`, `INVALID_STREAM_INPUT`, `INVALID_STREAM_HEADER`, and
`WINDOW_TOO_LARGE` surface stream-specific failures with typed errors. Window
size is validated against the encoder's 3000-frame ceiling.

### Known Limitations

- Inference error codes live in the `26001-27000` range in the current
  implementation.
