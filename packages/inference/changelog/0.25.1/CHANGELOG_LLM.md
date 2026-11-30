# QVAC Inference v0.25.1 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.25.1

QVAC Inference 0.25.1 fixes two things: a chat seeded with `seedFrom` now starts from the primed cache it names, and a cached model without a GGUF header loads offline. It also requires `@qvac/llm-llamacpp` 0.74.

## Bug Fixes

### `seedFrom` reaches the model from `completion()`

`completion()` left `seedFrom` out of the request it sent, so the option did nothing: the first turn of a seeded chat processed its whole prompt instead of reusing the primed prefix. `seedFrom` is now passed through, and a seeded chat decodes only the part of the prompt the source cache does not hold.

### A cached non-GGUF model loads offline

A model loaded by URL whose file has no GGUF header, such as a whisper.cpp `.bin`, failed to load again offline with `PartialDownloadOfflineError`, even when the cached file was complete. A download that passes verification and matches the size the server announced now records that it is complete, and an offline load uses the cached file when the record matches its size. A truncated file is still refused. Files cached before this release are recorded on their next online load.

## Dependencies

### `@qvac/llm-llamacpp` 0.74

The peer and development ranges move to `@qvac/llm-llamacpp@^0.74.0`. 0.74.0 fixes per-job `CacheTokens`, `promptTokens` and `ppTPS` on loads with `parallel` of 2 or more.
