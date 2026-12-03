# Assessing fit

This page covers `assessFit`, which checks whether a BCI model and its embedder fit in the memory free right now, before you load or even download them.

## Usage

`assessFit` projects a load against the memory free right now. It reads model metadata and never weight data. The model and the embedder ship as `.bin`; for each, the QVAC registry also publishes a weightless description (a GGUF holding the file's settings and array sizes, tens of KB), and passing it projects exactly as passing the file does, so a load can be assessed before it is downloaded. It is a module export, not an instance method — nothing is loaded to call it.

```js
const { assessFit } = require('@qvac/bci-whispercpp')

const fit = await assessFit({
  modelPath: '/models/bci-whisper.bin',
  embedderPath: '/models/bci-embedder.bin',
  audioSeconds: 300,
  decoders: 5
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // [{ id, name, unified, usedBytes, freeBytes, totalBytes }]
fit.stats // {}
fit.reason // set when `unknown`, e.g. 'measurement-failed'
```

## Result

`devices` holds the device the load resolves to, then the host CPU, which holds the host-side buffers and the embedder. A load on the CPU is one row. `id` is the PCI bus ID when the backend reports one, so the same GPU matches across addons built on different backends, and the device name otherwise. `unified` is true for memory the host owns: the CPU, an integrated GPU, a GPU that shares the host's memory, Android's OpenCL GPU, and a device that reports no memory of its own, which takes the host's figures. `usedBytes` is what the load takes on that device.

On an iOS device every unified row shares the app's own memory limit, `os_proc_available_memory()`. Each such row's free memory is capped at that limit, and a load whose unified rows together take more than the limit less the margin does not fit. A limit of 0 means the app has none left.

The projection covers the whisper model and the embedder. The embedder's share of the host row is the RAM it keeps: its day and month projections, its session map and the dense projection it caches per day. On a device that shares system RAM it is part of the verdict.

## Options

| Option | Description |
| --- | --- |
| `modelPath` | **Required.** Absolute path to the BCI model, or to its weightless description. |
| `embedderPath` | The embedder, or its weightless description. Its host RAM is counted in the host row. Omitted, `bci-embedder.bin` next to `modelPath` is read, as a load reads it. |
| `audioSeconds` | Longest single transcribe the projection must cover. |
| `gpuLayers` | Greater than 0 requests the GPU stack, with the fallbacks a real load applies. Omitted, the projection runs on the GPU, matching what the load does. |
| `gpuDevice` | As the load takes it. |
| `decoders` | Worst-case resident decoders, the `best_of` or `beam_size` the run will use. The KV cache and decode graph grow with it. |
| `marginBytes` | Free memory that must remain for the projection to count as fitting. Defaults to whisper's own headroom. |
| `backendsDir` | Directory scanned as given for the dynamically-loaded ggml backends. Unset uses the backends the `@qvac/fabric` runtime ships, as a real load does, since the native side registers backends once per process. |

## Behavior and errors

`assessFit` returns a Promise. Concurrent calls run one at a time.

`status` is `unknown`, with no rows, for a load the fitter cannot measure, and `reason` carries the engine's reason: `coreml-memory-estimate-unavailable` for an active Core ML encoder whose memory cannot be estimated, `measurement-failed`, or `memory-capacity-unavailable` and `backend-memory-unavailable` when a device's memory cannot be read. A model or embedder the fitter cannot read, or a broken request, rejects with an `InvalidArgument` error, and a host with no native binding rejects as well.
