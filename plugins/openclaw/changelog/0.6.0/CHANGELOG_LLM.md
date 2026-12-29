# QVAC OpenClaw Plugin v0.6.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.6.0

The plugin now starts its local server from `@qvac/sdk-tools` instead of `@qvac/cli`, and moves to `@qvac/ai-sdk-provider` 0.16. The model list the plugin declares is unchanged.

## Breaking Changes

### The server runs from `@qvac/sdk-tools`

The plugin depends on `@qvac/sdk-tools@^0.24.0` and `@qvac/ai-sdk-provider@^0.16.0`, and no longer on `@qvac/cli`. It starts `qvac-sdk serve --openai --no-default` instead of `qvac serve`, and the `qvacCommand` default changes from `qvac` to `qvac-sdk`. A global install now takes `@qvac/sdk-tools` in place of `@qvac/cli`:

**Before:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/cli @qvac/sdk
```

**After:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/sdk-tools @qvac/sdk
```

A `qvacCommand` of `qvac`, bare or as a path such as the `$(which qvac)` value from the earlier quickstart, still runs the bundled `@qvac/sdk-tools`. Any other `qvacCommand` must point at a `qvac-sdk` executable. The server runs with `QVAC_APP_NAME=@qvac/cli` unless you set `QVAC_APP_NAME`, so the model links and KV caches from earlier releases carry over.

The plugin now writes its serve config with camelCase keys (`ctxSize`, `reasoningBudget`), the only form `@qvac/sdk` 0.28 accepts.
