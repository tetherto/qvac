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

`verifyBundle` takes the same option, so the check reads the Bare Kit release of the engine the app runs:

```typescript
import { verifyBundle } from '@qvac/sdk/commands'

await verifyBundle({ ...options, iosEngine: 'v8' })
```

Android stays on V8. JavaScriptCore needs `bare-kit-swift` 2.5.0 or later, and Android, which shares the bundle, `bare-kit-kotlin` 0.2.8 or later. Worker code, custom plugins included, must not use a top-level `await`: the bundle fails with the module's name.

---

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

The `fine-tuning` capability contract is at major 2:

```typescript
// BEFORE
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)

// AFTER
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

Request, `modelConfig` and `deviceDefaults` keys. Before, still accepted with a deprecation warning per key:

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

After:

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

Response fields. Before, still present next to the new names:

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.global_steps, tick.current_epoch, tick.elapsed_ms)
}

const stats = vlaResult.stats
console.log(stats.prefill_total_ms, stats.total_ms)
```

After:

```typescript
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}

const stats = vlaResult.stats
console.log(stats.prefillTotalMs, stats.totalTime)
```

The helpers that rename deprecated `modelConfig` keys are exported for hosts that read their own config files. They are deprecated and removed with the old keys in the next release:

```typescript
import { createLegacyKeyWarner, renameLegacyModelConfigKeys } from '@qvac/sdk'

const warn = createLegacyKeyWarner((message) => logger.warn(message))
const modelConfig = renameLegacyModelConfigKeys('llm', { ctx_size: 4096 }, warn)
// { ctxSize: 4096 }, and one warning naming "modelConfig.ctxSize"
```

The public request and config types (`DiffusionClientParams`, `VideoClientParams`, `QvacConfig` and the model config types) still accept the deprecated keys, marked `@deprecated`.

---

## Remove history attachments

PR: [#6046](https://github.com/tetherto/qvac/pull/6046)

Removed: `HistoryMessage.attachments`, the `Attachment` type and `attachmentSchema`. The `completion` capability contract is at major 2. Before:

```typescript
completion({
  modelId,
  history: [{ role: 'user', content: 'What is in this image?', attachments: [{ path: image }] }]
})
```

After:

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

### Ordered parts

```typescript
// Removed: HistoryMessage.attachments, Attachment, attachmentSchema
// Media goes in ordered content parts on a user message
{ role: 'user', content: [{ type: 'text', text: 'Image A: ' }, { type: 'media', path: a }] }
```

---

## Support Fibo 2.0 Edit Turbo reference editing

PR: [#6047](https://github.com/tetherto/qvac/pull/6047)

Image requests accept `scheduler: 'flux'`. Video requests (`scheduler`, `highNoiseScheduler`) still reject it.

```typescript
const modelId = await loadModel({
  modelSrc: fiboTurboGguf,
  modelType: 'sdcpp-generation',
  modelConfig: {
    llmModelSrc: qwen3vl4bGguf,
    projectionModelSrc: qwen3vl4bMmproj,
    vaeModelSrc: flux2Vae
  }
})

const { outputs } = diffusion({
  modelId,
  prompt: 'Change the jacket to dark burgundy. Preserve the face and background.',
  initImages: [refA, refB], // or initImage: refA
  steps: 4,
  cfgScale: 1,
  samplingMethod: 'euler',
  scheduler: 'flux' // optional, Fibo's default
})
```

---

## Give each app its own registry store, with shared model files

PR: [#6069](https://github.com/tetherto/qvac/pull/6069)

`deleteCache` changes meaning. Before:

```typescript
await deleteCache({ modelSrc }) // removes the file, even if another app uses it
```

After:

```typescript
await deleteCache({ modelSrc }) // removes this app's link; the file stays while another app links it
```

New `cleanupStorage()`:

```typescript
const { apps, unlinked } = await cleanupStorage({ action: 'list' }) // unlinked: models no app links, e.g. 0.24 downloads
await cleanupStorage({ action: 'removeApp', appName: 'old-app' })
// A model in a custom models folder is listed with that folder; pass it back to remove it
const { model, modelsDir } = apps[0].models[0]
await cleanupStorage({ action: 'removeModel', model, modelsDir })
// Partial downloads that nobody is writing
const { partials } = await cleanupStorage({ action: 'removePartials' })
// force also acts on running apps; a loaded model is never removed
const { removed, skipped } = await cleanupStorage({
  action: 'removeApp',
  appName: 'old-app',
  force: true
})
```

New `appName` config key. It names the app's storage under `<home>/.qvac/apps/`:

```json
{ "appName": "my-app" }
```

The SDK defaults `appName` to `QVAC_APP_NAME`, then the package name of the app (Node and Electron). Without one it is `default`.

New exports:

```typescript
import { cleanupStorage, getAppFolderName, CleanupStorageFailedError } from '@qvac/sdk'

getAppFolderName('@scope/name') // the folder under <home>/.qvac/apps/
```

`CleanupStorageParams` is exported as a type. `qvac storage` wraps `cleanupStorage()` in the CLI.

### Python client

`appName` defaults to `QVAC_APP_NAME`, then the module run with `python -m`, then the entry script's file name. Set `appName` in the config when the default is a launcher such as `uvicorn` or `ipykernel_launcher`.

### Kotlin client

On desktop, `appName` defaults to `QVAC_APP_NAME`, then the jar or main class the JVM was launched with. Set `appName` in the config when the default is a launcher class such as `MainKt`.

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

`allowedIds` cannot be combined with `nProbe`. Ids the index does not hold are ignored, and an empty list returns no hits. `VectorIndexSearchOptions` (the `k`, `nProbe` and `allowedIds` part of the search params) is exported as a type.

### Python and Kotlin clients

The generated vector index search request carries `allowedIds`.

---

## Serve two-way STT and TTS over WebSocket

PR: [#6094](https://github.com/tetherto/qvac/pull/6094)

```js
const ws = new WebSocket('ws://localhost:11435/qvac/v1/audio/speech/stream?model=tts')
ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello.' }))
  ws.send(JSON.stringify({ type: 'input_text.done' }))
}
```

```js
// Speech to text: binary PCM in (16 kHz mono, s16le unless the alias configures audioFormat)
const stt = new WebSocket('ws://localhost:11435/qvac/v1/audio/transcriptions/stream?model=whisper')
stt.onopen = () => {
  stt.send(pcmChunk)
  stt.send(JSON.stringify({ type: 'input_audio.done' }))
}
stt.onmessage = (e) => console.log(JSON.parse(e.data)) // transcript.text.delta, then transcript.text.done
```

Both routes are part of `qvac serve` in `@qvac/cli`. In `@qvac/sdk`, the transcribe and text-to-speech stream parsers now keep the worker error as `cause`.

---

## Give model constants stable names that say which model they load

PR: [#6095](https://github.com/tetherto/qvac/pull/6095)

```typescript
import { OCR_DOCTR_RECOGNIZER, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 } from '@qvac/sdk'

// Old names still work and load the same model; they are marked @deprecated.
import { OCR_DOCTR } from '@qvac/sdk' // same file as OCR_DOCTR_RECOGNIZER
```

```
WAN2_1_I2V_14B_480P_Q4_K_M
WAN2_1_I2V_14B_720P_Q4_K_M
VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0
OCR_DOCTR_RECOGNIZER
OCR_DOCTR_DETECTOR
TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES
TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB
TTS_COSYVOICE3_VOICE_COSYVOICE_EN
TTS_COSYVOICE3_VOICE_COSYVOICE_ZH
TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE
WHISPER_TINY_ACFT_Q8_0
WHISPER_TINY_EN_ACFT_Q8_0
```

Deprecated aliases and their replacements. Each alias loads the same file as before, and `getModelInfo` accepts both names:

| Deprecated name                                | Use                                                |
| ---------------------------------------------- | -------------------------------------------------- |
| `WAN2_1_I2V_14B_Q4_K_M`                        | `WAN2_1_I2V_14B_480P_Q4_K_M`                       |
| `WAN2_1_I2V_14B_Q4_K_M_1`                      | `WAN2_1_I2V_14B_720P_Q4_K_M`                       |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`          | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0`        |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M`        | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M`      |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`   | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0` |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1`        | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`         |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1`      | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M`       |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1` | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`  |
| `OCR_DOCTR`                                    | `OCR_DOCTR_RECOGNIZER`                             |
| `OCR_DOCTR_1`                                  | `OCR_DOCTR_DETECTOR`                               |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE`           | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES`        |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1`         | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB`         |
| `TTS_COSYVOICE3_VOICE_COSYVOICE`               | `TTS_COSYVOICE3_VOICE_COSYVOICE_EN`                |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_1`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH`                |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_2`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE`         |
| `WHISPER_Q8_0`                                 | `WHISPER_TINY_ACFT_Q8_0`                           |
| `WHISPER_Q8_0_1`                               | `WHISPER_TINY_EN_ACFT_Q8_0`                        |
| `PARAKEET_0_6B_F16`                            | `PARAKEET_NEMOTRON_0_6B_F16`                       |
| `PARAKEET_0_6B_Q4_0`                           | `PARAKEET_NEMOTRON_0_6B_Q4_0`                      |
| `PARAKEET_0_6B_Q8_0`                           | `PARAKEET_NEMOTRON_0_6B_Q8_0`                      |

### Kotlin client

Old names are `@Deprecated` with a replacement.

### Python client

An old name raises a `DeprecationWarning` when imported, and `from tetherto.qvac_sdk.models import *` no longer brings it in.

---
