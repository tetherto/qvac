# Audio8

Audio8 is a DualAR text-to-speech model with a neural codec at 44.1 kHz that
clones a voice in process from a reference recording and its transcript. This
page covers usage, voice cloning, streaming, sampling and GPU use.

For runnable scripts, see [Examples](examples.md#audio8).

## Usage

Audio8 is a **DualAR** model: a 24-layer autoregressive transformer picks one
semantic token per 46 ms frame, a 4-layer head fills the seven acoustic
codebooks under it, and a DAC-style neural codec turns the eight codes back
into 44.1 kHz audio.  It ships as three GGUFs because they have different
lifetimes — the language model and the codec's synthesis half run on every
synthesis, the analysis half only to enrol a voice — so a text-only
deployment can omit `files.audio8CodecEncoder` entirely.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_AUDIO8,
  files: { modelDir: './models' },
  temperature: 0.7,
  topP: 0.9,
  opts: { stats: true }
})
await model.load()
await model.run({ input: 'Hello from a fully on-device pipeline.' })
```

## Voice cloning

Audio8 clones from the recording plus **what is said in it**.  The codec's
analysis half (`files.audio8CodecEncoder`) encodes the recording to codes
inside the addon, and the model continues that speaker; the transcript is
what the reference turn *answers*, so a missing or wrong one degrades the
clone rather than failing loudly.  Both fields are therefore required
together, and cloning without the encoder GGUF is rejected at construction.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_AUDIO8,
  files: { modelDir: './models' }, // needs audio8-codec-encoder-*.gguf present
  referenceAudio: './voices/me.wav',
  referenceText: 'Exactly what the recording says, verbatim.'
})
await model.load()

// per-call override: a different speaker, or just a corrected transcript
await model.run({
  input: 'Spoken in a third voice.',
  referenceAudio: './voices/someone-else.wav',
  referenceText: 'What that recording says.'
})
```

A per-call `referenceText` on its own corrects the transcript of the
configured recording.  A per-call `referenceAudio` replaces the voice
outright and must bring its own transcript — the configured one describes a
different recording, so it is not inherited — and a recording passed without
one is rejected before the job is queued.  `reload()` applies the same rule,
and checks the merged voice *and* the merged sampling knobs before it writes
either, so a refused reload leaves the model exactly as it was rather than
half-moved onto the configuration that was refused.

The engine caches the codes for the most recent reference, so repeating one
across calls skips the encoder.  Per-call fields also ride on the
`runStream` / `runStreaming` options, pinned for the whole response so the
cache stays hot across chunks.

## Streaming

`runStream(text)`, `runStreaming(asyncIterable)` and
`run({ input: text, streamOutput: true })` emit PCM as codec windows finish,
before the current text chunk's complete waveform is ready. Ordinary `run()`
retains batch synthesis. Native end markers have an empty `outputArray`. Use `response.await()`
for completion and aggregate statistics, including for asynchronous text input. PCM window sizes are fixed by the codec, so
`streamChunkTokens` and `streamFirstChunkTokens` remain unsupported.

The native streaming API is included in the pinned speech source.
Rebuild the addon to use it; an older published prebuild does not gain native
streaming from a JavaScript update alone.
Use [audio8-streaming.js](../examples/audio8-streaming.js) to measure first PCM
and completion through the wrapper, excluding model loading.

## Sampling

Sampling is **repetition-aware**: a semantic token that repeats one from the
recent window is re-drawn under a narrower nucleus at a higher temperature,
which is what keeps the model out of the babble attractor that pure top-p
falls into.  `greedy: true` takes the argmax instead and ignores
`temperature` / `topK` / `topP`; it is reproducible but noticeably flatter.
`maxFrames` caps generation in codec frames (~21.5/s of audio).

## GPU and Core ML

Audio8 runs on CPU by default. Set `config.useGPU: true` or `nGpuLayers: 99`
to offload the language model and codec graphs to Metal (macOS / iOS), CUDA or
Vulkan (desktop Linux), Vulkan (Windows) or OpenCL (Android / Adreno). If none of those is
available, the engine falls back to CPU and sets
`response.stats.gpuUnsupported`. Voice cloning uses the same backend and adds
a one-off encode when a new reference recording is supplied.

On macOS and iOS, an optional `audio8-codec-decoder.mlmodelc` sidecar next to
the codec decoder GGUF runs the codec synthesis stack on Core ML; see
[Core ML sidecars on Apple](gpu-and-backends.md#core-ml-sidecars-on-apple).
