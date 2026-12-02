# 🔌 API Changes v0.26.0

## Move mobile bundles to current Bare with JavaScriptCore on iOS

PR: [#5751](https://github.com/tetherto/qvac/pull/5751)

```jsonc
// app.json: run the iOS worker on V8 instead of the default JavaScriptCore
{ "plugins": [["@qvac/sdk/expo-plugin", { "iosEngine": "v8" }]] }
```

```typescript
import { bundleSdk } from '@qvac/sdk/commands'

// Default: iOS on JavaScriptCore
await bundleSdk({ target: 'react-native' })

// V8 on iOS; the app must carry the extended-virtual-addressing entitlement
await bundleSdk({ target: 'react-native', iosEngine: 'v8' })
```

```bash
qvac bundle sdk --target react-native --ios-engine v8
```

---

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

```typescript
// BEFORE
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)

// AFTER
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, 'threads-batch': 4, 'flash-attn': 'on' }
})

completion({
  modelId,
  history,
  generationParams: { temp: 0.7, top_k: 40, top_p: 0.9 },
  responseFormat: { type: 'json_schema', json_schema: { name: 'Answer', schema } }
})
```

```json
{
  "deviceDefaults": [
    {
      "name": "Pixel",
      "match": { "platform": "android", "deviceBrand": "google" },
      "defaults": { "llm": { "gpu_layers": 0, "flash-attn": "off" } }
    }
  ]
}
```

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: { ctxSize: 4096, threadsBatch: 4, flashAttention: 'on' }
})

completion({
  modelId,
  history,
  generationParams: { temperature: 0.7, topK: 40, topP: 0.9 },
  responseFormat: { type: 'json_schema', jsonSchema: { name: 'Answer', schema } }
})
```

```json
{
  "deviceDefaults": [
    {
      "name": "Pixel",
      "match": { "platform": "android", "deviceBrand": "google" },
      "defaults": { "llm": { "gpuLayers": 0, "flashAttention": "off" } }
    }
  ]
}
```

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.global_steps, tick.current_epoch, tick.elapsed_ms)
}

const stats = vlaResult.stats
console.log(stats.prefill_total_ms, stats.total_ms)
```

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}

const stats = vlaResult.stats
console.log(stats.prefillTotalMs, stats.totalTime)
```

```typescript
import { createLegacyKeyWarner, renameLegacyModelConfigKeys } from '@qvac/sdk'

const warn = createLegacyKeyWarner((message) => logger.warn(message))
const modelConfig = renameLegacyModelConfigKeys('llm', { ctx_size: 4096 }, warn)
// { ctxSize: 4096 }, and one warning naming "modelConfig.ctxSize"
```

---

## Remove history attachments

PR: [#6046](https://github.com/tetherto/qvac/pull/6046)

```typescript
completion({
  modelId,
  history: [{ role: 'user', content: 'What is in this image?', attachments: [{ path: image }] }]
})
```

```typescript
completion({
  modelId,
  history: [
    {
      role: 'user',
      content: [
        { type: 'media', path: image },
        { type: 'text', text: 'What is in this image?' }
      ]
    }
  ]
})
```

```kotlin
// BEFORE
QvacMessage.user("What is in this image?", listOf(QvacAttachment(image)))

// AFTER
QvacMessage.user(listOf(QvacContentPart.Media(image), QvacContentPart.Text("What is in this image?")))
```

```typescript
// Removed: HistoryMessage.attachments, Attachment, attachmentSchema
// Media goes in ordered content parts on a user message
{ role: 'user', content: [{ type: 'text', text: 'Image A: ' }, { type: 'media', path: a }] }
```

---

## Expose TurboVec filtered search in the SDK vector index

PR: [#6089](https://github.com/tetherto/qvac/pull/6089)

```typescript
import { createVectorIndex } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 768 })
await index.add({ ids, vectors })

// Only the chunks of one document can be hits.
const hits = await index.search({ query, k: 10, allowedIds: chunkIdsOfDocument })
```

### Python client

The generated `vectorIndex` search request takes `allowedIds` (`allowed_ids` in Python).

```python
request = VectorIndexRequest.model_validate(
    {
        "type": "vectorIndex",
        "operation": "search",
        "indexId": index_id,
        "queries": [query],
        "k": 10,
        "allowedIds": chunk_ids_of_document,
    }
)
response = await vector_index(transport, request)
```

### Kotlin client

The generated `vectorIndex` search request takes `allowedIds`.

---

