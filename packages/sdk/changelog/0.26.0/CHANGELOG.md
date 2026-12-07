# Changelog v0.26.0

Release Date: 2026-12-04

## 🔌 API

- Move mobile bundles to current Bare with JavaScriptCore on iOS. (see PR [#5751](https://github.com/tetherto/qvac/pull/5751)) - See [API changes](./api.md)
- Name every public SDK schema key in camelCase. (see PR [#5886](https://github.com/tetherto/qvac/pull/5886)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Remove history attachments. (see PR [#6046](https://github.com/tetherto/qvac/pull/6046)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Support Fibo 2.0 Edit Turbo reference editing. (see PR [#6047](https://github.com/tetherto/qvac/pull/6047)) - See [API changes](./api.md)
- Give each app its own registry store, with shared model files. (see PR [#6069](https://github.com/tetherto/qvac/pull/6069)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Expose TurboVec filtered search in the SDK vector index. (see PR [#6089](https://github.com/tetherto/qvac/pull/6089)) - See [API changes](./api.md)
- Serve two-way STT and TTS over WebSocket. (see PR [#6094](https://github.com/tetherto/qvac/pull/6094)) - See [API changes](./api.md)

## 🐞 Fixes

- Load langdetect-text only for LLM translation. (see PR [#6028](https://github.com/tetherto/qvac/pull/6028))
- Stabilize diffusion Core ML registry names. (see PR [#6039](https://github.com/tetherto/qvac/pull/6039))
- Drop the build from Core ML component names and catalog only the newest build. (see PR [#6068](https://github.com/tetherto/qvac/pull/6068))
- Ignore backendsDir in model config. (see PR [#6136](https://github.com/tetherto/qvac/pull/6136)) - See [breaking changes](./breaking.md)
- Base64-encode camelCase initImage bytes in the Python diffusion stream. (see PR [#6150](https://github.com/tetherto/qvac/pull/6150))
- Move the SDK to bare-stow 0.4.2 and expect the bundle root it produces. (see PR [#6163](https://github.com/tetherto/qvac/pull/6163))

## 📦 Models

- Sync TranslatePsy Nano and Core ML sidecar entries into the inference catalog. (see PR [#5982](https://github.com/tetherto/qvac/pull/5982)) - See [model changes](./models.md)
  Added: TRANSLATEPSY_AFRINANO_EN_XX_BASE, TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY, TRANSLATEPSY_AFRINANO_EN_XX_TINY, TRANSLATEPSY_AFRINANO_XX_EN_BASE, TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY (and 7 more)
- Give model constants stable names that say which model they load. (see PR [#6095](https://github.com/tetherto/qvac/pull/6095)) - See [API changes](./api.md), [model changes](./models.md)
  Added: WAN2_1_I2V_14B_480P_Q4_K_M, WAN2_1_I2V_14B_720P_Q4_K_M, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M, MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 (and 11 more)
- Add NVFP4 Qwen3.8 27B and Inkling 2 Mini model constants. (see PR [#6122](https://github.com/tetherto/qvac/pull/6122)) - See [model changes](./models.md)
  Added: QWEN3_8_27B_MULTIMODAL_NVFP4, INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4
- Add Qwen4 35B-A3B model constants. (see PR [#6141](https://github.com/tetherto/qvac/pull/6141)) - See [model changes](./models.md)
  Added: QWEN4_35B_A3B_MULTIMODAL_Q4_K_M, QWEN4_35B_A3B_MTP_Q8_0, MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16

## 🧹 Chores

- Move @qvac/sdk to bare-sidecar ^1.0.0. (see PR [#6061](https://github.com/tetherto/qvac/pull/6061))
- Move the SDK onto @qvac/embed-llamacpp 0.60.0. (see PR [#6104](https://github.com/tetherto/qvac/pull/6104))
- Move the SDK to bare-stow 0.4. (see PR [#6120](https://github.com/tetherto/qvac/pull/6120)) - See [breaking changes](./breaking.md)
- Move the SDK onto the fabric 0.36 addon set. (see PR [#6148](https://github.com/tetherto/qvac/pull/6148)) - See [breaking changes](./breaking.md)
- Run SDK and serve finetunes on the default lrMin. (see PR [#6158](https://github.com/tetherto/qvac/pull/6158))
