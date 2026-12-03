# Assessing fit

This page covers `assessFit`, which projects whether a model load fits in the
memory free right now, and the options each engine's projection takes.

## How it works

`assessFit` projects a load against the memory free right now. It reads model metadata and never weight data. The registry publishes a weightless copy of each model, and passing it answers the same as passing the model itself, so the projection can run before the model is downloaded: for parakeet a GGUF without its data, for whisper and its Silero VAD model a GGUF description of the `.bin` (its settings, vocabulary sizes and tensor list, tens of KB). It is a module export, not an instance method — nothing is loaded to call it.

## Usage

`assessFit` returns a Promise. Concurrent calls run one at a time. A model the fitter cannot read, or an invalid request, rejects with the engine's reason as an `InvalidArgument` error. `status` is `unknown`, with no rows, for a load the fitter cannot measure, and `reason` carries the engine's reason: `coreml-memory-estimate-unavailable` for an active Core ML sidecar whose memory cannot be estimated, `measurement-failed`, or `memory-capacity-unavailable` and `backend-memory-unavailable` when a device's memory cannot be read.

```js
const ASRGgml = require('@qvac/asr-ggml')

const fit = await ASRGgml.assessFit({
  engine: 'whisper',
  modelPath: '/models/whisper.bin',
  vadModelPath: '/models/silero-vad.bin',
  audioSeconds: 300,
  decoders: 5
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // the device the load resolves to, then the host CPU
fit.devices[0] // { id, name, unified, usedBytes, freeBytes, totalBytes }
fit.stats // {}
fit.reason // set when `unknown`, e.g. 'measurement-failed'
```

## Device rows

Each device row gives the memory the load takes on that device, as `usedBytes`, and the device's free and total memory. `id` is the PCI bus ID when the backend reports one, and the device name otherwise. `unified` is true for memory the host owns: the CPU, an integrated GPU, a GPU that shares the host's memory, Android's OpenCL GPU, and a device that reports no memory of its own, which takes the host's figures. A load on the CPU is one row that holds both its device and host memory.

On an iOS device every unified row shares the app's own memory limit, `os_proc_available_memory()`. Each such row's free memory is capped at that limit, and a load whose unified rows together take more than the limit less the margin does not fit. A limit of 0 means the app has none left.

## Options

`engine` picks the fitter and defaults to parakeet.

| Option | Description |
| --- | --- |
| `modelPath` | **Required.** Absolute path to the model, or to the registry's weightless copy where one exists. |
| `audioSeconds` | Longest single transcribe the projection must cover. Required for MOSS; defaults to 300 for whisper and parakeet. |
| `gpuLayers` | Greater than 0 requests the GPU stack, with the fallbacks a real load applies. Omitted, parakeet and MOSS project on the CPU and whisper on the GPU, matching what each load does. |
| `backend` | Parakeet and MOSS: native backend selector, matching the load configuration. Explicit selection overrides `gpuLayers`. The projection covers one model; assess both models separately for speaker-attributed transcription. |
| `marginBytes` | Free memory that must remain for the projection to count as fitting. Defaults to the engine's own headroom, which is 256 MiB for parakeet and MOSS. |
| `backendsDir` | Directory scanned as given for the ggml backends, the same path a load reads. Unset uses the backends the `@qvac/fabric` runtime ships. |
| `vadModelPath` | Whisper: projected alongside the model; the VAD model or its weightless copy. Omitted means no VAD. |
| `decoders` | Whisper: worst-case resident decoders, the `best_of` or `beam_size` the run will use. The KV cache and decode graph grow with it. |
| `flashAttn`, `gpuDevice` | Whisper: as the load takes them. |
| `threads`, `longFormWindowFrames`, `longFormContextFrames` | Parakeet: as the load takes them. |
| `nemotronChunkMs` | Nemotron: the streaming operating point the projection must also cover. 0 projects the largest allowed one. |

## MOSS-Transcribe-Diarize

MOSS-Transcribe-Diarize uses an explicit duration and the same per-call options as `run`:

```js
const fit = await ASRGgml.assessFit({
  engine: 'moss-transcribe',
  modelPath: '/models/moss-transcribe-diarize-q8_0.gguf',
  audioSeconds: 90,
  hotwords: ['QVAC', 'Tether'],
  maxNewTokens: 1024,
  threads: 4,
  gpuLayers: 1
})
console.log(fit.devices)
```

`audioSeconds` is required and must be positive and finite. `threads` follows
`maxThreads` at load time (0 or omitted keeps the existing engine default).
`prompt`, `hotwords` and `maxNewTokens` follow the transcription rules, including
prompt/hotword exclusion and 0 or omitted token allowance selecting the GGUF default.
The projection reads GGUF metadata only and supports a metadata-only copy with the
same tensor table and tokenizer. It measures the runtime encoder and decoder graphs,
the aligned KV cache, and host buffers. A workload exceeding the model context rejects
with `workload-too-large`.

Encoder and decoder reuse one scheduler allocation, and the device usage counts its
peak. This projection covers one batch transcription, the one mode MOSS runs.

Run [`examples/moss-transcribe-fit.js`](../examples/moss-transcribe-fit.js) with:

```sh
bare examples/moss-transcribe-fit.js /models/moss-transcribe-diarize-q8_0.gguf 90
```
