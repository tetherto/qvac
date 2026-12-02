# 💥 Breaking Changes v0.26.0

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

**BEFORE:**
still accepted in this release, with a deprecation warning per key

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

**AFTER:**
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

The full old → new map is in `contract/legacy-keys.json`, which `npm run contract:export` writes in `packages/sdk`.

### Deprecated in this release, removed in the next: response fields

Responses carry both names in this release. Read the new ones.

- Finetune progress: `is_train`, `loss_uncertainty`, `accuracy_uncertainty`, `global_steps`, `current_epoch`, `current_batch`, `total_batches`, `elapsed_ms`, `eta_ms` → camelCase.
- Finetune result `stats`: `train_loss`, `val_loss`, `train_accuracy`, `val_accuracy` and their `_uncertainty` forms, `learning_rate`, `global_steps`, `epochs_completed` → camelCase.
- Embed and embedBatch `stats`: `contextSize` → `ctxSize`, the name the load config and fit stats already use.
- Audio gen, edit and understand `stats.metadata`, `stats.understand` and `understand`: `keyscale` → `keyScale`, `timesignature` → `timeSignature`. The same two fields in the `qvac serve` understanding `description`.
- VLA `stats`: `vision_ms`, `prefill_compute_ms`, `prefill_total_ms`, `ode_ms` → camelCase, and `total_ms` → `totalTime`.

**BEFORE:**

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.global_steps, tick.current_epoch, tick.elapsed_ms)
}

const stats = vlaResult.stats
console.log(stats.prefill_total_ms, stats.total_ms)
```

**AFTER:**

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}

const stats = vlaResult.stats
console.log(stats.prefillTotalMs, stats.totalTime)
```

### Python client

The generated request and config models use the camelCase keys. The old keys still work in this release, as the old wire key or the old Python field name (`maxThreads` and `max_threads`), with a `FutureWarning` that Python shows by default. Response fields whose old Python name differs, such as `context_size` and `keyscale`, stay available as deprecated attributes.

### Kotlin client

Every old request and config key is a `@Deprecated` property, and every old response name is a read-only property that returns its replacement with the type it had before, so `if (tick.is_train)` still compiles. One change breaks now: `jsonSchema` is required, so code that sets only `json_schema` in a JSON-schema response format must set `jsonSchema`.

---

## Remove history attachments

PR: [#6046](https://github.com/tetherto/qvac/pull/6046)

**BEFORE:**
```typescript
completion({
  modelId,
  history: [{ role: 'user', content: 'What is in this image?', attachments: [{ path: image }] }]
})
```

**AFTER:**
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

`attachments` is removed from the generated history message. Pass media as ordered `content` parts on a user message.

### Kotlin client

`QvacAttachment`, `QvacMessage.attachments` and `QvacMessage.user(content, attachments)` are removed.

```kotlin
// BEFORE
QvacMessage.user("What is in this image?", listOf(QvacAttachment(image)))

// AFTER
QvacMessage.user(listOf(QvacContentPart.Media(image), QvacContentPart.Text("What is in this image?")))
```

---

