# Qwen3-TTS

Qwen3-TTS is a multilingual text-to-speech family at 24 kHz. Its Base
checkpoints clone a voice from a reference recording, CustomVoice checkpoints
speak with preset speakers, and VoiceDesign checkpoints build a voice from a
natural-language description. This page covers usage, voices, streaming,
options and GPU use.

## Requirements

The engine runs on Fabric's libllama (the talker) and libmtmd (the speaker
encoder, code predictor and waveform decoder), so the addon links the installed
`@qvac/fabric` and needs one whose libmtmd has the Qwen3-TTS generation API
(qvac-fabric 12429.4.0 or later). A build against an older `@qvac/fabric` stops
at configure with a message naming the missing API.

## Usage

A checkpoint is two GGUFs from the same conversion: the talker
(`qwen3-tts-q5_k_m.gguf`, `Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf`) and its
projector (`qwen3-tts-codec-f16.gguf`, `mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf`).
Name them with `files.qwen3TtsModel` and `files.qwen3TtsCodec`, or put both in
`modelDir`. A `modelDir` holding two talkers or two projectors is rejected
rather than guessed, because the pair must match.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_QWEN3_TTS,
  files: {
    qwen3TtsModel: './models/Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf',
    qwen3TtsCodec: './models/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf'
  },
  referenceAudio: './voices/me.wav',
  config: { language: 'en' },
  opts: { stats: true }
})
await model.load()
await model.run({ input: 'The morning train has arrived.' })
```

`config.language` takes `auto` (the default) or one of `zh`, `en`, `de`, `it`,
`pt`, `es`, `ja`, `ko`, `fr` and `ru`, or the English name of the language, in
any case. The output is 24 kHz mono; `config.outputSampleRate` accepts only
`24000`, and the LavaSR enhancer and denoiser are not supported.

The [upstream engine guide](https://github.com/tetherto/qvac-fabric/blob/ae1496bb63075f4c1ec64e3d5b90e0b5b2d97095/engines/speech/tts/docs/qwen3-tts.md)
covers converting the official weights and the quantization tiers that keep
the speech intelligible.

## Voices

Which fields a checkpoint reads depends on its variant:

| Checkpoint | Fields |
| --- | --- |
| 0.6B and 1.7B Base | `referenceAudio` for speaker-embedding cloning, plus `referenceText` for transcript-conditioned cloning |
| 0.6B CustomVoice | `voice`, a preset speaker stored in the projector; the first preset when omitted |
| 1.7B CustomVoice | `voice`, and an optional style `instruct` |
| 1.7B VoiceDesign | `instruct`, a description of the voice and delivery; required |

`voice` and `referenceAudio` are two speaker sources, so one synthesis takes
only one of them, and `referenceText` needs the `referenceAudio` it
transcribes. `instruct` is a string here; CosyVoice3's control objects are
rejected. `maxReferenceSeconds` limits how much of the recording the speaker
encoder reads (an integer, engine default 30); transcript-conditioned cloning
is also bounded by the codec's own 30-second limit.

Every voice field is accepted at construction, on `reload()`, and per call,
including on the `runStream()` / `runStreaming()` options, where it stays
fixed for the response. A per-call `voice` or `referenceAudio` replaces the
configured speaker together with its transcript; a per-call `referenceText`
alone corrects the configured transcript; a per-call `instruct` replaces the
configured one. Conflicts are rejected before the job is queued. Voice fields
are strings. On `reload()`, `''` clears only its own field, so clearing an
unused one keeps the active speaker, and clearing `referenceAudio` also drops
its `referenceText`; any other non-string value is refused and leaves the
configured voice in place. A preset `voice` matches the checkpoint's speaker
names case-insensitively.

```js
// CustomVoice, with a style instruction for one call
await model.run({
  input: 'Good evening, and welcome back.',
  voice: PRESET_SPEAKER, // a speaker name from the CustomVoice projector
  instruct: 'Warm and unhurried.'
})
```

The emotion and pace controls are not supported; describe the delivery in
`instruct` instead.

## Streaming

`runStream(text)`, `runStreaming(asyncIterable)` and
`run({ input: text, streamOutput: true })` emit PCM as codec frames decode:
the first four 80 ms frames arrive as one chunk, then eight frames at a time.
Ordinary `run()` keeps batch synthesis. The engine sizes its own chunks, so
`streamChunkTokens` and `streamFirstChunkTokens` are rejected.
`interleaveText: true` feeds the text to the talker alongside the codes it
generates instead of prefilling it, in either output mode.

## Options

| Option | Default | Notes |
| --- | --- | --- |
| `temperature` | 0.9 | `>= 0`; 0 decodes greedily |
| `topK` | 50 | integer `>= 1` |
| `topP` | 1.0 | in `(0, 1]` |
| `repeatPenalty` | 1.05 | `>= 1` |
| `maxFrames` | 512 | generation cap in 80 ms frames (12.5 per second of audio); 0 = engine default |
| `seed` | 1234 | integer `>= 0` |
| `threads` | 4 | integer `>= 1` |
| `nCtx` | 1024 | talker context, integer `>= 1` |
| `interleaveText` | `false` | see [Streaming](#streaming) |
| `maxReferenceSeconds` | 30 | see [Voices](#voices) |

All of them are reloadable. The integer knobs go to the engine as signed
32-bit integers, so values above 2147483647 are refused. `response.stats`
reports `generatedFrames` and `firstAudioMs`, and `tokensPerSecond` counts
codec frames.

## GPU and Core ML

Qwen3-TTS runs on CPU by default. Set `config.useGPU: true` or `nGpuLayers`
to run the talker and the projector graphs on the first GPU, or name a device
with `config.backend` (for example `MTL0`, `CUDA0` or `Vulkan0`).

The engine does not fall back to CPU. `load()` rejects with
`InitializationFailed` when `useGPU: true` or a non-zero `nGpuLayers` finds
no usable GPU, and when `config.backend` names a device that is not
available. To run on CPU, leave `useGPU` unset or `false`, or set
`config.backend: 'cpu'`. `response.stats.gpuUnsupported` is always `0` for
Qwen3-TTS.

On macOS and iOS, `files.qwen3TtsCoreml` names a compiled Core ML code
predictor (`.mlmodelc`) exported from the exact projector GGUF with
qvac-fabric's `tools/mtmd/export_qwen3tts_coreml.py`; it is never discovered
from `modelDir`. The talker and the waveform decoder stay on the ggml backend.

The predictor needs an `@qvac/fabric` built with
`MTMD_QWEN3TTS_COREML=ON`. The published `@qvac/fabric` 0.40.0 is built
without it, so with that package the predictor runs on ggml:
`response.stats.coremlStatus` reports `3`, and `coremlStrict: true` makes
`load()` reject. With a Fabric built with the predictor, one that fails falls
back to ggml unless `coremlStrict: true`, which makes that failure stop
synthesis instead. `coremlStrict` needs `files.qwen3TtsCoreml`.
`coremlStatus` reports `0` (no predictor), `1` (loaded, not used yet), `2`
(running on Core ML) or `3` (running on ggml instead); streams report the
last chunk's value.
