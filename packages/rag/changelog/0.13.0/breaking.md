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

Hosts that install the optional TurboVec addon need 0.11, the release built on `@qvac/fabric` 0.36 that `@qvac/sdk` 0.26 also uses. With it:

- mobile hosts need `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` at `^0.36.0`;
- other QVAC native addons in the same app should be on their fabric 0.36 releases.

The index API is unchanged, so no code changes are needed. See the [TurboVec 0.11.0 notes](https://github.com/tetherto/qvac/blob/main/packages/turbovec-ggml/CHANGELOG.md).
