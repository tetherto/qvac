# QVAC RAG v0.15.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/rag/v/0.15.0

`@qvac/rag` 0.15.0 adds `compact()` to reclaim disk from replaced and deleted documents, and moves the optional TurboVec addon to 0.13, the fabric 0.39 build that `@qvac/sdk` now uses. Data written by 0.14.0 opens without migration.

## Breaking Changes

### TurboVec 0.13

The optional `@qvac/turbovec-ggml` peer range moves from `^0.12.0` to `^0.13.0`. Hosts that install the addon need version 0.13, which is built on `@qvac/fabric` 0.39: mobile hosts also need `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` at `^0.39.0`, and other QVAC native addons in the same app should be on their fabric 0.39 releases. The index API is unchanged, so no code changes are needed. See the [TurboVec 0.13.0 notes](https://github.com/tetherto/qvac/blob/main/packages/turbovec-ggml/CHANGELOG.md).

## New APIs

### Reclaim disk with `compact()`

Replacing or deleting documents leaves their old blocks on disk. `compact()` clears them; other writes wait until it finishes. Pass `storage: true` to also compact the Corestore's storage when the last RAG on it closes, which is what returns the space to the file system.

```ts
await rag.compact()
await rag.compact({ storage: true })
await rag.close()
```

A compacted store can no longer be replicated to a peer.
