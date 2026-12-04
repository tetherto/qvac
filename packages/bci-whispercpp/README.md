# @qvac/bci-whispercpp

Brain-computer interface (BCI) addon that transcribes multi-channel neural signals, such as 512-channel microelectrode array recordings, into text with a BCI-trained Whisper model. The model runs natively through GGML on a patched whisper.cpp from [`tetherto/qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp), on desktop and mobile, on the GPU or the CPU.

Most applications use this capability through [`@qvac/sdk`](https://docs.qvac.tether.io/sdk/ai-capabilities/bci).
Use this package directly when you build against the addon-level Bare API.

## Contents

- [Features](#features)
- [Models](#models)
- [Supported platforms](#supported-platforms)
- [Installation](#installation)
- [Quickstart](#quickstart)
- [Usage](#usage)
- [Documentation](#documentation)
- [Development](#development)
- [License](#license)

## Features

- **Neural signal transcription:** turns multi-channel neural recordings, in 20 ms bins, into text. See [Input format](docs/api.md#input-format).
- **Batch and streaming:** transcribe a whole signal, or decode a sliding window over a byte stream as data arrives. See [API](docs/api.md).
- **Day-specific projection:** `bciConfig.day_idx` selects the projection for the recording day from `bci-embedder.bin`. See [Configuration](docs/configuration.md#configbciconfig).
- **GPU acceleration:** Metal, Vulkan, CUDA and OpenCL backends from the shared `@qvac/fabric` runtime, with CPU fallback. See [GPU and backends](docs/gpu-and-backends.md).
- **Memory preflight:** `assessFit` checks whether a load fits in free memory, even before the model is downloaded. See [Assessing fit](docs/assessing-fit.md).
- **Reference parity:** native GGML output matches the Python BrainWhisperer reference model exactly. See [Evaluation](docs/development.md#evaluation).
- **Word error rate helper:** `computeWER` scores a transcript against a reference. See [API](docs/api.md#word-error-rate-helper).
- **Model conversion:** convert a trained BrainWhisperer checkpoint into the two runtime files. See [Models](docs/models.md#model-conversion).

## Models

| Engine | Model | Files | Task | Guide |
| --- | --- | --- | --- | --- |
| whisper.cpp (patched, GGML) | BrainWhisperer, a BCI-trained Whisper | `ggml-bci-windowed.bin` + `bci-embedder.bin` | Neural signal → text | [Models](docs/models.md) |

The QVAC model registry publishes both files, and `npm run download-models` fetches them into `models/` from a repository checkout; you can also convert a BrainWhisperer checkpoint yourself. See [docs/models.md](docs/models.md) for the files, the download script and conversion.

## Supported platforms

| Platform | Architectures | GPU acceleration |
| --- | --- | --- |
| macOS | arm64, x64 | Metal |
| iOS | arm64 | Metal |
| Linux | arm64, x64 | Vulkan, CUDA |
| Android | arm64 | OpenCL, Vulkan |
| Windows | x64 | Vulkan, CUDA |

GPU is on by default (`contextParams.use_gpu`); set it to `false` to force the CPU. See [GPU and backends](docs/gpu-and-backends.md) for the runtime, CUDA requirements and GPU selection.

## Installation

```bash
npm install @qvac/bci-whispercpp
```

Requires Bare 1.24.0 or later. The package ships prebuilt addons that link the shared `@qvac/fabric` ggml runtime, which npm installs with it; mobile apps declare `@qvac/fabric` and the target's platform package themselves (see [platform packages](../fabric/README.md#platform-packages)). You only build from source for development; see [docs/development.md](docs/development.md).

## Quickstart

Get the model files first (see [Models](#models)), then save this as `quickstart.js`:

```js
const BCIWhispercpp = require('@qvac/bci-whispercpp')
const { flattenSegments } = require('@qvac/bci-whispercpp/util')

async function main () {
  // bci-embedder.bin must sit next to the model file
  const bci = new BCIWhispercpp(
    { files: { model: './models/ggml-bci-windowed.bin' } },
    { whisperConfig: { language: 'en', temperature: 0.0 } }
  )

  try {
    await bci.load()
    const response = await bci.transcribeFile('./signal.bin')
    const segments = flattenSegments(await response.await())
    console.log(segments.map((s) => s.text).join('').trim())
  } finally {
    await bci.destroy()
  }
}

main().catch(console.error)
```

Run it with `bare quickstart.js`. `signal.bin` is a neural signal in the [input format](docs/api.md#input-format).

The [examples](examples/) directory has batch and streaming examples. From a repository checkout, after `npm run download-models`:

```bash
# Transcribe all bundled fixture samples and print WER
bare examples/transcribe-neural.js --batch

# Transcribe a single neural signal file
bare examples/transcribe-neural.js test/fixtures/neural_sample_0.bin

# Streaming transcription over a sliding window
bare examples/transcribe-stream-neural.js test/fixtures/neural_sample_0.bin
```

## Usage

1. **Create an instance.** `bci-embedder.bin` must sit next to the model file
   unless you pass its path as `files.embedder`. See
   [Constructor](docs/api.md#constructor).

   ```js
   const BCIWhispercpp = require('@qvac/bci-whispercpp')

   const bci = new BCIWhispercpp({
     files: { model: './models/ggml-bci-windowed.bin' },
     opts: { stats: true }            // optional — surfaces runtime stats on response.stats
   }, {
     whisperConfig: { language: 'en', temperature: 0.0 },
     bciConfig:     { day_idx: 1 },   // session day index for day-specific projection
     miscConfig:    { caption_enabled: false }
   })
   ```

2. **Load the model.** Call `await bci.load()` before transcribing.
3. **Transcribe.** `transcribeFile(path)` reads a neural signal file and `transcribe(bytes)` takes its raw bytes. Both return a response whose `await()` resolves to transcript segments. See [Batch transcription](docs/api.md#batch-transcription).
4. **Stream.** `transcribeStream(chunks, streamOpts)` decodes a sliding window over a byte stream as data arrives and emits segments through `response.onUpdate()`. See [Streaming transcription](docs/api.md#streaming-transcription).
5. **Cancel, unload, destroy.**

   ```js
   await bci.cancel()    // abort an in-flight job or stream; instance remains usable
   await bci.unload()    // release native resources; bci.load() can be called again
   await bci.destroy()   // permanent — instance cannot be reused
   ```

See the [API reference](docs/api.md) for the full API and output shape, and
[Configuration](docs/configuration.md) for every option.

## Documentation

- **Guides:** [Models](docs/models.md) (files, download, conversion), [GPU and backends](docs/gpu-and-backends.md)
- **Reference:** [API](docs/api.md), [Configuration](docs/configuration.md), [Assessing fit](docs/assessing-fit.md), [Error codes](docs/error-codes.md), [Glossary](docs/glossary.md)
- **Development:** [Development](docs/development.md) (building, testing, evaluation)
- **Internals:** [Architecture](docs/architecture.md) (pipeline, whisper.cpp patches)

## Development

```bash
cd packages/bci-whispercpp
npm install
VCPKG_ROOT=/path/to/vcpkg npm run build
npm run test:unit
```

Building needs CMake and vcpkg; see [docs/development.md](docs/development.md) for prerequisites, test suites and evaluation.

## License

Apache-2.0. See [LICENSE](LICENSE).
