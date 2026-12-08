#!/usr/bin/env python3
"""Convert the pinned RTMDet-Ins-m COCO checkpoint to GGUF."""

import argparse
import errno
import hashlib
import os
from pathlib import Path
import shutil
import tempfile

import gguf
import numpy as np


ARCHITECTURE = "rtmdet-ins"
CHECKPOINT = (
    "https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/resolve/"
    "db50eb6ea02341d0a3708ff3e71f93f59d07b83c/LibreRTMDetm-seg.pt"
)
CHECKPOINT_SHA256 = "bd0c615739c58a3fcbfb783c927ecfae57f0aa55c0d5ecded1e4b0fa996acb7f"
MMDETECTION_REVISION = "cfd5d3a985b0249de009b67d04f37263e11cdf3d"
MMDETECTION_CHECKPOINT_SHA256 = "6eba602e5fb98ee993cffb1724bd6d51d2e86a69f261147f405e5582ad0098c1"
IMAGE_SIZE = 640
CLASS_COUNT = 80
BN_EPSILON = np.float32(1e-5)


def load_checkpoint(path):
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != CHECKPOINT_SHA256:
            raise ValueError("SHA-256 does not match the pinned RTMDet-Ins-m checkpoint")
        source.seek(0)
        import torch

        checkpoint = torch.load(source, map_location="cpu", weights_only=True)
    if (checkpoint["model_family"], checkpoint["size"], checkpoint["task"],
            checkpoint["nc"], checkpoint["imgsz"]) != (
                "rtmdet", "m", "segment", CLASS_COUNT, IMAGE_SIZE):
        raise ValueError("Unexpected RTMDet-Ins-m checkpoint metadata")
    return {name: tensor.numpy() for name, tensor in checkpoint["model"].items()}


def fold_batch_norm(weight, gamma, beta, mean, variance):
    if weight.ndim != 4 or any(
        vector.shape != (weight.shape[0],) for vector in (gamma, beta, mean, variance)
    ) or np.any(variance < 0):
        raise ValueError("Invalid RTMDet convolution or batch normalization tensor")
    scale = gamma / np.sqrt(variance + BN_EPSILON)
    return weight * scale[:, None, None, None], beta - mean * scale


def gguf_name(name):
    name = name.replace(".depthwise_conv.", ".depthwise.")
    name = name.replace(".pointwise_conv.", ".pointwise.")
    if len(name.encode("ascii")) >= 64:
        raise ValueError(f"Tensor name exceeds the GGML limit: {name}")
    return name


def inference_tensors(state):
    remaining = set(state)
    tensors = {}
    for name in sorted(state):
        if name.startswith("head.reg_convs."):
            shared = name.replace("head.reg_convs.", "head.cls_convs.", 1)
            if shared not in state or not np.array_equal(state[name], state[shared]):
                raise ValueError(f"RTMDet regression tower differs from its shared tensor {shared}")
            remaining.remove(name)
    for name in sorted(state):
        if name not in remaining or not name.endswith(".weight") or ".bn." in name:
            continue
        weight = state[name]
        remaining.remove(name)
        if name.endswith(".conv.weight"):
            prefix = name.removesuffix(".conv.weight")
            bn_names = [f"{prefix}.bn.{item}" for item in (
                "weight", "bias", "running_mean", "running_var"
            )]
            if not all(key in remaining for key in bn_names):
                raise ValueError(f"Missing batch normalization for {name}")
            weight, bias = fold_batch_norm(weight, *(state[key] for key in bn_names))
            remaining.difference_update(bn_names)
            remaining.discard(f"{prefix}.bn.num_batches_tracked")
        else:
            prefix = name.removesuffix(".weight")
            key = f"{prefix}.bias"
            if key not in remaining or weight.ndim != 4 or state[key].shape != (weight.shape[0],):
                raise ValueError(f"Invalid convolution or bias for {name}")
            bias = state[key]
            remaining.remove(key)
        for suffix, data in (("weight", weight), ("bias", bias)):
            key = gguf_name(f"{prefix}.{suffix}")
            if key in tensors or data.dtype != np.float32 or not np.isfinite(data).all():
                raise ValueError(f"Invalid or duplicate inference tensor {key}")
            tensors[key] = data
    if remaining:
        raise ValueError(f"Unexpected checkpoint tensors: {', '.join(sorted(remaining))}")
    return tensors


def publish(temporary, output):
    try:
        os.link(temporary, output)
        return
    except FileExistsError:
        raise
    except OSError as error:
        if (error.errno not in {errno.ENOSYS, errno.ENOTSUP, errno.EPERM, errno.EXDEV}
                and getattr(error, "winerror", None) not in {1, 50, 1314}):
            raise
    with temporary.open("rb") as source:
        destination = output.open("xb")
        try:
            with destination:
                shutil.copyfileobj(source, destination, 8 * 1024 * 1024)
        except BaseException:
            output.unlink()
            raise


def write_gguf(output, tensors, precision):
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        path = Path(directory) / "model.gguf"
        writer = gguf.GGUFWriter(path, ARCHITECTURE)
        try:
            writer.add_name("RTMDet-Ins-m COCO")
            writer.add_license("Apache-2.0")
            writer.add_uint32(f"{ARCHITECTURE}.format_version", 1)
            writer.add_uint32(f"{ARCHITECTURE}.image_size", IMAGE_SIZE)
            writer.add_uint32(f"{ARCHITECTURE}.class_count", CLASS_COUNT)
            writer.add_string(f"{ARCHITECTURE}.precision", precision)
            writer.add_string(f"{ARCHITECTURE}.source.url", CHECKPOINT)
            writer.add_string(f"{ARCHITECTURE}.source.sha256", CHECKPOINT_SHA256)
            writer.add_string(f"{ARCHITECTURE}.source.mmdetection_revision", MMDETECTION_REVISION)
            writer.add_string(f"{ARCHITECTURE}.source.upstream_sha256", MMDETECTION_CHECKPOINT_SHA256)
            for name, tensor in sorted(tensors.items()):
                if precision == "f16" and tensor.ndim == 4:
                    with np.errstate(over="raise"):
                        tensor = tensor.astype(np.float16)
                writer.add_tensor(name, np.ascontiguousarray(tensor))
            writer.write_header_to_file()
            writer.write_kv_data_to_file()
            writer.write_tensors_to_file()
        finally:
            writer.close()
        publish(path, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--precision", choices=("f16", "f32"), default="f16")
    args = parser.parse_args()
    try:
        if args.output.exists():
            raise FileExistsError(args.output)
        tensors = inference_tensors(load_checkpoint(args.checkpoint))
        write_gguf(args.output, tensors, args.precision)
    except (OSError, ValueError, FloatingPointError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
