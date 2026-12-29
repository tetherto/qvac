# @qvac/registry-client

Read-only client library for querying the QVAC Registry. It replicates the registry HyperDB via Hyperswarm and provides APIs for searching and retrieving model information.

## Features

- Establishes replication connection to the QVAC Registry swarm.
- Supports querying specific models by path, engine, name, and quantization.
- Downloads actual model files from Hyperblobs cores via blind peers.
- Provides indexed search methods for efficient lookups.
- Graceful disconnection from the swarm.

## Installation

```bash
npm install @qvac/registry-client
```

Ensure the registry core key is available via environment variables or provided via options.

## Usage

### Basic Example

```javascript
'use strict'
const { QVACRegistryClient } = require('@qvac/registry-client')

async function main() {
  const client = new QVACRegistryClient({
    registryCoreKey: process.env.QVAC_REGISTRY_CORE_KEY
  })

  const models = await client.findModels({})
  console.log('All models:', models)

  if (models.length > 0) {
    const model = await client.getModel(models[0].path, models[0].source)
    console.log('Model:', model)
  }

  await client.close()
}
main().catch(console.error)
```

### Available Methods

#### Lifecycle

- `ready()`: Initialize client and connect to registry. Triggered from constructor asynchronously.
- `close()`: Close connection to registry and corestore.

#### Metadata Queries

- `getModel(path, source)`: Retrieves a specific model's metadata by path and source.
- `findModels(query)`: General search with filters. Supports path prefix queries for finding model shards.
- `findModelsByEngine(query)`: Searches models by engine (indexed).
- `findModelsByName(query)`: Searches models by name (indexed).
- `findModelsByQuantization(query)`: Searches models by quantization (indexed).

Query format for range queries:

```javascript
// Exact match
const models = await client.findModelsByEngine({
  gte: { engine: '@qvac/transcription-whispercpp' },
  lte: { engine: '@qvac/transcription-whispercpp' }
})

// Prefix match (all models with path starting with 'hf/')
const hfModels = await client.findModels({
  gte: { path: 'hf/' },
  lte: { path: 'hf/\uffff' }
})
```

#### File Downloads

- `downloadModel(path, source, options)`: Downloads actual model file from Hyperblobs cores.
  - `path`: Registry path of the model (e.g., 'hf/model.gguf')
  - `source`: Source identifier (e.g., 'hf')
  - `options`:
    - `timeout`: Download timeout in ms (default: 30000)
    - `outputFile`: Optional file path to save directly to disk
    - `maxRetries`: With `outputFile`, the most attempts for a download that times out, including the first (default: 3, also when `null`; `Infinity` retries until it succeeds; any other value that doesn't convert to a number of at least 1 means one attempt). A timed-out attempt that lifts the peer cap (see `swarm.maxPeers`) gets one more
    - `onProgress`: Callback `({ downloaded, total, cachedBlocks, totalBlocks }) => void`
    - `signal`: `AbortSignal` for cancellation
    - `linear`: With `outputFile`, `true` downloads blocks from the start of the file to its end (default: `false`, random order), so the file is written and hashed as they arrive. `artifact.sha256` is the digest of the written bytes; compare it with the registry's. If the registry has a `sha256` for the model, blocks also leave the corestore every 64 MB (not while the blob is seeded), and the next download with the same file name continues the partial `outputFile`, which stays after a failure or a full disk. A cancel that clears blocks deletes it. Only the file name is compared, not the folder: while a partial file is kept, do not pass an `outputFile` in another folder where a different file has that name, because a cancel can delete that file
    - `clearBlocksOnCancel`: `boolean` or `() => boolean`, read when `signal` aborts (default: `true`). Applies with `outputFile`: pass `false` to keep a cancelled download's blocks in the corestore, so the next download of the same model resumes from them. A failed download always keeps its blocks; a successful one drops them once the file is written, unless `keepBlocks` is set. Reclaim kept blocks with `clearBlob`. Without `outputFile`, destroying `artifact.stream` drops the blocks, unless `keepBlocks` is set or the blob is seeded
    - `keepBlocks`: `boolean` (default: `false`). Keep the blocks in the corestore after a successful download instead of dropping them, so the blob can be seeded. With `linear`, blocks then stay while the file is written, and an interrupted download writes its file again from the stored blocks. Nothing is announced or uploaded because of this option alone (see [Seeding](#seeding))
  - Returns: `{ model: QVACModelEntry, artifact: QVACDownloadedArtifact }`
    - If `outputFile` provided: `artifact = { path: '/path/to/file' }`
    - Otherwise: `artifact = { stream: ReadableStream }`

Example - Download to file:

```javascript
const result = await client.downloadModel('hf/ggml-tiny.bin', 'hf', {
  outputFile: './downloaded/whisper-tiny.ggml',
  timeout: 60000
})
console.log('Downloaded to:', result.artifact.path)
console.log('Model metadata:', result.model)
```

Example - Download as stream:

```javascript
const result = await client.downloadModel('hf/ggml-tiny.bin', 'hf')
const fs = require('fs')
result.artifact.stream.pipe(fs.createWriteStream('./model.ggml'))
```

#### Direct Blob Download

- `downloadBlob(blobBinding, options)`: Downloads a blob directly using known blob coordinates, bypassing the metadata core lookup. Useful when `coreKey`, `blockOffset`, `blockLength`, and `byteLength` are already known (e.g., from a previous query or generated model constants).
  - `blobBinding`: `{ coreKey, blockOffset, blockLength, byteOffset, byteLength }` — `coreKey` accepts Buffer, hex, or z-base-32 strings
  - `options`:
    - `timeout`: Download timeout in ms (default: 30000)
    - `outputFile`: Optional file path to save directly to disk
    - `maxRetries`: With `outputFile`, the most attempts for a download that times out, including the first (default: 3, also when `null`; `Infinity` retries until it succeeds; any other value that doesn't convert to a number of at least 1 means one attempt). A timed-out attempt that lifts the peer cap (see `swarm.maxPeers`) gets one more
    - `onProgress`: Callback `({ downloaded, total, cachedBlocks, totalBlocks }) => void`
    - `signal`: `AbortSignal` for cancellation
    - `linear`: Same as for `downloadModel`; needs `blobBinding.sha256` to continue a partial file
    - `clearBlocksOnCancel`: Same as for `downloadModel`
    - `keepBlocks`: Same as for `downloadModel`
  - Returns: `{ artifact: { path, totalSize } | { stream, totalSize } }`

This method only waits for the network layer (Corestore + Hyperswarm) — it does not wait for the metadata core to sync, making it faster for known blob coordinates.

```javascript
const result = await client.downloadBlob(
  {
    coreKey: 'ey46cahego89xox118uhyryakz47bcs8bbxu97tnnpmuwmgi5wmo',
    blockOffset: 0,
    blockLength: 665,
    byteOffset: 0,
    byteLength: 43537433
  },
  {
    outputFile: './downloaded/ggml-tiny-q8_0.bin',
    timeout: 60000
  }
)
console.log('Downloaded to:', result.artifact.path)
```

- `clearBlob(blobBinding)`: Deletes a blob's cached blocks from the corestore, such as those a cancelled or failed download kept for resume. Takes `{ coreKey, blockOffset, blockLength }`; works offline. Rejects with `BLOB_SEEDED` when the range touches a seeded blob.

#### Seeding

By default the client only downloads: it joins the swarm as a client and drops a blob's blocks once the file is written. Seeding lets a device give a blob back to other devices. It takes two explicit steps, keeping the blocks and announcing them, and it uses about as much extra disk as the blob's size.

- `seedBlob(blobBinding)`: Announces the blob as a server and serves its blocks to peers that ask. Every block must already be in the corestore, otherwise it rejects with `BLOB_BLOCKS_MISSING`. Calling it again for a seeded blob does nothing; `seedBlob` and `unseedBlob` reject a `blockLength` other than the seeded one with `INVALID_BLOB_BINDING`, and `seedBlob` rejects a range that overlaps another seeded blob the same way. Resolves once the announcement has been attempted; an offline device stays registered and announces when the network returns.
- `unseedBlob(blobBinding, { clearBlocks = true })`: Stops announcing and serving the blob, then deletes its blocks unless `clearBlocks` is `false`. Blocks kept that way can still be fetched by a connected peer while another blob is seeded. Other seeded blobs, including ones on the same core, keep being served. A no-op for a blob that is not seeded, apart from the clear.
- `getSeededBlobs()`: Returns the bindings currently seeded, with `coreKey` as a z-base-32 string and `uploadedBytes`, the bytes of the blob sent to peers since `seedBlob`.
- `pauseSeeding()` / `resumeSeeding()`: Stop and restart announcing and serving every seeded blob. A paused blob stays seeded, so its blocks are kept and resuming downloads nothing. While paused, the device sends no blocks to any peer, over new connections or ones already open, whether the blob is seeded or not; its own downloads go on. A pause also disconnects the peers that dialled in and the seeders this device dialled, except one that a download still running on this device found as a seeder, which stays until that download finishes. `seedingPaused` tells which state the client is in; a blob seeded while paused is announced on resume.
- `client.on('upload', ({ blobBinding, bytes, uploadedBytes }) => {})`: Emitted for every block of a seeded blob sent to a peer.
- `downloadBlobBlocks(blobBinding, options)`: Fetches a blob's blocks into the corestore and keeps them, without writing a file. Use it to seed a blob whose file was downloaded earlier without `keepBlocks`. Takes `timeout` (longest wait for the next block, default: 30000), `maxRetries`, `onProgress`, `signal` and `clearBlocksOnCancel`, as `downloadBlob` does; a cancel that clears also drops blocks stored before the call. A full disk rejects with `STORAGE_FULL`.

```javascript
const client = new QVACRegistryClient({ storage: '/path/to/persistent/storage' })
const model = await client.getModel('hf/ggml-tiny.bin', 'hf')

await client.downloadBlob(model.blobBinding, { outputFile: './ggml-tiny.bin', keepBlocks: true })
await client.seedBlob(model.blobBinding)

console.log(client.getSeededBlobs())

await client.unseedBlob(model.blobBinding)
```

Things to know:

- The client keeps no seed list. After a restart, open the same `storage` and call `seedBlob` again for each blob; nothing is downloaded again. With the default temporary storage the kept blocks are removed on `close()`.
- A seeded blob is announced on a topic of its own, derived from the blob core and the blob's block range, never on the core's topic. Downloads look up both, so a blob stays downloadable from seeders while the registry's peers are unreachable. Clients older than this feature do not look up that topic and only download from the registry's peers.
- A seeder that was offline while the registry added to the blob core serves the blob only to devices that know the core no further than it does. A device that already holds the newer core gets `REQUEST_TIMEOUT` from it, until the seeder has reached a registry peer or a device with the newer blocks.
- A download dials the devices that seed the blob, and they see the downloader's IP address and which blob it asks for. The constructor option `lookupSeeders: false` turns this off; downloads then dial the registry's peers only. On a device that seeds, a peer that dialled in can still serve a download and see which blob it asks for.
- A device holds a read-only replica: peers verify every block against the registry's signature, and nothing a peer sends can change the core.
- Seeding publishes the device's IP address and the fact that it holds the blob to anyone who looks up its topic.
- While a blob is seeded its blocks are never dropped by a download of the same blob, a cancel or `clearBlob`; only `unseedBlob` clears them.
- `keepBlocks` and `downloadBlobBlocks` only stop their own call from dropping the blocks. Until the blob is seeded, another download of it without `keepBlocks`, running at the same time or later, still drops them when it finishes (with `linear`, already while it runs), and `seedBlob` then rejects with `BLOB_BLOCKS_MISSING`.
- A device uploads nothing unless it seeds a blob and seeding is not paused. While it does, replication runs both ways on every connection: a peer that dialled in, or a seeder this device dialled for a download, can fetch any block the device's corestore holds for a core it knows the key of, such as a blob kept with `keepBlocks` but not seeded; `uploadedBytes` counts only the blocks of seeded blobs. Once nothing is seeded, new peers are refused and the peers that dialled in are disconnected, after any download this device is still running has finished (at once with `lookupSeeders: false`). The device keeps listening for connections until `close()`, so a peer that still knows its address can reach it and is then refused.
- At most `maxSeedPeers` peers (constructor option, default 32) are served at once; further peers are refused until one disconnects. A downloader closes its connections to seeders once its downloads have finished. Served peers do not count against `swarm.maxPeers`, which stays the limit on the peers this device dials.
- `unseedBlob` deletes the blocks, but the disk space only returns when the storage engine compacts.
- The pause is not stored, and `uploadedBytes` starts from zero at each `seedBlob`: a client opened again seeds and counts from scratch.

## CLI

The package includes a CLI for querying and downloading models from the registry.

### Install

The package is hosted on npm. Install globally:

```bash
npm install -g @qvac/registry-client
```

Verify installation:

```bash
qvac-registry --help
```

### List models

By default, `list` prints a compact table with path, source, quantization, and params:

```bash
$ qvac-registry list
Found 195 model(s)

PATH	SOURCE	QUANT	PARAMS
BSC-LT/salamandraTA-2B-instruct-GGUF/blob/60046856fcac87c47fb0c706e994e70f01eda62b/salamandrata_2b_inst_q4.gguf	hf	q4	2B
Qwen/Qwen3-8B-GGUF/blob/main/Qwen3-8B-Q4_K_M.gguf	hf	q4_k_m	8B
ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q8_0.bin	hf	q8_0
...
```

Use `--full` for detailed output per model:

```bash
$ qvac-registry list --full
Found 195 model(s)

  Qwen/Qwen3-8B-GGUF/blob/main/Qwen3-8B-Q4_K_M.gguf
    source:       hf
    engine:       @qvac/llm-llamacpp
    quantization: q4_k_m
    params:       8B
    size:         4.68 GB
    license:      Apache-2.0
    sha256:       d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785
...
```

### Filter models

```bash
# By engine
$ qvac-registry list --engine @qvac/transcription-whispercpp

# By quantization
$ qvac-registry list -q q4_k_m

# By name (case-sensitive prefix match on filename)
$ qvac-registry list -n Qwen3

# Combined
$ qvac-registry list -e @qvac/llm-llamacpp -q q4_k_m --full
```

### Get a specific model

```bash
$ qvac-registry get \
    "ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q8_0.bin" hf

  ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q8_0.bin
    source:       hf
    engine:       @qvac/transcription-whispercpp
    quantization: q8_0
    size:         41.52 MB
    license:      MIT
    sha256:       ...
```

### Download a model

```bash
$ qvac-registry download \
    "ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q8_0.bin" hf \
    --output ./ggml-tiny-q8_0.bin
Downloading ... -> /absolute/path/ggml-tiny-q8_0.bin
Download complete: 41.52 MB
```

### Profile download performance

Diagnose slow downloads by collecting UDX network stats, connection info, and hypercore metrics — similar to [hyperdrive-profiler](https://github.com/holepunchto/hyperdrive-profiler) but for registry Hyperblobs:

```bash
$ qvac-registry profile \
    "ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny.bin" hf

--- 5.0s elapsed ---
Network (UDX)
  Bytes received:    42.1MB (8.4MB/s)
  Bytes transmitted: 128kB (25.6kB/s)
  Packets rx/tx:     29034 / 1842
  Packets dropped:   0
Connection
  Firewalled: false
  Blob peers: 2
  Issues:     rto=0 fast-recoveries=0 retransmits=0
Hypercore
  Blob core: 665 / 665 (contiguous / length)
  Hotswaps:  0
...
==================================================
FINAL SUMMARY
==================================================
Download
  Model:     ggerganov/whisper.cpp/resolve/.../ggml-tiny.bin
  Size:      73.5MB (1120 blocks)
  Metadata:  2.15s
  Transfer:  8.72s
  Avg speed: 8.4MB/s
  Total:     10.87s
```

Flags:

```
--interval|-i [seconds]   Stats print interval (default: 5)
--timeout|-t [ms]         Stream read timeout (default: 120000)
```

### JSON output

All commands support `--json` for machine-readable output:

```bash
$ qvac-registry list --engine @qvac/transcription-whispercpp --json | jq '.[0].path'
```

### Global flags

```
--key|-k [key]        Registry core key (overrides QVAC_REGISTRY_CORE_KEY env)
--storage|-s [path]   Client storage path
--verbose|-v          Enable verbose/debug logging
```

## Examples

See the `examples/` folder for complete working examples:

- `example.js`: List models, query by engine/name/quantization, find shards
- `download-model.js`: Download a single model to disk via metadata lookup
- `download-blob.js`: Download a blob directly using known blob coordinates
- `download-all-models.js`: Download all models in the registry
- `profile-download.js`: Profile download performance with network/connection/hypercore stats

Run examples:

```bash
cd client
node examples/example.js
node examples/download-model.js
node examples/download-blob.js
node examples/download-all-models.js
node examples/profile-download.js "model/path"
```

## Configuration

- `storage`: Path for local storage (defaults to temporary directory in `os.tmpdir()`, removed on `close()`, or `REGISTRY_STORAGE` env var if set). Seeding needs a path of your own, so kept blocks outlive the process.
- `registryCoreKey`: z-base-32 or hex string of the hypercore key (defaults to `QVAC_REGISTRY_CORE_KEY` env var).
- `maxSeedPeers`: Most peers served at once while seeding (default: 32). See [Seeding](#seeding).
- `lookupSeeders`: Whether downloads also dial devices that seed the blob (default: `true`). See [Seeding](#seeding).
- `logger`: Logger configuration object
  - `level`: Log level ('debug', 'info', 'warn', 'error')
  - `name`: Logger name for identification
- `swarm`: Hyperswarm limits. The defaults keep the number of UDP NAT mappings low enough for phone hotspots and carrier NATs; raise them for faster downloads on unrestricted networks.
  - `maxPeers`: Most peers to stay connected to (default `8`). A download stalled at this cap (an `outputFile` attempt that times out with no new blocks since the previous timeout, or a stream with nothing after half its `timeout`) lifts it to the number of registry peers found (at most `64`) until that download ends, in case none of the connected peers holds the model. Connections made meanwhile stay open until they close, so after a lift the client can stay connected to up to `64` peers.
  - `maxParallel`: Most peer connections attempted at once (default `3`)
  - `dhtConcurrency`: Most DHT queries in flight during a lookup (default `3`)

### Storage Configuration

By default, the client uses a temporary directory created in `os.tmpdir()` with a unique name. Temporary storage is used for replicating registry metadata and is separate from downloaded model files. `close()` removes it, and a failed `ready()` removes it itself; it stays if closing the corestore fails, and a process that exits without closing the client leaves it behind. If you need persistent storage or want to control the location:

```javascript
const client = new QVACRegistryClient({
  registryCoreKey: process.env.QVAC_REGISTRY_CORE_KEY,
  storage: '/path/to/persistent/storage'
})
```

### Environment Variables

- `QVAC_REGISTRY_CORE_KEY`: Core key for accessing the registry hypercore
- `REGISTRY_STORAGE`: Path for local storage (optional, overrides temporary directory default)

## Error Handling

The client uses custom error codes in the range 19001-20000. Registry errors, including an invalid `swarm` option, are `QvacErrorRegistryClient` instances; invalid download or lookup arguments and cancelled downloads throw a plain `Error`.

### Error Codes

| Code  | Name                  | Description                      | When Thrown                                                                                                                                                                                                                   |
| ----- | --------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19001 | FAILED_TO_CONNECT     | Connection to registry failed    | Missing core key, network issues during initialization, or a call on a closed client, including one closed while a seed, an unseed, a clear or a download was pending (a returned `artifact.stream` fails with its own error) |
| 19002 | FAILED_TO_CLOSE       | Failed to close registry cleanly | Resource cleanup errors during shutdown                                                                                                                                                                                       |
| 19003 | MODEL_NOT_FOUND       | Model not found or invalid       | Model doesn't exist or missing blob binding                                                                                                                                                                                   |
| 19004 | INVALID_SWARM_OPTIONS | Invalid `swarm` option           | `swarm` isn't an object, has an unknown key, or a field isn't a positive integer                                                                                                                                              |
| 19005 | STORAGE_FULL          | Not enough disk space            | The disk filled up during a download; not retried, and a partial `outputFile` is removed, unless `linear` can continue it                                                                                                     |
| 19006 | INVALID_BLOB_BINDING  | Blob binding is malformed        | `seedBlob`, `unseedBlob` or `downloadBlobBlocks` got a binding without a valid `coreKey`, `blockOffset` or `blockLength`, or one whose range does not match the seeded blob                                                   |
| 19007 | BLOB_BLOCKS_MISSING   | Blob is not fully stored         | `seedBlob` called for a blob whose blocks are not all in the corestore, or `downloadBlobBlocks` ended without them                                                                                                            |
| 19008 | BLOB_SEEDED           | Blob is being seeded             | `clearBlob` called for a seeded blob                                                                                                                                                                                          |
| 19009 | INVALID_OPTIONS       | Invalid option                   | `maxSeedPeers` is not a positive integer, `lookupSeeders` is not a boolean, or `downloadBlobBlocks` got options that are not an object or a `signal` that is not an `AbortSignal`                                             |

### Error Handling Example

```javascript
const { QVACRegistryClient } = require('@qvac/registry-client')
const { QvacErrorRegistryClient } = require('@qvac/registry-client/utils/error')

async function handleErrors() {
  const client = new QVACRegistryClient({
    registryCoreKey: process.env.QVAC_REGISTRY_CORE_KEY
  })

  try {
    const model = await client.getModel('hf/model-name.Q4_K_M.gguf', 'hf')
    if (!model) {
      console.log('Model not found')
    } else {
      console.log('Model found:', model)
    }
  } catch (error) {
    if (error instanceof QvacErrorRegistryClient) {
      console.error(`Registry error [${error.code}]:`, error.message)
    } else {
      console.error('Unexpected error:', error)
    }
  } finally {
    await client.close()
  }
}
```

## License

Apache-2.0
