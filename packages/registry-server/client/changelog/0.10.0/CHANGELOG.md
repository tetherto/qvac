# Changelog v0.10.0

Release Date: 2027-01-01

## ✨ Features

- A device can seed a blob to other devices: `seedBlob`, `unseedBlob`, `getSeededBlobs`, `pauseSeeding`, `resumeSeeding`, `seedingPaused` and an `upload` event. Nothing is announced or uploaded unless `seedBlob` is called. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadModel` and `downloadBlob` take `keepBlocks` (default `false`), which keeps a blob's blocks after the file is written so it can be seeded. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadBlobBlocks` fetches a blob's blocks without writing a file, for a blob downloaded earlier without `keepBlocks`. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- Constructor options `maxSeedPeers` (default `32`) and `lookupSeeders` (default `true`). (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadModel` and `downloadBlob` take `linear` (default `false`), which downloads a file from start to end, hashes it as it is written and returns `artifact.sha256`. It resolves without waiting for the store to compact; `close()` waits. (see PR [#6489](https://github.com/tetherto/qvac/pull/6489))
- Error codes `INVALID_BLOB_BINDING` (19006), `BLOB_BLOCKS_MISSING` (19007), `BLOB_SEEDED` (19008) and `INVALID_OPTIONS` (19009). (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))

## 🔧 Changed

- Downloads also look for devices that seed the blob, so a blob stays downloadable from them while the registry's peers are unreachable. Seeders see the downloader's IP address and the blob it asks for; `lookupSeeders: false` turns this off. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- Add `bare-crypto` `^1.15.3` and `hypercore-crypto` `^3.6.1`, and bump `bare-fs` from `^4.5.2` to `^4.7.0`.
