# 💥 Breaking Changes v0.13.0

## `@qvac/turbovec-ggml` peer range is now `^0.11.0`

PR: [#6148](https://github.com/tetherto/qvac/pull/6148)

**BEFORE:**

```json
{ "peerDependencies": { "@qvac/turbovec-ggml": "^0.8.0" } }
```

**AFTER:**

```json
{ "peerDependencies": { "@qvac/turbovec-ggml": "^0.11.0" } }
```

Hosts that install the optional TurboVec addon need 0.11, the release built on fabric 0.36 that `@qvac/sdk` 0.26 also uses. The index API is unchanged, so no code changes are needed.
