# ACE-Step 1.5

ACE-Step 1.5 is the default engine: it turns a caption, optional lyrics and
musical hints into stereo 48 kHz music on desktop and mobile. This page covers
how its pipeline works, how to steer a song, reference, cover and lego audio,
Simple Mode, LRC generation, Query Rewriting, quality scoring, audio
understanding, ordered audio editing, and its Core ML VAE sidecar.

The simplest case, an instrumental, is the [Quickstart](../README.md#quickstart).
Model files and DiT variants are in [Models](models.md#ace-step), every option
is in [Configuration](configuration.md), and backend selection is in
[GPU and backends](gpu-and-backends.md#ace-step-backend-selection-and-diagnostics).

## Contents

- [How ACE-Step works](#how-ace-step-works)
- [A song with lyrics and rhythm](#a-song-with-lyrics-and-rhythm)
- [Reference and cover audio](#reference-and-cover-audio)
- [Simple Mode: one sentence in, a full song out](#simple-mode-one-sentence-in-a-full-song-out)
- [LRC generation: karaoke-style synchronized lyrics](#lrc-generation-karaoke-style-synchronized-lyrics)
- [Query Rewriting: keep your lyrics, upgrade your caption](#query-rewriting-keep-your-lyrics-upgrade-your-caption)
- [Quality scoring: rank a batch of takes](#quality-scoring-rank-a-batch-of-takes)
- [Audio understanding: the pipeline in reverse](#audio-understanding-the-pipeline-in-reverse)
- [Ordered audio editing](#ordered-audio-editing)
- [Core ML VAE sidecar](#core-ml-vae-sidecar)

## How ACE-Step works

Under the hood the model runs a small pipeline, and the addon just drives it and
hands you the audio:

1. **Text encoder** — turns your prompt (and lyrics) into embeddings the model
   understands.
2. **LM (language model)** — plans the song: it reads your caption plus any
   musical hints you pass (BPM, key/scale, time signature, duration) and
   produces a sequence of audio "tokens". This is the stage your rhythm hints
   steer.
3. **DiT (diffusion transformer)** — turns those tokens into an audio latent.
   This is the heavy, quality-defining stage and the only one you choose a
   variant of (see [Models](models.md#ace-step)).
4. **VAE** — decodes the latent into the actual waveform (stereo 48 kHz).

## A song with lyrics and rhythm

Pass `lyrics` for vocals, and steer the LM with musical hints — `bpm`,
`keyscale`, `timesignature`, `vocalLanguage` and target `duration`:

```js
const response = await gen.run('energetic cumbia, brass stabs, live percussion, party vibe', {
  vocalLanguage: 'es', // language the vocals are sung in
  bpm: 98, // tempo
  keyscale: 'A minor', // key / scale
  timesignature: '4/4', // time signature
  augmentCaptionWithMetadata: true, // reinforce these hints in the conditioning caption
  duration: 150, // target length in seconds (omit => the LM decides)
  seed: 42, // reproducible run
  lyrics: `[verse]
Suena el tambor y el barrio se enciende
la noche es joven y la gente lo entiende

[chorus]
baila conmigo bajo la luna
que esta cumbia no para ninguna`
})
```

Anything you leave out is inferred: omit `bpm`/`keyscale`/`duration` and the LM
picks them from the caption. `inferenceSteps` / `shift` are auto-tuned to the
DiT you loaded (turbo vs sft), so you normally don't set them.
`augmentCaptionWithMetadata` is opt-in and defaults to `false`. When enabled,
ACE-Step appends BPM/tempo guidance, time signature, and key to its internal
conditioning caption while result metadata keeps the original user caption.

## Reference and cover audio

`referenceAudio` conditions the generated timbre without changing the
text-to-music task:

```js
const response = await gen.run('slow blues with warm electric guitar', {
  lyrics: '[Instrumental]',
  referenceAudio
})
```

Use `cover-nofsq` to preserve the structure of source audio while applying a
new caption and optional timbre reference:

```js
const response = await gen.run('orchestral arrangement with dramatic strings', {
  lyrics: '[Instrumental]',
  taskType: 'cover-nofsq',
  sourceAudio,
  referenceAudio,
  audioCoverStrength: 1,
  coverNoiseStrength: 0.75
})
```

Both PCM inputs must be `Float32Array` values containing finite, normalized
samples in interleaved stereo order (`L, R, L, R, ...`) at 48 kHz. The addon
does not resample, convert channels, or normalize input PCM. Keep samples in
the conventional `[-1, 1]` range. `sourceAudio` is required for cover tasks.
`audioCoverStrength` sets the fraction of the run that follows the source:
`1` (the default) keeps the source structure throughout, while lower values
let the generation finish freely after that point — `0.5` starts as a cover
and diverges halfway. `coverNoiseStrength` controls the source/noise blend
from `0` to `1`. The full FSQ-based `cover` task is reserved but not
implemented.

See [`examples/generate-cover.js`](../examples/generate-cover.js) for a runnable
cover example using raw stereo 48 kHz float PCM input.

```bash
ffmpeg -i source.wav -f f32le -acodec pcm_f32le -ar 48000 -ac 2 source.f32le
AUDIOGEN_MODEL_DIR=/path/to/models \
  AUDIOGEN_SOURCE_PCM=source.f32le \
  npm run example:cover
```

### Lego stems

Use `lego` to generate a new isolated instrument layer that follows the
source (tempo, key, groove). The result is only the new stem, ready to mix
over the source. Lego requires the base DiT variant (turbo and sft are
rejected) and a `track` name:

```js
const response = await gen.run('clean electric guitar with syncopated fills', {
  lyrics: '[Instrumental]',
  taskType: 'lego',
  track: 'guitar',
  sourceAudio
})
```

Valid `track` names: `vocals`, `backing_vocals`, `drums`, `bass`, `guitar`,
`keyboard`, `percussion`, `strings`, `synth`, `fx`, `brass`, `woodwinds`.
Output length locks to the source length. Takes vary per seed; generate a few
and keep the best. The base DiT is not in the registry `ditVariant` set yet,
so pass it as an explicit `files.ditModel` path next to `modelDir` (which
still resolves the three fixed stages).

See [`examples/generate-lego.js`](../examples/generate-lego.js) for a runnable
stem example using raw stereo 48 kHz float PCM input:

```bash
ffmpeg -i source.wav -f f32le -acodec pcm_f32le -ar 48000 -ac 2 source.f32le
AUDIOGEN_MODEL_DIR=/path/to/models \
  AUDIOGEN_BASE_DIT_MODEL=/path/to/acestep-v15-base-Q8_0.gguf \
  AUDIOGEN_SOURCE_PCM=source.f32le \
  npm run example:lego
```

## Simple Mode: one sentence in, a full song out

With `simpleMode: true` the caption is a short natural-language query and the
LM composes the complete request before synthesis — a detailed caption, full
lyrics, and every metadata field you left unset (BPM, key/scale, time
signature, vocal language, and duration when `duration` is `0`). Anything you
set is kept. Leave `lyrics` unset for LM-written vocals, or pass
`'[Instrumental]'` for an instrumental song.

```js
const response = await gen.run('a romantic modern salsa with male lead vocals for a wedding', {
  simpleMode: true,
  duration: 0,
  seed: 4242
})
```

Or end to end from the repo:

```bash
AUDIOGEN_MODEL_DIR=/path/to/models \
  npm run example:simple
```

## LRC generation: karaoke-style synchronized lyrics

With `generateLrc: true` the engine aligns the lyrics with the generated
audio (a DiT cross-attention probe plus DTW over the validated lyric heads)
and delivers standard LRC text — one `[mm:ss.xx]` timestamp per lyric line —
in `stats.lrc`, with an alignment confidence in `stats.lyricsScore`:

```js
const response = await gen.run(caption, {
  generateLrc: true,
  lyrics: '[verse]\nDancing with you under the moonlight'
})
// ...collect the PCM...
const stats = await response.await()
fs.writeFileSync('song.lrc', stats.lrc)
```

It requires lyrics to align — pass them explicitly or let Simple Mode write
them; instrumental requests are rejected — and `taskType: 'text2music'`.
End to end from the repo (writes `audiogen-lrc.wav` + `audiogen-lrc.lrc`):

```bash
AUDIOGEN_MODEL_DIR=/path/to/models \
  npm run example:lrc
```

## Query Rewriting: keep your lyrics, upgrade your caption

With `rewriteQuery: true` the LM FORMAT pass reworks a full request before
synthesis: your caption is rewritten into a detailed musical description and
the lyric content is preserved, with any unset metadata filled the same way
Simple Mode does. Unlike Simple Mode — which expands a bare query and writes
lyrics from scratch — Query Rewriting takes caption AND lyrics as input, so
real `lyrics` are required (`'[Instrumental]'` belongs to Simple Mode) and the
two options are mutually exclusive:

```js
const response = await gen.run('a short salsa idea', {
  rewriteQuery: true,
  lyrics: '[verse]\nsuena el tambor y el barrio se enciende',
  seed: 4242
})
```

Faithful rewriting (lyrics back verbatim, caption on-genre) needs the 1.7B LM
(`acestep-5Hz-lm-1.7B`); the 0.6B drifts genre, voice, and language. End to
end from the repo:

```bash
AUDIOGEN_MODEL_DIR=/path/to/models \
  npm run example:rewrite
```

## Quality scoring: rank a batch of takes

With `computeQualityScore: true` the engine teacher-forces the generated audio
codes back through the LM and `stats.qualityScore` reports how well the take
matches the request as a weighted `[0, 1]` score — caption and lyrics as
normalized PMI, set metadata fields as top-k recall. Generation varies a lot
by seed, so generate several takes and keep the best:

```js
const response = await gen.run(caption, { computeQualityScore: true, seed })
// ...collect the PCM...
const stats = await response.await()
console.log(stats.qualityScore) // e.g. 0.6661
```

Scoring costs extra LM forwards after code generation and requires the LM
code path (`taskType: 'text2music'`). End to end from the repo:

```bash
AUDIOGEN_MODEL_DIR=/path/to/models \
  npm run example:best-of
```

## Audio understanding: the pipeline in reverse

`understand()` describes an audio clip instead of generating one: the engine
encodes the PCM, recovers the FSQ semantic codes, and the LM reports metadata
and a caption. The input is interleaved stereo float PCM at 48 kHz — the same
layout `sourceAudio` uses:

```js
const response = await gen.understand(pcm, { seed: 42 })
const stats = await response.await()
const heard = stats.understand
// { caption, bpm, duration, keyscale, timesignature, vocalLanguage, audioCodes, seed }
```

The description streams as an `understand` output item (progress ticks report
the `source`, `tok`, and `understand` stages) and is repeated on the terminal
stats. `audioCodes` are the recovered semantic codes — pass them back as a
generation's `audioCodes` to re-synthesize or remix the clip. A
`vocalLanguage` hint forces the language field instead of the LM's guess, and
`seed` is the one the LM decode used.
End to end from the repo (generates a clip, then describes it):

```bash
AUDIOGEN_MODEL_DIR=/path/to/models \
  npm run example:understand
```

## Ordered audio editing

`edit()` starts a source-driven pipeline. `edit()`/`flowEdit()` and `repaint()`
append independent operations and execute them in the exact order they are
chained. Either operation can be used alone or repeated:

```js
const { AudioGen, RepaintMode } = require('@qvac/audiogen-ggml')

const response = await gen
  .edit({
    pcm: sourcePcm,
    sampleRate: 48000,
    channels: 2
  })
  .edit({
    from: {
      caption: 'original pop song',
      lyrics: originalLyrics
    },
    to: {
      caption: 'guitar pop-rock',
      lyrics: newLyrics
    }
  })
  .repaint({
    caption: 'analog synth solo',
    lyrics: '[Instrumental]',
    start: 10,
    end: 20,
    mode: RepaintMode.Balanced,
    strength: 0.5
  })
  .edit({
    from: { caption: 'guitar pop-rock' },
    to: { caption: 'dark synthwave' }
  })
  .run({ seed: 22883 })
```

The source must be interleaved stereo PCM at 48 kHz. Both normalized
`Float32Array` samples in `[-1, 1]` and addon-output `Int16Array` values are
accepted. Out-of-range Float32 samples are rejected. Repaint preserves PCM
outside its selected range; `start`/`end` must stay inside the source duration
and span at least one latent frame (`1/25` s). Omitting `end` repaints through
the end of the source. Flow-Edit is turbo DiT only (`turbo-q4`, `turbo-q8`) and
changes musical/lyrical conditioning over its `nMin`/`nMax` diffusion window.
Repainting an entire track is supported with `start: 0` and no `end`.

`run()` also takes the conditioning shared by every operation: a timbre
`referenceAudio` (same layout as the source), the `vocalLanguage` / `bpm` /
`keyscale` / `timesignature` / `augmentCaptionWithMetadata` prompt metadata, the
Repaint DCW sampler controls (`dcwEnabled`, `dcwScaler`, `dcwHighScaler`), and a
per-run `inferenceSteps` / `shift`.

## Core ML VAE sidecar

On Apple builds (see [Core ML on Apple](gpu-and-backends.md#core-ml-on-apple)),
the VAE decode can run on a Core ML sidecar of the decoder. The sidecar is
either prebuilt next to the VAE GGUF (`vae-BF16.gguf` uses
`vae-decoder.mlmodelc`; the native resolver removes the quantization suffix) or,
with `coreml: true`, generated from the VAE GGUF on the device.

```js
const gen = new AudioGen({
  files: { modelDir: '/path/to/acestep/models' },
  config: {
    useGPU: true,
    coreml: true, // generate the VAE decoder's sidecar (macOS 15+)
    coremlCache: '/path/to/app/cache/coreml' // keep it out of Library/Caches
  }
})
```

- **`coreml: true`** uses a prebuilt sidecar, or builds one from the VAE GGUF
  into `coremlCache` in the background (macOS 15 or later; no generation on
  iOS) and decodes on ggml until it is ready, so `load()` and the first
  `run()` do not wait for it. Without `coremlCache` the engine uses
  `QVAC_COREML_CACHE_DIR`, and with neither it generates nothing. A later
  process reuses the generated sidecar and its warm-load hint from the cache.
  Once the sidecar exists, a decode waits for its warm reload only when the
  reload would finish before the clip's ggml decode, so a short clip can stay
  on ggml. Set `coremlWait: 'call'` to have every decode wait for the sidecar.
- **`coreml` unset** generates nothing. A prebuilt sidecar next to the VAE GGUF
  is still used: each decode waits for it to load (`coremlWait` defaults to
  `call`), as before. A `coremlCache` alone keeps that sidecar's warm-load
  hint.
- **`coreml: false`** is ggml only: a prebuilt sidecar is ignored, and nothing
  is generated or written to the cache.
- The advanced options are flat keys (`coremlUse`, `coremlGenerate`,
  `coremlWait`, `coremlPrewarm`, `coremlComputeUnits`, `coremlStrictWaitMs`,
  `coremlMemoryBudgetBytes`, `coremlMemoryDegrade`); see
  [Configuration](configuration.md#ace-step-core-ml-options).
  `coremlPrewarm: 'all'` with `coremlWait: 'construct'` makes `load()`
  generate, load and warm the decoder before it returns (install-time
  preparation); in the default low-memory mode the decoder is released again
  and the warm hint kept.

What a run decoded on is in its stats: `vaeBackend` is `ggml`, a Core ML label
(`coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`) or `mixed` (the
decodes of one edit chain differed), and `coremlPending` is true when a decode
ran on ggml only because the sidecar was not ready yet.
`getCoremlStatus()` reports the decoder's state, route, compute units, warm
hint, timings and error, and `getCoremlConstruction()` the result of what
`load()` prepared; see [Methods](api.md#methods).

A prebuilt sidecar's memory has no estimate: the native fitter reports
`coreml-memory-estimate-unavailable` and `assessFit()` returns
`status: 'unknown'` with no rows. A generated one is priced: `assessFit()` takes
the same `coreml*` keys and adds the decoder's
envelope. See [Assessing fit](assessing-fit.md#ace-step-core-ml).

`ACESTEP_COREML_DISABLE` turns Core ML off for the process,
`ACESTEP_COREML_STRICT` makes a decode the sidecar cannot serve an error, and
`ACESTEP_COREML_COMPUTE_UNITS` sets the compute units; `coremlUse` and
`coremlComputeUnits` win over the last two.
