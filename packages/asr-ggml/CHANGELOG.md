# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`@qvac/asr-ggml` is the merge of two previously separate packages:
`@qvac/transcription-whispercpp` (final release `0.12.1`) and
`@qvac/transcription-parakeet` (final release `0.10.1`). Version numbering
restarts at `0.1.0`; the two pre-merge histories are preserved verbatim as
[`docs/WHISPER-CHANGELOG.md`](https://github.com/tetherto/qvac/blob/main/packages/asr-ggml/docs/WHISPER-CHANGELOG.md) and
[`docs/PARAKEET-CHANGELOG.md`](https://github.com/tetherto/qvac/blob/main/packages/asr-ggml/docs/PARAKEET-CHANGELOG.md).

## [Unreleased]

### Added

- A browser build runs Whisper on WebGPU through the same `ASRGgml` API. It is
  WebAssembly built from the same speech engine and Fabric revision as the
  native addon, picked by bundlers through the package's `browser` field, and
  runs in a Dedicated Worker. Models are read from the origin private file
  system. `run()`, `cancel()`, `reload()`, `getBackendInfo()` and `assessFit()`
  behave as natively, except for the differences listed in `docs/browser.md`:
  for example, the engine runs one thread, and `assessFit()` returns `unknown`,
  because WebGPU reports no device memory.
- The browser build runs Whisper with voice activity detection (VAD) on whole
  recordings. The VAD model is read from the origin private file system, like
  the Whisper model.
- The browser build supports live Whisper transcription with `runStreaming()`,
  with the same VAD segmentation and runtime stats as natively. Audio
  waits in JavaScript while the engine transcribes, capped at
  `max_speech_duration_s` like the native backlog.
- The browser build runs Parakeet on whole recordings, with speaker
  attribution and speaker probabilities, and TranscribePsy 2 with Clean Mode.
  `assessFit()` checks Whisper and Parakeet requests and models with the
  engine's own fitter, rejecting an invalid request or an unreadable model as
  natively; a request the fitter sizes still resolves to `unknown`.
- The browser build supports live Parakeet transcription with
  `runStreaming()`: EOU with end-of-turn, Nemotron ASR, Unified RNN-T, TDT,
  CTC and TranscribePsy, with the energy VAD and Sortformer speaker VAD. The
  session copies at most 30 s of appended audio ahead of the engine; an append
  that does not fit waits instead of dropping audio.
- The browser build runs MOSS-Transcribe-Diarize on whole recordings, with
  `hotwords`, `prompt`, `maxNewTokens`, `onProgress` and speaker labels, and
  `assessFit()` checks MOSS-Transcribe requests and models.

### Changed

- Whisper reads a run's audio in place instead of copying the whole recording
  before transcribing, which lowers peak memory for long recordings.
- Parakeet reads a run's audio in place instead of copying the whole recording
  before decoding, which lowers peak memory for long recordings.

### Fixed

- A `reload()` that changes only the Whisper VAD model now makes the next run
  use the new VAD model. Before, Whisper kept the VAD model it had first opened
  until a context key changed.
- A `runStreaming()` cancelled with `cancel()` while its audio source keeps
  yielding now fails with `Job cancelled`. Before, an append made during the
  cancel could fail a Whisper response with "No active streaming session", or
  end a Parakeet response as a success with zero stats.
- In the native build, `cancel()`, `unload()` and `destroy()` on a live
  Parakeet session now return. Before, they waited for a terminal event the
  session never queues, so they never returned. After a cancel the model runs
  and streams again, and a run started after a cancelled session no longer
  waits on its audio source.
- Overlapping cancels of a Parakeet or MOSS-Transcribe run now share one
  cancel, so both return and the model runs again. Before, the second cancel
  replaced the first one's wait, so one never returned and the next run could
  hang.
- A MOSS-Transcribe run whose `onProgress` threw fails with that error even
  when a cancel overlaps it, including one made from inside `onProgress`.

## [0.21.0] - 2026-12-29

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

## [0.20.0] - 2026-12-22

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

## [0.19.0] - 2026-12-17

### Added

- The opt-in conversation build takes host tools: a live session publishes
  `tool_call` events and `respondLiveConversationTool()` returns each result
  to the model. It also takes AmphionLive barge-in models, interruption
  thresholds, a system prompt, recognition and synthesis languages, a voice,
  and language-model sampling and limits. The binding applies Fabric's limits
  to all of them before any model loads: at most 16 tools with 32 KiB of
  definitions, `llmTopP` above 0, `llmTopK` from 1, `llmRepeatPenalty` from 1
  to 2, `llmMaxTokens` below `llmContextTokens`, `playbackBargeInMs` up to
  5000, `interruptionSpeechMs` from 1, and thresholds strictly between 0 and 1.
  A tool call that an interruption or stop ends before the host polls it is
  not delivered, and a reply to it is refused.
- Desktop prebuilds include the conversation binding (`ASR_BUILD_CONVERSATION`
  now defaults to ON outside Android and iOS), so `openLiveConversation()` and
  `runConversationTurn()` work from the npm package. The conversation engine
  needs an `@qvac/fabric` whose `common/chat.h` matches its own, which 0.40.0
  does.

- TranscribePsy 2 through the Parakeet engine: `transcribepsy2-0.6b` and
  `transcribepsy2-250m-eu-sub` load as TDT models, use the 60 s / 25 %
  long-form windows and stream from 2,000 ms chunks. On macOS and iOS they
  take Neural Engine encoder and decoder sidecars.
- `parakeetConfig.cleanMode` (and `cleanMode` in a Parakeet `assessFit`
  request) selects TranscribePsy 2 Clean Mode on a GGUF that carries the
  adapter: transcripts without fillers, repeated words and false starts. It is
  off by default and the load fails on a GGUF without the adapter. With
  `speakerAttribution` it applies to the transcription model only.
  `examples/parakeet-clean-mode.js` shows both modes side by side.

### Changed

- `@qvac/fabric` dependency bumped `^0.39.0` -> `^0.40.0`, which carries
  `qvac-fabric` `12429.3.0` -> `12429.4.0`
  ([#6386](https://github.com/tetherto/qvac/pull/6386)), whose `common/chat.h`
  matches the conversation engine. Native code built against its headers needs
  the 0.40 runtime, so every addon loaded in one process must resolve the same
  `@qvac/fabric` minor. The desktop platform packages and the mobile dev and
  peer dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.40.0` with it.
- The Whisper and Parakeet engines are built from `qvac-fabric` `ae1496bb`
  (was `cbba0e2e`).
- The optional conversation build uses the updated Fabric conversation engine,
  is built from the same source revision as the rest of the addon, and
  requires a Fabric runtime built from that revision.

### Fixed

- The live demo displays actionable playback and capture warnings.
- Live sessions reject capture and reply paths that refer to the same file.
- Whisper with `no_timestamps` no longer drops the rest of a 30 s window when
  the decoder ends early; segment times are reported as 0, in batch and
  streaming output ([#6295](https://github.com/tetherto/qvac/pull/6295)).

## [0.18.0] - 2026-12-11

### Added

- The optional conversation build supports GPU inference for speech recognition,
  language generation, and speech synthesis.
- The conversation binding accepts a speaking pace for Supertonic replies.
- Live conversation hosts can list devices, request input levels, and record
  accepted microphone turns and synthesized replies as WAV files.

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
- ASR source installs omit the decoder package from npm. The decoding examples
  use the decoder built from the same checkout.

### Fixed

- Whisper `no_timestamps` no longer drops text from audio longer than 30 s.
  It now only omits the times from the output (segment `start` and `end` are
  `0`, and caption mode adds no `<|start|>`/`<|end|>` tags); before, it
  switched whisper.cpp into its no-timestamp decoding mode, which skips the
  rest of a 30 s window whenever the decoder ends early, and reported negative
  segment start times.
- Parakeet streaming segments now carry an `id` that numbers them from 0 in
  emission order within each streaming session, partials included, on both
  the duplex (`createStreamingSession`) and `streaming: true` paths;
  previously every segment arrived as `id: 0`
  ([#6173](https://github.com/tetherto/qvac/pull/6173)).

## [0.17.0] - 2026-12-08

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
- The RTF benchmark matrix exits non-zero when any configuration fails or
  writes no usable report (one that parses and holds at least one run and a
  mean RTF), after running every configuration, so CI still uploads the
  reports that were written.
- Mobile CI fails when the generated test bundle or device groups are stale.
  The bundle now includes the fit, MOSS-Transcribe and Nemotron runners; fit
  tests join the device groups, and the MOSS-Transcribe and Nemotron runners
  are listed as excluded because their models are not in the mobile manifest.
- `test:integration:gpu` runs the Parakeet GPU smoke tests as well as the
  Whisper GPU tests; both check the backend the run selected. CI runs each on
  every integration host.
- The package contract test, `check:generated` and the benchmark runner run
  npm without a shell, so they no longer fail with `EINVAL` on Windows; the
  Windows integration host now runs the first two.

### Fixed

- A request's audio source can no longer reach a later request. On every
  engine, a source that resumed after its request was cancelled, or that threw,
  could append audio to the next request, end it early or fail it; a source
  that threw also left its audio buffered for the next run to transcribe. The
  drivers now act on a source only while its own request is the active one,
  and a source failure discards the buffered audio before the slot is freed.
- Parakeet `cancel()` could cancel a streaming session that `unload()` or a
  reload was destroying on another thread. Cancellation now holds the session
  lock, so a session is destroyed only after an in-flight cancel returns.
- A Parakeet engine exception failed nothing: the job completed with an
  `[Inference error]` transcript. It now fails the job with `InferenceFailed`
  and the engine's message.
- A fractional Whisper streaming `max_speech_duration_s` (such as `0.5`)
  truncated to zero samples. The limit now converts after scaling by the
  sample rate, and values that give no samples, overflow, or are not finite
  are rejected when the session starts.
- Whisper streaming segment and token timestamps restarted at zero, and
  segment ids at zero, for each VAD slice. They now count from the start of
  the session, across leading silence, separated utterances and audio dropped
  under backpressure, and caption-mode tags in `text` carry the same times.
  Callers that added a slice offset to these times should remove it; see
  [Whisper timestamps](https://github.com/tetherto/qvac/blob/main/packages/asr-ggml/docs/whisper.md#timestamps-and-segment-ids).
- A segment starting exactly where dropped audio resumed (for example 0.1 s
  into a slice) was timed before the gap, because whisper's centisecond times
  were compared with the gap in floating-point seconds.
- An explicit Whisper streaming `max_speech_duration_s` of `NaN` silently
  became the 30-second default. `NaN`, negative and infinite values now reject
  `runStreaming()` with `INVALID_CONFIG`; `0` still means the default.
- With `exclusiveRun: false`, a run that replaced another submitted the audio
  the replaced request's source had already buffered along with its own. The
  buffer is now cleared when a request is replaced.
- A Whisper streaming session whose audio source threw left its native
  session open, so the next `runStreaming()` failed. The session is now closed
  before the request is released, and the request still fails with the
  source's error.
- A Parakeet `run()` with `streaming: true` whose final-window decode failed
  completed with partial output or a no-speech transcript. It now fails with
  `InferenceFailed`, and the next run gets a fresh session; a run that
  produced no speech also reopens its session now.
- A MOSS-Transcribe run started while a throwing `onProgress` callback's
  cancellation was still pending could have its own native job cancelled. It
  now waits for that cancellation to finish.

## [0.16.0] - 2026-12-04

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

## [0.15.0] - 2026-12-02

### Added

- An `unknown` `assessFit` result carries the engine's `reason`, typed as
  `AsrFitUnknownReason`: `coreml-memory-estimate-unavailable`,
  `measurement-failed`, `memory-capacity-unavailable` or
  `backend-memory-unavailable`
  ([#6070](https://github.com/tetherto/qvac/pull/6070)).

### Fixed

- Map `coreml-memory-estimate-unavailable` to an `unknown` fit result with no
  device rows instead of throwing `InternalError` on Apple.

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
  three ggml precision-call renames in-tree. Whisper and MOSS Transcribe fit estimates
  now include an active Core ML encoder sidecar
  ([qvac-fabric-llm.cpp#623](https://github.com/tetherto/qvac-fabric-llm.cpp/pull/623)).
- The README is now a short overview in the structure shared by the speech
  packages, and its reference moved to `docs/` ([#6063](https://github.com/tetherto/qvac/pull/6063)): the engine guides
  `whisper.md`, `parakeet.md` and `moss-transcribe.md`, plus `api.md`,
  `configuration.md`, `models.md`, `streaming.md`, `gpu-and-backends.md`,
  `assessing-fit.md`, `error-codes.md`, `installation.md` and `development.md`.
  The npm package now includes `docs/`. The `run()` buffer cap section now
  gives Parakeet's own limit and error code (`BUFFER_LIMIT_EXCEEDED` 24017)
  next to Whisper's (6015).

## [0.14.1] - 2026-11-27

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
  [#6015](https://github.com/tetherto/qvac/pull/6015)). Parakeet's Core ML
  encoder and diarizer sidecars load in the background: on macOS a call runs
  on ggml until its sidecar is ready, on iOS it waits for it
  ([qvac-fabric-speech.cpp#434](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/434)). With
  `QVAC_COREML_CACHE_DIR` set, Nemotron 3 Diarization and Sortformer v2.1
  build their Core ML diarizers from the GGUF
  ([qvac-fabric-speech.cpp#445](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/445),
  [qvac-fabric-speech.cpp#453](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/453)).
- Whisper, Parakeet and MOSS Transcribe fit report
  `coreml-memory-estimate-unavailable` when a Core ML sidecar is active
  ([qvac-fabric-speech.cpp#467](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/467)). This
  package does not map that reason yet, so on Apple a fit for such a model
  throws `InternalError` instead of returning an unsized result.

### Fixed

- Fix Parakeet GPU transcription aborting on Android OpenCL and iOS Metal with
  fabric `12032.2.0` by updating the native speech source to include the
  channels-first depthwise convolution layout fix.

## [0.14.0] - 2026-11-23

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

## [0.13.2] - 2026-11-23

### Fixed

- The platform packages (`@qvac/asr-ggml-<host>`) now declare the matching
  `@qvac/fabric-<host>` as an optional peer dependency. Without it bare-link
  left the fabric runtime reference unresolved in a mobile application, and the
  addon failed to load on Android (`CANNOT_LOAD`) and iOS
  (`Library not loaded: @rpath/qvac__fabric-ios@0.bare`)
  ([#5902](https://github.com/tetherto/qvac/pull/5902)).

## [0.13.1] - 2026-11-20

### Fixed

- Update the native speech source to the revision published as `speech-cpp`
  `2026-11-19`, isolating valid standard Parakeet TDT encoder frames from
  right-padding in batch and push-stream transcription
  ([#5884](https://github.com/tetherto/qvac/pull/5884)).

## [0.13.0] - 2026-11-18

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

### Added

- Load an optional shared-weight Core ML bundle for full TranscribePsy EU on
  macOS 15 and iOS 18 or later.
- Report cache-aware ASR streaming support in Parakeet backend information.

### Fixed

- Fall back to ggml when a Parakeet TDT Core ML sidecar cannot safely handle
  an oversized input.
- Default offline TDT push streams to 30-second decode windows and reject
  explicitly shorter windows that can silently drop phrases.


- Require `inference-addon-cpp` 1.6.0 for the shared runtime-stat value type
  ([#5812](https://github.com/tetherto/qvac/pull/5812)).

- Share the `@qvac/fabric` runtime and backend loader, retaining addon-local
  speech engines built against its headers
  ([#5808](https://github.com/tetherto/qvac/pull/5808)).

### Added

- Opt-in WebGPU source builds with backend identity reporting.
- Whisper Core ML encoder activation with missing-sidecar fallback and native state reporting.
- Optional MOSS token progress callbacks, typed runtime statistics and per-transcription encoder routing.
- Optional batch diarization probability matrices, batch ASR token IDs and native Parakeet stage timings.
- Core ML for the full TranscribePsy-250M-EU model on macOS and iOS. With its
  English, adapter and gate encoder sidecars next to the GGUF, both language
  routes and the gate run on Core ML in `run()` and `runStreaming()`; without
  them the model runs on ggml as before
  ([Fabric #432](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/432)).
- `RuntimeStats.decoderUsedCoreml` after Parakeet jobs with offline
  transcription: `1` when every transcription decoded on the Core ML TDT
  decoder sidecar, `0` when any decoded on ggml.
- `examples/parakeet-transcribepsy-transcribe.js` takes `--language` for the
  full TranscribePsy EU model and reports whether the decoder ran on Core ML.

### Changed

- Update the shared `speech-cpp` native dependency to `2026-11-11`.
- Full TranscribePsy EU streaming applies `parakeetConfig.language`. With
  `"auto"`, a session buffers its first 20 s for the language gate before it
  emits text, and a shorter one routes when the stream ends; `"en"` and
  `"other"` emit without that delay.

## [0.12.1] - 2026-11-10

### Added

- `RuntimeStats.encoderUsedCoreml` after batch Nemotron 3 Diarization and
  Sortformer jobs: `1` when every diarization ran on the Core ML diarizers, `0`
  when any ran on ggml, for example a call longer than every staged bundle.
  Streaming jobs still omit it
  ([#5601](https://github.com/tetherto/qvac/pull/5601),
  [Fabric #415](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/415)).

## [0.12.0] - 2026-11-05

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the device the load
  resolves to, then the host CPU. `status` is `fits`, `does-not-fit` or
  `unknown`. An unreadable model or an invalid request rejects
  ([#5471](https://github.com/tetherto/qvac/pull/5471)).
- On an iOS device, `assessFit` checks the load and its margin against the
  app's memory limit ([#5471](https://github.com/tetherto/qvac/pull/5471)).

### Added

- Full TranscribePsy-250M-EU support through the Parakeet engine: a 25-language
  GGUF embeds its CAFE adapters and language gate. `parakeetConfig.language`
  selects the English trunk (`"en"`), non-English adapters (`"other"`), or
  automatic routing (`"auto"`, also the default when omitted)
  ([#5590](https://github.com/tetherto/qvac/pull/5590)).
- Parakeet backend selection through `parakeetConfig.backend` and `assessFit`.
- Native speaker-attributed batch transcription with a separate diarization
  model and merge, minimum-duration and padding options.
- Parakeet streaming token IDs, finality, chunk indices and native end-of-turn
  timing and confidence, including empty final markers. Transcript chunks are
  delivered before their end-of-turn event in framework and duplex streaming.

### Changed

- Update the shared `speech-cpp` native dependency to `2026-11-04#1` for full
  TranscribePsy EU support ([#5590](https://github.com/tetherto/qvac/pull/5590)).
- Update `@qvac/decoder-audio` to `^0.9.0` to include the FFmpeg resource cleanup fix.
- Update the shared `speech-cpp` native dependency to `2026-10-29`
  ([#5420](https://github.com/tetherto/qvac/pull/5420),
  [#5447](https://github.com/tetherto/qvac/pull/5447)).
- Update the shared `speech-cpp` native dependency to `2026-11-03`,
  aligning Parakeet with Fabric's XDNA implementation. Packaged XDNA
  execution still requires a compatible GGML backend
  ([Fabric #408](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/408),
  [registry #474](https://github.com/tetherto/qvac-registry-vcpkg/pull/474)).
- `assessFit` names the device by its ggml device name (`CPU`, `CUDA0`,
  `MTL0`, `GPUOpenCL`), counts Android's OpenCL GPU as sharing host memory,
  and gives a device that reports no memory of its own the host's free and
  total figures ([#5447](https://github.com/tetherto/qvac/pull/5447)).

### Fixed

- Nemotron `runStreaming()` with a run-level `chunkMs` the model was not
  trained for (anything but 80, 160, 320, 560 or 1120 ms) is rejected before
  the session opens, with `INVALID_CONFIG` naming the supported values; a
  run-level `0` keeps the load-time cadence. A session start the engine
  refuses now fails with `FAILED_TO_START_STREAMING` (6012) instead of
  `FAILED_TO_APPEND`. `ASRGgml.NEMOTRON_STREAMING_CHUNK_MS` exposes the list
  as a frozen array.

## [0.11.2] - 2026-10-28

### Added

- `assessFit` reports `coremlBytes` for Parakeet models on macOS and iOS: the
  memory of the Core ML diarizer sidecars a Nemotron 3 Diarization or
  Sortformer v2.1 workload can load, which the verdict counts on unified
  memory. It is 0 without sidecars and on other platforms
  ([#5250](https://github.com/tetherto/qvac/pull/5250)).
- `mossTranscribeConfig.backend` and the MOSS `assessFit` request accept
  `metal`, which selects the Metal device
  ([#5404](https://github.com/tetherto/qvac/pull/5404)).

### Changed

- MOSS-Transcribe-Diarize decodes 29-42% faster on Metal (M3 Ultra), with
  identical transcripts ([#5404](https://github.com/tetherto/qvac/pull/5404),
  [native #374](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/374)).
- Use fused CPU encoder attention for MOSS-Transcribe-Diarize
  ([#5368](https://github.com/tetherto/qvac/pull/5368)).
- Align the shared native `speech-cpp` source to `2026-10-27` across the speech
  addons ([#5397](https://github.com/tetherto/qvac/pull/5397)). Parakeet TDT
  models with a Core ML decoder sidecar, TranscribePsy among them, use about
  26 MiB less memory once loaded on macOS and iOS, measured on a Mac Studio
  M3 Ultra
  ([native #378](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/378)).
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

## [0.11.1] - 2026-10-23

### Added

- Core ML diarizer sidecars on macOS and iOS: Nemotron 3 Diarization and
  Sortformer v2.1 run their whole network on the Neural Engine when a
  `<model>-diarizer-<frames>.mlmodelc` sits beside the GGUF, and fall back to
  ggml above its capacity or on failure
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).
- Parakeet CTC loads the Mosaic and Mosaic Compact GGUFs, with their optional
  Core ML encoder sidecar on macOS and iOS
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).

### Changed

- Move the shared native `speech-cpp` source pin from `2026-10-20#1` to
  `2026-10-23#2` across the speech addons
  ([#5326](https://github.com/tetherto/qvac/pull/5326)). Whisper's
  `assessFit` sizes integrated and unified-memory GPUs that report no capacity
  of their own against host RAM, and returns the reason
  `memory-capacity-unavailable` when no capacity is known.

### Fixed

- Nemotron 3 Diarization loads again. The `speech-cpp` `2026-10-20#1` pin
  rejected its GGUF as having no encoder weights
  ([#5326](https://github.com/tetherto/qvac/pull/5326)).
- Adreno GPUs (Android, OpenCL): long Parakeet recordings, TranscribePsy
  among them, no longer lose most of their text after the first window, and
  attention over 32 or more tokens with unpadded lengths is computed
  correctly. The shared native `ggml-speech` moves to `2026-10-23` across the
  speech addons ([#5326](https://github.com/tetherto/qvac/pull/5326)).

## [0.11.0] - 2026-10-22

### Added

- TranscribePsy-250M-EU-sub (`transcribepsy-250m-eu-sub`): the 254M
  FastConformer-TDT distilled from Parakeet-TDT-0.6B-v3 for eight European
  languages loads as a TDT model ([#5245](https://github.com/tetherto/qvac/pull/5245)).
  Long recordings use the 60 s / 25 % windows the model recommends when
  `longFormWindowFrames` is 0, and on macOS and iOS its published Core ML
  distribution (an encoder-less GGUF with encoder and decoder sidecars) runs
  both on the Neural Engine. New example
  `examples/parakeet-transcribepsy-transcribe.js`.
- Bounded FuzzTest coverage for the untrusted s16le PCM decoder
  (`decodeS16lePcm`) ([#4603](https://github.com/tetherto/qvac/pull/4603)).
  Linux C++ CI runs the suite after unit tests. The decoder compiles without
  whisper/parakeet, so ASan and LeakSanitizer stay at full strength. No
  public addon API changes.

### Changed

- Align the shared native `speech-cpp` source pin to `2026-10-20#1` across
  the speech addons ([#5245](https://github.com/tetherto/qvac/pull/5245)).
  The pinned revision adds TranscribePsy, bounds the long-form encoder's
  memory to one cached graph per windowed pass, balances automatic long-form
  windows and runs the TDT decoder on the CPU backend under OpenCL.

## [0.10.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = ASRGgml.assessFit(request)` to `const fit = await ASRGgml.assessFit(request)`.

### Added

- MOSS-Transcribe `backend` selector on `mossTranscribeConfig` and on
  `assessFit({ engine: 'moss-transcribe', ... })`: `auto` (default), `cpu`,
  `cuda`, `vulkan`, or an exact ggml device name such as `CUDA0`. An
  explicit selection overrides `useGPU` (`gpuLayers` for fit) and fails at
  load, or returns a fit error, when that device is unavailable;
  `getBackendInfo()` reports the resolved backend after load ([#5001](https://github.com/tetherto/qvac/pull/5001)).

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5076](https://github.com/tetherto/qvac/pull/5076)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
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
  the CPU variants; releases 0.6.0 to 0.9.0 left it out. Where the NVIDIA
  driver and the CUDA 13 runtime libraries (cudart, cuBLAS) resolve, GPU
  requests run on CUDA instead of Vulkan; other hosts keep Vulkan or CPU
  ([#4985](https://github.com/tetherto/qvac/pull/4985)).

## [0.9.0] - 2026-10-14

### Breaking

- `binding.js` is now `module.exports = require('#host-addon')`, a specifier
  the Bare module lexer can follow, so `bare-pack` bundles an app that
  requires `@qvac/asr-ggml`. `#host-addon` maps each host to its platform
  package alone, with no fallback.
- The meta package is no longer an addon. Each platform package is an ordinary
  one: its module is built as `qvac__asr-ggml-<suffix>` (every iOS host shares
  `ios`) and sits at `prebuilds/<host>/qvac__asr-ggml-<suffix>.bare`, with its
  ggml backends in `prebuilds/<host>/qvac__asr-ggml-<suffix>/`.
- The addon finds its ggml backends itself, next to the loaded module, for
  every engine and for `assessFit`. An explicit `backendsDir` is now scanned as
  given rather than as a prebuilds root under which `<host>/<module>` is
  appended. `resolveBackendsDir()` and `lib/backends.js` are removed.
- A source build is loadable once `npm run link:platform` (part of
  `build:native`) stages it as the host's platform package in `node_modules/`.

## [0.8.1] - 2026-10-13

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

- Raise the `speech-cpp` floor to `2026-10-09`. On macOS and iOS,
  MOSS-Transcribe-Diarize runs its audio encoder on a Core ML sidecar when
  `moss-transcribe-diarize-encoder.mlmodelc` sits next to the GGUF; without
  one nothing changes.
- Pin `ggml-speech` to `2026-10-07#1` and `speech-cpp` to `2026-10-09`, the
  same versions as the other speech addons, instead of taking at least those
  versions.

## [0.8.0] - 2026-10-09

### Added

- `assessFit` supports `engine: 'moss-transcribe'` with an explicit audio duration and the existing prompt, hotword and token options. It projects weights, encoder/decoder graphs, KV cache and host memory without loading model weights.

- Whisper `assessFit` takes the registry's weightless descriptions of a
  whisper model and its Silero VAD model as `modelPath` and `vadModelPath`,
  and projects them exactly as it projects the files, so a whisper load can be
  assessed before it is downloaded.
- MOSS-Transcribe-Diarize engine (`engine: 'moss-transcribe'`, OpenMOSS
  MOSS-Transcribe-Diarize): one pass over a whole recording returns
  timestamped segments with the speaker label (`speaker: 'S01'`) and a 0-based
  `speakerId`, validated for Spanish and Chinese. `run(audio, options)` takes
  per-request `hotwords` (names and terms spelled as given), a custom
  `prompt` and `maxNewTokens`; the other engines reject run options. There is
  no streaming or reload for this engine.
- Nemotron 3 Diarization GGUF support in the Parakeet engine for offline and
  streaming speaker segments with up to eight speakers.

### Changed

- Raise the `ggml-speech` floor to `2026-10-02`. The speech ggml now includes
  the ggml changes of the QVAC LLM stack, so both build from the same backend
  code. Same models, same backends, no API change.
- Update Whisper to v1.9.4 through `speech-cpp` 2026-09-29#1, preserving the
  QVAC seed, BCI windowed-attention and streaming/VAD patches.
- Raise the `speech-cpp` floor to `2026-10-05`, the revision that ships
  Nemotron 3 Diarization and MOSS-Transcribe-Diarize with hotwords. Nemotron 3
  Diarization now runs on CUDA, Vulkan, Metal and OpenCL. Offline inputs longer
  than 90 s keep stable speakers: a single pass mixed speakers up past about
  two minutes and failed past 400 s. `assessFit` no longer crashes on
  Nemotron 3 Diarization models. Same models, same API.
- Raise the `speech-cpp` floor to `2026-10-07#1`, whose whisper fitter reads
  the registry's weightless descriptions. Transcription is unchanged.

### Fixed

- MOSS transcription memory-fit estimates count shared compute-buffer metadata once.
- Nemotron 3 Diarization streaming preserves first-chunk predictions with left
  context, applies the same peak gain as offline inference, and retains an
  explicitly requested 80 ms left context.
- Raise the `ggml-speech` floor to `2026-09-30`. On Metal, `assessFit` no longer
  reports more free device memory than total once the process has allocated
  past the GPU's recommended working set, which made a model that does not fit
  report `fits`. Transcription is unchanged.

## [0.7.0] - 2026-09-29

### Added

- Parakeet voice-activity events. `streamingEnergyVad` / `emitEnergyVad` now
  delivers `{ type: 'vad', source: 'energy' }` events on each speech/silence
  change; before, the detector was enabled but its events never reached JS.
  It is tuned with `streamingEnergyVadThresholdDb`, `streamingEnergyVadWindowMs`
  and `streamingEnergyVadHangoverMs` (per call: `energyVadThresholdDb`,
  `energyVadWindowMs`, `energyVadHangoverMs`). `streamingSpeakerVad` /
  `emitSpeakerVad` adds `{ type: 'vad', source: 'sortformer', speakerId }`
  events from Sortformer speaker activity. Parakeet VAD events carry a
  session `timestamp`.
- Structured Sortformer output: streamed diarization segments carry
  `speakerId`, and the offline transcript carries
  `speakerSegments: [{ speakerId, start, end }]`. The `"Speaker N: ..."` text
  is unchanged.
- `diarizationThreshold` and `diarizationMinSegmentMs` (per call in
  `runStreaming()` too) for offline and streaming Sortformer. The defaults
  stay at the values the addon already sent: 0.641 and 510 ms.
- `prewarm` / `prewarmAudioSeconds` run one encoder pass while loading, so
  the first request skips the GPU shader or kernel compile.
- `longFormWindowFrames` / `longFormContextFrames` control the offline
  long-form encoder windowing.
- `getBackendInfo().modelType`: `'whisper'`, or the Parakeet family detected
  from the GGUF. Sortformer runtime stats and the terminal stats of a
  Sortformer `runStreaming()` add `aoscActive`.
- Whisper segments carry `language` and `noSpeechProb`; `token_timestamps`
  adds `tokens: [{ text, start, end, probability }]` and `tdrz_enable` adds
  `speakerTurnNext`. New Whisper key `carry_initial_prompt`.

### Changed

- Raise the `ggml-speech` floor to `2026-09-28` and the `speech-cpp` floor to
  `2026-09-25#1`. The OpenCL backend no longer crashes on Adreno GPUs when a
  buffer type is queried before the backend is initialized, which made the
  second transcription on a Samsung Galaxy S25 Ultra fail with a segmentation
  fault since the `2026-09-23` engine. Same models, same backends, no API change.
- Parakeet `cancel()` now stops an offline `run()` between long-form encoder
  windows instead of after the whole call.
- speech-cpp's own Parakeet log lines now reach the JS logger instead of
  stderr.
- Offline Sortformer `encoderMs` is the engine's encoder time; preprocessing
  and decoding now report in `melSpecMs` and `decoderMs` (before, `encoderMs`
  held the whole call's wall time).

## [0.6.0] - 2026-09-25

### Changed

- Update the `@qvac/decoder-audio` development dependency to `^0.7.0` for the audio decoding examples.
- Raise the `ggml-speech` floor to `2026-09-23` and the `speech-cpp` floor to `2026-09-23#1`: the speech ggml now tracks upstream ggml 0.20.2 (was 0.10.2), and fixes a crash in CosyVoice3 GPU synthesis on NVIDIA GPUs with cooperative-matrix2 support. Same models, same GPU backends, no API change.

### Added

- `RuntimeStats.encoderUsedCoreml` for Parakeet: `1` when every offline ASR
  transcription in the job ran its encoder on the Core ML sidecar, `0` when any
  fell back to ggml. `encoderOnCoreml` keeps reporting only that a sidecar
  loaded. The field is absent after Sortformer diarization and streaming jobs,
  where the engine does not report per-call routing.
- Cache-aware streaming for `parakeet-unified-en-0.6b`. The engine keeps
  per-layer attention and convolution caches across steps instead of
  re-encoding a sliding window, so `streamingChunkMs` now selects a trained
  operating point: 80, 160, 560, or 1040 ms, with `streamingRightLookaheadMs`
  at 0, 80, 160, 240, 320, 560, or 1040 ms. Values outside those sets snap
  down to the nearest trained one. Omitting `streamingChunkMs` now yields
  560 ms for this model instead of the generic 2000 ms.

### Changed

- Raise the `speech-cpp` floor to `2026-09-18#1`, keeping the speech packages on
  one engine stack. The pinned engine adds cache-aware streaming for the
  Unified RNN-T model; its streaming encoder stays on ggml even when a Core ML
  sidecar is staged.
- Raise the `speech-cpp` floor to `2026-09-18`, keeping the speech packages on
  one engine stack. The pinned engine adds an Apple-only Core ML sidecar for the
  Parakeet Unified RNN-T encoder, presence-driven on a compiled `.mlmodelc` next
  to the model file and falling back to ggml without it, so published behavior
  is unchanged unless that file is shipped.
- Raise the `speech-cpp` floor to `2026-09-16`, keeping the speech packages on
  one engine stack. The pinned engine adds an Apple-only Core ML sidecar for
  the Sortformer v2.1 diarization encoder (batch and AOSC), presence-driven on
  compiled `.mlmodelc` files next to the model file, so published behavior is
  unchanged unless those files are shipped.
- Add Whisper `contextParams["main-gpu"]` / `contextParams.main_gpu` selection
  for raw ggml registry indices plus `dedicated` and `integrated` classes.
  The selector is mutually exclusive with `gpu_device`, does not enable GPU by
  itself, falls back to CPU with a warning when no eligible GPU backend is
  available, and normalizes Adreno OpenCL as integrated.

## [0.5.3] - 2026-09-17

- Fix recovery requests being rejected while a closing streaming session finishes native teardown.

## [0.5.2] - 2026-09-16

### Fixed

- Mobile platform packages (`@qvac/asr-ggml-android-arm64`, `@qvac/asr-ggml-ios`)
are no longer `os`-filtered `optionalDependencies` of the meta package. No
build host ever reports a mobile `os`, so installers could never select them
during a cross-build and mobile bundles failed verification with missing
prebuilds. They now publish without install filters; mobile applications
declare the target's platform package as a direct dependency pinned to the
exact meta package version.

## [0.5.1] - 2026-09-16

### Changed

- The binding loader now verifies that `require.addon()` returned an ASR native
binding before using it. If the result is the JavaScript package entry, loading
falls through to `#host-addon`; the resolved platform package is validated as
well, and the original lookup failure is retained as the error cause for clearer
diagnostics. This prevents initialization failures caused by missing native
methods such as `setLogger` while preserving local source-build behavior.

## [0.5.0] - 2026-09-11

### Added

- The published linux-x64 prebuild ships the CUDA backend again, next to
  Vulkan and the CPU variants: with the per-platform prebuild packages the
  CUDA module no longer pushes one npm tarball over the registry size limit.
  CUDA stays a runtime-loaded module — `use_gpu` / `useGPU` prefers it over
  Vulkan only where the NVIDIA driver and the CUDA 13 runtime libraries
  (cudart, cuBLAS) resolve at load time; every other host keeps Vulkan or CPU.

- Extend the opt-in CUDA build (`ASR_CUDA=ON`) from linux-x64 to linux-arm64
  and win32-x64. On all three platforms the CUDA backend ships as a
  runtime-loaded module (`.so` on Linux, `.dll` on Windows) staged next to the
  addon: it engages only where the NVIDIA driver and the CUDA 13 runtime
  libraries resolve, and hosts without them fall back to Vulkan or CPU exactly
  as before. The whisper engine's backend loader now also runs on Windows
  (with addon-relative self-location when `backendsDir` is omitted), which
  hybrid win32 builds need to register any backend at all. Published
  linux-arm64 and win32-x64 prebuilds remain CUDA-free. The linux-arm64
  module natively targets Jetson Orin (8.7), Grace-Hopper (9.0) and GB10 /
  DGX Spark (12.1), with other Ampere+ parts covered through the bundled
  8.0 PTX.

- Add NVIDIA Nemotron 3.5 ASR Streaming 0.6B support to the Parakeet engine,
  including locale prompting, cache-aware streaming operating points,
  conversion tooling, and a model-specific 320 ms streaming default.

- Run the Parakeet TDT offline encoder on the Apple Neural Engine (Core ML)
  on darwin-arm64: when an exported `<stem>-encoder.mlmodelc` sidecar sits
  next to the model, the encoder runs on the ANE while the TDT decoder stays
  on Metal. The sidecar is picked up by presence alone, one sidecar serves
  every quantisation of its stem, and the per-run `encoderOnCoreml` stat
  reports whether it engaged. Covers the offline TDT encoder only. Measured
  on an Apple M1 Pro: 1.20-1.27x faster than Metal (mean RTF over five runs
  per variant) — see the package README.

### Changed

- Raise the `speech-cpp` floor to 2026-09-10 and floor `ggml-speech` at
  2026-09-09#1. The engine window since 0.4.2 brings:

  - Nemotron 3.5 ASR streaming validated on Vulkan and CUDA: the encoder and
    the fused transducer decode run on the GPU at all five cache-aware
    operating points, with engine parity tests against NeMo references at
    each of them. The window also extends the Parakeet Core ML
    offline-encoder path on Apple platforms and adds Nemotron OpenCL
    support.
  - Parakeet CPU transcription 2.2 to 2.6x faster on x86 desktops: the TDT
    decoder runs as ggml graphs instead of a host loop, positional
    projections are cached per graph, and the encoder drops several
    full-tensor copies. ggml now builds with tinyBLAS on linux-x64 and
    darwin-arm64, and the linux-x64 prebuild ships the per-arch CPU backend
    modules beside the addon (AVX-512 hosts no longer run the AVX2 kernels),
    the same hybrid layout the cuda build already used. The window also
    carries the memory-fit preflight APIs and the hybrid RNN-T head.
  - Silero VAD now honors `use_gpu`: the compute backends match the weight
    placement, fixing the ggml_backend_sched abort ("pre-allocated tensor in
    a buffer that cannot run the operation") that killed every `use_gpu=true`
    VAD context init on GPU builds (Metal, Vulkan, CUDA, HIP), and the VAD
    LSTM input is made contiguous to satisfy the CUDA mul-mat-vec kernel's
    stride requirement. The addon creates its VAD context with the default
    (CPU) parameters, so runtime behavior is unchanged; the fix matters for
    anything that opts VAD into the GPU.

- **Per-platform prebuild packages.** `@qvac/asr-ggml` is now a meta package
  that ships the JavaScript wrapper only; native prebuilds install through
  `os`/`cpu` filtered `optionalDependencies` (`@qvac/asr-ggml-<platform>-<arch>`,
  iOS flavours grouped in `@qvac/asr-ggml-ios`), version-locked to the meta
  package. Breaking for the published file layout:
  `node_modules/@qvac/asr-ggml/prebuilds` no longer exists in npm installs —
  use the new `resolveBackendsDir()` export instead of hardcoding that path.
  Supported installers are npm 7+, pnpm, bun, and Yarn Berry; Yarn v1 and
  `--omit=optional` installs fail at require time with an error naming the
  missing platform package. A locally built `prebuilds/` directory keeps
  taking precedence, so source builds are unaffected.

## [0.4.2] - 2026-09-01

### Changed

- Drop CUDA from the published linux-x64 prebuild so the npm tarball stays
  under the registry size limit. `use_gpu` / `useGPU: true` uses Vulkan on
  Linux. CUDA remains opt-in at build time via `ASR_CUDA=ON`.

- Raise the `speech-cpp` floor to 2026-09-01#2, which brings in ggml-speech
  2026-09-02. The CUDA backend now skips, at registration, GPUs whose
  compute capability has no compiled code in the fatbin, so a
  `use_gpu` / `useGPU: true` run on such a card (Turing and older) falls
  back to Vulkan or CPU instead of failing at the first kernel launch. The
  CUDA fatbin now carries native code for every architecture the prebuilds
  target — Turing (7.5), Ampere (8.0, 8.6), Ada (8.9), Hopper (9.0) and
  Blackwell (12.0, 12.1) — with 8.0 PTX for anything newer, so Turing is
  supported again and Blackwell no longer pays a first-use JIT. The roll
  also brings the compute-buffer OOM handling and k-quant GET_ROWS fixes, and
  fixes two multi-GPU faults on a host that mixes supported and unsupported
  NVIDIA cards: backend initialisation no longer aborts when the unsupported
  card enumerates first, and a row-split buffer no longer allocates on the
  skipped card.

## [0.4.1] - 2026-08-28

### Added

- CUDA GPU acceleration on linux x64: the prebuild now builds with
  `ASR_CUDA=ON` and bundles the CUDA backend alongside Vulkan and the
  per-arch CPU variants as runtime-loaded modules, and `use_gpu` /
  `useGPU: true` prefers CUDA on NVIDIA hosts (whisper and parakeet). CUDA
  engages where the NVIDIA driver and CUDA 13 runtime libraries (cudart,
  cuBLAS) are present; on every other host the CUDA module is skipped and
  the addon behaves as before (Vulkan or CPU). The whisper backend loader
  now also runs
  on desktop linux-x64 (previously Android and linux-arm64 only) so the
  modules register before `whisper_init`.

### Changed

- CUDA builds no longer link the CUDA runtime into the addon and no longer
  export `CUDAHOSTCXX`: on linux-x64 the CUDA backend is a runtime-loaded
  module carrying its own runtime dependencies, and nvcc's clang host
  compiler comes from the shared linux toolchain. A CUDA build now loads on
  hosts without the CUDA runtime instead of failing with unresolved cudart
  symbols.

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

## [0.4.0] - 2026-08-27

### Added

- **CUDA GPU backend for both engines on Linux / Windows (NVIDIA).** The
  addon already resolved and reported CUDA at runtime (`BackendId.CUDA`, `2`),
  but no build ever compiled the backend in. `asr-ggml[cuda]` now forwards to
  `speech-cpp[cuda]` → `ggml-speech[cuda]` (`GGML_CUDA=ON`), gated behind the
  new `ASR_CUDA` CMake option and the `npm run build:cuda` /
  `build:native:cuda` scripts. It is opt-in rather than default because it
  needs `nvcc` on the build host, which the published prebuilds do not carry;
  only the NVIDIA driver is needed at runtime. CUDA is compiled alongside
  Vulkan, and ggml registers CUDA first, so a `use_gpu` / `useGPU` request
  prefers CUDA and falls back to Vulkan when no supported device is present.
  Apple and Android are excluded (`supports: !(osx | ios | android)`).

  Enabling it also required two build fixes, both of which made the CUDA path
  unbuildable before now:

  - On Linux the `ASR_CUDA` block exports `CUDAHOSTCXX=clang++` for the vcpkg
    child process. `nvcc` otherwise defaults to `g++`, which rejects the
    `-stdlib=libc++` the Linux triplets put in `VCPKG_CXX_FLAGS` /
    `VCPKG_LINKER_FLAGS`, so `enable_language(CUDA)` failed its ABI check.
    Deliberately not set in `vcpkg-overlays/toolchains/linux-clang.cmake`: that
    file's contents feed the vcpkg ABI hash of every package on the Linux
    triplets, so editing it invalidates the binary cache for non-CUDA builds
    too and forces every port to rebuild from source.
  - The addon links `CUDA::cudart` / `cublas` / `cublasLt` itself.
    `ggml-config.cmake` only adds a CUDA runtime to `ggml::ggml-cuda`'s
    interface under `if (GGML_STATIC)`, but `GGML_STATIC` also means
    `add_link_options(-static)` in ggml's own build and so cannot be enabled
    for a shared bare module. Without this the module linked `libcuda.so.1`
    and then aborted at load with
    `undefined symbol: __cudaRegisterFatBinary`. The dynamic runtime matches
    `diffusion-cpp`, so loading both addons into one process
    (`packages/ggml-coload-smoke`) cannot produce two CUDA runtime instances.

### Changed

- Renamed engine repository references from `qvac-ext-lib-whisper.cpp` to
  `qvac-fabric-speech.cpp` in the package documentation, following the
  upstream repository rename. Old GitHub links keep working via redirect.

- **The GPU integration tests accept CUDA as a desktop backend.**
  `gpu.test.js` and `parakeet-gpu-smoke.test.js` asserted
  `backendId === 3` (Vulkan) on Linux / Windows, which was written when Vulkan
  was the only GPU backend wired there. Both now accept CUDA (`2`) or Vulkan
  (`3`), because a CUDA-enabled build compiles both in and ggml registers CUDA
  first.
- Raise the `speech-cpp` floor to 2026-08-26#1, aligning all speech addons
  (`asr-ggml`, `tts-ggml`, `audiogen-ggml`, `bci-whispercpp`) on the same
  port and ggml-speech cut. Relative to 2026-08-26 the bundled ggml computes
  explicit-f32-precision matmuls in true f32 on CUDA and adds CONCAT support
  for all scalar and quantized types; the engine sources for whisper and
  parakeet are unchanged.
- Raise the `speech-cpp` floor to 2026-08-26, including the new opt-in `cuda`
  feature's own floor, which brings in ggml-speech
  2026-08-26. Sortformer finalization is now deterministic: every non-cancelled
  finalize ends with exactly one synthetic terminator, where before a real
  trailing segment could carry the final flag instead. The speaker spans this
  package emits are unchanged, because it keys off the terminator's negative
  speaker id rather than the flag. Indic Conformer multilingual CTC also runs on
  Vulkan now. The Whisper engine sources are unchanged. On the ggml side the
  update adds Vulkan `im2col`/`col2im` tiling, CUDA kernels and launch guards for
  the `conv_transpose_1d`, `im2col` and `pad` paths, and Adreno OpenCL launch
  validation with GEMV work-group limits.

### Fixed

- **Parakeet duplex streaming no longer drops the tail of the transcript when
  the audio stream ends while the engine still has a buffered backlog.** 
  `endStreaming()` joins the native worker only after it has drained all buffered
  audio, but the drained segments are delivered to JS asynchronously (uv_async);
  the parakeet driver then cleared the active job and emitted a synthetic `JobEnded`
  *before* those queued `Output` events arrived, so `_addonOutputCallback`
  discarded every one of them (`jobId === null`). Apps feeding audio faster
  than realtime (e.g. the SDK's `transcribeStream` fed from a file, then `end()`)
  lost most of the un-processed tail. `ParakeetStreamingProcessor` now queues a terminal
  `RuntimeStats` object (real `audioDurationMs` / `totalSamples`) through the
  **same FIFO output queue** as the drained segments after `finalize()` — exactly
  how the whisper engine's `StreamingProcessor` already signals completion — and
  the JS wrapper waits for that terminal event to flow through the normal
  output-callback path, so every drained segment is delivered, in order, before
  the job resolves. The synthetic `JobEnded` remains only as a fallback when no
  native session existed (`cleaned: false`), and concurrent `endStreaming()`
  calls join the in-flight teardown instead of falling through to it.

## [0.3.3] - 2026-08-20

### Changed

- Bump `@qvac/registry-client` from `^0.4.0` to `^0.6.1` as a development
  dependency so in-repo download and test tooling stays on the hyperdb v6 line.

## [0.3.2] - 2026-08-18

### Changed

- Raise the `speech-cpp` floor to 2026-08-18, which brings in ggml-speech
  2026-08-18. The update prevents unsupported wide OpenCL GEMV workgroups on
  Adreno devices and hardens padded DIAG_MASK_INF launches and diagnostics.

### Fixed

- Declare the Bare process and URL dependencies used by the published mobile
  integration runtime.

## [0.3.1] - 2026-08-17

### Changed

- Raise the `speech-cpp` floor to 2026-08-17, which brings in
  ggml-speech 2026-08-17. The engine sources for this package are unchanged; the
  ggml update fixes an uncatchable abort in the OpenCL elementwise ops on a
  non-contiguous input and speeds up pad, small-M matmul and argmax dispatches
  on Adreno.

### Added

- Add NVIDIA `parakeet-unified-en-0.6b` RNN-T support for CPU and GPU
  transcription, model staging, conversion, examples, and performance coverage.

### Changed

- Recognize the native engine's new `parakeet.model.type = "rnnt"` metadata as
  standard Parakeet ASR.
- Require `speech-cpp` 2026-08-17 for native Unified RNN-T inference.

### Fixed

- Publish a dependency-clean Whisper quickstart with positional audio, model,
  and VAD model arguments.
- Correct public documentation for Whisper VAD naming, engine-specific status
  codes, the `speech-cpp` umbrella dependency, and backend device value types.

## [0.3.0] - 2026-08-12

### Added

- **Choosing a model guide.** README documents which specific Whisper `.bin` or
  Parakeet `.gguf` to pick per use case (default TDT, EOU, CTC, Sortformer
  offline vs streaming, Whisper turbo/small for language breadth / translation).
- **`parakeetConfig.language`.** Optional multilingual CTC language id (e.g.
  `"hi"`, `"ta"`) forwarded to `EngineOptions::language`. Required for Indic
  Conformer GGUFs that advertise `parakeet.ctc.lang_*` ranges; ignored on
  monolingual CTC.

### Changed

- Update `parakeet-cpp` to `2026-08-10#2` for Indic Conformer CTC language
  masking.

### Pull Requests

- [#3702](https://github.com/tetherto/qvac/pull/3702) - QVAC-23279 feat[asr-ggml]:
  Indic Conformer CTC language support and fork registry pin
- [#3674](https://github.com/tetherto/qvac/pull/3674) - QVAC-22512 doc: add speech
  model choice guides for TTS and ASR

## [0.2.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.1.1] - 2026-08-03

### Changed
- Update `ggml-speech` dependency version to align with other packages that also depend on it.

## [0.1.0]

Initial release of the unified multi-engine ASR addon. One npm package, one
native prebuild (`BARE_MODULE qvac_asr_ggml`), and one public class —
`ASRGgml` — serving both the Whisper (whisper.cpp) and NVIDIA Parakeet
(parakeet-cpp) engines.

### Added

- `ASRGgml`, an engine-agnostic orchestrator. Verbs (`load`, `run`,
  `runStreaming`, `reload`, `cancel`, `status`, `unload`, `destroy`) have one
  signature regardless of engine; configuration vocabularies stay
  engine-scoped under `config.whisperConfig` / `config.parakeetConfig`. There
  is deliberately no third merged config vocabulary — a key belonging to one
  engine is rejected, not ignored, by the other.
- Engine selection with strict precedence: `config.engine` (authoritative;
  a `config` without `engine`, or with an unrecognized value, throws
  `INVALID_ENGINE`), then the top-level `engine` option, then best-effort
  model-file magic-byte sniffing (`GGUF` ⇒ parakeet, otherwise whisper).
  Sniffing is a convenience for scripts only — library and SDK callers should
  always pass `config.engine`.
- `getEngineType()` returns the resolved engine; `ASRGgml.ENGINE_WHISPER` /
  `ASRGgml.ENGINE_PARAKEET` are exposed as statics.
- `ASRGgml.inferenceManagerConfig` (`{ noAdditionalDownload: true }`) and
  `ASRGgml.getModelKey()` (`'asr-ggml'`) statics, so the SDK's inference
  manager can register the merged addon under one key.
- New error codes in the whisper `6xxx` range: `NOT_SUPPORTED` (6019),
  `STREAMING_SESSION_ACTIVE` (6020), `INVALID_ENGINE` (6021).
- A per-engine driver seam (`AsrDriver` in `src/engines/types.ts`) with
  `WhisperDriver` and `ParakeetDriver` behind it. Documented in
  [`docs/engines.md`](docs/engines.md), including what it takes to add a third
  engine.
- Shared cross-engine output types: `TranscriptionSegment`, `VadEvent`
  (`source: 'silero' | 'energy'`), `EndOfTurnEvent`
  (`source: 'vad-silence' | 'model-eou'`), `BackendInfo`, `BackendId`, and a
  `RuntimeStats` union of `WhisperRuntimeStats` / `ParakeetRuntimeStats` over a
  shared `RuntimeStatsCore`.

### Changed

- **Breaking (parakeet): `exclusiveRun` now serializes `run()` to
  completion.** The pre-merge parakeet queue released its slot as soon as
  `run()` *returned* the `QvacResponse`, so queued batch runs could overlap in
  flight. The merged queue holds the slot until the response settles
  (`"onSettle"`), matching what `exclusiveRun: true` has always implied.
  Callers that relied on overlapping parakeet `run()` calls must pass
  `exclusiveRun: false` explicitly.
- **Breaking (whisper): `runStreaming()` no longer holds the exclusive-run
  slot for the whole session.** Whisper's pre-merge queue treated
  `runStreaming()` exactly like `run()` and held the slot until the response
  settled, so a live session blocked every queued call until it ended. The
  slot is now released once the native session is *open* (`"onReturn"`). A
  concurrent `run()`/`runStreaming()` while a session is open is rejected
  explicitly with `STREAMING_SESSION_ACTIVE` (6020) instead of silently
  queueing behind it.
- `exclusiveRun` serializes on **two independent lanes**: `run()` /
  `runStreaming()` on an inference lane, and `reload()` / `unload()` /
  `destroy()` on a lifecycle lane. Lifecycle calls therefore pre-empt an
  in-flight `run()` (failing its job with `Model was unloaded` / `Model was
  destroyed`) instead of queueing behind it — the behavior both pre-merge
  packages had. Teardown also cannot deadlock on a `run()` whose input
  iterable never terminates (a live mic, a stalled socket): the audio pump
  stops as soon as the job is gone.
- **(parakeet) `status()` before `load()` rejects instead of resolving
  `undefined`.** The pre-merge parakeet wrapper returned
  `this.addon?.status()`, so the promise resolved `undefined` on an unloaded
  instance; the unified `status(): Promise<string>` rejects with
  `FAILED_TO_GET_STATUS` (24004, `adds: 'addon is not loaded'`). Health checks
  shaped like `const s = await model.status(); if (!s) …` must catch instead.
  Whisper's pre-merge behavior (reject) is unchanged.
- **(whisper) `load()` after `destroy()` throws `INSTANCE_DESTROYED`
  (24018)**, not `FAILED_TO_LOAD_WEIGHTS` (6001). The parakeet parent already
  used `INSTANCE_DESTROYED`; the unified orchestrator has one destroyed-state
  guard, and the more specific code wins. Whisper consumers matching
  `err.code === 6001` on load-after-destroy must add 24018.
- **(whisper) an unrecognized `audio_format` is rejected, not coerced.**
  `audio_format` now describes only how raw `Uint8Array` bytes are decoded in
  JS, and the wire format handed to native is pinned to `f32le`, so the native
  `UnsupportedAudioFormat` check can no longer see the caller's string. Any
  value other than `s16le`, `f32le` or `decoded` throws
  `INVALID_AUDIO_FORMAT` (24010) instead of being silently decoded as
  little-endian s16 (which produced a garbage transcript with no error).
- `reload()` consults the driver's `supportsReload` and rejects with
  `NOT_SUPPORTED` (6019) when an engine has no native reload, instead of
  dispatching into a driver that cannot honour it. Both shipped engines
  support reload, so nothing changes for whisper or parakeet callers.
- Error-code registration tolerates a process that also loaded a pre-merge ASR
  package. `@qvac/error`'s duplicate guard is keyed on the owning package
  *name*, so re-registering 6001–6018 / 24001–24019 under `@qvac/asr-ggml`
  would otherwise throw `ERROR_CODE_ALREADY_EXISTS` at `require()` time
  alongside `@qvac/transcription-whispercpp` or
  `@qvac/transcription-parakeet`. Codes already claimed keep the other
  package's (verbatim-identical) definition; the rest register normally.
- **Breaking (parakeet): the constructor now rejects a missing model file.**
  It previously logged a warning and deferred the failure to `load()`. It now
  throws `MODEL_NOT_FOUND` (24009) from the constructor, matching whisper's
  long-standing strict validation. `files.model` must also be a non-empty
  string or the constructor throws `MODEL_REQUIRED` (6017).
- **Breaking: `pause()` and `unpause()` reject with a structured
  `NOT_SUPPORTED` (6019) error.** Neither engine's native side implements a
  correct pause/resume, and both parents' implementations were misleading:
  whisper's `pause()` threw `FAILED_TO_PAUSE` only when the native method was
  absent, and its `unpause()` re-`activate()`d the model (not a resume);
  parakeet's forwarded straight to the addon. Both now reject unconditionally
  with a code callers can match on.
- **Breaking (whisper): `enableStats` is a top-level constructor option
  defaulting to `true`.** It was previously a key inside the config object on
  both parents, and the parakeet wrapper ignored it entirely. It now gates
  whether the job-end payload carries `RuntimeStats` for both engines. Move
  `config.enableStats` to the top level of the constructor options; pass
  `enableStats: false` to opt out of the stats payload.
- **Breaking (whisper): the Linux `symbols.map` version script now applies to
  the whisper half.** The merged bare module links with
  `-Wl,--version-script=symbols.map` (previously parakeet-only), so every
  statically-linked ggml / whisper / parakeet symbol becomes local and only
  `bare_*` / `napi_*` stay global. Co-loaded ggml-based addons no longer
  interpose on each other's symbols. Out-of-tree consumers that were
  `dlsym`-ing whisper.cpp or ggml symbols out of the whisper prebuild will no
  longer find them.
- **Breaking (whisper): Apple builds now force-load Xcode clang's compiler-rt
  builtins archive.** The `-Wl,-force_load,<clang_rtlib>` link step
  (previously parakeet-only) is required so the bare module resolves
  `__isPlatformVersionAtLeast` at load time on macOS/iOS. The build now hard
  errors when Xcode clang's compiler-rt cannot be located, instead of
  producing a prebuild that fails at `dlopen` time.
- Native error text: `errors::whisper::makeStatus` now emits the real code
  name (`MisalignedBuffer`, `NonFiniteSample`, `UnsupportedAudioFormat`, …)
  where the pre-merge whisper implementation ignored its `code` argument and
  always emitted `"WhisperError"`. Message text only — no JS driver
  pattern-matches on it — but consumers scraping the native error string will
  see different values.
- `onUpdate` / `iterate` transcript payloads are bare `TranscriptionSegment[]`
  (or a single segment) on both engines. There is no `{ type: 'segment' }`
  envelope; only the non-transcript events are discriminated
  (`{ type: 'vad' }`, `{ type: 'endOfTurn' }`).
- The public `ERR_CODES` map spans two ranges so no historical numeric code
  moved: shared verbs are canonical in whisper's `6xxx` range, parakeet-only
  names keep their `24xxx` numbers (`MODEL_NOT_FOUND` 24009,
  `INVALID_AUDIO_FORMAT` 24010, `INVALID_CONFIG` 24015, `INSTANCE_DESTROYED`
  24018, `JOB_CANCELLED` 24019). Parakeet-emitted shared verbs also stay in
  `24xxx` (e.g. a parakeet append failure is still 24003, not 6003). Every
  number from both historical tables is registered, so old codes remain
  resolvable to a name and message.
- Errors are `QvacErrorAddonASRGgml` instances (was `QvacErrorAddonWhisper` /
  `QvacErrorAddonParakeet`). Both old classes are gone; match on
  `err.code`, or on `ASRGgml.Error`.
- The native `cancel` verb takes no job id. `ASRGgml.cancel(jobId?)` still
  accepts one for source compatibility, but only the active job is cancelled.
- Benchmarks are engine-keyed: one bare server with an engine-discriminated
  `/run` entrypoint, one Python client whose `src/main.py` dispatches on the
  config's required top-level `engine:` key, `config-whisper*.yaml` /
  `config-parakeet*.yaml`, and `manual-results/{whisper,parakeet}/`.
  `scripts/run-rtf-benchmark-matrix.js` reads engine-keyed matrix entries from
  `QVAC_ASR_GGML_BENCHMARK_MATRIX_JSON` (the per-engine env vars are still
  honoured with the engine implied).

### Fixed

- **(whisper) `Float32Array` audio input is no longer corrupted.** A
  `Float32Array` chunk was previously reinterpreted as `s16le` bytes unless
  `audio_format: 'f32le'` was set, silently producing garbage transcripts. The
  chunk's own class now decides its interpretation: `Float32Array` is f32
  samples, `Int16Array` is s16 samples, and `audio_format` only describes how
  raw `Uint8Array` **bytes** are decoded. Byte views whose offset is not
  4-byte (or 2-byte) aligned are copied before reinterpretation instead of
  throwing, and a byte length that is not a whole number of samples raises
  `INVALID_AUDIO_INPUT` (6011) with the offending length. A **stream** of byte
  chunks is validated in aggregate, not per chunk: a PCM sample split across a
  chunk boundary (arbitrary socket/pipe read sizes, e.g. 1023 bytes then 1025)
  is carried over and joined with the next chunk, and only a stream that *ends*
  mid-sample is rejected. That is the same aggregate check the native decoder
  performed on the pre-merge concatenated batch buffer.
- **The `run()` buffer cap still means 500 MB of caller-supplied audio.** The
  whisper driver converts input to f32 samples in JS before `append()`, which
  doubles the byte count of `s16le` input (the default), so a naive wire-byte
  comparison against `MAX_BUFFERED_BYTES` would have halved the accepted
  duration of s16le audio from ~4.55 h to ~2.27 h at 16 kHz mono. The cap is
  scaled by the source→wire expansion factor, so the same recordings the
  pre-merge whisper package accepted are still accepted;
  `BUFFER_LIMIT_EXCEEDED` (6015) names the source format the budget is
  denominated in.
- Constructor validation and engine sniffing target the file the driver
  actually opens. Whisper honours `config.path` over `files.model`, so a real
  `config.path` alongside a placeholder `files.model` no longer throws
  `MODEL_NOT_FOUND` for a file that is never opened, and the magic-byte sniff
  reads the same file that will be loaded.
- A missing model file reports `MODEL_NOT_FOUND` (24009) even when no engine
  was declared. Existence is checked before the magic-byte sniff, which used to
  run first and rewrap the `ENOENT` as `INVALID_ENGINE` (6021).
- `ASRGgml.addon` exposes the live native interface (`undefined` before
  `load()`), as both pre-merge packages did. It is the escape hatch the SDK's
  model-wide hard cancel uses: unlike `ASRGgml.cancel()`, `addon.cancel()`
  stops the native decode without failing the active job, so a consumer's
  `for await` loop ends instead of throwing.
- **(whisper) a refused double `startStreaming()` no longer corrupts the live
  session.** The interface claimed the new job id and moved to `PROCESSING`
  before calling native, and its catch reset the job id to `null` and the state
  to `LISTENING` — so the native registry's double-start refusal clobbered the
  *running* session's bookkeeping. It now refuses up front, like the parakeet
  interface, and restores the previous state on any native failure.

### Removed

- **Breaking: `stop()`.** The whisper-only method delegated to a native `stop`
  and left the instance in a state no other verb could describe. Use
  `cancel()` to abort the active job, `unload()` to release the model, or
  `destroy()` to retire the instance.
- **Breaking: the `./parakeet` and `./parakeet.js` subpath exports** (the
  low-level `ParakeetInterface` escape hatch). The interface is internal to
  `ParakeetDriver`; drive the engine through `ASRGgml`.
- **Breaking: the `./transcription-addon` subpath export** (whisper's
  low-level addon wrapper). Same reasoning: use `ASRGgml`.
- The `TranscriptionWhispercpp` and `TranscriptionParakeet` classes. The
  default export is `ASRGgml`.
