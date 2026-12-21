# 🔌 API Changes v0.15.0

## Reclaim disk from replaced and deleted rag documents

PR: [#6238](https://github.com/tetherto/qvac/pull/6238)

```ts
await rag.compact() // clear unreferenced blocks
await rag.compact({ storage: true }) // also return the disk space on close
await rag.close()
```

`compact()` clears the blocks of replaced and deleted rows; other writes wait for it. With `storage: true`, the Corestore's storage is compacted when the last RAG on it closes, which is what returns the disk space. A compacted store can no longer be replicated to a peer.
