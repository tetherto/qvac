# QVAC OpenCode Plugin v0.5.3 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.5.3

This release lets the local model read image attachments, answers the first prompt of a session much sooner, and adds ten more friendly model ids. It also moves the plugin to `@qvac/cli` 0.23 and `@qvac/ai-sdk-provider` 0.15.

## Features

### Image attachments

The plugin used to report its model as text-only, so OpenCode refused image attachments. For models that have a projection model, such as the Qwen3.5, Qwen3.6 and Gemma4 families, the plugin now loads it next to the chat model and reports image input. The server reads PNG and JPEG images sent inline on user messages. Any other image, such as another format or a remote URL, is replaced with a short text note so it does not fail the rest of the session.

Existing installs download the projection model on their next start, about 0.9 GB for `qwen3.5-9b`, and the model is not ready until that finishes. A new `images` option, on by default, controls this. Set `images: false` (or `QVAC_IMAGES=0`) to skip the download and keep the model text-only. On a machine with no network, set it, or the start waits for the whole `readyTimeoutMs`. If the server cannot start or load the model with its projection model, the plugin starts it again text-only.

```json
{ "model": "qwen3.5-9b", "images": false }
```

### A faster first answer

The first answer of a session used to wait behind OpenCode's session-title request, which ran with reasoning on. The model now has a `no-reasoning` variant, `qvac/<model>#no-reasoning`, and with `setDefaultModel` on the plugin points OpenCode's `title` agent at it unless that agent already has a model. In testing with `qwen3.5-9b`, the first answer of a new session went from 25 to 36 seconds down to about 3 seconds.

### Ten more friendly model ids

The `model` option accepts ten more friendly ids from the shared catalog: `qwen3.8-27b`, `qwen3.8-flash-next`, `qwen4-35b-a3b`, `gpt-oss-120b`, `kat-coder-v2.5-dev`, `inkling-2-mini`, `ternary-bonsai-2.5-27b`, `glm-5.3-flash`, `deepseek-v4-flash` and `deepseek-v4.1-flash`. The README's model table gives each one's download size and the hardware it needs. The largest ones need server-class hardware.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.15.0` and `@qvac/cli@^0.23.0`. `@qvac/cli` 0.23 deprecates its SDK commands and forwards `qvac serve` to the new `@qvac/sdk-tools` package. The plugin still starts the server the same way, and the server it runs is now `@qvac/sdk-tools` 0.23 on `@qvac/sdk` 0.27. The deprecation warning `qvac` prints goes to the server's stderr and does not affect requests.
