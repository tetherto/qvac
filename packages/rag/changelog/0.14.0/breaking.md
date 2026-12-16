# 💥 Breaking Changes v0.14.0

## `@qvac/turbovec-ggml` peer range is now `^0.12.0`

PR: [#6217](https://github.com/tetherto/qvac/pull/6217)

**BEFORE:**

```json
{ "peerDependencies": { "@qvac/turbovec-ggml": "^0.11.0" } }
```

**AFTER:**

```json
{ "peerDependencies": { "@qvac/turbovec-ggml": "^0.12.0" } }
```

Hosts that install the optional TurboVec addon need 0.12, the release built on `@qvac/fabric` 0.38 that `@qvac/sdk` now uses. With it:

- mobile hosts need `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` at `^0.38.0`;
- other QVAC native addons in the same app should be on their fabric 0.38 releases.

The index API is unchanged, so no code changes are needed. See the [TurboVec 0.12.0 notes](https://github.com/tetherto/qvac/blob/main/packages/turbovec-ggml/CHANGELOG.md).
