# ACE-Step RTF Benchmarks

Performance measurement for `@qvac/audiogen-ggml` (the ACE-Step music engine).

## What is measured

**RTF (Real-Time Factor)** is the headline metric:

```
RTF = generation wall time / rendered audio duration
```

- `RTF < 1` — faster than real-time (a 15 s clip rendered in under 15 s)
- `RTF = 1` — exactly real-time
- `RTF > 1` — slower than real-time

Because RTF is normalised by clip length, rows with different `duration` values
stay comparable. Wall time and load time do not, so read those alongside the
configuration column.

Each run also records:

| Metric | Meaning |
|--------|---------|
| `Cold RTF` | RTF of the first warmup render, i.e. the cold path right after load. |
| `Load (ms)` | `load()` wall time — parsing and allocating four multi-GB GGUFs. |
| `Avg RSS` / `Peak RSS` | Process resident set size sampled during inference. |
| `Reclaimed` | RSS returned to the OS after `destroy()`, sampled after a settle delay. |
| `Noisy` | Set when stddev exceeds 15% of the mean; do not compare a noisy row against another device. |

## The DiT variant axis

ACE-Step's Diffusion Transformer ships in three interchangeable variants, and
this is the model axis of the sweep. The other three stages (text encoder, LM,
VAE) are fixed.

| Variant | Schedule | Notes |
|---------|----------|-------|
| `turbo-q4` | ~8 steps | Default. Smallest and fastest. |
| `turbo-q8` | ~8 steps | Same schedule, higher-precision weights. |
| `sft` | ~50 steps | Several times slower than turbo; the quality reference. |

Step count and shift are left unset by default so the engine picks the schedule
matching the variant. Override them only to study the schedule itself.

## Determinism

Every render uses a fixed seed and `[Instrumental]` lyrics, and rotates over a
fixed three-caption corpus. Only the hardware changes between rows.

## Running locally

Fetch the models once (the default variant, or all three for a full sweep):

```bash
cd packages/audiogen-ggml
npm run download-models:registry                  # turbo-q4 only
npm run download-models:registry:all              # all three DiT variants
```

One configuration:

```bash
QVAC_AUDIOGEN_GGML_BENCHMARK_DIT_VARIANT=turbo-q4 \
QVAC_AUDIOGEN_GGML_BENCHMARK_USE_GPU=true \
QVAC_AUDIOGEN_GGML_BENCHMARK_BACKEND=vulkan \
QVAC_AUDIOGEN_GGML_BENCHMARK_DEVICE=my-box \
npm run test:benchmark:rtf
```

A sweep of configurations in one process:

```bash
QVAC_AUDIOGEN_GGML_BENCHMARK_MATRIX_JSON='[
  {"ditVariant":"turbo-q4","useGPU":false,"backendHint":"cpu"},
  {"ditVariant":"turbo-q8","useGPU":true,"backendHint":"vulkan"}
]' npm run test:benchmark:rtf:matrix
```

The matrix runner keeps going when an entry fails, so one bad backend does not
cost you the rest of the sweep. Every entry is required: once all of them have
run, the runner reports the failures and exits 1 if there were any. An entry
fails when its benchmark fails or when it wrote no result file of its own; the
runner deletes that file before the entry starts, so a result left by an
earlier sweep cannot stand in for it. The results of the entries that passed
stay in `benchmarks/results`, and the workflow uploads them even when the step
fails, so partial results still reach the aggregator. With no matrix set, a
single `turbo-q4` CPU entry runs.

The runner resolves every entry's result file before the sweep starts. An entry
whose `ditVariant` is not one of the variants below fails without running or
deleting anything. Two entries that would write the same file (same variant,
`useGPU` and sanitized `label`) fail the whole sweep before any entry runs,
because the second entry's cleanup would delete the first one's result; give
them distinct labels. Entries without a `label` get one from their position, so
they never collide.

Every field of an entry is optional except `useGPU`:

| Field | Default | Meaning |
|---|---|---|
| `ditVariant` | `turbo-q4` | `turbo-q4` / `turbo-q8` / `sft`. |
| `useGPU` | `false` | Request the platform GPU backend. |
| `backendHint` | derived | `cpu` / `metal` / `vulkan` / `cuda` / `opencl`. With `useGPU`, selects that backend's first device; see `BACKEND` below. |
| `deviceLabel`, `runnerLabel`, `label` | inherited from the environment | Report labels. |
| `numWarmup`, `numRuns`, `durationS` | matrix-wide env defaults | Per-entry overrides. |
| `inferenceSteps`, `shift` | engine default | `0` also means engine default. |
| `numThreads` | engine default | CPU thread count. |
| `rtfUpperBound` | none | Fails the entry when the mean RTF exceeds it. |

Results land in `benchmarks/results/rtf-benchmark-*.json` (git-ignored). Render
the table:

```bash
node scripts/perf-report/aggregate-audiogen-ggml-rtf.js \
  --dir packages/audiogen-ggml/benchmarks/results \
  --manual-dir packages/audiogen-ggml/benchmarks/manual-results \
  --output /tmp/audiogen-ggml-performance-findings.md
```

### Environment variables

All are optional; every one is read by both the desktop and the on-device lane.

| Variable (prefix `QVAC_AUDIOGEN_GGML_BENCHMARK_`) | Default | Meaning |
|---|---|---|
| `DIT_VARIANT` | `turbo-q4` | `turbo-q4` / `turbo-q8` / `sft`. |
| `USE_GPU` | `false` | Request the platform GPU backend. |
| `BACKEND` | derived | With `USE_GPU`, the GPU backend to load: `metal`, `vulkan`, `cuda` and `opencl` select `MTL0`, `Vulkan0`, `CUDA0` and the OpenCL device, and the load fails when it is missing. Every run must then report that backend. Unset, the engine picks a GPU itself. |
| `DEVICE` / `RUNNER` | empty | Labels carried into the report. |
| `LABEL` | empty | Tag appended to the artifact filename. |
| `WARMUP_RUNS` | `1` | Unmeasured renders before the measured ones. |
| `RUNS` | `3` desktop, `2` mobile | Measured renders. |
| `DURATION_S` | `15` | Target clip length. |
| `INFERENCE_STEPS` / `SHIFT` | engine default | Override the variant's schedule. |
| `NUM_THREADS` | engine default | CPU thread count. |
| `RTF_UPPER_BOUND` | none | Fails the run when the mean RTF exceeds it, on both lanes. |

## Result validation

`runRtfBenchmark` refuses to return a measurement it cannot stand behind, so no
artifact is written, no `[PERF_REPORT_START]` record is emitted and no mobile
test reports success unless all of the following hold:

- every requested measured run completed;
- the mean RTF is finite and positive;
- every run rendered audio samples;
- every run's audio carries energy: peak above 0.1 and RMS above 0.005, the
  floors of the GPU smoke test (the addon normalizes a real render to a peak
  near 0.9);
- every run rendered 50-150% of the requested `DURATION_S` (the LM quantizes
  the request into whole audio codes, so a render lands near the request
  rather than on it);
- every run reports the backend its row asked for: the CPU without `USE_GPU`,
  the `BACKEND` hint with it, or any GPU when the hint is unset;
- peak RSS is positive and at least the average RSS;
- the mean RTF is within `RTF_UPPER_BOUND`, when that is set.

A failure throws with every unmet condition listed at once.

## Requested vs. observed backend

`BACKEND` and `USE_GPU` describe what was *asked for*. A GPU row with a
`BACKEND` hint loads that backend's device explicitly, so it cannot land on
another GPU backend (CUDA on a host that also has Vulkan, say) or fall back to
the CPU. A GPU row without a hint leaves the choice to the engine, which falls
back to the CPU when no GPU backend initializes. Either way, result validation
fails a run whose observed backend does not match the request.

The reported backend and execution provider are always taken from the backend
that actually executed, read back from the run stats. The request is preserved
alongside it as `requested_backend` / `requested_execution_provider`. A GPU
row in the findings table therefore always reflects real GPU work.

The matrix runner additionally honours `MATRIX_JSON` (the sweep) and
`ENTRY_TIMEOUT_MS` (per-entry watchdog, 45 min by default).

## Running in CI

audiogen is on the package CI contract, so the benchmarks run through
`benchmarks.yml`, dispatched with `-f packages=audiogen-ggml`.

**Desktop** is the `benchmark` target, one job per configuration in
`project.json`. Each configuration names a set in `ci/benchmark-matrix.json`
with `--matrix`: every runner sweeps the three
variants on CPU, and GPU-capable runners sweep them again on the platform backend
(Vulkan on linux/win32, Metal on darwin). Artifacts:
`audiogen-ggml-benchmark-<configuration>`. A job fails when the matrix runner
fails or writes no result.

**Mobile** runs when the dispatch sets `run_mobile`, on the chosen platform and
devices. The dispatch's `args` input picks the one matrix row the run measures,
as `key=value` words (`dit_variant`, `use_gpu`, `warmup`, `runs`, `duration`), for
example `args=dit_variant=sft use_gpu=true`; `ci/prepare-mobile.mjs` turns it into
the device environment and runs only the perf tests. The numbers leave the device
inside `[PERF_REPORT_START]` log markers, which the shared extractor scrapes.
Artifacts: `audiogen-ggml-perf-mobile-<platform>-<run number>`.

The `benchmark` target's `report` configuration then runs
`ci/benchmark-report.sh` over every result of the run and renders the findings
table onto the run summary.

`benchmarks.yml`'s `perf-report` job is the weekly cross-addon report. It measures
nothing itself: it re-aggregates the artifacts of the last six `Benchmarks` runs
into `reports/audiogen-ggml-performance.md`, which lands in that run's summary
alongside the other addons. ACE-Step is therefore only as fresh as the last
sweep; nothing dispatches one on a schedule.

## How the findings table is built

`scripts/perf-report/aggregate-audiogen-ggml-rtf.js` folds three input shapes
into one table:

| Shape | File | Produced by |
|---|---|---|
| desktop | `rtf-benchmark-*.json` | `test/benchmark/rtf-benchmark.test.js` |
| mobile | `performance-report.json` | Device Farm log markers, reassembled by `scripts/perf-report/extract-from-log.js` |
| manual | any JSON under `--manual-dir` | hand-authored, for backends CI cannot cover |

There is one engine (`acestep`); the model axis is the DiT variant. The GPU
backends CI reaches are Vulkan (linux, win32, Android) and Metal (darwin, iOS).
CUDA and OpenCL sit outside the default audiogen-cpp cascade and appear only
from a manual drop or an explicit backend hint. `other-gpu` is what the report
builder emits for a ggml backend id it has no name for.

Manual records are validated rather than coerced: an unknown DiT variant or
backend is rejected with a warning naming the offending value, because reporting
it under a valid-looking label would publish a wrong number.

Rows are keyed on both the observed and the requested backend before duplicates
are folded, so a GPU request that fell back to CPU stays distinct from a genuine
CPU run on the same device and variant. Such a row renders as
`cpu (requested vulkan)` and is counted under the table; it never counts as
coverage for the backend it asked for.

Mobile artifacts carry the shared extractor's per-workflow `run_number`, which is
not a run id, so the `Run` column is filled in from elsewhere. The summarize
workflow passes its own `github.run_id` as `--run-id`, since every artifact it
downloads comes from that run.

That single id cannot describe a report spanning several sweeps, so the weekly
aggregation instead passes `--workflow "Benchmark Performance (AudioGen GGML)"`
and `--runs 6`. The script fetches the artifacts itself and reads each row's run
id from the directory `gh run download` stages it under, which is named for the
run. Point `--dir` at a tree of your own without that layout and the column stays
empty rather than showing a number that cannot be resolved.

## Backends CI cannot reach

CUDA and OpenCL are outside the default audiogen-cpp backend cascade, and some
hardware simply is not in the runner pool. Drop a JSON record into
`benchmarks/manual-results/` and the aggregator will fold it into the same
table — see the README there.
