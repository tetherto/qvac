# Unit Test Models

This directory contains NMT models required for C++ unit tests.

## Required Models

| Model | Size | Purpose |
|-------|------|---------|
| `ggml-indictrans2-en-indic-dist-200M-q4_0.bin` | ~122M | English → Indic (IndicTrans tests) |
| `berg-en-it/` (`model.enit.intgemm.alphas.bin`, `vocab.enit.spm`) | ~36M | English → Italian Bergamot model (`BergamotValidation.LoadingAModelKeepsTheHostErrorHandlers` and the Bergamot model tests) |

The Bergamot model downloads with one command, which then checks both files:

```bash
npm run test:cpp:models
```

## Setup Options

### Option 1: Using HyperdriveDL (Recommended - No AWS Needed)

Run the JS examples to download models via peer-to-peer network, then create symlinks:

```bash
# Step 1: Download models by running examples
bare examples/indictrans.js          # Downloads IndicTrans model

# Step 2: Create symlinks for C++ tests
mkdir -p models/unit-test
ln -sf ../ggml-indictrans2-en-indic-dist-200M.bin models/unit-test/ggml-indictrans2-en-indic-dist-200M-q4_0.bin

# Step 3: Run tests
./build/addon/tests/addon-test
```

### Option 2: Run Only Tests That Don't Need Models

```bash
# Bergamot validation tests that need no models
./build/addon/tests/addon-test --gtest_filter="BergamotValidationTest.*:BergamotBatchTest.*:NmtConfigTest.*"
```

## What Happens If Models Are Missing?

- Tests that require missing models will be **skipped** with `GTEST_SKIP()`
- You'll see messages like: `Model not found: ... See models/unit-test/README.md for setup instructions.`
- The `BergamotValidationTest` fixture tests still **run** (they don't need models)

## CI/CD

CI stages these models from the pinned registry snapshots listed under the
`cpp:tests` target in `test/integration/models.manifest.json`, then runs
`bare ci/cpp-models.js` before the tests. That check fails the job if either
Bergamot file is missing, so a renamed or absent file can't let those tests
skip silently.

## Verifying Setup

```bash
ls -la models/unit-test/
```

You should see `.bin` files (or symlinks pointing to `../model.bin` etc.).
