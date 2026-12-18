# Browser (WebAssembly + WebGPU)

`@qvac/asr-ggml` ships a browser engine next to the native prebuilds for
Whisper transcription of whole recordings and VAD streaming; Parakeet
transcription, diarization and speaker-attributed transcription of whole
recordings, and live Parakeet streaming; and MOSS-Transcribe-Diarize
transcription of whole recordings. The Whisper, Parakeet and MOSS-Transcribe
engine sources the Bare addon uses are compiled with Emscripten, from the
same speech engine pin, and linked against Fabric's WebGPU backend. The
engines are exposed through the same `ASRGgml` class.

## How it is selected

The package's `browser` field swaps these modules when a bundler targets the
browser:

| Module                    | Browser replacement                                                |
| ------------------------- | ------------------------------------------------------------------ |
| `binding.js` (Bare addon) | `binding.browser.js` (WebAssembly build)                           |
| `@qvac/infer-base`        | `browser/infer-base.js` (browser-safe inference helpers)           |
| `bare-fs`                 | `browser/fs.js` (model paths are checked when the model is loaded) |

The engine is `prebuilds/web/asr-ggml.mjs` with `asr-ggml.wasm` next to it.
Vite keeps that layout automatically. Plain esbuild emits the loader chunk but
does not copy files referenced through `new URL()`, so after an esbuild bundle
copy the binary into the directory containing the emitted loader chunk:

```sh
cp node_modules/@qvac/asr-ggml/prebuilds/web/asr-ggml.wasm dist/
```

## Requirements

- Run it in a **Dedicated Worker**. Between GPU waits the engine runs on the
  calling thread.
- Set `contextParams.use_gpu: true` (Whisper), `parakeetConfig.useGPU: true`
  (Parakeet) or `mossTranscribeConfig.useGPU: true` (MOSS-Transcribe) for
  WebGPU. As on native, the engines run on the CPU unless the GPU is
  requested. WebGPU with `shader-f16` is required for the GPU path;
  without a compatible adapter the engine runs on the CPU. Check
  `getBackendInfo().backendId === 5` (WebGPU) after `load()` when GPU
  execution is required.
- The engine is single-threaded: Whisper's `n_threads` and the Parakeet and
  MOSS-Transcribe `maxThreads` run as 1. A negative or non-numeric Whisper
  `n_threads`, and a MOSS-Transcribe `maxThreads` outside 0 to 1024, are
  rejected at `load()` as natively. CPU transcription is
  therefore much slower than native (MOSS-Transcribe takes about 3 minutes for
  a 13 s clip on the CPU); use WebGPU.
- Models loaded in the same worker share one engine and run one call at a
  time; native instances run concurrently.
- No cross-origin isolation is needed. The build uses no threads or
  `SharedArrayBuffer`.
- The engine has a 4 GiB linear-memory ceiling. The model file is not copied
  whole into that memory.

## Model files

Pass `engine: 'whisper'` or `engine: 'parakeet'` explicitly: the browser build
cannot read the model's magic bytes before loading it.

The model path is an absolute path in the origin private file system (OPFS).
`/models/ggml-base.en.bin` refers to `models/ggml-base.en.bin` under
`navigator.storage.getDirectory()`. A `File` can also be handed over by path
through `globalThis[Symbol.for('qvac.browser.mountedFiles')]`, a `Map` from
path to `File`. The file is mounted read-only into the engine and read on
demand. Whether it exists is checked at `load()`, so a missing model fails
there with `FAILED_TO_ACTIVATE`, naming the file.

A VAD model (`files.vadModel`, `config.vadModelPath` or
`whisperConfig.vad_model_path`, for example `ggml-silero-v5.1.2.bin`) follows
the same path rules and is mounted read-only the same way. A missing VAD model
also fails `load()` with `FAILED_TO_ACTIVATE` and a message naming the VAD file;
natively the constructor rejects it with `VAD_MODEL_NOT_FOUND`.

Parakeet GGUFs, and the diarization model in
`parakeetConfig.speakerAttribution.modelPath`, follow the same rules. Both
files of a speaker-attributed model are mounted together: if either fails to
mount or the engine rejects them, neither stays mounted.

## Audio input

Pass 16 kHz mono PCM, as on native: a `Float32Array`, an `Int16Array`, or
`Uint8Array` bytes in the configured `audio_format` (`s16le` or `f32le`;
Whisper only). The addon does not decode or resample. The audio is read when
the engine starts the job, which can be after another model's call in the same
worker, where native copies it at once: do not change or transfer the buffer
until the run ends. In a page, decode a file with Web Audio and resample it to
16 kHz mono before sending it to the worker:

```js
const encoded = await file.arrayBuffer()
const decoded = await new AudioContext().decodeAudioData(encoded)
const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000)
const source = offline.createBufferSource()
source.buffer = decoded
source.connect(offline.destination)
source.start()
const pcm = (await offline.startRendering()).getChannelData(0) // Float32Array
```

```js
import ASRGgml from '@qvac/asr-ggml'

const model = new ASRGgml({
  files: { model: '/models/ggml-base.en.bin' },
  config: {
    engine: 'whisper',
    contextParams: { use_gpu: true },
    whisperConfig: { language: 'en' }
  }
})
await model.load()
const response = await model.run(pcm)
for await (const segments of response.iterate()) console.log(segments)
console.log(response.stats)
await model.unload()
```

## Current browser binding scope

Supported, with the same behaviour as native:

- The Whisper engine with GGML `.bin` models
- `run()` on whole recordings, with per-segment output and runtime stats
- Voice activity detection (VAD) on whole recordings, with `vad_params`. The
  VAD model runs on the CPU in the engine, as it does natively. Its arithmetic
  differs slightly from native CPUs, so segment boundaries can move by a few
  tens of milliseconds and punctuation can differ. A `reload()` that
  changes `whisperConfig.vad_model_path` reloads the Whisper model, so the next
  run uses the new VAD model; native does the same. A VAD model set through
  `files.vadModel` or `config.vadModelPath` takes precedence over it.
- `runStreaming()` with VAD, including `emitVadEvents`, `endOfTurnSilenceMs`
  and `vad_params`. Each utterance is transcribed as it completes, timestamps
  are on the session clock, and the session ends with its runtime stats. The
  browser build has no worker thread, so the engine transcribes between
  appends. Audio appended meanwhile waits in JavaScript, capped at
  `max_speech_duration_s` like the native backlog: the oldest audio is dropped
  first and keeps its place on the session clock. Appends that arrive close
  together are segmented together, so `vad` and `endOfTurn` events can come at
  different moments than natively, with different `silenceDurationMs`. The
  engine opens the session after `runStreaming()` returns, so a streaming VAD
  model that fails to load, or a streaming option the engine rejects, ends the
  session with an error, where natively `runStreaming()` rejects at start.
- `cancel()` and the model-wide `addon.cancel()`. A job or streaming session
  cancelled while it runs fails with `Job cancelled` before `cancel()`
  resolves, as natively. A job or session still waiting for another model's
  call in the same worker ends at once. With `cancel()`, a stream whose source
  keeps sending audio during the cancel still fails with `Job cancelled`; with
  `addon.cancel()` it can instead fail with the append error, as natively.
- Config types and audio are checked where the Bare binding checks them: an
  invalid config value rejects `load()` with the native error, and audio that
  is misaligned, non-finite or in an unknown `audio_format` fails the run with
  `FAILED_TO_APPEND`.
- `reload()`, including `initial_prompt`. Only a change to a context key
  (model, GPU or flash attention) or to the VAD model reloads the weights.
- `getBackendInfo()`, `load()`, `unload()` and `destroy()`
- The Parakeet engine with Parakeet GGUFs: TDT (including 1.1B F16), CTC,
  Unified RNN-T, EOU, Nemotron ASR, Indic Conformer with `language`, and
  TranscribePsy EU (`en`, `other` and `auto` routing) and EU-sub, and
  TranscribePsy 2 with `parakeetConfig.cleanMode`, which loads the GGUF's Clean
  Mode adapter and fails the load on a GGUF without one, as natively.
  Transcripts, token ids and segment fields match native.
- Parakeet `run()` on whole recordings, including `streaming: true` (the
  engine decodes the recording in chunks, with `streamingEnergyVad` and
  `streamingSpeakerVad` events and end-of-turn segments).
- Sortformer and Nemotron 3 Diarization on whole recordings, with
  `includeSpeakerProbabilities` returning `speakerProbabilities.values` as a
  `Float32Array`, and speaker-attributed transcription with
  `parakeetConfig.speakerAttribution`. Speaker segments match native; the
  probabilities differ from native in the fourth decimal place, as native CPU
  and GPU backends differ from each other.
- `assessFit()` for `engine: 'whisper'` and `engine: 'parakeet'` (the
  default). The request is validated as natively, and the engine's own fitter
  reads the model's metadata, so an invalid request or a model it cannot read
  rejects as natively. WebGPU does not expose current device memory, so a
  projection the fitter sizes resolves to `unknown` with reason
  `backend-memory-unavailable` instead of a native-style verdict. A model path
  that is not an absolute OPFS path is rejected before the fitter runs, with a
  `TypeError`, as at load. Like every engine call in the worker, a fit waits
  for a running job to return first; natively it runs alongside inference.

- Parakeet `runStreaming()`: EOU (with end-of-turn events), Nemotron ASR at
  its trained cadences, Unified RNN-T, TDT, CTC, TranscribePsy, the energy VAD
  (`emitEnergyVad`), and Sortformer streaming diarization with speaker VAD
  (`emitSpeakerVad`). Segments and events match native, apart from the GPU
  arithmetic differences described below.
  The browser build has no worker thread, so the engine decodes between
  appends, one batch of appended audio per step and one decode window at a
  time. Natively the session queues appended audio without a bound; in the
  browser the session copies at most 30 s of appended audio ahead of the
  engine. An append whose audio does not fit (a long chunk included) waits
  until the engine has taken enough of it, and keeps the caller's buffer
  until then; `runStreaming()` reads the next chunk only once the append is
  done, so a source cannot run further ahead and nothing is dropped. A
  session the engine refuses rejects `runStreaming()`, as natively.
  - Stopping a live session: `cancel()` ends it, and the stream's response
    fails with `Job cancelled`, also when the source keeps sending audio
    while the cancel is in flight, as natively.
  - A stop that arrives while the engine flushes the end of the session lands
    once the flush returns, and the session then ends with `Job cancelled`
    rather than its flushed output, in the browser.
  - A stop lands once the decode window in progress is done. Measured on
    WebGPU: within about 0.2 s during a session, up to 1.6 s when it lands in
    a 30 s TDT window, and 0.1 s (EOU) to 0.5 s (TDT) during the final flush.
    On the CPU, where one window takes seconds on a single thread, typically
    within 0.25 s and about 3 s in a session's first window; one stop in 17
    CPU trials took 27 s.
  - Session options are sent to the engine as JSON: only the options object's
    own properties are read, and a value JSON cannot encode fails the start.

- MOSS-Transcribe-Diarize (`engine: 'moss-transcribe'`) with its q8_0 and F16
  GGUFs: `run()` on whole recordings, with `hotwords`, `prompt`,
  `maxNewTokens` and `onProgress`. Segments, speaker labels and timestamps,
  progress events and runtime stats match native. A long recording takes
  about 2.3 times as long as native Vulkan: 91 s for a 6-minute clip on an
  NVIDIA GPU (native 40 s). The F16 checkpoint loads and transcribes the 6-minute
  clip within the engine's memory.
  - `cancel()` stops the decode at the next generated token (within 40 ms on
    WebGPU) and fails the run with `Job cancelled`, as natively. A stop during
    the audio encoder or the prompt prefill, which run before decoding starts,
    waits until they finish in the browser: about 12 s on a 6-minute clip.
    Natively the encoder also stops between its audio chunks.
  - Overlapping cancels, including one made from inside `onProgress`, settle
    together; a run whose `onProgress` threw fails with that error.
  - `assessFit()` with `engine: 'moss-transcribe'` validates the request as
    natively and reads the model's metadata on the CPU, whatever `backend` or
    `gpuLayers` asks for; a valid request resolves to `unknown` with reason
    `backend-memory-unavailable`.
  - `reload()` and `runStreaming()` are rejected as natively: the engine
    transcribes whole recordings only.

Chunked runs (`streaming: true`), live sessions and diarization probabilities
depend on GPU arithmetic, so they can differ from native by a word, a token or
a punctuation mark, as native CPU and Vulkan runs differ from each other. The
same holds for long MOSS-Transcribe recordings with the q8_0 GGUF: on a
6-minute clip, all 113 segments keep native's speakers and 96 keep its exact
text; with the F16 GGUF all 113 texts match.

Cancelling a Parakeet job: the engine cannot be stopped from JavaScript while
a decode runs, because the browser build cannot call into the engine while it
is suspended on the GPU. A cancelled job fails with `Job cancelled` once the
current engine call returns (a whole-recording decode, a whole chunked run
with `streaming: true`, or one slice of a speaker-attributed run), so
`cancel()` can take as long as the decode itself; natively the engine stops
between the windows or chunks of a long recording. On the
CPU the worker does not handle messages until the decode returns.

A Parakeet or MOSS-Transcribe configuration the engine rejects fails
`load()` with `FAILED_TO_ACTIVATE`; natively the same configuration fails
creating the instance, also inside `load()`.

| Outside the current binding scope         | Behaviour                                   |
| ----------------------------------------- | ------------------------------------------- |
| `n_threads` or `maxThreads` above 1       | Runs with 1 thread                          |
| Whisper `NaN` or `Infinity` config values | Rejected at load (JSON cannot carry them)   |
| An empty `whisperConfig.vad_model_path`   | Rejected at load (natively every run fails) |
| `reload()` to a VAD model that is missing | Rejected, keeping the loaded files (natively later runs fail) |
| Core ML encoder sidecars                  | Not available (no Core ML in the browser)   |
