# API reference

This page covers the `ASRGgml` class: its methods and constructor options,
how the engine is selected, the audio it accepts, and the payloads `run()` and
`runStreaming()` emit.

This package replaces `@qvac/transcription-whispercpp` and
`@qvac/transcription-parakeet`. See [CHANGELOG.md](../CHANGELOG.md), the merged package's history
starting at `0.1.0`, for the breaking changes the merge introduced.

## Contents

- [Methods](#methods)
- [Constructor options](#constructor-options)
- [Engine selection](#engine-selection)
- [Audio input](#audio-input)
- [Output payloads](#output-payloads)
- [Engine-specific segment fields](#engine-specific-segment-fields)

## Methods

Every verb has one signature and one meaning regardless of engine.

| Member | Description |
| --- | --- |
| `new ASRGgml({ files, config?, engine?, enableStats?, logger?, exclusiveRun? })` | Resolves the engine, validates model files and the engine config vocabulary. Throws on any problem — nothing is deferred to `load()`. |
| `load()` | Creates the native instance and activates the model. Calling it on a loaded instance unloads first. Throws `INSTANCE_DESTROYED` after `destroy()`. Parakeet builds its engine on a worker thread, so the event loop keeps running during the load. |
| `run(audio, options?)` | Batch transcription. Returns a `QvacResponse`; drain it with `onUpdate(cb)` (push) or `iterate()` (pull). `options` (`hotwords`, `prompt`, `maxNewTokens`) is moss-transcribe only; the other engines reject a non-empty object. |
| `runStreaming(audio, opts?)` | Duplex/VAD-segmented streaming. Resolves once the native session is open; `opts` is the engine's streaming vocabulary. |
| `reload(newConfig?)` | Applies an engine-scoped partial config in place where possible. Rejects with `NOT_SUPPORTED` (6019) on an engine whose driver has no native reload. |
| `cancel(jobId?)` | Cancels the active job **and fails it**, so a draining `iterate()` throws. The native verb takes no id; `jobId` is accepted for source compatibility only. |
| `status()` | Native state string. Before `load()`, rejects with `FAILED_TO_GET_STATUS`: 6004 for Whisper and 24004 for Parakeet. |
| `addon` | The native interface, or `undefined` before `load()` (not cleared by `unload()`, as in both pre-merge packages). Escape hatch for a native hard cancel that stops the decode *without* failing the job (what the SDK's model-wide `cancel` uses). Not otherwise part of the supported surface. |
| `unload()` / `destroy()` | Release the model / retire the instance. |
| `getState()` | `{ configLoaded, weightsLoaded, destroyed }`. |
| `getEngineType()` | `'whisper'` \| `'parakeet'` \| `'moss-transcribe'`. |
| `getBackendInfo()` | `BackendInfo` or `null` before `load()`. Parakeet reports `supportsCacheAwareStreaming` for the loaded checkpoint. |
| `getCoremlStatus()` | Parakeet: the live Core ML status, `{ model, speakerAttribution? }`, or `null` before `load()` completes and after `unload()`. `null` on the other engines. See [Core ML options](parakeet.md#core-ml-options-status-and-prewarm). |
| `coremlPrewarm({ scope?, wait? })` | Parakeet: requests Core ML sidecars after `load()` and resolves with each engine's group result. Rejects with `NOT_SUPPORTED` (6019) on the other engines. |
| `pause()` / `unpause()` | Always reject with `NOT_SUPPORTED` (6019). No engine implements a correct pause/resume. |

## Constructor options

| Option | Default | Description |
| --- | --- | --- |
| `files.model` | — | **Required.** Path to the `.bin` (whisper) or `.gguf` (parakeet) checkpoint. Must exist. |
| `files.vadModel` | — | Whisper streaming only: path to the Silero VAD model. Must exist if given. |
| `config` | — | Engine-scoped config; **must** carry `engine` when present. |
| `engine` | — | Alias for `config.engine`, used when `config` is omitted. |
| `enableStats` | `true` | Attach `RuntimeStats` to the job-end payload. |
| `logger` | `null` | A `@qvac/logging` `LoggerInterface`. |
| `exclusiveRun` | `true` | Serialize `run()` calls to completion on the inference lane; `runStreaming()` holds that lane for session setup only. `reload`/`unload`/`destroy` serialize on a **separate** lifecycle lane, so teardown pre-empts an in-flight `run()` instead of queueing behind it. |

## Engine selection

The engine is resolved **once, in the constructor**, from three sources in
strict precedence order:

1. **`config.engine`** — authoritative, and the recommended form. If `config`
   is supplied at all, it must carry `engine`; a missing or unrecognized value
   throws `INVALID_ENGINE` (6021).
2. **`engine`** — a top-level convenience alias, used only when `config` is
   omitted entirely. Unrecognized values throw `INVALID_ENGINE`.
3. **Model-file sniffing** — last resort when neither is given. The first four
   bytes of `files.model` are read: `GGUF` ⇒ parakeet, anything else ⇒ whisper.

**Sniffing is a convenience for scripts, not an integration path.** It opens
the model file synchronously inside the constructor, it cannot distinguish a
GGUF whisper build from a GGUF parakeet build, and it throws `INVALID_ENGINE`
if the file exists but cannot be read (a missing file is reported first, as
`MODEL_NOT_FOUND` (24009)). Library and SDK callers should always pass
`config.engine` explicitly.

Validation and sniffing both target the file the driver actually opens: for
whisper that is `config.path` when set, otherwise `files.model`; parakeet only
ever loads `files.model`.

`getEngineType()` reports the resolved engine; `ASRGgml.ENGINE_WHISPER`,
`ASRGgml.ENGINE_PARAKEET` and `ASRGgml.ENGINE_MOSS_TRANSCRIBE` are available as
statics. A MOSS-Transcribe-Diarize GGUF sniffs as parakeet, so pass
`engine: 'moss-transcribe'` explicitly.

## Audio input

Every engine takes **16 kHz mono** audio. `run()` and `runStreaming()` accept a
stream, an iterable, a single chunk, or an array of chunks. A chunk's *class*
decides how it is interpreted:

| Chunk type | Interpretation |
| --- | --- |
| `Float32Array` | f32 samples in `[-1, 1]` |
| `Int16Array` | s16 samples |
| `Uint8Array` | raw bytes, decoded as `s16le` by default; whisper's `whisperConfig.audio_format: 'f32le'` switches the byte interpretation |

`audio_format` accepts `'s16le'`, `'f32le'` and `'decoded'` (an alias for
`'f32le'`); anything else throws `INVALID_AUDIO_FORMAT` (24010) rather than
being decoded as little-endian s16. It only ever describes raw `Uint8Array`
bytes — it never reinterprets a typed array.

A byte length that is not a whole number of samples raises
`INVALID_AUDIO_INPUT` (6011). In a **stream** of byte chunks the check is
applied in aggregate, so a sample split across a chunk boundary (arbitrary
socket/pipe read sizes) is carried over into the next chunk; only a stream
that ends mid-sample is rejected.

### `run()` buffer cap

Every chunk of one `run()` call is normalized to Float32 and batched into a
single native `process()` call. Whisper and Parakeet both cap that buffer at
500 MiB, but they count it differently and raise different errors:

- **Whisper** counts **caller-supplied** audio: ≈4.55 h of 16 kHz mono
  `s16le` (the default byte format) or ≈2.27 h of 16 kHz mono `f32le`, which
  needs no expansion on the way to native. Exceeding it raises
  `BUFFER_LIMIT_EXCEEDED` (6015), whose message names the source format the
  budget is denominated in.
- **Parakeet** counts the normalized Float32 audio, so its cap is ≈2.27 h of
  16 kHz mono whatever the input byte format; `s16le` input reaches it at half
  the caller-supplied bytes Whisper allows. Exceeding it raises Parakeet's
  `BUFFER_LIMIT_EXCEEDED` (24017).

For longer captures use `runStreaming()`, which feeds the engine as audio
arrives, or split into sequential `run()` calls.

## Output payloads

`run()` / `runStreaming()` output payloads are:

- bare `TranscriptionSegment[]` (or a single segment) for transcripts — there
  is no `{ type: 'segment' }` wrapper;
- `{ type: 'vad', speaking, score, source, timestamp?, chunkIndex?, speakerId? }` for
  voice-activity events, emitted on each speech/silence change. `source` is
  `'silero'` (Whisper streaming), `'energy'` (Parakeet ASR energy detector;
  `score` is the window RMS), or `'sortformer'` (Parakeet speaker activity;
  `speakerId` names the dominant speaker when speech starts). Parakeet events
  carry `timestamp`, in seconds from the start of the session;
- `{ type: 'endOfTurn', source, silenceDurationMs?, timestamp?, chunkIndex?, confidence? }`
  for turn boundaries. Parakeet forwards native timing and confidence;
  Whisper retains its silence-duration payload.

## Engine-specific segment fields

Engine-specific segment fields:

- Whisper segments carry `noSpeechProb`, and `language` whenever whisper
  reports one (the decoded language, the detected one under
  `language: 'auto'`). With
  `token_timestamps: true` they add `tokens: [{ text, start, end,
  probability }]` (special tokens left out); with `tdrz_enable: true` on a
  tinydiarize model they add `speakerTurnNext`.
- Parakeet Sortformer keeps the `"Speaker N: start - end"` text and adds the
  same data in structured form: a streamed diarization segment carries
  `speakerId`, and the offline transcript carries
  `speakerSegments: [{ speakerId, start, end }]`, one entry per text line.
- Parakeet with `speakerAttribution` returns transcription text with
  `speakerId`, `start`, `end` and `isFinal: true` for each retained turn.
- MOSS-Transcribe-Diarize segments carry `speaker` (the model's `"S01"`,
  `"S02"`, ... label) and `speakerId` (the same speaker, 0-based), with
  `start`/`end` in seconds.
