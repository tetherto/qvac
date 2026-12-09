# Shared llama-server proof of concept

This opt-in path replaces the native `llm-llamacpp` engine with a thin wrapper
over a Fabric-owned llama-server service. The normal builds keep their existing
implementation on all targets.

See [image and speech feasibility](modalities-feasibility.md) for the source-level
assessment and proposed validation sequence for extending this boundary.

QVAC base: main at `8764429a18d300a2274bdd4fb6e61e6ecb74b547`.

Native source: [poc/llama-server-service](https://github.com/tetherto/qvac-fabric-llm.cpp/tree/poc/llama-server-service),
based on the fork's master at `755a3e149`. The overlay pins commit
`ebe571192c5ef14b754f1f74c89fa98b3390cb9d` and its archive SHA512. It does not
follow a moving branch head or replace the registry's released port.

## Code boundary

```text
Existing LlmLlamacpp JS class
  -> server-binding.cpp: JS marshalling, generic job lifecycle, event delivery
  -> qvac_fabric_server_* C ABI, exported by the shared Fabric .bare carrier
  -> existing server_routes/server_context: preparation, slots, sampling, decode
  -> main's shared ggml core and matching backend modules
```

The native branch builds a `qvac-server-service` archive beside the existing
socket-free `server-context`. `packages/fabric` links them into its shared
carrier once. The addon imports the C functions and links no server archive.
The opt-in addon target compiles only
[`server-binding.cpp`](../../llm-llamacpp/addon/src/js-interface/server-binding.cpp),
and none of `LLM_ENGINE_SOURCES`. Its JS sources, types and binding loader are
unchanged. There is no decode/sampling loop or server-internal C++ header in the
new wrapper. Generic addon workers dispatch requests; the server batches and
executes them on its context loop.

The service currently reuses server route objects in memory, including their
stream serialization. It starts no HTTP listener or child process. Extracting
transport-neutral result preparation is a later optimization inside Fabric,
without changing the addon's C interface.

## Reproduce on Linux x64 / CPU

Install the packages' normal workspace development dependencies and configure
`VCPKG_ROOT` as for other native builds. Run these commands from `packages/fabric`:

```sh
bare-make generate --build build-server-poc --platform linux --arch x64 \
  -D QVAC_FABRIC_SERVER_POC=ON -D QVAC_FABRIC_POC_CPU_ONLY=ON
cmake --build build-server-poc --parallel 8
cmake --install build-server-poc --prefix "$PWD/prebuilds"
node poc/stage-local.mjs
```

`QVAC_FABRIC_SERVER_POC` selects the branch overlay and optional `server-service`
port feature. `QVAC_FABRIC_POC_CPU_ONLY` selects the private validation manifest,
which omits GPU toolchains while retaining dynamic CPU backends and the shared
core. It must be used with the server PoC flag.

The production slicer still requires the Linux CUDA carrier. `stage-local.mjs`
instead creates an explicitly private CPU fixture and links it into the two
packages' local dependency trees. It refuses to replace real dependency
directories: use a dedicated PoC workspace, and remove/relink an existing
platform dependency deliberately if necessary. Never publish this CPU fixture
as a normal Fabric platform package.

Then run from `packages/llm-llamacpp`:

```sh
bare-make generate --build build-server-poc --platform linux --arch x64 \
  -D QVAC_LLM_SERVER_POC=ON \
  -D QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS="$PWD/../inference-addon-cpp/src"
cmake --build build-server-poc --parallel 8
cmake --install build-server-poc --prefix "$PWD/prebuilds"
bare test/poc/server.test.js /absolute/path/to/model.gguf
```

The conformance fixture uses a ChatML text prompt. It downloads no models and
does not change model files. The generic addon headers come from this checkout;
other development dependencies use the normal package manifest. Reconfigure
without the PoC flags and restore normal dependency links to return to the
production implementation. Keep separate build directories for the two modes.

## Compatibility implementation and validation

The opt-in wrapper now marshals images (bytes, paths and ordered parts), tools,
grammars and JSON schemas, batch groups, prefill, named cache save/discard,
fit preflight and exclusive LoRA training. The native compatibility policy and
training helpers live in Fabric. Server-context owns generation scheduling,
sampling, multimodal execution and speculative decoding; these are not copied
into the addon.

C ABI v2 carries borrowed media descriptors and per-request inference counters.
Cache snapshots, file operations and rollback run on the context owner thread.
An exclusive engine gate protects training's context reload. The existing public JS
interface, types and event schema remain unchanged, including batch streaming by
sequence ID, the empty terminal chunk, prefill statistics and context-overflow
reporting.

Development validation covers the unchanged grammar, token counting, cache,
API behavior, images, ordered media, fit, continuous batching, tools, reasoning,
configuration, speculative decoding, generation parameters, KV defaults,
system/tools prefill, multiple instances and UTF-8 suites. The affected GPU
cache, speculative, prefill and batching suites pass after the native fixes;
the CPU reproduction of the previous CI failures also passes. Native
conformance, package lint/types and the existing unit checks pass.

Text, hybrid and image cache files work in both directions between the exact
published packages and the development candidate. Imported requests reuse
cached tokens and match a control read of the same file by its writer. Hybrid
disk storage, RAM/key eviction, save, overflow rollback, budget rejection and
unload cleanup pass. CUDA training completes 20 steps with 24 progress events,
saves an adapter, reloads and generates on both implementations, with identical
final training statistics.

Three alternating development performance pairs are comparable on CPU, CUDA
and Vulkan. The Vulkan device is the AMD integrated GPU; CUDA uses the NVIDIA
RTX 5090. Development builds reuse an SDK and do not replace the clean overlay
and registry release gates. The final comparison requires five fresh-process
pairs, identical versions/workloads, disabled cross-request KV sharing, and
runtime device/offload evidence. Run it with:

```sh
node ci/server-poc-parity.mjs /absolute/baseline/index.js \
  /absolute/candidate/index.js /absolute/model.gguf /absolute/new-results-dir \
  cpu,cuda,vulkan 5
```

Run this from `packages/llm-llamacpp`, with the normal CUDA/Vulkan runtime
libraries available. The report includes medians, wall-time MAD, first-token
latency, throughput and work counts. Its explicit comparison threshold is at
most 10% more median wall and first-token time, and at least 90% of baseline
generation and prefill TPS.

The clean release simulation at QVAC `35a17cf4d` / native `ebe571192` builds
the pinned overlay's CPU, Vulkan and CUDA backends, publishes four packages
only to loopback Verdaccio, and installs them into a fresh consumer/cache.
CPU/CUDA/Vulkan inference and all 23 installed native payload hashes pass.
Both conformance fixtures pass, as do all 25 installed capability suites
(241 tests / 1,167 assertions), six cache-file interchange directions,
hybrid disk policy, and real CUDA training with saved-adapter reload.
The registry is stopped after installation; no public packages were published.

Five-pair installed cold-text comparisons pass on all three backends. Hybrid
wall time, first-token time and generation speed pass, but CUDA prefill TPS
is 88.6% of baseline, below the unchanged 90% gate; observed first-token time
is 40 ms on both implementations. This remains an investigation, including
the compute timing boundary around the context queue handoff. It is not a
passing performance-parity result. CUDA named cached-text first-token time
also misses the gate (9 vs 8 ms); the millisecond-resolution observation needs
more precise measurement to locate the overhead. The failed gate is retained.
CUDA cached-hybrid prefill TPS is 84.6% of baseline despite faster observed
first-token time (16 vs 22 ms). Long-prefill CUDA passes. Every tested workload
passes wall-time and generation-speed gates; the three failed CUDA checks
keep overall performance parity open. Complete workload results and source
provenance are recorded in [`validation.json`](validation.json). The opt-in
extended KV suite still has the same three thinking-history exact-output
failures as the published baseline; no test is weakened or skipped to hide
these failures. The candidate returns an error and recovers from a truncated
cache file where the published baseline aborts.

## CI

The LLM package's `test:backend:linux-x64-serverpoc` configuration builds the
opt-in Fabric overlay and addon, then runs the JS conformance suite on the tiny
FP32 and Qwen3 Q4 fixtures from the package model manifest. It also runs the
17 unchanged integration suites listed in
[`server-poc.mjs`](../../llm-llamacpp/ci/server-poc.mjs) against the PoC implementation.
These suites use their existing pinned-model staging/download helpers. It runs in the
existing `pr-build-test.yml` desktop stage, on a branch dispatch or the
`run-desktop-addon-tests` PR label. It also checks that the addon compiles only
the wrapper. Logs and a result record are uploaded with the desktop results.
The lane restores the production prebuilds and dependency links on exit.

The ordinary build configurations retain the production implementation, so
their results measure regressions in existing platforms separately from the
Linux CPU PoC result. A green run does not establish PoC platform or feature
parity. The IQ1 strict-repeat limitation remains outside the two conformance fixtures.

## Limits before a production cutover

The opt-in migration is still under validation. A stricter installed training
probe found completion reaching JS before the host released its job slot. The
additive `finetune_ex` interface separates progress and terminal collection; the
wrapper returns the terminal through the normal scheduler completion path. The
regression test passes on published and clean installed candidate packages. The wrapper
also supplies a zero-throughput scheduler trailer when a job has no inference
statistics, so the existing JS event mapper retires its route. Real installed
training completes with identical final statistics and progress-event counts
on both implementations; the saved adapters reload in separate model instances.

Statistics parity is incomplete: `toolDefinitionsDropped` is absent from the
candidate result, and isolated keyless requests report retained slot tokens
where the published implementation reports `CacheTokens: 0`. Named text
follow-ups report 1,079 vs 1,080 cache tokens with equal measured work. These need
matching Fabric semantics and an ABI-safe diagnostic mapping. Performance gates
remain open until every workload
passes. Broader speculative/cancellation coverage remains required. Output buffering uses the existing
generic addon queue; bounded service backpressure remains a review item.

The SDK's cache/session layer and CLI HTTP routes retain their existing public
interfaces. HTTP and SDK cutover need their own validation against this service.
There is no HTTP listener attached to the shared context yet.

The production implementation remains the default on every platform. The PoC
needs desktop and mobile build/runtime coverage and a cooperative Wasm driver
before a production cutover. Reusing cross-platform source and preserving the
existing backend policy are not evidence that every target passes. Keep the
legacy path until capability, package, platform and performance gates pass.

The sharded Qwen3 IQ1_S fixture produces different cold and warm-repeat output
with the auto-selected optimized CPU backend on both the candidate and the
exact published same-version packages. The generic CPU diagnostic repeats
correctly. Standard Qwen3 Q4 repeats correctly on the packaged optimized
backend. The strict conformance assertion remains unchanged; IQ1_S is not a
passing repeat-output gate, and the generic backend result does not replace
packaged-backend validation.
