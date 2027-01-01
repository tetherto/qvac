# Changelog

## [0.42.0] - 2026-12-29

### Changed

- `@qvac/fabric` dependency bumped `^0.41.0` -> `^0.42.0`, which carries
  `qvac-fabric` `12429.5.0` -> `12429.6.0` ([#6496](https://github.com/tetherto/qvac/pull/6496)).
  The runtime improves Qwen4 and DFlash2 on Metal and Vulkan, fixes BF16
  copies and unaligned CUDA inputs, and packages Bergamot and IndicTrans.
  The source release also updates speech and diffusion engines. Mobile
  development and peer dependencies move to `^0.42.0` together.
- Rebuild native addons for the changes to `common_params` and
  `common_speculative_deferred_seq`. All addons in a process must use the
  same Fabric minor. Update RPC clients and servers together from protocol
  124 to 126. Mobile apps must update `@qvac/fabric` and the matching
  Android or iOS package together.
- This package needed no code change for the new Fabric runtime.

## [0.41.0] - 2026-12-22

### Changed

- `@qvac/fabric` dependency bumped `^0.40.0` -> `^0.41.0`, which carries
  `qvac-fabric` `12429.4.0` -> `12429.5.0`
  ([#6445](https://github.com/tetherto/qvac/pull/6445)): Qwen4-35B-A3B with a
  DFlash2 draft on Apple GPUs and on Strix Halo (RADV GFX11) Vulkan, with the
  deferred gated delta net commit and ragged ubatches; DFlash2 taps, graph
  slots and per-sequence width rules, and ngram-copy and prompt-copy drafts;
  Cohere Transcribe 2.0 and Core ML parts of Qwen3-TTS in mtmd; the Core ML
  FFN sidecar for the Qwen3.5-0.8B and 9B vision encoders and Qwen3.5 batched
  decode; `mtmd_get_memory_usage()` keeps the application's log callback; and
  CPU `GET_ROWS` uses all threads for large inputs. The mobile dev and peer
  dependencies `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to
  `^0.41.0` with it.
- `@qvac/fabric` 0.41 changes the `common_speculative_*` signatures and the
  `common_params_speculative*`, `common_speculative_draft_params` and
  `mtmd_context_params` structs, so native code built against its headers
  needs the 0.41 runtime. Every addon loaded in one process must resolve the
  same `@qvac/fabric` minor. The RPC protocol moves from 123 to 124, so
  `ggml-rpc-server` and its clients must come from the same release. Mobile
  apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.41.0` together.
- This package needed no code change for the new fabric.

## [0.40.0] - 2026-12-17

### Changed

- `@qvac/fabric` dependency bumped `^0.39.0` -> `^0.40.0`, which carries
  `qvac-fabric` `12429.3.0` -> `12429.4.0`
  ([#6386](https://github.com/tetherto/qvac/pull/6386)): dense Qwen3.5 GGUFs
  with merged `attn_qkv_gate` weights no longer abort on the ragged ubatch
  path; two equal-sized images in one Qwen-VL encoder batch no longer assert;
  fit measurements match the allocated context and cover Qwen-VL's real
  encode; the Adreno OpenCL Q8_0 mat-vec kernel honours view offsets and `SUM`
  runs as `SUM_ROWS`; the CPU backend accepts grouped FP16 outer products;
  mtmd gains Qwen3-TTS; `LLAMA_MMAP_NORMAL=1` on Android maps models without
  startup prefetch; and the `gemma4` and `qwen3-coder` chat parsers report
  their tool markers. The mobile dev and peer dependencies
  `@qvac/fabric-android-arm64` / `@qvac/fabric-ios` move to `^0.40.0` with it.
- `@qvac/fabric` 0.40 adds fields to `common_chat_params`,
  `common_chat_parser_params`, `common_chat_session_params`, `common_params`
  and `mtmd_context_params`, and adds ggml tensor flags, so native code built
  against its headers needs the 0.40 runtime. Every addon loaded in one process
  must resolve the same `@qvac/fabric` minor. The RPC protocol is unchanged.
  Mobile apps must move `@qvac/fabric` and `@qvac/fabric-android-arm64` or
  `@qvac/fabric-ios` to `0.40.0` together.
- This package needed no code change for the new fabric.

### Fixes

- On Apple devices, `assessFit()` sizes Core ML loads, including ones with a
  `device` of cpu or a `vae=cpu` backend, from the compiled sidecars' metadata
  instead of returning `unknown`
  ([qvac-fabric#776](https://github.com/tetherto/qvac-fabric/pull/776),
  [#6368](https://github.com/tetherto/qvac/pull/6368)).
- A FLUX.2 request the compiled Core ML denoiser cannot handle (output size or
  reference images) runs on GGML instead
  ([qvac-fabric#770](https://github.com/tetherto/qvac-fabric/pull/770),
  [#6368](https://github.com/tetherto/qvac/pull/6368)).
- The diffusion engine is built from `qvac-fabric` `9574a74c` (was
  `70f73cbf`), which carries both engine fixes.

## [0.39.0] - 2026-12-15

### Changed

- Use the shared Fabric runtime and its CPU/GPU backends for diffusion
  instead of bundling a separate GGML copy. Requires `@qvac/fabric`
  `^0.39.0`, and the addon throws at load if the Fabric runtime's port
  version differs from the one it was built with
  ([#6236](https://github.com/tetherto/qvac/pull/6236)).
- Build the diffusion engine from Fabric's `engines/diffusion` instead of
  `qvac-ext-stable-diffusion.cpp`
  ([#6164](https://github.com/tetherto/qvac/pull/6164),
  [#6236](https://github.com/tetherto/qvac/pull/6236)).
- Video jobs that set neither `cache_mode` nor `cache_preset` use the
  engine's automatic cache mode instead of disabling step caching
  ([#6166](https://github.com/tetherto/qvac/pull/6166)).
- `backendsDir` is deprecated and ignored; native backend discovery is
  automatic ([#6142](https://github.com/tetherto/qvac/pull/6142)).

### Fixes

- Write the engine's interleaved stereo samples to AVI in their original
  order ([#6166](https://github.com/tetherto/qvac/pull/6166)).

## [0.38.3] - 2026-12-02

### Features

- Run the FLUX.2-klein denoiser and optional text encoder through Core ML
  on macOS and iOS. The addon accepts `files.coremlDiffusion` and
  `files.coremlTextEncoder` ([#6081](https://github.com/tetherto/qvac/pull/6081)).
- Support initial-image editing and single-reference editing with the
  FLUX.2 Core ML denoiser ([#6081](https://github.com/tetherto/qvac/pull/6081)).

### Changed

- Update the engine pin to include on-demand Core ML loading on iOS and
  the FLUX.2 reference denoiser
  ([engine #87](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/87),
  [engine #88](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/88)).

## [0.38.2] - 2026-11-30

### Fixes

- Fix the Windows JVM exiting when loading diffusion. Require `cmake-bare`
  1.9.0 or newer so addons resolve Bare symbols from the runtime library
  when hosted inside Java ([#6049](https://github.com/tetherto/qvac/pull/6049)).
- Complete Linux CUDA backend runtime isolation by including
  `__cxa_pure_virtual` in its private static C++ runtime. Require `ggml`
  `2026-11-01#2`, which rejects installed Linux backend modules with
  unresolved C++ runtime symbols or shared C++ runtime dependencies
  ([registry #516](https://github.com/tetherto/qvac-registry-vcpkg/pull/516)).

## [0.38.1] - 2026-11-24

### Features

- Support SDXL with the Core ML UNet sidecar. `files.coremlUnet` also accepts a
  folder of UNet chunks (`*chunk1.mlmodelc`, `*chunk2.mlmodelc`), which SDXL
  uses to fit the Neural Engine on iOS. On an iPhone 16, SDXL at 768×768 with
  20 steps takes about 33 s per image with the mixed 4.5-bit UNet and the
  TAESDXL Core ML decoder
  ([engine #73](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/73)).

### Fixes

- Fix flat or blank images from SD 1.x/2.x, SDXS and SDXL on Metal whenever
  the CFG scale is above 1. Batched CFG runs the UNet on two images at once,
  and ggml's Metal GroupNorm normalized only the first
  ([engine #73](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/73)).

### Changed

- Require `stable-diffusion-cpp` `2026-11-01#4` for the SDXL Core ML UNet and
  the Metal GroupNorm fix
  ([registry #508](https://github.com/tetherto/qvac-registry-vcpkg/pull/508)).

## [0.38.0] - 2026-11-22

### Features

- Add Fibo 2.0 Edit Turbo image editing with a checksum-verified model
  downloader, a four-step editing example, and setup documentation
  ([#5892](https://github.com/tetherto/qvac/pull/5892)).
- Expose the `flux` scheduler in the addon API and TypeScript declarations
  ([#5892](https://github.com/tetherto/qvac/pull/5892)).

### Fixes

- Route Fibo input images through the engine's reference-image path, enabling
  single-image editing and multiple references
  ([#5892](https://github.com/tetherto/qvac/pull/5892),
  [engine #74](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/74)).

### Changed

- Require `stable-diffusion-cpp` `2026-11-01#3` for the Fibo reference-image
  capability fix ([#5892](https://github.com/tetherto/qvac/pull/5892),
  [registry #507](https://github.com/tetherto/qvac-registry-vcpkg/pull/507)).

## [0.37.1] - 2026-11-20

### Features

- Add optional Core ML UNet and tiny-decoder sidecars for SD 1.x/2.x image
  generation on macOS and iOS through `files.coremlUnet` and
  `files.coremlTaeDecoder`. Text encoding and scheduling remain on ggml;
  tiled decoding uses the ggml tiny autoencoder. See the
  [Core ML guide](README.md#core-ml-sidecars-on-apple) for compatible exports
  and compute policies ([#5857](https://github.com/tetherto/qvac/pull/5857)).
- Expose `files.taesd` to replace the full VAE for encoding and decoding with
  a tiny autoencoder. Core ML loads return `unknown` from `assessFit()`
  because the ggml planner cannot size sidecar memory
  ([#5857](https://github.com/tetherto/qvac/pull/5857)).

### Fixes

- Check that workspace consumers retain matching desktop binary packages
  when using a published diffusion fallback, while local source builds use
  their staged binaries ([#5829](https://github.com/tetherto/qvac/pull/5829)).

### Changed

- Require `stable-diffusion-cpp` `2026-11-01#2` for the Core ML sidecars,
  retaining the existing registry baseline
  ([#5857](https://github.com/tetherto/qvac/pull/5857)).
- Raise the `qvac-lib-inference-addon-cpp` floor from `1.5.0` to `1.7.0`.
  Version 1.6.0 supports string runtime-stat values, and 1.7.0 adds
  `JsAsyncTask::runOn` for addon-owned executors. This compile-time update
  does not change the package's API or runtime behavior
  ([#5812](https://github.com/tetherto/qvac/pull/5812)).

## [0.36.0] - 2026-11-17

### Features

- Add bounded automatic performance profiles for supported FLUX.2 Klein,
  MiniMax-H3 and LTX-2.3 checkpoints and devices. Explicit caller settings take
  precedence; `performance_profile: 'off'` retains current engine defaults
  ([#5578](https://github.com/tetherto/qvac/pull/5578)).
- Add optional video output bounds, enforced by generation and fit probes, and
  recognize supported metadata-only checkpoints during fit assessment
  ([#5578](https://github.com/tetherto/qvac/pull/5578)).

### Changed

- Require `stable-diffusion-cpp` `2026-11-01#1` from the existing default registry
  ([#5578](https://github.com/tetherto/qvac/pull/5578),
  [registry #496](https://github.com/tetherto/qvac-registry-vcpkg/pull/496)).

## [0.35.2] - 2026-11-17

### Fixes

- Fix corrupted images on Android Adreno GPUs (OpenCL backend). Stable
  Diffusion images generated with a CFG scale above 1 came out as a flat color
  field, and with flash attention enabled, large images such as SD 2.1 at
  768x768 came out as a mosaic
  ([#5722](https://github.com/tetherto/qvac/pull/5722)).

### Changed

- Require `inference-addon-cpp` 1.6.0 for the shared runtime-stat value type
  ([#5812](https://github.com/tetherto/qvac/pull/5812)).

## [0.35.1] - 2026-11-09

### Fixes

- Windows x64 prebuilds enable CUDA and ship `qvac-diffusion-ggml-cuda.dll`
  alongside the Vulkan backend. CUDA requires the NVIDIA driver and CUDA 13
  runtime/cuBLAS DLLs on the host. The addon retains CPU-only loading support.
- Validate Windows CUDA DLL packaging and imports, and require explicit CUDA
  image generation on the Windows GPU integration runner
  ([#5583](https://github.com/tetherto/qvac/pull/5583)).

## [0.35.0] - 2026-11-06

### Features

- Add Open-MOSS image generation support, external tokenizer loading, and a
  model download script ([#5550](https://github.com/tetherto/qvac/pull/5550)).
- Add FLUX.3 Image Klein model downloads, generation examples, and single- and
  multiple-reference image editing
  ([#5560](https://github.com/tetherto/qvac/pull/5560)).

### Fixes

- Preserve latent-unit VAE tile sizes and correctly shrink tiles during
  allocation-failure retries; handle integer LoRA alpha tensors in the native
  engine ([#5550](https://github.com/tetherto/qvac/pull/5550)).
- Prefer dedicated GPUs during automatic compute placement instead of choosing
  an integrated GPU solely for its larger shared-memory budget. Explicit
  backend selections remain respected
  ([#5550](https://github.com/tetherto/qvac/pull/5550)).
- Validate required video companion files before native loading and map verbose
  native logs to debug output
  ([#5550](https://github.com/tetherto/qvac/pull/5550)).
- Support Bash 3.2 in the FLUX.3 downloader and verify resumed downloads
  ([#5560](https://github.com/tetherto/qvac/pull/5560)).

### Changed

- Require GGML and stable-diffusion-cpp `2026-11-01` from the merged QVAC
  registry ports, retaining the existing registry baseline
  ([registry #475](https://github.com/tetherto/qvac-registry-vcpkg/pull/475)).
- Temporarily skip all seven ABot-World integration tests while CUDA streaming
  parity and initial KV-capture failures are investigated; test assertions
  remain intact ([#5550](https://github.com/tetherto/qvac/pull/5550),
  [#5560](https://github.com/tetherto/qvac/pull/5560)).

## [0.34.0] - 2026-11-04

### Features

- Windows loads the Vulkan backend at runtime from
  `qvac-diffusion-ggml-vulkan.dll`, shipped next to the addon, as Android and
  Linux already do. The addon no longer imports `vulkan-1.dll`, so it loads on
  a Windows host without a Vulkan runtime
  ([#5382](https://github.com/tetherto/qvac/pull/5382)).
- Requires ggml `2026-08-11#4` from the QVAC registry.

## [0.33.0] - 2026-10-30

### Breaking

- `assessFit` returns `{ status, devices, stats }`: the GPU devices the
  placement uses, then the host. `status` is `fits`, `does-not-fit` or
  `unknown`; a placement the fitter had to change is `does-not-fit`. An
  invalid request or a load the engine cannot measure rejects
  ([#5477](https://github.com/tetherto/qvac/pull/5477)).

### CUDA Support

- Add CUDA acceleration on Linux ARM64 and x64, including DGX Spark and RTX 5090.
- Automatically fall back to Vulkan or CPU when CUDA is unavailable.
- Add a FLUX.2 Klein 4B CUDA example and setup instructions.

## [0.32.1] - 2026-10-29

This patch moves the addon to stable-diffusion-cpp `2026-08-11#8`. It retains
the existing model support and JavaScript API.

### Bug Fixes

Memory fitting plans on the integrated GPUs when there is no discrete GPU,
caps the free memory of a GPU that shares host memory at the host's, and on an
iOS device plans against the app's own memory limit.

The addon requires stable-diffusion-cpp `2026-08-11#8` from the QVAC registry
while retaining the existing registry baseline
([#5446](https://github.com/tetherto/qvac/pull/5446)).

## [0.32.0] - 2026-10-29

### Features

- Add optional `GenerationParams.custom_sigmas` for explicit image sampling
  schedules. Values must be finite, non-negative, strictly decreasing at float
  precision, and end in zero. The schedule overrides `scheduler` and `steps`;
  its length minus one determines the step count.
- Add a Qwen-Image-2.1-Turbo recipe using Euler, CFG 1, and the model's fixed
  eight-step schedule. Set `QWEN_TURBO=1` and provide `QWEN_TURBO_MODEL` to use
  Turbo weights with the existing Qwen examples and shared components.

### Fixes

- Enable VAE tiling with `vae_tile_size: 64` in the Qwen example for output
  areas of at least 2048×2048 pixels, avoiding the full-frame CUDA decode
  assertion observed during 2K validation. Tile sizes use native latent units.

Existing requests without `custom_sigmas` retain ordinary sampling behavior.

### Pull Requests

- [#5415](https://github.com/tetherto/qvac/pull/5415) - QVAC-27530 feat: support Qwen-Image-2.1-Turbo sampling.

## [0.31.0] - 2026-10-21

This release adds Qwen-Image-2.1 generation and reference editing, including
RGBA images. It also ships the platform packaging changes and native build
and validation improvements merged since 0.30.0.

## Features

Qwen-Image-2.1 supports text-to-image generation, single-reference editing,
and ordered multi-reference composition through `ImgStableDiffusion`.
The optional `files.llmVision` field supplies the vision projector for loading
and fit estimation. Reference inputs and generated PNGs retain alpha when
the loaded model supports RGBA; existing models keep their RGB decoding path.
Five runnable examples cover generation, editing, composition, transparent
generation, and background removal, with a hash-verified model downloader.

The addon now requires `stable-diffusion-cpp >= 2026-08-11#7` from the QVAC
registry, incorporating the merged native Qwen integration without a local
port overlay.

## Breaking Changes

The package now loads its native binary from a version-locked platform
package through `#host-addon`. Desktop installs select the host's binary
instead of downloading every platform. Source builds must run
`npm run link:platform`, which is included in the native build scripts.
The meta package is no longer itself an addon; consumers loading a native
binary directly must use the platform package's module and layout.

The addon discovers ggml backends beside the loaded native module. If you
set `backendsDir` explicitly, pass the actual backend directory: it is now
scanned directly instead of appending the host and module subdirectories.
Remove the override to use automatic discovery.

Unsupported `init_images` requests on SD1/SD2/SDXL now reject through native
validation after job submission. Await `response.await()` to handle the error
and update any handling that matches the former JavaScript error text.
Input type, empty-array, and mutual-exclusion checks remain in JavaScript.

## Other

Reference conditioning follows the loaded model's capabilities. FLUX.2 no
longer requires `prediction: 'flux2_flow'` for routing, but callers should keep
it for the single-reference size fallback and `@imageN` prompt warnings.
Leave prediction automatic for Qwen-Image-2.1. ESRGAN rejects RGBA output
before generation because it accepts RGB images only.

Linux x64 and arm64 release prebuilds now provision CUDA. Bounded FuzzTest
coverage validates GGUF video-capability inspection, including limits on
untrusted string lengths, without linking stable-diffusion.cpp so address
and leak sanitizers remain fully enabled.

## Pull Requests

- [#5128](https://github.com/tetherto/qvac/pull/5128) - QVAC-25542 feat: add Qwen-Image-2.1 support to diffusion-cpp.
- [#5044](https://github.com/tetherto/qvac/pull/5044) - QVAC-25559 feat[build]: split diffusion-cpp into per-platform packages.
- [#4607](https://github.com/tetherto/qvac/pull/4607) - test[diffusion-cpp]: bounded FuzzTest for GGUF video-capability inspect.
- [#5251](https://github.com/tetherto/qvac/pull/5251) - ci(diffusion-cpp): provision CUDA for Linux prebuilds.

## [0.30.0] - 2026-10-14

### Breaking

- `assessFit` returns a Promise; the synchronous binding is removed
  ([#5010](https://github.com/tetherto/qvac/pull/5010)). The fit runs on a worker thread so the JavaScript loop keeps
  running, and concurrent calls run one at a time within the addon. A model
  the fitter cannot read still resolves with `status: 'error'`; a malformed
  request rejects instead of throwing. Change
  `const fit = assessFit(request)` to `const fit = await assessFit(request)`.

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5069](https://github.com/tetherto/qvac/pull/5069)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package does not pass the option, so there is no API or
  runtime behaviour change for this package.

## [0.29.2] - 2026-10-13

This patch reduces the size of the Windows native addon to address the npm
package-size failure. It retains the existing model support and JavaScript API.

## Bug Fixes

Windows builds now export only Bare's registration entry points and optimize
across the addon, ggml, and stable-diffusion libraries. The linker can discard
unused code and shader data and combine identical sections, reducing the
shipped binary without removing model or GPU features.

The addon consumes the published ggml `2026-08-11#2` and stable-diffusion-cpp
`2026-08-11#6` hotfixes while retaining the existing registry baseline. The
logging include order also ensures libuv types are declared before the shared
JavaScript logging headers are compiled.

## Pull Requests

- [#5007](https://github.com/tetherto/qvac/pull/5007) - Reduce diffusion Windows
  binaries using registry hotfixes.

## [0.29.1] - 2026-10-13

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.4.0` -> `1.5.0`
  ([#5030](https://github.com/tetherto/qvac/pull/5030)). The new library adds
  `JsAsyncTask::run(env, work, marshal)`, which resolves a Promise with a value
  marshalled on the JavaScript loop, and includes `<uv.h>` from headers that
  use libuv types now that libjs no longer includes it from `<js.h>`.
  Compile-time only; no API or runtime behaviour change for this package.

## [0.29.0] - 2026-10-12

### Added

- Metadata-only `assessFit` support for standalone ESRGAN (`mode: 'upscale'`)
  and ABot-World (`mode: 'world'`), without loading model weights.
- ABot-World fit estimates for a stated session length using
  `workload.walkSteps`, with a default of 100 walk steps, including retained
  latent history and the configured placement and streaming budgets.

### Changed

- Include ESRGAN weights, tiled computation, full-image buffers, and repeated
  upscale passes in standalone and post-generation memory estimates.
- Use checkpoint metadata to validate ESRGAN's actual output scale against
  image limits, and account for shared host/GPU memory on Apple Silicon.
- Build against the published `stable-diffusion-cpp` registry port
  `2026-08-11#5` without a temporary engine overlay.

### Pull Requests

- [#4939](https://github.com/tetherto/qvac/pull/4939) - QVAC-26761 feat[api]:
  add ESRGAN and ABot memory fit.

## [0.28.1] - 2026-10-09

### Fixed

- Rebuild the Android addon and Vulkan/OpenCL backends with NDK r29
  (`29.0.14206865`) to match the application's C++ runtime. The 0.28.0 npm
  binaries were built with NDK r30 before the shared NDK selection fixes merged.

### Pull Requests

- [#4915](https://github.com/tetherto/qvac/pull/4915) - Pin the shared Android
  build host to NDK r29.
- [#4916](https://github.com/tetherto/qvac/pull/4916) - Update Android build
  callers to use the pinned build host.
- [#4933](https://github.com/tetherto/qvac/pull/4933) - Align Bare's NDK selector
  with the pinned NDK used by vcpkg.

## [0.28.0] - 2026-10-07

### Added

- MiniMax-H3 FL2VA ConvRot text-to-video and image-to-video examples with
  synchronized audio, model download script, and FLUX.2-generated I2V keyframes.

### Changed

- Route H3 image-to-video first-frame conditioning through the native video job
  and require the video VAE encoder for that mode.

### Pull Requests

- [#4789](https://github.com/tetherto/qvac/pull/4789) - QVAC-24827 feat:
  MiniMax H3 text-to-video and image-to-video.

## [0.27.0] - 2026-10-02

### Added

- Configurable `max_image_pixels` and `max_job_pixels` limits for image and
  video models. Standalone ESRGAN accepts `max_image_pixels`; ABot-World
  accepts `maxImagePixels`.

### Changed

- Decoded inputs default to 64 Mi pixels per image and 128 Mi pixels retained
  by a multi-reference image or video job. Larger inputs and longer video
  guidance sequences can raise the configured limits explicitly; independent
  format, dimension, compressed-size, PNG inflate, and JPEG scan safeguards
  remain in force.

### Fixed

- Validate PNG/JPEG input sizes, source-data budgets, inflated PNG data, and
  progressive JPEG scans before full decoding, with specific errors for
  invalid or over-limit inputs across image, video, ESRGAN, and ABot-World.
- Check projected ESRGAN output against the per-image limit before generation
  and each upscale pass.
- Preserve compatibility with PNGs carrying bounded trailing inflated data
  and JPEGs carrying padding before the frame header.

### Pull Requests

- [#4738](https://github.com/tetherto/qvac/pull/4738) - QVAC-25637 fix: bound
  diffusion image decoding before allocation.

## [0.26.0] - 2026-09-28

### Added

- `assessFit` projects a load's memory demand against the memory free right
  now, without loading weights. It takes the same `files` and `config` as
  `createInstance`, plus the generation `workload` the projection is sized for,
  and returns a `fits` / `does-not-fit` / `error` status and reason, the backend
  and params placement, whether VAE tiling or layer streaming were needed, and
  a per-device, per-module memory report. A configuration the engine cannot
  plan for — a pinned `main-gpu`, `device: 'cpu'`, a module-specific
  `paramsBackend`, or an OpenCL preference that is not the first enumerated
  GPU — is refused as `unsupported-config`. Exported from the package root with
  `DiffusionFitRequest`, `DiffusionFitResult`, `DiffusionFitStatus` and
  `DiffusionFitWorkload` types
  ([#4668](https://github.com/tetherto/qvac/pull/4668)).

### Changed

- The mapping from a file set to engine parameters is shared between the image
  load and `assessFit`, so a fit refuses and describes the same paths a load
  does.

## [0.25.1] - 2026-09-23

### Fixed

- Update the native engine to support header-only safetensors in its memory-fit
  C API, including auxiliary models and LoRAs. Normal model loading continues
  to require complete weight files. No JavaScript API changes.

## [0.25.0] - 2026-09-15

### Added

- ABot-World sessions expose `paramsBackend`, `maxVram`, and `streamLayers`,
  using the same parameter manager and graph-cut executor as MiniMax-H3.
  CPU-backed streaming and explicit disk residency work with the walk's KV cache.
- World `verbosity` exposes native placement and segment-residency logs.

### Changed

- Resolve `stable-diffusion-cpp@2026-08-11#2` from the registry without an overlay.
- World verbosity accepts numeric strings, validates levels 0..3, and restores
  the shared log level on unload. Native log-level reads are thread-safe.
- Invalid World budgets and decoder disk placement report typed input errors.

## [0.24.0] - 2026-09-15

This release adds explicit model-placement and layer-streaming controls, with
hardware validation on NVIDIA RTX 5090, AMD Strix Halo, and NVIDIA DGX Spark.
It also removes deprecated CPU-placement options and the explicit FLUX.1
compatibility route.

### Added

- `backend`, `params_backend`, `max_vram`, and `stream_layers` configure graph
  execution, parameter residency, VRAM-budgeted graph cutting, and diffusion
  layer streaming from CPU RAM.
- Disk-backed parameter residency remains available through
  `params_backend`, with effective assignments logged for validation.

### Changed

- `offload_to_cpu` now composes with explicit `params_backend` assignments as
  a `*=cpu` default, so later per-module assignments override it.
- The package has pnpm/Nx project configuration and direct build dependencies
  needed by the monorepo workspace.

### Removed

- Deprecated `control_net_cpu`, `clip_on_cpu`, and `vae_on_cpu` configuration
  options. Use `backend` for graph execution or `params_backend` to preserve
  the previous parameter-residency behaviour.
- The public `flux_flow` prediction route for FLUX.1. FLUX.2 continues to use
  `flux2_flow`.

### Pull Requests

- [#4372](https://github.com/tetherto/qvac/pull/4372) - QVAC-23754
  feat[bc]: complete diffusion layer streaming support
- [#4325](https://github.com/tetherto/qvac/pull/4325) - QVAC-22798 fix[bc]:
  remove FLUX.1 compatibility
- [#3543](https://github.com/tetherto/qvac/pull/3543) - QVAC-19792: pnpm+nx
  monorepo foundation + first nx-affected CI consolidations
- [#4345](https://github.com/tetherto/qvac/pull/4345) - QVAC-24727 chore:
  remove co-load smoke workflows, actions and code

## [0.23.0] - 2026-09-07

### Changed

- `qvac-lib-inference-addon-cpp` dependency floor raised `1.3.3` -> `1.4.0`, which requires libjs 1.32 headers (`bare-headers` >= 1.32). Compile-time only; no API or runtime behaviour change for this package. Released as a minor bump so dependents on `^0.22.x` adopt the new build floor deliberately rather than automatically.

## [0.22.0] - 2026-09-07

This release adds production MiniMax-H3 text-to-audio-video generation. The
addon detects the H3 model family from its GGUF tensors, applies its native
sampling contract, and returns synchronised video and audio through the
existing video API.

### Added

#### MiniMax-H3 prompt-to-video with native audio

- MiniMax-H3 GGUFs are recognised from either their video or audio
  patch-projector tensors, so renamed compatible model files receive the H3
  generation path rather than generic video defaults.
- Text-only H3 requests use the validated native contract: 960x544 frames,
  124-frame `17*k + 5` grids, 24 FPS, eight distilled sampling steps,
  discrete scheduling, and `cfg_scale: 1.0`. Unsupported image/reference
  conditioning and incompatible controls now fail before inference.
- Generated H3 audio is muxed with video into AVI; container metadata and
  runtime statistics report the engine's effective playback FPS.
- H3 model downloaders (Unsloth and RealRebelAI sources) and
  `examples/generate-video-minimax-h3.js` provide a reproducible
  prompt-to-audio-video path.

### Changed

- The package-local vcpkg registry baseline selects H3-capable
  `stable-diffusion-cpp` and GGML revisions.
- JavaScript/TypeScript video bindings and documentation expose the
  validated H3 workflow while preserving existing Wan and LTX contracts.

### Pull Requests

- [#3923](https://github.com/tetherto/qvac/pull/3923) - feat(diffusion-cpp):
  add MiniMax-H3 video generation

## [0.21.1] - 2026-09-07

This release restores ABot-World generation quality. The `2026-08-11` engine
line shipped in 0.21.0 had dropped the scene-creation prompt-padding zeroing,
so walks collapsed into blur from the first generated block; the fix lands
through a new registry revision of the engine, together with a ~1.9x faster
walk and CI guards that would have caught the regression.

### Fixed

- **ABot-World blur regression.** Scene creation again zeroes every
  prompt-embedding row past the last real token (the reference's
  `u[v:] = 0`). The forward-ported engine had kept live pad-token embeddings
  in all 512 context rows, and the walk DiT cross-attends the full context
  every block, so generated frames washed out from block 0 while the first
  decoded frame still looked fine. Delivered via
  `stable-diffusion-cpp 2026-08-11#1` (qvac-ext-stable-diffusion.cpp#37 /
  qvac-registry-vcpkg#357). Scene packs written by 0.21.0 carry the defect
  and must be regenerated.
- `ABOT_JPEG_QUALITY=85` no longer crashes `examples/world-walk-server.js`
  at startup: the env value is coerced to a number before it reaches
  `frameJpegQuality`'s `Number.isInteger` validation. The public API guard is
  unchanged (`'85'` still throws) and is now pinned by a unit test.

### Changed

- ABot-World walk performance ~1.9x on the engine side: the compute
  buffer/allocator is retained across the 5-6 graphs per block (also cuts
  cold start 12 s -> 2.2 s), the masked attention softmax is one fused pass,
  the per-block action planes are reused, and the taehv decoder uses direct
  convolution — all byte-identical; the score matmul runs on the tensor-core
  path (F16 accumulation, ~0.3/255 mean drift, quality unchanged). Measured
  2.25 s -> 1.28 s/block (~5 -> ~9.4 fps) on an RTX 5090 (Vulkan, Q8, KV
  cache).
- `stable-diffusion-cpp` is pinned to `>= 2026-08-11#1` in `vcpkg.json`; the
  registry baseline is unchanged. The engine logs
  `scene pack: prompt rows N live / M` when a scene pack is loaded.
- CI now gates ABot conditioning and frame quality: the world-generation
  lane asserts the scene pack's live prompt rows form one leading block below
  half the context and that a different prompt changes the embeddings, and
  every walk lane asserts a luminance-stddev floor on generated frames (a
  collapse measures 8-12, healthy 30+); a no-GPU unit lane exercises both
  guards, including all five PNG row filters. The best-effort registry probe
  for the unpublished `scene.safetensors` was removed — it only logged a
  `MODEL_NOT_FOUND` false alarm on every run.
- `docs/abot-world.md`: a Prompt-behaviour section, refreshed hardware/perf
  numbers (Vulkan build: 1.28 s/block, 11.5/14.6 GB VRAM, a dedicated 16 GB
  GPU as the practical minimum), and a Known-issues note on the engine
  prompt-row log's last-index semantics.

### Pull Requests

- [#4232](https://github.com/tetherto/qvac/pull/4232) - QVAC-21981
  fix[notask]: gate ABot conditioning regressions and fix ABOT_JPEG_QUALITY
- [#4139](https://github.com/tetherto/qvac/pull/4139) - QVAC-21981 test:
  drop the registry probe for the unpublished ABot scene pack

## [0.21.0] - 2026-08-28

This release makes the diffusion addon load on Linux hosts with no graphics
stack: GPU backends become dynamically loaded modules, so a CPU-only server
(the reported gh#3853 environment) starts the worker instead of aborting at
addon load. The native dependency stack moves to the `2026-08-11` engine
pair.

### Added

#### Dynamic GPU backend loading on desktop Linux (x64/arm64)

- The prebuilt addon (`qvac__diffusion-cpp.bare`) links only
  libc/libm/libgcc; the Vulkan backend ships as a dlopen'd module
  (`prebuilds/<target>/qvac__diffusion-cpp/libqvac-diffusion-ggml-vulkan.so`)
  that loads when a graphics stack is present and is silently absent
  otherwise — the same hybrid `GGML_BACKEND_DL` + `GGML_CPU_STATIC` layout
  the package already used on Android and `@qvac/llm-llamacpp` uses on
  Linux. CPU code generation and performance are unchanged.
- Regression gates keep it that way: an ELF `DT_NEEDED` forbid-list test
  over the shipped artifacts (desktop and mobile suites), CI legs that run
  the full CPU suite on hosts with libvulkan force-removed (linux x64 and
  arm64, plus a GitHub-hosted CPU-only leg), a linux GPU assertion that the
  dlopen'd module actually registers with the ggml device registry, and a
  merge-blocking `verify-prebuild-linking` job wired into the
  `qvac/prebuild-diffusion-cpp` required status.

### Changed

- `stable-diffusion-cpp` and `ggml` resolve at `2026-08-11` from the
  `tetherto/qvac-registry-vcpkg` registry. The August engine API is not
  source-compatible with the previous pin, so the addon internals migrated
  (`generate_image()`/`upscale()`/`generate_video()` out-parameter results,
  CPU-residency options mapped onto the engine's `params_backend`
  assignment spec, FLUX.2 handled via engine auto-detection, reference-image
  options mapped onto `ref_image_args`); the JavaScript configuration
  surface is unchanged.
- Model weights load eagerly at `load()` on desktop, so generation emits
  only sampler and VAE-tiling progress sequences and weight-load time is
  reported in `modelLoadMs`; mobile keeps lazy loading to keep `load()`
  fast on phones. Denoise phase statistics attribute ticks by sampler total
  with sequence-start accounting, covering multi-expert video, batches and
  second-order samplers.
- Engine-owned result batches (images, video frames) are released
  exclusively through the engine deallocators (`free_sd_images`,
  `free_sd_audio`), removing an allocator/CRT-boundary hazard on Windows.
- `SD_CUDA` on Linux configures under the libc++ triplets by pinning nvcc's
  host compiler to clang, and the CUDA toolkit runtime is not linked into
  the addon under dynamic backend loading (the CUDA module carries its own
  dependencies).

### Fixed

- Engine fixes surfaced by this migration, included via the pinned REFs:
  ABot world-session teardown use-after-free (sd.cpp#32), Windows Wan
  img2vid crash in the VAE CPU-fallback path plus fallback hardening
  (sd.cpp#35), hybrid dynamic-backend configure failure on x86 (ggml#61),
  and an Android OpenCL duplicate-case compile error (ggml#64).

### Pull Requests

- [#3978](https://github.com/tetherto/qvac/pull/3978) - QVAC-23767
  feat[api]: dynamic GPU backends (GGML_BACKEND_DL) on desktop Linux for
  diffusion
- [#4085](https://github.com/tetherto/qvac/pull/4085) - QVAC-23799
  fix[diffusion-cpp]: point nvcc at clang so SD_CUDA can configure on Linux
- [#3850](https://github.com/tetherto/qvac/pull/3850) - QVAC-23347 infra:
  drop redundant publish-time builds, gate wrapper drift in CI
- [#3852](https://github.com/tetherto/qvac/pull/3852) - QVAC-23466 infra:
  serve mobile e2e models from an S3 bucket in the Device Farm region

## [0.20.0] - 2026-08-14

This release adds production LTX-2.3 Ingredients IC-LoRA video generation
with reference-sheet conditioning and validated controls across the JavaScript
and native addon surfaces.

### Added

#### LTX Ingredients reference-guided video

- LTX video requests accept IC-LoRA adapters, runtime `lora_strength`, and
  `reference_images`, with validation that rejects unsupported combinations.
- LTX-2 scheduling is selected by default for LTX models and can be requested
  explicitly; `stg_scale` and `stg_block` expose skip-layer guidance controls.
- The `generate:ltx-coffee` example and pinned download workflow provide a
  reproducible reference-conditioned Ingredients showcase.

### Changed

- `vae_auto_cpu_fallback` and its memory-ratio control expose automatic VAE
  capacity fallback, while the dependency stack selects exact-stateful VAE
  behavior for Vulkan.
- `stable-diffusion-cpp` now resolves at `2026-07-03#7` from the
  `tetherto/qvac-registry-vcpkg` registry. The package uses registry-backed
  `stable-diffusion-cpp` and `ggml` dependencies without local overlays.
- TypeScript declarations and generated bindings, JavaScript and C++ unit
  tests, addon tests, and registry-backed native builds validate the new
  request surface and dependency path.

### Pull Requests

- [#3551](https://github.com/tetherto/qvac/pull/3551) - QVAC-22534
  Feature/ltx lora

## [0.19.0] - 2026-08-12

This release adds ABot-World: a causal, interactive world model
(Wan2.2-TI2V-5B derivative) that generates video block-by-block under live
keyboard input. Worlds are created natively from a prompt and a first-frame
image, then walked in real time — the package's first interactive
(non-batch) generation surface.

### Added

#### ABot-World interactive walk sessions

- New `@qvac/diffusion-cpp/world` entry point (`WorldStableDiffusion`):
  `load()` / `step(keys)` / `unload()` sessions that stream decoded PNG or
  JPEG frames per generated block. `kvCache` enables the per-layer history
  KV cache (~3.7x fewer frame passes per block, the main speed knob),
  `frameJpegQuality` selects a lightweight JPEG transport for remote
  streaming, and a cancelled step rejects with the typed
  `Diffusion/Cancelled` error at block granularity.
- Native scene creation via `createScene()`: umT5-XXL encodes the prompt and
  the Wan2.2 VAE encodes the first-frame image into a loadable scene pack,
  entirely on-device — no offline extraction tooling.
- `ActionFlag` named bits for the walk action mask, exported from both the
  JS layer (`world.step(ActionFlag.W | ActionFlag.L)`) and the native layer,
  and pinned against `KEY_ORDER` by tests on both sides.
- Walk-session config is parsed through a validated handler map like every
  other model in the package: numeric booleans (`kvCache: 1`) parse
  correctly and invalid values throw typed `InvalidArgument` errors instead
  of failing silently.
- Browser demo `examples/world-walk-server.js` (`npm run walk:world`):
  generate a world from an uploaded image and walk it with WASD/IJKL over a
  paced MJPEG stream, locally or over an SSH tunnel. A full guide lives in
  `docs/abot-world.md` — P2P registry model acquisition, hardware
  requirements, performance versus the PyTorch reference, and
  troubleshooting.
- The four-model set (DiT Q8_0, taehv, umT5-XXL Q8_0, Wan2.2 VAE) is
  published in the QVAC P2P model registry (tag `abot-world`); the
  integration lanes provision it from there in CI.

### Changed

- `stable-diffusion-cpp` engine floor raised to `2026-07-03#6`, which ships
  the ABot session C API and the masked-attention formulation compatible
  with the registry ggml's CUDA kernels.
- Removed the package-local `ggml` overlay port and the `overlay-ports`
  entry in `vcpkg-configuration.json`: registry ggml `2026-07-03#4` now
  builds with position-independent code (Linux CUDA `.bare` linking), so
  `ggml` and `stable-diffusion-cpp` resolve purely from
  `tetherto/qvac-registry-vcpkg`.

### Pull Requests

- [#3352](https://github.com/tetherto/qvac/pull/3352) - QVAC-21981
  feat[api]: ABot-World interactive world sessions (walk + native scene
  creation)
- [#3793](https://github.com/tetherto/qvac/pull/3793) - QVAC-21981 fix:
  drop the ggml overlay port, resolve builds purely from the registry

## [0.18.0] - 2026-08-06

### Changed

- Align `@qvac/infer-base` and `qvac-lib-inference-addon-cpp` dependency floors
  with the shared addon runtime validated across the live addon consumer set.

### Pull Requests

- [#3567](https://github.com/tetherto/qvac/pull/3567) - QVAC-18397 chore[notask]:
  test addon-cpp 1.3.3 across consumers

## [0.17.0] - 2026-07-23

This release adds the validated Wan 2.2 TI2V-5B Turbo Q5_K_S workflow for
high-quality text-to-video generation.

### Features

#### Wan 2.2 Turbo text-to-video workflow

The package now provides a pinned downloader, manifest entries, runnable
example, and opt-in smoke coverage for the community-distilled TI2V-5B Turbo
Q5_K_S GGUF. The example uses the validated espresso product-film prompt with
1280×704 output, 121 frames at 24 fps, four denoising steps, and CFG 1.

#### Model-derived video validation

Wan 2.2 TI2V models now derive their 32-pixel spatial alignment from GGUF
tensor descriptors at load time. Renaming a checkpoint can no longer bypass
the native constraint, while Wan 2.1 retains its 16-pixel grid.

### Fixed

- Wan 2.2 A14B progress reporting now treats a `high_noise_steps: -1` request
  with `moe_boundary: 0` as a single denoising sequence, preventing VAE
  progress from being classified as a second sampler phase.
- The native `high_noise_steps` sentinel is preserved for A14B
  `moe_boundary`-based routing.

### Pull Requests

- [#3415](https://github.com/tetherto/qvac/pull/3415) - QVAC-22493 feat(diffusion-cpp): focus Wan 2.2 on Turbo Q5

## [0.16.0] - 2026-07-23

This release makes TypeScript the source of truth for the diffusion runtime
wrappers and their public declarations. It also strengthens performance
regression coverage for the per-phase generation metrics introduced in 0.15.0.

### Changed

#### TypeScript-generated runtime wrappers and declarations

The image, video, native-addon, and logging wrappers are now authored in
TypeScript, with published JavaScript and declaration files generated during
builds and packaging. CommonJS and ESM exports remain compatible, while strict
type checking, linting, and generated-output validation reduce the risk of
runtime behavior drifting from the public types.

#### Per-phase timing regression coverage

Integration performance reports now capture `conditionerMs`, `denoiseMs`,
`vaeMs`, `postProcessMs`, and `stepsPerSecond` across image and img2img flows.
The tests verify phase totals and throughput consistency, and mobile CI now
surfaces these metrics from iOS artifacts and multi-device Android runs.

### Pull Requests

- [#3341](https://github.com/tetherto/qvac/pull/3341) - QVAC-22469 test: profile diffusion per-phase runtime stats in integration tests
- [#3350](https://github.com/tetherto/qvac/pull/3350) - QVAC-22462 mod: migrate diffusion-cpp to TypeScript

## [0.15.1] - 2026-07-17

### Fixed

- Bumped the `stable-diffusion-cpp` vcpkg dependency to `2026-07-03#5`: the
  Wan VAE temporal upsample now matches the reference first-chunk "Rep"
  semantics (`time_conv` runs with causal zero padding on the first latent
  chunk, the first doubled frame is trimmed, and the temporal feat cache is
  seeded). This restores Wan2.2 VAE decode parity with the PyTorch reference
  (cosine 1.000000 / 79 dB PSNR, previously 0.9959 / 27 dB — visually
  near-identical but numerically wrong on the first frames). Encode and
  TAEHV paths are unaffected.

## [0.15.0] - 2026-07-16

This release adds an exhaustive per-phase timing breakdown to image and video
generation runtime statistics.

### Features

- `RuntimeStats` and `VideoRuntimeStats` now report `conditionerMs`,
  `denoiseMs`, `vaeMs`, `postProcessMs`, and `stepsPerSecond`.
- The phase timings account for the full generation duration:
  `conditionerMs + denoiseMs + vaeMs + postProcessMs == generationMs`.
- Timing boundaries distinguish the text-conditioning, denoising, VAE decode,
  and post-processing work for image and video jobs. Single-step runs report
  `denoiseMs` and `stepsPerSecond` as `0`.

## [0.14.1] - 2026-07-14

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.4` (JsLogger concurrent-env ownership hardening fix, QVAC-21544 follow-up).

## [0.14.0] - 2026-07-13

This release adds Ideogram 4 text-to-image support with split unconditional (CFG) diffusion weights, Qwen3-VL text encoding, and structured caption conditioning. It also includes critical review fixes: explicit CFG enforcement, correct FP8 weight_scale ordering for Ideogram linear layers, and registry-first build resolution that removes local port overlays.

### Features

#### Ideogram 4 text-to-image generation

The diffusion addon now supports Ideogram 4 end-to-end, wiring the split unconditional (CFG) diffusion model through a new `uncondDiffusionModelPath` field in both the JavaScript API and native C++ config. Structured JSON caption conditioning with explicit bounding boxes is required for reliable image quality; plain-text prompts yield degenerate outputs and model placeholder ("Image blocked by safety filter") fallbacks.

`ImgStableDiffusion` accepts a new `uncondModel` file key, `index.d.ts` documents the Qwen3-VL text encoder for Ideogram, and the `examples/generate-ideogram-coffee.js` and `examples/generate-ideogram-tcg.js` scripts demonstrate photoreal and card-game art styles with structured captions.

#### Ideogram CFG enforcement and correctness

- **CFG model requirement**: Ideogram generation now explicitly fails (returns `null` instead of silently falling back to conditional weights) if classifier-free guidance is requested but the unconditional diffusion model was not successfully loaded.
- **Weight-scale ordering fix**: Ideogram's FP8 `weight_scale` tensors are now applied with the correct computation order: `(x @ W) * weight_scale + b` instead of `(x @ W + b) * weight_scale`. This is critical for official FP8-with-scale checkpoints.

### Changed

- The diffusion-cpp addon now resolves `stable-diffusion-cpp@2026-07-03#4` directly from the qvac-registry-vcpkg instead of a package-local overlay port (PR qvac-registry-vcpkg#242).
- Parameter lifecycle management restored for reusable contexts: `free_params_immediately`, `offload_params_to_cpu`, `keep_clip_on_cpu`, and `keep_vae_on_cpu` are now properly mapped to `sd_ctx_params_t`, fixing crashes during model cancel/reuse sequences.
- Video loading now passes the required `uncondDiffusionModelPath` parameter to prevent addon validation errors (related to Ideogram support).

### Fixed

- Mobile integration tests now include explicit model download URL fallbacks, ensuring tests can fetch models when the test manifest is not bundled into the Device Farm app.
- Mobile Device Farm test parameters (image sizes, generation steps) optimized to fit within 15-minute execution budget without sacrificing desktop test fidelity.
- `vae_decode_only` config flag added to explicitly disable VAE decoder-only mode, allowing img2img/fusion/hires image-to-image workflows that require the VAE encoder.
- Upstream `sd_ctx_params_t` API refactoring ported: dropped removed fields (`vae_decode_only`, `free_params_immediately`, `keep_clip_on_cpu`, `keep_vae_on_cpu`) and added `params_backend` for explicit parameter placement intent.

### Pull Requests

- [#3147](https://github.com/tetherto/qvac/pull/3147) - feat(diffusion-cpp): add Ideogram 4 support
- [qvac-ext-stable-diffusion.cpp#19](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/19) - Ideogram 4 wiring + uncondDiffusionModelPath field
- [qvac-ext-stable-diffusion.cpp#20](https://github.com/tetherto/qvac-ext-stable-diffusion.cpp/pull/20) - Ideogram review fixes (weight_scale ordering, CFG enforcement, parameter staging)
- [qvac-registry-vcpkg#242](https://github.com/tetherto/qvac-registry-vcpkg/pull/242) - stable-diffusion-cpp 2026-07-03#4 publish

## [0.13.3] - 2026-07-06

### Fixed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.3` (JsLogger teardown / re-`setLogger` crash fix, QVAC-21544, tetherto/qvac#2932).

## [0.13.2] - 2026-07-06

This release exposes a `main-gpu` config for image generation, giving callers the same GPU-pinning control the LLM path already has. On multi-GPU hosts, diffusion previously fell back to whatever device the backend picked.

### Features

#### Pin the GPU for image generation via `main-gpu`

`SdConfig` now accepts a `main-gpu` key (`number | 'integrated' | 'dedicated'`) that selects which GPU to use when `device` is `'gpu'`. Pass a device index, `'integrated'`, or `'dedicated'` (the discrete GPU with the most VRAM); omit it to let the backend choose the first enumerated device.

The value is resolved against the addon's own ggml device enumeration, so the selected device cannot desync from the list the backend actually uses. Resolution is pinned deterministically through the stable-diffusion `sd_ctx_params_t.backend` C API rather than any process-wide environment mutation.

### Changed

- When an explicit `main-gpu` request cannot be satisfied (e.g. `'integrated'` on a host with no integrated GPU, `'dedicated'` with no discrete GPU, or an out-of-range index), the addon now falls back to CPU instead of silently substituting a different GPU. An unset `main-gpu` is unchanged and keeps the backend default (first enumerated device).
- `main-gpu` is ignored when `device` is `'cpu'`, and rejected with an `InvalidArgument` error on mobile (Android/iOS), which are single-GPU devices.

## Pull Requests

- [#2936](https://github.com/tetherto/qvac/pull/2936) - QVAC-20811 fix[api]: expose main-gpu config for image generation

## [0.13.1] - 2026-07-05

This release restores the diffusion-cpp npm publish path after the LTX dependency update made the native prebuild package too large. The addon now consumes slimmed `stable-diffusion-cpp` and `ggml` registry ports that remove unused tokenizer and Vulkan shader payloads while preserving the supported LTX, FLUX, SD3, and Wan model paths.

### Changed

- `stable-diffusion-cpp` now resolves to `2026-07-03#2`, which depends on the matching slim `ggml` port revision.
- The diffusion-cpp vcpkg registry baseline is restored to the pre-LTX value while the package explicitly opts into the bumped `stable-diffusion-cpp` port revision.

### Fixed

#### Keep LTX prebuilds under the npm package size limit

The native dependency stack no longer embeds unused Gemma2/GPT-OSS tokenizer vocab assets, desktop Adreno/TBQ/PQ/TQ1/TQ2/MXFP4/NVFP4 Vulkan shader payloads, or Vulkan training/backward/loss shader payloads into every diffusion-cpp prebuild. This reduces the packaged native binary footprint and should allow the `@qvac/diffusion-cpp` package to publish successfully again.

#### Reduce LTX smoke-test memory pressure

The LTX integration smoke test now uses a smaller text-encoder configuration so CI can exercise the slim dependency stack without exceeding Metal memory on M4 runners.

## Pull Requests

- [#3058](https://github.com/tetherto/qvac/pull/3058) - chore(diffusion-cpp): reduce package size

## [0.13.0] - 2026-07-03

This release adds LTX-2 text-to-video support alongside the existing Wan video path. LTX-2 jobs can now generate synchronized video and audio through the diffusion addon, with model-aware validation and documentation for the additional runtime files required by the LTX engine.

### Features

#### LTX-2 video and audio generation

`VideoStableDiffusion` now accepts the LTX-2 companion files needed for text-to-video with audio: a Gemma text encoder through `files.llm`, an audio VAE through `files.audioVae`, and embedding connector weights through `files.embeddingsConnectors`. When the native engine returns audio, the addon muxes the generated PCM stream into the output AVI and reports `hasAudio` and `audioSampleRate` in video runtime stats.

#### Model-aware video validation

The JavaScript and native validation layers now distinguish Wan from LTX-2 video jobs. Wan keeps its existing 16-aligned dimension and `4*k+1` frame-count rules, while LTX-2 requires 32-aligned dimensions and `8*k+1` frame counts, up to 257 frames. The new `temporal_tiling` option is forwarded to the LTX-2 video VAE decode path to reduce peak memory pressure.

#### LTX examples and integration coverage

The package now includes `examples/generate-video-ltx.js`, `scripts/download-model-ltx.sh`, the `npm run generate:ltx` and `npm run test:ltx` scripts, and an LTX-2 integration smoke test that can download or reuse local model weights.

### Changed

- The diffusion addon now consumes LTX-capable `ggml` and `stable-diffusion-cpp` vcpkg registry ports rather than package-local overlay ports.
- `video.d.ts` documents the LTX-only file inputs, validation rules, audio stats, and progress behavior.

## Pull Requests

- [#2518](https://github.com/tetherto/qvac/pull/2518) - QVAC-19914 feat(diffusion-cpp): LTX-2 video + audio support in the addon

## [0.12.1] - 2026-07-01

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.2` (self-pin fix for safe `Worklet.terminate()` on Android).

## [0.12.0] - 2026-06-22

Windows prebuilds now ship without a dependency on the MSVC redistributable.
Addons link the static Visual C++ runtime (`/MT`) via shared
`vcpkg-overlays/triplets/{x64,arm64}-windows.cmake`, and CMake no longer links
`msvcrt.lib`, which had forced dynamic CRT imports. Per-package vcpkg overlays
were consolidated into the monorepo `vcpkg-overlays/` tree. No public API change.

### Changed

- Windows `.bare` prebuilds no longer import `vcruntime140.dll`, `msvcp140.dll`,
  or UCRT DLLs; CI verifies this with `dumpbin` on every Windows prebuild.

## Pull Requests

- [#2722](https://github.com/tetherto/qvac/pull/2722) - QVAC-21100: Switch to static C/C++ windows runtimes

## [0.11.2] - 2026-06-05

This release restores caller control over where the diffusion text-conditioning path runs on macOS. It removes an Apple-specific override that forced the CLIP/text encoder path onto CPU.

### Bug Fixes

#### Honor `clip_on_cpu` on macOS

macOS builds no longer force `keep_clip_on_cpu` to `true` during `SdModel::load()`. The addon now forwards `config_.keepClipOnCpu` on all platforms, so callers can keep the text-conditioning path on the configured backend unless they explicitly opt into CPU placement with `clip_on_cpu`.

## [0.11.1] - 2026-06-02

### Changed

- Bumped the `qvac-lib-inference-addon-cpp` vcpkg dependency to `1.2.1`.

## [0.11.0]

### Changed

- Consume `stable-diffusion-cpp@2026-03-01#6` from `tetherto/qvac-registry-vcpkg`, which pins the merge commit of qvac-ext-stable-diffusion.cpp#10 (bypass spatial VAE tiling for Wan 2.1 I2V video encode/decode).
- Remove the temporary package-local `stable-diffusion-cpp` vcpkg overlay port (and its `overlay-ports` entry); the addon now resolves the Wan I2V VAE-tiling fix from the registry.

### Fixed

#### Restore root `VideoStableDiffusion` export

`VideoStableDiffusion` was dropped from the package root (`index.js`) when the Wan 2.1 I2V bindings were ported, leaving `require('@qvac/diffusion-cpp').VideoStableDiffusion` `undefined` even though `index.d.ts` still declared it as a named export. Re-export it from the barrel so the root named export matches the type declarations. The subpath entry point (`@qvac/diffusion-cpp/video`) was unaffected and continues to work.

#### Make the video dimension contract consistent (16-aligned end-to-end)

The JS wrapper validated video `width`/`height` as multiples of 16 (Wan's spatial-compression requirement) while the native C++ video handler still enforced multiples of 8 and the TypeScript docs still described 8. A caller could pass dimensions the types/native layer accepted but `VideoStableDiffusion.run()` rejected, and 8-but-not-16 dims could snap inside the addon and trip the `init_image` vs video dimension assertion. The C++ `width`/`height` handlers and `video.d.ts` now both require multiples of 16, matching the JS wrapper.

#### Harden video parameter validation

- `requireRange` now rejects non-finite values (NaN/Inf) before the range comparison, so direct C++ callers can no longer slip `NaN` past min/max checks.
- Video `seed` now uses `requireInt64` (matching the image path) instead of `static_cast<int64_t>(requireNum(...))`, so fractional/out-of-safe-range seeds are rejected rather than silently truncated.
- All four diffusion cancellation sites now throw the typed `Diffusion/Cancelled` error via `makeCancelledError()`, so callers see one consistent cancellation shape.

#### Documentation accuracy

- `video.d.ts` now states that an `img2vid` job without `files.clipVision` throws from `run()` (matching the implementation), rather than only "warning loudly".
- The `SdCtxConfig` preview-callback comment now reflects that the preview options are parsed/validated but not yet wired (no `sd_set_preview_callback()` call), instead of claiming they are forwarded to JS.

## [0.10.0] - 2026-05-25

### Changed

- Consume `stable-diffusion-cpp@2026-03-01#5` from `tetherto/qvac-registry-vcpkg` after sd.cpp PR #6 and registry PR #166, which add generic GGML ESRGAN upscaler backend init with device and preference APIs.
- Remove the temporary package-local `stable-diffusion-cpp` vcpkg overlay port; the addon now resolves the port from the registry.

### Added

- Report `backendDevice` in ESRGAN upscaler runtime stats after load, reflecting the backend stable-diffusion.cpp selected for the upscaler context.

### Fixed

- On Android, ESRGAN `gpu` / `auto` config now falls back to CPU to avoid the unstable mobile GPU/OpenCL upscaler path.

## [0.9.1] - 2026-05-25

### Fixed

#### Correct `SdVideoFrames` construction after `generate_video`

`processVideo()` previously constructed `SdVideoFrames` in the same expression as the `generate_video()` call, passing `numFramesOut` before the library had written the out-parameter. Because C++ does not define evaluation order across function arguments, the RAII wrapper could capture a stale frame count (typically zero), leading to incorrect cleanup or empty output even when frames were produced. The call is now split: `generate_video()` runs first, then `SdVideoFrames` is built from the returned pointer and the updated `numFramesOut` value.

## [0.9.0] - 2026-05-21

### Changed

- Consume merged registry ports for `ggml@2026-01-30#8` and `stable-diffusion-cpp@2026-03-01#4`, which include the merged Flux RoPE, Q/K/V unpacking, and direct Metal conv2d optimizations.
- Removed the package-local `ggml` and `stable-diffusion-cpp` vcpkg overlay ports now that both pins are available from `tetherto/qvac-registry-vcpkg`.

## [0.8.0] - 2026-05-16

### Added

#### Wan video generation API (`VideoStableDiffusion`)

New named export `VideoStableDiffusion` (entry point: `@qvac/diffusion-cpp/video`) sits alongside `ImgStableDiffusion` and wraps the same native addon for Wan 2.1 / Wan 2.2 video models. Public surface mirrors the image API — `load()` / `run(params)` / `cancel()` / `unload()` / `getState()` — and `run()` returns a `QvacResponse` whose `onUpdate(data)` stream carries JSON progress ticks during denoising and a single final `Uint8Array` containing an MJPG AVI buffer.

```js
const VideoStableDiffusion = require('@qvac/diffusion-cpp/video')

const model = new VideoStableDiffusion({
  files: {
    model: '/models/wan2.1_t2v_1.3B_fp16.safetensors',
    t5Xxl: '/models/umt5_xxl_fp16.safetensors',
    vae:   '/models/wan_2.1_vae.safetensors'
  },
  config: { threads: 4, device: 'gpu', diffusion_fa: true, vae_tiling: true }
})

await model.load()
const response = await model.run({
  mode: 'txt2vid',
  prompt: 'a coastal breeze pushes through tall grass at dawn',
  video_frames: 33, fps: 16, steps: 30, cfg_scale: 6.0, flow_shift: 3.0, seed: 42
})
```

#### Two video modes: `txt2vid`, `img2vid`

`run()` requires an explicit `mode` (no auto-detect):

- `txt2vid` — pure text-to-video; rejects `init_image`.
- `img2vid` — animate a single first frame; requires `init_image` (PNG/JPEG bytes).

Each mode enforces its own invariants twice — once in the JS wrapper and again in C++ `SdModel::processVideo()` — so misuse fails fast with a typed error instead of crashing native code.

#### Wan 2.2 mixture-of-experts support

`files.highNoiseDiffusionModel` opts into Wan 2.2's two-expert layout. The runtime split is governed by `moe_boundary` (`[0, 1]`), and the high-noise expert has its own knobs that are simply ignored on single-expert (Wan 2.1) models:

- `high_noise_steps`
- `high_noise_sampler`
- `high_noise_scheduler`
- `high_noise_cfg_scale`
- `high_noise_flow_shift`

#### Wan-specific generation parameters

- `video_frames` — must be `4·k + 1` with `k ≥ 1` (5, 9, 13, …, 33); default 33 (~2 s @ 16 fps).
- `fps` — AVI framerate metadata, `(0, 120]`; default 16.
- `flow_shift` — flow-matching noise schedule shift. Sentinel `0` (default) falls through to the ctx-level `SdConfig.flow_shift`; pass `> 0` to override per-job. Wan 2.1 T2V 1.3B sweet spot is `3.0` (higher values flatten the motion trajectory).
- `width` / `height` — multiples of 8, default `480 × 832` (phone-portrait). Wan 2.1 T2V 1.3B handles both portrait and landscape.
- `strength` — img2vid denoise strength `[0, 1]`.
- `vace_strength` — VACE control-frame guidance strength `[0, 1]`.
- `control_frames` — optional array of `Uint8Array` PNG/JPEG frames for VACE guidance.

#### Streaming MJPG AVI muxer (native)

The C++ side now ships an AVI Type-1 (MJPG) writer (`addon/src/codecs/AviWriter.{h,cpp}`) that streams encoded frames into a self-contained AVI buffer with valid RIFF / `LIST hdrl` / `idx1` chunks, overflow-safe size accounting, and clamped fps metadata. Output is delivered as a single `Uint8Array` on the response stream — no temp files.

#### Per-instance video runtime stats

When `opts.stats` is `true`, the response emits a `stats` event with the new `VideoRuntimeStats` shape: `totalVideos`, `totalVideoFrames`, `videoFrames`, `fps`, and the last job's `width` / `height` / `seed` / `generationMs`, in addition to the cumulative image-pipeline counters.

#### npm scripts and examples

New npm scripts:

- `generate:video` → `examples/generate-video-wan.js`
- `generate:img2vid` → `examples/img2vid-wan.js`
Each example streams progress ticks to stdout as a progress bar and writes a `.avi` to `output/`.

#### Refactored download scripts

All `scripts/download-model-*.sh` helpers now share a single retry/resume utility (`scripts/dl-functions.sh`) with skip-if-exists, transient-error retry (5 attempts), partial-resume (`curl -C -`), and cleanup-on-failure. New entry point `scripts/download-model-wan.sh` fetches the full Wan 2.1 T2V 1.3B bundle (diffusion model + Wan VAE + UMT5-XXL text encoder, ~8.3 GB total) from `Comfy-Org/Wan_2.1_ComfyUI_repackaged`.

#### Test coverage

- JS integration: `test/integration/generate-video-wan.test.js` — end-to-end Wan generation across both modes plus AVI validation.
- JS unit: `test/unit/video-validation.test.js` — ~800 lines covering every documented input invariant (mode gating, frame-count law, dimension multiples, image-buffer typing, fps range, MoE param routing).
- C++ unit: `test_avi_writer.cpp`, `test_sd_ctx_handlers.cpp`, `test_sd_vid_gen_handlers.cpp`, `test_sd_video_frames.cpp`, `test_wan_video.cpp` — AVI muxer corner cases, ctx parser, video-gen parameter parser, frame helpers, full Wan dispatch path including img2vid input validation.

### Changed

- Examples (`generate-image*.js`, `img2img-flux2*.js`, `quickstart.js`, `load-model.js`, `runtime-stats-sd2.js`, `lora-bridge.test.js`, `model-loading.test.js`) now pass absolute model paths and enable `diffusion_fa: true` where appropriate, matching the 0.3.0-era constructor contract.
- Native C++ headers migrated from `qvac-lib-inference-addon-cpp/` to `inference-addon-cpp/` to match the monorepo simplification landed in #1860; cmake config artifact renamed in the same drop.
- Dropped the in-tree ggml vcpkg overlay now that `tetherto/qvac-ext-ggml@2026-01-30#7` is served from the merged registry — builds pick it up via `vcpkg-configuration.json` instead. The follow-up `0.8.1` release removes the remaining temporary diffusion overlays after the Flux optimization ports were merged.
- `NOTICE` regenerated to cover the new third-party surface introduced by the video pipeline.
- C++ image-codec call sites aligned with the shared `inference-addon-cpp` codec helpers.

### Removed

- `'flux_flow'` prediction type removed from the public API (`PredictionType`, JS validator, C++ handler, error messages, and C++ unit tests). Use `'flux2_flow'` for FLUX.2 models. Callers passing `'flux_flow'` will now receive an `InvalidArgument` error from the C++ layer.
- SD1.x references removed across all documentation (README, `index.d.ts` JSDoc, `docs/architecture.md`) and internal C++ source (`SdCtxHandlers.hpp`, `SdGenHandlers.hpp`, `SdGenHandlers.cpp`, `SdModel.hpp`, `SdModel.cpp`, `AddonJs.hpp`). SD1.x models are not supported; the references were misleading. Supported families remain SD2.x, SDXL, SD3, and FLUX.2 [klein].

### Fixed

- FLUX2 img2img OOM on large input images: `_fillDimsFromImage` in `addon.js` was copying the input image's pixel dimensions as the output resolution for any axis the caller omitted, causing allocations proportional to the input image (e.g. ~288 GB for a 2252×4000 photo). `index.js` now defaults each missing axis to 1024 for both single-ref (`init_image`) and fusion (`init_images`) FLUX img2img paths.
- FLUX2 img2img OOM during diffusion: `SdCtxConfig::diffusionFlashAttn` (JS: `diffusion_fa`) now defaults to `true`. Without flash attention, FLUX2 materialises the full Q·Kᵀ joint-attention matrix in VRAM (~288 GB for a 1024×1024 output on Vulkan). The default is safe for all model families: `ggml_ext_attention_ext` falls back to standard attention via `ggml_backend_supports_op` on backends that don't support `ggml_flash_attn_ext`, so SD2.x/SDXL/SD3 callers are unaffected. Callers who need to opt out can pass `diffusion_fa: false` in the config.
- `img2img-flux2.js` and `img2img-flux2-f16.js`: add explicit `diffusion_fa: true` (now the addon default, kept for clarity) and `width: 1024, height: 1024` to `run()` params so examples work with any input image regardless of its dimensions. `generate-image-flux2-i2i.test.js` gains the same `diffusion_fa: true` flag to prevent OOM on GPU runners.
- Generation now throws `StatusError` when the addon produces zero output images (previously silently completed with an empty result). The most common cause is a VAE decode failure.
- Remove `if (gen.width == 512 && gen.height == 512)` block from `SdModel.cpp`. This block overrode output dimensions with the input image's pixel size whenever both axes equalled 512. JS callers relying on the 1024-pixel JS-side defaults were unaffected, but JS callers explicitly requesting `width: 512, height: 512` — and **direct C++ callers** that relied on this block for dimension auto-detection — now receive a fixed 512×512 output instead of one scaled to the input image.
- `addonLogging` no longer eager-requires the native binding at import time, so consumers can import the helper from packaging contexts where the addon binary isn't yet resolvable.
- Video-job input validation hardened: `init_image` dimensions are checked against the requested `width` / `height` before any native work, and unsupported `lora` on video jobs is rejected with a typed error instead of being silently ignored.
- Native int parsing for video parameters now rejects NaN / Inf, negative counts, and non-finite floats at the handler boundary; matching JS guards in `validateVideoFrames` were tightened.
- AVI buffer assembly checks for 32-bit size overflow at every chunk and aborts with an error rather than emitting a truncated file.
- Cancel semantics on video jobs: cancelling a job mid-denoise now releases the native context cleanly and a subsequent `run()` starts from a clean state, with no stale stop flag leaking across jobs.
- ESRGAN weights path is now threaded through `createInstance` for video contexts too (video jobs themselves do not upscale; the addon receives an empty string when omitted, preserving parity with the image ctx).

### Pull Requests

- [#1837](https://github.com/tetherto/qvac/pull/1837) — QVAC-17989 post-generation ESRGAN upscale
- [#1860](https://github.com/tetherto/qvac/pull/1860) — QVAC-16441 monorepo path simplification (header / package rename)
- [#1901](https://github.com/tetherto/qvac/pull/1901) — QVAC-17990 standalone ESRGAN upscaler API
- [#1955](https://github.com/tetherto/qvac/pull/1955) — regenerate diffusion-cpp `NOTICE`
- [#1959](https://github.com/tetherto/qvac/pull/1959) — rename `inference-addon-cppConfig.cmake.in`
- [#1960](https://github.com/tetherto/qvac/pull/1960) — rename `qvac-lib-inference-addon-cpp/` → `inference-addon-cpp/` include path

## [0.7.0] - 2026-05-06

### Added

- Standalone ESRGAN upscaler API via named export `EsrganUpscaler` for upscaling existing PNG/JPEG images without loading a diffusion model
- End-to-end ESRGAN integration coverage for both post-generation upscale and standalone upscale output dimensions

### Changed

- Native log routing is no longer connected/released per instance; configure process-global native C++ logs through `addonLogging.setLogger()` for coexistence safety

## [0.6.0] - 2026-05-01

### Added

- Post-generation ESRGAN upscale support via `files.esrgan` and `run({ upscale: true })` / `run({ upscale: { repeats } })`
- ESRGAN upscaler configuration for tile size, direct convolution, CPU parameter offload, and thread count
- JS integration coverage for the ESRGAN upscale public API guard and forwarding path
- Example script for SD2.1 generation followed by ESRGAN upscale (`examples/generate-image-esrgan-upscale.js`)

## [0.5.0] - 2026-04-21

### Added

- **FLUX.2 multi-reference fusion** (`init_images` parameter) — blend multiple reference images into a single output via in-context conditioning with RoPE-separated latent tokens
- `@imageN` tag support in prompts for semantic anchoring of reference images (FLUX.2-klein + Qwen3 text encoder)
- Fusion-specific parameters: `increase_ref_index` (default `false` — refs share one RoPE slot and blend via attention; recommended for FLUX.2-klein) and `auto_resize_ref_image` (default `true`) for fine-grained control over multi-ref conditioning
- Comprehensive integration tests for FLUX.2 multi-reference fusion — both "injective" (spatial composition, `generate-image-flux2-fusion.test.js`) and "surjective" (face morphing / feature averaging, `generate-image-flux2-fusion-surjective.test.js`) scenarios
- Example script demonstrating fusion workflow with two scientists (`examples/generate-fusion.js`)
- Detailed README section on multi-reference fusion, `@imageN` tags, and best practices
- Claude Shannon test image under `assets/` (Bell Labs / Wikimedia Commons, CC BY-SA) alongside the existing von Neumann image, with a credits section documenting both sources and licenses

### Changed

- Input validation for fusion parameters: strict type checking for `init_images` (non-empty array of `Uint8Array`), mutual exclusion against `init_image`, FLUX.2-only gating for `init_images` / `increase_ref_index` / `auto_resize_ref_image`, and dimension alignment checks (width/height multiples of 8)
- Consolidated fusion examples: removed `generate-stepbrothers.js` and `multi-ref-flux2.js`, updated `generate-fusion.js` to a minimal two-scientist demo
- `.gitignore` refined to ignore generated `*.png` at package root while preserving tracked images under `assets/**`

### Removed

- `scripts/download-flux2-small-decoder.sh` (unused)
- `scripts/multi-ref-flux2-anime.sh` (superseded by `examples/generate-fusion.js`)

## [0.4.0] - 2026-04-21

### Added

- LoRA support to diffusion generation via `run({ lora })`, forwarding a LoRA adapter path through the JS bridge and native addon into stable-diffusion.cpp's `sd_img_gen_params_t.loras` runtime path
- Real LoRA integration test that downloads a compatible SD2.1 LoRA adapter, runs image generation with it, and verifies a valid PNG output is produced

## [0.3.0] - 2026-04-15

This release migrates the diffusion addon off `BaseInference` inheritance and onto the composable `createJobHandler` + `exclusiveRunQueue` utilities from `@qvac/infer-base@^0.4.0`. The constructor signature is replaced with a single object whose `files` field carries absolute paths for every model component, mirroring the parallel embed and LLM addon refactors. This is a breaking change — every caller must update.

### Breaking Changes

#### Constructor signature: single object with `files` instead of `(args, config)`

`ImgStableDiffusion` now takes a single `{ files, config, logger?, opts? }` object. The old `diskPath` + `modelName` + per-component filename pattern is gone — callers pass absolute paths directly via `files`. Companion model fields are renamed (`clipLModel` → `clipL`, `clipGModel` → `clipG`, `t5XxlModel` → `t5Xxl`, `llmModel` → `llm`, `vaeModel` → `vae`).

```js
// BEFORE (≤ 0.2.x)
const model = new ImgStableDiffusion({
  diskPath: '/models',
  modelName: 'flux-2-klein-4b-Q8_0.gguf',
  llmModel: 'Qwen3-4B-Q4_K_M.gguf',
  vaeModel: 'flux2-vae.safetensors',
  logger: console
}, { threads: 8 })

// AFTER (0.3.0)
const model = new ImgStableDiffusion({
  files: {
    model: '/models/flux-2-klein-4b-Q8_0.gguf',
    llm:   '/models/Qwen3-4B-Q4_K_M.gguf',
    vae:   '/models/flux2-vae.safetensors'
  },
  config: { threads: 8 },
  logger: console,
  opts: { stats: true }
})
```

#### `BaseInference` inheritance removed

`ImgStableDiffusion` no longer extends `BaseInference`. The class composes `createJobHandler` and `exclusiveRunQueue` from `@qvac/infer-base@^0.4.0` directly. The public lifecycle (`load` / `run` / `cancel` / `unload` / `getState`) is unchanged in shape; only construction differs. Internal helpers like `_withExclusiveRun` and `_outputCallback` are removed.

#### Caller owns absolute paths — addon no longer joins `diskPath` + filename

Callers that previously relied on the addon to resolve `path.join(diskPath, filename)` must now do that resolution themselves before constructing the model.

#### `getState()` returns a narrower shape

`getState()` previously returned `{ configLoaded, weightsLoaded, destroyed }` (the three-field shape from `BaseInference`). It now returns `{ configLoaded }` only. The `weightsLoaded` and `destroyed` fields are gone — `weightsLoaded` collapsed into `configLoaded` because the refactored `load()` does both in one step, and `destroyed` is no longer tracked since `unload()` resets `configLoaded` and nulls the addon handle instead. Callers reading `state.weightsLoaded` or `state.destroyed` must switch to `state.configLoaded`.

#### Public methods removed from `ImgStableDiffusion`

`ImgStableDiffusion` previously exposed these methods via `BaseInference` inheritance, all of which are now gone:

- `downloadWeights(onDownloadProgress, opts)` — the diffusion addon never used the loader in practice, but the inherited method was still present on the public surface. It is removed along with the base class.
- `pause()` / `unpause()` / `stop()` — BaseInference job-lifecycle helpers. The refactor uses `createJobHandler` directly; use `cancel()` to terminate an in-flight generation.
- `status()` — replaced by `getState()` for the static readiness flag; per-job state is observed via the `QvacResponse` returned by `run()`.
- `destroy()` — folded into `unload()`, which now both releases native resources and nulls `this.addon`.
- `getApiDefinition()` — no longer exposed; consumers should import types from `index.d.ts`.

#### `cancel()` no longer accepts a `jobId`

`BaseInference.cancel(jobId)` took an optional `jobId` argument. The refactor's `cancel()` is parameterless — there is always at most one active generation per instance, owned by `createJobHandler`. Any caller passing a `jobId` will have it ignored; update call sites to `await model.cancel()`.

### Features

#### Constructor input validation

The constructor now throws `TypeError('files.model must be an absolute path string')` when `files.model` is missing or not a string, or `TypeError('files.model must be an absolute path (got: <value>)')` when supplied as a relative path. This produces a clear error for callers porting old code instead of a confusing `Cannot read properties of undefined`. The same validation applies to optional companion fields (`clipL`, `clipG`, `t5Xxl`, `llm`, `vae`) when supplied.

#### `run()`-before-`load()` guard

Calling `run()` before `load()` now throws `Error('Addon not initialized. Call load() first.')` instead of crashing in native code. Covered by a new regression test in `test/integration/api-behavior.test.js`.

#### `load()` is now idempotent when already loaded

A second `load()` call on an already-loaded instance is now a silent no-op instead of unloading and reloading. This aligns with the ReadyResource pattern used elsewhere in QVAC and prevents accidental double-loads from triggering expensive work. Callers that intentionally want to swap weights must call `unload()` first (which clears `configLoaded`) and then `load()` again.

#### Broader split-layout detection

`isSplitLayout` now also triggers when only `clipL` or `clipG` is supplied. This closes a footgun where a FLUX.1 caller passing `{ model, clipL, clipG, vae }` (without `t5Xxl`) would silently mis-route the diffusion model into the all-in-one `path` parameter and fail to load.

### Bug Fixes

#### `unload()` clears the addon reference

`unload()` now sets `this.addon = null` after `await this.addon.unload()`, so post-unload `cancel()` / `run()` calls hit the explicit `if (!this.addon)` guard rather than dereferencing a disposed native handle.

#### Unknown addon events no longer pollute the output stream

`_addonOutputCallback` previously had a fallthrough that pushed any non-error / non-image / non-stats event into `response.output` (including `null` and `undefined`). It now logs unknown events at debug level and does not feed them into the active response.

#### Crash-safe activation

If `addon.activate()` throws during `_load()` (for example a native init failure or a missing model file discovered late), the partially-initialized addon is now best-effort-unloaded, the native logger is released, and `this.addon` is reset to `null`. A subsequent `load()` call starts cleanly instead of leaking a zombie native instance.

#### `load()` is serialized through the exclusive run queue

`load()` is now routed through the same `exclusiveRunQueue` used by `run()` and `unload()`. Previously two overlapping `load()` calls on the same instance could both pass the `configLoaded` guard before it flipped to `true`, both allocate a native addon, and clobber `this.addon` — leaking one native handle. Concurrent `load()` on a single instance is now safe.

### Pull Requests

- [#1496](https://github.com/tetherto/qvac/pull/1496) - chore[bc]: diffusion addon interface refactor — remove BaseInference

## [0.2.0] - 2026-04-15

### Added

- FLUX.2 img2img support with in-context conditioning (`ref_images`) via `init_image` parameter
- JS-side input validation for `readImageDimensions()` with buffer-length guards for truncated PNG/JPEG
- Regression tests for FLUX img2img prediction guard and truncated image handling

### Changed

- FLUX img2img now requires explicit `prediction: 'flux2_flow'` in config to prevent silent fallback to SDEdit
- Updated `prediction` docstring to clarify auto-detection is insufficient for FLUX img2img
- Exported `readImageDimensions()` for testing and external use

### Fixed

- `readImageDimensions()` now safely handles truncated/corrupt PNG and JPEG buffers

## [0.1.3] - 2026-04-15

### Changed

- README, `index.d.ts`, and `index.js` JSDoc no longer claim FLUX.1 support for `clipLModel` and `t5XxlModel`. The addon exposes SDXL, SD3, and FLUX.2-klein only — FLUX.1 was never wired through the JS layer. The example model name in the constructor JSDoc is also corrected to `flux-2-klein-4b-Q8_0.gguf`.

## [0.1.2] - 2026-04-03

### Changed

- Updated inference-addon-cpp dependancy from 1.1.2 to 1.1.5
- Reason for the version update:
    - addon-cpp v1.1.2's cancelJob() unconditionally set the model's stop flag whenever a job existed, even if that job was only queued and never started processing. Since the queued job never entered process(), the flag was never consumed or reset.
    - In the diffusion addon, this meant that cancelling a request and then submitting a new one would cause the new request to abort instantly on entry — returning no results — because it inherited the stale stop flag from the previous cancel.

## [0.1.1] - 2026-04-02

### Fixed

- Handle absolute companion model paths in `_load()`. Absolute paths for `llmModel`, `vaeModel`, and other companion models were unconditionally joined with `diskPath`, producing doubled paths. Now uses `path.isAbsolute()` to pass absolute paths through unchanged (#1077)
- Correct type declarations and doc misalignments in `index.d.ts` and `index.js` (#1091)
- Fix race condition in integration test download utility (#1019)

### Changed

- Remove stale img2img references from docs (#1122)
- Update package.json URLs to monorepo (#1088)
- Remove overlay ports, build from vcpkg registry (#1066)
- Update dependencies with android-arm64 fix (#1095)

## [0.1.0] - 2026-03-19

### Added

#### Stable Diffusion inference addon

Initial release of the `@qvac/diffusion-cpp` native addon for image generation, supporting SD1.x, SD2.x, SDXL, SD3, and FLUX model families.

#### GPU acceleration

- Metal backend on macOS, iOS
- Vulkan backends on Windows, Linux, Android
- OpenCL backend on Android devices with Adreno GPU
- CPU fallback on all platforms

#### Android dynamic backend loading

Dynamic ggml backend loading (`GGML_BACKEND_DL`) on Android with `libqvac-diffusion-ggml-*` naming to avoid symbol conflicts with system-installed ggml libraries. CPU backends remain statically linked (`GGML_CPU_STATIC`) while GPU backends are loaded at runtime.

#### vcpkg-based build system

vcpkg overlay ports for `ggml` and `stable-diffusion-cpp` with clang override triplets for Linux and PIC static linking. Custom patches for runtime backend selection, abort callbacks, failure-path cleanup, and Android Vulkan diagnostics.
