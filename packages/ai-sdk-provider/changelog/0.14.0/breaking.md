# 💥 Breaking Changes v0.14.0

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

The provider writes each managed model's `config` block verbatim into the `qvac.config.json` it generates for `qvac serve`. `qvac serve` 0.22 names those keys in camelCase. The old spellings are still accepted in this release, and `qvac serve` logs a deprecation warning for each one. They are removed in the next release.

**BEFORE:**

```typescript
const qvac = await createQvac({
  mode: 'managed',
  models: [{ name: 'QWEN3_8B_INST_Q4_K_M', config: { ctx_size: 32768, reasoning_budget: 0 } }]
})
```

**AFTER:**

```typescript
const qvac = await createQvac({
  mode: 'managed',
  models: [{ name: 'QWEN3_8B_INST_Q4_K_M', config: { ctxSize: 32768, reasoningBudget: 0 } }]
})
```

The same applies to a `qvac.config.json` you write yourself for external mode.

The fleet key that decides whether two managed sessions share one serve is hashed from the `config` block as written. A session that still uses `ctx_size` and one that uses `ctxSize` get different keys and each start their own serve.

No constant was removed in this release. See [model changes](./models.md) for the renamed constants and their deprecated aliases.

---
