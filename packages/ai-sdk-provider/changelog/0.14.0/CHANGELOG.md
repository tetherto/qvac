# Changelog v0.14.0

Release Date: 2026-12-04

## 🔌 API

- Name every public SDK schema key in camelCase. (see PR [#5886](https://github.com/tetherto/qvac/pull/5886)) - See [breaking changes](./breaking.md), [API changes](./api.md)

## 📦 Models

- Give model constants stable names that say which model they load. (see PR [#6095](https://github.com/tetherto/qvac/pull/6095)) - See [API changes](./api.md), [model changes](./models.md)
  Added: WAN2_1_I2V_14B_480P_Q4_K_M, WAN2_1_I2V_14B_720P_Q4_K_M, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M, MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 (and 11 more)
- Sync the TranslatePsy Nano packs into the ai-sdk-provider catalog. (see PR [#6117](https://github.com/tetherto/qvac/pull/6117)) - See [model changes](./models.md)
  Added: TRANSLATEPSY_AFRINANO_EN_XX_BASE, TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY, TRANSLATEPSY_AFRINANO_EN_XX_TINY, TRANSLATEPSY_AFRINANO_XX_EN_BASE, TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY (and 7 more)
- Add NVFP4 Qwen3.8 27B and Inkling 2 Mini model constants. (see PR [#6122](https://github.com/tetherto/qvac/pull/6122)) - See [model changes](./models.md)
  Added: QWEN3_8_27B_MULTIMODAL_NVFP4, INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4
- Sync Qwen4 35B-A3B constants into the ai-sdk-provider catalog. (see PR [#6155](https://github.com/tetherto/qvac/pull/6155)) - See [model changes](./models.md)
  Added: QWEN4_35B_A3B_MULTIMODAL_Q4_K_M, QWEN4_35B_A3B_MTP_Q8_0, MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16

## Compatibility

- Released with the SDK train. The optional `@qvac/cli` peer moves to `^0.22.0`.
