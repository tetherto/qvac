# QVAC Registry Deployment Guide

Production deployment guide for the QVAC Registry multi-writer indexers architecture with blind peer high availability.

For single-writer quickstart, see the [main README](../README.md#quick-start-single-writer).

## Overview

### Architecture Components

```
    ┌──────────────┐
    │  RPC Writer  │
    │              │           ┌─────────────────────────────────────────────┐
    │ add-model    │           │          QVAC Registry Cluster              │
    │ update-model │           ├─────────────────────────────────────────────┤
    │ delete-model │           │                                             │
    └──────┬───────┘           │  ┌─────────┐  ┌─────────┐  ┌─────────┐     │
           │                   │  │ Indexer │  │ Indexer │  │ Indexer │     │
           │                   │  │    1    │◄►│    2    │◄►│    3    │     │
           │  RPC              │  ├─────────┤  ├─────────┤  ├─────────┤     │
           └──────────────────►│  │Autobase │  │Autobase │  │Autobase │     │
                               │  │HyperDB  │  │HyperDB  │  │HyperDB  │     │
                               │  │Blobs    │  │Blobs    │  │Blobs    │     │
                               │  │RPC Srv  │  │RPC Srv  │  │RPC Srv  │     │
                               │  └────┬────┘  └────┬────┘  └────┬────┘     │
                               │       └───────────┬┴───────────┘           │
                               │                   │                        │
                               └───────────────────┼────────────────────────┘
                                                   │
                              . . . . . . . . . . .│. . . . . . . . . . . . .
                                                  DHT
                              . . . . . . . . . . .│. . . . . . . . . . . . .
                                                   │
                       ┌───────────────────────────┼───────────────────────┐
                       │                           │                       │
                       ▼                           ▼                       ▼
             ┌──────────────┐             ┌──────────────┐        ┌──────────────┐
             │  Blind Peer  │             │  Blind Peer  │        │    Client    │
             │   (Mirror)   │             │   (Mirror)   │        │  (Read-only) │
             │              │             │              │        │              │
             │ Replicates + │             │ Replicates + │        │ Replicates   │
             │ announces    │             │ announces    │        │ DB + Blobs   │
             └──────────────┘             └──────────────┘        └──────────────┘
```

**Components:**

- **Autobase** – Linearizes operations from multiple writers into a deterministic log
- **HyperDB** – Queryable metadata store built on top of Autobase
- **Hyperblobs** – Storage for large model artifacts (GGUF files)
- **Hyperswarm** – P2P networking layer using DHT for peer discovery
- **RPC Writers** – Lightweight clients that submit data via RPC (e.g., `add-model`) without running the full indexer stack
- **Blind Peers** – Mirror nodes that replicate and announce data for high availability

### Key Terminology

| Term               | Description                                                           |
| ------------------ | --------------------------------------------------------------------- |
| **Autobase key**   | Identifies the shared log; additional writers bootstrap with this key |
| **Local key**      | Each writer's unique public key (`service.base.local.key`)            |
| **View key**       | Identifies the HyperDB view that clients replicate                    |
| **Discovery key**  | Derived from view key; used for DHT announcements                     |
| **Writer key**     | RPC client keypair for authorized write operations                    |
| **DHT public key** | Hyperswarm identity; blind peers trust this key                       |

### Key Formats

Keys appear in two formats throughout the system:

| Format        | Example               | Usage                                       |
| ------------- | --------------------- | ------------------------------------------- |
| **z-base-32** | `es4n7ty45odd1udf...` | CLI output, blind peer keys, human-readable |
| **hex**       | `a1b2c3d4e5f6...`     | `.env` files, programmatic usage            |

Both formats are interchangeable. The `hypercore-id-encoding` library handles conversion.

## Prerequisites

### System Requirements

- Node.js 22.23.4, 24.22.1 or 26.12.1+ (CVE-2026-111497); run `pm2 update` after upgrading
- `npm install` completed inside `registry-server/`
- `npm run build:spec` executed (generates hyperschema/hyperdb/hyperdispatch artifacts)
- Unique storage directory per writer (`./corestore`, `./store2`, `./store3`, …)

### Network Requirements

The registry uses HyperDHT for peer discovery and UDP hole punching for P2P connectivity.

**Known facts:**

- Connects to public DHT bootstrap nodes (default: `node1.hyperdht.org:49737`, `node2.hyperdht.org:49737`, `node3.hyperdht.org:49737`)
- Uses UDP hole punching – works behind most NATs without explicit port forwarding
- DHT port binding is dynamic by default (can be set with `--port` flag)

**TODO: Document based on production experience:**

- Specific firewall rules for corporate networks
- Bandwidth requirements for model distribution
- Latency considerations for geographically distributed writers

## Multi-Writer Production Setup

### Step 1: Start First Writer (Primary Indexer)

On the primary machine:

```bash
node scripts/bin.js run --storage ./prod-corestore
```

The command prints:

- **Autobase key** (saved to `.env` as `QVAC_AUTOBASE_KEY`)
- **Registry view key** (saved to `.env` as `QVAC_REGISTRY_CORE_KEY`)
- **Registry discovery key**
- **RPC server public key** (z-base-32, needed for blind peer trust)
- **Writer local key** (z-base-32, needed when adding more writers)

The `.env` file is automatically created. Keep the Autobase key safe – it's the only secret required to add writers.

Leave this writer running.

### Step 2: Start Blind Peer(s) for High Availability

On separate machine(s), start blind peer mirrors:

```bash
npm run run-blind-peer -- \
  --storage ./blind-peer-data \
  --max-storage <MB> \
  --trusted <RPC_SERVER_PUBLIC_KEY_FROM_STEP_1>
```

The blind peer prints its public key (z-base-32). Copy this key.

**Trust configuration**: `--trusted` is required and repeatable. The blind peer stores, announces and deletes cores only for trusted keys, and refuses `add-core` from every other peer with the log line `add-core rejected (untrusted peer)`. Pass the RPC server public key of every registry node that runs with `--blind-peers`.

**Storage**: `--max-storage` (MB, default 500000) caps what the blind peer keeps. Past the cap it garbage collects stored cores and never fetches them again. Set it to at least twice the registry blob set (`qvac_registry_total_blob_bytes`) and below the free disk space.

**Metrics**: the blind peer serves Prometheus metrics on `127.0.0.1:9211` (`--metrics-port`, `0` to disable; `--metrics-host` to expose). See [Blind peer alerts](#layer-4-grafana-dashboard).

### Step 3: Authorize Writer RPC Clients

Only allowlisted keys can call the `add-model` RPC.

**Initialize a writer client:**

```bash
node scripts/bin.js init-writer --storage ./writer-storage
```

This command:

1. Creates a deterministic keypair from the storage path
2. Prints the public key (z-base-32 and hex)
3. Appends the hex key to `QVAC_ALLOWED_WRITER_KEYS` in `.env`

**Restart the indexer** for changes to take effect.

For multiple writer clients (e.g., CI jobs):

```bash
QVAC_ALLOWED_WRITER_KEYS=<key1>,<key2>,<key3>
```

**Important**: When calling `add-model`, use the **same storage path**:

```bash
npm run add-model -- <source-url> --storage ./writer-storage
```

### Step 4: Connect Registry to Blind Peers

Stop the first writer (Ctrl+C) and restart with blind peer configuration:

```bash
node scripts/bin.js run \
  --storage ./prod-corestore \
  --blind-peers <BLIND_PEER_KEY_1>,<BLIND_PEER_KEY_2> --clear-after-reseed
```

Or set via environment variable:

```bash
export QVAC_BLIND_PEER_KEYS=<BLIND_PEER_KEY_1>,<BLIND_PEER_KEY_2>
node scripts/bin.js run --storage ./prod-corestore
```

During startup with blind peers, the registry will:

1. Initialize blind peer replication
2. Mirror existing blob cores to blind peers
3. Wait for initial sync (if cores pending). If replication stalls, it logs `blind peers did not finish initial sync, starting without it` and carries on
4. Log: `Registry service ready`

After each `add-model`, the registry waits for every blind peer to hold the blob core. If one stalls, the model is still added, the registry logs `Blind peers did not confirm the blob core, keeping the local copy`, and `--clear-after-reseed` leaves the local blocks in place.

**Database announcement**: The registry automatically adds the database to blind peers. Clients discover blind peers via the database discovery key, then download all data (including blobs) over the same connection.

### Step 5: Add Additional Writers

On each additional writer machine:

1. **Start the writer with the Autobase key:**

   ```bash
   node scripts/bin.js run \
     --storage ./writer-corestore \
     --bootstrap <AUTOBASE_KEY_FROM_STEP_1>
   ```

   Copy the printed **local key** (z-base-32).

   **Note**: If you're testing multiple writers on a single machine sharing the same `.env` file, add `--skip-storage-check` to bypass the storage/bootstrap key mismatch check:

   ```bash
   node scripts/bin.js run \
     --storage ./writer-corestore \
     --bootstrap <AUTOBASE_KEY_FROM_STEP_1> \
     --skip-storage-check
   ```

   This flag is only needed when `QVAC_AUTOBASE_KEY` is already set in `.env` (from Writer 1) and you're starting a fresh writer with a new storage directory. It's not needed in production where each writer has its own isolated environment.

2. **Wait for DHT discovery** (first-time only):
   - Fresh discovery keys take 30-60 seconds to propagate
   - Subsequent restarts don't require waiting

### Step 6: Promote Writers to Indexers

On the **primary indexer machine**, add new writer keys to `.env`:

```bash
QVAC_ADDITIONAL_INDEXERS=<writer2-local-key>,<writer3-local-key>
```

Restart the primary indexer:

```bash
node scripts/bin.js run \
  --storage ./prod-corestore \
  --blind-peers <BLIND_PEER_KEYS> --clear-after-reseed
```

On startup, it automatically promotes writers listed in `QVAC_ADDITIONAL_INDEXERS` to indexers.

Watch each writer's logs for: `RegistryService: I have become an indexer`

### Step 7: Initial Model Seeding

Bulk upload models from a JSON configuration:

**Note**: For production setup, use `models.prod.json` which will download around 150 GB of models.

```bash
node scripts/add-all-models.js \
  --file=./data/models.test.json \
  --storage ./writer-storage \
  --skipExisting
```

**Verify models are accessible using the client package:**

```bash
cd client

# List all models
node examples/example.js

# Download a model to verify blob storage
node examples/download-model.js

# Download all models
node examples/download-all-models.js
```

### Step 8: Confirm Replication

After all writers are indexers:

- Each instance should log the same HyperDB view key and discovery key
- Adding models via any writer propagates to all other writers
- Blind peers should show `Core fully downloaded` for each blob core

## Operations

### Rotating Model Blob Cores

Follow the [model blob-core rotation runbook](BLOB_CORE_ROTATION.md).

### Adding an Indexer

Full walkthrough: add **Server 2** to a running **Server 1** cluster.

**Server 1** (existing primary indexer, already running):

```bash
# 1. Note the Autobase key and writer local key from logs
#    (also in .env as QVAC_AUTOBASE_KEY)
pm2 logs registry | grep "Autobase key"
```

**Server 2** (new machine):

```bash
# 2. Start the new indexer, joining server 1's autobase
pm2 start scripts/bin.js --name registry -- run \
  --storage ./corestore \
  --bootstrap <AUTOBASE_KEY_FROM_SERVER_1>

# 3. Note the "Writer local key" from server 2's logs — this is
#    the key you will promote to indexer
pm2 logs registry | grep "Writer local key"
```

**Back on Server 1** — promote server 2:

```bash
# 4. Add server 2's local key to .env on server 1
#    (z-base-32 format, as printed in server 2's logs)
echo 'QVAC_ADDITIONAL_INDEXERS=<SERVER_2_LOCAL_KEY>' >> .env

# 5. Restart server 1 — it promotes the key on startup
pm2 restart registry
```

Server 2 logs should print: `RegistryService: I have become an indexer`

**Optional: authorize RPC writer clients**

If both servers need to accept `add-model` RPC calls, add the writer key(s) to each server's `.env` and restart:

```bash
# On each server that should accept RPC writes:
#   QVAC_ALLOWED_WRITER_KEYS=<writer-hex-key-1>,<writer-hex-key-2>
pm2 restart registry
```

Writer keypairs are created once (see [Step 3](#step-3-authorize-writer-rpc-clients)). Only the hex key needs to be copied to each server's `.env`.

**Adding a third (or Nth) indexer** follows the same pattern. Append extra keys to `QVAC_ADDITIONAL_INDEXERS` (comma-separated) and restart the promoting indexer:

```bash
QVAC_ADDITIONAL_INDEXERS=<SERVER_2_LOCAL_KEY>,<SERVER_3_LOCAL_KEY>
```

Already-promoted keys are skipped automatically.

### Removing an Indexer

Removing an indexer is a two-part operation: the key must be removed from the Autobase quorum via `QVAC_REMOVE_INDEXERS`, and cleaned from `QVAC_ADDITIONAL_INDEXERS` so it is not re-promoted on the next restart.

**On any active indexer** (not the one being removed):

```bash
# 1. Add the key of the indexer to remove
echo 'QVAC_REMOVE_INDEXERS=<KEY_TO_REMOVE>' >> .env

# 2. Also remove the key from QVAC_ADDITIONAL_INDEXERS if present
#    (prevents re-promotion on next restart)

# 3. Restart — removal is executed during startup
pm2 restart registry
```

The removed node fires `is-non-indexer` and can no longer write to the log. Existing data remains intact.

**After removal completes**, clean up `.env`:

```bash
# 4. Remove QVAC_REMOVE_INDEXERS (one-shot operation, not needed after restart)
sed -i '' '/QVAC_REMOVE_INDEXERS/d' .env
```

**Constraints:**

- A node cannot remove itself — self-removal is rejected with a warning
- The last indexer cannot be removed — Autobase enforces at least one indexer
- A removed node can be re-added later via `QVAC_ADDITIONAL_INDEXERS`

### Example: Two-Server Setup with pm2

```bash
# ── Server 1 ──────────────────────────────────────────────
# Start the primary indexer
pm2 start scripts/bin.js --name registry -- run --storage ./corestore
# → .env gets QVAC_AUTOBASE_KEY and QVAC_REGISTRY_CORE_KEY
# → Logs print Autobase key, writer local key, RPC server key

# Add pre-existing writer key(s) to .env for RPC authorization
#   QVAC_ALLOWED_WRITER_KEYS=<writer-hex-key>
pm2 restart registry

# ── Server 2 ──────────────────────────────────────────────
# Start, joining server 1's autobase
pm2 start scripts/bin.js --name registry -- run \
  --storage ./corestore \
  --bootstrap <AUTOBASE_KEY_FROM_SERVER_1>
# → Logs print writer local key

# Add the same writer key(s) to server 2's .env
#   QVAC_ALLOWED_WRITER_KEYS=<writer-hex-key>
pm2 restart registry

# ── Back on Server 1 ─────────────────────────────────────
# Promote server 2 to indexer
#   QVAC_ADDITIONAL_INDEXERS=<SERVER_2_LOCAL_KEY>
pm2 restart registry
```

### Authenticated CI RPC Connections

By default, CI RPC clients discover registry servers via a derived topic key. This is unauthenticated -- any peer that derives the same topic can intercept connections.

For production, configure `QVAC_INDEXER_KEYS` so CI clients connect directly to known indexer public keys via `swarm.joinPeer()`. The Noise protocol handshake inherently verifies server identity.

**On each CI runner or RPC writer client**, set the indexer keys:

```bash
QVAC_INDEXER_KEYS=<indexer1-z32-public-key>,<indexer2-z32-public-key>
```

When a live model sync contains at least one new model, the client queries each configured indexer for available space on its registry `--storage` filesystem and selects the indexer with the most space. Metadata-only and deprecation-only syncs retain the normal random selection. In all cases, the client only accepts peers whose public key matches the configured keys.

Capacity-aware selection assumes that registry storage, `MODEL_DRIVES_STORAGE`, and `TEMP_STORAGE` reside on the same attached filesystem on each indexer. Allow approximately twice the artifact size for Hugging Face ingestion: the temporary artifact coexists with its Hyperblobs copy until ingestion and replication finish.

If `QVAC_INDEXER_KEYS` is not set, the client falls back to topic-based discovery (backward compatible).

### Sync Models from JSON Config

Preview changes:

```bash
node scripts/bin.js sync-models \
  --file=./data/models.prod.json \
  --dry-run
```

Apply changes:

```bash
node scripts/bin.js sync-models \
  --file=./data/models.prod.json
```

The sync script adds new models and updates metadata for existing models. Licenses are auto-created from `data/licenses/` when needed.

### Filling Fit Blobs

Records ingested before `@qvac/registry-schema` 0.4.0 carry no `fitBlobBinding`, the pointer to a weightless description of the artifact, and neither do records whose format gained a reader after they were ingested, such as the whisper.cpp, BCI and nmt.cpp `.bin` and `.spm` artifacts. Filling it is a manual operation, run through the **Fill Fit Blobs (Registry-server)** workflow or, on a node, with the script directly:

```bash
npm run fill:fit-blobs -- --dry-run --filter unsloth/Qwen3
npm run fill:fit-blobs -- --filter unsloth/Qwen3
npm run fill:fit-blobs -- --dry-run --filter bci-whispercpp
```

The script is only the RPC client. The indexer that answers reads the artifact from its own blob cores, or downloads it from the record's source and checks it against the recorded hash, writes the description to its active blob core, and appends the pointer.

Run it in batches. A filter is a case-sensitive substring match on the record path, so a publisher prefix or an S3 directory covers one family at a time, and a record whose blocks the indexer no longer holds costs a full artifact download. The report's `Downloaded` count is how many took that path.

`--force` re-fills records that already carry a pointer. It is for replacing descriptions built by older code, and the workflow rejects it without a filter or a limit.

A fill that leaves a selected record unfilled, because its reader could not parse the file or its download failed, logs the path and reason and exits with code 2; a fatal error exits with 1. The workflow fails such a run in its last step, which lists every skipped record in the job summary. Fix the cause and re-run with the same filter: skipped records carry no pointer, so they select again.

The workflow also re-runs the selection as a dry run afterwards and fails when more records select than the fill skipped. That means the pointers did not persist, and the first thing to check is the schema version installed on the indexers: below 0.4.0 the record has no field to encode, so a fill reports success and writes nothing. The retries in that step exist because each run connects to a randomly chosen indexer and an appended pointer takes time to reach the view on the node that answers.

### Verifying Replication Health

1. **Check indexer status**: All writers should log `I have become an indexer`
2. **Verify view keys match**: All writers should report the same HyperDB view key
3. **Test model operations**: Add a model via one writer, verify it appears on others
4. **Check blind peer sync**: Blind peers should log `Core fully downloaded` for each core

TODO: automate this check (we can also introduce health endpoint)

### Data Redundancy

In a P2P multi-writer architecture with blind peers, data is inherently replicated across all peers. Traditional backups are not recommended – restoring from backup could cause consistency issues with the distributed state.

**Redundancy strategy:**

- Run 3+ writers for write availability
- Run 2+ blind peers for read availability
- Geographic distribution across regions for disaster recovery

## Troubleshooting

### "Timeout: Could not connect to service"

The RPC client couldn't discover any writer via DHT.

**Solutions:**

1. **Verify `.env` has correct keys:**

   ```bash
   cat .env
   # QVAC_REGISTRY_CORE_KEY should match "Registry view key" from writer logs
   ```

2. **Wait for DHT propagation** (first-time only):
   - Fresh discovery keys take 30-60 seconds to propagate
   - Subsequent restarts work immediately

3. **Verify writers are running:**
   ```bash
   ps aux | grep "scripts/bin.js run"
   ```

### "Not writable" / "Request failed: Not writable"

The service automatically waits for indexer status. This error is rare.

**Why it can happen:**

- RPC client connected during startup
- Timeout waiting for indexer status (30s default)

**Solutions:**

1. Wait a few seconds and retry
2. Verify the writer is an indexer:
   ```bash
   grep "I have become an indexer" <writer-log>
   ```

### "unauthorized writer request"

The RPC call was rejected.

**Causes:**

1. **Writer key not in allowlist**: Run `init-writer` to authorize
2. **Storage directory mismatch**: `--storage` must match between `init-writer` and `add-model`

### "Configuration error: QVAC_AUTOBASE_KEY is set but storage appears fresh"

Mismatch between `.env` and storage state.

**Solutions:**

```bash
# Option 1: Clean start (remove both storage and env keys)
rm -rf ./corestore
sed -i '' '/QVAC_AUTOBASE_KEY/d' .env
sed -i '' '/QVAC_REGISTRY_CORE_KEY/d' .env

# Option 2: Use the original storage directory

# Option 3: Skip the check when intentionally joining with fresh storage
node scripts/bin.js run --storage ./new-writer --bootstrap <key> --skip-storage-check
```

**When to use `--skip-storage-check`**: Use this flag when you're intentionally starting a new writer with fresh storage to join an existing cluster, and `QVAC_AUTOBASE_KEY` is already set in your environment (e.g., shared `.env` file during multi-writer testing on a single machine).

### "Blind peer not replicating"

**Check:**

- Trust is configured: Blind peer must trust the registry's **RPC server public key**. An untrusted registry shows up in the blind peer log as `add-core rejected (untrusted peer) - peer: <first 8 characters of its key>...`
- Network connectivity between registry and blind peer
- Registry logs show `addCore` calls for blob cores

### Blind peer evicted registry data

**Signs:** the blind peer logs `GC evicted stored cores` and `qvac_blind_peer_gc_runs_total` rises; the registry logs `blind peers did not finish initial sync` or `Blind peers did not confirm the blob core` on every start and ingest.

A blind peer never fetches garbage collected blocks again, so raising `--max-storage` alone does not repair it. Add a replacement, and keep the old blind peer and its storage until nothing depends on them:

1. Start a replacement blind peer on new storage with a larger `--max-storage` (and a free `--metrics-port` if it shares a host with the old one). Add its key to `--blind-peers` / `QVAC_BLIND_PEER_KEYS` next to the old key and restart the registry. Startup waits while the replacement downloads the blob blocks the registry holds, so expect it to take as long as that copy
2. The replacement can only download blocks the registry still holds. With `--clear-after-reseed`, blocks the registry has cleared may exist only on the old blind peer, so deleting its storage can lose models it never evicted
3. Stop the old blind peer, but keep its storage. Download every model and check it (`client/examples/download-all-models.js`, then `client/examples/verify-checksums.js`). If anything fails, restart the old blind peer
4. Once every model verifies, remove the old key from `--blind-peers`, restart the registry, and only then delete the old storage

### First-Time Setup vs Subsequent Restarts

| Aspect                | First-Time Setup          | Subsequent Restarts      |
| --------------------- | ------------------------- | ------------------------ |
| DHT discovery         | 30-60 second wait         | Instant (keys persist)   |
| Admin command retries | May need 1-2 retries      | Usually works first try  |
| Writer coordination   | Manual timing recommended | Automated/scripted works |

## Monitoring

Four layers of operational visibility, each independently deployable.

### Layer 1: In-Process Prometheus /metrics Endpoint

The registry server exposes Prometheus metrics via an HTTP endpoint bound to `127.0.0.1`.

**Start with metrics enabled (default port 9210):**

```bash
node scripts/bin.js run --storage ./corestore --metrics-port 9210
```

**Or disable metrics:**

```bash
node scripts/bin.js run --storage ./corestore --metrics-port 0
```

**What is exposed:**

- **Holepunch P2P metrics** (via `hypercore-stats`, `hyperswarm-stats`): aggregate core stats, swarm connections, DHT activity, UDX bytes/packets. Per-core labeled metrics are not exposed — `hypermetrics` is abandoned and incompatible with Hypercore v11, so per-core visibility is provided by the QVAC-specific `registry_blob_core_*` / `registry_view_core_*` gauges below.
- **QVAC-specific metrics:**

| Metric                                       | Type    | Description                                                                          |
| -------------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `qvac_registry_model_count`                  | Gauge   | Number of models in the registry (refreshed every 5 min and on local writes)         |
| `qvac_registry_total_blob_bytes`             | Gauge   | Sum of `blobBinding.byteLength` across every model record in the view                |
| `qvac_registry_totals_refreshed_age_seconds` | Gauge   | Seconds since `total_blob_bytes` / `model_count` were last recomputed (-1 if never)  |
| `qvac_registry_blob_core_count`              | Gauge   | Number of blob cores opened locally on this node                                     |
| `qvac_registry_blob_core_peers`              | Gauge   | Peers connected to this node's local blob core (may be partial replicas)             |
| `qvac_registry_blob_core_seeders`            | Gauge   | Peers holding this node's local blob core fully and uploading (full replicas)        |
| `qvac_registry_blob_core_length`             | Gauge   | This node's local blob core length in blocks                                         |
| `qvac_registry_blob_core_contiguous_length`  | Gauge   | Blob core contiguous length in blocks (gap indicates missing blocks on disk)         |
| `qvac_registry_blob_core_byte_length`        | Gauge   | Byte length of this node's local blob core                                           |
| `qvac_registry_view_core_length`             | Gauge   | View core length (total blocks)                                                      |
| `qvac_registry_view_core_contiguous_length`  | Gauge   | View core contiguous length (gap indicates replication lag)                          |
| `qvac_registry_view_core_seeders`            | Gauge   | Peers holding the view core fully and willing to upload (full replicas in the swarm) |
| `qvac_registry_rpc_requests_total`           | Counter | RPC requests by method                                                               |
| `qvac_registry_rpc_errors_total`             | Counter | RPC errors by method                                                                 |
| `qvac_registry_is_indexer`                   | Gauge   | Whether this node is an indexer                                                      |

`qvac_registry_total_blob_bytes` is derived from the view, not from the on-disk blob cores, so it reports the logical registry size consistently on every node (indexers that do not store blobs locally still report the same value).

`qvac_registry_blob_core_*` metrics are populated on writer/indexer nodes — the blob core is opened eagerly at startup. Reader-only nodes that don't hold writer state do not open the blob core locally and will export `0` for these gauges. Each indexer owns exactly one writable blob core namespaced to its own primary key, so these metrics are single-series per node; Prometheus's automatic `instance` label distinguishes nodes at scrape time.

**Multi-indexer dashboards:** view-derived metrics (`qvac_registry_model_count`, `qvac_registry_total_blob_bytes`, `qvac_registry_totals_refreshed_age_seconds`) report the same value on every indexer because the view is authoritative and identical cluster-wide. For single-stat panels use `quantile(0.5, …)` or `avg(…)` to collapse to one value without triple-counting. On-disk metrics (`qvac_registry_blob_core_byte_length`, `qvac_registry_blob_core_peers`, `qvac_registry_blob_core_seeders`) are per-node and should be displayed per `instance` or summed for cluster totals.

`*_seeders` count peers whose replication handshake has completed, who advertise `remoteUploading`, and whose `remoteContiguousLength` covers the local core length. For the view core they converge to the number of connected replicating peers within an RTT because the view is small (a few MB of autobase metadata); for blob cores the gap `peers - seeders` indicates peers currently downloading rather than serving.

**Prometheus scrape config (local Prometheus, loopback bind):**

```yaml
scrape_configs:
  - job_name: 'qvac-registry'
    scrape_interval: 30s
    static_configs:
      - targets: ['127.0.0.1:9210']
```

**Prometheus scrape config (central Prometheus scraping multiple registry VMs):**

Run the registry with `--metrics-host 0.0.0.0` (or the private-network NIC address) so a remote Prometheus can reach the endpoint. Attach matching labels across jobs (`node-exporter`, `pm2-prometheus-exporter`, `qvac-registry`) so Grafana template variables work uniformly.

```yaml
scrape_configs:
  - job_name: 'qvac-registry'
    scrape_interval: 30s
    static_configs:
      - targets: ['<REGISTRY_VM_1_PRIVATE_IP>:9210']
        labels:
          vm_name: '<registry-node-1>'
          network: '<private-network>'
          zone: '<region-zone>'
      - targets: ['<REGISTRY_VM_2_PRIVATE_IP>:9210']
        labels:
          vm_name: '<registry-node-2>'
          network: '<private-network>'
          zone: '<region-zone>'
```

**Security:** Port 9210 is chosen to avoid confusion with Prometheus's own port 9090 and to sit next to pm2-prometheus-exporter on 9209. The endpoint binds to `127.0.0.1` by default. When exposing on a private network via `--metrics-host`, restrict access with firewall rules, VPN/overlay network ACLs (WireGuard, Tailscale, Nebula), or a VPC security group. Do not expose to the public internet.

### Layer 2: hyper-health-check Sidecar

Run [hyper-health-check](https://github.com/holepunchto/hyper-health-check) as a separate PM2 process to independently verify that cores are discoverable and downloadable from the swarm. The server might report healthy internals while peers cannot actually reach it.

```bash
pm2 start node_modules/.bin/hyper-health-check -- run \
  --core <VIEW_CORE_KEY>:registry-view \
  --core <BLOB_CORE_KEY>:blob-models \
  --port 9091 \
  --grace-period 600000
```

The 10-minute grace period accommodates replication lag after model additions — blind peers need time to download multi-GB blobs before being flagged as unhealthy.

**Exposed metrics (on port 9091):**

- `hyper_health_peers_total` — peers swarming each core
- `hyper_health_peers_with_all_data_total` — peers with full replication
- `hyper_health_ips_with_all_data_total` — unique IPs with full data (geographic diversity)

### Layer 3: PM2 Ecosystem Config

The repository includes `ecosystem.config.js` for standardized PM2 process management:

```bash
pm2 start ecosystem.config.js
```

This starts both the registry server (with metrics on port 9210, loopback by default) and the health-check sidecar (on port 9091). For remote Prometheus scraping, edit the `args` field to add `--metrics-host <private-ip|0.0.0.0>` and ensure the port is firewalled to trusted scrapers only.

**Per-deployment customization:** Override `--core` flags for the health-check app via PM2 environment variables or by editing the `args` field.

**Process-level metrics:** Install `pm2-prometheus-exporter` for CPU, memory, heap, event loop latency, restarts, and uptime metrics:

```bash
pm2 install pm2-prometheus-exporter
```

This exposes process metrics on `localhost:9209` alongside the application-level metrics from Layers 1 and 2.

### Layer 4: Grafana Dashboard

Use Holepunch's pre-built [Grafana dashboard](https://grafana.com/grafana/dashboards/22313-hypercore-hyperswarm/) (ID: 22313) as a baseline. It includes panels for Hypercore, Hyperswarm, HyperDHT, UDX, and Node.js process stats.

**Add QVAC-specific panels for:**

- **Model availability:** `qvac_registry_model_count`, `hyper_health_peers_with_all_data_total`
- **Storage:** `qvac_registry_total_blob_bytes` (view-derived logical size), `sum(qvac_registry_blob_core_byte_length)` (on-disk per node)
- **Replication durability:** `qvac_registry_view_core_seeders`, `qvac_registry_blob_core_seeders` — alert when either drops below a redundancy floor (e.g. `< 2`). Gap between `blob_core_peers` and `blob_core_seeders` surfaces peers mid-download.
- **RPC activity:** `rate(qvac_registry_rpc_requests_total[5m])`, error ratio
- **Cluster health:** `qvac_registry_is_indexer` across nodes, `qvac_registry_view_core_length` vs `qvac_registry_view_core_contiguous_length`
- **Metric freshness:** `qvac_registry_totals_refreshed_age_seconds` — alert if it exceeds 15 minutes (background refresh runs every 5)
- **Blind peers** (scrape each blind peer's `--metrics-port`): alert on `increase(qvac_blind_peer_gc_runs_total[1h]) > 0`, which means it is evicting registry data, and on `blind_peer_bytes_allocated / qvac_blind_peer_max_bytes > 0.8`. `qvac_blind_peer_add_core_rejected_total` counts refused requests from untrusted peers

**Import the baseline dashboard:**

1. Add Prometheus as a data source in Grafana (URL of the Prometheus server itself, e.g. `http://prometheus-vm:9090`)
2. Import dashboard ID `22313`
3. Add custom panels for QVAC metrics

For the staging cluster this already exists as `QVAC Registry Overview`, provisioned by Ansible
from [`qvac-registry-overview.json`](https://github.com/tetherto/qvac-devops/blob/main/ansible/roles/grafana_dashboards/files/qvac-registry-overview.json)
in qvac-devops. Edit it there rather than in Grafana: the provisioning run overwrites changes made
in the UI, and importing an exported copy replaces the dashboard rather than adding one, because
Grafana matches on the uid.

## Reference

### Environment Variables

| Variable                    | Description                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `QVAC_AUTOBASE_KEY`         | Autobase bootstrap key (auto-generated on first run)                                       |
| `QVAC_REGISTRY_CORE_KEY`    | Registry view key (auto-generated on first run)                                            |
| `QVAC_ADDITIONAL_INDEXERS`  | Comma-separated writer local keys to promote to indexers                                   |
| `QVAC_REMOVE_INDEXERS`      | Comma-separated writer local keys to remove from quorum (one-shot, clean up after restart) |
| `QVAC_ALLOWED_WRITER_KEYS`  | Comma-separated hex keys allowed to call add-model RPC                                     |
| `QVAC_INDEXER_KEYS`         | Comma-separated z32 indexer public keys for authenticated CI RPC connections (see below)   |
| `QVAC_BLIND_PEER_KEYS`      | Comma-separated blind peer public keys for replication                                     |
| `QVAC_BLOB_CORE_GENERATION` | Generation suffix for the active model blob core; unset uses the legacy `models` core      |
| `QVAC_PRIMARY_KEY`          | Optional: Deterministic key generation (testing only)                                      |
| `QVAC_WRITER_PRIMARY_KEY`   | Optional: Deterministic writer key (testing only)                                          |

### Command Reference

| Command                                                      | Description                                                                                     |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `node scripts/bin.js run --storage <path>`                   | Start a writer                                                                                  |
| `node scripts/bin.js run --bootstrap <key>`                  | Join existing cluster                                                                           |
| `node scripts/bin.js run --blind-peers <keys>`               | Enable blind peer replication                                                                   |
| `node scripts/bin.js run --metrics-port <port>`              | Prometheus metrics port (default: 9210, 0 to disable)                                           |
| `node scripts/bin.js run --metrics-host <host>`              | Prometheus metrics bind address (default: 127.0.0.1; use 0.0.0.0 or a private NIC IP to expose) |
| `node scripts/bin.js run --skip-storage-check`               | Bypass storage/bootstrap key mismatch check                                                     |
| `node scripts/bin.js init-writer --storage <path>`           | Initialize/authorize a writer client                                                            |
| `node scripts/bin.js sync-models --file <path>`              | Sync models from JSON config                                                                    |
| `npm run add-model -- <url> --storage <path>`                | Add a single model                                                                              |
| `npm run run-blind-peer -- --storage <path> --trusted <key>` | Start a blind peer that stores cores only for the trusted registry keys                         |

### Reproducible Keys (Testing Only)

For testing, you can use deterministic keys:

```bash
# Generate a primary key
node scripts/generate-primary-key.js

# Or from a passphrase (deterministic)
node scripts/generate-primary-key.js --passphrase "my-test-seed"
```

Use with:

```bash
node scripts/bin.js run --primary-key <hex-key> --storage ./corestore
```

**Security Warning**: Reproducible keys are for testing/development only. In production, use random key generation (default).
