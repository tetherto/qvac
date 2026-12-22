# QVAC OpenCode Plugin v0.6.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.6.0

The plugin now starts its local server from `@qvac/sdk-tools` instead of `@qvac/cli`, and moves to `@qvac/ai-sdk-provider` 0.16. The `qwen4-35b-a3b` and `deepseek-v4.1-flash` model ids now download the registry's current files.

## Breaking Changes

### The server runs from `@qvac/sdk-tools`

The plugin depends on `@qvac/sdk-tools@^0.24.0` and `@qvac/ai-sdk-provider@^0.16.0`, and no longer on `@qvac/cli`. It starts `qvac-sdk serve` instead of `qvac serve`. Installing or updating the plugin pulls in `@qvac/sdk-tools`, so a default configuration needs no change.

A `serveBinPath` set to the `qvac` bin from `@qvac/cli` runs the bundled `@qvac/sdk-tools` instead, since `@qvac/cli` no longer runs `qvac serve` at the top level. Any other `serveBinPath` must point at a `qvac-sdk` executable. The server keeps the `@qvac/cli` app name, so the model links and KV caches from earlier releases carry over.

The plugin now writes its serve config with camelCase keys (`ctxSize`, `reasoningBudget`), the only form `@qvac/sdk` 0.28 accepts.

## Model Changes

Two friendly ids now resolve to different registry files, which download on the next start:

- `qwen4-35b-a3b` resolves to `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD`.
- `deepseek-v4.1-flash` resolves to `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`.
