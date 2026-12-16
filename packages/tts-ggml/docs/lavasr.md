# LavaSR speech enhancement

LavaSR is optional neural post-processing for synthesized speech: a denoiser
that cleans the audio and an enhancer that bandwidth-extends it to 48 kHz,
each turned on by supplying its GGUF. This page covers both stages and their
Core ML option on Apple.

For runnable scripts, see [Examples](examples.md#lavasr-enhancement).

## Enhancer

Opt-in neural post-processing that bandwidth-extends the synthesized audio to
**48 kHz** with a synthesised high band, using the LavaSR Vocos enhancer
(ConvNeXt backbone + ISTFT spec head) converted to a single GGUF. Without an explicit Core ML selection, it follows the
engine's GPU intent: with `config.useGPU: true` (or `nGpuLayers`) the enhancer
runs on the GPU (Vulkan on Linux/Windows, Metal on macOS/iOS) and falls back to
CPU otherwise. It is fully backward compatible — provide no enhancer GGUF and
nothing changes.

Enhancement is enabled simply by supplying the enhancer GGUF; there is no
separate on/off flag.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_SUPERTONIC,
  // Providing the enhancer GGUF is what turns enhancement on:
  files: { supertonicModel, lavasrEnhancer: 'models/lavasr/lavasr-enhancer.gguf' },
  config: { language: 'en' }
})
// The output callback now reports 48000:
//   response.onUpdate(d => { /* d.outputArray; d.sampleRate === 48000 */ })
```

The GGUF path may instead be given as `enhancer.enhancerPath` (an
`enhancer: { type: 'lavasr', enhancerPath }` block). Convert the GGUF from the
public [LavaSRcpp](https://github.com/Topping1/LavaSRcpp) ONNX release:

```bash
python scripts/convert-lavasr-enhancer-to-gguf.py \
  --backbone enhancer_backbone.onnx --spec-head enhancer_spec_head.onnx \
  --out models/lavasr/lavasr-enhancer.gguf --ftype f16   # or f32
```

Notes:

- Works for all four engines — Chatterbox, Supertonic, Parler and CosyVoice3 —
  on the batch path, sentence-level streaming, **and** the native chunk
  streaming of Chatterbox, Parler and CosyVoice3 (`streamChunkTokens > 0`).
- For native chunk streaming the enhancer runs over a sliding window with
  look-ahead + crossfade so each emitted chunk is bandwidth-extended seam-free.
  This adds **~0.34 s of look-ahead latency** (inherent to the enhancer's
  receptive field), so first-audio-out arrives a little later than un-enhanced
  streaming.
- That window re-runs the enhancer over a fixed left context + look-ahead around
  every chunk, so streamed enhancement costs a constant factor above a single
  batch pass: **~1.7×** for ~1 s chunks, ~2.7× for ~0.4 s, ~4.4× for ~0.2 s. How
  many tokens that is depends on the engine's speech-token rate (Chatterbox's S3
  tokens run at a fixed 25 Hz, so `streamChunkTokens: 25` ≈ 1 s). The factor is
  flat in utterance length, and the enhancer is only a small share of synthesis,
  so ~1 s chunks cost roughly 2% of total synthesis time.
- That extra enhancer CPU buys a real latency win on **Chatterbox**, so prefer
  larger chunks there only if enhancer CPU matters more to you than first-audio
  latency. On **CosyVoice3** it currently buys nothing: the tts-cpp engine
  computes the whole utterance and only then slices it, so chunks arrive
  progressively but first-audio latency is not yet reduced (true token2wav
  streaming is reserved upstream). Until that lands, prefer **batch** synthesis
  when enhancing CosyVoice3 — streaming there pays the reprocess cost and yields
  a seam-free result that is not bit-identical to the batch pass, with no
  latency benefit in return.
- The enhancer always runs at 48 kHz internally. By default the emitted audio
  is 48 kHz; set `config.outputSampleRate` to resample the enhanced output to a
  different rate (`TTSOutputChunk.sampleRate` reports the actual rate).
- Parler is natively 44.1 kHz, so enhancement there buys spectral detail rather
  than raw bandwidth. It also lifts a streaming restriction: Parler normally
  rejects `config.outputSampleRate` together with `streamChunkTokens` (the engine
  has no seam-free per-chunk resampler), but with the enhancer active the
  requested rate is applied inside the enhancer's overlap windows and is
  accepted.
- CosyVoice3 native chunk streaming otherwise emits only at its native 24 kHz;
  enabling the enhancer is what makes a different `config.outputSampleRate`
  valid there, since the resample happens inside the seam-free window.
- With `opts.stats`, `response.stats.enhancerBackendDevice` (`-1` none / `0` CPU
  / `1` GPU) and `enhancerBackendId` report where the enhancer actually ran.

## Denoiser

LavaSR's first stage — the UL-UNAS **denoiser**, which cleans the signal before
the enhancer bandwidth-extends it — is wired through the addon. It is enabled the
same way as the enhancer, via `files.lavasrDenoiser` (or a
`denoiser: { type: 'lavasr', denoiserPath }` block), and runs before the
enhancer (rate-preserving) on the batch path for all four engines:

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_SUPERTONIC,
  files: {
    supertonicModel,
    lavasrDenoiser: 'models/lavasr/lavasr-denoiser.gguf', // cleaned first…
    lavasrEnhancer: 'models/lavasr/lavasr-enhancer.gguf'  // …then upsampled
  },
  config: { language: 'en' }
})
```

Convert the GGUF from the public [LavaSRcpp](https://github.com/Topping1/LavaSRcpp)
ONNX release using the `convert-lavasr-denoiser-to-gguf.py` script shipped in the
[`qvac-fabric-llm.cpp/engines/speech/tts`][qvac-tts-cpp] repo (this package ships only
the enhancer converter under `scripts/`):

```bash
python /path/to/tts-cpp/scripts/convert-lavasr-denoiser-to-gguf.py \
  --denoiser denoiser_core_legacy_fixed63.onnx \
  --out models/lavasr/lavasr-denoiser.gguf --ftype f16   # or f32
```

Notes:

- The UL-UNAS forward runs at 16 kHz internally (resampled in/out), so the
  denoiser is **rate-preserving**: the emitted audio keeps the engine's sample
  rate. With no denoiser path the output is unchanged (full backward compat).
- Denoiser + native chunk streaming (`streamChunkTokens > 0`) is rejected up
  front for every engine — a stateful streaming denoiser is the follow-up. Use
  batch synthesis, or drop the denoiser for streaming.
- The denoiser follows the engine's resolved device, like the enhancer: a GPU
  engine runs its ggml graph on the GPU (falling back to the ggml CPU backend
  when no GPU backend initialises), a CPU engine keeps the scalar core.
  `denoiserBackendDevice` / `denoiserBackendId` in the stats report where it ran.
- Android ARM Mali devices can use Vulkan for denoising with `config.useGPU: true`.
  This path is validated on Pixel 9 Pro XL (Mali-G715).
- The tts-cpp UL-UNAS forward is implemented in
  [qvac-fabric-speech.cpp#78](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/78)
  (scalar CPU port, validated bit-close to the ONNX reference); it requires a
  `tts-cpp` build that includes that port — see the pinned version in `vcpkg.json`.

## Core ML

On Apple platforms, either stage can use a compiled Core ML model explicitly.
Provide `coremlModelPath` and `coremlComputeUnits` together inside `enhancer`
or `denoiser`, alongside the corresponding GGUF path (or its `files` alias).

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_SUPERTONIC,
  files: { supertonicModel: 'models/supertonic.gguf' },
  enhancer: {
    type: 'lavasr',
    enhancerPath: 'models/lavasr-enhancer.gguf',
    coremlModelPath: 'models/enhancer.mlmodelc',
    coremlComputeUnits: 'CPU_AND_NE'
  },
  denoiser: {
    type: 'lavasr',
    denoiserPath: 'models/lavasr-denoiser.gguf',
    coremlModelPath: 'models/denoiser.mlmodelc',
    coremlComputeUnits: 'CPU_AND_NE'
  }
})
```

The accepted policies are `CPU_ONLY`, `CPU_AND_GPU`, `CPU_AND_NE`, and `ALL`.
Each stage has its own policy; it does not change the synthesis engine's
`config.useGPU`. Models stay loaded with the instance. Omitting both options
keeps the existing ggml/scalar selection. An invalid, missing, incompatible,
or unsupported explicitly selected Core ML model fails loading; it does not
fall back to ggml. Existing streaming restrictions still apply.

Core ML policies select eligible devices; they do not guarantee that every
operation runs on ANE or GPU. Stage stats report device `2` for Core ML-managed
placement and backend id `99` (other), rather than claiming CPU or GPU.

Export matching models with the native Fabric
[`export-lavasr-coreml.py`](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/scripts/export-lavasr-coreml.py)
script; precision is explicit (`float32` or `float16`). See the
[native LavaSR guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/lavasr.md#core-ml)
for export and compilation commands. A runnable addon example is
[`examples/lavasr-coreml.js`](../examples/lavasr-coreml.js).

[qvac-tts-cpp]: https://github.com/tetherto/qvac-fabric-llm.cpp/tree/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts
