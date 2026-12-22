# Changelog v0.16.0

Release Date: 2026-12-21

## ✨ Features

- Keep deprecated registry models' constants while the registry keeps them. (see PR [#6153](https://github.com/tetherto/qvac/pull/6153))
- Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools. (see PR [#6320](https://github.com/tetherto/qvac/pull/6320)) - See [breaking changes](./breaking.md)

## 🐞 Fixes

- A `serveBinPath` naming the `qvac` bin runs `@qvac/sdk-tools`. (see PR [#6394](https://github.com/tetherto/qvac/pull/6394)) - See [breaking changes](./breaking.md)

## 📦 Models

- Sync the DeepSeek V4.1 Flash 1214 model constants. (see PR [#6342](https://github.com/tetherto/qvac/pull/6342)) - See [breaking changes](./breaking.md), [model changes](./models.md)
  Added: DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD, MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16, DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4
  Removed: DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD, MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16, DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0
- Add TranscribePsy 2 (0.6B, 250M) and its Clean Mode GGUFs, with Core ML encoder/decoder bundles on macOS and iOS. (see PRs [#6344](https://github.com/tetherto/qvac/pull/6344), [#6380](https://github.com/tetherto/qvac/pull/6380), [#6421](https://github.com/tetherto/qvac/pull/6421), [#6444](https://github.com/tetherto/qvac/pull/6444)) - See [model changes](./models.md)
  Added: PARAKEET_TRANSCRIBEPSY2_0_6B_F16, PARAKEET_TRANSCRIBEPSY2_0_6B_Q4_0, PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0, PARAKEET_TRANSCRIBEPSY2_0_6B_Q8_0, PARAKEET_TRANSCRIBEPSY2_250M_Q4_0, PARAKEET_TRANSCRIBEPSY2_250M_Q5_0, PARAKEET_TRANSCRIBEPSY2_250M_Q8_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_F16, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q4_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q5_0, PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q8_0
- Add Qwen3-TTS to the SDK text-to-speech engines. (see PR [#6404](https://github.com/tetherto/qvac/pull/6404)) - See [model changes](./models.md)
  Added: TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16 (and 6 more)
- Add the AmphionLive Qwen3 0.6B models. (see PR [#6444](https://github.com/tetherto/qvac/pull/6444)) - See [model changes](./models.md)
  Added: QWEN3_0_6B_AMPHIONLIVE_BF16, QWEN3_0_6B_AMPHIONLIVE_Q8_0
- Add the MOSS transcribe models to the ai-sdk-provider catalog. (see PR [#6271](https://github.com/tetherto/qvac/pull/6271)) - See [model changes](./models.md)
  Added: MOSS_TRANSCRIBE_DIARIZE_F16, MOSS_TRANSCRIBE_DIARIZE_Q5_0, MOSS_TRANSCRIBE_DIARIZE_Q8_0
- Sync the Unsloth and Swift Qwen4 35B-A3B model constants. (see PR [#6311](https://github.com/tetherto/qvac/pull/6311)) - See [breaking changes](./breaking.md), [model changes](./models.md)
  Added: QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD, MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16, SWIFT_QWEN4_35B_A3B_MULTIMODAL_Q4_K_M_SHARD
  Removed: QWEN4_35B_A3B_MULTIMODAL_Q4_K_M, MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16
