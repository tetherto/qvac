# Chatterbox

Chatterbox is a text-to-speech engine with an English Turbo model and a
multilingual model, both at 24 kHz with voice cloning and native chunk
streaming. This page covers its model files, voice cloning, options and the
Core ML sidecars on Apple.

For runnable scripts, see [Examples](examples.md#chatterbox).

## Model files

Turbo (English) loads `chatterbox-t3-turbo.gguf` + `chatterbox-s3gen.gguf`;
multilingual (en/es/fr/de/pt/it/zh/ja/ko/…) loads `chatterbox-t3-mtl.gguf` +
`chatterbox-s3gen-mtl.gguf`. Both download from the model registry. See
[Model files](models.md#model-files) for the layout and
[Downloading and converting](models.md#downloading-and-converting).

## Voice cloning

Pass a mono wav ≥ 5 s of clean speech — the engine does the loudness
normalisation (−27 LUFS), resampling, and all conditioning (VoiceEncoder,
CAMPPlus, S3TokenizerV2, mel extraction) natively at `load()` time:

```js
const model = new TTSGgml({
  files: { modelDir: './models' },
  referenceAudio: './voices/me.wav',
  config: { language: 'en' }
})
```

Alternatively point at a pre-baked profile directory produced by the
upstream CLI's `--save-voice DIR` (loads `.npy` tensors; skips the
preprocessing entirely):

```js
new TTSGgml({
  files: { modelDir: './models' },
  voiceDir: './voices/me/',
})
```

When both are supplied, missing tensors in `voiceDir` are backfilled
from `referenceAudio`.

## Options

Chatterbox's own options (`nCtx`, `kvCacheType`, `nPredict`,
`maxSentenceChars`, `crossfadeMs`, `repeatPenalty`, the CFM step counts, and
the multilingual-only `exaggeration` / `cfgWeight` / `minP`, `mecabDictDir`
and `cangjieTsvPath`) are listed in
[Constructor options](configuration.md#constructor-options). `speed` is an
exact speaking-rate multiplier; Chatterbox does not support `emotion` or
`pace` (see [Emotion and pace](configuration.md#emotion-and-pace)).
`streamChunkTokens`, `streamFirstChunkTokens`, `streamLeftContextTokens` and
`cfmSteps` tune native chunk streaming; see
[Chunk streaming](streaming.md#chunk-streaming).

## Core ML sidecars

Apple builds support optional Chatterbox Turbo and Multilingual Core ML
sidecars for the S3Gen encoder, CFM estimator and HiFT vocoder through the
native `speech-cpp` 2026-10-30 dependency. Export and placement details are in
the [Chatterbox Core ML guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/chatterbox.md#core-ml-sidecars).

The three stages run on the Neural Engine when their sidecars sit next to the
S3Gen GGUF and fall back to ggml when unavailable; T3 keeps the GPU. Set
`maxSentenceChars` (the reference CLI uses 180) so S3Gen vocodes each sentence
on the Neural Engine while T3 decodes the next one: on an Apple M2 a
three-sentence prompt then synthesizes in 31% (Turbo) and 33% (Multilingual)
less time than on Metal. Without a split there is nothing to overlap, so a call
gains only the S3Gen time. The first use of each sidecar function by an
executable compiles it for the Neural Engine (3 to 26 s per function on an M2;
the OS caches the result). When a sidecar is present, `assessFit` answers
`unknown`, since the sidecar's memory usage is not projected.

File names, fallbacks and the `CHATTERBOX_COREML_*` environment variables are
in [Core ML sidecars on Apple](gpu-and-backends.md#core-ml-sidecars-on-apple).
