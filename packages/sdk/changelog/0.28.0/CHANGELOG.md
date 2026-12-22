# Changelog v0.28.0

Release Date: 2026-12-21

## ✨ Features

- Keep deprecated registry models' constants while the registry keeps them. (see PR [#6153](https://github.com/tetherto/qvac/pull/6153))
- Remove the legacy schema keys and response aliases. (see PR [#6302](https://github.com/tetherto/qvac/pull/6302)) - See [breaking changes](./breaking.md)

## 🔌 API

- Expose CleanPose object pose in the SDK. (see PR [#6193](https://github.com/tetherto/qvac/pull/6193)) - See [API changes](./api.md)
- Expose token log-probabilities and final assistant message continuation through completion() and qvac serve. (see PR [#6200](https://github.com/tetherto/qvac/pull/6200)) - See [API changes](./api.md)
- Run Diffusion Policy through the SDK. (see PR [#6278](https://github.com/tetherto/qvac/pull/6278)) - See [API changes](./api.md)
- Keep past reasoning in history for models that use it. (see PR [#6279](https://github.com/tetherto/qvac/pull/6279)) - See [API changes](./api.md)
- Accept specDraftTypeK and specDraftTypeV in the SDK. (see PR [#6285](https://github.com/tetherto/qvac/pull/6285)) - See [API changes](./api.md)
- Run MolmoAct2 and MolmoAct2-Think through the SDK. (see PR [#6313](https://github.com/tetherto/qvac/pull/6313)) - See [API changes](./api.md)
- Decode WebM, MP4, Opus and other recordings in the SDK. (see PR [#6325](https://github.com/tetherto/qvac/pull/6325)) - See [API changes](./api.md)
- Package @qvac/inference beside other Bare workers and fail on conflicting native files. (see PR [#6326](https://github.com/tetherto/qvac/pull/6326)) - See [API changes](./api.md)
- Report a replaced runtime and a suspended or ended mobile worker through sessions and readiness. (see PR [#6327](https://github.com/tetherto/qvac/pull/6327)) - See [API changes](./api.md)
- Download gated Hugging Face files with a token set at runtime. (see PR [#6329](https://github.com/tetherto/qvac/pull/6329)) - See [API changes](./api.md)
- Support MolmoAct2 and MolmoAct2-Think in Python and Kotlin. (see PR [#6335](https://github.com/tetherto/qvac/pull/6335)) - See [API changes](./api.md)
- Size Core ML diffusion loads in assessModelFit. (see PR [#6378](https://github.com/tetherto/qvac/pull/6378)) - See [API changes](./api.md)
- Fail downloads on a full disk instead of retrying a timeout. (see PR [#6407](https://github.com/tetherto/qvac/pull/6407)) - See [API changes](./api.md)

## 🐞 Fixes

- Verify sha256Checksum for every model source. (see PR [#6252](https://github.com/tetherto/qvac/pull/6252)) - See [breaking changes](./breaking.md)
- Stop a Swift stream session when its loop ends or is cancelled. (see PR [#6275](https://github.com/tetherto/qvac/pull/6275))
- Space MOSS segments and Parakeet speaker turns in plain-text transcripts. (see PR [#6272](https://github.com/tetherto/qvac/pull/6272))
- Close the registry store and swarm when idle. (see PR [#6405](https://github.com/tetherto/qvac/pull/6405))
- Load decision models on CPU on Pixel devices. (see PR [#6419](https://github.com/tetherto/qvac/pull/6419))

## 📦 Models

- Expose RTMDet-Ins-m instance segmentation in the SDK. (see PR [#6277](https://github.com/tetherto/qvac/pull/6277)) - See [API changes](./api.md), [model changes](./models.md)
  Added: RTMDET_INS_M_COCO_F16
- Decode FLUX.2 on Core ML with the registry's TAEF2 weights. (see PR [#6331](https://github.com/tetherto/qvac/pull/6331)) - See [model changes](./models.md)
  Added: TAEF2_VAE
- Sync the DeepSeek V4.1 Flash 1214 model constants. (see PR [#6342](https://github.com/tetherto/qvac/pull/6342)) - See [breaking changes](./breaking.md), [model changes](./models.md)
  Added: DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD, MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16, DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4
  Removed: DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD, MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16, DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0
- Sync the Unsloth and Swift Qwen4 35B-A3B model constants. (see PR [#6311](https://github.com/tetherto/qvac/pull/6311)) - See [breaking changes](./breaking.md), [model changes](./models.md)
  Added: QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD, MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16, SWIFT_QWEN4_35B_A3B_MULTIMODAL_Q4_K_M_SHARD
  Removed: QWEN4_35B_A3B_MULTIMODAL_Q4_K_M, MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16
- Add TranscribePsy 2 (0.6B, 250M) and its Clean Mode GGUFs, with Core ML encoder/decoder bundles on macOS and iOS. (see PRs [#6344](https://github.com/tetherto/qvac/pull/6344), [#6380](https://github.com/tetherto/qvac/pull/6380), [#6421](https://github.com/tetherto/qvac/pull/6421), [#6444](https://github.com/tetherto/qvac/pull/6444)) - See [API changes](./api.md), [model changes](./models.md)
  Added: PARAKEET_TRANSCRIBEPSY2_0_6B_F16, PARAKEET_TRANSCRIBEPSY2_0_6B_Q4_0, PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0, PARAKEET_TRANSCRIBEPSY2_0_6B_Q8_0, PARAKEET_TRANSCRIBEPSY2_250M_Q4_0, PARAKEET_TRANSCRIBEPSY2_250M_Q5_0, PARAKEET_TRANSCRIBEPSY2_250M_Q8_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_F16, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q4_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q5_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q8_0
- Add Qwen3-TTS to the SDK text-to-speech engines. (see PR [#6404](https://github.com/tetherto/qvac/pull/6404)) - See [API changes](./api.md), [model changes](./models.md)
  Added: TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16 (and 6 more)
- Add the AmphionLive Qwen3 0.6B models. (see PR [#6444](https://github.com/tetherto/qvac/pull/6444)) - See [model changes](./models.md)
  Added: QWEN3_0_6B_AMPHIONLIVE_BF16, QWEN3_0_6B_AMPHIONLIVE_Q8_0

## 📘 Docs

- Note the JS/TS SDK install footprint in platform support. (see PR [#6341](https://github.com/tetherto/qvac/pull/6341))
- Describe how fitCtx bounds a ctxSize 0 load. (see PR [#6346](https://github.com/tetherto/qvac/pull/6346))
- Cover docs gaps and errors for the SDK v0.28 release. (see PR [#6369](https://github.com/tetherto/qvac/pull/6369))

## 🧪 Tests

- Smoke-test the SDK browser worker in headless Chrome. (see PR [#6240](https://github.com/tetherto/qvac/pull/6240))

## 🧹 Chores

- Move the SDK addons to the fabric 0.40 set: `@qvac/llm-llamacpp` 0.82.0, `@qvac/embed-llamacpp` ^0.66.0, `@qvac/ggml-rpc-server` ^0.17.0, `@qvac/turbovec-ggml` ^0.14.0 and the other addons. (see PRs [#6264](https://github.com/tetherto/qvac/pull/6264), [#6333](https://github.com/tetherto/qvac/pull/6333), [#6415](https://github.com/tetherto/qvac/pull/6415)) - See [breaking changes](./breaking.md)
- Error hints name `qvac sdk`. (see PR [#6319](https://github.com/tetherto/qvac/pull/6319))

