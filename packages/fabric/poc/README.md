# Shared llama-server proof of concept

This opt-in path replaces the native `llm-llamacpp` engine with a thin wrapper
over a Fabric-owned llama-server service. The normal builds keep their existing
implementation on all targets.

See [image and speech feasibility](modalities-feasibility.md) for the source-level
assessment and proposed validation sequence for extending this boundary.
See [browser architecture](browser-architecture.md) for the proposed Wasm service
and the browser compatibility gates.

QVAC base: main at `e970b048017e0989e0a0736683d8df6f0ae20bbe`.

Native source: [poc/llama-server-service-temp-12429](https://github.com/tetherto/qvac-fabric/tree/poc/llama-server-service-temp-12429),
based on `temp-12429` at `09065111f3e6d92e326bb07c8e5fab5e6ae9c9a7`.
The overlay uses the registry's `12429.3.0` build recipe and pins the service
commit `eace191e1b246a2e3df19e8e0328dd4e66c3deac` and archive SHA512.
The opt-in browser proof builds wasm32 and Memory64 from the same Fabric commit.
The historical results below retain their original source and package pins.

## Rebased Linux CUDA results

On 15 December 2026, a fresh Bare app installed the PoC from a local Verdaccio
registry and ran streamed inference and cache save/discard on an RTX 5090.
The Qwen 1.7B smoke test offloaded 29 of 29 layers and loaded one shared
ggml core. The native payload matched all 23 expected hashes. The comparison
used published LLM 0.80.2 and Fabric 0.39.0 against PoC builds at those
same base versions.

The unchanged grammar, cache state machine, API behavior, configuration and
fine-tuning cancellation integration suites passed on both installs.
Each ran 72 tests and 241 assertions. The caller-facing JS and types have
no changes against the QVAC base.

| CUDA workload | Wall time | Time to first token | Decode throughput | Prefill throughput | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Cold hybrid | 97.8% | 94.7% | 109.2% | 97.3% | Pass |
| Cached text | 102.2% | 104.6% | 97.7% | 97.9% | Pass |
| Cached hybrid | 98.0% | 67.9% | 98.2% | 94.6% | Pass |

Results are candidate medians as a percentage of the published baseline.
Each workload used five alternating fresh-process pairs with equal prompt
and output token counts. The latency limit is 110% and the throughput floor
is 90%. These results use the locally relinked Fabric carrier at
`b9f011676`, with the backend and addon binaries from the full rebased build. All five
integration suites also passed with this carrier.

The initial build reached 84.4% of the baseline's cached-hybrid prefill
throughput. Both builds processed 154 prompt tokens and generated 128 tokens.
Traces isolated the difference to checkpoint capture. In Fabric, the fix
initializes new host buffer pages while CUDA is still processing the prompt.
The default checkpoint path then reached 94.6% of baseline prefill throughput.
Its first token arrived in 14.10 ms versus 20.78 ms on the published baseline.

### Combined pin checkpoint

On 16 December 2026, a clean build of the current pin (QVAC `1d4f3b113`,
Fabric `13f68e222`) was installed from loopback Verdaccio into a fresh Bare app.
All 23 native payload hashes matched, and the caller JS was byte-identical to
published LLM 0.80.2. All 47 checks passed: CPU, CUDA and Vulkan smoke runs,
both conformance fixtures, the CUDA fit suite, 24 other GPU suites and
17 CPU integration suites (459 tests and 2,110 assertions, plus 50
conformance assertions).
The constrained-VRAM fit regression ran on the RTX 5090 and passed all twelve
floor, load and generation assertions. This is a functional result only;
no performance pairs were measured on this pin. Logs, hashes and the run
scripts are kept in the local validation artifacts.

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

The original llama-server routes, scheduler, slots, sampling and decode loop
continue to run from the native fork. The PoC patches those components where
the addon contract needs extra behavior, including cached conversation
identity, raw token output and bounded admission. The service owns compatibility
policy and exposes the C ABI; Fabric packages the service and the shared ggml
backends. The same server core can also back an HTTP host. Sharing live state
between the embedded addon and HTTP requires both to use the same context and
queue instance.

The service reuses server route objects in memory, including their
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

Fabric `2001f99d6` adds `top_logprobs`, `continue_final_message`,
`spec-draft-n-short` and `spec-draft-long-cost` from LLM 0.81.0. On Linux CPU,
built from the same tree, both conformance fixtures and all 17 integration
suites pass apart from one opt-in DFlash case, 230 of 231 tests;
`generation-params` passes 7/7. The failing case expects a repeated greedy run
to match the first. The published addon fails it identically on CPU: a repeat
re-decodes only the last cached prompt token, and CPU kernels give slightly
different logits for that batch shape on both engines. The `spec-draft-n-short` load case needs the DSpark opt-in
and has not run.

Fabric `b98f75b01` closes the gaps the SDK and browser comparisons found:

- `reasoning_effort` refusals run on the native route too, with the published
  messages.
- Context overflow is its own status (native) and category (browser). Both
  bindings report the published guard message, which the SDK uses to raise
  `CONTEXT_OVERFLOW` with its sizes. Text models get the `[TextLlm]` batch
  guard's wording. Media models get the `[MtmdLlm]` single-sequence wording at
  `parallel` 1 and the scheduler's otherwise, with positions and KV cells;
  Fabric `eace191e1` reports both counts.
- A keyless request without cross-key sharing, the SDK default, leaves its
  prompt out of the repeat-penalty history, as the published engine does.
  `repeatPenalty` output matches published again.
- An invalid browser load option carries `[ General :: InvalidArgument ]`.
- The prompt pass rotates across slots, so a short request beside a long
  prefill is no longer held until the prefill ends. The published engine
  splits the batch between prefilling slots; rotation gives the same
  first-token order with a one-line change to upstream's loop.

On Linux CPU, built from the same tree, both conformance fixtures and all 17
integration suites pass, including new reasoning-effort and short-beside-long
cases; the same build with the rotation off fails the latter. In the browser,
52 of 52 standard runs pass, now including the short-beside-long probe, and the
probe matrix passes apart from the known legacy wasm32 MTP assertion. Batch
shapes now differ from both earlier builds, so one browser busy-save output
differs in tokenization from the published engine, with equal token counts.

With the `eace191e1` overflow detail, text and media prompts at `parallel` 1
and 2 got the same overflow messages as the published addon on CUDA and CPU,
for both a prompt alone and a cached conversation plus prompt. The image and
Qwen3.5 cache stress suites reported the same messages too. The CPU suites and
fixtures pass on that build.

## Android phone validation

A clean Android arm64 release simulation on a Pixel 10 Pro XL (API 37,
PowerVR D-Series GPU, 4 KiB pages) confirms that the shared service runs on
Android CPU. This uses headless Bare 1.38.0 over ADB with a matching shared C++
runtime fixture; APK/React Native lifecycle and foreground performance are not
covered.

The PoC header lookup now searches the packaged Fabric SDK outside the Android
target sysroot. The optimized Android build and a fresh Linux configure pass.
Native `ebe571192` needs no change or overlay repin. Install the repository's
locked tools with `node .github/bare-toolchain/install.mjs` and put
`.github/bare-toolchain/node_modules/.bin` first on `PATH` before cross-building.
The validated build uses NDK 29, four workers and the ordinary Android backend
features, including CPU variants, Vulkan, OpenCL and RPC. Compiler commands
confirm `-O3` for the CPU, llama, server-context and Vulkan code. An initial build
with globally drifted tools lacked optimization and is excluded from comparisons.

Production Android slicing, loopback Verdaccio publication of three prerelease
packages, and installation into a fresh consumer/cache pass. All 15 installed
native payload hashes match on the phone, with one shared ggml-base provider.
The addon compiles only the wrapper and imports the Fabric service; its public
JS is byte-identical to published LLM 0.77.0. The registry is stopped and no
public package is published.

Both unchanged PoC conformance fixtures pass 4 tests / 22 assertions each.
The unchanged token-count and cache-state-machine suites pass on the candidate
and exact published LLM 0.77.0 / Fabric 0.36.1 baseline: respectively 5 tests /
26 assertions and 26 tests / 114 assertions. Continuous-batching reports 19 tests /
5 assertions with its existing 18 Android skips on both implementations;
separate matching checks exercise two-ID batch streaming and targeted
cancellation while another request completes. Matching grammar, JSON Schema,
required tool-call and prefill probes pass. Qwen3.5 image recognition returns
`elephant` for both ordered path and byte-array inputs on both implementations,
with positive image-encoding counters.

Five alternating fresh-process pairs per CPU workload retain the existing gates:
equal work, median wall/first-token time at most 110%, generation/prefill TPS
at least 90% of baseline. Ratios are candidate divided by baseline.

| Workload                                           | Wall  | First token | Generation TPS | Prefill TPS | Result                            |
| -------------------------------------------------- | ----- | ----------- | -------------- | ----------- | --------------------------------- |
| Qwen3 text, 805 prompt / 128 generated tokens      | 1.066 | 0.997       | 0.849          | 1.006       | Investigate generation throughput |
| Qwen3.5 image, 1,054 prompt / 128 generated tokens | 0.971 | 0.956       | 0.986          | 1.047       | Pass                              |

Text median wall time is 20,805 vs 19,508 ms and generation speed is 14.41 vs
16.98 tokens/s. The unchanged generation gate fails; phone timing variability
is recorded, and no cause is established. Android performance parity is open.

Default Vulkan aborts on both published and candidate packages in
`ggml-vulkan.cpp:1710`, asserting `result.block_cols % result.subgroup_size == 0`
after offloading 29/29 layers to PowerVR. Disabling flash attention lets the
candidate's controlled request run, but the baseline then fails a sampler grammar
check. This does not establish GPU quality or performance parity.

A GPU-configured ordered-media baseline suite forced onto CPU reached ten
passing assertions before the 900-second diagnostic limit; its source timeout
is 1,800 seconds. It remains incomplete, with no assertion weakened or skipped.
The focused CPU image checks do not replace the full Android integration matrix.
Other Android GPUs, 16 KiB page devices and APK lifecycle still need service
validation. Detailed provenance and remaining gates are in
[`validation.json`](validation.json); raw logs, native hashes and all performance
samples are preserved in the local Android validation artifacts.

## iPhone validation

The shared service and release packaging work on an iPhone with CPU and Metal,
but the full suite finds capability regressions against published packages.
iOS parity does not pass.

The shared-service path builds for iOS arm64 and both arm64/x64 simulator
slices. [Native build CI](https://github.com/tetherto/qvac/actions/runs/49257011674)
uses QVAC `67925a6cfe6fbe4ad9c5fe66355bc3be5b7fbf97` and the unchanged native
`ebe571192` pin. All six post-strip payloads were independently inspected:
Fabric defines the service ABI, and the addon imports it, compiles only the
wrapper and defines no decode loop. Simulator slices were compiled, not run.
Two Apple `size_t` overload ambiguities were fixed with explicit JS-number
conversions. The generic mobile installer now scopes an iOS provider override
to iOS while retaining the normal registry source for the framework's Android
JS bundle. Existing CI contract/trust/installer checks pass (214 tests).

The [exact published baseline matrix](https://github.com/tetherto/qvac/actions/runs/49256316495)
passes on iPhone 16 Pro and iPhone 17 Pro: 13 groups and 31 UI runners per phone,
with 158 executed top-level tests, 1,014 passing assertion lines and 105 existing
skips. All six staged baseline payloads are byte-identical to published LLM
0.77.0 / Fabric iOS 0.36.1. The staging workflow's package artifacts pass; its
report step failed because the build-only dispatch used the wrong benchmark
argument syntax. The [candidate full matrix](https://github.com/tetherto/qvac/actions/runs/49260136456)
fails. Counts use raw UI and TAP results because the structured summary labels
some executed passing runners as skipped.

| Phone | Candidate runners | Executed top-level tests | Existing skips |
| --- | --- | --- | --- |
| iPhone 16 Pro | 27 pass, 4 fail | 152 pass, 6 fail | 105 |
| iPhone 17 Pro | 27 pass, 3 fail, 1 crash | 151 pass, 5 fail, 2 unfinished | 105 |

The unchanged assertions expose four compatibility gaps on both phones:
training uncertainty values become JSON `null` where the baseline exposes NaN;
Qwen3.5 output omits its opening `<think>` tag; Gemma 4 output omits the
preserved `<|turn>` token; and DSpark fit rejects an incompatible drafter with
a different diagnostic. Training itself completes, including pause/resume and
adapter inference; its progress-number representation fails the checks.
The iPhone 17 Pro Gemma runner also aborts with SIGABRT while creating the
parallel multimodal context. The original crash binary resolves `ggml_init+432` to the assertion
`ctx->mem_buffer != NULL`; the crash report also records a VM allocation
failure. Scheduler-buffer allocation failure is the immediate cause. The
reason for the allocation pressure is still under investigation; this is not
classified as an OOM kill. Its unfinished UI
runner status is counted as a crash, not a pass or skip. No assertion changed.

The targeted diagnosis reproduces the Qwen3.5 and Gemma differences on Linux
CPU against the same published versions. Qwen emits the same 64 generated
tokens and body, but the service omits the baseline's template-prefilled
`<think>\n`. Gemma samples four tokens in both implementations; its explicit
grammar override clears the server's template-derived preservation set before
rendering, dropping `<|turn>`. The baseline keeps a separate rendering set.
A small reproduction using the vendored JSON library confirms NaN becomes
`null`, which explains the uncertainty assertions without rerunning training.
The fit check is present: shared `configure()` throws its loader-formatted
mismatch before `assessFit` can return its fit-specific diagnostic. The local
fit probe uses an already-cached incompatible Qwen draft rather than the
original phone fixture.

Opt-in `QVAC_SERVER_DIAGNOSTICS=1` instrumentation records preparation,
preservation counts, non-finite progress transport and scheduler allocations.
Apple memory records include virtual size, resident size and physical
footprint; crash traces flush directly to stderr despite `verbosity=0`. The
current pin also relays them to the embedded app log capture; a small C ABI
probe verifies both enabled and disabled modes.
The native conformance test and 194 CI contract/trust checks pass.
The [targeted Mac diagnostic run](https://github.com/tetherto/qvac/actions/runs/49280032226)
builds Mac arm64 plus iOS device and both simulator slices at native
`ae160664a` and compares only the unchanged
Gemma integration file against registry LLM 0.77.0 / Fabric 0.36.1. Baseline:
6/6 tests and 37/37 assertions. Candidate: 5/6 tests and 34/37 assertions, with
only the three preserved-token assertions failing. The trace confirms
`preserved_before=5` and `preserved_after=0` for each explicit-grammar case.
No Mac allocation fails: 30 scheduler allocations have 30 matching frees,
with no live schedulers left. Peak simultaneous scheduler metadata is
1,320,185,488 bytes; maximum observed physical footprint is 1,092,686,384 bytes.
This does not reproduce the iPhone failure or establish speed parity.

One default differs from the baseline: native compatibility normalization uses
`LLAMA_EXAMPLE_SERVER`, enabling automatic backend sampling, whereas the old
addon uses `LLAMA_EXAMPLE_COMMON`, where it is disabled. Gemma's graph reserve
grows from 19,264 nodes without these samplers to 19,273/19,282 with one/two
sequences. A local Qwen control with one generated token confirms the allocation
effect: disabled reserves 476,716,208 bytes for 9,920 nodes; enabled reserves
477,580,496 bytes for 9,938 nodes. Both complete and unload. This proves default
and reserve-size drift; its causal role in the iPhone abort is not yet proven.

The original iPhone crash records VM return `0x3`, meaning
[`KERN_NO_SPACE`](https://github.com/apple/darwin-xnu/blob/main/osfmk/mach/kern_return.h).
[Apple's allocation call site](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/vm/vm_kern.c#L1364)
confirms the triage argument is the VM-map result. It establishes a VM allocation
failure, not which address range or resource limit caused it. No fixed virtual
address-space cap or physical-RAM limit is inferred from the 7.6G crash summary.
The large scheduler-sizing policy also exists in the released native tag
`v12429.1.0`; the sampler default and projector-estimation order are differences
to isolate, rather than treating that policy itself as newly introduced.

The [single iPhone 17 Pro diagnostic](https://github.com/tetherto/qvac/actions/runs/49283998684)
uses the existing `runGemma4Test` only and the verified six post-strip payloads
from the [capture-relay build](https://github.com/tetherto/qvac/actions/runs/49281049180).
Native `8e5fdbbda` adds only the embedded log relay to the Mac-tested
instrumentation. One UNMETERED device run completed; no METERED fallback or
additional phone run was used. It had a configured 15-minute execution timeout,
six-minute UI and eight-minute test-spec limits; total Device Farm time,
including preparation/collection, was 960 seconds.

**The green workflow is not a capability pass.** Raw TAP completes only two
text tests / 12 assertions. The first multimodal/sliding-window load then fails
mapping the 3,462,678,272-byte LLM file: `mmap failed: Cannot allocate memory`.
Four unhandled-rejection messages follow before the other four Gemma tests
complete. The UI runner nevertheless reports passed, and Device Farm and CI
follow that result.
The package runtime records fatal rejections but enforces failure only on
`beforeExit`; that does not provide a reliable completion/failure gate for the
persistent mobile worklet. Fatal errors and incomplete TAP must fail validation.

All six traced scheduler allocations have matching frees, with no live
scheduler at the failed map. The server's projector memory estimator allocates
393,546,192 metadata bytes before mapping the real LLM; the legacy addon
initializes its projector after the LLM context. The trace reaches 425.5 GB
of task virtual size, with maximum observed physical footprint 224,462,152
bytes; these counters do not establish the applicable mapping limit or largest
available range. The original parallel-context SIGABRT was **not reproduced**:
this run fails earlier. A controlled VM-range/limit and allocator-retention
probe is still needed before selecting a memory fix. Sampler-default drift is
confirmed, but its causal role in either allocation failure is not proven.
No inference fix or weakened assertion is included; diagnostic timing is not a
performance result.

A local load-only control also exposes a startup/teardown race: immediate
service create/destroy can wait indefinitely in the destructor's worker join.
Captured stacks show the worker still waiting in `server_queue::start_loop()`;
that function unconditionally sets `running=true`, allowing it to overwrite a
termination issued before startup. The stalled probe was stopped after its
stack was saved. This is a separate lifecycle issue, not evidence of the
Apple allocation failure.

The compatibility patch restores the baseline’s raw reasoning opener,
rendering of template control tokens with an explicit grammar, JS NaN training
metrics and the fit-specific draft mismatch error. It also restores the
baseline’s backend sampling default and LLM-first multimodal load order.
A scheduler metadata allocation failure now returns through graph reservation
as a model load error. A Linux probe that forces the exact scheduler allocation
to fail verifies the error path. The exact iPhone VM allocation constraint
remains undetermined. The mobile runner now checks captured
fatal errors before reporting its result. A Bare probe verifies that the
generated Gemma runner rejects a native load failure even when the framework
returns passing partial counts. An incompatible DSpark draft returns the same
error class and message as the published baseline. In the local GPU training
comparison, both versions emit the first loss uncertainty as NaN, complete
training and reload the saved adapter for inference. A fresh local Bare
consumer with the rebuilt addon and exact pinned CPU Fabric release carrier
matches the published Qwen and Gemma response bytes, prompt tokens and
generated tokens.

The [targeted Apple parity CI](https://github.com/tetherto/qvac/actions/runs/49302299447)
built the Fabric provider and thin addon on Mac arm64, iOS arm64 and both
iOS simulator slices. The iOS device addon job passed on retry after a vcpkg
checkout error. The unchanged Gemma runtime comparison on Mac is queued for
a Metal runner. Six post-strip iOS payloads passed independent symbol checks.

The [targeted iPhone 17 Pro run](https://github.com/tetherto/qvac/actions/runs/49305546344)
uses those artifacts and selects only `runGemma4Test`. Raw phone logs
match the published baseline with six completed tests and 37 passing
assertions, including the image checkpoint and parallel multimodal cases.
All 30 scheduler allocations succeeded and were freed. There was no crash
or model mapping failure. One unmetered run completed in 900 seconds,
including Device Farm preparation and collection. This verifies the
regression scenario on one phone. It does not establish the exact earlier
VM limit or performance parity.

A [macOS release simulation](https://github.com/tetherto/qvac/actions/runs/49260395720)
passes on iPhone 16 Pro. Production iOS slicing, loopback Verdaccio and a fresh
consumer/cache install LLM `0.77.0-poc.ios.5e36caaac` and Fabric/iOS
`0.36.1-poc.ios.5e36caaac` with normal peer resolution. All six iOS native hashes
match, and the signed React Native/Bare app is built from the installed
consumer. Four private packages are staged: the fourth supplies exact published
Android Fabric payloads for the framework's unexecuted Android JS bundle. This
does not add Android service coverage. No public packages are published.

The installed PoC and [matching baseline probe](https://github.com/tetherto/qvac/actions/runs/49260340332)
each pass all 22 checks: explicit CPU/Metal text and image input, controlled
128-token generation, positive vision counters, and elephant recognition from
both paths and byte arrays. Text uses 805 prompt tokens; image uses 1,054 on
both implementations. Signed-app capture checks confirm one inference provider
in each app and one service provider in the candidate. The local registry has
a bounded guardian and the hosted job owns process cleanup.

The [five-pair same-phone attempt](https://github.com/tetherto/qvac/actions/runs/49263753226)
is blocked before measurement on both phones. IPA hashes passed, but the first
alternate install failed with `ApplicationVerificationFailed` / `0xe8008015`:
its original provisioning profile is not valid for the Device Farm phone.
Zero paired samples completed. This is a harness/signing failure, not an
inference performance result. Single-round probes do not establish parity, and
the existing equal-work, 110% latency and 90% throughput gates remain unchanged.

[Device Farm re-signs the initial app](https://docs.aws.amazon.com/devicefarm/latest/developerguide/apps.html),
which explains why ordinary CI execution succeeds while installing a captured
IPA directly fails. A follow-up same-phone harness can use a remote access
session and [managed app installation](https://docs.aws.amazon.com/devicefarm/latest/developerguide/appium-endpoint-interaction.html)
for each variant, retaining the same physical session. That path was reviewed,
not executed here. All dispatched CI runs completed; cleanup stopped failed
allocations successfully, while successful allocations had already finished. Private signed-app captures and raw evidence are retained
for reproduction. Full capability and performance parity remain open.

### Baseline VM comparison

The [released baseline trace](https://github.com/tetherto/qvac/actions/runs/49318707337)
and the [original PoC trace](https://github.com/tetherto/qvac/actions/runs/49318709650)
use identical opt-in probes and the original addon binaries. The released
baseline is LLM 0.77.0 with Fabric 0.36.1. Each runs only
`runGemma4Test` on one iPhone 17 Pro with iOS 26.3. The baseline completes
6/6 tests and 37/37 assertions. The original PoC completes two text tests
and 12 assertions, then its first image load fails when `mmap` returns
`ENOMEM` for the 3,462,678,272-byte model. The UI runner reports failure.

In the baseline, the text fit allocation is freed, the model maps at
`0x3372e4000`, and the projector then loads. In the original PoC, the projector
estimate makes and frees a 393,546,192-byte allocation at `0x300000000` before
the model map. That address started both preceding successful text mappings.
The region still appears mapped after `free`, as does the text scheduler region
starting at `0x3ce800000`. The recorded addresses and region sizes leave an
estimated span of 3,070,935,040 bytes, 391,743,232 bytes short of the model request. Every traced
scheduler allocation and earlier model map had been freed or unmapped at the
failure. The smaller text fit allocation also reuses the larger region that
the backend-sampling context previously used.

All 26 freed baseline scheduler addresses also still appear mapped immediately
after `free`. The baseline later maps the same file with higher virtual
size, physical footprint, and aggregate large-malloc mappings than the original
PoC had at failure. Both processes report unlimited `RLIMIT_AS` and
`RLIMIT_DATA`. The traces point to placement of retained regions after the
early projector estimate. The kernel's eligible range for the failed call and
the independent effect of the sampler default remain undetermined.
[XNU VM map range handling](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/vm/vm_map.c)

Each comparison used one unmetered Device Farm allocation. The earlier fixed
PoC still provides the passing regression check for the restored LLM-first
load order.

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

### `CacheTokens` reporting

The Fabric service reports `CacheTokens: 0` after successful keyless
single-slot generation with cross-key sharing disabled. The slot is still
cleared on its next use. The cache state machine passed all 27 tests and 118
assertions on the published baseline and the updated carrier.

Keep the named-cache count equal to the tokens resident when generation
returns. At the prediction limit, llama-server emits the final sampled token
and leaves its decode until a later prompt needs it. The legacy single-slot
loop decodes it before returning. Adding one to the reported count would
overstate the KV state available for reuse. In the CUDA comparison, Qwen3 and
Qwen3.5 reused identical prefixes on both follow-up turns. Llama 3.2
prefilled one extra token on each follow-up in the PoC. All outputs matched.
The one-token difference is accepted for the migration.

### Tool definition reporting

The service reports `toolDefinitionsDropped` for a request when its chat
template omits the supplied definitions, including when a template rejection
requires rendering without tools. Batches sum the per-request counts. The
extended statistics buffer retains compatibility with the original ABI 2
wrapper. The published baseline and current PoC matched the omitted,
rejected, zero and batch counts, including the required-tool error. Both
passed all 11 tool-prefill tests on CPU.

### Error codes for generation refusals

Refusals for `top_logprobs` and `continue_final_message`, and a
`spec-draft-n-short` load failure, carry the same messages as the published
addon. Their `error.code` can differ. The published addon raises them in the
llm engine as `[ LLM :: InvalidArgument ]`. On the PoC route the shared Fabric
engine raises them, so `[ General :: InvalidArgument ]` is the intended code.

### Slot state after a cancelled prefill

A prefill request, and with cooperative caching any keyed request, snapshots
its slot before it starts. If the request is cancelled, the slot gets that
snapshot back. When a keyless conversation occupied the slot, it is still
there afterwards, so a following keyless request can reuse its prompt. The
published addon has one context: loading the keyed session evicts the keyless
state, and a cancel rolls back only within that session. This difference is
intended. Output is unchanged, and keyless requests already reuse a shared
prefix on both implementations.

With Qwen3.5 0.8B on CPU, a keyless prompt that followed a cancelled keyed
prefill reported 7 prompt tokens on the PoC and 25 on the published addon. The
cancelled request reported `CacheTokens` 0 and 8 respectively. Back-to-back
keyless requests reported 25 and then 7 on both. The opt-in
`qwen3-5-multimodal-cache-stress` suite checks that this keyless request
prefills its whole prompt. It fails that one assertion on the PoC (71 of 72)
for the 0.8B and 2B models, on CUDA and CPU.

Each snapshot holds one slot's state and is freed when its request ends, so
at most `parallel` snapshots exist at once. Snapshots are not counted against
`cache-ram-mib`.

### Auto-fit context floor

When `ctx-size` is zero, Fabric restores the explicit `fit-ctx` or the
default 4,096-token floor after parsing all load options. This matches the
published addon and makes the floor independent of the order of the two
options. Both model loading and `assessFit()` use this normalization.

On CUDA with Qwen3 0.6B, the published addon and PoC assessed and loaded a
6,144-token context by default with an approximately 1,000 MiB fitting budget.
With about 850 MiB available to the fitter, both reached the 4,096 default
floor. An explicit 8,192 floor was honored at both budgets with either
option order. Each loaded model completed a controlled GPU generation. The
unchanged fit suite passed 28 tests and 87 assertions on each variant.

The fit integration suite now includes this constrained-budget case. It passed
29 tests and 99 assertions on the published addon and the fixed PoC, and the
pre-fix PoC failed both default-floor checks. It also passed on the clean
install of the combined pin.

### Per-model backend directories

The service accepts and ignores `backendsDir` during model loading and
`assessFit()`, matching the published addon. Fabric still discovers its packaged
backends and honors the process-level `QVAC_FABRIC_BACKENDS_DIR` override.
On Linux x64, the published and fixed installs both generated text on CPU and
CUDA. Filesystem traces showed zero lookups in an empty caller-supplied
directory on both installs. The previous PoC searched it during both operations.

### Deferred Windows Vulkan measurement

Cached Vulkan missed the performance gates on the freshly built RTX 3080 Ti
package. A control that used the published same-version Vulkan DLL with the
same PoC service, ggml core, and addon passed all four gates. Keep the raw
failure recorded and defer migration work on it. Reopen if a same-device
comparison with a matched Vulkan backend reproduces the gap. The cause
within the locally built DLL remains open.

### Remaining validation

Broader speculative and cancellation coverage is required. Output buffering
uses the existing generic addon queue. Bounded service backpressure remains
a review item.

The SDK's cache/session layer and CLI HTTP routes retain their existing public
interfaces. HTTP and SDK cutover need their own validation against this service.
There is no HTTP listener attached to the shared context yet.

The production implementation remains the default on every platform. The PoC
needs desktop and mobile build/runtime coverage and the browser gates in the
[Wasm proposal](browser-architecture.md) before a full production cutover.
macOS validation is paused while the development machines are occupied.
Validate each target with its current backend policy. Keep the
legacy path until capability, package, platform and performance gates pass.

The sharded Qwen3 IQ1_S fixture produces different cold and warm-repeat output
with the auto-selected optimized CPU backend on both the candidate and the
exact published same-version packages. The generic CPU diagnostic repeats
correctly. Standard Qwen3 Q4 repeats correctly on the packaged optimized
backend. The strict conformance assertion remains unchanged; IQ1_S is not a
passing repeat-output gate, and the generic backend result does not replace
packaged-backend validation.
