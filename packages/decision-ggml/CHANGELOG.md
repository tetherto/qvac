# Changelog

## [0.6.0] - 2026-12-29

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
- The runtime now matches the 12429.6.0 server-context port required by Decision.

## [0.5.1] - 2026-12-23

### Changed

- `device: 'gpu'` now chooses one GPU device as `@qvac/embed-llamacpp` does
  (`@qvac/llm-llamacpp` also accepts WebGPU, for its browser build), instead of
  giving llama.cpp every registered GPU: OpenCL on an Adreno GPU, else CUDA,
  else a discrete GPU (Vulkan, Metal), else an integrated one, in registry
  order within each. OpenCL on a non-Adreno GPU and RPC devices are not chosen.
  With no eligible GPU the load runs on the CPU, with a warning naming the
  rejected devices. On a multi-GPU host the model now runs on one card instead
  of splitting its layers across all of them; with `gpu_layers` set, a model
  larger than that card no longer spills onto the others, and there is no key
  to pick another card.
- The projector (`mmproj`) runs on the model's device rather than llama.cpp's
  first GPU. On Android it runs on the GPU only when an Adreno 800-series or
  newer GPU is detected (the highest tier across the GPU devices, as llm reads
  it), as llm's and embed's projector default; otherwise it runs on the CPU.
  Unlike llm and embed, decision has no `mmproj_use_gpu` key to override this.

## [0.5.0] - 2026-12-22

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
- This addon builds `server-context` from `qvac-fabric` `12429.5.0`
  (`qvac["qvac-fabric"]`), so 0.5.0 loads only with an `@qvac/fabric` built
  from `12429.5.0`, 0.41.0 today, while 0.4.x stays on 0.40.0.
- This package needed no code change for the new fabric.

## [0.4.1] - 2026-12-18

### Fixed

- `device: 'cpu'` now gives llama.cpp no GPU device, as `@qvac/llm-llamacpp`
  and `@qvac/embed-llamacpp` do with `--device none`. It used to keep only the
  layers and the projector off the GPU: llama.cpp still took every registered
  GPU device and offloaded large batches (an encoder's input, image
  embeddings) to it, so a CPU load still ran the GPU backend. On a Pixel 10 Pro
  that aborted the app with the Vulkan
  `GGML_ASSERT(result.block_cols % result.subgroup_size == 0)` even with
  `device: 'cpu'`.

## [0.4.0] - 2026-12-17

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
- This addon builds `server-context` from `qvac-fabric` `12429.4.0`
  (`qvac["qvac-fabric"]`), so 0.4.0 loads only with an `@qvac/fabric` built
  from `12429.4.0`, 0.40.0 today, while 0.3.0 stays on 0.39.0.
- This package needed no code change for the new fabric.

## [0.3.0] - 2026-12-11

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
- This addon builds `server-context` from `qvac-fabric` `12429.3.0`
  (`qvac["qvac-fabric"]`), so 0.3.0 loads only with an `@qvac/fabric` built
  from `12429.3.0`, 0.39.0 today, while 0.2.0 stays on 0.38.0.
- `backendsDir` is deprecated and ignored; `@qvac/fabric` discovers the
  backend modules ([#6142](https://github.com/tetherto/qvac/pull/6142)).
- This package needed no code change for the new fabric.

## [0.2.0] - 2026-12-08

### Changed

- `@qvac/fabric` dependency bumped `^0.37.0` -> `^0.38.0`, which carries
  `qvac-fabric` `12429.1.0` -> `12429.2.0`
  ([#6205](https://github.com/tetherto/qvac/pull/6205)): the memory fit counts
  the host weights a load keeps resident (CPU-repacked weights, and mapped
  weights next to a GPU that shares host memory); CUDA flash attention compiles
  four more K/V type pairs, and the Windows CUDA module runs NVRTC fusion, which
  needs `nvrtc64_*.dll` in the CUDA toolkit or backend selection falls back to
  Vulkan; macOS arm64 and iOS builds can run the Core ML FFN sidecar; and
  `ggml_farthest_point_sample` and split-half Flux RoPE are added. The mobile
  dev and peer dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios`
  move to `^0.38.0` with it.
- `@qvac/fabric` 0.38 moves the RPC protocol 121 -> 122 (it appends
  `GGML_OP_FARTHEST_POINT_SAMPLE`; no existing op id moves) and adds
  `model_copied` and `model_wrapped` to `common_device_memory_data` in
  `common/fit.h`, so native code built against its headers needs the 0.38
  runtime. Every addon loaded in one process must resolve the same
  `@qvac/fabric` minor, and RPC peers must run the same release. Mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.38.0` together.
- This addon builds `server-context` from `qvac-fabric` `12429.2.0`
  (`qvac["qvac-fabric"]`), so 0.2.0 loads only with an `@qvac/fabric` built from
  `12429.2.0`, 0.38.0 today, while 0.1.1 stays on 0.37.0.
- This package needed no code change for the new fabric.

## [0.1.1] - 2026-12-08

The first published release; 0.1.0 was never published.

### Added

- `@qvac/decision-ggml`, QVAC's decision addon. `DecisionEngine` runs upstream
  llama.cpp decision models (laya, openjev, lev, kev, clef, ...) in-process
  through upstream's `server-context`, which this addon links statically from
  its own build of the `qvac-fabric` port, at the version the installed
  `@qvac/fabric` runtime records. It refuses to load against an
  `@qvac/fabric` runtime built from another port.
  - Requests and results use upstream's `/v1/systemone` shapes; `info()`
    reports the model's decision capabilities.
  - `states` answers several states in one run, sent to upstream concurrently
    so its slots batch them; results keep the input order.
  - Unset, `parallel` is llama-server's own default: 4 slots sharing one KV
    cache.
  - `info()` reports `noul` as `probability`, `expected_rating` (lev) or
    `unknown` for a type this addon does not list, and `max_input_tokens`;
    for a causal model that is each slot's share of the context, so a batch
    of states that each fit it cannot together run out of KV cache.
  - The nesting limit applies to each value a request carries (a state, the
    instructions, each criteria entry) from where it starts, 128 levels for
    each, as the SDK counts them. Upstream counts its own 128 levels from the
    prompt input it builds, so it can reject a value a few levels sooner (an
    invalid request too).
  - `info()` reports `score_levels` as upstream's own parser accepts them for
    the loaded model (`null` without score questions) and `score`:
    `expected_level`, or `median_level` for lfm3-d1 and lfm3-d1-omni. The
    question types allow omitted or `null` instructions, for the models that
    take none (openbmb-minicpm-ocr-jev).
  - Runtime stats count a batch's input tokens over all its states. A batch
    serializes each state's request when a worker claims it, so its memory
    is the request once plus one request per worker, not one per state.
  - A non-causal model (Laya) reads up to `batch_size` tokens (2048 by
    default) in one pass; a longer input is rejected with
    `DECISION_INVALID_REQUEST`, not reported as an execution failure.
  - With a projector, each media file is checked from its header against
    `image_max_megapixels` (default 50) and `audio_max_seconds` (default 600)
    before it is decoded; a file over a limit is a rejected request
    (`DECISION_INVALID_REQUEST`).
  - One request runs at a time and a second is rejected while it does;
    cancellation reaches a job even before its run starts.
  - A model without decision metadata is rejected from its GGUF header before
    loading, and a request rejected by the model fails with `err.code`
    `DECISION_INVALID_REQUEST`.
  - Load errors carry this addon's own ID, `[ Decision :: <code> ]`.
  - Laya checkpoints run in upstream format, converted from their Hugging Face
    checkpoints with upstream's converter. Fabric-format Laya files do not
    load.

### Changed

- `@qvac/fabric` dependency bumped `^0.36.0` -> `^0.37.0`, which carries
  `qvac-fabric` `12429.1.0` -> `12429.1.0`
  ([#6183](https://github.com/tetherto/qvac/pull/6183)): the same port, with
  the runtime now exporting what `server-context` uses and recording the port
  it is built from, which this addon checks when it configures and loads.
  This package needed no code change for the new fabric.
