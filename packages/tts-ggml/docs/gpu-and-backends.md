# GPU and backends

This page covers running on the CPU or a GPU, how the addon picks a backend,
GPU support per engine, Core ML sidecars on Apple, and how the native
prebuilds load the shared `@qvac/fabric` runtime. Installing the platform
packages is covered in [Installation](installation.md).

## Contents

- [GPU acceleration](#gpu-acceleration)
- [Backend selection](#backend-selection)
- [GPU support by engine](#gpu-support-by-engine)
- [CUDA](#cuda)
- [WebGPU](#webgpu)
- [Android: dynamic backend loading](#android-dynamic-backend-loading)
- [Core ML sidecars on Apple](#core-ml-sidecars-on-apple)
- [Core ML options, status and labels](#core-ml-options-status-and-labels)
- [The shared `@qvac/fabric` runtime](#the-shared-qvacfabric-runtime)

## GPU acceleration

GPU acceleration
(Metal on macOS/iOS, CUDA or Vulkan on Linux, Vulkan on Windows,
Vulkan / OpenCL on Android) is **opt-in** via `config: { useGPU: true }`;
the default is CPU.  On
Android `useGPU` flows through to `tts-cpp`, which picks the GPU
backend per its own per-vendor allowlist (Adreno → OpenCL,
Xclipse/Mali → Vulkan). Parler supports Apple/Metal, linux CUDA, and the
validated Android paths, including Vulkan on ARM Mali (see
[GPU support by engine](#gpu-support-by-engine)). Audio8 supports
CUDA/Vulkan offload on Linux and Vulkan on Windows. MOSS GPU offload is
validated on Apple/Metal; desktop CUDA/Vulkan validation requires the native
and registry prerequisites described under
[MOSS GPU validation](development.md#moss-gpu-validation).

## Backend selection

`config.backend` selects the native backend explicitly. Accepted selectors
include `auto`, `cpu`, `opencl`, `webgpu`, and exact registered
device names such as `MTL0`, `CUDA0`, `Vulkan0`. Exact device names
depend on the host. Native selection reports an unavailable explicit backend
as an error; omitting this option preserves the existing `useGPU` policy.
The same selector is accepted as top-level `backend` by `assessFit()`.

The addon delegates backend selection to `tts-cpp`'s registry-only
init path.  At `load()` time the engine walks the ggml-backend registry
once and picks the first available accelerator that matches the
host's policy:

| Platform                | Default backend when `useGPU: true`          |
|-------------------------|----------------------------------------------|
| macOS / iOS             | Metal                                        |
| Linux x64 — NVIDIA      | CUDA (the `@qvac/fabric` runtime ships CUDA next to Vulkan on linux-x64, linux-arm64 and win32-x64; CUDA wins the cascade) |
| Linux — other / Windows | Vulkan                                       |
| Android — Adreno 700+   | OpenCL                                       |
| Android — Mali / others | Vulkan                                       |
| Everything else / CPU-only build | CPU                                 |

On hosts where more than one backend is usable, `TTS_CPP_GPU_BACKEND`
(`cuda` | `vulkan` | `metal` | `opencl`) pins the cascade to one backend
and fails loudly when that backend cannot be resolved; unset (or empty)
keeps the automatic preference above.

## GPU support by engine

Both Chatterbox and Supertonic run on ARM Mali via Vulkan: `tts-cpp` sets
`allow_arm_mali=true` for both graphs.

Parler also opts into ARM Mali Vulkan on Android. Its GPU smoke test is
strict on Apple, Android, and the linux CUDA lane; desktop Vulkan remains
outside that test until dedicated Linux and Windows validation is available.

CosyVoice3's GPU path covers Metal (macOS / iOS), CUDA and Vulkan on desktop
Linux, Vulkan on Windows, and OpenCL/Adreno (Android). `useGPU: true` /
`nGpuLayers > 0` offloads there — on Android, pair it with
`openclCacheDir` to persist the compiled kernels. On Android the engine
keeps its Metal-or-OpenCL requirement, so Vulkan-only mobile GPUs
(Mali, Xclipse) fall back to CPU rather than running a backend its
per-stage parity gates have not covered.

Audio8's GPU path covers Metal (macOS / iOS), CUDA and Vulkan on desktop
Linux, Vulkan on Windows, and OpenCL/Adreno (Android). `useGPU: true` /
`nGpuLayers > 0` offloads there — on Android, pair it with
`openclCacheDir` to persist the compiled kernels. A GPU request on a
platform or in a build without one of those backends falls back to CPU
and sets `response.stats.gpuUnsupported`.

Pocket supports CPU, Metal, CUDA, Vulkan and OpenCL through the addon. See [Pocket TTS](pocket-tts.md).

## CUDA

The CUDA backend comes with the `@qvac/fabric` runtime on linux-x64,
linux-arm64 and win32-x64 as a runtime-loaded module
(`.so` on Linux, `.dll` on Windows): engaging it requires the NVIDIA driver
plus the CUDA 13 runtime libraries (cudart and cuBLAS, from a CUDA toolkit
install) resolvable at load time. On hosts without them — including CPU-only
and non-NVIDIA machines — the module is skipped and the addon behaves exactly
as before (Vulkan or CPU).

On x64 the module targets **compute capability 7.5 and newer**: native code
for Turing (7.5 — RTX 20xx, GTX 16xx, T4), Ampere (8.0, 8.6), Ada (8.9),
Hopper (9.0) and Blackwell (12.0, 12.1), and a JIT compile from the bundled
8.0 PTX for anything newer that the driver caches after first use. On
linux-arm64 the native set is Jetson Orin (8.7), Grace-Hopper (9.0) and
GB10 / DGX Spark (12.1), with discrete Ampere+ cards and newer parts covered
through the bundled 8.0 PTX. Volta and Pascal fall outside CUDA 13's support
entirely, so they have no code path here: the backend skips such devices at
registration and the addon falls back to Vulkan or CPU.

## WebGPU

WebGPU is an opt-in shared Fabric build: build `packages/fabric` with
`-D VCPKG_MANIFEST_FEATURES=webgpu`, run its `link:platform` target, then
build this addon against that runtime. Once a runtime
that carries WebGPU is linked, the native library exposes it only for its
established model families: Supertonic **3**, Parler, CosyVoice3 and Audio8.
Explicit WebGPU requests for other families, including Supertonic 1/2, fail
before loading weights.

Hexagon is not included in JavaScript package builds. Stats add `backendId: 5`
for WebGPU. LavaSR's existing `backendDevice: 2` continues to mean Core ML-managed
placement.

## Android: dynamic backend loading

On Android the ggml backends are per-arch `.so` files that ship with the
`@qvac/fabric-android-arm64` runtime under
`prebuilds/android-arm64/qvac__fabric-android-arm64/`; `bare-link` puts them
next to the runtime in the app, and Fabric discovers them automatically.

The engine `dlopen()`s the highest-tier CPU variant the device's
HWCAPs support and one of the GPU `.so` files based on the policy
table above.  `openclCacheDir` is
Android-specific; setting it to a writable path lets the OpenCL
backend persist its compiled program cache across launches.
`vulkanCacheDir` is the Vulkan analogue (Supertonic + `useGPU: true`):
setting it to a writable path persists the compiled pipeline cache
(`GGML_VK_PIPELINE_CACHE_DIR`) across launches and enables a load-time
pre-warm, so the one-time first-dispatch shader-compile cost (seconds
on Mali) is paid once per install rather than on the first `run()` of
every process.  Both are fully opt-in: unset means behaviour is
unchanged.

## Core ML sidecars on Apple

The macOS / iOS prebuilds carry the Apple Core ML (Neural Engine) sidecars
for the Supertonic vocoder, the Audio8 codec, the Chatterbox S3Gen stages, and
the MOSS models' fixed-shape stages. By default they are presence-driven:
each stage runs on a compiled `.mlmodelc` found next to its model file
(`supertonic3-q8_0.gguf` -> `supertonic3-vocoder.mlmodelc`) and falls back to
the ggml graph when it is absent, so a model directory without sidecars
behaves exactly as before. The sidecar name drops the quantization suffix, so
one sidecar serves every tier of a model. Sidecars are not part of the
published model set yet; supply your own to opt in, or let `coreml: true`
generate the shared-runtime ones on the device (see
[Core ML options, status and labels](#core-ml-options-status-and-labels)).

| Model | Sidecar next to the GGUF | Stage on Core ML | Runs on ggml instead | Force ggml |
| --- | --- | --- | --- | --- |
| Supertonic 1 / 2 / 3 | `<model>-vocoder.mlmodelc` | vocoder, in 64-latent-frame windows | GGUFs whose vocoder weights are stored below 8 bits (`q4_0`) | `SUPERTONIC_COREML_DISABLE=1` |
| Audio8 | `audio8-codec-decoder.mlmodelc`, beside the codec decoder GGUF | codec synthesis stack (upsampling + DAC decoder), in 64-post-frame windows synthesised while the language model is still generating, so only the last one is left after it; the language model stays on the ggml backend | a call that fails on the sidecar, which also retires it for every later call on that instance | `AUDIO8_COREML_DISABLE=1` |
| MOSS, MOSS-TTSD | `moss-codec-decoder.mlmodelc`, beside the codec decoder GGUF | codec decoder, 25 frames (2 s) per call, keeping its attention cache between calls (macOS 15 / iOS 18) | non-streaming synthesis and streams with `streamChunkTokens` above 25, which ggml decodes faster in one pass | `MOSS_COREML_DISABLE=1` |
| MOSS-SoundEffect | `moss-sfx-v2-dit.mlmodelc` and `moss-sfx-v2-vae.mlmodelc` | diffusion transformer, one velocity per call; VAE decoder in 320-frame windows | a call that fails on the sidecar, which retires it | `MOSS_COREML_DISABLE=1` |
| MOSS-Speech | `moss-speech-codec-tokenizer.mlmodelc`, beside the codec GGUF | speech tokenizer (Whisper-VQ encoder), one full 30 s segment per call | segments shorter than 30 s, which ggml encodes faster; so most spoken questions | `MOSS_COREML_DISABLE=1` |
| Parler | `<model>-dac.mlmodelc` and optional `<model>-decoder.mlmodelc` (drop the GGUF quant suffix) | DAC; decoder steps when `coremlDecoder: true` (macOS 15 / iOS 18); T5 and prefill stay on ggml | a failed sidecar, unless strict mode rejects it; see [Parler Core ML sidecars](parler.md#core-ml-sidecars) | `PARLER_COREML_DISABLE=1` |
| Qwen3-TTS | explicit `files.qwen3TtsCoreml`, exported from the exact projector GGUF; needs an `@qvac/fabric` built with `MTMD_QWEN3TTS_COREML=ON`, which the published 0.40.0 is not | code predictor; the talker and waveform decoder stay on ggml | every call on a Fabric built without the predictor, and a failed predictor; `coremlStrict: true` fails the load or synthesis instead; see [Qwen3-TTS](qwen3-tts.md#gpu-and-core-ml) | omit `files.qwen3TtsCoreml` |
| LavaSR | explicit `enhancer.coremlModelPath` / `denoiser.coremlModelPath` | denoiser and enhancer neural cores | only when Core ML options are absent; explicit load errors fail | omit both Core ML options |
| Chatterbox Turbo / Multilingual | `<s3gen>-encoder.mlmodelc`, `<s3gen>-cfm.mlmodelc` and `<s3gen>-hift.mlmodelc`, beside the S3Gen GGUF (`chatterbox-s3gen-q8_0.gguf` -> `chatterbox-s3gen-{encoder,cfm,hift}.mlmodelc`) | S3Gen encoder and CFM estimator, one function per width up to 1536 mel frames (voice prompt included); HiFT in 128-frame windows. With `maxSentenceChars` set, each sentence is vocoded while T3 decodes the next; T3 stays on the ggml backend | inputs past 1536 mel frames (encoder and CFM), and a call that fails on a sidecar, which also retires it | `CHATTERBOX_COREML_DISABLE=1` |
| CosyVoice3 | `cosyvoice3-llm.mlmodelc`, `cosyvoice3-flow-frontend.mlmodelc`, `cosyvoice3-flow.mlmodelc`, `cosyvoice3-hift-f0.mlmodelc` and `cosyvoice3-hift.mlmodelc`, beside the matching GGUFs | speech LM, flow frontend, flow DiT, F0 predictor and HiFT decoder, each with its own sidecar | a stage whose sidecar is absent, incompatible or too small, and the LM when its context cannot hold the whole workload; see [CosyVoice3 Core ML sidecars](cosyvoice3.md#core-ml-sidecars) for export and fallback | `COSYVOICE_COREML_COMPUTE_UNITS=disabled` |

Set the force-ggml variables in the process environment before `load()`.
Audio8 reports its codec path in `response.stats`: `codecSidecarLoaded` is 1
while the sidecar is attached and `codecOnCoreml` is 1 when that synthesis
ran its codec on it (see [Response shape](api.md#response-shape)). The other
engines report where each stage ran as backend labels; see
[Core ML options, status and labels](#core-ml-options-status-and-labels). The Chatterbox stages run on the CPU and Neural Engine, keeping the
GPU for T3, unless `CHATTERBOX_COREML_COMPUTE_UNITS` (`all`, `cpu_and_gpu`,
`cpu_only`) says otherwise; `CHATTERBOX_COREML_STRICT=1` turns a fallback into
an error.
The MOSS sidecars run on the GPU unless `MOSS_COREML_COMPUTE_UNITS` (`all`,
`cpu_and_ane`, `cpu_only`) says otherwise: none of their stages ran faster on
the Neural Engine, and the speech tokenizer loses code accuracy there.

The MOSS sidecars, per stage against Metal with f16 models:

| Stage | Apple M4 | Apple M3 Ultra |
| --- | --- | --- |
| MOSS-SoundEffect diffusion transformer | 1.23x | 1.06x |
| MOSS-SoundEffect VAE decoder | 1.70x | 1.81x |
| MOSS-Speech tokenizer, full 30 s segment | 1.24x | 1.08x |
| MOSS codec, streamed in 25-frame chunks | 1.03x | 1.13x |

Export the sidecars from the model GGUFs with
`engines/speech/tts/scripts/export-supertonic-coreml.py`,
`engines/speech/tts/scripts/export-audio8-codec-coreml.py`,
`engines/speech/tts/scripts/export-chatterbox-coreml.py`, and
`engines/speech/tts/scripts/export-moss-{codec,sfx,speech-tokenizer}-coreml.py` from the
[`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp)
tree at the ref `speech-source.json` pins. Its
[Supertonic](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/supertonic.md#core-ml-vocoder-sidecar),
[Audio8](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/audio8.md#core-ml-codec-sidecar),
[Chatterbox](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/chatterbox.md#core-ml-sidecars),
and
[MOSS](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/moss.md#core-ml-codec-decoder)
guides cover export, placement, and measurements.

Engine-specific Core ML notes are in [Chatterbox](chatterbox.md#core-ml-sidecars),
[CosyVoice3](cosyvoice3.md#core-ml-sidecars),
[Parler](parler.md#core-ml-sidecars),
[Supertonic](supertonic.md#core-ml-vocoder-sidecar),
[Audio8](audio8.md#gpu-and-core-ml) and [LavaSR](lavasr.md#core-ml).

## Core ML options, status and labels

Supertonic, Parler, Chatterbox, Audio8, CosyVoice3, MOSS-Speech and
MOSS-SoundEffect run their Core ML stages on tts-cpp's shared Core ML runtime
and take these per-instance options, in the constructor or in `reload()`
(never per call). They are flat keys with a `coreml` prefix, like the LLM
addon's Core ML options. Pocket, MOSS and Qwen3-TTS reject them: MOSS's codec
sidecar follows only its environment variables, and Qwen3-TTS has its own
code predictor (`files.qwen3TtsCoreml`, `coremlStrict`).

```js
const model = new TTSGgml({
  files: { parlerModel: '/models/parler-mini-v1-q8_0.gguf' },
  coreml: true, // use Core ML; generate missing sidecars on this device
  coremlCache: '/path/app-cache/coreml', // where they and their load hints live
  coremlWait: 'construct' // optional advanced option
})
```

- `coreml: true` uses Core ML. A prebuilt sidecar next to the GGUF is used;
  a stage without one loads the sidecar generated earlier into `coremlCache`,
  or gets one built from the GGUF in the background, and runs on ggml until
  it is ready. It sets `coremlGenerate` to `background`.
- `coreml: false` keeps the shared-runtime stages on ggml (`coremlUse:
  'off'`): their prebuilt sidecars are ignored, and nothing is generated or
  written to the cache. The advanced options are still validated but have no
  effect.
- `coreml` unset uses only a prebuilt sidecar (`coremlGenerate: 'never'`):
  nothing is generated, and a sidecar generated into the cache by an earlier
  `coreml: true` load is not read.
- `coremlCache` holds generated sidecars and the hints that let a later load
  of the same model start them quickly. Unset, the engine falls back to the
  `QVAC_COREML_CACHE_DIR` environment variable; with neither, nothing is
  generated. The variable alone does not turn generation on.

The stages these options cover, and the macOS release generation needs
(earlier releases still load prebuilt sidecars):

| Engine | Shared-runtime stages | Generated on |
| --- | --- | --- |
| Supertonic | vocoder | macOS 15; skipped on Max and Ultra chips, whose GPU runs the ggml vocoder faster, unless `coremlUse: 'require'` |
| Parler | DAC | macOS 15 |
| Chatterbox | S3Gen encoder, CFM estimator, HiFT | macOS 15.7 |
| Audio8 | codec synthesis stack | macOS 15 |
| CosyVoice3 | flow front-end, HiFT F0 predictor, HiFT decoder | macOS 15 |
| MOSS-Speech | speech tokenizer | macOS 15 |
| MOSS-SoundEffect | VAE decoder | macOS 15 |

The other sidecars in the table above stay prebuilt-only and keep their own
switches: Parler's decoder (`coremlDecoder`), Supertonic's text encoder and
vector estimator, and the MOSS-SoundEffect diffusion transformer follow their
environment variables. CosyVoice3's speech LM and flow DiT sidecars also close
with `coremlUse: 'off'`.

The advanced options are optional, and an unset one takes the engine's
environment variable, then its default:

| Key | Values | Meaning |
| --- | --- | --- |
| `coremlUse` | `auto` (default), `off`, `require` | `require` fails a call whose sidecar cannot serve it instead of falling back to ggml. |
| `coremlGenerate` | `never`, `background` | Set from `coreml`; an explicit value must agree with it. |
| `coremlWait` | `none` (macOS default), `construct`, `call` (iOS default) | `construct`: `load()` waits for the sidecars it requested. `call`: each synthesis waits for the ones it needs. |
| `coremlComputeUnits` | `all`, `cpu_and_ane`, `cpu_and_gpu`, `cpu_only` | Unset keeps each stage's own default. Parler's decoder sidecar reads it too. |
| `coremlPrewarm` | `none`, `minimal`, `predicted` (default), `all` | Which sidecars the constructor requests. |
| `coremlStrictWaitMs` | integer >= 0 | Longest wait of a `coremlUse: 'require'` call, in ms. |
| `coremlMemoryBudgetBytes` | integer >= 1 | The budget `assessFit()` was given: the engine drops Core ML for the instance when only the ggml projection fits it. |

With `coremlMemoryBudgetBytes`, the engine repeats the fit at construction
with the fitter's default workload and `marginBytes`, so give `assessFit()`
the same defaults for the two to agree.

A key that contradicts `coreml` is an error: `coreml: true` with
`coremlUse: 'off'` or `coremlGenerate: 'never'`, and `coreml: false` with
`coremlUse: 'auto'` / `'require'` or `coremlGenerate: 'background'`. So is an
unknown `coreml*` key, such as a misspelling.

Parler's `coremlStrict` remains as an alias of `coremlUse: 'require'`
(`false` means `auto`, and agrees with `off`); a value that disagrees with
`coremlUse` is an error. Parler's decoder sidecar does not follow
`coremlUse`, so `coreml: false` also rejects `coremlStrict: true` and
`coremlDecoder: true`.

`await model.getCoremlStatus()` returns the engine's status: the cache
directory, whether this host can generate sidecars, and for each stage
function its state, route (`prebuilt`, `cached`, `generated` or `none`, with
a `reason` such as `use=off` or `no_cache_dir`), compute units, label, warm
hint, timings and error. The states are `idle` (nothing requested yet);
`unsupported(<reason>)`, `disabled`, `absent` or `no_template` on no route;
`queued`, `deferred(memory)`, `digesting`, `generating`, `compiling`,
`loading` and `warming` on the way; then `ready`, `failed` or `retired`.
Chatterbox adds its construction group as `construction`. It returns `null`
before `load()` finishes, in builds without Core ML, and for Pocket, MOSS and
Qwen3-TTS.

`await model.coremlPrewarm(scope = 'minimal', wait = false)` requests more
sidecars (`minimal`, `predicted`, `all` or `none`) and, with `wait`, resolves
once each one is ready or failed, with `{ group, success,
nothing_to_prepare, slots, skipped_route_none }`. It rejects while no
model is loaded and while a synthesis is running, and with
`FAILED_TO_GET_STATUS` while `load()` is still running and when the request
fails. `unload()`, `reload()` and `destroy()` stop a prewarm that is still
waiting: it rejects with `FAILED_TO_GET_STATUS`, and the teardown resolves
once it has, so the model it held is released before a reload loads the
next one. It returns `null` for Parler, which has no prewarm entry point
(its `coremlPrewarm` and `coremlWait` construction options still apply), and
for Pocket, MOSS and Qwen3-TTS.

`response.stats` reports where each Core ML-capable stage ran, as `ggml`, a
Core ML label (`coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`) or
`mixed`:

| Engine | Stat |
| --- | --- |
| Parler | `dacBackend`, `decoderBackend` |
| Chatterbox | `s3genBackend` |
| Supertonic | `vocoderBackend` |
| Audio8 | `codecBackend` |
| CosyVoice3 | `frontendBackend`, `f0Backend`, `hiftBackend` |
| MOSS-Speech | `tokenizerBackend`, absent when the tokenizer did not run |
| MOSS-SoundEffect | `ditBackend`, `vaeBackend` |
| Pocket | `flowLmBackend`, `mimiBackend` |

`coremlPending` is 1 when a stage ran on ggml only because its sidecar was
still being prepared; every engine on the shared runtime reports it. The 0/1
flags (`dacOnCoreml`, `decoderOnCoreml`, `codecOnCoreml`) keep their meaning.
A sentence stream reports a label every sentence agreed on, or `mixed`, and
`coremlPending: 1` when any sentence was pending.

## The shared `@qvac/fabric` runtime

The ggml runtime is the shared `@qvac/fabric` prebuild: the addon links it
dynamically (`DT_NEEDED qvac__fabric-<host>@0.bare`), ships no ggml of its
own, and shares one runtime in memory with every other fabric addon in the
process. See
[`packages/fabric/INTEGRATION.md`](../../fabric/INTEGRATION.md).

GPU backends come with the runtime: Metal inside the runtime on macOS and
iOS, and per-platform modules (CPU variants, Vulkan, CUDA on linux-x64,
linux-arm64 and win32-x64, OpenCL on Android) next to it elsewhere. The engine selects among the backends fabric loads at runtime (see
[Backend selection](#backend-selection)).

Shared ggml logging belongs to Fabric. Speech initialization preserves its
callback; Whisper and Parakeet retain their engine-local log forwarding.
`backendsDir` is deprecated and ignored. Fabric discovers its own backend modules.
