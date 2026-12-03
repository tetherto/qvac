"""Converter gate for scripts/convert_diffusion_policy_to_gguf.py.

Converts each Diffusion Policy fixture to F32 and runs the converter's own
--verify (every tensor bit-equal to its source, every KV round-trips) and
--reference-dir (KVs and scheduler arrays vs the PyTorch dump).

Needs the step-1 fixtures and a python with torch, gguf, omegaconf, safetensors
and dill. Skips when either is missing.

Run locally:
    DP_FIXTURE_DIR=<dir> <venv>/bin/python -m unittest \
        scripts/__tests__/test_convert_diffusion_policy.py

DP_PYTHON optionally names the python that runs the converter (default: the
one running this test).

DP_FIXTURE_DIR layout:
    cup_wild_vit_l_1img.ckpt
    vitl/{manifest.json,activations.safetensors}
    vitb/{policy_state_dict.safetensors,config.yaml,manifest.json,activations.safetensors}
"""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CONVERTER = Path(__file__).resolve().parent.parent / "convert_diffusion_policy_to_gguf.py"
FIXTURE_DIR = os.environ.get("DP_FIXTURE_DIR", "")
PYTHON = os.environ.get("DP_PYTHON") or sys.executable
PY_DEPS = "import torch, gguf, omegaconf, safetensors, dill"

VARIANTS = {
    "vitl": {
        "files": ["cup_wild_vit_l_1img.ckpt", "vitl/manifest.json", "vitl/activations.safetensors"],
        "args": lambda d: ["--checkpoint", str(d / "cup_wild_vit_l_1img.ckpt")],
    },
    "vitb": {
        "files": [
            "vitb/policy_state_dict.safetensors",
            "vitb/config.yaml",
            "vitb/manifest.json",
            "vitb/activations.safetensors",
        ],
        "args": lambda d: [
            "--state-dict", str(d / "vitb" / "policy_state_dict.safetensors"),
            "--config", str(d / "vitb" / "config.yaml"),
        ],
    },
}


def skip_reason(variant):
    if not FIXTURE_DIR:
        return "DP_FIXTURE_DIR not set"
    missing = [f for f in VARIANTS[variant]["files"] if not (Path(FIXTURE_DIR) / f).exists()]
    if missing:
        return "fixture missing: " + ", ".join(missing)
    deps = subprocess.run([PYTHON, "-c", PY_DEPS], capture_output=True, text=True)
    if deps.returncode != 0:
        return PYTHON + " lacks converter deps"
    return None


class ConvertDiffusionPolicyTests(unittest.TestCase):
    def convert_and_verify(self, variant):
        reason = skip_reason(variant)
        if reason:
            self.skipTest(reason)
        fixture_dir = Path(FIXTURE_DIR)
        with tempfile.TemporaryDirectory(prefix="dp-convert-") as out_dir:
            out = Path(out_dir) / (variant + "-f32.gguf")
            res = subprocess.run(
                [PYTHON, str(CONVERTER), *VARIANTS[variant]["args"](fixture_dir),
                 "--outtype", "f32", "--out", str(out),
                 "--verify", "--reference-dir", str(fixture_dir / variant)],
                capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, "converter failed:\n" + res.stdout + "\n" + res.stderr)
            self.assertRegex(res.stdout, r"tensors: (\d+)/\1 bit-equal")
            self.assertRegex(res.stdout, r"kv: (\d+)/\1 round-trip")
            self.assertRegex(res.stdout, r"reference: (\d+)/\1 match")

    def test_vitl_f32_bit_equal_to_source_and_matches_dump(self):
        self.convert_and_verify("vitl")

    def test_vitb_f32_bit_equal_to_source_and_matches_dump(self):
        self.convert_and_verify("vitb")


if __name__ == "__main__":
    unittest.main()
