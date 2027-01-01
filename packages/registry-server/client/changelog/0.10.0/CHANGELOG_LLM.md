# @qvac/registry-client v0.10.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/registry-client/v/0.10.0

This release lets a device give a downloaded model back to other devices, and adds a download mode that writes and hashes the file as blocks arrive. Both are off unless you ask for them. Downloads now also look for devices that seed the same blob.

---

## ✨ Features

### Seeding (#6403)

Keep the blocks of a download, then announce them:

```js
const client = new QVACRegistryClient({ registryCoreKey, storage: '/path/to/persistent/storage' })

await client.downloadBlob(blobBinding, { outputFile, keepBlocks: true })
await client.seedBlob(blobBinding)

client.on('upload', ({ blobBinding, bytes, uploadedBytes }) => {})
client.getSeededBlobs()

await client.pauseSeeding()
await client.resumeSeeding()
await client.unseedBlob(blobBinding)
```

- `keepBlocks` alone announces nothing. A seeded blob uses about its own size in extra disk.
- `downloadBlobBlocks(blobBinding, options)` fetches the blocks of a blob whose file was downloaded earlier without `keepBlocks`.
- The client keeps no seed list. After a restart, open the same `storage` and call `seedBlob` again; nothing is downloaded again.
- At most `maxSeedPeers` peers (default 32) are served at once. They do not count against `swarm.maxPeers`.
- Seeding publishes the device's IP address and the fact that it holds the blob.
- While a blob is seeded, downloads, cancels and `clearBlob` do not drop its blocks; `clearBlob` rejects with `BLOB_SEEDED`.

### `linear` downloads (#6489)

```js
const { artifact } = await client.downloadModel(path, source, { outputFile, linear: true })
artifact.sha256 // digest of the written file, to compare with the registry's
```

Blocks are requested in file order, so the file is complete when the last block arrives and does not need to be read again for its hash. If the registry has a `sha256` for the model, blocks also leave the corestore every 64 MB, and the next download with the same file name continues the partial file. Only the file name is compared, not the folder: a cancel can delete a different file of that name in another folder.

A finished `linear` download resolves without waiting for the store to compact. `close()` and the next download of the same blob wait for it.

### New error codes (#6403)

| Code  | Name                   | When                                                         |
| ----- | ---------------------- | ------------------------------------------------------------ |
| 19006 | `INVALID_BLOB_BINDING` | A seeding call got a malformed or mismatched binding         |
| 19007 | `BLOB_BLOCKS_MISSING`  | `seedBlob` was called for a blob that is not fully stored    |
| 19008 | `BLOB_SEEDED`          | `clearBlob` was called for a seeded blob                     |
| 19009 | `INVALID_OPTIONS`      | `maxSeedPeers`, `lookupSeeders` or another option is invalid |

## 🔧 Changed

### Downloads look for seeders (#6403)

Downloads look up a topic for the blob besides the registry's, so a blob stays downloadable from seeders while the registry's peers are unreachable. Seeders see the downloader's IP address and the blob it asks for. Pass `lookupSeeders: false` to dial the registry's peers only.

### Dependencies (#6403, #6489)

- `bare-crypto` `^1.15.3` and `hypercore-crypto` `^3.6.1` added.
- `bare-fs` `^4.5.2` → `^4.7.0`.
