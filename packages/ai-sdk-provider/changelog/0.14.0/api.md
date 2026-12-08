# 🔌 API Changes v0.14.0

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

`QvacManagedModel.config` is passed to `qvac serve` as written, so it takes the camelCase keys `qvac serve` 0.22 uses. See [breaking changes](./breaking.md) for the old spellings.

```typescript
import { createQvac } from '@qvac/ai-sdk-provider'

const qvac = await createQvac({
  mode: 'managed',
  models: [
    {
      name: 'GPT_OSS_20B_INST_Q4_K_M',
      config: { ctxSize: 32768, reasoningBudget: 0 },
      default: true
    },
    { name: 'QWEN3_1_7B_INST_Q4', config: { ctxSize: 8192 }, preload: false }
  ]
})
```

---

## Give model constants stable names that say which model they load

PR: [#6095](https://github.com/tetherto/qvac/pull/6095)

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.OCR_DOCTR_RECOGNIZER.name // 'OCR_DOCTR_RECOGNIZER'

// The old name is still exported, marked @deprecated, and loads the same file.
models.OCR_DOCTR.name // 'OCR_DOCTR'
models.OCR_DOCTR.src === models.OCR_DOCTR_RECOGNIZER.src // true
```

Managed mode accepts either name in `models`. `allModels` lists each of these files once, under its new name, so a lookup in `allModels` by an old name finds nothing.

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

---
