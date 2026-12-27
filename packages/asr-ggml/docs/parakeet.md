# Parakeet engine

`engine: 'parakeet'` runs NVIDIA Parakeet, TranscribePsy and Indic Conformer
ASR checkpoints, and the Sortformer and Nemotron 3 Diarization speaker models,
through the parakeet engine of `speech-cpp`. This page covers the models, batch
transcription, text per speaker turn, diarization probabilities, duplex and TDT
streaming, and Core ML sidecars on Apple.

Snippets assume `fs` and `ASRGgml` are required as in the
[Quickstart](../README.md#quickstart), and audio is 16 kHz mono (see
[Audio input](api.md#audio-input)).

## Contents

- [Models](#models)
- [Batch transcription](#batch-transcription)
- [Text per speaker turn](#text-per-speaker-turn)
- [Offline diarization probabilities](#offline-diarization-probabilities)
- [Duplex streaming](#duplex-streaming)
- [TDT streaming](#tdt-streaming)
- [Options](#options)
- [Core ML encoder sidecars (Apple)](#core-ml-encoder-sidecars-apple)
- [Core ML options, status and prewarm](#core-ml-options-status-and-prewarm)
- [Examples](#examples)

## Models

Single-file `.gguf` checkpoints. **The model type is auto-detected from the
GGUF metadata** — there is no `modelType` to pass.

| Variant | Languages | Decoder | ~Size (q8_0) | Notes |
|---------|-----------|---------|-------------:|-------|
| **CTC** (`parakeet-ctc-0.6b`) | English | argmax CTC | ~700 MiB | Fast, no punctuation/capitalization |
| **TDT** (`parakeet-tdt-0.6b-v3`) | ~25 | RNN-T greedy + duration | ~715 MiB | Recommended default; PnC + language auto-detect |
| **Unified** (`parakeet-unified-en-0.6b`) | English | RNN-T | ~715 MiB | One checkpoint for batch and cache-aware streaming at 80/160/560/1040 ms; PnC |
| **TranscribePsy EU** (`transcribepsy-250m-eu`) | 25 European | RNN-T greedy + duration | — | Full model with six CAFE adapters and a language gate embedded in one GGUF; `parakeetConfig.language` selects `en`, `other`, or `auto`; on Apple, optional Core ML sidecars run both routes and the gate |
| **TranscribePsy EU-sub** (`transcribepsy-250m-eu-sub`) | 8 European | RNN-T greedy + duration | ~291 MiB | 254M distilled from TDT v3 for Dutch, English, French, German, Italian, Polish, Portuguese and Spanish; PnC; long recordings use the 60 s / 25 % windows it recommends; Core ML distribution runs encoder and decoder on the Neural Engine |
| **TranscribePsy 2** (`transcribepsy2-0.6b`) | ~25 | RNN-T greedy + duration | ~715 MiB | TDT v3 architecture; 60 s / 25 % long-form windows; streams from 2 s chunks; optional [Clean Mode](#transcribepsy-2) adapter (+53 MiB) |
| **TranscribePsy 2 EU-sub** (`transcribepsy2-250m-eu-sub`) | 8 European | RNN-T greedy + duration | ~291 MiB | EU-sub architecture and languages; 60 s / 25 % long-form windows; streams from 2 s chunks |
| **EOU** (`parakeet-eou-120m-v1`) | English | RNN-T greedy + `<EOU>` | ~132 MiB | Streaming-trained; native end-of-turn token |
| **Indic Conformer CTC** (`indic-conformer-ctc`) | Indic aggregate | argmax CTC + language mask | ~701 MiB | Multilingual Indic; set `parakeetConfig.language` (e.g. `"hi"`) |
| **Sortformer v1** (`sortformer-4spk-v1`) | n/a | Diarization head (sliding history) | ~141 MiB | 4-speaker. Default for **offline** diarization |
| **Sortformer v2.1 + AOSC** (`diar_streaming_sortformer_4spk-v2.1`) | n/a | Diarization head + speaker cache | ~141 MiB | 4-speaker. Default for **streaming** diarization; AOSC anchors speaker slots across silence, auto-detected from GGUF metadata |
| **Nemotron 3 Diarization** (`Nemotron-3-Diarization`) | n/a | Diarization head + speaker cache | ~102 MiB | Up to 8 speakers, 10 ms probabilities, offline and AOSC streaming; official q8_0 GGUF |

On macOS and iOS, TDT, Unified, EOU, and Sortformer v2.1 can also run their
encoder on an optional Core ML sidecar, and TranscribePsy EU-sub's published Core ML
distribution runs its encoder and TDT decoder on the Neural Engine. The full
TranscribePsy EU model takes one sidecar for its English trunk, one for its
adapters and one for its language gate. Nemotron 3
Diarization and Sortformer v2.1 can run their whole network on Core ML
diarizer sidecars. CTC and Indic Conformer CTC cannot use a sidecar with the
pinned engine, and Sortformer v1 has none. See
[Core ML encoder sidecars](#core-ml-encoder-sidecars-apple).

TranscribePsy EU-sub is published ready to run by
[QVAC on Hugging Face](https://huggingface.co/qvac/TranscribePsy-250M-EU-sub-gguf);
its model card states the license. Upstream `.nemo` checkpoints are NVIDIA's; see the
[Parakeet model cards](https://huggingface.co/collections/nvidia/parakeet-asr-models-66b50d5a37b9580ee4ba93c2)
for the per-checkpoint NVIDIA Open Model License terms.

### TranscribePsy EU

The full **TranscribePsy-250M-EU** model uses `engine: 'parakeet'` with a GGUF
converted from its NeMo checkpoint, CAFE adapters and language gate. Set
`parakeetConfig.language` to `"en"` for the English trunk or `"other"` for
the non-English adapters. `"auto"` (also the behavior when omitted) runs the
gate on the first 20 seconds of audio and selects the route before transcription.
All runtime weights are in the GGUF, so every ggml backend runs it without
other files. On macOS and iOS both routes and the gate also run on Core ML
when the model's own sidecars sit next to the GGUF; the EU-sub sidecars do not
contain its adapters and are rejected. See the
[native conversion guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/models.md#transcribepsy)
for checkpoint acquisition and conversion, and
[Core ML encoder sidecars](#core-ml-encoder-sidecars-apple) for the bundles.

### TranscribePsy 2

**TranscribePsy2-0.6B** and **TranscribePsy2-250M-EU-sub** are published as
ready-made GGUFs by QVAC on Hugging Face
([0.6B](https://huggingface.co/qvac/TranscribePsy2-0.6B-ggufs),
[250M-EU-sub](https://huggingface.co/qvac/TranscribePsy2-250M-EU-sub-ggufs)).
They load as TDT models with no language to set, use the 60 s / 25 % long-form
windows, and stream from 2,000 ms chunks (see [TDT streaming](#tdt-streaming)).

The 0.6B model also has **Clean Mode**: an adapter that writes edited text
without fillers, repeated words and false starts. The published GGUFs
transcribe verbatim; Clean Mode needs a GGUF that carries the adapter, made
with the engine's converter as the
[native conversion guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/ae1496bb63075f4c1ec64e3d5b90e0b5b2d97095/engines/speech/parakeet/docs/models.md#transcribepsy2) describes (53 MiB on top of
any quantization). Such a GGUF still transcribes verbatim by default, and
`parakeetConfig.cleanMode: true` selects Clean Mode when the model loads:

```js
const model = new ASRGgml({
  files: { model: 'models/transcribepsy2-0.6b-cleanmode.q8_0.gguf' },
  config: { engine: 'parakeet', parakeetConfig: { cleanMode: true } }
})
```

The load fails on a GGUF without the adapter, and switching the mode reloads
the model. Leave it off where an exact transcript matters. On macOS and iOS
both models take Neural Engine encoder and decoder sidecars exported from
their GGUF; a sidecar serves Clean Mode only when it was exported as a
dual-mode bundle (macOS 15 / iOS 18 or later), otherwise that stage runs on
ggml. See [Clean Mode on Core ML](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/ae1496bb63075f4c1ec64e3d5b90e0b5b2d97095/engines/speech/parakeet/docs/models.md#clean-mode-on-core-ml).

## Batch transcription

```javascript
const model = new ASRGgml({
  files: { model: './models/parakeet-tdt-0.6b-v3.q8_0.gguf' },
  config: {
    engine: 'parakeet',
    parakeetConfig: { useGPU: true, maxThreads: 4 }
  }
})

await model.load()

const response = await model.run(float32Samples)   // Float32Array, 16 kHz mono
const segments = []
await response
  .onUpdate((out) => {
    for (const s of Array.isArray(out) ? out : [out]) {
      // `toAppend` marks a segment that continues the previous one rather
      // than replacing it.
      if (s.text && s.toAppend) segments.push(s)
    }
  })
  .await()

console.log(segments.map((s) => s.text).join(''))
await model.unload()
```

A single `run()` call is subject to the
[`run()` buffer cap](api.md#run-buffer-cap).

## Text per speaker turn

Use an ASR GGUF as the primary model and a separate Sortformer or Nemotron 3
Diarization GGUF in `speakerAttribution.modelPath`. One instance loads and
retains both engines; repeated `run()` calls reuse them.

```javascript
const model = new ASRGgml({
  files: { model: './models/parakeet-unified-en-0.6b.q8_0.gguf' },
  config: {
    engine: 'parakeet',
    parakeetConfig: {
      backend: 'cpu',
      speakerAttribution: {
        modelPath: './models/sortformer-4spk-v1.q8_0.gguf'
      }
    }
  }
})

try {
  await model.load()
  const response = await model.run(audio16kMono)
  await response.onUpdate((segments) => {
    for (const { speakerId, start, end, text } of segments) {
      console.log({ speakerId, start, end, text })
    }
  }).await()
} finally {
  await model.unload()
}
```

The addon composes the native diarization and transcription APIs, transcribes
each retained turn and merges adjacent turns from the same speaker when
requested. `speakerId` is zero-based; `start` and `end` are seconds in the
input recording. This offline mode uses `run()`; it does not support
`runStreaming()` or `streaming: true`. Without `speakerAttribution`, the
existing plain ASR and standalone diarization modes are unchanged.

| `speakerAttribution` option | Native default | Meaning |
| --- | --- | --- |
| `modelPath` | required | Separate diarization GGUF. The primary model must support transcription. |
| `mergeSameSpeaker` | `true` | Merge adjacent retained turns assigned to the same speaker. |
| `minSegmentMs` | `200` | Minimum padded slice duration before sending it to ASR. `0` keeps short turns. |
| `padSegmentMs` | `0` | Extend the ASR audio slice around each turn; returned timestamps still describe the diarized turn. |

Omitted options use the native defaults. Durations must be non-negative
integers representable by the native API. Cancellation is checked between
diarization and each ASR turn. The existing `diarizationThreshold`
and `diarizationMinSegmentMs` override the diarizer when explicitly set; if
omitted in this mode, the native attributed API owns their defaults.
`backend` applies to both loaded engines. A load fails if either model is
unreadable or has the wrong model family.

Runnable example:

```sh
bare examples/parakeet-diarized-transcribe.js \
  --asr-model ./models/parakeet-unified-en-0.6b.q8_0.gguf \
  --diar-model ./models/sortformer-4spk-v1.q8_0.gguf \
  --audio ./examples/parakeet-samples/diarization-sample-16k.wav \
  --backend cpu
```

## Offline diarization probabilities

Standalone Sortformer and Nemotron diarization can return the native
frame-level speaker probabilities alongside the existing text and turns:

```javascript
const response = await model.run(audio, { includeSpeakerProbabilities: true })
await response.onUpdate(([segment]) => {
  const { values, frames, speakers, frameStrideSeconds } = segment.speakerProbabilities
  // values is a Float32Array; values[frame * speakers + speaker] is the probability.
  console.log({ frames, speakers, frameStrideSeconds, values })
}).await()
```

This option applies to standalone batch diarization. Omitted or `false` keeps
the compact output. Each call owns its matrix; later jobs and unloading the
model do not invalidate it. The geometry comes from the native model.

```sh
bare examples/parakeet-diarization-probabilities.js \
  ./models/sortformer-4spk-v1.q8_0.gguf \
  ./examples/parakeet-samples/diarization-sample-16k.wav cpu
```

## Duplex streaming

`runStreaming()` opens one long-lived native session for the lifetime of the
call and forwards each chunk as it arrives — no batching, no per-chunk session
recreation. Speaker IDs stay stable across appends, and an EOU model's `<EOU>`
boundaries surface both as `segment.isEndOfTurn` and as a native
`{ type: 'endOfTurn', source: 'model-eou', timestamp, chunkIndex, confidence }`
event. Event timestamps retain the native double precision. Each boundary
follows its transcript chunks, including text flushed during finalization,
so users can submit and clear accumulated text on `endOfTurn`.

```javascript
const model = new ASRGgml({
  engine: 'parakeet',                                  // no config → alias form
  files: { model: './models/parakeet-eou-120m-v1.q8_0.gguf' }
})

await model.load()

const response = await model.runStreaming(micStream, { chunkMs: 480 })
await response
  .onUpdate((out) => {
    if (out.type === 'endOfTurn') return console.log('--- turn ended ---')
    for (const s of Array.isArray(out) ? out : [out]) process.stdout.write(s.text)
  })
  .await()
```

ASR streaming segments also carry `id`, `tokenIds`, `isFinal`, `chunkIndex`
and `eotConfidence`; diarization streaming segments carry `id`, `isFinal` and
`chunkIndex`. `id` numbers the segments of one streaming session from 0, one
per emitted segment, partials included; a new session starts again at 0.
Empty final markers are delivered, so use `isFinal` rather
than non-empty text to detect native finality. VAD events include the native
`chunkIndex` (`-1` when unavailable). Confidence is the native model value;
it may be `0` when there is no EOU confidence for a segment. Plain batch ASR
and Whisper do not gain these Parakeet streaming fields.

Parakeet batch ASR also retains `tokenIds`. Streaming ASR retains the native
fractional `encoderMs` and `decoderMs` per segment. Its statistics expose
`segmentPlanMs` and `assembleMs` for native long-form planning and assembly.

To inspect every segment and event as JSON:

```sh
bare examples/parakeet-streaming-metadata.js \
  ./models/parakeet-eou-120m-v1.q8_0.gguf \
  ./examples/parakeet-samples/sample-16k.wav cpu
```

[Streaming](streaming.md#sessions) covers the session rules every engine
shares.

### Nemotron streaming cadences

Nemotron streams only at the cadences its cache-aware encoder was trained
for: 80, 160, 320, 560 or 1120 ms. `runStreaming()` checks the cadence a run
asks for (a positive run-level `chunkMs`; `0` or unset keeps the load-time
`streamingChunkMs`, where `0` or unset is the 320 ms default) before it opens
the session and rejects any other value with `INVALID_CONFIG` (24015) naming
the supported ones, leaving the model usable. A load-time `streamingChunkMs`
the model does not support never reaches `runStreaming()`: with
`streaming: true` the engine refuses it when the model loads, and `load()`
rejects with `FAILED_TO_ACTIVATE` (24006) carrying the engine's message. The
list is exposed (frozen) for callers that want to validate or offer choices
up front:

```javascript
const ASRGgml = require('@qvac/asr-ggml')
ASRGgml.NEMOTRON_STREAMING_CHUNK_MS // [80, 160, 320, 560, 1120]
```

## TDT streaming

For Parakeet TDT v3, leave both the load-time and per-call decode windows
unset to use the 30,000 ms default. The SDK fields are
`modelConfig.streamingChunkMs` and `parakeetStreamingConfig.chunkMs`. When
using the addon directly, leave `parakeetConfig.streamingChunkMs` unset or set
it to `0`, and omit `chunkMs` in `runStreaming()`. Omitting only the per-call
value inherits any explicit load-time override.
Explicit decode windows below 30,000 ms are rejected for offline TDT models
because they can drop phrases. Keep the default 10,000 ms left context and
2,000 ms right lookahead. First output typically needs one decode window plus
lookahead. You can still write small PCM chunks, and closing the stream flushes
the remaining audio. Full TranscribePsy EU uses its own streaming defaults,
and TranscribePsy 2 defaults to 2,000 ms decode windows, its minimum.

The standard TDT ggml encoder masks right-padding in attention and convolution
so padded tails cannot alter valid encoder frames. Offline TDT push streaming
still re-encodes windows, so transcript accuracy can vary with window context.

## Options

Parakeet reads `config.parakeetConfig`; see
[Configuration](configuration.md#parakeet) for every key and the per-call
`runStreaming()` overrides. Backend selection is in
[Parakeet backend selection](gpu-and-backends.md#parakeet-backend-selection).

## Core ML encoder sidecars (Apple)

The macOS and iOS prebuilds enable Core ML,
so a Parakeet model can run its FastConformer encoder on Apple Core ML (the
Neural Engine) while mel preprocessing and the decoder or speaker head stay on
the ggml backend. It is opt-in by presence: at `load()` the engine looks for a
compiled `<stem>-encoder.mlmodelc` next to the GGUF, where `<stem>` is the GGUF
name with its quantization suffix stripped, so one sidecar serves every tier
(`parakeet-tdt-0.6b-v3.q8_0.gguf` and `.f16.gguf` both resolve to
`parakeet-tdt-0.6b-v3-encoder.mlmodelc`). Sidecars load in the background:
on macOS a call runs on ggml until its sidecar is ready, on iOS it waits for
it. The NVIDIA models ship without sidecars, so a model directory behaves as
before until you stage one, or until `coreml: true` lets the engine generate
the sidecars it has templates for (see
[Core ML options](#core-ml-options-status-and-prewarm)); TranscribePsy
publishes its Core ML distribution ready-made (see the table). A missing
sidecar, an input shape it does not take, or a failed prediction falls back to
ggml, and `PARAKEET_COREML_DISABLE=1` in the process environment forces ggml.

| Model | Sidecar | Inputs it takes | Runs on ggml instead |
| --- | --- | --- | --- |
| TDT (`parakeet-tdt-0.6b-v3`) | `<stem>-encoder.mlmodelc` | inputs up to the compiled capacity (typically 15 s); shorter inputs are zero-padded | oversized inputs use ggml unless the export has a validated seam policy |
| Unified (`parakeet-unified-en-0.6b`) | `<stem>-encoder.mlmodelc` | `run()`, padded to capacity or split into overlapping windows | `runStreaming()`, which uses the cache-aware encoder |
| TranscribePsy (`transcribepsy-250m-eu-sub-coreml.gguf`, the encoder-less GGUF of the Core ML distribution) | `<stem>-encoder.mlmodelc` and `<stem>-decoder.mlmodelc` | any length: 15 s Neural Engine windows with 1.28 s of seam context; the TDT decoder runs on the Neural Engine as well | never: without its encoder sidecar that GGUF fails to load, since it carries no encoder weights. The full `transcribepsy-250m-eu-sub.gguf` behaves like TDT |
| Full TranscribePsy EU (`transcribepsy-250m-eu`) | `<stem>-encoder.mlmodelc` (English trunk), `<stem>-encoder-other.mlmodelc` (adapters) and `<stem>-encoder-gate.mlmodelc` (language gate); optionally `<stem>-decoder.mlmodelc`. Streaming and unwindowed runs also need the FP32 programs: `<stem>-encoder-flexible.mlmodelc`, `<stem>-encoder-other-flexible.mlmodelc` and `<stem>-encoder-gate-flexible.mlmodelc`, plus on macOS the optional fixed `<stem>-encoder-fp32-<frames>.mlmodelc` and `<stem>-encoder-other-fp32-<frames>.mlmodelc` | `run()` of any length: 15 s Neural Engine windows for the selected route, and the first 20 s on the gate sidecar when `language` is `"auto"`. `runStreaming()` and `longFormWindowFrames < 0` use the FP32 programs, on the GPU on macOS when a fixed capacity fits and on Core ML CPU otherwise and on iOS. The decoder sidecar batches only long offline inputs with automatic windows | when a sidecar is missing, was exported for another model or route (EU-sub bundles included) or fails a prediction: the GGUF keeps the whole encoder |
| EOU (`parakeet-eou-120m-v1`) | `<stem>-encoder.mlmodelc` | inputs of exactly the compiled mel length | every other length, including streaming windows of a different length |
| Sortformer v2.1 + AOSC, whole network | `<stem>-diarizer-<frames>.mlmodelc`, one fixed capacity per bundle (410 frames covers the default AOSC slab and batch inputs up to 32.8 s) | batch inputs and AOSC steps of up to its capacity: the conformer encoder, speaker transformer and head run on Core ML, the smallest capacity that fits is used and padded rows are masked | longer batch inputs, and every call if the bundle fails |
| Sortformer v2.1 + AOSC, encoder only | `<stem>-encoder.mlmodelc` (batch), `<stem>-encoder-bypass-pre-encode.mlmodelc` (AOSC) | used when no diarizer bundle covers the call. Batch: exactly the compiled length; AOSC: slabs up to the masked capacity (410 encoder frames for the default geometry) | other batch lengths, larger AOSC slabs; the speaker head always |
| Nemotron 3 Diarization (`Nemotron-3-Diarization`) | `<stem>-diarizer-<frames>.mlmodelc`, one fixed capacity per bundle (358 frames covers offline inputs up to 28.6 s and the default live chunk, 745 the 30 s long-form blocks and offline inputs up to 59.6 s) | offline, long-form and live calls of up to a capacity: the whole network runs on Core ML, with the smallest capacity that fits | calls above every capacity, and every call if the bundle fails |
| CTC (`parakeet-ctc-0.6b`), Indic Conformer CTC | `<stem>-encoder.mlmodelc` | `run()`, padded to capacity or split into overlapping windows | a call the sidecar cannot take |
| Sortformer v1 | none | — | always |

On macOS 15 and iOS 18 or later, the full TranscribePsy EU model also accepts
`<stem>-encoder-shared.mlmodelc` beside the GGUF. The engine discovers the
bundle automatically and uses its named `en`, `other`, and `gate` functions
in place of the three fixed encoder sidecars. An unavailable or incompatible
shared bundle falls back to the separate sidecars, then to ggml when the GGUF
contains encoder weights. Keep the FP32 programs for streaming and unwindowed
runs. The engine source includes the exporter and merger described in the
[shared-weight deployment guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/transcribepsy-eu-coreml.md#shared-weight-runtime-deployment).

For standard TDT, fixed-shape exports with `mel_valid_mask` isolate the
padding on short clips. Legacy single-input sidecars still load and need
re-exporting to get that padding mask.

Diarizer bundles load in the background, the smallest capacity from `load()`
and the others when a call first needs them (`coremlPrewarm: 'all'`
requests every capacity at `load()`). Each capacity costs 190-220 MiB of
weights. They pay off on base and Pro chips and iOS (1.4-2.7x over Metal on an
M4). A Max or Ultra GPU is as fast as the Neural Engine (0.70-1.17x on an M3
Ultra), so leave them out there. `PARAKEET_COREML_DIARIZER_DISABLE=1` ignores
them and keeps the encoder-only sidecars. `assessFit` counts the bundles a
workload can load in the host row. Diarizer bundles are not in the model
registry yet: export them with
`engines/parakeet/scripts/export-nemotron-diarization-coreml.py` and
`export-sortformer-diarizer-coreml.py`. The
[Parakeet backends guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/backends.md#core-ml-diarizer-sidecars)
gives the commands and the measured speedups.

`getBackendInfo().encoderOnCoreml` (with `encoderBackend` set to the sidecar's
label, such as `'coreml-ane'`) and `RuntimeStats.encoderOnCoreml` report that
a sidecar was ready when `load()` returned, not that a given call ran on it:
an EOU input of another length, a Unified `runStreaming()` session, or a
failed prediction still runs the encoder on ggml with the flag set. Because
sidecars load in the background, they are usually `false` and the ggml
backend right after `load()`; `getCoremlStatus()` reports the live state. For
what a job actually did, read `RuntimeStats.encoderBackend` and
`diarizerBackend` (see [Core ML options](#core-ml-options-status-and-prewarm))
or `RuntimeStats.encoderUsedCoreml`: `1` when every offline ASR transcription and
batch diarization in the job ran its encoder on Core ML, `0` when any ran on
ggml, such as a diarization longer than every staged diarizer bundle. A
speaker-attributed job counts its transcription passes.
`RuntimeStats.decoderUsedCoreml` reports the TDT decoder sidecar the same way:
`1` when every offline transcription in the job decoded on Core ML, `0` when
any decoded on ggml. `0` is the usual value for short inputs, because the
engine batches the decoder on Core ML only once a recording splits into
enough segments; jobs without an offline transcription omit the field. The
addon does not collect per-segment routing for streaming, so both fields are
absent after streaming jobs. Export sidecars with
`engines/speech/parakeet/scripts/export-encoder-coreml.py`, preferably from an `f16`
or `f32` GGUF (a quantized source works, but its rounding is baked into the
sidecar every tier shares), from the
[`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp)
tree at the ref `speech-source.json` pins; its
[Parakeet backends guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/backends.md#core-ml-encoder-sidecar)
has the per-model export commands. The
[Core ML RTF lanes](development.md#core-ml-apple-neural-engine-rtf-lanes) record what the
TDT sidecar gains over Metal.

The full TranscribePsy EU model reads two more switches from the process
environment at `load()`. `PARAKEET_COREML_COMPUTE_UNITS` (`cpu_and_ane`, `all`,
`cpu_and_gpu` or `cpu_only`) chooses where Core ML runs; the placements
without the Neural Engine use the FP32 programs. `PARAKEET_COREML_ONLY=1`
skips the ggml encoder weights once its three fixed sidecars load, which
saves their memory and leaves no ggml fallback. Export its sidecars with
`engines/parakeet/scripts/export-encoder-coreml-ane.py` (`--eu-route en`,
`other` and `gate`) and `export-decoder-coreml-ane.py`; the
[full-EU Core ML guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/transcribepsy-eu-coreml.md)
has the commands for every bundle, the decoder policy and the measurements.

## Core ML options, status and prewarm

These `parakeetConfig` keys control Core ML on Apple builds; other platforms
accept and ignore them. They follow the flat `coreml*` naming of the other
QVAC addons.

```javascript
const model = new ASRGgml({
  files: { model: './models/nemotron-3-diarization.gguf' },
  config: {
    engine: 'parakeet',
    parakeetConfig: {
      coreml: true,
      coremlCache: '/path/to/app/cache/coreml',
      coremlPrewarm: 'all'
    }
  }
})
```

- `coreml` switches Core ML:
  - `true`: use Core ML. A sidecar next to the GGUF or already in the cache is
    used, and on macOS the engine generates the missing ones it has a
    template for in the background, into `coremlCache`: the TDT 0.6B v3, CTC
    0.6B, Unified 0.6B and EOU encoders, and the Nemotron 3 Diarization and
    Sortformer v2.1 diarizers. Other models (TDT 1.1B, Indic Conformer) and
    iOS builds generate nothing and need a staged sidecar. Calls run on ggml
    while a sidecar is generated, and later loads use the cached one. A 0.6B
    encoder takes several minutes to generate and about 440 MB in the cache,
    and a generation stops when its model is unloaded, so keep the model
    loaded until `getCoremlStatus()` reports the stage `ready`. A generated
    CTC or Unified encoder takes no padding mask, so an input shorter than its
    15 s capacity runs on ggml unless `coremlUse` is `'require'`.
  - unset (default): a sidecar next to the GGUF or already in the cache is
    used, but nothing is generated.
  - `false`: ggml only. Shipped and cached sidecars are ignored, and nothing
    is generated or written to the cache. The other keys are still validated
    but have no effect.
- `coremlCache`: where generated and cached sidecars live. Unset, the engine
  reads `QVAC_COREML_CACHE_DIR`; with neither, nothing is generated. Ignored
  with `coreml: false`.
- The other keys are the engine's Core ML options. Each one is optional, and
  an unset one keeps the engine default (or its environment variable).

| Key | Values | Engine default |
| --- | --- | --- |
| `coremlUse` | `'auto'` runs sidecars once ready; `'off'` stays on ggml; `'require'` waits for each call's sidecar and throws instead of falling back to ggml | `'off'` with `coreml: false`, else `'auto'`; `PARAKEET_COREML_STRICT=1` gives `'require'` |
| `coremlGenerate` | `'never'`, `'background'`. `'background'` needs `coreml: true` | `'background'` with `coreml: true`, else `'never'` |
| `coremlWait` | `'none'` never blocks; `'construct'` makes `load()` wait until the sidecars requested at load are ready or have failed; `'call'` makes each call wait for its sidecar | `'none'` on macOS, `'call'` on iOS |
| `coremlPrewarm` | `'none'`, `'minimal'` (the encoder and the smallest diarizer capacity), `'predicted'` (the minimal set; each call requests what it needs), `'all'` (every diarizer capacity) | `'predicted'` |
| `coremlComputeUnits` | `'all'`, `'cpu_and_ane'`, `'cpu_and_gpu'`, `'cpu_only'`. A generated sidecar whose memory was not measured for those units stays on ggml (`unsupported(unvalidated_units)` in its status) | each sidecar's own; `PARAKEET_COREML_COMPUTE_UNITS` |
| `coremlStrictWaitMs` | non-negative integer: how long `'require'` waits for a sidecar | unbounded |
| `coremlMemoryBudgetBytes` | non-negative integer: the bytes a fit was assessed against | no memory-based degrade |

`coreml: false` with `coremlUse: 'auto'` or `'require'`, or with
`coremlGenerate: 'background'`, throws `INVALID_CONFIG`, as does
`coremlGenerate: 'background'` without `coreml: true`.

`PARAKEET_COREML_DISABLE=1` still overrides every option. The `prewarm` and
`prewarmAudioSeconds` keys are a separate ggml warm-up pass at `load()`; they
do not request Core ML sidecars.

With `cleanMode: true`, a stage runs on Core ML only from a dual-mode sidecar
next to the GGUF (exported with `--clean-mode`). A verbatim-only sidecar
counts as absent, and the engine never generates a Clean Mode encoder, so
with `coreml: true` and no dual-mode sidecar the transcription runs on ggml
with the adapter: `getCoremlStatus()` lists the encoder stage as `absent`
and `encoderBackend` is `'ggml'`. With `coremlUse: 'require'` and no
dual-mode encoder sidecar, `load()` fails. The `speakerAttribution` diarizer
never runs Clean Mode and takes the Core ML options as usual, generation
included.

`getCoremlStatus()` returns the engine's live Core ML status, or `null`
before `load()`, while it runs, and after `unload()`. `model` is the loaded
model's status, and `speakerAttribution` the diarizer's when
`speakerAttribution` is configured. Each lists its sidecars with their
`state` (`queued`, `loading`, `ready`, `failed`, `retired`, ...), `route`
(`prebuilt`, `cached`, `generated` or `none`) and compute label:

```javascript
await model.load()
const status = model.getCoremlStatus()
// { model: { schema: 1, engine: 'parakeet', cache_dir: '...',
//            stages: [{ stage: 'diarizer-358', state: 'loading', ... }] } }
```

`coremlPrewarm({ scope, wait })` requests sidecars after `load()` on a worker
thread. `scope` is `'minimal'`, `'predicted'` or `'all'` (default `'all'`;
`'none'` requests nothing), and with `wait: true` it resolves only once every
requested sidecar is ready or has failed. It resolves with each engine's group
result (`success`, `nothing_to_prepare`, and the final state of each sidecar),
in the same `{ model, speakerAttribution? }` shape. `unload()`, `destroy()` and
`reload()` stop a prewarm that is still waiting: it rejects with
`FAILED_TO_GET_STATUS`, and the teardown resolves once it has. Other engines
reject it with `NOT_SUPPORTED`, and their `getCoremlStatus()` returns `null`.

```javascript
const { model: result } = await model.coremlPrewarm({ scope: 'all', wait: true })
if (!result.success) console.warn('some sidecars failed', result.slots)
```

After an offline job, `response.stats` reports where the job ran:

- `encoderBackend`: offline ASR only. `'ggml'`, a Core ML label
  (`'coreml-ane'`, `'coreml-all'`, `'coreml-cpu-gpu'`, `'coreml-cpu'`), or
  `'mixed'` when the job's calls or windows ran on both.
- `diarizerBackend`: batch diarization and speaker-attributed jobs, with the
  same labels.
- `coremlPending`: present with either label. `1` when a call ran on ggml only
  because its sidecar was still loading or being generated, else `0`.

Streaming jobs carry none of the three.

## Examples

See [Parakeet examples](examples.md#parakeet).
