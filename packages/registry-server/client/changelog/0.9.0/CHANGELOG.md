# Changelog v0.9.0

Release Date: 2026-12-21

## ✨ Features

- `QVACRegistryClient` takes a `swarm` option with `maxPeers`, `maxParallel` and `dhtConcurrency`. A field you leave out keeps its default; a value that isn't a positive integer throws `INVALID_SWARM_OPTIONS` (19004) (#6408).
- A full disk during a download rejects with `STORAGE_FULL` (19005). It is not retried, and the partial `outputFile` is removed (#6407).
- `@qvac/registry-client/utils/error` exports `QvacErrorRegistryClient` and `ERR_CODES`, with types (#6428).

## 🔧 Changed

- The client now connects to at most 8 peers and runs 3 DHT queries at once, down from Hyperswarm's 64 and 10, so joining the registry no longer opens hundreds of UDP NAT mappings. A download that gets no blob data at the cap lifts it until the download ends (#6408).
- Bump `hyperswarm` from `^4.14.0` to `^4.17.2` and add `hyperdht` `^6.36.0` (#5800, #6408).
- `engines.node` is now `^22.21.0 || >=24.9.0` (#6417).
- The `swarm` option rejects unknown keys with `INVALID_SWARM_OPTIONS` (19004) (#6428).
- A call on a closed client throws `FAILED_TO_CONNECT` (19001). `close()` runs every cleanup step and throws `FAILED_TO_CLOSE` (19002) with the first failure as `cause` (#6428).
- `downloadModel` and `downloadBlob` reject a `signal` that isn't an `AbortSignal` (#6428).
- `maxRetries` below 1 or `NaN` runs one attempt instead of none; `Infinity` retries without limit (#6428).

## 🐛 Fixed

- A full disk was reported as `REQUEST_TIMEOUT` and retried for about 90 s (#6407).
- `close()` removes the temporary storage directory the client created when no `storage` or `REGISTRY_STORAGE` was given (#5519).
- A failed or cancelled file download waits for its file to close before rejecting, so a caller can release a file lock as soon as it settles (#5689).
- After `suspend()` and `resume()`, peers the cap held back never connected (#6428).
- A full disk during the first sync of a blob core or the registry left the download or `ready()` waiting; it now rejects with `STORAGE_FULL` (#6428).
- A failed open, such as a bad registry key, left the swarm, the corestore and the temp storage behind (#6428).
- The CLI's `get` and `download` exited without closing the client (#6428).
