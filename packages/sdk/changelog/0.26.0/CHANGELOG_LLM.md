# QVAC SDK v0.26.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.26.0

QVAC SDK 0.26.0 runs on `@qvac/inference` 0.26.0. Every public schema key is now camelCase, with the old keys still accepted for one more release, and history attachments are removed in favour of ordered content parts. Vector index searches can be limited to a set of ids, and the iOS worker now runs on JavaScriptCore by default, so the SDK runs on a phone signed with a free Apple developer account. The Python and Kotlin clients are released at the same version.

## Breaking Changes

### Every public schema key is camelCase

Request, config and response keys that were snake_case or kebab-case now use camelCase, and a few take a clearer name: `temp` becomes `temperature`, `flash-attn` becomes `flashAttention`, and an embedding's `contextSize` becomes `ctxSize`, the name the load config already uses. The old keys still work in this release, with a deprecation warning for each one, and are removed in the next release. The full old-to-new map is in `contract/legacy-keys.json`, which `npm run contract:export` writes in `packages/sdk`.

**Before:**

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

**After:**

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

The same rename applies to the per-model `defaults` in a config file's `deviceDefaults`, such as `gpuLayers` and `flashAttention`.

Responses carry both the old and the new names in this release, so read the new ones. That covers fine-tuning progress and result stats, embedding stats, audio generation and understanding metadata, and VLA stats.

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}

const stats = vlaResult.stats
console.log(stats.prefillTotalMs, stats.totalTime)
```

The `fine-tuning` capability contract moves to major 2. Code that checks for `fine-tuning` version 1 must check version 2. A plugin that declares `CAPABILITY_CONTRACTS.fineTuning` picks this up on its own.

```typescript
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

Code that receives config with old keys can rename them itself with `renameLegacyModelConfigKeys`:

```typescript
import { createLegacyKeyWarner, renameLegacyModelConfigKeys } from '@qvac/sdk'

const warn = createLegacyKeyWarner((message) => logger.warn(message))
const modelConfig = renameLegacyModelConfigKeys('llm', { ctx_size: 4096 }, warn)
// { ctxSize: 4096 }, and one warning naming "modelConfig.ctxSize"
```

### History attachments are removed

`attachments` on a history message, the `Attachment` type and `attachmentSchema` are removed. Pass images and other media as ordered `content` parts on a user message, which also lets a prompt refer to several images in order.

**Before:**

```typescript
completion({
  modelId,
  history: [{ role: 'user', content: 'What is in this image?', attachments: [{ path: image }] }]
})
```

**After:**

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

### Python client

The generated request and config models use the camelCase keys. The old keys still work in this release, either as the old wire key or as the old Python field name (`maxThreads` and `max_threads`), with a `FutureWarning` that Python shows by default. Response fields whose old Python name differs, such as `context_size` and `keyscale`, stay available as deprecated attributes.

`attachments` is removed from the history message. Pass media as ordered `content` parts on a user message.

### Kotlin client

Every old request and config key is a `@Deprecated` property, and every old response name is a read-only property that returns its replacement with the type it had before, so code such as `if (tick.is_train)` still compiles. One change breaks now: `jsonSchema` is required, so code that sets only `json_schema` in a JSON-schema response format must set `jsonSchema`.

`QvacAttachment`, `QvacMessage.attachments` and `QvacMessage.user(content, attachments)` are removed.

```kotlin
// Before
QvacMessage.user("What is in this image?", listOf(QvacAttachment(image)))

// After
QvacMessage.user(listOf(QvacContentPart.Media(image), QvacContentPart.Text("What is in this image?")))
```

## New APIs

### Filtered vector index search

`search()` on a vector index takes an optional `allowedIds` list, and only entries stored under those ids can be hits. An index that holds many documents can now be searched within one document's chunks directly, instead of searching the whole index and filtering the results.

```typescript
import { createVectorIndex } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 768 })
await index.add({ ids, vectors })

// Only the chunks of one document can be hits.
const hits = await index.search({ query, k: 10, allowedIds: chunkIdsOfDocument })
```

Ids the index does not hold are ignored, and an empty list returns no hits. A filtered search never probes IVF lists, so `nProbe` is rejected with it. Staged search, when on, still applies to the allowed entries and can miss some of their nearest neighbours; with staged search off, the hits match a full scan limited to those ids.

### JavaScriptCore on iOS

Mobile bundles now run on current Bare, and the iOS worker runs on JavaScriptCore by default. Bare with V8 on iOS needs the `com.apple.developer.kernel.extended-virtual-addressing` entitlement, which free Apple developer accounts cannot sign with, so JavaScriptCore keeps the SDK running on a developer's own phone. V8 is still available for apps that carry the entitlement.

```jsonc
// app.json: run the iOS worker on V8 instead of the default JavaScriptCore
{ "plugins": [["@qvac/sdk/expo-plugin", { "iosEngine": "v8" }]] }
```

```typescript
import { bundleSdk } from '@qvac/sdk/commands'

await bundleSdk({ target: 'react-native' }) // iOS on JavaScriptCore
await bundleSdk({ target: 'react-native', iosEngine: 'v8' }) // needs the entitlement
```

JavaScriptCore needs `bare-kit-swift` 2.5.0 or later on iOS, and Android, which shares the bundle, needs `bare-kit-kotlin` 0.2.8 or later. An app whose lockfile holds older releases crashes at worker start until it updates them. A fresh install also resolves `bare-bundle-lower` 0.1.3 or later; an app locked to 0.1.2 must update it.

### Python client

The `vectorIndex` search request takes `allowedIds` (`allowed_ids` in Python).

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

The `vectorIndex` search request takes `allowedIds`.

## Bug Fixes

### Translation no longer needs langdetect-text at import

A Bare app that registered the completion or NMT translation plugin from `@qvac/inference` directly crashed at import with `MODULE_NOT_FOUND: @qvac/langdetect-text`, even if it never translated. The language detector now loads only when an LLM translation needs it. Apps using `@qvac/sdk` were not affected.

### Core ML file entries in the model registry keep their names

The Core ML files listed in the model registry had generic names such as `MODEL_3`, which could point to a different file once another bundle was added. Each name is now built from its Core ML bundle and the file's path, for example `SDXL_UNET_MIXED_CHUNK1_MODEL_MIL`, and catalog generation fails on a name collision. Exported model constants are unchanged.

## Other Changes

`@qvac/sdk` now runs its desktop worker through `bare-sidecar` 1.x.
