# 💥 Breaking Changes v0.6.0

## Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools

PR: [#6320](https://github.com/tetherto/qvac/pull/6320)

**BEFORE:**

```json
{
  "@qvac/ai-sdk-provider": "^0.15.0",
  "@qvac/cli": "^0.23.0"
}
```

**AFTER:**

```json
{
  "@qvac/ai-sdk-provider": "^0.16.0",
  "@qvac/sdk-tools": "^0.24.0"
}
```

The plugin depends on `@qvac/ai-sdk-provider` `^0.16.0` and `@qvac/sdk-tools` `^0.24.0` in place of `@qvac/cli`, and starts `qvac-sdk serve` from `@qvac/sdk-tools`. A `serveBinPath` set to the `qvac` bin from `@qvac/cli` runs the bundled `@qvac/sdk-tools` instead. The serve keeps the `@qvac/cli` app name, so existing model links and KV caches carry over.

---
