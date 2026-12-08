# CleanPose checkpoint conversion

The [CleanPose authors' archive](https://github.com/chrislin0621/CleanPose#results)
contains two pose models. Each model needs its matching feature bank. The
converter verifies both source hashes before reading their tensor records and
packs both into a single GGUF.
The converter omits the training-only reconstruction head. Older GGUFs that
contain it still load and use the same inference tensors.

| Profile | Checkpoint inside the archive | Feature bank in the same directory |
|---|---|---|
| `real275` | `log/camera_real/ckpt/epoch_30.pt` | `tensor_list.pkl` |
| `housecat6d` | `log/housecat6d/ckpt/epoch_150.pt` | `tensor_list_housecat6d_100.pkl` |

Use Python 3.11 or newer with NumPy and gguf-py. The conversion reads local
files and can run offline.

```sh
python scripts/convert-cleanpose.py --profile real275 --checkpoint /models/log/camera_real/ckpt/epoch_30.pt --feature-bank /models/log/camera_real/ckpt/tensor_list.pkl --precision f16 --output /models/cleanpose-real275-f16.gguf
```

`--precision f32` is the reference format. `--precision f16` stores the
DINOv2 transformer matrices in F16. `--precision q8_0` quantizes only those
matrices. The geometry and pose weights and the feature bank remain F32.

## Precision used in desktop CI

| GGUF precision | REAL275 | HouseCat6D |
|---|---:|---:|
| F32 | 140.4 MiB | 142.4 MiB |
| F16 | 99.9 MiB | 101.9 MiB |
| Q8_0 | 80.9 MiB | 82.9 MiB |

These sizes describe the original GGUFs with reconstruction tensors. CI uses
the original F16 files for both profiles and also loads an inference-only
REAL275 file made by removing the reconstruction tensors. F16 saves about
40.5 MiB per checkpoint and
preserves full precision in the geometry and pose layers. Across 48 synthetic
RGB-D inputs, CUDA F16 differed from PyTorch by at most 1.81° of rotation and
1.32 mm of translation. A Vulkan case differed by 7.26° in both F16 and F32
and produced identical outputs at those two precisions. Q8_0 saved another
19 MiB per checkpoint, but one case differed by 22.56° and local timings
showed no speed gain. F32 remains available for debugging numerical
differences. These comparisons used synthetic inputs.

## Licenses

The project's [MIT license applies to the CleanPose code](https://github.com/chrislin0621/CleanPose#license).
[DINOv2 code and model weights use Apache-2.0](https://github.com/facebookresearch/dinov2#license).
The CleanPose checkpoint and feature-bank archive has no separate license
statement. Verify redistribution rights before publishing the archive or any
converted GGUF. The addon package does not include these artifacts.
