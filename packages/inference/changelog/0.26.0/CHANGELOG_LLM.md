# QVAC Inference v0.26.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.26.0

QVAC Inference 0.26.0 is the engine `@qvac/sdk@0.26.0` depends on. Every public schema key is now camelCase, with the old keys still accepted for one more release, and history attachments are removed in favour of ordered content parts. Vector index searches can be limited to a set of ids, and the engine now runs under Bare's JavaScriptCore backend, which the SDK uses for the iOS worker by default.

## Breaking Changes

### Every public schema key is camelCase

Request, config and response keys that were snake_case or kebab-case now use camelCase, and a few take a clearer name: `temp` becomes `temperature`, `flash-attn` becomes `flashAttention`, and an embedding's `contextSize` becomes `ctxSize`, the name the load config already uses. The old keys still work in this release, with a deprecation warning for each one, and are removed in the next release.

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

Responses carry both the old and the new names in this release, so read the new ones. That covers fine-tuning progress and result stats, embedding stats, audio generation and understanding metadata, and VLA stats.

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}
```

The `fine-tuning` capability contract moves to major 2. Code that checks for `fine-tuning` version 1 must check version 2. A plugin that declares `CAPABILITY_CONTRACTS.fineTuning` picks this up on its own.

### History attachments are removed

`attachments` on a history message, the `Attachment` type and `attachmentSchema` are removed, along with the engine's attachment path. Pass images and other media as ordered `content` parts on a user message. KV cache keys are unchanged.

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

## New APIs

### Filtered vector index search

`search()` on a vector index takes an optional `allowedIds` list, and only entries stored under those ids can be hits. The engine passes the list to the vector index provider's filtered search, so a search within one document's chunks no longer scans the whole index.

```typescript
const hits = await index.search({ query, k: 10, allowedIds: chunkIdsOfDocument })
```

Ids the index does not hold are ignored, and an empty list returns no hits without querying the index. A filtered search never probes IVF lists, so `nProbe` is rejected with it. Staged search, when on, still applies to the allowed entries and can miss some of their nearest neighbours. A provider without filtered search rejects a non-empty `allowedIds` instead of running an unfiltered search.

### The engine runs on JavaScriptCore

The engine's native-module loading, resource collection and dispose symbols now work under Bare's JavaScriptCore backend, which the SDK's mobile bundle runs on iOS by default. Apps signed with a free Apple developer account can run it, since JavaScriptCore needs no extended-virtual-addressing entitlement.

## Bug Fixes

### Translation no longer needs langdetect-text at import

A Bare app that registered the completion or NMT translation plugin crashed at import with `MODULE_NOT_FOUND: @qvac/langdetect-text`, even if it never translated. The language detector now loads only when an LLM translation runs, and a missing package raises an error that names the optional peer to install.

### Core ML file entries in the model registry keep their names

The Core ML files listed in the model registry had generic names such as `MODEL_3`, which could point to a different file once another bundle was added. Each name is now built from its Core ML bundle and the file's path, for example `SDXL_UNET_MIXED_CHUNK1_MODEL_MIL`, and catalog generation fails on a name collision. Exported model constants are unchanged.
