# 🔌 API Changes v0.27.0

## Add the Swift SDK for iOS and macOS

PR: [#5826](https://github.com/tetherto/qvac/pull/5826)

```swift
import QvacBareKit
import QvacSDK

try await QvacClient.with(profile: .llm) { client in
    let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4) { progress in
        print("Downloading: \(Int(progress.percentage))%")
    }

    let run = try client.completion.run(modelId: modelId, prompt: "Name three colors.")
    for try await token in run { print(token, terminator: "") }

    let session = try await client.openSession(name: "assistant", grant: ["completion/completionStream"])
    let answer = try await session.client.completion.run(modelId: modelId, prompt: "Hello").text()
    try await session.close()

    try await client.models.unload(modelId)
}
```

---

## Run the SDK in the browser on WebGPU

PR: [#5955](https://github.com/tetherto/qvac/pull/5955)

```typescript
import { loadModel, mountBrowserFiles } from '@qvac/sdk'

const paths = await mountBrowserFiles(Array.from(input.files)) // all shards together
const modelSrc = paths.find((path) => /-0*1-of-\d+\.gguf$/.test(path)) ?? paths[0] // first shard
const modelId = await loadModel({ modelSrc, modelType: 'llamacpp-completion' })
```

---

## Hand Bare Kit to expo-bare-kit when the app installs it

PR: [#5958](https://github.com/tetherto/qvac/pull/5958)

```js
// app.config.js: an app's own expo-bare-kit workers share the SDK worker's options
import { qvacWorkerOptions } from '@qvac/sdk/expo-plugin'

export default ({ config }) => ({
  ...config,
  plugins: [
    ...config.plugins,
    ['expo-bare-kit', { workers: [['app-worker.js', qvacWorkerOptions()]] }]
  ]
})
```

---

## Expose reasoning effort in SDK completions and serve

PR: [#6053](https://github.com/tetherto/qvac/pull/6053)

```ts
await completion({
  modelId,
  history: [{ role: 'user', content: 'Explain the tradeoffs.' }],
  generationParams: { reasoningEffort: 'low' }
})
```

```kotlin
QvacGenerationOptions(reasoningEffort = "low")
```

```json
{ "model": "gpt-oss", "messages": [...], "reasoning_effort": "low" }
```

---

## Expose TurboVec threads, incremental sync, fast writes and Q3 storage in the SDK vector index

PR: [#6109](https://github.com/tetherto/qvac/pull/6109)

```typescript
import { createVectorIndex, loadVectorIndex, VectorIndexStorage } from '@qvac/sdk'

await using index = await createVectorIndex({
  dim: 768,
  storage: VectorIndexStorage.TURBOVEC_Q3,
  threads: 8
})
await index.add({ ids, vectors })

await index.sync({ path: 'notes.tvim' }) // the first sync writes the whole file
await index.remove({ ids: ['42'] })
await index.sync({ path: 'notes.tvim' }) // later syncs save only the change

await index.write({ path: 'scratch.tvim', durability: 'fast' })

const reloaded = await loadVectorIndex({ path: 'notes.tvim', threads: 4 })
reloaded.storage // 'turbovec-q3'
```

---

## Processes share one runtime, each confined to its own session and grant

PR: [#6131](https://github.com/tetherto/qvac/pull/6131)

```typescript
import { mintSessionToken, connectSession, capabilityPermissions, CAPABILITY_CONTRACTS } from '@qvac/sdk'

// Owner process: a descriptor for one session limited to the grant, usable once within 60 s
const { descriptor } = await mintSessionToken({
  grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
})

// Another process of the same user: the same QvacSession handle openSession() returns
const session = await connectSession(descriptor)
const { embedding } = await session.embed({ modelId, text: 'hello' })
await session.close()
```

```typescript
const session = await connectSession(descriptor)
const reply = await session.request({ type: 'embed', modelId, text: 'hello' })
```

```python
access = await mint_session_token(client.transport, grant=["embedding/embed"])
session = await connect_session(access["descriptor"])  # in the other process
```

```kotlin
val access = client.mintSessionToken(MintSessionTokenRequest(grant = listOf("embedding/embed")))
val session = connectSession(access.descriptor) // in the other process; JVM (JDK 16+)
```

---

## Report runtime, capability and model readiness

PR: [#6132](https://github.com/tetherto/qvac/pull/6132)

```typescript
import { getReadiness, watchReadiness } from '@qvac/sdk'

const { runtime, capabilities, models } = await getReadiness()
const completion = capabilities.find((c) => c.id === 'completion')
if (completion?.state !== 'ready') console.log(completion?.reason)

for await (const readiness of watchReadiness({ signal })) {
  if (readiness.runtime.state === 'stopped') break
}
```

---

## Per-session request limits and usage report

PR: [#6159](https://github.com/tetherto/qvac/pull/6159)

```typescript
import { openSession, mintSessionToken, getSessionUsage, SessionLimitExceededError } from '@qvac/sdk'

const session = openSession({ grant, limits: { maxActiveRequests: 2, maxQueuedRequests: 4 } })
const { descriptor } = await mintSessionToken({ grant, limits: { maxActiveRequests: 1 } })

// Owner only: requests and model leases per session
const { sessions } = await getSessionUsage()
```

```python
session = await client.open_session(limits={"maxActiveRequests": 2, "maxQueuedRequests": 4})
access = await mint_session_token(client.transport, grant=[], limits={"maxActiveRequests": 1})
```

```kotlin
val session = client.openSession(limits = OpenSessionRequestLimits(maxActiveRequests = 2, maxQueuedRequests = 4))
```

---

## Run FLUX.2 on Core ML through the SDK with diffusion-cpp 0.38.3

PR: [#6174](https://github.com/tetherto/qvac/pull/6174)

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

// Edit with the text-to-image export: SDEdit at the export's size.
diffusion({ modelId, prompt: 'a watercolor', initImage, initImageMode: 'initial', strength: 0.6, width: 512, height: 512 })
```

---

## Parse GLM-5.3, DeepSeek-V4.1 and Llama 3.x tool calls

PR: [#6196](https://github.com/tetherto/qvac/pull/6196)

```ts
completion({ modelId, history, tools, stream: true, toolDialect: 'glm' })
```

---

## Bring the Swift SDK to parity with Kotlin and Python

PR: [#6202](https://github.com/tetherto/qvac/pull/6202)

```swift
let transcription = client.speech.transcribeSession(modelId: whisperId, emitVadEvents: true)
try transcription.write(audioChunk)
transcription.end()
for try await event in transcription {
    if case .text(let text) = event { print(text) }
}

for try await entry in client.logs.model(modelId) { print(entry) }
```

---

## Add VisionPsy2 model constants and export the catalog view

PR: [#6212](https://github.com/tetherto/qvac/pull/6212)

```typescript
import { catalog, WHISPER_TINY } from '@qvac/sdk/models'

// `catalog` is `readonly RegistryItem[]`, so searching it compiles at any catalog size.
const model = catalog.find((m) => m.name === name) ?? WHISPER_TINY
```

```
VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_490M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0
SDXS_512_TINYSDDISTILLED_0_4B_Q8_0
```

---

## Generate the log stream ids for Python and Kotlin from the contract, run kv-cache step tests on Kotlin Android

PR: [#6229](https://github.com/tetherto/qvac/pull/6229)

```kotlin
import io.tether.qvac.sdk.generated.SDK_ALL_LOG_ID
import io.tether.qvac.sdk.generated.SDK_LOG_ID

client.serverLogs(SDK_LOG_ID).collect { println(it.message) }   // the worker's own logs
client.serverLogs()                                             // defaults to SDK_ALL_LOG_ID
```

---

## Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities

PR: [#6233](https://github.com/tetherto/qvac/pull/6233)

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

```typescript
import { loadModel, getLoadedModelInfo, decide, type DecisionInfo } from '@qvac/sdk'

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

---

