#!/usr/bin/env python3
"""Reference values for the MolmoAct2-Think adaptive depth tests.

Adaptive depth (``enable_adaptive_depth=True`` in ``predict_action``) compares
the first camera of this call with the one in the caller's ``depth_cache``,
cell by cell over the depth grid, and decodes only the depth codes of the
cells that changed. The others are replayed from the cache.

Two outputs:

``--mask-out``: ``_compute_depth_update_mask`` on synthetic image pairs, with
the FNV-1a hash of every image after ``_resize_depth_reasoning_image`` (PIL
bilinear) so the C++ port of the resize is checked bit for bit. Needs only the
checkpoint's ``modeling_molmoact2.py``, no weights are loaded.

``--two-frame-out`` (needs ``--dump-dir``): two ``predict_action`` calls on the
fp32 model, adaptive depth on, the depth cache of call 1 passed to call 2.
Frame 1 is the dump's fixture; frame 2 is frame 1 with a checker rectangle
painted on camera 0 (``FRAME2_EDIT``), so no new image file is needed. Writes
call 2's update mask, both calls' depth tokens and both action chunks.

Image pairs are built from a short spec (base image plus edits) that the C++
test rebuilds the same way, see syntheticImage() in molmoact2_test_util.hpp.

Usage:

    python3 generate_molmoact2_adaptive_depth_reference.py \\
      --checkpoint ~/models/molmoact2-think-libero/weights --trust-remote-code \\
      --mask-out ../test/unit/fixtures/molmoact2-depth-mask-reference.json

    python3 generate_molmoact2_adaptive_depth_reference.py \\
      --checkpoint ~/models/molmoact2-think-libero/weights --trust-remote-code \\
      --dump-dir ~/models/molmoact2-think-libero/dump \\
      --two-frame-out ../test/unit/fixtures/molmoact2-adaptive-depth-reference.json

The two-frame run loads the fp32 checkpoint on the CPU, as the dump does
(``fixture.safetensors`` and the processor outputs of frame 1 come from it).
Needs torch, transformers, pillow, numpy and safetensors.
"""

from __future__ import annotations

import argparse
import importlib
import json
import platform
import sys
import time
from pathlib import Path

import numpy as np

# Synthetic images, the same generators as
# generate_molmoact2_preprocess_reference.py.
# Knuth's multiplicative hash constant, 2^32 / golden ratio.
NOISE_MULTIPLIER = 2654435761
UINT32_MASK = 0xFFFFFFFF
# The top byte of the 32-bit product is the pixel value.
NOISE_SHIFT = 24
BYTE_VALUES = 256
RGB_CHANNELS = 3
RAMP_STEP_X = 3
RAMP_STEP_Y = 5
RAMP_STEP_C = 89
UINT8_MAX = 255
# Checker edit: squares of CHECKER_SIDE pixels, the phase shifted by one per
# channel so no square is gray and its cosine to natural content is far
# from 1.
CHECKER_SIDE = 8

FNV1A_OFFSET_BASIS = 2166136261
FNV1A_PRIME = 16777619

# Every cell's similarity must sit at least this far from
# _DEPTH_REASONING_THRESHOLD, so float32 (here) and double (C++) sums agree on
# the mask.
MIN_THRESHOLD_MARGIN = 1.0e-3

# Frame 2 of the two-frame run: camera 0 of the fixture with this checker
# rectangle, [x0, x1) x [y0, y1) in source pixels. It covers cells in five
# grid rows, so call 2 alternates replayed and generated spans.
FRAME2_EDIT = {"op": "checker", "x0": 40, "y0": 100, "x1": 200, "y1": 180}
# The edge case where every cell changes: the checker over the whole frame.
FULL_EDIT = {"op": "checker", "x0": 0, "y0": 0, "x1": 256, "y1": 256}

CARD_TASK = (
    "put the white mug on the left plate and put the yellow and white mug "
    "on the right plate"
)
NORM_TAG = "libero"
NUM_STEPS = 10  # config.flow_matching_num_steps
SEED = 0


def base_image(spec: dict) -> np.ndarray:
    """HWC uint8 image. Mirrored by syntheticImage() in the C++ test."""
    kind, width, height = spec["kind"], spec["width"], spec["height"]
    if kind == "noise":
        idx = np.arange(width * height * RGB_CHANNELS, dtype=np.uint64) + np.uint64(spec["seed"])
        flat = ((idx * np.uint64(NOISE_MULTIPLIER)) & np.uint64(UINT32_MASK)) >> np.uint64(NOISE_SHIFT)
        return flat.astype(np.uint8).reshape(height, width, RGB_CHANNELS)
    if kind == "ramp":
        y, x, c = np.meshgrid(
            np.arange(height), np.arange(width), np.arange(RGB_CHANNELS), indexing="ij"
        )
        return ((x * RAMP_STEP_X + y * RAMP_STEP_Y + c * RAMP_STEP_C) % BYTE_VALUES).astype(np.uint8)
    raise ValueError(f"unknown kind {kind}")


def apply_edit(img: np.ndarray, edit: dict) -> np.ndarray:
    out = img.copy()
    op = edit["op"]
    if op == "halve":
        return (out // 2).astype(np.uint8)
    x0, y0, x1, y1 = edit["x0"], edit["y0"], edit["x1"], edit["y1"]
    if op == "zero":
        out[y0:y1, x0:x1] = 0
        return out
    if op == "checker":
        y, x, c = np.meshgrid(
            np.arange(y0, y1), np.arange(x0, x1), np.arange(RGB_CHANNELS), indexing="ij"
        )
        on = (x // CHECKER_SIDE + y // CHECKER_SIDE + c) % 2 == 0
        out[y0:y1, x0:x1] = np.where(on, UINT8_MAX, 0).astype(np.uint8)
        return out
    raise ValueError(f"unknown edit {op}")


def build(spec: dict) -> np.ndarray:
    img = base_image(spec)
    for edit in spec.get("edits", []):
        img = apply_edit(img, edit)
    return img


def fnv1a32(data: np.ndarray) -> int:
    h = FNV1A_OFFSET_BASIS
    for b in np.asarray(data, dtype=np.uint8).reshape(-1).tolist():
        h = ((h ^ b) * FNV1A_PRIME) & UINT32_MASK
    return h


def mask_string(mask) -> str:
    """Row-major over the depth grid, 1 = the cell changed."""
    return "".join("1" if m else "0" for m in np.asarray(mask).reshape(-1))


def noise(w, h, seed, edits=()):
    return {"kind": "noise", "width": w, "height": h, "seed": seed, "edits": list(edits)}


def ramp(w, h, edits=()):
    return {"kind": "ramp", "width": w, "height": h, "seed": 0, "edits": list(edits)}


def checker(x0, y0, x1, y1):
    return {"op": "checker", "x0": x0, "y0": y0, "x1": x1, "y1": y1}


# name, previous frame, current frame. The depth grid side is 10 and the
# reference resizes to 10 * 32 = 320, so the names say what that resize does.
MASK_CASES = [
    ("identical_256_noise", noise(256, 256, 1), noise(256, 256, 1)),
    ("same_size_320_noise_checker_on_cells",
     noise(320, 320, 2), noise(320, 320, 2, [checker(64, 96, 160, 224)])),
    ("upscale_256_ramp_checker",
     ramp(256, 256), ramp(256, 256, [checker(40, 100, 200, 180)])),
    ("downscale_640x480_noise_checker",
     noise(640, 480, 3), noise(640, 480, 3, [checker(100, 50, 400, 300)])),
    ("upscale_200x150_noise_all_changed", noise(200, 150, 4), noise(200, 150, 5)),
    # Cosine ignores brightness: a darker frame is not a change.
    ("halved_brightness_256_ramp", ramp(256, 256), ramp(256, 256, [{"op": "halve"}])),
    # A cell that is black in either frame has similarity 1 by definition.
    ("black_cell_counts_as_unchanged",
     noise(320, 320, 6, [{"op": "zero", "x0": 0, "y0": 0, "x1": 32, "y1": 32}]),
     noise(320, 320, 7)),
    ("different_sizes_256_and_320x240_ramp", ramp(256, 256), ramp(320, 240)),
    # Height already 320: PIL runs only the horizontal pass.
    ("horizontal_only_400x320_noise_checker",
     noise(400, 320, 8), noise(400, 320, 8, [checker(120, 64, 280, 192)])),
    ("horizontal_only_256x320_ramp_checker",
     ramp(256, 320), ramp(256, 320, [checker(32, 160, 192, 288)])),
]


def load_reference_module(checkpoint: Path):
    # The checkpoint's modeling file uses package-relative imports, so it is
    # imported as a module of its directory.
    sys.path.insert(0, str(checkpoint.parent))
    return importlib.import_module(checkpoint.name + ".modeling_molmoact2")


def similarity(mod, current: np.ndarray, previous: np.ndarray, num_codes: int) -> np.ndarray:
    """The similarity _compute_depth_update_mask thresholds, same float32 math."""
    side = int(np.sqrt(num_codes))
    patch = mod._DEPTH_REASONING_PATCH_SIZE
    target = side * patch

    def cells(img):
        r = mod._resize_depth_reasoning_image(img, target).astype(np.float32)
        return r.reshape(side, patch, side, patch, RGB_CHANNELS).transpose(0, 2, 1, 3, 4).reshape(side, side, -1)

    a, b = cells(current), cells(previous)
    dot = np.sum(a * b, axis=-1)
    denom = np.linalg.norm(a, axis=-1) * np.linalg.norm(b, axis=-1)
    return np.where(denom < 1e-8, 1.0, dot / (denom + 1e-12)).reshape(-1)


def mask_case(mod, name, prev_spec, cur_spec, num_codes):
    prev, cur = build(prev_spec), build(cur_spec)
    mask = mod._compute_depth_update_mask(cur, prev, num_depth_codes=num_codes)
    sim = similarity(mod, cur, prev, num_codes)
    if not np.array_equal(sim < mod._DEPTH_REASONING_THRESHOLD, mask):
        raise RuntimeError(f"{name}: similarity() disagrees with _compute_depth_update_mask")
    margin = float(np.min(np.abs(sim - mod._DEPTH_REASONING_THRESHOLD)))
    if margin < MIN_THRESHOLD_MARGIN:
        raise RuntimeError(f"{name}: a cell sits {margin:.2e} from the threshold, change the case")
    target = int(np.sqrt(num_codes)) * mod._DEPTH_REASONING_PATCH_SIZE
    return {
        "name": name,
        "previous": prev_spec,
        "current": cur_spec,
        "previousResizedFnv1a32": fnv1a32(mod._resize_depth_reasoning_image(prev, target)),
        "currentResizedFnv1a32": fnv1a32(mod._resize_depth_reasoning_image(cur, target)),
        "minThresholdMargin": margin,
        "changed": int(mask.sum()),
        "mask": mask_string(mask),
    }


def versions():
    import PIL

    out = {"numpy": np.__version__, "pillow": PIL.__version__, "platform": f"{platform.system()} {platform.machine()}"}
    try:
        import torch
        import transformers

        out["torch"] = torch.__version__
        out["transformers"] = transformers.__version__
    except ImportError:
        pass
    return out


def write_mask_reference(mod, num_codes: int, out: Path) -> None:
    cases = [mask_case(mod, n, p, c, num_codes) for n, p, c in MASK_CASES]
    doc = {
        "generator": "scripts/generate_molmoact2_adaptive_depth_reference.py",
        "reference": "_compute_depth_update_mask and _resize_depth_reasoning_image in modeling_molmoact2.py "
                     "of allenai/MolmoAct2-Think-LIBERO",
        "versions": versions(),
        "numDepthCodes": num_codes,
        "threshold": float(mod._DEPTH_REASONING_THRESHOLD),
        "patchSize": int(mod._DEPTH_REASONING_PATCH_SIZE),
        "minThresholdMargin": MIN_THRESHOLD_MARGIN,
        "checkerSide": CHECKER_SIDE,
        "cases": cases,
    }
    out.write_text(json.dumps(doc, indent=2) + "\n")
    for c in cases:
        print(f"{c['name']}: {c['changed']} changed, margin {c['minThresholdMargin']:.4f}")
    print("wrote", out)


def levels(pixel_values: np.ndarray) -> np.ndarray:
    """Processor output in [-1, 1] back to its uint8 levels."""
    lv = np.rint((pixel_values.astype(np.float64) + 1.0) / 2.0 * UINT8_MAX)
    regrid = (lv.astype(np.float32) / np.float32(UINT8_MAX)) * np.float32(2.0) - np.float32(1.0)
    if not np.array_equal(regrid, pixel_values):
        raise RuntimeError("processor output is not on the uint8 grid")
    return lv.astype(np.uint8)


def write_two_frame_reference(mod, checkpoint: Path, dump_dir: Path, out: Path) -> None:
    import torch
    from PIL import Image
    from safetensors.numpy import load_file
    from transformers import AutoModelForImageTextToText, AutoProcessor

    fx = load_file(str(dump_dir / "fixture.safetensors"))
    acts = load_file(str(dump_dir / "activations.safetensors"))
    frame1 = [fx["fixture.images_u8"][c] for c in range(fx["fixture.images_u8"].shape[0])]
    frame2 = [apply_edit(frame1[0], FRAME2_EDIT)] + frame1[1:]
    state = fx["fixture.state_raw"]

    processor = AutoProcessor.from_pretrained(str(checkpoint), trust_remote_code=True, extra_special_tokens={})
    model = AutoModelForImageTextToText.from_pretrained(
        str(checkpoint), trust_remote_code=True, dtype=torch.float32, low_cpu_mem_usage=True
    ).eval()
    num_codes = int(model.config.num_depth_codes)

    seen = {}

    class Proxy:
        def __call__(self, *a, **kw):
            res = processor(*a, **kw)
            seen["pixel_values"] = res["pixel_values"].numpy().copy()
            seen["input_ids"] = res["input_ids"].numpy().reshape(-1).copy()
            return res

        def __getattr__(self, n):
            return getattr(processor, n)

    masks = []
    orig_mask = mod._compute_depth_update_mask

    def record_mask(*a, **kw):
        m = orig_mask(*a, **kw)
        masks.append(np.asarray(m).copy())
        return m

    # _generate_depth_prefix looks the function up in its module's globals.
    model_mod = sys.modules[type(model).__module__]
    model_mod._compute_depth_update_mask = record_mask

    orig_randn = torch.randn
    drawn = []

    def cpu_randn(*size, generator=None, device=None, dtype=None, **kw):
        # predict_action draws the flow noise with this generator.
        t = orig_randn(*size, generator=generator, dtype=torch.float32)
        drawn.append(t.numpy().copy())
        return t.to(device=device or "cpu", dtype=dtype or torch.float32)

    def call(images, cache):
        g = torch.Generator(device="cpu").manual_seed(SEED)
        torch.randn = cpu_randn
        try:
            t0 = time.perf_counter()
            with torch.no_grad():
                res = model.predict_action(
                    processor=Proxy(),
                    images=[Image.fromarray(i) for i in images],
                    task=CARD_TASK,
                    state=state,
                    norm_tag=NORM_TAG,
                    inference_action_mode="continuous",
                    enable_depth_reasoning=True,
                    enable_adaptive_depth=True,
                    depth_cache=cache,
                    num_steps=NUM_STEPS,
                    generator=g,
                    enable_cuda_graph=False,
                )
            print(f"call: {time.perf_counter() - t0:.1f}s")
            return res
        finally:
            torch.randn = orig_randn

    r1 = call(frame1, None)
    ids1 = seen["input_ids"]
    if masks:
        raise RuntimeError("call 1 has no cache and must not compute a mask")
    if not np.array_equal(ids1, acts["tokens.input_ids"]):
        raise RuntimeError("call 1 prompt differs from the dump's")
    r2 = call(frame2, r1.depth_cache)
    if len(masks) != 1:
        raise RuntimeError("call 2 should compute exactly one update mask")
    if not np.array_equal(seen["input_ids"], ids1):
        raise RuntimeError("frame 2 changed the prompt")
    noise = fx["fixture.noise_raw"]
    for d in drawn:
        if not np.array_equal(d.reshape(noise.shape), noise):
            raise RuntimeError("a call drew flow noise other than fixture.noise_raw")

    tokens1 = r1.generated_token_ids[0].tolist()
    full_mode_tokens = acts["depth.token_ids"].tolist()
    sim = similarity(mod, frame2[0], frame1[0], num_codes)
    margin = float(np.min(np.abs(sim - mod._DEPTH_REASONING_THRESHOLD)))
    if margin < MIN_THRESHOLD_MARGIN:
        raise RuntimeError(f"frame 2: a cell sits {margin:.2e} from the threshold")
    full = mod._compute_depth_update_mask(apply_edit(frame1[0], FULL_EDIT), frame1[0], num_depth_codes=num_codes)
    doc = {
        "generator": "scripts/generate_molmoact2_adaptive_depth_reference.py",
        "reference": "MolmoAct2ForConditionalGeneration.predict_action, enable_depth_reasoning=True, "
                     "enable_adaptive_depth=True, float32 on CPU",
        "versions": versions(),
        "dumpFixtureSha256": json.loads((dump_dir / "manifest.json").read_text()).get("fixture_sha256"),
        "normTag": NORM_TAG,
        "seed": SEED,
        "numSteps": NUM_STEPS,
        "checkerSide": CHECKER_SIDE,
        "frame2Edit": FRAME2_EDIT,
        "fullEdit": FULL_EDIT,
        "fullEditChangesEveryCell": bool(full.all()),
        "frame2Camera0LevelsFnv1a32": fnv1a32(levels(seen["pixel_values"][0])),
        "minThresholdMargin": margin,
        "call1": {
            "depthTokens": tokens1,
            "depthBins": r1.depth_bins[0].tolist(),
            "matchesFullModeTokens": tokens1 == full_mode_tokens,
            "actions": r1.actions.reshape(-1).tolist(),
        },
        "call2": {
            "updateMask": mask_string(masks[0]),
            "depthTokens": r2.generated_token_ids[0].tolist(),
            "depthBins": r2.depth_bins[0].tolist(),
            "actions": r2.actions.reshape(-1).tolist(),
        },
    }
    out.write_text(json.dumps(doc, indent=1) + "\n")
    print(f"call 1 equals full mode: {doc['call1']['matchesFullModeTokens']}, "
          f"call 2 changed cells: {int(masks[0].sum())}, margin {margin:.4f}")
    print("wrote", out)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--checkpoint", required=True, type=Path,
                    help="HF snapshot directory of allenai/MolmoAct2-Think-LIBERO")
    ap.add_argument("--trust-remote-code", action="store_true",
                    help="allow importing the checkpoint's modeling code")
    ap.add_argument("--mask-out", type=Path)
    ap.add_argument("--dump-dir", type=Path, help="reference dump directory (fixture.safetensors)")
    ap.add_argument("--two-frame-out", type=Path)
    args = ap.parse_args()
    if not args.trust_remote_code:
        ap.error("--checkpoint imports the checkpoint's own Python code. Pass --trust-remote-code only "
                 "for a checkpoint you trust (the official release or a copy of it)")
    if args.two_frame_out is not None and args.dump_dir is None:
        ap.error("--two-frame-out needs --dump-dir")
    checkpoint = args.checkpoint.expanduser().resolve()
    mod = load_reference_module(checkpoint)
    num_codes = int(json.loads((checkpoint / "config.json").read_text())["num_depth_codes"])
    if args.mask_out is not None:
        write_mask_reference(mod, num_codes, args.mask_out)
    if args.two_frame_out is not None:
        write_two_frame_reference(mod, checkpoint, args.dump_dir.expanduser(), args.two_frame_out)


if __name__ == "__main__":
    main()
