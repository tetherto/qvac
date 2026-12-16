# QVAC Inference v0.26.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.26.0

QVAC Inference 0.26.0 is the engine `@qvac/sdk@0.26.0` depends on. Each app now has its own storage while model files stay shared, and every public schema key is camelCase, with the old spellings deprecated for one release. Every addon moves to the fabric 0.36 set, the engine runs on Bare's JavaScriptCore backend, and the release adds filtered vector search, Fibo 2.0 Edit Turbo reference editing and Qwen 4 35B-A3B model constants.

## Breaking Changes

### Every addon runs on fabric 0.36

0.25 shipped the fabric 0.34 addon set. This release moves every fabric addon to `@qvac/fabric` `^0.36.0`. Fabric 0.36 is not ABI-compatible with 0.34 or 0.35, and every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC is on protocol 121: a remote `@qvac/ggml-rpc-server` host must run 0.14.0 or newer to serve this client.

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

Mobile apps move the fabric platform packages with the addons.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.34.0",
  "@qvac/fabric-ios": "0.34.0",
  "@qvac/turbovec-ggml": "^0.8.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.1",
  "@qvac/fabric-ios": "0.36.1",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

`@qvac/rag` 0.12.0 declares `@qvac/turbovec-ggml` `^0.8.0`. An app that pairs it with this engine needs a `@qvac/rag` release whose range accepts turbovec 0.11.

### Each app has its own storage, and model files are shared

Apps that share `<home>/.qvac` no longer wait on each other's registry store, and a delete in one app can no longer remove a model another app uses. Model files stay in the shared `models/` folder. Each app hard links the models it uses and keeps its KV caches and registry stores under its own name.

```text
<home>/.qvac/models/                model files, shared by every app
<home>/.qvac/apps/<app>/            per app: links to its models, KV caches
<home>/.qvac/apps/<app>/run/<n>/    per running process: registry and Hyperdrive stores
```

`deleteCache({ modelSrc })` and `unloadModel({ clearStorage: true })` keep their signatures and change meaning.

**Before:**

```typescript
await deleteCache({ modelSrc }) // removes the file, even if another app uses it
```

**After:**

```typescript
await deleteCache({ modelSrc }) // removes this app's link; the file stays while another app links it
```

What to check when you upgrade:

- KV caches move under the app, and existing ones are not carried over. An app starts with empty KV caches.
- Downloaded models are reused in place. An app links an existing file on first use, so nothing is downloaded again.
- The stores earlier SDKs kept directly under `<home>/.qvac` (`registry-corestore/`, `corestore/`, `kv-cache/`, `kv-cache-dir-ids/`) are not read or removed. Delete them by hand once no app on an older SDK is left.
- Apps on SDK 0.22 to 0.24 keep working on the same `models/` folder and hold no links, so a removal from an app on this SDK can take a file an older app still uses. The older app then downloads it again.
- `ModelRegistryBusyError` is no longer raised. It is deprecated and kept so code that checks for it still compiles.

The app's name comes from the new `appName` config key. See "Storage cleanup and app names" under New APIs.

### Schema keys are camelCase, and the old spellings are deprecated

Public schemas mixed camelCase (`modelSrc`), snake_case (`top_k`) and kebab-case (`flash-attn`), and some settings had a different name on each model type. Every key in requests, responses, `modelConfig` and `deviceDefaults` is now camelCase, and keys that mean the same thing share one name: `threads`, `useGpu`, `flashAttention`, `diffusionFlashAttention`, `ctxSize`, `temperature`, `topK`, `topP`, `repeatPenalty`, `lengthPenalty`, `beamSize`, `offloadToCpu`, `jsonSchema`.

Every old spelling keeps working in this release and is removed in the next:

- Requests, `modelConfig` and `deviceDefaults` accept the old keys. The engine renames them and logs a warning once per key path: `"modelConfig.ctx_size" is deprecated and will be removed in the next release. Use "modelConfig.ctxSize" instead.` When the new key is set too, the old value is ignored and the warning says so.
- Responses carry each renamed field under both names, with the same value.
- TypeScript types still accept the old request and config keys, marked `@deprecated`, so editors flag them.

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

The same applies to `deviceDefaults` in the config file:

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

Renamed response fields. Read the new names; the old ones are still present in this release:

- Finetune progress: `is_train`, `loss_uncertainty`, `accuracy_uncertainty`, `global_steps`, `current_epoch`, `current_batch`, `total_batches`, `elapsed_ms` and `eta_ms` become camelCase.
- Finetune result `stats`: `train_loss`, `val_loss`, `train_accuracy`, `val_accuracy` and their `_uncertainty` forms, `learning_rate`, `global_steps` and `epochs_completed` become camelCase.
- Embed and embedBatch `stats`: `contextSize` becomes `ctxSize`, the name the load config and fit stats already use.
- Audio generation, edit and understand: `keyscale` becomes `keyScale` and `timesignature` becomes `timeSignature`.
- VLA `stats`: `vision_ms`, `prefill_compute_ms`, `prefill_total_ms` and `ode_ms` become camelCase, and `total_ms` becomes `totalTime`.

```typescript
// Before
for await (const tick of handle.progressStream) {
  console.log(tick.global_steps, tick.current_epoch, tick.elapsed_ms)
}

// After
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}
```

Two things break now instead of in the next release:

- The VLA `smollm2_compute_ms` and `smollm2_total_ms` stats are removed. They duplicated the prefill timings. Read `prefillComputeMs` and `prefillTotalMs`.
- The `fine-tuning` capability contract is at major 2. Code that checks the runtime declares `fine-tuning@1` must check `fine-tuning@2`. A plugin that passes `CAPABILITY_CONTRACTS.fineTuning` picks up the new major. One that declares `{ id: 'fine-tuning', version: 1 }` by hand must change it.

```typescript
// Before
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)

// After
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

Hosts that read their own config files can use the helpers the engine renames keys with. They are deprecated and go away with the old keys.

```typescript
import { createLegacyKeyWarner, renameLegacyModelConfigKeys } from '@qvac/inference'

const warn = createLegacyKeyWarner((message) => logger.warn(message))
const modelConfig = renameLegacyModelConfigKeys('llm', { ctx_size: 4096 }, warn)
// { ctxSize: 4096 }, and one warning naming "modelConfig.ctxSize"
```

### History attachments are removed

`attachments` on a completion history message was deprecated in 0.25 in favor of ordered `content` parts. It is now removed, along with the `Attachment` type and `attachmentSchema`. The history schema strips unknown keys, so a request that still sends `attachments` is not rejected: the images are dropped and the model answers from the text alone. The `completion` capability contract is at major 2.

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

### `backendsDir` is ignored in model config

`modelConfig.backendsDir` let a caller pick the folder an engine loaded its native backends from. No engine needs it, and a host that passes model config from its callers to the engine let them choose the folder native code loads from. Load and fit now drop the key and log `"modelConfig.backendsDir" is not supported and was ignored.` Engines always load the backends `@qvac/fabric` locates. The schemas still accept the key, so existing calls keep working.

**Before:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox', backendsDir: '/path/to/backends' } // loaded from this folder
})
```

**After:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox' } // backendsDir is ignored with a warning
})
```

## New APIs

### Storage cleanup and app names

`cleanupStorage()` lists the apps that keep storage in this home, with the models each links and when it last ran, and removes what is no longer wanted. A model leaves the disk only once no app links it. A running app is skipped unless `force` is set, and a model a process has loaded is never removed.

```typescript
import { cleanupStorage } from '@qvac/inference'

// List apps and the models no app links, such as downloads from SDK 0.24 and earlier
const { apps, unlinked } = await cleanupStorage({ action: 'list' })

// Remove one app's links, KV caches and registry stores
await cleanupStorage({ action: 'removeApp', appName: 'old-app' })

// Remove a model for every app. A model in a custom models folder is listed with that folder
const { model, modelsDir } = apps[0].models[0]
await cleanupStorage({ action: 'removeModel', model, modelsDir })

// Remove partial downloads that nobody is writing
const { partials } = await cleanupStorage({ action: 'removePartials' })
```

Each call returns `apps`, `unlinked`, `removed`, `skipped` and `partials`. A skipped entry says why: `running`, `in-use` or `downloading`. A failure throws `CleanupStorageFailedError`.

The new `appName` config key names the app's storage. Apps with the same name share one set of links and KV caches.

```json
{ "appName": "my-app" }
```

When the config sets none, the name is `default`. `@qvac/sdk` and its Python and Kotlin clients set a default of their own. `getAppFolderName(appName)` returns the folder a name maps to under `<home>/.qvac/apps/`.

### The engine runs on Bare's JavaScriptCore backend

`@qvac/sdk` 0.26.0 runs its iOS worker on JavaScriptCore by default, and the engine now starts and runs there:

- `Symbol.asyncDispose` and `Symbol.dispose` are defined where the JavaScript engine lacks them, so `await using` works. `AsyncDisposeUnavailableError` now means the engine refused the definition.
- The CPU and GPU info addons load without a top-level `await`. Plugin code must not use one either.
- Process memory used and the per-process allowance are read separately, since `os.memoryUsage()` throws on JavaScriptCore.

### Filtered search on vector indexes

`search()` takes an optional `allowedIds` list. Only entries under those ids can be hits, so a caller that keeps several scopes in one index no longer has to widen `k` and filter afterwards.

```typescript
import { createVectorIndex } from '@qvac/inference'

await using index = await createVectorIndex({ dim: 768 })
await index.add({ ids, vectors })

// Only the chunks of one document can be hits.
const hits = await index.search({ query, k: 10, allowedIds: chunkIdsOfDocument })
```

Ids the index does not hold are ignored, and an empty list returns no hits. A filtered search never probes IVF lists, and `allowedIds` together with `nProbe` is rejected. With staged search on, hits can differ slightly from an exact search over the allowed ids. `VectorIndexSearchOptions` is exported as a type.

### Fibo 2.0 Edit Turbo reference editing

Image requests accept `scheduler: 'flux'`, the schedule Fibo uses, and `diffusion()` documents how to load Fibo 2.0 Edit Turbo with its text encoder, projector and VAE. Pass one to four ordered reference images.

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

Video requests still reject `flux` for `scheduler` and `highNoiseScheduler`.

### Model constants have stable names

Some model constants were told apart only by a number based on their position in the catalog, such as `OCR_DOCTR_1` and `WHISPER_Q8_0_1`. Adding a model could shift those numbers, so a constant could point to a different model while your code still compiled. These constants now have names that say which model they load, and the names stay fixed when the catalog grows.

```typescript
import { OCR_DOCTR_RECOGNIZER, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 } from '@qvac/inference'

// Old names still work and load the same model; they are marked @deprecated.
import { OCR_DOCTR } from '@qvac/inference' // same file as OCR_DOCTR_RECOGNIZER
```

Nothing is required for this release. Every old name is a deprecated alias that loads the same file, and `getModelInfo` accepts both names. Switch before the aliases are removed in a future release. The full list is under Model Changes.

## Features

Multimodal embedding models loaded with `projectionModelSrc` now cap each image's token budget to half of `batchSize`, as llama-server does, and log a warning when they lower it. A large image embeds with a small `batchSize` instead of failing with `InputTokensExceedBatchSize`. At `batchSize: 2048` the largest images take up to 1024 tokens, so their embeddings change slightly.

## Bug Fixes

A finetuning run no longer aborts on its last step when `lrMin` is left at 0.

A Bare app that registered the completion or NMT translation plugin crashed at import with `MODULE_NOT_FOUND: @qvac/langdetect-text` when that optional peer was not installed, even if it never translated. The package is now loaded only when a completion model translates. A missing package raises an error that names the peer to install.

## Model Changes

### Added

Language models:

- `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`, with its projector `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16` for `projectionModelSrc` and its MTP head `QWEN4_35B_A3B_MTP_Q8_0` for `draftModelSrc` with `specType: 'draft-mtp'`
- `QWEN3_8_27B_MULTIMODAL_NVFP4`
- `INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4`

Loading the Qwen 4 constants needs `@qvac/fabric` 0.36.1 or newer. Fabric 0.36.0 does not know the Qwen 4 pre-tokenizer and fails the load. The addons depend on `@qvac/fabric` `^0.36.0`, so a fresh install picks up 0.36.1. A project with a lockfile on 0.36.0 needs to update it.

Translation, TranslatePsy Nano packs:

- `TRANSLATEPSY_AFRINANO_EN_XX_TINY`, `TRANSLATEPSY_AFRINANO_EN_XX_BASE`, `TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_AFRINANO_XX_EN_TINY`, `TRANSLATEPSY_AFRINANO_XX_EN_BASE`, `TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_EN_XX_TINY`, `TRANSLATEPSY_EURONANO_EN_XX_BASE`, `TRANSLATEPSY_EURONANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_XX_EN_TINY`, `TRANSLATEPSY_EURONANO_XX_EN_BASE`, `TRANSLATEPSY_EURONANO_XX_EN_BASE_MEMORY`

### Removed

None. No exported constant is removed.

### Renamed, with the old name kept as a deprecated alias

| Deprecated name                                | Use                                                | Model                                 |
| ---------------------------------------------- | -------------------------------------------------- | ------------------------------------- |
| `WAN2_1_I2V_14B_Q4_K_M`                        | `WAN2_1_I2V_14B_480P_Q4_K_M`                       | Wan 2.1 image-to-video 14B, 480p      |
| `WAN2_1_I2V_14B_Q4_K_M_1`                      | `WAN2_1_I2V_14B_720P_Q4_K_M`                       | Wan 2.1 image-to-video 14B, 720p      |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`          | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0`        | VisionPsy Nano Flash, Q8_0            |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M`        | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M`      | VisionPsy Nano Flash, Q4_K_M          |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`   | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0` | Projector for VisionPsy Nano Flash    |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1`        | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`         | VisionPsy Nano (base), Q8_0           |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1`      | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M`       | VisionPsy Nano (base), Q4_K_M         |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1` | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`  | Projector for VisionPsy Nano (base)   |
| `OCR_DOCTR`                                    | `OCR_DOCTR_RECOGNIZER`                             | DocTR text recognizer                 |
| `OCR_DOCTR_1`                                  | `OCR_DOCTR_DETECTOR`                               | DocTR text detector                   |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE`           | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES`        | CosyVoice3 tokenizer merges file      |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1`         | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB`         | CosyVoice3 tokenizer vocabulary file  |
| `TTS_COSYVOICE3_VOICE_COSYVOICE`               | `TTS_COSYVOICE3_VOICE_COSYVOICE_EN`                | CosyVoice3 English voice              |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_1`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH`                | CosyVoice3 Chinese voice              |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_2`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE`         | CosyVoice3 Chinese female voice       |
| `WHISPER_Q8_0`                                 | `WHISPER_TINY_ACFT_Q8_0`                           | Whisper tiny, acoustic fine-tuning    |
| `WHISPER_Q8_0_1`                               | `WHISPER_TINY_EN_ACFT_Q8_0`                        | Whisper tiny English-only, fine-tuned |
| `PARAKEET_0_6B_F16`                            | `PARAKEET_NEMOTRON_0_6B_F16`                       | Parakeet Nemotron 0.6B, F16           |
| `PARAKEET_0_6B_Q4_0`                           | `PARAKEET_NEMOTRON_0_6B_Q4_0`                      | Parakeet Nemotron 0.6B, Q4_0          |
| `PARAKEET_0_6B_Q8_0`                           | `PARAKEET_NEMOTRON_0_6B_Q8_0`                      | Parakeet Nemotron 0.6B, Q8_0          |
