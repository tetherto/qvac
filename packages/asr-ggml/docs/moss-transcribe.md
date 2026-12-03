# MOSS-Transcribe-Diarize engine

`engine: 'moss-transcribe'` transcribes a whole recording in one pass and
labels each segment with its speaker. This page covers the model files, batch
transcription with hotwords, and the Core ML encoder sidecar on Apple.

Snippets assume `fs` and `ASRGgml` are required as in the
[Quickstart](../README.md#quickstart), and audio is 16 kHz mono (see
[Audio input](api.md#audio-input)).

## Model

One `.gguf` holding a Whisper-shaped encoder, a 4x merge adaptor and a
Qwen3-0.6B decoder, converted from
[OpenMOSS-Team/MOSS-Transcribe-Diarize](https://huggingface.co/OpenMOSS-Team/MOSS-Transcribe-Diarize)
(Apache-2.0). It transcribes a whole recording in one pass and returns
timestamped segments labelled with the speaker (`S01`, `S02`, ...).

The native CPU encoder uses fused attention to avoid materializing full
attention score matrices.

| File | Size | Notes |
|------|-----:|-------|
| `moss-transcribe-diarize-q8_0.gguf` | ~0.98 GB | Recommended: the same WER/CER as f16 |
| `moss-transcribe-diarize-f16.gguf` | ~1.8 GB | Reference precision |
| `moss-transcribe-diarize-q5_0.gguf` | ~0.64 GB | Smallest; within 1.5 points of f16 |

It is validated for Spanish (2.1-3.9 % WER) and Chinese (9.4-12.1 % CER) on
2- to 30-minute files; English is not usable (the reference model itself
skips whole spans). A GGUF sniffs as parakeet, so always pass
`engine: 'moss-transcribe'`. On macOS and iOS its audio encoder can run on an
optional Core ML sidecar; see
[Core ML encoder sidecars](#core-ml-encoder-sidecars-apple).

## Batch `run()` with hotwords

```javascript
const model = new ASRGgml({
  files: { model: './models/moss-transcribe-diarize-q8_0.gguf' },
  config: {
    engine: 'moss-transcribe',
    mossTranscribeConfig: { useGPU: true, maxThreads: 4 }
  }
})

await model.load()

const response = await model.run(float32Samples, {   // Float32Array, 16 kHz mono
  hotwords: ['Tether', 'QVAC', 'vcpkg', 'Parakeet']  // optional, per request
})
await response
  .onUpdate((segments) => {
    for (const s of segments) console.log(`[${s.start}-${s.end}] ${s.speaker}: ${s.text}`)
  })
  .await()
```

The whole recording is transcribed in one pass, so `runStreaming()` and
`reload()` reject with `NOT_SUPPORTED` (6019). Per-call options:

- `hotwords`: up to 64 names or terms of up to 64 UTF-8 bytes each, appended to
  the model's default instruction, so they come out spelled as given;
- `prompt`: replaces the default instruction (not combined with `hotwords`);
- `maxNewTokens`: bounds the generated tokens (unset or 0 keeps the model
  default);
- `onProgress`: optional callback receiving `{ generatedTokens, maxNewTokens }`
  on the JS thread. It reports native token generation, not an audio percentage.
  A throwing callback cancels the job and rejects its response with that error.

```sh
bare examples/moss-transcribe-progress.js ./models/moss-transcribe-diarize-q8_0.gguf ./speech-16k.wav metal
```

MOSS segments include `encoderBackend`, the native route for that transcription
(`ggml`, a `coreml` label, or `mixed` when a run used both paths).
`MossTranscribeRuntimeStats` describes its token counts and `encodeMs`,
`prefillMs`, `decodeMs`, `encoderOnCoreml` and `encoderUsedCoreml` statistics.

## Options

`config.mossTranscribeConfig` sets the threads and the backend; see
[Configuration](configuration.md#moss-transcribe-diarize). To project memory
use before loading, see
[Assessing fit](assessing-fit.md#moss-transcribe-diarize).

## Core ML encoder sidecars (Apple)

| Model | Sidecar | Inputs it takes | Runs on ggml instead |
| --- | --- | --- | --- |
| MOSS-Transcribe-Diarize | `moss-transcribe-diarize-encoder.mlmodelc` | every 30 s window: the audio encoder and adaptor run on Core ML, the decoder on ggml | only on fallback |

MOSS-Transcribe-Diarize has its own switches: `MOSS_COREML_DISABLE=1` forces
ggml, and `MOSS_COREML_COMPUTE_UNITS=cpu_and_gpu` keeps the encoder off the
Neural Engine. The default placement runs the encoder 1.79x faster than Metal
on an Apple M4, but on a large GPU the Neural Engine loses (0.57x on an M3
Ultra, 1.11x with `cpu_and_gpu`); the decoder dominates a transcription, so a
whole run gains about 5 % on the M4. Its placement is not reported in
`getBackendInfo()` or `RuntimeStats`. Export it with
`engines/parakeet/scripts/export-moss-transcribe-encoder-coreml.py`; see the
[MOSS-Transcribe-Diarize guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/moss-transcribe.md#core-ml-encoder-sidecar).

## Examples

See [MOSS-Transcribe-Diarize examples](examples.md#moss-transcribe-diarize).
