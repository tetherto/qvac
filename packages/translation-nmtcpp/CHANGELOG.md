# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Long inputs no longer come back empty or with sentences missing on the
  GGML backend. When an input is longer than the encoder context, or its
  translation would pass the decoder context (`n_decoder_ctx`, 256 for
  IndicTrans2), the text is translated sentence by sentence and the results
  are joined. Before, greedy decoding returned an empty string and beam search
  returned a translation with sentences dropped, both reported as success.
  Inputs that fit in one pass are translated exactly as before.
  Consecutive terminators (`? !`) and closing quotes, including straight
  single quotes, stay with their sentence. A `.`, `!` or `?` before a word
  that starts in lower case, and then a period separated by a space from an
  abbreviation (the IndicTrans2 preprocessing writes `Mt. Everest` as
  `Mt . Everest`), are used as boundaries only when a piece is too long
  without them. A quotation that spans several sentences, in double or
  single quotes, keeps its closing quote with the sentence it ends. A period
  attached to a single capital letter (`appendix A. See`) is used as a
  boundary only as a last resort, and never inside a run of initials
  (`J. K. Rowling`), so such text no longer fails with "no sentence
  boundary".
- Inputs longer than the encoder context are no longer cut into token chunks
  that skipped one token at each boundary and lost the language tags.
- A failed translation pass now throws instead of returning an empty string,
  including beam search when a decoder step fails.
- Beam search adds its output tokens to `totalTokens` instead of replacing
  the count, like greedy decoding and the timers, so the stats of a request
  translated sentence by sentence cover every pass.

## [0.36.0] - 2026-12-29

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

## [0.35.0] - 2026-12-22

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

## [0.34.0] - 2026-12-17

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

## [0.33.0] - 2026-12-11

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

### Fixed

- IndicTrans2 top-k sampling no longer overflows its workspace on
  English-to-Indic models, whose target vocabulary is larger than the source
  one. The workspace is sized from the target vocabulary
  ([#5807](https://github.com/tetherto/qvac/pull/5807)).

## [0.32.0] - 2026-12-08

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

## [0.31.0] - 2026-12-08

### Changed

- Beam search decodes all live beams in one decoder graph per step. The beams
  share one self-attention KV cache: each cell records the sequences that use
  it, so a beam that continues another shares its prefix instead of copying
  it, and a mask keeps each beam to its own history. This replaces the pool
  of `2 * beam_size` caches and the one-graph-per-beam loop.
- Decoder weight matrices and the output projection are placed with
  `GGML_OP_MUL_MAT`, so on CPU they use the repacked `CPU_REPACK` layout. A
  model whose output projection is tied to the decoder embeddings gets a
  repacked copy of them (about 34 MB for IndicTrans2 200M q4_0); the
  embeddings stay in place for the token lookup.
- IndicTrans2 en-indic 200M q4_0, 4 beams, FLORES-200 en->hin on CPU: 2.6x to
  3.6x faster per sentence across Apple M1 and M2, Neoverse-N2, AMD EPYC,
  Intel Xeon and Windows x64, with BLEU within 0.2. Greedy decoding is 1.2x to
  1.8x faster. On Intel Xeon 6975P the 4-beam gain needs the x86 repack
  `vzeroupper` fix in `qvac-fabric-llm.cpp`; without it the 4-beam time there
  stays about the same.
- `setBeamSize` rejects a beam width whose beam search KV cache would not fit,
  and decoding returns an error for one instead of allocating. Beam scoring
  threads are always joined, and a scoring error is reported after they finish
  instead of ending the process.

### Fixed

- Loading a Bergamot model keeps the host process's `std::terminate` and Linux
  `SIGSEGV`/`SIGFPE` handlers. Marian used to replace them, so a JVM host
  (sdk-kotlin on Linux desktop) aborted on its own `SIGSEGV`. `bergamotInit`
  now opts out of Marian's handlers explicitly; the `marian-dev` port this
  package has required since 0.30.0 already leaves them alone by default.
- Limit IndicTrans CPU compute to two threads on macOS to prevent excessive
  latency when multiple translations compete for CPU time
  ([#6134](https://github.com/tetherto/qvac/pull/6134)).
- Buffer sizes and offsets computed from the model's hyperparameters and the
  decode position are multiplied in `size_t`, so large values no longer
  overflow `int` first ([#6096](https://github.com/tetherto/qvac/pull/6096)).

## [0.30.0] - 2026-12-04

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
- Use registry ports `bergamot-translator >= 1.0.2#1` and `marian-dev >= 1.0.0#3`
  so both honor the shared Windows CRT selection. Remove the temporary port
  overlays and the older Marian override while keeping registry baselines unchanged
  ([#5882](https://github.com/tetherto/qvac/pull/5882)).

## [0.29.0] - 2026-12-02

### Added

- Bergamot `target_prefix` config (camelCase alias `targetPrefix`, also
  accepted in `pivotConfig`) ([#6037](https://github.com/tetherto/qvac/pull/6037)).
  Multilingual models such as TranslatePsy-EuroNano en-xx pick their output
  language from a tag (`##DE`). Bergamot decodes each sentence and each wrapped
  segment of a long sentence on its own, so a tag written once at the start of
  an input only reached its first piece. With `target_prefix` set, the addon
  splits and wraps inputs itself and tags every piece. An input that starts
  with its own tag of the same form keeps it, so one batch can mix targets.
  `load()` rejects a prefix with whitespace or one too long for a Bergamot
  segment.

### Fixed

- en→pt (Firefox Translations) put `>>por<<` only on the first sentence of an
  input, and later sentences echoed it into the output
  ([#6037](https://github.com/tetherto/qvac/pull/6037)). The wrapper now passes
  it as `target_prefix`, so every sentence and wrapped segment is tagged.
- A Bergamot `runBatch()` with an empty or whitespace-only entry returned no
  translations for the whole batch. Each blank entry now translates to `''` in
  its own place and the other entries are translated
  ([#6037](https://github.com/tetherto/qvac/pull/6037)).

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

## [0.28.1] - 2026-11-27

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

## [0.28.0] - 2026-11-23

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

- `lib/indictrans-model-fetcher` accepts all 12 registry IndicTrans2 models:
  `en-indic` and `indic-en` at `200M` and `1B`, `indic-indic` at `320M` and
  `1B`, each in `q4_0` or `f16`. Every key except `en-indic-200M-q4_0` used to
  fail with `Unknown IndicTrans model key`; that key stays the default. The
  README example now passes `(destPath, modelKey)` in the right order
  ([#5930](https://github.com/tetherto/qvac/pull/5930)).

## [0.27.0] - 2026-11-19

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
  value can also hold a string. The runtime stats and their C++ tests use
  `RuntimeStatValue`, and the dependency floor is now `1.7.0`
  ([#5728](https://github.com/tetherto/qvac/pull/5728)).

## [0.26.0] - 2026-11-16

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

## [0.25.1] - 2026-11-11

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

## [0.25.0] - 2026-11-09

### Added

- Bounded FuzzTest coverage for the GGML weight-header parsers (`nmtReadTensorDims`,
  `nmtReadBoundedString`, `nmtReadCount`, `nmtIsValidTensorType`). Linux C++ CI runs
  the suite before model tests through the package coverage scripts, in an
  isolated `build-fuzz/` tree so FuzzTest's
  `abseil[asan] 20260526.0` never shares a vcpkg prefix with production
  `abseil@onnxruntime#1`. The parsers compile without `@qvac/fabric` or
  sentencepiece, so ASan and LeakSanitizer stay at full strength. No public addon
  API changes ([#4594](https://github.com/tetherto/qvac/pull/4594)).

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

## [0.24.0] - 2026-11-04

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the selected device, then
  the host CPU. `fits` needs every row to fit. An unreadable model or
  vocabulary, an unavailable requested GPU, or an invalid request rejects
  ([#5476](https://github.com/tetherto/qvac/pull/5476)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5476](https://github.com/tetherto/qvac/pull/5476)).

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

## [0.23.1] - 2026-10-29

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

## [0.23.0] - 2026-10-27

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

## [0.22.1] - 2026-10-26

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

## [0.22.0] - 2026-10-20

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

## [0.21.1] - 2026-10-15

### Fixed

- On Windows, `assessFit` no longer fails with `0xC06D007E` when it is the
  first fabric call in the process ([#5121](https://github.com/tetherto/qvac/pull/5121)). The addon now binds the
  delay-loaded `@qvac/fabric` runtime when it loads, and loading throws an
  error naming the fabric module if that fails.

## [0.21.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = TranslationNmtcpp.assessFit(request)` to `const fit = await TranslationNmtcpp.assessFit(request)`.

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
  ([#5073](https://github.com/tetherto/qvac/pull/5073)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

## [0.20.0] - 2026-10-14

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

## [0.19.2] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.19.1] - 2026-10-09

### Added

- `TranslationNmtcpp.assessFit({ files, config, marginBytes })` estimates,
  before a model is constructed, whether its weights load with the memory free
  right now. It loads no weights and synchronously returns `fits`,
  `does-not-fit` or `error` with the backend, the model, required and free
  byte counts, and a readable `report`.

### Changed

- `bergamot-translator` dependency bumped `1.0.1` -> `1.0.2`. The new port
  drops `/LTCG:incremental` from the static linker flags, which `llvm-lib`
  rejects. Nothing in this build is compiled with `/GL`, so the flag had no
  effect with `lib.exe` either. No API change.

## [0.19.0] - 2026-10-06

### Changed

- `@qvac/fabric` dependency bumped `^0.19.0` -> `^0.20.0`, which carries
  `qvac-fabric` `10549.5.0` -> `11018.0.0`, the rebase onto upstream llama.cpp
  b11018. This package consumes the shared runtime via npm rather than building
  the vcpkg port, so the range bump is what picks up the new fabric. A caret on
  a `0.x` version locks the minor, so `^0.19.0` would not have resolved `0.20.0`
  on its own. No API change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.20.0` together.

## [0.18.1] - 2026-09-30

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

## [0.18.0] - 2026-09-28

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and the backends root now comes from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.17.1] - 2026-09-24

### Changed

- Moved Brittle to development dependencies so production installs do not include the test runner.

## [0.17.0] - 2026-09-23

### Added

- Added the `main-gpu` / `main_gpu` config selector for choosing a raw ggml
  registry index or a `dedicated` / `integrated` GPU class. The selector rejects
  conflicts with legacy `gpu_backend` / `gpu_device` keys; ineligible raw-index
  targets fall back to CPU, out-of-range indices return to automatic selection,
  and class selectors fall back to CPU when no matching eligible GPU exists.
  
### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, distributed-load improvements, MTP and fit correctness fixes,
  Windows backend loading fixes, and CUDA FP4 optimizations. No API change
  beyond the `main-gpu` selector documented above.

## [0.16.4] - 2026-09-18

### Fixed

- Reject malformed model files during loading instead of crashing on a corrupt or untrusted model. Loading a legitimate model is unaffected.

## [0.16.3] - 2026-09-18

### Changed

- `@qvac/fabric` dependency bumped `^0.16.0` -> `^0.16.1`. Another hard floor: Android consumers built against `0.16.0` fail to load. That release named the ELF version node `QVAC_FABRIC_ABI_1` on every ELF target, so an Android addon records a `DT_VERNEED` that bionic cannot satisfy — `dlopen` fails and `bare` reports `ADDON_NOT_FOUND: Cannot find addon '.'` from `binding.js` before any model work. `0.16.1` names the node only where fabric owns the C++ runtime (Linux embedding libc++); Android keeps the anonymous node it had through `0.15.0`. An Android binary linked against `0.16.0` keeps the versioned imports and still fails, so this package has to be rebuilt. A caret on a `0.x` version locks the minor, so `^0.16.0` could still resolve `0.16.0`. Released as a patch rather than a minor so consumers already tracking the `0.16.x` line pick this up without a range change of their own. Linux binaries built against `0.16.0` are unaffected. Desktop was unaffected. No API change. Rationale: fabric `0.16.1` ([#4566](https://github.com/tetherto/qvac/pull/4566)).

## [0.16.2] - 2026-09-17

### Changed

- `@qvac/fabric` dependency bumped `^0.15.0` -> `^0.16.0`. Another hard floor, for the reason the last one turned out not to be enough on its own: `0.15.0` exported the C++ runtime, but nothing bound this addon to it. `bare`'s executable links GNU `libstdc++.so.6`, which puts a second complete C++ runtime in the process' **global** lookup scope — searched ahead of a `dlopen`'d module's own `DT_NEEDED` chain — so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolved from libstdc++ while fabric's exports went unused. `0.16.0` names its version node `QVAC_FABRIC_ABI_1`, which makes this module record a `DT_VERNEED` that libstdc++ cannot satisfy, and that is what completes the pin. A caret on a `0.x` version locks the minor, so `^0.15.0` could not have resolved `0.16.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.16.x` line pick this up without a range change of their own.
- The build now proves the pin instead of assuming it: `qvac_addon_finalize` reads the linked module with `readelf` and fails if any C++ runtime symbol is imported without the `QVAC_FABRIC_ABI_1` requirement. That check exists because the built ELF is the only place the invariant is observable — paired with a fabric that does not stamp the node, this module links and loads exactly as before and merely stops matching typed catches.
- The module now exports the two `bare_*` entry points the runtime resolves by name and nothing else, down from about 1985 symbols: its own and nlohmann's typeinfo, and the whole of `inference-addon-cpp`, are no longer exported. `bare` loads modules `RTLD_LOCAL`, so nothing could reach those anyway; the addon and fabric are now a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.

### Fixed

- The typed-catch behaviour `0.16.1` described takes effect only now. With the runtime unpinned, this addon's `catch (const std::exception&)` handlers and `JSCATCH`'s arm at the JS boundary still saw a fabric throw as foreign, so that entry's claim did not hold on Linux. The gap was also wider than the two static libc++ copies it described: `std::exception_ptr` split down the same seam, with `std::current_exception` binding to libstdc++ and `std::rethrow_exception` to fabric's libc++, which re-raises the exception with a class GNU's personality routine matches only against `catch (...)`. `inference-addon-cpp`'s `JsAsyncTask` round-trips errors through exactly that path, so an error raised inside fabric and rethrown across an async boundary reached JS as `INTERNAL_ERROR` / `"Unknown error"` whatever handler was in place. Measured on `llm-llamacpp`; the mechanism is in shared code rather than in any one addon. Linux only; macOS, Windows, Android and iOS already share one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4519](https://github.com/tetherto/qvac/pull/4519)).

## [0.16.1] - 2026-09-16

### Changed

- `@qvac/fabric` dependency bumped `^0.14.0` -> `^0.15.0`. This is a hard floor rather than a courtesy bump: on Linux this addon's module and its C++ test binaries no longer embed a libc++ of their own — they link `-nostdlib++` and resolve the C++ runtime from `qvac__fabric@0.bare`, which first exports it in `0.15.0`. Paired with an older fabric the module still links, because ELF shared objects tolerate undefined symbols, and then fails to load on the first missing typeinfo. A caret on a `0.x` version locks the minor, so `^0.14.0` could not have resolved `0.15.0` on its own. Released as a patch rather than a minor so consumers already tracking the `0.16.x` line pick this up without a range change of their own.
- One C++ runtime per process means one copy of every `std::` typeinfo, and RTTI matches typeinfo by address rather than by name. An exception raised inside the shared runtime is therefore matched by type on the way out: this addon's own `catch (const std::exception&)` handlers, and `JSCATCH`'s equivalent arm at the JS boundary, now match a throw that came from fabric, where before it fell through to the catch-all and reached JS as `INTERNAL_ERROR` / `"Unknown error"`. Linux only; macOS, Windows, Android and iOS already shared one runtime with the addon. No API change. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md` ([#4477](https://github.com/tetherto/qvac/pull/4477)).

## [0.16.0] - 2026-09-15

### Changed

- `@qvac/fabric` dependency bumped `^0.13.0` -> `^0.14.0`, which carries `qvac-fabric` `10549.0.0#1` -> `10549.1.0` (an out-of-bounds tensor write in the MoE copy path, uninitialized ggml views after oversized MoE cache banks, the `mtmd` audio-encoder skip, native MTP compute-buffer sharing, and qwen4exp correctness backports). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.13.0` would not have resolved `0.14.0` on its own. No API change for this package from the fabric bump itself.
- NMT translation exercises none of 10549.1.0's MoE, multimodal-projector or speculative-decoding paths, so the bump keeps this package on the current shared runtime rather than a superseded one.

### Fixed

- GPU backend selection is now an explicit allowlist of Vulkan, Metal, OpenCL and CUDA ([#4329](https://github.com/tetherto/qvac/pull/4329)), rather than "any non-CPU ggml device". `use_gpu` and `gpu_backend` are documented accordingly: `gpu_backend` filters over eligible device names only, and any explicit selector resolving to OpenCL still bypasses the build-time `USE_OPENCL` guard. This landed after `0.15.0` with no version bump of its own, so this release is what publishes it. Bergamot remains CPU-only and unaffected.
- Also ships the iOS test-harness work from [#4399](https://github.com/tetherto/qvac/pull/4399) — hardlinked pre-staged models and iOS crash-report capture. `test/` only; no shipped code changes with it.

## [0.15.0] - 2026-09-10

### Changed

- `@qvac/fabric` dependency bumped `^0.10.0` -> `^0.13.0`, which carries `qvac-fabric` `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). This package consumes the shared runtime via npm rather than building the vcpkg port, so the range bump is what picks up the new fabric. A caret on a `0.x` version locks the minor, so `^0.10.0` would not have resolved `0.13.0` on its own. No API change for this package.
- Also ships work that landed after `0.14.0` with no version bump of its own: `qvac-lib-inference-addon-cpp` 1.4.0 adoption (#4320), the llm cpp-tests vcpkg cache fix (#4103), and the pnpm+nx monorepo foundation (#3543).

## [0.14.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.13.x` adopt the new build floor deliberately rather than automatically.

## [0.13.0] - 2026-08-29

### Changed

- `qvac-fabric` dependency bumped `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next perf follow-ups and the Vulkan top-k radix-select shader; no API change for this package).

## [0.12.0] - 2026-08-24

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime; no API change for this package).

## [0.11.0] - 2026-08-20

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).

## [0.10.1] - 2026-08-20

### Changed

- Keep `@qvac/registry-client` as a `^0.6.1` development dependency for
  IndicTrans registry downloads. It is no longer an optional peer, so consumer
  installs (SDK, CLI) are not pinned to `^0.4.0` / hyperdb 4.x.

### Fixed

- Declare all runtime modules required by the published model fetchers, mobile
  tests, and integration tests.
- Declare the Bergamot `bare-fetch` integration as an optional peer, report how
  to install lazy downloaders when requested, and preserve nested missing-module
  errors.

## [0.10.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (Adreno OpenCL MoE
  repack fix; no API change for this package).

## [0.9.0] - 2026-08-17

### Changed

- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule; no API change for this package).

## [0.8.0] - 2026-08-13

### Changed

- Content-identical republish of 0.7.0 under a collision-free version line.
  The package's 2025-era lineage still owns `0.7.1` on npm, so semver ranges
  around 0.7.0 (`^`/`~`) resolve to that obsolete pre-TypeScript artifact
  instead of the current release. `0.8.x` has no historic versions, restoring
  normal range semantics (`^0.8.0`) for consumers. No code changes.

## [0.7.0] - 2026-08-11

### Added

- `TranslationResponse` public type: `run()` resolves with the streaming
  response surface plus a typed `stats` property (`RuntimeStats`).
- `QvacErrorAddonMarian` and `ERR_CODES` are exported through a supported
  public path: `@qvac/translation-nmtcpp/lib/error`.

### Changed

- Inference is serialized through completion: `run()` holds its
  exclusive-queue slot until the returned response settles, and `runBatch()`
  goes through the same queue — a new job can no longer replace an active
  response mid-flight.
- The en→pt `>>por<<` handling moved into a named per-language-pair
  target-token table with documentation on why that pair needs the
  Opus-MT-style token.
- The native binding is resolved lazily on first use, so the package can be
  imported (for types, error codes, or the model fetchers) without a
  prebuild present.
- Documentation overhaul: batch translation documented for both backends,
  obsolete `params.mode` removed, cancellation documented accurately, new
  Model Registry / pivot-translation / API Reference sections (with
  `RuntimeStats` units and error codes), broken links and development
  instructions fixed, `docs/` architecture material refreshed and linked.

### Fixed

- A failed `activate()` during `load()` now destroys the just-created native
  instance and releases the logger bridge instead of leaking both.
- `getState().weightsLoaded` is set after a successful `load()`.
- `load()` after `destroy()` now rejects — destruction is permanent.
- `run()` before `load()` rejects with a clear "Model not loaded" error.

### Pull Requests

- [#3753](https://github.com/tetherto/qvac/pull/3753) - fix[api]: address
  translation-nmtcpp package-review findings

## [10.0.0] - 2026-08-10

### Changed

- `qvac-fabric` dependency bumped `9840.1.1` -> `10069.0.0` (b10069 rebase; no
  API change for this package).

### Pull Requests

- [#3621](https://github.com/tetherto/qvac/pull/3621) - Sync all addons with
  fabric v10069.0.0

## [9.0.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.
- Update the Opus deprecation unit-test mock to the composed inference API used
  by `@qvac/infer-base` 0.5.x and newer.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [8.3.1] - 2026-08-03

### Fixed

- Linux arm64 prebuilds are now pinned to an ARMv8.0-A baseline. Marian defaults
  to `BUILD_ARCH=native`, and the `marian-dev` vcpkg port overrode that for
  Android arm64 and x64 but not Linux arm64, so the published module inherited
  the CI builder's instruction set: 7,227 SVE, 3,844 unguarded LSE and 63 LRCPC
  instructions with no runtime dispatch. Some sat in static constructors, so the
  module raised `SIGILL` during `dlopen` on any CPU below that floor — taking
  down the whole default worker, since it registers every engine plugin eagerly.
  Affected Cortex-A53/A55/A72/A76, Neoverse N1 and Ampere Altra. The rebuilt
  artifact audits clean.

  Pulled in as a `marian-dev` `1.0.0#1` override rather than a registry baseline
  bump, so nothing else moves
  ([qvac-registry-vcpkg#278](https://github.com/tetherto/qvac-registry-vcpkg/pull/278)).

  Trade-off: SVE autovectorization is no longer available in Marian's CPU
  kernels on SVE-capable hardware, and atomics fall back from LSE to `ldxr`/
  `stxr` exclusive loops. Marian's atomic traffic is in model construction and
  config paths rather than inference inner loops.

### Pull Requests

- [#3592](https://github.com/tetherto/qvac/pull/3592) - fix[notask]: pin
  ARMv8.0-A baseline for translation-nmtcpp linux-arm64 prebuilds
  (fixes [#3364](https://github.com/tetherto/qvac/issues/3364))

## [8.3.0] - 2026-08-03

### Changed

- Migrated the runtime wrapper and type declarations to TypeScript. Sources now live under `src/` and the published root JavaScript entrypoints (`index.js`, `marian.js`, `addonLogging.js`, `lib/*.js`) and their `.d.ts` declarations are generated from them and committed. Public API, CommonJS export shape, and translation output are unchanged.
- `marian` catch-blocks now route thrown values through an `errorMessage()` helper. Non-`Error` throwables (strings, plain objects, `null`) previously produced `undefined` in the error `adds` field — or threw a secondary `TypeError` while reading `.message` — and now yield the string itself or `'unknown error'`. Robustness only: error codes and control flow are unchanged, and only the human-readable message text differs.
- The `TranslationLogger` type and the C++→JS log forwarding moved into `lib/log-forward.js`, which carries no native dependency so the priority→level dispatch is unit-testable. `marian` re-exports `TranslationLogger`, so its public type surface is unchanged.

### Fixed

- `@qvac/translation-nmtcpp/addonLogging` again exposes `setLogger` and `releaseLogger` as ESM **named** imports. The generated CommonJS emit left `cjs-module-lexer` (Node's and Bare's CJS→ESM interop) with an empty named-export surface, so `import { setLogger } from '@qvac/translation-nmtcpp/addonLogging'` failed to link. The default import was unaffected.

### Pull Requests

- [#3468](https://github.com/tetherto/qvac/pull/3468) - chore: migrate translation-nmtcpp wrapper to TypeScript

## [8.2.1] - 2026-07-30

### Changed

- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.

## [8.2.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1` (training weight-repack
  disable, Metal `acc`/`set` threadgroup dispatch fix, and MoE/hybrid training
  loss scaling; no API change for this package).

## [8.1.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - rebase qvac-fabric to b9840 (9840.0.0)

## [8.0.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix).

## [7.2.2] - 2026-07-08

### Changed

- `qvac-fabric` dependency bumped `9341.1.5` → `9341.1.6` (clip flash-attention AUTO fallback on non-coopmat GPUs + bounded ggml-opencl driver submissions — fixes Android vision-encoder crashes on very large encodes; no API change for this package).

## [7.2.1] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, tetherto/qvac#2932).

## [7.2.0] - 2026-07-07

### Changed

- `qvac-fabric` dependency bumped `9341.1.4` → `9341.1.5` (Mali/Vulkan GPU projector optimizations — vendor-aware flash-attention gate, Valhall warptile tuning, layernorm fusion — plus OpenCL bidirectional-encoder attention and Adreno vision-encoder fixes; no API change for this package).

## [7.1.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.3` → `9341.1.4` (Qwen3-VL grid selection rewrite + CPU CLIP vision-encoder weight repacking for i8mm/AVX2 GEMM; no API change for this package).

## [7.0.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.0` → `9341.1.3` (Gemma-4 E2B vision-encoder Arm Mali/Vulkan attention speedup + encoder token-count fix; no API change for this package).

### Pull Requests

- [#3067](https://github.com/tetherto/qvac/pull/3067) - feat[api]: bump qvac-fabric to 9341.1.3 across consumers

## [6.3.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [6.3.0] - 2026-06-24

### Changed

- `qvac-fabric` dependency bumped `9341.0.0` → `9341.1.0` (Qwen3.5-VL multi-tile batching; no API change for this package).

## Pull Requests

- [#2839](https://github.com/tetherto/qvac/pull/2839) - feat[api]: bump qvac-fabric to 9341.1.0 (translation-nmtcpp)

## [6.2.1] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - Switch to static C/C++ windows runtimes

## [6.2.0] - 2026-06-22

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `9341.0.0`, which enables `GGML_BACKEND_DL` dynamic backend loading on desktop Linux: the Vulkan GPU backend and runtime-dispatched CPU micro-architecture variants now load as standalone modules from `prebuilds`. No public API change.

## Pull Requests

- [#2733](https://github.com/tetherto/qvac/pull/2733) - feat[api]: GGML_BACKEND_DL desktop backends (Vulkan) across fabric consumers

## [6.1.0] - 2026-06-18

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.2` (adds the OpenCL DocTR ops — `CONV_2D_DW`, `POOL_2D`, `HARDSWISH`, `HARDSIGMOID` — for the Adreno OpenCL backend; no behavioral change for this package).

## Pull Requests

- [#2617](https://github.com/tetherto/qvac/pull/2617) - feat[api]: DocTR Adreno OpenCL — direct regular conv (~0.72s on S25) + qvac-fabric 8828.1.2

## [6.0.1] - 2026-06-15

### Changed

- Bumped the `bare-fetch` dependency to the latest major (`^3.0.1`), aligning
  with the rest of the monorepo and removing the duplicate older `bare-fetch`
  major from the dependency tree.

## [6.0.0] - 2026-06-12

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.1` (adds the direct Metal `CONV_2D_DW` depthwise-convolution kernel).

## Pull Requests

- [#2536](https://github.com/tetherto/qvac/pull/2536) - feat[api]: DocTR depthwise convs via direct Metal CONV_2D_DW kernel

## [5.0.2] - 2026-06-11

### Fixed

- Updated the `bergamot-translator` vcpkg dependency to registry version `1.0.1`,
  which removes leftover crash-debugging stderr prints (`[BERGAMOT]` /
  `[BERGAMOT_SERVICE]` lines on every model load and translation). These prints
  bypassed the addon logger, so production apps with an error-only logger still
  saw info-level noise on stderr.

## [5.0.1] - 2026-06-06

### Changed

- Pinned to the Fabric revision used by the M-RoPE/iM-RoPE sliding-context work.

## Pull Requests

- [#2438](https://github.com/tetherto/qvac/pull/2438) - feat[notask]: add M-RoPE sliding context support

## [5.0.0] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [4.0.1] - 2026-05-26

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.2`.

## [4.0.0] - 2026-05-23

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.1`.
- Added the direct `bare-path` dependency required by the updated package tooling and build scripts.

## [3.0.0] - 2026-05-10

### Changed

- **`qvac-fabric` >= 8189.0.2**, switched from per-package overlay to the upstream registry.
- The upstream port now splits build features into `gpu-backends` (Metal/Vulkan/CUDA/OpenCL) and `llama`. `vcpkg.json` opts into `"features": ["gpu-backends"]` with `"default-features": false` — same Vulkan/Metal/OpenCL backends as before, no llama (nmtcpp doesn't use it).

## [2.1.1] - 2026-05-04

### Added

- Exported `RuntimeStats` interface in `index.d.ts` with fields: `totalTokens`, `totalTime`, `decodeTime`, `TPS` (required), `encodeTime`, `TTFT` (optional — GGML backend only). Matches C++ backend output for SDK type-safety.

## [2.1.0] - 2026-04-22

### Added

- Dynamic GGML backend loading for GPU acceleration. The NMT addon now discovers GGML backend plugins (OpenCL, Vulkan) at runtime via a new `NmtLazyInitializeBackend` singleton, mirroring the LLM addon's `LlamaLazyInitializeBackend` pattern.
- New `backendsDir` config param — points at the directory containing GGML backend `.so` plugins (e.g. the Android APK's native-lib path), unblocking GPU-backed inference on Android.
- New `openclCacheDir` config param — caches compiled OpenCL kernels for faster startup on subsequent loads.
- GPU backend `.so` plugins are installed into prebuilds via the `GGML_AVAILABLE_BACKENDS` CMake loop.

## [2.0.3] - 2026-04-15

### Added

- `lib/indictrans-model-fetcher.js` — downloads IndicTrans2 GGML models from the QVAC registry when not found locally
- `@qvac/registry-client` as devDependency for IndicTrans model downloads
- Package export for `./lib/indictrans-model-fetcher`

### Changed

- `examples/pivot.example.js` — auto-downloads Bergamot models (es-en, en-it) from Firefox CDN via `ensureBergamotModelFiles()`
- `examples/indictrans.js` — auto-downloads IndicTrans model from QVAC registry via `ensureIndicTransModelFile()`

## [2.0.2] - 2026-04-14

### Fixed

- Fixed npm package page not rendering README by re-publishing after access change

## [2.0.1] - 2026-04-13

### Changed

- Bumped `qvac-fabric` dependency from 7248.2.2 to 7248.2.3

## [2.0.0] - 2026-04-08

### Changed

- **Breaking**: Constructor now accepts `{ files, params, config }` instead of `{ loader, diskPath, modelName, params }, config`. Addons receive resolved file paths directly — no loader abstraction.
- **Breaking**: No longer extends `BaseInference`. `TranslationNmtcpp` is now a standalone class owning its own lifecycle, logger, and run serialization via `exclusiveRunQueue()` from `@qvac/infer-base`.
- Replaced internal `_jobToResponse` Map boilerplate with `createJobHandler()` from `@qvac/infer-base@0.4.0`
- Switched `QvacResponse` import from `@qvac/response` to `@qvac/infer-base`
- Removed `pauseHandler`/`continueHandler` from response construction (deprecated in single-job model)
- Added `@qvac/logging` as direct dependency (previously transitive via BaseInference)

### Removed

- `BaseInference` inheritance — addon owns its own `load()`, `run()`, `unload()`, `destroy()`, `getState()`
- `WeightsProvider` dependency — addon no longer downloads weights; SDK resolves all file paths before creating the addon
- `@qvac/dl-hyperdrive` and `bare-path` dependencies
- `_downloadWeights()`, `_downloadPivotWeights()`, `_getFilesToDownload()`, `_getPivotFilesToDownload()`, `_getVocabularyPaths()` methods
- `loader`, `diskPath`, `modelName` constructor parameters
- Bergamot pivot model `bergamotPivotModel.loader` / `bergamotPivotModel.weightsProvider` — pivot file paths now passed via `files.pivotModel`, `files.pivotSrcVocab`, `files.pivotDstVocab`

### Updated

- Examples updated for new constructor — use local file paths or `bergamot-model-fetcher` for auto-download
- Removed `example.hd.js` and `pause.example.js` (redundant — `quickstart.js` covers basic translation, NMT has no pause support)
- Removed HyperdriveDL from all examples — `indictrans.js` and `pivot.example.js` now accept local paths via env vars
- SDK NMT plugin passes resolved file paths via `files` shape instead of creating `FilesystemDL` loader

## [1.0.1] - 2026-04-08

### Changed

- Bumped `inference-addon-cpp` vcpkg dependency to >=1.1.5
- Removed legacy model download script (`scripts/download_model_from_s3.sh`)
- Cleaned up documentation and comments

## [1.0.0] - 2026-03-31

### Breaking Changes

- **Removed Opus/Marian GGML model support** — Loading a GGML model file with `model_type` 0 (`MODEL_MARIAN`) or 2 (`MODEL_MARIAN_V2`) now throws a clear runtime error: `"Opus/Marian models are no longer supported. Only IndicTrans (model_type=1) is supported."` Only `MODEL_INDICTRANS` (type 1) is supported for GGML inference. The Bergamot backend is unaffected.

### Removed

- `MODEL_MARIAN` and `MODEL_MARIAN_V2` enum values and all associated C++ code paths from the GGML backend (encoder, decoder, loader, tokenization, beam search)
- `modelIsMarian()` utility function and all call sites
- Marian-specific: `bad_word_ids` loading, learned positional embeddings, `final_logits_bias`, SiLU FFN branches, V2 header parsing, `marian_tokenize()` function
- `convert_opus_to_ggml.py` conversion script
- Marian C++ unit tests (`nmt_model_wrapper_test_marian.cpp`)
- Opus benchmark results, released-models list, and model-conversion-test CI workflow
- `qvac` (GGML/Opus) translator option and `is_quantized_model` input from benchmark workflow

### Fixed

- Restored `TEST_P` parameterized test definitions for `NmtCppModelWrapperTest` (were lost when Marian test file was deleted)
- Pinned `bare-process` to `>=4.2.2 <4.4.0` to work around upstream stdin regression in v4.4.0

### Changed

- Renamed internal `marian_ctx` variable to `nmt_ctx` in loader
- Benchmark workflow default translator changed from `qvac` to `qvac_bergamot`
- CI cpp-tests workflow only downloads IndicTrans model (Opus model downloads removed)

## [0.8.0] - 2026-03-27

### Breaking Changes

- **Deprecated `ModelTypes.Opus`** — Removed `Opus` from `TranslationNmtcpp.ModelTypes`. Passing `modelType: 'Opus'` to the constructor now throws a deprecation error recommending `ModelTypes.Bergamot` instead.

### Removed

- `Opus` property from `static ModelTypes` object
- `readonly Opus: "Opus"` from TypeScript declarations
- Opus GGML integration test (`ggml-opus.test.js`)
- `runGgmlOpus` function from mobile test runner

### Added

- Deprecation guard in constructor for `modelType === 'Opus'`
- Unit tests for Opus deprecation behavior (`opus-deprecation.test.js`)

## [0.7.1] - 2026-04-08

### Changed

- Migrated Bergamot vcpkg dependencies (bergamot-translator, intgemm, ruy, simd-utils, ssplit) from local overlay ports to the shared qvac-registry-vcpkg registry
- Removed local marian-dev vcpkg port (unused legacy port)
- Updated `vcpkg-configuration.json` to reference registry for Bergamot ports

## [0.6.1] - 2026-03-11

This release fixes a critical issue where pivot translation would hang indefinitely after completing the translation. The fix ensures proper job completion signaling for pivot translation workflows in Bergamot models.

## Bug Fixes

### Pivot Translation Hanging Fix

Fixed an issue where pivot translation through Bergamot models would hang after successfully completing the translation. The problem occurred because the C++ pivot translation model was sending statistics in a different format than expected by the JavaScript interface. The stats object from pivot models contained keys prefixed with model names (like `BERGAMOT : ->TPS`) instead of the plain `TPS` field that the JavaScript code was checking for. The fix improves the stats detection logic to recognize statistics objects by checking for multiple possible stats-related keys, making it more robust and future-proof against changes in the C++ layer's stats format.

## [0.6.0] - 2026-03-06

This release enhances the JavaScript interface for pivot translation support in Bergamot models. The improvements make it easier to configure pivot translation workflows through a dedicated configuration object, with better separation of concerns between primary and pivot model resources.

## Features

### Enhanced Pivot Translation Configuration

The JavaScript interface now supports a dedicated `bergamotPivotModel` configuration object that encapsulates all pivot-specific settings. This allows users to specify separate loaders, disk paths, model names, vocabulary files, and configurations for the pivot model independently from the primary model. The pivot model's vocabulary paths are now correctly passed under the `config` object, following Bergamot's expected structure for proper initialization. Each model in the pivot chain can use its own resource loader, enabling more flexible deployment scenarios where models might be stored in different locations or retrieved through different mechanisms.

## Bug Fixes

### Pivot Model Example Corrections

Fixed incorrect model names in the pivot translation example that prevented the example from running successfully. The example now uses the correct model file names for the translation pipeline.

## Other

Minor improvements to code organization include fixing a typo in log messages ("supplued" → "supplied") and consolidating pivot vocabulary configuration logic for better maintainability.

## [0.5.0] - 2026-03-05

### Added
- Cancellation support for pivot translation by implementing `IModelCancel` in `PivotTranslationModel`.

### Changed
- Aligned pivot translation internals with the shared addon model lifecycle and updated model interface wiring for `PivotTranslationModel`.
- Updated native build integration so pivot translation sources are compiled and linked consistently across package targets.

## [0.4.0] - 2026-03-05

This release adds pivot translation support so a single request can be translated through an intermediate language using two configured models. It also aligns the translation model with the shared `IModel` interface to improve consistency with other inference add-ons. Together, these updates make multi-hop translation flows easier to configure while preserving existing single-model usage.

## Features

Pivot translation is now available through a dedicated `PivotTranslationModel` that chains two `TranslationModel` instances and supports both single-text and batch processing flows. The JavaScript addon creation path now detects optional `pivotModel` configuration and automatically initializes either the pivot pipeline or the existing single-model pipeline based on user configuration. Build integration was updated to compile and link the new pivot model implementation as part of the addon.

## Other

The package API surface was cleaned up by promoting `processBatch` to the public `TranslationModel` interface to support pivot composition, and by removing unused includes in translation model headers and implementation files.

## [0.3.9]
2026-02-25

### Fixed
- Batch run API fix for correct batch translation handling (#549)
- Replaced inline sanity-checks with shared reusable action for fork PR compatibility (#521)
- Updated addon-cpp version constraint to match actual 1.x API usage (#520)

## [0.3.1]
2026-01-13

### Added
- TypeScript type declarations for `addonLogging` subpath export

## [0.3.0]
2025-01-08

### Added
- TypeScript type declarations (`index.d.ts`) - migrated from `@qvac/sdk` and aligned with runtime API
- CI job for type declaration validation (`ts-checks`)
- `test:dts` script for type checking

## [0.2.1]
2026-01-03

### Added
- Batch Support in Bergamot Wrapper (#429) - Add batch translation API for improved performance
- Performance Logging (#448) - Add tokens/second performance logging
- Addon Logging JS Interface (#412) - Add logging interface from C++ to JS
- Enable and test 6 IndicTrans model variants
- Bergamot batch evaluation with FLORES dataset (#445)
- Bergamot backend test integration on Android (#444)
- iOS test workflow (#441) - Make test runs available on iOS via workflow
- Android integration tests (#420) - Add automatic tests on mobile platforms
- Model conversion test workflow (#381)
- Bergamot benchmarking (#433)
- IndicTrans model integration tests - Test English to Hindi translation
- Re-enable C++ unit tests for IndicTrans - Previously disabled due to model loading issues

### Changed
- C++ lint stage (#442) - Add clang-tidy linting to CI
- Freeze vcpkg version on macOS (#432) - Improve build reproducibility
- Add core team to CODEOWNERS (#447, #427)

## [0.2.0]
2025-12-20

### Added
- Bergamot NMT backend with multi-platform build support (#422)

## [0.1.10]
2025-11-27

### Added
- 16 KB page size support for Android 15+ compatibility (Google Play requirement)
- Linker flags for ARM64 Android and Linux builds to support both 4 KB and 16 KB page sizes

### Changed
- Updated bare dependencies to latest versions (bare-fs 4.5.1, bare-process 4.2.2, bare-stream 2.7.0, bare-subprocess 5.2.1)
- Updated GitHub workflows to use ubuntu-24.04 runners for prebuild jobs
- Updated Vulkan SDK repository from jammy to noble for Ubuntu 24.04 compatibility
- Added NDK environment configuration for Android builds (ANDROID_NDK_LATEST_HOME)

## [0.1.8]
2025-11-24

### Changed
- update cmake-bare version for better react-native-bare-kit compatability.

## [0.1.7]
2025-11-21

### Added
- Support for multilingual models with language prefix tokens (e.g., en-roa for Portuguese translation)
- Conversational dataset support for benchmarking
- Bergamot translator integration for quality benchmarking comparisons

### Fixed
- C++ linting errors (clang-tidy) - added NOLINT markers for FFI code compatibility
- C++ test workflow now fails if no tests are generated or executed (prevents false positive passes)

## [0.1.6]
2025-11-18

### Fixed
- Android addon loading by disabling Vulkan to avoid libvulkan.so dependency issues

### Changed
- Disabled Vulkan support for non-Apple platforms to improve Android compatibility
- Updated Vulkan configuration in whisper-cpp overlay to disable GGML_VULKAN on Android
- Set useGpu to false by default for CPU-only mode (GPU can still be enabled via config)

## [0.1.5]
2025-11-15

### Added
- Android ARM64 build support with Vulkan GPU acceleration
- Hyperparameter presets for benchmark workflow (default, fast)
- C++ test coverage reporting with llvm-cov
- Temperature parameter testing with deterministic behavior validation

### Changed
- Benchmark workflow uses preset-based hyperparameter configuration
- CI pipeline now properly fails when C++ tests fail (removed `continue-on-error`)
- Added cpp-quality checks to merge-guard for PR enforcement
- Increased integration test GCC version to match prebuild environment (GCC 13)

### Fixed
- Benchmark workflow triggering issue (GitHub Actions 10-input limit exceeded)
- GLIBCXX version mismatch in integration tests by installing libstdc++-13-dev
- Variable shadowing in nmt.cpp (g_optimal_threads)

## [0.1.4]
2025-01-10

### Added
- Portuguese model support
- Benchmarking with SDK integration
- Evaluation tools and metrics

### Changed
- Performance optimizations in NMT core
- Thread management improvements

### Fixed
- Various NMT core fixes and stability improvements
