# Architecture

This page covers how the addon is put together: how the JavaScript layer
reaches the native engines, where the code lives, how the speech engines and
the ggml runtime are linked, and how logging and backend modules are shared
with Fabric.

## Code layout

`index.js` selects `AcestepModel` or `MinimaxModel`, then the native binding
dispatches to the corresponding `audiogen-cpp` engine.

- `addon/src/js-interface/binding.cpp` — `BARE_MODULE` exports.
- `addon/src/addon/AddonJs.hpp` — `createInstance` / `activate` / `runJob`.
- `addon/src/model-interface/acestep/` — `AcestepModel`, wrapping the engine.
- `addon/src/model-interface/minimax/` — desktop-only `MinimaxModel`.
- Speech engines are compiled into each addon from the checksum-pinned `engines/speech` tree of [`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp) declared in [`speech-source.json`](../../../cmake/qvac-addon/speech-source.json), using only the headers shipped by `@qvac/fabric`. No speech or ggml vcpkg port is built.
- The ggml runtime is the shared `@qvac/fabric` prebuild: the addon links it
  dynamically (`DT_NEEDED qvac__fabric-<host>@0.bare`) and ships no ggml of
  its own. The speech revision and checksum live in
  [speech-source.json](../../../cmake/qvac-addon/speech-source.json). See
  [`packages/fabric/INTEGRATION.md`](../../fabric/INTEGRATION.md).

## Logging and backend modules

Shared ggml logging belongs to Fabric. Speech initialization preserves its
callback; Whisper and Parakeet retain their engine-local log forwarding.
`backendsDir` is deprecated and ignored. Fabric discovers its own backend modules.
