# QVAC SDK Architecture

[Yuri Samarin](https://github.com/yuranich) · QVAC Team

Last updated December 10, 2026

- [C4 Model Reference](https://c4model.com/)
- [Agent Integrations](./AGENT-INTEGRATIONS.md)
- [Architecture Principles](./PRINCIPLES.md)

## Product Executive Summary

QVAC SDK runs models and works with vector indexes on the device. The same inference engine serves two entry points.

- **Worker-backed.** `@qvac/sdk` hosts the worker for TypeScript applications. `tetherto-qvac-sdk`, the Kotlin SDK, and the Swift SDK provide typed clients for the same worker contract. A bare-stow harness starts the Bare worker and gives the client an IPC stream. The worker owns the engine and its native addons.
- **Direct Bare.** A Bare application imports `@qvac/inference`, registers its plugins, and calls the engine in its own process.

The process that starts a runtime, by either path, is its owner. Other processes of the same user can share that runtime: the owner mints a session token, and a caller process connects with it over a local socket and gets one session, limited to the grant the owner chose. A caller runs no engine of its own.

The engine owns request dispatch, caller sessions, loaded models, artifact resolution, and vector indexes. It loads model files from a local path or a cache populated through HTTP, the QVAC Model Registry, or Hyperdrive. An application can also opt in to GGML RPC devices for supported model loads.

## System Context Diagram

![System Context Diagram](puml/images/01-system-context.png)

[PlantUML source](puml/01-system-context.puml)

*Blue identifies the SDK. Grey boxes identify external systems. Arrows show the direction of the dependency.*

The registry supplies catalog data and model blobs through Holepunch. Direct HTTP downloads and native GGML RPC use their own network paths.

## Container Diagram

![Container Diagram](puml/images/02-container.png)

[PlantUML source](puml/02-container.puml)

*Boxes show the host, worker, and engine roles. Cylinders show persistent stores. Grey boxes show model sources.*

The host client owns the application-facing API and its connection to the worker. The worker owns the inference engine and performs model I/O. The [deployment diagram](#deployment-diagram) shows which boundaries cross an OS process.

## Component Overview

![Component Overview](puml/images/03-component-overview.png)

[PlantUML source](puml/03-component-overview.puml)

*The host connects to the worker over IPC. Calls from the worker bridge into the inference engine stay in process.*

The worker bridge adapts the language-neutral RPC contract to the engine's `send`, `stream`, and `duplex` entry points. Its request-serving code lives in `@qvac/inference` (`src/endpoint`), so the SDK worker and a direct Bare host serve a bare-rpc stream the same way: the owner's IPC stream as the owner, and each connection of a caller process as that caller's session. Dispatch validates the caller and routes each operation to the engine subsystem that owns it.

## Worker Generation & Bundle System

The SDK's `bundleSdk` function reads the plugin list and optional RPC server provider from `qvac.config.{json,js,ts}`. It writes `qvac/worker.entry.mjs`, which imports the selected plugins and calls `startWorker` from `@qvac/sdk/worker`. Bare-stow packages the entry with a launcher and harness for the selected target and host language.

`qvac sdk bundle` accepts `bare-sidecar`, `react-native`, and `pear-runtime` for `--target`, and `javascript` and `python` for `--language`. The Kotlin runtime build scripts call `bundleSdk` directly with `target: 'bare-kit'` and `language: 'kotlin'`, and the Swift SDK's with `target: 'bare-kit'` and `language: 'swift'`. A Swift app with its own plugin list calls `bundleSdk` the same way.

| Target | Host and launcher | Native addon packaging |
|---|---|---|
| `bare-sidecar` | JavaScript desktop or Python starts a Bare subprocess | Prebuilds accompany the bundle |
| `pear-runtime` | The JavaScript harness launches the bundle through the registered Pear runtime | Prebuilds accompany the bundle |
| `react-native` | Expo starts a BareKit worklet through the generated JavaScript harness | Expo prebuild links the selected addons into BareKit |
| `bare-kit` (Kotlin build scripts) | The Kotlin harness starts a BareKit worklet on Android or desktop JVM | Android links addons into the selected profile's AAR. The experimental JVM host embeds the bundle and desktop native resources |
| `bare-kit` (Swift) | The Swift harness starts a BareKit worklet on iOS or macOS | The worker and each native addon ship as xcframeworks in a Swift package |

The JavaScript harness is written under `qvac/worker/` by default, with its entry module, manifest, and bundle. Python can use a generated harness for a custom bundle or the worker shipped in the release wheel. Kotlin and Swift profile builds generate their language's harness and package it with their worker and selected addons. The bundle verifier checks native prebuilds for the selected targets before replacing an existing bundle. Split addon packages resolve their platform-specific prebuilds through `#host-addon`.

**TypeScript desktop worker resolution**

1. `QVAC_WORKER_PATH`, pointing to a bundled worker directory or an unbundled worker entry.
2. The worker bundled with Electron under its resources directory.
3. `qvac/worker/` in the project.
4. `qvac/worker.entry.mjs` in the project, launched unbundled.
5. The SDK's unbundled default entry, with all built-in plugins.

The Pear client selects a `pear-runtime` bundle from the applicable directory locations. On a sidecar host an unbundled entry uses the SDK's shim and the installed native prebuilds. It connects through the same bare-stow IPC interface as a bundle. See [Python worker resolution](../../packages/sdk-python/README.md#worker-resolution), [Kotlin packaging](../../packages/sdk-kotlin/README.md#package-naming), and [Swift worker profiles](../../packages/sdk-swift/README.md#use-a-published-worker-profile).

## Deployment Diagram

![Deployment Diagram](puml/images/04-deployment.png)

[PlantUML source](puml/04-deployment.puml)

*Process boundaries show where the host, Android service, and worker run. Arrows identify the IPC path for each deployment.*

| Platform | Worker placement | Client-to-worker path |
|---|---|---|
| Node.js, Bun, Electron | Separate Bare subprocess | bare-stow over the `bare-sidecar` IPC pipe |
| Python | Separate Bare subprocess | bare-stow over the `bare-sidecar` wheel's IPC pipe |
| Pear with `@qvac/sdk/pear` | Worker launched by the registered Pear runtime | bare-stow over the Pear worker pipe |
| Expo / React Native | BareKit worklet in the app process | bare-stow over worklet IPC |
| Kotlin Android (embedded) | BareKit worklet in the app process | bare-stow over worklet IPC |
| Kotlin Android (bound service) | BareKit worklet in the app-private `:qvac_worker` process | Android Binder to `QvacWorkerService`, then bare-stow over worklet IPC |
| Kotlin desktop JVM (experimental) | BareKit worklet inside the JVM process | bare-stow over worklet IPC |
| Swift iOS and macOS | BareKit worklet in the app process | bare-stow over worklet IPC |
| Direct Bare | Engine inside the Bare application | In-process calls |

TypeScript, Python, Kotlin, and Swift use their language's bare-rpc implementation for the worker connection. See the [Android service transport](../../packages/sdk-kotlin/README.md#android) and [desktop JVM host](../../packages/sdk-kotlin/README.md#desktop-jvm).

A runtime listens for callers once its owner mints the first session token. The socket is a Unix domain socket under `<home>/.qvac/runtimes/`, or a named pipe on Windows, that only the current user can open. A caller is a process with no runtime of its own:

| Caller | Connects with |
|---|---|
| Bare program | `connectSession` of `@qvac/inference`, on `bare-pipe` |
| Node.js, Bun, Electron | `connectSession` of `@qvac/sdk`, on `node:net` |
| Python | `connect_session` of `tetherto-qvac-sdk`, on asyncio |
| Kotlin desktop JVM (JDK 16 or newer) | `connectSession`, on a Unix domain socket channel |
| Swift on macOS | `QvacSession.connect`, on a Unix domain socket |

A runtime on iOS or Android accepts no callers: `mintSessionToken` fails with `SessionEndpointUnavailableError`. Only the app that owns the runtime can reach it there, and a worklet is a thread of the app's process, so a second worklet as a caller would not be isolated from the owner. The app uses `openSession()` for a limited handle. `connectSession` of `@qvac/sdk` in React Native JavaScript rejects with `SessionConnectUnavailableError`, and `QvacSession.connect` on iOS throws a `QvacError` of kind `.clientSessionConnectUnavailable`.

## RPC Communication Flow

![Bare Worker Lifecycle and RPC](puml/images/05-rpc-communication-flow.png)

[PlantUML source](puml/05-rpc-communication-flow.puml)

*The harness owns launch and channel lifetime. Control frames carry worker state. Data frames carry bare-rpc calls and replies.*

The worker registers its plugins and binds the RPC endpoint before the harness reports `ready`. The host then sends `__init_config` with its runtime context and home directory, along with any custom configuration. Application calls start after the worker acknowledges initialization. Bare-stow frames both the RPC byte stream and the lifecycle signals, including `ready`, `error`, `exit`, and `terminate`. The SDK contract supports request/reply, server streaming, and duplex calls.

A caller's connection carries the same bare-rpc frames with JSON bodies on the runtime's socket. Its first request, `__endpointHello`, names the protocol `qvac-runtime-endpoint` and its version, the id of the caller's token and a random value; the runtime refuses another protocol or version with `EndpointProtocolIncompatibleError` before any engine call. The runtime answers with its own random value and an HMAC-SHA256 proof that it holds the token. The caller checks that proof, then sends its own in `__endpointProve` and gets its session id and grant. Both proofs cover the socket's address and both random values, and the token itself never crosses the connection. Every later request is served as the owner's are, with the connection's session id put on it; `openSession`, `closeSession`, `__init_config` and the owner-only operations are refused. The protocol is in [`packages/inference/src/endpoint/protocol.ts`](../../packages/inference/src/endpoint/protocol.ts).

A client timeout, cancellation, or early stream close can abort the corresponding request in the engine. `deadlines.capabilities` configures opt-in queue, idle, and run deadlines by capability ID. The separate `deadlines.load.loadMs` limit starts after the download. A call can supply an unset limit or shorten a configured one.

During an orderly shutdown the harness sends `terminate`, and the worker closes the engine, draining work and releasing models, the registry store, and vector indexes. Host adapters supervise shutdown and stop an unresponsive worker.

## Domain Model Diagram

![Domain Model](puml/images/06-domain-model.png)

[PlantUML source](puml/06-domain-model.puml)

*The relationships show model sources and plugins, inference inputs and outputs, and how sessions own requests and keep models loaded.*

Calls without an explicit session run as the runtime owner. A caller session scopes requests by `(sessionId, requestId)`. `openSession({ grant })` can restrict calls through that handle to permissions such as `transcription/transcribe` or `runtime/loadModel`. An operation that requires a permission outside the grant fails with `CapabilityNotGrantedError`.

Sessions loading the same configuration share one native model instance through leases. Releasing the last lease unloads the model. A reload requires sole ownership of the model's leases.

Closing a session cancels and drains its requests, disposes its vector indexes, and releases its model leases. The owner controls runtime-wide operations such as shutdown, suspend, cache deletion, starting or stopping native RPC servers, and minting session tokens. The owner's model-wide cancel can reach work from all caller sessions. Session handles opened with `openSession()` coordinate callers inside a trusted process.

`mintSessionToken({ grant })` gives another process a descriptor: the runtime's address and a token that opens one session, once, within 60 seconds. `connectSession(descriptor)` in that process returns a session handle. The runtime closes a caller's session when its connection ends.

The owner can give a session `limits`: at most `maxActiveRequests` admitted and `maxQueuedRequests` waiting. The request registry enforces them when a request begins, before it does any work, and refuses a request beyond them with `SessionLimitExceededError`. A request held back by its own session's limit lets other sessions' requests pass it on a model's admission lane. `getSessionUsage()` reports each session's queued and active requests and its model leases, with ids, kinds and counts only; memory and compute of a shared model are not divided by session.

## Plugin Architecture

A `QvacPlugin` defines a canonical model type, addon metadata, a load-config schema, a model factory, and handlers. Plugins can also provide artifact resolution and memory-fit hooks. Handlers declare Zod request and response schemas for unary, streaming, and duplex operations. Direct Bare consumers register the plugins they need. The SDK default entry registers the built-in set, and a custom bundle registers its configured subset.

The optional `provides` field declares the capability contracts a plugin implements. Built-in plugins declare their contracts through this field. `registerPlugin` rejects invalid declarations, including mismatched handler call shapes. `getRuntimeCapabilities()` reports the contracts and major versions available from registered plugins.

| Plugin | Model type | Native addon |
|---|---|---|
| LLM completion | `llamacpp-completion` | `@qvac/llm-llamacpp` |
| Text embeddings | `llamacpp-embedding` | `@qvac/embed-llamacpp` |
| Decision | `llamacpp-decision` | `@qvac/embed-llamacpp` |
| Reranking | `llamacpp-rerank` | `@qvac/embed-llamacpp` |
| Image embeddings | `ggml-image-embedding` | `@qvac/classification-ggml` |
| Stereo depth | `ggml-stereo-depth` | `@qvac/classification-ggml` |
| Object pose | `ggml-object-pose` | `@qvac/classification-ggml` |
| Instance segmentation | `ggml-instance-segmentation` | `@qvac/classification-ggml` |
| Whisper | `whispercpp-transcription` | `@qvac/asr-ggml` |
| Parakeet | `parakeet-transcription` | `@qvac/asr-ggml` |
| MOSS transcription | `moss-transcribe` | `@qvac/asr-ggml` |
| BCI Whisper | `bci-whispercpp-transcription` | `@qvac/bci-whispercpp` |
| Translation | `nmtcpp-translation` | `@qvac/translation-nmtcpp` |
| TTS | `tts-ggml` | `@qvac/tts-ggml` |
| OCR | `ggml-ocr` | `@qvac/ocr-ggml` |
| Diffusion, video, upscale | `sdcpp-generation` | `@qvac/diffusion-cpp` |
| Audio generation | `audiogen-ggml` | `@qvac/audiogen-ggml` |
| Vision-language-action | `ggml-vla` | `@qvac/vla-ggml` |
| Classification | `ggml-classification` | `@qvac/classification-ggml` |

Custom plugin packages expose their manifest through a `/plugin` subpath. Built-in model-type aliases normalize to the canonical types before dispatch.

![Plugin Invocation Flow](puml/images/07-plugin-invocation-flow.png)

[PlantUML source](puml/07-plugin-invocation-flow.puml)

*The sequence follows one plugin invocation after dispatch receives it.*

A plugin operation inherits the calling session and abort signal. The plugin can pass that context to nested engine operations so cancellation follows the whole request.

`qvac sdk serve` can also invoke registered custom handlers over HTTP through `/qvac/v1/plugins/:name/invoke`. The route requires `--enable-admin` and uses the worker's plugin invocation API. See the [plugin invocation route](../../packages/sdk-tools/src/serve/extensions/default/routes/plugins.ts).

## Model Loading Flow

![Model Loading Flow](puml/images/08-model-loading-flow.png)

[PlantUML source](puml/08-model-loading-flow.puml)

*The flow shows how the engine resolves artifacts and either reuses a loaded model or loads a new one.*

The loader accepts local paths, source URIs, descriptors, and generated model constants shared across TypeScript, Python, Kotlin, and Swift. Downloads write to partial files and move them into place after verification. Per-resource file locks let processes sharing the models directory coordinate downloads and deletion.

Model files are shared by every app on a machine under `<home>/.qvac/models`. Each app, named by `appName`, hard links the files it uses into `<home>/.qvac/apps/<app>/` and loads through those links, so a file leaves the disk only when no app links it. KV caches are kept per app, and registry and Hyperdrive stores per running process under `apps/<app>/run/<n>/`. Deletion, `unloadModel({ clearStorage: true })` and the `cleanupStorage` call share one removal path, which drops only the calling app's link and never removes a model any process of that app has loaded. See [Model Cache](../../packages/inference/docs/model-cache.md#storage-layout). The runtime serializes loads by model ID. Reloading can change the loaded configuration while preserving the ID. If the loaded configuration differs from the original, a caller without a lease who requests the original configuration receives `ModelReconfiguredError`.

`assessModelFit` runs each supported addon's fitter in the engine process using a local file or a weightless registry description. Each fit request asks for no extra margin, except translation and OCR, which charge a padded allowance and are asked to keep the reserve free beyond it. The SDK sums the reported allocations by memory pool and compares each pool against the memory available to it, its free or total memory minus a reserve, which also catches devices sharing memory for a single model. The reserve is `reserveBytes`, or by default the smaller of 1 GiB and 10% of that pool's memory; a llama.cpp load that places itself keeps a set reserve free as its fit target. The engine's own verdict is reported and plays no part. It reports the settings it judged with, the reserve each pool kept, and why a result is unknown. The answer is advisory. The `modelFit` config group, overridden per call, sets that strategy and reserve. `qvac sdk fit` and the HTTP model-fit endpoint use the same assessment. At load time the fitter uses the resolved files. `modelFit.policy` can log the verdict, refuse an oversized load, or skip the check. See [Model Fit Assessment](../../packages/sdk/docs/contributors/assess-model-fit.md) and [Model Cache](../../packages/inference/docs/model-cache.md).

## Vector Indexes and Retrieval

The SDK provides embeddings and a session-owned vector index API. TurboVec runs index operations asynchronously on addon-owned threads. The engine serializes operations on each index and disposes that session's indexes when it closes.

Applications that need document ingestion, chunking, and scoped search use the standalone [`@qvac/rag`](../../packages/rag/README.md) library with a caller-owned Corestore and an embeddings port. `qvac sdk serve --openai` uses that library directly for `/v1/vector_stores`. `@qvac/sdk-tools` owns the vector stores and calls the SDK for embeddings. See [Migrate from the SDK RAG API](<../website/content/docs/rag/(v0.12)/migration.mdx>).

## Model Registry (Online Catalog)

The engine owns the `@qvac/registry-client` integration. The SDK exposes catalog listing, search, and lookup, and returned descriptors can be passed to `loadModel()` or `downloadAsset()`. Each process opens its own registry Corestore in its run folder, so no process waits on another's registry work. The store and its swarm close 30 seconds after the last registry operation ends and open again on the next one, so an app that is not using the registry holds no peer connections.

## Native GGML RPC

The engine can register an optional RPC server provider. In a worker bundle, select it through `rpcServerProvider`. The provider starts and stops native servers, and discovery uses a shared Hyperswarm topic to advertise and find candidate endpoints. The application passes selected endpoints and their device aliases to a supported model load. Native GGML RPC carries inference traffic over TCP or RDMA where supported. See the [SDK RPC server example](../../packages/sdk/examples/rpc-server.ts).

## Language Contract

The SDK exports the language-neutral worker contract on demand from its schemas and method registry with `npm run contract:export`. The JSON artifacts are written under [`packages/sdk/contract`](../../packages/sdk/contract/README.md).

| Artifact | Role |
|---|---|
| `schema.json` | Request and response JSON Schema and registered public constants |
| `manifest.json` | RPC methods, call shapes, and owner-only operations |
| `models.json` | Model constants and artifact metadata |

The contract JSON and generated client sources are build outputs. The Python, Kotlin, and Swift build, test, and packaging workflows export the contract and then generate typed calls, models, and constants. Each client supplies its own transport and lifecycle. The [SDK e2e catalog](../../packages/sdk-e2e/README.md) drives JavaScript, Python, Kotlin, and Swift runners, including the built Python wheel and the Kotlin Maven package. The [SDK release train](../ci/RELEASE-TRAIN.md) checks and publishes the packages in dependency order.

## Security Model

| Boundary | Mechanism |
|---|---|
| P2P model distribution | Hyperswarm encrypts connections with Noise |
| Model integrity | SHA-256 verification when the source supplies a checksum |
| Model cache | Paths are constrained to the cache layout, and app names are mapped to safe folder names. OS permissions govern on-disk access |
| Local worker IPC | The process pipe or worklet channel stays local to the trusted host |
| Runtime socket | A Unix domain socket in a directory only the user can open (mode 0700), or a named pipe restricted to the user. Another user's process cannot connect |
| Session tokens | 32 random bytes, one session, once, 60 seconds. The runtime keeps the token's id and proof key, not the token. Each side proves it holds the token with HMAC-SHA256 over its role, the socket address and both sides' random values, and the caller sends its proof only after checking the runtime's. A process that relays the socket under another address gets proofs that do not match. A wrong proof does not spend the token |
| Caller grants | A token always carries a grant. The runtime runs every request of the connection as its session and refuses operations outside the grant and the owner-only operations |
| Android service | A non-exported Binder service restricts binding to components under the owning application's UID |
| Native GGML RPC | Trusted private network. Native inference traffic is unauthenticated and unencrypted, and a discovery topic supplies no peer identity |

## Failure Modes

| Failure | Behavior |
|---|---|
| Download interrupted | Partial data remains available for HTTP range resumption or reuse of previously fetched P2P blocks |
| Model fails to load | The engine preserves the cause and leaves the model unregistered |
| Fit policy refuses the load | The engine rejects the load before the plugin allocates the model |
| Worker deadline expires | The caller receives `DeadlineExceededError`. The engine aborts the request and holds any occupied slot until teardown finishes |
| Worker crashes or is killed | The client rejects in-flight calls and invalidates runtime handles. A native fault in an embedded worker can terminate the app process |
| Runtime ends under a connected caller | Calls in flight reject with `EndpointConnectionLostError`; later calls fail in the caller with `SessionInvalidatedError` (`disconnected`) |
| Owner replaces a lost runtime | The replacement has a new `runtimeId`, no sessions and no models. A caller connects again with a descriptor the new owner mints; a descriptor of the lost runtime opens nothing |
| Token unknown, expired or used | `connectSession` rejects with `SessionTokenRejectedError` |
| Runtime unreachable when connecting | `connectSession` rejects with `EndpointConnectFailedError` within its time limit, 5 seconds by default; only a timed-out connect, or one refused at the connection limit, is `recoverable` |
| Plugin absent from the worker | Dispatch reports a missing plugin or handler |
| Reload attempted while another caller holds a lease | The engine rejects the reload and preserves the existing model |

## Native Addons Architecture

Fabric provides a shared GGML runtime with platform-specific prebuilds. Compatible addons load the platform runtime in the worker. Speech and audio generation addons use the same shared runtime. The plugin layer owns model-specific configuration and capability routing.

On Linux x64, the Fabric platform package brings in a separate, version-matched CUDA carrier. The llama.cpp addon also has an experimental WebAssembly and WebGPU build for direct browser use. See [Fabric packaging](../../packages/fabric/README.md#platform-packages) and the [llama.cpp browser guide](../../packages/llm-llamacpp/docs/browser.md).

- [Fabric platform packages](qips/fabric-platform-packages.md)
- [Addon C++ framework](../../packages/inference-addon-cpp/docs/architecture.md)
- [LLM completion](../../packages/llm-llamacpp/docs/architecture.md)
- [Embeddings](../../packages/embed-llamacpp/docs/architecture.md)
- [Speech-to-text](../../packages/asr-ggml/docs/architecture.md)
- [Translation](../../packages/translation-nmtcpp/docs/architecture.md)
- [Diffusion](../../packages/diffusion-cpp/docs/architecture.md)
- [Classification](../../packages/classification-ggml/docs/architecture.md)

## Cross-Cutting Concerns

- **Logging.** Addons forward logs to the worker. Clients can subscribe to a live log stream and configure level and console output.
- **Errors.** Structured errors carry numeric codes. Client, engine, and addon layers preserve the original cause when translating failures. See [Error Handling](../../packages/sdk/docs/contributors/error-handling.md).
- **Request cleanup.** The engine uses request contexts and disposable scopes for cancellation, concurrency admission, and cleanup. See [Request Lifecycle](../../packages/inference/docs/request-lifecycle.md).
- **Completion state.** The SDK sends full history and tool definitions on each cached turn. The llama.cpp addon matches the rendered token prefix against its cache. Supported parallel configurations share one KV buffer with per-slot limits. See [LLM KV Cache](../../packages/inference/docs/kv-cache.md) and [Continuous Batching](../../packages/llm-llamacpp/docs/continuous-batching.md).
- **Audio frames.** TTS encodes little-endian PCM as base64 inside the JSON response. Host clients decode the audio at the transport boundary.

## Repositories

| Directory | Role |
|---|---|
| [`packages/sdk`](../../packages/sdk) | TypeScript client, worker, bundling, contract generation, and default distribution |
| [`packages/inference`](../../packages/inference) | In-process inference engine, plugin contract, and the request serving and session endpoint every host uses |
| [`packages/sdk-python`](../../packages/sdk-python) | Python client and worker distribution |
| [`packages/sdk-kotlin`](../../packages/sdk-kotlin) | Kotlin client and BareKit hosts |
| [`packages/sdk-swift`](../../packages/sdk-swift) | Swift client, BareKit host, and worker profiles |
| [`packages/sdk-e2e`](../../packages/sdk-e2e) | Client-neutral end-to-end catalog and JavaScript, Python, Kotlin, and Swift runners |
| [`packages/sdk-tools`](../../packages/sdk-tools) | CLI, HTTP server, and worker build tooling |
| [`packages/registry-server`](../../packages/registry-server) | Model catalog, distribution service, and client |
| [`packages/rag`](../../packages/rag) | Standalone document ingestion and retrieval |
| [`packages/turbovec-ggml`](../../packages/turbovec-ggml) | Native vector index |
| [`packages/fabric`](../../packages/fabric) | Shared native GGML runtime |
