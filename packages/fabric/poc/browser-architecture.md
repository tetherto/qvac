# Shared Fabric service in the browser

## Overview

The browser already runs `@qvac/llm-llamacpp` locally through WebAssembly. The SDK starts a Dedicated Worker, routes calls to it over the existing browser RPC transport, and loads the browser addon in that worker. The addon publishes both wasm32 and Memory64 engines. It uses Fabric WebGPU on compatible adapters with `shader-f16` and falls back to Wasm CPU. The current build runs without cross-origin isolation. [Browser addon contract](../../llm-llamacpp/docs/browser.md) · [SDK browser examples](../../sdk/examples/browser/README.md)

Use a **statically linked Fabric service with a cooperative execution mode** for the browser. Keep the existing SDK Worker, JavaScript API, model mounts, and persistence. Share server-side request preparation, slot scheduling, sampling, and decode with the native service. The worker should submit a job, advance one bounded unit of inference, deliver its events, and yield to the browser before advancing again. That preserves cancellation and allows other requests to reach the same model while inference is running.

The first milestone is a browser text-generation proof. Include cancellation and two concurrent requests because they test the execution model. Keep serving the current browser engine while the new path earns parity for image input, caches, speculative decoding, and training. A native rollout can retain the existing browser implementation, with its own validation, while this work proceeds.

## Decisions

| Decision | Proposed choice | Why it matters |
| --- | --- | --- |
| Build boundary | Compile the Fabric service into the existing `.mjs` and `.wasm` pairs. | The current SDK bundler already resolves these assets. A separate browser Wasm library would add module, memory, and toolchain integration work. |
| Execution | Keep one context owner in the Dedicated Worker and one suspended call per Wasm module. Add a cooperative server driver. | The native service starts background threads and waits for results. Requiring Wasm pthreads would change the current deployment contract by requiring cross-origin isolation. [Emscripten pthreads](https://emscripten.org/docs/porting/pthreads.html) · [Asyncify reentrancy](https://emscripten.org/docs/porting/asyncify.html#reentrancy) |
| Interface | Keep the native C ABI and the browser-facing JS methods. Introduce an internal submit/step/drain boundary for the Wasm build. | Browser `run()` and `cancel()` still behave as they do today. The browser can translate service events into the existing response contract. |
| Storage | Keep the existing OPFS and mounted-file handling at the browser boundary. Fabric owns in-memory model, slot, and cache state. | The host can preserve read-only large-file mounts, atomic checkpoint publication, and the current cache lifetime across reloads. [Browser storage contract](../../llm-llamacpp/docs/browser.md) · [OPFS API](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/getDirectory) |
| GPU and fit | Preserve WebGPU capability detection, CPU fallback, and current `assessFit()` results. | Adapter limits such as maximum buffer size can inform allocation. They cannot give the service a current free-VRAM measurement. [WebGPU limits](https://www.w3.org/TR/webgpu/#limits) |

Wasm pthreads could be evaluated later as an optional build for applications that control their isolation headers. That still needs browser-specific filesystem and WebGPU suspension behavior. Keeping the current browser engine indefinitely is the lowest-effort fallback, with a separate scheduler and inference implementation to maintain.

## Implementation

### Reuse the existing browser host

The current web build links `llama`, `llama-common`, and `mtmd` statically and compiles the addon's legacy `LLM_ENGINE_SOURCES`. Its binding has a single-request path and an existing `qvac_web_submit`/`qvac_web_step` pump for concurrent requests. The JS serializes Wasm calls and routes events using the existing job and batch sequence IDs. Retain that host pump and the SDK's Worker lifecycle. Under an opt-in web target, replace the legacy inference sources with the Fabric service and use the pump for both `parallel: 1` and concurrent inference. Keep the current asset names and Memory64 probe. [Web build target](../../llm-llamacpp/web/CMakeLists.txt) · [Browser binding](../../llm-llamacpp/binding.browser.js) · [SDK worker bundle](../../sdk/scripts/build-browser-worker.mjs)

### Make the server context drivable without a native thread

The native PoC starts a context thread in `qvac_fabric_server_create_ex()`. `server_queue::start_loop()` also starts a helper that handles eligible tasks during `yield_to_queue()`. `qvac_fabric_server_run()` waits for results and translates streaming response text. Wrapping that blocking entry point with Asyncify would preserve the thread and wait-point dependencies. [Fabric service source](https://github.com/tetherto/qvac-fabric/blob/6e8e736fec75cf10c91018dc13093ec21cbda4b0/tools/server/qvac-server.cpp) · [Server queue source](https://github.com/tetherto/qvac-fabric/blob/6e8e736fec75cf10c91018dc13093ec21cbda4b0/tools/server/server-queue.cpp)

1. Factor a queue iteration into shared task admission and slot advancement. The native driver retains its waits and helper thread. The cooperative driver initializes without either thread, uses the same `update_slots()` path, and returns control after one work unit. Audit `yield_to_queue()` sites for decode, image projection, and speculative work. Preserve task ordering and exception handling when their work runs on the cooperative owner. Measure long CPU prefill and image projection separately. One scheduler step only bounds the number of work units, and may still take too long for responsive cancellation.
2. Reuse request preparation, cache leasing, and terminal statistics in Fabric. Provide nonblocking event draining and keep admitted jobs and their staged media alive until the terminal event. The browser bridge maps events to the existing JS job format. Prefer shared structured results when extracting this boundary so the browser can consume output and stats without going through the native adapter's SSE serialization. Keep the HTTP frontend optional.
3. Preserve the worker's one-call-at-a-time rule through WebGPU waits. While an Asyncify call is suspended, the JS host can mark a job cancelled. Apply cancellation at safe points and resolve it after the request releases its slot. Drain a bounded amount of output per turn and reschedule only when work is pending. Verify queued cancellation, an active request with a surviving peer, batch event order, and unload during pending work. [Emscripten asynchronous calls](https://emscripten.org/docs/porting/asyncify.html)

### Preserve browser file, memory, and capability semantics

Keep WORKERFS mounts for OPFS and SDK-mounted `File` objects so sharded GGUF, projector, LoRA, and draft files can be read without copying whole files into linear memory. Preserve browser read-based loading with memory mapping disabled. Keep bounded media staging and verify ownership and copies across scheduler steps. Keep named cache and training output publication in the browser host, including retryable writes, reload recovery, and its current Web Locks behavior. The existing web contract keeps sequence snapshots in worker memory even when `cache_checkpoint_storage` is set to `disk`. Test saved-cache round trips both ways between the old and new browser builds before cutover. [File mounts](../../llm-llamacpp/browser/model-files.js) · [Browser storage and cache contract](../../llm-llamacpp/docs/browser.md)

Keep the existing fit reasons and load-time validation. Validate wasm32 and Memory64 independently. The current limits are 4 GiB and a configured 16 GiB of linear memory, respectively. WebGPU buffer and binding limits are separate. Measure Wasm heap high-water mark, model and projector load, device loss and reload, and cancellation latency in addition to tokens per second. Training uses the shared finetuner with cooperative progress, cancellation, and checkpoint callbacks. Fabric holds exclusive access to the model and restores the normalized load configuration before reopening inference. The Worker publishes completed checkpoint and adapter files through OPFS.

### Align release source and test the shipped artifacts

The standard web build pins Fabric `12429.3.0` at `3f677392e141`. The opt-in build uses the same Fabric commit as the native vcpkg overlay and verifies the archive digest. Both builds use the pinned Emscripten and Dawn toolchain. For production, generate or verify the web source lock from the shipped Fabric tag and source provenance. The SDK validation app must explicitly resolve the intended LLM package since the inference manifest in this checkout pins `0.79.0`. [Browser source lock](../../llm-llamacpp/web/source-lock.json) · [Browser service source lock](../../llm-llamacpp/web/server-poc-lock.json) · [Source-pin check](../../llm-llamacpp/scripts/__tests__/web-fabric-pin.test.js) · [Inference package manifest](../../inference/package.json)

## Validation sequence

1. Build an opt-in, socket-free wasm32 service and run it in a real browser Worker on the local Linux machine. Use a pinned small model, force CPU, and compare the installed published browser engine, the legacy web build from the same Fabric source, and the cooperative build. This separates source or toolchain changes from the change in scheduling. Run text streaming, token counting, active and queued cancellation, repeat load/unload, and at least two simultaneous requests.
2. Run the same cases on the real WebGPU adapter, verify that the workload used WebGPU, and repeat with Memory64 and CPU fallback.
3. Complete feature parity and validate through a clean package install and the existing SDK browser examples. Cover ordered image input, cache persistence and cross-version reads, large and sharded model mounts, tool and reasoning output, draft-model generation, LoRA, and training pause/resume. Exercise both loader/Wasm asset pairs through the supported bundlers and complete the existing browser support matrix.
4. After feature parity and functional validation are complete, run the release performance comparison. Alternate legacy and candidate runs using the same browser build, machine, models, and hosting settings. Verify matching work and outputs. Compare median first-token latency, prefill and decode throughput, cancellation latency, and load time. Record peak memory and compressed package size. Apply the existing 110% latency and 90% throughput gates for cold and warm-cache cases before replacing the default engine.

### Linux wasm32 text proof

Chromium 145 ran the opt-in service on CPU in a Dedicated Worker with the public addon API and an OPFS-mounted Qwen3-0.6B Q8_0 model. A standalone request streamed eight tokens. Two concurrent requests both streamed before one was cancelled. The cancelled request resolved with partial output, its peer completed 64 tokens, and a subsequent request streamed eight tokens. The completed text, prompt counts, and generation counts matched the legacy engine built from the standard source pin and from the candidate Fabric source. Both reused the in-memory prompt and evaluated one token on the follow-up.

The service reported 28 resident cache tokens after the initial eight-token response and the legacy engine reported 29. Fabric counts the tokens already decoded into the KV cache. The final sampled token enters the cache when a later step decodes it. [Cache token accounting](README.md#cachetokens-reporting)

### Windows hardware WebGPU and Memory64

On Windows x64, Chrome 159 ran both the legacy and cooperative engines on the RTX 3080 Ti Laptop GPU with both wasm32 and Memory64. The harness passed the NVIDIA Float16 flag and selected the discrete DXGI adapter by LUID on this hybrid GPU system. It verified that the engine requested a hardware device with `shader-f16` and reported `backendDevice: 'gpu'` in inference results. All four runs streamed text, cancelled one of two live requests, completed the other, and reused the in-memory prompt on a follow-up.

The CPU Memory64 check loaded Qwen3-0.6B Q8_0 with a 40,960-token context. The harness read the actual Wasm memory buffer before model load, after load, and after generation. Both builds started at 16 MiB and grew past 4 GiB during model load. The legacy engine reached 6,050,283,520 bytes (5.63 GiB), and the cooperative engine reached 6,038,749,184 bytes (5.62 GiB). Both streamed the same output and reported 21 prompt tokens and eight generated tokens.

The 45 browser binding tests and 15 packaging, event-ordering, and source-pin checks passed. The installed SDK test, wider browser feature parity, and release performance gates remain open. [Reproduction](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)

### Browser image input

The cooperative build loads the projector through the existing OPFS mount and passes the browser's staged image bytes to Fabric in prompt order. Fabric prepares the same multimodal tasks used by the native service and reports image tile counts in the terminal statistics.

On Qwen3.5, batching equal-sized still images exposed a buffer sizing error. The encoder generated embeddings for both images, while the token count applied video frame merging and reserved room for one. Fabric now sizes still-image batches for every image and keeps video and tiled layouts in their own chunks.

Chrome 159 on Windows x64 ran the image suite against the legacy build and the PoC. Both rejected a corrupt image, then streamed `red` for a single PNG and for an ordered PNG and JPEG pair. Reversing the pair produced `blue`. The single image used 78 prompt tokens and one image tile. Each ordered pair used 143 prompt tokens and two image tiles. Those results matched on wasm32 CPU and on hardware WebGPU with both wasm32 and Memory64. The wasm32 WebGPU comparison also passed with the default in-memory cache settings. [Image harness](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)

### Explicit batch input

The browser bridge forwards each group's prompt IDs and staged media to the cooperative service. Fabric prepares the group before admission, schedules each prompt on its own slot, and sends per-item stream events followed by an ordered result. Cancellation uses the same slot-admission boundary as the legacy scheduler. If a multi-item group still has a prompt that has never reached a slot, cancellation rejects the group. Once every prompt has reached a slot, cancellation returns the partial outputs. A one-item group can return an empty partial result while queued.

Batch `ppTPS` uses Fabric's apportioned prompt work. The legacy browser counts elapsed intervals with group prefill in progress, so a decode step shared with unrelated work can affect the reported rate differently. Release performance validation will compare throughput separately after the remaining functionality has migrated.

On Linux x64 with Chromium 145, the completed batch outputs and token counts matched the legacy engine on wasm32 CPU and RTX 5090 WebGPU. The WebGPU runs also passed on Memory64 and confirmed hardware `shader-f16`. At the targeted cancellation trigger, Fabric had streamed one more token per item than legacy. Each engine returned exactly the text it had already streamed for that group, in input order, and emitted no further text for the cancelled group.

Corrupt image metadata produces the same message in both paths. Its code is `[ General :: InvalidArgument ]` rather than the legacy `[ LLM :: InvalidArgument ]`, because the shared engine raises it. For a batch, `run()` rejects before any item streams. For a direct request, `run()` returns a response and its `await()` rejects. A generation budget error is detected when the prompt reaches a slot. Earlier waves may have streamed by the time a later item exceeds its budget. [Batch harness](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)

### Error codes

Fabric names no addon in an error. Its cooperative driver reports each job failure as a neutral category: `invalid_argument`, `context_length_exceeded`, `cancelled` or `internal`. The addon's browser binding turns the category into its own error code, as the native binding does with Fabric's numeric statuses. Invalid arguments map to `[ General :: InvalidArgument ]` on both routes. The other categories carry only the message, with no `code`, as a job failure does on the native route. Another addon that moves to the browser engine supplies its own map.

### Browser named caches

Fabric owns cache selection and per-key scheduling. The browser host stages cache files and publishes saves through OPFS. The donor index retains up to 256 paths and a bounded set of cache manifests. Inference compares the reusable prefix of the target and the available donors. A donor file stays read-only, and a missing or incompatible donor falls back to another usable state or a cold prefill.

On the Linux RTX 5090, the legacy and Fabric builds evaluated 17 of 105 prompt tokens with a matching Qwen3.5 donor, including later reuse without naming the donor again. Missing donors and disabled sharing matched the cold run. On Qwen3, both builds also reused the shared portion of a partial donor, evaluating 18 of 122 tokens. The outputs and each donor's before-and-after file hashes matched.

Fresh Workers exchanged Qwen3.5 image caches in both directions on wasm32 and Memory64. Both explicit saves and unload autosaves reduced evaluated prompt tokens from 107 to 36 for a matching continuation. Replacing the red image with blue returned `blue` and evaluated 78 tokens, matching the cold blue control. The pure-text interchange also passed in both directions. [Image cache harness](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)

Sequential named prefill reports `generatedTokens`, `promptTokens`, and `TTFT` as zero and still reports the prefill rate and resident cache count. An identical warm prefill also reports zero prefill rate and keeps the full cache. Concurrent requests omit the serial vision counters. After cancelling an eight-step concurrent prefill before its first output, both engines reported 288 evaluated prompt tokens and zero generated tokens. An explicit save of a RAM-only key completed while two unrelated slots were generating and reopened with 32 evaluated prompt tokens versus 141 cold.

Both engines kept a reusable Qwen3.5 checkpoint when a divergent turn on the same key was cancelled during prefill. Fabric retained 102 cache tokens and legacy retained 91. The extra 11 cover the complete preceding assistant turn and are shared by both branches of the prompt. Their saved caches evaluated 22 and 33 prompt tokens on reload, respectively, versus 124 cold. Both produced the same output. When a speculative file donor's prefill was cancelled, Fabric retained the previous receiver cache and evaluated 32 prompt tokens on retry. Legacy evaluated 151. Cancellation after generation begins keeps the completed partial turn.

### Browser fit assessment and loading

Browser `assessFit()` uses Fabric's shared load normalization with the legacy browser option set. The Worker keeps the CPU file-existence shortcut and passes budgets as numbers with presence flags so Fabric can validate absent and non-finite values correctly. A valid GPU request still returns `unknown` with an empty device list.

The separate model load path runs the shared fitter. Plain browser text loads preserve the legacy total output reservation. Applying the server's one-row total to those loads reduced the WebGPU compute estimate by about 19 MiB relative to the legacy reservation on wasm32 for Qwen3-0.6B Q8_0, which moved one more layer to the GPU at the test budget. A legacy build from the same rebased Fabric reproduced the earlier estimate and placement. The browser path retains the per-sequence cap and the existing reservation for projected and speculative loads.

Chromium 145 on the RTX 5090 matched legacy validation on wasm32 and Memory64. In the load comparison, the harness reserved enough of the adapter's reported limit to leave an effective 840 MiB budget. It verified the final context and GPU layers from the loaded model and generated eight seeded tokens in each case.

| Load configuration | Context | wasm32 WebGPU layers | Memory64 WebGPU layers |
| --- | ---: | ---: | ---: |
| Unset context and default floor | 4096 | 27/29 | 28/29 |
| Unset context and explicit 8192 floor, in either option order | 8192 | 20/29 | 21/29 |
| Fixed 6144 context and a higher 8192 floor | 6144 | 23/29 | 24/29 |
| Fixed 6144 context with fitting off | 6144 | 29/29 | 29/29 |

[Browser fit harness](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)


### Browser LoRA training

On wasm32 and Memory64, Qwen3-0.6B Q8_0 completed two optimizer steps with the same 16 non-time metrics as legacy, on both NVIDIA WebGPU and Wasm CPU with F32 K and V caches. A fresh Worker loaded the 2,309,216-byte adapter from OPFS and generated matching output. The original model also accepted inference immediately after training.

The WebGPU lifecycle probe published a regular checkpoint at step one, paused at step two, and resumed in a fresh Worker from step three through step 24. The two engines matched all 123 recorded non-time metrics on each Wasm width. The live cancel returned `PAUSED` and left no pause checkpoint. Wasm32 also matched legacy when storage rejected a checkpoint marker or final adapter write and the Worker retried publication. [Browser training harness](../../llm-llamacpp/docs/browser.md#opt-in-fabric-service-proof)

Legacy Wasm CPU training with the default F16 cache tripped a grouped outer-product assertion in the shared CPU backend. The paired CPU comparison uses explicit F32 K and V. The backend correction has a standalone model-free regression. [Fabric PR #771](https://github.com/tetherto/qvac-fabric/pull/771)

### Browser speculation

Qwen3.5-0.8B MTP used both inline and external draft heads on wasm32 and Memory64. On the paired CPU runs, both engines returned the same seeded text, with 27 drafted and 21 accepted tokens in the 32-token completion. A one-token completion reported zero in both counters, an explicit group reported 48 drafted and 45 accepted tokens, and the plain model omitted both counters.

Inline and external MTP both reproduced an empty-tensor allocator assertion under WebGPU in legacy and the migration build. A standalone allocator fix passed the external wasm32 MTP reproducer on the RTX 5090 with the same model and settings. [Fabric PR #774](https://github.com/tetherto/qvac-fabric/pull/774)

### Installed SDK model loading

A clean Vite consumer installed the staged SDK and inference packages at 0.27.0 and separate legacy and Fabric builds of the addon at 0.80.2. The Fabric package was built from `a29c101e3` through the pinned browser build. Both emitted matching seeded output from a single-file Qwen3-0.6B Q8_0 and from the same model split into three GGUF files. Omitting a sibling yielded `MODEL_LOAD_FAILED` before the engine loaded. Production builds emitted both Wasm assets with the same digests as their package manifests. Chromium selected Memory64 normally. For the installed wasm32 run, the smoke simulated a failed Memory64 capability probe inside the Worker.

### Browser request behavior and recovery

Paired WebGPU runs retained loaded reasoning budgets for omitted and null request values. Explicit reasoning overrides, tool selection, schema output and `calcTokens()` matched the legacy fixtures. Invalid option types fail admission. Malformed constraints and required tools omitted by the template fail when awaiting the response. The template-omission fixture reported two dropped definitions in a batch and zero with all definitions present. A model-supplied Jinja template with supported `low` and `high` reasoning effort produced the same output and counts on both Wasm widths. Unsupported effort and effort with a zero budget return the legacy terminal validation error.

A malformed LoRA file and an incompatible draft file report the legacy load error and allow unload and a fresh valid load in the same Worker. The induced Wasm trap retired its jobs and reloaded a fresh module with matching output on both Wasm widths. On the RTX 5090, destroying the actual submitted device in wasm32 caused one terminal error and allowed a fresh NVIDIA device and successful inference on both engines.
