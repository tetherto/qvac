# Changelog v0.24.0

Release Date: 2026-12-21

## ✨ Features

- Remove the legacy schema keys and response aliases. (see PR [#6302](https://github.com/tetherto/qvac/pull/6302)) - See [breaking changes](./breaking.md)
- Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools. (see PR [#6320](https://github.com/tetherto/qvac/pull/6320)) - See [breaking changes](./breaking.md)
- Remove the top-level qvac <command> forwards from @qvac/cli. (see PR [#6394](https://github.com/tetherto/qvac/pull/6394)) - See [breaking changes](./breaking.md)

## 🔌 API

- Expose CleanPose object pose in the SDK. (see PR [#6193](https://github.com/tetherto/qvac/pull/6193)) - See [API changes](./api.md)
- Expose token log-probabilities and final assistant message continuation through completion() and qvac serve. (see PR [#6200](https://github.com/tetherto/qvac/pull/6200)) - See [API changes](./api.md)
- Run Diffusion Policy through the SDK. (see PR [#6278](https://github.com/tetherto/qvac/pull/6278)) - See [API changes](./api.md)
- Keep past reasoning in history for models that use it. (see PR [#6279](https://github.com/tetherto/qvac/pull/6279)) - See [API changes](./api.md)
- Run the SDK tools as qvac sdk <command> from @qvac/cli. (see PR [#6319](https://github.com/tetherto/qvac/pull/6319)) - See [API changes](./api.md)
- Decode WebM, MP4, Opus and other recordings in the SDK. (see PR [#6325](https://github.com/tetherto/qvac/pull/6325)) - See [API changes](./api.md)
- Package @qvac/inference beside other Bare workers and fail on conflicting native files. (see PR [#6326](https://github.com/tetherto/qvac/pull/6326)) - See [API changes](./api.md)
- Download gated Hugging Face files with a token set at runtime. (see PR [#6329](https://github.com/tetherto/qvac/pull/6329)) - See [API changes](./api.md)
- Run MolmoAct2 and MolmoAct2-Think through qvac serve. (see PR [#6361](https://github.com/tetherto/qvac/pull/6361)) - See [API changes](./api.md)

## 🐞 Fixes

- Refuse cross-site browser writes to qvac serve. (see PR [#6256](https://github.com/tetherto/qvac/pull/6256)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Classify instance segmentation models in serve. (see PR [#6257](https://github.com/tetherto/qvac/pull/6257))
- Space trimmed segments in serve's verbose_json transcription text. (see PR [#6273](https://github.com/tetherto/qvac/pull/6273))
- Close the registry store and swarm when idle. (see PR [#6405](https://github.com/tetherto/qvac/pull/6405))

## 📦 Models

- Add Qwen3-TTS to the SDK text-to-speech engines. (see PR [#6404](https://github.com/tetherto/qvac/pull/6404)) - See [API changes](./api.md), [model changes](./models.md)
  Added: TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16 (and 6 more)

## 📘 Docs

- Cover docs gaps and errors for the SDK v0.28 release. (see PR [#6369](https://github.com/tetherto/qvac/pull/6369))
