# WorldGround3D-Bench through the addon

These scripts run [WorldGround3D-Bench](https://huggingface.co/datasets/VCLab-PolyU/WorldGround3D-Bench) (17,371 free-form queries over 9,261 images) through the `WorldGround3D` class of this package. They write predictions that the benchmark's official scorer reads, so the addon gets the same metrics as the upstream PyTorch model: ODS, AP, ATE, ASE, AOE and zero-target accuracy at a score of 0.35.

There are three steps:

1. **Export** (`export_bench.py`, Python): writes the queries and their images from a local copy of the dataset.
2. **Run** (`run.js`, Bare): runs each query through the addon and writes one prediction file per query.
3. **Score**: the upstream scorer, `python -m evalkit.worldground3d`.

Only the scorer needs the upstream code. The addon run needs no Python.

## 1. Export the queries

Download the benchmark as the [upstream evaluation guide](https://github.com/PolyU-VCLab/WorldGround3D/blob/fea5519646def6cb839451e0ea9bffb03dfb92ca/docs/EVALUATION.md) describes. For example, from a WorldGround3D checkout:

```sh
python -m evalkit download worldground3d_bench --data-root /data/WorldGround3D-Bench
```

Then export it. Only `pyarrow` is needed:

```sh
python export_bench.py --data-root /data/WorldGround3D-Bench --out /work/bench
```

The export holds `manifest.jsonl` (one query per line, with the image file, size and camera intrinsics), `images/` (each image once, byte for byte as the dataset stores it, about 3.4 GB) and `export.json` (the dataset revision and counts). The exporter reads rows and images the same way the upstream evaluation does.

`--limit N` exports a smoke subset instead: a query with no target, one with one target, one with two, then the dataset order. This is the same choice as the upstream `--limit`.

## 2. Run the addon

Build the package (`npm run build`), then run from `packages/classification-ggml`. Relative paths resolve against the working directory:

```sh
bare benchmarks/worldground3d/run.js --bench /work/bench --out /work/run \
  --head  worldground3d-2b-head-f16.gguf \
  --text  worldground3d-2b-text-q8_0.gguf \
  --mmproj worldground3d-2b-mmproj-f16.gguf
```

| Option | Default | Meaning |
|---|---|---|
| `--intrinsics` | `both` | `provided` passes each query's camera intrinsics. `predicted` lets the model predict the camera. `both` runs each query in both modes, back to back, so the second mode reuses the encoded image. |
| `--backend` | GPU, then CPU | A GGML device name, such as `MTL0`, `CUDA0` or `CPU`. |
| `--threads` | the addon's default | CPU threads. |
| `--limit` | all | Run only the first N queries of the manifest. |

The runner follows the upstream protocol:
- each query's text goes in as a referring phrase;
- it keeps up to 100 detections per query, by score, with no score threshold.

Queries on the same image run one after another, so every query after an image's first reuses its encoded image.

Each mode writes `<out>/<mode>/queries/<id>.json`, the same per-query files as the upstream evaluation. Each file has:
- `id`, `record_id`, `query` and `intrinsics_mode`, as upstream;
- `image`, the exported image file, `image_checksum`, a checksum of its bytes, and in `provided` mode `intrinsics_3x3`, the camera the query ran with;
- `intrinsics_source`: `input` or `predicted`;
- `predictions`: each with `score`, `center_cam_xyz` (metres), `dimensions_lwh_m`, and `rotation_cam_3x3`, a row-major rotation from the box's local axes to camera axes.

These are the field names of the scorer's `local_xyz_lwh_v1` convention; the scorer ignores the other fields. A query with no detections gets an explicit empty list.

A stopped run resumes. The first run in `<out>` writes `<out>/run.json`: the dataset revision, checksums of the three model files and of the addon and Fabric prebuilds and the backends Fabric loads (the Linux x64 CUDA package, or the folder `QVAC_FABRIC_BACKENDS_DIR` names), the platform, `--backend`, `--threads`, the inference settings, and the kind of backend the first call ran on (CPU, Metal, CUDA and so on). A run whose own differ stops with an error rather than mix its predictions with the earlier ones, so a different model, build or device needs another `--out`. Without `--backend` the check sees only the kind of backend, not which device: pass `--backend`, such as `CUDA0`, to keep a run on one device. Checksumming the models takes about a second per 2 GB. The runner then checks that each file it finds answers its query, image checksum, mode and intrinsics, keeps it, and runs only the missing ones.

The exporter checks every image against its name, the SHA-256 of its bytes, and rewrites any exported image whose bytes changed.

Progress goes to stderr as JSON lines. `<out>/summary.json` records the last run:
- how many files it wrote and kept, and the model files;
- per-call times, split into calls that encoded their image and calls that reused one;
- `rejected_by_scorer`: predictions that would fail the scorer's box checks. It should be 0.

## 3. Score

Use a WorldGround3D checkout at upstream commit `fea55196` with the pinned WildDet3D scorer. Its [scorer setup](https://github.com/PolyU-VCLab/WorldGround3D/blob/fea5519646def6cb839451e0ea9bffb03dfb92ca/docs/EVALUATION.md#scorer-setup) describes it. Score each mode into a new, empty directory:

```sh
export WILDDET3D_ROOT=/path/to/WildDet3D
for mode in provided predicted; do
  python -m evalkit.worldground3d --data-root /data/WorldGround3D-Bench \
    --predictions /work/run/$mode/queries --out /work/run/$mode/metrics \
    --prediction-convention local_xyz_lwh_v1 --workers 8
done
```

`metrics.json` holds every group. `canonical_summary.json` holds the headline ODS, and `zero_target_summary.json` the zero-target accuracy. `input_validation.json` counts `invalid_predictions`, which should be 0.

The scorer accepts only a complete run: one file per query, all 17,371. A smoke subset is for checking the setup, not for scoring.
