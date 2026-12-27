# Changelog v0.27.0

Release Date: 2026-12-10

## ✨ Features

- Fit rerank loads with the embedding fitter. (see PR [#6072](https://github.com/tetherto/qvac/pull/6072))
- Move the SDK commands to @qvac/sdk-tools and deprecate them in @qvac/cli. (see PR [#6144](https://github.com/tetherto/qvac/pull/6144))
- Catch new LLM families with an unknown tool-call format. (see PR [#6184](https://github.com/tetherto/qvac/pull/6184))

## 🔌 API

- Add the Swift SDK for iOS and macOS. (see PR [#5826](https://github.com/tetherto/qvac/pull/5826)) - See [API changes](./api.md)
- Run the SDK in the browser on WebGPU. (see PR [#5955](https://github.com/tetherto/qvac/pull/5955)) - See [API changes](./api.md)
- Hand Bare Kit to expo-bare-kit when the app installs it. (see PR [#5958](https://github.com/tetherto/qvac/pull/5958)) - See [API changes](./api.md)
- Expose reasoning effort in SDK completions and serve. (see PR [#6053](https://github.com/tetherto/qvac/pull/6053)) - See [API changes](./api.md)
- Expose TurboVec threads, incremental sync, fast writes and Q3 storage in the SDK vector index. (see PR [#6109](https://github.com/tetherto/qvac/pull/6109)) - See [API changes](./api.md)
- Processes share one runtime, each confined to its own session and grant. (see PR [#6131](https://github.com/tetherto/qvac/pull/6131)) - See [API changes](./api.md)
- Report runtime, capability and model readiness. (see PR [#6132](https://github.com/tetherto/qvac/pull/6132)) - See [API changes](./api.md)
- Per-session request limits and usage report. (see PR [#6159](https://github.com/tetherto/qvac/pull/6159)) - See [API changes](./api.md)
- Run FLUX.2 on Core ML through the SDK with diffusion-cpp 0.38.3. (see PR [#6174](https://github.com/tetherto/qvac/pull/6174)) - See [API changes](./api.md)
- Parse GLM-5.3, DeepSeek-V4.1 and Llama 3.x tool calls. (see PR [#6196](https://github.com/tetherto/qvac/pull/6196)) - See [API changes](./api.md)
- Bring the Swift SDK to parity with Kotlin and Python. (see PR [#6202](https://github.com/tetherto/qvac/pull/6202)) - See [API changes](./api.md)
- Generate the log stream ids for Python and Kotlin from the contract, run kv-cache step tests on Kotlin Android. (see PR [#6229](https://github.com/tetherto/qvac/pull/6229)) - See [API changes](./api.md)
- Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities. (see PR [#6233](https://github.com/tetherto/qvac/pull/6233)) - See [breaking changes](./breaking.md), [API changes](./api.md)

## 🐞 Fixes

- Minify bare-kit bundles now that Bare 1.40 reads minified CommonJS exports. (see PR [#6152](https://github.com/tetherto/qvac/pull/6152))
- Keep fit-stub staging inside the directory it creates. (see PR [#6234](https://github.com/tetherto/qvac/pull/6234))
- Keep a stale finetune from hiding the next run on its model, and refuse reused ids on reserved finetunes. (see PR [#6239](https://github.com/tetherto/qvac/pull/6239))
- Clear a process's fit markers when it exits, so a quit is not a crash. (see PR [#6266](https://github.com/tetherto/qvac/pull/6266))
- Run one model fit per engine at a time, so an exit waits for one fit. (see PR [#6265](https://github.com/tetherto/qvac/pull/6265))

## 📦 Models

- Add VisionPsy2 model constants and export the catalog view. (see PR [#6212](https://github.com/tetherto/qvac/pull/6212)) - See [API changes](./api.md), [model changes](./models.md)
  Added: VISIONPSY2_490M_MULTIMODAL_Q8_0, VISIONPSY2_490M_MULTIMODAL_Q4_K_M, MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0, VISIONPSY2_850M_MULTIMODAL_Q8_0, VISIONPSY2_850M_MULTIMODAL_Q4_K_M (and 2 more)
- Point the VisionPsy2 constants at the fixed chat template. (see PR [#6261](https://github.com/tetherto/qvac/pull/6261)) - See [model changes](./models.md)

## 📘 Docs

- Move the documentation into its packages and publish it by pin. (see PR [#6057](https://github.com/tetherto/qvac/pull/6057))

## 🧪 Tests

- Type the init-image kwargs in the sdk-python diffusion stream test. (see PR [#6154](https://github.com/tetherto/qvac/pull/6154))

## 🧹 Chores

- Move the SDK onto the fabric 0.38 addon set. (see PR [#6217](https://github.com/tetherto/qvac/pull/6217)) - See [breaking changes](./breaking.md)
- Bump mongodb to 7.10.0. (see PR [#6235](https://github.com/tetherto/qvac/pull/6235))

