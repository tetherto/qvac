# 💥 Breaking Changes v0.6.0

## Remove the legacy schema keys and response aliases

PR: [#6302](https://github.com/tetherto/qvac/pull/6302)

**BEFORE:**

```typescript
await loadModel({ modelSrc, modelConfig: { ctx_size: 4096, 'main-gpu': 0 } })

for await (const p of handle.progressStream) console.log(p.global_steps)
```

**AFTER:**

```typescript
await loadModel({ modelSrc, modelConfig: { ctxSize: 4096, mainGpu: 0 } })

for await (const p of handle.progressStream) console.log(p.globalSteps)
```

Removed exports:

- SDK: `createLegacyKeyWarner`, `renameLegacyModelConfigKeys`, `LegacyKeyWarn`.
- `@qvac/inference/surface`: `CamelCaseVideoClientParams`, `CamelCaseQvacConfig`. The request and config types under their regular names, such as `VideoClientParams` and `QvacConfig`, accept camelCase keys only.
- Kotlin: the `@Deprecated` snake_case properties, and the generated type names spelled with snake_case.

---

## Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools

PR: [#6320](https://github.com/tetherto/qvac/pull/6320)

**BEFORE:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/cli
```

**AFTER:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/sdk-tools
```

The plugin depends on `@qvac/ai-sdk-provider` `^0.16.0` and `@qvac/sdk-tools` `^0.24.0` in place of `@qvac/cli`, and starts `qvac-sdk serve` from `@qvac/sdk-tools`. A `serveBinPath` set to the `qvac` bin from `@qvac/cli` runs the bundled `@qvac/sdk-tools` instead. The serve keeps the `@qvac/cli` app name, so existing model links and KV caches carry over.

---

## Remove the top-level qvac <command> forwards from @qvac/cli

PR: [#6394](https://github.com/tetherto/qvac/pull/6394)

**BEFORE:**

```bash
qvac serve --openai   # runs, with a deprecation warning
```

**AFTER:**

```bash
qvac serve --openai   # error: `qvac serve` is now `qvac sdk serve`, with the same arguments. (exit 1)
qvac sdk serve --openai
```

---
