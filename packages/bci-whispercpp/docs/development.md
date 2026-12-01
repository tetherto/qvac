# Development

This page covers building the addon from source, running its test suites, and the accuracy results of native inference against the reference model.

## Prerequisites

- **Bare runtime** >= 1.24.0
- **CMake** >= 3.25
- **vcpkg** with `VCPKG_ROOT` environment variable set
- vcpkg registry: [`qvac-registry-vcpkg`](https://github.com/tetherto/qvac-registry-vcpkg)

## Build from source

```bash
cd packages/bci-whispercpp
npm install
VCPKG_ROOT=/path/to/vcpkg npm run build
```

## Tests

The C++ tests run through the CI contract's `cpp:build` and `cpp:tests` targets,
with the shared vcpkg cache and two build workers. C++ test failures block the
merge guard. See [the package CI contract](../../../docs/ci/workflow-standard.md)
for cache warming and resource settings.

| Script | Purpose |
|--------|---------|
| `npm run test:unit` | JS unit tests (`brittle-bare test/unit/*.test.js`) — no model required |
| `npm run test:integration` | JS integration tests against the native addon — requires `WHISPER_MODEL_PATH` |
| `npm run test:integration:smoke` | Only the addon suite (`test/integration/addon.test.js`); the darwin-x64 CI leg runs this instead of the full suite |
| `npm run test:cpp` | C++ unit tests (GoogleTest); builds only the test binary with `BUILD_TESTING=ON` and leaves `prebuilds/` untouched |
| `npm run test:dts` | Type-checks the published `index.d.ts` |
| `npm test` | Runs `test:unit` + `test:integration` |

On CPU the integration suite runs only brief inference, one decode per test.
The WER sweep, the multi-window streaming tests and the accuracy regression
run on the GPU and are skipped when `NO_GPU=true`. With `NO_GPU=true` the
remaining `addon.test.js` tests request `use_gpu: false`, so a CPU-only runner
that still exposes a GPU device (the darwin-x64 VM's Metal "Apple Paravirtual
device") decodes on the CPU backend.

```bash
# JS unit tests
npm run test:unit

# JS integration tests
WHISPER_MODEL_PATH=./models/ggml-bci-windowed.bin npm run test:integration

# C++ unit tests
VCPKG_ROOT=/path/to/vcpkg npm run test:cpp

# .d.ts typecheck
npm run test:dts
```

Integration tests require both `ggml-bci-windowed.bin` and `bci-embedder.bin` to be present in the same directory, plus the neural-signal fixtures. The quickest way to get them is `npm run download-models` (see [Download the model files](models.md#download-the-model-files)); alternatively produce the models yourself via [Model conversion](models.md#model-conversion).

## Evaluation

Native GGML inference matches the Python BrainWhisperer reference on all test samples:

| Sample | Ground Truth | GGML Native Output | WER |
|--------|-------------|-------------------|-----|
| 0 | "You can see the code at this point as well." | "You can see the good at this point as well." | 10.0% |
| 1 | "How does it keep the cost down?" | "How does it keep the cost down?" | 0.0% |
| 2 | "Not too controversial." | "Not too controversial." | 0.0% |
| 3 | "The jury and a judge work together on it." | "The jury and a judge work together on it." | 0.0% |
| 4 | "Were quite vocal about it." | "We're quite vocal about it." | 20.0% |
| **Average** | | | **6.0%** |
