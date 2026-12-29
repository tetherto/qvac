# Changelog

## [Unreleased]

### Fixed

- `finetune` ignores a pause checkpoint whose save was interrupted, so it
  resumes from the last complete one instead of starting from scratch.

## [0.84.0] - 2026-12-29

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
- The browser build now pins the same Fabric source as the native runtime.
- On Linux and Windows, a load that places the model on Vulkan devices only sets
  fabric's `LLAMA_GDN_DEFERRED=1` while fabric creates its contexts, so
  speculative decoding on gated delta net models (`qwen35`, `qwen35moe` and
  `qwen4exp`) uses the deferred commit: a verify step writes one recurrent state
  per sequence and replays the accepted tokens, instead of one state per draft
  position. On `qwen4exp` it also splits speculative batches per sequence.
  `assessFit` projects the same recurrent memory. A `LLAMA_GDN_DEFERRED` value
  that the process sets itself is kept, and `LLAMA_GDN_DEFERRED=0` keeps the
  per-position states. Android, CPU, CUDA, Metal, OpenCL, XDNA, RPC, mixed and
  partially offloaded loads are unchanged. A load or fit that needs the other
  setting waits until a load in progress has created its contexts. Saving a
  deferred state, as a cache checkpoint does, replays its pending rows on the
  CPU, so greedy output that starts from a restored checkpoint can differ from a
  fresh run where two tokens are nearly tied.

## [0.83.0] - 2026-12-22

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
- RPC peers must match the new protocol: use `@qvac/ggml-rpc-server` 0.18.0 or
  newer.
- The browser build compiles the fabric from the `v12429.5.0` tag.
- This package needed no code change for the new fabric.

## [0.82.0] - 2026-12-17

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
- The browser build compiles the fabric from the `v12429.4.0` tag.
- This package needed no code change for the new fabric.

## [0.81.0] - 2026-12-15

### Added

- `generationParams.top_logprobs: k` (1 to 50) emits a `logprobs` event for
  each sampled token, before any text it adds, with the sampled token and the `k`
  most likely tokens as `{ id, text, logprob }`, and collects them in
  `response.logprobs` ([#6199](https://github.com/tetherto/qvac/pull/6199)).
  They come from the raw logits (log-softmax over the whole vocabulary), before
  temperature, grammar or any other sampler, as llama-server computes them by
  default. It is rejected in a batch `run()`, with speculative decoding and
  with backend sampling.
- `generationParams.continue_final_message: true` leaves the last message,
  which must be an assistant message, open and generates its continuation right
  after its `content`; the output holds only the new text
  ([#6199](https://github.com/tetherto/qvac/pull/6199)). The fabric's chat
  templates render the open message, as llama-server's assistant prefill does.
  It is rejected on a message with `tool_calls`, with empty `content` or with a
  reasoning block it does not close, when only the legacy (non-Jinja) renderer
  can render the conversation, and together with `grammar`, `json_schema`, a
  `tool_choice` that demands a call, or a grammar or JSON schema set at load.
- `spec-draft-n-short` and `spec-draft-long-cost` for lattice drafters
  (DFlash2, DSpine and LiliCorr drafts, run by `draft-dflash` or `auto`). A
  nonzero `spec-draft-n-short` fails the load with `InvalidArgument` below
  `spec-draft-n-min`, with another type (including one `auto` detects), or
  when fabric throws while initializing the speculative state, such as for a
  draft that is not a lattice drafter
  ([#6316](https://github.com/tetherto/qvac/pull/6316)).
- `coreml-ffn-vision` (and `no-coreml-ffn-vision`) runs part of the Qwen3.5-2B
  and 4B vision encoder FFN through Core ML on macOS arm64 and iOS. Fabric
  offers the option only to its multimodal tools, so the addon now reads it and
  passes `coreml-ffn-cache` (now documented) to the vision context
  ([#6316](https://github.com/tetherto/qvac/pull/6316)).
- README rows for options that already passed through to fabric: `repack`
  (needed off for a DSpine draft whose output head stays on the CPU),
  `moe-cache-cpu-share`, `spec-draft-type-k` / `-v`, and the `f8_e4m3`
  KV-cache type (GPU kernels on CUDA only)
  ([#6316](https://github.com/tetherto/qvac/pull/6316)).

## [0.80.2] - 2026-12-15

0.80.1 was not published: its web build failed on the old Fabric archive pin.

### Fixed

- The web build pins the Fabric `v12429.3.0` archive at its renamed
  `tetherto/qvac-fabric` repo and its new SHA-256, since the rename changed
  the archive's top folder and so its hash
  ([#6315](https://github.com/tetherto/qvac/pull/6315)).

- A `json_schema` reply from Inkling 1 or 2 now opens its text block before
  the JSON, as `<|message_model|><|content_text|>{...}<|end_message|>`. The
  JSON grammar used to start at the first generated token, so the reply could
  not open that block and its string fields filled with `...` or words copied
  from the prompt. With reasoning off (`reasoning_budget: 0`) the reply has no
  thinking block, since Inkling's template asks for thinking anyway and it
  would spend `predict` before the JSON; with reasoning on it thinks first, so
  give it enough `predict`. The reply keeps that framing, as every Inkling
  reply does, so strip it before `JSON.parse`; `@qvac/sdk` already does. Other
  models' `json_schema` grammar is unchanged
  ([#6268](https://github.com/tetherto/qvac/pull/6268)).

## [0.80.0] - 2026-12-11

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
- The browser build compiles the fabric from the `v12429.3.0` tag.

### Fixed

- A `ctx_size: 0` load starts from the model's trained context and, when that
  does not fit, the fit shortens it down to `fit-ctx` (default 4096). Such a
  load used to keep the full trained context, so `loadModel` failed and
  `assessFit` answered `does-not-fit` even where a shorter context fit
  ([#6232](https://github.com/tetherto/qvac/pull/6232)). The fit shortens the
  context before it moves layers off the GPU, so on a discrete GPU with
  `gpu_layers` unset, a `ctx_size: 0` load that ran at the full trained context
  with some layers on the CPU now runs at a shorter context. Set `ctx_size`
  explicitly to keep the full context.

## [0.79.0] - 2026-12-08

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
  silicon) count. A draft model's host weights count the same way.
- The browser build compiles the fabric from the `v12429.2.0` tag.

## [0.78.0] - 2026-12-08

### Added

- Browser builds run `assessFit()`, persistent caches and finetuning
  ([#5926](https://github.com/tetherto/qvac/pull/5926),
  [#6192](https://github.com/tetherto/qvac/pull/6192)). `docs/browser.md`
  describes each one.
  - `assessFit()` checks the request and, except for a CPU load, the GGUF
    metadata and load configuration as native does, then returns `unknown`,
    because WebGPU does not report free or total device memory. The reason is
    the native one: `cpu-load`, `lora-adapter`, `projector` or
    `fit-disabled`, else `measurement-failed`. As natively, a LoRA adapter is
    named without being opened, so it need not be downloaded yet.
  - `saveCache()` and keyed runs keep their cache files in OPFS, so a
    conversation continues after a page reload, and `discardCache()` leaves
    the file, as natively. As natively, `unload()` writes every conversation
    with unsaved turns, except ephemeral ones.
  - `finetune()` reports progress, pauses to a checkpoint and resumes from it,
    also after a reload, cancels, and stores periodic checkpoints and the final
    adapter in OPFS. It requires OPFS. Without `checkpointSaveDir`, checkpoints
    go to the `checkpoints` folder at the OPFS root, which every page of the
    origin shares. Operations the WebGPU backend does not implement run on the
    CPU, single-threaded, so browser training is much slower than native GPU
    training.
- `LlamaInterface.clearsPauseCheckpoints` reports whether the binding clears
  pause checkpoints itself on `cancel()`; `cancel()` then leaves them to it.
  Native bindings do not, so native `cancel()` is unchanged
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).

### Changed

- Browser keyed runs, except ephemeral ones, and `saveCache()` reject when
  OPFS is unavailable; cache files used to live only in the worker's memory.
  Browser `unload()` rejects when copying a cache file or a pending finetune
  output to OPFS fails, so that it can be retried; native logs a failed cache
  write at unload. Browser cache keys must be paths that name a file: a key with
  a `.` or `..` segment or a NUL is refused, and so is one that names a
  directory or sits under a file, where natively such a request runs without
  its cache
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).
- With `cache_checkpoint_storage: 'disk'`, browser builds keep the sequence
  snapshots in the worker's memory, never in OPFS, so they are lost on reload;
  saved cache files are separate and do persist. A `cache_checkpoint_dir`
  inside a `pause_checkpoint_step_*` folder is refused at load
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).
- Browser `cancel()` rejects when it cannot remove the pause checkpoint, where
  native only logs the failure. The removal is retried before the next
  `finetune()` and at `unload()`, which rejects while it still fails
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).
- Native and browser builds read finetune options, finetune event fields and
  the fit request through shared definitions, so a new native option reaches
  the browser too. Native behaviour is unchanged
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).
- The browser build compiles the fabric from the `v12429.1.0` tag, matching
  `@qvac/fabric` 0.36.1
  ([#5926](https://github.com/tetherto/qvac/pull/5926)).

### Fixed

- In browser builds, a job that ends after the WebAssembly engine has failed
  reports the engine failure, even when it succeeded or an output or progress
  listener threw, so the caller knows the model must be loaded again
  ([#6192](https://github.com/tetherto/qvac/pull/6192)).

## [0.77.0] - 2026-12-04

### Added

- Browser builds take raw media inputs with projection models, and run
  batch and concurrent inference when loaded with `parallel >= 2`, with
  per-response cancellation and live batch streaming as in the native addon
  ([#5907](https://github.com/tetherto/qvac/pull/5907)).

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
- The memory fit, the draft model's included, calls the `b12429` fit API,
  which takes the model paths as a list (`paths_model`) and reports
  `hp_ngl_skip`.
- With `spec-type: 'auto'`, `b12429` detects every DFlash-family draft,
  DSpark included, as `draft-dflash`, and the draft's head picks the DSpark
  driver at load; the load logs `draft-dflash`. The draft model path is now
  set before the default draft length is chosen, so a DSpark draft keeps
  DSpark's default instead of DFlash's 5.
- PIC images are rejected with the unknown-dimensions error: the fabric's
  `stb_image` v2.32 has no PIC decoder. Small PIC images used to load.
- The browser build compiles the fabric from the `v12429.0.0` tag.

## [0.76.1] - 2026-12-03

### Fixed

- Finetuning no longer aborts the process on its last optimizer step when
  `lrMin` is left at its default of 0. The cosine and linear schedules ended
  exactly at `lrMin`, and ggml rejects a learning rate of 0; the decay now
  stops one step short of `lrMin`, so `lrMin: 1e-8` is no longer needed as a
  workaround ([#6114](https://github.com/tetherto/qvac/pull/6114)).
- The finetuning learning-rate schedule spans every optimizer step when
  `batchSize` is below `contextLength`. It budgeted one step per sample, but
  training takes `contextLength / batchSize` steps per sample, so the steps
  past that budget all ran at the last decay step's near-zero rate and the
  adapter came out mostly untrained
  ([#6114](https://github.com/tetherto/qvac/pull/6114)).

## [0.76.0] - 2026-12-02

### Added

- An `unknown` `assessFit` result carries `reason`, typed as
  `FitUnknownReason`: `cpu-load`, `lora-adapter`, `projector`,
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

## [0.75.0] - 2026-12-01

### Added

- Set `generationParams.reasoning_effort` to choose a named reasoning level
  for one request on models with compatible chat templates. Leave it out to
  use the template’s default. An explicit unsupported level returns an error.
  The separate `reasoning_budget` setting can cap reasoning tokens
  ([#6052](https://github.com/tetherto/qvac/pull/6052)).

### Documentation

- The README's XDNA NPU note lists the weight types the fused decode layers
  take, and says that a model outside them loads and decodes on the host CPU,
  instead of failing at the first decode
  ([#5640](https://github.com/tetherto/qvac/pull/5640)).

## [0.74.1] - 2026-11-30

### Fixed

- Generated text keeps the special tokens the chat template marks as
  preserved, with or without tools, as llama-server does. Inkling 2 lost its
  `<|message_model|>`, `<|content_thinking|>`, `<|content_text|>`,
  `<|content_invoke_tool_json|>` and `<|end_message|>` markers, so its
  reasoning, answer and tool calls arrived as one unmarked string. Gemma 4's
  `<|turn>` now shows too when the model emits it. A preserved
  end-of-generation token is still not emitted. An assistant message in the
  history is not split into reasoning and answer when its template's thinking
  close also ends a user message (Inkling's `<|end_message|>`), so a replayed
  Inkling answer keeps its text. Pass earlier Inkling turns as `content`,
  `reasoning_content` and `tool_calls`: raw output sent back as `content`
  keeps its markers inside the template's own block
  ([#6055](https://github.com/tetherto/qvac/pull/6055)).

## [0.74.0] - 2026-11-27

### Fixed

- On a load with `parallel >= 2`, a job's `CacheTokens` reports the KV cells of
  its own slot (summed over its own requests for a batch). It reported every
  slot that finished since the scheduler was last idle, so a request that
  overlapped another one counted both, and it read positions where media on
  M-RoPE models takes more cells than positions
  ([#5986](https://github.com/tetherto/qvac/pull/5986)).
- On a load with `parallel >= 2`, `promptTokens`, the whole-model
  `CacheTokens` and the prompt tokens behind `ppTPS` count an image by the KV
  cells it fills, as the single-prompt path does. They counted its positions,
  so a cold image prompt reported fewer prompt tokens than its cache held
  ([#5986](https://github.com/tetherto/qvac/pull/5986)).
- On a load with `parallel >= 2`, a job's `ppTPS` reports how quickly its
  prompt was processed. The measurement excludes queue wait and includes time
  spent in shared batches that processed the job's prompt
  ([#5998](https://github.com/tetherto/qvac/pull/5998)).

## [0.73.1] - 2026-11-27

### Added

- The browser build loads multimodal projection models, LoRA adapters,
  external speculative draft models, and sharded main and draft GGUF models
  ([#5901](https://github.com/tetherto/qvac/pull/5901)). Media input in
  the browser is not supported yet.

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
  A 118 and a 119 RPC peer cannot connect, so `@qvac/llm-llamacpp` and
  `@qvac/ggml-rpc-server` must move together.
  This is a patch release, so existing caret ranges pick it up: mobile apps
  must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.34.0` together.
- This package needed no code change for the new fabric.

## [0.73.0] - 2026-11-23

### Breaking

Loads with `parallel >= 2` change as follows:

- The KV cache is unified, as llama-server's `--kv-unified`: the slots share
  one KV buffer instead of one each, and the addon limits each slot to its
  share of the pool. It is not configurable
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- A slot gets `ctx_size` (rounded up to a multiple of 256) divided by
  `parallel`, where its share used to be rounded up to a multiple of 256
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- With `ctx_size` unset or `0`, auto-fit picks the context of the whole pool,
  where it used to pick each slot's. Each slot gets the trained context
  divided by `parallel`: with `parallel: '4'`, a model trained on 32768
  tokens gives each slot 8192 instead of 32768. When memory is short and
  `ctx_size` is unset, fit's lower bound (`fit-ctx`, 4096 by default) also
  applies to the whole pool, so with `parallel: '4'` a slot can get 1024
  tokens where it kept at least 4096. To keep a slot size, set `ctx_size` to
  `parallel x` that size ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- On Vulkan, with flash attention off, or on CUDA older than Turing, decoding
  can be slower, because each slot's attention spans the shared buffer
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- MiniMax-M3 turns sparse attention off
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- Known issues until fabric gets the slot limit: DeepSeek V4 and V4.1 size
  each per-sequence cache to the whole buffer, so those caches take
  `parallel` times the memory and a load that fit before can run out of
  memory; models with long RoPE factors (for example Phi-3) use the long
  factors whenever `ctx_size` exceeds the model's original context, so their
  output changes ([#5832](https://github.com/tetherto/qvac/pull/5832)).
- Cache files saved with `parallel >= 2` now hold one KV stream (DeepSeek V4
  and V4.1 keep one per slot), which earlier versions cannot restore. Files
  saved by earlier versions with `parallel >= 2` still load. A file longer
  than the slot limit fails its request with `ContextLengthExeeded`; raise the
  limit or delete it. Any other file that fails to load fails its request with
  `UnableToLoadSessionFile`; delete it, and the next request on that
  `cacheKey` runs without it
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).

### Added

- Browser build: `LlmLlamacpp` runs in browsers on WebGPU. The addon's engine
  sources are compiled to WebAssembly with Emscripten and fabric 12032.0.0's
  WebGPU backend, and `prebuilds/web` ships wasm32 and Memory64 engines; the
  runtime loads one in a Dedicated Worker and reads models from OPFS without
  copying them into WebAssembly memory. See `docs/browser.md`
  ([#5890](https://github.com/tetherto/qvac/pull/5890)).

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
- RPC protocol 118: `@qvac/ggml-rpc-server` and `@qvac/llm-llamacpp` must
  both be on `@qvac/fabric` 0.33; a server and a client on different
  protocols cannot connect.
- `spec-type: 'draft-dflash'` drafts 5 tokens per step when
  `spec-draft-n-max` is not set, instead of 3, as llama-server does with
  fabric 0.33; so does `spec-type: 'auto'` when it detects a DFlash model.
  `spec-draft-n-min` is checked against that default. Other spec types keep 3.

### Fixed

- Loading a cached prompt longer than a slot's limit (`ctx_size / parallel`)
  now fails with `ContextLengthExeeded` when the cache loads, as documented.
  The check compared against the whole context, and now also counts the KV
  cells a multimodal prompt takes
  ([#5832](https://github.com/tetherto/qvac/pull/5832)).

## [0.72.1] - 2026-11-23

### Changed

- `image-max-megapixels` is also passed to fabric's mtmd-helper, which checks it
  against the size its own decoder reads
  ([#5783](https://github.com/tetherto/qvac/pull/5783)). The header check before
  the prompt is processed stays, so an oversized image is still rejected before
  the session cache changes, and formats stb_image cannot read (WebP, video) are
  still rejected rather than handed to ffmpeg.

### Fixed

- `assessFit` accepts `image-max-megapixels` (and `image_max_megapixels`), and
  rejects an invalid value as the load does. Before, it rejected the key as an
  unknown argument ([#5783](https://github.com/tetherto/qvac/pull/5783)).

## [0.72.0] - 2026-11-18

### Added

- DSpark speculative decoding (`spec-type: 'draft-dspark'` with
  `spec-draft-model`) and `spec-type: 'auto'`, which reads the type from the
  draft model's header, as llama-server's `--spec-type draft-dspark -md` and
  `-md` without `--spec-type`
  ([#5694](https://github.com/tetherto/qvac/pull/5694)).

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
- `assessFit` refuses a draft model or MTP head made for another model with
  fabric's `common_speculative_draft_mismatch`, as the load does:
  `the draft model does not match the model: <reason>`. It covers DFlash and
  DSpark drafters too, not only external MTP heads.

## [0.71.0] - 2026-11-16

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
- A draft model or MTP head made for another model now fails to load with
  `the draft model '<path>' does not match the model: <reason>`, from
  fabric's `common_speculative_draft_mismatch`. Fabric 0.30 refuses the
  mismatch inside its own load, before the addon's MTP-head check runs, so the
  error no longer reads `the MTP head '<path>' does not match the model`.
- RPC peers must match the new protocol: use `@qvac/ggml-rpc-server` 0.10.0 or
  newer.
- The addon no longer sets `LLAMA_RS_RAGGED=0` at backend init. Fabric 0.30
  checks each layer's device and falls back to the equal ubatch split when any
  of them lacks the ragged ops, an RPC server included, so qwen35 recurrent
  layers use ragged ubatches only where every device supports them. Set
  `LLAMA_RS_RAGGED=0` to keep the equal split everywhere.

### Fixed

- A cancel that landed after a token was streamed but before it was decoded
  dropped that token from the context and the cache, so `CacheTokens` could
  stay one short of what the caller received. The streamed token is now
  decoded before the cancel settles on the single-prompt text and multimodal
  paths, with and without speculative decoding
  ([#5744](https://github.com/tetherto/qvac/pull/5744)).

## [0.70.1] - 2026-11-11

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
- The `tbq*` / `pq*` `cache-type-k` / `cache-type-v` values keep their names;
  the addon is rebuilt against the 0.29.0 headers for the new type numbers.
- Under `tool_choice: 'required'`, the chat grammar accepts only a reasoning
  block before the tool call, so a model can no longer write prose until the
  context fills without calling a tool.
- RPC peers must match the new protocol: use `@qvac/ggml-rpc-server` 0.9.1 or
  newer.

### Fixed

- The addon sets `LLAMA_RS_RAGGED=0` unless the process already set it, so
  qwen35 models keep the equal ubatch split. With `rpc-servers`, fabric's RPC
  device reports the new ragged ops as supported, and a Metal, Vulkan or OpenCL
  server without them aborts
  ([qvac-fabric-llm.cpp#519](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/519)).
  The addon does not enable a unified KV cache, so ragged ubatches would not
  speed it up.

## [0.70.0] - 2026-11-10

### Added

- `device: "npu"` selects the AMD XDNA NPU as its own device class, beside
  `gpu` and `cpu`. It takes the first NPU fabric lists, falls back to the GPU
  order and then the CPU with a warning when none is listed, and is rejected
  with `InvalidArgument` together with `backend`, `devices`, `split-mode`,
  `main-gpu` or `rpc-servers`, except the defaults `backend: "auto"`,
  `devices: ""` and `split-mode: "none"`. Runtime stats report
  `backendDevice: "npu"`
  (native code `2`) for an NPU load, including `devices: "XDNA0"`
  ([#5701](https://github.com/tetherto/qvac/pull/5701)).

### Changed

- `backend` takes GPU families only: `device: "npu"` replaces
  `backend: "xdna"` from 0.69.0
  ([#5701](https://github.com/tetherto/qvac/pull/5701)).
- Finetuning is refused with `InvalidArgument` for a model loaded with
  `device: "npu"` and for any load with `XDNA0` in `devices`, alone or in a
  mixed split such as `XDNA0,Vulkan0`, which 0.69.0 allowed
  ([#5701](https://github.com/tetherto/qvac/pull/5701)).
- When the NPU leads a load, a vision model's projector now defaults to a GPU
  beside it (a GPU in `devices`, else the first local GPU) instead of the CPU,
  and to the CPU only when there is no GPU. `mmproj-use-gpu` still overrides
  it ([#5701](https://github.com/tetherto/qvac/pull/5701)).

## [0.69.0] - 2026-11-09

### Added

- The AMD XDNA NPU can be selected with `backend: "xdna"` or
  `devices: "XDNA0"`, on Linux x64 with an `@qvac/fabric` that ships the XDNA
  backend. It is never chosen automatically and never joins an automatic
  split. The KV cache stays at `f16` on the NPU, whose attention kernels take
  only `f16` K/V, and a vision model's projector defaults to the CPU
  (`mmproj-use-gpu: true` moves it to the NPU). `split-mode: "tensor"` with
  `XDNA0` is rejected with `InvalidArgument`
  ([#5588](https://github.com/tetherto/qvac/pull/5588)).

### Changed

- `@qvac/fabric` dependency bumped `^0.26.0` -> `^0.28.0`, whose Linux x64
  package ships the XDNA backend and its NPU kernels (system XRT 2.25 or newer
  required to load it). A caret on a `0.x` version locks the minor, so
  `^0.26.0` would not have resolved `0.28.0`. The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.28.0` with it ([#5574](https://github.com/tetherto/qvac/pull/5574),
  [#5588](https://github.com/tetherto/qvac/pull/5588)).
- `@qvac/fabric` 0.28.0 (`qvac-fabric` `11739.1.1`,
  [#5658](https://github.com/tetherto/qvac/pull/5658)) adds four fields to
  `common_params`, which this addon uses, so it is rebuilt against the 0.28.0
  headers and is not ABI-compatible with 0.26.x. Every addon loaded in one
  process must resolve the same `@qvac/fabric` minor. Mobile apps must move
  `@qvac/fabric` and `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` to
  `0.28.0` together.

### Fixed

- With `parallel >= 2`, a request whose chat template force-opens the
  reasoning block (such as Qwen3.5's `<think>\n`) now streams the opener
  first, as `parallel: 1` does. Without it, consumers that split reasoning on
  the tags returned the reasoning as content
  ([#5562](https://github.com/tetherto/qvac/pull/5562)).
- On hybrid and recurrent models (such as Qwen3.5), the next user turn after
  a tool loop now restores the checkpoint taken at the previous user message
  instead of reprocessing the whole conversation. The tool rounds' checkpoints
  no longer evict it, and the `cacheKey` file keeps it beside the newest one
  (checkpoint section version 2; older files still load)
  ([#5637](https://github.com/tetherto/qvac/pull/5637)).

## [0.68.0] - 2026-11-04

### Breaking

- Removed model-weight streaming. `files.model` now accepts exactly one absolute
  disk path: a single GGUF or only its first shard. All shards must already be
  in the same directory. Multiple paths and weight buffers are rejected;
  the `loadWeights()` API has been removed
  ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Renamed `pickPrimaryGgufPath` to `validateModelPath`. `files.model` is typed
  as a one-element tuple so TypeScript also rejects multi-path model inputs
  ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Removed addon-side shard-name expansion. Fabric discovers and reads disk
  shards from the first GGUF, preventing excessive allocation from a shard
  count embedded in a filename. Tensor-name companion files are not needed
  ([#5398](https://github.com/tetherto/qvac/pull/5398)).
- Generated-token streaming, multimodal input, caching and finetuning remain
  supported.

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
- The addon is ported to fabric's `common_batch`, `common_speculative_process()`
  and `common_chat_prompt` APIs
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).

### Fixed

- Dynamic image resizing rounds half-way dimensions to even, as the reference
  implementation does, so image prompt token counts can differ from 0.67.0
  ([#5331](https://github.com/tetherto/qvac/pull/5331)).

## [0.67.0] - 2026-11-02

### Added

- `baseCacheKey` run option: a `cacheKey` file a request starts from when
  nothing in memory serves more of its prompt, such as a primed system prompt
  shared by many conversations. The file is read, never written
  ([#5417](https://github.com/tetherto/qvac/pull/5417)).
- `cache_share_across_keys` load config: `'false'` keeps every request to
  its own `cacheKey`'s state, for a model whose callers must not learn
  whether another conversation shares their prompt. Default `'true'`
  ([#5417](https://github.com/tetherto/qvac/pull/5417),
  [#5422](https://github.com/tetherto/qvac/pull/5422)).
- A user message's `content` may be an ordered array of parts
  (`{ type: 'text', text }` and `{ type: 'media', content: pathOrBytes }`), so
  one turn can interleave text and media. Each media part renders as an
  `<__media__>` marker at its position, the prompt llama-server builds from an
  OpenAI content-parts request, instead of the split turns the one-message-per-
  part workaround produces. Media parts on non-user messages and unknown part
  types are rejected with `InvalidInputFormat`
  ([#5504](https://github.com/tetherto/qvac/pull/5504)).

### Changed

- A request reuses the longest prompt prefix it shares with any
  conversation the model holds (in memory, in another batch slot, in the RAM
  tier, or in a `cacheKey` file used in this process), not only its own
  `cacheKey`'s. The other conversation is copied, never changed. On
  multimodal models an image the two share is not encoded again.
  Encoder-decoder models, and loads with `cache_share_across_keys: 'false'`,
  are unchanged ([#5417](https://github.com/tetherto/qvac/pull/5417),
  [#5422](https://github.com/tetherto/qvac/pull/5422)).
- An image is now identified by the SHA-256 of its encoded bytes, not by a
  hash of its pixels, so a multimodal cache file written by an earlier version
  re-encodes its images once (on hybrid and sliding-window models its next
  turn may start cold) ([#5422](https://github.com/tetherto/qvac/pull/5422)).
- A request without a `cacheKey` keeps its state in memory for the next
  request instead of resetting the context, unless the load sets
  `cache_share_across_keys: 'false'`; it is never written to a file.
  `CacheTokens` after such a request reports the tokens kept
  ([#5417](https://github.com/tetherto/qvac/pull/5417),
  [#5422](https://github.com/tetherto/qvac/pull/5422)).

## [0.66.0] - 2026-10-30

### Breaking

- JSON nested deeper than 128 levels, which used to be accepted, is rejected:
  a prompt, including `tool_calls` arguments, with `InvalidInputFormat`, and a
  `generationParams.json_schema` with `InvalidArgument`
  ([#5430](https://github.com/tetherto/qvac/pull/5430)).
- A tool with an empty `name` is rejected with `InvalidInputFormat` instead of
  `InvalidArgument` ([#5430](https://github.com/tetherto/qvac/pull/5430)).
- `assessFit` returns `{ status, devices, stats }`: a row per device, then the
  host CPU, and the resolved `ctxSize` and `gpuLayers`. `status` is `fits`,
  `does-not-fit` or `unknown`. An unreadable model or an invalid request
  rejects ([#5469](https://github.com/tetherto/qvac/pull/5469)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5469](https://github.com/tetherto/qvac/pull/5469)).

### Added

- `LlmLlamacpp.calcTokens({ text?, history?, tools? })`: counts the tokens a
  text takes on the loaded model, or a conversation rendered by its chat
  template as a fresh `run()` would, without running it. It answers while
  requests are generating
  ([#5353](https://github.com/tetherto/qvac/pull/5353)).

### Fixed

- Deeply nested JSON in a prompt, `tool_calls` arguments or
  `generationParams.json_schema` no longer crashes the process with a stack
  overflow ([#5430](https://github.com/tetherto/qvac/pull/5430)).
- A tool with no top-level `name`, or a non-string `name` or `description`,
  and any entry with a non-string `role` or `type`, is rejected with
  `InvalidInputFormat` instead of picojson's raw type-mismatch error
  ([#5430](https://github.com/tetherto/qvac/pull/5430)).

## [0.65.1] - 2026-10-29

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
- Image inputs go through the bounded PNG decode, so a small PNG with a large
  deflate stream no longer makes mtmd allocate gigabytes. No API change for
  this package.

## [0.65.0] - 2026-10-27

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
- Speculative decoding on Qwen3.5 / Qwen3.5-MoE can commit the gated delta
  net state once per accepted block instead of keeping a state per draft
  token, with `LLAMA_GDN_DEFERRED=1` set in the environment and the
  recurrent states offloaded. Without it, decoding is unchanged.
- The RPC protocol moves 111 -> 112, so RPC offload needs a
  `@qvac/ggml-rpc-server` on `@qvac/fabric` 0.24.0; a server on 0.23.x
  refuses the connection. No API change for this package.

## [0.64.3] - 2026-10-26

### Changed

- `@qvac/fabric` dependency bumped `^0.23.0` -> `^0.23.1`, which carries
  `qvac-fabric` `11259.0.0` -> `11259.0.1`
  ([#5339](https://github.com/tetherto/qvac/pull/5339)). `@qvac/fabric` 0.23.1
  requires the matching `@qvac/fabric-android-arm64` / `@qvac/fabric-ios`, so
  the mobile dev dependencies move to `^0.23.1`. They now take a caret, so a
  later fabric patch no longer needs a manifest change.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.23.1` together.
- `assessFit` counts a Gemma 4 assistant given as `spec-draft-model`, and a
  DFlash draft model that borrows the model's embeddings and output head,
  in the verdict and the per-device figures. fabric 11259.0.1 measures a
  draft that borrows from the target next to it, at the target's context;
  before, both were left out. An MTP draft that cannot be measured is still
  refused with `unsupported-config`.
- On Apple GPUs, decode runs fabric's faster Metal kernels: few-row MMA
  mat-mul for the remaining quant types, a faster MXFP4 mat-vec, and
  `RMS_NORM`, `ROPE` and the residual `ADD` fused into single-row
  Q4_0/MXFP4 mat-vecs.

## [0.64.2] - 2026-10-23

### Added

- External MTP heads: `spec-type: 'draft-mtp'` accepts `spec-draft-model`, as
  llama-server's `--spec-type draft-mtp -md <head>`, to draft for a model
  without MTP layers, or a Gemma 4 assistant for its Gemma 4 model. The head
  is placed like the model, and the load's fit and `assessFit` count its
  weights and context; fabric cannot measure a Gemma 4 assistant, so they
  leave it out. A head with another hidden width or vocabulary than the
  model fails the load, and `assessFit` refuses it with `unsupported-config`
  ([#5232](https://github.com/tetherto/qvac/pull/5232)).

### Fixed

- `assessFit` with `spec-type: 'draft-mtp'` now counts the MTP draft context
  in its per-device figures (`devices`, `deviceBytes`, `hostBytes`), not only
  in its verdict, so their totals match what the load uses. As in fabric's
  fit, the draft side's rows follow the placement the load asked for
  ([#5232](https://github.com/tetherto/qvac/pull/5232)).
- `assessFit` refuses `spec-type: 'draft-mtp'` on a model without MTP layers
  with `unsupported-config`, as the load fails, instead of projecting the
  load without the MTP context
  ([#5232](https://github.com/tetherto/qvac/pull/5232)).
- `assessFit` reports `model-unreadable` for a `spec-draft-model` that is not
  a regular file, such as a directory, as the load rejects it, instead of
  projecting the load without it
  ([#5232](https://github.com/tetherto/qvac/pull/5232)).

## [0.64.1] - 2026-10-23

### Fixed

- Tool schemas and past tool-call arguments now keep the caller's key order.
  They were sorted alphabetically before reaching the chat template, so the
  tool-call grammar rejected arguments written in the declared order and models
  dropped fields, wrote broken values or never finished the call. The README's
  tool-calling section documents the order the grammar enforces
  ([#5272](https://github.com/tetherto/qvac/pull/5272)).
- A single streamed `run()` on a model loaded with `parallel >= 2` no longer
  repeats its complete answer as the final chunk. Text and tool-call markup
  are delivered once, while batch results and terminal statistics are preserved
  ([#5295](https://github.com/tetherto/qvac/pull/5295)).
- Prefilling a system prompt and tools with `prefill: true` now preserves a
  reusable prefix on chat templates that require a user turn, including Qwen3.5.
  The prefill generates no answer; a later text or image question can reuse the
  prefix when the system prompt, tools and rendering settings match. Templates
  without a safe reusable prefix retain normal rendering
  ([#5256](https://github.com/tetherto/qvac/pull/5256)).

## [0.64.0] - 2026-10-20

### Added

- Bounded FuzzTest coverage for `forLogMessage`, `toLowerAscii`, and
  `matchesAnyStopString`. Linux C++ CI runs the suite after unit tests. The
  targets compile without `@qvac/fabric`, so ASan and LeakSanitizer stay at
  full strength. No public addon API changes.

### Changed

- `@qvac/fabric` dependency bumped `^0.22.0` -> `^0.23.0`, which carries
  `qvac-fabric` `11018.2.0` -> `11259.0.0`, a rebase onto upstream llama.cpp
  b11259 ([#5171](https://github.com/tetherto/qvac/pull/5171)). A caret on a
  `0.x` version locks the minor, so `^0.22.0` would not have resolved `0.23.0`
  on its own. The native API changes, so the native addon is rebuilt against
  the 0.23.0 headers.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.23.0` together.
- Speculative decoding on multimodal prompts takes each image or audio
  embedding sub-batch from fabric's new `mtmd_helper_embd_batch` callback
  argument, wrapped without copying
  ([#5171](https://github.com/tetherto/qvac/pull/5171)). No API change for
  this package.

## [0.63.0] - 2026-10-19

### Added

- MTP speculative decoding, ported from llama-server: `spec-type: 'draft-mtp'`
  (with `spec-draft-n-max`, `spec-draft-n-min`, `spec-draft-p-min`, also in
  underscore spelling) drafts with the model's own multi-token-prediction head
  and verifies each draft in one decode, on single prompts, multimodal prompts
  and continuous batching, with `cacheKey` conversations. Runtime stats report
  `draftTokens` and `draftAcceptedTokens`. `spec-draft-n-max` is lowered at
  load to fit one `ubatch-size` and each sequence's share of `batch-size`.
  Qwen3.6-27B-MTP decodes about 2.4x faster on a single sequence on a Radeon
  8060S ([#4849](https://github.com/tetherto/qvac/pull/4849)).
- DFlash speculative decoding: `spec-type: 'draft-dflash'` with
  `spec-draft-model` (absolute local path, also `spec_draft_model`), as
  llama-server's `--spec-type draft-dflash -md <model>`. The DFlash model is
  loaded next to the model and placed like it (`device`, `gpu-layers`);
  drafting otherwise works as for MTP. The load's fit and `assessFit` pass it
  to fabric as an extra model, but fabric cannot measure a DFlash model yet,
  so neither counts its memory
  ([#4849](https://github.com/tetherto/qvac/pull/4849)).

## [0.62.0] - 2026-10-16

### Added

- `poll` and `poll-batch` are now documented public JavaScript load options.
  They control the main and batch GGML threadpool busy-wait levels; both
  default to `0`, `poll-batch` inherits an explicit `poll` when omitted, and
  values outside `0`–`100` are rejected
  ([#5083](https://github.com/tetherto/qvac/pull/5083)).

### Changed

- Single-sequence generation now uses `threads`, `cpu-mask` and `prio`.
  `threads-batch` and `cpu-mask-batch` apply only to steps that process
  several tokens at once: prompt processing, batched decoding across parallel
  sequences, and speculative verification. Previously an explicit
  `threads-batch` also capped generation and `cpu-mask` was ignored
  ([#5083](https://github.com/tetherto/qvac/pull/5083)).

### Fixed

- File-backed model loads now default both GGML threadpools to `poll=0`, so
  GPU-offloaded inference no longer keeps CPU workers busy-spinning between
  graph work. The addon also reuses the threadpools owned by Fabric's common
  initialization instead of creating duplicates
  ([#5083](https://github.com/tetherto/qvac/pull/5083)).

## [0.61.1] - 2026-10-15

### Fixed

- On Windows, `assessFit` no longer fails with `0xC06D007E` when it is the
  first fabric call in the process ([#5121](https://github.com/tetherto/qvac/pull/5121)). The addon now binds the
  delay-loaded `@qvac/fabric` runtime when it loads, and loading throws an
  error naming the fabric module if that fails.

## [0.61.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = LlmLlamacpp.assessFit(request)` to `const fit = await LlmLlamacpp.assessFit(request)`.

### Added

- `image-max-megapixels` config key (alias `image_max_megapixels`, default
  `50`): the maximum reported image pixel count, in millions, checked before
  mtmd decodes an image ([#4777](https://github.com/tetherto/qvac/pull/4777)).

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
  ([#5071](https://github.com/tetherto/qvac/pull/5071)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

### Fixed

- Oversized images are rejected before decoding instead of being decoded in
  full: a crafted 16384 x 16384 PNG under 1 MB raised the inference worker's
  RSS by about 1.6 GiB. Images whose dimensions cannot be read are rejected,
  and only regular media files are accepted ([#4777](https://github.com/tetherto/qvac/pull/4777)).

## [0.60.0] - 2026-10-14

### Breaking

- An explicit `backendsDir` is scanned as given. It is no longer a prebuilds
  root with `<host>/qvac__fabric` appended. Omit it and `@qvac/fabric` locates
  the backends it ships, next to its runtime.
- `resolveBackendsDir()` is removed from `./addon.js`, which stays in
  `exports`.

### Changed

- `@qvac/fabric` dependency bumped `^0.20.2` -> `^0.21.1`, whose platform
  packages are now ordinary addons. This package declares them itself: the
  desktop ones as `optionalDependencies`, and `@qvac/fabric-android-arm64` and
  `@qvac/fabric-ios` as optional `peerDependencies`.
- Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.21.1` together.

## [0.59.1] - 2026-10-13

### Added

- On hybrid and recurrent models (Qwen3.5 and later, Jamba, DeepSeek V4) the
  `cacheKey` file also keeps the conversation's newest end-of-history
  checkpoint. A conversation loaded from its file, including in a new
  process, continues its next turn or a regenerate from that checkpoint
  instead of reprocessing the whole conversation, which thinking templates
  forced because they rewrite the previous answer. Older checkpoints stay in
  memory only. Files written this way still load in earlier versions, which
  ignore the checkpoint ([#4969](https://github.com/tetherto/qvac/pull/4969)).

### Changed

- Sliding-window models (Gemma 3/4, gpt-oss, without `swa_full`) take
  end-of-history checkpoints holding the window cells. A turn that diverges
  behind the window (the next turn on gpt-oss and thinking Gemma 4, or a
  regenerate after a long answer) restores one instead of reprocessing the
  whole conversation. Each checkpoint costs host RAM per sequence, hundreds
  of MB on larger models; `cache_checkpoints: 0` turns them off
  ([#4924](https://github.com/tetherto/qvac/pull/4924)).
- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

### Fixed

- Gemma 4 vision models cap an image at 280 tokens again when
  `image_max_tokens` is unset. Since 0.56.0 the encoder's own cap of 1120
  applied, so a large image took about four times the tokens and prefill: on
  Android it ran the app out of memory or produced a wrong description.
  Set `image_max_tokens` to raise the cap
  ([#4989](https://github.com/tetherto/qvac/pull/4989)).

## [0.59.0] - 2026-10-11

### Added

- Chat messages accept past tool calls: `tool_calls` (`id`, `name`,
  `arguments` as an object or JSON object text) on an assistant turn, and
  `tool_call_id` / `name` on a tool turn. The chat template renders them in
  the model's own format instead of the caller writing them into `content`.
  `content` may be `null` or omitted on an assistant turn that carries
  `tool_calls`. A malformed tool turn, or a non-string `content`, fails with
  `InvalidInputFormat` ([#4876](https://github.com/tetherto/qvac/pull/4876)).

### Fixed

- A multimodal model that failed to load, for example out of GPU memory,
  resolved `load()` instead of rejecting it, and the first request then
  crashed the process. It now rejects with `UnableToLoadModel`, as a
  text-only model does.

## [0.58.0] - 2026-10-09

### Breaking

- Requests with a `cacheKey` must send the complete message history and tool
  list every time. The addon reuses the longest prefix that matches its cache
  and processes the rest. Cache files written by earlier versions are cold
  misses. SDK releases that still send only the new messages are incompatible
  until the SDK migrates.
- `runOptions.saveCacheToDisk` is removed and throws a `TypeError`. A cached
  conversation stays in memory and is written to its `cacheKey` file when it
  is set aside for another key, evicted, reloaded or unloaded, or on
  `saveCache(cacheKey)`.
- `generationParams.remove_thinking_from_context` is removed and rejected as
  an unknown key. Earlier reasoning stays in the cache until the chat template
  drops it. `RuntimeStats.thinkingBlockDiscards` is removed.

### Added

- `saveCache(cacheKey)` writes a cached conversation to its file;
  `discardCache(cacheKey)` drops it without writing.
- `runOptions.ephemeral`: the conversation is never written automatically;
  `saveCache()` still writes it.
- `cache_ram_mib`: host-RAM budget in MiB for idle conversations, so a key
  switch or slot eviction moves them to RAM instead of disk. Default `0` (off).
- `cache_checkpoints` (default `1`, max `1024`) and
  `cache_checkpoints_max_bytes`: checkpoints per sequence on hybrid, recurrent
  and DeepSeek V4 models, so a follow-up turn whose template drops the last
  answer's reasoning does not reprocess the whole conversation.
- `cache_checkpoint_storage` (`memory` by default, or `disk`) and
  `cache_checkpoint_dir`, required with `disk`.
- CUDA backend on NVIDIA GPUs (Linux x64 and arm64, Windows x64). It is
  preferred over Vulkan, and without a CUDA module, driver or device the load
  falls back to Vulkan, then CPU.
- `backend` load-config field: comma-separated GPU backend priority list
  (`cuda`, `vulkan`, `metal`, `opencl`, or `auto`), e.g. `'cuda,vulkan'`.

### Changed

- `@qvac/fabric` dependency bumped `^0.20.0` -> `^0.20.2`, the first release
  that ships the CUDA module.
- With `parallel >= 2`, a conversation stays in its scheduler slot between
  requests, and requests on the same `cacheKey` run one at a time.
- Cancelling after prefill keeps the prompt and the streamed tokens in the
  cache; a cancel during prefill still rolls back.
- Assistant messages may carry `reasoning_content`, and reasoning sent inline
  in `content` is split out before rendering.
- TurboQuant and PolarQuant KV-cache types are rejected on CUDA.
- Split mode only spreads layers across GPUs of the selected backend.

### Removed

- The built-in Qwen3 chat template override: Qwen3 models use the template in
  their GGUF.
- The EOS-inside-reasoning recovery: that EOS now ends the response with
  `stopReason: 'eos'`.

### Fixed

- A single-prompt cache load on a parallel model no longer truncates the
  other sequences.
- A `cacheKey` write that fails part-way (e.g. a full disk) no longer replaces
  the last good file.
- DeepSeek V4 vision models now roll back a failed or cancelled request
  correctly.

## [0.57.0] - 2026-10-06

### Added

- `generationParams.parallel_tool_calls` (boolean). `true` lets one response
  carry several tool calls; unset or `false` keeps one
  ([#4830](https://github.com/tetherto/qvac/pull/4830)).

## [0.56.0] - 2026-10-06

### Breaking

- `assessFit` takes `config`, the map `loadModel` takes, in place of `params`,
  and resolves it with the load's own code. `config` names a device, as every
  load does ([#4841](https://github.com/tetherto/qvac/pull/4841)).

  ```js
  // before
  LlmLlamacpp.assessFit({ modelPath, params: { 'ctx-size': '4096', 'gpu-layers': '0' } })
  // after
  LlmLlamacpp.assessFit({ modelPath, config: { device: 'gpu', 'ctx-size': '4096', 'gpu-layers': '0' } })
  ```

- `assessFit` byte figures can differ: with `flash-attn` unset the resolver
  settles on `on`, which is what the load runs.
- `main-gpu: 'dedicated'`, `rpc-servers`, `flash-attn: 'auto'`,
  `prefetch-weights` and `tensor-read-lazy` now produce verdicts where they
  answered `unsupported-config`, and a LoRA adapter, an mmproj or a `cpu`
  device is refused.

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

## [0.55.1] - 2026-09-30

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

- CPU tensor overrides now use the buffer type recognized by the shared model
  loader. With GPU offload, pinned MoE expert weights use the backend's host
  buffer instead of an ordinary CPU model buffer. No public API changes
  ([#4762](https://github.com/tetherto/qvac/pull/4762)).
- `assessFit` now honours `moe-cache-mib: auto` the way the load does. The
  load's fit received that choice but the projection did not, so on Metal or
  Vulkan a MoE model's projected `gpuLayers` and `deviceBytes` could differ
  from the load.

## [0.55.0] - 2026-09-28

### Added

- `assessFit` projects a load's memory demand against the memory free right
  now, without loading weights. It reads GGUF metadata only, so the registry's
  weightless copy of a model answers the same as the model itself. The load is
  given in llama's own CLI spelling and dispatched through llama's argument
  table, so a pinned placement such as `gpu-layers` reaches the projection.
  The result carries a `fits` / `does-not-fit` / `error` status and reason, the
  resolved `gpuLayers` and `ctxSize`, and per-device model, context and compute
  bytes. Exported from the package root and as `LlmLlamacpp.assessFit`, with
  `LlamaFitRequest`, `LlamaFitResult`, `LlamaFitStatus` and `LlamaFitDevice`
  types ([#4664](https://github.com/tetherto/qvac/pull/4664)).
- `rpc-servers` and `devices` configuration options distribute inference
  across remote `ggml-rpc-server` devices. Remote devices join the local ones
  and can be selected explicitly with `devices`, in combination with the
  `layer` and `tensor` split modes. The RPC channel is unauthenticated; use it
  only on a trusted private network
  ([#4527](https://github.com/tetherto/qvac/pull/4527)).

### Changed

- `@qvac/fabric` dependency bumped `^0.17.0` -> `^0.18.0`, which moves the
  shared runtime and ggml backends into `@qvac/fabric-<host>` platform
  packages. Desktop installs get theirs as an optional dependency of
  `@qvac/fabric`, and `resolveBackendsDir()` now takes the root from
  `@qvac/fabric/backends`. No API change.
- Mobile apps must add `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as direct dependencies at the same exact version.

## [0.54.0] - 2026-09-23

### Changed

- `@qvac/fabric` dependency bumped `^0.16.1` -> `^0.17.0`, carrying
  `qvac-fabric` `10549.1.0` -> `10549.3.0`. This includes the managed RPC
  lifecycle, faster distributed RPC model loading, MTP and fit correctness
  fixes, Windows backend loading fixes, and CUDA FP4 optimizations. The RPC
  client API remains part of the separate, unmerged RPC stack; this release
  changes no public API.

## [0.53.2] - 2026-09-17

This release migrates the addon off its bundled, statically-linked `qvac-fabric` vcpkg build and onto the shared `@qvac/fabric` npm runtime. It is a packaging change: the addon's own API is untouched, so consumers on the `0.53.x` line pick it up without a range change of their own. llama.cpp, ggml, mtmd and libcommon are now loaded once per process from the single `@qvac/fabric` install instead of being duplicated inside every fabric consumer, which drops the addon binary from tens of MB to ~3.2 MB.

### Changed

- The llama.cpp / ggml / mtmd / libcommon runtime and its compute backends are now provided by the `@qvac/fabric` npm dependency (`^0.16.1`) instead of the statically-linked `qvac-fabric` vcpkg port. The engine is dynamically linked as `qvac__fabric@0.bare` and loaded once per process, so a host that also runs another fabric consumer (`@qvac/embed-llamacpp`, `@qvac/ocr-ggml`, …) shares a single copy of it rather than one per addon. `@qvac/fabric` carries the prebuilt runtime inside its own tarball, so run `npm install` before `bare-make generate`/`build` and do not prune the dependency at runtime.
- On desktop the addon resolves the single `@qvac/fabric` install and loads the ggml backend modules from `node_modules/@qvac/fabric/prebuilds/<host>/qvac__fabric/`, falling back to this addon's own `prebuilds/` on mobile, where the package tree is not resolvable from the packed worklet bundle. Correspondingly, the native `BACKENDS_SUBDIR` moved from `<host>/llm-llamacpp` to `<host>/qvac__fabric`.
- The addon's C++ runtime comes from fabric as well, not just its llama layer. On Linux the module links `-nostdlib++` and records a `DT_VERNEED` on fabric's `QVAC_FABRIC_ABI_1` version node, so `__cxa_throw`, `__gxx_personality_v0` and the `std::` typeinfo objects resolve to fabric's copy rather than to the GNU `libstdc++` that `bare`'s executable puts in the process' global lookup scope, ahead of a `dlopen`'d module's own `DT_NEEDED` chain. Without that pin an exception thrown inside fabric — a llama load setting only fabric can reject, say — crosses the seam carrying typeinfo from a different runtime, stops matching its typed catch, and surfaces as a package-level "Unknown error" a long way from the link that caused it. `qvac_addon_finalize` reads the linked module with `readelf` and fails the build if any C++ runtime symbol is imported without that requirement. The version node is why there is a floor here at all, and it sits at `^0.16.1` rather than `^0.16.0` because 0.16.0 stamped that node on every ELF target — including Android, where fabric exports no C++ ABI to pin to. A module built against it recorded the version need anyway and then failed its `dlopen` on device, so every addon reported `ADDON_NOT_FOUND` before any model work. macOS, Windows, Android and iOS already share one runtime with the addon. Rationale: `arch/qips/linux-fabric-libcxx-ownership.md`.
- The module exports only the `bare_*` entry points the runtime resolves by name. Its own and its dependencies' typeinfo, and the whole of `inference-addon-cpp`, are no longer exported: `bare` loads modules `RTLD_LOCAL` so nothing could reach them anyway, and the addon and fabric now form a closed unit exposing plain C by construction rather than by the loader flags of whichever host loads them.
- Finetuning is unaffected as an API but now resolves its training entry points (`llama_opt_*`, `ggml_opt_*`, `common_opt_sft_dataset_init`) from the shared runtime rather than from objects linked into this addon.
- `CMakeLists.txt` now builds on the shared `cmake/qvac-addon` template, replacing the hand-rolled preamble (vcpkg triplet overlay, libc++ flags, lint-cpp config sync, Windows lean-header defines, `--exclude-libs,ALL`, `JS_LOGGER`/`BACKENDS_SUBDIR`, the manual `GGML_AVAILABLE_BACKENDS` staging loop). This also picks up the Android 16 KB page-size link flags and the Apple compiler-rt `force_load` that the template applies to every addon.
- The C++ test binary and the optional `BUILD_CLI` tool link the shared runtime too. Neither gets the runtime wiring `add_bare_module()` gives the `.bare` module, so both stage `qvac__fabric` and its `dlopen`'d backends next to the binary and rpath them in. The test binary explicitly preloads the backends from that directory, since a `GGML_BACKEND_DL` build registers none on its own.
- `scripts/run-cpp-tests.js` now sets the ASan relaxations the C++ suite needs against a non-ASan, `-static-libstdc++` fabric prebuild (`alloc_dealloc_mismatch=0:detect_leaks=0:abort_on_error=1`) instead of relying on the CI workflow to export them, so a local run and a CI run behave the same. An explicit `ASAN_OPTIONS` in the environment still wins, and `LSAN_OPTIONS` keeps pointing at the checked-in suppressions file for anyone who re-enables leak detection.

### Removed

- `qvac-fabric` from `vcpkg.json`, along with the `find_package(llama)` and `find_package(OpenSSL)` calls it required. The addon's remaining vcpkg dependencies are `picojson`, `nlohmann-json`, `concurrentqueue`, `qvac-lib-inference-addon-cpp` and `qvac-lint-cpp`.
- The `vk-profiling` build feature, and the `VK_PROFILING` CMake option and `vk-profiling` prebuild input behind it. Vulkan profiling is now a property of the shared runtime, selected when building `@qvac/fabric`.

## [0.53.1] - 2026-09-16

### Fixed

- On-disk single-file and sharded models now use the same
  `common_init_from_params` loading path as `llama-server`. Sharded paths are
  normalized to the first shard so fabric can discover the complete split set,
  and `tensor_buft_overrides` is padded before initialization so automatic
  GPU/CPU placement receives its required writable output buffer. Streamed
  model loading remains unchanged. Tensor-split architecture support is now
  validated by fabric instead of a duplicated addon denylist (QVAC-25039).

## [0.53.0] - 2026-09-15

### Added

- Tool calls are now constrained by the chat template's native tool grammar:
  when a prompt carries tool definitions the sampler applies the grammar the
  template computes, so malformed tool-call markup and schema-invalid
  arguments cannot be generated. A load-time or per-request `grammar` /
  `json_schema` still takes precedence over the tool grammar.
- Chat-template `additional_stops` are plumbed through per request alongside the
  load-time antiprompts. No template shipped by a qvac package populates the
  field, so this is inert for those models; a user-supplied model whose
  template does populate it will now stop on those strings. Template stops are
  matched **byte-for-byte**, matching llama-server; the load-time `antiprompt`
  list keeps its case-insensitive matching. A template stop is a protocol
  delimiter, so folding its case would let a `</ASSISTANT>` the template never
  emits truncate ordinary content.
- `RuntimeStats.toolDefinitionsDropped` reports renders that provably left the
  supplied tool definitions out — because the template rejected them, because
  the prompt was rendered without a Jinja template, or because the template
  rendered successfully while leaving them out. That last case is the quiet
  one, and it is decided from the prompt that was produced rather than from
  what the template is capable of: it covers both a template with no tools
  branch at all and one whose tool block is guarded on a conversation shape
  this request did not have. Every such drop is decided by rendering the same
  inputs again with the tools removed and comparing: only a byte-identical
  prompt counts as an omission. That is what makes conversation text unable to
  mask a drop — the ordinary multi-turn tool loop replays the call by name, so
  a tool name in the prompt proves nothing — and equally what stops a
  definition the template emitted in some transformed form from being reported
  as dropped. A template that cannot render at all without its tools leaves the
  question unanswerable, and is reported as not dropped. The counter reads in
  one direction: non-zero means the definitions were dropped, while 0 is
  **not** a promise that the model saw all of them, because a template that
  renders only some of the tools still changes the render. It is a per-request
  figure: a job reports what happened to its own render, not what happened
  across whatever else was in flight beside it.
- `generationParams.tool_choice` (`"auto"` | `"none"` | `"required"` | a declared
  function name) controls whether a tool call is forced, allowed or disabled for
  a request that declares tools; a function name restricts the call to it.
  `"required"` and a function name now fail with `InvalidArgument` rather than
  silently answering in prose when the demand cannot be honoured. Known limit:
  the eager grammar these produce admits an unbounded `<think>` prefix on a
  reasoning model, so `n_predict` can be spent before the tool call is
  reached. Cap the reasoning channel with a positive `reasoning_budget`, which
  forces the block closed at the cap, or disable it with `reasoning_budget: 0`,
  when a call has to be emitted within a tight token budget.
  A rejected `tool_choice` is now refused before any of the request's media is
  staged on the multimodal context, so a bad value costs only the caller's own
  request — previously the stray bitmap made the *next* multimodal request fail
  in `mtmd_tokenize` with more bitmaps than markers.
- Tool definitions in a prompt are validated before rendering, and three
  further cases now fail with `InvalidArgument` alongside the existing
  duplicate-name check, because each one leaves a declared tool unreachable:
  - a tool named `auto`, `none` or `required`. Those are the `tool_choice` mode
    words and are matched before any function lookup, so such a tool would be
    advertised in the prompt and yet never be selectable by name.
  - a tool with an empty name, which is unselectable for the same reason from
    both directions: `tool_choice: ""` is rejected outright by the JS layer,
    and natively an empty choice is read as `"auto"`.
  - two tool names that fold to the same grammar rule — `get_weather` and
    `get-weather`, say. Every tool grammar names its rules after the tool, so
    both names resolve to whichever rule was registered last: under `"auto"` or
    `"required"` both tools stay advertised while only one argument schema
    constrains decoding, and the caller receives a well-formed call against the
    wrong schema with nothing in the response to indicate it. This was a
    warning in earlier pre-release builds of this feature.
- A `mmproj-no-audio` load config option (`mmproj_no_audio` also accepted),
  taking `0`/`off`/`false` or `1`/`on`/`true`; anything else is rejected with
  `InvalidArgument`. It drops the projector's audio encoder while keeping its
  vision encoder, and is forwarded to the vision context as `skip_audio`. It is
  independent of `mmproj_use_gpu`, which selects the backend rather than the
  modality.

### Changed

- **Multimodal projectors now skip their audio encoder by default.** The addon
  sets `mmproj-no-audio` to `true` during load normalization, so an
  audio-capable mmproj loads vision-only unless the new option is passed
  explicitly as `0`/`off`/`false`. Vision behaviour is unchanged; a caller
  relying on audio input from a combined projector must now opt back in.
- `qvac-fabric` dependency bumped `10549.0.0#1` -> `10549.1.0`. No API change for this package; the runtime changes as follows since `v10549.0.0`:
  - Fixed an out-of-bounds tensor write in the MoE copy path. The used-expert scan ran unbounded, so a ubatch whose `ids` tensor had zero rows read past its own bitset and aborted on `GGML_ASSERT(offset <= nbytes ...)`. Reached with the persistent MoE expert cache — on by default under `--fit` — at `-c 65536` and above ([#260](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/260)).
  - Fixed uninitialized ggml views after oversized MoE cache banks and context tensors ([#263](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/263)).
  - `mtmd` gained the audio-encoder skip this release's `mmproj-no-audio` option drives ([#261](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/261)).
  - Native MTP shares compute buffers and synchronizes draft catch-up before the target runs, now also on Vulkan and Metal and preserved across scheduler rebuilds ([#253](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/253)).
  - qwen4exp correctness backports: `seq_cp`, block position keying, mtmd input, a CUDA abort, KV-unified NaN collapse, and indexer-cache `ext.x`/`ext.y` restore on state reload. Tensor parallelism is enabled and `-sm tensor` is now declared unsupported for the arch ([#255](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/255)).

### Fixed

- `RuntimeStats.avgConcurrentSeq` is now a token-weighted mean rather than a
  per-step one, so it measures how much traffic shared the backend instead of
  how finely the scheduler sliced its work. The previous step-weighted mean
  rose the more a co-resident prefill was throttled, which meant removing the
  one-token-per-step prefill clamp read as a concurrency regression even
  though the backend decoded exactly the same sequences over the same tokens.
- The continuous-batching MTMD smoke test now pairs the image with a
  *generating* text request instead of a one-word answer. Paired with a
  one-word answer the text slot finished after ~2 decode steps while the image
  still had a dozen media segments to encode, so the only way to clear the
  co-residency bar was for the text slot to be starved — which is exactly what
  the media-barrier prefill clamp used to do, and exactly what this test is
  meant to catch.
- A tool grammar applied for one request no longer leaks into a following
  request that carries no tools on the same loaded model, and no longer leaves
  its lazy-grammar triggers attached to a later per-request `grammar` or
  `json_schema`.
- A chat-template grammar the sampler rejects no longer stays resident in the
  loaded model's sampling parameters, and a failing per-request restore can no
  longer terminate the process.
- `reasoning_budget` now takes effect on a model whose family has a known
  reasoning channel but whose active chat template does not expose thinking
  tags — a manual `chat_template` override, or a GGUF whose embedded template
  omits them. Reasoning *detection* has always fallen back to the model-family
  table in that case while the reasoning-budget sampler read the template's
  tags alone, so the cap was silently inert. Both now come from one source.
  With tools this also restores the guarantee the tool grammar depends on: the
  budget sampler is what keeps a lazy tool grammar from arming inside the
  reasoning block, so without it a `<tool_call>` written inside `<think>`
  constrained the rest of the reasoning to tool-call syntax.
- `reasoning_budget` is now enforced on every request, not only the first, for
  models whose chat template force-opens the reasoning channel (a prompt ending
  in `<think>`). The reasoning-budget matcher is stateful and survives a
  request; it re-arms on its own when the *model* emits the opening tag, which
  is why the Qwen3 family was unaffected, but a force-opened channel gives it no
  tag to re-arm on and the second request onwards ran uncapped.
- A failed multimodal request no longer costs the *next* one its turn. Media is
  staged on the model's vision context and consumed when the prompt is
  tokenized, so a request that failed in between — an invalid per-request
  `grammar` or `json_schema`, among others — left its image behind, and the
  following image request was then rejected outright for carrying more images
  than its prompt had markers.
- An empty string in a chat template's `additional_stops` no longer ends every
  generation after a single token. Only relevant to a user-supplied template
  that emits one, since no template shipped by a qvac package populates the
  field at all.
- `RuntimeStats.thinkingBlockDiscards` on a completed job is now that job's own
  count rather than a batch-wide total. Both it and the new
  `toolDefinitionsDropped` were read from the scheduler's shared accumulator,
  which is copied into every job's terminal snapshot — so with several requests
  in flight each one was told the sum of all of them. Only the per-job
  (`jobEnded`) figures change; a whole-model `runtimeStats()` read is still the
  aggregate it always was.
- Upstream chat-template render errors and sampler-rebuild failures are
  sanitised and length-capped before they reach the log, as caller-supplied
  values already were. A model-supplied template controls that text, so it
  could previously forge log lines or, for a large template, write one very
  large record per failing request.
- A sequence in the generation phase no longer throttles concurrently prefilling sequences to one prompt token per decode step. `MultiRequestBatcher` fed every active slot a single shared chunk size, computed as the minimum `remainingToFeed()` across them; a generating slot reports `1`, so as soon as any one request started generating, every request still feeding its prompt was cut to one token per step and needed roughly as many decode steps to reach its first token as its prompt had tokens. Slots are now budgeted individually and water-filled against the batch capacity, so a generating slot takes its one token while a concurrent prefill keeps its full micro-batch. On a `parallel: 4` model answering six concurrent requests, time to first token for the stalled group drops from ~1710 ms to ~308 ms, aggregate throughput rises ~25% and wall clock falls ~21%. Peak batch size is unchanged — the sum of the per-slot budgets is bounded by the same `batch.capacity()` the shared chunk was. Note that a step taken while a large prefill is co-resident now carries more tokens, so an already-generating sequence sees a correspondingly larger spread in per-token latency.

## [0.52.1] - 2026-09-14

### Changed

- `qvac-fabric` dependency bumped `10549.0.0` -> `10549.0.0#1` (`LLAMA_OPENSSL=OFF`, so native prebuilds do not link OpenSSL; no API change for this package).

## [0.52.0] - 2026-09-10

### Changed

- `qvac-fabric` dependency bumped `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549; no API change for this package).

## [0.51.0] - 2026-09-08

### Fixed

- Two separate still images of equal size passed in one request are no longer fused into a single two-frame video chunk on temporal-merge-capable models (Qwen-VL). `clip_encode` was writing a two-frame embedding into a buffer sized for one frame and aborting the process with `Output buffer size mismatch` (exit 134). Fixed in `qvac-fabric`, whose dependency is bumped `10297.1.1` -> `10297.1.2`; temporal merge is now opt-in per bitmap, so only real video frames merge.

## [0.50.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.49.x` adopt the new build floor deliberately rather than automatically.

## [0.49.1] - 2026-09-02

### Fixed

- `flash-attn` values other than the literal `'on'` are no longer treated as flash-attention-*off* by the
  KV-cache policy. The predicate behind the q8_0 KV-cache auto-default and the Adreno 800+/Vulkan crash
  guard was an exact string comparison against `'on'`, so `'enabled'`, `'true'` and `'1'` — all documented
  and accepted on `LlamaConfig['flash-attn']` — silently skipped both. Values are now matched against
  qvac-fabric's own three-way vocabulary (`is_truthy` / `is_falsey` / `is_autoy`) under both the
  `flash-attn` and `flash_attn` spellings.

  Concretely, with `flash-attn` set to `'enabled'`, `'true'` or `'1'` on a Metal or non-Adreno Vulkan GPU:
  the KV cache now defaults to q8_0 as it already did for `'on'` (roughly halving KV-cache memory), and the
  Adreno 800+/Vulkan quantized-KV combination is now rejected with `InvalidArgument` instead of reaching
  the driver bug it guards against.

- `flash-attn: 'auto'` now arms the Adreno 800+/Vulkan crash guard. A quantized `cache-type-k`/`-v` makes
  qvac-fabric promote AUTO to ENABLED, so the coopmat1 driver crash was reachable with a value the guard
  did not recognise. Callers get a clean `InvalidArgument` instead.

  `'auto'` deliberately continues **not** to trigger the q8_0 KV-cache auto-default, and still resolves to
  f16 unless `cache-type-k`/`-v` is set explicitly. Quantizing the V cache would force qvac-fabric to
  promote AUTO to ENABLED and skip the runtime capability probe, which is precisely what this package
  documents `'auto'` as preserving — *"`'auto'` lets qvac-fabric decide"*. A caller who wants both should
  set `cache-type-k`/`-v` alongside it, or use `'on'`.

- `split-mode: 'tensor'` + `flash-attn: 'auto'` now takes the q8_0 KV-cache default. It is the one mode
  where the exclusion above does not apply: qvac-fabric promotes AUTO to ENABLED for tensor mode
  unconditionally and before any KV type is read, so there is no capability probe to preserve, and
  withholding q8_0 cost 2× the KV cache for nothing. Tensor mode also force-disables auto-fit, so nothing
  was trimming `ctx_size` to absorb it.

- Supplying **both** `flash-attn` and `flash_attn` is now rejected with `InvalidArgument`, implementing the
  contract `index.d.ts` already published and matching what `split-mode` and `mmproj-use-gpu` already do.
  Both spellings are dispatched to qvac-fabric as `--flash-attn` and which one wins is unspecified, so the
  KV guards could read one value while qvac-fabric applied the other — leaving the Adreno crash guard
  closed on a configuration that reaches the driver bug.

- An unrecognised `flash-attn` value is now rejected with `InvalidArgument` naming the accepted spellings,
  rather than falling out of every set and surfacing later as an unrelated error — typically the Adreno
  quantized-KV message, which misattributes a simple typo. Matching is case-sensitive, as qvac-fabric's own
  predicates are; the addon no longer accepts values qvac-fabric would reject. This also covers the empty
  string, which suppressed the `'on'` default and reached the argument parser as a valueless flag.

- On a BitNet model, an explicit truthy `flash-attn` now arms the q8_0 KV-cache default for every spelling,
  not just `'on'`. BitNet's flash-attention force-off applies only when the key is unset, so setting it at
  all has always opted out of that default; previously `'true'` silently did not. Behaviour with
  `flash-attn` unset is unchanged — BitNet still forces it off and the q8_0 default stays closed.

### Known follow-ups

- **`packages/model-fit` must widen in lockstep and has not yet.** Its `flashEnabled` predicate
  (`addon/src/fit/LlamaLoadConfig.cpp`) is still pinned to exact `"on"`, with a comment reserving the
  widening for `llm-llamacpp` "first so both move together" — this is that move. Until it lands, `model-fit`
  projects f16 where this addon now applies q8_0 (over-estimating KV by ~2× and trimming `ctx_size` further
  than needed), and its Adreno 800+/Vulkan guard reports as supported a configuration this addon now
  rejects. `model-fit`'s own CHANGELOG statement that *"`flash-attn` is recognised as enabled on `on` only,
  as `llm-llamacpp` does"* is stale as of this entry. Tracked in
  [#4223](https://github.com/tetherto/qvac/pull/4223), open as of this release.

- **Grok on a GPU backend fails to load, and this change does not fix it.** qvac-fabric force-disables flash
  attention for Grok, then rejects the quantized V cache the q8_0 default just applied, so context creation
  returns null with no addon-side explanation. Pre-existing and unrelated to the value vocabulary — the
  addon lifted qvac-fabric's spellings without lifting its architecture overrides. Needs `grok` added to the
  q8_0 skip conditions or to the flash-attention force-off branch alongside BitNet.

### Documentation

- `flash-attn` now has a row in the README config table — it had none, despite being a documented, typed
  field on `LlamaConfig`. The KV-cache auto-default section states which spellings count as "flash
  attention on", why `'auto'` keeps `f16`, and that tensor mode is the exception; `docs/multi-gpu.md` notes
  that `split-mode: 'tensor'` accepts `'auto'`, and that it is the one place `'auto'` does not preserve
  qvac-fabric's capability probe. All spellings are documented as lower-case only.

- The documented default is now *"`'on'`, except when finetuning or on a BitNet model"* in both the README
  row and the `LlamaConfig` field doc. Both previously named only finetuning.

## [0.49.0] - 2026-08-31

### Added

- `split-mode: 'tensor'` enables qvac-fabric's meta-device tensor parallelism, splitting weights
  and KV cache across all visible GPUs. **EXPERIMENTAL and desktop-only** (still rejected on
  Android/iOS with the other multi-GPU parameters). Three constraints, all enforced up front with
  `InvalidArgument` rather than surfacing as an opaque native failure:
  - Requires flash attention — a falsey `flash-attn` is rejected. qvac-fabric treats `off`,
    `disabled`, `false` and `0` as equivalent, and all four are rejected under both the
    `flash-attn` and `flash_attn` spellings. Leaving it unset is fine; it already defaults to `on`.
  - Disables auto-fit, which qvac-fabric does not implement for this mode: `gpu_layers` then
    defaults to every layer and `ctx_size` to the model's trained context, so **set `ctx_size`
    explicitly for large models** or the load can OOM. The override is applied after argument
    parsing, so an explicit `fit: 'on'` cannot silently re-enable it. Logged at WARNING.
  - Unavailable for some architectures (Mamba/Jamba-family, BitNet, Grok, T5, DeepSeek-V2/3.2,
    MiniMax, Qwen3-Next and others as of qvac-fabric v10297.1.1); rejected before loading with
    the architecture named. `deepseek4`, `qwen35` and `qwen35moe` were unsupported at v10297.0.0
    and are supported from v10297.1.0.

  Tensor mode pins its own `--device` list. qvac-fabric selects devices for this mode with no
  device-type filter and no deduplication, so left alone it splits weights and KV cache onto the
  integrated GPU of any discrete + integrated host and shards a dual-registered GPU twice. The
  addon enumerates devices itself — discrete when present, otherwise integrated, deduplicated by
  the backend-reported `device_id` (PCI bus id), not by description: two identical cards report
  identical descriptions. `layer` and `row` are unchanged and still let qvac-fabric choose.

  **Not selectable through the SDK yet:** `@qvac/inference`'s config schema still enumerates
  `none`/`layer`/`row`, so `'tensor'` is reachable only via direct addon `loadModel`.

  Unrelated to `split-mode: 'row'`, which needs split buffers no shipped backend provides and is
  still degraded to `'layer'`. `examples/multiGpuBenchmark.js` now benchmarks the new mode
  alongside the existing three. See `docs/multi-gpu.md`.

- `flash-attn` (and the `flash_attn` alias) is now a narrowed field on `LlamaConfig` rather than
  reaching callers only through the `[key: string]` escape hatch, making the tensor-mode
  requirement visible at compile time. Propagating it to the SDK schema is separate SDK-pod work.

### Changed

- `qvac-fabric` dependency bumped `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next perf follow-ups and the Vulkan top-k radix-select shader).

## [0.48.0] - 2026-08-31

### Removed

- Sliding-context support. `n_discarded` is no longer consumed, so it reaches
  qvac-fabric's own argument parser and fails model load as an unknown option.
- `contextSlides` from the runtime stats snapshot and from `RuntimeStats` in the
  type declarations.

### Changed

- A generation that fills the context window now stops with
  `stopReason=contextOverflow` and still returns what it produced. A batched
  sequence that fills its window reports the same, where it previously reported
  `sequenceLimit`, which is the per-sequence cap and not what was hit.
- Reasoning-block compaction rewinds to a boundary and re-decodes the tokens it
  keeps, instead of removing the thinking span and shifting the tail down over
  it. No `seq_add` remains in the addon.
- A reasoning close marker that tokenizes to several pieces is now supported;
  the policy previously refused it.
- `generatedTokens` is counted where tokens are committed rather than read from
  qvac-fabric's performance counters, which key on batch size rather than
  meaning. A batched request that stops on EOG reports one less than before, and
  one that stops on the prediction limit reports one more, so the batched and
  single-prompt paths now agree at both boundaries. `TPS` shifts with it.
- `generationParams` with a key the addon does not read now throws instead of
  being silently ignored. Only own keys are read and forwarded.

### Fixed

- Time to first token on the batched path is stamped from the token the caller
  actually receives, so a `predict: 1` request no longer returns output while
  reporting `TTFT` 0.
- Compaction replay runs outside the scheduler mutex, so a reasoning turn no
  longer stalls co-tenant slots or blocks a cross-thread `cancel()` for the
  length of the replay.
- A multimodal reasoning turn that ends through EOS substitution now seeds the
  close marker for replay, so the compacted cache cannot be left holding an
  unbalanced thinking block.

## [0.47.0] - 2026-08-24

### Added

- Load configuration now accepts `load_mode` (`none`, `mmap`, `mlock`, `mmap+mlock`, `dio`) so callers can select the qvac-fabric model loading path explicitly.

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with chat-template, sampling and load-mode API changes).
- Load-fit normalization now validates load modes locally so fabric-thrown exceptions do not cross the native boundary on Windows.

### Fixed

- Reasoning-budget stop detection now preserves every template-provided thinking
  end tag, so Qwen3-Coder and DeepSeek tool-call openers can end reasoning
  without forced-close text corrupting the tool call.

## [0.46.0] - 2026-08-20

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).

## [0.45.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (fixes MoE models
  emitting garbage on Adreno 830 OpenCL, and re-enables the GPU MoE kernels that
  were falling back to CPU; no API change for this package).

## [0.44.0] - 2026-08-17

### Added

- `image_no_upscale` in the addon load config — an idefics3-style preprocessing
  override forwarded to the vision context, accepting `"on"` or `"off"`. Left
  unset, the model's own GGUF value is used unchanged. This is what separates the
  VisionPsy Flash checkpoint from the base one, whose mmprojs are otherwise
  indistinguishable: a Flash checkpoint loaded without it silently runs base
  preprocessing, which changes the image token count and so moves both accuracy
  and encode time.
- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule), which is what supplies
  `image_no_upscale` on `common_params` and `mtmd_context_params`.

## [0.43.0] - 2026-08-14

This release removes the Qwen3-only dynamic tools feature behind
`tools_compact`. Regular static tool calling remains supported and continues to
use the fixed Qwen3 chat template.

### Breaking Changes

- The `tools_compact` load option is no longer supported. Configurations that
  pass it now fail model loading as an unsupported option; remove the key and
  keep tool definitions in the normal prompt flow.
- Tool definitions are no longer added mid-conversation and trimmed from the KV
  cache after a tool-call chain. This removes the Qwen3-specific cache behavior
  that depended on context-sliding anchor bookkeeping.

### Changed

- Qwen3 tool calling now always uses the fixed chat template, so tool definitions
  remain in the prompt throughout the conversation. General context sliding,
  M-RoPE sliding, reasoning-block compaction, and static tool calling are
  unchanged.

### Removed

- The `nPastBeforeTools` and `toolsTrimmed` runtime debug statistics, which only
  reported dynamic tool compaction state, have been removed.

### Pull Requests

- [#3373](https://github.com/tetherto/qvac/pull/3373) - QVAC-22567 feat[bc]:
  remove dynamic tools (tools_compact) from llm-llamacpp addon

## [0.42.0] - 2026-08-10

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
  it. See `docs/multi-gpu.md`.

## [0.41.0] - 2026-08-07

### Changed

- Migrated the runtime wrapper and type declarations to TypeScript. Sources now
  live under `src/` and the published root JavaScript entrypoints (`index.js`,
  `addon.js`, `batchHandler.js`, `addonLogging.js`) and their `.d.ts`
  declarations are generated from them and committed. Runtime behaviour and the
  CommonJS export shape are unchanged.
- The package is exported with `export =` rather than a default export, which
  gives CommonJS consumers a real construct signature (`import LlmLlamacpp =
  require('@qvac/llm-llamacpp')` previously failed with TS2351). A consequence
  is that `import LlmLlamacpp from '@qvac/llm-llamacpp'` now requires
  `esModuleInterop` or `allowSyntheticDefaultImports`; without either,
  TypeScript reports TS1259.
- `addon` is a public member of the published type instead of `protected`. An
  interface cannot express `protected`, and the property was already public at
  runtime, so this widens what the declarations support rather than changing
  behaviour.
- `BatchResponse.on` accepts the inherited `EventEmitter` event map in addition
  to the `"output"` overload. Callback types for `"output"` are unchanged, but
  an unrecognised event name no longer fails to compile.
- `./addonLogging` additionally exports `setLogger` and `releaseLogger` as named
  bindings, so ESM named imports resolve. The default export is unchanged.

## [0.40.0] - 2026-08-06

One model instance can now serve several requests at once. Every `run()` call is
admitted as its own job by a native multi-job scheduler and decodes alongside
whatever else is in flight, so concurrent callers share the batch engine instead
of queueing behind each other. Terminal stats become per-job, cancellation
becomes per-job, and a new admission policy lets a caller choose between failing
fast and being queued.

### Added

- Concurrent top-level `run()` calls on one instance at `parallel >= 2`. Each
  call streams to its own response, routed by the job id minted at admission; a
  batch `run([...])` is admitted as one job whose prompts occupy up to N slots.
- `rejectWhenBusy`, the admission policy, as `opts.rejectWhenBusy` per instance
  and `runOptions.rejectWhenBusy` per call. A refusal throws an `Error` carrying
  `code === 'RUN_BUSY'`, so callers branch on the code rather than matching the
  message. The default follows `parallel`: `true` at `1`, preserving the
  sequential fail-fast behaviour, `false` at `>= 2`. A batch derives ONE group
  policy from its items — items that disagree are refused with a `TypeError`.
- `activeSlots()` on the addon surface, reporting the requests occupying or
  waiting for a continuous-batching slot. Slots, not jobs, are the currency
  admission is measured in: one batch job of N prompts consumes up to N of them,
  so a job count alone under-reports a full pool.
- Per-job terminal stats. A job's `JobEnded` now overrides `TTFT`, `TPS`,
  `generatedTokens` and `promptTokens` with that job's own observed figures,
  while `ppTPS`, `CacheTokens`, `contextSlides`, `thinkingBlockDiscards`,
  `avgConcurrentSeq` and `backendDevice` stay model-level.
- `stopReason` for a single prompt that runs through the batch engine, which
  previously omitted the key that the sequential path always reported.
- Targeted cancellation: `response.cancel()` stops only that call's job or
  group and leaves concurrent jobs decoding. A cancel that arrives while the
  group's prompts are still queued settles it immediately instead of waiting for
  an unrelated job to free a slot.

### Changed

- `parallel` now accepts `1..256` instead of `1..1024`. 256 is the engine's own
  `LLAMA_MAX_SEQ`; a larger value used to spawn the whole eager thread pool and
  only then fail the model load, where llama.cpp swallows the real reason into a
  log line.
- `parallel` also sizes the scheduler's worker pool one-to-one, and those OS
  threads are created eagerly at load and held for the model's lifetime. A large
  `parallel` is a standing resource commitment even while idle.
- A `parallel` too large for `ctx_size` to leave room per slot — or a
  `batch_size` smaller than `parallel` — is now refused as an `InvalidArgument`
  naming the knobs involved, instead of escaping the load as an unmapped
  `std::invalid_argument`.
- A prefill-only request without `saveCacheToDisk` and a `cacheKey` is rejected
  with `InvalidArgument` on a parallel model: its warmed state lives in a
  context concurrent jobs cannot reach. Load with `parallel: 1` for live-only
  cache warming.
- `qvac-lib-inference-addon-cpp` dependency floor moves `1.2.4` -> `1.3.3` for
  the multi-job scheduler.

### Pull Requests

- [#3445](https://github.com/tetherto/qvac/pull/3445) - Multi-job queue at
  addon-cpp and LLM (Needed for LLM Continuous Batching Optimizations)

## [0.39.4] - 2026-08-04

Internal refactor of how JS configuration is parsed into C++. Generation,
finetune, and load config now use a shared, declarative handler-registry pattern
(the same approach diffusion-cpp uses). No change to accepted config keys,
spellings, or defaults, apart from the edge cases below.

### Changed

- Sending both the hyphen and underscore spelling of `image-max-tokens` or
  `image-min-tokens` in the same load config is now accepted (the underscore
  spelling wins) instead of failing the load. Previously the second spelling was
  forwarded to llama.cpp and rejected.
- In rare multi-error cases, the specific `InvalidArgument` message that surfaces
  first may differ from before: a generation request that sets conflicting
  `grammar`/`json_schema` alongside another invalid field, or a finetune request
  that omits a required field and also sends a malformed optional. Accept/reject
  behavior is unchanged in these cases.

### Pull Requests

- [#3491](https://github.com/tetherto/qvac/pull/3491) - chore[api]: adopt
  handler-registry pattern for config parsing

## [0.39.3] - 2026-08-04

This release makes DeepSeek V4 cache recovery safe when requests are cancelled
or generation ends before a reasoning block closes. It also adds a supported
string-based `no_mmap` configuration and makes thinking-block compaction
default-on only for the Qwen3 reasoning family.

### Fixed

- DeepSeek V4 text inference now uses full-state checkpoints for request
  cancellation, optional thinking-block compaction, and interrupted terminal
  stops. When `remove_thinking_from_context` is enabled, it restores the
  checkpoint instead of attempting unsafe compressed-cache edits.
- Multimodal continuous-batch drivers now honor the per-request
  `remove_thinking_from_context` override and keep their compactor state in
  sync.
- `no_mmap: 'true'` now disables memory-mapped model loading by setting the
  native model parameter directly, rather than forwarding an unsupported
  command-line argument.

### Changed

- Thinking-block compaction now defaults to `false` for non-Qwen models.
  Qwen3, Qwen3.5, Qwen3.6, and their MoE variants retain the default-on
  behavior; callers can override the setting for any model per request.

### Pull Requests

- [#3634](https://github.com/tetherto/qvac/pull/3634) - fix: recover DeepSeek
  V4 checkpoints

## [0.39.2] - 2026-07-30

### Changed

- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.
- Qwen3.5-VL cache-stress coverage now creates deterministic cache pressure
  with measured, bounded prefill chunks while preserving normal EOS behavior.

## [0.39.1] - 2026-07-29

Extends LoRA finetuning to the b9840 model families: Qwen3.5/3.6 and Gemma-4, dense and
mixture-of-experts. These architectures were previously rejected outright — `finetune()` threw
`Finetuning is not supported for architecture: <arch>`. MoE models additionally need their expert FFN
tensors targeted, so four expert LoRA target modules are now accepted. Complements the fabric-side
training fixes already pinned via `qvac-fabric` 9840.0.1.

### Added

- Qwen3.5/3.6 dense (`qwen35`), Qwen3.x MoE (`qwen35moe`) and Gemma-4 (`gemma4`) are now supported
  finetuning architectures — the allowlist grows from `gemma3`, `qwen3`, `bitnet` to six entries.
- Four MoE expert LoRA target modules accepted in `loraModules`: `ffn_gate_exps`, `ffn_up_exps`,
  `ffn_down_exps`, `ffn_gate_up_exps`. Required to train MoE experts at all — targeting only the dense
  FFN names leaves expert weights untouched.
- Integration coverage: `finetuning-archs` finetunes Qwen3.5-0.8B (desktop + mobile) and Gemma-4-E2B
  (desktop), plus a pause/resume cycle on the new dense architecture; `finetuning-moe` covers
  Qwen3.6-35B-A3B and Gemma-4-26B-A4B, opt-in behind `QVAC_RUN_MOE_FINETUNE=true` because those models
  are ~20–27 GB. C++ unit tests lock backend selection for the new architectures and the expert-target
  bit mapping.
- `QVAC_QWEN35_MTMD_SIZE` (`0.8b` | `2b`) selects the model size for the Qwen3.5 multimodal
  cache-stress test.

### Changed

- `docs/finetuning.md` model-format requirements now list the real architecture allowlist and document
  the MoE expert LoRA targets.

### Pull Requests

- [#3509](https://github.com/tetherto/qvac/pull/3509) - b9840 finetuning (Qwen3.5/3.6 + Gemma-4, dense + MoE)

## [0.39.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1`. This fixes MoE/GDN LoRA
  finetuning: weight repacking is disabled for training loads (backward ops cannot
  read repacked layouts), the Metal `acc`/`set` threadgroup dispatch now covers rows
  wider than one threadgroup, and training on MoE / hybrid / recurrent architectures
  seeds the backward pass from a down-scaled loss so gradients stay within fp32
  range (persisted with the optimizer state). No API change for this package.

## [0.38.2] - 2026-07-23

Adds **Unlimited-OCR**, a DeepSeek-OCR-derived 3B OCR vision-language model, as a supported OCR model alongside LightON OCR-2. Full-page document parsing with `<|det|>` layout regions and HTML table reconstruction — useful for invoices, forms, and scanned reports.

### Added

- Unlimited-OCR ([baidu/Unlimited-OCR](https://huggingface.co/baidu/Unlimited-OCR)) OCR VLM support: registry entry, README + NOTICE, a mobile integration test (`runOcrUnlimitedTest`) that parses a scanned CT-scan report, and a perf test (`runUnlimitedOcrPerfTest`) that records encode/prefill/decode timings, both registered in the android/ios weekly groups. GGUFs (`Q4_K_M` + `F16` mmproj) are pulled from the pinned community conversion [`vimalnakrani/unlimited-ocr-gguf`](https://huggingface.co/vimalnakrani/unlimited-ocr-gguf), the same public-repo pattern used by LightON OCR-2. Prompt-sensitive — use `document parsing.`. Requires `qvac-fabric >= 9840` (`deepseek2-ocr` engine + `deepseekocr` clip projector).

### Pull Requests

- [#3419](https://github.com/tetherto/qvac/pull/3419) - add Unlimited-OCR vision-language OCR model

## [0.38.1] - 2026-07-22

This patch release guarantees that a content token follows the EOS-inside-reasoning recovery, so the forced `</think>` substitution can no longer be immediately followed by another end-of-generation token and produce an empty answer. It also exposes the generation stop reason as a new runtime stat.

### Fixed

- When a Qwen3-family model emits EOS while still inside the reasoning channel, the recovery that substitutes the `</think>` close marker now bans end-of-generation tokens on the immediately following sample. On marginal prompts the next token could previously be EOG again, defeating the recovery with an empty answer; the ban is applied unconditionally for that one sample (the generation loop only reaches it while the `n_predict` budget allows the token).

### Added

- `stopReason` runtime stat reports why the most recent single-prompt generation stopped (`none`, `eos`, `antiprompt`, `predictionLimit`, `sequenceLimit`, or `contextOverflow`).

### Pull Requests

- [#3389](https://github.com/tetherto/qvac/pull/3389) - guarantee a content token after EOS-inside-reasoning recovery

## [0.38.0] - 2026-07-20

### Changed

- `qvac-fabric` dependency bumped `9341.1.6` → `9840.0.0` (llama.cpp b9840 rebase; no API change for this package).

### Pull Requests

- [#3036](https://github.com/tetherto/qvac/pull/3036) - QVAC-22385 rebase qvac-fabric to b9840 (9840.0.0)

## [0.37.1] - 2026-07-18

This patch release hardens reasoning-cache rollback when generation is truncated before a reasoning span closes. It covers both explicit `n_predict` limits and continuous-batching per-sequence slot limits, preserving the last known-good cache state instead of attempting unsafe reasoning compaction.

### Fixed

- Qwen3.5 text and multimodal requests now roll back the current request when `n_predict` is reached inside an open reasoning span, avoiding recurrent compaction failures when no close marker was captured.
- Continuous batching now propagates scheduler-imposed per-sequence slot truncation as `SequenceLimit`, allowing the driver to use the same rollback path as prediction-limit truncation.
- Batch stop-reason precedence now preserves `Eos` > `PredictionLimit` > `Antiprompt`, so `n_predict` truncation still triggers rollback when a stop string would also match on the same token.
- Added focused C++ regression coverage for MTMD `n_predict` rollback, scheduler `LimitReached` propagation, Qwen3.5 continuous-batching sequence-limit rollback, and sibling request survival.

### Pull Requests

- [#3318](https://github.com/tetherto/qvac/pull/3318) - QVAC-22472 fix: handle Qwen3.5 n_predict cutoff inside reasoning

## [0.37.0] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.36.3] - 2026-07-09

This patch release makes continuous-batch runtime stats wait for backend work to complete before reporting throughput. It also hardens cancellation and reset cleanup around asynchronous llama decode work so KV and recurrent state are not mutated while queued GPU work is still in flight.

### Fixed

- Continuous-batch `tokensPerSecond`, `ppTPS`, and TTFT timing now include the explicit `llama_synchronize()` boundary after `llama_decode()` and multimodal media evaluation, preventing GPU backends from reporting launch-time-only throughput.
- Text and multimodal cancellation paths now synchronize before rolling back prefill or generation state when cancellation bypasses the usual sampler-side synchronization.
- Reset and deferred teardown paths now synchronize before clearing llama memory, including decode/media error paths that can run while a deferred scheduler clear is pending.

### Changed

- Batch and cancellation regression tests were hardened to assert scheduler-owned timing invariants and prefill cancellation rollback without relying on fragile cross-run wall-clock comparisons.

### Pull Requests

- [#3159](https://github.com/tetherto/qvac/pull/3159) - fix: synchronize async llama decode completion


## [0.36.2] - 2026-07-09

### Changed

- Android multimodal-projector (mmproj / vision encoder) auto-default narrowed: with `mmproj-use-gpu` unset the projector now defaults to the GPU **only** on positively-detected Adreno 800+ GPUs. All other Android GPU classes — Arm Mali, Adreno < 800, and any GPU whose Adreno tier can't be detected — default to CPU (the LLM layers still run on the GPU). Only Adreno 800+ was benchmarked (QVAC-21257) to encode the projector faster on the mobile GPU than on CPU, so defaulting to GPU on unbenchmarked/undetectable classes was optimistic. Desktop and iOS continue to default to GPU, and an explicit `mmproj-use-gpu` value still overrides the default in either direction.

### Pull Requests

- [#3168](https://github.com/tetherto/qvac/pull/3168) - fix: default Android mmproj projector to GPU only on Adreno 800+

## [0.36.1] - 2026-07-09

### Fixed

- Continuous-batch KV-cache saves now match the single-prompt stale backing-store behavior: when a batch slot loaded a persisted cache and that backing file, empty file, or parent directory is externally removed before terminal save, the scheduler drops the stale backing-store state instead of failing the batch.
- Batch cache save failures for unsaved or invalid cache paths remain observable as `UnableToSaveSessionFile`, including missing-parent save paths and cache paths replaced by directories.
- Added focused C++ regression coverage for batch cache round-trips, deleted persisted backing directories, deleted persisted cache files, zero-byte persisted cache files, unsaved missing-parent paths, and directory replacement errors.

### Pull Requests

- [#3157](https://github.com/tetherto/qvac/pull/3157) - QVAC-21944 fix: preserve batch KV cache save failures for stale paths

## [0.36.0] - 2026-07-08

### Added

- `mmproj-use-gpu` config key: run the multimodal projector (mmproj / vision encoder) on the GPU (`'true'`/`'on'`/`'1'`) or CPU (`'false'`/`'off'`/`'0'`, case-insensitive). Only honoured when a GPU backend is selected — ignored with a warning on the CPU/GPU-fallback backend. When unset the projector backend is auto-selected per device class (see below).
- Per-device-class auto-default for the projector backend on Android: Mali GPUs and Adreno < 800 default to CPU (projector encode measured slower on the Mali GPU than CPU, and sub-800 Adreno tiers are not yet benchmarked), while Adreno 800+ and other non-Mali Android GPUs default to GPU. Desktop and iOS continue to default to GPU. `BackendSelection` now surfaces Mali detection alongside the Adreno version.

### Pull Requests

- [#3162](https://github.com/tetherto/qvac/pull/3162) - QVAC-21867 feat[api]: auto-default the Android multimodal projector backend by GPU class

## [0.35.3] - 2026-07-08

### Changed

- `qvac-fabric` dependency bumped `9341.1.5` → `9341.1.6` (QVAC-21914: clip flash-attention AUTO fallback on non-coopmat GPUs restores the budget-aware heuristic for huge vision encodes, and ggml-opencl submissions are now bounded — periodic work-budget `clFlush` + flash-attention q-row chunking. Fixes the Pixel 9 Pro (Mali) lmkd OOM and Galaxy S25 Ultra (Adreno 830) driver abort on monolithic 16k-patch tile-mode-disabled encodes; GPU output quality Δ0 and encode/decode within noise on the device farm; no API change for this package).

## [0.35.2] - 2026-07-08

### Fixed

- KV-cache stale backing-store handling now only discards active cache state for caches that were actually persisted before. Unsaved RAM-only cache paths with missing parents, cache paths replaced by directories, or other save-path failures continue to surface `UnableToSaveSessionFile` through the existing throw-and-invalidate path.

### Pull Requests

- [#3121](https://github.com/tetherto/qvac/pull/3121) - QVAC-21302 fix: preserve KV cache save failures after stale-cache handling

## [0.35.1] - 2026-07-08

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.35.0] - 2026-07-07

### Changed

- `qvac-fabric` dependency bumped `9341.1.4` → `9341.1.5` (Mali/Vulkan GPU projector optimizations — vendor-aware flash-attention gate, Valhall warptile tuning, layernorm fusion, GPU mmproj-encode ~1.46× → ~1.28× of same-device CPU on Pixel 9 Pro — plus OpenCL bidirectional-encoder attention and Adreno vision-encoder fixes; no API change for this package).

## [0.34.1] - 2026-07-08

### Fixed

- `test/mobile/integration.auto.cjs` was stale since `qwen3-5-image-tile-mode-tokens.test.js` was added (#2887, 2026-06-29) — the generated dispatch file was never regenerated, so `runQwen35ImageTileModeTokensTest` silently never ran on Android or iOS despite being listed in `test-groups.json`. Regenerated via `npm run test:mobile:generate`; desktop CI was unaffected (it regenerates its own runner list fresh every run).

## [0.34.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.3` → `9341.1.4` (Qwen3-VL grid selection rewrite + CPU CLIP vision-encoder weight repacking into the i8mm/AVX2 buffer, ~1807ms → ~1114ms CPU vision-encode on Pixel 9 Pro; no API change for this package).


## [0.33.0] - 2026-07-07

This release extends reasoning-block KV compaction to hybrid and recurrent SSM models such as Qwen3.5. It also makes reasoning compaction the default behavior for reasoning-capable models, with stricter failure handling so callers do not accidentally continue from cache state that still contains internal thinking traces.

### New APIs

- `generationParams.remove_thinking_from_context` now defaults to `true`. Callers that intentionally want later turns to attend to previous reasoning can still pass `false` per request.
- Hybrid and recurrent SSM models are now supported when their reasoning close marker tokenizes to a single vocab token. The addon snapshots the sequence state at the end of prefill, restores it after generation, and replays the generated opener seed, canonical close marker, and visible answer tail so KV and recurrent state stay coherent.

### Fixed

- Reasoning compaction failures now surface as `StatusError` instead of silently preserving reasoning in cache. The affected sequence is rolled back or cleared before the error escapes, and batch cache saves are skipped on unsafe cancel or compaction-failure paths to preserve the last known-good on-disk cache.
- Qwen3.5 multimodal cache metadata is verified against restored llama memory before a cache file is accepted, preventing stale or partial cache files from desynchronizing `nPast`, physical KV-cell counts, and live memory.
- Context sliding during generation now invalidates tracked reasoning spans and recurrent boundary snapshots, so compaction hard-fails instead of using stale coordinates after the cache window shifts.

### Changed

- The reasoning compaction implementation was split into shared helpers for span tracking, context shifting, recurrent snapshots, rollback state, and snapshot policy. Text and multimodal generation now use the same compaction contract across single-prompt and continuous-batch paths.
- Cache persistence for per-slot batch saves now writes through a temporary file and atomically promotes it into place, matching the single-prompt `CacheManager` behavior.
- Runtime stats preserve user-visible prompt and generation counters across recurrent replay, so maintenance decode work does not inflate throughput or time-to-first-token measurements.

### Pull Requests

- [#2813](https://github.com/tetherto/qvac/pull/2813) - QVAC-21250 Support reasoning compaction on hybrid SSM models

## [0.32.0] - 2026-07-06

### Changed

- `qvac-fabric` dependency bumped `9341.1.0` → `9341.1.3` (Gemma-4 E2B vision-encoder Arm Mali/Vulkan attention speedup + encoder token-count fix; no API change for this package).

### Pull Requests

- [#3067](https://github.com/tetherto/qvac/pull/3067) - QVAC-21361 feat[api]: bump qvac-fabric to 9341.1.3 across consumers

## [0.31.2] - 2026-07-06

### Added

- KV-cache auto-default: when the caller does not set `cache-type-k`/`cache-type-v`, both now default to `q8_0` on Metal and Vulkan GPUs (with flash attention on) — quality-neutral vs `f16` and ~47% smaller KV cache. CPU and OpenCL (Adreno) keep the `f16` default (ARM CPU `q8_0` has a measured quality/throughput cost; quantized KV-cache shifts abort on Adreno). Skipped for finetuning, when flash attention is off, and on Adreno+Vulkan. An explicit user cache type is always respected on CPU/Vulkan/Metal.
- Mixed/asymmetric K≠V warning: when `cache-type-k` and `cache-type-v` differ and at least one side is quantized, the addon logs a warning (asymmetric quantized K/V falls off the fused flash-attention path — a notable GPU decode penalty for no quality benefit) but proceeds.
- Adreno 800+ Vulkan guard: quantized KV with flash attention on an Adreno Vulkan backend is rejected with a clean `StatusError` instead of a native abort (defensive — Adreno selects OpenCL by default).

### Changed

- OpenCL (Adreno) KV-cache rejection now carries an actionable message: only `f32`/`f16`/`bf16` are accepted, and any quantized type (`q8_0`, `q4_0`, …) throws a `StatusError` explaining that a quantized K or V cache aborts in `llama_kv_cache::update` on KV-cache shifts (ggml-opencl has no `F32→quantized` requantize kernel; CI-confirmed for both `q8_0` and `q4_0`).
- The KV-cache guards read flash-attention state from both the `flash-attn` and `flash_attn` config keys, so the underscore variant arms the auto-default and the Adreno guard.
- README documents the KV-cache type policy (`cache-type-k`/`cache-type-v` rows + the auto-default, OpenCL allowlist, and mixed-K/V warning).

### Pull Requests

- [#2921](https://github.com/tetherto/qvac/pull/2921) - QVAC-21318 feat: default KV-cache to q8_0 on GPU backends except OpenCL

## [0.31.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [0.31.0] - 2026-06-30

### Added

- Multimodal (vision) model support in continuous batching: vision models now enter the batch scheduler via a new `DriverFactory` pattern that decouples the scheduler from concrete context types. Admits multiple prompts containing images and text.
- `PrefillPlan` for sequencing media evaluation: prefill stream now carries text tokens plus `MediaBarrier` entries. The scheduler pauses slots at barriers and evaluates media between batch steps, allowing other slots to progress while vision processing is underway.
- `SequenceDriver` abstraction: `MtmdLlmContext` and `TextLlmContext` now both implement a common interface, enabling the scheduler to work with any driver type without hardcoded multimodal checks.

### Fixed

- Isolated media-evaluation failures to the offending slot's request group, preventing cascade cancellations when vision processing fails mid-batch.
- Improved KV-cell accounting for media slots in overlapping batch admissions.
- Fixed Windows path serialization in JSON by using `generic_string()` instead of `string()` (forward slashes instead of backslashes).

### Changed

- `BatchPrompt.prompt` now accepts any `Message` type (previously text-only), enabling multimodal batches.
- `ContinuousBatchScheduler` no longer imports or references concrete context types; driver selection fully delegated to the model layer.
- Consolidated sequence KV cleanup into a single `clearSeqKv()` helper, eliminating six inline copies across slot-teardown paths.

### Pull Requests

- [#2543](https://github.com/tetherto/qvac/pull/2543) - QVAC-19983: Continuous Batching (Single-job MTMD)

## [0.30.2] - 2026-06-29

This patch release fixes `image_max_tokens` and `image_min_tokens` being silently dropped when loading a model via the SDK config string map, making the tiling speedup invisible to SDK users.

### Fixed

- `LlamaModel::commonParamsParse` now reads `image_max_tokens` and `image_min_tokens` from the config string map into `common_params`, following the same pattern as `image_tile_mode`. Without this fix, SDK users setting `image_max_tokens: 4096` had the value silently dropped and the 2048 Qwen-VL cap still applied regardless of tile mode.

## Pull Requests

- [#2887](https://github.com/tetherto/qvac/pull/2887) - fix[api]: parse image_max_tokens/image_min_tokens from SDK config

## [0.30.1] - 2026-06-25

This patch release hardens Qwen3.5-VL cache accounting for multi-turn multimodal chats. It keeps runtime cache-token statistics aligned with llama memory while covering cancellation, cache reload, context sliding, and image-heavy cache pressure paths.

### Fixed

- Qwen3.5-VL multimodal cache tracking now uses physical llama memory token counts for image-heavy prompts, so chat apps can rely on `CacheTokens` even when image KV cells exceed the logical position span.
- Cancelled multimodal prefills now preserve reloadable cache metadata for hybrid/recurrent memory by syncing the saved position with llama memory when token rollback is not available.
- Added focused C++ and JS coverage for Qwen3.5-VL memory token counts, cache-key generation, cached multi-turn multimodal recovery, context sliding, and physical image cache overflow.

## Pull Requests

- [#2808](https://github.com/tetherto/qvac/pull/2808) - fix: harden Qwen3.5 multimodal KV cache handling

## [0.30.0] - 2026-06-24

Adds Qwen3.5-VL multi-tile batching via the `--image-tile-mode` config key, backed by `qvac-fabric` 9341.1.0.

### New APIs

- `image-tile-mode` / `image_tile_mode` config key: `0`/`batched`, `1`/`sequential` (default), `2`/`disabled`. Controls how multi-tile Qwen3.5-VL images are encoded.
- OOM fallback: if batched encoding fails, encoder retries in sequential mode.

### Changed

- `qvac-fabric` dependency bumped `9341.0.0` → `9341.1.0`.

## Pull Requests

- [#2836](https://github.com/tetherto/qvac/pull/2836) - QVAC-19119 feat[api]: bump qvac-fabric to 9341.1.0 (llm-llamacpp)

## [0.29.3] - 2026-06-24

This release fixes per-image token budgets for multimodal (vision) contexts, which were previously parsed but never forwarded to the vision encoder, and adds a sensible default cap for Qwen-VL encoders to bound encode cost on high-resolution images.

### Fixed

- `image_min_tokens` / `image_max_tokens` are now forwarded into the vision encoder. They were parsed into `common_params` but never copied into `mtmd_context_params`, so a caller-set cap had no effect and the encoder always used the model-metadata default (up to ~4M pixels → thousands of patches). For dynamic-resolution encoders (Qwen-VL, Pixtral, LFM2, …) callers can now bound the `O(n_patches^2)` encode cost; for fixed-grid encoders it is a no-op.

### Changed

- When no explicit cap is set, Qwen-VL encoders now default to `image_max_tokens = 2048`. Qwen-VL allows up to 4096 image tokens — far more than the ~1024 it needs for grounding — so an uncapped high-resolution image pays `O(n_patches^2)` attention for tokens the model cannot use (and can destabilize generation). The default stays well above the grounding floor while roughly halving worst-case encode + image prefill, and is fully overridable via `image_max_tokens`.
- The default is gated on the mmproj projector type (read from `clip.projector_type`, falling back to `clip.vision.projector_type` for combined vision+audio mmprojs such as Qwen Omni), so smaller-budget dynamic encoders (LightOnOCR / Pixtral at 1024, LFM2 at 256) are never raised above their native limit and fixed-grid encoders (SigLIP / SmolVLM) are unaffected.
- The default cap respects an explicit `image_min_tokens` floor: since mtmd throws when `max_pixels < min_pixels`, the default max is not injected when the caller-set min meets or exceeds it, leaving the budget to the caller / model default.

## Pull Requests

- [#2815](https://github.com/tetherto/qvac/pull/2815) - QVAC-21295 fix[api]: forward vision image-token limits and cap Qwen-VL by default

## [0.29.2] - 2026-06-23

This release adds opt-in KV-cache compaction of completed reasoning blocks, so callers can keep multi-turn context tight on models that emit a `<think>`-style channel. Detection is now driven by the active chat template's thinking tags, falling back to the hardcoded model-family table when the template does not expose them.

### New APIs

- `generationParams.remove_thinking_from_context` (boolean, default `false`). Opting in drops the model's reasoning block from the live KV cache at end of generation. Supported on text and multimodal contexts for models with a recognised reasoning channel. Throws `InvalidArgument` on models with recurrent memory (SSM / hybrid SSM such as Qwen3.5), where the post-shift hidden state would be contaminated.
- `RuntimeStats.thinkingBlockDiscards`: integer count of reasoning blocks compacted out of the KV cache during the request. Aggregated across slots on the continuous-batching path.

### Changed

- Reasoning-channel detection and compaction now prefer the chat template's `thinking_start_tag` / `thinking_end_tag`, with the hardcoded Qwen3 / Gemma 4 tag table kept only as a fallback when the template does not expose tags. This keeps detection aligned with the active template and removes the need to add a new architecture entry for every reasoning model.
- The forced-open span uses the exact template-emitted suffix when `thinking_forced_open` is set, replacing the previous hardcoded `<tag>\n` assumption.
- The Qwen3-specific EOS-inside-reasoning recovery (close-marker substitution + trailing newlines) is now explicitly scoped to the Qwen3 reasoning family. Other families with a recognised channel keep detection / span tracking / compaction but do not inherit the Qwen3 recovery.

## Pull Requests

- [#2622](https://github.com/tetherto/qvac/pull/2622) - feat[api]: drop reasoning blocks from kv cache between turns

## [0.29.1] - 2026-06-22

### Changed

- Windows prebuilds now link the static Visual C++ runtime (`/MT`) instead of
  importing `vcruntime140.dll`, `msvcp140.dll`, or UCRT DLLs from the MSVC
  redistributable. Shared monorepo `vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`
  build dependencies with a static CRT; addon CMake no longer links `msvcrt.lib`,
  which had forced the dynamic runtime. Per-package vcpkg overlays were
  consolidated into the shared `vcpkg-overlays/` tree. No public API change.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.29.0] - 2026-06-22

This release makes reasoning-token budgets configurable per model load and per request, while improving how chat-template thinking markers are detected and streamed. It also tightens GPU backend validation so unsupported quantized KV-cache combinations fail early with clear errors instead of reaching backend-specific runtime failures.

### Breaking Changes

- TurboQuant and PolarQuant KV-cache types are now rejected during model configuration on OpenCL and Metal backends, where the required kernels are not available. Use CPU/Vulkan for TBQ/PQ KV-cache modes, or use standard KV-cache types such as `q4_0` and `q8_0` on OpenCL or Metal.

### New APIs

- `reasoning_budget` now accepts positive integer token caps in addition to the existing `-1` unrestricted and `0` disabled modes. Callers can set the cap at model load time or override it per request through generation params.

### Changed

- Reasoning-budget sampling now derives template-specific thinking start/end markers and generation prompts from the active chat template, so capped thinking output stays aligned with models that use custom `<think>`-style delimiters.
- Flash attention now defaults on for supported non-BitNet, non-finetuning configurations, while preserving existing override behavior.

### Fixed

- Metal backend detection now recognizes runtime `mtl*` device names, so CPU-only Apple runs do not get treated as Metal while actual Metal devices still reject unsupported TBQ/PQ KV-cache modes.
- Mobile and desktop LLM integration tests were adjusted for the new backend behavior and to reduce platform-specific flake in reasoning, cache, multimodal, and performance suites.

## Pull Requests

- [#2366](https://github.com/tetherto/qvac/pull/2366) - QVAC-20987 feat[api]: add llm reasoning budget caps

## [0.28.0] - 2026-06-22

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `9341.0.0`, which enables `GGML_BACKEND_DL` dynamic backend loading on desktop Linux: the Vulkan GPU backend and runtime-dispatched CPU micro-architecture variants now load as standalone modules from `prebuilds`. No public API change.

## Pull Requests

- [#2733](https://github.com/tetherto/qvac/pull/2733) - QVAC-20827 feat[api]: GGML_BACKEND_DL desktop backends (Vulkan) across fabric consumers

## [0.27.0] - 2026-06-18

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.2` (adds the OpenCL DocTR ops — `CONV_2D_DW`, `POOL_2D`, `HARDSWISH`, `HARDSIGMOID` — for the Adreno OpenCL backend; no behavioral change for this package).

## Pull Requests

- [#2617](https://github.com/tetherto/qvac/pull/2617) - feat[api]: DocTR Adreno OpenCL — direct regular conv (~0.72s on S25) + qvac-fabric 8828.1.2

## [0.26.0] - 2026-06-15

### Added

- Continuous-batching support: `run()` now accepts an array of prompts and decodes them concurrently in a single native batch. Each request streams independently and resolves in the original submission order. Per-request generation params and explicit ids are supported via `BatchPrompt` wrappers.
- `avgConcurrentSeq` runtime stat reporting the average number of sequences decoded together during a request.

### Fixed

- Token-budget stop (`n_predict`) no longer fires on the single-prompt decode path, where the generation loop already caps output. The guard was consuming an extra eval cycle and breaking C++ unit tests.

## Pull Requests

- [#2327](https://github.com/tetherto/qvac/pull/2327) - QVAC-18395: Continuous Batching (single-job)

## [0.25.0] - 2026-06-12

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.1.1` (adds the direct Metal `CONV_2D_DW` depthwise-convolution kernel).

## Pull Requests

- [#2536](https://github.com/tetherto/qvac/pull/2536) - feat[api]: DocTR depthwise convs via direct Metal CONV_2D_DW kernel

## [0.24.0] - 2026-06-06

This release adds sliding-context support for M-RoPE/iM-RoPE models such as Qwen3.5 and Qwen-VL style decoders. Long-running multimodal sessions can now slide under context pressure while preserving image recall, cache save/load behavior, and quantized KV-cache operation.

### Features

#### M-RoPE/iM-RoPE sliding context

`llm-llamacpp` now tracks multimodal context usage as both logical decoder positions and physical KV-cache cells. This lets Qwen3.5-style prompts slide at the right time even when image chunks occupy a different number of cache cells than position slots.

Context sliding now supports bounded full-wipe and tail-preserving fallback behavior while respecting the configured discard budget. Native KV memory-operation failures surface as `ContextSlideFailed`, making them distinguishable from ordinary context overflow.

Shifted multimodal cache metadata now persists both logical positions and KV-cache usage, so sessions that slide after image turns can be saved and loaded without losing track of protected prefixes or current cache occupancy.

#### Quantized KV-cache sliding coverage

The local `qvac-fabric` overlay now points at the Fabric branch with M-RoPE/iM-RoPE K-shift support and quantized KV-cache shift handling. Integration coverage exercises Qwen3.5 text sliding, tool-compaction pressure, multimodal image recall after sliding save/load, quantized K-cache sliding, and Llama RoPE baseline sliding.

### New APIs

#### `ContextSlideFailed`

`ContextSlideFailed` is a new addon error code used when Fabric/native KV memory operations reject a sliding range. Callers can now tell this apart from context overflow, where there is simply not enough room to append the requested tokens.

## Pull Requests

- [#2438](https://github.com/tetherto/qvac/pull/2438) - feat[notask]: add M-RoPE sliding context support

## [0.23.2] - 2026-06-03

### Fixed

- **Multi-GPU params rejected on Android/iOS**: passing `split-mode` (non-`none`), `main-gpu`, or `tensor-split` on a mobile device now throws `InvalidArgument` immediately in `commonParamsParse`, before any backend selection occurs. Previously these parameters could reach the Adreno OpenCL backend and trigger a native `ggml_abort` (SIGABRT) after a full inference suite. Use single-GPU config (`split-mode: "none"` or omit the field) on mobile.

## Pull Requests

- [#2351](https://github.com/tetherto/qvac/pull/2351) - QVAC-18802: reject multi-GPU config on Android/iOS

## [0.23.1] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.23.0] - 2026-06-02

Minor bump: `UnableToSaveSessionFile` is now a new observable throw on paths that previously succeeded silently, which is a new public error surface.

### Fixed

#### KV-cache file writes are now atomic; save failure throws `UnableToSaveSessionFile`

`CacheManager::writeCacheFile` previously discarded `llama_state_save_file`'s return value, silently leaving a partial or missing `.bin` at the canonical cache path on failure. The SDK worked around this with `fsPromises.access` probes, but those cannot detect partial-but-nonzero files.

The write is now atomic: state is saved to `path + ".tmp"` first, then renamed to the canonical path on success. `llama_state_save_file` returning `false`, or a subsequent rename failure, both throw `qvac_errors::StatusError` with the new `UnableToSaveSessionFile` error code (25). The `.tmp` file is removed in both error cases so no partial write can ever reach the canonical path.

`UnableToSaveSessionFile` can now surface from any of the four `saveCache()` call sites:

- **Explicit save** (`LlamaModel.cpp`) — when the caller sets `saveCacheToDisk: true`.
- **Cache switch** (`CacheManager::handleCache`) — when a new `cacheKey` is passed while a different cache is active; the old cache is flushed before loading the new one.
- **Cache clear** (`CacheManager::handleCache`) — when `cacheKey` is empty while a cache is active; the active cache is flushed before the state is cleared.
- **Pre-finetune flush** (`LlamaFinetuner.cpp`) — the active cache is flushed to disk before fine-tuning begins.

In the cache-switch and cache-clear paths, a failed save now calls `resetStateCallback_(true)` and then `invalidate()` before re-throwing. `resetStateCallback_` clears the in-memory KV state immediately so that any retry with a new `cacheKey` starts from a clean context rather than stale KV from the previous session. `invalidate()` clears `sessionPath_` and disables caching so the next prompt does not attempt to flush the failed path again. The explicit-save and pre-finetune paths do not call `invalidate()`:

- **Pre-finetune**: the model is about to be rebuilt by the finetune reload path; `CacheManager` state does not carry over.
- **Explicit save**: inference already completed and the in-memory KV state is valid — only the disk write failed. Leaving `sessionPath_` intact lets the caller retry or continue from the existing in-memory state. Callers that cannot recover should call the manager's `invalidate()` themselves before discarding the model.

#### Cache-file overwrite on Windows is now atomic on NTFS

`std::filesystem::rename` on Windows fails when the destination file already exists, so second-and-later saves to a given `cacheKey` would throw `UnableToSaveSessionFile` even though the write to `.tmp` succeeded. The promotion step now uses `MoveFileExW(tmp, canonical, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` on Windows, which atomically replaces the destination on NTFS — the old canonical file is preserved intact if promotion fails, eliminating the data-loss window that a delete-then-rename fallback would create.

## Pull Requests

- [#2354](https://github.com/tetherto/qvac/pull/2354) - fix: throw UnableToSaveSessionFile when llama_state_save_file fails

## [0.22.1] - 2026-05-26

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.2`.

## [0.22.0] - 2026-05-23

### Added

- TurboQuant / PolarQuant KV-cache integration coverage, including mobile test grouping, a benchmark-style quantized KV-cache sanity test, and a focused supported-combination sweep for Vulkan/CPU-capable platforms.
- Cross-platform C++ unit-test model download and runner scripts, with SHA256 verification and CI-mode fixture selection.

### Fixed

- `cancel()` now keeps the native addon alive for the async cancel/pause wait path, avoiding a use-after-free if JS teardown destroys the instance while cancellation is in flight.
- JSON schema and user grammars are now tagged with the expected upstream grammar type wrappers.
- TurboQuant / PolarQuant KV-cache types now fail early with a clear `InvalidArgument` on OpenCL and Metal backends, where the required kernels are not available.

### Changed

- Updated the `qvac-fabric` vcpkg dependency to registry version `8828.0.1`.
- Expanded Qwen3.5 and Gemma 4 integration coverage around GPU/mobile paths.

## [0.21.0] - 2026-05-13

This release is a pure internal C++ refactor of the addon: the LoRA finetuning pipeline now lives in its own `LlamaFinetuner` class instead of inside `LlamaModel`. There are no JS API changes and no behaviour changes — finetune training, pause/resume, and adapter save go through exactly the same code paths.

## Internals (no behaviour change)

### `LlamaFinetuner` split out of `LlamaModel`

`LlamaModel` previously owned both the inference path and the entire LoRA finetune pipeline (training loop, dataset prep, optimizer/scheduler, pause/resume checkpoint state). All of that finetune-only state and ~20 private helpers have been moved into a dedicated `LlamaFinetuner` class. `LlamaModel` exposes it via a `finetuner()` accessor and delegates the in-`process()` finetune dispatch to `finetuner_.finetune(...)`. Lifetime is guaranteed by composition (the finetuner is declared last and destroyed first), so callers don't need to think about ownership.

`FinetuneTerminalResult` and the `ProgressCallback` alias move with the implementation; `FinetuneConfigOverrides` stays on `LlamaModel` because `reload()` / `tuneConfigMap()` on the inference path still consume it. Method bodies, locking, and the `STANDALONE_TEST_BUILD` guards are all preserved verbatim — this is a pure move, intended to make lifetime and locking on the finetune path easier to reason about and to unblock follow-up cleanups (collapsible clear/pause helpers, dropping the `friend class LlamaFinetuner` once the remaining cross-class accesses get small accessors).

### Deprecated `llama_adapter_lora_free` deleter dropped on resume

The resume path previously attached a custom deleter that called `llama_adapter_lora_free`, which is deprecated upstream ("adapters are now freed together with the associated model"). That deleter was the source of the three `-Wdeprecated-declarations` warnings called out in 0.20.0. Adapters in current llama.cpp are tied to the model's lifetime, and the surrounding `reload(FinetuneConfigOverrides{})` calls on both the happy and error paths already destroy and rebuild the model, so the explicit free is unnecessary and the warnings are gone.

### Misc

- `AddonJs.hpp` now goes through `llamaModel->finetuner().{isFinetuneRunning,requestPause,waitUntilFinetuningPauseComplete}()` and uses `LlamaFinetuner::ProgressCallback`.
- `CMakeLists.txt` compiles `LlamaFinetuner.cpp` into both the addon and the `cli_tool` targets.

## Pull Requests

- [#1996](https://github.com/tetherto/qvac/pull/1996) - QVAC-18793: split LlamaFinetuner out of LlamaModel

## [0.20.1] - 2026-05-11

### Fixed

#### MedPsy GGUF models now apply their embedded chat template

MedPsy models report `general.architecture = qwen3` in GGUF metadata, so the llm addon was substituting the hardcoded Qwen3 chat templates in `ChatTemplateUtils` whenever the model was loaded. That replaced the model's own embedded Jinja chat template — which contains a `{%- set persona -%}` block injecting the `"You are MedPsy, ..."` system prompt the model is fine-tuned to expect — and as a result the model lost its identity at runtime and answered as a generic assistant.

The addon now identifies MedPsy models via the GGUF `general.basename` metadata (case-insensitive match against `MedPsy`) and:

- `ChatTemplateUtils::getChatTemplateForModel` returns an empty string for MedPsy, so `common_chat_templates_init` falls through to the model's embedded chat template instead of substituting the hardcoded Qwen3 ones. The Qwen3 reasoning state and EOS handling in `TextLlmContext` continue to apply because the architecture is still `qwen3`.
- `LlamaModel::commonParamsParse` auto-enables `params.use_jinja` when it detects the MedPsy basename, so the embedded Jinja template is applied even when the caller did not pass `tools: 'true'`. The auto-enable is gated on `!use_jinja`, so passing `tools: 'true'` continues to work and the auto-enable log is correctly skipped.

After the fix, MedPsy self-identifies correctly at runtime (e.g. `"I'm MedPsy, a medical and healthcare AI assistant developed by QVAC."`).

The new `qvac_lib_inference_addon_llama::utils::isMedPsyBasename` and `isMedPsyModel` helpers are unit-tested for null, empty, exact match, mixed case, and near-miss strings such as `MedPsy-7B` and `NotMedPsy`.


## [0.20.0] - 2026-05-10

### Changed

- **`qvac-fabric` >= 8189.0.2**: Mali/Adreno F16 coopmat1 NaN fix, Qwen3.5 OpenCL kernels, Gemma 4 vision/audio support, Vulkan VMA migration, plus accumulated upstream fixes since `7248.x`.
- **OpenCL backends default `flash-attn=off`** (not reliably supported on OpenCL); user `flash-attn`/`flash_attn` overrides are honored.
- **Qwen3 detection is architecture-only** now (`general.architecture == "qwen3"`); the previous `general.name` substring fallback is removed.

### Added

- **`reasoning-budget`** (`-1` unrestricted, default; `0` disabled) config knob, wired through to fabric's `enable_thinking` template input. Underscore variant `reasoning_budget` accepted.
- **Synthetic `<think>\n` opener** at stream start when the chat template force-opens the reasoning channel (Qwen3, Qwen3.5, DeepSeek-R1) so consumers see balanced reasoning markup.
- **Integration tests**: Qwen3.5 (basic, multi-turn, tool calling, image describe, reasoning-budget=0); Gemma 4 E2B via bartowski Q4_K_M (basic, multi-turn, image describe on GPU on mobile, tool calling with native-dialect parser, reasoning-budget=0); PaddleOCR-VL.
- **C++ unit tests**: OpenCL flash-attn auto-disable, Qwen3 tools-at-end double-tokenize, expanded `tuneConfigMap` coverage.

### Removed

- AfriqueGemma + Dolphin-MoE integration tests; MedGemma variants from tool-calling and finetune-pause-resume.
- Dead `selectToolsCompactMarker(std::string)` overload (its only callers were unit tests).

### Fixed

- `utils.js downloadFile` redirect race that could `fs.unlink` a freshly-redirected file via late writestream errors.
- Sliding-context test rebased on the post-`GGML_PAD` effective `n_ctx=512`.
- Logger no longer asks V8 to `JSON.stringify` multi-MB media `Uint8Array` content (was triggering Zone OOMs on long media prompts).

### Deprecated

- `llama_adapter_lora_free` is now deprecated upstream; the LoRA-resume path emits three `-Wdeprecated-declarations` warnings, behaviour unchanged. Ownership refactor is a follow-up.

### Internals (no behaviour change)

- ABI port: `common_init_result` → `common_init_result_ptr`; LoRA adapter API: `llama_clear_adapter_lora` + `llama_set_adapter_lora` → `llama_set_adapters_lora`; parser example: `LLAMA_EXAMPLE_MAIN` → `LLAMA_EXAMPLE_COMMON`.

## [0.19.2] - 2026-05-05

### Added

#### `ppTPS` runtime stat
- `runtimeStats()` now includes `ppTPS` (prompt processing tokens per second), reporting the throughput of the prompt evaluation phase.
- Calculated as `(1000 / t_p_eval_ms) * n_p_eval` using llama.cpp's `llama_perf_context()` data, matching the "prompt eval time" line in llama-cli output.
- Returns `0.0` only when no prompt was actually evaluated (e.g. full cache hit). Prefill-only runs report `ppTPS` normally — the perf context is explicitly flushed before returning so the counter is populated.
- Exposed on `RuntimeStats` in `index.d.ts` alongside the existing `TPS` (generation throughput) field.

## [0.19.1] - 2026-04-30

### Fixed

#### GPT-OSS Harmony tool calling: `<|call|>` frame delimiter now surfaces to the SDK

The `<|call|>` token (Harmony frame terminator) is in the model's EOG set. When sampled, it rendered as 0 bytes and silently stopped generation — tool call output was truncated with no visible frame boundary, resulting in the SDK parsing 0 tool calls.

The generation loop now detects Harmony models and intercepts `<|call|>` before the generic EOG break: it renders the token as visible text (`special=true`) so the SDK can identify frame boundaries, then stops generation cleanly. GPT-OSS uses a turn-based tool protocol — one tool call per generation pass — and the SDK is expected to execute the tool, append results, and re-prompt for subsequent calls.

## [0.19.0] - 2026-04-29

This release adds per-request structured-output support to the LLM addon: callers can now constrain a single completion to either a JSON Schema or a raw GBNF grammar without reloading the model.

### Added

#### Per-request `json_schema` and `grammar` in `generationParams`

`RunOptions.generationParams` accepts two new optional fields:

- **`json_schema`** — JSON Schema applied to a single `run()` call. Accepts either a JSON Schema object literal or a pre-stringified JSON Schema. Internally converted to GBNF via llama.cpp's `json_schema_to_grammar()`, the same converter used by the load-time `--json-schema` config key.
- **`grammar`** — raw GBNF string applied to a single `run()` call. Useful for non-JSON outputs (regex-like DSLs, CSV, custom syntaxes). Mirrors the load-time `--grammar` config key.

The two are mutually exclusive — passing both throws a `TypeError` at the JS boundary.

When either is set, the sampler is re-initialized for that request and the prior (typically load-time) grammar is restored automatically afterwards. This unblocks structured output for SDK consumers without forcing a model reload per request.

```js
// JSON Schema (recommended for structured output)
await model.run(prompt, {
  generationParams: {
    json_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, age: { type: 'integer' } },
      required: ['name', 'age']
    }
  }
})

// GBNF (non-JSON outputs)
await model.run(prompt, {
  generationParams: {
    grammar: 'root ::= ("yes" | "no")'
  }
})
```

A new `nlohmann-json` vcpkg dependency is pulled in (header-only) so the addon can call `json_schema_to_grammar()` directly without shipping a JSON-Schema-to-GBNF converter on the JS side.

## Pull Requests

- [#1787](https://github.com/tetherto/qvac/pull/1787) - feat[api]: per-request grammar / json_schema in llm-llamacpp generationParams

## [0.18.1] - 2026-04-29

### Fixed

#### `saveCacheToDisk` is now honoured on prefill-only runs

When `processPromptImpl` ran with `prompt.prefill === true`, it returned early and skipped the post-inference branch that persists the KV cache. As a result, a prefill warm-up call with `saveCacheToDisk: true` and a valid `cacheKey` would build the cache in memory but never write it to disk, defeating the purpose of priming the cache for a follow-up turn.

The save logic has been extracted into a new static helper `maybeSaveCacheToDisk(...)` that preserves the original guard (`saveCacheToDisk && cacheManager has value && hasActiveCache()`). Both the `prompt.prefill` early-return branch and the post-generation path now go through this helper, so prefill and full inference persist the cache identically.

A subsequent normal turn that reuses the same `cacheKey` will now correctly load the prefilled tokens from disk and only tokenize/process the incremental delta.

#### `main_gpu` underscore variant is now accepted

The `main_gpu` configuration key was silently ignored - only `main-gpu` (hyphen) was recognised by `tryMainGpuFromMap`, even though every other config parameter accepts both hyphen and underscore forms. This inconsistency could cause GPU selection to quietly not apply, leaving inference on an unintended device.

`main_gpu` is now treated as an alias for `main-gpu` in `BackendSelection`, matching the behaviour of `split-mode`/`split_mode` and `tensor-split`/`tensor_split`. Providing both forms simultaneously still throws an error, as with the other dual-form parameters.

### Documentation

#### New multi-GPU inference guide

A new document at `docs/multi-gpu.md` explains how to distribute a model across multiple GPUs using the four interacting parameters: `device`, `split-mode`, `tensor-split`, and `main-gpu`. It covers:

- The three `split-mode` values (`'none'`, `'layer'`, `'row'`) and what pipeline vs tensor parallelism means in practice.
- Backend-specific behaviour for tensor parallelism - only CUDA and SYCL implement true split-buffer tensor parallelism; Vulkan and Metal fall back to layer parallelism even when `'row'` is requested.
- How `tensor-split` proportions are normalised and applied per GPU.
- How `main-gpu` behaves differently between integrated and dedicated GPUs and across split modes.
- Worked examples for common hardware configurations.

## [0.18.0] - 2026-04-22

### Added

#### Multi-GPU pipeline parallelism via `split-mode` config

- New `split-mode` (`'none'` | `'layer'` | `'row'`) and `tensor-split` config options enable distributing a model across multiple GPUs via pipeline or tensor parallelism.

## [0.17.0] - 2026-04-21

### Changed

#### `tools_at_end` renamed to `tools_compact`

**Breaking**: The `tools_at_end` configuration option has been renamed to `tools_compact`. The old key is no longer recognized.

#### Anchored tool placement for multi-round tool chains

Tools are now anchored after the **last user message** (via a two-pass Jinja2 template that tracks `last_user_idx`) instead of being appended at the very end of the prompt. The tool boundary is set once on the first round and preserved across chain rounds, so tools stay in the KV cache while the model is still calling tools. Trimming now only happens when the chain completes (output contains no `<tool_call>` tag), instead of after every turn.

This eliminates redundant tokenize → eval → trim cycles during multi-round tool chains and matches the model's expected prompt layout more closely.

#### `<think>` blocks stripped from assistant history

The Qwen3 tools-dynamic template no longer re-injects `<think>…</think>` reasoning blocks into assistant history. Prior assistant messages are replayed with the thinking content stripped, which reduces token waste and avoids the model treating stale reasoning as context.

#### `tools_compact` prompt-shape validation tightened

`tools_compact` now validates prompt layout before inference and fails fast with `InvalidArgument` for malformed inputs (for example: required tools omitted, non-contiguous tool block, tools not attached to the last user/tool anchor, or tools not placed at the end).

### Fixed

#### Context sliding with `tools_compact` could corrupt tool boundary tracking

When context sliding (token discard) occurred during generation or prefill with `tools_compact` enabled, the `nPastBeforeTools` boundary could become stale. This caused post-generation trim to remove the wrong tail region and could leave tool tokens in the KV cache across turns.

Sliding is now centralized through `ContextSlider` + `ToolsCompactController`:
- `clampDiscard()` caps discard so sliding never crosses into protected tool tokens
- `onSlide()` keeps `nPastBeforeTools` aligned after each slide
- Fallback full-wipe paths reset controller state to avoid stale boundaries
- Applied consistently in both `TextLlmContext` and `MtmdLlmContext`

#### Output duplication in streaming mode with `tools_compact`

In streaming mode the captured output buffer was being returned as the final result, causing the SDK to see every token twice (once streamed, once in the result). The captured buffer is now used only for internal `<tool_call>` detection.

#### Generation prompt added on system-only prefill

When `nPast=0` and the only message was a system prompt, `add_generation_prompt` was hardcoded to `true`, injecting a stale `<|im_start|>assistant` token into the cache. Now checks the actual last message role.

#### `"tool"` role not treated as turn-ending for generation prompt

Messages with role `"tool"` (tool call results) were not triggering `add_generation_prompt`, causing empty responses on tool chain continuation. Now treated the same as `"user"` for generation prompt purposes.

#### Empty chat message array now fails with `EmptyPrompt`

`tokenizeChat()` now throws `StatusError(EmptyPrompt)` when called with no chat messages, making empty prompt handling explicit and consistent for both text and multimodal contexts.

### Added

- `runtimeDebugStats()` internal method on `LlamaModel` exposing `nPastBeforeTools`, `firstMsgTokens`, and `toolsTrimmed`
- Comprehensive C++ unit tests for Qwen3 tools-dynamic template and cache management with tools_compact
- Regression tests for context sliding with anchored tools: clamped discard, anchor updates after slide, unclamped sliding with long conversations, and sliding during generation

## [0.16.0] - 2026-04-14

This release migrates the LLM addon off `BaseInference` inheritance and the `WeightsProvider` download layer onto the composable `createJobHandler` + `exclusiveRunQueue` utilities from `@qvac/infer-base@^0.4.0`. The constructor signature is replaced with a single object whose `files.model` field is an ordered array of absolute paths and `files.projectionModel` is an optional absolute path for multimodal models. This is a breaking change — every caller must update.

## Breaking Changes

### Constructor signature: single object with `files`, no `Loader`

`LlmLlamacpp` now takes a single `{ files, config, logger?, opts? }` object. The old `Loader` + `diskPath` + `modelName` + two-arg `(args, config)` shape is gone — callers pre-resolve absolute paths and supply them as `files.model`.

```js
// BEFORE (≤ 0.15.x)
const FilesystemDL = require('@qvac/dl-filesystem')
const loader = new FilesystemDL({ dirPath: '/models' })
const model = new LlmLlamacpp({
  loader,
  modelName: 'Qwen3-1.7B-Q4_0.gguf',
  diskPath: '/models',
  logger: console,
  opts: { stats: true }
}, { ctx_size: '4096', gpu_layers: '99' })

// AFTER (0.16.0)
const model = new LlmLlamacpp({
  files: {
    model: ['/models/Qwen3-1.7B-Q4_0.gguf']
  },
  config: { ctx_size: '4096', gpu_layers: '99' },
  logger: console,
  opts: { stats: true }
})
```

For sharded models the caller passes the full ordered list — the `<basename>.tensors.txt` companion first, followed by every `<basename>-NNNNN-of-MMMMM.gguf` shard in ascending order. For multimodal models, `files.projectionModel` carries the absolute path to the mmproj file:

```js
const model = new LlmLlamacpp({
  files: {
    model: [
      '/models/medgemma-4b-it-Q4_1.tensors.txt',
      '/models/medgemma-4b-it-Q4_1-00001-of-00005.gguf',
      '/models/medgemma-4b-it-Q4_1-00002-of-00005.gguf',
      '/models/medgemma-4b-it-Q4_1-00003-of-00005.gguf',
      '/models/medgemma-4b-it-Q4_1-00004-of-00005.gguf',
      '/models/medgemma-4b-it-Q4_1-00005-of-00005.gguf'
    ],
    projectionModel: '/models/mmproj-model-f16.gguf'
  },
  config: { gpu_layers: '99' }
})
```

### `BaseInference` inheritance and `WeightsProvider` removed

`LlmLlamacpp` no longer extends `BaseInference` and no longer touches the `WeightsProvider` download layer. The class composes `createJobHandler` and `exclusiveRunQueue` from `@qvac/infer-base@^0.4.0` directly. Public lifecycle methods (`load` / `run` / `finetune` / `pause` / `cancel` / `unload` / `getState`) are unchanged in shape, but `downloadWeights` and the loader-based progress callbacks are gone — the caller is responsible for placing files on disk before constructing the model.

In-memory streaming from network sources (URLs, Hyperdrive) is no longer supported in the current API. The SDK does not currently use it (models are stored to disk first); this can be re-added when/if the SDK plans to support that feature. Before, it was possible through the `Loader` abstraction.

### Dependency changes

- `@qvac/infer-base` bumped from `^0.3.0` to `^0.4.0`.
- `bare-fs` is now a runtime dependency (used to stream shards from disk).
- `@qvac/dl-base` and `@qvac/dl-filesystem` are no longer used by this package and have been removed from `devDependencies`.

### `getState()` returns a narrower shape

`getState()` previously returned `{ configLoaded, weightsLoaded, destroyed }` (the three-field shape inherited from `BaseInference`). It now returns `{ configLoaded }` only. The `weightsLoaded` and `destroyed` fields are gone — `weightsLoaded` collapsed into `configLoaded` because the refactored `load()` does both in one step, and `destroyed` is no longer tracked since `unload()` resets `configLoaded` and nulls the addon handle instead. Callers reading `state.weightsLoaded` or `state.destroyed` must switch to `state.configLoaded`.

### Public methods removed from `LlmLlamacpp`

`LlmLlamacpp` previously exposed these methods via `BaseInference` inheritance, all of which are now gone:

- `downloadWeights(onDownloadProgress, opts)` — the download layer is removed; the caller places files on disk and passes absolute paths in `files.model` / `files.projectionModel`.
- `unpause()` / `stop()` — BaseInference job-lifecycle helpers. The refactor still exposes `pause()` and `cancel()`; `unpause` is superseded by issuing a new `run()` after `cancel()`.
- `status()` — replaced by `getState()` for the static readiness flag; per-job state is observed via the `QvacResponse` returned by `run()`.
- `destroy()` — folded into `unload()`, which now both releases native resources and nulls `this.addon`.
- `getApiDefinition()` — no longer exposed; consumers should import types from `index.d.ts`.

### `load()` takes no arguments

`load()` previously forwarded `...args` through `BaseInference.load` into LLM's `_load(closeLoader, onDownloadProgress)`. Both arguments are gone — `closeLoader` is meaningless without a `Loader`, and `onDownloadProgress` is superseded by the caller owning download-and-placement before construction. Call `await model.load()` with no arguments.

### Type exports removed from `index.d.ts`

The following exports are no longer part of the package's public type surface because the loader/download layer they described is gone: `ReportProgressCallback`, `Loader`, `DownloadWeightsOptions`, `DownloadResult`. TypeScript consumers importing any of these must update to the new `LlmLlamacppArgs` / `files` shape.

## Features

### Constructor input validation

The constructor now throws `TypeError('files.model must be a non-empty array of absolute paths')` when `files` or `files.model` is missing or empty. This produces a clear error for callers porting old code instead of a confusing `Cannot read properties of undefined`.

### `run()`-before-`load()` guard

Calling `run()` before `load()` now throws `Error('Addon not initialized. Call load() first.')` instead of dereferencing `null` and crashing. `finetune()` already had this guard since the previous release.

### `load()` is now idempotent when already loaded

A second `load()` call on an already-loaded instance is now a silent no-op instead of unloading and reloading. This aligns with the ReadyResource pattern used elsewhere in QVAC and prevents accidental double-loads from triggering expensive work. Callers that intentionally want to swap weights must call `unload()` first (which clears `configLoaded`) and then `load()` again.

### Crash-safe shard streaming

If `_streamShards()` or `addon.activate()` throws mid-load (for example a corrupted shard file or a native init failure), the partially-initialized addon is now best-effort-unloaded and `this.addon` is reset to `null`. A subsequent `load()` call starts cleanly instead of leaking a zombie native instance.

### Restored JSDoc on `FinetuneOptions`

Every `FinetuneOptions` field carries a `/** … */` doc comment again, including the default values (`numberOfEpochs = 1`, `learningRate = 1e-4`, `batchSize = 128`, …) so IDE tooltips show them without needing to read `docs/finetuning.md`.

## Bug Fixes

### `unload()` clears the addon reference

`unload()` now sets `this.addon = null` after `await this.addon.unload()`, so post-unload `cancel()` / `pause()` / `run()` calls hit the explicit guards rather than dereferencing a disposed native handle. `pause()`, `cancel()`, and the job-handler cancel closure all use optional chaining for the same reason.

### Removed dead `_isSuppressedNoResponseLog` filter

The `_createFilteredLogger` infrastructure that wrapped the user-supplied logger to swallow `'No response found for job'` warnings was tied to the old `BaseInference` `_jobToResponse` Map. The new architecture cannot emit that message at all, so the filter, the wrapped logger, and the `_originalLogger` indirection are all removed. The user-supplied logger is now used directly.

### `load()` is serialized through the exclusive run queue

`load()` is now routed through the same `exclusiveRunQueue` used by `run()`, `finetune()`, and `unload()`. Previously two overlapping `load()` calls on the same instance could both pass the `configLoaded` guard before it flipped to `true`, both stream shards into and activate the native addon, and clobber `this.addon` — leaking one native handle. Concurrent `load()` on a single instance is now safe.

### Constructor rejects non-absolute path entries

Each entry in `files.model` is now validated with `path.isAbsolute()` (matching the existing error-message contract), and the same check now applies to the optional `files.projectionModel` — previously it had no validation at all. Relative paths are rejected at construction time instead of bubbling up from `bare-fs` or the native load.

## Pull Requests

- [#1494](https://github.com/tetherto/qvac/pull/1494) - chore[bc]: LLM addon interface refactor — remove BaseInference and WeightsProvider

## [0.15.0] - 2026-04-09

### Breaking Changes

#### KV cache API simplified — `{ role: "session" }` replaced with `runOptions`

Cache control moved from `{ role: "session" }` chat messages to explicit `runOptions` fields: `cacheKey` and `saveCacheToDisk`. The `getTokens`, `save`, and `reset` session commands are removed — use `response.stats.CacheTokens`, `saveCacheToDisk: true`, and a different `cacheKey` (or omit it) instead.

### Added

- `cacheKey`, `saveCacheToDisk` options on `runOptions` and `RunOptions` TypeScript interface.
- `docs/cache-api.md` — KV cache API usage guide.

### Removed

- `{ role: "session" }` message protocol, `getTokens` command, `save` command.

## [0.14.4] - 2026-04-03

### Changed

- Updated qvac-fabric dependency from 7248.2.1 to 7248.2.3, which fixes OpenCL kernel cache support on Android.

### Added

- `openclCacheDir` option in `LlamaConfig` (`index.d.ts`): writable directory for OpenCL kernel binary cache, required on Android for fast GPU startup.
- `cache-type-k` and `cache-type-v` options in `LlamaConfig` (`index.d.ts`): configure KV cache quantization types.

## [0.14.3] - 2026-04-07

### Added

#### `backendDevice` runtime stat
- `runtimeStats()` now includes `backendDevice` (`"cpu"` or `"gpu"`) reporting the actual resolved device used for inference.
- Reflects the device after backend selection and fallback logic, not the user-configured preference.
- Captured as numeric `int64_t` (0/1) at the C++ level, mapped to a string in the JS layer.

## [0.14.2] - 2026-04-07

This patch release updates the qvac-fabric native dependency.

### Changed

#### qvac-fabric dependency bump

Updated qvac-fabric from 7248.2.1#1 to 7248.2.2, aligning all llamacpp-based addons on the same fabric version.

### Pull Requests

- [#1358](https://github.com/tetherto/qvac/pull/1358) - Qvac 16779 qvac fabric lockstep

## [0.14.1] - 2026-04-02

### Changed

- Updated inference-addon-cpp dependancy from 1.1.2 to 1.1.5
- Reason for the version update:
    - addon-cpp v1.1.2's cancelJob() unconditionally set the model's stop flag whenever a job existed, even if that job was only queued and never started processing. Since the queued job never entered process(), the flag was never consumed or reset.
    - In the llm addon, this meant that cancelling a request and then submitting a new one would cause the new request to abort instantly on entry — returning no results — because it inherited the stale stop flag from the previous cancel.

## [0.14.0] - 2026-03-19

### Added

#### `tools_at_end` configuration for dynamic tool management in multi-turn conversations

New `tools_at_end` configuration option (`"true"` or `"false"`, default: `"false"`) places tool definitions at the end of the prompt (after conversation history) instead of in the system prompt. This enables KV cache optimization for multi-turn conversations with dynamic tool sets, where tools change between turns. Currently supports Qwen3 models only.

- **KV cache trimming**: After each turn, tools are automatically removed from the KV cache, preventing stale tool definitions from accumulating
- **Conversation history reuse**: History tokens are preserved in cache, saving recomputation on long conversations
- **Dynamic tool replacement**: Different tool sets can be used per turn without cache bloat from unused tools

## [0.13.0] - 2026-03-18

### Added

#### LoRA finetuning support

`model.finetune(options)` trains a LoRA adapter on top of a loaded GGUF base model. The adapter is saved as a `.gguf` file and can be loaded at inference time via the `lora` config option. Supports SFT (chat) and causal (next-token) training modes, configurable LoRA parameters (rank, alpha, target modules), validation (none / split / separate dataset), learning rate schedulers with warmup, pause/resume from checkpoints, and inference while paused. The returned `FinetuneHandle` emits `'stats'` progress events during training.

#### New public methods

- `model.finetune(options)` — starts LoRA finetuning, returns a `FinetuneHandle` with `on('stats', cb)` and `await()`.
- `model.pause()` — pauses finetuning and saves a checkpoint so training can resume later. Also cancels an in-flight inference job.
- Added typed `FinetuneOptions`, `FinetuneValidation`, `FinetuneProgressStats`, `FinetuneStats`, `FinetuneResult`, and `FinetuneHandle` interfaces to `index.d.ts`
- Added finetuning guide at `docs/finetuning.md`

### Changed

- `model.cancel()` now also clears pause checkpoints (`pause_checkpoint_step_*`) from the checkpoint directory, so the next `finetune()` call starts fresh instead of resuming.

## [0.12.3] - 2026-03-17

### Added

#### `contextSlides` runtime stat

`runtimeStats()` now includes a `contextSlides` counter that reports how many times the KV cache context window was slid during inference. This replaces the previous approach of parsing log messages to detect sliding context events, providing a reliable, structured stat for downstream consumers.

#### `RuntimeStats` TypeScript interface

Added a `RuntimeStats` type to `index.d.ts` covering all stats keys returned by the C++ addon: `TTFT`, `TPS`, `CacheTokens`, `generatedTokens`, `promptTokens`, and `contextSlides`.

## [0.12.2] - 2026-03-13

This release fixes antiprompt (reverse-prompt) detection for short stop sequences like `\n`, which is critical for translation workloads that rely on newline-based early stopping.

## Bug Fixes

### Antiprompt detection for short stop sequences

Fixed a bug where `checkAntiprompt()` in both `TextLlmContext` and `MtmdLlmContext` only searched the last few characters of the decoded output buffer for the antiprompt string. For short antiprompts like `"\n"` (length 1), the search window was limited to 3 characters at the tail. However, a single llama.cpp token can decode to many characters, placing `"\n"` far from the string's tail end — causing the antiprompt to be missed entirely.

The model would then run to `n_predict` (typically 256 tokens) instead of stopping after the first translated line, wasting compute and producing multi-line output that required post-processing to recover.

The fix widens the search to the entire `kNPrev`-token decoded window (32 tokens by default), reliably catching the antiprompt regardless of where it appears in the decoded string. This only affects models that use the `reverse-prompt` configuration — in practice, the AfriqueGemma translation workflow where `"\n"` signals end of translation.

## [0.12.1] - 2026-03-12

### Added

#### Per-request generation parameter overrides

`model.run(prompt, { generationParams: { temp: 0.7, predict: 256 } })` applies sampling parameter overrides for a single inference call without reloading the model. Load-time defaults are automatically restored after each request.

- Supported parameters: `temp`, `top_p`, `top_k`, `predict`, `seed`, `frequency_penalty`, `presence_penalty`, `repeat_penalty`.
- `generationParams` is passed as a direct property on the addon input (same transport as `prefill`), parsed via N-API in `AddonJs.hpp`.
- C++ `applyGenerationParams()` returns a restore callable that captures saved state; exception-safe via try/catch in `processPrompt()`.
- Supported for both text and multimodal (`MtmdLlmContext`) models.
- Integration tests cover seed reproducibility, predict token limits, and defaults restoration.


## [0.12.0] - 2026-03-09

### Added

#### Hot-reload support (`LlamaModel::reload()`)

`LlamaModel` now stores its construction arguments (`modelPath`, `projectionPath`, `configFilemap`) and exposes a `reload()` method that rebuilds the model in-place from the stored args with `IMMEDIATE` loading (synchronous, blocking). This avoids tearing down and reconstructing the entire `LlamaModel` instance when the same model needs to be reloaded — for example, to reclaim GPU memory or recover from a corrupted context state.

All mutable model state (context, cache manager, backends handle, async weights loader, etc.) is grouped into an internal `ReloadableState` struct. On reload, the old state is replaced atomically with a freshly initialized one.

#### Thread-safe reload with `shared_mutex`

`LlamaModel` is now protected by a `std::shared_mutex` (`stateMtx_`):

- **Shared lock** for all read/use operations: `processPrompt`, `process`, `cancel`, `reset`, `runtimeStats`, `isLoaded`, `waitForLoadInitialization`, and `setWeightsForFile`.
- **Exclusive lock** only in `reload()` via `setInitLoader()`.

This means `reload()` blocks until all in-flight operations complete, while concurrent reads (e.g. multiple inference queries) can proceed in parallel. `cancel()` uses `std::try_to_lock` to gracefully skip cancellation if a reload is already in progress, since there would be nothing to cancel after the reload completes.

#### Streaming-loaded model reload guard

`reload()` now throws `ReloadNotSupportedForStreamedModel` (`StatusError`, error code 24) when called on a model that was loaded via streamed shards (`setWeightsForFile`). The streamed weight buffers are consumed (moved out) by llama.cpp during the initial load and cannot be replayed on reload.

### Changed

- Refactored `LlamaModel` internals: extracted `processPromptImpl` and `cancelImpl` (lock-free implementations) to separate locking concerns from business logic.
- `initializeBackend()` is now private — it is only called internally during `init()`.


## [0.11.1] - 2026-03-09

### Added

#### Prefill mode for context preloading

`model.run(prompt, { prefill: true })` evaluates the prompt into the KV cache without generating tokens. This enables context preloading so that subsequent runs start with a warm cache.

- Prefill runs report `TTFT=0`, `TPS=0`, `generatedTokens=0`, `promptTokens=0`, while `CacheTokens` reflects actual KV cache occupancy.
- JS `normalizeRunOptions` validates `prefill` as a boolean; a `TypeError` is thrown otherwise.
- C++ `evalMessage`/`evalMessageWithTools` suppress logits on the last token when prefill is set; `processPrompt` returns immediately after evaluation.

## [0.11.0] - 2026-03-05

Preparation before fully supporting BitNet. Not officially supported yet, but this version already integrates logic necessary to support BitNet models.

### Added

#### Preparation: BitNet-aware backend selection for Adreno GPUs

Backend selection now detects BitNet models (TQ1_0 / TQ2_0 quantization via `hasOneBitQuantization()` and `general.architecture == "bitnet"`) and adjusts GPU routing on Adreno devices:

- **Adreno 800+** (e.g. Adreno 830): Vulkan is preferred over OpenCL, since BitNet TQ kernels are not supported on OpenCL.
- **Adreno < 800** (e.g. Adreno 740): Falls back to CPU, as TQ kernels run faster on CPU than on older Adreno GPU backends.
- **Non-Adreno GPUs**: No change — normal GPU selection applies.

This logic only activates when no explicit `main-gpu` is configured.

Adreno version detection works regardless of which backend exposes the GPU. The numeric generation (e.g. 830, 740) is parsed from the device description via `parseAdrenoVersion()` and tracked as `maxAdrenoVersion` during device enumeration for any Adreno device — whether it appears behind OpenCL, Vulkan, or another backend. This ensures the BitNet safety checks (CPU fallback on Adreno <800, Vulkan preference on Adreno 800+) are not bypassed when only Vulkan registers a device, as observed on Adreno 750.

#### Preparation: BitNet-aware config tuning (`tuneConfigMap`)

For BitNet models, `tuneConfigMap` injects default overrides into the config map before argument parsing:

- `flash-attn=off` — disables flash attention (unless the user explicitly set `flash-attn` or `flash_attn`).
- `ubatch-size=128` — on Adreno 800+ only (unless the user explicitly set `ubatch-size` or `ubatch_size`).

These entries are written to `configFilemap` (not to `common_params` directly), so they flow through the normal llama.cpp arg parser in `commonParamsParse`. The call sits after backend selection (where the Adreno version is known) but before the config map is converted to the arg vector.

#### `ModelMetaData::tryGetString()` method

`ModelMetaData` now exposes `tryGetString(key)` to retrieve string-typed GGUF metadata values. This is used by the BitNet backend selection logic to read `general.architecture`. Both `tryGetString()` and `hasOneBitQuantization()` are now virtual to support test mocking.

#### Unit tests for BitNet backend selection

Added comprehensive unit tests covering BitNet TQ backend selection across Adreno 830/740, non-Adreno GPUs, OpenCL-only scenarios, Vulkan-only scenarios, and mixed GPU/iGPU configurations. `MockModelMetaData` is defined in `test_common.hpp` and shared across test files.

### Changed

- Updated qvac-fabric-llm.cpp dependency from 7248.1.3 to 7248.1.4.
- Refactored `ModelMetaData` internal getters using a template helper, reducing duplication between `tryGetU32` and `tryGetString`.
- Added virtual destructor to `ModelMetaData` for correct polymorphic cleanup.
- Simplified `REQUIRE_MODEL` test macro by removing the `do {} while(false)` wrapper to suppress compiler warnings.


## [0.10.0] - 2026-03-02

### Added

#### Model metadata querying via LlamaModel

`LlamaModel` now exposes `ModelMetaData`, which parses GGUF key-values at init time (before weights are fully loaded) and makes them available for early decisions such as quantization detection and backend selection. Queries are available through `tryGetU32()`, `isU32OneOf()`, and `hasOneBitQuantization()`.

#### ModelMetaData streaming synchronization

For streaming model loads, `ModelMetaData` coordinates with `AsyncWeightsLoader` to borrow the first shard buffer. The synchronization state is encapsulated in a public nested class `ModelMetaData::FirstFileFromGgufStreamState` with `waitForRelease()` and `provide()` methods, protected by a mutex and condition variable. Both the consumer and producer waits are bounded by configurable timeouts.

### Fixed

#### GGUF streambuf reader fails to align data section (Fabric 1.1.3 upgrade)

Fixed a bug in the GGUF buffer reader (`gguf_bytes_buffer_reader::align`) where `pubseekoff` was called without specifying a direction (`std::ios_base::in`). The default `which` parameter is `ios_base::in | ios_base::out`, and per the C++ spec, `std::stringbuf::seekoff` with `way=cur` and both directions set always returns `-1` — regardless of the streambuf's open mode. This caused `"gguf_init_from_reader_impl: failed to align data section"` when loading model metadata from an in-memory stream (e.g. during streaming model loads), while the disk-backed `FILE*` path was unaffected because `fseek` has no direction concept.

The fix passes `std::ios_base::in` explicitly to `pubseekoff` in the llamacpp tether layer. This low-level alignment fix stems from the upgrade to Fabric 1.1.3.

## [0.9.2] - 2026-03-03

### Fixed

- **Deterministic busy detection:** Replaced the timing-based `_lastJobResult` + 30ms timeout with a synchronous `_hasActiveResponse` boolean flag. On fast hardware (iPhone Metal GPU), short jobs could complete in under 30ms, causing the timeout-based race to be won by the resolved promise instead of the busy guard — allowing a second `run()` through. The flag is now checked synchronously inside `_withExclusiveRun` before any `await`, and cleared via a chained `response.await()` promise so ordering is structurally explicit.
- **Concurrency test made deterministic:** The `run | run` concurrency test now uses `Promise.race` to handle the case where the first job finishes before the second `run()` is rejected, preventing flaky failures on fast hardware.

## [0.9.1] - 2026-02-23
- Use patched version of addon-cpp to reduce logging noise.

## [0.9.0] - 2026-02-18

- Use new addon-cpp architecture for simplified Js Addon creation and usage.
- Use AddonCpp on CLI executable (to mimic JsAddon behavior/usage).
- Single job per addon instance; no templates, no state tracking.
- Asynchronous cancel based on futures: `await addon.cancel()` / `await response.cancel()` now wait until the job is actually finished.
- **Multiple images support:** Prompts can now include several `type: 'media'` user messages; each image is loaded in order and matched to placeholders so the model receives all images.
- Integration test for multiple images in one prompt (`llama addon can handle multiple images in one prompt`).

---

### Changed
- Multimodal parser now emits one user message per image (each with a single placeholder) so the tokenizer maps each placeholder to the corresponding bitmap and all images are in context.

### Breaking Changes

**LlamaInterface / Addon (native addon surface):**

- **Constructor:** The 4th argument `transitionCb` (state-change callback) was removed. The addon no longer reports LISTENING / IDLE / STOPPED etc.
- **Removed methods:** `pause()`, `stop()`, `status()`, **`destroyInstance()`** — single-job addon no longer exposes queue/state or pause/stop. Use **`unload()`** for teardown instead of `destroyInstance()`.
- **`append(data)` → `runJob(messages)`:** Input was a single object `{ type, input? }` (and a separate "end of job" append); now a **single array** of message objects for the whole run. No longer returns a job ID (only one job per instance).
- **`cancel(jobId?)` → `cancel()`:** No `jobId` argument (only one job). **Behavior:** `await addon.cancel()` (and thus `await response.cancel()`) now **waits until the job is actually finished** (future-based cancel in C++); previously `await` did not guarantee the job had stopped.

**LlmLlamacpp usage:**

- **Single job per run:** Each `run(prompt)` sends one `runJob(promptMessages)` and uses a fixed job id `'job'`. Queueing multiple `append()` calls and using multiple job IDs is no longer supported.
- **`END_OF_INPUT` / second append:** No longer used; the full prompt (including optional media) is sent in one `runJob()` call.

#### BEFORE

```typescript
// Old: constructor with state callback
const addon = new LlamaInterface(binding, config, outputCb, (state) => logger.info(state))

// Old: queue text then end-of-input; cancel by job ID
const jobId = await addon.append({ type: 'text', input: JSON.stringify(prompt) })
await addon.append({ type: 'end of job' })
// ...
await addon.cancel(jobId)  // jobId optional; await did NOT guarantee job finished

// Old: state and control
await addon.status()
await addon.pause()
await addon.stop()

// Old: teardown
await addon.destroyInstance()
```

#### AFTER

```typescript
// New: no state callback
const addon = new LlamaInterface(binding, config, outputCb)

// New: single run with array of messages; cancel with no args and proper completion
const promptMessages = [
  { type: 'media', content: mediaUint8Array },
  { type: 'text', input: JSON.stringify(textMessages) }
]
await addon.runJob(promptMessages)
// ...
await addon.cancel()  // no jobId; Promise resolves when job is actually finished

// status / pause / stop removed; use unload() for teardown
await addon.unload()
```

### API Changes

**Addon (LlamaInterface):**

- **`runJob(messages)`** — Runs one inference job. `messages` is an array of `{ type: 'media', content: Uint8Array }` and/or `{ type: 'text', input: string }` (e.g. JSON-stringified chat messages). No return value (no job ID).
- **`cancel()`** — Cancels the current job. No arguments. Returns a Promise that resolves when the job has finished (async cancel backed by futures in C++).
- **Constructor** — `(binding, configurationParams, outputCb)` only; `transitionCb` removed.
- **Removed:** `append`, `pause`, `stop`, `status`, `destroyInstance`. Use `unload()` for cleanup.

**Usage from LlmLlamacpp (unchanged for callers):**

- `model.run(prompt)` still returns a `QvacResponse`.
- `response.cancel()` still takes no arguments; the only change is that **`await response.cancel()`** now waits until the underlying job has actually stopped.

```typescript
// New API usage: single job per run, cancel waits for completion
await model.run(prompt)
// … optionally cancel and wait until job is really finished
await model.cancel()
```

## [0.8.9] - 2026-02-11
This release updates the qvac-fabric-llm.cpp vcpkg dependency from v7248.1.1 to v7248.1.2. This brings the fix for apple A19 devices when loading models using Metal backend.

## [0.8.8] - 2026-02-05
This release updates the underlying llama.cpp native library to v7248.1.2, bringing upstream improvements and fixes.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Other

### Native Library Update

Updated the llama-cpp vcpkg dependency from v7248.1.1 to v7248.1.2. This brings the latest upstream llama.cpp improvements, optimizations, and bug fixes to the LLM inference addon.

## [0.8.7] - 2026-02-01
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

## [0.8.6] - 2026-02-01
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

## [0.8.5] - 2026-02-01
This release fixes Android build support by ensuring Vulkan SDK is properly configured in the Android builder.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Features

### Android Build Improvements

Android prebuild workflows now properly install and configure the Vulkan SDK on the builder. The Vulkan SDK is installed on the host, the same way as in Linux x64 builds. This change ensures that Android builds have access to the necessary Vulkan tools and libraries required for building the qvac-fabric dependency.

### Build Workflow Consistency

The build workflow conditions have been updated to use more consistent checks across Ubuntu-based builds. The Vulkan installation and configuration steps now use `startsWith(matrix.os, 'ubuntu-')` conditions instead of platform-specific checks, making the workflow more maintainable and consistent.

## Bug Fixes

There are no user-facing bug fixes in this release.

## [0.8.4] - 2026-02-01
This release improves compatibility for Linux ARM64 users by building prebuilt binaries on Ubuntu 22.04 instead of Ubuntu 24.04. This results in binaries linked against an older glibc version, enabling the addon to run on a wider range of Linux ARM64 systems.

## Improved Linux ARM64 Compatibility

Linux ARM64 prebuilt binaries are now built on Ubuntu 22.04 runners instead of Ubuntu 24.04. This change produces binaries with lower glibc requirements, making them compatible with more Linux distributions and older system versions. Users on Linux ARM64 systems that previously encountered glibc version errors should now be able to use the prebuilt binaries without issues.

## Internal Changes

- Added Ubuntu 22.04 ARM to the integration test matrix for broader CI coverage
- Removed obsolete cross-compilation tooling

## [0.8.3] - 2026-02-01
This release improves addon compatibility by switching Linux x64 builds to Ubuntu 22.04. The change add support for the current oldest Ubuntu LTS version (Ubuntu-22.04), while maintaining support for Ubuntu-24.04.

## Breaking Changes

There are no breaking changes in this release.

## New APIs

There are no new public APIs in this release.

## Features

### Build System Improvements

Linux x64 prebuilds are now built on Ubuntu 22.04 instead of Ubuntu 24.04, providing compatibility with the current oldest Ubuntu LTS release. The build workflow has been updated to install g++-13 on Ubuntu 22.04, providing support for modern C++ features while linking against the Ubuntu-22 glibc version. Integration tests now run on both Ubuntu 22.04 and 24.04 to ensure compatibility across both versions.

### Workflow Simplification

The CI/CD workflows have been simplified with more generic condition checks that work across all Ubuntu versions. This makes the workflows easier to maintain and reduces the need for version-specific conditionals. The ccache configuration has also been simplified for better reliability.

## Bug Fixes

There are no user-facing bug fixes in this release.

## [0.8.2] - 2026-02-01
This release focuses on improving distribution quality for prebuilt artifacts without changing the public API surface. Prebuilds are now leaner, which reduces download size and speeds up installation for supported platforms.

## Breaking Changes
There are no breaking changes in this release.

## New APIs
There are no new public APIs in this release.

## Features
The prebuild workflow now removes debug symbols by applying platform-specific stripping tools, using the Android NDK’s `llvm-strip` on Android, `strip -S` on Apple platforms, and `strip --strip-debug` on Linux, which reduces package size and improves download times while keeping runtime behavior unchanged.

## Bug Fixes
There are no user-facing bug fixes in this release.

## [0.8.1] - 2025-01-15
### Changed
- Cleaned up package.json by removing unused packages and scripts

## [0.8.0] - 2025-01-15
### Changed 
- Upgraded llm fabric to 7248.1.0, which containes new Vulkan implementation improvements (VMA, shaders).

## [0.7.1] - 2025-01-14
### Added
- Missing model config params to `LlamaConfig` TypeScript interface and README

## [0.7.0] - 2025-01-12
### Added
- Linux ARM 64 platform support - added ubuntu-24.04-arm build target to prebuild and integration test workflows
- TypeScript type declarations for `addonLogging` subpath export (`addonLogging.d.ts`)
- Conditional `types` exports in `package.json` for both main and `./addonLogging` entries
- `modelPath` and `modelConfig` properties to `LlmLlamacppArgs` interface
- `'session'` role to `UserTextMessage.role` union type
- Re-export of `ReportProgressCallback` and `QvacResponse` types from `@qvac/infer-base`

### Changed
- Updated `tsconfig.dts.json` to validate both `index.d.ts` and `addonLogging.d.ts`

## [0.6.0] - 2025-01-07
### Added
- TypeScript type declarations (`index.d.ts`) - migrated from `@qvac/sdk` and aligned with runtime API
- CI job for type declaration validation (`ts-checks`)
- `test:dts` script for type checking

## [0.5.10] - 2025-01-05
### Changed
- Enforce cache usage only when explicitly specified in prompt. Prompts without session messages now perform single-shot inference with cleared context.
- Add context-size validation: allow using same cache with different configs if cache tokens <= ctx_size, error only if cache tokens exceed ctx_size.

### Added
- Add `getTokens` session command to query cache token count without performing inference or cache operations.

## [0.5.9] - 2025-12-19
### Changed
- Upgrade llm fabric to 7248

## [0.5.8] - 2025-12-16
- Fix memory leak on unique pointer custom deleter

## [0.5.7] - 2025-12-2
### CHANGED
- llama-cpp repository was renamed, so new port version is required to update hash.
- Also updated dl-filesystem dependency version for 16kb pages support.

## [0.5.6] - 2025-11-28
### CHANGED
- Disabled dynamic backends for Linux.

## [0.5.5] - 2025-11-28
### CHANGED
- update llama.cpp  to 7028.0.1  to add support for Qwen3 VL

## [0.5.4] - 2025-11-27
### Changed
- change runner to build linux and android package from Ubuntu 22 to Ubuntu24
- using ANDROID_NDK_LATEST_HOME=29.0.14206865

## [0.5.3]
### Fixed
- Fix premature EOS during Qwen3 reasoning tag generation by replacing EOS with closing tag and injecting newlines

## [0.5.2] - 2025-11-26
### Added
- Add "./addonLogging": "./addonLogging.js" for Node.js extensionless imports
- Add "./addonLogging.js": "./addonLogging.js" for Bare runtime (auto-appends .js)

## [0.5.1] - 2025-11-25
### Added 
IGPU/GPU backend selection logic:

| Scenario                       | main-gpu not specified                | main-gpu: `"dedicated"`             | main-gpu: `"integrated"`           |
|---------------------------------|---------------------------------------|-------------------------------------|-------------------------------------|
| Devices considered              | All GPUs (dedicated + integrated)     | Only dedicated GPUs                 | Only integrated GPUs                |
| System with iGPU only           | ✅ Uses iGPU                          | ❌ Falls back to CPU                | ✅ Uses iGPU                        |
| System with dedicated GPU only  | ✅ Uses dedicated GPU                 | ✅ Uses dedicated GPU               | ❌ Falls back to CPU                |
| System with both                | ✅ Uses dedicated GPU (preferred)     | ✅ Uses dedicated GPU               | ✅ Uses integrated GPU              |


## [0.5.0] - 2025-11-21
### Changed
Enable dynamic backends for Linux instead of static backends.

## [0.4.5] - 2025-11-18

### Changed
- bump llama.cpp portfile version to 6469.1.2#1

## [0.4.4] - 2025-11-17

### Added
- Add generatedTokens and promptTokens to output stats.
```
Inference stats: {"TTFT":103.458,"TPS":58.520540923442745,"CacheTokens":0,"generatedTokens":411,"promptTokens":53}
```

## [0.4.3] - 2025-11-13
### Changed
- using QvacResponse imported from @qvac/infer-base

## [0.4.2] - 2025-11-12

### Fixed
- fix Qwen3 chat template

## [0.4.1] - 2025-11-11

### Fixed
- fix different backends from  Vulkan not loaded.

## [0.4.0] - 2025-11-10

### Added
- Enable dynamic backends for Android,  solving the issue related to device crashing when OpenCL not supported. 
- Improve back-end selection logic (automatic fallback to CPU)

### Breaking:  
 - bare-runtime=^1.24.1, react-native-bare-kit=^0.10.4, bare-link=1.5.0 are required.

---

## How to Update This Changelog

When releasing a new version:

1. Move items from `[Unreleased]` to a new version section
2. Add the version number and date: `## [X.Y.Z] - YYYY-MM-DD`
3. Keep the `[Unreleased]` section at the top for ongoing changes
4. Group changes by category: Added, Changed, Deprecated, Removed, Fixed, Security, Breaking

### Categories

- **Added** for new features
- **Changed** for changes in existing functionality
- **Deprecated** for soon-to-be removed features
- **Removed** for now removed features
- **Fixed** for any bug fixes
- **Security** in case of vulnerabilities
