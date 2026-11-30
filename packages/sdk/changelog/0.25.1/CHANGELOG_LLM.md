# QVAC SDK v0.25.1 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.25.1

QVAC SDK 0.25.1 moves the SDK onto `@qvac/inference` 0.25.1. A chat seeded with `seedFrom` from the Bare engine now starts from the primed cache it names, a cached model without a GGUF header loads offline, and the SDK works with `bare-rpc` 2.1 and `@qvac/llm-llamacpp` 0.74. The Python and Kotlin clients are released at the same version.

## Bug Fixes

### `seedFrom` reaches the model from the engine's `completion()`

`completion()` in `@qvac/inference` left `seedFrom` out of the request it sent, so a chat seeded from a primed cache through the engine processed its whole prompt instead of reusing the shared prefix. The SDK client already passed it; the engine now does too.

### A cached non-GGUF model loads offline

A model loaded by URL whose file has no GGUF header, such as a whisper.cpp `.bin`, failed to load again offline with `PartialDownloadOfflineError`, even when the cached file was complete. A download that passes verification and matches the size the server announced now records that it is complete, and an offline load uses the cached file when the record matches its size. A truncated file is still refused. Files cached before this release are recorded on their next online load.

### A failed BCI transcription stream keeps the worker's error code

When the worker ends a BCI transcription stream with an error, the `TranscriptionFailedError` it raises now carries the worker's error as its `cause`, so the original error code is available to the caller.

## Dependencies

### `bare-rpc` 2.1 and `@qvac/llm-llamacpp` 0.74

`bare-rpc` 2.1.0 removed the `AbortController` option the SDK passed to its worker RPC; the request signal is now always set. The SDK no longer passes it and depends on `bare-rpc@^2.1.0`.

The SDK depends on `@qvac/llm-llamacpp@^0.74.0`, which fixes per-job `CacheTokens`, `promptTokens` and `ppTPS` on loads with `parallel` of 2 or more.
