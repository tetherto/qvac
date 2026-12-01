# API

This page covers the `BCIWhispercpp` class: the neural signal input format, construction, loading, batch and streaming transcription, the output shape and the word error rate helper. For every option, see [Configuration](configuration.md).

## Contents

- [Overview](#overview)
- [Input format](#input-format)
- [Constructor](#constructor)
- [Load](#load)
- [Batch transcription](#batch-transcription)
- [Streaming transcription](#streaming-transcription)
- [Output shape](#output-shape)
- [Word error rate helper](#word-error-rate-helper)

## Overview

The package's default export is the high-level `BCIWhispercpp` class. It owns model lifecycle, an inference queue, and a sliding-window streaming driver on top of the native addon.

The package also exports `computeWER` (see [Word error rate helper](#word-error-rate-helper)) and `assessFit` (see [Assessing fit](assessing-fit.md)). The `@qvac/bci-whispercpp/util` subpath exports `flattenSegments(output)`, which flattens the output of `response.await()` into one array of segments, as the [examples](../examples) do.

## Input format

Binary files with the following layout:

| Offset | Type      | Description                                          |
|--------|-----------|------------------------------------------------------|
| 0      | uint32    | Number of timesteps                                  |
| 4      | uint32    | Number of channels                                   |
| 8      | float32[] | Feature data (row-major: `features[t * channels + c]`) |

Each timestep represents a 20ms bin of neural activity. Channels correspond to individual electrodes in a microelectrode array (typically 512 channels).

## Constructor

`new BCIWhispercpp(args, config)` takes the model files and options described in [Configuration](configuration.md).

> By default the companion `bci-embedder.bin` must sit next to `files.model` — the native addon resolves it relative to the model path and will fail to load otherwise. To keep the embedder in a different location, pass its path explicitly via `files.embedder`:
>
> ```js
> const bci = new BCIWhispercpp({
>   files: {
>     model: './models/ggml-bci-windowed.bin',
>     embedder: './weights/bci-embedder.bin' // optional override
>   }
> })
> ```

## Load

`load()` is idempotent — calling it again unloads the existing model and re-initialises with the current config. There is no progress callback today.

## Batch transcription

Use this when you have the full neural signal up-front. `transcribe()` accepts the raw bytes (header + body); `transcribeFile()` is a convenience wrapper that reads the file for you.

```js
const fs = require('bare-fs')
const { flattenSegments } = require('@qvac/bci-whispercpp/util')

const response = await bci.transcribeFile('./signal.bin')
// or: const response = await bci.transcribe(new Uint8Array(fs.readFileSync('./signal.bin')))

const segments = flattenSegments(await response.await())
const text = segments.map(s => s.text).join('').trim()
console.log(text)

if (response.stats) console.log(response.stats) // when opts.stats: true
```

Concurrent calls are serialised — a second `transcribe()` waits for the first to settle.

## Streaming transcription

`transcribeStream()` consumes a stream of bytes (async iterable, sync iterable, `Uint8Array`, or array of chunks) and decodes a sliding window over the body as data arrives. The first 8 bytes of the stream must be the standard `[T u32 LE, C u32 LE]` header (`T` is ignored in stream mode; `C` must be non-zero).

```js
const response = await bci.transcribeStream(chunkIterable, {
  windowTimesteps: 1500,   // default
  hopTimesteps:    500,    // default — must be < windowTimesteps
  emit:            'delta' // 'delta' (default) | 'full'
})

response.onUpdate(segments => {
  // emit: 'delta' — newly-discovered tail segments since the last window.
  //                 Each segment carries native fields (text, start, end,
  //                 toAppend, id) plus windowStartTimestep so you can map
  //                 back to the stream timeline.
  // emit: 'full'  — single { text } entry with the full running transcript.
  for (const s of segments) process.stdout.write(s.text)
})

await response.await()     // resolves when the stream ends and the final window decodes
```

For the defaults and limits of `windowTimesteps`, `hopTimesteps` and `emit`, see [streamOpts](configuration.md#streamopts-passed-to-transcribestream).

Only one stream may be active at a time. `response.stats` is **not** populated for streams.

## Output shape

Each update is one output batch: an array of segments. `response.onUpdate(cb)` receives one batch per call:

```js
[
  { text: ' How does it keep the cost down?', start: 0, end: 280, toAppend: false, id: 0 }
]
```

`response.await()` resolves to every batch of the job in order, so its result is an array of these arrays, not a flat list of segments. Pass it through `flattenSegments()` from `@qvac/bci-whispercpp/util` to get one segment list; reading `.text` on the raw result reads it from an array and yields an empty transcript.

In streaming `delta` mode each segment is annotated with `windowStartTimestep`. In `full` mode the array contains a single `{ text }` entry.

## Word error rate helper

The package re-exports `computeWER(hypothesis, reference)` for evaluation:

```js
const { computeWER } = require('@qvac/bci-whispercpp')
const wer = computeWER('how does it keep the cost down', 'how does it keep the cost down?')
```
