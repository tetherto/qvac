# API reference

This page covers the `AudioGen` methods and lifecycle, the response a run
returns and its stats, turning the PCM output into a file, and errors. Every
constructor and `run()` option is in [Configuration](configuration.md).

Building with `@qvac/sdk`? Use the SDK's
[`audioGen()` music generation guide](https://docs.qvac.tether.io/sdk/ai-capabilities/music-generation)
for registry-hosted models, progress streaming, and targeted cancellation.

## Methods

| Method                                            | Description                                                                                                                 |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `new AudioGen({ engine, files, config, logger })` | Creates an instance; see [Configuration](configuration.md#constructor).                                                     |
| `load()`                                          | Creates the native engine and loads its GGUF files.                                                                         |
| `run(caption, opts)`                              | Generates music and returns a `QvacResponse`; see [Response and stats](#response-and-stats).                                |
| `understand(pcm, opts)`                           | ACE-Step only: describes an audio clip; see [Audio understanding](ace-step.md#audio-understanding-the-pipeline-in-reverse). |
| `edit(source)`                                    | ACE-Step only: starts an ordered edit chain; see [Ordered audio editing](ace-step.md#ordered-audio-editing).                |
| `cancel()`, `unload()`, `destroy()`               | Stop work and release the instance; see [Lifecycle](#lifecycle).                                                            |
| `getCoremlStatus()`                               | ACE-Step: the VAE decoder's Core ML status; see [Core ML status](#core-ml-status).                                          |
| `getCoremlConstruction()`                         | ACE-Step: what `load()` prepared for Core ML; see [Core ML status](#core-ml-status).                                        |
| `AudioGen.encode(pcm, formats, opts)`             | Static: encodes collected PCM bytes; see [Turning PCM into a file](#turning-pcm-into-a-file).                               |
| `assessFit(request)`                              | Module export: memory preflight; see [Assessing fit](assessing-fit.md).                                                     |

## Lifecycle

Call `load()` before `run()`. Overlapping `run()` calls are admitted in order;
each call returns its own `QvacResponse` after native admission, and the next
run waits until that response settles. A native busy rejection fails admission
with `QvacErrorAudioGen`.

`cancel()` cancels the active native job and rejects its response with
`ERR_CODES.CANCELLED`. `unload()` cancels and rejects active work, releases the
native instance, and permits a later `load()`. `destroy()` performs the same
cleanup but permanently closes that `AudioGen` instance. `AudioGen.encode()`
does not depend on loaded model state and converts collected PCM bytes to the
requested output format.

## Response and stats

A run delivers the audio as **interleaved Int16 PCM** through an output callback
(a single PCM payload once generation completes; progress ticks stream during
the run), followed by a final stats event. The stats fields and their codes
are listed in the comments of the [Quickstart](../README.md#quickstart) example.

Progress items arrive live during generation. The current native engine emits
one PCM item after generation, not incremental audio chunks. `await()` resolves
with terminal stats. `backendDevice` /
`backendId` report the backend the engine _resolved to_, not the one requested,
so a `useGPU: true` run that fell back to the CPU is detectable. Use
`audiogenBackendName(stats.backendId)` rather than copying the code table
in the Quickstart; it returns `undefined` for an id this version does not know.
When a `useGPU: true` run resolves to the CPU, `gpuFallbackReason` says which
half of the acquisition failed - no GPU device was enumerated, or one was and
every attempt to initialise it failed. Name it with
`audiogenGpuFallbackReason(stats.gpuFallbackReason)`.
[`examples/generate-music.js`](../examples/generate-music.js) shows the pattern.

ACE-Step stats also carry `vaeBackend`, what the run's VAE decode ran on
(`ggml`, `coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`, or `mixed`
when the decodes of an edit chain differed), and `coremlPending`, true when a
decode ran on ggml only because the Core ML sidecar was not ready yet. See
[Core ML VAE sidecar](ace-step.md#core-ml-vae-sidecar).

### Core ML status

`getCoremlStatus()` resolves with the VAE decoder's Core ML status, in the
engine's own keys (schema 1): `cache_dir`, `generation` (`supported`, and the
`reason` when it is not), and one entry in `stages` with the decoder's `state`,
`route` (`none`, `prebuilt`, `cached`, `generated`), `compute_units`, `label`,
warm `hint`, `timings_ms`, `bytes_on_disk` and `error`. A decoder on no Core ML
route also carries the `reason`, such as `generate=never`, `use=off`, `memory`
or `no_cache_dir`. `getCoremlConstruction()` resolves with the result of the
group `load()` issued: `success`, `nothing_to_prepare` and the slots. With
`coremlPrewarm: 'all'` and `coremlWait: 'construct'`, `success` means the
decoder was generated (when needed), loaded and warmed before `load()` returned;
a host with no Core ML route reports an empty, successful group
(`nothing_to_prepare: true`).

Both resolve with `null` for MiniMax, wait for a `load()` in progress, and
reject when nothing is loaded.

### Generation metadata

An ACE-Step run also reports what it rendered once the LM filled in whatever
the request left unset, on the PCM item and again as `stats.metadata`:

```js
// { caption, lyrics, bpm, keyscale, beatsPerBar, vocalLanguage, seed,
//   codeFrames, qualityReport? }
const { seed, lyrics } = stats.metadata
```

`seed` is the one the run used, so an unseeded take can be replayed by passing
it back. Under Simple Mode or Query Rewriting, `caption` and `lyrics` are the
LM-composed ones (with `augmentCaptionWithMetadata`, `caption` stays yours).
`beatsPerBar` is the time-signature numerator (`4` for `4/4`), the only part
the engine reports. `qualityReport` is the per-condition breakdown of
`stats.qualityScore` and is present only with `computeQualityScore`. An edit
run reports its base seed and prompt metadata; its `caption` is empty and
`codeFrames` is 0.

## Turning PCM into a file

Convert each `Int16Array` view to bytes using its `byteOffset` and `byteLength`,
concatenate the byte chunks, then encode them. Do not pass the entire backing
buffer because a typed array can be a smaller view into it. This snippet
continues with the `response` returned by `gen.run()` in the
[Quickstart](../README.md#quickstart) example.

```js
const { AudioGen } = require('@qvac/audiogen-ggml')
const fs = require('fs')

const pcmChunks = []
for await (const item of response.iterate()) {
  if (!('outputArray' in item)) continue
  pcmChunks.push(
    Buffer.from(
      item.outputArray.buffer.slice(
        item.outputArray.byteOffset,
        item.outputArray.byteOffset + item.outputArray.byteLength
      )
    )
  )
}
const pcmBuffer = Buffer.concat(pcmChunks)

// Single format -> { format, data, extension, mimeType }
const wav = AudioGen.encode(pcmBuffer, 'wav', { sampleRate: 48000, channels: 2 })
fs.writeFileSync(`song.${wav.extension}`, wav.data)

// Several formats at once -> one result per format, in the requested order
const files = AudioGen.encode(pcmBuffer, ['wav', 'flac', 'm4a', 'opus'], {
  sampleRate: 48000,
  channels: 2
})
for (const f of files) fs.writeFileSync(`song.${f.extension}`, f.data)
```

### Supported output formats

`pcm` and `wav` are dependency-free (pure JS). Everything else is encoded with
[`bare-ffmpeg`](https://www.npmjs.com/package/bare-ffmpeg) (the same FFmpeg build
vendored for `@qvac/decoder-audio`), so the matching encoder must be compiled
into that build.

| `format` | Container / codec     | Extension | MIME             | Notes                                        |
| -------- | --------------------- | --------- | ---------------- | -------------------------------------------- |
| `pcm`    | raw interleaved Int16 | `pcm`     | `audio/L16`      | no container, dependency-free                |
| `wav`    | WAV / PCM s16le       | `wav`     | `audio/wav`      | dependency-free (pure-JS header)             |
| `flac`   | FLAC                  | `flac`    | `audio/flac`     | lossless                                     |
| `alac`   | MP4 / ALAC            | `m4a`     | `audio/mp4`      | Apple Lossless (shares the `.m4a` extension) |
| `aiff`   | AIFF / PCM s16be      | `aiff`    | `audio/aiff`     | uncompressed                                 |
| `caf`    | CAF / PCM s16le       | `caf`     | `audio/x-caf`    | Apple Core Audio Format, uncompressed        |
| `m4a`    | MP4 / AAC             | `m4a`     | `audio/mp4`      | AAC in an MP4/M4A container                  |
| `aac`    | ADTS / AAC            | `aac`     | `audio/aac`      | raw AAC stream                               |
| `opus`   | Ogg / Opus            | `opus`    | `audio/opus`     | resampled to 48 kHz (libopus requirement)    |
| `ogg`    | Ogg / Vorbis          | `ogg`     | `audio/ogg`      | Vorbis                                       |
| `ac3`    | AC-3                  | `ac3`     | `audio/ac3`      | Dolby Digital                                |
| `wma`    | ASF / WMA v2          | `wma`     | `audio/x-ms-wma` | Windows Media Audio                          |
| `mp2`    | MPEG-1 Layer II       | `mp2`     | `audio/mpeg`     | legacy MPEG audio                            |

> `mp3` is intentionally **not** listed: the vendored FFmpeg build ships no MP3
> encoder (`libmp3lame`). Unknown/unsupported formats throw.
>
> `AudioGen.encode(pcm, formats, opts)` returns `{ format, data, extension,
> mimeType }` for a single format, or an array of those (input order) for an
> array. `OUTPUT_FORMATS` exports the full allowed list.

## Errors

The package exports `QvacErrorAudioGen` and `ERR_CODES` for structured handling
of invalid input, lifecycle state, cancellation, admission, and native failures.
