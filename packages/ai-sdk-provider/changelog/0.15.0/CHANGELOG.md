# Changelog v0.15.0

Release Date: 2026-12-10

## ✨ Features

- Move the SDK commands to @qvac/sdk-tools and deprecate them in @qvac/cli. (see PR [#6144](https://github.com/tetherto/qvac/pull/6144))

## 📦 Models

- Add friendly ids for ten more chat models and check models.dev daily. (see PR [#6108](https://github.com/tetherto/qvac/pull/6108)) - See [API changes](./api.md), [model changes](./models.md)
  Added: qwen3.8-27b, qwen3.8-flash-next, qwen4-35b-a3b, gpt-oss-120b, kat-coder-v2.5-dev (and 5 more)
- Add VisionPsy2 model constants and export the catalog view. (see PR [#6212](https://github.com/tetherto/qvac/pull/6212)) - See [API changes](./api.md), [model changes](./models.md)
  Added: VISIONPSY2_490M_MULTIMODAL_Q8_0, VISIONPSY2_490M_MULTIMODAL_Q4_K_M, MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0, VISIONPSY2_850M_MULTIMODAL_Q8_0, VISIONPSY2_850M_MULTIMODAL_Q4_K_M (and 2 more)
- Point the VisionPsy2 constants at the fixed chat template. (see PR [#6261](https://github.com/tetherto/qvac/pull/6261)) - See [model changes](./models.md)
