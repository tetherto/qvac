# tetherto-qvac-sdk — Python SDK

The Python client for QVAC: local-first, P2P AI inference (LLM completion,
embeddings, transcription, TTS, OCR, translation, diffusion, audio generation,
VLA, …) through the same worker and the same contract as the TypeScript
`@qvac/sdk`. Asyncio-native.

The package version tracks the `@qvac/sdk` version it speaks (e.g. `0.15.0`), so
a given python-sdk release makes clear exactly which SDK it targets.

## Install

The fastest path is a **self-contained** install — one command, no separate
worker, no Node.js. It pulls a per-platform wheel that bundles the QVAC worker
with every built-in plugin, from the matching GitHub release (these wheels are
far too large for PyPI, so they live as release assets):

```bash
# Replace <version> with the release you want, e.g. sdk-v0.17.0:
pip install tetherto-qvac-sdk \
  -f https://github.com/tetherto/qvac/releases/expanded_assets/sdk-v<version>
```

pip selects the bundled wheel for your platform and pulls its dependencies from
PyPI: `pydantic`, Holepunch's `bare-rpc`, `compact-encoding` and
`bare-stow-host`, and `bare-sidecar`, whose wheel ships the Bare runtime. Then
`async with Client() as client: ...` just works — the bundled worker is found
automatically, zero configuration. Optional extras: `vla` (numpy),
`notebook` (numpy + pandas).

> Bundled wheels ship for **darwin-arm64, linux-x64, linux-arm64, win32-x64**.
> On any other platform pip installs the thin wheel below.

> Either way, the Bare runtime comes from the `bare-sidecar` wheel, which ships
> for macOS 13 or newer (arm64, x86_64), Linux with glibc 2.34 or newer
> (aarch64, x86_64), and Windows (arm64, x64). On any other platform
> `bare-sidecar` installs without Bare, and `Client()` fails with "No Bare
> prebuild".

### Thin install

If there's no bundled wheel for your platform, or you'd rather run a shared
system worker, install the thin client from PyPI and provide the worker
separately:

```bash
pip install tetherto-qvac-sdk
```

Then install the worker once (either route needs Node.js):

```bash
# via Python — fetches the exact worker version this package speaks and caches
# it under ~/.cache/qvac/worker/<version>:
python -m tetherto.qvac_sdk install-worker

# or via npm — install the @qvac/sdk version that MATCHES this package (they
# share a version; Client() warns on a mismatch):
npm install -g @qvac/sdk@<your tetherto-qvac-sdk version>
```

`Client()` then finds the worker automatically (see "Worker resolution" below
for the full lookup order, including pointing `QVAC_SDK_DIR` at a locally-built
`@qvac/sdk` for development). The Python route pins the worker to the exact
version this package was generated against, so you never track it yourself.

### Upgrading

To upgrade **and keep the bundled worker**, re-run the install with `-f`
pointing at the **new** release tag:

```bash
pip install -U tetherto-qvac-sdk \
  -f https://github.com/tetherto/qvac/releases/expanded_assets/sdk-v<newversion>
```

A plain `pip install -U tetherto-qvac-sdk` (no `-f`, or a stale tag) upgrades to
the **thin** PyPI wheel: pip applies no priority between locations and just
takes the highest version it can see, which on PyPI is the `py3-none-any`
wheel — you'd then need `install-worker`. To switch an already-installed thin
build to the bundled wheel at the **same** version, add `--force-reinstall`
(pip treats a version as satisfied regardless of which wheel is installed).

## Quickstart

```python
import asyncio
from tetherto.qvac_sdk import Client, load_model, completion, unload_model
from tetherto.qvac_sdk.models import LLAMA_3_2_1B_INST_Q4_0


async def main():
    async with Client() as client:
        t = client.transport
        model_id = await load_model(t, model_src=LLAMA_3_2_1B_INST_Q4_0)
        run = completion(
            t,
            model_id=model_id,
            history=[{"role": "user", "content": "Explain quantum computing in one sentence"}],
        )
        async for event in run.events:
            if event.type == "contentDelta":
                print(event.text, end="", flush=True)
        print()
        await unload_model(t, model_id)


asyncio.run(main())
```

More in [`examples/`](./examples) — one runnable example per major capability
(completion events / tools / worker-orchestrated tools, cancel, embeddings,
translation, transcription, TTS, OCR, audio generation, registry queries, model
info, logging, VLA, plugins), mirroring `packages/sdk/examples`.

## The public API (`tetherto.qvac_sdk`)

Everything you normally need is re-exported flat from `tetherto.qvac_sdk`; model constants
live in `tetherto.qvac_sdk.models`.

- **`Client`** — starts/owns a worker connection; `client.transport` is passed
  to every call.
- **Ergonomic wrappers** (kwargs + typed results): `load_model`,
  `assess_model_fit`, `unload_model`, `completion`, `translate`, `cancel`, `delete_cache`, `invoke_plugin` /
  `invoke_plugin_stream`, `model_registry_list` / `_search` / `_get_model`,
  `mint_session_token`.
  (Tool calling is `completion(tools=...)`; the worker-orchestrated loop is an
  advanced path at `tetherto.qvac_sdk._completion.completion_orchestrate`, not flat-public.)
- **Sessions**: `Client.open_session` opens a caller session on the client's
  runtime and returns a `Session`; pass `session.transport` wherever a
  transport goes. To let another process use the runtime, the owner calls
  `mint_session_token` (or `Client.mint_session_token`) with a grant and hands
  the result's `descriptor` to that process, which calls
  `connect_session(descriptor)`. That returns a `Session` too: its calls run on
  the owner's runtime within the grant, and the process starts no worker.
- **Result types**: `CompletionRun` (`.events`, `.final`), `CompletionFinal`,
  `ToolCall`, `TranslateRun`.
- **Generated method stubs** for every other contract method (`embed`,
  `transcribe`, `text_to_speech`, `ocr_stream`, `audio_gen_stream`, `audio_edit_stream`,
  `diffusion_stream`, `classify`, `get_model_info`, `download_asset`, …), each
  taking a typed request model.
- **Request/response models + enums** (`LoadModelRequest`, `ModelType`, …),
  also available in full from `tetherto.qvac_sdk.schemas`.
- **Errors** (`QvacError`, `RPCError`, `InferenceCancelledError`,
  `ContextOverflowError`, …) for `except`/`isinstance`.
- **Logging**: `logging_stream`, `subscribe_server_logs`, `SDK_LOG_ID`,
  `SDK_ALL_LOG_ID`. **VLA**: `vla`, `vla_hparams`, `vla_preprocess_image`,
  `vla_pad_state`.
- **Notebook facade**: `tetherto.qvac_sdk.notebook.SyncClient` — synchronous, numpy/pandas
  returns, live in-cell streaming.

The raw generated method stubs are also in `tetherto.qvac_sdk.methods`, and the pydantic
models in `tetherto.qvac_sdk.schemas`, if you prefer the explicit modules.

Audio generation currently uses the raw `audio_gen_stream` stub rather than an
ergonomic Python `audio_gen()` wrapper. Build an `AudioGenStreamRequest`, iterate
the progress and base64 PCM frames, and assemble the output audio. See
[`examples/audiogen.py`](./examples/audiogen.py). Source-driven editing
(`audio_edit_stream` with an `AudioEditStreamRequest` carrying the ordered
`flow-edit` / `repaint` operations) streams the same frame shape.

### Intentional divergences from `@qvac/sdk`

Two top-level JS/TS facades are deliberately not ported; Python uses the ecosystem
equivalent instead.

- **`getLogger`** — use the standard library `logging` module. A `logging.Handler`
  is the `LogTransport` equivalent, and the log-stream surface that has no stdlib
  counterpart (`logging_stream`, `subscribe_server_logs`, `SDK_LOG_ID`,
  `SDK_ALL_LOG_ID`) is already exported above.
- **`profiler`** (process-wide aggregation + `exportTable`/`exportJSON`) — use the
  per-call `profiled_call` and the `__profiling` envelope helpers in
  `tetherto.qvac_sdk.profiling`, aggregating the returned `ProfilingReport`s
  yourself. The global profiler is not a Client-API capability and would only
  collect useful data after instrumenting the full streaming client.

## Notebook / data science

For notebooks and REPLs, `tetherto.qvac_sdk.notebook.SyncClient` runs the async
client on a background thread so every call is plain and blocking (no `await`),
with numpy/pandas returns and live in-cell streaming. Needs the `notebook`
extra (`pip install "tetherto-qvac-sdk[notebook]"`):

```python
from tetherto.qvac_sdk.notebook import SyncClient
from tetherto.qvac_sdk.models import EMBEDDINGGEMMA_300M_Q4_0

with SyncClient() as client:
    m = client.load_model(model_src=EMBEDDINGGEMMA_300M_Q4_0)
    vec = client.embed(m, "hello")                 # 1-D numpy array
    df = client.embed_frame(m, ["a", "b", "c"])    # pandas DataFrame, indexed by text
```

`embed` returns numpy arrays, `embed_frame` a DataFrame, `completion` streams
live and returns the text, and `transcribe`/`text_to_speech` round-trip audio
as numpy. Full examples: [`examples/notebook.ipynb`](./examples/notebook.ipynb)
(Jupyter) and [`examples/notebook.py`](./examples/notebook.py) (script).

## Configuring the SDK

`Client(config=...)` (and `BareRpcTransport(config=...)`) sends an SDK
config to the worker on connect — the same `QvacConfig` the TypeScript client
applies (`cacheDirectory`, `loggerLevel`, `swarmRelays`, per-device plugin
defaults, …):

```python
async with Client(config={"cacheDirectory": "/data/qvac-models", "loggerLevel": "warn"}) as client:
    ...
```

`cacheDirectory` (must be absolute) relocates where models are stored — handy
for a shared/mounted cache. As a shortcut, the `QVAC_CACHE_DIR` env var sets
`cacheDirectory` without code (used by CI to point at a warm model cache).

## Worker resolution

`Client()` starts the worker on the Bare runtime of the `bare-sidecar` wheel and
talks to it over bare-stow's IPC (`bare-stow-host`), which also carries the
worker's readiness, errors and exit code, and its termination. The worker is,
in order:

1. `worker_path` (or `QVAC_WORKER_PATH`): a folder written by
   `qvac bundle sdk --language python`, started through the bare-stow harness
   in it, for your own plugin set; or a worker entry file, such as
   `qvac/worker.entry.mjs`, run without a bundle.
2. The self-contained **bundled wheel** (`tetherto/qvac_sdk/_worker/`, zero
   config).
3. The default worker of an installed `@qvac/sdk`, run without a bundle.

A worker run without a bundle uses the SDK's
`dist/src/worker/unbundled-shim.js`. For a worker entry file, that is the
`@qvac/sdk` of `sdk_dir` / `QVAC_SDK_DIR`, else the one the entry's project
installed; an entry outside a project with `@qvac/sdk` needs `sdk_dir`. For the
default worker, it is, in order: `sdk_dir` / `QVAC_SDK_DIR`; a worker fetched by
**`python -m tetherto.qvac_sdk install-worker`** (into
`~/.cache/qvac/worker/<version>`, overridable with `QVAC_WORKER_HOME`), which is
version-locked to this package; then a global `npm install -g @qvac/sdk`.

`bare_path` (or `QVAC_BARE_PATH`) replaces the Bare runtime with another build
of `bare-sidecar`'s Bare, which passes the worker its IPC channel; the stock
`bare` command does not, so the worker fails before it is ready.

## Staying in sync with `@qvac/sdk` (drift avoidance)

The rule: **generate what can be generated; put un-generatable behaviour in the
worker; hand-write per language only what is irreducibly client-side, and never
*trust* it to match — guard it.**

- **Generated from the one contract.** The pydantic models + typed method stubs,
  the model-type resolution maps (`_generated/model_type_maps.py`), the
  error-code registries (`_generated/error_codes.py`), and the pinned SDK
  version (`_generated/sdk_version.py`) are generated from the SDK's contract
  every time the package is built or tested, so they cannot drift from it.
  `_generated/` is gitignored; the wheel and source package carry it.
- **Behaviour lives in the worker.** `translate` source-language detection and
  the completion tool-loop (`completionOrchestrate`) run in the worker, so
  Python and JS share one implementation instead of two that diverge (they did:
  Python once used `lingua`, JS `@qvac/langdetect-text`).
- **Version lock-step.** This package's version *is* the `@qvac/sdk` version it
  was generated against.
- **One e2e catalog.** The shared catalog in [`../sdk-e2e`](../sdk-e2e) is this
  client's e2e suite, and the JS and Kotlin clients run the same definitions,
  so every client is checked against the same cases.

The irreducibly-client-side code (typed error classes, numpy marshaling, stream
assembly, the notebook facade) is the only hand-written surface mirroring the JS
client. Unit tests cover it against a fake transport, and the shared catalog
covers it against a real worker.

## Development

`scripts/generate.py` exports the SDK contract and writes the client into
`src/tetherto/qvac_sdk/_generated/`, so it needs `packages/sdk` installed and
`@qvac/inference` built. Run it after cloning and after any SDK change:

```bash
python3 -m venv .venv
.venv/bin/pip install -e ".[gen,dev]"
.venv/bin/python3 scripts/generate.py           # export the contract, write _generated/
.venv/bin/python3 -m pytest                     # unit tests
```

Format, lint and typecheck (all run in CI):

```bash
.venv/bin/python3 -m black --check src/tetherto/qvac_sdk scripts/ tests/
.venv/bin/python3 -m ruff check src/tetherto/qvac_sdk scripts/ tests/
.venv/bin/python3 -m mypy -p tetherto.qvac_sdk && .venv/bin/python3 -m mypy scripts tests
```

black and ruff skip the gitignored `_generated/`; mypy follows the package's
imports into it. Building the wheel or source package fails without it, and
also when it was generated from a contract other than the SDK's current one.

The real-worker e2e for this client is the shared catalog; see
[`../sdk-e2e/README.md`](../sdk-e2e/README.md) for running it on Python.
