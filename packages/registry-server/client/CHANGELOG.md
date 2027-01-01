# Changelog

## [0.10.0]

Release Date: 2027-01-01

### ✨ Features

- A device can seed a blob to other devices: `seedBlob`, `unseedBlob`, `getSeededBlobs`, `pauseSeeding`, `resumeSeeding`, `seedingPaused` and an `upload` event. Nothing is announced or uploaded unless `seedBlob` is called. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadModel` and `downloadBlob` take `keepBlocks` (default `false`), which keeps a blob's blocks after the file is written so it can be seeded. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadBlobBlocks` fetches a blob's blocks without writing a file, for a blob downloaded earlier without `keepBlocks`. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- Constructor options `maxSeedPeers` (default `32`) and `lookupSeeders` (default `true`). (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- `downloadModel` and `downloadBlob` take `linear` (default `false`), which downloads a file from start to end, hashes it as it is written and returns `artifact.sha256`. It resolves without waiting for the store to compact; `close()` waits. (see PR [#6489](https://github.com/tetherto/qvac/pull/6489))
- Error codes `INVALID_BLOB_BINDING` (19006), `BLOB_BLOCKS_MISSING` (19007), `BLOB_SEEDED` (19008) and `INVALID_OPTIONS` (19009). (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))

### 🔧 Changed

- Downloads also look for devices that seed the blob, so a blob stays downloadable from them while the registry's peers are unreachable. Seeders see the downloader's IP address and the blob it asks for; `lookupSeeders: false` turns this off. (see PR [#6403](https://github.com/tetherto/qvac/pull/6403))
- Add `bare-crypto` `^1.15.3` and `hypercore-crypto` `^3.6.1`, and bump `bare-fs` from `^4.5.2` to `^4.7.0`.

## [0.9.0]

Release Date: 2026-12-21

### ✨ Features

- `QVACRegistryClient` takes a `swarm` option with `maxPeers`, `maxParallel` and `dhtConcurrency`. A field you leave out keeps its default; a value that isn't a positive integer throws `INVALID_SWARM_OPTIONS` (19004). (see PR [#6408](https://github.com/tetherto/qvac/pull/6408))
- A full disk during a download rejects with `STORAGE_FULL` (19005). It is not retried, and the partial `outputFile` is removed. (see PR [#6407](https://github.com/tetherto/qvac/pull/6407))
- `@qvac/registry-client/utils/error` exports `QvacErrorRegistryClient` and `ERR_CODES`, with types. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))

### 🔧 Changed

- The client now connects to at most 8 peers and runs 3 DHT queries at once, down from Hyperswarm's 64 and 10, so joining the registry no longer opens hundreds of UDP NAT mappings. A download that gets no blob data at the cap lifts it until the download ends. (see PR [#6408](https://github.com/tetherto/qvac/pull/6408))
- Bump `hyperswarm` from `^4.14.0` to `^4.17.2` and add `hyperdht` `^6.36.0`.
- `engines.node` is now `^22.21.0 || >=24.9.0`. (see PR [#6417](https://github.com/tetherto/qvac/pull/6417))
- The `swarm` option rejects unknown keys with `INVALID_SWARM_OPTIONS` (19004). (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- A call on a closed client throws `FAILED_TO_CONNECT` (19001). `close()` runs every cleanup step and throws `FAILED_TO_CLOSE` (19002) with the first failure as `cause`. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- `downloadModel` and `downloadBlob` reject a `signal` that isn't an `AbortSignal`. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- `maxRetries` below 1 or `NaN` runs one attempt instead of none; `Infinity` retries without limit. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))

### 🐛 Fixed

- A full disk was reported as `REQUEST_TIMEOUT` and retried for about 90 s. (see PR [#6407](https://github.com/tetherto/qvac/pull/6407))
- `close()` removes the temporary storage directory the client created when no `storage` or `REGISTRY_STORAGE` was given. (see PR [#5519](https://github.com/tetherto/qvac/pull/5519))
- A failed or cancelled file download waits for its file to close before rejecting, so a caller can release a file lock as soon as it settles. (see PR [#5689](https://github.com/tetherto/qvac/pull/5689))
- After `suspend()` and `resume()`, peers the cap held back never connected. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- A full disk during the first sync of a blob core or the registry left the download or `ready()` waiting; it now rejects with `STORAGE_FULL`. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- A failed open, such as a bad registry key, left the swarm, the corestore and the temp storage behind. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))
- The CLI's `get` and `download` exited without closing the client. (see PR [#6428](https://github.com/tetherto/qvac/pull/6428))

## [0.8.0]

Release Date: 2026-11-05

### ✨ Features

- `downloadModel` and `downloadBlob` take `clearBlocksOnCancel`, a boolean or a callback read when the signal aborts. With `outputFile`, pass `false` to keep a cancelled download's blocks so the next download resumes from them; the default still clears them. (see PR [#5534](https://github.com/tetherto/qvac/pull/5534))
- `clearBlob(binding)` deletes a blob's cached blocks, such as those a kept cancel or a failed download left behind. (see PR [#5534](https://github.com/tetherto/qvac/pull/5534))

### 🔧 Changed

- A download to `outputFile` that fails without being cancelled keeps its blocks, so a retry resumes instead of starting from zero. Reclaim them with `clearBlob`.

### 🐛 Fixed

- A download of a blob waits for an earlier cancel or `clearBlob` of the same blob to finish, so it no longer counts blocks that are about to be deleted and stalls at 100%.
- A `clearBlocksOnCancel` callback that throws falls back to clearing, still releases the core, and the cancel error is the one that propagates.

## [0.7.0]

Release Date: 2026-09-18

### ✨ Features

- `QVACModelEntry` exposes the optional `fitBlobBinding`, a pointer to a weightless description of the artifact — the tensor list without the weights — addressed with `downloadBlob` like the model itself. It is written to the writer's active blob core, which is not always the one holding the weights. (see PR [#4445](https://github.com/tetherto/qvac/pull/4445))

### 🔧 Changed

- `QVACBlobBinding` declares `sha256`, which the schema has always carried and the typing omitted. Code constructing a binding rather than reading one has to supply it.
- Bump `@qvac/registry-schema` from `^0.3.0` to `^0.4.0`.

## [0.6.1]

Release Date: 2026-06-26

### 🐛 Fixed

- Registry model downloads now survive an app suspend/resume and a mid-download network drop: a stalled blob stream waits for the swarm to resume and a replication peer to return, then retries from the cached blocks instead of failing or re-downloading from scratch (#2864).
- Reconnect waits are cancel-aware — a foreground cancel during the wait is honoured promptly instead of blocking until peers return (#2864).

## [0.6.0]

Release Date: 2026-05-25

### 🔧 Changed

- Upgrade to HyperDB 6 via `@qvac/registry-schema@^0.3.0` — move `corestore`, `hyperblobs`, and `hyperswarm` back to direct dependencies and drop the HyperDB 4 peer requirement (#2254).
- Bump `@qvac/registry-schema` from `^0.2.0` to `^0.3.0`.

## [0.5.0]

Release Date: 2026-05-14

### 🔧 Changed

- **BREAKING (install-time)**: Move `corestore`, `hyperblobs`, `hyperdb`, and `hyperswarm` from `dependencies` to `peerDependencies` so consumer apps don't get duplicate copies of these stateful Holepunch singletons when `@qvac/registry-client` is installed alongside `@qvac/sdk` (#1905). Most consumers (npm 7+, pnpm, bun) auto-install peers and need no action. Standalone consumers using yarn 1 or `legacy-peer-deps=true` must now add `corestore`, `hyperblobs`, `hyperdb`, and `hyperswarm` to their own dependencies.
- Bump `@qvac/registry-schema` to `^0.2.0` (also peers-cleaned in its own release).

## [0.4.1]

Release Date: 2026-04-22

### ✨ Features

- Add `corestoreOpts` constructor option to `QVACRegistryClient` — forwarded to the underlying `Corestore` so consumers can opt into `{ wait: true }` (`waitForLock` semantics) and avoid `tryLock` collisions when multiple SDK instances on the same machine share `~/.qvac/registry-corestore/<key>` (#1480)

## [0.4.0]

Release Date: 2026-04-12

### ✨ Features

- Add `suspend()` and `resume()` lifecycle methods to `QVACRegistryClient` — coordinates `Hyperswarm` and `Corestore` shutdown/restart in the correct order with idempotency guards for safe repeated calls (#1469)
- Expose `corestore` and `hyperswarm` as readonly typed lifecycle handles (`LifecycleStoreHandle`, `LifecycleSwarmHandle`) for orchestrators that coordinate resources directly (#1469)
- `QVACRegistryClient` type definition now extends `ReadyResource`, with new `LifecycleLogOptions` interface exported for downstream consumers (#1469)

### 🔧 Changed

- Bumped `@qvac/registry-schema` from `^0.1.1` to `^0.1.2` (#1106)

## [0.3.1]

Release Date: 2026-03-30

### 📚 Documentation

- README: removed outdated npm Personal Access Token / `.npmrc` setup instructions for installing `@qvac/registry-client`.

## [0.3.0]

Release Date: 2026-03-24

### ✨ Features

- Add download profiler for registry blob performance diagnostics — measures per-peer throughput, block timing, and connection stats for troubleshooting slow downloads (#1040)

### 🐛 Fixed

- Lazy-load Node.js builtins (`perf_hooks`, `worker_threads`) in profiler module for Bare runtime compatibility (#1096)
- Update package.json repository URLs to point to the monorepo (#1088)

## [0.2.1]

Release Date: 2026-03-16

### 🐛 Fixed

- Add bulk block prefetch (`core.download()`) before `blobs.createReadStream()` to restore download throughput lost in the migration from Hyperdrive to the registry — benchmarked at ~2.4x faster (#835)
- Clear downloaded blob blocks from corestore after successful download using `core.clear()` + `core.compact()` to reclaim disk space — prevents the `registry-corestore` folder from growing indefinitely (#835)
- Switch stream cleanup from `'close'` to `'end'` event so corestore cleanup triggers automatically when the consumer finishes reading, without requiring explicit `stream.destroy()` (#835)

## [0.2.0]

Release Date: 2026-02-26

### ✨ Features

- Add `downloadBlob(blobBinding, options)` method for direct blob download without metadata core sync — bypasses ~4s swarm discovery when blob coordinates are already known (#556)
- Split `_open()` into fast network init and background metadata connection for improved startup latency (#556)

### 🔧 Changed

- `_getBlobsCore` now accepts z-base-32 encoded keys via `IdEnc.decode` in addition to hex and Buffer inputs (#556)

## [0.1.8]

Release Date: 2026-02-25

### 🐛 Fixed

- Fix Pear app crash (`MODULE_NOT_FOUND: Cannot find module 'os'`) by replacing npm aliases with `#`-prefixed subpath imports for cross-runtime Bare/Node.js compatibility (#446)
- Update stale `DEFAULT_REGISTRY_CORE_KEY` to current production registry (#446)

## [0.1.6]

Release Date: 2026-02-17

### ✨ Features

- Download resume support: interrupted model downloads can now be resumed instead of restarting from scratch (#387)

### 🔧 Changed

- Added NOTICE file and updated license metadata for sub-package compliance (#394)

### 🐛 Fixed

- Added missing `@qvac/error` devDependency to `@qvac/registry-server`, fixing CI integration test failures (#405)

## [0.1.5]

Release Date: 2026-02-14

### 🔧 Changed

- Upgraded Bare ecosystem dependencies:
  - `bare-fs`: ^2.1.5 → ^4.5.2
  - `bare-os`: ^2.2.0 → ^3.6.2
  - `bare-process`: ^1.3.0 → ^4.2.2
  - `corestore`: ^6.18.4 → ^7.4.5

## [0.1.4]

Release Date: 2026-02-13

### ✨ Features

- Read-only QVAC Registry client for model discovery via Hyperswarm
- `findBy()` method for unified model queries with filters (`name`, `engine`, `quantization`, `includeDeprecated`)
- Model metadata retrieval from the distributed registry
- Automatic peer discovery and replication via Hyperswarm
- Compatible with Bare and Node.js runtimes
