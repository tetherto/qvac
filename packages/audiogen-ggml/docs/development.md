# Development

This page covers building the addon from source, running the tests, how CI
runs them, fuzzing, and benchmarking.

## Build from source

To build the native addon from source in a repository checkout:

```bash
cd packages/audiogen-ggml
npm install
npm run build
```

A source build becomes loadable once `npm run link:platform` (run by
`npm run build:native`) stages it as the host's platform package in
`node_modules/`. See [Installation](installation.md) for how platform
packages work.

## Tests

The package scripts run each test layer:

```bash
npm test                  # type checks, unit tests and integration tests
npm run test:unit         # JS unit tests, script tests and the package contract test
npm run test:integration  # JS integration tests
npm run test:cpp          # build and run the C++ tests (audiogen_ggml_tests)
npm run lint              # prettier, lunte, eslint and type checks
```

The scripts that run npm themselves (the unit and type checks, and the
benchmark matrix) go through `scripts/npm-cli.js`, which runs npm's own
`npm-cli.js` with the current Node instead of spawning the `npm.cmd` shim, so
they work on Windows without a shell.

The CI model manifest provisions only ACE-Step, because the QVAC registry has
no MiniMax-Music3 files. The MiniMax generation tests run where
`AUDIOGEN_TEST_MINIMAX_MODELS_DIR` names an LM and synthesis GGUF pair, and
otherwise skip. They render on the CPU, on the GPU unless `NO_GPU=true`, and,
on macOS, through Core ML when `AUDIOGEN_TEST_MINIMAX_COREML_PROFILE_DIR` names
the compiled profile that matches the pair. Set
`AUDIOGEN_TEST_MINIMAX_REQUIRED=1` to fail instead of skipping when no pair is
provisioned.

## Continuous integration

The C++ tests run through the CI contract's `cpp:build` and `cpp:tests` targets
on the Ubuntu 22.04 CPU runner, with two build workers. Addon-level C++ tests
remain a stub. Only trusted default-branch runs save the shared vcpkg cache;
`cache-warm.yml` warms it on pushes that touch cache inputs, every 2 days, and
on dispatch. See [the package CI contract](../../../docs/ci/workflow-standard.md).

## Fuzzing

The JS-adapter number parsers have a [Google FuzzTest][fuzztest] target,
`audiogen-config-parse-fuzz`. Fuzzing is Linux-only: it needs clang with
libFuzzer and AddressSanitizer, CMake 3.25 or newer, [vcpkg](https://vcpkg.io/)
(set `VCPKG_ROOT`) and `bare-make`. The target does not link audiogen-cpp, so
it runs with full ASan and LeakSanitizer.

```bash
npm install
npm run fuzz                     # bounded run of every FUZZ_TEST, as Linux CI does
npm run fuzz:continuous          # coverage-guided, one FUZZ_TEST at a time
npm run fuzz:continuous -- AudiogenConfigParseFuzz.ParseFloatNeverCrashes --fuzz_for=30m
```

Flags other than `--continuous` and `--build-dir` go to the fuzz binary. See
[`docs/architecture/ADDON-FUZZING.md`](../../../docs/architecture/ADDON-FUZZING.md)
for the fuzzing design, the vcpkg-supplied FuzzTest stack, and how to add a
target.

[fuzztest]: https://github.com/google/fuzztest

## Benchmarking

The package ships the Real-Time Factor benchmark it is measured with, so the
numbers can be reproduced on your own hardware:

```bash
npm run test:benchmark:rtf          # one (DiT variant, GPU) combination
npm run test:benchmark:rtf:matrix   # sweep several in one process
```

Both are configured through `QVAC_AUDIOGEN_GGML_BENCHMARK_*` environment
variables. [`benchmarks/RTF-BENCHMARKS.md`](../benchmarks/RTF-BENCHMARKS.md)
documents the metrics, the determinism guarantees and the full variable list.

### `@qvac/audiogen-ggml/test/benchmark-runner`

A subpath export of the shared measurement, used by the on-device harness so the
desktop and mobile lanes report comparable numbers:

```js
const {
  readBenchmarkSettings,
  runRtfBenchmark,
  emitCanonicalReport
} = require('@qvac/audiogen-ggml/test/benchmark-runner')

const settings = readBenchmarkSettings()
const { summary, backend } = await runRtfBenchmark(settings)
emitCanonicalReport(settings, summary, backend)
```

`runRtfBenchmark` throws if the measurement is unusable, so a broken run can
never be reported as a passing one. It throws, listing every unmet condition,
when a measured run is missing, the mean RTF is not finite and positive, a run
rendered no audio, a run's audio is silent (peak at most 0.1 or RMS at most
0.005), a run rendered outside 50-150% of the requested duration, a run
executed on a backend other than the one requested (the CPU without
`USE_GPU`, the `BACKEND` hint with it, or any GPU when no hint is set), memory
readings are implausible, or the mean RTF exceeds
`QVAC_AUDIOGEN_GGML_BENCHMARK_RTF_UPPER_BOUND`. A `BACKEND` hint also makes
the load fail when that backend's device is missing. See
[Result validation](../benchmarks/RTF-BENCHMARKS.md#result-validation) for the
full contract.

This subpath is test tooling, not part of the addon's stable API: it depends on
the runtime providing `bare-os` / `bare-fs`, and it may change without a major
version bump.
