# MOSS

MOSS runs OpenMOSS MOSS-TTS Delay for multilingual speech at 24 kHz, with
in-process voice cloning and native chunk streaming, and the MOSS-TTSD
backbone for multi-speaker dialogue; both target desktop hosts. This page
covers usage, voice cloning, directing speech from the text, dialogue,
options, GPU use and memory preflight.

For runnable scripts, see [Examples](examples.md#moss).

## Contents

- [Usage](#usage)
- [Voice cloning](#voice-cloning)
- [Directing speech from the text](#directing-speech-from-the-text)
- [Dialogue](#dialogue)
- [Options](#options)
- [GPU](#gpu)
- [Assessing fit](#assessing-fit)

## Usage

MOSS Delay is an autoregressive model that predicts 32 RVQ codebooks per 80 ms
frame on a delay pattern, and a transformer codec turns those codes back into
24 kHz audio.  The backbone and the codec's synthesis half run on every
synthesis, the analysis half only to clone a voice or run a dialogue, so a
text-only deployment can omit `files.mossCodecEncoder`.  The backbones have 8B
parameters, so MOSS targets desktop hosts; mobile is not supported.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_MOSS,
  files: { modelDir: './models' },
  referenceAudio: './voice.wav', // optional; 24 kHz, needs moss-codec-encoder-*.gguf
  streamChunkTokens: 25,         // optional; codec frames per chunk (2 s)
  config: { language: 'en' },
  opts: { stats: true }
})
await model.load()
await model.run({ input: 'Hello from a fully on-device pipeline.' })
```

`config.language` is passed to the model as a prompt hint.  The reference
recording is encoded once at load and stays fixed for the instance, so
changing voices means a new instance.  `streamChunkTokens > 0` delivers audio in
chunks of that many codec frames (12.5 per second) while the backbone is still
generating; `streamFirstChunkTokens` is not supported.  MOSS emits 24 kHz only,
so `config.outputSampleRate` is rejected unless it equals `24000`, and the
LavaSR enhancer / denoiser are not supported.

## Voice cloning

MOSS clones from `referenceAudio` alone, with no transcript.  The recording
must be sampled at 24 kHz (there is no resampling; multichannel input is
downmixed), needs `files.mossCodecEncoder`, and is fixed for the instance.
For a multi-speaker dialogue, pass one recording per speaker in
`dialogueReferences` instead.  See [Dialogue](#dialogue).

## Directing speech from the text

The speech is directable from the text itself: `[pause 2.0s]` markers insert
a silence of roughly that length, and inline Pinyin (`ni3 hao3`) or IPA
(`/həloʊ/`) steers pronunciation.  `durationTokens` asks for a target length
in codec frames (12.5 per second, so `38` is about 3 s; `0` keeps the length
free).  It is reloadable, and the engine rejects a target that does not fit in
its generation budget.

```js
const model = new TTSGgml({
  engine: TTSGgml.ENGINE_MOSS,
  files: { modelDir: './models' },
  durationTokens: 38,
  config: { language: 'en' }
})
await model.load()
await model.run({ input: 'Hold on [pause 1.0s] here it comes.' })
```

## Dialogue

Dialogue needs the MOSS-TTSD backbone: with `dialogueReferences` set, a
`modelDir` must hold `moss-ttsd-*.gguf` (or name the file with
`files.mossBackbone`).  A `modelDir` holding only the TTSD backbone also serves
plain synthesis.  `dialogueReferences` takes one 24 kHz recording per
speaker, in the order the text tags them with `[S1]`, `[S2]`, and so on.  The
model continues the references, so the text must open with what each
recording says, under its speaker tag, followed by the lines to generate; only
the new lines come out as audio.  For the same reason a dialogue cannot be split
into sentences: `runStream()`, `runStreaming()` and `run({ streamOutput: true })`
are rejected; use `run()`, with `streamChunkTokens` for chunked audio.  The references need
`files.mossCodecEncoder`, exclude `referenceAudio`, and are fixed for the
instance.  They stay in the codec as causal history, so the first generated
words continue the reference voices without a seam.

```js
const dialogue = new TTSGgml({
  engine: TTSGgml.ENGINE_MOSS,
  files: { modelDir: './models' },
  dialogueReferences: ['./alice.wav', './bob.wav'],
  config: { language: 'en' }
})
await dialogue.load()
await dialogue.run({
  input:
    '[S1] What alice.wav says. [S2] What bob.wav says. ' +
    '[S1] Did the build finish? [S2] Yes, every test passed.'
})
```

When `dialogueReferences` contains one recording, its encoded codes also serve
as continuation, avoiding a duplicate encoder pass during engine creation.
Multiple references retain their joined-audio continuation encoding. Prepared
reference codes stay cached per instance for batch and streaming synthesis.

## Options

MOSS's context, budget and sampling controls (`nCtx`, `maxNewTokens`, and the
text- and audio-channel sampling) are in
[Native engine controls](configuration.md#native-engine-controls);
`durationTokens`, `dialogueReferences`, `threads` and `seed` are in
[Constructor options](configuration.md#constructor-options).

## GPU

MOSS runs on CPU by default.  `config.useGPU: true` (or a non-zero
`nGpuLayers`) asks the engine for a GPU backend; when none is available it
falls back to CPU and sets `response.stats.gpuUnsupported`.  `backendsDir`
reaches MOSS like every other engine, so builds that load ggml backends at
runtime find them.

The same controls apply to MOSS-TTSD and MOSS-Speech. `nGpuLayers` is a
boolean GPU request for these engines (zero = CPU, non-zero = GPU), not a
partial layer count. The addon forwards these controls to the native engine;
it does not choose a different backend or change the CPU default.
`response.stats.backendId` identifies the language-model backend (2 = CUDA,
3 = Vulkan); it is not a measurement of every codec operation.

On Metal, the backbone projects only the text-control logits needed during
audio generation and omits text projection during the forced drain. Embedding
tables stay on the GPU, and the model weight type is preserved.

Packaged-addon CUDA/Vulkan inference still requires validation on provisioned
GPU hosts before claiming a validated release.
[MOSS GPU validation](development.md#moss-gpu-validation) covers the native
revision, build and test commands for that validation.

## Assessing fit

MOSS-TTS and MOSS-TTSD share the `moss` fitter. `promptRows` is the complete
native prompt length, including special tokens, encoded speaker references and
TTSD continuation rows. `referenceSamples` is the total mono reference sample
count (0 without a reference); a positive count requires the encoder path.
`streaming` explicitly selects native chunk streaming or batch synthesis.
The fitter does not open reference recordings. Use the TTSD backbone to assess
dialogue, supplying its complete prompt and total reference workload.

```js
const fit = await TTSGgml.assessFit({
  engineType: 'moss',
  mossBackbonePath: './moss-tts-delay-f16.gguf',
  mossCodecDecoderPath: './moss-codec-decoder-f16.gguf',
  promptRows: 128,
  referenceSamples: 0,
  streaming: false,
  useGPU: true
})
```

The result includes LM weights and KV state, codec weights and compute, streaming
caches when applicable, and host staging/audio memory. It sums component peaks
as a conservative upper bound, including the reference encoder when requested;
this may reject a workload whose actual peak is smaller. The fit follows the
load's generation settings and does not change synthesis behavior.
