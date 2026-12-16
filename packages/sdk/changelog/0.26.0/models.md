# 📦 Model Changes v0.26.0

## Added Models

```
INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4
MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0
OCR_DOCTR_DETECTOR
OCR_DOCTR_RECOGNIZER
QWEN3_8_27B_MULTIMODAL_NVFP4
QWEN4_35B_A3B_MTP_Q8_0
QWEN4_35B_A3B_MULTIMODAL_Q4_K_M
TRANSLATEPSY_AFRINANO_EN_XX_BASE
TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY
TRANSLATEPSY_AFRINANO_EN_XX_TINY
TRANSLATEPSY_AFRINANO_XX_EN_BASE
TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY
TRANSLATEPSY_AFRINANO_XX_EN_TINY
TRANSLATEPSY_EURONANO_EN_XX_BASE
TRANSLATEPSY_EURONANO_EN_XX_BASE_MEMORY
TRANSLATEPSY_EURONANO_EN_XX_TINY
TRANSLATEPSY_EURONANO_XX_EN_BASE
TRANSLATEPSY_EURONANO_XX_EN_BASE_MEMORY
TRANSLATEPSY_EURONANO_XX_EN_TINY
TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES
TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB
TTS_COSYVOICE3_VOICE_COSYVOICE_EN
TTS_COSYVOICE3_VOICE_COSYVOICE_ZH
TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE
VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M
VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M
VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0
WAN2_1_I2V_14B_480P_Q4_K_M
WAN2_1_I2V_14B_720P_Q4_K_M
WHISPER_TINY_ACFT_Q8_0
WHISPER_TINY_EN_ACFT_Q8_0
```

`QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`, `QWEN4_35B_A3B_MTP_Q8_0` and `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16` load only on `@qvac/fabric` 0.36.1 or newer. Fabric 0.36.0 does not know the Qwen 4 pre-tokenizer. The addons depend on `@qvac/fabric` `^0.36.0`, so a fresh install picks it up; an existing lockfile on 0.36.0 needs an update.

## Removed Models

None. No exported constant is removed.

## Deprecated Names

These constants are deprecated aliases. Each loads the same file as before.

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

---

### Related PRs

- [#5982](https://github.com/tetherto/qvac/pull/5982) - Sync TranslatePsy Nano and Core ML sidecar entries into the inference catalog
- [#6095](https://github.com/tetherto/qvac/pull/6095) - Give model constants stable names that say which model they load
- [#6122](https://github.com/tetherto/qvac/pull/6122) - Add NVFP4 Qwen3.8 27B and Inkling 2 Mini model constants
- [#6141](https://github.com/tetherto/qvac/pull/6141) - Add Qwen4 35B-A3B model constants
