# MiniMax-Music3

[MiniMax-Music3](https://huggingface.co/MiniMaxAI/MiniMax-Music3) runs on
desktop CPUs and GPUs and returns stereo 44.1 kHz audio. This page covers how
to load and run it, the options it accepts and rejects, and its Core ML routes
on Apple.

MiniMax-Music3 is available only in the Linux, macOS, and Windows prebuilds.
Model files are in [Models](models.md#minimax-music3), every option is in
[Configuration](configuration.md), and memory preflight is in
[Assessing fit](assessing-fit.md#minimax-music3).

## Generate music on desktop

MiniMax-Music3 needs an LM GGUF and a synthesis GGUF. Pass their directory or
both explicit paths:

```js
const { AudioGen, ENGINE_MINIMAX } = require('@qvac/audiogen-ggml')

const gen = new AudioGen({
  engine: ENGINE_MINIMAX,
  files: { modelDir: '/path/to/minimax-music3' },
  config: { threads: 8 }
})

await gen.load()
const response = await gen.run('warm cinematic piano with gentle strings', {
  lyrics: '[Instrumental]',
  duration: 12,
  seed: 7,
  inferenceSteps: 8,
  cfgScale: 1.7
})
```

`duration` is converted to the model's 25 semantic frames per second. Use
`maxFrames` instead for direct control. MiniMax-Music3 rejects ACE-Step-only
controls such as BPM, DiT shift, frozen semantic codes, cover audio, and
`nGpuLayers`. Set `config.useGPU: true` to run the whole model pair on a GPU
backend (CUDA, Vulkan, Metal — ~22 GB of device memory for the f16 pair); the
engine falls back to CPU when no usable GPU exists and `stats.backendDevice`
reports the backend actually used. Pass `config.device: 'gpu'` instead to make
`load()` fail when no GPU is usable rather than run on the CPU. The stats split
the engine time into `arMs`, `conditionMs`, `flowMs` and `vocoderMs`, and
`emittedFrames` counts the semantic frames generated: fewer than the cap when
the song ended on its own. See
[`examples/generate-music-minimax.js`](../examples/generate-music-minimax.js).

## Core ML conditioner sidecar

MiniMax can receive `config.coremlConditionerPath`, the absolute path
to a compiled conditioner `.mlmodelc` on the inference host. Only its
conditioner convolution uses Core ML with CPU and ANE allowed; the native
layer mix and resampling remain on CPU, while the other stages retain
`device`/`useGPU` placement. This option alone does not enable the full Core ML
profile. An explicit invalid or unsupported conditioner fails to load.
Forward the same `coremlConditionerPath` to `assessFit()`; it returns
`{ status: 'unknown', devices: [], stats: {} }` because Core ML resident
memory cannot be projected.

## Full Core ML on macOS

On macOS 15+, the addon-local audiogen engine includes the full Core ML runtime. Use
the original F16 GGUF pair and its matching compiled profile:

```js
const generator = new AudioGen({
  engine: ENGINE_MINIMAX,
  files: { lmModel: '/models/mm3-lm-f16.gguf', synthModel: '/models/mm3-synth-f16.gguf' },
  config: { coremlProfileDir: '/models/minimax-coreml', coremlComputeUnits: 'CPU_AND_NE' }
})
```

Set both options explicitly. `CPU_ONLY`, `CPU_AND_GPU`, `CPU_AND_NE`, and
`ALL` select Apple's allowed compute units; they do not guarantee that Apple
places every operation on a particular device. They take precedence over the
native `device`/`useGPU` selection for this route. Without the pair, MiniMax
uses its existing native backend. An explicit Core ML request fails if the
build, OS, or profile cannot support it; it does not silently switch backends.

The profile directory belongs to the inference host and contains `manifest.json`
and all compiled LM, depth, conditioner, DiT, and vocoder programs. Keep its
weights and dimensions matched to the GGUF pair. The compiled LM cache profile
must accommodate the prompt and generation; no request is truncated to fit it.
The programs stay resident between generations and are released on unload.
Core ML returns `backendId: 99` (`other`); native-only `backendDevice` and
`gpuFallbackReason` are omitted. Memory preflight returns
`{ status: 'unknown', devices: [], stats: {} }` for this route. The full
Core ML route remains experimental; exposing its controls does not establish
audio parity or a performance improvement for a profile.

CPU/ANE initial-logit parity against the native reference is still under
validation; the measured device policies are not a claim of identical sampled
music or faster generation. See the native engine's
[full Core ML validation guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/audiogen/docs/minimax-coreml-validation.md).

The MiniMax example accepts `AUDIOGEN_COREML_PROFILE_DIR` and
`AUDIOGEN_COREML_COMPUTE_UNITS` with the same explicit pair.
