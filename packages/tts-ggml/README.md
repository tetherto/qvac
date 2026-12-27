# @qvac/tts-ggml

Text-to-speech Bare addon backed by the [`qvac-tts.cpp`][qvac-tts-cpp] GGML
library: it turns text into mono PCM audio with Chatterbox, Supertonic,
Parler, CosyVoice3, Audio8, MOSS and Pocket TTS, generates sound effects with
MOSS-SoundEffect and answers spoken questions with MOSS-Speech, plus optional
LavaSR denoising and 48 kHz enhancement. It runs on Linux, macOS, Windows,
Android and iOS, on the CPU by default with opt-in GPU acceleration.

Most applications use this capability through [`@qvac/sdk`](https://docs.qvac.tether.io/sdk/ai-capabilities/text-to-speech).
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

- **Batch synthesis:** `run({ input })` turns text into one mono PCM buffer at
  the engine's native sample rate. See [API](docs/api.md).
- **Streaming:** get audio per sentence with `runStreaming()`, or native chunk
  streaming within one utterance for sub-second first audio. See
  [Streaming](docs/streaming.md).
- **Voice cloning:** clone a speaker from a reference recording on Chatterbox,
  CosyVoice3, Audio8, MOSS and Qwen3-TTS. See [Chatterbox](docs/chatterbox.md#voice-cloning),
  [CosyVoice3](docs/cosyvoice3.md#voice-cloning),
  [Audio8](docs/audio8.md#voice-cloning), [MOSS](docs/moss.md#voice-cloning)
  and [Qwen3-TTS](docs/qwen3-tts.md#voices).
- **Voice control:** set `emotion` and `pace` the same way on every engine that
  supports them, describe a Parler or Qwen3-TTS voice in words, or pick a
  CosyVoice3 dialect. See [Emotion and pace](docs/configuration.md#emotion-and-pace),
  [Parler](docs/parler.md#descriptions-and-emotions),
  [Qwen3-TTS](docs/qwen3-tts.md#voices) and
  [CosyVoice3](docs/cosyvoice3.md#instruct).
- **Sound effects and spoken replies:** MOSS-SoundEffect generates a sound
  effect from a description, and MOSS-Speech answers a spoken question with
  speech. See [MOSS-SoundEffect](docs/moss-soundeffect.md) and
  [MOSS-Speech](docs/moss-speech.md).
- **Speech enhancement:** clean the output with the LavaSR denoiser and
  bandwidth-extend it to 48 kHz with the enhancer. See [LavaSR](docs/lavasr.md).
- **GPU acceleration:** run on Metal, CUDA, Vulkan or OpenCL through the shared
  `@qvac/fabric` runtime, with a CPU fallback. See
  [GPU and backends](docs/gpu-and-backends.md).
- **Core ML sidecars on Apple:** optional Core ML stages run when they are
  staged next to the model, or are generated on the device with
  `coreml: true`; `coreml: false` turns them off on the engines that take the
  option. `getCoremlStatus()`, `coremlPrewarm()` and per-stage
  backend labels in the stats show where each stage runs. See
  [Core ML sidecars on Apple](docs/gpu-and-backends.md#core-ml-sidecars-on-apple)
  and [Core ML options, status and labels](docs/gpu-and-backends.md#core-ml-options-status-and-labels).
- **Memory preflight:** `assessFit()` projects whether a load fits from GGUF
  metadata, before you download or load anything. See
  [Assessing fit](docs/assessing-fit.md).
- **Cancellation:** `cancel()`, or an `AbortSignal` passed to `run()`,
  `runStream()` or `runStreaming()`, stops in-flight work, batch and
  streaming alike. See [API](docs/api.md#methods).

## Models

| Engine | Models | Task | Guide |
| --- | --- | --- | --- |
| Chatterbox | Turbo (English), multilingual | Text to speech, voice cloning | [Chatterbox](docs/chatterbox.md) |
| Supertonic | Supertonic 3 (31 languages); legacy v1 and v2 | Text to speech with the lowest RTF on edge devices | [Supertonic](docs/supertonic.md) |
| Parler | mini and large (English), indic (21 Indic languages) | Text to speech from a voice description | [Parler](docs/parler.md) |
| CosyVoice3 | Fun-CosyVoice3-0.5B | Instruct-conditioned text to speech, Chinese dialects, voice cloning | [CosyVoice3](docs/cosyvoice3.md) |
| Audio8 | Audio8 TTS | Text to speech, voice cloning | [Audio8](docs/audio8.md) |
| MOSS | MOSS-TTS Delay, MOSS-TTSD | Text to speech, voice cloning, multi-speaker dialogue | [MOSS](docs/moss.md) |
| MOSS-SoundEffect | MOSS-SoundEffect-v2 | Text to sound effects | [MOSS-SoundEffect](docs/moss-soundeffect.md) |
| MOSS-Speech | MOSS-Speech | Speech to speech | [MOSS-Speech](docs/moss-speech.md) |
| Pocket TTS | Kyutai English | English text to speech | [Pocket TTS](docs/pocket-tts.md) |
| Qwen3-TTS | 0.6B and 1.7B Base, CustomVoice, VoiceDesign | Multilingual text to speech, voice cloning, preset and described voices | [Qwen3-TTS](docs/qwen3-tts.md) |
| LavaSR | Denoiser, enhancer | Post-processing: denoise, 48 kHz bandwidth extension | [LavaSR](docs/lavasr.md) |

The addon only opens local model files: `npm run download-models:registry`
downloads the Chatterbox, Supertonic, Parler and Audio8 models, and the other
engines are staged from locally converted files. See [Models](docs/models.md) for
choosing a model, the file layouts and conversion.

## Supported platforms

| Platform | Architectures | GPU acceleration |
| --- | --- | --- |
| Linux | x64, arm64 (glibc) | CUDA, Vulkan |
| macOS | arm64, x64 | Metal, Core ML |
| Windows | x64 | CUDA, Vulkan |
| Android | arm64 | OpenCL (Adreno), Vulkan |
| iOS | arm64 (device), simulators | Metal, Core ML |

Synthesis runs on the CPU by default; set `config.useGPU: true` to use a GPU
backend, with a CPU fallback. Which GPUs each engine supports is listed in
[GPU and backends](docs/gpu-and-backends.md).

## Installation

```bash
npm install @qvac/tts-ggml
```

Requires [Bare](https://github.com/holepunchto/bare) 1.19.0 or later. The
native prebuild for your desktop host arrives as a version-locked platform
package, and the ggml runtime comes with the shared `@qvac/fabric` dependency;
mobile apps declare the target's platform package themselves. See
[Installation](docs/installation.md).

## Quickstart

Synthesize a sentence with Chatterbox Turbo from a local folder of model files
(see [Models](#models)).

```js
const TTSGgml = require('@qvac/tts-ggml')

const model = new TTSGgml({
  files: { modelDir: './models' }, // contains chatterbox-{t3-turbo,s3gen}.gguf
  config: { language: 'en' },
  opts: { stats: true }
})

await model.load()

const response = await model.run({
  type: 'text',
  input: 'Hello from qvac tts ggml.'
})

let pcm = []
await response
  .onUpdate(data => {
    if (data && data.outputArray) pcm = pcm.concat(Array.from(data.outputArray))
  })
  .await()

// pcm is Int16 mono @ 24 kHz for Chatterbox (rate varies by engine — see data.sampleRate)
await model.unload()
```

To run the same flow from a repository checkout, download the models with
`npm run download-models:registry -- --group chatterbox` and run
`bare examples/chatterbox-tts.js "Hello"`, which also writes a WAV file.
[Examples](docs/examples.md) lists the scripts in [`examples/`](examples/) by
engine.

## Usage

1. **Create an instance.** `new TTSGgml({ files, config, opts })` picks the
   engine from the model files present; pass `engine` to choose it explicitly.
2. **Load.** `await model.load()` builds the native engine once (models,
   backend and voice conditioning), and every later run reuses it.
3. **Run.** `model.run({ input })` returns a `QvacResponse`: `onUpdate()`
   receives Int16 mono PCM in `data.outputArray` with its `data.sampleRate`,
   and `await()` resolves when synthesis ends. To stream, pass a text stream
   to `model.runStreaming()` for audio per sentence, or set
   `streamChunkTokens` for native chunks; see [Streaming](docs/streaming.md).
4. **Cancel, unload, destroy.** `cancel()` stops an in-flight run,
   `reload(newConfig)` re-creates the engine with a new configuration,
   `unload()` releases everything, and `destroy()` also marks the instance
   dead.

See the [API reference](docs/api.md) for methods and the response shape, and
[Configuration](docs/configuration.md) for every constructor option.

## Documentation

- **Guides:** [Models](docs/models.md), [Streaming](docs/streaming.md),
  [GPU and backends](docs/gpu-and-backends.md) (including Core ML sidecars),
  [Installation](docs/installation.md), [Examples](docs/examples.md),
  [LavaSR](docs/lavasr.md), and one guide per engine:
  [Chatterbox](docs/chatterbox.md), [Supertonic](docs/supertonic.md),
  [Parler](docs/parler.md),
  [CosyVoice3](docs/cosyvoice3.md), [Audio8](docs/audio8.md),
  [MOSS](docs/moss.md), [MOSS-SoundEffect](docs/moss-soundeffect.md),
  [MOSS-Speech](docs/moss-speech.md), [Pocket TTS](docs/pocket-tts.md),
  [Qwen3-TTS](docs/qwen3-tts.md)
- **Reference:** [API](docs/api.md), [Configuration](docs/configuration.md),
  [Assessing fit](docs/assessing-fit.md), [Error codes](docs/error-codes.md)
- **Development:** [Building, testing, fuzzing, MOSS GPU validation and troubleshooting](docs/development.md),
  [RTF benchmarks](benchmarks/RTF-BENCHMARKS.md)

## Development

Desktop WER tests and quality benchmarks use ASR built from the same checkout.
Run `pnpm install --ignore-scripts` from the repository root and follow the
[development test commands](docs/development.md#testing) to build and stage it.

For a standalone TTS build, run the following from `packages/tts-ggml`. These
commands require no ASR install.

```bash
npm install
npm run build
npm run test:unit
```

See [Development](docs/development.md) for the build prerequisites, the
integration tests, fuzzing and troubleshooting.

## License

Apache-2.0. See [LICENSE](LICENSE).

[qvac-tts-cpp]: https://github.com/tetherto/qvac-fabric-llm.cpp/tree/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts
