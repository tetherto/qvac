# CosyVoice3

CosyVoice3 (Fun-CosyVoice3-0.5B) is an instruct-conditioned text-to-speech
engine at 24 kHz, strong on Chinese and its dialects, with zero-shot and
cross-lingual voice cloning. This page covers its model directory,
instructions, voice cloning, options and the Core ML sidecars on Apple.

For runnable scripts, see [Examples](examples.md#cosyvoice3).

## Model files

CosyVoice3 loads from a model directory (default `models/cosyvoice3/`); see
[Model files](models.md#model-files) for the layout. It is not in the registry
download, so stage it from locally converted files. CosyVoice3
resolves each component by filename prefix and does not rank quantizations, so
stage one file per component or name it explicitly with
`files.cosyvoiceFlowModelPath` / `cosyvoiceHiftModelPath`. Which flow tier is
fastest depends on the backend — `q8_0` on Vulkan / CUDA, `f16` on Metal,
`bf16` on AVX512-BF16 CPUs and `f16` on other CPUs — and the `f16` HiFT is the
recommendation everywhere.

## Instruct

Beyond [`emotion` / `pace`](configuration.md#emotion-and-pace), CosyVoice3 accepts a natural-language
instruction for the controls that have no canonical cross-engine vocabulary
yet: Chinese dialect, volume, and playful style.  Point the addon at the model
directory (auto-detected from `cosyvoice3-llm-*.gguf`) and set `instruct` —
either a raw instruction string, or a structured object with up to one control,
resolved by precedence `dialect > volume > style`:

```js
const model = new TTSGgml({
  files: { cosyvoiceModelDir: './models/cosyvoice3' },
  instruct: { dialect: 'cantonese' } // or { volume: ... } / { style: ... } / a raw string
})
await model.load()
await model.run({ input: 'Hello from an on-device C++ pipeline.' })
```

`instruct` counts toward the one-instruction rule, so combining it with
`emotion` or `pace` throws.  An unknown `instruct` key or an invalid value
throws at construction, listing the valid set; with nothing set the model runs
zero-shot on the baked voice (or a [cloned one](#voice-cloning) — `instruct`
composes with `referenceAudio`, the instruction driving dialect/style while
the clone supplies the timbre).  Other CosyVoice3-only options: `promptText`
(the reference transcript — see Voice cloning); `streamLeftContextTokens` is
reserved / not yet effective (the pinned engine accepts but does not read it).
CosyVoice3 emits native **24 kHz** and runs on **CPU** by default; GPU offload
is opt-in via `useGPU` / `nGpuLayers` on Metal (Apple), Vulkan (desktop
Linux / Windows), and Android's OpenCL/Adreno path (`openclCacheDir` persists
its compiled-kernel cache), with other hosts falling back to CPU.

## Voice cloning

CosyVoice3 clones **zero-shot or cross-lingual**, selected by whether the
reference's transcript is provided — the same rule as the upstream
frontends.  At `load()` the native front-end tokenizes the recording
(speech_tokenizer_v3), extracts the CAM++ speaker embedding and the prompt
mel, and replaces the baked default voice; the one-time bake costs about a
second of CPU for a short clip.

Zero-shot — transcript given, so the LM is prompted with the transcript and
the reference's speech tokens (best fidelity in the reference's language):

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_COSYVOICE3,
  files: { cosyvoiceModelDir: './models/cosyvoice3' },
  referenceAudio: './voices/me.wav',
  promptText: 'Exactly what the recording says, verbatim.'
})
```

Cross-lingual — no transcript, timbre-only conditioning through the flow
(best when synthesizing a different language than the reference):

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_COSYVOICE3,
  files: { cosyvoiceModelDir: './models/cosyvoice3' },
  referenceAudio: './voices/me.wav'
})
```

`examples/cosyvoice-tts.js` demonstrates both modes end to end
(`--reference-audio` / `--prompt-text`).

The recording must be 0.5-30 s (hard limits; 5-15 s of clean speech clones
most reliably) with finite samples; multichannel input is downmixed to mono
by the engine.  Cloning needs the two add-on GGUFs —
`cosyvoice3-s3tok-*.gguf` (speech tokenizer, f16 or q8_0) and
`cosyvoice3-campplus-*.gguf` (speaker encoder) — auto-discovered under
`files.cosyvoiceModelDir` by those name prefixes, or passed explicitly as
`files.cosyvoiceS3tokModel` / `files.cosyvoiceCampplusModel`.  They are
required **only** when `referenceAudio` is set; every failure (missing
GGUFs, unreadable or out-of-range audio) rejects the load rather than
silently keeping the baked voice.  `instruct` composes with a cloned voice:
the instruction drives dialect/style while the clone supplies the timbre.
The reference is fixed at construction: there is no per-call reference
(unlike Audio8), and `reload()` re-bakes the *same* recording rather than
accepting a new one, so changing voices means constructing a new instance.

## Options

CosyVoice3's `greedy`, `forceSpeechTokens` and speech-token replay are in
[Native engine controls](configuration.md#native-engine-controls);
`flowCutPrompt`, `instruct`, `promptText` and the per-component file overrides
are in [Constructor options](configuration.md#constructor-options).

## Core ML sidecars

Apple builds support optional CosyVoice3 Core ML sidecars through the native
`speech-cpp` 2026-10-19 dependency. Export and placement details are in the
[CosyVoice3 Core ML guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/cosyvoice3.md#core-ml-sidecars).

The LM, flow frontend/decoder, F0 predictor and HiFT vocoder use resident
sidecars when present and fall back to ggml when unavailable. HiFT exports
use FP32 for waveform parity. Core ML chooses operation placement, so a
sidecar does not guarantee ANE execution or a speed improvement.
When a sidecar is present, `assessFit` answers `unknown`, since the sidecar's
memory usage is not projected.
