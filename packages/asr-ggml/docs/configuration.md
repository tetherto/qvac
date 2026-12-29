# Configuration

This page lists the configuration each engine accepts in the constructor's
`config`, and the per-call `runStreaming()` options.

Configuration vocabularies are **engine-scoped** — there is no merged config
namespace. A key belonging to one engine is rejected, not ignored, by the
other, and unknown keys throw at construction time.

## Whisper

Whisper reads `config.whisperConfig`, `config.contextParams` and `config.miscConfig`.

```javascript
const config = {
  engine: 'whisper',
  contextParams: {
    model: './models/ggml-tiny.bin',
    use_gpu: true,      // opt-in; defaults to false
    gpu_device: 0
  },
  whisperConfig: {
    language: 'en',     // 'auto' for language detection
    duration_ms: 0,
    temperature: 0.0,
    suppress_nst: true,
    n_threads: 0,
    audio_format: 's16le',
    vad_model_path: './models/ggml-silero-v5.1.2.bin',
    vad_params: {
      threshold: 0.6,
      min_speech_duration_ms: 250,
      min_silence_duration_ms: 200
    }
  },
  miscConfig: { caption_enabled: false }
}
```

The public Whisper keys, including `vad_params`, are declared by
[`WhisperConfig`](../engines/whisper/driver.d.ts). The constructor accepts a
curated subset of `whisper_full_params` covering decoder strategy, thresholds,
timestamps, VAD, and prompts.
`WhisperDriver` maps `vad_params` to the native `vadParams` object; callers
must not pass `vadParams`. Any key outside the list throws from the constructor. `contextParams` accepts only
`model`, `use_gpu`, `flash_attn`, `gpu_device`; `miscConfig` only
`caption_enabled`, `seed`. For what each flag means see the upstream
[`whisper_full_params` reference](https://github.com/ggerganov/whisper.cpp/blob/master/examples/stream/stream.cpp#L30-L96).

Notes:

- **GPU is opt-in.** `use_gpu` defaults to `false`; set it in `contextParams`.
- **Four context keys force a full reload** — `model`, `use_gpu`,
  `flash_attn`, `gpu_device`, `main-gpu`, `main_gpu`. Changing any of them destroys and rebuilds the
  whisper context (seconds, depending on model size). Everything in
  `whisperConfig` is applied in place.
- `backendsDir` (in `whisperConfig`) is deprecated and ignored. Backend
  discovery is automatic. See
  [GPU and backends](gpu-and-backends.md#backend-library-paths).
- `max_seconds` is a convenience that derives `duration_ms`.
- `carry_initial_prompt: true` prepends `initial_prompt` to every decode
  window instead of only the first.

### Whisper `runStreaming()` options

| Option | Description |
|--------|-------------|
| `emitVadEvents` / `conversationMode` | Emit `{ type: 'vad' }` as speech starts and stops. |
| `endOfTurnSilenceMs` | Emit `{ type: 'endOfTurn' }` after this much trailing silence. |
| `vadRunIntervalMs` | How often the VAD is evaluated. |

## Parakeet

Parakeet reads `config.parakeetConfig`.

```javascript
const config = {
  engine: 'parakeet',
  parakeetConfig: {
    useGPU: true,
    maxThreads: 4,
    timestampsEnabled: true,
    streaming: false     // true opens a session at load time
  }
}
```

**The authoritative vocabulary is `ParakeetConfig` in
published [`driver.d.ts`](../engines/parakeet/driver.d.ts)** — every
key is documented inline there, and any key outside it throws
`INVALID_CONFIG` (24015) from the constructor. Groups:

| Group | Keys |
| --- | --- |
| Compute | `maxThreads`, `useGPU`, `backend`, `seed` |
| Audio | `sampleRate` (16000), `channels` (1) |
| Output | `captionEnabled`, `timestampsEnabled` |
| Language | `language` — multilingual CTC id (e.g. `"hi"`); required for Indic Conformer GGUFs that advertise `parakeet.ctc.lang_*` ranges. Full TranscribePsy EU accepts `"en"` (trunk), `"other"` (CAFE adapters), or `"auto"` (gate; also the default when omitted); with `"auto"` a `runStreaming()` session buffers its first 20 s for the gate before it emits text, and a shorter one routes when the stream ends. Ignored on monolingual CTC |
| Streaming (ASR) | `streaming`, `streamingChunkMs`, `streamingEmitPartials`, `streamingEnergyVad`, `streamingEnergyVadThresholdDb`, `streamingEnergyVadWindowMs`, `streamingEnergyVadHangoverMs`, `streamingLeftContextMs`, `streamingRightLookaheadMs` |
| Streaming diarization | `streamingHistoryMs`, `streamingSpeakerVad`, `streamingSpkCacheEnable`, `streamingSpkCacheLen`, `streamingFifoLen`, `streamingChunkLeftContextMs`, `streamingChunkRightContextMs`, `streamingSpkCacheUpdatePeriod` |
| Diarization, offline and streaming | `diarizationThreshold`, `diarizationMinSegmentMs` (defaults: Sortformer 0.641 / 510 ms; Nemotron 3 0.5 / 200 ms) |
| Speaker-attributed batch ASR | `speakerAttribution: { modelPath, mergeSameSpeaker?, minSegmentMs?, padSegmentMs? }`; see [text per speaker turn](parakeet.md#text-per-speaker-turn) for its native defaults |
| Engine | `prewarm`, `prewarmAudioSeconds`, `longFormWindowFrames`, `longFormContextFrames`, `cleanMode` |
| Backends | `openclCacheDir`; `backendsDir` is deprecated and ignored |

The `streamingSpkCache*` / `streamingFifoLen` /
`streamingChunk{Left,Right}ContextMs` defaults follow the loaded model's
NeMo-port tuning. Omitted left context resolves to 80 ms for Sortformer and
0 ms for Nemotron 3 Diarization; explicitly setting 80 ms retains one
Nemotron encoder frame. There is no `modelType`: the ASR and diarization
families, including Nemotron 3 Diarization, are detected from GGUF metadata.

### Parakeet `runStreaming()` options

Parakeet `runStreaming(audio, opts)` options are per-call overrides of the same
knobs without the `streaming` prefix: `chunkMs`, `historyMs`, `leftContextMs`,
`rightLookaheadMs`, `emitPartials`, `emitEnergyVad`, `energyVadThresholdDb`,
`energyVadWindowMs`, `energyVadHangoverMs`, `emitSpeakerVad`,
`diarizationThreshold`, `diarizationMinSegmentMs`, `spkCacheEnable`,
`spkCacheLen`, `fifoLen`, `chunkLeftContextMs`, `chunkRightContextMs`,
`spkCacheUpdatePeriod`.

### Voice-activity events

Voice-activity events are opt-in. `streamingEnergyVad` / `emitEnergyVad` runs
the engine's RMS energy detector on CTC, TDT, RNN-T, and Nemotron sessions
(EOU models signal turns through `<EOU>` instead); the threshold is in dBFS
(default -35) and the hangover is how long the audio must stay below it
before the state returns to silence (default 200 ms).
`streamingSpeakerVad` / `emitSpeakerVad` reports speaker activity from either
diarization model.

### Prewarm and long-form windows

`prewarm` runs one synthetic encoder pass while loading so the first request
does not pay the GPU shader or kernel compile. `longFormWindowFrames` bounds
the offline encoder window (0 picks it from the model, a negative value
always runs one pass), which keeps memory flat on long `run()` inputs;
`cancel()` also takes effect between those windows. With 0, TranscribePsy EU-sub
gets the 60 s windows with 25 % overlap it recommends (750 frames with 94
frames of context each side); the other models get the engine's balanced
automatic windows.

### Clean Mode

`cleanMode: true` transcribes with the cleanup adapter a TranscribePsy 2 GGUF
carries: the text leaves out fillers, repeated words and false starts. It is
off by default, is fixed when the model loads (changing it reloads the model),
and the load fails on a GGUF without the adapter. Leave it off where an exact
transcript matters. With `speakerAttribution` it applies to the transcription
model only; the diarizer loads as usual. See
[TranscribePsy 2](parakeet.md#transcribepsy-2).

### Diarization models

For four-speaker streaming diarization, use the Sortformer v2.1 GGUF. For up to
eight speakers, use Nemotron 3 Diarization. Both enable their speaker cache
from GGUF metadata. Sortformer v1 remains the four-speaker offline default.

For Nemotron 3 Diarization, `longFormWindowFrames` sets when offline input
switches from one pass to the speaker cache in 30 s chunks. 0 picks 90 s; a
negative value always runs one pass, which mixes up speakers past about two
minutes and fails past 400 s. With `prewarm`, the load runs one offline pass
and one streaming chunk.

## MOSS-Transcribe-Diarize

MOSS-Transcribe-Diarize reads `config.mossTranscribeConfig`.

| Option | Default | Description |
| --- | --- | --- |
| `maxThreads` | `0` | CPU threads (0 lets the engine pick). |
| `useGPU` | `false` | Select a GPU automatically when `backend` is `auto`. |
| `backend` | `auto` | Native selector: `cpu`, `cuda`, `vulkan`, `metal`, or an exact ggml device name such as `CUDA0`, `Vulkan0` or `MTL0`. Explicit selection overrides `useGPU` and fails at load if unavailable. |
| `backendsDir` | fabric's own | Deprecated and ignored; native backend discovery is automatic. |

For example, `mossTranscribeConfig: { backend: 'cuda' }` requests CUDA even
with the default `useGPU: false`; `{ backend: 'cpu', useGPU: true }` selects
the CPU ggml backend. `auto` (or an empty selector) preserves automatic selection and fallback.
Pass the same `backend` to `assessFit({ engine: 'moss-transcribe', ... })`
to project on that device; it overrides `gpuLayers`. A missing explicit device
rejects instead of projecting on the CPU. `getBackendInfo()` reports
the resolved backend after load. CUDA, Vulkan and Metal require compatible
native `speech-cpp` libraries and the corresponding backend in the addon build.

Any other key throws `INVALID_CONFIG` (24015). Prompt, hotwords and the token
bound are per call; see
[MOSS-Transcribe-Diarize — batch `run()` with hotwords](moss-transcribe.md#batch-run-with-hotwords).

## Cohere Transcribe 2.0

Cohere Transcribe 2.0 reads `config.cohereTranscribeConfig`, and needs the audio
encoder in `files.encoder`.

| Option | Default | Description |
| --- | --- | --- |
| `maxThreads` | `0` | CPU threads (0 lets the engine pick). |
| `useGPU` | `false` | Select a GPU automatically when `backend` is `auto`. |
| `backend` | `auto` | `cpu`, `cuda`, `vulkan`, `metal`, `opencl`, or an exact ggml device name such as `CUDA0`. Explicit selection overrides `useGPU` and fails at load if the device is unavailable or the encoder does not fit on it. |

Any other key throws `INVALID_CONFIG`. Language and clean mode are per call; see
[Cohere Transcribe 2.0 — batch `run()`](cohere-transcribe.md#batch-run).
