# Assessing fit

This page covers `assessFit()`, the memory preflight that projects whether a
model load fits on the current host: how to call it, what it returns, its
options for ACE-Step and MiniMax-Music3, and how it fails.

`assessFit` projects a load against the memory free right now. It reads GGUF
metadata and never weight data, so the registry's weightless copy of each stage
answers the same as the file itself and the projection can run before anything
is downloaded. It is a module export, not an instance method — nothing is
loaded to call it.

`assessFit` returns a Promise. Fits run one at a time within the addon.

```js
const { assessFit } = require('@qvac/audiogen-ggml')

const fit = await assessFit({
  modelsDir: '/models/ace-step',
  durationSeconds: 30,
  textTokens: 256,
  lyricTokens: 256
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // [{ id, name, unified, usedBytes, freeBytes, totalBytes }]
fit.stats // {}
```

## Result

`devices` holds each device the pipeline uses, then the host CPU, which holds
the CPU-placed stages, the mapped weights and the host-side buffers. A load on
the CPU is one row. `usedBytes` is the load's peak on that device across the
pipeline phases, under the projected residency mode. `id` is the PCI bus ID when
the backend reports one, so the same GPU matches across addons built on
different backends, and the device name otherwise. `unified` is true for memory
the host owns: the CPU, an integrated GPU, a GPU that shares the host's memory,
Android's OpenCL GPU, and a device that reports no memory of its own, which
takes the host's figures.

On an iOS device every unified row shares the app's own memory limit,
`os_proc_available_memory()`. Each such row's free memory is capped at that
limit, and a load whose unified rows together take more than the limit less
the margin does not fit. A limit of 0 means the app has none left.

`status` is `unknown`, with no rows, for a load the fitter cannot size:
MiniMax-Music3 with Core ML stages, or ACE-Step with a prebuilt Core ML VAE
sidecar (the engine reports `coreml-memory-estimate-unavailable`), since those
have no memory estimate, or a load whose memory the engine fails to measure.

### ACE-Step Core ML

An ACE-Step request takes the load's `coreml*` keys, resolved as the load
resolves them, so the projection charges the VAE decoder route the load would
take; a request without them projects a load that generates nothing. The result
then carries `coreml`:

```js
const fit = await assessFit({
  modelsDir: '/models/ace-step',
  durationSeconds: 30,
  coreml: true,
  coremlCache: '/path/to/app/cache/coreml',
  coremlMemoryBudgetBytes: 6 * 1024 ** 3
})

fit.coreml // { route, fits, bytes, validated, disabledReason?, ggmlOnlyFits }
```

- `route` is `generate` when the load would build the decoder's sidecar, and
  `none` otherwise.
- `bytes` is the decoder's Core ML envelope (resident plus one transient, with
  its margin); `validated` says it was measured for the resolved compute units.
- `fits` is the Core ML-inclusive verdict and `ggmlOnlyFits` the ggml-only one.
- `disabledReason: 'memory'` means `coremlMemoryBudgetBytes` fits only the
  ggml projection, so the load runs without Core ML (memory-degrade). Pass
  `coremlMemoryDegrade: true` with the same budget to the load to apply this
  decision as is.

`status` and `devices` already follow the route the load takes: they include
the envelope for a generated decoder, and are the ggml projection under
memory-degrade. `coreml` is absent for MiniMax and when `status` is `unknown`.

## Options

`modelsDir` holds the four stage GGUFs; `textEncoderPath`, `lmPath`, `ditPath`
and `vaePath` name them individually and win over it.

| Option                        | Description                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `durationSeconds`             | Longest single generation the projection must accommodate.                                |
| `textTokens`, `lyricTokens`   | The prompt the projection is sized for.                                                   |
| `lmPromptTokens`              | 0 derives it from the text and lyric budgets.                                             |
| `lmMaxNewTokens`              | 0 derives it from the duration, as the pipeline does.                                     |
| `lmCfgScale`, `guidanceScale` | 0 picks CFG or no CFG from the checkpoint.                                                |
| `withSourceAudio`             | Projects the extra VAE-encoder phase a cover or reference request loads.                  |
| `keepStages`                  | `-1` mirrors the engine, `0` forces the staged projection, `1` all-resident.              |
| `gpuLayers`                   | Greater than 0 requests the GPU stack, with the fallbacks a real load applies.            |
| `backend`, `lmBackend`        | ACE-Step placement selectors, as the generation config takes them.                        |
| `coremlConditionerPath`       | MiniMax conditioner path; projects as `unknown` with no device rows.                      |
| `threads`                    | As the load takes them.                                                                   |
| `marginBytes`                 | Free memory that must remain for the projection to count as fitting. Defaults to 256 MiB. |

## MiniMax-Music3

`engine: 'minimax'` projects a MiniMax-Music3 pair on desktop builds, with the
same result shape. `modelsDir` holds the pair; `lmPath` and `synthPath` name the
two GGUFs and win over it. The weights and the synthesis graphs stay resident
between runs and the LM's cache is rebuilt by each run, so `usedBytes` is the
peak of repeated generations.

```js
const fit = await assessFit({
  engine: 'minimax',
  modelsDir: '/models/minimax-music3',
  device: 'gpu',
  durationSeconds: 120,
  promptTokens: 900
})
```

| Option                                  | Description                                                                                                                                                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device`                                | `'cpu'`, `'gpu'` or `'auto'`, as `config.device` takes it. Without it, `gpuLayers` greater than 0 projects `'auto'` and anything else `'cpu'`.                                                           |
| `durationSeconds`, `maxFrames`          | The generation length, as `run()` takes it (25 frames per second); one or the other. Defaults to 300 frames.                                                                                             |
| `promptTokens`                          | Tokenized prompt length: caption, lyrics and template. Defaults to 1024. A prompt above the checkpoint's limit, or one that leaves too little context for the frames, rejects with `workload-too-large`. |
| `threads`, `marginBytes`                | As for ACE-Step.                                                                                                                                                                                         |

On Android and iOS, where MiniMax-Music3 is unavailable, `engine: 'minimax'`
rejects.

The legacy `backendsDir` option is deprecated and ignored for every engine;
native backend discovery is automatic.

## Errors

A model the engine cannot read, an engine with no fitter, or a broken request
rejects with an `InvalidArgument` error, and a host with no native binding
rejects as well.
