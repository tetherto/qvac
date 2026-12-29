# @qvac/asr-ggml

Speech-to-text addon for the [Bare](https://docs.pears.com/bare-reference/overview)
runtime: it turns 16 kHz mono audio into timestamped transcript segments, with
optional speaker labels. One `ASRGgml` class runs three ggml-based engines:
Whisper, NVIDIA Parakeet (with Sortformer and Nemotron 3 diarization) and
MOSS-Transcribe-Diarize, on macOS, iOS, Linux, Android and Windows, on the CPU
or a GPU.

Most applications use this capability through [`@qvac/sdk`](https://docs.qvac.tether.io/sdk/ai-capabilities/transcription).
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

- **Three engines, one API:** Whisper, Parakeet and MOSS-Transcribe-Diarize
  share one class whose verbs have one signature and one meaning regardless of
  engine. See [API reference](docs/api.md).
- **Batch transcription:** `run()` takes a stream, an iterable or an array of
  audio chunks and returns segments as push updates or through an async
  iterator. See [Audio input](docs/api.md#audio-input).
- **Live streaming:** Whisper splits live audio into utterances with Silero
  VAD, and Parakeet keeps one native session open for the whole stream, with
  native end-of-turn from EOU models. Whisper streaming timestamps and segment
  ids count from the start of the session, not from each utterance; with
  `no_timestamps`, segment `start` and `end` are `0` and caption mode adds no
  time tags. See
  [Streaming](docs/streaming.md) and
  [Whisper timestamps](docs/whisper.md#timestamps-and-segment-ids).
- **Speaker diarization:** Sortformer (four speakers) and Nemotron 3
  Diarization (up to eight) run offline or streaming, Whisper tinydiarize marks
  speaker turns, and MOSS-Transcribe-Diarize labels every segment.
  See [Parakeet](docs/parakeet.md).
- **Text per speaker turn:** Parakeet pairs an ASR model with a separate
  diarization model to transcribe each speaker turn.
  See [Text per speaker turn](docs/parakeet.md#text-per-speaker-turn).
- **Languages and translation:** Whisper covers about 99 languages and
  translates to English, and Parakeet adds models for about 25 languages, 25
  European languages with language routing, and Indic languages.
  See [Choosing a model](docs/models.md#choosing-a-model).
- **Hotwords:** MOSS-Transcribe-Diarize biases the spelling of names and terms
  per request. See [MOSS-Transcribe-Diarize](docs/moss-transcribe.md).
- **GPU and Core ML:** Metal, Vulkan, CUDA and OpenCL come with the shared
  `@qvac/fabric` runtime, and optional Core ML sidecars run encoders on the
  Apple Neural Engine. See [GPU and backends](docs/gpu-and-backends.md).
- **Memory preflight:** `assessFit()` projects whether a load fits in the
  memory free right now, before the model is downloaded.
  See [Assessing fit](docs/assessing-fit.md).

## Models

| Engine | Models | Task | Guide |
| --- | --- | --- | --- |
| Whisper (`whisper`) | GGML `.bin` checkpoints from tiny to large-v3-turbo, plus the Silero VAD model | Multilingual transcription, translation to English, VAD-segmented live capture | [Whisper](docs/whisper.md) |
| Parakeet (`parakeet`) | Parakeet TDT, CTC, Unified and EOU, TranscribePsy EU and EU-sub, TranscribePsy 2 with Clean Mode, Indic Conformer CTC; Sortformer and Nemotron 3 Diarization | Low-latency streaming ASR, native end-of-turn detection, diarization of up to eight speakers | [Parakeet](docs/parakeet.md) |
| MOSS-Transcribe-Diarize (`moss-transcribe`) | One MOSS-Transcribe-Diarize GGUF | One-pass transcription of whole recordings with speaker labels, timestamps and hotwords (Spanish and Chinese) | [MOSS-Transcribe-Diarize](docs/moss-transcribe.md) |

The addon loads models from local paths and never downloads them: stage them
with the bundled scripts, from the QVAC model registry, or by hand. See
[Models](docs/models.md) for choosing a model and staging its files.

## Supported platforms

| Platform | Architectures | GPU acceleration |
| --- | --- | --- |
| macOS | arm64, x64 | Metal |
| iOS | arm64 | Metal |
| Linux | arm64, x64 | Vulkan, CUDA |
| Android | arm64 | Vulkan, OpenCL (Adreno) |
| Windows | x64 | Vulkan, CUDA |

Every engine runs on the CPU by default; set `contextParams.use_gpu`
(Whisper), `parakeetConfig.useGPU` (Parakeet) or `mossTranscribeConfig.useGPU`
(MOSS-Transcribe-Diarize) to use the GPU, as
[GPU and backends](docs/gpu-and-backends.md) describes.

## Installation

```bash
npm install @qvac/asr-ggml
```

The addon needs Bare 1.20.0 or later (`engines.bare` in `package.json`).
npm installs the native prebuild as a version-locked platform package for the
desktop host, and the ggml runtime and its GPU backends through `@qvac/fabric`;
Android and iOS apps declare their platform packages directly. See
[Installation](docs/installation.md).

## Quickstart

Transcribe a raw 16 kHz mono `s16le` file with Whisper. The example assumes:

```javascript
const fs = require('bare-fs')
const ASRGgml = require('@qvac/asr-ggml')
```

```javascript
const model = new ASRGgml({
  files: { model: './models/ggml-tiny.bin' },
  config: {
    engine: 'whisper',
    whisperConfig: {
      language: 'en',
      audio_format: 's16le'   // how raw Uint8Array bytes are decoded
    }
  }
})

await model.load()

const audioStream = fs.createReadStream('./audio.raw', { highWaterMark: 16000 })
const response = await model.run(audioStream)

// Push-based: segments arrive as whisper.cpp emits them.
await response
  .onUpdate((out) => {
    for (const segment of Array.isArray(out) ? out : [out]) {
      console.log(segment.start, '→', segment.end, segment.text)
    }
  })
  .await()

await model.destroy()
```

Audio must be **16 kHz mono**. See [Audio input](docs/api.md#audio-input) for the accepted
shapes.

[`examples/quickstart.js`](examples/quickstart.js) runs the same batch
transcription end to end. Stage `ggml-tiny.bin` and the Silero VAD model with
`npm run download-models`, then run `npm run example:whisper -- [audioPath] [modelPath] [vadModelPath]`.
[Examples](docs/examples.md) lists every example in [`examples/`](examples).

## Usage

1. **Create an instance.** Pass the model path in `files.model` and the
   engine in `config.engine`. The constructor validates the model files and
   the engine's configuration and throws on any problem; see
   [Engine selection](docs/api.md#engine-selection).
2. **Load the model.** `await model.load()` creates the native instance and
   activates the model.
3. **Run.** `run(audio)` transcribes the input and returns a response that you
   drain with `onUpdate()` (push, as in the Quickstart) or `iterate()` (pull).
   For live audio, `runStreaming(audio, opts)` opens a session instead:
   VAD-segmented on Whisper and duplex on Parakeet, while
   MOSS-Transcribe-Diarize transcribes whole recordings only. See
   [Streaming](docs/streaming.md).

   ```javascript
   const response = await model.run(audioStream)
   for await (const out of response.iterate()) {
     for (const segment of Array.isArray(out) ? out : [out]) {
       console.log(segment.text)
     }
   }
   ```

4. **Cancel, unload, destroy.** `cancel()` cancels the active job and fails
   it, `unload()` releases the model, and `destroy()` retires the instance.

See the [API reference](docs/api.md) for every method and output payload, and
[Configuration](docs/configuration.md) for each engine's options.

## Documentation

- **Guides:** [Whisper](docs/whisper.md), [Parakeet](docs/parakeet.md),
  [MOSS-Transcribe-Diarize](docs/moss-transcribe.md),
  [choosing and staging models](docs/models.md), [streaming](docs/streaming.md),
  [GPU and backends](docs/gpu-and-backends.md),
  [installation and platform packages](docs/installation.md),
  [examples](docs/examples.md)
- **Reference:** [API](docs/api.md), [configuration](docs/configuration.md),
  [assessing fit](docs/assessing-fit.md), [error codes](docs/error-codes.md),
  [whisper.cpp parameter reference](docs/whisper-addon-help.md),
  [glossary](docs/glossary.md), [changelog](CHANGELOG.md) (the merged
  package's history)
- **Development:** [building, testing and benchmarking](docs/development.md)
- **Internals:** [engines](docs/engines.md) (orchestrator + driver layout,
  native verb table, engine resolution, adding an engine). Historical, from the
  pre-merge packages: [architecture](docs/architecture.md) and
  [data flows](docs/data-flows-detailed.md) (whisper engine, pre-merge naming),
  the [Parakeet README](docs/PARAKEET-README.md) (still the deepest reference
  for Sortformer/AOSC behaviour and the `.nemo` → `.gguf` pipeline), and the
  [Whisper](docs/WHISPER-CHANGELOG.md) and
  [Parakeet](docs/PARAKEET-CHANGELOG.md) changelogs

## Development

From the repository root, run `pnpm install --ignore-scripts` to install
workspace dependencies. The decoding examples use
[`decoder-audio` from the same checkout](../decoder-audio). Run
`pnpm --filter @qvac/decoder-audio build` to compile it before running them.
The workspace Nx unit target also runs `npm run test:decoder-examples`.
Build and stage the host `@qvac/fabric` platform package before building ASR
in the workspace.

For a standalone ASR build using published npm dependencies, run the following
from `packages/asr-ggml`.

```bash
git submodule update --init --recursive
npm install
npm run build
npm test
```

Building from source needs CMake, a C++20 compiler and vcpkg; see
[Development](docs/development.md) for the prerequisites, tests and benchmarks.

### Experimental speech conversation build

Builds for every platform include Fabric's speech-to-speech engine by default.
Pass `-D ASR_BUILD_CONVERSATION=OFF` to `bare-make generate` to leave it out.
See [Conversation on Android and iOS](#conversation-on-android-and-ios) for what
a mobile app has to provide. Build `@qvac/fabric` from the revision in
[`speech-source.json`](../../cmake/qvac-addon/speech-source.json), the source
every ASR build uses, so its headers and host prebuild provide the matching
chat ABI. The `run-cpp-addon-tests` stage builds
the matching Fabric runtime and runs the model-free conversation suite on ARM64 macOS.

Run `npm run test:integration:conversation` from this package with
`QVAC_ASR_CONVERSATION_ADDON` set to the absolute path of the resulting
`.bare` file. On Windows, set `QVAC_FABRIC_BACKENDS_DIR` to a directory
containing only the Fabric CPU backend DLLs before starting Bare. The
prototype rejects a loaded Vulkan device in CPU mode because the LLM can
schedule Vulkan work even with zero GPU layers. For a CPU round trip, set the
following variables to local files.

| Variable | Input |
| --- | --- |
| `QVAC_ASR_CONVERSATION_ASR` | TranscribePsy EU GGUF |
| `QVAC_ASR_CONVERSATION_LLM` | BotPsy 0.8B GGUF |
| `QVAC_ASR_CONVERSATION_TTS` | Supertonic 3 GGUF |
| `QVAC_ASR_CONVERSATION_PCM` | Raw mono 16 kHz float32 little-endian speech, up to 30 seconds |

The experimental native verb `runConversationTurn()` accepts a recorded turn
and returns its transcript, reply, and synthesized PCM. Recorded requests accept an ordinary `Float32Array` and
reject additional requests while one recorded turn is pending. Both recorded and
live requests accept `useGpu: true` for GPU inference across the three models.
The optional `llmGpuLayers` controls layer offload and must be positive in GPU
mode. The default is zero for CPU mode and 999 for GPU mode.
Both modes accept the optional `ttsPace` values `slow`, `moderate`, and `fast`.

Build with `-D ASR_CONVERSATION_TEST_HOOKS=ON` to run the simulated interruption
and delayed-startup lifecycle tests. On Windows, set
`QVAC_ASR_CONVERSATION_VULKAN_DLL` to the path of the Fabric Vulkan backend DLL
to also verify that the CPU override wins when Vulkan is visible in the
working directory. Set `QVAC_ASR_CONVERSATION_GPU_BACKENDS_DIR` to a directory
with the Fabric CPU and GPU backends to also test inference with the models above.

#### Talk through the JavaScript binding

With the addon, model and backend variables from the setup above, run
`bare examples/conversation-mic.js`. Wait for **Ready. Listening now.**, then
speak and pause. In a terminal, `You:` updates while you speak and `Bot:` grows
as the reply is generated. Redirected output contains the finished lines.
The addon detects the end of your turn and plays the reply as it is synthesized.
Start speaking during a reply to interrupt it.
The models and conversation history stay loaded until you press Ctrl+C.

Set `QVAC_ASR_CONVERSATION_TTS_PACE=fast` for quicker Supertonic speech. Use
`slow` or `moderate` to change the cadence, or leave it unset for the model's
default pace. The setting also applies to recorded audio.

To use the GPU for speech recognition, language generation, and speech synthesis,
set `QVAC_ASR_CONVERSATION_GPU=1` and point `QVAC_FABRIC_BACKENDS_DIR` to a directory
with the Fabric CPU and GPU backends. Audio capture, playback, and voice activity
detection run on the CPU. The model backends may also schedule unsupported
operations on the CPU. For LLM-only offload, set
`QVAC_ASR_CONVERSATION_LLM_GPU_LAYERS=99` with `QVAC_ASR_CONVERSATION_GPU` unset.

The live session uses the default microphone and speakers. Set
`QVAC_ASR_CONVERSATION_CAPTURE_DEVICE` and `QVAC_ASR_CONVERSATION_PLAYBACK_DEVICE`
to select by numeric index. Set `QVAC_ASR_CONVERSATION_VAD` to a local Silero
GGML model to improve speech detection in noisy environments.

For a separate recorded-audio smoke test, run
`bare examples/conversation-mic.js --file speech.wav` with `ffmpeg` and
`ffplay` on PATH. The input must be a local file.

Desktop hosts can run `examples/conversation-events.js` under Bare for the live
JSON event stream and device listing. `openLiveConversation()` accepts
`emitInputLevel` and optional `captureOutputPath` and `replyOutputPath` WAV paths.
Use distinct files when setting both recording paths. The capture file contains
accepted user turns. The reply file contains audio submitted for playback. Stop
the session to finalize both files.

#### Conversation on Android and iOS

The native verbs are the same as on desktop. `runConversationTurn()` takes PCM
from the app and returns PCM, so it opens no audio device and needs no
permission. `openLiveConversation()` uses the phone's microphone and speaker,
and the app must prepare for it:

- **Android.** Declare `android.permission.RECORD_AUDIO` in the manifest and
  have the user grant it before opening the session.
- **iOS.** Set `NSMicrophoneUsageDescription` in `Info.plist` and request
  microphone access before opening the session. iOS terminates an app that opens
  the microphone without that key. The session sets the app's `AVAudioSession`
  to play and record through the speaker, so an app that manages its own audio
  session has to restore it afterwards.

Mobile sessions do not use the system's echo cancellation. Fabric subtracts the
reply from the microphone signal in software, so without headphones a loud reply
can still interrupt itself. A positive `playbackBargeInMs` makes that less
likely.

Inference runs on the CPU unless the request sets `useGpu` or `llmGpuLayers`. On
Android, CPU mode keeps the language model off the Vulkan device.

The Device Farm shard `conversation` checks the verbs and runs one recorded turn
on the CPU. It does not open the microphone, because the shared test app
declares no microphone permission. Test live sessions on a phone in an app that
does.

#### Conversation settings, tools and AmphionLive

Both `runConversationTurn()` and `openLiveConversation()` accept these optional
settings:

| Option | Default | Effect |
| --- | --- | --- |
| `systemPrompt` | Fabric's voice-assistant prompt | Replaces the system prompt |
| `asrLanguage` | `auto` | Recognition language |
| `ttsLanguage`, `ttsVoice` | `en`, model default | Synthesis language and voice |
| `llmTemperature`, `llmTopP`, `llmTopK`, `llmRepeatPenalty`, `llmSeed` | Fabric defaults | Sampling |
| `llmMaxTokens`, `llmContextTokens` | 768, 4096 | Spoken-reply and context limits |
| `llmReasoning` | `false` | Bounded private reasoning on templates that support it |

The binding applies Fabric's limits before any model loads:

- `llmTopP` must be above 0 and at most 1.
- `llmTopK` must be an integer from 1 to 1000.
- `llmRepeatPenalty` must be from 1 to 2.
- `llmContextTokens` must be at least 128.
- `llmMaxTokens` must be less than `llmContextTokens`, defaults included. With
  `llmReasoning`, it must be less by more than the 80-token reasoning reserve.

A live session also accepts:

- `tools`: up to 16 `{ name, description, parameters, readOnly }` entries, where
  `parameters` is a JSON object schema as a string.
  - Names are unique and use at most 64 letters, digits, `_` or `-`.
  - The names, descriptions and `parameters` of all tools are limited to 32 KiB
    together.
  - Fabric validates the schema and the model's arguments.

  When the model calls a tool, the session emits
  `{"type":"tool_call","id","name","arguments"}` with the arguments as a JSON
  string. Answer it with `respondLiveConversationTool(session, id, result)`,
  where `result` is a string of at most 24 KiB. Generation waits for the
  answer. An interruption or `stopLiveConversation()` ends the wait without a
  result. After that, the call's `tool_call` event is dropped if it was not
  polled yet, and the verb returns `false` for its id, as for any id that is
  not waiting.
- `amphionLiveEncoderModelPath` and `amphionLiveYieldModelPath`: the
  Fabric-converted Nemotron streaming encoder and AmphionLive yield head. With
  both set, a learned barge-in model decides whether speech during a reply
  interrupts it, so coughs, humming and backchannels do not. See the Fabric
  conversation README for the conversion. `amphionLiveBackend` (default `cpu`)
  and `amphionLiveYieldThreshold` (default 0.005, above 0 and below 1) tune it.
- `playbackBargeInMs` (default 0, at most 5000), `interruptionSpeechMs`
  (default 200, at least 1) and `speechVadThreshold` (default 0.6, above 0 and
  below 1) tune the interruption gates.

Speech during a reply interrupts it through two gates:

- **Duration gate.** Speech interrupts once it lasts long enough.
  - The length is 200 ms. With `speechVadModelPath` set, it is
    `interruptionSpeechMs` instead, so without that model
    `interruptionSpeechMs` has no effect.
  - A positive `playbackBargeInMs` raises the length to at least that many
    milliseconds when the speech starts while the reply is audible.
- **Learned gate.** With AmphionLive, speech interrupts once the yield score
  reaches `amphionLiveYieldThreshold` after 60 ms of speech.
  - While the reply is audible, the learned gate alone decides, which ignores
    coughs, humming and backchannels.
  - The duration gate also applies if `playbackBargeInMs` is positive, or if
    AmphionLive falls behind the microphone. Speech can then interrupt even
    when its learned score stays below the threshold.

`speechVadThreshold` is the speech probability the `speechVadModelPath`
classifier needs before a frame counts as speech. It has no effect without
that model.

`examples/conversation-mic.js` registers a `get_current_time` tool when
`QVAC_ASR_CONVERSATION_TOOLS=1`, enables AmphionLive when
`QVAC_ASR_CONVERSATION_AMPHIONLIVE_ENCODER` and
`QVAC_ASR_CONVERSATION_AMPHIONLIVE_YIELD` are set, and takes a
`QVAC_ASR_CONVERSATION_SYSTEM_PROMPT`.

## License

Apache-2.0. See [LICENSE](LICENSE).
