# Models

This page covers the two BCI model files, how to download them together with the test fixtures, and how to convert a BrainWhisperer checkpoint into them.

## Download the model files

To run an example you need the BCI model files and (for batch mode) the test fixtures. The download script fetches the **model files from the QVAC model registry** (no GitHub CLI, no auth) and the **neural-signal fixtures from the `bci-test-assets-v0.1.0` release tarball** (the fixtures aren't in the registry yet). The repository is private, so set `GITHUB_TOKEN` (or `GH_TOKEN`) for the fixtures download; `BCI_FIXTURES_URL` overrides the source entirely.

```bash
cd packages/bci-whispercpp
npm install   # installs @qvac/registry-client (devDependency)

# Download model files (ggml-bci-windowed.bin + bci-embedder.bin) + test fixtures
npm run download-models
# node scripts/download-models.js --models    # models only (from the registry)
# node scripts/download-models.js --fixtures  # fixtures only
# node scripts/download-models.js --force     # re-download even if present
```

The models land in `models/` and the neural-signal fixtures in `test/fixtures/`.

By default the examples look for `models/ggml-bci-windowed.bin` (with `bci-embedder.bin` alongside it). Override with `WHISPER_MODEL_PATH=/path/to/ggml-bci-windowed.bin` or by passing the model path as the final argument.

> The model files come from the [`qvac` model registry](https://github.com/tetherto/qvac/tree/main/packages/registry-server) (engine `@qvac/bci-whispercpp`, S3 source `qvac_models_compiled/bci-whispercpp/...`). If you already have them locally, skip the download step and point `WHISPER_MODEL_PATH` at your copy. The fixtures URL can be overridden with `BCI_FIXTURES_URL`.

## Model conversion

- BrainWhisperer reference (Python): the model checkpoints converted by `scripts/convert-model.py`

### Prerequisites

- **Python 3** with `numpy`, `torch`, and `transformers` (`pip install numpy torch transformers`)

### Convert a checkpoint

Convert a trained BrainWhisperer checkpoint. This produces **two files**, both required for inference:

| File | Size | Description |
|------|------|-------------|
| `ggml-bci-windowed.bin` | ~84 MB | GGML model: whisper encoder/decoder (LoRA-merged), tokenizer, positional embedding, windowed attention header |
| `bci-embedder.bin` | ~24 MB | Day projection weights: low-rank A·B matrices per recording day, month projections, session-to-day mapping |

```bash
python3 scripts/convert-model.py \
  --checkpoint /path/to/epoch=93-val_wer=0.0910.ckpt
```

Both files are written to `models/` by default. All flags are optional:

| Flag | Default | Description |
|------|---------|-------------|
| `--output` | `models/ggml-bci-windowed.bin` | GGML model output path |
| `--embedder-output` | `models/bci-embedder.bin` | Embedder weights output path |
| `--day-idx` | `1` | Day index for baked positional embedding |
| `--window-size` | `57` | Windowed attention size (0 to disable) |
| `--last-window-layer` | `3` | Last encoder layer with windowed attention |
| `--f32` | off | Use f32 for all tensors (avoids f16 precision loss, ~2x larger) |

**Important:** By default both files must be in the same directory at runtime — the addon resolves `bci-embedder.bin` next to the GGML model file and will fail if it is missing. To store the embedder elsewhere, pass an explicit path via `files.embedder` (see [Constructor](api.md#constructor)).
