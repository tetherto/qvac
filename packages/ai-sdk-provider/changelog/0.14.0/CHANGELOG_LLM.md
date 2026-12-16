# QVAC AI SDK Provider v0.14.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/ai-sdk-provider/v/0.14.0

This release moves per-model serve config to camelCase keys, gives seventeen model constants names that say which file they load, and adds seventeen new model constants. The old config keys and the old constant names still work in this release. The provider now requires `@qvac/cli` 0.22.

## Breaking Changes

### Per-model serve config keys are camelCase

The provider writes each managed model's `config` block as written into the `qvac.config.json` it generates for `qvac serve`. `qvac serve` 0.22 names those keys in camelCase, for example `ctxSize` and `reasoningBudget`. The old spellings are still accepted in this release, and `qvac serve` logs a deprecation warning for each one. They are removed in the next release, so switch now.

**Before:**

```typescript
const qvac = await createQvac({
  mode: 'managed',
  models: [{ name: 'QWEN3_8B_INST_Q4_K_M', config: { ctx_size: 32768, reasoning_budget: 0 } }]
})
```

**After:**

```typescript
const qvac = await createQvac({
  mode: 'managed',
  models: [{ name: 'QWEN3_8B_INST_Q4_K_M', config: { ctxSize: 32768, reasoningBudget: 0 } }]
})
```

The same applies to a `qvac.config.json` you write yourself for external mode.

Two managed sessions share one serve only when their `config` blocks match as written. A session that still uses `ctx_size` and one that uses `ctxSize` each start their own serve until both use the same spelling.

## Model Changes

### Stable names for constants that were told apart by a number

Some constants differed only by a number taken from their position in the catalog, such as `OCR_DOCTR_1` and `WHISPER_Q8_0_1`. Adding a model to the catalog could shift those numbers, so a constant could start pointing at a different file. These constants now have names that say which file they load, and the names stay fixed when the catalog grows. They match the names in `@qvac/sdk`.

Every old name is still exported, is marked `@deprecated`, and loads the same file. Managed mode accepts either name in `models`. Switch to the new names before the old ones are removed in a later release.

| Deprecated name                                | Use instead                                        |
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

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.OCR_DOCTR_RECOGNIZER.name // 'OCR_DOCTR_RECOGNIZER'

// Deprecated, still exported, same file.
models.OCR_DOCTR.src === models.OCR_DOCTR_RECOGNIZER.src // true
```

`allModels` lists each of these files once, under its new name. Code that searches `allModels` by one of the old names finds nothing and needs the new name.

### Added

Chat models:

- `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`
- `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16`
- `QWEN4_35B_A3B_MTP_Q8_0`
- `QWEN3_8_27B_MULTIMODAL_NVFP4`
- `INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4`

TranslatePsy Nano translation packs:

- `TRANSLATEPSY_AFRINANO_EN_XX_BASE`
- `TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_AFRINANO_EN_XX_TINY`
- `TRANSLATEPSY_AFRINANO_XX_EN_BASE`
- `TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY`
- `TRANSLATEPSY_AFRINANO_XX_EN_TINY`
- `TRANSLATEPSY_EURONANO_EN_XX_BASE`
- `TRANSLATEPSY_EURONANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_EN_XX_TINY`
- `TRANSLATEPSY_EURONANO_XX_EN_BASE`
- `TRANSLATEPSY_EURONANO_XX_EN_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_XX_EN_TINY`

The seventeen new names in the table above are also new exports in this release.

### Removed

No constant was removed.

## Dependency Alignment

The optional `@qvac/cli` peer is now `^0.22.0`. A 0.x caret range does not cross a minor, so `^0.21.0` would not accept CLI 0.22.
