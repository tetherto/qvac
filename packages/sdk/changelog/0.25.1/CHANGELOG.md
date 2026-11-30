# Changelog v0.25.1

Release Date: 2026-11-30

## 🔌 API

- Add the Inkling tool-call dialect. (see PR [#6056](https://github.com/tetherto/qvac/pull/6056))

## 🐞 Fixes

- Forward seedFrom from inference completion(). (see PR [#6040](https://github.com/tetherto/qvac/pull/6040))
- Drop the AbortController option removed in bare-rpc 2.1.0. (see PR [#6041](https://github.com/tetherto/qvac/pull/6041))
- Load a cached non-GGUF model offline. (see PR [#5262](https://github.com/tetherto/qvac/pull/5262))
- Cache Inkling turns by their answer, not the raw markup. (see PR [#6060](https://github.com/tetherto/qvac/pull/6060))

## 🧹 Chores

- Depend on `@qvac/inference` `^0.25.1`.
- Depend on `@qvac/llm-llamacpp` `^0.74.1`. (see PR [#6040](https://github.com/tetherto/qvac/pull/6040), [#6056](https://github.com/tetherto/qvac/pull/6056))
- Depend on `bare-rpc` `^2.1.0`. (see PR [#6041](https://github.com/tetherto/qvac/pull/6041))
