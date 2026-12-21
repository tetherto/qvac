# Changelog v0.6.0

Release Date: 2026-12-21

## ✨ Features

- Remove the legacy schema keys and response aliases. (see PR [#6302](https://github.com/tetherto/qvac/pull/6302)) - See [breaking changes](./breaking.md)
- Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools. (see PR [#6320](https://github.com/tetherto/qvac/pull/6320)) - See [breaking changes](./breaking.md)
- Remove the top-level qvac <command> forwards from @qvac/cli. (see PR [#6394](https://github.com/tetherto/qvac/pull/6394)) - See [breaking changes](./breaking.md)

## 🔌 API

- Run the SDK tools as qvac sdk <command> from @qvac/cli. (see PR [#6319](https://github.com/tetherto/qvac/pull/6319)) - See [API changes](./api.md)

## 📦 Models

- Point the `qwen4-35b-a3b` and `deepseek-v4.1-flash` model ids at the new registry files. (see PRs [#6311](https://github.com/tetherto/qvac/pull/6311), [#6342](https://github.com/tetherto/qvac/pull/6342)) - See [model changes](./models.md)
