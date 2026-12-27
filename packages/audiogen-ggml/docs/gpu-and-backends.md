# GPU and backends

This page covers how the addon runs on GPUs: the shared `@qvac/fabric` runtime
that carries the ggml backends, ACE-Step backend selection and diagnostics,
opt-in WebGPU, and Core ML on Apple.

## GPU acceleration

GPU (Metal / CUDA / Vulkan, including Vulkan on Android Mali devices) is used
when you ask for it, with a CPU fallback. The `useGPU`, `nGpuLayers`,
and `device` options are in
[Configuration](configuration.md#config), and the backend a run resolved to is
reported on its stats (see [Response and stats](api.md#response-and-stats)).

## The shared `@qvac/fabric` runtime

The ggml runtime is the shared `@qvac/fabric` prebuild, a dependency of this
package: the addon links it dynamically, ships no ggml of its own, and shares
one runtime in memory with every other fabric addon in the process. The
runtime ships Metal inside itself on macOS and iOS, and per-platform
runtime-loaded modules elsewhere (CPU variants, Vulkan, CUDA on linux-x64,
linux-arm64 and win32-x64, OpenCL on Android), so no backend is chosen at this
package's build time. Engaging CUDA needs the NVIDIA driver plus the CUDA 13
runtime libraries (cudart and cuBLAS) resolvable at load time; hosts that
cannot resolve them skip the module and fall back to Vulkan or CPU. The engine
prefers CUDA when both GPU backends are usable. The CUDA module's device
coverage (compute capability 7.5 and newer, Volta and Pascal excluded) is the
runtime's; see the `@qvac/fabric` README.

## ACE-Step backend selection and diagnostics

`config.backend` selects the primary native backend by name or device name,
for example `cpu`, `MTL0`, `CUDA0`, or `WebGPU`. `config.lmBackend` selects
an independent LM backend. Empty or `auto` keeps native automatic placement
and the existing `useGPU`/`nGpuLayers` behavior. An explicit unavailable
backend fails instead of silently selecting another one. Use the same
`backend` and `lmBackend` values in `assessFit()` to project that placement.
The returned device rows include the independent LM pool even when the
primary backend is CPU; the host CPU remains the last row and appears once.

`config.dumpStagesDir` enables native intermediate tensor dumps in an existing
directory. It is disabled when omitted or empty. The directory is not created
by the addon. See
[`examples/generate-with-backends.js`](../examples/generate-with-backends.js).

## WebGPU

The addon has no GPU build options of its own: GPU backends come with the
`@qvac/fabric` runtime. To enable WebGPU, build Fabric with
`-D VCPKG_MANIFEST_FEATURES=webgpu` and link its platform package before
building this addon. The default published runtime excludes WebGPU.
Once a runtime that carries WebGPU is linked, `backendId: 5` maps to `webgpu`;
native WebGPU support is unmeasured and its automatic placement keeps the LM
and detokenizer on CPU. Independent backend selection does not override
native operation or model compatibility checks. JavaScript packages do not
include Hexagon.

## Core ML on Apple

Apple builds enable the native Core ML sidecar support. Each engine uses it
differently:

- ACE-Step discovers a VAE sidecar next to its GGUF; see
  [Core ML VAE sidecar](ace-step.md#core-ml-vae-sidecar).
- MiniMax-Music3 takes a compiled conditioner sidecar, or a full Core ML
  profile on macOS; see
  [Core ML conditioner sidecar](minimax-music3.md#core-ml-conditioner-sidecar)
  and [Full Core ML on macOS](minimax-music3.md#full-core-ml-on-macos).

### Exiting during a Core ML load

A Core ML compile or load cannot be cancelled, and a process that exits while
one runs can crash inside Apple's frameworks. audiogen-cpp has a managed Core
ML runtime that loads models on a worker of its own and can make exit wait
for that job. The ACE-Step VAE sidecar loads on it. Creating an instance arms
its exit guard on the JS thread. When that thread is the process's main
thread, as in Bare or Node on the desktop, exit first waits for the runtime's
running Core ML job (at most 15 s on macOS and 2 s on iOS), then the process
tears down.

A host whose JS thread is not the main thread, such as a BareKit worklet in an
app, calls the module export right before it exits:

```js
const { coremlShutdownForExit } = require('@qvac/audiogen-ggml')
const drained = await coremlShutdownForExit(5000)
```

It stops new work on that runtime for the rest of the process, then waits up
to `timeoutMs` for the job still running. It resolves to `true` when none is
running and `false` on timeout. `0` only stops new work. The hook is
terminal, even after the addon is reloaded, so never call it before an unload
in a process that goes on. Off Apple platforms it resolves to `true` at once.

The MiniMax-Music3 conditioner sidecar and full Core ML profile load outside
the managed runtime, so the guard and the hook do not wait for them.
