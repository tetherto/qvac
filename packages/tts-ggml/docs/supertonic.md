# Supertonic

Supertonic is the engine for the lowest real-time factor on phones and edge
devices; Supertonic 3 speaks 31 languages at 44.1 kHz with baked voice ids.
This page covers its model files, voices and options, streaming and the Core
ML vocoder sidecar.

For runnable scripts, see [Examples](examples.md#supertonic).

## Model files

Supertonic 3 is published per quant tier (`supertonic3-q4_0.gguf`, `-q8_0`,
`-f16`, `-f32`) and downloads from the model registry. Prefer it over the
legacy v1 and v2 checkpoints; see
[Legacy Supertonic v1 and v2](models.md#legacy-supertonic-v1-and-v2) and
[Model files](models.md#model-files).

## Voices and options

Pick a baked voice with `voice` (e.g. `'F1'`, `'M1'`), or pass an external
voice JSON with `voiceJsonPath`. `speed` is an exact rate multiplier and
`pace` a three-step rate; setting both throws (see
[Emotion and pace](configuration.md#emotion-and-pace)). The other Supertonic
options (`steps`, `noiseNpyPath`, `prewarmText`, `vulkanDevice`,
`vulkanCacheDir`) are in
[Constructor options](configuration.md#constructor-options), and its precision
overrides and `warmUp()` are in
[Native engine controls](configuration.md#native-engine-controls).

## Streaming

Supertonic supports sentence streaming and native chunk streaming, with chunks
measured in text tokens; see
[Supertonic chunk streaming](streaming.md#supertonic-chunk-streaming).

## Core ML vocoder sidecar

On macOS and iOS, a `<model>-vocoder.mlmodelc` sidecar next to the GGUF runs
the vocoder on Core ML; see
[Core ML sidecars on Apple](gpu-and-backends.md#core-ml-sidecars-on-apple)
for placement and `SUPERTONIC_COREML_DISABLE`.

Worth it where the GPU is consumer-class: on an Apple M4 the Supertonic
vocoder runs 1.6-2.9x faster on the Neural Engine than on Metal (1.06-1.13x
end to end). On workstation parts the GPU wins — an M3 Ultra is 0.6-0.9x —
so do not stage a sidecar there. `q4_0` models ignore the vocoder sidecar:
it carries full-precision weights and would substitute a different vocoder
rather than accelerate the quantized one.
