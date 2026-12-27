# Whisper engine

`engine: 'whisper'` runs [whisper.cpp](https://github.com/ggerganov/whisper.cpp)
checkpoints for multilingual offline transcription, translation to English and
Silero-VAD-segmented live capture. This page covers the Whisper models, batch
and VAD streaming use, and the Core ML encoder sidecar on Apple.

Snippets assume `fs` and `ASRGgml` are required as in the
[Quickstart](../README.md#quickstart), and audio is 16 kHz mono (see
[Audio input](api.md#audio-input)).

## Models

Legacy single-file GGML `.bin` checkpoints from
[ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp):

| Model | Size | Description |
|-------|------|-------------|
| `ggml-tiny.bin` | 78 MB | Smallest, fastest |
| `ggml-base.bin` | 148 MB | Balanced size/accuracy |
| `ggml-small.bin` | 488 MB | Better accuracy |
| `ggml-medium.bin` | 1.5 GB | High accuracy |
| `ggml-large-v3.bin` | 3.1 GB | Best accuracy |
| `ggml-large-v3-turbo.bin` | 1.6 GB | Best accuracy, faster |

Quantized variants (`q8_0`, `q5_1`, `q5_0`) exist for all sizes. Whisper
covers ~99 languages plus translation-to-English, and the fine-tuned
per-language checkpoints listed in [NOTICE](../NOTICE) also load.

VAD model (required for `runStreaming()`), from
[ggml-org/whisper-vad](https://huggingface.co/ggml-org/whisper-vad):

| Model | Size | Description |
|-------|------|-------------|
| `ggml-silero-v5.1.2.bin` | 885 KB | Silero VAD for voice-activity detection |

## Batch transcription

The [Quickstart](../README.md#quickstart) is a Whisper batch `run()`: it
streams a raw `s16le` file into `run()` and prints segments as whisper.cpp
emits them. [Usage](../README.md#usage) shows the pull-based `iterate()` form.
For the Whisper segment fields (`noSpeechProb`, `language`, token timestamps
and the tinydiarize `speakerTurnNext`), see
[Engine-specific segment fields](api.md#engine-specific-segment-fields).

## VAD streaming

Silero VAD splits the incoming audio into utterances and each one is
transcribed as it completes. A VAD model is **required** — pass it as
`files.vadModel`, `config.vadModelPath`, or
`config.whisperConfig.vad_model_path`; a missing file throws
`VAD_MODEL_NOT_FOUND` (6018) from the constructor, and a missing path throws
`VAD_MODEL_REQUIRED` (6009) from `runStreaming()`.

```javascript
const model = new ASRGgml({
  files: {
    model: './models/ggml-tiny.bin',
    vadModel: './models/ggml-silero-v5.1.2.bin'
  },
  config: { engine: 'whisper', whisperConfig: { language: 'en' } }
})

await model.load()

const response = await model.runStreaming(micStream, {
  emitVadEvents: true,      // adds { type: 'vad', speaking, score, source }
  endOfTurnSilenceMs: 800   // adds { type: 'endOfTurn', source: 'vad-silence' }
})

for await (const out of response.iterate()) {
  if (out.type === 'vad') console.log('speaking:', out.speaking)
  else if (out.type === 'endOfTurn') console.log('--- turn ended ---')
  else for (const s of Array.isArray(out) ? out : [out]) console.log(s.text)
}
```

### Timestamps and segment ids

Every segment's `start` and `end`, its `tokens[].start` and `tokens[].end`,
and the `<|start|>`/`<|end|>` tags caption mode (`miscConfig.caption_enabled`)
puts in `text` are seconds from the start of the session. Leading silence,
pauses between utterances, and audio dropped because the session fell more
than `vad_params.max_speech_duration_s` behind all count. Segment `id`s
number every segment of the session in order, from 0.

The exception is `whisperConfig.no_timestamps`, in batch and streaming alike:
every segment's `start` and `end` are `0`, and caption mode puts no
`<|start|>`/`<|end|>` tags in `text`. `tokens[].start` and `tokens[].end`
(`token_timestamps`) still carry times.

Before the `[Unreleased]` release, each VAD slice was timed from its own start
and numbered from 0. Callers that added a slice offset to these times, or kept
their own segment counter, should drop it.

`vad_params.max_speech_duration_s` is a finite number of seconds greater than
0. Leave it out, or pass `0`, for the 30-second default. `NaN`, negative and
infinite values reject `runStreaming()` with `INVALID_CONFIG`.

For the per-call options, see
[Whisper `runStreaming()` options](configuration.md#whisper-runstreaming-options).
[Streaming](streaming.md) covers the session rules every engine shares.

## Options

Whisper reads `config.whisperConfig`, `config.contextParams` and
`config.miscConfig`; see [Configuration](configuration.md#whisper). GPU use and
device selection are in
[Whisper GPU selection](gpu-and-backends.md#whisper-gpu-selection), and
[whisper-addon-help.md](whisper-addon-help.md) explains the whisper.cpp
parameters.

## Core ML encoder sidecars (Apple)

On macOS and iOS, the Whisper encoder can run on a Core ML sidecar:

| Model | Sidecar | Inputs it takes | Runs on ggml instead |
| --- | --- | --- | --- |
| Whisper | `<model-stem>-encoder.mlmodelc` beside the GGML model (for example, `ggml-tiny-encoder.mlmodelc` beside `ggml-tiny.bin`), enabled by `speech-cpp[whisper,coreml]` on Apple | the encoder's fixed mel window | when the matching sidecar is absent or cannot be loaded; the decoder always stays on ggml |

[Core ML](gpu-and-backends.md#core-ml-apple) describes what
`encoderOnCoreml` reports.

## Examples

See [Whisper examples](examples.md#whisper).
