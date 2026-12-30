# Changelog

## [0.16.0] - 2026-12-29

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

## [0.15.0] - 2026-12-22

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

## [0.14.0] - 2026-12-17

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

## [0.13.0] - 2026-12-11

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

## [0.12.0] - 2026-12-08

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

## [0.11.0] - 2026-12-04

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
- The addon no longer binds `@qvac/fabric` itself at load: `binding.js`
  loads `@qvac/fabric` first, which provides the vector-index runtime,
  including the shared vector-index DLL on Windows
  ([#5882](https://github.com/tetherto/qvac/pull/5882)).

## [0.10.0] - 2026-12-02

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

## [0.9.0] - 2026-11-30

### Added

- Exposed the TurboVec features of `@qvac/fabric` 0.33 that the addon did not
  reach yet:
  - `threads` constructor option, `setThreads(n)` and a `threads` getter:
    searches, adds and TurboVec calibration on an index can split their work
    across up to 256 threads from fabric's shared pool. Results do not depend
    on the count. The default stays 1.
  - `sync(path)` saves a TurboVec index incrementally, writing only what
    changed since its last sync to that path.
  - `toBytes()` and the static `IdMapIndex.fromBytes()` keep a TurboVec
    snapshot in memory instead of a file. The bytes are those `write()` puts
    in the file. The `serializedSize` getter gives their length without
    serializing.
  - `ids()` resolves to every live ID as a `BigUint64Array`.
  - `turbovec-q3` storage (`bitWidth: 3`), TurboVec's 3-bit mode.
  - `write(path, { durability: 'fast' })` skips the fsyncs on TurboVec
    storage.
  - `storage` getter, which tells TurboVec q4 from generic q4, and a `legacy`
    getter for a TurboVec index loaded from a v3 snapshot.

## [0.8.1] - 2026-11-27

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

## [0.8.0] - 2026-11-23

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

## [0.7.0] - 2026-11-19

### Breaking

- Every `IdMapIndex` call that reads or changes the index now returns a
  promise and runs on a worker thread owned by the addon instead of the JS
  thread, so a large IVF build, search or load no longer stalls every other
  request in the process. This covers `addWithIds()`, `addLogged()`,
  `remove()`, `removeLogged()`, `compact()`, `compactDelta()`, `contains()`,
  `search()`, `searchFiltered()`, `prepareFilter()`, `buildIvf()`,
  `searchIvf()`, `prepare()`, `write()`, `setStagedSearch()`,
  `IdMapIndexFilter#search()` and the static `load()`, `loadMmap()` and
  `loadWithDelta()`. Await each call; bad arguments reject instead of
  throwing. There is no synchronous variant.
- `dispose()` on an index or an `IdMapIndexFilter` returns a promise that
  resolves once the native index or filter has been freed, and rejects if
  freeing it fails. The index cannot be used after the call; calls that
  have not started reject, and a running call finishes first.
- The `length`, `calibrated` and `stagedSearch` getters report the state after
  the last call that finished, and never wait for calls still in progress.
- Native errors are inference-addon-cpp `StatusError`s, as in the other
  addons: `error.code` is `"[ TurboVec :: <category> ]"`, for example
  `"[ TurboVec :: InvalidArgument ]"`, instead of the bare category. An
  error from the native index keeps its category as `error.message`, for
  example `"BadMagic"`.

### Added

- Calls on one index run one at a time, in call order. Across indexes, long
  work (adds, builds, loads, writes, compaction, `prepareFilter()`,
  `setStagedSearch()`) runs on
  one worker thread and searches on another, so a build or a large
  allow-list never holds up a search. Input arrays are copied when the call
  is made.
- Every call takes an optional `{ signal }` (`AbortSignal`, for example from
  `bare-abort-controller`, which callers install themselves). A call that has
  not started when the signal aborts is skipped, including one already
  waiting for a worker thread. A running call rejects at once with
  `signal.reason` while its native work runs to the end: a search's result
  is dropped, a loaded index or prepared filter is freed, and a mutation
  still takes effect.

### Changed

- The addon runs its jobs through inference-addon-cpp's `JsAsyncTask`, on the
  addon's own worker threads (`JsAsyncTask::runOn`), and reads its arguments
  with inference-addon-cpp's JS helpers. The native build requires
  `qvac-lib-inference-addon-cpp` 1.7.0 or newer.
- The addon pins its native library in memory once its worker threads start,
  as the other addons do: those threads outlive any one Bare environment, so
  the library stays loaded when a worklet that used it ends.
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
- `buildIvf()` disposes every prepared filter, as the mutation methods do. On
  TurboVec storage, fabric 0.31 stores the rows grouped by IVF list during the
  build and refuses filters prepared before it. On every storage, a filter
  used after `buildIvf()` now rejects with `IdMapIndexFilter has been disposed`, so
  prepare filters again after building IVF state.
- On TurboVec storage, IVF search scores far fewer blocks after the build. The
  build also reorders the stored rows, so any search after it can return tied
  scores in a different order, and `write()` saves the rows in IVF list order.
  TurboVec orders tied scores by stored row, not by ID; the README and the
  `search()` docs now say so.

## [0.6.0] - 2026-11-16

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

## [0.5.1] - 2026-11-11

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

## [0.5.0] - 2026-11-09

### Breaking

- Search on a TurboVec index now scores every vector by default. Staged
  search, which 0.4.0 ran from 32,768 vectors and the JS API could not turn
  off, is off on every index the addon creates or loads, so results match a
  full scan again. Call `setStagedSearch(true)` for the faster, lower-recall
  path. The setting is not saved in snapshots
  ([#5513](https://github.com/tetherto/qvac/pull/5513)).
- `@qvac/fabric` dependency bumped `^0.26.0` -> `^0.28.0`, which carries
  `qvac-fabric` `11739.0.0` -> `11739.1.1`. This package now calls
  `ggml_vec_index_load_with_flags`, which 0.26.x does not export, so every
  addon loaded in one process must resolve `@qvac/fabric` 0.28. Mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.28.0` together
  ([#5513](https://github.com/tetherto/qvac/pull/5513)).

### Added

- The first `addWithIds()` of at least 1000 rows to a fresh TurboVec index
  calibrates it from that batch before encoding, as upstream turbovec 0.9 did,
  restoring the TQ+ recall gain that 1.1.2 no longer fits on its own. The fit
  uses the whole batch up to 4096 rows, otherwise 4096 rows spread evenly
  across it. Smaller first batches, later adds and loaded indexes are not
  calibrated ([#5513](https://github.com/tetherto/qvac/pull/5513)).
- `calibrated` reports whether a TurboVec index is calibrated, and
  `stagedSearch` / `setStagedSearch()` read and set staged search
  ([#5513](https://github.com/tetherto/qvac/pull/5513)).

### Changed

- TurboVec `dim` can now be any multiple of 8 up to 16384, matching fabric,
  instead of at most 1024 ([#5513](https://github.com/tetherto/qvac/pull/5513)).
- Loading a large TurboVec index no longer builds the staged-search caches
  only to drop them, so it loads faster and with a lower peak memory
  ([#5513](https://github.com/tetherto/qvac/pull/5513)).

## [0.4.0] - 2026-11-04

### Breaking

- TurboVec storage moves to upstream turbovec 1.1.2. A new TurboVec index
  writes turbovec's v8 snapshot container (magic `TV8\0`), which 0.3.x cannot
  load. Snapshots written by 0.3.x still load
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).
- Search on a TurboVec index not loaded from a 0.3.x snapshot runs in stages
  from 32,768 vectors at 2 or 4 bits with a `dim` that is a multiple of 32, on
  aarch64 (4 bits needs the dot-product extension) and on x86 with AVX-512 F,
  BW, VBMI and VNNI. Returned scores are exact, but the ids can differ from a
  full scan's, and the JS API cannot turn it off
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).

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
- The JS constructor still limits TurboVec `dim` to 1024, below the 16384
  that fabric now accepts. No other API change for this package.

## [0.3.1] - 2026-10-29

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

## [0.3.0] - 2026-10-27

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

## [0.2.1] - 2026-10-26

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

## [0.2.0] - 2026-10-20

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

## [0.1.1] - 2026-10-15

### Fixed

- On Windows, the addon now binds the delay-loaded `@qvac/fabric` runtime
  when it loads, so a first fabric call on a worker thread cannot fail with
  `0xC06D007E` ([#5121](https://github.com/tetherto/qvac/pull/5121)). Loading throws an error naming the fabric
  module if the bind fails.

## [0.1.0] - 2026-10-15

### Added

- Initial release: the `IdMapIndex` and `IdMapIndexFilter` vector index
  from `@qvac/embed-llamacpp`, with the same API, error names and
  `.tvim`/`.tvid` snapshot formats: `f32`, `q8`, `q4`, `turbovec-q4` and
  `turbovec-q2` storage, filtered and IVF search, mmap loading and delta
  logs. `@qvac/embed-llamacpp` drops its copy in 0.47.0; replace
  `@qvac/embed-llamacpp/idMapIndex` with `@qvac/turbovec-ggml/idMapIndex`, or
  import the class from the package root.
- C++ unit tests for the native wrapper.
