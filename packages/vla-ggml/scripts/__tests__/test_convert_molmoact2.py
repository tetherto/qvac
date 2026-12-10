"""Tests for convert_molmoact2_to_gguf.py.

Run: python3 -m unittest discover -s packages/vla-ggml/scripts/__tests__ -p 'test_convert_molmoact2.py'

Needs numpy, safetensors and gguf; the whole module skips when they are not
installed. Three groups:

  SyntheticCheckpointTests  always run. Build a tiny checkpoint with the real
                            tensor names, convert f32 and f16, verify.
  RealCheckpointTests       need MOLMOACT2_WEIGHTS (HF snapshot dir) and
                            MOLMOACT2_GGUF_F32 (a converted f32 GGUF); skip
                            otherwise. KV values against config.json and the
                            published architecture.
  DumpParityTests           also need MOLMOACT2_DUMP (the step-1 PyTorch
                            activations dir). Recompute single stages in numpy
                            from GGUF tensors and compare with the dump, which
                            proves the names, splits and chunk orders are the
                            ones the reference model uses.
"""

import importlib.util
import json
import math
import os
import sys
import tempfile
import unittest
from pathlib import Path

try:
    import numpy as np
    from gguf import GGUFReader
    from safetensors.numpy import load_file, save_file
    HAVE_DEPS = True
except ImportError:  # pragma: no cover - depends on the environment
    HAVE_DEPS = False

SCRIPT = Path(__file__).resolve().parent.parent / "convert_molmoact2_to_gguf.py"

if HAVE_DEPS:
    spec = importlib.util.spec_from_file_location("convert_molmoact2_to_gguf", SCRIPT)
    converter = importlib.util.module_from_spec(spec)
    # dataclasses resolve annotations through sys.modules[cls.__module__].
    sys.modules[spec.name] = converter
    spec.loader.exec_module(converter)

WEIGHTS = os.environ.get("MOLMOACT2_WEIGHTS")
GGUF_F32 = os.environ.get("MOLMOACT2_GGUF_F32")
DUMP = os.environ.get("MOLMOACT2_DUMP")

# Parity bar for numpy-vs-PyTorch single-stage recomputation (both F32
# inputs, numpy accumulates in F64). Activations reach ~1e4, so compare
# relative L2 error, not absolute values.
MIN_COS = 0.99999
MAX_REL_L2 = 1e-4


# ---------------------------------------------------------------------------
# Tiny synthetic checkpoint with the real tensor names.
# ---------------------------------------------------------------------------

TINY = {
    "vit_hidden": 8, "vit_heads": 2, "vit_ffn": 12, "patch": 2, "image": 6, "vit_layers_config": 4,
    "vit_taps": [-2, -3],  # -> absolute [2, 1], so 3 of the 4 config layers are stored
    "pool_hidden": 8, "pool_heads": 2, "proj_ffn": 16,
    "llm_layers": 2, "llm_hidden": 16, "llm_heads": 4, "llm_kv": 2, "llm_head_dim": 4, "llm_ffn": 24,
    "vocab": 50, "extra_vocab": 6,
    "ae_hidden": 8, "ae_heads": 2, "ae_mlp_ratio": 4.0, "ae_multiple_of": 16, "ae_t_dim": 6,
    "action_dim": 4, "horizon": 3,
}
TINY_AE_FFN = 32  # round_up(8 * 4.0, 16)
TINY_VIT_STORED = 3


def tiny_config(t=TINY):
    return {
        "action_end_token_id": 41, "action_expert_depth_gate": False,
        "action_mode": "both", "action_output_token_id": 39,
        "action_start_token_id": 40, "action_token_start_id": 42,
        "max_action_horizon": t["horizon"], "max_action_dim": t["action_dim"],
        "mask_action_dim_padding": True, "n_obs_steps": 1,
        "num_action_tokens": 4, "num_state_tokens": 4, "state_format": "discrete",
        "state_start_token_id": 30, "state_end_token_id": 31, "state_token_start_id": 32,
        "flow_matching_num_steps": 5,
        "image_start_token_id": 50, "image_end_token_id": 51, "image_patch_id": 52,
        "image_col_id": 53, "low_res_image_start_token_id": 54, "image_low_res_id": 55,
        "frame_start_token_id": 50, "frame_end_token_id": 51,
        "bos_token_id": 2, "eos_token_id": 2, "pad_token_id": 1,
        "tie_word_embeddings": False, "norm_stats_filename": "norm_stats.json",
        "action_expert_config": {
            "causal_attn": False, "context_layer_norm": True,
            "ffn_multiple_of": t["ae_multiple_of"], "hidden_size": t["ae_hidden"],
            "mlp_ratio": t["ae_mlp_ratio"], "num_heads": t["ae_heads"],
            "num_layers": t["llm_layers"], "qk_norm": True, "qk_norm_eps": 1e-6,
            "rope": True, "timestep_embed_dim": t["ae_t_dim"],
        },
        "adapter_config": {
            "head_dim": t["pool_hidden"] // t["pool_heads"], "hidden_act": "silu",
            "hidden_size": t["pool_hidden"], "intermediate_size": t["proj_ffn"],
            "num_attention_heads": t["pool_heads"], "num_key_value_heads": t["pool_heads"],
            "pooling_attention_mask": True, "text_hidden_size": t["llm_hidden"],
            "vit_layers": t["vit_taps"],
        },
        "text_config": {
            "additional_vocab_size": t["extra_vocab"], "head_dim": t["llm_head_dim"],
            "hidden_act": "silu", "hidden_size": t["llm_hidden"],
            "intermediate_size": t["llm_ffn"], "layer_norm_eps": 1e-6,
            "max_position_embeddings": 64, "norm_after": False,
            "num_attention_heads": t["llm_heads"], "num_hidden_layers": t["llm_layers"],
            "num_key_value_heads": t["llm_kv"], "qk_norm_type": "qwen3", "qkv_bias": False,
            "rope_scaling_layers": None, "rope_theta": 5000000.0,
            "use_qk_norm": True, "vocab_size": t["vocab"],
        },
        "vit_config": {
            "head_dim": t["vit_hidden"] // t["vit_heads"], "hidden_act": "gelu_pytorch_tanh",
            "hidden_size": t["vit_hidden"], "image_default_input_size": [t["image"], t["image"]],
            "image_num_pos": (t["image"] // t["patch"]) ** 2, "image_patch_size": t["patch"],
            "intermediate_size": t["vit_ffn"], "layer_norm_eps": 1e-6,
            "num_attention_heads": t["vit_heads"], "num_hidden_layers": t["vit_layers_config"],
            "num_key_value_heads": t["vit_heads"],
        },
    }


def tiny_processor_config(t=TINY, **image_overrides):
    return {
        "image_processor": {
            "crop_mode": "resize", "image_mean": [0.5] * 3, "image_std": [0.5] * 3,
            "patch_size": t["patch"], "pooling_size": [2, 2], "resample": 2,
            "size": {"height": t["image"], "width": t["image"]},
            **image_overrides,
        },
        "use_single_crop_col_tokens": False, "use_single_crop_start_token": True,
    }


def tiny_norm_stats():
    def stats(n):
        base = {f: [0.25 * (i + 1) for i in range(n)]
                for f in ("min", "max", "mean", "std", "q01", "q10", "q50", "q90", "q99")}
        base.update(count=[10.0], mask=[True] * (n - 1) + [False],
                    names=[f"j{i}" for i in range(n)])
        return base
    return {
        "format": "molmoact2_norm_stats.v1", "norm_mode": "q01_q99",
        "metadata_by_tag": {
            "tag_a": {"action_key": "action", "state_key": "observation.state",
                      "camera_keys": ["cam0", "cam1"], "normalize_gripper": False,
                      "action_horizon": 2, "n_action_steps": 2, "setup_type": "setup a",
                      "control_mode": "absolute joint pose",
                      "action_stats": stats(3), "state_stats": stats(3)},
            "tag_b": {"action_key": "action", "state_key": "observation.state",
                      "camera_keys": [], "normalize_gripper": True,
                      "action_horizon": 3, "n_action_steps": 3, "setup_type": "setup b",
                      "control_mode": "delta end-effector pose",
                      "action_stats": stats(2), "state_stats": stats(4)},
        },
    }


def tiny_tensors(t=TINY, seed=0):
    rng = np.random.default_rng(seed)
    out = {}

    def add(name, *shape):
        out[name] = rng.standard_normal(shape).astype(np.float32)

    vit, vh = "model.vision_backbone.image_vit", t["vit_hidden"]
    add(f"{vit}.patch_embedding.weight", vh, t["patch"] ** 2 * 3)
    add(f"{vit}.patch_embedding.bias", vh)
    add(f"{vit}.positional_embedding", (t["image"] // t["patch"]) ** 2, vh)
    for i in range(TINY_VIT_STORED):
        b = f"{vit}.transformer.resblocks.{i}"
        for n in ("attention_norm", "ffn_norm"):
            add(f"{b}.{n}.weight", vh)
            add(f"{b}.{n}.bias", vh)
        for n in ("wq", "wk", "wv", "wo"):
            add(f"{b}.attention.{n}.weight", vh, vh)
            add(f"{b}.attention.{n}.bias", vh)
        add(f"{b}.feed_forward.w1.weight", t["vit_ffn"], vh)
        add(f"{b}.feed_forward.w1.bias", t["vit_ffn"])
        add(f"{b}.feed_forward.w2.weight", vh, t["vit_ffn"])
        add(f"{b}.feed_forward.w2.bias", vh)
    pool, ph = "model.vision_backbone.image_pooling_2d", t["pool_hidden"]
    for n in ("wq", "wk", "wv"):
        add(f"{pool}.{n}.weight", ph, 2 * vh)
        add(f"{pool}.{n}.bias", ph)
    add(f"{pool}.wo.weight", ph, ph)
    add(f"{pool}.wo.bias", ph)
    proj = "model.vision_backbone.image_projector"
    add(f"{proj}.w1.weight", t["proj_ffn"], ph)
    add(f"{proj}.w3.weight", t["proj_ffn"], ph)
    add(f"{proj}.w2.weight", t["llm_hidden"], t["proj_ffn"])

    llm, lh, hd = "model.transformer", t["llm_hidden"], t["llm_head_dim"]
    add(f"{llm}.wte.embedding", t["vocab"], lh)
    add(f"{llm}.wte.new_embedding", t["extra_vocab"], lh)
    add(f"{llm}.ln_f.weight", lh)
    add(f"{llm}.rotary_emb.inv_freq", hd // 2)
    q_dim, kv_dim = t["llm_heads"] * hd, t["llm_kv"] * hd
    for i in range(t["llm_layers"]):
        b = f"{llm}.blocks.{i}"
        add(f"{b}.attn_norm.weight", lh)
        add(f"{b}.ff_norm.weight", lh)
        add(f"{b}.self_attn.att_proj.weight", q_dim + 2 * kv_dim, lh)
        add(f"{b}.self_attn.attn_out.weight", lh, q_dim)
        add(f"{b}.self_attn.q_norm.weight", hd)
        add(f"{b}.self_attn.k_norm.weight", hd)
        add(f"{b}.mlp.ff_proj.weight", 2 * t["llm_ffn"], lh)
        add(f"{b}.mlp.ff_out.weight", lh, t["llm_ffn"])
    add("lm_head.weight", t["vocab"], lh)

    ae, ah = "model.action_expert", t["ae_hidden"]
    add(f"{ae}.time_embed.1.weight", ah, t["ae_t_dim"])
    add(f"{ae}.time_embed.1.bias", ah)
    add(f"{ae}.time_embed.3.weight", ah, ah)
    add(f"{ae}.time_embed.3.bias", ah)
    add(f"{ae}.action_embed.weight", ah, t["action_dim"])
    add(f"{ae}.action_embed.bias", ah)
    add(f"{ae}.context_k_proj.weight", ah, kv_dim)
    add(f"{ae}.context_v_proj.weight", ah, kv_dim)
    for i in range(t["llm_layers"]):
        b = f"{ae}.blocks.{i}"
        add(f"{b}.modulation.linear.weight", 9 * ah, ah)
        add(f"{b}.modulation.linear.bias", 9 * ah)
        add(f"{b}.self_attn.qkv.weight", 3 * ah, ah)
        add(f"{b}.self_attn.qkv.bias", 3 * ah)
        for n in ("self_attn.out_proj", "cross_attn.q_proj", "cross_attn.out_proj"):
            add(f"{b}.{n}.weight", ah, ah)
            add(f"{b}.{n}.bias", ah)
        add(f"{b}.mlp.gate_proj.weight", TINY_AE_FFN, ah)
        add(f"{b}.mlp.gate_proj.bias", TINY_AE_FFN)
        add(f"{b}.mlp.up_proj.weight", TINY_AE_FFN, ah)
        add(f"{b}.mlp.up_proj.bias", TINY_AE_FFN)
        add(f"{b}.mlp.down_proj.weight", ah, TINY_AE_FFN)
        add(f"{b}.mlp.down_proj.bias", ah)
    add(f"{ae}.final_layer.modulation.linear.weight", 2 * ah, ah)
    add(f"{ae}.final_layer.modulation.linear.bias", 2 * ah)
    add(f"{ae}.final_layer.linear.weight", t["action_dim"], ah)
    add(f"{ae}.final_layer.linear.bias", t["action_dim"])
    return out


# Think checkpoint: per-layer depth gate plus depth-reasoning config keys.
THINK_DEPTH = {
    "depth_mode": 2, "num_depth_codes": 100, "num_depth_tokens": 6,
    "depth_output_token_id": 60, "depth_start_token_id": 61, "depth_end_token_id": 62,
    # Equals depth_end_token_id, so the range overlaps a marker id and exercises
    # the de-duplication.
    "depth_token_start_id": 62,
}
THINK_HORIZON_BIG = 20  # makes horizon * 16 exceed num_depth_codes + 8


def tiny_think_config(t=TINY):
    cfg = tiny_config(t)
    cfg.update(THINK_DEPTH)
    cfg.update(action_expert_depth_gate=True, action_expert_depth_gate_per_layer=True,
               enable_depth_reasoning=True)
    return cfg


def tiny_think_tensors(t=TINY, seed=1):
    rng = np.random.default_rng(seed)
    out = tiny_tensors(t)
    kv_dim = t["llm_kv"] * t["llm_head_dim"]
    for i in range(t["llm_layers"]):
        name = f"model.action_expert_depth_gate.{i}"
        out[f"{name}.weight"] = rng.standard_normal((1, kv_dim)).astype(np.float32)
        out[f"{name}.bias"] = rng.standard_normal((1,)).astype(np.float32)
    return out


def write_tiny_checkpoint(directory, tensors=None, config=None):
    directory = Path(directory)
    tensors = tiny_tensors() if tensors is None else tensors
    # Two shards, so the index path is exercised.
    keys = sorted(tensors)
    half = len(keys) // 2
    shards = {"model-00001-of-00002.safetensors": keys[:half],
              "model-00002-of-00002.safetensors": keys[half:]}
    weight_map = {}
    for shard, shard_keys in shards.items():
        save_file({k: tensors[k] for k in shard_keys}, str(directory / shard))
        weight_map.update({k: shard for k in shard_keys})
    (directory / "model.safetensors.index.json").write_text(json.dumps({"weight_map": weight_map}))
    (directory / "config.json").write_text(json.dumps(config or tiny_config()))
    (directory / "processor_config.json").write_text(json.dumps(tiny_processor_config()))
    (directory / "norm_stats.json").write_text(json.dumps(tiny_norm_stats()))
    return tensors


def kv(reader, key):
    field = reader.fields[key]
    return field.contents()


def gguf_tensor(reader, name):
    for t in reader.tensors:
        if t.name == name:
            return np.asarray(t.data)
    raise KeyError(name)


@unittest.skipUnless(HAVE_DEPS, "needs numpy, safetensors and gguf")
class SyntheticCheckpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.ckpt = self.dir / "ckpt"
        self.ckpt.mkdir()
        self.tensors = write_tiny_checkpoint(self.ckpt)

    def convert(self, outtype, include_lm_head=False):
        out = self.dir / f"tiny-{outtype}.gguf"
        converter.convert(self.ckpt, out, outtype, include_lm_head)
        return out

    def test_f32_round_trip_is_bit_exact(self):
        out = self.convert("f32")
        info = converter.verify(self.ckpt, out, "f32", False)
        self.assertEqual(info["source_tensors_checked"], len(self.tensors) - 2)
        self.assertEqual(set(info["skipped"]),
                         {"lm_head.weight", "model.transformer.rotary_emb.inv_freq"})

    def test_f16_policy_and_values(self):
        out = self.convert("f16")
        converter.verify(self.ckpt, out, "f16", False)
        reader = GGUFReader(str(out))
        types = {t.name: t.tensor_type.name for t in reader.tensors}
        self.assertEqual(types["blk.0.attn_q.weight"], "F16")
        self.assertEqual(types["token_embd.weight"], "F16")
        self.assertEqual(types["v.patch_embd.weight"], "F16")
        for keep_f32 in ("blk.0.attn_norm.weight", "v.blk.0.attn_q.bias",
                         "v.position_embd.weight", "expert.blk.0.modulation.weight",
                         "expert.final.modulation.weight", "expert.blk.0.attn_q.bias"):
            self.assertEqual(types[keep_f32], "F32", keep_f32)

    def test_split_and_concat_follow_the_reference_layout(self):
        reader = GGUFReader(str(self.convert("f32")))
        t, src = TINY, self.tensors
        ff = src["model.transformer.blocks.1.mlp.ff_proj.weight"]
        # LanguageModelMLP: x, gate = ff_proj(x).chunk(2) -> up first, gate second.
        np.testing.assert_array_equal(gguf_tensor(reader, "blk.1.ffn_up.weight"), ff[:t["llm_ffn"]])
        np.testing.assert_array_equal(gguf_tensor(reader, "blk.1.ffn_gate.weight"), ff[t["llm_ffn"]:])
        att = src["model.transformer.blocks.0.self_attn.att_proj.weight"]
        q_dim, kv_dim = t["llm_heads"] * t["llm_head_dim"], t["llm_kv"] * t["llm_head_dim"]
        np.testing.assert_array_equal(gguf_tensor(reader, "blk.0.attn_k.weight"),
                                      att[q_dim:q_dim + kv_dim])
        emb = gguf_tensor(reader, "token_embd.weight")
        self.assertEqual(emb.shape, (t["vocab"] + t["extra_vocab"], t["llm_hidden"]))
        np.testing.assert_array_equal(emb[t["vocab"]:], src["model.transformer.wte.new_embedding"])
        qkv_b = src["model.action_expert.blocks.1.self_attn.qkv.bias"]
        np.testing.assert_array_equal(gguf_tensor(reader, "expert.blk.1.attn_v.bias"),
                                      qkv_b[2 * t["ae_hidden"]:])
        np.testing.assert_array_equal(gguf_tensor(reader, "mm.proj.ffn_gate.weight"),
                                      src["model.vision_backbone.image_projector.w1.weight"])
        names = {x.name for x in reader.tensors}
        self.assertNotIn("output.weight", names)
        self.assertNotIn(f"v.blk.{TINY_VIT_STORED}.ln1.weight", names)

    def test_lm_head_is_written_on_request(self):
        out = self.convert("f32", include_lm_head=True)
        info = converter.verify(self.ckpt, out, "f32", True)
        self.assertNotIn("lm_head.weight", info["skipped"])
        reader = GGUFReader(str(out))
        self.assertTrue(kv(reader, "molmoact2.has_lm_head"))
        np.testing.assert_array_equal(gguf_tensor(reader, "output.weight"), self.tensors["lm_head.weight"])

    def test_hparams_and_norm_stats_kv(self):
        reader = GGUFReader(str(self.convert("f32")))
        self.assertEqual(kv(reader, "general.architecture"), "molmoact2")
        self.assertEqual(kv(reader, "molmoact2.vision.num_layers"), TINY_VIT_STORED)
        self.assertEqual(kv(reader, "molmoact2.vision.num_layers_config"), TINY["vit_layers_config"])
        self.assertEqual(kv(reader, "molmoact2.vision.feature_layers"), [2, 1])
        self.assertEqual(kv(reader, "molmoact2.vision.resample"), "bilinear")
        # 3x3 patches pooled 2x2 with a padded odd edge -> 2x2 tokens.
        self.assertEqual(kv(reader, "molmoact2.connector.tokens_per_image"), 4)
        self.assertEqual(kv(reader, "molmoact2.expert.ffn_length"), TINY_AE_FFN)
        self.assertEqual(kv(reader, "molmoact2.text.embd_rows"), TINY["vocab"] + TINY["extra_vocab"])
        self.assertEqual(kv(reader, "molmoact2.expert.modulation_layout"),
                         list(converter.BLOCK_MODULATION_LAYOUT))
        self.assertEqual(kv(reader, "molmoact2.norm.tags"), ["tag_a", "tag_b"])
        self.assertEqual(kv(reader, "molmoact2.norm.tag_b.state.dim"), 4)
        self.assertEqual(kv(reader, "molmoact2.norm.tag_a.state.mask"), [True, True, False])
        self.assertEqual(kv(reader, "molmoact2.norm.tag_a.camera_keys"), ["cam0", "cam1"])
        self.assertEqual(kv(reader, "molmoact2.norm.tag_b.num_camera_keys"), 0)
        np.testing.assert_array_equal(
            np.float32(kv(reader, "molmoact2.norm.tag_a.action.q99")),
            np.float32(tiny_norm_stats()["metadata_by_tag"]["tag_a"]["action_stats"]["q99"]))

    def test_unmapped_source_tensor_fails(self):
        tensors = dict(self.tensors)
        tensors["model.unexpected.weight"] = np.zeros((2, 2), np.float32)
        other = self.dir / "ckpt2"
        other.mkdir()
        write_tiny_checkpoint(other, tensors)
        with self.assertRaisesRegex(ValueError, "model.unexpected.weight is not mapped"):
            converter.convert(other, self.dir / "x.gguf", "f32")
        self.assertFalse((self.dir / "x.gguf").exists())

    def test_shard_outside_checkpoint_is_rejected(self):
        outside = self.dir / "outside.safetensors"
        save_file({"x": np.zeros((1,), np.float32)}, str(outside))
        index = json.loads((self.ckpt / "model.safetensors.index.json").read_text())
        first = next(iter(index["weight_map"]))
        index["weight_map"][first] = "../outside.safetensors"
        (self.ckpt / "model.safetensors.index.json").write_text(json.dumps(index))
        with self.assertRaisesRegex(ValueError, "resolves outside"):
            converter.convert(self.ckpt, self.dir / "s.gguf", "f32")

    def test_shard_symlink_outside_checkpoint_is_rejected(self):
        index = json.loads((self.ckpt / "model.safetensors.index.json").read_text())
        shard = sorted(set(index["weight_map"].values()))[0]
        moved = self.dir / "moved.safetensors"
        (self.ckpt / shard).rename(moved)
        try:
            (self.ckpt / shard).symlink_to(moved)
        except OSError as e:
            # Windows refuses symlinks (WinError 1314) without Developer Mode or
            # the create-symlink privilege; the check itself is not Windows-specific.
            self.skipTest(f"cannot create a symlink here: {e}")
        with self.assertRaisesRegex(ValueError, "resolves outside"):
            converter.convert(self.ckpt, self.dir / "l.gguf", "f32")

    def test_norm_stats_outside_checkpoint_is_rejected(self):
        cfg = tiny_config()
        cfg["norm_stats_filename"] = str(self.dir / "norm_stats.json")
        (self.dir / "norm_stats.json").write_text(json.dumps(tiny_norm_stats()))
        other = self.dir / "ckpt_norm"
        other.mkdir()
        write_tiny_checkpoint(other, self.tensors, cfg)
        with self.assertRaisesRegex(ValueError, "resolves outside"):
            converter.convert(other, self.dir / "n.gguf", "f32")
        self.assertFalse((self.dir / "n.gguf").exists())

    def test_norm_stats_in_a_subdir_is_accepted(self):
        cfg = tiny_config()
        cfg["norm_stats_filename"] = "stats/norm_stats.json"
        other = self.dir / "ckpt_sub"
        other.mkdir()
        write_tiny_checkpoint(other, self.tensors, cfg)
        (other / "stats").mkdir()
        (other / "stats" / "norm_stats.json").write_text(json.dumps(tiny_norm_stats()))
        converter.convert(other, self.dir / "sub.gguf", "f32")
        self.assertTrue((self.dir / "sub.gguf").exists())

    def test_shape_mismatch_with_config_fails(self):
        cfg = tiny_config()
        cfg["text_config"]["intermediate_size"] = TINY["llm_ffn"] + 1
        other = self.dir / "ckpt3"
        other.mkdir()
        write_tiny_checkpoint(other, self.tensors, cfg)
        with self.assertRaises(ValueError):
            converter.convert(other, self.dir / "y.gguf", "f32")

    def test_unsupported_depth_gate_is_rejected(self):
        cfg = tiny_config()
        cfg["action_expert_depth_gate"] = True
        other = self.dir / "ckpt4"
        other.mkdir()
        write_tiny_checkpoint(other, self.tensors, cfg)
        with self.assertRaisesRegex(ValueError, "depth_gate"):
            converter.convert(other, self.dir / "z.gguf", "f32")

    def test_shared_depth_gate_is_rejected(self):
        cfg = tiny_think_config()
        cfg["action_expert_depth_gate_per_layer"] = False
        other = self.dir / "ckpt5"
        other.mkdir()
        write_tiny_checkpoint(other, tiny_think_tensors(), cfg)
        with self.assertRaisesRegex(ValueError, "single shared gate"):
            converter.convert(other, self.dir / "w.gguf", "f32")

    def test_depth_reasoning_without_gate_is_rejected(self):
        cfg = tiny_think_config()
        cfg["action_expert_depth_gate"] = False
        tensors = {k: v for k, v in tiny_think_tensors().items()
                   if not k.startswith("model.action_expert_depth_gate.")}
        other = self.dir / "ckpt7"
        other.mkdir()
        write_tiny_checkpoint(other, tensors, cfg)
        with self.assertRaisesRegex(ValueError, "without action_expert_depth_gate"):
            converter.convert(other, self.dir / "u.gguf", "f32")
        self.assertFalse((self.dir / "u.gguf").exists())

    def test_preprocessing_other_than_the_runtime_is_rejected(self):
        # 0.48145466 / 0.26862954: the CLIP mean and std, a common other choice.
        cases = {
            "mean": ({"image_mean": [0.48145466] * 3}, "image_mean"),
            "std": ({"image_std": [0.26862954] * 3}, "image_std"),
            "resample": ({"resample": 3}, "resample=bicubic"),
            "crop": ({"crop_mode": "overlap-and-resize-c2"}, "crop_mode"),
        }
        for name, (overrides, pattern) in cases.items():
            with self.subTest(name):
                other = self.dir / f"ckpt-pre-{name}"
                other.mkdir()
                write_tiny_checkpoint(other, self.tensors, tiny_config())
                (other / "processor_config.json").write_text(
                    json.dumps(tiny_processor_config(**overrides)))
                with self.assertRaisesRegex(ValueError, pattern):
                    converter.convert(other, self.dir / f"pre-{name}.gguf", "f32")

    def test_depth_gate_layer_count_must_match_llm_layers(self):
        tensors = tiny_think_tensors()
        for n in ("weight", "bias"):
            del tensors[f"model.action_expert_depth_gate.{TINY['llm_layers'] - 1}.{n}"]
        other = self.dir / "ckpt6"
        other.mkdir()
        write_tiny_checkpoint(other, tensors, tiny_think_config())
        with self.assertRaisesRegex(ValueError, "one per LLM layer"):
            converter.convert(other, self.dir / "v.gguf", "f32")

    def test_verify_catches_corrupted_bytes(self):
        out = self.convert("f32")
        reader = GGUFReader(str(out))
        target = next(t for t in reader.tensors if t.name == "expert.blk.0.attn_k.weight")
        offset = int(target.data_offset)
        with open(out, "r+b") as fh:
            fh.seek(offset)
            first = fh.read(1)
            fh.seek(offset)
            fh.write(bytes([first[0] ^ 0xFF]))
        with self.assertRaisesRegex(RuntimeError, "expert.blk.0.attn_k.weight"):
            converter.verify(self.ckpt, out, "f32", False)


@unittest.skipUnless(HAVE_DEPS, "needs numpy, safetensors and gguf")
class ThinkCheckpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def make(self, config=None, tensors=None, name="think"):
        d = self.dir / name
        d.mkdir()
        tensors = tiny_think_tensors() if tensors is None else tensors
        write_tiny_checkpoint(d, tensors, config or tiny_think_config())
        return d, tensors

    def test_gate_tensors_mapped_f32_and_f16(self):
        d, src = self.make()
        kv_dim = TINY["llm_kv"] * TINY["llm_head_dim"]
        for outtype in ("f32", "f16"):
            out = self.dir / f"t-{outtype}.gguf"
            info = converter.convert(d, out, outtype)
            converter.verify(d, out, outtype)
            reader = GGUFReader(str(out))
            types = {t.name: t.tensor_type.name for t in reader.tensors}
            for i in range(TINY["llm_layers"]):
                w = gguf_tensor(reader, f"expert.blk.{i}.depth_gate.weight")
                self.assertEqual(w.shape, (1, kv_dim))
                np.testing.assert_array_equal(
                    w, src[f"model.action_expert_depth_gate.{i}.weight"])
                np.testing.assert_array_equal(
                    gguf_tensor(reader, f"expert.blk.{i}.depth_gate.bias"),
                    src[f"model.action_expert_depth_gate.{i}.bias"])
                self.assertEqual(types[f"expert.blk.{i}.depth_gate.weight"], "F32")
                self.assertEqual(types[f"expert.blk.{i}.depth_gate.bias"], "F32")
        gate_names = [t.name for t in reader.tensors if "depth_gate" in t.name]
        self.assertEqual(len(gate_names), 2 * TINY["llm_layers"])
        self.assertEqual(set(info["skipped"]), {"model.transformer.rotary_emb.inv_freq"})

    def test_lm_head_defaults_on_for_depth_reasoning(self):
        d, src = self.make()
        out = self.dir / "auto.gguf"
        converter.convert(d, out, "f32")
        reader = GGUFReader(str(out))
        self.assertTrue(kv(reader, "molmoact2.has_lm_head"))
        np.testing.assert_array_equal(gguf_tensor(reader, "output.weight"), src["lm_head.weight"])

    def test_explicit_no_lm_head_errors(self):
        d, _ = self.make()
        with self.assertRaisesRegex(ValueError, "needs lm_head"):
            converter.convert(d, self.dir / "no.gguf", "f32", include_lm_head=False)
        self.assertFalse((self.dir / "no.gguf").exists())

    def test_depth_config_without_lm_head_tensor_errors(self):
        tensors = tiny_think_tensors()
        del tensors["lm_head.weight"]
        d, _ = self.make(tensors=tensors)
        with self.assertRaisesRegex(KeyError, "lm_head.weight"):
            converter.convert(d, self.dir / "nolm.gguf", "f32")

    def test_depth_kv(self):
        d, _ = self.make()
        out = self.dir / "kv.gguf"
        converter.convert(d, out, "f32")
        reader = GGUFReader(str(out))
        p = "molmoact2."
        self.assertTrue(kv(reader, p + "depth.enabled"))
        self.assertEqual(kv(reader, p + "depth.mode"), THINK_DEPTH["depth_mode"])
        self.assertEqual(kv(reader, p + "depth.num_codes"), THINK_DEPTH["num_depth_codes"])
        self.assertEqual(kv(reader, p + "depth.num_tokens"), THINK_DEPTH["num_depth_tokens"])
        for cfg_key in ("depth_output_token_id", "depth_start_token_id", "depth_end_token_id",
                        "depth_token_start_id"):
            self.assertEqual(kv(reader, p + "token." + cfg_key.removesuffix("_id")),
                             THINK_DEPTH[cfg_key])
        # horizon 3 * 16 = 48 < 100 + 8
        self.assertEqual(kv(reader, p + "depth.max_decode_steps"),
                         THINK_DEPTH["num_depth_codes"] + converter.DEPTH_DECODE_EXTRA_STEPS)
        start = THINK_DEPTH["depth_token_start_id"]
        want = list(dict.fromkeys(
            [60, 61, 62] + list(range(start, start + THINK_DEPTH["num_depth_tokens"]))))
        self.assertEqual(want, [60, 61, 62, 63, 64, 65, 66, 67])
        self.assertEqual(list(kv(reader, p + "expert.depth_gate_token_ids")), want)

    def test_max_decode_steps_uses_horizon_when_larger(self):
        t = dict(TINY, horizon=THINK_HORIZON_BIG)
        cfg = tiny_think_config(t)
        d, _ = self.make(config=cfg, name="bigh")
        out = self.dir / "bigh.gguf"
        converter.convert(d, out, "f32")
        steps = kv(GGUFReader(str(out)), "molmoact2.depth.max_decode_steps")
        self.assertEqual(steps, THINK_HORIZON_BIG * converter.DEPTH_DECODE_STEPS_PER_ACTION)

    def test_base_checkpoint_only_gains_depth_enabled_false(self):
        d = self.dir / "base"
        d.mkdir()
        write_tiny_checkpoint(d)
        out = self.dir / "base.gguf"
        converter.convert(d, out, "f32")
        reader = GGUFReader(str(out))
        self.assertFalse(kv(reader, "molmoact2.depth.enabled"))
        self.assertFalse(kv(reader, "molmoact2.has_lm_head"))
        extra = [k for k in reader.fields if k.startswith("molmoact2.depth.")
                 or "depth" in k.split("molmoact2.", 1)[-1]]
        self.assertEqual(extra, ["molmoact2.depth.enabled"])
        self.assertFalse(any("depth_gate" in t.name for t in reader.tensors))


# ---------------------------------------------------------------------------
# Real checkpoint: KV against config.json and the published architecture.
# ---------------------------------------------------------------------------


@unittest.skipUnless(HAVE_DEPS and WEIGHTS and GGUF_F32,
                     "set MOLMOACT2_WEIGHTS and MOLMOACT2_GGUF_F32")
class RealCheckpointTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reader = GGUFReader(GGUF_F32)
        cls.cfg = json.loads((Path(WEIGHTS) / "config.json").read_text())
        cls.norm = json.loads((Path(WEIGHTS) / "norm_stats.json").read_text())

    def test_architecture_values(self):
        r, c = self.reader, self.cfg
        expect = {
            "general.architecture": "molmoact2",
            "molmoact2.vision.image_size": 378, "molmoact2.vision.patch_size": 14,
            "molmoact2.vision.num_patches": 729, "molmoact2.vision.hidden_size": 1152,
            "molmoact2.vision.num_heads": 16, "molmoact2.vision.ffn_length": 4304,
            "molmoact2.vision.num_layers": 25, "molmoact2.vision.num_layers_config": 27,
            "molmoact2.vision.feature_layers": [24, 18],
            "molmoact2.vision.activation": "gelu_pytorch_tanh",
            "molmoact2.connector.pool_size": [2, 2], "molmoact2.connector.pool_input_dim": 2304,
            "molmoact2.connector.pool_num_heads": 16, "molmoact2.connector.pool_head_dim": 72,
            "molmoact2.connector.proj_ffn_length": 9728, "molmoact2.connector.out_dim": 2560,
            "molmoact2.connector.tokens_per_image": 196,
            "molmoact2.text.num_layers": 36, "molmoact2.text.hidden_size": 2560,
            "molmoact2.text.num_heads": 32, "molmoact2.text.num_kv_heads": 8,
            "molmoact2.text.head_dim": 128, "molmoact2.text.ffn_length": 9728,
            "molmoact2.text.vocab_size": 154624, "molmoact2.text.embd_rows": 154752,
            "molmoact2.expert.num_layers": 36, "molmoact2.expert.hidden_size": 768,
            "molmoact2.expert.num_heads": 8, "molmoact2.expert.head_dim": 96,
            "molmoact2.expert.ffn_length": 3072, "molmoact2.expert.context_kv_dim": 1024,
            "molmoact2.flow.num_steps": 10, "molmoact2.max_action_dim": 32,
            "molmoact2.max_action_horizon": 30, "molmoact2.token.num_state_tokens": 256,
            "molmoact2.expert.cross_mask_token_ids": [151645],
            "molmoact2.has_lm_head": False,
            "molmoact2.norm.franka_droid.action_horizon": 15,
        }
        for key, value in expect.items():
            self.assertEqual(kv(r, key), value, key)
        self.assertAlmostEqual(kv(r, "molmoact2.text.rope_freq_base"),
                               c["text_config"]["rope_theta"])
        self.assertAlmostEqual(kv(r, "molmoact2.text.rms_norm_eps"),
                               c["text_config"]["layer_norm_eps"], places=12)
        for key in ("image_patch_id", "image_start_token_id", "image_end_token_id",
                    "eos_token_id", "bos_token_id", "pad_token_id", "state_token_start_id"):
            self.assertEqual(kv(r, "molmoact2.token." + key.removesuffix("_id")), c[key], key)

    def test_norm_stats_match_json_as_float32(self):
        r = self.reader
        tags = list(self.norm["metadata_by_tag"])
        self.assertEqual(kv(r, "molmoact2.norm.tags"), tags)
        for tag in tags:
            meta = self.norm["metadata_by_tag"][tag]
            for feature in ("state", "action"):
                stats = meta[f"{feature}_stats"]
                for field in converter.NORM_STAT_FLOAT_FIELDS:
                    got = np.asarray(kv(r, f"molmoact2.norm.{tag}.{feature}.{field}"), np.float32)
                    np.testing.assert_array_equal(got, np.asarray(stats[field], np.float32))
                self.assertEqual(kv(r, f"molmoact2.norm.{tag}.{feature}.mask"), stats["mask"])

    def test_skipped_rope_buffer_matches_kv(self):
        ckpt = converter.SafetensorsCheckpoint(Path(WEIGHTS))
        inv = np.asarray(ckpt.array(converter.PT_ROPE_INV_FREQ), np.float64)
        theta = kv(self.reader, "molmoact2.text.rope_freq_base")
        hd = kv(self.reader, "molmoact2.text.head_dim")
        expect = 1.0 / theta ** (np.arange(0, hd, 2, dtype=np.float64) / hd)
        np.testing.assert_allclose(inv, expect, rtol=1e-6)


# ---------------------------------------------------------------------------
# Stage parity against the step-1 PyTorch dump, from GGUF tensors.
# ---------------------------------------------------------------------------


def _cos_rel(a, b):
    a, b = np.asarray(a, np.float64).ravel(), np.asarray(b, np.float64).ravel()
    cos = float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b)))
    rel = float(np.linalg.norm(a - b) / np.linalg.norm(b))
    return cos, rel


def _rms(x, eps, w=None):
    y = x / np.sqrt(np.mean(x * x, axis=-1, keepdims=True) + eps)
    return y if w is None else y * w


def _layer_norm(x, w, b, eps):
    mu = x.mean(-1, keepdims=True)
    var = ((x - mu) ** 2).mean(-1, keepdims=True)
    return (x - mu) / np.sqrt(var + eps) * w + b


def _silu(x):
    return x / (1.0 + np.exp(-x))


def _gelu_tanh(x):
    return 0.5 * x * (1.0 + np.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)))


def _softmax(x):
    x = x - x.max(-1, keepdims=True)
    e = np.exp(x)
    return e / e.sum(-1, keepdims=True)


def _attention(q, k, v, allowed=None):
    """q (Sq,H,D), k/v (Sk,H,D) -> (Sq,H*D). allowed: bool (Sq,Sk) or (Sk,)."""
    scores = np.einsum("qhd,khd->hqk", q, k) / math.sqrt(q.shape[-1])
    if allowed is not None:
        scores = np.where(allowed, scores, -np.inf)
    return np.einsum("hqk,khd->qhd", _softmax(scores), v).reshape(q.shape[0], -1)


def _rope_neox(x, theta):
    """x (S,H,D), half-split rotation at positions 0..S-1."""
    s, _, d = x.shape
    inv = 1.0 / theta ** (np.arange(0, d // 2, dtype=np.float64) / (d // 2))
    ang = np.arange(s, dtype=np.float64)[:, None] * inv[None, :]
    cos, sin = np.cos(ang)[:, None, :], np.sin(ang)[:, None, :]
    x1, x2 = x[..., :d // 2], x[..., d // 2:]
    return np.concatenate([x1 * cos - x2 * sin, x1 * sin + x2 * cos], axis=-1)


@unittest.skipUnless(HAVE_DEPS and WEIGHTS and GGUF_F32 and DUMP,
                     "set MOLMOACT2_WEIGHTS, MOLMOACT2_GGUF_F32 and MOLMOACT2_DUMP")
class DumpParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reader = GGUFReader(GGUF_F32)
        cls.tensors = {t.name: t for t in cls.reader.tensors}
        cls.act = load_file(str(Path(DUMP) / "activations.safetensors"))

    def w(self, name):
        return np.asarray(self.tensors[name].data, np.float64)

    def a(self, key):
        return np.asarray(self.act[key], np.float64)

    def kvv(self, key):
        return kv(self.reader, "molmoact2." + key)

    def linear(self, x, prefix, bias=True):
        y = x @ self.w(f"{prefix}.weight").T
        return y + self.w(f"{prefix}.bias") if bias else y

    def assertClose(self, got, key):
        cos, rel = _cos_rel(got, self.a(key))
        self.assertGreater(cos, MIN_COS, f"{key}: cos {cos}")
        self.assertLess(rel, MAX_REL_L2, f"{key}: rel {rel}")

    # Vision tower + connector -------------------------------------------

    def test_patch_and_position_embedding(self):
        px = self.a("proc.pixel_values")[0]
        # MolmoAct2VisionBackbone re-quantises float pixels to the uint8 grid.
        px = np.clip(np.round((px + 1.0) * 0.5 * 255.0), 0, 255) / 255.0 * 2.0 - 1.0
        x = self.linear(px, "v.patch_embd")
        self.assertClose(x, "vit.patch_embed_out[cam0]")
        self.assertClose(self.a("vit.patch_embed_out[cam0]") + self.w("v.position_embd.weight"),
                         "vit.pos_embed_out[cam0]")

    def test_vit_block0(self):
        eps, heads = self.kvv("vision.layer_norm_eps"), self.kvv("vision.num_heads")
        x = self.a("vit.pos_embed_out[cam1]")
        h = _layer_norm(x, self.w("v.blk.0.ln1.weight"), self.w("v.blk.0.ln1.bias"), eps)
        q, k, v = (self.linear(h, f"v.blk.0.attn_{p}").reshape(len(h), heads, -1) for p in "qkv")
        x = x + self.linear(_attention(q, k, v), "v.blk.0.attn_out")
        h = _layer_norm(x, self.w("v.blk.0.ln2.weight"), self.w("v.blk.0.ln2.bias"), eps)
        x = x + self.linear(_gelu_tanh(self.linear(h, "v.blk.0.ffn_up")), "v.blk.0.ffn_down")
        self.assertClose(x, "vit.blk_0.out[cam1]")

    def test_attention_pooling(self):
        layers = self.kvv("vision.feature_layers")
        feats = np.concatenate([
            np.concatenate([self.a(f"vit.blk_{l}.out[cam{c}]") for l in layers], axis=-1)
            for c in (0, 1)], axis=0)
        # Pooling indices are relative to each image's own patches, so shift
        # camera c's rows by c * num_patches to index the stacked features.
        idx = self.act["proc.image_token_pooling"].copy()
        valid = idx >= 0
        per_cam = self.kvv("connector.tokens_per_image")
        camera = np.arange(len(idx))[:, None] // per_cam
        idx = np.where(valid, idx + camera * self.kvv("vision.num_patches"), idx)
        to_pool = feats[np.clip(idx, 0, None)] * valid[..., None]
        query = to_pool.sum(1, keepdims=True) / np.maximum(valid.sum(1), 1)[:, None, None]
        heads = self.kvv("connector.pool_num_heads")
        out = []
        for i in range(len(idx)):
            q = self.linear(query[i], "mm.pool.attn_q").reshape(1, heads, -1)
            k = self.linear(to_pool[i], "mm.pool.attn_k").reshape(-1, heads, q.shape[-1])
            v = self.linear(to_pool[i], "mm.pool.attn_v").reshape(-1, heads, q.shape[-1])
            out.append(self.linear(_attention(q, k, v, valid[i]), "mm.pool.attn_out"))
        self.assertClose(np.stack(out), "connector.pool_out")

    def test_projector(self):
        x = self.a("connector.pool_out")[:, 0]
        y = _silu(self.linear(x, "mm.proj.ffn_gate", False)) * self.linear(x, "mm.proj.ffn_up", False)
        self.assertClose(self.linear(y, "mm.proj.ffn_down", False)[None], "connector.proj_out")

    # LLM -------------------------------------------------------------------

    def test_token_embedding_lookup_is_exact(self):
        ids = self.act["tokens.input_ids"]
        emb = np.asarray(self.tensors["token_embd.weight"].data)
        np.testing.assert_array_equal(emb[ids], self.act["llm.wte_out"])
        patch = ids == self.kvv("token.image_patch")
        self.assertEqual(int(patch.sum()), 2 * self.kvv("connector.tokens_per_image"))
        x = self.a("llm.wte_out")
        x[patch] += self.a("vision.features")
        self.assertClose(x, "llm.embed_in")

    def test_llm_block0_and_kv(self):
        eps, theta = self.kvv("text.rms_norm_eps"), self.kvv("text.rope_freq_base")
        nh, nkv, hd = (self.kvv(k) for k in ("text.num_heads", "text.num_kv_heads", "text.head_dim"))
        x = self.a("llm.embed_in")
        s = len(x)
        h = _rms(x, eps, self.w("blk.0.attn_norm.weight"))
        q = self.linear(h, "blk.0.attn_q", False).reshape(s, nh, hd)
        k = self.linear(h, "blk.0.attn_k", False).reshape(s, nkv, hd)
        v = self.linear(h, "blk.0.attn_v", False).reshape(s, nkv, hd)
        q = _rope_neox(_rms(q, eps, self.w("blk.0.attn_q_norm.weight")), theta)
        k = _rope_neox(_rms(k, eps, self.w("blk.0.attn_k_norm.weight")), theta)
        self.assertClose(k.reshape(s, -1), "kv.layer_0.K")
        self.assertClose(v.reshape(s, -1), "kv.layer_0.V")
        # Causal, except image-token positions see each other both ways.
        tt = self.act["proc.token_type_ids"][0].astype(bool)
        pos = np.arange(s)
        allowed = (pos[None, :] <= pos[:, None]) | (tt[:, None] & tt[None, :])
        rep = nh // nkv
        o = _attention(q, np.repeat(k, rep, axis=1), np.repeat(v, rep, axis=1), allowed)
        x = x + self.linear(o, "blk.0.attn_output", False)
        h = _rms(x, eps, self.w("blk.0.ffn_norm.weight"))
        y = _silu(self.linear(h, "blk.0.ffn_gate", False)) * self.linear(h, "blk.0.ffn_up", False)
        self.assertClose(x + self.linear(y, "blk.0.ffn_down", False), "llm.blk_0.out")

    # Action expert ----------------------------------------------------------

    def cond(self, t):
        dim = self.kvv("expert.timestep_embed_dim")
        half = dim // 2
        freq = np.exp(np.arange(half) * (-math.log(self.kvv("expert.timestep_max_period")) / (half - 1)))
        emb = np.concatenate([np.sin(t * freq), np.cos(t * freq)])
        return self.linear(_silu(self.linear(emb, "expert.time_mlp_in")), "expert.time_mlp_out")

    def test_time_conditioning(self):
        for step in (0, 3, 9):
            t = float(self.act[f"flow.step_{step}.t"])
            self.assertAlmostEqual(t, step / self.kvv("flow.num_steps"), places=6)
            self.assertClose(self.cond(t), f"expert.step_{step}.cond")

    def test_cross_mask_from_token_ids(self):
        ids = self.act["tokens.input_ids"]
        masked = np.isin(ids, self.kvv("expert.cross_mask_token_ids"))
        start, end = self.kvv("expert.cross_mask_span")
        self.assertFalse(np.isin(ids, [start, end]).any())  # continuous prompt has no span
        np.testing.assert_array_equal(~masked, self.act["expert.cross_mask_valid"])

    def ctx(self, layer):
        eps, nh = self.kvv("expert.rms_norm_eps"), self.kvv("expert.num_heads")
        k = _rms(self.linear(self.a(f"kv.layer_{layer}.K"), "expert.ctx_k_proj", False), eps)
        v = _rms(self.linear(self.a(f"kv.layer_{layer}.V"), "expert.ctx_v_proj", False), eps)
        k = _rms(k.reshape(len(k), nh, -1), self.kvv("expert.qk_norm_eps"))
        return k, v.reshape(len(v), nh, -1)

    def test_context_kv_projection(self):
        for layer in (0, 35):
            k, v = self.ctx(layer)
            self.assertClose(k, f"expert.ctx_{layer}.K")
            self.assertClose(v, f"expert.ctx_{layer}.V")

    def test_action_in(self):
        self.assertClose(self.linear(self.a("flow.step_0.x_in"), "expert.action_in"),
                         "expert.step_0.action_embed_out")

    def test_expert_block0_step0(self):
        eps, qk_eps = self.kvv("expert.rms_norm_eps"), self.kvv("expert.qk_norm_eps")
        nh, theta = self.kvv("expert.num_heads"), self.kvv("expert.rope_freq_base")
        layout = self.kvv("expert.modulation_layout")
        cond = self.a("expert.step_0.cond")
        m = dict(zip(layout, np.split(self.linear(_silu(cond), "expert.blk.0.modulation"), len(layout))))
        x = self.a("expert.step_0.action_embed_out")
        s = len(x)

        def mod(v, kind):
            return _rms(v, eps) * (1 + m[f"scale_{kind}"]) + m[f"shift_{kind}"]

        h = mod(x, "msa")
        q, k, v = (self.linear(h, f"expert.blk.0.attn_{p}").reshape(s, nh, -1) for p in "qkv")
        q, k = _rope_neox(_rms(q, qk_eps), theta), _rope_neox(_rms(k, qk_eps), theta)
        x = x + m["gate_msa"] * self.linear(_attention(q, k, v), "expert.blk.0.attn_out")
        h = mod(x, "mca")
        q = _rms(self.linear(h, "expert.blk.0.cross_q").reshape(s, nh, -1), qk_eps)
        ck, cv = self.ctx(0)
        o = _attention(q, ck, cv, self.act["expert.cross_mask_valid"])
        x = x + m["gate_mca"] * self.linear(o, "expert.blk.0.cross_out")
        h = mod(x, "mlp")
        y = _silu(self.linear(h, "expert.blk.0.ffn_gate")) * self.linear(h, "expert.blk.0.ffn_up")
        x = x + m["gate_mlp"] * self.linear(y, "expert.blk.0.ffn_down")
        self.assertClose(x, "expert.step_0.blk_0.out")

    def test_final_layer(self):
        layout = self.kvv("expert.final_modulation_layout")
        cond = self.a("expert.step_0.cond")
        m = dict(zip(layout, np.split(self.linear(_silu(cond), "expert.final.modulation"), len(layout))))
        x = _rms(self.a("expert.step_0.blk_35.out"), self.kvv("expert.rms_norm_eps"))
        out = self.linear(x * (1 + m["scale"]) + m["shift"], "expert.action_out")
        self.assertClose(out, "expert.step_0.final_out")


if __name__ == "__main__":
    unittest.main()
