# QVAC SDK v0.27.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.27.0

QVAC SDK 0.27.0 lets processes of one user share a single runtime, each through a session limited to its own grant and request limits, and reports whether the runtime, each capability and each model is ready. The SDK now runs in the browser on WebGPU, ships a Swift client for iOS and macOS, runs decisions on `@qvac/decision-ggml` with image and audio input, and moves every addon to the fabric 0.38 set. It also adds reasoning effort, FLUX.2 on Core ML, faster and incremental vector index storage, and tool-call parsing for GLM-5.3, DeepSeek-V4.1 and Llama 3.x. The Python, Kotlin and Swift clients ship at the same version and their changes are listed under their own headings.

## Breaking Changes

### Every addon runs on fabric 0.38

0.26 shipped the fabric 0.36 addon set. This release moves every fabric addon to `@qvac/fabric` `^0.38.0`. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 122: a remote `@qvac/ggml-rpc-server` host must run a 0.15.x release to serve this client. 0.16.0 is built on fabric 0.39 and speaks protocol 123, so it cannot serve this release.

| Addon                       | 0.26.0    | 0.27.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.16.0` | `^0.17.0` |
| `@qvac/audiogen-ggml`       | `^0.14.0` | `^0.15.0` |
| `@qvac/bci-whispercpp`      | `^0.19.0` | `^0.20.0` |
| `@qvac/classification-ggml` | `^0.45.0` | `^0.46.0` |
| `@qvac/embed-llamacpp`      | `^0.62.0` | `^0.63.0` |
| `@qvac/ggml-rpc-server`     | `^0.14.0` | `^0.15.0` |
| `@qvac/llm-llamacpp`        | `^0.77.0` | `0.79.0`  |
| `@qvac/ocr-ggml`            | `^0.38.0` | `^0.39.0` |
| `@qvac/translation-nmtcpp`  | `^0.30.0` | `^0.32.0` |
| `@qvac/tts-ggml`            | `^0.19.0` | `^0.20.0` |
| `@qvac/turbovec-ggml`       | `^0.11.0` | `^0.12.0` |
| `@qvac/vla-ggml`            | `^0.41.0` | `^0.42.0` |

`@qvac/llm-llamacpp` is pinned to exactly `0.79.0`. `@qvac/diffusion-cpp` moves to `^0.38.3`, the first release with the FLUX.2 Core ML sidecars, and the SDK now depends on `@qvac/decision-ggml` `^0.2.0`.

Mobile apps move the fabric platform packages with the addons.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.1",
  "@qvac/fabric-ios": "0.36.1",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.38.0",
  "@qvac/fabric-ios": "0.38.0",
  "@qvac/turbovec-ggml": "^0.12.0"
}
```

The published `@qvac/rag` 0.13.0 declares `@qvac/turbovec-ggml` `^0.11.0`. An app that pairs it with this SDK needs the next `@qvac/rag` release, whose range accepts turbovec 0.12.

### Decisions run on `@qvac/decision-ggml`

`llamacpp-decision` models now load through `@qvac/decision-ggml`, which runs the upstream llama.cpp decision models (Laya, OpenJEV, LEV, KEV, CLEF and more) and accepts images and audio. Requests and answers follow that addon, so decision code needs changes.

**Before:**

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'gpu', flashAttention: 'off', threadsBatch: 4 }
})
const result = await decide({
  modelId,
  state,
  maxLen: 512,
  questions: {
    team: { type: 'choice', instructions: 'Which team?', criteria: ['billing', 'technical'], optionOrder: [1, 0] },
    refund: { type: 'noul', instructions: 'Asks for a refund.', labels: { false: 'no', true: 'yes' } }
  }
})
result.answers.team.answerConfidence
result.usage.truncated
```

**After:**

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'gpu', ctxSize: 4096, parallel: 2 }
})
const result = await decide({
  modelId,
  state,
  questions: {
    team: { type: 'choice', instructions: 'Which team?', criteria: { billing: 'Payments and refunds', technical: 'Bugs and outages' } },
    refund: { type: 'noul', instructions: 'Does the customer ask for a refund?' }
  }
})
result.answers.team.confidence
result.usage.inputTokens
```

What changes:

- Choice `criteria` maps each key to a description instead of listing keys. `maxLen`, `headMaxLen`, `optionOrder` and noul `labels` are removed from requests.
- Answers carry `confidence` on choice and score answers. `answerConfidence`, `action` and the noul `confidence` are removed, and `usage` reports input and output tokens instead of `stateTokens`, `stateTokensDropped`, `truncated`, `truncatedQuestions` and `options`.
- An input too long for the model fails with `REQUEST_VALIDATION_FAILED` instead of being cut to fit.
- A choice answer's `choice` is always a string, and a score answer's `legend` values are typed `unknown` instead of `string`.
- The load options `poll`, `pollBatch`, `threadsBatch`, `flashAttention`, `mainGpu`, `splitMode` and `tensorSplit` are removed. Of the legacy snake_case keys only `gpu_layers` and `batch_size` remain. `threads` no longer accepts negative values; use `0` for all CPUs.
- The six `LAYA_*` constants keep their names and now point at Laya files in the format `@qvac/decision-ggml` loads, so apps download the new files on first load.
- Apps that use `@qvac/inference` directly must install `@qvac/decision-ggml`, which replaces `@qvac/embed-llamacpp` as the decision plugin's optional peer. `@qvac/sdk` already depends on it.
- Discovery reports the `decision@2` contract, so delegated peers on an older version cannot serve decisions to clients on this one.

### Python client

Choice `criteria` is a dict of key to description, not a list.

```python
# Before
"criteria": ["billing", "technical"],

# After
"criteria": {"billing": "Payments and refunds", "technical": "Bugs and outages"},
```

### Kotlin client

Choice `criteria` is now `Map<String, DecideSingleRequestQuestionsValueChoiceCriteriaValue?>`, and the decision `FlashAttention` and `MainGpu` types are gone.

```kotlin
criteria = mapOf(
    "billing" to "Payments and refunds",
    "technical" to "Bugs and outages",
).mapValues { (_, description) ->
    DecideSingleRequestQuestionsValueChoiceCriteriaValue.Variant1(description)
}
```

## Deprecations

The schema keys deprecated in 0.26.0 are still accepted in this release, with a warning per key. They are removed in 0.28.0.

The SDK commands of `@qvac/cli` (`serve`, `bundle sdk`, `doctor`, `fit`, `configure`, `verify`, `storage` and `openai`) move to the new `@qvac/sdk-tools` package and its `qvac-sdk` command. `qvac` keeps running them, with a deprecation warning, until a later release removes it, and `npx qvac bundle sdk` becomes `npx @qvac/sdk-tools bundle sdk`. `qvac-sdk` runs as its own app, so it does not see model links and named KV caches that `@qvac/cli` saved; set `QVAC_APP_NAME=@qvac/cli` to keep using them.

## New APIs

### Share one runtime across processes

Each process that used QVAC started its own runtime and loaded its own copy of each model. Now the runtime's owner can mint a one-time session token, and another process of the same user connects with it to a session limited to that token's grant. The token works once, within 60 seconds, over a socket only the current user can open, and the runtime keeps at most 16 caller connections.

```typescript
import { mintSessionToken, connectSession, capabilityPermissions, CAPABILITY_CONTRACTS } from '@qvac/sdk'

// Owner process: a descriptor for one session limited to the grant
const { descriptor } = await mintSessionToken({
  grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
})

// Another process of the same user
const session = await connectSession(descriptor)
const { embedding } = await session.embed({ modelId, text: 'hello' })
await session.close()
```

Callers can be Node, Bun and Electron apps, the Python client, the Kotlin client on the JVM (JDK 16 or newer) and Bare programs through `@qvac/inference`. A runtime on iOS or Android, or in a browser, accepts no callers: `mintSessionToken` fails there with `SessionEndpointUnavailableError`. New errors cover a rejected token, a refused or lost connection and an incompatible protocol; the connection errors carry `recoverable`.

### Per-session request limits and a usage report

The owner can cap how many requests a session runs and queues at once, so one session cannot fill a model's queue or hold every slot. A request over the limit fails with `SessionLimitExceededError`, and other sessions' requests take a free slot ahead of one held back only by its own session's limit. `getSessionUsage()`, for the owner only, reports each session's limits, active and queued requests and model leases, without inputs, outputs or grants.

```typescript
import { openSession, mintSessionToken, getSessionUsage } from '@qvac/sdk'

const session = openSession({ grant, limits: { maxActiveRequests: 2, maxQueuedRequests: 4 } })
const { descriptor } = await mintSessionToken({ grant, limits: { maxActiveRequests: 1 } })

const { sessions } = await getSessionUsage()
```

### Runtime, capability and model readiness

`getReadiness()` and `watchReadiness()` report whether the runtime is running, whether each capability is ready and why not, and each model's state (`loading`, `ready`, `unloading`, `failed`, `unloaded`) with its reason. A session sees only the capabilities its grant covers. When the worker dies, the watch ends with a `stopped` runtime state, and the next worker reports a new `runtimeId`.

```typescript
import { getReadiness, watchReadiness } from '@qvac/sdk'

const { runtime, capabilities, models } = await getReadiness()
const completion = capabilities.find((c) => c.id === 'completion')
if (completion?.state !== 'ready') console.log(completion?.reason)

for await (const readiness of watchReadiness({ signal })) {
  if (readiness.runtime.state === 'stopped') break
}
```

### The SDK runs in the browser

In a browser, `@qvac/sdk` runs its worker as a Dedicated Worker and the LLM engine as WebAssembly, on WebGPU when the browser has an adapter with `shader-f16` and on the CPU otherwise. `loadModel`, `completion`, `cancel`, `batchCompletion`, `assessModelFit`, `finetune` and `close` work as on other platforms for the `llamacpp-completion` model type. Models download into the Origin Private File System, and `mountBrowserFile` and `mountBrowserFiles` read files the user picks in place.

```typescript
import { loadModel, mountBrowserFiles } from '@qvac/sdk'

const paths = await mountBrowserFiles(Array.from(input.files)) // all shards together
const modelSrc = paths.find((path) => /-0*1-of-\d+\.gguf$/.test(path)) ?? paths[0]
const modelId = await loadModel({ modelSrc, modelType: 'llamacpp-completion' })
```

Other model types, `translate()`, model archives, the peer-to-peer registry, delegated inference and `qvac.config` files are not available in a browser yet, and fail with their typed errors before any work starts. One origin shares one file system, so `appName` gives no isolation there and `cleanupStorage()` rejects with `CleanupStorageFailedError`.

### Decisions on images and audio, and model capabilities

Decision models can read images and audio passed as data URLs in `files`, with a projection model loaded alongside. `getLoadedModelInfo()` returns the loaded model's decision capabilities, so an app can tell whether it reads images or whether its `noul` answer is a probability. New load options are `ctxSize`, `ubatchSize`, `parallel`, `projectionModelSrc`, `imageMaxMegapixels` and `audioMaxSeconds`.

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { projectionModelSrc: mmprojSrc, imageMaxMegapixels: 12 }
})
const { decision } = await getLoadedModelInfo({ modelId })
if (decision?.images) {
  await decide({
    modelId,
    state: 'What does the picture show?',
    files: [pngDataUrl],
    questions: { colorful: { type: 'noul', instructions: 'Is the image colorful?' } }
  })
}
```

`qvac serve` passes `input_image` parts on `/v1/decisions` to `decide()` and returns a 400 when the model cannot read images or cannot answer a predicate question.

### Reasoning effort

`completion()` and `batchCompletion()` accept `generationParams.reasoningEffort`, so a request can ask a reasoning model to think less for a simple question or more for a hard one. Accepted values are `minimal`, `low`, `medium`, `high`, `xhigh` and `max`, and each model supports only some of them. `qvac serve` accepts the OpenAI `reasoning_effort` field, including `none`, which turns reasoning off.

```typescript
await completion({
  modelId,
  history: [{ role: 'user', content: 'Explain the tradeoffs.' }],
  generationParams: { reasoningEffort: 'low' }
})
```

### FLUX.2 on Core ML

On macOS and iOS, FLUX.2 [klein] 4B can run its denoiser and its Qwen3 text encoder on Core ML, from compiled sidecars in the registry. The new `initImageMode: 'initial' | 'reference'` picks SDEdit or reference editing for an init image; the registry's text-to-image exports edit in `'initial'` mode.

```typescript
const sidecars = 'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'
const modelId = await loadModel({
  modelSrc: FLUX_2_KLEIN_4B_Q4_0,
  modelType: 'diffusion',
  modelConfig: {
    prediction: 'flux2_flow',
    llmModelSrc: QWEN3_4B_Q4_K_M, // tokenizer only
    vaeModelSrc: FLUX_2_KLEIN_4B_VAE,
    coremlDiffusionModelSrc: `${sidecars}klein4b_512`,
    coremlTextEncoderModelSrc: `${sidecars}qwen3_te_512`
  }
})
```

`coremlDiffusionModelSrc` also takes an SD 1.x, 2.x or SDXL UNet, and `coremlUnetModelSrc` stays as its alias. Both Core ML keys are refused off Apple platforms, and a model loaded with a Core ML denoiser refuses LoRA.

### Vector index threads, incremental sync, fast writes and 3-bit storage

`createVectorIndex` and `loadVectorIndex` take `threads`, from 1 to 256. `index.sync({ path })` saves only what changed since the index last synced to that path, `index.write()` takes `durability: 'fast'` to skip disk flushes, and `VectorIndexStorage.TURBOVEC_Q3` adds 3-bit TurboVec storage. A loaded index now reports the storage its snapshot was written with.

```typescript
import { createVectorIndex, VectorIndexStorage } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 768, storage: VectorIndexStorage.TURBOVEC_Q3, threads: 8 })
await index.add({ ids, vectors })
await index.sync({ path: 'notes.tvim' }) // the first sync writes the whole file
await index.remove({ ids: ['42'] })
await index.sync({ path: 'notes.tvim' }) // later syncs save only the change
await index.write({ path: 'scratch.tvim', durability: 'fast' })
```

### GLM-5.3, DeepSeek-V4.1 and Llama 3.x tool calls

Tool calls from these models used to come back as plain text. `toolDialect` accepts `'glm'`, chosen automatically for GLM 4.5 and newer; the DeepSeek parser accepts V4.1's format; and the JSON parsers read Llama's `parameters`, unwrap `{"type": "function", ...}` calls and accept `;`-separated parallel calls. Loading a model with tools from an unknown family now logs a warning naming its architecture and the `toolDialect` override.

### expo-bare-kit apps share the SDK worker's Bare Kit

An app can hold only one Bare Kit. When the app's own `package.json` lists expo-bare-kit 0.4.1 or newer, `@qvac/sdk/expo-plugin` adds the SDK worker to expo-bare-kit's workers instead of adding its own Bare Kit, and `qvacWorkerOptions()` gives the app's own workers the options they must share. Apps without expo-bare-kit build as before.

```js
// app.config.js
import { qvacWorkerOptions } from '@qvac/sdk/expo-plugin'

export default ({ config }) => ({
  ...config,
  plugins: [...config.plugins, ['expo-bare-kit', { workers: [['app-worker.js', qvacWorkerOptions()]] }]]
})
```

The plugin refuses an expo-bare-kit whose bare-stow is older than 0.4.2. Prebuild fails with a clear message when the SDK's own Bare Kit module is still in the native project (run `npx expo prebuild --clean`).

### The model catalog is exported

`@qvac/sdk/models` exports `catalog`, typed `readonly RegistryItem[]`, so searching it compiles at any catalog size.

```typescript
import { catalog, WHISPER_TINY } from '@qvac/sdk/models'

const model = catalog.find((m) => m.name === name) ?? WHISPER_TINY
```

### Swift client

This is the first release of the Swift client, for iOS 15 and macOS 13 or newer on Apple silicon. It has the client library, `QvacSDK`, and `QvacBareKit`, which starts the worker inside the app as a Bare Kit worklet. Its types, methods and model list are generated from the same contract as the other clients, and it reaches parity with the Kotlin and Python clients, including transcription sessions and log streams.

Each SDK release publishes the package to [tetherto/qvac-sdk-swift](https://github.com/tetherto/qvac-sdk-swift) under the SDK's version, with ready-made worker products: `QvacWorkerAll`, `QvacWorkerAssistant`, `QvacWorkerLLM`, `QvacWorkerSpeech`, `QvacWorkerVision`, `QvacWorkerMedia` and `QvacWorkerRobotics`. Add the repository and the one product the app needs:

```swift
.package(url: "https://github.com/tetherto/qvac-sdk-swift", exact: "0.27.0")
```

```swift
import QvacBareKit
import QvacSDK

try await QvacClient.with(profile: .llm) { client in
    let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4)
    let run = try client.completion.run(modelId: modelId, prompt: "Name three colors.")
    for try await token in run { print(token, terminator: "") }
    try await client.models.unload(modelId)
}
```

### Python client

`mint_session_token` and `connect_session` share a runtime across processes, the session methods take `limits`, and the readiness requests come from generation. A watch raises `WorkerCrashedError` or `WorkerShutdownError` when the worker ends.

```python
access = await mint_session_token(client.transport, grant=["embedding/embed"], limits={"maxActiveRequests": 1})
session = await connect_session(access["descriptor"])  # in the other process
```

### Kotlin client

`mintSessionToken` and `connectSession` share a runtime across processes on the JVM (JDK 16 or newer); `connectSession` throws `UnsupportedOperationException` on Android. `QvacGenerationOptions` accepts `reasoningEffort`, `openSession` takes `limits`, and `SDK_LOG_ID` and `SDK_ALL_LOG_ID` are public constants in `io.tether.qvac.sdk.generated`, with `serverLogs()` defaulting to `SDK_ALL_LOG_ID`.

```kotlin
val access = client.mintSessionToken(MintSessionTokenRequest(grant = listOf("embedding/embed")))
val session = connectSession(access.descriptor) // in the other process
```

## Features

`assessModelFit` now assesses `llamacpp-rerank` loads with the embedding fitter instead of answering `unknown`.

## Bug Fixes

In the Python client, `SDK_LOG_ID` was `"__sdk__"`, while the worker publishes its own logs under `"__engine__"`, so a stream on it never received the SDK server's logs. Both clients now generate their log stream ids from the contract.

A finetune left over from before an unload could clear or hide the next run on the reloaded model, letting a second finetune start on a model still training, and a request reusing a reserved finetune's request id could abort it. Both are fixed.

Assessing fit for a model that is not on disk now stages the registry's fit stub in a directory of its own, and refuses a stub hash that is not 64 hex characters before anything downloads.

A process that quit while sizing models, which the desktop app does at launch, left fit markers behind that the next launches read as crashes, so after two ordinary quits the model's fit answered `unknown` for 7 days. A process now clears its fit markers when it exits; a kill or a native crash still leaves them. Fits of one engine also run one at a time, so a quit waits for the fit in progress instead of every fit already started.

Mobile worker bundles are minified again, now that Bare 1.40 reads the exports of minified CommonJS modules.

## Model Changes

### Added

Multimodal:

```
VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_490M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0
```

Image generation:

```
SDXS_512_TINYSDDISTILLED_0_4B_Q8_0
```

### Updated

These decision constants keep their names and point at Laya files in the format `@qvac/decision-ggml` loads:

```
LAYA_421M_F16
LAYA_421M_Q8_0
LAYA_MULTILINGUAL_322M_F16
LAYA_MULTILINGUAL_322M_Q8_0
LAYA_TYPED_DECISIONS_421M_F16
LAYA_TYPED_DECISIONS_421M_Q8_0
```
