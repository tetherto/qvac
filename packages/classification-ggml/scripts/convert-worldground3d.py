#!/usr/bin/env python3
"""Convert the WorldGround3D-2B detector head (fusion, 3D decoder, heads) to GGUF.

The Qwen3.5 text model and vision projector are converted separately with
Fabric's convert_hf_to_gguf.py from the LoRA-merged backbone
(merge-worldground3d-lora.py, then stamp-worldground3d-bundle.py; see
docs/worldground3d-conversion.md); this file holds everything the detector adds
on top of the five selected Qwen hidden states.

Requires Python 3.11+, NumPy and gguf-py. It reads the pinned sidecar
safetensors directly (no PyTorch), refuses any other file, keeps the
original PyTorch tensor names, and drops the training-only denoising tensors
and the LoRA (already folded into the backbone).

Usage:
  python convert-worldground3d.py --checkpoint <WorldGround3D-2B dir> \
      --precision f16 --output worldground3d-2b-head-f16.gguf
"""

import argparse
import hashlib
import json
import struct
from pathlib import Path

import gguf
import numpy as np

HF_REPO = "VCLab-PolyU/WorldGround3D-2B"
HF_REVISION = "d53e3eddc091a01e90921a8e1c5680f51553ebf1"
SIDECAR_SHA256 = "7ec2f746da93db32084e92673d6eef2e2c21112cc66822f11cdb89151026b017"
# SHA-256 of backbone/BACKBONE_SHARD, checked by merge-worldground3d-lora.py.
BACKBONE_SHARD = "model.safetensors-00001-of-00001.safetensors"
BACKBONE_SHA256 = "aa33250c4fc64891ddfaba3a314fd9542ea371843c387178b425fbcc5ed680b1"
# Shared by the three GGUFs of one conversion; the runtime refuses mixed sets.
BUNDLE_ID = hashlib.sha256(
    f"{HF_REPO}|{HF_REVISION}|{SIDECAR_SHA256}|{BACKBONE_SHA256}|lora-merged-fp32-v1".encode()
).hexdigest()

DROP_PREFIXES = ("qwen.", "detr_query_builder.dn_")
EXPECTED_TENSORS = 133

ARCH = "worldground3d"
PROMPT_PREFIX = "<|im_start|>user\n<|vision_start|>"
PROMPT_SUFFIX = "<|vision_end|>{prompt}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
CATEGORY_TEMPLATE = "Detect all objects in 3D that match this query: {query}."
VISUAL_HEADER = ("Predict one 3D box for each visual prompt, in the given order. "
                 "Coordinates are normalized to 0-1000.\n")


def verify_digest(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 24), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError(f"{path.name} SHA-256 does not match the pinned release")


def read_safetensors(path):
    """Yield (name, float32 array) for every tensor of a BF16 safetensors file."""
    with path.open("rb") as stream:
        (header_len,) = struct.unpack("<Q", stream.read(8))
        if not 0 < header_len < 1 << 24:
            raise ValueError("invalid safetensors header length")
        header = json.loads(stream.read(header_len))
        header.pop("__metadata__", None)
        base = 8 + header_len
        for name in sorted(header):
            info = header[name]
            if info["dtype"] != "BF16":
                raise ValueError(f"{name}: expected BF16, got {info['dtype']}")
            begin, end = info["data_offsets"]
            count = int(np.prod(info["shape"], dtype=np.int64))
            if end - begin != 2 * count:
                raise ValueError(f"{name}: size does not match its shape")
            stream.seek(base + begin)
            raw = np.frombuffer(stream.read(end - begin), dtype="<u2")
            values = (raw.astype(np.uint32) << 16).view(np.float32)
            yield name, values.reshape(info["shape"])


def to_storage(name, values, precision):
    """Matrices go to F16 in f16 mode (checked for exactness); the rest stays F32."""
    if precision == "f32" or values.ndim < 2:
        return values.astype(np.float32), 0
    with np.errstate(over="ignore"):
        half = values.astype(np.float16)
    if not np.all(np.isfinite(half)):
        raise ValueError(f"{name}: value outside the F16 range")
    inexact = int(np.count_nonzero(half.astype(np.float32) != values))
    return half, inexact


def convert(args):
    sidecar = args.checkpoint / "worldground3d.safetensors"
    verify_digest(sidecar, SIDECAR_SHA256)
    config = json.loads((args.checkpoint / "worldground3d_config.json").read_text())
    manifest = json.loads((args.checkpoint / "worldground3d_manifest.json").read_text())
    if manifest.get("format") != "worldground3d-sidecar-v1":
        raise ValueError("unsupported sidecar format")
    layer_ids = manifest["qwen"]["selected_layer_ids"]
    spec = manifest["qwen"]["spec"]
    writer = gguf.GGUFWriter(str(args.output), arch=ARCH)
    writer.add_type(gguf.GGUFType.MODEL)
    writer.add_name("WorldGround3D-2B detector head")
    writer.add_license("apache-2.0")
    writer.add_string("general.source.url", f"https://huggingface.co/{HF_REPO}")
    writer.add_string(f"{ARCH}.source.revision", HF_REVISION)
    writer.add_string(f"{ARCH}.source.sidecar_sha256", SIDECAR_SHA256)
    writer.add_string(f"{ARCH}.source.backbone_sha256", BACKBONE_SHA256)
    writer.add_string(f"{ARCH}.bundle_id", BUNDLE_ID)

    # Backbone interface.
    writer.add_array(f"{ARCH}.qwen.hf_output_layer_ids", layer_ids)
    writer.add_array(f"{ARCH}.qwen.layer_inp_ids", [i + 1 for i in layer_ids])
    writer.add_uint32(f"{ARCH}.qwen.hidden_size", spec["text_width"])
    writer.add_uint32(f"{ARCH}.qwen.image_token_id", spec["image_token_id"])
    # Image input: aspect-preserving bilinear fit, centered gray padding.
    writer.add_array(f"{ARCH}.image.canvas_size", [1024, 1024])
    writer.add_array(f"{ARCH}.image.pad_rgb", [128, 128, 128])
    writer.add_uint32(f"{ARCH}.image.tokens", 1024)
    # Prompt.
    writer.add_string(f"{ARCH}.prompt.prefix", PROMPT_PREFIX)
    writer.add_string(f"{ARCH}.prompt.suffix", PROMPT_SUFFIX)
    writer.add_string(f"{ARCH}.prompt.category_template", CATEGORY_TEMPLATE)
    writer.add_string(f"{ARCH}.prompt.visual_header", VISUAL_HEADER)
    writer.add_uint32(f"{ARCH}.prompt.max_visual_prompts", 100)
    # Decoder.
    writer.add_uint32(f"{ARCH}.decoder.width", config["bridge_width"])
    writer.add_uint32(f"{ARCH}.decoder.layers", config["bridge_layers"])
    writer.add_uint32(f"{ARCH}.decoder.heads", config["bridge_heads"])
    writer.add_uint32(f"{ARCH}.decoder.ffn_width", config["bridge_intermediate_width"])
    writer.add_uint32(f"{ARCH}.decoder.queries", config["num_detection_queries"])
    writer.add_uint32(f"{ARCH}.decoder.point_frequencies", config["detection_point_num_frequencies"])
    # nn.RMSNorm(eps=None) uses the machine epsilon of the input dtype; this is
    # the FP32 value (the BF16 reference effectively used 0.0078125).
    writer.add_float32(f"{ARCH}.decoder.rms_norm_eps", float(np.finfo(np.float32).eps))
    writer.add_float32(f"{ARCH}.camera.layer_norm_eps", 1e-5)
    writer.add_float32(f"{ARCH}.camera.focal_scale", config["intrinsic_focal_scale"])
    # Box decoding.
    writer.add_string(f"{ARCH}.box.rotation", config["rotation_representation"])
    writer.add_float32(f"{ARCH}.box.virtual_focal", config["virtual_focal"])
    writer.add_float32(f"{ARCH}.box.init_depth", config["init_depth"])
    writer.add_float32(f"{ARCH}.box.depth_scale", config["depth_scale"])
    writer.add_float32(f"{ARCH}.box.dim_scale", config["dim_scale"])
    writer.add_array(f"{ARCH}.box.init_dims", [float(v) for v in config["init_dims"]])
    writer.add_float32(f"{ARCH}.box.center_offset_asinh_scale", config["center_offset_asinh_scale"])
    writer.add_float32(f"{ARCH}.box.center_offset_asinh_clamp", config["center_offset_asinh_clamp"])
    # Selection.
    writer.add_float32(f"{ARCH}.score_threshold", 0.35)
    writer.add_uint32(f"{ARCH}.top_k", config["inference_topk"])

    kept = dropped = inexact_total = 0
    for name, values in read_safetensors(sidecar):
        if name.startswith(DROP_PREFIXES):
            dropped += 1
            continue
        if len(name) >= 64:
            raise ValueError(f"{name}: name too long for GGUF")
        stored, inexact = to_storage(name, values, args.precision)
        inexact_total += inexact
        writer.add_tensor(name, stored)
        kept += 1
    if kept != EXPECTED_TENSORS:
        writer.close()
        args.output.unlink(missing_ok=True)
        raise ValueError(f"expected {EXPECTED_TENSORS} head tensors, found {kept}")

    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()
    return kept, dropped, inexact_total


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--precision", choices=("f16", "f32"), default="f16")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    kept, dropped, inexact = convert(args)
    print(f"wrote {args.output}: {kept} tensors ({dropped} dropped), "
          f"{inexact} values not exact in F16, bundle {BUNDLE_ID[:16]}")


if __name__ == "__main__":
    main()
