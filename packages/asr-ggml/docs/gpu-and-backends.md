# GPU and backends

This page covers the GPU backends each platform gets, how each engine selects
a device, Core ML on Apple, and how the shared `@qvac/fabric` runtime supplies
the ggml backends.

## Contents

- [Backends by platform](#backends-by-platform)
- [Enabling the GPU](#enabling-the-gpu)
- [Parakeet backend selection](#parakeet-backend-selection)
- [Whisper GPU selection](#whisper-gpu-selection)
- [Backend library paths](#backend-library-paths)
- [Reported backend](#reported-backend)
- [CUDA](#cuda)
- [Core ML (Apple)](#core-ml-apple)
- [WebGPU and Hexagon](#webgpu-and-hexagon)
- [The `@qvac/fabric` runtime](#the-qvacfabric-runtime)

## Backends by platform

GPU backends come with the `@qvac/fabric` runtime; the addon has no backend
build option of its own and `speech-cpp` is built without backend features:

- **Linux / Windows** — Vulkan, plus CUDA on linux-x64, linux-arm64 and win32-x64, as runtime-loaded modules next to the runtime
- **Android** — Vulkan + OpenCL (Adreno) as dynamically-loaded `.so` backends shipped with `@qvac/fabric-android-arm64`
- **macOS / iOS** — Metal, linked into the runtime, plus the optional Parakeet
  [Core ML encoder sidecars](parakeet.md#core-ml-encoder-sidecars-apple)

## Enabling the GPU

Every engine defaults to CPU: whisper needs `contextParams.use_gpu: true`,
parakeet needs `parakeetConfig.useGPU: true` and moss-transcribe needs
`mossTranscribeConfig.useGPU: true`.

## Parakeet backend selection

For Parakeet, `parakeetConfig.backend` accepts the native selector unchanged:
`auto`, `cpu`, `cuda`, `vulkan`, `opencl`, `webgpu`, `metal`, or an
exact ggml device name such as `CUDA1` or `MTL0`. An explicit selector
overrides `useGPU` and fails at load if unavailable; it does not silently
retry on CPU. Omitted, empty and `auto` selectors preserve existing automatic
selection and fallback. A selector requires the corresponding backend to be
built and available on the host. `getBackendInfo()` reports the resolved
device. Use the same `backend` in
the Parakeet `assessFit` request. Core ML sidecars retain their existing
native routing; selecting a ggml device does not control Core ML placement.

## Whisper GPU selection

For Whisper GPU selection, set `contextParams['main-gpu']` (or the alias
`contextParams.main_gpu`) to a raw ggml registry index, an integer string,
`'dedicated'`, or `'integrated'` (class names are case-insensitive). With GPU
enabled and no explicit selector, dedicated GPUs are preferred. A class
selector is strict: if that class is unavailable, execution falls back to CPU.
An in-range numeric selector preserves its registry identity before backend
filtering; a CPU, excluded backend, or refused Adreno Vulkan slot falls back to
CPU without selecting another GPU. An out-of-range index logs a warning and
uses normal selection. The supported local families are Metal, CUDA, Vulkan,
and OpenCL; the existing Adreno OpenCL guard still applies.

`main-gpu` does not enable GPU execution by itself. `use_gpu: false` always
selects CPU. The legacy `contextParams.gpu_device` retains its existing
Whisper GPU/IGPU-ordinal meaning and Adreno guard. Combining it with either
new selector spelling, or supplying both new spellings, is rejected.

This selector currently applies to the Whisper engine.

## Backend library paths

Two paths matter on Android and Linux:

- **`backendsDir`** (in `whisperConfig` / `parakeetConfig`) — directory
  scanned, as given, for dynamically-loaded ggml backend libraries (CUDA,
  Vulkan, OpenCL, per-arch CPU variants). Unset uses the directory the
  `@qvac/fabric` runtime loads its own backends from
  (`prebuilds/<host>/qvac__fabric-<suffix>/` of the installed platform
  package, or next to the runtime in a `bare-link`ed app). Pass a path only
  when backend libraries ship somewhere else.
  No-op on Apple, where backends are linked into the runtime.
- **`openclCacheDir`** (parakeet) — persistent directory for ggml-opencl's
  compiled program-binary cache. Android-only; pass the host app's cache
  directory to avoid a cold `clBuildProgram` on every process start.

## Reported backend

`getBackendInfo()` reports the initialized backend — `backendName`, `backendId`
(see the `BackendId` enum), string `backendDevice`, `backendDescription`,
`encoderBackend`, `encoderOnCoreml` (Apple: whether the engine loaded a Core ML
encoder sidecar; see
[Core ML encoder sidecars](#core-ml-apple)), and
`modelType` (`'whisper'`, or the Parakeet family detected from the GGUF:
`'ctc'`, `'tdt'`, `'rnnt'`, `'eou'`, `'nemotron'`, `'sortformer'`,
`'nemotron-diarization'`, or `'moss-transcribe'`). Whisper
additionally reports
`gpuMemTotalMb` / `gpuMemFreeMb`. This differs from
`RuntimeStats.backendDevice`, which is the native numeric device-class code.

## CUDA

**CUDA (Linux / Windows on NVIDIA)** comes with the `@qvac/fabric` runtime on
linux-x64, linux-arm64 and win32-x64 as a runtime-loaded module (`.so` on
Linux, `.dll` on Windows), next to the per-arch CPU-variant and Vulkan
modules; only the CUDA module depends on the CUDA runtime. Engaging CUDA
requires the NVIDIA driver plus the CUDA 13 runtime libraries (cudart and
cuBLAS) resolvable at load time; hosts that cannot resolve them — including
CPU-only and non-NVIDIA machines — skip the module and fall back to Vulkan or
CPU instead of failing to load the addon. CUDA ships
*alongside* Vulkan rather than replacing it; ggml registers CUDA ahead of
Vulkan, so a `use_gpu` / `useGPU` request lands on CUDA when a supported
device is present and falls back to Vulkan otherwise. Every engine reports
the winner through `getBackendInfo()` as `backendId: 2` (`BackendId.CUDA`).

On x64 the CUDA module targets **compute capability 7.5 and newer**,
with native code for Turing (7.5 — RTX 20xx, GTX 16xx, T4), Ampere (8.0, 8.6),
Ada (8.9), Hopper (9.0) and Blackwell (12.0, 12.1). Anything newer JIT-compiles
from the bundled 8.0 PTX on first use, a one-off compile the driver caches. On
linux-arm64 the native set is Jetson Orin (8.7), Grace-Hopper (9.0) and
GB10 / DGX Spark (12.1), with discrete Ampere+ cards and newer parts covered
through the bundled 8.0 PTX. Volta and Pascal fall outside CUDA 13's support
entirely, so they have no code path here: the backend skips such devices at
registration and the addon falls back to Vulkan or CPU.

The addon takes no direct CUDA linkage — the CUDA module carries its own CUDA
`DT_NEEDED` entries, which is what makes the graceful fallback possible.

## Core ML (Apple)

The Apple `coreml` feature also enables Whisper's encoder, retaining native
fallback when a matching sidecar is absent. `encoderOnCoreml` comes from the
loaded native state; it does not assert that Apple selected the ANE for every
operation. MOSS reports both loaded-sidecar state and per-call routing.

Each engine guide lists its sidecars and their limits:
[Whisper](whisper.md#core-ml-encoder-sidecars-apple),
[Parakeet](parakeet.md#core-ml-encoder-sidecars-apple) and
[MOSS-Transcribe-Diarize](moss-transcribe.md#core-ml-encoder-sidecars-apple).

### Exiting during a Core ML load

A Core ML compile or load cannot be cancelled, and a process that exits while
one runs can crash inside Apple's frameworks. Parakeet and its diarizers load
their Core ML models on a worker of their own. Creating an instance arms that
engine's exit guard on the JS thread. When that thread is the process's main
thread, as in Bare or Node on the desktop, exit first waits for the running
Core ML job (at most 15 s on macOS and 2 s on iOS), then the process tears
down. Nothing more is needed there.

A host whose JS thread is not the main thread, such as a BareKit worklet in an
app, calls the static hook right before it exits:

```js
const drained = await ASRGgml.coremlShutdownForExit(5000)
```

It stops new Parakeet Core ML work for the rest of the process, then waits up
to `timeoutMs` for the job still running. It resolves to `true` when none is
running and `false` on timeout. `0` only stops new work. The hook is
terminal: later Parakeet Core ML loads in the process do not start, even after
the addon is reloaded, so never call it before an unload in a process that
goes on. Off Apple platforms it resolves to `true` at once.

## WebGPU and Hexagon

The addon has no WebGPU build option of its own, and the `@qvac/fabric`
runtime does not ship the Dawn WebGPU backend yet, so an explicit
`backend: 'webgpu'` is rejected as an unavailable backend. `BackendId.WebGPU`
is `5`. An unavailable explicit Parakeet/MOSS backend fails instead of silently
falling back. Hexagon is not included in JavaScript package builds.

## The `@qvac/fabric` runtime

The ggml runtime is the shared `@qvac/fabric` prebuild: the addon links it
dynamically (`DT_NEEDED qvac__fabric-<host>@0.bare`), ships no ggml of its
own, and shares one runtime in memory with every other fabric addon in the
process. Speech engines are compiled into each addon from the checksum-pinned `engines/speech` tree of [`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp) declared in
[`speech-source.json`](../../../cmake/qvac-addon/speech-source.json), using only
the headers shipped by `@qvac/fabric`. No speech or ggml vcpkg port is built. See
[`packages/fabric/INTEGRATION.md`](../../fabric/INTEGRATION.md).

Shared ggml logging belongs to Fabric. Speech initialization preserves its
callback; Whisper and Parakeet retain their engine-local log forwarding.
Explicit `backendsDir` overrides remain supported; an unset value uses Fabric.
