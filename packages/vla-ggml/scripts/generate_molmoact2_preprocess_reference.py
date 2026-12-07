#!/usr/bin/env python3
"""Reference values for the ``preprocessMolmoAct2Image`` unit test.

Runs the image processor shipped in the allenai/MolmoAct2 checkpoint
(``image_processing_molmoact2.py``, loaded with ``trust_remote_code``, so the
script refuses to run without ``--trust-remote-code``) on
synthetic images and writes one checksum per case to
``test/unit/fixtures/molmoact2-preprocess-reference.json``. The unit test
rebuilds the same images in JS, runs ``preprocessMolmoAct2Image`` and compares
checksums, so CI checks the helper against the real processor without a
checkpoint or a binary fixture.

The processor output always sits on the uint8 grid (``level / 255 * 2 - 1``),
so each case is stored as the FNV-1a hash of its uint8 levels.

With ``--dump-dir`` the processor is also run on ``fixture.images_u8`` and
must reproduce ``proc.pixel_values`` of the reference dump bit for bit, which
ties these checksums to the dump the C++ parity tests use.

Usage:

    python3 generate_molmoact2_preprocess_reference.py \\
      --checkpoint ~/models/molmoact2/weights --trust-remote-code \\
      --dump-dir   ~/models/molmoact2/dump \\
      --out        ../test/unit/fixtures/molmoact2-preprocess-reference.json

Needs torch, torchvision, transformers, pillow, einops, numpy and safetensors.
The resize runs in float32 inside torch, and its last bit depends on the torch
build, so record the platform: the checked-in file comes from an arm64 macOS
build.
"""

from __future__ import annotations

import argparse
import json
import platform
from pathlib import Path

import numpy as np

# Knuth's multiplicative hash constant, 2^32 / golden ratio.
NOISE_MULTIPLIER = 2654435761
UINT32_MASK = 0xFFFFFFFF
# The top byte of the 32-bit product is the pixel value.
NOISE_SHIFT = 24
BYTE_VALUES = 256
RGB_CHANNELS = 3
# Ramp steps per column, row and channel. Coprime with 256, so every byte
# value shows up and neighbours blend to many different fractions.
RAMP_STEP_X = 3
RAMP_STEP_Y = 5
RAMP_STEP_C = 89

FNV1A_OFFSET_BASIS = 2166136261
FNV1A_PRIME = 16777619

UINT8_MAX = 255

# name, kind, width, height, seed. The model side is 378, so the names say
# what the resize does on each axis.
CASES = [
    ("upscale_320x180_noise", "noise", 320, 180, 1),
    ("downscale_1280x720_noise", "noise", 1280, 720, 2),
    ("downscale_640x480_noise", "noise", 640, 480, 3),
    ("wide_800x240_noise", "noise", 800, 240, 4),
    ("tall_240x800_noise", "noise", 240, 800, 5),
    ("same_size_378x378_noise", "noise", 378, 378, 6),
    ("tiny_3x2_noise", "noise", 3, 2, 7),
    ("downscale_700x500_ramp", "ramp", 700, 500, 0),
    ("upscale_100x60_ramp", "ramp", 100, 60, 0),
]


def synthetic_image(kind: str, width: int, height: int, seed: int) -> np.ndarray:
    """HWC uint8 image. Mirrored by syntheticImage() in the unit test."""
    if kind == "noise":
        idx = np.arange(width * height * RGB_CHANNELS, dtype=np.uint64) + np.uint64(seed)
        flat = ((idx * np.uint64(NOISE_MULTIPLIER)) & np.uint64(UINT32_MASK)) >> np.uint64(NOISE_SHIFT)
        return flat.astype(np.uint8).reshape(height, width, RGB_CHANNELS)
    if kind == "ramp":
        y, x, c = np.meshgrid(
            np.arange(height), np.arange(width), np.arange(RGB_CHANNELS), indexing="ij"
        )
        return ((x * RAMP_STEP_X + y * RAMP_STEP_Y + c * RAMP_STEP_C) % BYTE_VALUES).astype(np.uint8)
    raise ValueError(f"unknown kind {kind}")


def to_levels(pixel_values: np.ndarray) -> np.ndarray:
    """[-1, 1] floats back to uint8 levels; fails if any is off the grid."""
    levels = np.rint((pixel_values.astype(np.float64) + 1.0) / 2.0 * UINT8_MAX)
    regrid = (levels.astype(np.float32) / np.float32(UINT8_MAX)) * np.float32(2.0) - np.float32(1.0)
    if not np.array_equal(regrid, pixel_values):
        raise RuntimeError("processor output is not on the uint8 grid")
    return levels.astype(np.uint8).reshape(-1)


def fnv1a32(data: np.ndarray) -> int:
    h = FNV1A_OFFSET_BASIS
    for b in data.tolist():
        h = ((h ^ b) * FNV1A_PRIME) & UINT32_MASK
    return h


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--checkpoint", required=True, type=Path, help="HF snapshot directory of allenai/MolmoAct2")
    ap.add_argument("--dump-dir", type=Path, help="reference dump directory, to cross-check the processor")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--trust-remote-code", action="store_true",
                    help="allow loading the checkpoint's image processor, which runs its Python code")
    args = ap.parse_args()
    if not args.trust_remote_code:
        ap.error("--checkpoint loads the checkpoint's own image processor and runs its Python code. "
                 "Pass --trust-remote-code only for a checkpoint you trust (the official "
                 "allenai/MolmoAct2 release or a copy of it)")

    import torch
    import torchvision
    import transformers
    from transformers import AutoImageProcessor

    processor = AutoImageProcessor.from_pretrained(str(args.checkpoint), trust_remote_code=True)

    def run(image: np.ndarray) -> np.ndarray:
        out = processor.preprocess([image], return_tensors="np")["pixel_values"]
        return np.asarray(out, dtype=np.float32).reshape(-1)

    if args.dump_dir is not None:
        from safetensors.numpy import load_file

        images = load_file(str(args.dump_dir / "fixture.safetensors"))["fixture.images_u8"]
        ref = load_file(str(args.dump_dir / "activations.safetensors"))["proc.pixel_values"]
        for cam in range(images.shape[0]):
            if not np.array_equal(run(images[cam]), ref[cam].reshape(-1)):
                raise RuntimeError(f"processor does not reproduce proc.pixel_values for camera {cam}")
        print(f"dump cross-check: {images.shape[0]} cameras bit-identical to proc.pixel_values")

    cases = []
    for name, kind, width, height, seed in CASES:
        levels = to_levels(run(synthetic_image(kind, width, height, seed)))
        cases.append(
            {
                "name": name,
                "kind": kind,
                "width": width,
                "height": height,
                "seed": seed,
                "levels": int(levels.size),
                "levelSum": int(levels.astype(np.int64).sum()),
                "fnv1a32": fnv1a32(levels),
            }
        )
        print(cases[-1])

    doc = {
        "generator": "scripts/generate_molmoact2_preprocess_reference.py",
        "reference": "MolmoAct2ImageProcessor from the allenai/MolmoAct2 checkpoint",
        "versions": {
            "torch": torch.__version__,
            "torchvision": torchvision.__version__,
            "transformers": transformers.__version__,
            "platform": f"{platform.system()} {platform.machine()}",
        },
        "noise": {"multiplier": NOISE_MULTIPLIER, "shift": NOISE_SHIFT},
        "ramp": {"stepX": RAMP_STEP_X, "stepY": RAMP_STEP_Y, "stepC": RAMP_STEP_C},
        "fnv1a32": {"offsetBasis": FNV1A_OFFSET_BASIS, "prime": FNV1A_PRIME},
        "cases": cases,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(doc, indent=2) + "\n")
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
