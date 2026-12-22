# @qvac/registry-client v0.9.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/registry-client/v/0.9.0

This release makes the client lighter on constrained networks and clearer when the disk fills up. It caps the number of swarm connections by default, so joining the registry no longer opens hundreds of UDP NAT mappings on a phone hotspot. A full disk during a download now fails at once with its own error code instead of being retried as a network timeout.

---

## ✨ Features

### `swarm` option (#6408)

`QVACRegistryClient` takes an optional `swarm` object to override the new connection limits:

```js
const client = new QVACRegistryClient({
  registryCoreKey,
  swarm: { maxPeers: 16 } // maxParallel and dhtConcurrency keep 3 and 3
})
```

| Field            | Default | Meaning                                    |
| ---------------- | ------- | ------------------------------------------ |
| `maxPeers`       | `8`     | Most peers to stay connected to            |
| `maxParallel`    | `3`     | Most peer connections attempted at once    |
| `dhtConcurrency` | `3`     | Most DHT queries in flight during a lookup |

Each value must be a positive integer, and other keys are rejected (#6428); otherwise the constructor throws `QvacErrorRegistryClient` with code 19004 (`INVALID_SWARM_OPTIONS`).

### `STORAGE_FULL` error (#6407)

When the disk fills during a download, the client rejects with code 19005 (`STORAGE_FULL`). The download is not retried, and the partial `outputFile` it opened is removed. A full disk during the first sync of a blob core or the registry gets the same error (#6428).

```js
try {
  await client.downloadModel(path, source, { outputFile })
} catch (err) {
  if (err.code === 19005) {
    // STORAGE_FULL: free up disk space, then retry
  }
}
```

### Error exports (#6428)

`QvacErrorRegistryClient` and `ERR_CODES` are importable, with types:

```js
const { QvacErrorRegistryClient, ERR_CODES } = require('@qvac/registry-client/utils/error')
```

## 🔧 Changed

### Fewer swarm connections by default (#6408)

Without a `swarm` option the client now uses `maxPeers` 8 and DHT concurrency 3, down from Hyperswarm's 64 and 10. In testing this cut NAT mappings on join from about 600 to 270–410, with the same download throughput. Blob cores aren't announced, so blob data only comes from peers already connected: a download that gets none of its blob at the cap lifts the cap to the peers found, up to 64, until it ends, and a file download gets one extra attempt.

### Dependencies (#5800, #6408)

- `hyperswarm` `^4.14.0` → `^4.17.2`, picking up upstream UDX, peer discovery and reconnect fixes.
- `hyperdht` `^6.36.0` added as a direct dependency.

### Stricter arguments and clearer closed-client errors (#6428)

- A call on a closed client throws `FAILED_TO_CONNECT` (19001) with "The client is closed".
- `close()` runs every cleanup step even when one fails, then throws `FAILED_TO_CLOSE` (19002) with the first failure as `cause`.
- `downloadModel` and `downloadBlob` throw when `signal` isn't an `AbortSignal`.
- `maxRetries` below 1 or `NaN` runs one attempt; before, zero attempts resolved as if the download had succeeded. `Infinity` retries without limit.

### Node version (#6417)

`package.json` now declares `engines.node` as `^22.21.0 || >=24.9.0`. npm warns on an older Node, and refuses to install with `engine-strict`.

## 🐛 Fixed

- **Full disk reported as a timeout (#6407).** Hypercore reported a failed write as a `verification-error` and let the block request time out, so the client retried it as a network drop for about 90 s before failing with `REQUEST_TIMEOUT`.
- **Temporary storage left behind (#5519).** A client created without `storage` or `REGISTRY_STORAGE` downloads into a new temp directory. `close()` now removes it; a caller-provided path is untouched.
- **Held-back peers lost after suspend (#6428).** Hyperswarm's `suspend()` drops its connect queue but leaves those peers flagged as queued, so the peers the cap held back never connected again. The client clears the stale flags on `suspend()` and `resume()` until Hyperswarm ships the fix (holepunchto/hyperswarm#238).
- **Full disk during the first sync (#6428).** Hypercore swallows a failed write while updating a core, so a full disk then left the download, or the client's `ready()`, waiting forever.
- **Cleanup after a failed open (#6428).** A client that failed to open, for example with a bad registry key, left its swarm, corestore and temp storage behind, and the failure could surface as an unhandled rejection.
- **CLI exits (#6428).** `get` and `download` exited without closing the client, leaking its temp storage; `download` without `--output` now fails before connecting.
- **Rejecting before the file closed (#5689).** A failed or cancelled file download now waits for its write stream to close before rejecting, so a caller holding a file lock can release it as soon as the download settles.
