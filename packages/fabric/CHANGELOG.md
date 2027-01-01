# Changelog

## [0.42.0] - 2026-12-29

### Breaking

- `qvac-fabric` dependency bumped `12429.5.0` -> `12429.6.0` ([qvac-registry-vcpkg#545](https://github.com/tetherto/qvac-registry-vcpkg/pull/545)). Rebuild native addons against the new headers.
- Upgrade RPC clients and `ggml-rpc-server` together. The RPC major version moves from 124 to 126. ggml appends `MUL_MAT_ID_X` ([qvac-fabric#807](https://github.com/tetherto/qvac-fabric/pull/807)) and `SPEC_TREE`, `TREE_WALK`, `TREE_MASK` and `NGRAM_HASH` ([qvac-fabric#809](https://github.com/tetherto/qvac-fabric/pull/809)) without renumbering existing operations.
- `common_params` gains `pp_chunk_gen` and `pp_gap_gen_ms` for optional prompt slicing during generation ([qvac-fabric#814](https://github.com/tetherto/qvac-fabric/pull/814)). `common_speculative_deferred_seq` gains `tree_dev` and `recent` for on-device draft trees ([qvac-fabric#811](https://github.com/tetherto/qvac-fabric/pull/811)).

### Added

- Package the Bergamot and IndicTrans static archives with each Fabric host and
  expose their CMake targets through the Fabric SDK without shipping their
  private dependency headers ([#6318](https://github.com/tetherto/qvac/pull/6318)).
- Allow prompt-lookup chains in tree drafts and add four- and eight-token matrix-vector passes ([qvac-fabric#756](https://github.com/tetherto/qvac-fabric/pull/756)).

### Changed

- Repack Q4_K_M expert weights for sorted expert kernels on Metal ([qvac-fabric#754](https://github.com/tetherto/qvac-fabric/pull/754)).
- Use int8 matrix units for quantized expert prefill on Metal ([qvac-fabric#755](https://github.com/tetherto/qvac-fabric/pull/755)).
- Use a dedicated Metal expert kernel for batches with few rows ([qvac-fabric#757](https://github.com/tetherto/qvac-fabric/pull/757)).
- Accelerate Qwen4 verification with wider attention tiles and fused pooled keys ([qvac-fabric#758](https://github.com/tetherto/qvac-fabric/pull/758)).
- Precompute Metal memory ranges and warm up prefill for the first prompt of a given length ([qvac-fabric#759](https://github.com/tetherto/qvac-fabric/pull/759)).
- Reserve Qwen4 indexer pools once per physical KV stream ([qvac-fabric#761](https://github.com/tetherto/qvac-fabric/pull/761)).
- Dispatch the chained gate, up and down expert passes together on Metal ([qvac-fabric#763](https://github.com/tetherto/qvac-fabric/pull/763)).
- Fuse top-k selection for QSA decode lists ([qvac-fabric#806](https://github.com/tetherto/qvac-fabric/pull/806)).
- Fuse DFlash2 convolution and normalization, and combine rotary embeddings with key cache writes ([qvac-fabric#808](https://github.com/tetherto/qvac-fabric/pull/808)).
- Use a narrow matrix-unit tile for Q4_0 projections ([qvac-fabric#812](https://github.com/tetherto/qvac-fabric/pull/812)).
- Group prompt chunks in a ragged microbatch and skip unnecessary indexer work ([qvac-fabric#813](https://github.com/tetherto/qvac-fabric/pull/813)).
- Support tree verification and device acceptance with separate KV caches ([qvac-fabric#819](https://github.com/tetherto/qvac-fabric/pull/819)).
- Optimize Metal im2col and BF16 fusion for DFlow workloads ([qvac-fabric#825](https://github.com/tetherto/qvac-fabric/pull/825)).
- Fuse BF16 conversions on Metal and Vulkan while preserving rounding ([qvac-fabric#846](https://github.com/tetherto/qvac-fabric/pull/846)).
- Accelerate Qwen4 decoding, DFlash2 and prompt processing on Strix Halo Vulkan. Update callers of `strix_period` to use `strix_lookup` ([qvac-fabric#864](https://github.com/tetherto/qvac-fabric/pull/864)).
- Improve Vulkan attention and expert selection on Strix Halo ([qvac-fabric#866](https://github.com/tetherto/qvac-fabric/pull/866)).
- Accelerate Qwen4 prompt processing on Strix Halo ([qvac-fabric#871](https://github.com/tetherto/qvac-fabric/pull/871)).
- The tag also updates speech Core ML ([qvac-fabric#837](https://github.com/tetherto/qvac-fabric/pull/837)), diffusion ([qvac-fabric#762](https://github.com/tetherto/qvac-fabric/pull/762), [qvac-fabric#844](https://github.com/tetherto/qvac-fabric/pull/844), [qvac-fabric#857](https://github.com/tetherto/qvac-fabric/pull/857), [qvac-fabric#872](https://github.com/tetherto/qvac-fabric/pull/872)), Hexagon ([qvac-fabric#849](https://github.com/tetherto/qvac-fabric/pull/849)) and tests ([qvac-fabric#870](https://github.com/tetherto/qvac-fabric/pull/870)). These changes are outside the packaged targets.

### Fixed

- Preserve BF16 copy results and handle unaligned CUDA matrix multiplication inputs ([qvac-fabric#854](https://github.com/tetherto/qvac-fabric/pull/854)).
- Treat adjacent Metal memory ranges as disjoint ([qvac-fabric#810](https://github.com/tetherto/qvac-fabric/pull/810)).

## [0.41.0] - 2026-12-21

### Breaking

- `qvac-fabric` dependency bumped `12429.4.0` -> `12429.5.0`
  ([qvac-registry-vcpkg#544](https://github.com/tetherto/qvac-registry-vcpkg/pull/544)),
  built with the port recipe of `12429.4.0`. Consumers must rebuild against
  this release's headers.
- `common_speculative_draft` takes `n_max_model`
  ([qvac-fabric#695](https://github.com/tetherto/qvac-fabric/pull/695)), and
  `common_speculative_begin` takes `prompt_copy` and `common_speculative_n_max`
  takes `include_prompt_copy`
  ([qvac-fabric#696](https://github.com/tetherto/qvac-fabric/pull/696)), all
  defaulted. `common_params_speculative*` gain fields and
  `common_params_speculative::need_n_rs_seq()` is no longer inline
  ([qvac-fabric#695](https://github.com/tetherto/qvac-fabric/pull/695),
  [qvac-fabric#766](https://github.com/tetherto/qvac-fabric/pull/766)).
  `common_speculative_draft_params` gains `rate_policy`
  ([qvac-fabric#695](https://github.com/tetherto/qvac-fabric/pull/695)), `prompt_copy`
  ([qvac-fabric#696](https://github.com/tetherto/qvac-fabric/pull/696)) and `result_parents` and
  `result_est` ([qvac-fabric#728](https://github.com/tetherto/qvac-fabric/pull/728)), and
  `common_speculative_type` gains `COMMON_SPECULATIVE_TYPE_NGRAM_COPY` before
  `COMMON_SPECULATIVE_TYPE_COUNT`
  ([qvac-fabric#696](https://github.com/tetherto/qvac-fabric/pull/696)).
- ggml appends `GGML_OP_SPEC_ACCEPT` to the op list, so existing op numbers
  are unchanged but the RPC protocol moves from 123 to 124: `ggml-rpc-server`
  and its clients must come from the same release
  ([qvac-fabric#734](https://github.com/tetherto/qvac-fabric/pull/734)).
- `mtmd_context_params` gains `audio_speaker_coreml_model` and
  `audio_decoder_coreml_model` at its end
  ([qvac-fabric#784](https://github.com/tetherto/qvac-fabric/pull/784)).

### Fixed

- `mtmd_get_memory_usage()` no longer replaces the application's log callback
  while it probes a projector; it silences mtmd logs on its own thread only.
  mtmd debug logs no longer print prompt text
  ([qvac-fabric#783](https://github.com/tetherto/qvac-fabric/pull/783)).

### Added

- Qwen4-35B-A3B with a DFlash2 draft on Apple GPUs: Metal kernels and fusions
  for the drafter and verify steps, the deferred gated delta net commit in
  place of per-row state snapshots, ragged ubatches, QSA row-list attention on
  M1-M5, a decode graph cache and tree accept on the device
  ([qvac-fabric#726](https://github.com/tetherto/qvac-fabric/pull/726) to
  [qvac-fabric#739](https://github.com/tetherto/qvac-fabric/pull/739)).
- Qwen4-35B-A3B on RADV GFX11 (Strix Halo) Vulkan: decode, prefill and
  hyper-connection kernels and fusions, packed Qwen4 graphs, and opt-in wide
  WMMA mat-vec routes for 9-48 column Q8_0
  ([qvac-fabric#786](https://github.com/tetherto/qvac-fabric/pull/786),
  [qvac-fabric#760](https://github.com/tetherto/qvac-fabric/pull/760),
  [qvac-fabric#766](https://github.com/tetherto/qvac-fabric/pull/766)).
- Speculative decoding: DFlash2 taps, graph slots and per-sequence width rules
  ([qvac-fabric#695](https://github.com/tetherto/qvac-fabric/pull/695)), and
  ngram-copy and prompt-copy drafts for a one-slot server
  ([qvac-fabric#696](https://github.com/tetherto/qvac-fabric/pull/696)).
- Cohere Transcribe 2.0 in mtmd: transcription with CTC word timestamps and
  forced alignment, optional Core ML FFN offload of encoder layers 13-48,
  decoder graph reuse, and cached cross-attention projections on CUDA and
  Vulkan
  ([qvac-fabric#720](https://github.com/tetherto/qvac-fabric/pull/720),
  [qvac-fabric#721](https://github.com/tetherto/qvac-fabric/pull/721),
  [qvac-fabric#816](https://github.com/tetherto/qvac-fabric/pull/816),
  [qvac-fabric#838](https://github.com/tetherto/qvac-fabric/pull/838)).
- Qwen3-TTS: an optional Core ML speaker encoder and an asynchronous streaming
  waveform decoder on Apple silicon
  ([qvac-fabric#784](https://github.com/tetherto/qvac-fabric/pull/784)), and
  the speaker encoder's `PAD_REFLECT_1D` on Adreno OpenCL
  ([qvac-fabric#779](https://github.com/tetherto/qvac-fabric/pull/779)).
- The Core ML FFN sidecar covers the Qwen3.5-0.8B and 9B vision encoders
  ([qvac-fabric#705](https://github.com/tetherto/qvac-fabric/pull/705)) and
  Qwen3.5 batched decode of 32 or more sequences (64 on 0.8B)
  ([qvac-fabric#713](https://github.com/tetherto/qvac-fabric/pull/713)).

### Changed

- CPU `GET_ROWS` uses all threads for large inputs
  ([qvac-fabric#790](https://github.com/tetherto/qvac-fabric/pull/790)).
- No change to these packages from the diffusion engine, built only with
  `FABRIC_BUILD_DIFFUSION`
  ([qvac-fabric#770](https://github.com/tetherto/qvac-fabric/pull/770),
  [qvac-fabric#776](https://github.com/tetherto/qvac-fabric/pull/776),
  [qvac-fabric#781](https://github.com/tetherto/qvac-fabric/pull/781)),
  the vision engine, built only with `FABRIC_BUILD_VISION`
  ([qvac-fabric#777](https://github.com/tetherto/qvac-fabric/pull/777), and
  [qvac-fabric#783](https://github.com/tetherto/qvac-fabric/pull/783) apart
  from the fix above), the Hexagon kernels of
  [qvac-fabric#779](https://github.com/tetherto/qvac-fabric/pull/779), the
  converter part of
  [qvac-fabric#790](https://github.com/tetherto/qvac-fabric/pull/790), or
  benches, tests, CI and documentation
  ([qvac-fabric#780](https://github.com/tetherto/qvac-fabric/pull/780),
  [qvac-fabric#787](https://github.com/tetherto/qvac-fabric/pull/787),
  [qvac-fabric#792](https://github.com/tetherto/qvac-fabric/pull/792),
  [qvac-fabric#795](https://github.com/tetherto/qvac-fabric/pull/795),
  [qvac-fabric#799](https://github.com/tetherto/qvac-fabric/pull/799),
  [qvac-fabric#802](https://github.com/tetherto/qvac-fabric/pull/802),
  [qvac-fabric#828](https://github.com/tetherto/qvac-fabric/pull/828),
  [qvac-fabric#830](https://github.com/tetherto/qvac-fabric/pull/830)).

## [0.40.0] - 2026-12-17

### Breaking

- `qvac-fabric` dependency bumped `12429.3.0` -> `12429.4.0`
  ([qvac-registry-vcpkg#542](https://github.com/tetherto/qvac-registry-vcpkg/pull/542)),
  built with the port recipe of `12429.3.0#1`
  ([qvac-registry-vcpkg#539](https://github.com/tetherto/qvac-registry-vcpkg/pull/539)).
  Consumers must rebuild against this release's headers. The RPC protocol and
  op numbering are unchanged.
- `common_chat_params` gains `tool_markers`, `common_chat_parser_params` gains
  `strict`, `common_chat_session_params` gains `require_complete_tool_calls`
  and `track_content_source`, and `common_chat_parse` / `common_chat_peg_parse`
  take an optional `content_source` output parameter
  ([qvac-fabric#750](https://github.com/tetherto/qvac-fabric/pull/750)).
- `common_params` gains `tts_instruct`, `tts_interleave_text` and
  `tts_speaker_text`, and `mtmd_context_params` gains
  `audio_code_predictor_coreml_model` and
  `audio_code_predictor_coreml_required`
  ([qvac-fabric#715](https://github.com/tetherto/qvac-fabric/pull/715)).
- ggml adds the tensor flags `GGML_TENSOR_FLAG_SPLIT_COPY_PREFIX` and
  `GGML_TENSOR_FLAG_DEFER_WEIGHT_COPY` and
  `ggml_backend_sched_set_stream_pack()`
  ([qvac-fabric#719](https://github.com/tetherto/qvac-fabric/pull/719)).

### Fixed

- Dense Qwen3.5 GGUFs with merged `attn_qkv_gate` weights no longer abort at
  context creation on the ragged ubatch path, so `LLAMA_RS_RAGGED=0` is no
  longer needed for them; the Metal `GDN_GATES` fusion also checks the merged
  layout
  ([qvac-fabric#745](https://github.com/tetherto/qvac-fabric/pull/745)).
- Two equal-sized still images in one Qwen-VL encoder batch no longer hit the
  output buffer-size assertion
  ([qvac-fabric#765](https://github.com/tetherto/qvac-fabric/pull/765)).
- The graph allocator keeps the buffer of an empty tensor instead of asserting
  on it
  ([qvac-fabric#774](https://github.com/tetherto/qvac-fabric/pull/774)).
- A no-alloc fit measurement no longer counts a shared compute buffer twice and
  includes enabled layer inputs, so it matches the allocated context
  ([qvac-fabric#748](https://github.com/tetherto/qvac-fabric/pull/748)).
- Qwen-VL warm-up runs at the caller's image bound instead of the tile size, so
  the compute reserve and `mtmd_get_memory_usage()` cover the real encode
  ([qvac-fabric#747](https://github.com/tetherto/qvac-fabric/pull/747)).
- On Adreno OpenCL, the Q8_0 flat mat-vec kernel honours a view's offset into
  the weight, and `SUM` runs as `SUM_ROWS`
  ([qvac-fabric#753](https://github.com/tetherto/qvac-fabric/pull/753)).
- The CPU backend accepts grouped FP16 outer products, which LoRA training on
  grouped-query attention models needs
  ([qvac-fabric#771](https://github.com/tetherto/qvac-fabric/pull/771)).

### Added

- Qwen3-TTS in mtmd: speaker encoder, code predictor and waveform decoder,
  tiled Metal convolutions for the decoder, and an optional Core ML code
  predictor
  ([qvac-fabric#715](https://github.com/tetherto/qvac-fabric/pull/715)).
- `LLAMA_MMAP_NORMAL=1` on Android maps model files with normal advice and no
  startup prefetch; the default is unchanged. Hexagon Qwen4 changes in the same
  PR apply only to Hexagon builds, which these packages do not include
  ([qvac-fabric#719](https://github.com/tetherto/qvac-fabric/pull/719)).

### Changed

- The `gemma4` and `qwen3-coder` chat parsers report their tool markers
  ([qvac-fabric#750](https://github.com/tetherto/qvac-fabric/pull/750)).
- No change to these packages from the speech engines, built only with
  `FABRIC_BUILD_SPEECH`
  ([qvac-fabric#634](https://github.com/tetherto/qvac-fabric/pull/634),
  [qvac-fabric#635](https://github.com/tetherto/qvac-fabric/pull/635),
  [qvac-fabric#636](https://github.com/tetherto/qvac-fabric/pull/636),
  [qvac-fabric#637](https://github.com/tetherto/qvac-fabric/pull/637),
  [qvac-fabric#752](https://github.com/tetherto/qvac-fabric/pull/752),
  [qvac-fabric#764](https://github.com/tetherto/qvac-fabric/pull/764)),
  the translation engines, built only with `FABRIC_BUILD_TRANSLATION`
  ([qvac-fabric#711](https://github.com/tetherto/qvac-fabric/pull/711),
  [qvac-fabric#716](https://github.com/tetherto/qvac-fabric/pull/716)),
  the diffusion engine, built only with `FABRIC_BUILD_DIFFUSION`
  ([qvac-fabric#769](https://github.com/tetherto/qvac-fabric/pull/769)),
  or CI, documentation and the repository rename to `tetherto/qvac-fabric`
  ([qvac-fabric#717](https://github.com/tetherto/qvac-fabric/pull/717),
  [qvac-fabric#768](https://github.com/tetherto/qvac-fabric/pull/768),
  [qvac-fabric#773](https://github.com/tetherto/qvac-fabric/pull/773)).

## [0.39.0] - 2026-12-11

### Breaking

- `qvac-fabric` dependency bumped `12429.2.0` -> `12429.3.0`
  ([qvac-registry-vcpkg#536](https://github.com/tetherto/qvac-registry-vcpkg/pull/536)),
  built with the port recipe of `12429.2.0#3`
  ([qvac-registry-vcpkg#533](https://github.com/tetherto/qvac-registry-vcpkg/pull/533),
  [qvac-registry-vcpkg#534](https://github.com/tetherto/qvac-registry-vcpkg/pull/534),
  [qvac-registry-vcpkg#535](https://github.com/tetherto/qvac-registry-vcpkg/pull/535)).
  Consumers must rebuild against this release's headers.
- `GGML_MAX_NAME` 128 -> 160, which changes the layout of `struct ggml_tensor`,
  and RPC protocol 122 -> 123. RPC clients and servers must run the same release
  ([qvac-fabric-llm.cpp#703](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/703)).
- `mtmd_context_params` gains `coreml_ffn_cache` and `common_params` gains
  `coreml_ffn_vision`
  ([qvac-fabric-llm.cpp#689](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/689)).
- `LLAMA_ARG_NO_<X> = true` in a preset or `config.ini` now disables `<X>`, and
  a non-boolean value for a negated key is an error
  ([qvac-fabric-llm.cpp#707](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/707)).
- An Inkling response format accepts at most one thinking block before the
  JSON, and none with thinking off unless a continued message already carries
  reasoning
  ([qvac-fabric-llm.cpp#714](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/714)).

### Fixed

- The Core ML FFN sidecar stays off when Metal compute buffers are private,
  instead of failing every batch of 256 or more tokens; new
  `ggml_backend_metal_buft_is_shared()` reports whether a Metal buffer type is
  shared
  ([qvac-fabric-llm.cpp#691](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/691)).
- `@qvac/fabric-linux-arm64` ships `flash-attention.txt` and `cutlass-spark.txt`
  next to its CUDA module, the notices for the Spark attention sources it now
  includes.

### Added

- `--coreml-ffn-vision` (off by default) runs part of the Qwen3.5-2B/4B vision
  encoder FFN through Core ML
  ([qvac-fabric-llm.cpp#689](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/689)).
- `--no-coreml-ffn` and `--no-coreml-ffn-vision`
  ([qvac-fabric-llm.cpp#704](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/704)).
- The Linux arm64 CUDA module includes the DGX Spark MiniMax-H3 FlashAttention
  path and BF16 projections, off unless `GGML_CUDA_H3_FLASH_ATTN=1` and
  `GGML_CUDA_H3_BF16_PROJECTIONS=1` respectively; Jetson and x64 builds do not
  ([qvac-fabric-llm.cpp#699](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/699),
  [qvac-registry-vcpkg#534](https://github.com/tetherto/qvac-registry-vcpkg/pull/534)).

### Changed

- No change to these packages from the speech engines, built only with
  `FABRIC_BUILD_SPEECH`
  ([qvac-fabric-llm.cpp#693](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/693),
  [qvac-fabric-llm.cpp#709](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/709)),
  the diffusion engine, built only with `FABRIC_BUILD_DIFFUSION`
  ([qvac-fabric-llm.cpp#698](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/698)),
  or the translation engines, built only with `FABRIC_BUILD_TRANSLATION`
  ([qvac-fabric-llm.cpp#673](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/673),
  [qvac-fabric-llm.cpp#694](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/694)).

### Deprecated

- `LLAMA_COREML` for the text Core ML FFN sidecar; use `LLAMA_ARG_COREML_FFN`
  ([qvac-fabric-llm.cpp#704](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/704)).

## [0.38.0] - 2026-12-08

### Breaking

- `qvac-fabric` dependency bumped `12429.1.0` -> `12429.2.0`
  ([qvac-registry-vcpkg#530](https://github.com/tetherto/qvac-registry-vcpkg/pull/530)),
  built with the port recipe of `12429.1.0#1`
  ([qvac-registry-vcpkg#491](https://github.com/tetherto/qvac-registry-vcpkg/pull/491)).
  Consumers must rebuild against this release's headers.
- RPC protocol 121 -> 122. `GGML_OP_FARTHEST_POINT_SAMPLE` is appended to
  `ggml_op`, so `GGML_OP_COUNT` goes 131 -> 132; no existing op id moves. RPC
  clients and servers must run the same release
  ([qvac-fabric-llm.cpp#632](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/632)).
- `common/fit.h`: `common_device_memory_data` gains `model_copied` and
  `model_wrapped`
  ([qvac-fabric-llm.cpp#679](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/679)).

### Fixed

- `ggml_gallocr` keeps a fused CUDA NVRTC group's inputs alive for callers that
  plan graphs with it directly, such as the speech engines, so a graph's
  fusions, and its output bits, no longer depend on which graph was planned
  before it
  ([qvac-fabric-llm.cpp#624](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/624)).

### Changed

- The memory fit counts the host weights a load keeps resident: CPU-repacked
  weights, mapped weights next to a device that shares host memory, a weight
  two devices map counted once, and Metal's overlapping buffer views. A default
  mapped load next to discrete GPUs now charges less host memory, and one on
  unified memory more
  ([qvac-fabric-llm.cpp#679](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/679)).
- CUDA flash attention also compiles the `q8_0-q4_0`, `f16-q8_0`, `f16-q4_0`
  and `q4_1-q4_1` K/V pairs, where other pairs convert K and V to f16 first,
  and the Windows x64 CUDA module builds NVRTC fusion, as Linux does
  ([qvac-registry-vcpkg#491](https://github.com/tetherto/qvac-registry-vcpkg/pull/491)).
  The Windows CUDA module now also needs `nvrtc64_*.dll` in the CUDA toolkit's
  `bin\x64` (`CUDA_PATH` or `CUDA_PATH_V*`), where it finds cudart; without it
  the module does not load and backend selection falls back to Vulkan.
- Qwen4 prefill with MTP runs the MTP head's `eh_proj` as one mat-mul over all
  tokens
  ([qvac-fabric-llm.cpp#676](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/676)).
- No change to these packages from the diffusion engine, built only with
  `FABRIC_BUILD_DIFFUSION`
  ([qvac-fabric-llm.cpp#666](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/666)),
  `engines/speech`, built only with `FABRIC_BUILD_SPEECH`
  ([qvac-fabric-llm.cpp#664](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/664),
  [qvac-fabric-llm.cpp#680](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/680),
  [qvac-fabric-llm.cpp#688](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/688)),
  or CI
  ([qvac-fabric-llm.cpp#687](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/687)).

### Added

- `ggml_farthest_point_sample()` picks up to 1,024 well-spaced points per XYZ
  cloud on CPU, CUDA, Metal and Vulkan, for CleanPose in classification-ggml.
  The RPC server rejects it
  ([qvac-fabric-llm.cpp#632](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/632)).
- `ggml_rope_flux_ext(..., split_half)` runs split-half Flux RoPE directly on
  CPU and CUDA; Metal and Vulkan reject split-half, and `ggml_rope_flux` is
  unchanged
  ([qvac-fabric-llm.cpp#662](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/662)).
- macOS arm64 and iOS builds request `qvac-fabric[coreml-ffn]`, so
  `coremlFfn: true` (the valueless `coreml-ffn` flag in llm-llamacpp's config)
  can run the Core ML FFN sidecar for Qwen3.5-0.8B to 9B and Qwen3.8-27B on
  macOS 15+ and iOS 18+, for prompt batches of 256 or more tokens. Other
  models, older OS versions and Intel Macs still log a warning and run on
  Metal.

## [0.37.0] - 2026-12-07

### Changed

- Same `qvac-fabric` `12429.1.0` source as 0.36.1, with no header, struct or
  RPC change (RPC protocol stays 121). Released as a minor because the
  runtime exports more C++ symbols and the build records its port:
  addons on `^0.36.0` stay on 0.36.1 until they move to `^0.37.0`.

### Added

- The runtime exports what upstream llama.cpp's `server-context` uses from
  libcommon, for `@qvac/decision-ggml`, which links `server-context`
  statically from its own build of the `qvac-fabric` port: four functions and
  seven value classes' vtables and typeinfo of the `jinja` engine, named
  exactly, plus `fs_validate_filename` and `glob_match`, and from the port's
  vendored helpers `hash_sha256` and `httplib::hosted_at`, on ELF, Mach-O and
  Windows. On ELF it also exports libcommon's `common_json::get<T>()`
  specializations, which the existing `common_*` pattern missed there, and
  `common_json_error`'s typeinfo and vtable. As the port defines its
  destructor out of line since 0.35.0, the runtime holds the only copy, so an
  addon catching it matches the type the runtime throws.
  The Linux post-build check that an addon imports its C++ runtime from
  ggml-base counts only std, cxxabi and fundamental types' typeinfo and
  vtables as that runtime, so these classes', which the runtime exports
  unversioned, pass it ([#5929](https://github.com/tetherto/qvac/pull/5929)).
- The CMake config records the `qvac-fabric` port the runtime is built from, as
  `QVAC_FABRIC_PORT_VERSION`; an addon that links code from the port itself is
  checked against it when it configures. The runtime reports the same port from
  the new `qvac_fabric_port_version()` (`qvac-fabric.h`), for the same check
  when such an addon loads. `package.json` records the pinned port
  as `qvac["qvac-fabric"]`, which `pr-checks.yml` now checks against the
  `vcpkg.json` pins on every pull request; the build warns if it installed
  another port ([#5929](https://github.com/tetherto/qvac/pull/5929)).

## [0.36.1] - 2026-12-04

### Changed

- `qvac-fabric` dependency bumped `12429.0.0` -> `12429.1.0`. No header,
  struct or RPC change (RPC protocol stays 121), so consumers on `^0.36.0`
  pick it up without a rebuild.
- No change to these packages from the Core ML FFN OS check
  ([qvac-fabric-llm.cpp#658](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/658)),
  which the port does not build, the Windows NVRTC builtins DLL load
  ([qvac-fabric-llm.cpp#657](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/657)),
  which needs NVRTC fusion and the port enables it on Linux only, or the speech
  benchmark scripts
  ([qvac-fabric-llm.cpp#665](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/665)).

### Added

- Qwen4: the `qwen4` pre-tokenizer, which Qwen4 GGUFs such as
  `ggml-org/Qwen4-35B-A3B-GGUF` need to load, a dense qwen4exp FFN and the
  Qwen4 chat template. The Qwen3-Coder chat parser also reads Qwen4's compact
  `<think>…</think>` reasoning layout and `<|im_start|>tool` turn; templates of
  other Qwen models are parsed as before
  ([qvac-fabric-llm.cpp#667](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/667)).

## [0.36.0] - 2026-12-04

### Breaking

- `qvac-fabric` dependency bumped `12032.4.0` -> `12429.0.0`, which moves the
  fabric to upstream llama.cpp `b12429`
  ([qvac-fabric-llm.cpp#560](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/560))
  and includes the `12032.5.0` shared ggml core, never released on npm
  ([qvac-fabric-llm.cpp#660](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/660)).
  Consumers must rebuild against this release's headers.
- RPC protocol 119 -> 121. Upstream removed `GGML_OP_ADD1`,
  `GGML_OP_DIAG_MASK_INF` and `GGML_OP_DIAG_MASK_ZERO`, so `GGML_OP_COUNT` goes
  134 -> 131 and every op id from `GGML_OP_ACC` on moves. RPC clients and
  servers must run the same release.
- `ggml.h` drops `ggml_add1*`, `ggml_diag_mask_*`, `ggml_flash_attn_ext_set_prec`,
  `ggml_mul_mat_set_prec`, `ggml_rope_custom*`, `ggml_rope_yarn_corr_dims`,
  `ggml_type_sizef` and `ggml_upscale_ext`. Precision is set with
  `ggml_prec_set_acc` / `ggml_prec_set_src`.
- `llama.h` drops the deprecated wrappers (`llama_n_vocab`, `llama_token_*`,
  `llama_load_model_from_file`, `llama_new_context_with_model`,
  `llama_free_model`, `llama_n_ctx_train`, ...). The fabric draft and NextN
  functions (`llama_set_draft_vocab`, `llama_set_embeddings_layer_inp_pos_min`,
  `llama_get_embeddings_nextn`, ...) move from `src/llama-ext.h` to
  `include/llama.h`.
- `common/fit.h` takes `std::vector<std::string> paths_model` instead of
  `const char * path_model` in `common_fit_params`, `common_fit_measure`,
  `common_get_device_memory_data` and `common_get_extra_device_memory_data`, and
  the last two gain an `hp_ngl_skip` output.
- Speculative decoding: `auto` resolves every DFlash-family draft, DSpark
  included, to `draft-dflash`; the draft's head picks the DSpark driver at load.
- mtmd cannot load PIC images: `stb_image` v2.32 removes the PIC decoder.
- `tools/mtmd`: upstream folds clip into mtmd. `clip.h` is removed and
  `clip-*.h` become `mtmd-*.h`; `mtmd_gen_audio_info` gains `n_voices`.
- Chat: the Gemma 4 outdated-template rewrite and the Mistral `[TOOL_CALLS]`
  template patch are removed.
- Dynamic-backend builds on Linux, Windows and Android share ggml core libraries
  between Fabric and its backends. Native addons must rebuild against the new
  layout and ship with the matching Fabric version. Linux libc++ is provided by
  the shared ggml core instead of the Fabric addon; Linux CUDA and XDNA retain
  their existing C++ runtimes. macOS and iOS retain static ggml linkage.

### Fixed

- Speculative decoding on recurrent and hybrid models (Inkling 2, Qwen3.5,
  LFM2, Nemotron-H, ...) keeps a sequence's rollback snapshots when a ubatch
  moves its cell. Under concurrent load the rollback used to abort with
  `failed to remove sequence`, or continue from another sequence's state
  ([qvac-fabric-llm.cpp#643](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/643)).

### Changed

- Shared addon helpers link the core directly on Linux, Windows and Android,
  propagate its compile definitions, and stage core/CRT DLLs for Windows native
  tests. Linux validates libc++ imports against ggml-base; the old Fabric-only
  consumer linkage path is removed.

- Windows port dependencies and addon builds use the shared MSVC CRT (`/MD`,
  `/MDd` for Debug). Fabric packages the Release runtime DLLs beside its entry
  point; consumers must rebuild with matching CRT settings when adopting it.
  Windows builds reject packaged CRT DLLs older than the selected build tools'
  redistributables, including servicing updates. CRT updates require a new
  owner package release and an updated consumer dependency floor.
- Remove the obsolete Linux Fabric-owned libc++ export path. Fully instrumented
  Fabric/shared-core ASan builds remain unsupported; consumer-only ASan and
  standalone fuzz targets retain their existing coverage.
- Windows platform packages declare sibling DLLs as Bare bundle assets, keeping
  the shared ggml core and MSVC runtime beside the addon in relocated bundles.
- Backend logging uses the shared core's callback directly, removing per-module
  logger forwarding and keeping callback replacement consistent across modules.
  This also removes the forwarding bridge's synchronous stderr echo of ERROR
  and CONT lines. As with upstream ggml, an asynchronous callback may lose
  queued diagnostic lines if the process aborts before delivering them.
- No change to these packages from `engines/speech`, built only with
  `FABRIC_BUILD_SPEECH`
  ([qvac-fabric-llm.cpp#633](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/633),
  [qvac-fabric-llm.cpp#645](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/645)),
  CI and tests
  ([qvac-fabric-llm.cpp#648](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/648),
  [qvac-fabric-llm.cpp#661](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/661)),
  or the per-split `loading split-file` log line, which 0.35.0 already printed
  ([qvac-fabric-llm.cpp#647](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/647)).

### Added

- Metal runs NVFP4 weights (mat-mul, `MUL_MAT_ID`, `GET_ROWS`, `CPY`) instead
  of leaving them on the CPU, as in the Inkling 2 Mini UD quants' experts
  ([qvac-fabric-llm.cpp#641](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/641)).
- Regression coverage for allocation/free, logging and abort callbacks across
  module boundaries, plus shared-core packaging and Linux runtime ownership.

## [0.35.0] - 2026-12-02

### Breaking

- `qvac-fabric` dependency bumped `12032.2.0` -> `12032.4.0`. It includes the
  never-published `12032.3.0`. RPC protocol stays 119.
- `common/json.h`: `common_json_error` gets an out-of-line virtual destructor,
  so its vtable and type info now live in the fabric runtime. Native code built
  against these headers needs this release's runtime. No consumer on `main`
  uses the class
  ([qvac-fabric-llm.cpp#497](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/497)).

### Fixed

- Metal probes simdgroup reduction only on Apple GPUs. A GPU with neither an
  Apple family nor Metal3, such as the Paravirtual GPU of Intel macOS VMs,
  used to pass the probe and return wrong results. It is now skipped, and work
  runs on CPU
  ([qvac-fabric-llm.cpp#603](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/603)).
- CUDA runs `IM2COL_3D` on strided inputs instead of rejecting them
  ([qvac-fabric-llm.cpp#594](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/594)).

### Changed

- Inkling 2 on Vulkan: flash attention applies the indexed relative-position
  bias instead of a dense per-head mask
  ([qvac-fabric-llm.cpp#608](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/608)).
  The short convs, loop controller, depth mix, L2 clip, MoE routing and expert
  scales run as fused passes, with `GGML_VK_FUSE_*` off switches, and the
  loop controller reads BF16 copies of its weights (57 MB of device memory for
  Inkling 2 Mini, `GGML_VK_BF16_WEIGHTS=0` turns it off)
  ([qvac-fabric-llm.cpp#605](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/605),
  [qvac-fabric-llm.cpp#616](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/616),
  [qvac-fabric-llm.cpp#619](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/619),
  [qvac-fabric-llm.cpp#621](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/621)).
- Inkling 2 on Metal: the same blocks run as fused kernels, and flash attention
  applies the indexed bias. Two Metal scheduling fixes apply to every model:
  each node of a fused group is checked for concurrency, and fusion packing no
  longer chains a pattern its window cuts short. Small tensor-path mat-muls
  split K
  ([qvac-fabric-llm.cpp#620](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/620)).
- Inkling 2 graph: the depth mix reuses one normalized stack, and the clip is
  `ggml_l2_norm` and a scale, which the CUDA L2 clip fusion also matches. The
  clip output is not bit-identical
  ([qvac-fabric-llm.cpp#612](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/612),
  [qvac-fabric-llm.cpp#617](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/617)).
- Vulkan on RADV RDNA3: 9-16 column mat-muls below 4096 rows, and Q3_K ones,
  take the q8_1 mat-vec, with int8 WMMA for 10-16 columns of Q4_K, Q5_K and
  IQ4_XS (`GGML_VK_MMVQ_WMMA=0` turns the WMMA off)
  ([qvac-fabric-llm.cpp#601](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/601)),
  and the int8 `MUL_MAT_ID` picks its tile by rows per expert
  (`GGML_VK_MMQ_CM1_FEW_COLS=0`)
  ([qvac-fabric-llm.cpp#611](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/611)).
  On every Vulkan device, `count_experts` zeroes skipped expert rows only when
  there are some
  ([qvac-fabric-llm.cpp#618](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/618)).
- No change to these packages from the `QVAC_FABRIC_SERVER_CONTEXT` build
  option and its media-limit errors, which the port leaves off
  ([qvac-fabric-llm.cpp#497](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/497),
  [qvac-fabric-llm.cpp#615](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/615)),
  the Hexagon backend
  ([qvac-fabric-llm.cpp#596](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/596)),
  `engines/speech`, built only with `FABRIC_BUILD_SPEECH`
  ([qvac-fabric-llm.cpp#606](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/606),
  [qvac-fabric-llm.cpp#613](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/613),
  [qvac-fabric-llm.cpp#614](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/614),
  [qvac-fabric-llm.cpp#623](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/623)),
  or CI
  ([qvac-fabric-llm.cpp#607](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/607),
  [qvac-fabric-llm.cpp#626](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/626),
  [qvac-fabric-llm.cpp#627](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/627)).

## [0.34.0] - 2026-11-26

### Breaking

- `qvac-fabric` dependency bumped `12032.0.1` -> `12032.2.0`.
- RPC protocol 118 -> 119. `GGML_OP_TOP_K_ROWS` goes in after
  `GGML_OP_TOP_K_MASK`, so every later op id moves. A 118 RPC peer and a 119
  one cannot connect: `@qvac/ggml-rpc-server` and its clients move to this
  release together
  ([qvac-fabric-llm.cpp#546](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/546)).
- `common.h`: `common_params_sampling` gains `backend_sampling_auto`, and
  `common_init_result` gains `sampler_argmax()`. Native consumers must rebuild
  against these headers, and every addon loaded in one process must resolve
  the same `@qvac/fabric` minor
  ([qvac-fabric-llm.cpp#587](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/587)).
- `ggml_view_2d`, `ggml_view_3d` and `ggml_view_4d` assert that the source is
  contiguous along dim 0 (`nb[0]` is the type size), so such a view of a
  permuted tensor aborts; permute and reshape it instead. Parakeet's
  channels-first convolution on mobile GPUs hit this
  ([qvac-fabric-llm.cpp#568](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/568),
  fixed in
  [qvac-fabric-speech.cpp#469](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/469)).

### Added

- Inkling 2 and Inkling 2 Mini, text and vision
  ([qvac-fabric-llm.cpp#568](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/568)),
  with the DSpark
  ([qvac-fabric-llm.cpp#570](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/570))
  and DFlash2
  ([qvac-fabric-llm.cpp#599](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/599))
  speculative drafters.
- ggml API: `ggml_top_k_rows` and `ggml_lightning_indexer_rows`
  ([qvac-fabric-llm.cpp#546](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/546)),
  `ggml_flash_attn_ext_has_indexed_bias` and
  `ggml_flash_attn_ext_add_indexed_bias`
  ([qvac-fabric-llm.cpp#602](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/602)).
- llama API: `llama_set_sampler_active`; common: `common_sampler_is_argmax`,
  `common_sampler_params_is_argmax` and `common_sampler_init_argmax_backend`
  ([qvac-fabric-llm.cpp#587](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/587)).

### Changed

- qwen4exp sparse attention reads per-token K/V row lists, also with a
  one-sequence cache, and its indexer reads the pooled keys in place on CPU and
  CUDA. CUDA and Metal top-k break ties deterministically. RPC does not offer
  the new ops, so RPC devices keep the mask attention
  ([qvac-fabric-llm.cpp#546](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/546)).
- Vulkan: non-contiguous `SCALE`, a one-pass SITU activation
  (`GGML_VK_FUSE_SITU=0` turns it off) and gated delta net states written
  straight into the recurrent cache (`GGML_VK_FUSE_GDN_CACHE=0`). Split-K for
  narrow matmuls on RDNA3 and RDNA4. On RADV RDNA3, an f16-B coopmat matmul
  for dense K-quant prefill (`GGML_VK_DENSE_F16COOPMAT=0`), not bit-exact
  ([qvac-fabric-llm.cpp#587](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/587)).
- `backend_sampling_auto` samples greedy requests on the backend. Only the
  `llama-server` defaults, which these packages do not ship, turn it on;
  other callers keep CPU sampling
  ([qvac-fabric-llm.cpp#587](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/587)).
- Greedy `common_sampler` sampling takes the arg-max of the raw logits and
  falls back to the sampler chain on a tie, a NaN logit or a winner with a
  negative logit bias.
  Recurrent graphs that do not read the moved states are reused after a
  partial rollback. Inkling 2 adds its relative-position bias inside flash
  attention
  ([qvac-fabric-llm.cpp#602](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/602)).
- No change to these packages from the speech engines imported under
  `engines/speech`, built only with `FABRIC_BUILD_SPEECH`
  ([qvac-fabric-llm.cpp#590](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/590)),
  the NVRTC fusion pass building with MSVC, which the Windows CUDA module does
  not enable
  ([qvac-fabric-llm.cpp#597](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/597)),
  or the shared ggml core and its revert
  ([qvac-fabric-llm.cpp#595](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/595),
  [qvac-fabric-llm.cpp#604](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/604)).

## [0.33.1] - 2026-11-25

### Changed

- `qvac-fabric` dependency bumped `12032.0.0` -> `12032.0.1`. No struct,
  exported signature, op, type or RPC protocol (118) change, so consumers on
  `^0.33.0` take this release without a rebuild.
- Vulkan and HIP on AMD GPUs run flash attention over kv_rows lists
  (`ggml_flash_attn_ext_rows`). Vulkan used to reject the op, and AMD used a
  kernel that decoded about 8x slower
  ([qvac-fabric-llm.cpp#561](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/561)).
- CUDA MMQ on NVIDIA: the dense stream-k split walks column tiles outermost,
  and matmuls that share an activation quantize it once. Vulkan: stream-k
  `MUL_MAT` for coopmat2. `GGML_CUDA_DISABLE_MMQ_COL_OUTER=1`,
  `GGML_CUDA_DISABLE_MMQ_SRC1_SHARING=1` and `GGML_VK_DISABLE_STREAM_K=1` turn
  them off; `GGML_VK_FORCE_STREAM_K=1` uses stream-k where the heuristic
  would keep the regular grid
  ([qvac-fabric-llm.cpp#586](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/586)).
- Vulkan prompt processing: on Mesa before 25.3, shared-memory availability
  moves onto the workgroup barriers (`GGML_VK_SHARED_AVAIL_REWRITE=0` turns it
  off); on RDNA3, the large int8 coopmat1 MMQ tile uses 32x64 warp tiles
  (`GGML_VK_MMQ_CM1_WIDE=0`); a SWIGLU that feeds a quantized matmul is
  computed in the matmul's Q8_1 quantize pass (`GGML_VK_FUSE_GLU_Q8_1=0`)
  ([qvac-fabric-llm.cpp#565](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/565)).
- CUDA: few-row MMQ for F8_E4M3 and CUTLASS-repacked NVFP4 weights on DGX
  Spark
  ([qvac-fabric-llm.cpp#574](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/574)).
- CUDA and HIP: `GGML_OP_ROPE_FLUX` kernel
  ([qvac-fabric-llm.cpp#578](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/578)).
- HIP on gfx1151: scale and residual add fuse into one kernel
  ([qvac-fabric-llm.cpp#576](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/576)).

### Fixed

- HIP on gfx1151: the long-query tile attention keeps F32 accumulation when
  the op requests `GGML_PREC_F32`
  ([qvac-fabric-llm.cpp#562](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/562)).

## [0.33.0] - 2026-11-23

### Breaking

- `qvac-fabric` dependency bumped `11739.5.0` -> `12032.0.0`, which rebases
  fabric from upstream b11739 onto b12032
  ([qvac-fabric-llm.cpp#506](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/506)).
- RPC protocol 117 -> 118. `GGML_OP_TOP_K_MASK` goes in before
  `GGML_OP_UNARY`, so every later op id moves, and the ragged ops now come
  before the ConvRot ops. An 11739 RPC peer and a 12032 one cannot connect:
  `@qvac/ggml-rpc-server` and its clients move to this release together.
- `common.h`: `common_control_vector_load` takes `n_layer`,
  `fs_path_to_utf8` is removed, and `common_params` gains fields, among them
  `common_params_speculative_draft::n_max_explicit`. Native consumers must
  rebuild against these headers, and every addon loaded in one process must
  resolve the same `@qvac/fabric` minor.
- `mtmd.h` / `mtmd-helper.h`: `mtmd_gen_audio_process` takes an
  `mtmd_gen_state`, and `mtmd_gen_inp`, `mtmd_gen_out`, `mtmd_caps`,
  `mtmd_audio_stream_params`, `mtmd_helper_gen_audio_inp` and
  `mtmd_helper_video_init_params` change layout. `mtmd_helper_model_can_chat`
  and `mtmd_helper_support_video` are deprecated in favour of
  `mtmd_helper_get_capabilities`.

### Added

- ggml API: `ggml_top_k_mask`, `ggml_backend_tensor_copy_n`,
  `ggml_backend_tensor_set_n`, `ggml_backend_tensor_get_n`,
  `ggml_prec_get_acc` and `ggml_prec_get_src`.
- The CUDA 13 modules (`@qvac/fabric-linux-x64-cuda`, linux-arm64,
  win32-x64) include CUTLASS MXFP4/NVFP4 matmuls for compute capability 12.x
  GPUs. Other GPUs and the Jetson module are unchanged
  ([qvac-registry-vcpkg#502](https://github.com/tetherto/qvac-registry-vcpkg/pull/502)).

### Changed

- `draft-dflash` drafts 5 tokens per step when the draft length is not set,
  instead of 3. The CLI argument parser applies it; callers that fill
  `common_params` themselves call `common_speculative_set_default_n_max` once
  the spec types are final. Other spec types keep 3
  ([qvac-fabric-llm.cpp#557](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/557)).
- Faster few-row mat-muls: CUDA on DGX Spark at 9-16 columns (bit-identical
  results), and Vulkan on NVIDIA at 9-32 columns
  (`GGML_VK_DISABLE_NARROW_MUL_MAT` turns it off)
  ([qvac-fabric-llm.cpp#555](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/555)).

### Fixed

- WebGPU dequantizes quantized weights in `f32`, so Intel GPUs that flush
  subnormal `f16` values no longer produce corrupted output
  ([qvac-fabric-llm.cpp#567](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/567)).
- WebGPU browser builds: the logger runs without pthreads, device creation
  keeps the adapter that passed validation, and the Memory64 build compiles
  ([qvac-fabric-llm.cpp#554](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/554)).

## [0.32.0] - 2026-11-23

This release splits the Linux x64 CUDA backend into its own automatically
installed package so Fabric can continue to ship all backends within npm's
package size limit. Installation and inference behavior remain unchanged.

### Changed

- Split the Linux x64 CUDA backend into `@qvac/fabric-linux-x64-cuda` to keep
  individual npm packages below the registry size limit. HIP remains in the base
  package. CUDA remains automatically installed at the exact same version as
  `@qvac/fabric-linux-x64`. Backend discovery supports its separate location
  while preserving backend priority and the existing environment override;
  applications require no installation or inference configuration changes.
- Fabric publishing checks every compressed platform and backend tarball against
  a 190 MB budget before publishing any packages.
- The Fabric meta, platform and CUDA packages move together to 0.32.0.
  Existing consumers using `^0.31.0` stay on the previous packaging; adopting
  this layout requires explicitly updating their Fabric dependency ranges.

## Pull Requests

- [#5824](https://github.com/tetherto/qvac/pull/5824) - QVAC-28570: split Fabric Linux x64 GPU backend packages.

## [0.31.2] - 2026-11-20

### Changed

- `qvac-fabric` dependency bumped `11739.4.0` -> `11739.5.0`. No struct,
  exported signature, op, type or RPC protocol (117) change, so consumers on
  `^0.31.0` take this release without a rebuild.
- A sequence saved with another KV stream count now restores into its own
  stream, so a single-sequence state from a per-sequence cache loads into a
  `kv_unified` cache or after `n_seq_max` changes
  ([qvac-fabric-llm.cpp#553](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/553)).
  A whole-context restore still needs a matching stream count.
- `ggml_vec_index_build_ivf` trains its centroids with spherical e-means
  ([qvac-fabric-llm.cpp#543](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/543)):
  with `n_iter > 0` the centroids are unit length and the lists differ from
  0.31.1; `n_iter = 0` is unchanged.
- CUDA: row bias, GELU and layer norm fuse into the cuBLAS F16 matmul, plus a
  faster small batched matmul, strided copy and short-row softmax, each
  limited to the GPUs it was measured on
  ([qvac-fabric-llm.cpp#542](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/542)).
- Metal: few-row MMA kernels for q4_K, q6_K and iq4_nl/iq4_xs, and a chunked
  top-k for long rows
  ([qvac-fabric-llm.cpp#544](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/544)).

### Fixed

- A composite memory (iswa, msa, dsa, dsa-iswa, hybrid, hybrid-iswa, dsv4)
  that fails partway through a restore now drops the sequence from every part
  instead of leaving it half old and half new
  ([qvac-fabric-llm.cpp#556](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/556)).
- WebGPU sizes its flash-attention and MMVQ scratch for the largest small
  batch, so a graph reserved at `n_ubatch` no longer re-reserves for a later
  small batch
  ([qvac-fabric-llm.cpp#559](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/559)).

## [0.31.1] - 2026-11-18

### Fixed

- `@qvac/fabric-android-arm64` is built with the Android NDK compiler again
  ([#5847](https://github.com/tetherto/qvac/pull/5847)). 0.31.0 was built with
  the LLVM runtime clang from `cmake-toolchains` 2.4.0, which kept `assert()`
  and grew the package from 106 MB to 141 MB unpacked, and ggml's CPU backend
  ran up to ~20x slower on device. Same `qvac-fabric` `11739.4.0` source; the
  other platform packages are rebuilt unchanged.

## [0.31.0] - 2026-11-18

### Breaking

- `qvac-fabric` dependency bumped `11739.3.0#1` -> `11739.4.0`.
  `common_params_speculative_draft` gains `n_auto`, and
  `mtmd_helper_init_opt`, `mtmd_helper_video_init_params` and
  `mtmd_helper_bitmap_wrapper` gain decode-limit and status fields, so native
  consumers must rebuild against these headers. No op, type or RPC protocol
  numbers change.
- On a TurboVec index, `ggml_vec_index_build_ivf` now stores the rows in IVF
  list order. Prepared filters made before the build are refused,
  `ggml_vec_index_ids` reports the new order, and the next
  `ggml_vec_index_sync` rewrites the whole file.

### Added

- Opt-in WebGPU backend build for shared speech and LLM consumers using `VCPKG_MANIFEST_FEATURES=webgpu`.
- mtmd-helper decode limits (`max_audio_frames`, `max_image_pixels`,
  `max_frame_pixels`), all off by default, with the failure reason in
  `mtmd_helper_bitmap_wrapper.status`.
- Core ML FFN prefill for Qwen3.5 0.8B and 2B, with the FFN split picked
  automatically.

### Fixed

- OpenCL: uploads that convert on the device are serialized, GROUP_NORM
  normalizes every batch item (also on Metal), the fused GROUP_NORM+MUL+ADD
  path is fixed, and flash-attention query chunks above 4096 rows are offset
  correctly. On Android, OpenCL stays loaded when the Vulkan module is not.
- XDNA: the fused decode and the equal split work again for qwen35, and a
  model whose in-projection or `attn_output` the decode GEMV cannot read is
  sent to the host decode instead of failing.
- TurboVec IVF search scores far fewer blocks, now that each list is stored
  contiguously.

## [0.30.1] - 2026-11-16

### Fixed

- `qvac-fabric` dependency bumped `11739.3.0` -> `11739.3.0#1`: the same
  source, with the static symbol tables stripped from the Linux release backend
  modules (`libqvac-ggml-*.so`). The `@qvac/fabric-linux-x64` tarball shrinks
  by about 1.9 MB, back under npm's size limit. 0.30.0 reached npm only for
  android-arm64, darwin-arm64, darwin-x64, ios and linux-arm64 (linux-x64 was
  rejected with `E413 Payload Too Large`), so 0.30.1 is the first complete
  0.30 release and carries the 0.30.0 changes below.

## [0.30.0] - 2026-11-16

### Breaking

- `qvac-fabric` dependency bumped `11739.2.1` -> `11739.3.0`.
  `GGML_OP_ROPE_FLUX` is appended to `ggml_op`, so existing op and type
  numbers do not move. `common_params_speculative_draft` gains `n_short` and
  `long_cost` mid-struct, which shifts the `common_params` layout, so native
  consumers that use the `common` library must rebuild against these headers.
- The RPC protocol moves from 116 to 117, so RPC clients and
  `ggml-rpc-server` must move to this version together.

### Added

- `ggml_rope_flux`, the fused Flux RoPE from diffusion GGML, on CPU, Vulkan
  and Metal. CUDA declines it, so callers build the unfused RoPE there.
- Logical buffer-capacity queries `ggml_backend_buft_get_max_capacity` and
  `ggml_backend_get_max_buffer_capacity`, with a Vulkan provider. Without a
  provider they return the existing maximum buffer size.
- DSpine draft models, run with `--spec-type draft-dflash`. The draft ubatch
  must hold `-np * (--spec-draft-n-max + 1)` tokens, and the target head
  must not be repacked or row-split (`--no-repack`, no `-sm row`).
- `--spec-draft-n-short N` and `--spec-draft-long-cost R` for lattice
  drafters (DFlash2, DSpine, LiliCorr). N must be 0 or at least
  `--spec-draft-n-min`, and other drafters reject it.
- Metal `IM2COL_3D`, used by the Wan video models.
- OpenCL (Adreno) ops for the speech engines: `LEAKY_RELU`, `SIN`, `COS`,
  `ARGMAX`, `COL2IM_1D`, and BF16 and Q8_0 rows in `GET_ROWS`. Chatterbox,
  MOSS-Speech and ACE-Step no longer abort on these ops with the GPU on. The
  conv paths (im2col, tall F16 matmuls, weight upload transposes) are faster.

### Changed

- A DFlash or DSpark draft model, or an external MTP head, that does not match
  the model is now rejected before the fit with the reason (vocabulary, width,
  target layer or block size), instead of aborting on a ggml assert. The error
  text consumers see for a mismatched draft model changes.
- Vulkan caps each buffer at the smaller of `maxBufferSize` and
  `maxMemoryAllocationSize`: an op with a larger tensor goes to another
  backend, and a larger allocation fails with a warning.

### Fixed

- The RPC device no longer offers the ragged and deferred gated delta net ops.
  A Metal, Vulkan or OpenCL RPC server running qwen35 or qwen35moe layers no
  longer aborts on `SSM_CONV_RAGGED`, and a model with any RPC layer uses the
  equal split and ignores `LLAMA_GDN_DEFERRED`.
- The CPU AMX matmul no longer writes out of bounds with a batched `src1`.
- The CPU backend declines the `IM2COL_3D` inputs its kernel asserts on.

## [0.29.2] - 2026-11-13

### Fixed

- `qvac-fabric` dependency bumped `11739.2.0#1` -> `11739.2.1`, which adds one
  CPU backend fix (tetherto/qvac#5537): on Linux and Android, a CPU threadpool
  with a `cpumask` no longer pins the thread that calls into ggml. The worker
  threads ggml creates are still pinned, OpenMP workers only for the duration
  of a graph, and NUMA mode still pins every compute thread. The build recipe
  from 0.29.1 (CUDA K/V quant pairs, NVRTC fusion) is unchanged, and there is
  no API, ABI or RPC change.

## [0.29.1] - 2026-11-12

### Changed

- `qvac-fabric` dependency bumped `11739.2.0` -> `11739.2.0#1`: the same
  source, with two CUDA build changes from the port:
  - CUDA flash attention builds ggml's default K/V quant pairs instead of a
    pinned subset, which adds the `f8_e4m3` pairs. An FP8 KV cache
    (`cache-type-k/v = f8_e4m3`) now has a CUDA flash-attention kernel.
  - The Linux CUDA 13 modules (x64 and DGX Spark arm64) build with
    `GGML_CUDA_NVRTC_FUSION`, which fuses each graph's elementwise ops into
    NVRTC-generated kernels. The module now also needs `libnvrtc.so.13`
    beside cudart and cuBLAS; a host without it does not load the CUDA module
    and falls back to another backend. Generated kernels are cached under
    `~/.cache/ggml-nvrtc`, and `GGML_CUDA_NVRTC_FUSION=0` turns the pass off
    at run time. The Jetson (CUDA 12.6) and Windows modules are unchanged.

## [0.29.0] - 2026-11-11

### Breaking

- `qvac-fabric` dependency bumped `11739.1.1` -> `11739.2.0`.
  `GGML_TYPE_F8_E4M3` takes type 43 and the TurboQuant and PolarQuant KV-cache
  types move from 43-50 to 52-59, so native consumers must rebuild against
  these headers.
- The RPC protocol moves from 113 to 116 for the new type number and the four
  new ops, so RPC clients and `ggml-rpc-server` must move to this version
  together.

### Added

- FP8 E4M3 (`GGML_TYPE_F8_E4M3`, `LLAMA_FTYPE_MOSTLY_F8_E4M3`) for weights and
  the KV cache, with CUDA FP8 matmuls and flash attention. The FP8
  prompt-processing attention kernel is opt-in with `GGML_CUDA_FA_F8=1`.
- ConvRot ops for ComfyUI TensorWise I8 diffusion weights: `ggml_mul_mat_convrot`,
  `ggml_convrot`, `ggml_convrot_mul_mat` and `ggml_convrot_repack_q8_0`. F32
  matmuls honor `GGML_PREC_F32`.
- Ragged ubatches for the qwen35 and qwen35moe recurrent layers
  (`ggml_ssm_conv_ragged`, `ggml_gated_delta_net_ragged`, CPU and CUDA):
  sequences of different lengths share one ubatch. They are used with a
  unified KV cache, no speculative rollback, and devices that support the ops;
  `LLAMA_RS_RAGGED=0` turns them off.
- Graph-leaf APIs: `ggml_graph_leaf`, `ggml_graph_leafs`, `ggml_graph_n_leafs`
  and `ggml_graph_add_leaf`.

### Fixed

- Speculative drafts (DFlash, DSpark, EAGLE3) over several sequences mark
  every sampling chain as a graph output, so the chains no longer share
  buffers and one sequence's acceptance no longer collapses.
- With `GGML_CUDA_GRAPH_OPT=1`, CUDA keeps the tensors of concurrent branches
  allocated until they join, so attention results no longer depend on timing.
- XDNA flushes the K/V rows a state restore writes before the decode
  attention, repairs a lost first line of a bf16 GEMM block's output, and
  holds the compute lock in its support query.
- Under `tool_choice` required, the chat grammar accepts only a reasoning
  block before the tool call, so a model can no longer write prose until the
  context fills without calling. Continuing an assistant message that already
  holds content still works.

### Changed

- XDNA runs the fused decode by default for residual widths above 1024
  (Qwen3.5 2B, 4B and 9B; `GGML_XDNA_FUSED_WIDE=0` keeps the host decode), and
  can run the prefill GEMM and attention on one merged design with
  `GGML_XDNA_PFX=1`.
- Metal fuses more of the Qwen3.5 decode: the FFN norm, the q/k L2 norms, the
  conv state update and the gated delta net gates.
- qwen35, qwen35moe and qwen3next read their recurrent states in place, and
  `n_kv` is padded to at least 1/16 of the used cells once more than 4096
  cells are in use.

## [0.28.0] - 2026-11-08

### Breaking

- `qvac-fabric` dependency bumped `11739.0.0#1` -> `11739.1.1`. `common_params`
  gains four `coreml_ffn*` fields mid-struct, so native consumers that use the
  `common` library must rebuild against these headers. Core ML FFN itself is
  not built into this package.

### Fixed

- XDNA opens the NPU on first use instead of when devices are listed, contains
  every exception during setup and falls back to the CPU, no longer loads
  kernels from the working directory, and reports `MemAvailable` as free
  memory.
- OpenCL initializes before buffer-type queries, fixing a crash when a buffer
  type is queried before the backend, and keeps non-contiguous ADD inputs off
  the broadcast fast path.
- TurboQuant sign tables and `GGML_TQ_NORM_CORRECTION` initialize once,
  thread-safely, instead of racing on first use.
- mtmd keeps DeepSeek OCR SAM position tables in F32 when quantizing and
  reports projector memory under the device that holds it.
- Metal supports `DIAG_MASK_INF`.

### Added

- `ggml_backend_buft_get_buffer_alloc_size` returns the physical size of a
  buffer for a payload without allocating.
- `ggml_vec_index_load_with_flags` and `ggml_vec_index_from_bytes_with_flags`
  accept `GGML_VEC_INDEX_LOAD_TURBOVEC_STAGED_OFF`, which skips building the
  staged-search caches on load. Turning staged search off now frees the sign
  planes.

### Changed

- Metal few-row MMA mat-mul covers up to 64 rows for F32, Q4_0, Q8_0 and Q4_K
  (48 for F16 and Q5_K), speeding up concurrent speculative decoding.

## [0.27.0] - 2026-11-05

### Fixed

- Native builds use `qvac-fabric 11739.0.0#1` from the registry instead of a
  package-local overlay, so source and CI builds use the same port definition.
- CUDA and XDNA share a private ggml core compiled against libstdc++. CUDA
  retains static runtime linkage, while XDNA links the system runtime to match
  XRT.

### Added

- Linux x64 packages ship the AMD XDNA backend with its compiled NPU kernels
  and instruction stream beside the module. It requires system XRT 2.25 or
  newer; hosts without XRT can continue using the other backends. Building the
  kernels requires the pinned IRON toolchain but does not require NPU hardware.
- Build validation checks the XDNA kernel files, instruction stream and runtime
  dependencies alongside the existing checks for other backend modules.

## [0.26.0] - 2026-11-04

### Breaking

- `qvac-fabric` dependency bumped `11259.2.0#2` -> `11739.0.0`, a rebase onto
  upstream llama.cpp b11739. Native consumers must rebuild, and code using the
  `common` library needs source changes:
  - `common_batch_clear` and `common_batch_add` are removed.
  - `common_speculative_process()` takes a `common_batch`.
  - `common_chat_params::prompt` is a `common_chat_prompt`; call `.str()` for
    the string.
  - The RPC protocol major goes 112 -> 113, so RPC peers on 0.25.0 are not
    compatible.
- TurboVec moves to upstream turbovec 1.1.2: snapshots use its v8 container,
  dims up to 16384 are accepted, fresh indexes are not calibrated, and staged
  search is on by default. `ggml_vec_index_turbovec_calibrate`,
  `ggml_vec_index_turbovec_set_staged` and
  `ggml_vec_index_turbovec_is_calibrated` are new.

### Fixed

- mtmd keeps tiled image chunk geometry and rounds resizes like the reference
  implementation.
- Linux CUDA, Jetson and HIP backend modules no longer leave libstdc++ symbols
  undefined, so they load under hosts without libstdc++ in the global
  namespace (such as `bare-sidecar`) instead of silently falling back to the
  CPU. The CUDA modules link libstdc++ statically behind a version script, and
  HIP host code builds against the libc++ fabric ships (`qvac-fabric`
  `11259.2.0#2`).

### Added

- AMD XDNA NPU backend.
- Faster Metal flash-attention prefill for head size 256 with F16 K/V
  (Qwen3.5/3.8 full-attention layers).
- `flash_attn_ext_rows` for the unified KV cache, which makes multi-sequence
  decoding cheaper.
- The speech memory APIs and CPU graph planning are restored: memory accessors
  for contexts, allocators and schedulers, backend workspace queries and the CPU
  `ggml_graph_plan` registry procedure.

## [0.25.0] - 2026-10-28

### Breaking

- `qvac-fabric` dependency bumped `11259.1.0` -> `11259.2.0`. The `common`
  structs change layout, so native consumers must be rebuilt against this
  release (no source changes needed):
  - `common_params` gains `coreml_max_inflight` and `coreml_model` in the
    embedding section.
  - `common_chat_msg` gains `extra_json`.
  - The ggml op list and the RPC protocol (112) are unchanged, so RPC peers on
    0.24.0 stay compatible.

### Fixed

- The PNG decoder bounds its zlib output to the size the image header
  declares, so a tiny image with a large deflate stream no longer makes mtmd
  allocate gigabytes.
- The RPC server drops its cached graphs when a buffer is freed, keeping its
  graph cache in step with the client.
- CUDA: bitonic argsort handles rows wider than one block, the CCCL version
  guard no longer breaks on a major version rollover, and CUB `DeviceTopK` is
  used only from CCCL 3.4.3, which fixes its race condition.

### Added

- DeepSeek V4.1 Flash support, including its chat template's extra message keys.
- `llama_supports_coreml` and `llama_set_coreml_model` for an optional Core ML
  EmbeddingGemma 2 sidecar. This package does not build Core ML support, so
  `llama_supports_coreml` returns `false`.

### Changed

- CUDA `TOP_K` picks bitonic sort, radix select or `DeviceTopK` by row shape,
  so many long rows no longer take one launch per row.

## [0.24.0] - 2026-10-26

### Breaking

- The RPC protocol major goes 111 -> 112: two ops join the ggml op enum
  (`GGML_OP_COUNT` 125 -> 127). A `ggml-rpc-server` and its RPC client must
  both run this fabric; a 111 peer refuses the connection.

### Changed

- `qvac-fabric` dependency bumped `11259.0.1` -> `11259.1.0`. No `llama.h`,
  `common/` or `mtmd` header changes; native consumers rebuild against the new
  ggml op enum without source changes.

### Added

- Deferred gated delta net state commit for speculative decoding on Qwen3.5 and
  Qwen3.5-MoE, opt-in with `LLAMA_GDN_DEFERRED=1`, with CPU, CUDA, Vulkan and
  Metal kernels. The base state is replayed from the rows a draft kept instead
  of a state snapshot per draft token. New ggml APIs
  `ggml_gated_delta_net_deferred`, `ggml_gated_delta_net_rec_size` and
  `ggml_gdn_conv_deferred`. Ignored on devices without the deferred ops, and
  disabled on MUSA.
- Hexagon speech kernels (convolution, layout, activation, matmul, attention and
  `GET_ROWS` paths). This package does not build the Hexagon backend.

## [0.23.1] - 2026-10-24

### Fixed

- Fit: a draft model that borrows tensors from the target is measured next to
  it and sized at the target's context. A borrowed tensor of a different width
  fails the fit and context creation with an error instead of a ggml assert.

### Changed

- `qvac-fabric` dependency bumped `11259.0.0` -> `11259.0.1`. No API removals;
  native consumers do not need source changes.
- Backend modules loaded under `GGML_BACKEND_DL` (CUDA, Vulkan, CPU variants)
  forward their logs to the process logger, so `ggml_log_set` /
  `llama_log_set` verbosity applies to them instead of every level going to
  stderr.
- Faster Metal decode: few-row MMA mat-mul for the remaining quant types, a
  faster MXFP4 mat-vec, fused `RMS_NORM`+`MUL` and residual `ADD` into
  single-row Q4_0/MXFP4 mat-vecs, fused per-head `RMS_NORM`+`MUL`+`ROPE`
  (+ K-cache `SET_ROWS`), and full-threadgroup unary/binary/GLU launches.

### Added

- OpenCL kernels for the speech ops `GRU`, `ZERO_UPSAMPLE`, `CHANNEL_SHUFFLE`,
  `AFFINE_PRELU` and `SNAKE`.
- `common_get_extra_device_memory_data` in `common/fit.h`, reporting the device
  memory of a fit's extra (draft) model.

## [0.23.0] - 2026-10-20

### Breaking

- `qvac-fabric` dependency bumped `11018.2.0` -> `11259.0.0`, a rebase onto
  upstream llama.cpp b11259. The native API changes, so native consumers must
  be rebuilt against this release:
  - `mtmd_helper_post_decode_callback` takes a
    `const mtmd_helper_embd_batch *` instead of a `llama_batch`.
  - `llama_opt_params` gains `flash_attn`, default `false`: flash attention
    during training is opt-in.
  - In `common.h`, `common_params::hostname` becomes `hostnames`, the
    `fs_get_*` helpers return `std::filesystem::path`,
    `fs_create_directory_with_parents` and `string_from(ctx, llama_batch)` are
    removed, and `string_split<T>` throws on a value it cannot parse.
  - The ggml op list and the RPC protocol (111) are unchanged, so RPC peers on
    0.22.0 stay compatible.

### Fixed

- CUDA: a ubatch without outputs no longer drops a node from the MoE graph, so
  the scheduler no longer re-reserves the compute buffer at that ubatch's size.
  With `GGML_SCHED_DEBUG_REALLOC=1` the next larger ubatch aborted.

### Changed

- `llama_decode` and `llama_encode` go through upstream's batch layer. A batch
  may mix token and embedding rows on default contexts, and an embedding batch
  with the wrong row width returns `-1`.
- LoRA weights stay on the CPU, with a warning, when the GPU backend cannot run
  `OPT_STEP_ADAMW` and `OPT_STEP_SGD`.
- Faster Adreno OpenCL small-batch and decode paths: small-batch matmuls,
  multi-column K-quant GEMVs, a PQ2_0 mat-vec, and GDN verify batches.
- Faster Vulkan and HIP prefill on Strix Halo, including flash attention.

### Added

- Vulkan shaders for the speech ops `CONV_1D_DW_DIRECT`, `NORM_CHANNEL`,
  `SCALE_RESIDUAL`, `BIAS_GELU`, `PAD_REPLICATE_1D`, `GRU`, `ZERO_UPSAMPLE`,
  `CHANNEL_SHUFFLE`, `AFFINE_PRELU`, `SNAKE`, `LSTM_CELL`, `TDT_STEP` and
  `SIGLU`.
- Metal kernels for `CONV_1D_DW_DIRECT`, `NORM_CHANNEL`, `SCALE_RESIDUAL`,
  `BIAS_GELU`, `PAD_REPLICATE_1D`, `LSTM_CELL`, `TDT_STEP` and `SIGLU`.
- Flash-attention backward on Vulkan and CUDA.
- The `llama_batch_ext_*` batch API with `llama_process`, plus
  `llama_get_causal_attn` and `llama_adapter_lora_init_from_file_ptr`.
- EmbeddingGemma 2 (`gemma-embedding2`) models and the Ling3-VL vision
  projector.

## [0.22.0] - 2026-10-14

### Breaking

- `qvac-fabric` dependency bumped `11018.1.0#1` -> `11018.2.0`, which changes
  the native ABI and the RPC wire protocol:
  - `GGML_MAX_NAME` is 128 (was 64), and `ggml_tensor::name` is an inline
    array, so native consumers must be rebuilt against this release.
  - The RPC protocol moves 109 -> 111. RPC clients and servers from earlier
    releases fail the handshake.
  - 13 new ggml ops shift `GGML_OP_COUNT` and `GGML_GLU_OP_COUNT`.

### Fixed

- Tensor names longer than 63 characters (ACE-Step DiT) load instead of being
  truncated or rejected.
- On Linux the RPC backend loads on hosts without libibverbs and uses TCP;
  it previously failed to load even for TCP-only use.
- The RPC server rejects a malformed endpoint port instead of binding a
  different one (`:65536`, `:-1` and `:50052abc` bound 0, 65535 and 50052).

### Added

- `ggml_backend_rpc_server_get_port()` reports the port a server bound, and
  `ggml_backend_rpc_rdma_supported()` reports whether new connections will
  try RDMA.
- ggml ops `CONV_1D_DW_DIRECT`, `NORM_CHANNEL`, `SCALE_RESIDUAL`, `BIAS_GELU`,
  `PAD_REPLICATE_1D`, `GRU`, `ZERO_UPSAMPLE`, `CHANNEL_SHUFFLE`,
  `AFFINE_PRELU`, `SNAKE`, `LSTM_CELL`, `TDT_STEP` and the `SIGLU` GLU op
  (CPU implementations).
- `common_fit_params_measured()` returns the measured memory of the fitted
  parameters.

## [0.21.1] - 2026-10-14

### Fixed

- On macOS and iOS the runtime no longer re-exports the `js_*` functions its
  JS binding imports from the host. 0.21.0 re-exported them with a flat
  lookup, so a consumer linked against it bound them to the runtime, and dyld
  failed to load that consumer (`re-export ordinal -2 ... out of range for
  _js_create_function`). Consumers built against 0.21.0 must be rebuilt.

## [0.21.0] - 2026-10-14

### Breaking

- `binding.js` is now just `module.exports = require('#host-addon')`, so
  `bare-pack` can follow it. The Bare module lexer only sees literal
  specifiers, so the old loader's computed `require.addon()` calls left the
  runtime out of every bundle. Each supported host maps to exactly one
  platform package, with no fallback. A host whose platform package is not
  installed fails at bundle time, and at require time names the package to
  install. `addon-unavailable.js` now covers only unsupported hosts.
- Platform packages are now ordinary addons. `@qvac/fabric-<suffix>` has
  `addon: true` and a `require.addon()` entry, and carries
  `prebuilds/<host>/qvac__fabric-<suffix>.bare` with the ggml backends in
  `prebuilds/<host>/qvac__fabric-<suffix>/`. The inner `addon/` package is
  gone. Every iOS host shares the `ios` suffix. The module's SONAME is
  `qvac__fabric-<suffix>@<major>.bare`, so a consumer's `DT_NEEDED` names
  its platform package and bare-link rewrites it like any other addon
  dependency.
- `@qvac/fabric/backends` is removed. Fabric locates its own backends:
  `qvac_fabric_load_backends()` (new in `qvac-fabric.h`) loads them once per
  process from `$QVAC_FABRIC_BACKENDS_DIR`, else
  `qvac__fabric-<suffix>/` beside the loaded runtime, else the runtime's own
  directory (where bare-link flattens them in a mobile app).
  `qvac_fabric_backends_dir()` reports the directory it picked, and the JS
  binding exposes both as `backendsDir()` and `loadBackends()`. The
  `BACKENDS_SUBDIR` define and `qvac_addon_finalize(... SUBDIR ...)` are gone;
  consumers call `qvac_fabric_load_backends()` unless a `backendsDir` was
  passed explicitly.
- Consumers must declare the platform packages themselves:
  - the desktop ones as `optionalDependencies`;
  - `@qvac/fabric-android-arm64` and `@qvac/fabric-ios` as optional
    `peerDependencies`;
  - the mobile ones also as exact-pinned `devDependencies` when the consumer
    cross-builds.

  bare-link resolves `DT_NEEDED` replacements only from a package's own
  dependencies.
- A source-built fabric no longer serves its own `prebuilds/<host>`. Run
  `npm run link:platform` to expose the build as
  `node_modules/@qvac/fabric-<suffix>` inside the package. The CMake template
  resolves the platform package only, and requires `@qvac/fabric` >= 0.21.
- Package names are now part of the native ABI (the `.bare` name is the
  mangled package name). A renamed GitHub Packages dev build
  (`@tetherto/fabric-mono`) is an unsliced archive for CI to assemble
  platform packages from, not a runnable install.

### Changed

- The CI fabric overlay links the overlaid build's platform packages into
  each overlaid meta, so consumers build and run against the PR's runtime.
- Mobile CI installs or assembles the platform packages
  (`install-platform-packages.mjs`) instead of overlaying prebuilds into the
  meta package.

### Notes

- On Linux, desktop `bare-link` needs to keep the `vn_file` of a
  `DT_VERNEED` it rewrites: fabric's exports carry the named version node
  `QVAC_FABRIC_ABI_1`. Android uses an anonymous node and is unaffected.
- pnpm consumers that run `bare-pack` need `nodeLinker: hoisted`.

## [0.20.3] - 2026-10-09

### Changed

- `qvac-fabric` dependency bumped `11018.0.0#2` -> `11018.1.0#1`, with the same
  port build options as `11018.0.0#2`, including its CUDA architecture lists:
  - Fixed a Vulkan `TOP_K` hang (device lost) on rows that are all or mostly
    `+inf` or NaN, which an MTP draft context's top-k sampler hits when its
    logits are NaN, and wrong results for `k = 1` on negative values.
  - Fixed an OpenCL abort (`CL_INVALID_KERNEL`) in argsort when a backend user
    such as the RPC server runs it before `supports_op`.
  - `stb_image.h` is installed with the exported stb target, so consumers that
    check image headers before mtmd decodes them use the same parser as
    `mtmd-helper`.
  - Faster Metal decode and speculative verify for Ternary Bonsai 2 (`PQ2_0`)
    weights, and faster Metal flash attention for few-row and GQA decode.
  - Added a CPU flash-attention backward, `ggml_flash_attn_ext_back()`.

### Removed

- The unused `ggml_flash_attn_back()` is removed, and `GGML_OP_FLASH_ATTN_BACK`
  is renamed `GGML_OP_FLASH_ATTN_EXT_BACK` at the same enum position. Native
  code naming either must adapt; no in-tree consumer does.

## [0.20.2] - 2026-10-08

Supersedes 0.20.1, whose publish stopped at `@qvac/fabric-linux-arm64` (npm
`413 Payload Too Large`). `@qvac/fabric` 0.20.1 was never published, so no
release uses the platform packages that 0.20.1 did publish.

### Changed

- `qvac-fabric` dependency bumped `11018.0.0#1` -> `11018.0.0#2`, which narrows
  the CUDA architectures so every platform package fits npm's size limit. Same
  fabric source (`v11018.0.0`); no API change for this package.
  - linux-x64 and win32-x64: the CUDA 13 module covers sm_75 (PTX),
    sm_80/86/89, sm_90 (PTX) and sm_120a. It drops the DGX Spark arch, which
    is arm64 only, and the sm_80 PTX, which no x64 GPU selects. Every x64 GPU
    0.20.1 covered is still covered.
  - linux-arm64: the CUDA 13 module is built for DGX Spark (GB10, sm_121a)
    only. Other arm64 NVIDIA GPUs, such as Grace Hopper and Grace Blackwell
    servers, skip it and use Vulkan or CPU.
  - linux-arm64 also ships the CUDA 12 Jetson Orin module
    (`libqvac-ggml-cuda-jetson.so`, sm_87), now with compressed kernels (141 to
    52 MB). The release build enables `QVAC_CUDA_JETSON`, so the published
    package carries it, unlike the 0.20.1 note below says.

## [0.20.1] - 2026-10-08

### Added

- CUDA backend in the linux-x64 (`libqvac-ggml-cuda.so`) and win32-x64 builds,
  via `qvac-fabric[cuda-backend]` (`11018.0.0` -> `11018.0.0#1`). On Linux it
  loads alongside Vulkan, and a host without an NVIDIA driver skips it and
  falls back to Vulkan or CPU. No API change for this package.
- An opt-in `cuda-jetson` feature (`QVAC_CUDA_JETSON`) that builds the CUDA 12
  Jetson module for linux-arm64. Off by default, so the published linux-arm64
  package does not carry it.

## [0.20.0] - 2026-10-06

### Changed

- `qvac-fabric` dependency bumped `10549.5.0` -> `11018.0.0`, the rebase onto
  upstream llama.cpp b11018:
  - `common_fit_params` takes an extra-model argument, the common headers use
    `common_json` instead of `nlohmann::ordered_json`, and the mtmd bitmap
    helpers take an options argument. Native consumers must adapt.
  - The `--mmap`, `--no-mmap` and `--direct-io` argument-parser flags are gone;
    the load mode replaces them.
  - RPC servers keep backend tensor extras.

## [0.19.1] - 2026-10-07

### Changed

- `qvac-fabric` dependency bumped `10549.5.0` -> `10549.5.3`. No API change for
  this package:
  - Fixed an OpenCL abort (`CL_INVALID_KERNEL`) in argsort when a backend user
    such as the RPC server runs it before `supports_op`, which broke MoE expert
    selection behind an RPC server.
  - The RPC server keeps backend tensor extras, so OpenCL works behind an RPC
    server.
  - Fixed the `ggml-cpu` build with clang-cl.
  - Added Laya decision model support.

## [0.19.0] - 2026-09-30

### Changed

- `qvac-fabric` dependency bumped `10549.4.0` -> `10549.5.0`:
  - Fixed CUDA fusion when cached weights overlap its inputs.
  - Fixed Metal matmul GLU fusion when its output overlaps its inputs.
  - Automatic MoE expert caching is now on by default only for CUDA. Other
    backends except OpenCL opt in with `moe-cache-mib: auto`, so MoE fit
    projections and loads on Metal and Vulkan no longer include an expert
    cache by default.
  - `common_fit_params` gains a defaulted `moe_cache_auto_explicit`
    parameter. Direct calls still compile; code that takes the function's
    address as a fixed-signature callable must adapt.
  - Idle RPC RDMA and tensor-dispatch threads now sleep instead of spinning.
  - Added GLM-5.3-Flash support and tensor-parallel execution for GLM-5
    Next, which now also keeps its k-pool history across sequence edits and
    rejects invalid metadata at load.

## [0.18.1] - 2026-09-29

### Added

- Linux platform packages now ship the RPC backend with RDMA auto-negotiation
  and TCP fallback. Building requires `libibverbs-dev`, and RDMA use requires
  the provider package for the host's hardware.

### Changed

- The Linux RPC backend now links `libibverbs.so.1` (`libibverbs1` on
  Debian/Ubuntu), so hosts that use RPC must provide it even when connections
  fall back to TCP. Without it the RPC backend is skipped at load time and
  consumers report no RPC backend. Other backends are unaffected.

## [0.18.0] - 2026-09-28

### Breaking

- The runtime ships in per-platform packages. `@qvac/fabric` keeps the loader,
  headers and CMake config, and each host's `qvac__fabric.bare` and ggml
  backends move to `@qvac/fabric-<host>/addon/prebuilds/<host>/`. The desktop
  packages (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`,
  `win32-x64`) are version-locked `optionalDependencies`. Yarn v1 and
  `--omit=optional` installs no longer get a runtime and fail at require time
  with an error naming the missing package.
- Mobile applications must add `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` as a direct dependency pinned to the exact `@qvac/fabric`
  version. Cross-built targets are never selected by `os`/`cpu` filters.
- Consumer addons can no longer find the runtime or backends at
  `@qvac/fabric/prebuilds/<host>`. Link through the CMake template's
  `qvac_addon_use_fabric()` or `qvac_addon_fabric_layout()`, and take the
  backends root from `@qvac/fabric/backends`. Configure now fails, naming the
  package to install, when no runtime for the target is installed.
- Consumer addons that build Android or iOS prebuilds must add
  `@qvac/fabric-android-arm64` and `@qvac/fabric-ios` to `devDependencies`,
  pinned to the exact `@qvac/fabric` version, to link against them.

### Added

- `@qvac/fabric/backends` exports `resolveBackendsDir()`, which returns the
  directory the native side appends `<host>/qvac__fabric` to, or `null` in a
  packed mobile bundle.
- The loader selects the runtime through a `#host-addon` imports map, so
  `bare-pack --host` bundles the target's platform package, and the SDK Expo
  plugin and `qvac verify prebuilds` handle fabric like the other split addons.

### Changed

- A runtime in `@qvac/fabric/prebuilds/<host>` (source builds, linked
  workspaces, the CI overlay) wins over the platform package everywhere the
  runtime is resolved.
- GitHub Packages dev builds stay a single package carrying every host.

## [0.17.1] - 2026-09-26

### Changed

- `qvac-fabric` dependency bumped `10549.3.0` -> `10549.4.0`:
  - Fixed a scheduler re-reserve on every causal-attention toggle.
  - Fixed WebGPU normalization and copy dispatches that exceeded the
    dispatch limit on large tensors.
  - Added Ternary Bonsai model support on CPU, Metal, CUDA and Vulkan.
  - Added chunked GDN prefill for CUDA/HIP (CUTLASS tensorized MMA) and a
    SIMD-group GDN prefill for Metal.
  - Added fused BF16 NVFP4 MLP prefill for CUDA.

### Fixed

- Windows builds now ship the ggml backend modules
  (`prebuilds/win32-x64/qvac__fabric/*.dll`) next to the runtime. Since the
  `10549.3.0` port, Windows builds the CPU variants and GPU backends as
  runtime-loaded modules, and `0.17.0` staged them only for Android and Linux,
  so a Windows consumer registered no backend and every model load failed with
  `no backends are loaded`.

## [0.17.0] - 2026-09-23

### Changed

- `qvac-fabric` dependency bumped `10549.1.0` -> `10549.3.0`:
  - Fixed MTP pending-state position persistence.
  - Added managed RPC server lifecycle APIs with safe socket shutdown and
    network-resource cleanup.
  - Reduced distributed RPC model loading time with weight-only caching,
    direct I/O, parallel reads, and bounded upload queues.
  - Fixed fit cleanup and parameter reporting while preserving caller
    settings.
  - Fixed Windows dynamic backend module loading and restricted DLL search
    paths.
  - Added CUDA CUTLASS block-scaled prefill and decode optimizations for FP4
    weights.

### Removed

- The CMake package config no longer publishes `QVAC_FABRIC_ABI_VERSION` or
  `QVAC_FABRIC_OWNS_CXX_RUNTIME`. Both described the platform they were
  configured for, and the config is not per-platform: it installs to
  `share/qvac-fabric/cmake`, which every prebuild leg writes, and the artifact
  merge keeps one copy in the published package. So the pair described whichever
  leg finished last — `ON` from either Linux leg, `OFF` from Android, empty from
  darwin, iOS or win32 — and a consumer had no way to tell a value meant for it
  from one that was not. `0.16.0` shipped `ON` by that ordering rather than by
  construction, and `0.16.1` still published them.

  Consumers asserting the pin read the node, and whether this build exports a
  runtime to pin to at all, out of the `.bare` for their own triplet instead;
  `__cxa_throw` is either defined there under a version node or it is not. The
  in-tree addon template moved to that before this removal, so nothing in the
  repository reads either variable. `QVAC_FABRIC_ABI_VERSION` remains as a build
  variable, stamped onto the version node so the name and the script cannot
  drift.

## [0.16.1] - 2026-09-17

### Fixed

- The Android build exports an anonymous ELF version node again, as it did
  through 0.15.0. 0.16.0 named the node for every ELF target, which left every
  consumer unable to load on Android: the addon fails its `dlopen` and `bare`
  reports `ADDON_NOT_FOUND: Cannot find addon '.'` from the addon's
  `binding.js`, before any model work. Desktop was unaffected.

  The name exists so a consumer records a `DT_VERNEED` that the host's
  `libstdc++` cannot satisfy, which is what keeps it from answering for the C++
  ABI this module exports. Only the Linux link that embeds libc++ exports that
  ABI — Android links `libc++_shared.so` and the ASan build links
  `libc++.so.1` — so on Android the `DT_VERNEED` guarded an export set that
  does not exist and only cost the load. The name now follows the same
  condition as the ABI block it protects, and `symbols.map` ships the node
  anonymous. The export surface and its `local: *;` narrowing are unchanged on
  every platform.

  Not a gap in bionic's symbol versioning, which has been there since API 23.
  It resolves a version need through the `DT_SONAME` of the dependency that
  declares it, and on device an addon's fabric dependency is not a file at all:
  the APK stages it under another name, and the dependency resolves only
  because `bare` has already loaded it. Either bionic finds no dependency
  matching the `verneed` and fails the `dlopen`, or it finds no such version
  there and demotes the requirement to unversioned definitions, which every
  export carries a version for under a named node. Both end in a failed
  `dlopen`, and `bare` discards the `dlerror` that would distinguish them, so
  what is established is narrower: the node's name is the only ELF difference
  between a consumer that loads and one that does not.

  Consumers must be rebuilt to pick this up: an Android binary built against
  0.16.0 carries versioned imports of `QVAC_FABRIC_ABI_1` and keeps failing to
  load. Linux binaries built against 0.16.0 are unaffected and keep working,
  since the node and its name are unchanged there.

## [0.16.0] - 2026-09-16

### Changed

- On Linux every export now carries the named ELF version node
  `QVAC_FABRIC_ABI_1` instead of an anonymous one. That is what actually makes a
  consumer import the C++ runtime from this module.

  0.15.0 exported the runtime, but nothing reached it. The `bare` executable
  links GNU `libstdc++.so.6`, so a second complete C++ runtime sits in the
  process' **global** lookup scope, which the dynamic linker searches before a
  `dlopen`'d module's own `DT_NEEDED` chain. A consumer linked with
  `-nostdlib++` therefore took `__cxa_throw`, `__gxx_personality_v0` and the
  `std::` typeinfo objects from libstdc++, and only the libc++-only names from
  here. `std::exception_ptr` split down that seam — `std::current_exception`
  binding to libstdc++ and `std::rethrow_exception` to this module's libc++,
  which re-raises the exception stamped `CLNGC++`, where GNU's personality
  routine may only match `catch (...)`. Every native error out of a consumer's
  load path still reached JS as `INTERNAL_ERROR` / `"Unknown error"` on Linux,
  which is the symptom 0.15.0 set out to fix.

  A named node makes the linker record a `DT_VERNEED` in every consumer that
  libstdc++ cannot satisfy, since it does not define that version. The node
  covers the whole export surface rather than only the C++ ABI: an anonymous
  version node cannot coexist with a named one, and the spliced ABI block has to
  stay inside the same `global:` list to keep its precedence over `local: *;`.
  It pins this module's own internal references too, which were being interposed
  the same way.

  The CMake package config now publishes `QVAC_FABRIC_ABI_VERSION` and
  `QVAC_FABRIC_OWNS_CXX_RUNTIME`, so a consumer's build can assert it pinned the
  runtime instead of trusting its link line, and can tell a deliberately shared
  libc++ (Android, the ASan build) from a fabric too old to pin at all.

  **Consumers must be rebuilt against this release.** This is a **minor** for
  that reason rather than for surface growth: a mixed pairing is *worse* than
  the old one and fails silently. Pinning this module's internal references
  removes the accident that both sides previously resolved the runtime from
  libstdc++ and so agreed on one, while a consumer that is not rebuilt keeps
  using libstdc++ — measured, a direct throw from here that used to be catchable
  by type stops matching. It still loads, because an unversioned reference binds
  to a default-versioned definition. On `0.x` a caret range locks the minor, so
  `^0.15.0` is what keeps already-published consumers away from it; a patch
  would reach them and degrade them. The in-tree consumers hold `^0.15.0` until
  this release is on npm and then move together, the same ordering the 0.15.0
  floor followed: their CI installs each package standalone, so a range naming
  an unpublished version fails to resolve. Until they move,
  `linkWorkspacePackages` no longer links the workspace copy into them, since
  `0.16.0` does not satisfy `^0.15.0`.

  The node name is part of the Linux ABI: renaming it is a rebuild of every
  consumer. Android is the other ELF target sharing `symbols.map` and exports
  the same set, now version-stamped, but its consumers share `libc++_shared.so`
  instead of importing the runtime from here, so they are unaffected; Darwin,
  iOS and Windows use no version script and are untouched. Rationale,
  alternatives and measurements:
  `arch/qips/linux-fabric-libcxx-ownership.md`.

## [0.15.0] - 2026-09-15

### Changed

- On Linux the module now exports the Itanium C++ ABI and the libc++ surface
  built into it — `__cxa_*`, `__dynamic_cast`, `_Unwind_*`,
  `__gxx_personality_v0`, the typeinfo / vtable objects (`_ZT*`), `operator new`
  / `operator delete`, and the standard library's out-of-line members and
  template instantiations (`_ZNSt*`, `_ZSt*` and friends) — so it is the one C++
  runtime for every in-process consumer that `DT_NEEDED`s
  `qvac__fabric@0.bare`. It still embeds libc++ statically, so the prebuild
  stays self-contained: no host `libc++.so.1`, no new `DT_NEEDED`.

  libc++ is now whole-archived instead of arriving via `-static-libstdc++`.
  That is required rather than tidy, and for the same reason ggml is
  whole-archived: `-static-libstdc++` pulls in only the archive members llama,
  ggml and common happen to reference, and a version script filters symbols
  that are already present rather than pulling members in. Exporting an
  incomplete runtime would leave consumers unable to resolve the rest of it.

  Consumers previously statically linked a second libc++ of their own. Two
  copies in one process means two copies of every `std::` typeinfo, and RTTI
  matches typeinfo by *address*, so an exception thrown by libcommon in here
  matched no `catch (const std::exception&)` in the addon. Argument-validation
  errors unwound past the addon's handler and surfaced to JS as
  `INTERNAL_ERROR` / `"Unknown error"` instead of llama's message — on Linux
  only, since macOS and Windows already share one runtime with their consumers.

  Only the Linux module is affected. Android keeps `ANDROID_STL=c++_shared`, so
  it already shares one runtime with its consumers through `libc++_shared.so`
  and exports exactly what it did before; Darwin, iOS and Windows are untouched.

  This is a **minor** for the same reason 0.9.0 and 0.12.0 were: it widens the
  exported surface. It also makes the Linux runtime and its consumers a
  lockstep pair — an addon linked with `-nostdlib++`
  (`qvac_addon_import_fabric_cxx_runtime`) requires a fabric from this release
  or later, and must not be mixed with an older one. Rationale and the
  alternatives considered: `arch/qips/linux-fabric-libcxx-ownership.md`
  ([#4468](https://github.com/tetherto/qvac/pull/4468)).

## [0.14.0] - 2026-09-15

### Changed

- `qvac-fabric` dependency bumped `10549.0.0#1` -> `10549.1.0`. No API change for this package; the runtime it carries changes as follows since `v10549.0.0`:
  - Fixed an out-of-bounds tensor write in the MoE copy path. The used-expert scan ran unbounded, so a ubatch whose `ids` tensor had zero rows read past its own bitset and aborted on `GGML_ASSERT(offset <= nbytes ...)`. Reached with the persistent MoE expert cache — on by default under `--fit` — at `-c 65536` and above ([#260](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/260)).
  - Fixed uninitialized ggml views after oversized MoE cache banks and context tensors ([#263](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/263)).
  - `mtmd` callers can now skip the projector's audio encoder, loading a combined projector vision-only ([#261](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/261)).
  - Native MTP shares compute buffers and synchronizes draft catch-up before the target runs, now also on Vulkan and Metal and preserved across scheduler rebuilds ([#253](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/253)).
  - qwen4exp correctness backports: `seq_cp`, block position keying, mtmd input, a CUDA abort, KV-unified NaN collapse, and indexer-cache `ext.x`/`ext.y` restore on state reload. Tensor parallelism is enabled and `-sm tensor` is now declared unsupported for the arch rather than skipped from the test ([#255](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/255)).

## [0.13.1] - 2026-09-14

### Changed

- `qvac-fabric` dependency bumped `10549.0.0` -> `10549.0.0#1` (`LLAMA_OPENSSL=OFF`, so native prebuilds do not link OpenSSL; no API change for this package).
- Android builds no longer link `libvulkan.so` into `qvac__fabric.bare`. The port is built with `GGML_BACKEND_DL`, so the Vulkan backend is a separate dlopen'd module and the carrier module references no Vulkan symbol; the direct link only added a `DT_NEEDED` the loader had to satisfy before the module could load, and made the Vulkan SDK a hard configure-time requirement for Android builds. Vulkan acceleration is unaffected — it still arrives via the staged backend module.

## [0.13.0] - 2026-09-10

### Changed

- `qvac-fabric` dependency bumped `10297.1.2` -> `10549.0.0` (upstream llama.cpp b10549). Includes a fix that annotates the `ggml_vec_index_*` C API with default visibility, so those symbols stay exportable from this runtime under the library's hidden visibility preset; no API change for this package.

## [0.12.0] - 2026-09-08

### Added

- ggml vector-index API (`ggml_vec_index_*`) in the shared runtime, via the
  `qvac-fabric[vector-index]` feature. `@qvac/embed-llamacpp` is the only
  consumer of this API and was the last blocker to migrating it off its own
  `qvac-fabric` vcpkg build: it requested the feature per-consumer, so a
  fabric-based embed had nowhere to resolve `ggml_vec_index_*` from. The header
  (`ggml-vector-index.h`) ships with the rest of the include tree, and the
  existing `ggml_*` allow-list in `symbols.map` / `exports.txt` / the Windows
  `.def` generator already covers the symbol names, so no export surface had to
  be enumerated by hand.

  The library is whole-archived into `qvac__fabric.bare` on ELF/Mach-O targets.
  This is required rather than incidental: no llama or ggml code calls
  `ggml_vec_index_*`, so a plain link pulls in none of those archive members and
  the version script would filter an empty set. Windows needs no whole-archive
  equivalent — entries in the generated `.def` act as references that pull the
  members in — but the archive must still be on the link line, because unlike
  `ggml-base` it is not a dependency of llama.

  Released as a **minor** for the same reason 0.9.0 was: this widens the
  runtime's exported API surface. Consumers pinned to `^0.10.0` or `^0.11.0` do
  not pick it up automatically and adopt it by widening their range.

## [0.11.0] - 2026-09-08

### Changed

- `qvac-fabric` dependency bumped `10297.1.1` -> `10297.1.2` (mtmd temporal merge is now opt-in per bitmap, so two adjacent equal-size still images are no longer fused into a video chunk and `clip_encode` no longer aborts with an output buffer size mismatch; no API change for this package).

  Released as a **minor**, consistent with `@qvac/embed-llamacpp` 0.39.0 and `@qvac/llm-llamacpp` 0.51.0 in the same release. `@qvac/model-fit`, `@qvac/ocr-ggml`, `@qvac/translation-nmtcpp`, `@qvac/vla-ggml` and `@qvac/classification-ggml` pin `"@qvac/fabric": "^0.10.0"`, which on a `0.x` version resolves `>=0.10.0 <0.11.0`, so they adopt this release deliberately by widening their range rather than automatically.

## [0.10.0] - 2026-08-29

### Changed

- `qvac-fabric` dependency bumped `10297.0.0` -> `10297.1.1` (MTP drafter, pipeline-parallel ACCEL fix, Metal optimisations, Qwen4-Next support and fit host-memory budgeting, plus the Qwen4-Next perf follow-ups and the Vulkan top-k radix-select shader; no API change for this package).

## [0.9.0] - 2026-08-25

### Added

- ROCm/HIP compute backend (`libqvac-ggml-hip.so`, gfx1151 / Strix Halo) in the
  linux-x64 prebuild, via the `qvac-fabric[hip-backend]` feature. It ships as a
  `GGML_BACKEND_DL` module under `prebuilds/linux-x64/qvac__fabric/` alongside
  Vulkan, so every consumer of the shared runtime can select it — previously the
  feature was requested per-consumer by `@qvac/vla-ggml`, which no longer builds
  its own ggml. At **runtime** this is fail-safe: the DL loader skips the module
  on non-AMD hosts and falls back to Vulkan/CPU. At **build time** it is not —
  the `hip` port is deterministic and hard-fails when no ROCm SDK is found,
  because a host-dependent skip would let the vcpkg binary cache conflate a
  no-HIP build with a real HIP build under an identical ABI hash. Building
  `packages/fabric` for linux-x64 therefore requires a ROCm/TheRock install,
  located via `ROCM_PATH` or `/opt/rocm`. Other platforms are unaffected — the
  `hip` dependency is gated on `linux & x64`.

### Changed

- Linux-x64 CI installs the ROCm SDK (`include-rocm` / `include-rocm-sdk`,
  landed in #4132). That is mandatory once this package requests `hip-backend`:
  without it `cpp-lint` fails at configure time resolving the port's
  `$ENV{ROCM_PATH}` shim to an empty prefix (`/lib/cmake/hip/hip-config.cmake`),
  which a warm vcpkg binary cache can disguise as a successful `hip` install.
  No AMD GPU is required on the runner.
- `qvac-registry-vcpkg` baseline `c57eec31` -> `f04e2447`, matching
  `@qvac/vla-ggml`. Required because `qvac-fabric[hip-backend]` depends on `hip`
  with no version constraint, so its version comes from the pinned baseline, and
  the `hip` port does not exist at `c57eec31`. No other version selected by this
  package changes: `qvac-fabric` and `qvac-lint-cpp` are pinned above their
  baseline entries by `version>=`, `opencl` / `vcpkg-cmake` /
  `vcpkg-cmake-config` are identical in both baselines, and `spirv-headers`
  resolves from the separately pinned `microsoft/vcpkg` registry.

## [0.8.0] - 2026-08-24

### Changed

- `qvac-fabric` dependency bumped `10069.2.0` -> `10297.0.0` (b10297 rebase with updated llama.cpp/ggml runtime and vector-index support; no API change for this package).

## [0.7.0] - 2026-08-20

### Changed

- `qvac-fabric` dependency bumped `10069.1.1` -> `10069.2.0` (TurboVec CPU
  support from the fabric runtime; no API change for this package).

## [0.6.0] - 2026-08-18

### Changed

- `qvac-fabric` dependency bumped `10069.1.0` -> `10069.1.1` (Adreno OpenCL MoE
  repack fix; no API change for this package).

## [0.5.0] - 2026-08-17

### Changed

- `qvac-fabric` dependency bumped `10069.0.0` -> `10069.1.0` (VisionPsy Nano
  support and its Flash preprocessing rule; no API change for this package).

## [0.4.0] - 2026-08-10

### Changed

- `qvac-fabric` dependency bumped `9840.1.1` -> `10069.0.0` (b10069 rebase; no
  API change for this package).

### Pull Requests

- [#3621](https://github.com/tetherto/qvac/pull/3621) - Sync all addons with
  fabric v10069.0.0

## [0.3.1] - 2026-07-30

### Changed

- `qvac-fabric` dependency bumped `9840.0.1` -> `9840.1.1`, picking up the
  Vulkan strided `CONCAT` addressing fix with no API change for this package.

## [0.3.0] - 2026-07-28

### Changed

- `qvac-fabric` dependency bumped `9840.0.0` → `9840.0.1` (training weight-repack
  disable, Metal `acc`/`set` threadgroup dispatch fix, and MoE/hybrid training
  loss scaling; no API change for this package).

## [0.1.0] - 2026-05-29

### Added

- Initial release of `@qvac/fabric`: a shared bare addon that hosts the
  `qvac-fabric` runtime (forked `llama.cpp` + `ggml`) as a single prebuilt
  `qvac__fabric@0.bare` shared library, modeled on `@qvac/onnx`.
- Exports the full `llama_* / LLAMA_* / ggml_* / gguf_* / mtmd_*` C API plus the
  `common_*` and `json_schema_to_grammar` C++ symbols (Linux version script
  `symbols.map`, macOS `exports.txt`).
- Ships llama/ggml/common/mtmd headers under `prebuilds/include/` and a
  `find_package(qvac-fabric)` CMake config exposing `qvac-fabric::headers`.
- On **Linux and Android**, stages ggml compute backends as shared libraries under
  `prebuilds/<platform>/qvac__fabric/` for runtime loading via
  `ggml_backend_load_all_from_path()`; on **macOS, Windows, and iOS** the backends
  are static inside the shared `.bare` and self-register on load.
- Consumer integration guide in `INTEGRATION.md`.
