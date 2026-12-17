# WorldGround3D-2B checkpoint conversion

[WorldGround3D-2B](https://huggingface.co/VCLab-PolyU/WorldGround3D-2B) is a
Qwen3.5-2B vision-language backbone with a LoRA, plus a detector head that
reads five of its hidden states. It runs from three GGUFs that one conversion
produces together:

| File | Contents | Made by |
|---|---|---|
| text | Qwen3.5-2B language model, LoRA folded in | Fabric's `convert_hf_to_gguf.py`, then `llama-quantize` |
| mmproj | Qwen3.5 vision tower and merger, LoRA folded in | Fabric's `convert_hf_to_gguf.py --mmproj` |
| head | hidden-state fusion, 6-layer 3D decoder, camera and box heads | `scripts/convert-worldground3d.py` |

All three carry the same `worldground3d.bundle_id`, derived from the pinned
checkpoint revision and the SHA-256 of its sidecar and backbone. The merge
checks both digests and the head converter checks the sidecar's. The stamp in
step 2 only asserts the id: stamp nothing but the GGUFs converted from the
merge's output. The addon refuses a set whose ids differ.

The scripts pin Hugging Face revision `d53e3eddc091a01e90921a8e1c5680f51553ebf1`
and refuse other sidecar files. To run the converted bundle, see the
[model guide](./worldground3d.md).

## 1. Fold the LoRA into the backbone

The LoRA covers every linear layer of the backbone, the vision merger
included, and mtmd cannot apply a LoRA at run time. It has to be folded in
before conversion. This step needs PyTorch, Transformers and the inference
code shipped with the checkpoint:

```sh
python scripts/merge-worldground3d-lora.py --ckpt /models/WorldGround3D-2B --out /models/merged
```

The script first checks the SHA-256 of the sidecar and the backbone against
the pinned release. It folds the 284 LoRA layers in float64 (186 text layers,
96 in the vision blocks and the vision merger's 2) and refuses a fold that
misses one, adds one, or uses a scale other than the manifest's alpha/rank. It
then saves the backbone in Hugging Face layout and reads every tensor back:
merged layers must equal the folded FP32 weight exactly, and every other tensor
the original backbone tensor.

## 2. Convert and stamp the backbone

Use `convert_hf_to_gguf.py` and `llama-quantize` from the Fabric release the
addon is built against:

```sh
python convert_hf_to_gguf.py /models/merged --model-name WorldGround3D-2B --outtype f32 --outfile text-f32.unstamped.gguf
python convert_hf_to_gguf.py /models/merged --mmproj --outtype f16 --outfile mmproj-f16.unstamped.gguf
python scripts/stamp-worldground3d-bundle.py text-f32.unstamped.gguf worldground3d-2b-text-f32.gguf
python scripts/stamp-worldground3d-bundle.py mmproj-f16.unstamped.gguf worldground3d-2b-mmproj-f16.gguf
llama-quantize worldground3d-2b-text-f32.gguf worldground3d-2b-text-q8_0.gguf Q8_0
```

Fabric's converter merges `attn_qkv` with `attn_gate` and `ssm_beta` with
`ssm_alpha`, as for every Qwen3.5 model. `llama-quantize` copies the bundle
keys into the quantized file.

## 3. Convert the head

The head converter reads the BF16 sidecar directly and needs only NumPy and
gguf-py, so it runs offline without PyTorch:

```sh
python scripts/convert-worldground3d.py --checkpoint /models/WorldGround3D-2B --precision f16 --output worldground3d-2b-head-f16.gguf
```

It keeps the 133 inference tensors under their PyTorch names, drops the LoRA
and the training-only denoising tensors, and records the prompt layout, image
canvas, decoder shape and box-decoding constants as `worldground3d.*`
metadata. `--precision f16` stores the matrices in F16 and refuses values
outside the F16 range; vectors stay F32. `--precision f32` is the reference
format.

## Sizes

| File | F32 | F16 | Q8_0 | Q6_K | Q4_K_M |
|---|---:|---:|---:|---:|---:|
| text | 7421 MiB | 3717 MiB | 1980 MiB | 1532 MiB | 1262 MiB |
| mmproj | 1264 MiB | 637 MiB | | | |
| head | 544 MiB | 272 MiB | | | |

## Licenses

The WorldGround3D-2B checkpoint and its Qwen3.5 backbone are released under
Apache-2.0. Verify redistribution rights before publishing converted GGUFs.
The addon package does not include these artifacts.
