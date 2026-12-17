#!/usr/bin/env python3
"""Export the WorldGround3D backbone with the LoRA folded in, in Hugging Face layout.

Checks the SHA-256 of the sidecar and the backbone against the pinned release
first; the bundle id convert-worldground3d.py and the stamp write is derived
from those two digests. Then loads the checkpoint in FP32 on CPU with upstream
code, folds every LoRALinear (W += alpha/rank * B @ A, computed in float64),
replaces each wrapper with its plain Linear, and saves the Qwen3.5 model with
save_pretrained. The folded layers must be exactly the ones the sidecar holds a
LoRA for, the vision merger included, each at the manifest's alpha/rank. The
backbone's MTP tensors (not loaded by Transformers, untouched by the LoRA) are
copied unchanged so the checkpoint stays complete for Fabric's converter.

Afterwards every saved tensor is read back and checked: LoRA layers must equal
the merged FP32 weight exactly; all other tensors must equal the original
backbone tensor upcast to FP32 exactly.

Usage: python merge-worldground3d-lora.py --ckpt <WorldGround3D-2B dir> --out <dir>
"""

import argparse
import importlib.util
import json
import shutil
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "convert_worldground3d", Path(__file__).with_name("convert-worldground3d.py")
)
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)

BACKBONE_FILES = ("config.json", "chat_template.jinja", "merges.txt", "preprocessor_config.json",
                  "tokenizer.json", "tokenizer_config.json", "video_preprocessor_config.json",
                  "vocab.json", "LICENSE")
# Sidecar LoRA tensors are named qwen.model.<module>.lora_A / .lora_B, with
# <module> relative to the Qwen3.5 conditional-generation model.
LORA_PREFIX = "qwen.model."
# 186 text layers, 96 in the vision blocks and the merger's 2.
LORA_GROUPS = {"model.language_model.layers.": 186, "model.visual.blocks.": 96, "model.visual.merger.": 2}


def lora_modules(sidecar_names):
    """The modules the sidecar holds a complete LoRA pair for, by group count."""
    names = set(sidecar_names)
    modules = set()
    for name in names:
        if not name.startswith(LORA_PREFIX) or not name.endswith((".lora_A", ".lora_B")):
            continue
        module = name[len(LORA_PREFIX):-len(".lora_A")]
        if f"{LORA_PREFIX}{module}.lora_A" not in names or f"{LORA_PREFIX}{module}.lora_B" not in names:
            raise ValueError(f"{module}: LoRA pair is incomplete")
        modules.add(module)
    counts = {group: sum(m.startswith(group) for m in modules) for group in LORA_GROUPS}
    if counts != LORA_GROUPS or len(modules) != sum(LORA_GROUPS.values()):
        raise ValueError(f"expected LoRA layers {LORA_GROUPS}, found {counts} of {len(modules)}")
    return modules


def lora_scale(manifest):
    """alpha / rank, the scaling upstream's LoRALinear applies."""
    lora = manifest["qwen"]["lora"]
    return float(lora["alpha"]) / float(lora["rank"])


def lora_delta(lora_a, lora_b, scaling):
    """The update LoRALinear adds to its base weight: (B @ A) * scaling."""
    return (lora_b @ lora_a) * scaling


def check_folded(folded, expected_modules, expected_scale):
    """Every folded layer is a sidecar LoRA layer at the manifest's scale, and none is missed."""
    names = set(folded)
    if names != set(expected_modules):
        raise ValueError(f"folded layers differ from the sidecar: missing={sorted(set(expected_modules) - names)[:5]} "
                         f"extra={sorted(names - set(expected_modules))[:5]}")
    for name, scaling in folded.items():
        if scaling != expected_scale:
            raise ValueError(f"{name}: LoRA scaling {scaling} is not alpha/rank {expected_scale}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ckpt", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    import torch
    from safetensors import safe_open
    from safetensors.torch import save_file

    sidecar = args.ckpt / "worldground3d.safetensors"
    backbone = args.ckpt / "backbone"
    try:
        converter.verify_digest(sidecar, converter.SIDECAR_SHA256)
        converter.verify_digest(backbone / converter.BACKBONE_SHARD, converter.BACKBONE_SHA256)
        shards = set(json.loads((backbone / "model.safetensors.index.json").read_text())["weight_map"].values())
        if shards != {converter.BACKBONE_SHARD}:
            raise ValueError(f"backbone index names {sorted(shards)}, not the pinned shard alone")
        with safe_open(sidecar, framework="pt") as f:
            expected_modules = lora_modules(f.keys())
        expected_scale = lora_scale(json.loads((args.ckpt / "worldground3d_manifest.json").read_text()))
    except ValueError as error:
        sys.exit(str(error))

    sys.path.insert(0, str(args.ckpt / "inference"))
    from worldground3d.model.inference import load_worldground3d_for_inference  # upstream

    torch.set_grad_enabled(False)
    model = load_worldground3d_for_inference(args.ckpt, torch_dtype=torch.float32, device="cpu")
    hf_model = model.qwen.model  # Qwen3.5 conditional-generation model

    merged = {}
    folded = {}
    for name, module in list(hf_model.named_modules()):
        if type(module).__name__ != "LoRALinear":
            continue
        base = module.base
        delta = lora_delta(module.lora_A.double(), module.lora_B.double(), module.scaling)
        base.weight.copy_((base.weight.double() + delta).float())
        parent_name, _, leaf = name.rpartition(".")
        parent = hf_model.get_submodule(parent_name) if parent_name else hf_model
        parent._modules[leaf] = base
        merged[f"{name}.weight"] = base.weight.detach().clone()
        folded[name] = module.scaling
    print(f"merged {len(merged)} LoRA layers", flush=True)
    try:
        check_folded(folded, expected_modules, expected_scale)
    except ValueError as error:
        sys.exit(str(error))

    args.out.mkdir(parents=True, exist_ok=True)
    hf_model.save_pretrained(args.out, safe_serialization=True, max_shard_size="20GB")

    for file in BACKBONE_FILES:
        shutil.copy2(backbone / file, args.out / file)

    original_index = json.loads((backbone / "model.safetensors.index.json").read_text())["weight_map"]
    original = {}
    for shard in sorted(set(original_index.values())):
        with safe_open(backbone / shard, framework="pt") as f:
            for key in f.keys():
                original[key] = f.get_tensor(key)
    mtp = {k: v.contiguous() for k, v in original.items() if k.startswith("mtp.")}
    save_file(mtp, args.out / "model-mtp.safetensors", metadata={"format": "pt"})

    index_path = args.out / "model.safetensors.index.json"
    if index_path.exists():
        index = json.loads(index_path.read_text())
    else:
        with safe_open(args.out / "model.safetensors", framework="pt") as f:
            index = {"metadata": {}, "weight_map": {k: "model.safetensors" for k in f.keys()}}
    index["weight_map"].update({k: "model-mtp.safetensors" for k in mtp})
    index_path.write_text(json.dumps(index, indent=2) + "\n")

    # Verify: same tensor names as the original backbone, exact values.
    saved_keys = set(index["weight_map"])
    if saved_keys != set(original):
        sys.exit(f"key mismatch: missing={sorted(set(original) - saved_keys)[:5]} "
                 f"extra={sorted(saved_keys - set(original))[:5]}")
    merged_by_key = {}
    for name, weight in merged.items():
        key = name if name in saved_keys else f"model.{name}"
        if key not in saved_keys:
            sys.exit(f"cannot map merged layer {name} to a checkpoint key")
        merged_by_key[key] = weight
    checked = 0
    for shard in sorted(set(index["weight_map"].values())):
        with safe_open(args.out / shard, framework="pt") as f:
            for key in f.keys():
                value = f.get_tensor(key)
                expected = merged_by_key.get(key)
                if expected is None:
                    expected = original[key].float() if not key.startswith("mtp.") else original[key]
                if value.dtype != expected.dtype or not torch.equal(value, expected):
                    sys.exit(f"value mismatch for {key}")
                checked += 1
    print(f"verified {checked} tensors ({len(merged_by_key)} merged, "
          f"{len(mtp)} MTP copied unchanged)", flush=True)


if __name__ == "__main__":
    main()
