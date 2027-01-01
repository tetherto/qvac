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
1 + floor, 5% unless `--floors` sets it. It turns the run red only with a floor of at most 15% from `--floors`, and
then only if a second A/B of its runtime in fresh processes finds it again: CI reruns the flagged runtimes with
`perf:run -- --runtimes <runtimes> --records confirm.ndjson` and reports with `--confirm confirm.ndjson`. A failed
process turns the run red too. A metric whose interval crosses the floor reads _inconclusive_, and so does a runtime
with too few clean rounds; a workload only one version runs reads _skipped_. The layer column points at the cause:

- **Python client**: Python regressed and Node held, which includes the `bare-sidecar` Bare the client starts the
  worker on; _shared with Node_ when both regressed.
- **SDK overhead**: Node regressed and Bare did not; _shared with Bare_ when both did.
- **inference engine**: Bare regressed beyond the addon's own stats.
- **addon**: the addon's own TTFT or tokens/s regressed.
- _unclear_: the comparison that would settle it, such as Bare's for a Node regression, is inconclusive.

Changed default model config and changed packages are listed under the tables; sizes are reported, never red.

## In CI

`.github/workflows/sdk-perf.yml` runs nightly on main on each self-hosted GPU pool (macOS, Linux CUDA, Windows): an A/B
of main against `@qvac/sdk@latest` in Node, Bare and Python, and an A/A of the release against itself whose results
calibrate the pool's floors. A failed nightly comments on the open `SDK perf check failing on main` issue or opens one,
with the A/B and A/A summaries. Each run keeps its records as the `sdk-perf-<check>-<os>` artifact for 90 days. Dispatch
the workflow to compare another ref or baseline; `platforms` (for example `linux` or `android,ios`) runs only those
pools and phones.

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

## Calibration

Every nightly A/A appends its lower CI bounds to the `sdk-perf-history` artifact, which each nightly carries forward,
once per workflow run, so a re-run adds nothing. `calibrate.mjs` reads a pool's A/A runs of the last eight weeks and
sets each metric's floor to the smallest whole percent, at least 5%, that no run's lower bound exceeds, after leaving
out up to 5% of the runs, and at least one: each step leaves out the runs that set one metric's floor, tied ones
together, choosing the step that lowers the floors most per run. A pool needs 14 A/A runs in that window before it has
floors; until then its regressions are report only, and the run warns how many it has. A night whose A/A is missing or
has too few clean pairs adds nothing, with a warning.

## Mobile

An A/B run also measures the candidate on an Android and an iOS phone on Device Farm, report only. One app holds one SDK
version and two sessions can land on different phones, so the release is measured in its own session and kept as the
`sdk-perf-mobile-baseline` artifact. Later scheduled runs reuse it while the release, the app (`perf/mobile/app`), its
build config (`qvac-test.config.js` and the Metro config), the packages pinned in the release build and the test-suite
source that builds it stay the same, and while its session ran every round. A night whose two sessions ran on a
different device model or OS compares nothing, and the next scheduled run measures the release again.
`SDK_PERF_ANDROID_DEVICE_FARM_POOLS` and `SDK_PERF_IOS_DEVICE_FARM_POOLS` list the Device Farm pools it runs on, in the
format of `SDK_<PLATFORM>_DEVICE_FARM_POOLS`: one pool of one device model each, since the report compares the two
versions only when both ran on the same model.

The perf app (`perf/mobile`) is built apart from the e2e app and runs 13 rounds in one session: heartbeat, embeddings,
and the Llama load, TTFT, inter-token latency and tokens/s, with the app's peak memory (PSS on Android, footprint on
iOS) during each round. Round 0 is a warm-up. Each metric gets a ratio of medians and a 95% interval over rounds, with
no regression state until a mobile A/A calibrates a floor: the two sessions often run on different units of the model.
Peak memory is compared only when both sessions measured the same kind (Android falls back from PSS to USS). Cold start
(one per session) and app size are listed without an interval.

To run it on a phone, start the broker `run:local` uses (WebSockets on port 8080, see `../README.md`), then for each
arm:

```bash
export MQTT_PROTOCOL=ws MQTT_PORT=8080 MQTT_PATH=
# Android over USB
adb reverse tcp:8080 tcp:8080
MQTT_HOST=127.0.0.1 node perf/mobile/device.mjs build --platform android --arm baseline   # or --arm candidate
adb install -r perf-out/mobile/baseline-android.apk
# iOS on the same Wi-Fi, signed with your Apple Development team
MQTT_HOST=<this machine's LAN IP> QVAC_IOS_TEAM_ID=<team> QVAC_IOS_BUNDLE_ID=io.tether.qvac-test-consumer-mobile-<you> \
  node perf/mobile/device.mjs build --platform ios --arm baseline
xcrun devicectl device install app --device <udid> perf-out/mobile/baseline-ios.ipa

MQTT_HOST=127.0.0.1 node perf/mobile/device.mjs produce --platform <platform> --arm baseline # then open the app
node perf/mobile/report.mjs                                                                 # once both arms have run
```

## Triage

1. Open the run's summary. A regression names its layer.
2. Download the `sdk-perf-ab-<os>` artifact and check `setup.json` (versions, sizes) and the `noise` of each record.
   Many retried or noisy rounds point at the machine, not the code: re-run before bisecting.
3. Reproduce locally on a quiet machine: check out the commit and run the commands above with
   `npm run perf:setup -- --baseline <release>`.
4. Fix it, or accept it as above with a link to the cause on the tracking issue.
