# QVAC Inference v0.25.1 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.25.1

QVAC Inference 0.25.1 adds the Inkling tool-call dialect and fixes three things: a chat seeded with `seedFrom` now starts from the primed cache it names, a cached model without a GGUF header loads offline, and an Inkling turn is cached by its answer. It also requires `@qvac/llm-llamacpp` 0.74.1.

## New APIs

### The `inkling` tool-call dialect

Inkling 2 frames its reasoning, answer and tool calls as `<|message_model|>` blocks. The new `inkling` dialect reads them: `<|content_invoke_tool_json|>` blocks become `toolCall` events, including parallel calls, `<|content_thinking|>` blocks stream as thinking and `<|content_text|>` blocks as content. A call quoted inside reasoning or an answer is not made. Detection picks the dialect from the model name or the `inkling2` / `inkling2_loop` GGUF architecture, and `toolDialect: 'inkling'` sets it explicitly.

```ts
const run = completion({
  modelId,
  history: [{ role: 'user', content: 'Weather in Tokyo and Paris?' }],
  tools,
  stream: true,
  toolDialect: 'inkling'
})
```

## Bug Fixes

### `seedFrom` reaches the model from `completion()`

`completion()` left `seedFrom` out of the request it sent, so the option did nothing: the first turn of a seeded chat processed its whole prompt instead of reusing the primed prefix. `seedFrom` is now passed through, and a seeded chat decodes only the part of the prompt the source cache does not hold.

### A cached non-GGUF model loads offline

A model loaded by URL whose file has no GGUF header, such as a whisper.cpp `.bin`, failed to load again offline with `PartialDownloadOfflineError`, even when the cached file was complete. A download that passes verification and matches the size the server announced now records that it is complete, and an offline load uses the cached file when the record matches its size. A truncated file is still refused. Files cached before this release are recorded on their next online load.

### An Inkling turn is cached by its answer

On Inkling, `final.cacheableAssistantContent` was the raw turn, reasoning and markup included, so pushing it back into `history` rendered all of it as the assistant's answer, and pushing `contentText` instead never matched the auto-cache key. A turn that starts with `<|message_model|>` is now reduced to its answer blocks for the cache key, the lookup and `cacheableAssistantContent`. Other text is unchanged.

## Dependencies

### `@qvac/llm-llamacpp` 0.74.1

The peer and development ranges move to `@qvac/llm-llamacpp@^0.74.1`. 0.74.0 fixes per-job `CacheTokens`, `promptTokens` and `ppTPS` on loads with `parallel` of 2 or more, and 0.74.1 renders the tokens a chat format preserves, which the Inkling dialect needs.
