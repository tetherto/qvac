# Model cache

The public cache and lifecycle operations are implemented by the API, handler,
schema, and runtime modules under `src/`. `@qvac/sdk` exposes corresponding client
operations over its worker transport.

- Treat model descriptors and normalized source identifiers as identities, not only
  raw URLs.
- Preserve download deduplication and subscriber-aware cancellation when changing
  asset retrieval.
- Keep cache paths within the configured cache root and validate destructive cache
  targets before deleting them.
- Model loading and unloading are explicit lifecycle operations. Do not add implicit
  eviction or teardown without a public contract decision.
- Update schemas, both in-process and SDK transport callers, and focused tests when
  changing a cache-management response.

A GGUF downloaded with its Core ML bundle on macOS or iOS uses the
`sets/<setKey>/` companion-set layout: the GGUF and the `.mlmodelc` directory sit
side by side, with a metadata file that lets a later load reopen the set without
registry access. When that GGUF is the loaded model's primary file,
`clearStorage` removes the whole set, bundle included. A GGUF loaded without a
bundle uses its ordinary single-file cache path.

`@qvac/inference/model-cache-layout` (`getModelCacheLayout`) publishes where the
cache keeps a registry model, without fs access. The loader takes its layout
rules from the same module, `src/utils/cache/layout.ts`.

The current schemas and handlers are authoritative for supported fields and model
types. Do not maintain a second field inventory here.

## Storage layout

Model files are shared by every app on a machine. Everything else an app keeps
is its own:

```text
<home>/.qvac/models/                model files, shared by every app
<home>/.qvac/apps/<app>/            per app: links to its models, KV caches
<home>/.qvac/apps/<app>/run/<n>/    per running process: registry and Hyperdrive stores
```

- **App name.** `appName` in the config names the app. The SDK defaults it to
  the package name on Node and Electron, the entry script on Python and the jar
  or main class on desktop Kotlin; `QVAC_APP_NAME` overrides that default, which
  is how tools such as `qvac-sdk serve` set their own. Without one it is `default`.
  A lowercase package name is its own folder and `@scope/name` is stored as
  `scope+name`; any other name gets a readable prefix and a hash of the name,
  so names differing only in case or punctuation stay apart. Apps with the
  same name share one set of links and KV caches, so set `appName` when the
  default is the launcher rather than the app, such as `uvicorn`,
  `ipykernel_launcher` or `MainKt`. The name never decides whether an app
  starts.
- **Run folders.** Each process takes the lowest `run/<n>` no other process
  holds, with an OS lock the OS frees when the process exits, so an app with one
  process returns to the same folder and stores on every start. The registry
  store sits there and stays open until the engine closes, so no process waits
  on another's registry work. A paused registry or Hyperdrive download resumes
  from the store that started it. Scene packs a crashed process left in its run
  folder are cleared when the next process takes it.
- **Links.** Downloading or loading a model hard links its files into
  `apps/<app>/models/` at the same relative paths, and the model loads through
  the link. A shard, companion-set or legacy ONNX folder is linked file by file,
  so addons still find the files side by side. With a custom `cacheDirectory`,
  or a `models/` folder mounted or linked from another disk, the links sit
  inside it, in `.apps/<app>/models/`, on the same disk. On a
  filesystem without hard links each app copies the files instead. If an older
  SDK removes a shared file this app still links, the next resolve puts the
  shared name back from the link.
- **Removal.** `deleteCache({ modelSrc })`, `unloadModel({ clearStorage: true })`
  and the cleanup share one removal path: it drops this app's link, then removes
  each shared file whose only remaining name is its shared one. The OS keeps the
  link count, so it survives crashes. A model any process of the app has loaded
  is never removed: a load holds a shared lock under `apps/<app>/in-use/` until
  the model leaves memory, and a removal needs that lock exclusively.
- **Cleanup.** `cleanupStorage()` lists every app with the models it links and
  when it last ran. It can remove one app's links, KV caches and stores, a model for every
  app, or partial downloads nobody is writing. A running app is skipped unless
  `force` is set, and a loaded model always stays. `qvac-sdk storage` (from `@qvac/sdk-tools`) wraps it.
  Every process holds a shared lock, `models/.locks/cleanup.lock`, while it
  resolves a model, since a downloaded file has no link until it is linked; the
  cleanup needs that lock exclusively and skips with `downloading` otherwise.
  An app's processes likewise hold `apps/.locks/<app>.lock` while they run, and
  removing the app needs it exclusively, so the app cannot start halfway
  through. An app records the custom `cacheDirectory` folders it used, and
  removing it clears its links in each.
- **Older SDKs.** Apps on SDK 0.22–0.24 keep using `models/` as before and hold
  no links. An app on this SDK links an existing file on first use, so nothing
  is migrated, but a removal from a new app can take a file an older app still
  uses, which it then downloads again. Their registry store and KV caches stay
  directly under `<home>/.qvac`, in `registry-corestore/`, `corestore/`,
  `kv-cache/` and `kv-cache-dir-ids/`. An app on this SDK starts with empty KV
  caches and does not read or remove those folders; delete them by hand once no
  older app is left.

## Shared models directory

Downloads into the shared folder are coordinated between processes:

- A download writes to `<file>.part` beside its final path and is renamed into
  place only after its size and checksum checks pass. A file at a model path is a
  complete download, and a `.part` file is never read as a cached model. HTTP
  downloads resume from the `.part` file; registry and Hyperdrive downloads
  rewrite it from the blocks they already stored.
- Each download holds an OS file lock under `<models directory>/.locks/`, named
  after the cache resource it writes: the registry path for registry downloads,
  the source for HTTP and Hyperdrive. A process asking for the same model waits,
  then finds the model through its normal cache check. The OS releases the lock
  when the holder exits. Cancelling while waiting deletes nothing. A process
  that can write no folder and no `.part` file in the models directory takes no
  lock, so a read-only cache still loads its models. Any other process whose
  lock cannot be created fails instead of running unlocked, so every process
  sharing a models directory needs write access to `.locks/`.
- Cache checks never delete a mismatched file; the download that follows
  replaces it, and a link to the old copy is rebuilt on its next use. Cancelling
  with `clearCache` deletes only the partial file, or the shard or companion-set
  directory, that the cancelled download was writing while it held the lock.
- `deleteCache` for a registry model takes the same locks without waiting for
  other processes. It is refused while another process downloads the model or a
  model sharing its files, and downloads in other processes wait while it
  deletes. A download this process cancelled keeps its lock until its cleanup
  ends, so `deleteCache` waits up to 10 seconds for it.

## Integrity verification reuse

Registry and Hyperdrive artifact checks reuse SHA-256 digests within the engine
process, including companion files and shards. Reuse requires an unchanged
absolute path, device, inode, size, modification time, and change time. Missing,
modified, truncated, or replaced files invalidate reuse; every check still compares
against the requested checksum. When usable identity metadata is available,
verification rejects files whose metadata changes during hashing. Filesystems
without usable identity metadata are always hashed. Moving a verified `.part`
file into place keeps its digest when the file is unchanged since it was hashed,
because the rename itself can update the change time.
The digest cache is bounded and is not persisted: the first verification after a
process restart reads the file again. Linking or unlinking a model, by any app,
changes its change time, so a running app hashes it again on its next load. HTTP cache freshness behavior is unchanged.
This detects filesystem-visible changes; detecting silent corruption that leaves
all file metadata unchanged requires a fresh hash (for example after restart).
