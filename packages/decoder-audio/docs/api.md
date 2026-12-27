# API

This page covers the `FFmpegDecoder` class: its methods, the `run()` options, the response and its streaming mode, runtime stats, the exported format constants and how decoding behaves. For decoder options, see [Configuration](configuration.md).

## Contents

- [Overview](#overview)
- [Methods](#methods)
- [Response](#response)
- [Streaming](#streaming)
- [Runtime stats](#runtime-stats)
- [Constants](#constants)
- [Behavior notes](#behavior-notes)

## Overview

This library provides a simple workflow for decoding audio streams. The package exports one class, `FFmpegDecoder`:

```javascript
const { FFmpegDecoder } = require('@qvac/decoder-audio')
```

The native `bare-ffmpeg` addon loads when `FFmpegDecoder.load()` runs. Importing the library alone does not load the native addon.

## Methods

| Method | Returns | Description |
| --- | --- | --- |
| `new FFmpegDecoder({ config, logger })` | `FFmpegDecoder` | Creates a decoder. See [Configuration](configuration.md). |
| `load()` | `Promise<void>` | Initializes and activates the decoder with the provided or default configuration. This method must be called before decoding any audio input. Calling it on a loaded decoder does nothing. |
| `run(audioStream, options?)` | `QVACResponse` | Decodes an async iterable of `Buffer` chunks, such as a `bare-fs` read stream. Throws `DECODER_NOT_LOADED` before `load()`. Starting a run cancels the run in progress. |
| `runtimeStats()` | `RuntimeStats` | Returns a copy of the stats of the latest run. See [Runtime stats](#runtime-stats). |
| `unload()` | `Promise<void>` | Cancels the run in progress and marks the decoder unloaded. Call `load()` again before the next `run()`. |

`run()` returns a [`QVACResponse`](glossary.md) and takes an optional second argument:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `retainOutput` | boolean | `true` | `false` stops the response from keeping decoded chunks. See [Streaming](#streaming). |
| `waitForConsumer` | `() => Promise<void>` | none | Awaited after each chunk, so your code can pause decoding. See [Streaming](#streaming). |

## Response

The response supports real-time updates via `.onUpdate()`. Each update delivers a chunk of decoded audio data, which can be processed or saved as needed:

```javascript
await response
  .onUpdate(output => {
    // `output.outputArray` is a Buffer
    console.log('Decoded chunk:', new Uint8Array(output.outputArray))
  })
  .await() // wait for the stream to finish
```

Each update is `{ outputArray }`, where `outputArray` is a `Buffer` of raw PCM in the configured `audioFormat` and `sampleRate`. `onFinish()` runs when decoding ends, and `await()` resolves at the end of the stream; with the default `retainOutput`, it resolves to the array of all chunks.

## Streaming

Pass `{ retainOutput: false }` as the second argument to `run()` when processing chunks through `onUpdate()`. In that mode, `await()` resolves to an empty output array instead of retaining all PCM chunks.

The same mode supports `for await (const chunk of response.iterate())` for live PCM consumption. The iterator holds at most one pending chunk and pauses decoding until that chunk is consumed. See the [runnable streaming example](../examples/stream-decode.js), which writes each chunk to a raw PCM file. Run it from this package directory with `bare examples/stream-decode.js [input.mp3] [output.raw]`.

For a stream consumer, the same options object accepts `waitForConsumer: () => Promise<void>`. The decoder waits for that promise after each chunk, allowing the consumer to pause decoding until it has buffer capacity.

With `retainOutput: false`, only one `iterate()` loop can run on a response at a time.

## Runtime stats

`runtimeStats()` returns:

| Field | Type | Description |
| --- | --- | --- |
| `decodeTimeMs` | number | Time spent on the run, in milliseconds |
| `inputBytes` | number | Bytes read from the input stream |
| `outputBytes` | number | Bytes of PCM emitted |
| `samplesDecoded` | number | Samples emitted |
| `codecName` | string or `null` | Codec of the decoded stream |
| `inputSampleRate` | number | Sample rate of the input stream, in Hz |
| `outputSampleRate` | number | Output sample rate, in Hz |
| `audioFormat` | `'s16le'` or `'f32le'` | Output sample format |

## Constants

The `@qvac/decoder-audio/constants` subpath exports two lists of file extensions:

| Export | Extensions |
| --- | --- |
| `FORMATS_NEEDING_DECODE` | `.mp3`, `.m4a`, `.ogg`, `.flac`, `.aac`, `.wav`, `.webm`, `.weba`, `.mp4`, `.opus`, `.oga`, `.mka`, `.mpeg`, `.mpga`, `.aiff`, `.aif`, `.caf`, `.3gp` |
| `SUPPORTED_AUDIO_FORMATS` | the same, plus `.raw` |

## Behavior notes

- `run()` reads the whole input stream into memory, then decodes it. `maxDecodedBytes` limits the decoded output, not the input.
- Output is always mono, whatever the channel layout of the input.
- Output starts at the first sample of the recording. FFmpeg removes each codec's encoder delay (the Opus pre-skip, the MP3 encoder delay, the AAC priming of an MP4), and the decoder trims nothing more. `samplesSkipped` and `totalSkipSamples` are always 0 and deprecated.
