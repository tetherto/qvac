# Changelog v0.23.0

Release Date: 2026-12-10

## ✨ Features

- Move the SDK commands to @qvac/sdk-tools and deprecate them in @qvac/cli. (see PR [#6144](https://github.com/tetherto/qvac/pull/6144))

## 🔌 API

- Expose reasoning effort in SDK completions and serve. (see PR [#6053](https://github.com/tetherto/qvac/pull/6053)) - See [API changes](./api.md)
- Vector store file routes and chunking_strategy in serve. (see PR [#6093](https://github.com/tetherto/qvac/pull/6093)) - See [API changes](./api.md)
- Apply stop strings on serve chat and text completions. (see PR [#6133](https://github.com/tetherto/qvac/pull/6133)) - See [API changes](./api.md)
- Run FLUX.2 on Core ML through the SDK with diffusion-cpp 0.38.3. (see PR [#6174](https://github.com/tetherto/qvac/pull/6174)) - See [API changes](./api.md)
- Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities. (see PR [#6233](https://github.com/tetherto/qvac/pull/6233)) - See [breaking changes](./breaking.md), [API changes](./api.md)

## 📘 Docs

- Move the documentation into its packages and publish it by pin. (see PR [#6057](https://github.com/tetherto/qvac/pull/6057))

## 🧹 Chores

- Run SDK and serve finetunes on the default lrMin. (see PR [#6158](https://github.com/tetherto/qvac/pull/6158))
- Accept @qvac/rag 0.14. (see PR [#6254](https://github.com/tetherto/qvac/pull/6254))
