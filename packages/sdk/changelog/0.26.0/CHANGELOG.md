# Changelog v0.26.0

Release Date: 2026-12-02

## 🔌 API

- Move mobile bundles to current Bare with JavaScriptCore on iOS. (see PR [#5751](https://github.com/tetherto/qvac/pull/5751)) - See [API changes](./api.md)
- Name every public SDK schema key in camelCase. (see PR [#5886](https://github.com/tetherto/qvac/pull/5886)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Remove history attachments. (see PR [#6046](https://github.com/tetherto/qvac/pull/6046)) - See [breaking changes](./breaking.md), [API changes](./api.md)
- Expose TurboVec filtered search in the SDK vector index. (see PR [#6089](https://github.com/tetherto/qvac/pull/6089)) - See [API changes](./api.md)

## 🐞 Fixes

- Load langdetect-text only for LLM translation. (see PR [#6028](https://github.com/tetherto/qvac/pull/6028))
- Stabilize diffusion Core ML registry names. (see PR [#6039](https://github.com/tetherto/qvac/pull/6039))

## 🧹 Chores

- Move @qvac/sdk to bare-sidecar ^1.0.0. (see PR [#6061](https://github.com/tetherto/qvac/pull/6061))

