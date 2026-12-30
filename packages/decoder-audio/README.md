# @qvac/decoder-audio

Decodes audio such as MP3, M4A, OGG, FLAC, AAC and WAV into raw mono PCM with FFmpeg through the `bare-ffmpeg` addon, typically as a preprocessing step for other addons. It runs in Bare on macOS, iOS, Linux, Android and Windows, on the CPU.

The SDK uses this package through `@qvac/inference` to decode audio input. Use it directly when you need decoded PCM in a Bare app.

## Contents

- [Features](#features)
- [Supported formats](#supported-formats)
- [Supported platforms](#supported-platforms)
- [Installation](#installation)
- [Quickstart](#quickstart)
- [Usage](#usage)
- [Documentation](#documentation)
- [Development](#development)
- [License](#license)

## Features

- **FFmpeg decoding:** decodes common audio formats with FFmpeg through `bare-ffmpeg`. See [Supported formats](#supported-formats).
- **PCM output:** resamples to mono `s16le` or `f32le` PCM at a configurable sample rate, 16 kHz by default. See [Configuration](docs/configuration.md).
- **Chunked output:** decoded PCM arrives in chunks through `onUpdate()` as decoding progresses. See [API](docs/api.md#response).
- **Streaming with backpressure:** iterate chunks without retaining them, and pause decoding until your code is ready for more. See [Streaming](docs/api.md#streaming).
- **Output limit:** `maxDecodedBytes` caps the decoded PCM of each run, 64 MiB by default. See [Configuration](docs/configuration.md#output-limit).
- **Lazy native loading:** importing the package does not load the native `bare-ffmpeg` addon; `load()` does. See [API](docs/api.md#overview).
- **Runtime stats:** `runtimeStats()` reports decode time, byte and sample counts, the codec and the sample rates. See [API](docs/api.md#runtime-stats).

## Supported formats

| Direction | Formats | Notes |
| --- | --- | --- |
| Input | MP3, M4A, OGG, FLAC, AAC, WAV, WebM, MP4, Opus, Matroska, MPEG, AIFF, CAF, 3GP | Listed as `FORMATS_NEEDING_DECODE` in `@qvac/decoder-audio/constants`; FFmpeg does the decoding. The audio stream is found in a video or beside cover art |
| Output | Raw mono PCM, `s16le` (default) or `f32le` | Resampled to `sampleRate`, 16000 Hz by default |

See [Configuration](docs/configuration.md) for the output options and [Constants](docs/api.md#constants) for the format lists.

## Supported platforms

| Platform | Architectures | GPU acceleration |
| --- | --- | --- |
| macOS | arm64, x64 | N/A (CPU only) |
| iOS | arm64 | N/A (CPU only) |
| Linux | arm64, x64 | N/A (CPU only) |
| Android | arm64 | N/A (CPU only) |
| Windows | x64 | N/A (CPU only) |

Decoding always runs on the CPU. See [Installation](docs/installation.md) for minimum OS versions and dependencies.

## Installation

```bash
npm install @qvac/decoder-audio
```

The package runs on the [Bare](https://bare.pears.com/) runtime. FFmpeg comes from the `bare-ffmpeg` dependency, whose native addon loads only when `FFmpegDecoder.load()` runs. See [docs/installation.md](docs/installation.md) for installing Bare, minimum OS versions and dependencies.

## Quickstart

The following example demonstrates how to use the decoder to decode a sample OGG file into a raw audio file. Create a project and install the dependencies:

```bash
mkdir decoder-example
cd decoder-example
npm init -y
npm install bare-fs @qvac/decoder-audio
```

Create a file named `example.js` and paste the following code:

```javascript
'use strict'

const fs = require('bare-fs')
const { FFmpegDecoder } = require('@qvac/decoder-audio')

const audioFilePath = './path/to/audio/file.ogg'
const outputFilePath = './path/to/output/file.raw'

async function main () {
  const decoder = new FFmpegDecoder({
    config: {
      audioFormat: 's16le',
      sampleRate: 16000
    }
  })

  try {
    await decoder.load()

    const audioStream = fs.createReadStream(audioFilePath)
    const response = await decoder.run(audioStream)

    const decodedFileBuffer = []

    await response
      .onUpdate(output => {
        const bytes = new Uint8Array(output.outputArray)
        decodedFileBuffer.push(bytes)
      })
      .onFinish(() => {
        fs.writeFileSync(outputFilePath, Buffer.concat(decodedFileBuffer))
        console.log('Decoded file saved to', outputFilePath)
      })
      .await()
  } finally {
    await decoder.unload()
  }
}

main().catch(console.error)
```

Make sure to set the correct `audioFilePath` and `outputFilePath` before running the example with the following command:

```bash
bare example.js
```

The [examples](examples/) directory has a streaming example that writes each chunk to a raw PCM file.

## Usage

1. **Create the decoder.** Import the decoder and create an instance.
   See [Configuration](docs/configuration.md) for every `config` parameter, including the `maxDecodedBytes` limit.

   ```javascript
   const { FFmpegDecoder } = require('@qvac/decoder-audio')

   const decoder = new FFmpegDecoder({
     config: {
       audioFormat: 's16le', // 's16le' | 'f32le'; default is 's16le'
       sampleRate: 16000 // in Hz; default is 16000
     }
   })
   ```

2. **Load the decoder.** Call `load()` before decoding any audio input:

   ```javascript
   try {
     await decoder.load()
   } catch (err) {
     console.error('Failed to load decoder:', err)
   }
   ```

3. **Decode audio.** Pass an audio stream to `run()`, which returns a
   [`QVACResponse`](docs/glossary.md) object:

   ```javascript
   const fs = require('bare-fs')
   const audioFilePath = './sample.ogg'
   const audioStream = fs.createReadStream(audioFilePath)

   const response = await decoder.run(audioStream)
   ```

   Read decoded chunks with `response.onUpdate()` and wait for the end with `response.await()`. See [Response](docs/api.md#response).

4. **Stream without retaining output.** Pass `{ retainOutput: false }` to `run()` to consume chunks through `onUpdate()` or `response.iterate()` without keeping them in memory. See [Streaming](docs/api.md#streaming).
5. **Unload the decoder.** Always unload the decoder when done to free memory:

   ```javascript
   try {
     await decoder.unload()
   } catch (err) {
     console.error('Failed to unload decoder:', err)
   }
   ```

See the [API reference](docs/api.md) for methods, run options, the response and
runtime stats, and [Configuration](docs/configuration.md) for decoder options.

## Documentation

- **Guides:** [Installation](docs/installation.md) (Bare, platforms, dependencies)
- **Reference:** [API](docs/api.md), [Configuration](docs/configuration.md), [Glossary](docs/glossary.md)
- **Development:** [Development](docs/development.md) (unit tests, coverage)

## Development

With a root pnpm install, the ASR decoding examples pick up this checkout of
`decoder-audio`, including changes to its generated JavaScript after a rebuild.

```bash
npm install
npm run build
npm run test:unit
```

See [docs/development.md](docs/development.md) for unit tests and coverage reports.

## License

Apache-2.0. See [LICENSE](LICENSE).
