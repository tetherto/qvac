# @qvac/rag

Embedded ingestion and retrieval for QVAC apps. `@qvac/rag` stores document chunks and their embeddings in HyperDB and answers scoped vector searches over them. It runs on Bare and Node, and does not depend on `@qvac/sdk` or `@qvac/inference`.

It ingests text, pre-chunked text or chunks with precomputed embeddings. Text is chunked with [`rag-extract/chunk`](https://github.com/tetherto/rag-extract) and embedded through an embeddings port you supply. Search uses a TurboVec index per namespace when `@qvac/turbovec-ggml` is installed, or an index the host supplies, and an exact scan of HyperDB otherwise.

## Installation

```bash
npm install @qvac/rag corestore
```

On runtimes without Node-style `crypto` (browser, React Native), install a polyfill such as `crypto-browserify` that provides `createHash` and either `randomBytes` or `getRandomValues`. Randomness is needed to create a namespace and on the first write to a namespace created by 0.10.0 or earlier.

For indexed search on Bare, also install the optional peer:

```bash
npm install @qvac/turbovec-ggml
```

TurboVec's binding only loads under Bare. On Node, pass an index through `index.provider` for indexed search.

## Usage

```ts
import Corestore from 'corestore'
import { createRag } from '@qvac/rag'

const rag = createRag({
  corestore: new Corestore('./rag-storage'),
  index: { dir: './rag-index' }
})
await rag.ready()

const { spaceId } = await rag.createNamespace({
  name: 'handbook',
  space: {
    model: 'embeddinggemma-300m',
    revision: 'q8_0',
    dimensions: 768,
    metric: 'cosine',
    normalized: true,
    documentEncoding: 'title: none | text: ',
    queryEncoding: 'task: search result | query: ',
    preprocessing: 'none'
  }
})

await rag.ingest({
  namespace: 'handbook',
  documents: [
    {
      id: 'leave-policy',
      metadata: { title: 'Leave policy' },
      chunks: [{ content: 'Employees get 25 days…', embedding: vector, spaceId }]
    }
  ]
})

const hits = await rag.search({
  scope: { namespace: 'handbook', documentIds: ['leave-policy'] },
  vector: queryVector,
  spaceId,
  k: 5
})

await rag.close()
```

With an embeddings port, ingest and search take text instead of vectors:

```ts
const rag = createRag({ corestore, embeddings: port }) // port.space is the namespace's space

await rag.ingest(
  { namespace: 'handbook', documents: [{ id: 'leave-policy', text: policyText }] },
  { signal, onProgress: ({ stage, done, total }) => console.log(stage, done, total) }
)
const hits = await rag.search({
  scope: { namespace: 'handbook' },
  query: 'How many leave days?',
  k: 5
})
```

See [`examples/quickstart.ts`](examples/quickstart.ts) for a runnable version.

## API

Every function, option, default, return value and error is in the [API reference](https://docs.qvac.tether.io/rag/api), generated from the source code of this package. Your editor shows the same texts.

## Behavior

What the reference of a single function doesn't say.

### Index and snapshots

- On open, a namespace's index loads its snapshot if it matches the namespace's revision, replays the batches committed since if it is behind, and is rebuilt from the stored chunks otherwise.
- Snapshots go under `<index.dir>/<core key>/`. Files there that follow the snapshot naming but aren't the namespace's current snapshot, such as the temp file of a killed write, are deleted when the index opens, after each snapshot, and by `dropNamespace`. Other files are left alone.
- `ready()` loads `@qvac/turbovec-ggml` and the file system before it resolves, so a host that blocks module loading after startup keeps its index and snapshots.
- `onSnapshotError` is called once per run of failures, and a snapshot written successfully re-arms it. A RAG that opens on a directory whose snapshots are already failing is told during `ready()`.
- If the host closes the Corestore before the RAG, writes fail with `DB_OPERATION_FAILED` and `close()` still resolves.

### Index providers

`index.provider` replaces TurboVec, so a host can search through an index it already runs, for example one in a worker.

- RAGs on one core share an index per namespace only when they share the provider object and `dir`.
- Without `searchFiltered`, a search scoped to `documentIds` asks `search` for more rows and keeps the allowed ones, doubling until it has enough. Each fetch costs results for rows outside the scope, which matters for a provider behind a process boundary. Once a fetch would pass an eighth of the index, the exact scan of the scope answers instead.
- A snapshot directory serves one provider and `fs` per core. Once the last RAG on the core using a `dir` closes, its indexes are snapshotted and released, so a later RAG can use the directory with another provider or `fs`. Snapshot files carry no provider name, so across processes give each provider its own `dir`.

### Vector encoding

`f16` halves the vector bytes (see [Disk](#disk)). Scores come from the rounded values: on synthetic 768-dimension sets, scores moved by 2e-6 to 6e-6 on average and at most 3e-5, the top hit never changed, and recall@10 against `f32` was 0.9975–1.0, with the near-tied uniform random set at 0.999.

Embedding components above 65,504 in magnitude fail with `INVALID_INPUT` in an `f16` namespace, and components of 1e16 or more fail in a `turbovec-q4` or `turbovec-q2` one.

### Ingest

- Re-ingesting a document with the same content writes nothing, and its text is not sent to the port. New `chunking` options count as a change, while the `indexedAt` timestamp in `rag-extract`'s chunk metadata does not. An `indexedAt` key in any other chunk metadata is compared like every other field.
- In an `f16` namespace, vectors are rounded before they are compared, so re-ingesting the same float32 input is still `unchanged`.
- There is no content deduplication. Identical text in two documents is stored and returned twice.
- A deleted document's last generation is kept, so a `generation` read before the delete never matches a document ingested later with the same ID.

### Search

- With the index, candidates come from TurboVec and are rescored exactly. With `perDocument`, they are fetched in a window that grows until hits outside it could no longer take a seat. Once the next window would reach an eighth of the chunks in scope, or pass 4,096, the exact scan answers instead, so one long document can't leave the result short.
- An aborted search that waits for an index to load or rebuild stops waiting, while the rebuild finishes for later searches.
- A handle from `scoped` fails for a document outside its scope with the same message as for a missing one, so it can't probe for documents it wasn't granted.

To read around a hit, pass its `generation` and start a little before its `ordinal`:

```ts
await rag.readDocument({
  namespace,
  documentId: hit.documentId,
  generation: hit.generation,
  fromOrdinal: Math.max(0, hit.ordinal - 1),
  limit: 3
})
```

### Export and import

```ts
const out = fs.createWriteStream('handbook.qvragx')
for await (const bytes of rag.exportNamespace({ namespace: 'handbook' })) out.write(bytes)
```

- A `QVRAGX1` stream has a header with the full embedding space, its `spaceId` and the namespace's lineage, then each document with its chunks, then the delete records, then a trailer with counts. Each document and delete record carries a hash over its ID and generation. An `f32` namespace exports format 1 and an `f16` namespace format 2, which names the encoding in the header.
- A slow consumer slows the export, and memory stays flat whatever the namespace size. An import holds one document's chunks at a time.
- Two namespaces with different lineages are never merged. To combine them, `ingest` the exported chunks with their vectors and `spaceId`, which gives them fresh generations. A namespace without documents takes the export's lineage, and its own delete records are removed.
- A missing namespace is created, and an empty one takes the lineage, in the same batch as the first document or delete record, so an import that fails or is cancelled before then leaves nothing behind. An export with neither creates the namespace once its trailer is read. If an ingest commits into an empty namespace before the import's first write, the import fails with `IMPORT_LINEAGE_MISMATCH`.
- Delete records are kept on import, so importing an older export later can't bring a document back.
- Each document is checked before it commits: contiguous ordinals, the size of its vectors, finite components, its content hash, its ID and generation, and the input limits of `ingest`. Exports from 0.11.0 carry no ID checks and import without them. A document is never committed in part.
- An export taken before `dropNamespace` can still be imported, and restores the documents with their lineage.

### Compaction

The store is an append-only log, so re-ingesting or deleting a document leaves its old blocks on disk until `compact` clears them.

- Clearing the blocks does not shrink the files: RocksDB can't drop them while the open database can still read them. `compact({ storage: true })` returns the space when the last RAG on the store closes, and needs free disk for the files it rewrites.
- A Corestore wrapper that doesn't expose its storage keeps its size.
- If the storage compaction fails, the next `compact({ storage: true })` retries it.
- A compacted store can't be replicated because Hypercore drops the hashes a peer needs to verify the blocks next to a cleared one. `exportNamespace` and `importNamespace` are unaffected.

## Memory

Process RSS and search latency for one namespace of 100,000 chunks × 768 dimensions with `q8` storage, measured with `scripts/bench-index.ts` on an M-series Mac (k = 10, 50 searches):

| Open path                           | RSS after searches | Peak RSS     | Open + first search | Search p50 / p95 |
| ----------------------------------- | ------------------ | ------------ | ------------------- | ---------------- |
| Cold open from a snapshot           | ~290 MiB           | ~320 MiB     | 150–170 ms          | 21 / 26–29 ms    |
| Rebuild from HyperDB (no snapshot)  | 610–775 MiB        | 985–1020 MiB | 2.4–2.6 s           | 21–23 / 24–31 ms |
| Scan, without `@qvac/turbovec-ggml` | 725–770 MiB        | 775–785 MiB  | ~2.1 s              | 1.3 / 1.4–1.5 s  |

Budget about 1 GiB for the first open of a namespace without a snapshot and about 320 MiB once a snapshot exists. Pass `index.dir` so later opens load the snapshot.

Replacing a document leaves its old rows in the index until it is compacted, which happens once removed rows reach a quarter of the live ones. Re-ingesting all of 20,000 × 768 `q8` chunks with new vectors 20 times in one process ends at about 630 MiB RSS (710 MiB peak), against 1.3 GiB without compaction.

To reproduce:

```bash
npm run build
bare scripts/bench-index.ts ingest  /tmp/rag-bench --chunks 100000 --dims 768 --storage q8
bare scripts/bench-index.ts rebuild /tmp/rag-bench
bare scripts/bench-index.ts cold    /tmp/rag-bench
bare scripts/bench-index.ts scan    /tmp/rag-bench
bare scripts/bench-index.ts ingest  /tmp/rag-replace --chunks 20000 --dims 768 --storage q8
bare scripts/bench-index.ts replace /tmp/rag-replace --rounds 20
```

Each phase runs in its own process and prints its RSS, peak RSS and search latency as JSON.

Export and import of the same namespace, measured with `scripts/bench-transfer.ts` (no index directory):

| Chunks × 768 | Stream  | Export time / peak RSS / peak JS heap | Import time / peak RSS / peak JS heap |
| ------------ | ------- | ------------------------------------- | ------------------------------------- |
| 20,000       | 60 MiB  | 0.4 s / ~250 MiB / ~33 MiB            | 1.0 s / ~260 MiB / ~43 MiB            |
| 100,000      | 300 MiB | 1.7–2.0 s / 600–650 MiB / ~75 MiB     | 5.1–5.2 s / ~435 MiB / ~60 MiB        |

The stream itself holds one frame on export and one document on import; the JS heap stays far below the stream size. Most of the RSS is the database's read and write caches, as with the scan. Import peaks below the ~470 MiB that ingesting the same 100,000 chunks takes.

```bash
bare scripts/bench-index.ts ingest    /tmp/rag-bench --chunks 100000 --dims 768
bare scripts/bench-transfer.ts export /tmp/rag-bench
bare scripts/bench-transfer.ts import /tmp/rag-bench
```

## Disk

On-disk size of one namespace of 10,400 chunks × 768 dimensions with 1,000 bytes of text per chunk and the default `q8` index, measured with `scripts/bench-disk.ts` after a reopen (MB = 10^6 bytes):

| Component                                  | `f32` vectors | `f16` vectors |
| ------------------------------------------ | ------------- | ------------- |
| Vectors                                    | 31.9 MB       | 16.0 MB       |
| Chunk text                                 | 10.4 MB       | 10.4 MB       |
| Keys, other fields and rows, Hyperbee tree | 3.3 MB        | 3.3 MB        |
| Hypercore and RocksDB storage              | 3.7 MB        | 3.3 MB        |
| **Store**                                  | **49.3 MB**   | **33.0 MB**   |
| `q8` index snapshot (`index.dir`)          | 8.1 MB        | 8.1 MB        |
| **Total**                                  | **57.4 MB**   | **41.1 MB**   |

Nothing is compressed. Without `index.dir` there is no snapshot, at the cost of a rebuild on every open (see [Memory](#memory)). An `f32` index snapshot takes 32.0 MB instead of 8.1 MB. Right after `close()` the store can read about 5 MB larger until RocksDB flushes its write-ahead log on the next open.

```bash
npm run build
bare scripts/bench-disk.ts /tmp/rag-disk --chunks 10400 --dims 768 --encoding f16
bare scripts/bench-f16.ts  /tmp/rag-f16 --clusters 200 --noise 0.05   # recall@10 and score change against f32
```

Replaced and deleted documents stay on disk until [`compact({ storage: true })`](#compaction). The same 10,400 chunks as 104 documents, each replaced five times, measured with `scripts/bench-compact.ts` on Hypercore 11.41 after a reopen:

| Store                         | `f32` vectors | `f16` vectors |
| ----------------------------- | ------------- | ------------- |
| Live content only             | 46.7 MB       | 30.4 MB       |
| Every document replaced 5×    | 296.2 MB      | 198.1 MB      |
| After `compact` and `close()` | 48.7 MB       | 32.4 MB       |

`compact` took about 8 s for the 230,000 blocks those writes left and the close about 0.2 s; the process peaked at about 600 MB RSS. On Hypercore before 11.39.6 it took about 5 s and left 70.0 MB and 53.6 MB: those versions keep the hashes of the blocks inside a cleared run.

```bash
bare scripts/bench-compact.ts /tmp/rag-compact --chunks 10400 --dims 768 --replaces 5 --encoding f16
```

## Errors

Every error is a `QvacErrorRAG` with a code from `ERR_CODES`, importable from `@qvac/rag` or `@qvac/rag/errors`. Corestore and HyperDB failures, including `ready()` on storage another process holds, surface as `DB_OPERATION_FAILED` with the original error as `cause`. An index that can't be built or searched is never an error: that namespace's searches scan until the RAG is reopened, and `indexStatus` and `onIndexFallback` say why.

## Development

```bash
npm run build:hyperdb-spec   # regenerate src/db/hyperspec after a schema change
npm run typecheck
npm run lint
npm run test:unit                      # index tests need @qvac/turbovec-ggml to load
bare scripts/bench-index.ts --help     # index RAM and open-time benchmark, not run in CI
bare scripts/bench-transfer.ts --help  # export/import time and RAM, not run in CI
bare scripts/bench-disk.ts --help      # on-disk size by component, not run in CI
bare scripts/bench-compact.ts --help   # store size before and after compact(), not run in CI
bare scripts/bench-f16.ts --help       # f16 recall and score change, not run in CI
```

## License

Apache-2.0
