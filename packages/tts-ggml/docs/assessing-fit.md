# Assessing fit

`assessFit` projects whether a load fits in the memory free right now, from
GGUF metadata alone. This page covers the request, the result and the inputs
each engine takes.

## Request and result

`assessFit` projects a load against the memory free right now. It reads GGUF metadata and never weight data, so the registry's weightless copy of each file answers the same as the file itself and the projection can run before anything is downloaded. It is a module export, not an instance method: nothing is loaded to call it.

`assessFit` returns a Promise. Fits run one at a time within this addon.

A request is a `createInstance` config plus the workload, so it carries the same keys the load takes and the engine's own config builder reads it.

```js
const TTSGgml = require('@qvac/tts-ggml')

const fit = await TTSGgml.assessFit({
  engineType: 'supertonic',
  supertonicModelPath: '/models/supertonic.gguf',
  useGPU: true,
  textTokens: 256,
  audioSeconds: 30
})

fit.status // 'fits' | 'does-not-fit' | 'unknown'
fit.devices // [{ id, name, unified, usedBytes, freeBytes, totalBytes }]
fit.stats // {}
fit.reason // set when `unknown`, e.g. 'compute-path-not-supported'
fit.coreml // set when a stage would run on the shared Core ML runtime
```

`devices` holds the device the load resolves to, then the host CPU, which holds the host-side buffers. A load on the CPU is one row. `id` is the PCI bus ID when the backend reports one, so the same GPU matches across addons built on different backends, and the device name otherwise. `unified` is true for memory the host owns: the CPU, an integrated GPU, a GPU that shares the host's memory, Android's OpenCL GPU, and a device that reports no memory of its own, which takes the host's figures. `usedBytes` is what the load takes on that device.

On an iOS device every unified row shares the app's own memory limit, `os_proc_available_memory()`. Each such row's free memory is capped at that limit, and a load whose unified rows together take more than the limit less the margin does not fit. A limit of 0 means the app has none left.

`unknown` is a load the fitter cannot size, and it carries no rows. `reason` names why: `compute-path-not-supported` for a supertonic load on a GPU that cannot run every operation the model uses; `coreml-memory-estimate-unavailable` for a load that would use a prebuilt Core ML sidecar, whose memory the fitter does not project; or `measurement-failed` for a load whose memory the engine fails to measure.

A request takes the load's Core ML options too: `coreml`, `coremlCache` and the `coreml*` keys (Pocket and MOSS take none, and the MOSS-SoundEffect fitter reads none), resolved as a load resolves them; a misspelled `coreml*` key rejects for every engine. `fit.coreml` is set when a Supertonic, Parler, Chatterbox, Audio8 or CosyVoice3 stage would run on the shared Core ML runtime: `route` is `generate` for a sidecar built on the device, or `prebuilt` for one next to the GGUF, which leaves the fit `unknown` as above. An `unknown` fit carries the `route` alone; the other fields are set when the fitter sized the load: `fits` is the verdict with the stage's Core ML envelope of `bytes` added to the ggml projection; `validated` says whether that envelope was measured for the resolved compute units; and `ggmlOnlyFits` is the verdict without Core ML. With `coremlMemoryBudgetBytes` set and only the ggml projection fitting it, `disabledReason` is `memory` and a load with the same options turns Core ML off. The route depends on the options, OS, build and prebuilt sidecars, never the cache, so the answer is the same before and after the first generation.

## Engine inputs

`engineType` picks the fitter, the same key a load uses, and is required: a fit request carries none of the file keys a load is inferred from. Each engine takes the load's own file keys, plus a workload the fit adds:

| `engineType` | Files | Workload |
| --- | --- | --- |
| `supertonic` | `supertonicModelPath` | `textTokens`, `audioSeconds`, `precision`, `f16Weights` |
| `parler` | `parlerModelPath` | `descriptionTokens`, `promptTokens`, `maxFrames` |
| `chatterbox` | `t3ModelPath`, `s3genModelPath` | `textTokens`, `predictTokens` |
| `audio8` | `audio8LmPath`, `audio8CodecDecoderPath`, `audio8CodecEncoderPath` | `promptTokens`, `maxFrames`, `referenceSeconds` |
| `cosyvoice3` | `cosyvoiceLlmModelPath`, `cosyvoiceFlowModelPath`, `cosyvoiceHiftModelPath`, `cosyvoiceVoiceModelPath` | `textTokens`, `speechTokens` |
| `pocket` | `pocketFlowModelPath`, `pocketMimiModelPath`, `pocketFrontendPath`, optional `pocketVoicePath` / `referenceAudio` | Required `text`; optional `memoryBudgetBytes`, `marginBytes`, and native load controls |
| `moss` | `mossBackbonePath`, `mossCodecDecoderPath`, optional `mossCodecEncoderPath` | Required `promptRows`, `referenceSamples`, `streaming`; load controls `durationTokens`, `streamChunkTokens`, `threads` |
| `moss-sfx` | Required `mossSoundEffectPath` | Required `prompt`, `seconds`; optional `negativePrompt`, `steps`, `guidance`, `shift`, `threads` |

Everything else comes from the load config: `nGpuLayers` and `useGPU` carry the offload intent, `nCtx` and `kvCacheType` size the chatterbox cache, `steps` takes the GGUF's own default at 0, and `vulkanDevice` selects the backend device. `backendsDir` is ignored. Supplying `audio8CodecEncoderPath` projects voice cloning, which the decoder alone cannot do. `marginBytes` sets the free memory that must remain for the projection to count as fitting.

The LavaSR enhancer and denoiser have no fitter, and the request takes no LavaSR paths. The estimate for a load with LavaSR stages leaves those stages out.

A model the engine cannot read, a workload it cannot project, a voice with no fitter, or a broken request rejects with an `InvalidArgument` error, and a host with no native binding rejects as well. MOSS-TTS, MOSS-TTSD and MOSS-SoundEffect are supported. MOSS-Speech and Qwen3-TTS have no fitter.

Engine-specific requests are covered in [MOSS](moss.md#assessing-fit),
[MOSS-SoundEffect](moss-soundeffect.md#assessing-fit) and
[Pocket TTS](pocket-tts.md#memory-preflight).
