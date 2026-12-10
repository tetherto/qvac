# Changelog v0.22.0

Release Date: 2026-12-04

## 🔌 API

- Move mobile bundles to current Bare with JavaScriptCore on iOS. (see PR [#5751](https://github.com/tetherto/qvac/pull/5751)) - See [API changes](./api.md)
- Name every public SDK schema key in camelCase. (see PR [#5886](https://github.com/tetherto/qvac/pull/5886)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Accept fallbackSrc on qvac serve model entries. (see PR [#5894](https://github.com/tetherto/qvac/pull/5894)) - See [API changes](./api.md)
- Give each app its own registry store, with shared model files. (see PR [#6069](https://github.com/tetherto/qvac/pull/6069)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Experimental VLA endpoints under /qvac/v1/vla. (see PR [#5862](https://github.com/tetherto/qvac/pull/5862)) - See [API changes](./api.md)
- Experimental BCI transcription endpoint under /qvac/v1/bci. (see PR [#5863](https://github.com/tetherto/qvac/pull/5863)) - See [API changes](./api.md)
- Serve fine-tuning jobs behind --enable-admin. (see PR [#6092](https://github.com/tetherto/qvac/pull/6092)) - See [API changes](./api.md)
- Serve two-way STT and TTS over WebSocket. (see PR [#6094](https://github.com/tetherto/qvac/pull/6094)) - See [API changes](./api.md)

## 🐞 Fixes

- Reuse the KV cache after tool calls without a key on loopback. (see PR [#6035](https://github.com/tetherto/qvac/pull/6035))
- Ignore backendsDir in model config. (see PR [#6136](https://github.com/tetherto/qvac/pull/6136)) - See [breaking changes](./breaking.md)

## 📦 Models

- Give model constants stable names that say which model they load. (see PR [#6095](https://github.com/tetherto/qvac/pull/6095)) - See [API changes](./api.md), [model changes](./models.md)
  Added: WAN2_1_I2V_14B_480P_Q4_K_M, WAN2_1_I2V_14B_720P_Q4_K_M, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M, MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 (and 12 more)

## 🧹 Chores

- Move the SDK to bare-stow 0.4. (see PR [#6120](https://github.com/tetherto/qvac/pull/6120)) - See [breaking changes](./breaking.md)
- Run SDK and serve finetunes on the default lrMin. (see PR [#6158](https://github.com/tetherto/qvac/pull/6158))
