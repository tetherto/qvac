# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Core ML options on the engines whose Core ML stages run on tts-cpp's shared
  Core ML runtime (Supertonic, Parler, Chatterbox, Audio8, CosyVoice3,
  MOSS-Speech and MOSS-SoundEffect), as flat keys named like the LLM addon's:
  `coreml`, `coremlCache` and the advanced `coremlUse`, `coremlGenerate`,
  `coremlWait`, `coremlComputeUnits`, `coremlPrewarm`, `coremlStrictWaitMs`
  and `coremlMemoryBudgetBytes`, set in the constructor or `reload()`.
  `coreml: true` uses a prebuilt sidecar, or one generated earlier into
  `coremlCache` (or `QVAC_COREML_CACHE_DIR`), and generates a missing one
  there in the background; `coreml: false` keeps those stages on ggml,
  ignoring their prebuilt sidecars and writing nothing to the cache; unset
  uses only a prebuilt sidecar and generates nothing. Pocket, MOSS and
  Qwen3-TTS reject the keys.
- `getCoremlStatus()` and `coremlPrewarm(scope, wait)` instance methods.
  `unload()`, `reload()` and `destroy()` stop a prewarm that is still
  waiting and resolve once it has stopped, so its model is released first.
- Per-stage backend labels in the stats (`dacBackend`, `decoderBackend`,
  `s3genBackend`, `vocoderBackend`, `codecBackend`, `frontendBackend`,
  `f0Backend`, `hiftBackend`, `tokenizerBackend`, `ditBackend`, `vaeBackend`,
  `flowLmBackend`, `mimiBackend`: `ggml`, `coreml-*` or `mixed`) and
  `coremlPending`. Sentence streams merge differing labels into `mixed`.
- `assessFit()` takes the Core ML options and returns `coreml`: the route,
  and for a load it sized, the envelope, the verdicts and the memory reason
  for dropping Core ML. A prebuilt sidecar leaves the fit `unknown` with the
  route alone.

### Changed

- `coremlComputeUnits`, formerly Parler-only, applies to every engine that
  takes the Core ML options, and Parler's `coremlStrict` becomes an alias of
  `coremlUse: 'require'`.
- The engines that take the Core ML options no longer generate a sidecar
  because `QVAC_COREML_CACHE_DIR` is set: generation needs `coreml: true` (or
  `coremlGenerate: 'background'`). The variable still supplies the cache
  directory, and the warm-load hints kept there, when `coremlCache` is unset.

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

### Added

- The `qwen3-tts` engine (`TTSGgml.ENGINE_QWEN3_TTS`) runs the Qwen3-TTS
  Base, CustomVoice and VoiceDesign checkpoints from a talker GGUF and its
  projector GGUF (`files.qwen3TtsModel`, `files.qwen3TtsCodec`, or a
  `modelDir`). It clones from `referenceAudio` (with an optional
  `referenceText`), speaks a CustomVoice preset `voice`, or follows an
  `instruct` description, at construction, on `reload()` and per call; streams
  native 24 kHz PCM through `runStream()`, `runStreaming()` and
  `streamOutput: true`; reads `interleaveText`, `maxReferenceSeconds`,
  `repeatPenalty` and the shared sampling options; and runs its code predictor
  on Core ML from `files.qwen3TtsCoreml`, with `coremlStrict`, on an
  `@qvac/fabric` built with `MTMD_QWEN3TTS_COREML=ON` (the published 0.40.0
  is not, so there the predictor runs on ggml). See
  [Qwen3-TTS](docs/qwen3-tts.md).
- The addon now links `@qvac/fabric`'s libllama and libmtmd for Qwen3-TTS and
  needs one whose libmtmd has the Qwen3-TTS generation API (qvac-fabric
  12429.4.0 or later); configuring against an older one fails with a message
  naming the missing API.

### Changed

- `@qvac/fabric` dependency bumped `^0.39.0` -> `^0.40.0`, which carries
  `qvac-fabric` `12429.3.0` -> `12429.4.0`
  ([#6386](https://github.com/tetherto/qvac/pull/6386)) and the Qwen3-TTS
  generation API in libmtmd. Native code built against its headers needs the
  0.40 runtime, so every addon loaded in one process must resolve the same
  `@qvac/fabric` minor. The desktop platform packages and the mobile dev and
  peer dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.40.0` with it.
- The speech engines are built from `qvac-fabric` `ae1496bb` (was `cbba0e2e`).
- `referenceText`, `instruct`, per-call `voice`, `repeatPenalty`,
  `coremlStrict` and the sampling options are shared with `qwen3-tts`, so their
  errors on other engines name both owners (for example
  `referenceText is an audio8/qwen3-tts-only option`).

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
- TTS source installs no longer download the ASR addon. Desktop WER tests and
  benchmark quality checks use ASR built from the same checkout.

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
- The devDependency `@qvac/asr-ggml`, which the WER tests use, moves
  `^0.16.0` -> `^0.17.0`.
- This package needed no code change for the new fabric.
- The WER helper no longer names `@qvac/asr-ggml` in a literal `require`, so
  bare-pack keeps the desktop-only ASR addon out of mobile bundles.

### Fixed

- `exclusiveRun: true` now serializes every synthesis entry point (`run`,
  streaming `run`, `runStream`, `runStreaming` and `warmUp`) through one queue,
  and a request holds its slot until its response settles and the native job
  it dispatched has reported back. Before, the slot was released while
  synthesis was still running, and streaming used a separate queue.
- Streaming requests honour `signal`. An already-aborted signal rejects without
  native dispatch and leaves any request in flight running; an abort
  mid-stream fails the response with the signal's reason, cancels the chunk in
  flight and dispatches no further chunks. With sentence accumulation, the
  abort also stops reading the text stream and drops its buffered text.
  Without `exclusiveRun`, a request started while an abort is still cancelling
  waits to dispatch until the cancelled job has reported back, so the cancel
  and the cancelled job's late report cannot reach it, and a request aborted
  during that wait never starts its native job.
- `reload()` after `destroy()` rejects instead of creating a new native
  instance. Overlapping non-Pocket reloads run one after another, and a failed
  one leaves the model unloaded with the previous configuration restored, so a
  later `load()` uses it.
- The published package includes the test helpers its packaged integration
  and benchmark tests import (`test/utils/kvCacheMatrix.js` among them, and
  `test/benchmark/`).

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
  `TtsFitUnknownReason`: `compute-path-not-supported`,
  `coreml-memory-estimate-unavailable` or `measurement-failed`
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
  three ggml precision-call renames in-tree.
- The README is now a short overview in the structure shared by the speech
  packages, and its reference moved to `docs/` ([#6063](https://github.com/tetherto/qvac/pull/6063)): one guide per engine
  (`chatterbox.md`, `supertonic.md`, `parler.md`, `cosyvoice3.md`,
  `audio8.md`, `moss.md`, `moss-soundeffect.md`, `moss-speech.md`,
  `pocket-tts.md`, `lavasr.md`), plus `api.md`, `configuration.md`,
  `models.md`, `streaming.md`, `gpu-and-backends.md`, `assessing-fit.md`,
  `error-codes.md`, `examples.md`, `installation.md` and `development.md`.
  The model docs now list Audio8 in the registry download
  (`--group audio8`) and its native PCM streaming, and the Core ML table lists
  the CosyVoice3 sidecar stages.

## [0.17.2] - 2026-11-27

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
- The speech engine moves from `qvac-fabric-speech.cpp` `350031d` to
  `931b63be7` ([#5963](https://github.com/tetherto/qvac/pull/5963), [#6015](https://github.com/tetherto/qvac/pull/6015)).
  Chatterbox's Core ML sidecars load in the background, and a sentence runs a
  stage on Core ML only if it was ready when the sentence started
  ([qvac-fabric-speech.cpp#443](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/443)).
  Chatterbox multilingual voice cloning reuses one reference encoder and frees
  it after voice preparation
  ([qvac-fabric-speech.cpp#468](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/468)).
  Supertonic clears cancellation at the start of each request
  ([qvac-fabric-speech.cpp#463](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/463)), uploads
  its weights one tensor at a time and caps the default BLAS workers
  ([qvac-fabric-speech.cpp#465](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/465)).
- Audio8, Supertonic, MOSS TTS and MOSS SoundEffect fit report
  `coreml-memory-estimate-unavailable` when a Core ML sidecar is active
  ([qvac-fabric-speech.cpp#467](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/467)), which
  this package returns as an unsized fit.

## [0.17.1] - 2026-11-25

### Fixed

- Parler with a fixed `seed` reproduces its output bit for bit again on Linux
  CUDA when `streamChunkTokens` is set. The first call on a loaded model could
  differ from every later call by one step in a few samples of the first
  chunk: Fabric's fused CUDA kernels follow the graph buffer layout, and the
  DAC decoder inherited the layout an earlier, larger window had left behind
  ([qvac-fabric-speech.cpp#464](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/464)).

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

## [0.16.1] - 2026-11-23

### Fixed

- The platform packages (`@qvac/tts-ggml-<host>`) now declare the matching
  `@qvac/fabric-<host>` as an optional peer dependency. Without it bare-link
  left the fabric runtime reference unresolved in a mobile application, and the
  addon failed to load on Android (`CANNOT_LOAD`) and iOS
  (`Library not loaded: @rpath/qvac__fabric-ios@0.bare`)
  ([#5902](https://github.com/tetherto/qvac/pull/5902)).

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

- Build the bundled TTS engine from the source published as
  `speech-cpp` `2026-11-18`. MOSS-Speech keeps the language model and
  decoder loaded across replies when both fit on the GPU.

### Fixed

- The runtime stats tests build against `qvac-lib-inference-addon-cpp` 1.7.0,
  where a stat value can also hold a string. They use `RuntimeStatValue`, and
  the dependency floor is now `1.7.0`
  ([#5729](https://github.com/tetherto/qvac/pull/5729)).

## [0.15.1] - 2026-11-10

## [0.15.0] - 2026-11-05

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the device the load
  resolves to, then the host CPU. `status` is `fits`, `does-not-fit` or
  `unknown`. An unreadable model or an invalid request rejects
  ([#5472](https://github.com/tetherto/qvac/pull/5472)).
- The `assessFit` request takes no LavaSR paths
  ([#5472](https://github.com/tetherto/qvac/pull/5472)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5472](https://github.com/tetherto/qvac/pull/5472)).

### Added

- Pocket GPU selection and metadata-only memory preflight with an optional byte budget.
- Explicit native backend/device selection, opt-in WebGPU builds and stable accelerator stats.
- Independent MOSS text/audio sampling and configurable context/generation budgets.
- Parler decoder Core ML, compute-policy and strict/fallback controls.
- Supertonic precision, environment, in-memory voice tensors and callable warm-up.
- CosyVoice3 greedy decoding, forced token trajectories and owned speech-token output.

- Explicit LavaSR Core ML models and compute policies in the enhancer and
  denoiser options.
- Optional Chatterbox Turbo and Multilingual Core ML sidecars on Apple
  platforms for the S3Gen encoder, CFM estimator and HiFT vocoder, picked up
  next to the S3Gen GGUF. With `maxSentenceChars` set, S3Gen vocodes each
  sentence on the Neural Engine while T3 decodes the next on the GPU.

### Changed

- Update the shared `speech-cpp` native dependency to `2026-10-29`
  ([#5420](https://github.com/tetherto/qvac/pull/5420),
  [#5447](https://github.com/tetherto/qvac/pull/5447)).
- Update the shared `speech-cpp` native dependency to `2026-11-03`
  ([registry #474](https://github.com/tetherto/qvac-registry-vcpkg/pull/474)).
- `assessFit` names the device by its ggml device name (`CPU`, `CUDA0`,
  `MTL0`, `GPUOpenCL`), counts Android's OpenCL GPU as sharing host memory,
  and gives a device that reports no memory of its own the host's free and
  total figures ([#5447](https://github.com/tetherto/qvac/pull/5447)).

### Fixed

- Preserve the active TTS instance when an older overlapping reload fails.
- `runStream()` and `runStreaming()` stats keep `backendDevice`, `backendId`,
  `gpuUnsupported` and the LavaSR enhancer / denoiser backend fields from the
  last chunk that reported them, as they already did for `codecSidecarLoaded`
  and `codecOnCoreml`, so a chunked Audio8 run reports where it ran.

## [0.14.1] - 2026-10-28

### Changed

- Align the shared native `speech-cpp` source to `2026-10-27` across the speech
  addons ([#5397](https://github.com/tetherto/qvac/pull/5397)).
- Reuse MOSS-SoundEffect conditioning across diffusion steps and use supported
  Metal DiT FlashAttention. Memory preflight includes the request cache
  alongside retained scheduler scratch across requests
  ([#5397](https://github.com/tetherto/qvac/pull/5397)).
- Project only required MOSS Delay text-control logits on Metal
  ([#5368](https://github.com/tetherto/qvac/pull/5368)).
- Avoid duplicate reference encoding when MOSS-TTSD dialogue uses one recording
  ([#5368](https://github.com/tetherto/qvac/pull/5368)).
- Align TTSD prompts and reference level normalization with the native pipeline
  ([#5368](https://github.com/tetherto/qvac/pull/5368)).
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

### Added

- Core ML DAC sidecar for Parler-TTS on macOS and iOS: audio decoding runs
  on Core ML when a `<gguf stem minus quant tag>-dac.mlmodelc` sits beside
  the GGUF (`parler-mini-v1-q8_0.gguf` -> `parler-mini-v1-dac.mlmodelc`), and
  falls back to ggml otherwise. `PARLER_COREML_DISABLE` keeps it on ggml
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).

### Changed

- Audio8 streaming methods emit PCM as codec windows finish, with cancellation
  and no full-waveform replay.

- Align the shared native `speech-cpp` source pin to `2026-10-20#1` across
  the speech addons so they use the same source revision
  ([#5245](https://github.com/tetherto/qvac/pull/5245)).
- Move the shared native `speech-cpp` source pin to `2026-10-23#2` across
  the speech addons so they use the same source revision
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).
- Update the shared native `speech-cpp` source to `2026-10-19`, including
  optional CosyVoice3 Core ML sidecars on Apple platforms
  ([#5194](https://github.com/tetherto/qvac/pull/5194)). Re-export existing
  LM sidecars to include the cache feedback fix for consecutive predictions.
- Include native Pocket TTS Metal, CUDA, Vulkan and OpenCL support
  ([#5191](https://github.com/tetherto/qvac/pull/5191)). The Pocket
  JavaScript API continues to require CPU inference.
- The JavaScript wrapper is split into modules under `lib/`: engine ids and
  discovery, model-file normalization, per-engine configuration (`lib/engines/`),
  option validation, native parameter building, per-call fields, reload and
  sentence streaming ([#5174](https://github.com/tetherto/qvac/pull/5174)).
  `index.js` keeps the public `TTSGgml` class and its execution lifecycle; the
  public API, engine/file precedence, cancellation, exclusive execution and
  reload behaviour are unchanged.
- The wrapper's Pocket execution rules (completion barrier, cancellation drain,
  abort handling, lifecycle lock, reload), native event routing, the
  `exclusiveRun` response queue and the `getVoiceControls()` catalog mapping
  move to `lib/pocketLifecycle.js`, `lib/addonEvents.js`,
  `lib/exclusiveQueue.js` and `lib/voiceControls.js`
  ([#5211](https://github.com/tetherto/qvac/pull/5211)); `index.js` keeps the
  public API and the load / run / cancel / reload lifecycle. No behaviour
  change.
- `normalizeGgmlFiles` in `lib/modelFiles.js` is table-driven: one row per
  canonical model-file key lists its aliases in precedence order, so adding an
  alias is a one-line table change
  ([#5210](https://github.com/tetherto/qvac/pull/5210)). Alias precedence, the
  skipping of empty values and the normalized key set are unchanged.

### Fixed

- LavaSR denoising can use the Vulkan GPU on supported Android ARM Mali devices
  when GPU inference is enabled, instead of falling back to CPU
  ([#5062](https://github.com/tetherto/qvac/pull/5062)).
- Adreno GPUs (Android, OpenCL): q8_0 matrix products whose sums exceed
  the fp16 range no longer come back as infinity, and attention over 32 or
  more tokens with unpadded lengths is computed correctly. The shared native
  `ggml-speech` moves to `2026-10-23` across the speech addons
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).
- Parler-TTS reports an error instead of crashing when the model produces
  non-finite logits ([#5326](https://github.com/tetherto/qvac/pull/5326)).

## [0.13.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = TTSGgml.assessFit(request)` to `const fit = await TTSGgml.assessFit(request)`.

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5074](https://github.com/tetherto/qvac/pull/5074)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.
- `speech-cpp` is pinned to `2026-10-12` port-version 1, the registry
  revision that ships the merged MOSS CUDA/Vulkan backend source, the same
  pin as the other speech addons ([#5001](https://github.com/tetherto/qvac/pull/5001)).
- The registry baseline moves to `e31be272ecdf9f20970302ebf8a2943d47803001`
  so the pinned `speech-cpp` resolves the merged OpenMOSS source, and the
  MOSS README documents the strict desktop CUDA/Vulkan validation suites
  ([#5004](https://github.com/tetherto/qvac/pull/5004), [#5003](https://github.com/tetherto/qvac/pull/5003)).
- The published package includes the MOSS backend and GPU validation test
  helpers under `test/utils/` that those suites use ([#5003](https://github.com/tetherto/qvac/pull/5003)).

### Fixed

- The linux-x64 prebuild ships the CUDA backend again, next to Vulkan and
  the CPU variants; releases 0.10.0 to 0.12.0 left it out. Where the NVIDIA
  driver and the CUDA 13 runtime libraries (cudart, cuBLAS) resolve, GPU
  requests run on CUDA instead of Vulkan; other hosts keep Vulkan or CPU
  ([#4985](https://github.com/tetherto/qvac/pull/4985)).

## [0.12.0] - 2026-10-14

### Breaking

- `binding.js` is now `module.exports = require('#host-addon')`, a specifier
  the Bare module lexer can follow, so `bare-pack` bundles an app that
  requires `@qvac/tts-ggml`. `#host-addon` maps each host to its platform
  package alone, with no fallback.
- The meta package is no longer an addon. Each platform package is an ordinary
  one: its module is built as `qvac__tts-ggml-<suffix>` (every iOS host shares
  `ios`) and sits at `prebuilds/<host>/qvac__tts-ggml-<suffix>.bare`, with its
  ggml backends in `prebuilds/<host>/qvac__tts-ggml-<suffix>/`.
- The addon finds its ggml backends itself, next to the loaded module. An
  explicit `backendsDir` is now scanned as given rather than as a prebuilds
  root under which `<host>/<module>` is appended. `resolveBackendsDir()` and
  `lib/backends.js` are removed.
- A source build is loadable once `npm run link:platform` (part of
  `build:native`) stages it as the host's platform package in `node_modules/`.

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
- Update the shared `speech-cpp` pin to `2026-10-12` for CosyVoice3 CUDA LM flash
  attention and decode graph reuse, plus Vulkan flow attention with f16 K/V.
  Unsupported attention operations retain the regular-attention fallback.

- Raise the `speech-cpp` floor to `2026-10-09`. On macOS and iOS, MOSS,
  MOSS-TTSD, MOSS-SoundEffect and MOSS-Speech run one stage each on a Core ML
  sidecar staged next to the GGUF (see the README's Core ML sidecars on
  Apple); without one nothing changes. CosyVoice3 bf16 flow weights loaded on
  an ARM CPU are expanded to f32, which avoids a slow scalar path at twice the
  memory for those weights, and Audio8 with GPU offload on Adreno (OpenCL) no
  longer fails its strided key-cache copies.
- Pin `ggml-speech` to `2026-10-07#1` and `speech-cpp` to `2026-10-09`, the
  same versions as the other speech addons, instead of taking at least those
  versions.

## [0.11.0] - 2026-10-09

### Added

- Metadata-only `assessFit()` for MOSS-TTS and MOSS-TTSD, including reference
  encoding, batch or native streaming workloads, and host/device memory estimates.
  MOSS fit requests require both backbone and codec decoder paths.

- Metadata-only `assessFit()` for MOSS-SoundEffect, with required model path,
  prompt and duration, shared generation controls, and host/device memory estimates.

- MOSS-SoundEffect engine (`engine: 'moss-sfx'`, OpenMOSS MOSS-SoundEffect-v2):
  48 kHz sound effects of up to 30 seconds from a text description, from one
  GGUF (`files.mossSoundEffect`, or `moss-sfx-*.gguf` in `modelDir`). `run()`
  takes per-call `seconds`, `negativePrompt`, `steps`, `guidance` and `shift`;
  there is no streaming. Desktop, with a GPU recommended.
- MOSS-Speech engine (`engine: 'moss-speech'`, fnlp MOSS-Speech): answers a
  spoken question (`run({ audio, sampleRate })`, or a typed `input`) with a
  24 kHz spoken reply and its text (`data.text`), from a language-model GGUF
  plus a codec GGUF (`files.mossSpeechModel` / `files.mossSpeechCodec`, or
  `moss-speech-*.gguf` in `modelDir`). Per call: earlier turns in `messages`,
  `systemPrompt`, a reply voice (`replyVoice`), `maxReplySeconds`,
  `maxNewTokens`, `textReply` and sampling controls; there is no streaming.
  Desktop, with a GPU.
- Bounded FuzzTest coverage for the JS-adapter config string parsers
  (`parseIntString`, `parseFloatString`). Linux C++ CI runs the suite after
  unit tests. The parsers compile without tts-cpp, so ASan and LeakSanitizer
  stay at full strength. No public addon API changes.

### Changed

- Raise the `speech-cpp` floor to `2026-10-07#2` and the `ggml-speech` floor to
  `2026-10-07#1`, keeping the speech packages on one engine stack. The new
  revisions add MOSS transcription memory fit and ggml memory queries that this
  package does not use, so published behavior is unchanged.
- Raise the `speech-cpp` floor to `2026-10-07`. CosyVoice3 with GPU offload on
  Android (OpenCL on Adreno) no longer aborts in the language model's first
  step, which the `2026-10-06` `ggml-speech` floor would otherwise cause. Other
  engines are unchanged.
- Raise the `speech-cpp` floor to `2026-10-06#2`. Parler-TTS reuses its
  decode-step memory plan instead of rebuilding it before every step; output
  is unchanged.
- Raise the `speech-cpp` and `ggml-speech` floors to `2026-10-06`. Supertonic
  synthesis is unchanged on every backend this package builds.
- Raise the `ggml-speech` floor to `2026-10-02`. The speech ggml now includes
  the ggml changes of the QVAC LLM stack, so both build from the same backend
  code. Same models, same backends, no API change.
- Raise the `speech-cpp` floor to `2026-10-02#1`, the revision that ships the
  MOSS-SoundEffect and MOSS-Speech engines. It also runs Parler-TTS 1.6x to
  2.4x faster on the CPU backend (flash attention over the KV cache, a
  multi-threaded GELU, and on macOS/iOS the codec's convolutions on
  Accelerate) and keeps the Audio8 Core ML codec on the Neural Engine. Same
  models, same API.
- Audio8 is faster on Apple silicon: its language model's projections are
  fused at load (1.24-1.28x end to end on Metal on an M3 Ultra, 1.04-1.06x
  on an M4), and the Core ML codec now synthesises during generation rather
  than after it (1.36-1.42x on an M3 Ultra, 1.06-1.16x on an M4). Output is
  unchanged on Metal. With several Vulkan adapters, Audio8 now runs on a
  discrete GPU rather than on the first adapter listed, which on a desktop
  with an integrated GPU was the iGPU.
- `bare-subprocess` and `brittle` are now development dependencies, so
  installing the package installs neither. The streaming examples play audio
  live only when `bare-subprocess` is installed (`npm install bare-subprocess`);
  without it they print that hint and log the chunks without playing them. The
  published integration tests need `brittle` from the app that runs them, as
  the mobile test app already provides.

### Fixed

- MOSS-Speech calls that omit `maxNewTokens` use the remaining model context
  after the prompt instead of an implicit 1000-token reply budget.
- Raise the `ggml-speech` floor to `2026-09-30`. On Metal, `assessFit` no longer
  reports more free device memory than total once the process has allocated
  past the GPU's recommended working set, which made a model that does not fit
  report `fits`. Synthesis is unchanged.
- Audio8 with `useGPU: true` no longer aborts on Snapdragon 8 Elite (Adreno
  830) phones: its KV-cache write no longer needs a strided copy, which the
  OpenCL backend could not run there.

## [0.10.1] - 2026-09-29

### Fixed

- Raise the `speech-cpp` floor to `2026-09-28`. `assessFit` on a Supertonic,
  Chatterbox or CosyVoice voice no longer aborts the process on hosts whose GPU
  does not run the whole graph; the projection is priced on the primary backend
  and returns a verdict. Synthesis is unchanged.
- `assessFit` now resolves the backends directory the same way a load does
  (`prebuilds/<platform>-<arch>/<module>`), so a fit projection finds the ggml
  backend modules on the split-backend layouts (Linux, macOS, Android) instead
  of reporting `no-backend-device` or measuring against whatever an earlier
  load happened to leave in the process.

### Changed

- Raise the `ggml-speech` floor to `2026-09-28` and the `speech-cpp` floor to
  `2026-09-25#1`. The OpenCL backend no longer crashes on Adreno GPUs when a
  buffer type is queried before the backend is initialized. Same models, same
  backends, no API change.

## [0.10.0] - 2026-09-25

### Added

- Native Pocket TTS with converted FlowLM/Mimi bundles, prepared voices or
  reference-WAV conditioning, and native audio streaming through the addon
  run, runStream and runStreaming APIs. Supports explicit flow-sampling steps;
  four steps are recommended for the observed one-step speech artifact.

- Apple Core ML (Neural Engine) sidecars on the macOS / iOS builds, for the
  Supertonic vocoder and the Audio8 codec. Presence-driven: a stage runs on a
  compiled `.mlmodelc` staged next to its model file and falls back to ggml
  when it is absent, so existing model directories are unaffected. On an
  Apple M4 the Supertonic vocoder is 1.6-2.9x faster than on Metal; on
  workstation-class GPUs Metal still wins, so sidecars are staged per
  deployment. `q4_0` models keep the ggml vocoder.
- **CosyVoice3 weight tiers in the README.** The model-directory layout now
  names the flow (`f16` / `bf16` / `q8_0` / `q4_0`) and HiFT (`f16`) tiers the
  engine accepts beside `f32`, and which one is fastest on each backend.
  Component resolution goes by filename prefix and does not rank
  quantizations, so stage one file per component or name it explicitly.
- **Audio8 Core ML runtime stats.** `codecSidecarLoaded` reports whether the
  codec sidecar remains attached; `codecOnCoreml` reports whether the last
  synthesis used it. Both flags survive streaming as the last reported chunk
  value, reset on unload, and ignore results from an engine replaced by reload.
- MOSS engine (`engine: 'moss'`, OpenMOSS MOSS-TTS v1.5 Delay): 24 kHz
  synthesis from a backbone and the two codec halves (`files.mossBackbone`,
  `files.mossCodecDecoder`, and `files.mossCodecEncoder` to clone a voice from
  `referenceAudio`), auto-detected from `modelDir`. `streamChunkTokens > 0`
  streams fixed-size chunks of codec frames (12.5 per second) while the
  backbone is still generating. `durationTokens` sets a target length,
  `[pause Ns]` markers and inline Pinyin / IPA steer the speech, and
  `dialogueReferences` (one 24 kHz recording per speaker, with the text opening
  with their transcripts) drives MOSS-TTSD multi-speaker dialogue on the
  `moss-ttsd-*.gguf` backbone. Desktop only: the backbones have 8B parameters.
- Engine options, results and library queries that tts-cpp already provided
  but the addon did not expose:
  - Chatterbox: `nPredict` (the per-call speech-token cap, previously fixed at
    1000 tokens, about 40 s), `maxSentenceChars` / `crossfadeMs` sentence
    auto-split, `batchCfmSteps` for batch synthesis (`cfmSteps` keeps driving
    native streaming), `streamLeftContextTokens` for bounded per-chunk cost on
    long streams, `temperature` / `topK` / `topP` / `repeatPenalty` sampling, and
    the multilingual `exaggeration` / `cfgWeight` / `minP` controls. Stats gain
    `t3Ms`, `s3genMs` and `t3Tokens`.
  - Supertonic: native chunk streaming (`streamChunkTokens`,
    `streamFirstChunkTokens`, `streamChunkTolerancePct`, `streamMinChunkTokens`),
    which the constructor used to reject; external voices through
    `voiceJsonPath`; `prewarmText`; and `vulkanDevice`. Native streaming is
    rejected together with the LavaSR enhancer or denoiser.
  - CosyVoice3: per-call `instruct` on `run()` / `runStream()` /
    `runStreaming()`; `files.cosyvoiceVocab` / `cosyvoiceMerges` /
    `cosyvoiceVoiceModel` to point at the text frontend and a baked voice outside
    the model dir; `vulkanDevice`; `flowCutPrompt`; and the engine's per-stage
    timings and work counters in the stats.
  - Audio8: the engine's per-stage timings in the stats.
  - LavaSR denoiser: runs on the GPU when the engine does (it was always on the
    scalar CPU core), and reports `denoiserBackendDevice` / `denoiserBackendId`.
    The enhancer follows `vulkanDevice` on Supertonic and CosyVoice3.
  - `TTSGgml.getVoiceControls()`: tts-cpp's emotion / pace vocabulary and each
    engine's supported subset, without loading a model.
  - ggml log lines (backend selection, device enumeration) reach the JS logger
    through tts-cpp's `tts_cpp_log_set` instead of stderr. Engine diagnostics
    that tts-cpp still prints straight to stderr are unaffected.

### Fixed

- Include the standalone Pocket BareKit worklet in published packages and
  guard shared mobile runners against imports that break after concatenation.

### Changed

- Release the loaded Pocket model before activating its replacement on reload,
  avoiding two live model allocations. Failed activation leaves the instance
  unloaded with its last successful configuration available for `load()`.
- Expose optional firstAudioMs stats and chunkIndex/isLast output metadata;
  preserve first-audio latency during streaming aggregation.
- Include the Pocket CPU planner and EOS-tail fixes from the speech dependencies.
- Resolve Pocket CPU memory planning through the dynamically loaded backend,
  fixing unresolved `ggml_graph_plan` imports in Linux and Android prebuilds.
- Raise the `ggml-speech` floor to `2026-09-23` and the `speech-cpp` floor to
  `2026-09-24` for the MOSS engine above. The speech ggml now tracks upstream
  ggml 0.20.2 (was 0.10.2),
  and its Vulkan backend no longer crashes during CosyVoice3 GPU synthesis on
  NVIDIA GPUs that report cooperative-matrix2 support. The pinned engine also
  brings the MOSS engine above, and Parler and Audio8 now accept a weightless
  fit-measure model that carries no vocabulary, which a memory-fit measurement
  never needs; loading a real model is unchanged and still requires one.
  Existing CosyVoice3 and Supertonic models are unaffected, and there is no API
  change beyond the MOSS additions above.
- Raise the `speech-cpp` floor to `2026-09-21`, for the Core ML sidecars above
  and for a round of CosyVoice3 optimizations that needs no model change. On
  Metal, single-token LM decode runs one flash-attention op per layer instead
  of a masked matmul/softmax chain, and the DiT's grouped positional
  convolution collapses from 64 dispatches per Euler step to one batched
  im2col plus one batched matmul. On every backend the HiFT snake activations
  emit one fused op instead of about five, and the vocoder's host-side sine
  excitation is threaded across the `threads` option — the one vocoder cost a
  faster GPU does not shrink (59.7 → 34.7 ms on an M3 Ultra, byte-identical
  output). End to end that is 1.12x on an M3 Ultra, rising to 1.20x with an LM
  GGUF re-converted to the fused q/k/v layout, which the engine reads
  alongside the existing separate projections.
- Raise the `speech-cpp` floor to `2026-09-18`. Audio8 synthesis is faster on
  CUDA builds (the decode loop issues far fewer kernel launches per frame), and
  CosyVoice3 gains a `bf16` flow tier for AVX512-BF16 CPUs. Existing GGUFs keep
  working; the `bf16` tier needs re-converted flow files.
- Raise the `speech-cpp` floor to `2026-09-16`. CosyVoice3 synthesis is faster
  with no model change: on an AMD Strix Halo the reference-exact path gains
  1.3-1.4x on Vulkan and 1.6-1.8x on CPU, from flash-attention in the flow
  DiT and an LM KV cache that no longer re-copies itself each token. Existing
  CosyVoice3 GGUFs keep working; the engine's new quantized flow / f16 HiFT
  tiers require re-converted model files.

## [0.9.2] - 2026-09-16

### Fixed

- Mobile platform packages (`@qvac/tts-ggml-android-arm64`, `@qvac/tts-ggml-ios`)
are no longer `os`-filtered `optionalDependencies` of the meta package. No
build host ever reports a mobile `os`, so installers could never select them
during a cross-build and mobile bundles failed verification with missing
prebuilds. They now publish without install filters; mobile applications
declare the target's platform package as a direct dependency pinned to the
exact meta package version.

## [0.9.1] - 2026-09-15

This release repairs native binding resolution for the per-platform prebuild
layout introduced in 0.9.0. On hosts where the binding was resolved to the
wrong module, every model load failed; the loader now verifies what it was
handed instead of trusting it.

## Bug Fixes

### The addon loader no longer exports a non-binding

Since the 0.9.0 per-platform split this package ships no `prebuilds/` of its
own, so `require.addon()` is expected to miss and the real binding comes from
the `#host-addon` platform package. Some runtimes answer that call with this
package's own JavaScript entry — the `TTSGgml` class — rather than failing, and
`binding.js` returned it verbatim. Consumers then received a module with no
`createInstance`, the platform package was never consulted even though it was
installed and loadable, and the first visible symptom was an unrelated
`this._binding.createInstance is not a function` deep inside a model load, or a
`logging.module must have a setLogger(callback) function` rejection when a host
attached an addon logger. `binding.js` now treats anything without a
`createInstance` function as a miss and falls through to the platform package,
so a host that has the correct platform package installed loads normally.

When neither source yields the native binding, the failure is now reported at
the point of loading and names the cause: a missing platform package keeps the
existing message naming the exact `@qvac/tts-ggml-<host>` package to install,
and a platform package that resolves to something other than the binding
raises an error saying so instead of silently degrading.

## Pull Requests

- [#4485](https://github.com/tetherto/qvac/pull/4485) - fix: reject a non-binding from require.addon() and fall back to the platform package


## [0.9.0] - 2026-09-11

### Added

- The published linux-x64 prebuild ships the CUDA backend again, next to
  Vulkan and the CPU variants: with the per-platform prebuild packages the
  CUDA module no longer pushes one npm tarball over the registry size limit.
  CUDA stays a runtime-loaded module — it wins the GPU cascade only where the
  NVIDIA driver and the CUDA 13 runtime libraries (cudart, cuBLAS) resolve at
  load time; every other host keeps Vulkan or CPU. `npm run build:cuda`
  builds the same configuration from source.

- Opt-in CUDA builds (`ENABLE_CUDA=ON`) now work on win32-x64 and linux-arm64
  in addition to linux-x64. The CUDA backend ships as a runtime-loaded module
  (`.dll` on Windows, `.so` on Linux) next to the addon, so a CUDA-enabled
  build still loads on hosts without an NVIDIA stack and falls back to Vulkan
  or CPU. linux-arm64 targets Jetson Orin (8.7), Grace-Hopper (9.0) and
  GB10 / DGX Spark (12.1) natively, with 8.0 PTX for discrete Ampere+ cards.
  Published linux-arm64 and win32-x64 prebuilds are unchanged (Vulkan).

### Changed

- Raise the `speech-cpp` floor to 2026-09-10 (one aligned stack across the
  speech packages) and floor `ggml-speech` at 2026-09-09#1: fixes a Windows
  CUDA crash on engine unload and a stale backend-capability cache that could
  abort GPU synthesis after backend reloads, and brings in the fused speech
  ops and CUDA-graphs decode path. Supertonic reaches 2x+ real-time Vulkan
  synthesis for q8_0 and f16, runs one-graph duration and text encoders with
  the CFM loop's CFG batched along time, and keeps the fused graph path on
  CPU builds without a pointwise BLAS; CPU inference picks up tinyBLAS on
  x86 Linux and Apple silicon.

- **Per-platform prebuild packages.** `@qvac/tts-ggml` is now a meta package
  that ships the JavaScript wrapper only; native prebuilds install through
  `os`/`cpu` filtered `optionalDependencies` (`@qvac/tts-ggml-<platform>-<arch>`,
  iOS flavours grouped in `@qvac/tts-ggml-ios`), version-locked to the meta
  package. Breaking for the published file layout:
  `node_modules/@qvac/tts-ggml/prebuilds` no longer exists in npm installs —
  use the new `resolveBackendsDir()` export instead of hardcoding that path.
  Supported installers are npm 7+, pnpm, bun, and Yarn Berry; Yarn v1 and
  `--omit=optional` installs fail at require time with an error naming the
  missing platform package. A locally built `prebuilds/` directory keeps
  taking precedence, so source builds are unaffected.

## [0.8.1] - 2026-09-01

### Changed

- Drop CUDA from the published linux-x64 prebuild so the npm tarball stays
  under the registry size limit. `useGPU: true` uses Vulkan on Linux. CUDA
  remains opt-in at build time via `ENABLE_CUDA=ON`.

- Raise the `speech-cpp` floor to 2026-09-01#2, which brings in ggml-speech
  2026-09-02. The CUDA backend now skips, at registration, GPUs whose
  compute capability has no compiled code in the fatbin, so a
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

## [0.8.0] - 2026-08-28

### Added

- CUDA GPU acceleration on linux x64: the prebuild now bundles the CUDA
  backend alongside Vulkan as runtime-loaded modules, and `useGPU: true`
  prefers CUDA on NVIDIA hosts (all five engines). CUDA engages where the
  NVIDIA driver and CUDA 13 runtime libraries (cudart, cuBLAS) are present;
  on every other host the CUDA module is skipped and the addon behaves as
  before (Vulkan or CPU). `TTS_CPP_GPU_BACKEND` pins the backend on
  dual-backend hosts.

### Changed

- Renamed engine repository references from `qvac-ext-lib-whisper.cpp` to
  `qvac-fabric-speech.cpp` in the package documentation, following the
  upstream repository rename. Old GitHub links keep working via redirect.

- Raise the `speech-cpp` floor to 2026-08-28, which brings in ggml-speech
  2026-08-28. Unused IQ / Q1_0 / MXFP4 / NVFP4 and training Vulkan shader
  payloads are replaced with tiny no-ops so the published natives stay
  under the npm tarball size limit. CUDA fatbins keep Ampere and Ada
  (`80-virtual;86-real;89-real`) and drop Turing sm75 and Blackwell
  sm120/121.

- Raise the `speech-cpp` floor to 2026-08-26#1, aligning all speech addons
  (`asr-ggml`, `tts-ggml`, `audiogen-ggml`, `bci-whispercpp`) on the same
  port and ggml-speech cut. Relative to 2026-08-26 the bundled ggml computes
  explicit-f32-precision matmuls in true f32 on CUDA and adds CONCAT support
  for all scalar and quantized types. The earlier 2026-08-26 bump gave the
  engine CUDA paths for Chatterbox, Supertonic, Parler-TTS, CosyVoice3 and
  Audio8, built into the linux-x64 prebuild via the new `cuda` feature, and
  on the ggml side added Vulkan `im2col`/`col2im` tiling, CUDA kernels and
  launch guards for the `conv_transpose_1d`, `im2col` and `pad` paths, the
  CUDA transpose-copy strided-destination fix, and Adreno OpenCL launch
  validation with GEMV work-group limits.

### Fixed

- Vulkan device-loss and fence failures now return a graph-compute error
  instead of aborting the process or continuing with an unusable device.
  Pending compute state is unwound after the failure.

- Expose `binding.js` through the package `exports` map
  (`@qvac/tts-ggml/binding.js`), so mobile bundlers that resolve the native
  binding through exports can load the addon.

## [0.7.5] - 2026-08-20

### Changed

- Move `@qvac/registry-client` from a runtime dependency to a `^0.6.1`
  devDependency. Consumer installs no longer pull it (or a second `hyperdb`)
  through this addon; `download-models:registry` still works in a full
  package checkout.

## [0.7.4] - 2026-08-19

### Changed

- Keep `@qvac/asr-ggml` as a development dependency for desktop WER checks
  instead of shipping `@qvac/transcription-whispercpp` at runtime. Consumer
  installs no longer pull an unused ASR native addon.

## [0.7.3] - 2026-08-18

### Changed

- Raise the `speech-cpp` floor to 2026-08-18, which brings in ggml-speech
  2026-08-18. The update prevents unsupported wide OpenCL GEMV workgroups on
  Adreno devices and hardens padded DIAG_MASK_INF launches and diagnostics.

### Fixed

- Declare the runtime dependencies used by published examples, integration tests,
  mobile test support, and test utilities.

## [0.7.2] - 2026-08-18

### Fixed

- **Consumer installs dedupe hyperdb again.** `@qvac/registry-client` (a
  runtime dependency since 0.7.0, powering `download-models:registry`) is
  bumped from `^0.4.0` to `^0.6.1` so its transitive `hyperdb` rides the
  v6 line shared by the rest of the @qvac ecosystem. 0.7.0/0.7.1 installs
  resolved two hyperdb copies (4.x + 6.x), violating the SDK pod check
  single-copy invariant for shared P2P packages. The `QVACRegistryClient`
  surface the download script uses is unchanged.

### Added

- **CosyVoice3 zero-shot / cross-lingual voice cloning.** Setting
  `referenceAudio` now clones that recording's voice natively: the engine
  tokenizes it (speech_tokenizer_v3), extracts the CAM++ speaker embedding
  and prompt mel at `load()`, and replaces the baked default voice.
  `promptText` selects the mode per the upstream frontends — the verbatim
  transcript engages zero-shot, omitting it engages cross-lingual
  (timbre-only conditioning for a different target language). Requires the
  cloning add-on GGUFs (`cosyvoice3-s3tok-*.gguf` ~275 MB q8_0 / ~497 MB
  f16, `cosyvoice3-campplus-*.gguf` ~28 MB), auto-discovered under
  `files.cosyvoiceModelDir` or passed as `files.cosyvoiceS3tokModel` /
  `files.cosyvoiceCampplusModel`; they are needed only when cloning. Every
  bake failure (missing GGUFs, unreadable / non-finite audio, duration
  outside 0.5-30 s) rejects the load — there is no silent fallback to the
  baked voice. `instruct` composes with a cloned voice. Requires
  `speech-cpp` >= 2026-08-14.

## [0.7.1] - 2026-08-17

### Added

- **Audio8 OpenCL GPU offload (Android / Adreno).** `useGPU: true` /
  `nGpuLayers > 0` now engages the OpenCL backend for Audio8 on Qualcomm Adreno
  devices, which previously declined to CPU. Requires `speech-cpp` >=
  2026-08-17. On an Adreno 740 codec synthesis is 4.7-5.1x faster than CPU; the
  autoregressive loop is bound by host dispatch cost rather than by the GPU, so
  the end-to-end figure ranges 1.1x-2.3x depending on CPU core placement. At
  f32 the GPU reproduces the CPU code trajectory exactly, and the quantised
  tiers score the same WER on either backend.

## [0.7.0] - 2026-08-14

### Added

- **CosyVoice3 Vulkan GPU offload (Linux / Windows).** `useGPU: true` /
  `nGpuLayers > 0` now engages tts-cpp's Vulkan backend for CosyVoice3 on
  desktop hosts (previously a policy CPU fallback). Requires `tts-cpp` >=
  2026-08-12#1, which admits desktop Vulkan to the engine's validated-backend
  requirement with per-stage GPU parity gates (greedy LM trajectories are
  bit-identical to CPU on Vulkan, including q8_0 weights). Android keeps the
  Metal-or-OpenCL requirement, so Mali / Xclipse devices still decline to CPU.
- **CosyVoice3 Metal GPU offload (macOS / iOS).** `useGPU: true` /
  `nGpuLayers > 0` now engages tts-cpp's Metal backend for CosyVoice3 on Apple
  hosts (previously Android OpenCL/Adreno only; Metal hosts fell back to CPU).
  Requires `tts-cpp` >= 2026-08-12, which widens the engine's validated-backend
  allowlist to Metal + OpenCL with per-stage GPU parity gates.
- **Choosing a model guide.** README documents which specific GGUF / CosyVoice3
  directory to pick per use case (edge RTF, voice cloning, Indic, Chinese
  dialects, description-conditioned English), with a capability matrix and
  explicit guidance that Supertonic v1/v2 are not recommended for new
  integrations in favour of Supertonic 3.
- **LavaSR enhancer and denoiser support for Parler.** The LavaSR post-processing
  stages were previously rejected for the Parler engine; supplying
  `files.lavasrEnhancer` (or `enhancer.enhancerPath`) now bandwidth-extends
  Parler output to 48 kHz the same way it does for Chatterbox and Supertonic, and
  `files.lavasrDenoiser` cleans the signal before it (rate-preserving). Parler is
  natively 44.1 kHz, so enhancement buys spectral detail rather than raw
  bandwidth. Both stages are opt-in and default off, so existing Parler callers
  are unaffected. `response.stats.enhancerBackendDevice` /
  `enhancerBackendId` now report where the Parler enhancer ran, and
  `examples/parler-enhanced.js` demonstrates the batch path.
- **Enhanced Parler native chunk streaming.** With `streamChunkTokens > 0` the
  enhancer runs per chunk through the same overlap-reprocess streaming wrapper
  Chatterbox uses, so streamed chunks are enhanced seam-free at the cost of
  ~0.34 s of look-ahead latency. The denoiser stays batch-only and is rejected
  with streaming, as it is for Chatterbox.
- **CosyVoice3 engine.** Adds the Fun-CosyVoice3-0.5B native C++/ggml TTS engine
  to `@qvac/tts-ggml`: Qwen2.5 LM → DiT conditional-flow-matching → CausalHiFT
  vocoder (24 kHz), on CPU with opt-in Android OpenCL/Adreno GPU offload.
  Dialect / volume / style control via the `instruct` option; emotion and
  speaking rate use the cross-engine `emotion` / `pace` options below.
- **LavaSR enhancer + denoiser for CosyVoice3.** `files.lavasrEnhancer` /
  `enhancer` now bandwidth-extend CosyVoice3's native 24 kHz output to 48 kHz,
  on both batch synthesis and native chunk streaming (seam-free). The
  `files.lavasrDenoiser` / `denoiser` stage runs before it on the batch path.
  `enhancerBackendDevice` / `enhancerBackendId` are reported in runtime stats,
  matching the other engines.
- **Audio8 engine.** Fifth engine family under the same
  `TTSGgml` surface: a DualAR model (24-layer semantic transformer +
  4-layer acoustic head over 8 codebooks) with a DAC-style codec, native
  44.1 kHz, and CPU execution by default. Detection via `engine: 'audio8'`,
  `files.audio8Lm` / `files.audio8CodecDecoder`, or a `modelDir` containing
  `audio8-lm[-<quant>].gguf` (q8_0 > f16 > q4_0 > f32 within a role). It
  ships as three GGUFs rather than one because they have different
  lifetimes: the language model and the codec's synthesis half are needed
  for every synthesis, the codec's analysis half only to enrol a voice, so
  a text-only deployment can omit `files.audio8CodecEncoder` entirely.
- **Audio8 voice cloning, fully in-process.** `referenceAudio` plus
  `referenceText` (what the recording says) enrol a speaker; the codec's
  analysis half encodes the recording to codes inside the addon, with no
  Python side-car and no pre-baked profile. The transcript is required, not
  optional — the model conditions on it as the turn the reference answers,
  so a missing one degrades the clone silently. Both fields are also
  accepted **per call** (`run({ input, referenceAudio, referenceText })`,
  `runStream`/`runStreaming` options), and the engine caches the codes for
  the most recent reference, so repeating one across calls skips the
  encoder.
- **Audio8 desktop Vulkan support.** `config.useGPU: true` or
  `nGpuLayers: 99` now offloads the Audio8 language model and codec graphs to
  Vulkan on Linux and Windows. Text-only synthesis and voice cloning use the
  same selected backend; unavailable or unsupported GPU backends fall back to
  CPU and report that through `response.stats.gpuUnsupported`.
- **Audio8 sampling/generation knobs.** `temperature`, `topK`, `topP`,
  `maxFrames`, `greedy`, `seed`, `threads`, `config.outputSampleRate`
  (engine-side resample from the native 44.1 kHz), all optional with the
  engine's own defaults. Sampling is repetition-aware: a token repeated
  from the recent window is re-drawn under a narrower nucleus.
  `temperature`/`topK`/`topP`/`maxFrames` are now shared with Parler rather
  than Parler-only, so the "parler-only" rejection for those four names
  reads "parler/audio8-only". `response.stats.tokensPerSecond` counts codec
  frames per second on this engine, not characters per second.

### Changed

- **Unified emotion and pace across engines.** `emotion` and `pace` now mean the
  same thing on every engine that supports them, and are set the same way: the
  constructor and `reload()` on all of them, plus per call on Parler and
  CosyVoice3. The vocabulary is owned by tts-cpp and each engine declares the
  subset it supports, so an unsupported value throws naming that engine's set
  instead of being silently ignored. Parler keeps all 12 emotions and its
  existing behaviour is unchanged; CosyVoice3 gains `emotion` (anger, happy,
  neutral, sad), `pace`, and the per-call / `reload()` channels it did not have
  before; Supertonic gains `pace` (mapped onto its duration multiplier, relative
  to the model's own default, so `moderate` is a no-op). Supertonic conditions
  its engine at construction, so its `pace` belongs in the constructor or
  `reload({ pace })` and a per-call one throws instead of being dropped.

  `reload()` is atomic: a rejected configuration leaves the instance exactly as
  it was, so a later partial reload is never validated against values the
  caller never accepted.

  Breaking for CosyVoice3 callers: `instruct: { emotion }` and
  `instruct: { speed }` are removed in favour of the top-level `emotion` /
  `pace`, and the emotion value is spelled `anger`, not `angry`. `instruct`
  keeps `dialect` / `volume` / `style` and the raw-string escape hatch.
  CosyVoice3 is trained on one instruction per synthesis, so engaging two
  controls now throws instead of silently resolving by precedence.

  `speed` is unchanged: it remains the exact rate multiplier on Chatterbox and
  Supertonic.

  The vocabulary itself is owned by `tts-cpp` `2026-08-10#1`, already the
  package's floor.

### Fixed

- **Audio8 Vulkan synthesis crash with quantized models.** Requires
  `speech-cpp` >= `2026-08-12#1`, whose TTS feature keeps Metal-specific F32
  output precision scoped to Metal so Vulkan selects a valid matrix
  multiplication pipeline.
- **Public TypeScript and CommonJS API.** Audio chunks are now declared as
  their runtime `Int16Array` type, enhancer backend fields are included in
  `RuntimeStats`, invalid reload sample rates are rejected, and the package
  root exposes `QvacErrorAddonTTSGgml` and `ERR_CODES` to named import
  discovery.
- **Published registry downloader.** The model download command now ships its
  implementation and runtime registry client dependency.
- **Audio8 native reload raced synthesis.** The reload path wrote the model's
  configuration from the reload task while a running job read the reference
  voice out of it, and swapped the configuration and the engine under separate
  locks, so a job could pair one call's voice with the other call's engine.
  Synthesis now takes the engine and a configuration snapshot together under
  one lock and resolves the voice against that snapshot, and the reload
  publishes both in a single critical section.
- **Audio8 in-place native reload could mislabel the output rate.** The emitted
  sample rate is baked into the output handlers when the instance is created,
  so a `binding.reload()` that moved `outputSampleRate` left every later chunk
  tagged with the old rate. Such a reload is now rejected with an error that
  says to recreate the instance. `TTSGgml.reload()` is unaffected: it already
  recreates the instance, handlers included.
- **Audio8 `tokensPerSecond` changed unit under sentence streaming.** Batch
  synthesis reports codec frames per second, but `runStream()` / `runStreaming()`
  recomputed the figure from character count. Streamed frames are now
  aggregated and reported the same way batch does, and `generatedFrames` is
  carried through to `response.stats`.
- **Audio8 reload wrote sampling knobs before they were validated.** A value
  native would refuse (`NaN`, a negative `temperature`, `topP` outside
  `(0, 1]`) was already on the JS object by the time native saw it, leaving the
  two describing different samplers. The merged knobs are now checked with the
  merged voice, before either is written.
- **LavaSR enhancer on ARM Mali Vulkan.** Bumps `tts-cpp` to `2026-08-06`
  so GPU-enabled LavaSR enhancement uses the validated Vulkan path on supported
  Mali devices, including the Valhall-safe small-matrix workaround, while
  preserving existing backend behavior elsewhere.
- **iOS model loading.** CosyVoice3 and Parler-TTS now load their models within
  the default iOS app memory budget on CPU (map-in-place, mmap-backed weight
  loading plus CosyVoice3 sequential stage loading, via `tts-cpp` `2026-08-04`),
  so they no longer OOM on non-entitled devices. Output is byte-identical.
- **`denoiser` with a non-streaming token count.** The streaming engines start
  native chunk streaming on `streamChunkTokens > 0` alone, but an explicit
  `streamChunkTokens: 0` — or a `streamFirstChunkTokens` passed on its own —
  was still rejected as a streaming request and disabled the denoiser path.
- **Failed LavaSR load left CosyVoice3 half-loaded.** When the enhancer or
  denoiser GGUF failed to load, the engine stayed loaded behind it, so the model
  still reported itself as loaded and a retry became a no-op that silently
  synthesized unenhanced audio. It now unloads before rethrowing.
- **CosyVoice3 dropped `openclCacheDir`.** The option was accepted by the JS
  layer but never forwarded to the native engine, so the Android OpenCL/Adreno
  GPU path recompiled its kernels on every process instead of reusing the
  persistent cache. It now reaches `EngineOptions::opencl_cache_dir`.
- **CosyVoice3 `instruct` accepted malformed values.** A set-but-empty or null
  control (`{ dialect: '' }`, `{ dialect: null }`), an explicit `null`, an array,
  a non-object, or a non-plain object (e.g. a `Date`) silently degraded to
  zero-shot synthesis. These now throw: only `undefined` counts as omitted, the
  value must be a plain object, and controls are validated by own-property
  presence rather than truthiness.

### Changed

- Removed the ignored per-call `TTSRunInput.outputSampleRate`; configure output
  resampling on the model instead. Added the stable
  `@qvac/tts-ggml/text-stream-accumulator` helper subpath while retaining the
  existing deep path.
- **Parler streaming accepts `config.outputSampleRate` when the enhancer is
  active.** Parler natively streams at 44.1 kHz and rejected a different output
  rate while streaming, because the engine has no seam-free per-chunk resampler.
  With the enhancer active the requested rate is applied inside the enhancer's
  overlap windows, so the combination is now accepted; without the enhancer it is
  still rejected, with the error naming the enhancer as an option.
- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.
- **`outputSampleRate` with CosyVoice3 streaming.** Previously rejected for any
  non-native rate; it is now accepted while streaming when the LavaSR enhancer
  is active, because the enhancer resamples inside its overlap-reprocess window
  without introducing chunk seams.
- `tts-cpp` pin `2026-08-06` → `2026-08-07#1`, which ships the audio8 engine.
  No existing engine changes shape. The `ggml-speech` floor moves from
  `2026-08-04` to `2026-08-07` (Vulkan matmul src0 binding fix, OpenCL im2col
  rewrite).

### Pull Requests

- [#3446](https://github.com/tetherto/qvac/pull/3446) - QVAC-22652 feat[api]:
  add CosyVoice3 engine to @qvac/tts-ggml
- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers
- [#3692](https://github.com/tetherto/qvac/pull/3692) - consume the LavaSR ARM
  Mali Vulkan release
- [#3723](https://github.com/tetherto/qvac/pull/3723) - add the Audio8 TTS
  engine to @qvac/tts-ggml

## [0.6.2] - 2026-08-03

### Changed
- Optimize OpenCL GPU backend implementation (Android) for Parler-TTS model
- Update `ggml-speech` dependency version to align with other packages that also depend on it.
- Enable Parler-TTS Vulkan execution on ARM Mali Android devices when
  `config.useGPU: true` is requested, while preserving CPU fallback elsewhere.
- Add strict Parler GPU backend assertions on Apple and Android CI, including
  the Android Device Farm Mali run.

## [0.6.1] - 2026-07-30

### Fixed

- **Parler no longer fails on iOS with `parler: DAC decode failed`.** The DAC
  decoder's compute arena grew with the output length (~13.6 + 1.957 MiB per
  frame, unbounded), and streaming re-decoded the whole code prefix on every
  chunk, so a streamed utterance walked ~10 growing allocations up to 837 MiB.
  That is fatal on iOS, where Metal buffers are backed by `posix_memalign`, and
  invisible on macOS, which uses `vm_allocate`. Decoding is now windowed, so
  peak DAC memory is constant in output length and streaming is 2.2–2.5×
  faster. Audio is unchanged.

### Changed

- **Parler always samples.** `topK: 1` selects argmax decoding, which this model
  family cannot terminate — it collapses into a silence attractor after the
  first word, and end-of-sequence is gated on the first codebook emitting EOS as
  its argmax, so generation runs to `maxFrames` and yields a truncated utterance
  followed by silence. Such requests are now repaired to the model's sampled
  defaults (temperature 1.0, `topK` 50) with a warning on stderr. Use `seed` for
  reproducible output — a fixed seed is bit-reproducible.

## [0.6.0] - 2026-07-24

### Added

- **Parler-TTS engine (mini-v1 / large-v1 / indic) (QVAC-19261).** Third
  engine family under the same `TTSGgml` surface: description-conditioned
  TTS (Flan-T5 encoder → delay-pattern decoder → DAC codec, native
  44.1 kHz). Detection via `engine: 'parler'`,
  `files.parlerModel`, or a `modelDir` containing
  `parler-<mini|large|indic>[-vN][-<quant>].gguf` (mini > large > indic;
  q8_0 > q6_k > f16 > f32 within a variant). The indic variant covers 21
  Indic languages with script-native digit normalization.
- **Parler Metal GPU support (QVAC-21593).** `config.useGPU: true` /
  `nGpuLayers` offloads the Parler engine to Metal on Apple (~2.25x vs CPU
  on indic q8_0; decode flash-attention + fused QKV/heads + DAC phase-matmul);
  other backends fall back to CPU and the CPU output stays byte-identical.
  Adds CPU + Metal CI coverage across the published quant tiers.
- **Parler voice descriptions + emotion flag.** The voice is set either by
  a free-text `description` (alias `voiceDescription`) or by template
  fields — `voice`, `emotion`, `pitch`, `pace`, `expressivity`, `noise`,
  `reverb`, `quality` — rendered natively by tts-cpp's
  `build_description()` in the models' training-caption phrasing.
  `emotion` accepts the 12 trained styles (command, anger, narration,
  conversation, disgust, fear, happy, neutral, proper noun, news, sad,
  surprise; case-insensitive, invalid values error listing the set).
  Description and template fields are mutually exclusive at the same
  level; everything defaults to the models' recommended fallback caption,
  so Parler works with zero description configuration. Template fields
  are also accepted **per call** (`run({ input, emotion })`,
  `runStream`/`runStreaming` options) — the only engine with a per-call
  channel — merging over the constructor fields without a reload.
- **Parler sampling/generation knobs.** `temperature`, `topK`, `topP`,
  `maxFrames`, `minNewTokens`, `normalizeNumbers`, `seed`, `threads`,
  `config.outputSampleRate` (addon-side resample from the native
  44.1 kHz), all optional with the GGUF's generation defaults. Requires a
  `tts-cpp` pin that ships the parler engine (qvac-fabric-speech.cpp
  PR #92). New `examples/parler-tts.js`, integration/unit suites, C++
  config tests, and a `parler` model-download group (mini q8_0).

## [0.5.1] - 2026-07-21

### Changed

- Migrated the published JavaScript wrapper to generated TypeScript sources and added declarations for the supported `./text-chunker` and `./lib/textStreamAccumulator.js` subpath exports, while preserving the existing CommonJS runtime API.
- Desktop linux-arm64 prebuilds now ship per-arch ggml CPU variants (`tts-cpp` >= 2026-07-13#2, pulling `ggml-speech` 2026-07-14): the previous armv8-a-baseline build compiled out the ARM dotprod/fp16 kernels (chatterbox q4 CPU mean RTF 2.70 -> 2.28 on ubuntu-24.04-arm).
- Bumped the `tts-cpp` `version>=` floor from `2026-07-13#2` to `2026-07-13#3` (registry PR [tetherto/qvac-registry-vcpkg#253](https://github.com/tetherto/qvac-registry-vcpkg/pull/253)), which raises the `ggml-speech` floor to `2026-07-15` (`tetherto/qvac-ext-ggml` speech `d7e27ac7`, [#42](https://github.com/tetherto/qvac-ext-ggml/pull/42) — QVAC-21623 ggml-opencl Adreno FLASH_ATTN partial-KV NaN fix + q8_0 SOA `get_rows` + faster f16 GEMV/GEMM). `tts-cpp` source is unchanged (rebuild-only re-pin); the delta is OpenCL-only (non-Adreno / Vulkan / Metal / CPU byte-identical). Registry baseline unchanged.

### Added

- **Chatterbox S3Gen classifier-free-guidance rate (`cfgRate`) (QVAC-21908).**
  New optional `cfgRate` knob for the Chatterbox engine, surfacing the S3Gen
  CFG rate that was previously fixed to the model's GGUF-baked value. The S3Gen
  CFM diffusion loop normally runs a batched cond+uncond pass combined by this
  rate; passing `cfgRate: 0` makes it run **cond-only** (skips the uncond pass,
  roughly halving S3Gen compute at some quality cost), and a positive value
  overrides the model rate. Omit it to keep the model's baked rate (full
  backward compat); negative values are rejected at construction. Plumbed
  through `ChatterboxConfig::cfgRate` → `JSAdapter` → `EngineOptions::s3gen_cfg_rate`
  and exposed on the JS surface (`index.d.ts` `TTSGgmlOptions.cfgRate`), with
  C++ validation/mapping unit tests and a JS param-forwarding test. Requires the
  `tts-cpp` pin bump to `2026-07-13#1` (qvac-fabric-speech.cpp PR #88), which
  adds `EngineOptions::s3gen_cfg_rate` / `s3gen_synthesize_opts::cfg_rate`.
- **LavaSR enhancer GPU acceleration.** The 48 kHz bandwidth-extension enhancer
  now runs on the GPU when the model is constructed with the GPU enabled (the
  same `useGPU` / `nGpuLayers` config the engine uses) — Vulkan on Windows/Linux,
  Metal on macOS/iOS — and falls back to the CPU otherwise.
- **Enhancer backend surfaced in `runtimeStats()`.** Both the Chatterbox and
  Supertonic models now report `enhancerBackendDevice` (`-1` none / `0` CPU /
  `1` GPU) and `enhancerBackendId` (the ggml backend id, e.g. `3` for Vulkan),
  so hosts can confirm where the enhancer actually ran.
- **LavaSR enhancer + denoiser wiring in the shipped `test/utils` helpers.**
  `runChatterboxTTS` / `runSupertonicTTS` accept optional `lavasrEnhancerPath`
  and `lavasrDenoiserPath` that map to the addon's `files.lavasrEnhancer` (the
  LavaSR 48 kHz bandwidth-extension enhancer) and `files.lavasrDenoiser` (the
  UL-UNAS speech denoiser, which runs before the enhancer) — each path is the
  "on" switch for its stage, so an unset value leaves that stage off.
  `downloadModel.js` gains `ensureLavaSREnhancerGguf()` / `ensureLavaSRDenoiserGguf()`
  — which fetch their GGUF from the QVAC registry by default, with
  `LAVASR_ENHANCER_GGUF` / `LAVASR_DENOISER_GGUF` /
  `LAVASR_{ENHANCER,DENOISER}_REGISTRY_PATH` / locally-staged overrides — plus
  shared `normalizeEnhancer()` / `normalizeDenoiser()` helpers. The benchmark/CI
  enhancer and denoiser axes built on these utilities are documented in
  `benchmarks/RTF-BENCHMARKS.md`.
- **LavaSR enhancer quant tier in the shipped `test/utils` helpers.**
  `downloadModel.js` `ensureLavaSREnhancerGguf({ quant })` now resolves a per-tier
  enhancer GGUF — `f16` (default) / `f32` / `q8_0` — to its own on-disk file
  (`lavasr-enhancer.gguf` for the byte-stable `f16` default,
  `lavasr-enhancer-<tier>.gguf` otherwise) and registry path, with shared
  `normalizeEnhancerVariant()` / `enhancerVariantTag()` helpers. A published tier
  (`isEnhancerVariantPublished()` — `f16`/`f32` today) that fails to resolve is a
  real error the benchmark hard-fails on, matching the engine GGUF, while a
  not-yet-published tier soft-skips; the shared policy lives in
  `classifyEnhancerResolution()` / `classifyDenoiserResolution()`. The benchmark/CI
  enhancer quant axis built on these utilities is documented in
  `benchmarks/RTF-BENCHMARKS.md`.
- **LavaSR enhancer / denoiser on the mobile Device Farm benchmark.** The
  `integration-mobile-test-tts-ggml.yml` benchmark matrix now sweeps the fp16
  enhancer (CPU + GPU) and the denoiser (CPU) on supertonic + chatterbox for both
  Android and iOS. iOS resolves the GGUFs from the registry on-device; Android has
  no on-device network, so `scripts/generate-mobile-model-manifest.js` pre-signs
  the fp16 enhancer + denoiser and `scripts/generate-prestage-block.js` adb-pushes
  them into `<models>/lavasr/`, where `ensureLavaSREnhancerGguf` /
  `ensureLavaSRDenoiserGguf` (now scanning the Android prestage dirs) pick them up.
  The label and perf-report artifact name gain the `lavasr` / `denoise` tags so the
  new rows don't collide with the engine-only rows. CI-only; not shipped with the
  npm package.
- Opt-in `vulkanCacheDir` (Supertonic + `useGPU: true`): persists the Vulkan pipeline cache (`GGML_VK_PIPELINE_CACHE_DIR`) and pre-warms it at `load()` so the first-dispatch shader-compile cost is paid once per install, not on the first `run()`. Fully opt-in/non-breaking; Vulkan analogue of `openclCacheDir` (QVAC-21910, tetherto/qvac#3120).
- **Per-call cancellation via `AbortSignal` on `run()`.** `model.run({ input, signal })` now accepts an optional `AbortSignal`; when it aborts, `response.await()` rejects with the abort reason. An already-aborted signal rejects deterministically without dispatching the engine (no native interrupt) — the race-free way to cancel on fast hardware. Additive/non-breaking. Non-streaming `run()` only: **ignored when `streamOutput: true`** (and on `runStream` / `runStreaming`). (QVAC-22247, tetherto/qvac#3260)

### Changed

- Internal refactor to apply the team coding standards; no public API or behavior change.

## [0.5.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.4.2] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.4.1] - 2026-07-07

### Fixed

- **Chatterbox no longer crashes at load on Samsung S25 / Adreno GPU.** The
  multilingual model's quantized weights were uploaded to the OpenCL backend in
  partial pieces, which the backend read past and faulted on at model load.
  Quantized weights are now uploaded whole. Bumps the `tts-cpp` requirement to
  `2026-07-06`.
- **T3 (Chatterbox Turbo/MTL) now falls back to CPU per-op instead of aborting
  when the GPU backend can't run an op.** New shared `sched_dispatch` helper
  (mirroring the existing S3Gen/Supertonic pattern) walks the graph and only
  engages a `ggml_backend_sched` fallback when the primary backend can't run
  every op, so the happy-path direct-compute output is unchanged. S3Gen and
  Supertonic converge onto the same helper, which also fixes a Supertonic
  sched graph-reuse corruption bug on natural-sched backends (Adreno). Bumps
  the `tts-cpp` requirement to `2026-07-07`.

## [0.4.0] - 2026-07-03

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

### Added

- **Chatterbox MTL Chinese (`zh`) synthesis.** `config.language: 'zh'` is now
  accepted for the multilingual Chatterbox model. Chinese flows through the
  Cangjie (hanzi → code) tokenizer path, so it requires a `Cangjie5_TC` TSV
  supplied via `files.cangjieTsvPath` — when it is missing, `tts-cpp` throws a
  clear error at load instead of silently degrading. Bumps the `tts-cpp`
  requirement to `2026-07-03#0`, the registry port that adds `zh` to
  `mtl_tokenizer::supported_languages()` (qvac-fabric-speech.cpp PR #77).
  The multilingual integration suite replaces its previous `zh` rejection
  assertion with a real Chinese synthesis test (mirroring the Japanese/MeCab
  test), and `downloadModel.js` gains `ensureCangjieTsv()` to stage/convert the
  Cangjie5_TC table. The s3gen model downloads now pull the published q4_0
  GGUFs (`chatterbox-s3gen-q4_0.gguf` / `chatterbox-s3gen-mtl-q4_0.gguf`)
  instead of f16.

- **LavaSR neural speech enhancement.** Opt-in CPU/GGML post-processing that
  bandwidth-extends synthesized audio to **48 kHz** using the LavaSR Vocos
  enhancer (ConvNeXt backbone + ISTFT spec head), converted to a single GGUF.
  Enhancement is enabled simply by supplying the enhancer GGUF — there is no
  separate on/off flag:

  ```js
  new TTSGgml({
    engine: TTSGgml.ENGINE_SUPERTONIC,
    files: { supertonicModel, lavasrEnhancer: 'lavasr-enhancer.gguf' }
  })
  ```

  The path may instead be given via an `enhancer: { type: 'lavasr', enhancerPath }`
  block; an unknown `enhancer.type` is rejected so a typo can't silently disable
  enhancement. When active, `TTSOutputChunk.sampleRate` is `48000` for both
  engines. Convert the GGUF from the public LavaSRcpp ONNX release with
  `scripts/convert-lavasr-enhancer-to-gguf.py` (f32 or f16). Examples:
  `examples/supertonic-enhanced.js`, `examples/chatterbox-enhanced.js`.
  Requires the `tts-cpp` pin that ships `tts_cpp::lavasr::Enhancer`
  (qvac-fabric-speech.cpp PR #68). The denoiser stage is wired below.

- **LavaSR denoiser wiring.** The addon now exposes the second LavaSR
  stage — the UL-UNAS speech **denoiser**, which cleans the signal *before* the
  enhancer bandwidth-extends it — via `files.lavasrDenoiser` (or a
  `denoiser: { type: 'lavasr', denoiserPath }` block), mirroring the enhancer:

  ```js
  new TTSGgml({
    engine: TTSGgml.ENGINE_SUPERTONIC,
    files: {
      supertonicModel,
      lavasrDenoiser: 'lavasr-denoiser.gguf', // cleaned first…
      lavasrEnhancer: 'lavasr-enhancer.gguf'  // …then bandwidth-extended
    }
  })
  ```

  The denoiser is rate-preserving and runs before the enhancer on the batch
  path (both engines). The tts-cpp UL-UNAS forward is implemented in
  qvac-fabric-speech.cpp PR #78 (`tts_cpp::lavasr::Denoiser`, scalar CPU port
  validated bit-close to the ONNX reference). With no denoiser path, output is
  byte-identical (full backward compat). Denoiser + Chatterbox native chunk
  streaming (`streamChunkTokens`) is rejected up front — a stateful streaming
  denoiser is the follow-up. Active as of the `tts-cpp` pin bump to
  `2026-07-03#1` (qvac-registry-vcpkg), which ships the PR #78 UL-UNAS forward.

- **Selectable output sample rate.** `outputSampleRate` (8000–192000 Hz,
  runtime config) now resamples the synthesized audio to the requested rate,
  and `TTSOutputChunk.sampleRate` reports it. Without the enhancer the tts-cpp
  engine resamples (batch once / streaming per-chunk, seam-free;
  `EngineOptions::output_sample_rate`, qvac-fabric-speech.cpp PR #69); with
  the enhancer active the 48 kHz enhanced signal is resampled to the requested
  rate afterwards. Omit it to keep the engine's native rate (default, zero
  behaviour change).

- **Enhancer + Chatterbox native chunk streaming.** The LavaSR enhancer now
  works with `streamChunkTokens > 0` (previously rejected). The addon runs the
  enhancer over a sliding window with look-ahead + crossfade, so each streamed
  chunk is bandwidth-extended seam-free and tagged 48 kHz (or `outputSampleRate`)
  — matching the batch result. It adds **~0.34 s of look-ahead latency**,
  inherent to the enhancer's receptive field.

### Notes

- Enhancement works on the batch path, sentence-level streaming, and Chatterbox
  native chunk streaming. Native-streaming enhancement adds ~0.34 s of
  look-ahead latency.
- When the enhancer is active it produces 48 kHz; if `outputSampleRate` is also
  set, the enhanced audio is resampled to that rate afterwards.


### Fixed

- **Chatterbox MTL Japanese now builds with MeCab support from the published
  registry ports.** Bumps the `tts-cpp` requirement to `2026-06-30`, links
  `mecab::mecab` directly, and keeps the Windows `/FORCE:MULTIPLE` workaround
  for the `mecab.lib` / `bare_delay_load.lib` `DllMain` conflict.
- **Chatterbox MTL language coverage now includes Japanese and Italian in the
  shared multilingual suite.** The standalone Japanese test has been folded into
  `chatterbox-mtl.test.js`. (Chinese `zh` synthesis is now enabled — see the
  Added section above.)
- **Chatterbox now synthesizes correctly on both ARM CPU and the ARM Mali Vulkan
  GPU.** Bumps the `tts-cpp` pin to `2026-06-26` (`qvac-fabric-speech.cpp`
  master `586268bf`, PR #67), consumed from `qvac-registry-vcpkg` (#214), which
  in turn requires `ggml-speech 2026-06-26` (`qvac-ext-ggml` speech `f5727c32`,
  PR #30); the `default-registry` baseline advances to `162f8f7c` so the new pins
  resolve.
  - **GPU (ARM Mali / Vulkan — Google Tensor / Pixel):** the CFM estimator's f32
    `ggml_flash_attn_ext` miscomputed on Mali, blowing the f0 predictor up to NaN
    and collapsing the audio into a clean ~1.3 s followed by a buzzy "blank +
    beeps" break. Chatterbox now runs on Mali via an `is_arm_mali`-gated unfused
    CFM attention (`soft_max` + separate-V matmul, numerically equivalent and
    still on the GPU). Zero change off ARM Mali; CPU output byte-identical.
  - **CPU (ARM SVE — Google Tensor / Pixel):** the SVE leftover-tail of
    `ggml_vec_dot_f32` dropped the main loop's partial sums on inactive lanes
    (`svmad_f32_m` → `svmla_f32_m`), biasing the HiFT `conv_transpose_1d` inner
    dot and producing a constant ~12 kHz Nyquist tone. NEON/x86/RISC-V and all
    non-CPU backends are byte-identical.

## [0.3.6] - 2026-06-25

### Fixed

- **Chatterbox Metal GPU crash on the multilingual model — default KV-cache
  dtype changed from `q8_0` to `f16`.** With the `q8_0` KV cache (the default
  since 0.3.2, QVAC-19557), running the **multilingual** Chatterbox model on a
  **Metal GPU** hard-aborted mid-synthesis with
  `GGML_ABORT("unsupported op 'CONT'")`. The multilingual step graph
  (`eval_step_mtl`, B=2 cond+uncond batched path) issues a `CONT` on the KV
  cache, and the ggml-speech Metal backend only implements a `q8_0`-source
  `CONT` to `f32`/`f16` — not `q8_0`→`q8_0` — so the op fails
  `ggml_metal_device_supports_op` and aborts. The EN **Turbo** model and the
  **CPU** backend were unaffected (different graph / backend supports the op),
  which is why ≤0.2.5 worked on GPU and 0.3.2+ regressed. `f16` (~50% of f32,
  vs `q8_0`'s ~27%) is now the safe cross-backend default; `q8_0` remains
  available opt-in via `kvCacheType: 'q8_0'` for memory-constrained CPU/CUDA
  hosts that implement the op. A proper backend-aware fix (extend
  `chatterbox_resolve_kv_type` to probe `CONT` support, not just flash-attn)
  belongs in `qvac-fabric-speech.cpp` and would let Metal keep `q8_0` storage.

## [0.3.5] - 2026-06-24

### Changed

- **Bump the `tts-cpp` pin to `2026-06-24`** (`qvac-fabric-speech.cpp` master
  `46921668`, PR #65), consumed from `qvac-registry-vcpkg`. Brings QVAC-19557
  **S3TokenizerV2 host-mirror elimination**: the Chatterbox voice-conditioning
  bake no longer holds the ~458 MB S3Tokenizer encoder weights in a host
  `std::vector` mirror *and* the backend (Metal) weight buffer simultaneously —
  `build_encoder_ctx` now streams each encoder tensor straight from the GGUF
  into its backend tensor (8 MiB chunks, no host mirror). This drops the
  ~900 MB dual-residency that dominated the Chatterbox first-`synthesize()`
  peak; on-device (iPhone 17 Pro Max) the first-test peak falls from ~3184 MB to
  ~2772 MB (under the ~3 GB iOS jetsam budget), warm synthesis unchanged, and
  the produced audio is bit-identical (same tensor names/shapes/dtypes). The
  `default-registry` baseline advances to `1130cabb` so the new pin resolves.

## [0.3.4] - 2026-06-23

### Added

- **Chatterbox speaking-rate control (`speed`) (QVAC-21119).** New optional
  `speed` config for the Chatterbox engine — a duration multiplier mirroring
  Supertonic's `speed` (`< 1` slower, `> 1` faster), bounded to `[0.25, 4.0]`.
  Chatterbox's engine exposes no native rate knob (its S3 speech tokens run at
  a fixed 25 Hz and the utterance duration is emergent from the autoregressive
  T3), so the addon applies it as a pitch-preserving WSOLA time-stretch on the
  24 kHz PCM — functionally equivalent to ffmpeg's `atempo`, not a pitch shift.
  Opt-in and backward compatible: when unset (or `1.0`) the raw model output is
  left unchanged — no default slowdown. Works in both batch and native
  streaming (one stretcher threads the overlap-add state across chunks for
  seam-free output, with `O(chunk + window)` memory). Plumbed through
  `ChatterboxConfig::speed`, `JSAdapter`, and `_buildChatterboxParams`
  (mirroring Supertonic). New `examples/chatterbox-adjust-speed.js` (+
  `example:chatterbox-adjust-speed` npm script), C++ WSOLA unit tests, and a JS
  integration test.

### Fixed

- **Chunk-streaming saturation/clipping and per-chunk loudness "wobble" on the
  Chatterbox Multilingual engine (QVAC-21118).** A low `cfmSteps` /
  `streamCfmSteps` (1–2) under-integrated the model's standard 10-step CFM in
  the chunk-streaming path, producing near-full-scale output (~99%, RMS 4–9×
  hotter than batch) with a collapsing tail. The engine now floors the
  streaming CFM step count to the model's `n_timesteps` for standard-CFM
  models; Turbo's meanflow 2-step sampler and the batch step count are
  unaffected. Consumes `tts-cpp` `2026-06-22` (`qvac-fabric-speech.cpp`
  PR #62).

## Pull Requests

- [#2782](https://github.com/tetherto/qvac/pull/2782) - QVAC-21119: add Chatterbox speaking-rate (`speed`) control
- [#2777](https://github.com/tetherto/qvac/pull/2777) - QVAC-21118: consume tts-cpp 2026-06-22 (chunk-streaming CFM-step floor)

## [0.3.3] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.3.2] - 2026-06-19

### Added

- **Android GPU for Supertonic + Chatterbox (QVAC-20557).** Remove the `#ifdef __ANDROID__`
  guards in `SupertonicModel`/`ChatterboxModel` that forced `useGPU=false`; `useGPU` now flows
  to `tts-cpp` (bumped to registry `2026-06-18` = `b95ad447`), which picks the GPU backend per
  its per-vendor allowlist — Supertonic on Adreno (OpenCL) / Xclipse + Mali (Vulkan); Chatterbox
  on Adreno/Xclipse, with Mali declined by policy (`allow_arm_mali=false`) and surfaced via the
  new `gpuUnsupported` runtime stat. The `default-registry` baseline advances to `6fe4e2b` so the
  new version resolves. Android gpu-smoke skips dropped (Supertonic strict; Chatterbox accepts a
  flagged Mali→CPU fallback).

### Fixed

- **QVAC-19557: Chatterbox iOS peak-memory OOM — cap the T3 context at
  4096 and store the KV cache as q8_0 by default.** tts-cpp allocates
  the T3 KV cache up-front at the GGUF's full `n_ctx`; the Turbo GGUF
  ships `n_ctx=8196`, which costs ~1.6 GB of f32 KV
  (`n_embd(1024) × n_layer(24) × 8196 × 4 B × 2`) and pushed the iOS
  QVAC SDK test process to a ~3.1 GB peak footprint (jetsam kill — the
  `tts-chatterbox-*` e2e variants are currently skipped on iOS Device
  Farm for exactly this).  The addon now passes
  `EngineOptions::n_ctx = 4096` and `kv_cache_type = "q8_0"` (~210 MB
  of KV for ≈160 s of generated audio per `synthesize()` call) unless
  the host overrides them via the new `nCtx` / `kvCacheType`
  constructor options.  `nCtx: 0` restores the uncapped context;
  `kvCacheType: "f32"` restores the bit-exact pre-quantisation
  behaviour; negative `nCtx` and unknown `kvCacheType` values are
  rejected at construction.  Upstream validation
  (qvac-fabric-speech.cpp#43): Turbo greedy token sequences are
  byte-identical across f32/f16/q8_0 on CPU and Metal, and Metal
  decode is 20-30% faster from the KV bandwidth saving.

### Changed

- **`tts-cpp` pinned to `2026-06-19`** (`qvac-fabric-speech.cpp` PR #43 on
  top of master `b95ad447`) for `EngineOptions::kv_cache_type` and the streamed
  (no host-staging) chatterbox GGUF loads. The Android `GGML_BACKEND_DL` symbol
  routing (`ggml_backend_is_cpu` / `ggml_get_type_traits_cpu` → backend registry
  shim + `ggml_quantize_chunk`) now comes from the `b95ad447` base via QVAC-20557
  (PR #54), so this package no longer carries that fix itself.

## [0.3.1] - 2026-06-18

### Fixed

- **End-of-speech robustness for the Chatterbox multilingual engine
  (QVAC-20616).** Fixes the model emitting up to ~20s of random tokens after
  the intended text finishes. Consumes the new `tts-cpp` stop logic: an
  alignment-based EOS analyzer (ports the reference `AlignmentStreamAnalyzer`
  cross-attention signal, extracted from the GGML graph via an in-graph
  attention probe) layered with a heuristic stop controller (EOS confidence,
  n-gram repetition, text-length budget) and per-language calibration. An
  anti-early-truncation `suppress_eos` path keeps very short inputs from being
  clipped. Validated end-to-end on desktop (CPU + Vulkan/RTX) and on real
  mobile GPUs (Android OpenCL + iOS Metal via AWS Device Farm), plus a
  round-trip ASR regression gate (synthesize → Whisper transcribe → compare).

### Added

- Internal RTF + streaming benchmark suite for the Chatterbox and Supertonic GGML engines (`test/benchmark/rtf-benchmark.test.js`, `test/benchmark/streaming-benchmark.test.js`, matrix runner, `scripts/perf-report/aggregate-tts-ggml-rtf.js`), runnable via the `Benchmark RTF (TTS GGML)` GitHub Actions workflow on the `qvac-*-gpu` self-hosted runners (CPU + Vulkan). CI-only; not shipped with the npm package.
- Mobile (Android / iOS) RTF + streaming benchmark leg for the `Benchmark RTF (TTS GGML)` workflow via AWS Device Farm, opt-in through the `include_mobile` dispatch input. CI-only; not shipped with the npm package.
- RTF benchmark reports now surface the desktop GPU hardware name (QVAC-20499). `test/benchmark/rtf-benchmark.test.js` drives the shared performance reporter's `detectDevice()` (via `bare-subprocess`: nvidia-smi / vulkaninfo / system_profiler) to populate `device.gpu` / `device.cpu` in the canonical report and `labels.gpuModel` in the per-config JSON; `scripts/perf-report/aggregate-tts-ggml-rtf.js` renders a `GPU Model` column. Mobile leaves `device.gpu` null (device name is the proxy). CI-only.

### Changed

- Bump the `tts-cpp` pin to `2026-06-18` (`qvac-fabric-speech.cpp` master
  `b95ad447`), consumed straight from `qvac-registry-vcpkg`. Carries QVAC-20616
  (the EOS fix above, PR #53) and QVAC-20557 Supertonic Android GPU (PR #54:
  Adreno OpenCL + Xclipse/Mali Vulkan). The latter reroutes the direct
  Supertonic CPU-backend calls (`ggml_backend_is_cpu` /
  `ggml_get_type_traits_cpu`) to ggml-base + a registry shim — the upstream
  successor to the interim `f7d4d6c` overlay that 0.3.0 carried — so the addon
  `dlopen`s cleanly on Android with no package-local overlay port.

## [0.3.0] - 2026-06-11

### Added

- **Supertonic 3 (31-language) support (QVAC-19305).** Brings the v3 Supertonic
  model to the addon: `index.js` recognises the Supertonic 3 GGUFs in the
  `modelDir` auto-detect / path-resolve paths (the v3 GGUFs are published per
  quant tier with the quant in the filename, e.g. `supertonic3-f16.gguf` /
  `supertonic3-q8_0.gguf`, so the lookup matches any `supertonic3[-<quant>].gguf`).
  The v3 model/inference code lands in `tts-cpp` (`qvac-fabric-speech.cpp` PR
  #42, `master` @ `24eeb028`); `vcpkg.json` bumps the `tts-cpp` pin to
  `2026-06-12`.
- **Supertonic 3 GGUF tooling.** `convert-supertonic2-to-gguf.py --arch
  supertonic3` (text-encoder ConvNeXt dilations + vector-estimator CFG
  numerical-parity fixes; pipeline parity < 2e-4 across en/ko/es/pt/fr) and
  `requantize-gguf.py` q8_0 / q4_0 block-quant support (ConvNeXt pointwise convs
  squeezed to 2-D and re-expanded at load via `supertonic.pwconv_squeezed`,
  fixing the old q4_0 SIGBUS). These are the converters used to produce the
  GGUFs published to the registry.
- **Registry-hosted Supertonic 3 models.** All four tiers are published on the
  QVAC model registry (f16 / f32 @ `2026-06-10`, QVAC-20568; q8_0 / q4_0 @
  `2026-06-15`, QVAC-20686). `download-tts-ggml-models.js` +
  `test/utils/downloadModel.js` fetch every tier from S3 (per-tier build dates).
- **Supertonic 3 integration tests** (`test/integration/supertonic3-quant.test.js`):
  sweep f16 / f32 / q8_0 / q4_0 across the five inherited (en/ko/es/pt/fr) plus
  the new v3-only (de/it/nl) languages; assert load + run + 44.1 kHz output. A
  tier that can't be fetched fails the run (every tier is published on the
  registry). Mobile integration auto-test wiring added.
- **Supertonic GPU support (re-land of QVAC-19255, reverted in 0.2.2).**
  Caller GPU intent (`useGPU` / `nGpuLayers`) is honored again for the
  Supertonic engine on GPU-capable hosts (Metal on Apple, Vulkan/CUDA on
  desktop), matching Chatterbox. The `SupertonicModel::validateConfig` /
  `index.js` "CPU only today" rejection is removed; the cross-field conflict
  check (`useGPU=true` + `nGpuLayers=0`, or vice versa) is preserved.

### Changed

- Resolve `tts-cpp` entirely from the official `tetherto/qvac-registry-vcpkg`
  registry: drop the package-local `ports/tts-cpp` overlay (and the
  `overlay-ports` entry in `vcpkg-configuration.json`) used during development
  as an interim measure, and bump the `default-registry` baseline to `e55f10fb`
  (`tts-cpp` `2026-06-12`, `ggml-speech` `2026-06-15`). The baseline preserves
  the `ggml-speech` Metal residency-set teardown fix that the overlay previously
  pinned (#2645).
- Bumped the `@qvac/infer-base` runtime dependency from `^0.4.0` to `^0.6.0` ([#2636](https://github.com/tetherto/qvac/pull/2636)).

### Notes

- **Android stays CPU-only for Supertonic.** The `#ifdef __ANDROID__`
  force-off in `SupertonicModel::loadLocked` is kept, so `useGPU=true` on
  Android transparently falls back to CPU: Adreno Vulkan/OpenCL `ggml` graph
  compute still aborts (same family as the parakeet Adreno crash). The GPU
  smoke test skips Supertonic on Android accordingly.

## [0.2.2] - 2026-06-09

### Fixed

- **Android: revert the `tts-cpp` `2026-06-05` bump (introduced in 0.2.1)
  that crashed the addon at `dlopen` during bootstrap, taking down every
  Android e2e run.** `tts-cpp` `2026-06-05` pins upstream
  `qvac-fabric-speech.cpp@128dae42` (the QVAC-19254 "sched + cpu_backend
  refactor"), which added direct `ggml_backend_is_cpu` /
  `ggml_get_type_traits_cpu` calls inside the statically-linked `tts-cpp`
  library. On Android the shared `ggml-speech` port builds the CPU backend
  as runtime-`dlopen`'d per-microarch MODULE `.so` variants
  (`GGML_CPU_ALL_VARIANTS=ON` + `GGML_BACKEND_DL=ON`; no static CPU
  archive), so those two symbols are left `UND` in
  `libqvac__tts-ggml.*.so`'s dynamic symbol table with no `DT_NEEDED` able
  to resolve them — the CPU variant libraries are only `dlopen`'d lazily
  inside Engine construction, long after Bare loads the addon. Bare's
  resolver therefore fails to register the addon
  (`ADDON_NOT_FOUND: linked:libqvac__tts-ggml.*.so` / `dlopen failed`) and
  the unhandled rejection aborts the process (SIGABRT) ~1 s into
  bootstrap. iOS and desktop (Linux/macOS/Windows) statically link the CPU
  backend and were never affected. Pin `tts-cpp` back to `2026-06-03#1`
  (the last-known-good revision, the one 0.2.0 shipped) so the Android
  addon loads cleanly again.

### Reverted

- Reverts the 0.2.1 Supertonic GPU enablement (QVAC-19255, #2473) in full:
  the `tts-cpp` pin, the `SupertonicModel.cpp` / `index.js` `useGPU` /
  `nGpuLayers` gate removals, the flipped C++ unit tests and
  `gpu-smoke.test.js` integration test, and the README / `index.d.ts` /
  examples docs. With `tts-cpp` back at `2026-06-03#1` Supertonic is
  CPU-only again, so the rejection gates and the CPU-only contract are
  restored to keep the package internally consistent. The Supertonic GPU
  work should re-land once the Android CPU-backend linkage is fixed
  upstream (QVAC-19254 follow-up against `tts-cpp` / `ggml-speech`, e.g.
  by statically linking `ggml-cpu` into the addon on Android the way
  desktop/iOS already do).

## [0.2.1] - 2026-06-05 — superseded by 0.2.2

> **Broken on Android.** The `tts-cpp` `2026-06-05` dependency this release
> introduced crashes the addon at load time (`dlopen` failure → SIGABRT)
> on Android ARM64; iOS and desktop are unaffected. Reverted in 0.2.2 (see
> above). The entry below describes what 0.2.1 attempted and is retained
> for history.

### Added

- **Supertonic now supports GPU execution.** Consumes `tts-cpp`
  `2026-06-05`, which brings the QVAC-18605 Supertonic Vulkan/Metal
  optimisations (rounds 1-13, ~34× realtime on Apple M-series Metal)
  and the QVAC-19254 sched + cpu_backend refactor for Adreno OpenCL.
  Caller intent (`useGPU` / `nGpuLayers`) is now honoured for Supertonic
  the same way it is for Chatterbox; backend selection follows
  tts-cpp's `init_gpu_backend` tier policy (Adreno 700+ → OpenCL,
  otherwise Vulkan/Metal/CUDA via the registry walk, otherwise CPU).

### Changed

- Removed the validateConfig hard-throw on `useGPU=true` /
  `nGpuLayers != 0` for Supertonic in both `SupertonicModel.cpp` and
  `index.js`. The conflicting-pair check (`useGPU=true` + `nGpuLayers=0`
  or vice versa) is preserved.
- Removed the Android force-off block in `SupertonicModel::loadLocked`.
  Android GPU selection is delegated to tts-cpp's `init_gpu_backend`
  tier policy (Qualcomm Adreno allowlist; Mali / non-Adreno skipped).
- Flipped the C++ unit tests that previously expected GPU rejection
  (`test_supertonic_config.cpp::UseGpuTrueRejectedWithExplanation`,
  `NGpuLayersGreaterThanZeroRejected`) into acceptance tests; added a
  new test asserting the cross-field conflict check is still enforced.
- Flipped the Supertonic entry in `test/integration/gpu-smoke.test.js`
  from "rejected at constructor" to "must engage GPU backend on
  GPU-capable platforms", mirroring the Chatterbox smoke contract.

## [0.2.0] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.1.4]

### Fixed

- Consume `tts-cpp` `2026-05-20#2`, which keeps BLAS enabled only on
  macOS and disables host BLAS/OpenBLAS auto-linking everywhere else.

## [0.1.3]

### Fixed

- Consume `tts-cpp` `2026-05-20#1`, which disables host BLAS/OpenBLAS
  auto-linking for Linux prebuilds.

## [0.1.2]

### Changed

- **`useGPU` now defaults to `false` for Chatterbox** (was `true` in 0.1.1
  and earlier). Opt in with `config: { useGPU: true }` on GPU-capable
  hosts. The auto-enable was flipped because Android dynamic-backend
  builds OOM on small-RAM devices (e.g. 8 GB Galaxy S23 FE) when the
  Vulkan / OpenCL backend mirrors ~1 GB of f16 `chatterbox-s3gen.gguf`
  into GPU memory on top of the mmap'd CPU copy, tripping the Android
  low-memory killer (`lmkd` SIGKILL). Hosts on capable GPUs (Apple
  Silicon, CUDA desktops, Adreno 700+ phones with enough free RAM)
  should pass `config: { useGPU: true }` explicitly. Supertonic stays
  CPU-only.
- **Android dynamic backend selection** (consumed via tts-cpp
  2026-05-20): the addon now ships `prebuilds/android-arm64/qvac__tts-ggml/`
  with per-arch `libqvac-speech-ggml-cpu-android_armv*_*.so` files plus
  `libqvac-speech-ggml-{vulkan,opencl}.so`, picked up at runtime via
  the new `BACKENDS_SUBDIR` join + the registry walk in
  `tts_cpp::detail::init_gpu_backend()` (Adreno 700+ → OpenCL, every
  other GPU → Vulkan/Metal/CUDA). New `backendsDir` + `openclCacheDir`
  options on the JS surface let hosts point at a non-default prebuilds
  root or persist the OpenCL program-binary cache.

### Fixed

- Metal allocation failure on iOS leading to crash after package was
  unloaded and loaded several times.

## [0.1.1]

### Fixed

- Fixed two issues when loading chatterbox on iOS:
  - gguf_init_from_file race: bake_voice_conditioning() now runs before s3gen_preload_thread is spawned, so the two gguf_init_from_file calls no longer race against ggml's process-global state (previously aborted in ggml_abort on iOS).
  - Metal shared-buffer-type init race when unload is called immediately after load

## [0.1.0]

Initial release of `@qvac/tts-ggml`, a GGML-backed TTS addon wrapping the
`tts-cpp` library. Exposes both `tts_cpp::chatterbox::Engine` and
`tts_cpp::supertonic::Engine` behind a single engine-agnostic JS surface,
intended as a substitute for `@qvac/tts-onnx`.

### Added

- **Chatterbox engine** (English + multilingual via `chatterbox-t3-mtl.gguf` /
  `chatterbox-s3gen-mtl.gguf`). 24 kHz native output. Supports voice cloning
  from a reference wav and baked voice-conditioning tensors via `voiceDir` /
  `voicesDir`.
- **Supertonic engine** (single-file `supertonic.gguf`). 44.1 kHz native
  output. Voice selection via `voice` / `voiceName` (e.g. `'F1'`, `'M1'`).
- **Engine auto-detection** from `files` (chatterbox-\* gguf vs supertonic.gguf),
  with explicit override through the `engine: 'chatterbox' | 'supertonic'`
  option. Static constants `TTSGgml.ENGINE_CHATTERBOX` / `ENGINE_SUPERTONIC`
  and `getEngineType()` method.
- **GPU backend cascade** at load time. Chatterbox routes through Metal /
  CUDA / Vulkan / OpenCL when available; pass `nGpuLayers: 99` to fully
  offload. `useGPU` defaults `true` for Chatterbox. `RuntimeStats` now
  reports the active backend via `backendDevice` (0 = CPU, 1 = GPU) and
  `backendId` (0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL,
  99 = other-GPU).
- **Streaming APIs** aligned with `@qvac/tts-onnx`:
  - `run({ streamOutput: true, ... })` — sentence-chunked synthesis with
    `onUpdate` PCM emission.
  - `runStream(text, options?)` — convenience wrapper over `run`.
  - `runStreaming(textStream, options?)` — `string | string[] | Iterable |
    AsyncIterable` text input, PCM out per flushed job.
- **Chatterbox-only native streaming knobs:** `streamChunkTokens` (speech
  tokens per native chunk; 25 ≈ 1 s of audio, `0` disables),
  `streamFirstChunkTokens` (smaller first chunk for low TTFB), `cfmSteps`
  (CFM Euler step count; `1` halves cost, `2` matches Python meanflow).
- **Supertonic-only knobs:** `steps` (vector-estimator CFM steps; `0` =
  GGUF default), `speed` (speech-rate factor), `noiseNpyPath` (optional
  `.npy` initial-noise tensor for byte-exact reference reproduction).
- **Cross-compat aliases with `@qvac/tts-onnx`:** `voiceName` (alias of
  `voice`) and `numInferenceSteps` (alias of `steps`) accepted on options
  so call sites migrating from tts-onnx need fewer changes.
- **Output sample-rate control:** `runtimeConfig.outputSampleRate` and
  per-job `TTSRunInput.outputSampleRate` (8000–192000 Hz) resample the
  engine's native rate before emission. `TTSOutputChunk.sampleRate` is
  reported on every chunk.
- **Pre-chunked streaming metadata:** `SentenceStreamChunkMeta.isLast`
  flag on the final chunk of `runStream` / `run({ streamOutput: true })`.
- **Tuning knobs:** `seed` (RNG for CFM initial noise + SineGen
  excitation / Supertonic latent), `threads` (overrides
  `std::thread::hardware_concurrency()`), `nGpuLayers`.
- **File-path inputs:** `TTSGgmlFiles` accepts `modelDir` plus per-component
  GGUF paths (`t3Model`, `s3genModel`, `supertonicModel`) with `*Path`
  long-form and short aliases (`t3`, `s3gen`, `supertonic`).
- **C++ unit tests** (GoogleTest) and `coverage:cpp` target (llvm-cov).
- **Mobile integration test** generator (`test:mobile:generate` /
  `test:mobile:validate`).

### Differences vs `@qvac/tts-onnx`

Call sites migrating from `@qvac/tts-onnx` should be aware of the
following — these are not bugs, just intentional surface differences:

- **No LavaSR enhancer.** `EnhancerConfig` / `LavaSREnhancerConfig`, the
  constructor `enhancer` option, and the per-job `TTSRunInput.enhancer`
  override do not exist in `@qvac/tts-ggml`. There is no neural
  bandwidth-extension or denoiser path in the GGML backend today.
- **`referenceAudio` is a path string**, not `Float32Array | number[]`.
  Pass the absolute wav path; the native layer reads it.
- **`numThreads` → `threads`.** The ONNX-style `numThreads` is not
  accepted; use `threads` instead.
- **`supertonicMultilingual` is removed.** Multilingual mode is driven by
  the loaded GGUF (`chatterbox-*-mtl.gguf`) and engine selection rather
  than a runtime boolean.
- **GPU semantics differ for Supertonic.** `useGPU: true` and any non-zero
  `nGpuLayers` are **rejected at construction time** on Supertonic — the
  engine is CPU-only today. (Chatterbox accepts both and defaults
  `useGPU` to `true`.)
- **ONNX-style `*Path` file aliases are not accepted.** The GGML backend
  is single-GGUF-per-component, so the file set is much smaller; only the
  ggml-native field names listed under `TTSGgmlFiles` are honored.
