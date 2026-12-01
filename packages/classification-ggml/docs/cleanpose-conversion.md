# CleanPose checkpoint conversion

The [CleanPose authors' archive](https://github.com/chrislin0621/CleanPose#results)
contains two pose models. Each model needs its matching feature bank. The
converter verifies both source hashes before reading their tensor records and
packs both into a single GGUF.

| Profile | Checkpoint inside the archive | Feature bank in the same directory |
|---|---|---|
| `real275` | `log/camera_real/ckpt/epoch_30.pt` | `tensor_list.pkl` |
| `housecat6d` | `log/housecat6d/ckpt/epoch_150.pt` | `tensor_list_housecat6d_100.pkl` |

Use Python 3.11 or newer with NumPy and gguf-py. The conversion reads local
files and can run offline.

```sh
python scripts/convert-cleanpose.py --profile real275 --checkpoint /models/log/camera_real/ckpt/epoch_30.pt --feature-bank /models/log/camera_real/ckpt/tensor_list.pkl --output /models/cleanpose-real275-f32.gguf
```

`--precision f32` is the reference format. `--precision f16` stores the
DINOv2 transformer matrices in F16. `--precision q8_0` quantizes only those
matrices. The geometry and pose weights and the feature bank remain F32.
The reduced-precision profiles require model-level quality validation before
deployment.

The project's [MIT license applies to the CleanPose code](https://github.com/chrislin0621/CleanPose#license).
[DINOv2 code and model weights use Apache-2.0](https://github.com/facebookresearch/dinov2#license).
The CleanPose checkpoint and feature-bank archive has no separate license
statement. Verify redistribution rights before publishing the archive or any
converted GGUF. The addon package does not include these artifacts.
