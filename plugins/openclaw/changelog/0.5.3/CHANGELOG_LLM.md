# QVAC OpenClaw Plugin v0.5.3 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.3

This patch moves the plugin to `@qvac/cli` 0.23 and `@qvac/ai-sdk-provider` 0.15, and keeps its model list unchanged. The supported OpenClaw range is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.15.0` and `@qvac/cli@^0.23.0`. `@qvac/cli` 0.23 deprecates its SDK commands and forwards `qvac serve` to the new `@qvac/sdk-tools` package. The plugin still starts `qvac serve --openai --no-default` the same way, and the server it runs is now `@qvac/sdk-tools` 0.23 on `@qvac/sdk` 0.27. The deprecation warning `qvac` prints goes to the server's stderr.

## Model List

### The model list stays the one the plugin declares

`@qvac/ai-sdk-provider` 0.15 adds ten ids to its shared catalog, and the plugin used to list every catalog id. It now lists only the models its manifest declares, so the list in OpenClaw is unchanged: `qwen3.5-0.8b`, `qwen3.5-2b`, `qwen3.5-4b`, `qwen3.5-9b`, `qwen3.6-27b`, `qwen3.6-35b-a3b`, `gpt-oss-20b` and `gemma4-31b`.
