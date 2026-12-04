# 💥 Breaking Changes v0.26.0

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

Renamed keys are deprecated, not removed: they keep working in this release and are removed in the next. Only these break now:

- The VLA `smollm2_compute_ms` and `smollm2_total_ms` stats are removed. They duplicated the prefill timings; read `prefillComputeMs` and `prefillTotalMs`.
- The `fine-tuning` capability contract is at major 2. Code that checks the runtime declares `fine-tuning@1` must check `fine-tuning@2`. A plugin that passes `CAPABILITY_CONTRACTS.fineTuning` picks up the new major; one that declares `{ id: 'fine-tuning', version: 1 }` by hand must change it.

```typescript
// BEFORE
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)

// AFTER
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

### Deprecated in this release, removed in the next: request, `modelConfig` and `deviceDefaults` keys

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

### Kotlin client

Generated request and config types take camelCase properties. Every old spelling stays as a nullable `@Deprecated` property that serializes under its old key, and each old response name is a read-only property that returns its replacement. One case breaks now: `jsonSchema` is required on the JSON-schema response format, so code that sets only `json_schema` must set `jsonSchema`.

```kotlin
// BEFORE
LoadModelSrcRequestLlamacppCompletionModelConfig(ctx_size = 2048.0, gpu_layers = 0.0)

// AFTER
LoadModelSrcRequestLlamacppCompletionModelConfig(ctxSize = 2048.0, gpuLayers = 0.0)
```

### Python client

Old keys are still accepted, as the old wire key or the old Python field name (`maxThreads` and `max_threads`), with a `FutureWarning` that names the replacement. Response fields whose old Python name differs, such as `context_size` and `keyscale`, stay available as deprecated attributes. Nothing breaks in this release.

---

## Remove history attachments

PR: [#6046](https://github.com/tetherto/qvac/pull/6046)

The history schema strips unknown keys, so `attachments` is not rejected: it is dropped. A request that still sends it runs without the images, and the model answers from the text alone. The `Attachment` type and `attachmentSchema` are removed, and the `completion` capability contract is at major 2.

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

### Kotlin client

`QvacAttachment`, `QvacMessage.attachments` and `QvacMessage.user(content, attachments)` are removed.

```kotlin
// BEFORE
QvacMessage.user("What is in this image?", listOf(QvacAttachment(image)))

// AFTER
QvacMessage.user(listOf(QvacContentPart.Media(image), QvacContentPart.Text("What is in this image?")))
```

### Python client

The generated history message type has no `attachments` field. Pass media as ordered `content` parts on a user message.

---

## Give each app its own registry store, with shared model files

PR: [#6069](https://github.com/tetherto/qvac/pull/6069)

**BEFORE:**

```typescript
await deleteCache({ modelSrc }) // removes the file, even if another app uses it
```

**AFTER:**

```typescript
await deleteCache({ modelSrc }) // removes this app's link; the file stays while another app links it
```

`ModelRegistryBusyError` and `503 registry_busy` are no longer raised and are deprecated.

`unloadModel({ clearStorage: true })` and `cleanupStorage()` remove files the same way. A model any process of the app has loaded is never removed.

KV caches and registry stores move under `<home>/.qvac/apps/<app>/`. Existing KV caches are not carried over, so an app starts with empty ones. The stores earlier SDKs left directly under `<home>/.qvac` (`registry-corestore/`, `corestore/`, `kv-cache/`, `kv-cache-dir-ids/`) are not read or removed; delete them by hand once no app on an older SDK is left. Model files in `models/` are reused in place.

---

## Move the SDK to bare-stow 0.4

PR: [#6120](https://github.com/tetherto/qvac/pull/6120)

**BEFORE:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

**AFTER:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

A hand-written worker entry receives `{ ipc }`. Entries written by `qvac bundle sdk` and the SDK's Expo and Electron plugins change with the next bundle. `startWorker(ipc, ready, options)` is unchanged.

Pear apps install `bare-stow-target-pear-runtime@^0.4.0`, since the SDK's peer range moves to `^0.4.0`. `bundleSdk` refuses a target package outside `^0.4.0` with `BUNDLE_TARGET_UNSUPPORTED`, naming the installed version and the range it needs.

---

## Ignore backendsDir in model config

PR: [#6136](https://github.com/tetherto/qvac/pull/6136)

`backendsDir` is ignored on every engine's model config, at load and at fit. Engines always load the backends `@qvac/fabric` locates. The key is still accepted, so existing calls keep working, and a warning is logged: `"modelConfig.backendsDir" is not supported and was ignored.`

**BEFORE:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox', backendsDir: '/path/to/backends' } // loaded from this folder
})
```

**AFTER:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox' } // backendsDir is ignored with a warning
})
```

---

## Move the SDK onto the fabric 0.36 addon set

PR: [#6148](https://github.com/tetherto/qvac/pull/6148)

Every addon now needs `@qvac/fabric` 0.36, which is not ABI-compatible with 0.35 or 0.34. Every addon in one process must resolve the same fabric minor, so move the addons together. Mobile apps move the fabric platform packages with them. RPC is on protocol 121: a remote `@qvac/ggml-rpc-server` host must run 0.14.0 or newer to serve this client. `@qvac/turbovec-ggml` moves to `^0.11.0`; `@qvac/rag` 0.12.0 declares `^0.8.0`, so an app that pairs the two needs a `@qvac/rag` release whose range accepts 0.11.

| Addon                       | 0.25.2    | 0.26.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.14.1` | `^0.16.0` |
| `@qvac/audiogen-ggml`       | `^0.12.1` | `^0.14.0` |
| `@qvac/bci-whispercpp`      | `^0.17.1` | `^0.19.0` |
| `@qvac/classification-ggml` | `^0.43.1` | `^0.45.0` |
| `@qvac/embed-llamacpp`      | `^0.59.1` | `^0.62.0` |
| `@qvac/ggml-rpc-server`     | `^0.12.1` | `^0.14.0` |
| `@qvac/llm-llamacpp`        | `^0.74.1` | `^0.77.0` |
| `@qvac/ocr-ggml`            | `^0.36.1` | `^0.38.0` |
| `@qvac/translation-nmtcpp`  | `^0.28.1` | `^0.30.0` |
| `@qvac/tts-ggml`            | `^0.17.2` | `^0.19.0` |
| `@qvac/turbovec-ggml`       | `^0.8.1`  | `^0.11.0` |
| `@qvac/vla-ggml`            | `^0.39.1` | `^0.41.0` |

`@qvac/diffusion-cpp`, `@qvac/decoder-audio` and `@qvac/langdetect-text` do not use fabric and keep their ranges.

Mobile apps:

**BEFORE:**

```json
{
  "@qvac/fabric-android-arm64": "0.34.0",
  "@qvac/fabric-ios": "0.34.0",
  "@qvac/turbovec-ggml": "^0.8.0"
}
```

**AFTER:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.0",
  "@qvac/fabric-ios": "0.36.0",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

---

## Give model constants stable names that say which model they load

PR: [#6095](https://github.com/tetherto/qvac/pull/6095)

No constant is removed in TypeScript or Kotlin: every old name is a deprecated alias that loads the same file.

### Python client

`from tetherto.qvac_sdk.models import *` no longer brings in the deprecated names. Import an old name directly, which raises a `DeprecationWarning` naming its replacement, or switch to the new name.

**BEFORE:**

```python
from tetherto.qvac_sdk.models import *

model_src = OCR_DOCTR.src
```

**AFTER:**

```python
from tetherto.qvac_sdk.models import OCR_DOCTR_RECOGNIZER

model_src = OCR_DOCTR_RECOGNIZER.src
```

---
