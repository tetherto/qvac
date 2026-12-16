# GPU and backends

This page covers the shared `@qvac/fabric` runtime the addon links, the GPU backends it ships per platform, how to select a GPU, and how logging and backend discovery are shared with Fabric.

## The `@qvac/fabric` runtime

The ggml runtime is the shared `@qvac/fabric` prebuild, a dependency of this
package: the addon links it dynamically (`DT_NEEDED qvac__fabric-<host>@0.bare`),
ships no ggml of its own, and shares one runtime in memory with every other
fabric addon in the process. Speech engines are compiled into each addon from the checksum-pinned `engines/speech` tree of [`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp) declared in
[`speech-source.json`](../../../cmake/qvac-addon/speech-source.json), using only
the headers shipped by `@qvac/fabric`. No speech or ggml vcpkg port is built. See [`packages/fabric/INTEGRATION.md`](../../fabric/INTEGRATION.md).

## Backends

The runtime ships Metal inside itself on macOS and iOS, and per-platform
runtime-loaded modules elsewhere (CPU variants, Vulkan, CUDA on linux-x64,
linux-arm64 and win32-x64, OpenCL on Android), so no backend is chosen at this
package's build time and there is no CUDA build of the addon. Engaging CUDA
needs the NVIDIA driver plus the CUDA 13 runtime libraries (cudart and cuBLAS)
resolvable at load time; hosts that cannot resolve them skip the module and
fall back to Vulkan or CPU. ggml registers CUDA ahead of Vulkan, so
`use_gpu: true` prefers CUDA when a supported device is present. The CUDA
module's device coverage (compute capability 7.5 and newer, Volta and Pascal
excluded) is the runtime's; see the `@qvac/fabric` README.

## GPU selection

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

## Logging and backend discovery

Shared ggml logging belongs to Fabric. Speech initialization preserves its
callback; Whisper and Parakeet retain their engine-local log forwarding.
`backendsDir` is deprecated and ignored. Fabric discovers its own backend modules.
See [`config.backendsDir`](configuration.md#configbackendsdir).
