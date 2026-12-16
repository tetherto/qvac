# QVAC RAG v0.14.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/rag/v/0.14.0

`@qvac/rag` 0.14.0 moves the optional TurboVec addon to 0.12, the fabric 0.38 build that `@qvac/sdk` now uses, so an app using both installs a single copy. There are no API changes, and data written by 0.13.0 opens without migration.

## Breaking Changes

### TurboVec 0.12

The optional `@qvac/turbovec-ggml` peer range moves from `^0.11.0` to `^0.12.0`. Hosts that install the addon need version 0.12, which is built on `@qvac/fabric` 0.38: mobile hosts also need `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` at `^0.38.0`, and other QVAC native addons in the same app should be on their fabric 0.38 releases. The index API is unchanged, so no code changes are needed. See the [TurboVec 0.12.0 notes](https://github.com/tetherto/qvac/blob/main/packages/turbovec-ggml/CHANGELOG.md).
