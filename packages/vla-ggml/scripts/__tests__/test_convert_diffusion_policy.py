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

import json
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
# argparse exits with 2 on a usage error.
USAGE_ERROR = 2
# Mirrors ROTATION_REP_DEFAULT in the converter.
ROTATION_REP_DEFAULT = "none"

# Run under PYTHON, which has omegaconf and gguf; the test runner may not.
STRIP_ROTATION_REP = """
import sys
from omegaconf import OmegaConf
cfg = OmegaConf.to_container(OmegaConf.load(sys.argv[1]), resolve=True)
del cfg["policy"]["shape_meta"]["action"]["rotation_rep"]
OmegaConf.save(OmegaConf.create(cfg), sys.argv[2])
"""
# argv: in cfg, out cfg, JSON list of [dotted key under policy, value]; a null
# value deletes the key.
EDIT_POLICY_CFG = """
import json, sys
from omegaconf import OmegaConf
cfg = OmegaConf.to_container(OmegaConf.load(sys.argv[1]), resolve=True)
for path, value in json.loads(sys.argv[3]):
    *parents, last = path.split(".")
    node = cfg["policy"]
    for k in parents:
        node = node[k]
    if value is None:
        del node[last]
    else:
        node[last] = value
OmegaConf.save(OmegaConf.create(cfg), sys.argv[2])
"""
# Exit status of SystemExit with a message.
CONVERTER_REFUSAL = 1
# Keys the vitb cfg sets to the DiffusionUnetTimmPolicy.__init__ defaults, so
# dropping them must not change the conversion. Its diffusion_step_embed_dim
# (128) differs from the default (256), so it stays.
UMI_DEFAULTED_KEYS = ["down_dims", "kernel_size", "n_groups", "cond_predict_scale"]
# Values the runtime loader refuses, each with the key the refusal must name.
RUNTIME_REFUSED = [
    ("cond_predict_scale", False, "cond_predict_scale"),
    ("noise_scheduler.prediction_type", "sample", "prediction_type"),
    ("eta", 0.5, "eta"),
    ("kernel_size", 4, "kernel_size"),
]
READ_ROTATION_REP = """
import sys
from gguf import GGUFReader
f = GGUFReader(sys.argv[1]).fields["diffusion_policy.action.rotation_rep"]
print(bytes(f.parts[f.data[0]]).decode())
"""
READ_CROP_RATIO = """
import sys
from gguf import GGUFReader
print(repr(GGUFReader(sys.argv[1]).fields["diffusion_policy.vit.crop_ratio"].contents()))
"""
# obs_encoder.transforms[0].ratio in the vitb cfg, every UMI workspace's value.
UMI_CROP_RATIO = 0.95
# What the converter writes when obs_encoder.transforms is null.
NO_CROP_RATIO = 0.0
# A first transform TimmObsEncoder would apply but the runtime does not.
RESIZE_TRANSFORM = {"_target_": "torchvision.transforms.Resize", "size": 224}
OUT_OF_RANGE_CROP_RATIO = 1.5
# A deterministic transform TimmObsEncoder would run after the crop but the runtime does not.
NORMALIZE_TRANSFORM = {"_target_": "torchvision.transforms.Normalize",
                       "mean": [0.5, 0.5, 0.5], "std": [0.5, 0.5, 0.5]}
# The UMI workspace's jitter, which the runtime skips on purpose.
COLOR_JITTER_TRANSFORM = {"_target_": "torchvision.transforms.ColorJitter",
                          "brightness": 0.3, "contrast": 0.4, "saturation": 0.5, "hue": 0.08}
UMI_CROP_TRANSFORM = {"type": "RandomCrop", "ratio": UMI_CROP_RATIO}
# Calls the converter's crop_ratio on argv[2] (JSON transforms) with no checkpoint.
CALL_CROP_RATIO = """
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("converter", sys.argv[1])
converter = importlib.util.module_from_spec(spec)
# @dataclass looks its module up in sys.modules.
sys.modules["converter"] = converter
spec.loader.exec_module(converter)
print(repr(converter.crop_ratio({"transforms": json.loads(sys.argv[2])})))
"""

VARIANTS = {
    "vitl": {
        "files": ["cup_wild_vit_l_1img.ckpt", "vitl/manifest.json", "vitl/activations.safetensors"],
        "args": lambda d: ["--checkpoint", str(d / "cup_wild_vit_l_1img.ckpt"), "--trust-pickle"],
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
    if deps_missing():
        return PYTHON + " lacks converter deps"
    return None


def deps_missing():
    deps = subprocess.run([PYTHON, "-c", PY_DEPS], capture_output=True, text=True)
    return deps.returncode != 0


class ConvertDiffusionPolicyTests(unittest.TestCase):
    def test_checkpoint_without_trust_pickle_is_refused(self):
        if deps_missing():
            self.skipTest(PYTHON + " lacks converter deps")
        # The path need not exist: the refusal must come before anything opens it.
        with tempfile.TemporaryDirectory(prefix="dp-convert-") as out_dir:
            res = subprocess.run(
                [PYTHON, str(CONVERTER), "--checkpoint", str(Path(out_dir) / "untrusted.ckpt"),
                 "--out", str(Path(out_dir) / "out.gguf")],
                capture_output=True, text=True)
        self.assertEqual(res.returncode, USAGE_ERROR, res.stdout + "\n" + res.stderr)
        self.assertIn("--trust-pickle", res.stderr)
        self.assertIn("--state-dict", res.stderr)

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

    def test_missing_rotation_rep_writes_default(self):
        # The runtime reads action.rotation_rep as optional; the converter must
        # still write it so every GGUF carries the same KV set.
        reason = skip_reason("vitb")
        if reason:
            self.skipTest(reason)
        vitb = Path(FIXTURE_DIR) / "vitb"
        with tempfile.TemporaryDirectory(prefix="dp-convert-") as out_dir:
            config = Path(out_dir) / "config.yaml"
            out = Path(out_dir) / "vitb-f32.gguf"
            strip = subprocess.run(
                [PYTHON, "-c", STRIP_ROTATION_REP, str(vitb / "config.yaml"), str(config)],
                capture_output=True, text=True)
            self.assertEqual(strip.returncode, 0, strip.stderr)
            res = subprocess.run(
                [PYTHON, str(CONVERTER), "--state-dict", str(vitb / "policy_state_dict.safetensors"),
                 "--config", str(config), "--outtype", "f32", "--out", str(out), "--verify"],
                capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, "converter failed:\n" + res.stdout + "\n" + res.stderr)
            read = subprocess.run([PYTHON, "-c", READ_ROTATION_REP, str(out)],
                                  capture_output=True, text=True)
            self.assertEqual(read.returncode, 0, read.stderr)
            self.assertEqual(read.stdout.strip(), ROTATION_REP_DEFAULT)


    def convert_vitb_with_edits(self, edits, extra_args=(), read_crop_ratio=False):
        reason = skip_reason("vitb")
        if reason:
            self.skipTest(reason)
        vitb = Path(FIXTURE_DIR) / "vitb"
        with tempfile.TemporaryDirectory(prefix="dp-convert-") as out_dir:
            config = Path(out_dir) / "config.yaml"
            out = Path(out_dir) / "vitb-f32.gguf"
            edit = subprocess.run(
                [PYTHON, "-c", EDIT_POLICY_CFG, str(vitb / "config.yaml"), str(config),
                 json.dumps(edits)],
                capture_output=True, text=True)
            self.assertEqual(edit.returncode, 0, edit.stderr)
            res = subprocess.run(
                [PYTHON, str(CONVERTER), "--state-dict", str(vitb / "policy_state_dict.safetensors"),
                 "--config", str(config), "--outtype", "f32", "--out", str(out), *extra_args],
                capture_output=True, text=True)
            if not read_crop_ratio:
                return res
            self.assertEqual(res.returncode, 0, "converter failed:\n" + res.stdout + "\n" + res.stderr)
            read = subprocess.run([PYTHON, "-c", READ_CROP_RATIO, str(out)],
                                  capture_output=True, text=True)
            self.assertEqual(read.returncode, 0, read.stderr)
            return float(read.stdout.strip())

    def test_crop_ratio_comes_from_obs_encoder_transforms(self):
        self.assertEqual(self.convert_vitb_with_edits([], read_crop_ratio=True), UMI_CROP_RATIO)

    def test_null_transforms_write_no_crop(self):
        ratio = self.convert_vitb_with_edits([["obs_encoder.transforms", None]],
                                             read_crop_ratio=True)
        self.assertEqual(ratio, NO_CROP_RATIO)

    def test_unsupported_transforms_abort_naming_the_key(self):
        for name, transforms in [
                ("first not RandomCrop", [RESIZE_TRANSFORM]),
                ("ratio out of range", [{"type": "RandomCrop", "ratio": OUT_OF_RANGE_CROP_RATIO}])]:
            with self.subTest(name):
                res = self.convert_vitb_with_edits([["obs_encoder.transforms", transforms]])
                self.assertEqual(res.returncode, CONVERTER_REFUSAL, res.stdout + "\n" + res.stderr)
                self.assertIn("obs_encoder.transforms", res.stderr)

    def call_crop_ratio(self, transforms):
        if deps_missing():
            self.skipTest(PYTHON + " lacks converter deps")
        return subprocess.run([PYTHON, "-c", CALL_CROP_RATIO, str(CONVERTER), json.dumps(transforms)],
                              capture_output=True, text=True)

    def test_color_jitter_after_crop_is_skipped(self):
        res = self.call_crop_ratio([UMI_CROP_TRANSFORM, COLOR_JITTER_TRANSFORM])
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(float(res.stdout.strip()), UMI_CROP_RATIO)

    def test_other_transform_after_crop_aborts_naming_it(self):
        res = self.call_crop_ratio([UMI_CROP_TRANSFORM, COLOR_JITTER_TRANSFORM, NORMALIZE_TRANSFORM])
        self.assertEqual(res.returncode, CONVERTER_REFUSAL, res.stdout + "\n" + res.stderr)
        self.assertIn("obs_encoder.transforms[2]", res.stderr)
        self.assertIn("Normalize", res.stderr)

    def test_missing_unet_keys_take_umi_defaults(self):
        res = self.convert_vitb_with_edits([[k, None] for k in UMI_DEFAULTED_KEYS],
                                           ["--verify", "--reference-dir",
                                            str(Path(FIXTURE_DIR) / "vitb")])
        self.assertEqual(res.returncode, 0, "converter failed:\n" + res.stdout + "\n" + res.stderr)
        self.assertRegex(res.stdout, r"reference: (\d+)/\1 match")

    def test_runtime_refused_values_abort_naming_the_key(self):
        for path, value, key in RUNTIME_REFUSED:
            with self.subTest(path=path):
                res = self.convert_vitb_with_edits([[path, value]])
                self.assertEqual(res.returncode, CONVERTER_REFUSAL, res.stdout + "\n" + res.stderr)
                self.assertIn(key, res.stderr)


if __name__ == "__main__":
    unittest.main()
