# @qvac/audiogen-ggml

Generate music from a text description, with optional lyrics and musical
hints, and get it back as interleaved stereo Int16 PCM. The addon runs
[ACE-Step 1.5](https://github.com/ace-step/ACE-Step-1.5) on desktop and mobile
and [MiniMax-Music3](https://huggingface.co/MiniMaxAI/MiniMax-Music3) on
desktop, on the CPU or a GPU.

Most applications use this capability through [`@qvac/sdk`](https://docs.qvac.tether.io/sdk/ai-capabilities/music-generation).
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

- **Text to music:** generate a song from a caption and optional lyrics, and
  steer ACE-Step with BPM, key, time signature and duration hints. See
  [ACE-Step](docs/ace-step.md#a-song-with-lyrics-and-rhythm) and
  [MiniMax-Music3](docs/minimax-music3.md).
- **LM-written requests:** Simple Mode turns one sentence into a full song
  request, and Query Rewriting upgrades your caption while keeping your lyrics.
  See [Simple Mode](docs/ace-step.md#simple-mode-one-sentence-in-a-full-song-out)
  and [Query Rewriting](docs/ace-step.md#query-rewriting-keep-your-lyrics-upgrade-your-caption).
- **Synchronized lyrics:** get LRC text with one timestamp per lyric line and
  an alignment confidence. See
  [LRC generation](docs/ace-step.md#lrc-generation-karaoke-style-synchronized-lyrics).
- **Quality scoring:** score each take from 0 to 1 against the request to rank
  a batch. See [Quality scoring](docs/ace-step.md#quality-scoring-rank-a-batch-of-takes).
- **Reference, cover and stem audio:** condition the timbre on a reference
  recording, re-render source audio as a cover, or generate an isolated
  instrument stem over it. See
  [Reference and cover audio](docs/ace-step.md#reference-and-cover-audio).
- **Audio editing and understanding:** chain Flow-Edit and repaint operations
  over source audio, or describe a clip's caption, tempo and key. See
  [Ordered audio editing](docs/ace-step.md#ordered-audio-editing) and
  [Audio understanding](docs/ace-step.md#audio-understanding-the-pipeline-in-reverse).
- **Output encoding:** encode the PCM to WAV, FLAC, AAC, Opus and other
  formats with `AudioGen.encode()`. See
  [Turning PCM into a file](docs/api.md#turning-pcm-into-a-file).
- **GPU and Core ML:** run on Metal, CUDA, Vulkan or OpenCL through the shared
  `@qvac/fabric` runtime, with a CPU fallback, and use Core ML on Apple. See
  [GPU and backends](docs/gpu-and-backends.md). With `coreml: true`, ACE-Step
  generates its VAE decoder's Core ML sidecar on the device (macOS 15+) and
  decodes on it once ready; `coreml: false` keeps it on ggml. See
  [Core ML VAE sidecar](docs/ace-step.md#core-ml-vae-sidecar).
- **Memory preflight:** `assessFit()` projects whether a load fits before you
  download or load anything. See [Assessing fit](docs/assessing-fit.md).

## Models

| Engine         | Model files                                                             | Tasks                                                          | Platforms                       | Guide                                    |
| -------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------- | ---------------------------------------- |
| ACE-Step 1.5   | Text encoder, LM, VAE and a DiT variant (`turbo-q4`, `turbo-q8`, `sft`) | Text to music, cover, lego stems, editing, audio understanding | Desktop and mobile              | [ACE-Step](docs/ace-step.md)             |
| MiniMax-Music3 | LM and synthesis GGUF pair                                              | Text to music                                                  | Desktop (Linux, macOS, Windows) | [MiniMax-Music3](docs/minimax-music3.md) |

The addon only opens local GGUF files: download the ACE-Step models with
`npx qvac-audiogen-download-models` or through `@qvac/sdk`, and supply your own
converted MiniMax-Music3 files. See [Models](docs/models.md) for choosing a DiT
variant, file sizes and the download command.

## Supported platforms

| Platform | Architectures      | GPU acceleration |
| -------- | ------------------ | ---------------- |
| Linux    | x64, arm64 (glibc) | Vulkan, CUDA     |
| macOS    | arm64, x64         | Metal, Core ML   |
| Windows  | x64                | Vulkan, CUDA     |
| Android  | arm64              | Vulkan, OpenCL   |
| iOS      | arm64              | Metal, Core ML   |

Generation runs on the CPU by default; set `config.useGPU: true` to use a GPU
backend, with a CPU fallback. See [GPU and backends](docs/gpu-and-backends.md).

## Installation

```bash
npm install @qvac/audiogen-ggml
```

Requires Bare 1.19.0 or later. The native prebuild for your desktop host
arrives as a version-locked platform package, and the ggml runtime comes with
the shared `@qvac/fabric` dependency; mobile apps declare the target's
platform package themselves. See [Installation](docs/installation.md).

## Quickstart

Generate an instrumental with ACE-Step from a local folder of model files (see
[Models](#models)).

```js
const { AudioGen } = require('@qvac/audiogen-ggml')

// files.modelDir is a local folder with the 4 GGUFs; files.ditVariant picks the DiT.
const gen = new AudioGen({
  files: { modelDir: '/path/to/acestep/models', ditVariant: 'turbo-q4' },
  config: { useGPU: true }
})

await gen.load() // loads the 4 model stages

// iterate() streams live progress, then one interleaved-Int16 PCM item.
const response = await gen.run('lo-fi hip hop, mellow piano, rainy night', {
  lyrics: '[Instrumental]' // no vocals
})
for await (const item of response.iterate()) {
  if ('progress' in item) {
    console.log(item.progress.stage, item.progress.step, item.progress.total)
  } else {
    const pcmBytes = Buffer.from(
      item.outputArray.buffer,
      item.outputArray.byteOffset,
      item.outputArray.byteLength
    )
    // Copy pcmBytes if it must outlive item.outputArray.
  }
}
const stats = await response.await()
// { audioDurationMs, totalTimeMs, realTimeFactor, backendDevice, backendId,
//   gpuFallbackReason, qualityScore? }
// backendDevice:     0 = CPU, 1 = GPU
// backendId:         0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL, 99 = other
// gpuFallbackReason: 0 = none, 1 = not requested, 2 = no devices, 3 = init failed
// lyricsScore + lrc: alignment confidence and LRC text, only with generateLrc
// qualityScore:      [0, 1], present only when the run set computeQualityScore
// metadata:          what the run rendered (see below), ACE-Step only
// vaeBackend:        ACE-Step VAE decode: 'ggml', 'coreml-all' | -ane | -gpu | -cpu, 'mixed'
// coremlPending:     ACE-Step: a decode ran on ggml while the Core ML sidecar loaded

await gen.destroy()
```

To save the PCM as WAV or another format, see
[Turning PCM into a file](docs/api.md#turning-pcm-into-a-file); `metadata` is
described in [Generation metadata](docs/api.md#generation-metadata).

See [`examples/generate-music.js`](examples/generate-music.js) for a full,
runnable end-to-end script (`npm run example`). It reads the model folder from
`AUDIOGEN_MODEL_DIR`:

```bash
AUDIOGEN_MODEL_DIR=/path/to/models npm run example
```

The [`examples/`](examples/) folder has more scripts; the engine guides link to
them.

## Usage

1. **Create an instance.** `new AudioGen({ engine, files, config, logger })`.
   ACE-Step is the default engine; pass `engine: ENGINE_MINIMAX`, or a
   `files.synthModel` path, for MiniMax-Music3.
2. **Load.** `await gen.load()` creates the native engine and loads its GGUF
   files. Call it before `run()`.
3. **Run.** `await gen.run(caption, opts)` returns a `QvacResponse`:
   `iterate()` yields progress items and then one PCM item, and `await()`
   resolves with the run's stats. Overlapping runs are admitted in order.
   ACE-Step also has `understand()` to describe a clip and `edit()` for
   ordered edits.
4. **Cancel, unload, destroy.** `cancel()` stops the active job, `unload()`
   releases the native instance so you can `load()` again, and `destroy()`
   closes the instance for good.

See the [API reference](docs/api.md) for methods, responses and the
lifecycle, and [Configuration](docs/configuration.md) for every constructor and
`run()` option.

## Documentation

- **Guides:** [ACE-Step](docs/ace-step.md),
  [MiniMax-Music3](docs/minimax-music3.md),
  [GPU and backends](docs/gpu-and-backends.md),
  [Installation](docs/installation.md)
- **Reference:** [API](docs/api.md), [Configuration](docs/configuration.md),
  [Models](docs/models.md), [Assessing fit](docs/assessing-fit.md)
- **Development:** [Building, testing, fuzzing and benchmarking](docs/development.md),
  [RTF benchmarks](benchmarks/RTF-BENCHMARKS.md)
- **Internals:** [Architecture](docs/architecture.md)

## Development

```bash
npm install
npm run build
npm run test:unit
```

Run these from `packages/audiogen-ggml` in a repository checkout. See
[Development](docs/development.md) for the full test suite, CI, fuzzing and
benchmarking.

## License

Apache-2.0. See [LICENSE](LICENSE).
