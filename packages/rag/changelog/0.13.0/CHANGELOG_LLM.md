# QVAC RAG v0.13.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/rag/v/0.13.0

`@qvac/rag` 0.13.0 moves the optional TurboVec addon to 0.11, the fabric 0.36 build that `@qvac/sdk` 0.26 ships with, so an app using both installs a single copy. There are no API changes, and data written by 0.12.0 opens without migration.

## Breaking Changes

### TurboVec 0.11

The optional `@qvac/turbovec-ggml` peer range moves from `^0.8.0` to `^0.11.0`. Hosts that install the addon need version 0.11, which is built on `@qvac/fabric` 0.36: mobile hosts also need `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` at `^0.36.0`, and other QVAC native addons in the same app should be on their fabric 0.36 releases, as in `@qvac/sdk` 0.26. The index API is unchanged, so no code changes are needed. See the [TurboVec 0.11.0 notes](https://github.com/tetherto/qvac/blob/main/packages/turbovec-ggml/CHANGELOG.md).
