# SDK perf check

Measures `@qvac/sdk` built from this checkout (the candidate) against a published release (the baseline) on one
machine, in alternating fresh processes.

## Run it locally

```bash
npm run perf:setup                  # installs both arms into perf-out; add -- --baseline 0.26.0 to pin one
npm run perf:run -- --rounds 6      # writes perf-out/records.ndjson
npm run perf:report -- --all        # writes perf-out/verdict.json and perf-out/summary.md
```

Models come from `~/.qvac/models`, or `QVAC_PERF_MODELS`. Each arm gets its own home and `qvac.config.json` under
`perf-out/<arm>`. `--candidate <version>` installs a published candidate instead of building one, and
`--candidate <baseline version>` is an A/A. A round is noisy when either process sees more than 30% of the machine busy
outside its process tree, or the two differ by more than 10 points; `perf:report -- --all` keeps noisy rounds.
`perf:run -- --seed-ms 0.05` delays each token the candidate streams in Node and Bare by 0.05 ms: a known regression,
to check that the report finds one of that size.

Each process runs `probe.mjs`: Node through the SDK's worker and RPC, Bare in process through `@qvac/inference`. It
measures cold start (not in Bare), heartbeat, embeddings, the null engine's cost per token (`null-plugin/`), load, TTFT
and inter-token latency for each model, and memory across load/unload cycles. `perf:setup -- --python` adds
`tetherto-qvac-sdk` to each arm (from PyPI, or built from this checkout) and `perf:run -- --runtimes node,bare,python`
runs `probe.py`: the same workloads without the null engine and Qwen, through the Python client on the worker the Node
leg runs (`QVAC_WORKER_PATH`), which the client starts on its own `bare-sidecar` Bare. A release PyPI lacks skips
Python, and the summary says so; an unreachable PyPI fails setup.

## Reading the report

A ratio above 1 means the candidate is worse. A metric is a regression when its whole 95% interval is above
1 + floor, 5% unless `--floors` sets it. It turns the run red only with a floor of at most 15% from `--floors`. A
failed process turns the run red too. A runtime with too few clean rounds reads _inconclusive_, and a workload only one
version runs reads _skipped_. The layer column points at the cause:

- **Python client**: Python regressed and Node held, which includes the `bare-sidecar` Bare the client starts the
  worker on; _shared with Node_ when both regressed.
- **SDK overhead**: Node regressed and Bare did not; _shared with Bare_ when both did.
- **inference engine**: Bare regressed beyond the addon's own stats.
- **addon**: the addon's own TTFT or tokens/s regressed.
- _unclear_: the comparison that would settle it, such as Bare's for a Node regression, is inconclusive.

Changed default model config and changed packages are listed under the tables; sizes are reported, never red.

## In CI

`.github/workflows/sdk-perf.yml` runs nightly on main on each self-hosted GPU pool (macOS, Linux CUDA, Windows): an A/B
of main against `@qvac/sdk@latest` in Node, Bare and Python, and an A/A of the release against itself that measures the
pool's noise. Without floors from `--floors`, its regressions are report only and only a failed process fails it. A
failed nightly comments on the open `SDK perf check failing on main` issue or opens one, with the A/B and A/A summaries.
Each run keeps its records as the `sdk-perf-<check>-<os>` artifact for 90 days. Dispatch the workflow to compare another
ref or baseline.

An SDK release PR, into `release-train-sdk-<x.y.z>`, `release-train-engine-<x.y.z>` or a `release-sdk-<x.y.z>` hotfix
branch, gets one A/B once its desktop e2e has finished, passed or failed: `sdk-e2e.yml` dispatches it for the PR head
against the newest release below `<x.y.z>`, and the result is the PR's `qvac/sdk-perf` status. A new push runs it again
after its e2e, and so does re-running e2e on a head whose measurement was cancelled or inconclusive. To measure a head
by hand, dispatch `sdk-perf.yml` with `pr`, `sha` and `baseline`.

To accept a regression, the SDK pod lead adds its ratio to `accepted.json` under the baseline version, keyed
`"<runtime> <metric>"`:

```json
{ "0.26.0": { "node llama TTFT ms": 1.08 } }
```

The metric is then measured from that ratio, so only a further regression turns the run red. The entry stops applying
once a new release becomes the baseline.
