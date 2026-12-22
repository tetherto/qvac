# 💥 Breaking Changes v0.28.0

## Remove the legacy schema keys and response aliases

PR: [#6302](https://github.com/tetherto/qvac/pull/6302)

**BEFORE:**
```typescript
await loadModel({ modelSrc, modelConfig: { ctx_size: 4096, 'main-gpu': 0 } })

for await (const p of handle.progressStream) console.log(p.global_steps)
```

**AFTER:**
```typescript
await loadModel({ modelSrc, modelConfig: { ctxSize: 4096, mainGpu: 0 } })

for await (const p of handle.progressStream) console.log(p.globalSteps)
```

Removed exports:
- SDK: `createLegacyKeyWarner`, `renameLegacyModelConfigKeys`, `LegacyKeyWarn`.
- `@qvac/inference/surface`: `CamelCaseVideoClientParams`, `CamelCaseQvacConfig`. The request and config types under their regular names, such as `VideoClientParams` and `QvacConfig`, accept camelCase keys only.
- Kotlin: the `@Deprecated` snake_case properties, and the generated type names spelled with snake_case.

The `fine-tuning` capability contract moves to major 3, and `audio-generation` and `audio-understanding` move to major 2, because their responses no longer carry the snake_case aliases. Delegated peers on an older version cannot serve these capabilities to clients on this one.

### Python client

A `model_config` key that is only a legacy spelling, such as `"main-gpu"`, now raises `RequestValidationError` instead of being renamed. Use the camelCase key or its Python field name.

```python
# Before
await load_model(transport, model_src=src, model_config={"main-gpu": 0})

# After
await load_model(transport, model_src=src, model_config={"mainGpu": 0})
```

### Kotlin client

The nullable `@Deprecated` legacy properties (`ctx_size`, `top_p`, `main-gpu`, ...) are removed from the generated request and config classes, and generated type names that kept a snake_case spelling now use the camelCase one.

```kotlin
// Before
LoadModelSrcRequestLlamacppCompletionModelConfigMaingpu
// After
LoadModelSrcRequestLlamacppCompletionModelConfigMainGpu
```

---

## Verify sha256Checksum for every model source

PR: [#6252](https://github.com/tetherto/qvac/pull/6252)

A model descriptor's `sha256Checksum` is now checked on every load and `downloadAsset` call, from every source: HTTP downloads and HTTP cache hits, Hyperdrive files, local paths, and `registry://` files outside the catalog. A load that passed before can now fail:

- `CHECKSUM_INVALID` (53018): the value is not 64 hex characters.
- `CHECKSUM_CONFLICT` (53019): the model is in the catalog and the value differs from the catalog's.
- `CHECKSUM_UNSUPPORTED_SOURCE` (53020): the model is outside the catalog and one hash cannot describe it (a split or archived model, a Core ML bundle or folder, or a directory).
- `CHECKSUM_VALIDATION_FAILED`: the file's hash differs; the message names both hashes.

**BEFORE:**
```typescript
// sha256Checksum on a descriptor for a local path or HTTP URL was not checked
await loadModel({ modelSrc: { src: '/models/model.gguf', sha256Checksum: 'abc' }, modelType: 'llm' })
```

**AFTER:**
```typescript
// Throws CHECKSUM_INVALID; a 64-hex value that does not match the file throws CHECKSUM_VALIDATION_FAILED
await loadModel({ modelSrc: { src: '/models/model.gguf', sha256Checksum: 'abc' }, modelType: 'llm' })
```

The Python, Kotlin and Swift clients now send a model constant's or descriptor's `sha256Checksum` with `loadModel`, so their loads get the same checks.

---

## Sync the Unsloth and Swift Qwen4 35B-A3B model constants

PR: [#6311](https://github.com/tetherto/qvac/pull/6311)

`QWEN4_35B_A3B_MULTIMODAL_Q4_K_M` and `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16` are removed because their registry entries are deprecated. `QWEN4_35B_A3B_MTP_Q8_0` keeps its name and now points at the Unsloth MTP head.

**BEFORE:**
```typescript
import { QWEN4_35B_A3B_MULTIMODAL_Q4_K_M, MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16 } from '@qvac/sdk'
```

**AFTER:**
```typescript
import {
  QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD,
  MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16,
  SWIFT_QWEN4_35B_A3B_MULTIMODAL_Q4_K_M_SHARD
} from '@qvac/sdk'
```

---

## Move the SDK addons from the fabric 0.38 set to the fabric 0.40 set

PRs: [#6333](https://github.com/tetherto/qvac/pull/6333), [#6415](https://github.com/tetherto/qvac/pull/6415)

RPC moves from protocol 122 to 123: a remote `@qvac/ggml-rpc-server` host must run 0.17.x to serve this client. Mobile apps move `@qvac/fabric-android-arm64` and `@qvac/fabric-ios` with the addons.

**BEFORE:**
```json
{
  "@qvac/fabric-android-arm64": "0.38.0",
  "@qvac/fabric-ios": "0.38.0",
  "@qvac/ggml-rpc-server": "^0.15.0",
  "@qvac/turbovec-ggml": "^0.12.0"
}
```

**AFTER:**
```json
{
  "@qvac/fabric-android-arm64": "0.40.0",
  "@qvac/fabric-ios": "0.40.0",
  "@qvac/ggml-rpc-server": "^0.17.0",
  "@qvac/turbovec-ggml": "^0.14.0"
}
```

---

## Sync the DeepSeek V4.1 Flash 1214 model constants

PR: [#6342](https://github.com/tetherto/qvac/pull/6342)

**BEFORE:**
```typescript
import {
  DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD,
  MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16,
  DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0
} from '@qvac/sdk'
```

**AFTER:**
```typescript
import {
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD,
  MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16,
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4
} from '@qvac/sdk'
```

---

