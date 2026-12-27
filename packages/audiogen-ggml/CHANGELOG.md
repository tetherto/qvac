# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- ACE-Step can generate its VAE decoder's Core ML sidecar on the device. With
  `config.coreml: true`, the decoder is built from the VAE GGUF into
  `config.coremlCache` (or `QVAC_COREML_CACHE_DIR`) in the background on macOS
  15 or later, and the VAE decode runs on Core ML once the sidecar is ready, on
  ggml until then. iOS loads prebuilt sidecars only. `config.coreml: false`
  keeps the decode on ggml and ignores a prebuilt sidecar. The advanced options
  are flat keys: `coremlUse`, `coremlGenerate`, `coremlWait`, `coremlPrewarm`,
  `coremlComputeUnits`, `coremlStrictWaitMs`, `coremlMemoryBudgetBytes` and
  `coremlMemoryDegrade`. An unknown `coreml*` key throws. MiniMax rejects these
  keys, except its own `coremlComputeUnits`.
- ACE-Step run stats carry `vaeBackend` (`ggml`, `coreml-all`, `coreml-ane`,
  `coreml-gpu`, `coreml-cpu`, or `mixed` across the decodes of an edit chain)
  and `coremlPending`, true when a decode ran on ggml only because the sidecar
  was not ready yet.
- `getCoremlStatus()` and `getCoremlConstruction()` return the VAE decoder's
  Core ML status and the result of what `load()` prepared, in the engine's
  status JSON (schema 1). Both return `null` for MiniMax.
- `assessFit()` takes the same `coreml*` keys for ACE-Step, charges a generated
  decoder's Core ML envelope, and returns its verdict in `coreml` (`route`,
  `fits`, `bytes`, `validated`, `disabledReason`, `ggmlOnlyFits`).

### Changed

- The audio generation engines are built from `qvac-fabric` `500f177d` (was
  `ae1496bb`). The ACE-Step VAE decoder now loads its Core ML sidecar through
  the shared Core ML runtime, in the background. With `coreml` unset nothing is
  generated, and a prebuilt `vae-decoder.mlmodelc` next to the VAE GGUF is
  still used: each decode waits for it (`coremlWait: 'call'`), as before.
- `coremlComputeUnits` is no longer MiniMax-only: ACE-Step reads it as the VAE
  decoder's compute units (`all`, `cpu_and_ane`, `cpu_and_gpu`, `cpu_only`).

## [0.18.0] - 2026-12-22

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

## [0.17.0] - 2026-12-17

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

- The audio generation engines are built from `qvac-fabric` `ae1496bb` (was
  `cbba0e2e`).

## [0.16.0] - 2026-12-11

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

## [0.15.0] - 2026-12-08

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

### Fixed

- A cancel that arrived after the ACE-Step or MiniMax engine returned, while
  the addon converted its output, armed the engine for the next request, which
  then returned empty audio as a successful generation. A cancel now reaches
  the engine only while one of its calls is in flight, the engine is left
  disarmed after any call it reached, and an empty render for a request nobody
  cancelled fails instead of succeeding.
- A cancel that reached the addon after a request finished, but before the
  addon released the request, failed the next request as cancelled. A cancel
  now applies only to the request it was made for: one admitted but not yet
  started is still cancelled, and a late one is dropped.
- ACE-Step run options `lmTopK`, `lmTemperature`, `lmTopP`,
  `lmCfgScale`, `guidanceScale`, `audioCoverStrength` and
  `coverNoiseStrength`, and the `assessFit()` counts, byte margins and
  float fields, are range-checked before the native conversion: a value
  outside the target type (`lmTopK: 2 ** 31`, `marginBytes: Number.MAX_VALUE`)
  is rejected instead of reaching an undefined cast.
- The `@qvac/audiogen-ggml/test/benchmark-runner` export's `runRtfBenchmark()`
  also throws when a run's audio is silent, when a run rendered outside
  50-150% of the requested duration, or when a run executed on a backend other
  than the one requested, including a GPU row that fell back to the CPU. A
  `metal`, `vulkan`, `cuda` or `opencl` backend hint now loads that backend's
  device explicitly, so the load fails when the device is missing instead of
  measuring another backend. A run on WebGPU (backend id 5) counts as a GPU
  run instead of an unreported one. See
  [Result validation](benchmarks/RTF-BENCHMARKS.md#result-validation).
- ACE-Step `duration` must be `0` (the LM decides) or at most 600 seconds, the
  engine's own cap. A larger finite value overflowed the engine's integer
  conversion before that cap applied, and is now rejected.

## [0.14.0] - 2026-12-04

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

## [0.13.0] - 2026-12-02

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
  three ggml precision-call renames in-tree.
- The README is now a short overview in the structure shared by the speech
  packages, and its reference moved to `docs/` ([#6063](https://github.com/tetherto/qvac/pull/6063)): the engine guides
  `ace-step.md` and `minimax-music3.md`, plus `api.md`, `configuration.md`,
  `models.md`, `gpu-and-backends.md`, `assessing-fit.md`, `installation.md`,
  `development.md` and `architecture.md`. The npm package now includes
  `docs/`. The fit docs now say an active ACE-Step Core ML VAE sidecar makes
  `assessFit()` return `unknown`.

## [0.12.1] - 2026-11-27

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
  [#6015](https://github.com/tetherto/qvac/pull/6015)). MiniMax accepts
  explicitly selected LM and synth files with different quantizations
  ([qvac-fabric-speech.cpp#462](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/462)). ACE-Step
  fit reports `coreml-memory-estimate-unavailable` when a Core ML sidecar is
  active ([qvac-fabric-speech.cpp#467](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/467)),
  which this package returns as an unsized fit.

## [0.12.0] - 2026-11-23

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

## [0.11.1] - 2026-11-23

### Fixed

- The platform packages (`@qvac/audiogen-ggml-<host>`) now declare the matching
  `@qvac/fabric-<host>` as an optional peer dependency. Without it bare-link
  left the fabric runtime reference unresolved in a mobile application, and the
  addon failed to load on Android (`CANNOT_LOAD`) and iOS
  (`Library not loaded: @rpath/qvac__fabric-ios@0.bare`)
  ([#5902](https://github.com/tetherto/qvac/pull/5902)).

## [0.11.0] - 2026-11-18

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


- Require `inference-addon-cpp` 1.6.0 for the shared runtime-stat value type
  ([#5812](https://github.com/tetherto/qvac/pull/5812)).

- Share the `@qvac/fabric` runtime and backend loader, retaining addon-local
  speech engines built against its headers
  ([#5808](https://github.com/tetherto/qvac/pull/5808)).

- Build the bundled speech engine from the source published as
  `speech-cpp` `2026-11-18` (`5e1e4d34`).

### Fixed

- `encode()` / `encodePcm()` release every bare-ffmpeg object they create for
  compressed formats, including when an encode fails. Before this, each encode
  kept the input PCM, the encoded output and the native FFmpeg state in memory
  for the life of the process
  ([#5610](https://github.com/tetherto/qvac/pull/5610)).

## [0.10.1] - 2026-11-10

### Added

- ACE-Step `backend`, `lmBackend`, and `dumpStagesDir` controls, with matching
  backend selection in `assessFit()` and opt-in WebGPU source builds.
- Apple Core ML VAE/conditioner support and MiniMax `coremlConditionerPath`
  for generation and preflight; MiniMax Core ML memory projections remain `unknown`.

### Fixed

- ACE-Step `normalizeLoudness: false` returns the engine's raw output. The
  addon rescaled every non-edit result to a 0.9 peak whatever the option said,
  so the flag only switched off the engine's percentile pass. Samples the VAE
  leaves outside `[-1, 1]` now saturate at int16 full scale on that path.
- ACE-Step lego stems keep their mix gain relative to the source; the same
  rescale raised or lowered each stem to a 0.9 peak.
- Include independent LM device pools in `assessFit()` when the primary
  pipeline runs on CPU, counting the host peak once.

## [0.10.0] - 2026-11-05

### Breaking

- `assessFit` returns `{ status, devices, stats }`: each device the pipeline
  uses, then the host CPU. `status` is `fits`, `does-not-fit` or `unknown`. An
  unreadable model or an invalid request rejects
  ([#5474](https://github.com/tetherto/qvac/pull/5474)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5474](https://github.com/tetherto/qvac/pull/5474)).

### Changed

- Update the native ACE-Step dependency and reject unusable automatic GPU backends.

- Update the shared `speech-cpp` native dependency to `2026-10-29`
  ([#5420](https://github.com/tetherto/qvac/pull/5420),
  [#5447](https://github.com/tetherto/qvac/pull/5447)).
- Update the shared `speech-cpp` native dependency to `2026-11-03`
  ([registry #474](https://github.com/tetherto/qvac-registry-vcpkg/pull/474)).
- `assessFit` names the device and each stage's device by its ggml device name
  (`CPU`, `CUDA0`, `MTL0`, `GPUOpenCL`), counts Android's OpenCL GPU as sharing
  host memory, and gives a device that reports no memory of its own the
  host's free and total figures
  ([#5447](https://github.com/tetherto/qvac/pull/5447)).

## [0.9.1] - 2026-10-28

### Added

- Expose the full MiniMax Core ML runtime through `coremlProfileDir` and
  `coremlComputeUnits` on macOS 15+, with four explicit Apple device policies.
  The compiled profile stays resident across generations. Native generation
  keeps its existing behavior when these options are absent
  ([#5389](https://github.com/tetherto/qvac/pull/5389)).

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

## [0.9.0] - 2026-10-23

### Added

- Bounded FuzzTest coverage for the JS-adapter number parsers
  (`parseInteger`, `parseFloat`, `checkedInteger`, `checkedFloat`)
  ([#4606](https://github.com/tetherto/qvac/pull/4606)). Linux C++ CI runs the
  suite after the native build's caches are saved; this addon has no
  addon-level C++ unit tests yet. The parsers compile without audiogen-cpp, so
  ASan and LeakSanitizer stay at full strength. No public addon API changes.

### Changed

- Align the shared native `speech-cpp` source pin to `2026-10-20#1` across
  the speech addons so they use the same source revision
  ([#5062](https://github.com/tetherto/qvac/pull/5062),
  [#5194](https://github.com/tetherto/qvac/pull/5194),
  [#5245](https://github.com/tetherto/qvac/pull/5245)).
- Move the shared native `speech-cpp` source pin to `2026-10-23#2` across
  the speech addons so they use the same source revision
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).

### Fixed

- Adreno GPUs (Android, OpenCL): q8_0 matrix products whose sums exceed
  the fp16 range no longer come back as infinity, and attention over 32 or
  more tokens with unpadded lengths is computed correctly. The shared native
  `ggml-speech` moves to `2026-10-23` across the speech addons
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).

## [0.8.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = assessFit(request)` to `const fit = await assessFit(request)`.

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5065](https://github.com/tetherto/qvac/pull/5065)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.
- `speech-cpp` is pinned to `2026-10-12` port-version 1, the registry
  revision that ships the merged MOSS CUDA/Vulkan backend source, the same
  pin as the other speech addons ([#5001](https://github.com/tetherto/qvac/pull/5001)).

### Fixed

- The linux-x64 prebuild ships the CUDA backend again, next to Vulkan and
  the CPU variants; releases 0.5.0 to 0.7.0 left it out. Where the NVIDIA
  driver and the CUDA 13 runtime libraries (cudart, cuBLAS) resolve, GPU
  requests run on CUDA instead of Vulkan; other hosts keep Vulkan or CPU
  ([#4985](https://github.com/tetherto/qvac/pull/4985)).

## [0.7.0] - 2026-10-14

### Breaking

- `binding.js` is now `module.exports = require('#host-addon')`, a specifier
  the Bare module lexer can follow, so `bare-pack` bundles an app that
  requires `@qvac/audiogen-ggml`. `#host-addon` maps each host to its platform
  package alone, with no fallback.
- The meta package is no longer an addon. Each platform package is an ordinary
  one: its module is built as `qvac__audiogen-ggml-<suffix>` (every iOS host
  shares `ios`) and sits at `prebuilds/<host>/qvac__audiogen-ggml-<suffix>.bare`,
  with its ggml backends in `prebuilds/<host>/qvac__audiogen-ggml-<suffix>/`.
- The addon finds its ggml backends itself, next to the loaded module. An
  explicit `backendsDir` is now scanned as given rather than as a prebuilds
  root under which `<host>/<module>` is appended. `resolveBackendsDir()` and
  `lib/backends.js` are removed.
- A source build is loadable once `npm run link:platform` (part of
  `build:native`) stages it as the host's platform package in `node_modules/`.

## [0.6.1] - 2026-10-13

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

## [0.6.0] - 2026-10-09

### Added

- `assessFit({ engine: 'minimax', ... })` projects a MiniMax-Music3 model pair
  on desktop builds instead of returning `unsupported-engine`. It reads GGUF
  metadata only, takes `device`, `maxFrames` or `durationSeconds`, and
  `promptTokens`, and reports `lm`, `depth`, `cond`, `dit` and `vocoder` rows.
- Engine options and results that the speech fabric's audiogen engines already
  provided but the addon did not expose:
  - ACE-Step generation metadata: a run reports what it rendered on the PCM
    item and as `stats.metadata` — the caption and lyrics (LM-composed
    under Simple Mode / Query Rewriting), `bpm`, `keyscale`, `beatsPerBar` (the
    time-signature numerator), `vocalLanguage`, `codeFrames`, the `seed` it
    used (so an unseeded take or edit can be replayed), and `qualityReport`
    with `computeQualityScore`.
  - ACE-Step per-run `inferenceSteps` and `shift` on `run()` and on an edit
    session's `run()`; both used to be fixed at load time.
  - Edit sessions: `run()` takes a timbre `referenceAudio`, the `vocalLanguage`
    / `bpm` / `keyscale` / `timesignature` / `augmentCaptionWithMetadata`
    prompt metadata, and the Repaint DCW controls (`dcwEnabled`, `dcwScaler`,
    `dcwHighScaler`). The engine read all of them; only the seed reached it.
  - `understand()` reports the `seed` the LM decode used.
  - MiniMax-Music3: the engine's stage timings (`arMs`, `conditionMs`,
    `flowMs`, `vocoderMs`) and `emittedFrames` in the stats, and
    `config.device: 'gpu'` to fail `load()` instead of falling back to the CPU
    when no GPU is usable.

### Changed

- Raise the `speech-cpp` floor to `2026-10-07#2` and the `ggml-speech` floor to
  `2026-10-07#1`, keeping the speech packages on one engine stack. The new
  revisions add MOSS transcription memory fit and ggml memory queries that this
  package does not use, so published behavior is unchanged.
- Raise the `speech-cpp` floor to `2026-10-07` for the MiniMax-Music3 memory
  fit. Generation is unchanged.
- Raise the `speech-cpp` and `ggml-speech` floors to `2026-10-06`. Same models,
  same backends, no API change; ACE-Step and MiniMax-Music3 output is
  unchanged.
- Raise the `ggml-speech` floor to `2026-10-02`. The speech ggml now includes
  the ggml changes of the QVAC LLM stack, so both build from the same backend
  code. Same models, same backends, no API change.
- Raise the `speech-cpp` floor to `2026-10-01` and the `ggml-speech` floor to
  `2026-09-30#1`. MiniMax-Music3 generates faster on CUDA and Vulkan: a
  2-minute f16 song on an RTX 5090 takes about 74 s on CUDA (was 102 s) and
  84 s on Vulkan (was 105 s). CUDA decoding now keeps f32 activations, matching
  the CPU on 99.7% of tokens.
- ACE-Step `config.inferenceSteps` must be an integer from 0 to 1000 and
  `config.shift` must be non-negative, the same rules as the new per-run
  values; out-of-range values used to load. The engine already read 0 and
  below as "auto".
- The ACE-Step options `run()` shares with edit runs are validated the same way
  on both: `seed` must be a safe integer, `bpm` a non-negative int32,
  `vocalLanguage` / `keyscale` / `timesignature` strings and the DCW scalers
  within the float32 range. The native parser range-checks `seed`, `bpm` and
  the DCW scalers before casting them.
- A positive `shift` too small for a float32 is rejected instead of rounding to
  0 and silently selecting the automatic shift.

### Fixed

- `understand()` no longer repeats the previous run's `lyricsScore` in its
  stats after a `generateLrc` generation.
- Raise the `ggml-speech` floor to `2026-09-30`. On Metal, `assessFit` no longer
  reports more free device memory than total once the process has allocated
  past the GPU's recommended working set, which made a model that does not fit
  report `fits`. Generation is unchanged.

## [0.5.1] - 2026-09-29

### Fixed

- `assessFit` now resolves the backends directory the same way a load does
  (`prebuilds/<platform>-<arch>/<module>`), so a fit projection finds the ggml
  backend modules on the split-backend layouts (Linux, macOS, Android) instead
  of reporting `no-backend-device`.

### Changed

- Raise the `ggml-speech` floor to `2026-09-28` and the `speech-cpp` floor to
  `2026-09-25#1`. The OpenCL backend no longer crashes on Adreno GPUs when a
  buffer type is queried before the backend is initialized. Same models, same
  backends, no API change.

## [0.5.0] - 2026-09-25

### Changed

- Raise the `ggml-speech` floor to `2026-09-23` and the `speech-cpp` floor to
  `2026-09-23#1`. The speech ggml now tracks upstream ggml 0.20.2 (was 0.10.2),
  and its Vulkan backend no longer crashes on NVIDIA GPUs that report
  cooperative-matrix2 support when a matmul is asked for f32 precision. The
  ACE-Step memory-fit preflight now returns a verdict instead of aborting the
  process: it priced the VAE decode/encode windows through a graph scheduler
  that cannot place a metadata-only model's weights, so every ACE-Step model
  hit a ggml assertion on CPU and GPU alike. Generation itself is unchanged.
- Raise the `speech-cpp` floor to `2026-09-18`. MiniMax-Music3 generates faster
  with the model files you already have: the RVQ depth decoder keeps a K/V cache
  instead of recomputing its prefix on every codebook step, and the flow default
  is 20 steps instead of 30 (`inferenceSteps` still overrides it). On an AMD
  Strix Halo a 10 s track goes from 57.0 s to 39.1 s on Vulkan. Synth files
  re-converted with the new engine also quantize the depth decoder with the
  chosen tier, worth a further 2.6 s there.
- Raise the `speech-cpp` floor to `2026-09-16`, keeping the speech packages on
  one engine stack. Nothing in the window touches the audiogen engine, so
  published behavior is unchanged.

## [0.4.1] - 2026-09-16

### Changed

- Raise the `speech-cpp` floor to `2026-09-11`. The pinned engine adds an
  optional Apple-only Core ML sidecar for the ACE-Step VAE decoder
  (`AUDIOGEN_COREML`); the prebuilds keep it disabled, so published behavior
  is unchanged until a build opts in.

- The binding loader now verifies that `require.addon()` returned an AudioGen
  native binding before using it. If the result is the JavaScript package entry,
  loading falls through to `#host-addon`; the resolved platform package is
  validated as well, and the original lookup failure is retained as the error
  cause for clearer diagnostics. Without this the wrong module was returned
  verbatim and the first symptom was `createInstance is not a function` deep in
  a model load. Local source-build behaviour is unchanged.

### Fixed

- Mobile platform packages (`@qvac/audiogen-ggml-android-arm64`,
`@qvac/audiogen-ggml-ios`) are no longer `os`-filtered `optionalDependencies`
of the meta package. No build host ever reports a mobile `os`, so installers
could never select them during a cross-build and mobile bundles failed
verification with missing prebuilds. They now publish without install filters;
mobile applications declare the target's platform package as a direct
dependency pinned to the exact meta package version.


## [0.4.0] - 2026-09-11

### Added

- The published linux-x64 prebuild ships the CUDA backend again, next to
  Vulkan and the CPU variants: with the per-platform prebuild packages the
  CUDA module no longer pushes one npm tarball over the registry size limit.
  CUDA stays a runtime-loaded module — the engine prefers it over Vulkan only
  where the NVIDIA driver and the CUDA 13 runtime libraries (cudart, cuBLAS)
  resolve at load time; every other host keeps Vulkan or CPU. `npm run
  build:cuda` builds the same configuration from source.

- Extend opt-in CUDA builds (`ENABLE_CUDA=ON`) from linux-x64 to linux-arm64
  and win32-x64. CUDA, Vulkan, and CPU variants ship as runtime-loaded modules
  beside the addon, allowing hosts without an NVIDIA stack to fall back to
  Vulkan or CPU. Published linux-arm64 and win32-x64 prebuilds remain
  CUDA-free.
- `generateLrc` generation control: karaoke-style synchronized lyric
  timestamps in `stats.lrc` (standard LRC text) with an alignment confidence
  in `stats.lyricsScore`. Requires lyrics — explicit or Simple-Mode written —
  and `taskType: 'text2music'`.
- `computeQualityScore` generation control: the generated audio codes are
  teacher-forced back through the LM and `stats.qualityScore` reports a
  weighted `[0, 1]` match against the request (caption/lyrics PMI plus
  metadata recall) — made for generating a batch of takes and keeping the
  best. Requires `taskType: 'text2music'`.
- `rewriteQuery` generation control: the LM FORMAT pass rewrites the caption
  into a detailed musical description before synthesis, preserving the lyric
  content and filling unset metadata. Requires real `lyrics` and
  `taskType: 'text2music'`; mutually exclusive with `simpleMode`. Faithful
  rewriting needs the 1.7B LM.
- `understand()`: describe an audio clip through the reverse pipeline — the
  engine encodes the PCM, recovers the FSQ semantic codes, and the LM reports
  metadata and a caption. The description streams as an `understand` output
  item and is repeated on the terminal stats; the recovered `audioCodes` are
  reusable as a generation's `audioCodes` input.

### Changed

- Require `speech-cpp` port revision `2026-09-10` (one aligned stack across
  the speech packages), which adds the engine's ACE-Step LRC generation,
  audio understanding (reverse pipeline) and Query Rewriting (FORMAT pass) on
  top of the teacher-forced LM quality scoring, rejects `[Instrumental]`
  lyrics under Query Rewriting, and runs the ACE-Step LM on the GPU for every
  Vulkan device except ARM Mali. Floor `ggml-speech` at 2026-09-09#1 for
  hybrid CUDA modules on linux-arm64 and win32-x64, correct module-local
  timing initialization, tinyBLAS CPU acceleration on x86 Linux and Apple
  silicon, and CPU-variant modules on every linux-x64 build.

- **Per-platform prebuild packages.** `@qvac/audiogen-ggml` is now a meta
  package that ships the JavaScript wrapper only; native prebuilds install
  through `os`/`cpu` filtered `optionalDependencies`
  (`@qvac/audiogen-ggml-<platform>-<arch>`, iOS flavours grouped in
  `@qvac/audiogen-ggml-ios`), version-locked to the meta package. Breaking for
  the published file layout: `node_modules/@qvac/audiogen-ggml/prebuilds` no
  longer exists in npm installs — use the new `resolveBackendsDir()` export
  instead of hardcoding that path. Supported installers are npm 7+, pnpm, bun,
  and Yarn Berry; Yarn v1 and `--omit=optional` installs fail at require time
  with an error naming the missing platform package. A locally built
  `prebuilds/` directory keeps taking precedence, so source builds are
  unaffected.

## [0.3.3] - 2026-09-01

### Added

- Support the full `audioCoverStrength` range for `cover-nofsq`. Values below
  `1` follow the source for that fraction of the diffusion run and finish
  freely afterwards; `0.5` starts as a cover and diverges halfway.
- Multi-Track (lego) generation: `taskType: 'lego'` with a `track` option
  (one of the 12 ACE-Step layer names) generates a new isolated instrument
  layer that follows `sourceAudio` and returns only that stem. Requires the
  base DiT model.
- Optional `guidanceScale` generation control for DiT classifier-free
  guidance; `0` (the default) picks the loaded model's preset automatically.

### Changed

- Drop CUDA from the published linux-x64 prebuild so the npm tarball stays
  under the registry size limit. `useGPU: true` uses Vulkan on Linux. CUDA
  remains opt-in at build time via `ENABLE_CUDA=ON`.

- Raise the `speech-cpp` floor to 2026-08-31, which brings in the ACE-Step
  Multi-Track (lego) task and base-model guided sampling.
- Raise the `speech-cpp` floor further to 2026-09-01#2, which brings in
  ggml-speech 2026-09-02. The CUDA backend now skips, at registration, GPUs
  whose compute capability has no compiled code in the fatbin, so a
  `useGPU: true` run on such a card (Turing and older) falls back to Vulkan
  or CPU instead of failing at the first kernel launch. The CUDA fatbin
  now carries native code for every architecture the prebuilds target —
  Turing (7.5), Ampere (8.0, 8.6), Ada (8.9), Hopper (9.0) and Blackwell
  (12.0, 12.1) — with 8.0 PTX for anything newer, so Turing is supported
  again and Blackwell no longer pays a first-use JIT. The roll also brings
  the compute-buffer OOM handling and k-quant GET_ROWS fixes, and fixes two
  multi-GPU faults on a host that mixes supported and unsupported NVIDIA
  cards: backend initialisation no longer aborts when the unsupported card
  enumerates first, and a row-split buffer no longer allocates on the
  skipped card.

## [0.3.2] - 2026-09-01

### Added

- Report why a `useGPU: true` run resolved to the CPU. `stats.gpuFallbackReason`
  carries the engine's reason code for both ACE-Step and MiniMax, with
  `AUDIOGEN_GPU_FALLBACK_REASONS` and `audiogenGpuFallbackReason()` to name it.
- Simple Mode: `simpleMode: true` treats the caption as a short
  natural-language query and the LM composes the complete request before
  synthesis — a detailed caption, full lyrics, and every metadata field left
  unset. Leave `lyrics` unset for LM-written vocals or pass `'[Instrumental]'`
  for an instrumental song.
- `normalizeLoudness` generation control (default `true`): percentile loudness
  normalization of the generated audio matching the reference implementation;
  audio edits are never normalized.

### Changed

- Require `speech-cpp` port revision `2026-09-01`, which adds the engine's
  Simple Mode pipeline, LM progress and cancellation for both phases, and the
  output loudness normalization.

### Fixed

- Restore mobile (Android / iOS) support. The generated `index.js` carried
  `${exports.…}` interpolations that desynchronise `bare-module-lexer`, so
  `bare-pack` stopped discovering imports partway through the file and left
  `binding.js` out of the app bundle. Every on-device model load then failed
  with `MODULE_NOT_FOUND: Cannot find module './binding'`, even though the
  file ships in the tarball. The engine validation message and the registry
  path in `models.js` are now assembled without that construct, and package
  tests assert every relative `require` in the generated scripts stays
  visible to the bundler and that the construct never reappears.

## [0.3.1] - 2026-08-28

### Added

- CUDA GPU acceleration on linux x64: the prebuild now builds with
  `ENABLE_CUDA=ON` and bundles the CUDA backend alongside Vulkan and the
  per-arch CPU variants as runtime-loaded modules; `useGPU: true` prefers
  CUDA on NVIDIA hosts (ACE-Step and MiniMax-Music3). CUDA engages where the
  NVIDIA driver and CUDA 13 runtime libraries (cudart, cuBLAS) are present;
  on every other host the CUDA module is skipped and the addon behaves as
  before (Vulkan or CPU).
- Export `AUDIOGEN_BACKEND_NAMES`, `audiogenBackendName()` and the
  `AudiogenBackendName` type, so a consumer can name a `stats.backendId`
  without copying the code table out of this README.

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
  Pending compute state is unwound after the failure.

## [0.3.0] - 2026-08-27

### Added

- Add desktop CPU support for MiniMax-Music3 through local LM and synthesis
  GGUF files, with engine-specific validation, progress, cancellation, runtime
  statistics, and a skippable model-backed integration regression.
- Add desktop GPU support for MiniMax-Music3 via `config.useGPU`: the model
  pair runs on the first usable ggml GPU backend (CUDA, Vulkan, Metal) with
  CPU fallback, and `stats.backendDevice`/`backendId` report the backend
  actually in use.
- Opt-in CUDA GPU backend on Linux / Windows (NVIDIA). The new `ENABLE_CUDA`
  CMake option appends the `cuda` manifest feature, which pulls
  `speech-cpp[cuda]` and hence `ggml-speech[cuda]`. Off by default because it
  needs `nvcc` on the build host; at runtime only the NVIDIA driver is needed.
  CUDA is additive next to Vulkan, and the engine's validated-GPU preference
  selects CUDA when both backends are compiled in. Apple and Android are
  excluded, matching `speech-cpp`'s own `supports` expression, so every
  existing build resolves exactly as before.

### Changed

- Renamed engine repository references from `qvac-ext-lib-whisper.cpp` to
  `qvac-fabric-speech.cpp` in the package documentation, following the
  upstream repository rename. Old GitHub links keep working via redirect.

- Raise the `speech-cpp` floor to 2026-08-26, which brings in ggml-speech
  2026-08-26. This is the engine half of the MiniMax-Music3 GPU support above:
  MiniMax-Music3 now runs on Vulkan, and the Vulkan `im2col_3d` path handles
  work-group counts past the y-dimension limit. ACE-Step Vulkan generation is
  over 2x faster on AMD Strix Halo (RADV) through tiled `im2col`/`col2im`
  pipelines and a large-tile transpose copy, and CUDA transposed copies now
  cover every type and stay off strided destinations.
- On CUDA the ACE-Step language model now runs on the GPU instead of the CPU,
  by raising the `speech-cpp` floor further to 2026-08-26#1: the bundled ggml
  computes explicit-f32-precision matmuls in true f32 on CUDA, which removes
  the NaN risk for the LM's large activations and lifts its CPU-only
  placement.

### Fixed

- MiniMax-Music3 produced tonal noise instead of music, and a cancellation
  issued right at generation start could stall until the first progress
  event. Both are fixed by requiring `speech-cpp` `2026-08-24#2`.
- `cancel()` no longer hangs forever when the job it targets fails before
  the native engine starts; it now settles as soon as the run settles.
- Expose `binding.js` through the package `exports` map
  (`@qvac/audiogen-ggml/binding.js`), so mobile bundlers that resolve the
  native binding through exports can load the addon.

## [0.2.4] - 2026-08-20

### Changed

- Keep `@qvac/registry-client` as a `^0.6.1` development dependency for registry
  downloads. It is no longer an optional peer, so consumer installs are not
  asked to satisfy a registry-client peer range.

### Added

- Optional `augmentCaptionWithMetadata` generation control. When enabled,
  ACE-Step enriches its internal conditioning caption with BPM/tempo guidance,
  time signature, and key while preserving the original user caption in result
  metadata. The option defaults to `false`.
- Ordered ACE-Step audio editing through `gen.edit(source)`. Operations run in
  chain order and can be mixed or repeated. The source is interleaved stereo PCM
  at 48 kHz (`Float32Array` samples in `[-1, 1]`, or addon-output `Int16Array`).
- FlowEdit (`flowEdit()` / chained `.edit()`), turbo DiT only (`turbo-q4`,
  `turbo-q8`; `sft` is rejected before native dispatch):
  - `from` / `to`: current and target prompts (`caption`, optional `lyrics`;
    lyrics default to `[Instrumental]`)
  - `nMin` / `nMax`: active diffusion window in `[0, 1]` (defaults `0` / `1`)
  - `nAvg`: forward-noise samples averaged per active step (default `1`,
    minimum `1`)
- Repaint (`repaint()`):
  - `caption` / optional `lyrics` (lyrics default to `[Instrumental]`)
  - `start`: region start in seconds (required, `>= 0`, inside the source)
  - `end`: region end in seconds; omit to repaint through the source end
  - the selected range must stay inside the source duration and span at least
    one latent frame (`1/25` s)
  - `mode`: `conservative` | `balanced` | `aggressive` (default `balanced`)
  - `strength`: balanced-mode preservation in `[0, 1]` (default `0.5`)
- `run({ seed })` on the edit session seeds the first operation; each later
  operation uses `seed + index`.

## [0.2.3] - 2026-08-18

### Changed

- Raise the `speech-cpp` floor to 2026-08-18, which brings in ggml-speech
  2026-08-18. The update prevents unsupported wide OpenCL GEMV workgroups on
  Adreno devices and hardens padded DIAG_MASK_INF launches and diagnostics.

### Fixed

- Declare `bare-process` as a runtime dependency for the published benchmark
  runner and its shipped utilities.

## [0.2.2] - 2026-08-17

### Changed

- Raise the `speech-cpp` floor to 2026-08-17, which brings in
  ggml-speech 2026-08-17. The engine sources for this package are unchanged; the
  ggml update fixes an uncatchable abort in the OpenCL elementwise ops on a
  non-contiguous input and speeds up pad, small-M matmul and argmax dispatches
  on Adreno.

## [0.2.1] - 2026-08-14

### Breaking

- Treat `destroy()` as terminal. Replace `await gen.destroy(); await gen.load()`
  with a newly constructed `AudioGen` instance before calling `load()`.
- Remove internal integration tests, mobile tests, and test utilities from the
  published package.

### Added

- RTF (Real-Time Factor) benchmark for the ACE-Step engine, measuring
  generation time against rendered audio duration, plus cold-path latency,
  model load time and process RSS (average, peak, reclaimed after unload).
  Renders use a fixed seed and caption corpus so only the hardware varies.
- `npm run test:benchmark:rtf` benchmarks one (DiT variant, GPU) combination;
  `npm run test:benchmark:rtf:matrix` sweeps several in one process and keeps
  going when an entry fails. Both are configured through
  `QVAC_AUDIOGEN_GGML_BENCHMARK_*` environment variables.
- The same measurement runs on-device as `testRtfBenchmark`, reporting through
  the canonical `[PERF_REPORT_START]` log markers. Desktop and mobile share one
  implementation so their numbers stay comparable.
- `npm run download-models:registry:all` fetches every DiT variant, which a
  full sweep needs.
- `benchmarks/RTF-BENCHMARKS.md` documents the metrics and how to run a sweep;
  `benchmarks/manual-results/` accepts hand-authored records for backends CI
  cannot reach (CUDA, OpenCL).
- `@qvac/audiogen-ggml/test/benchmark-runner` subpath export, so the on-device
  harness can reach the shared benchmark implementation.
- Shared validation of a benchmark result: a non-positive RTF, a missing run, a
  run that rendered no audio, implausible memory or a mean RTF above
  `QVAC_AUDIOGEN_GGML_BENCHMARK_RTF_UPPER_BOUND` now throws before any artifact
  or log record is emitted, on both the desktop and the on-device lane.
- Reports carry the backend that actually executed. A GPU request that fell back
  to CPU is reported as CPU work, with the request preserved as
  `requested_backend` / `requested_execution_provider`.
- A `run-benchmarks` label makes a pull request run the benchmark matrix and
  render the findings table on the run summary. The table was previously
  reachable only from the manual sweep workflow.
- ACE-Step appears in the weekly cross-addon performance report. The aggregator
  can now fetch its own inputs with `--workflow` / `--runs`, folding the last six
  sweeps into one table instead of only reading a directory staged by the run it
  belongs to. Each row keeps the run id of the sweep it came from.
- Expose ACE-Step reference/source audio and cover task controls through the
  JavaScript API (`referenceAudio`, `sourceAudio`, `taskType`,
  `audioCoverStrength`, `coverNoiseStrength`) and forward them to audiogen-cpp.
- Validate ACE-Step GPU generation on Android with a strict mobile smoke test:
  `useGPU: true` must resolve to Vulkan or OpenCL and produce non-silent 48 kHz
  stereo audio. This covers Mali and Adreno devices without accepting a CPU
  fallback.
- Expose ACE-Step LM sampling controls, Haar DCW parameters, and optional frozen
  semantic codes through the JavaScript API for reproducible quality comparisons.
- Export structured AudioGen errors with a CommonJS-compatible error runtime and
  serialize overlapping runs through response settlement.
- Ship the model downloader as `qvac-audiogen-download-models`.

### Changed

- Bump `audiogen-cpp` to `2026-08-11` so native builds pick up cover-nofsq and
  reference-audio support from the official registry.
- Bump `audiogen-cpp` to `2026-08-10`, enabling official sampler-side Haar DCW
  by default and using the validated LM decoding policy on Metal and Vulkan.
- Cancel and settle active responses before unload or destroy, and reject native
  admission failures consistently.
- Exclude internal integration and mobile test utilities from the published
  package and include the downloader runtime dependency.

### Fixed

- On-device benchmark rows now honour their configuration. The mobile CI pushes
  the per-row settings to the device as a `qvacPerfConfig.txt` file, but nothing
  read it, so every Device Farm row silently measured the default `turbo-q4` on
  CPU regardless of the variant and provider it was scheduled for.
- A failed engine unload no longer reports the whole footprint as reclaimed
  memory. Reclaim is reported as unavailable and the engine is left undestroyed
  so the caller's cleanup still runs.
- A GPU request that fell back to CPU no longer disappears from the findings
  table. It keyed identically to a genuine CPU run on the same device and
  variant, so one of the two was dropped as a duplicate and the survivor could be
  the fallback wearing a plain `cpu` label. Rows now key on the requested backend
  as well and render as `cpu (requested vulkan)`.
- Mobile rows report the GitHub run id in the `Run` column. They previously
  carried the shared extractor's per-workflow `run_number`, which sat in the same
  column as the desktop run ids and could not be resolved to a run.

## [0.2.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - chore:
  test addon-cpp 1.3.3 across consumers

## [0.1.1] - 2026-08-03

### Changed

- Update `ggml-speech` dependency version to align with other packages that also depend on it.

## [0.1.0] - 2026-07-30

### Added

- Initial `@qvac/audiogen-ggml`: text-to-music generation addon (ggml backend)
  wrapping the ACE-Step engine from `audiogen-cpp`. Text prompt in, stereo
  48 kHz audio out.
- `AudioGen` class implementing the shared `@qvac/infer-base` contract —
  `load()`, `run(caption, opts)` returning a `QvacResponse` that streams
  progress ticks + the interleaved-Int16 PCM chunk and resolves with the run
  stats (`audioDurationMs`, `totalTimeMs`, `realTimeFactor`), plus `cancel()` /
  `unload()` / `destroy()`.
- Run stats report the *resolved* backend via `backendDevice` (0 = CPU, 1 = GPU)
  and `backendId` (0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL,
  99 = other), matching `@qvac/tts-ggml`. The GPU integration smoke asserts on
  them, so a `useGPU: true` run that silently falls back to the CPU now fails
  instead of passing; `QVAC_AUDIOGEN_GPU_SMOKE_RELAX=1` downgrades that to a
  warning. The smoke also checks the rendered audio is non-silent (peak/RMS) and
  close to the requested duration.
- Full ACE-Step pipeline (text-encoder → LM → DiT → Oobleck VAE) with optional
  `lyrics`, `vocalLanguage`, `bpm`, `keyscale`, `timesignature`, `duration` and
  `seed`.
- DiT selection: `models.js` manifest with the fixed text-encoder / LM / VAE
  stages plus a `ditVariant` enum (`turbo-q4` | `turbo-q8` | `sft`), and helpers
  to resolve registry paths / sources. `inferenceSteps` / `shift` auto-tune per
  DiT architecture (turbo vs sft) when unset.
- Optional GPU acceleration (Metal / Vulkan) via `useGPU`, with CPU
  fallback.
- Output peak-normalized to -0.9 dBFS before int16 conversion to avoid clipping.
- Multi-format output encoding via `AudioGen.encode(pcm, formats, opts)`: `pcm`
  and `wav` are dependency-free (pure JS); `flac`, `alac`, `aiff`, `caf`, `m4a`,
  `aac`, `opus`, `ogg`, `ac3`, `wma` and `mp2` are encoded with `bare-ffmpeg`
  (every encoder/muxer verified present in the vendored build). MP3 is not
  offered — that build ships no MP3 encoder. Accepts a single format or an array
  (one file per format, input order); each result carries `{ format, data,
  extension, mimeType }`. `OUTPUT_FORMATS` exports the allowed list.
