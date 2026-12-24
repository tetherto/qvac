# Development

This page covers building the addon from source, running its tests,
validating the native dependencies and running the benchmarks.

## Contents

- [Prerequisites](#prerequisites)
- [Native dependencies](#native-dependencies)
- [Build](#build)
- [Test](#test)
- [OpenMOSS native dependency validation](#openmoss-native-dependency-validation)
- [Benchmarking](#benchmarking)
- [Reporting issues](#reporting-issues)

## Prerequisites

- **CMake** ≥ 3.25, **Git** with submodule support, a **C++20** compiler
  - Linux: Clang/LLVM 22 with libc++ (`clang libc++-dev libc++abi-dev`)
  - macOS: Xcode command-line tools
  - Windows: Visual Studio 2019+ or Build Tools
- **vcpkg** — clone it, run `bootstrap-vcpkg.sh`/`.bat`, and export
  `VCPKG_ROOT=/path/to/vcpkg`
- No GPU SDK is needed to build: the backends are prebuilt in the
  `@qvac/fabric` runtime that `npm install` fetches

## Native dependencies

- `qvac-lib-inference-addon-cpp` — C++ addon framework (vcpkg port; version pinned in `vcpkg.json`)
- `@qvac/fabric` — the shared ggml runtime the addon links, with every GPU backend it ships (npm dependency)
- Speech source — pinned native Whisper and Parakeet engines, built against npm Fabric headers
- Bare runtime — see `engines.bare` in `package.json`
- Linux requires Clang/LLVM 22 with libc++

## Build

```bash
git clone https://github.com/tetherto/qvac.git
cd qvac/packages/asr-ggml
git submodule update --init --recursive
npm install
npm run build          # build:ts (TypeScript) + build:native (bare-make)
```

`build:native` runs `bare-make generate`, `bare-make build`,
`bare-make install` and `npm run link:platform`, which stages
`prebuilds/<host>/` as `node_modules/@qvac/asr-ggml-<host>`: `#host-addon`
only ever loads a platform package.

## Test

The C++ tests run through the CI contract's `cpp:build` and `cpp:tests` targets,
with the shared vcpkg cache and two build workers. C++ test failures block the
merge guard. See [the package CI contract](../../../docs/ci/workflow-standard.md)
for cache warming and resource settings.

```bash
npm test                              # complete standard gate
npm run test:all                      # same aggregate, named explicitly
npm run test:unit
npm run test:package                  # packed tarball and consumer contract
npm run test:integration              # standard suites for every engine
npm run test:integration:whisper
npm run test:integration:parakeet
npm run test:cpp                      # native gtest suite
npm run lint
```

The standard integration gate covers representative transcription
correctness, streaming, validation, and lifecycle behavior. Accuracy,
long-audio, cold-start, GPU, and C++ suites stay explicit because they need
specialized models, hardware, timing conditions, or toolchains:
`test:integration:accuracy`, `test:integration:long`,
`test:integration:cold-start`, `test:integration:gpu` (both engines; also
`test:integration:whisper:gpu` and `test:integration:parakeet:gpu`), and
`test:cpp`. ASR CI runs each engine's GPU suite on every integration host;
both assert the backend the run actually selected, and skip on hosts that
export `NO_GPU=true`.
On CPU the standard suites run only brief inference, one short transcription
per test. Multi-run, long-audio and paced streaming tests run on the GPU and
are skipped when `NO_GPU=true`, as on the CPU-only CI rows.
`test:integration:live-stream-simulation` runs only the long-lived Whisper
stream test; the misspelled `test:integration:live-stream-simultion` remains
as a temporary alias.

The MOSS-Transcribe-Diarize integration test (`moss-transcribe.test.js`, part of
`test:integration:parakeet`) runs when `QVAC_TEST_MOSS_TRANSCRIBE_GGUF` points
at a GGUF and is skipped otherwise; the C++ suite transcribes a real recording
when `QVAC_TEST_MOSS_TRANSCRIBE_GGUF` and `QVAC_TEST_MOSS_TRANSCRIBE_AUDIO`
(16 kHz s16le raw) are set. To check a specific backend with the JS integration
test, also set `QVAC_TEST_MOSS_TRANSCRIBE_BACKEND=cuda`, `vulkan` or `metal` (or
an exact device name). It asserts the resolved backend before transcription; a missing
requested backend fails instead of silently validating CPU. An explicit selector
also fails if the model or audio fixture is missing; only the default `auto`
mode permits optional-fixture skips. Selectors are case-sensitive, matching
native device names. Run these model
tests on provisioned hardware with sufficient memory. Mocked JS forwarding
tests and the C++ option-mapping tests do not establish GPU execution.

The Cohere Transcribe 2.0 integration test (`cohere-transcribe.test.js`, also
part of `test:integration:parakeet`) runs when `QVAC_TEST_COHERE_TRANSCRIBE_GGUF`
and `QVAC_TEST_COHERE_TRANSCRIBE_ENCODER` point at the two model files. The C++
suite also needs `QVAC_TEST_COHERE_TRANSCRIBE_AUDIO` (16 kHz s16le raw), and
uses the GPU with `QVAC_TEST_COHERE_TRANSCRIBE_GPU=1`.

Typical loop: `npm install && npm run build && npm run test:integration`.

## OpenMOSS native dependency validation

The exact native dependency versions are declared in [vcpkg.json](../vcpkg.json).
The registry configuration is declared in
[vcpkg-configuration.json](../vcpkg-configuration.json).
The native dependency provides the explicit MOSS backend selector used by the
addon; validate the packaged addon against the checked-in manifests.

On a provisioned Linux NVIDIA host with CUDA 13, Vulkan drivers, sufficient
memory, and package development dependencies installed, run from this package:

```sh
# Bound both dependency compilation and addon compilation.
export VCPKG_MAX_CONCURRENCY=2 CMAKE_BUILD_PARALLEL_LEVEL=2
npm run build:ts
bare-make generate --build build-moss -D BUILD_TESTING=OFF
bare-make build --build build-moss --parallel 2
bare-make install --build build-moss
npm run link:platform

# Stage the full MOSS GGUF and examples/samples/LastQuestion_long_ES.raw first.
: "${QVAC_TEST_MOSS_TRANSCRIBE_GGUF:?Set this to the provisioned MOSS GGUF}"
export QVAC_TEST_MOSS_TRANSCRIBE_GGUF
node_modules/.bin/brittle -r test/integration/all.js test/integration/moss-transcribe.test.js
QVAC_TEST_MOSS_TRANSCRIBE_BACKEND=cuda INTEGRATION_TEST_TIMEOUT=1800 \
  bash test/integration/parakeet-run-tests.sh
QVAC_TEST_MOSS_TRANSCRIBE_BACKEND=vulkan INTEGRATION_TEST_TIMEOUT=1800 \
  bash test/integration/parakeet-run-tests.sh
```

On a Vulkan-only Linux host run only the Vulkan command. These checks must execute both default-prompt and hotword
transcription and assert the selected backend; an explicit backend run fails
when a fixture is missing. Registry dry-runs, forwarding tests, and compilation
alone do not validate packaged addon GPU inference. Run packaged validation on
the same source revision and native dependencies that will be shipped.

## Benchmarking

Accuracy (WER / CER / AraDiaWER) and RTF benchmarks live under
[`benchmarks/`](../benchmarks) and are engine-keyed throughout:

- [`benchmarks/server/`](../benchmarks/server/README.md) — one bare HTTP server;
  `POST /run` takes an `engine: "whisper" | "parakeet"` discriminator.
- [`benchmarks/client/`](../benchmarks/client/README.md) — one Python client;
  `src/main.py` dispatches on the config's required top-level `engine:` key
  over `src/whisper/` and `src/parakeet/`.
- `benchmarks/client/config/config-whisper*.yaml` (incl. three Common Voice
  Arabic variants) and
  `config-parakeet{,-unified,-ctc,-eou,-sortformer,-indic-conformer}.yaml`.
- `benchmarks/manual-results/{whisper,parakeet}/` — drop RTF artifacts for
  backends CI cannot host.
- `benchmarks/ci/` — the HuggingFace → GGML conversion step the accuracy
  workflow uses for whisper's `custom_model_repo` input.

```bash
# accuracy
cd benchmarks/client && poetry install
poetry run python -u -m src.main --config config/config-whisper.yaml
poetry run python -u -m src.main --config config/config-parakeet.yaml

# RTF matrix (engine-keyed entries via QVAC_ASR_GGML_BENCHMARK_MATRIX_JSON)
npm run test:benchmark:rtf:matrix
```

`scripts/trigger-benchmark.sh -e whisper|parakeet` dispatches the CI accuracy
workflow. Aggregated historical results:
[`benchmarks/results/results_summary.md`](../benchmarks/results/results_summary.md).

### Core ML (Apple Neural Engine) RTF lanes

On darwin the parakeet TDT matrix also has `coreml` lanes, which run the
FastConformer **encoder** on the Neural Engine via an exported
`<stem>-encoder.mlmodelc` sidecar while the TDT decoder stays on Metal. Add
`"coreml": true` to a parakeet matrix entry:

```json
{ "engine": "parakeet", "modelType": "tdt", "quant": "f16", "useGPU": true, "coreml": true }
```

Three things are worth knowing before touching these lanes:

- **The sidecar is presence-driven.** parakeet.cpp derives the sidecar path
  from the GGUF path and strips a trailing quant tag, so one
  `parakeet-tdt-0.6b-v3-encoder.mlmodelc` serves the f16/q8_0/q4_0 GGUFs. It
  therefore cannot live in `models/` — every CPU and Metal lane would silently
  start measuring the ANE. Core ML entries run against an isolated
  `models/coreml/` copy instead, staged by the matrix runner.
- **The export is traced at one mel length.** That length is the TDT
  sidecar's fixed capacity: shorter utterances are zero-padded up to it and
  longer ones use ggml unless the export has a validated seam policy. Only an
  input matching the capacity runs as a single unpadded pass. The lanes'
  sidecar is therefore sized to the benchmark's own sample —
  `examples/samples/sample.raw` (20.13 s ⇒ `1 + 322137/160` = **2014** mel
  frames). Changing that sample means re-exporting, or the lane measures
  padding or windowing. A variable-length (`--flexible`) export exists but
  places **zero** ops on the ANE, so it is for numerical checks only, never for
  benchmarking.
- **A lane can never publish a mislabelled number.** `activeBackend` is derived
  from each measured run's `encoderUsedCoreml` stat, which reports where that
  run's encoder actually ran. The benchmark refuses to *write* an artifact when
  a Core ML lane has any run whose encoder fell back to ggml, or when a
  non-Core ML lane has any run on Core ML. The check runs before the artifact
  is written, because the artifact is written before the test's own
  assertions run.

Sidecars are pinned in the `sidecars` object of
[`test/integration/models.manifest.json`](../test/integration/models.manifest.json)
and staged by `scripts/stage-integration-models.mjs`. **Until a bundle is
published there the Core ML lanes skip themselves loudly** and the rest of the
matrix is unaffected.

To produce a sidecar, use `export-encoder-coreml.py` from the `speech-cpp`
source tree at the ref pinned in `vcpkg.json`, seeded with an **f16 or f32**
GGUF so the sidecar every quant tier shares carries unrounded weights:

```bash
python scripts/export-encoder-coreml.py \
  --gguf models/parakeet-tdt-0.6b-v3.f16.gguf \
  --n-mel-frames 2014 \
  --out parakeet-tdt-0.6b-v3-encoder.mlpackage \
  --compile-dir models/coreml
```

It prints the op placement; a good export is overwhelmingly `NeuralEngine`
(the reference export is `NeuralEngine=1334, GPU=14, CPU=1`).

Measured on an Apple M1 Pro (macOS 15.1.1, addon 0.4.2, `sample.raw`, 5 runs
per lane) — full artifacts in
[`benchmarks/manual-results/parakeet/`](../benchmarks/manual-results/parakeet):

| Quant | CPU | Metal | Core ML | ANE vs Metal |
|-------|-----|-------|---------|--------------|
| f16   | 0.09614 | 0.00751 | **0.00625** | 1.20x |
| q8_0  | 0.04246 | 0.00847 | **0.00706** | 1.20x |
| q4_0  | 0.04269 | 0.00718 | **0.00566** | 1.27x |

Mean RTF, lower is better. The ANE encoder costs peak RSS (~+120-180 MB over
the Metal lane) and additional load time to initialise the sidecar, so it pays
off across many utterances in one process rather than for a single short one.

## Reporting issues

For questions or issues, please open an issue on the GitHub repository.
