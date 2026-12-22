# 💥 Breaking Changes v0.6.0

## Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools

PR: [#6320](https://github.com/tetherto/qvac/pull/6320)

**BEFORE:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/cli @qvac/sdk
```

**AFTER:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/sdk-tools @qvac/sdk
```

The plugin depends on `@qvac/ai-sdk-provider` `^0.16.0` and `@qvac/sdk-tools` `^0.24.0` in place of `@qvac/cli`, and starts `qvac-sdk serve` from `@qvac/sdk-tools`. The `qvacCommand` default changes from `qvac` to `qvac-sdk`. A `qvacCommand` of `qvac`, bare or as a path, still runs the bundled `@qvac/sdk-tools`. The serve runs with `QVAC_APP_NAME=@qvac/cli` unless `QVAC_APP_NAME` is set, so existing model links and KV caches carry over.

---
