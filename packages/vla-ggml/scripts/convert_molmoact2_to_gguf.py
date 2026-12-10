#!/usr/bin/env python3
"""Ai2 MolmoAct2 (allenai/MolmoAct2, MolmoAct2-Think-LIBERO) HF checkpoint -> one unified GGUF.

Reads the transformers ``trust_remote_code`` checkpoint directory (sharded
F32 safetensors + ``config.json`` + ``processor_config.json`` +
``norm_stats.json``) and writes a single GGUF with
``general.architecture = "molmoact2"`` holding the vision tower, the
connector (2x2 attention pooling + SwiGLU projector), the Qwen3-shaped LLM,
the action expert and every hparam the graph needs as ``molmoact2.*`` KV.

The full KV list, tensor naming, layout changes and dtype policy live in
``README-molmoact2-converter.md`` next to this script.

Tensors are streamed: each one is mmapped straight out of its safetensors
shard, converted and written before the next is touched, so peak RSS stays
around the largest single tensor (the 1.6 GB token embedding) instead of the
21.8 GB checkpoint.

Usage:

    # Default f16 (matmul weights F16, norms / biases / pos-emb / adaLN F32).
    python3 convert_molmoact2_to_gguf.py \\
      --checkpoint ~/models/molmoact2/weights \\
      --out        ~/models/molmoact2/gguf/molmoact2-f16.gguf

    # Bit-exact F32 for parity work, then re-read and compare every tensor
    # against the safetensors bytes.
    python3 convert_molmoact2_to_gguf.py \\
      --checkpoint ~/models/molmoact2/weights \\
      --out        ~/models/molmoact2/gguf/molmoact2-f32.gguf \\
      --outtype f32 --verify

The conversion is deterministic for a fixed checkpoint and output type.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import struct
import sys
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from gguf import GGMLQuantizationType, GGUFWriter

log = logging.getLogger("molmoact2-converter")

ARCH = "molmoact2"
SOURCE_REPO = "allenai/MolmoAct2"

# Bytes in the safetensors header-length prefix (little-endian u64).
SAFETENSORS_HEADER_LEN_BYTES = 8
SAFETENSORS_NUMPY_DTYPES = {"F32": np.float32, "F16": np.float16}

# Rows compared per chunk in --verify; bounds the temporary arrays to a few
# hundred MB even for the 154752-row token embedding.
VERIFY_CHUNK_ROWS = 8192

# Upstream prefixes (MolmoAct2ForConditionalGeneration state dict).
PT_VIT = "model.vision_backbone.image_vit"
PT_POOL = "model.vision_backbone.image_pooling_2d"
PT_PROJ = "model.vision_backbone.image_projector"
PT_LLM = "model.transformer"
PT_EXPERT = "model.action_expert"
PT_LM_HEAD = "lm_head.weight"
PT_DEPTH_GATE = "model.action_expert_depth_gate"
PT_ROPE_INV_FREQ = f"{PT_LLM}.rotary_emb.inv_freq"

# The 9 adaLN chunks of ActionExpertBlock.modulation, in the order
# ``modulation(cond).chunk(9, dim=1)`` unpacks them (modeling_molmoact2.py,
# ActionExpertBlock.forward). msa = self-attn, mca = cross-attn.
BLOCK_MODULATION_LAYOUT = (
    "shift_msa", "scale_msa", "gate_msa",
    "shift_mca", "scale_mca", "gate_mca",
    "shift_mlp", "scale_mlp", "gate_mlp",
)
# ActionExpertFinalLayer.modulation(cond).chunk(2, dim=1).
FINAL_MODULATION_LAYOUT = ("shift", "scale")

# The image preprocessing preprocessMolmoAct2Image (src/addon.ts) hard-codes:
# stretch to the ViT size with bilinear sampling, then (x - 0.5) / 0.5. A
# checkpoint whose processor differs would get silently wrong pixels.
SUPPORTED_IMAGE_MEAN = (0.5, 0.5, 0.5)
SUPPORTED_IMAGE_STD = (0.5, 0.5, 0.5)
SUPPORTED_IMAGE_RESAMPLE = "bilinear"
SUPPORTED_CROP_MODE = "resize"

# Fields copied from norm_stats.json per tag and per feature (state/action).
NORM_STAT_FLOAT_FIELDS = ("min", "max", "mean", "std", "q01", "q10", "q50", "q90", "q99")


# ---------------------------------------------------------------------------
# Safetensors access: header parsing + per-tensor read-only memmap.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SourceTensor:
    path: Path
    dtype: np.dtype
    shape: tuple[int, ...]
    offset: int  # absolute byte offset of the tensor data in `path`


def checkpoint_file(checkpoint_dir: Path, name: str) -> Path:
    """``checkpoint_dir / name``, refusing a name that resolves outside it.

    Shard names and ``norm_stats_filename`` come from the checkpoint's own
    JSON, so a crafted one could point at any file (``../``, an absolute
    path or a symlink).
    """
    root = checkpoint_dir.resolve()
    path = (checkpoint_dir / name).resolve()
    if not path.is_relative_to(root):
        raise ValueError(f"checkpoint file {name!r} resolves outside {checkpoint_dir}")
    return path


class SafetensorsCheckpoint:
    """Index of every tensor in a (possibly sharded) safetensors checkpoint.

    ``array(key)`` returns a read-only ``np.memmap`` over exactly that
    tensor's bytes, so nothing is read until it is touched and the pages
    stay file-backed (reclaimable) rather than anonymous memory.
    """

    def __init__(self, checkpoint_dir: Path):
        self.dir = checkpoint_dir
        index_path = checkpoint_dir / "model.safetensors.index.json"
        if index_path.exists():
            weight_map = json.loads(index_path.read_text())["weight_map"]
            shards = sorted(set(weight_map.values()))
        else:
            shards = ["model.safetensors"]
        self.tensors: dict[str, SourceTensor] = {}
        for shard in shards:
            self._read_header(checkpoint_file(checkpoint_dir, shard))

    def _read_header(self, path: Path) -> None:
        with open(path, "rb") as fh:
            (header_len,) = struct.unpack("<Q", fh.read(SAFETENSORS_HEADER_LEN_BYTES))
            header = json.loads(fh.read(header_len))
        data_start = SAFETENSORS_HEADER_LEN_BYTES + header_len
        for key, info in header.items():
            if key == "__metadata__":
                continue
            dtype = SAFETENSORS_NUMPY_DTYPES.get(info["dtype"])
            if dtype is None:
                raise ValueError(
                    f"{path.name}:{key} has dtype {info['dtype']}; this converter reads "
                    f"only {sorted(SAFETENSORS_NUMPY_DTYPES)} (the released checkpoint is F32)"
                )
            begin, end = info["data_offsets"]
            shape = tuple(int(d) for d in info["shape"])
            expected = int(np.prod(shape, dtype=np.int64)) * np.dtype(dtype).itemsize
            if end - begin != expected:
                raise ValueError(f"{path.name}:{key} byte size {end - begin} != shape {shape}")
            if key in self.tensors:
                raise ValueError(f"tensor {key} appears in more than one shard")
            self.tensors[key] = SourceTensor(path, np.dtype(dtype), shape, data_start + begin)

    def names(self) -> Iterable[str]:
        return self.tensors.keys()

    def shape(self, key: str) -> tuple[int, ...]:
        return self.tensors[key].shape

    def array(self, key: str) -> np.ndarray:
        t = self.tensors[key]
        if not t.shape or int(np.prod(t.shape)) == 0:
            raise ValueError(f"{key}: scalar or empty tensors are not expected here")
        return np.memmap(t.path, dtype=t.dtype, mode="r", offset=t.offset, shape=t.shape)


# ---------------------------------------------------------------------------
# Hparams: read from config.json / processor_config.json, cross-checked
# against tensor shapes so a different checkpoint fails loudly here instead
# of loading clean and mis-shaping the graph at runtime.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Hparams:
    # Vision tower
    vit_image_size: int
    vit_patch_size: int
    vit_num_patches: int
    vit_hidden: int
    vit_heads: int
    vit_head_dim: int
    vit_ffn: int
    vit_layers_config: int
    vit_layers_stored: int
    vit_feature_layers: tuple[int, ...]  # absolute indices, concat order
    vit_eps: float
    vit_act: str
    image_mean: tuple[float, ...]
    image_std: tuple[float, ...]
    image_resample: str
    crop_mode: str
    use_single_crop_col_tokens: bool
    use_single_crop_start_token: bool
    # Connector
    pool_size: tuple[int, int]
    pool_input_dim: int
    pool_hidden: int
    pool_heads: int
    pool_kv_heads: int
    pool_head_dim: int
    pool_attention_mask: bool
    proj_ffn: int
    proj_act: str
    tokens_per_image: int
    # LLM
    llm_layers: int
    llm_hidden: int
    llm_heads: int
    llm_kv_heads: int
    llm_head_dim: int
    llm_ffn: int
    llm_vocab: int
    llm_additional_vocab: int
    llm_rope_theta: float
    llm_eps: float
    llm_qk_norm_type: str
    llm_act: str
    llm_max_pos: int
    # Action expert
    ae_layers: int
    ae_hidden: int
    ae_heads: int
    ae_head_dim: int
    ae_ffn: int
    ae_kv_input_dim: int
    ae_qk_norm_eps: float
    ae_norm_eps: float
    ae_rope_theta: float
    ae_causal: bool
    ae_context_layer_norm: bool
    ae_timestep_dim: int
    max_action_dim: int
    max_action_horizon: int
    # Flow / state
    flow_steps: int
    num_state_tokens: int
    raw: dict  # parsed config.json, for token ids and flags


# ActionExpertRMSNorm(hidden, eps=1e-6) and the expert's RoPE base are
# hard-coded in modeling_molmoact2.py (ActionExpertBlock / ActionExpertRotaryEmbedding),
# not in config.json.
AE_NORM_EPS = 1e-6
AE_ROPE_THETA = 10000.0
# SinusoidalTimeEmbedding uses exp(-log(10000) * i / (half_dim - 1)).
AE_TIME_MAX_PERIOD = 10000.0
# Depth decode budget from _max_depth_decode_steps in modeling_molmoact2.py:
# max(num_depth_codes + 8, action_horizon * 16, 1).
DEPTH_DECODE_EXTRA_STEPS = 8
DEPTH_DECODE_STEPS_PER_ACTION = 16


def _round_up_multiple(value: int, multiple_of: int) -> int:
    # Same as modeling_molmoact2._round_up_multiple (ActionExpertMLP width).
    if multiple_of <= 0:
        return value
    return int(math.ceil(value / multiple_of) * multiple_of)


def _resample_name(resample: int) -> str:
    # processor passes PILImageResampling(resample) to torchvision Resize,
    # which maps the PIL int codes 0/2/3 to nearest/bilinear/bicubic.
    names = {0: "nearest", 2: "bilinear", 3: "bicubic"}
    if resample not in names:
        raise ValueError(f"unsupported image resample code {resample}")
    return names[resample]


def read_hparams(ckpt_dir: Path, ckpt: SafetensorsCheckpoint) -> Hparams:
    cfg = json.loads((ckpt_dir / "config.json").read_text())
    proc = json.loads((ckpt_dir / "processor_config.json").read_text())
    vit, ada, txt, ae = (cfg["vit_config"], cfg["adapter_config"],
                         cfg["text_config"], cfg["action_expert_config"])
    img = proc["image_processor"]

    vit_layers_config = int(vit["num_hidden_layers"])
    feature_layers = tuple(
        int(l) if l >= 0 else int(l) + vit_layers_config for l in ada["vit_layers"]
    )
    # MolmoAct2VisionBackbone instantiates only up to the deepest tapped layer.
    vit_layers_stored = max(feature_layers) + 1
    block_prefix = f"{PT_VIT}.transformer.resblocks."
    stored_blocks = {
        int(k[len(block_prefix):].split(".")[0]) for k in ckpt.names()
        if k.startswith(block_prefix)
    }
    if stored_blocks != set(range(vit_layers_stored)):
        raise ValueError(
            f"checkpoint stores ViT blocks {sorted(stored_blocks)}, expected 0..{vit_layers_stored - 1}"
        )

    patch = int(vit["image_patch_size"])
    image_h, image_w = (int(x) for x in vit["image_default_input_size"])
    if image_h != image_w or (img["size"]["height"], img["size"]["width"]) != (image_h, image_w):
        raise ValueError("expected a square ViT input matching the processor size")
    if image_h % patch:
        raise ValueError("image size must be a multiple of the patch size")
    patches_per_side = image_h // patch
    if patches_per_side * patches_per_side != int(vit["image_num_pos"]):
        raise ValueError("image_num_pos does not match image_size / patch_size")
    pool_h, pool_w = (int(x) for x in img["pooling_size"])
    # The processor pools odd edges with a padded (-1) window, hence ceil.
    tokens_per_image = math.ceil(patches_per_side / pool_h) * math.ceil(patches_per_side / pool_w)

    ae_hidden = int(ae["hidden_size"])
    ae_heads = int(ae["num_heads"])
    hp = Hparams(
        vit_image_size=image_h,
        vit_patch_size=patch,
        vit_num_patches=int(vit["image_num_pos"]),
        vit_hidden=int(vit["hidden_size"]),
        vit_heads=int(vit["num_attention_heads"]),
        vit_head_dim=int(vit["head_dim"]),
        vit_ffn=int(vit["intermediate_size"]),
        vit_layers_config=vit_layers_config,
        vit_layers_stored=vit_layers_stored,
        vit_feature_layers=feature_layers,
        vit_eps=float(vit["layer_norm_eps"]),
        vit_act=str(vit["hidden_act"]),
        image_mean=tuple(float(x) for x in img["image_mean"]),
        image_std=tuple(float(x) for x in img["image_std"]),
        image_resample=_resample_name(int(img["resample"])),
        crop_mode=str(img["crop_mode"]),
        use_single_crop_col_tokens=bool(proc.get("use_single_crop_col_tokens", False)),
        use_single_crop_start_token=bool(proc.get("use_single_crop_start_token", False)),
        pool_size=(pool_h, pool_w),
        pool_input_dim=int(vit["hidden_size"]) * len(feature_layers),
        pool_hidden=int(ada["hidden_size"]),
        pool_heads=int(ada["num_attention_heads"]),
        pool_kv_heads=int(ada["num_key_value_heads"]),
        pool_head_dim=int(ada["head_dim"]),
        pool_attention_mask=bool(ada["pooling_attention_mask"]),
        proj_ffn=int(ada["intermediate_size"]),
        proj_act=str(ada["hidden_act"]),
        tokens_per_image=tokens_per_image,
        llm_layers=int(txt["num_hidden_layers"]),
        llm_hidden=int(txt["hidden_size"]),
        llm_heads=int(txt["num_attention_heads"]),
        llm_kv_heads=int(txt["num_key_value_heads"]),
        llm_head_dim=int(txt["head_dim"]),
        llm_ffn=int(txt["intermediate_size"]),
        llm_vocab=int(txt["vocab_size"]),
        llm_additional_vocab=int(txt.get("additional_vocab_size") or 0),
        llm_rope_theta=float(txt["rope_theta"]),
        llm_eps=float(txt["layer_norm_eps"]),
        llm_qk_norm_type=str(txt["qk_norm_type"]),
        llm_act=str(txt["hidden_act"]),
        llm_max_pos=int(txt["max_position_embeddings"]),
        ae_layers=int(ae["num_layers"]),
        ae_hidden=ae_hidden,
        ae_heads=ae_heads,
        ae_head_dim=ae_hidden // ae_heads,
        ae_ffn=_round_up_multiple(int(ae_hidden * float(ae["mlp_ratio"])), int(ae["ffn_multiple_of"])),
        ae_kv_input_dim=int(txt["num_key_value_heads"]) * int(txt["head_dim"]),
        ae_qk_norm_eps=float(ae["qk_norm_eps"]),
        ae_norm_eps=AE_NORM_EPS,
        ae_rope_theta=AE_ROPE_THETA,
        ae_causal=bool(ae["causal_attn"]),
        ae_context_layer_norm=bool(ae["context_layer_norm"]),
        ae_timestep_dim=int(ae["timestep_embed_dim"]),
        max_action_dim=int(cfg["max_action_dim"]),
        max_action_horizon=int(cfg["max_action_horizon"]),
        flow_steps=int(cfg["flow_matching_num_steps"]),
        num_state_tokens=int(cfg["num_state_tokens"]),
        raw=cfg,
    )
    _check_supported(hp, ckpt)
    return hp


def _check_supported(hp: Hparams, ckpt: SafetensorsCheckpoint | None = None) -> None:
    """Reject config variants the KV schema below does not describe."""
    cfg, txt, ae = hp.raw, hp.raw["text_config"], hp.raw["action_expert_config"]
    unsupported = []
    if hp.ae_hidden % hp.ae_heads:
        unsupported.append("action expert hidden not divisible by heads")
    if hp.ae_layers != hp.llm_layers:
        unsupported.append("action expert needs one block per LLM layer")
    if hp.image_mean != SUPPORTED_IMAGE_MEAN or hp.image_std != SUPPORTED_IMAGE_STD:
        unsupported.append(f"image_mean={list(hp.image_mean)} image_std={list(hp.image_std)} "
                           f"(preprocessMolmoAct2Image uses {list(SUPPORTED_IMAGE_MEAN)} and "
                           f"{list(SUPPORTED_IMAGE_STD)})")
    if hp.image_resample != SUPPORTED_IMAGE_RESAMPLE:
        unsupported.append(f"image resample={hp.image_resample} "
                           f"(preprocessMolmoAct2Image uses {SUPPORTED_IMAGE_RESAMPLE})")
    if hp.crop_mode != SUPPORTED_CROP_MODE:
        unsupported.append(f"crop_mode={hp.crop_mode} "
                           f"(preprocessMolmoAct2Image uses {SUPPORTED_CROP_MODE})")
    if cfg.get("action_expert_depth_gate"):
        if not cfg.get("action_expert_depth_gate_per_layer"):
            unsupported.append("action_expert_depth_gate=true with "
                               "action_expert_depth_gate_per_layer=false (single shared gate; "
                               "only the per-layer gate is mapped)")
        elif ckpt is not None:
            gate_layers = {
                int(k[len(PT_DEPTH_GATE) + 1:].split(".")[0]) for k in ckpt.names()
                if k.startswith(PT_DEPTH_GATE + ".")
            }
            if gate_layers != set(range(hp.llm_layers)):
                unsupported.append(f"depth gate stores layers {sorted(gate_layers)}, "
                                   f"expected one per LLM layer (0..{hp.llm_layers - 1})")
    if cfg.get("enable_depth_reasoning") and not cfg.get("action_expert_depth_gate"):
        # The runtime gates the decoded depth K/V per layer and needs the gate
        # tensors and expert.depth_gate_token_ids whenever depth is enabled.
        unsupported.append("enable_depth_reasoning=true without action_expert_depth_gate")
    if txt.get("norm_after"):
        unsupported.append("text_config.norm_after=true (post-norm decoder)")
    if txt.get("rope_scaling_layers") is not None:
        unsupported.append("text_config.rope_scaling_layers")
    if txt.get("qkv_bias"):
        unsupported.append("text_config.qkv_bias=true")
    if not txt.get("use_qk_norm") or hp.llm_qk_norm_type != "qwen3":
        unsupported.append("LLM qk-norm other than qwen3 per-head")
    if not ae.get("qk_norm") or not ae.get("rope"):
        unsupported.append("action expert without qk_norm or rope")
    if cfg.get("state_format") != "discrete":
        unsupported.append(f"state_format={cfg.get('state_format')!r}")
    if cfg.get("tie_word_embeddings"):
        unsupported.append("tied word embeddings")
    if hp.vit_heads * hp.vit_head_dim != hp.vit_hidden:
        unsupported.append("ViT heads * head_dim != hidden")
    if hp.pool_heads * hp.pool_head_dim != hp.pool_hidden:
        unsupported.append("pooling heads * head_dim != hidden")
    if unsupported:
        raise ValueError("unsupported MolmoAct2 config: " + "; ".join(unsupported))


# ---------------------------------------------------------------------------
# Tensor plan. Each GGUF tensor is built from one or more row ranges of
# source tensors, concatenated along axis 0. A plain copy is one full piece,
# a fused-projection split is one row range, the token embedding is two full
# pieces. The same plan drives writing and --verify, and build_plan checks
# that every source row is used exactly once.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Piece:
    key: str
    rows: tuple[int, int] | None = None  # [begin, end) along axis 0; None = all


@dataclass(frozen=True)
class TensorPlan:
    name: str
    pieces: tuple[Piece, ...]
    shape: tuple[int, ...]


def _piece_rows(ckpt: SafetensorsCheckpoint, p: Piece) -> int:
    return (p.rows[1] - p.rows[0]) if p.rows else ckpt.shape(p.key)[0]


class _PlanBuilder:
    def __init__(self, ckpt: SafetensorsCheckpoint):
        self.ckpt = ckpt
        self.plans: list[TensorPlan] = []

    def add(self, name: str, *pieces: Piece, expect: Sequence[int] | None = None) -> None:
        for p in pieces:
            if p.key not in self.ckpt.tensors:
                raise KeyError(f"checkpoint is missing {p.key} (needed for {name})")
        first = self.ckpt.shape(pieces[0].key)
        for p in pieces[1:]:
            if self.ckpt.shape(p.key)[1:] != first[1:]:
                raise ValueError(f"{name}: pieces have mismatched trailing dims")
        shape = (sum(_piece_rows(self.ckpt, p) for p in pieces),) + tuple(first[1:])
        if expect is not None and tuple(expect) != shape:
            raise ValueError(f"{name}: shape {shape} != expected {tuple(expect)}; "
                             "checkpoint differs from config.json")
        self.plans.append(TensorPlan(name, tuple(pieces), shape))

    def copy(self, name: str, key: str, expect: Sequence[int] | None = None) -> None:
        self.add(name, Piece(key), expect=expect)

    def linear(self, prefix: str, src: str, out_dim: int, in_dim: int, bias: bool = True) -> None:
        self.copy(f"{prefix}.weight", f"{src}.weight", (out_dim, in_dim))
        if bias:
            self.copy(f"{prefix}.bias", f"{src}.bias", (out_dim,))

    def split_rows(self, names_and_sizes: Sequence[tuple[str, int]], key: str,
                   in_dim: int | None = None) -> None:
        total = sum(n for _, n in names_and_sizes)
        src_shape = self.ckpt.shape(key)
        if src_shape[0] != total:
            raise ValueError(f"{key}: {src_shape[0]} rows, split expects {total}")
        begin = 0
        for name, n in names_and_sizes:
            expect = (n, in_dim) if in_dim is not None else (n,)
            self.add(name, Piece(key, (begin, begin + n)), expect=expect)
            begin += n


def depth_reasoning_enabled(hp: Hparams) -> bool:
    return bool(hp.raw.get("enable_depth_reasoning"))


def resolve_include_lm_head(hp: Hparams, requested: bool | None) -> bool:
    """None means auto: on for depth-reasoning checkpoints, off otherwise."""
    if requested is None:
        return depth_reasoning_enabled(hp)
    if not requested and depth_reasoning_enabled(hp):
        raise ValueError("enable_depth_reasoning=true needs lm_head (depth tokens are decoded "
                         "greedily); drop --no-include-lm-head")
    return requested


def build_plan(hp: Hparams, ckpt: SafetensorsCheckpoint,
               include_lm_head: bool) -> tuple[list[TensorPlan], dict[str, str]]:
    """Return (plans in write order, {skipped source key: reason})."""
    resolve_include_lm_head(hp, include_lm_head)
    b = _PlanBuilder(ckpt)

    # Vision tower (fabric-style v.* names). patch_embedding is a Linear over
    # pre-patchified 14*14*3 pixels in (py, px, c) order, kept 2-D.
    vh = hp.vit_hidden
    b.linear("v.patch_embd", f"{PT_VIT}.patch_embedding", vh, hp.vit_patch_size ** 2 * 3)
    b.copy("v.position_embd.weight", f"{PT_VIT}.positional_embedding", (hp.vit_num_patches, vh))
    for i in range(hp.vit_layers_stored):
        src, dst = f"{PT_VIT}.transformer.resblocks.{i}", f"v.blk.{i}"
        b.copy(f"{dst}.ln1.weight", f"{src}.attention_norm.weight", (vh,))
        b.copy(f"{dst}.ln1.bias", f"{src}.attention_norm.bias", (vh,))
        for gg, pt in (("attn_q", "wq"), ("attn_k", "wk"), ("attn_v", "wv"), ("attn_out", "wo")):
            b.linear(f"{dst}.{gg}", f"{src}.attention.{pt}", vh, vh)
        b.copy(f"{dst}.ln2.weight", f"{src}.ffn_norm.weight", (vh,))
        b.copy(f"{dst}.ln2.bias", f"{src}.ffn_norm.bias", (vh,))
        b.linear(f"{dst}.ffn_up", f"{src}.feed_forward.w1", hp.vit_ffn, vh)
        b.linear(f"{dst}.ffn_down", f"{src}.feed_forward.w2", vh, hp.vit_ffn)

    # Connector: attention pooling over the concatenated tapped layers, then
    # ImageProjectorMLP w2(silu(w1 x) * w3 x) -> gate = w1, up = w3, down = w2.
    pool_q = hp.pool_heads * hp.pool_head_dim
    pool_kv = hp.pool_kv_heads * hp.pool_head_dim
    b.linear("mm.pool.attn_q", f"{PT_POOL}.wq", pool_q, hp.pool_input_dim)
    b.linear("mm.pool.attn_k", f"{PT_POOL}.wk", pool_kv, hp.pool_input_dim)
    b.linear("mm.pool.attn_v", f"{PT_POOL}.wv", pool_kv, hp.pool_input_dim)
    b.linear("mm.pool.attn_out", f"{PT_POOL}.wo", hp.pool_hidden, pool_q)
    b.linear("mm.proj.ffn_gate", f"{PT_PROJ}.w1", hp.proj_ffn, hp.pool_hidden, bias=False)
    b.linear("mm.proj.ffn_up", f"{PT_PROJ}.w3", hp.proj_ffn, hp.pool_hidden, bias=False)
    b.linear("mm.proj.ffn_down", f"{PT_PROJ}.w2", hp.llm_hidden, hp.proj_ffn, bias=False)

    # LLM (fabric qwen3 names). wte = cat([embedding, new_embedding]) exactly
    # as MolmoAct2Embedding.forward does; image tokens live in the new rows.
    lh = hp.llm_hidden
    b.add("token_embd.weight", Piece(f"{PT_LLM}.wte.embedding"),
          Piece(f"{PT_LLM}.wte.new_embedding"),
          expect=(hp.llm_vocab + hp.llm_additional_vocab, lh))
    q_dim, kv_dim = hp.llm_heads * hp.llm_head_dim, hp.llm_kv_heads * hp.llm_head_dim
    for i in range(hp.llm_layers):
        src, dst = f"{PT_LLM}.blocks.{i}", f"blk.{i}"
        b.copy(f"{dst}.attn_norm.weight", f"{src}.attn_norm.weight", (lh,))
        # att_proj rows = [q | k | v] (MolmoAct2Attention.fused_dims).
        b.split_rows([(f"{dst}.attn_q.weight", q_dim), (f"{dst}.attn_k.weight", kv_dim),
                      (f"{dst}.attn_v.weight", kv_dim)], f"{src}.self_attn.att_proj.weight", lh)
        b.copy(f"{dst}.attn_q_norm.weight", f"{src}.self_attn.q_norm.weight", (hp.llm_head_dim,))
        b.copy(f"{dst}.attn_k_norm.weight", f"{src}.self_attn.k_norm.weight", (hp.llm_head_dim,))
        b.copy(f"{dst}.attn_output.weight", f"{src}.self_attn.attn_out.weight", (lh, q_dim))
        b.copy(f"{dst}.ffn_norm.weight", f"{src}.ff_norm.weight", (lh,))
        # LanguageModelMLP: `x, gate = ff_proj(x).chunk(2)`; act(gate) * x.
        # First half is up, second half is gate.
        b.split_rows([(f"{dst}.ffn_up.weight", hp.llm_ffn), (f"{dst}.ffn_gate.weight", hp.llm_ffn)],
                     f"{src}.mlp.ff_proj.weight", lh)
        b.copy(f"{dst}.ffn_down.weight", f"{src}.mlp.ff_out.weight", (lh, hp.llm_ffn))
    b.copy("output_norm.weight", f"{PT_LLM}.ln_f.weight", (lh,))
    if include_lm_head:
        b.copy("output.weight", PT_LM_HEAD, (hp.llm_vocab, lh))

    # Action expert.
    ah = hp.ae_hidden
    b.linear("expert.time_mlp_in", f"{PT_EXPERT}.time_embed.1", ah, hp.ae_timestep_dim)
    b.linear("expert.time_mlp_out", f"{PT_EXPERT}.time_embed.3", ah, ah)
    b.linear("expert.action_in", f"{PT_EXPERT}.action_embed", ah, hp.max_action_dim)
    b.linear("expert.ctx_k_proj", f"{PT_EXPERT}.context_k_proj", ah, hp.ae_kv_input_dim, bias=False)
    b.linear("expert.ctx_v_proj", f"{PT_EXPERT}.context_v_proj", ah, hp.ae_kv_input_dim, bias=False)
    n_mod = len(BLOCK_MODULATION_LAYOUT)
    for i in range(hp.ae_layers):
        src, dst = f"{PT_EXPERT}.blocks.{i}", f"expert.blk.{i}"
        # Kept fused: one matmul per flow step, rows chunked in BLOCK_MODULATION_LAYOUT order.
        b.linear(f"{dst}.modulation", f"{src}.modulation.linear", n_mod * ah, ah)
        # qkv(x).view(..., 3, heads, head_dim) -> rows = [q | k | v].
        qkv = [(f"{dst}.attn_{p}", ah) for p in "qkv"]
        b.split_rows([(f"{n}.weight", s) for n, s in qkv], f"{src}.self_attn.qkv.weight", ah)
        b.split_rows([(f"{n}.bias", s) for n, s in qkv], f"{src}.self_attn.qkv.bias")
        b.linear(f"{dst}.attn_out", f"{src}.self_attn.out_proj", ah, ah)
        b.linear(f"{dst}.cross_q", f"{src}.cross_attn.q_proj", ah, ah)
        b.linear(f"{dst}.cross_out", f"{src}.cross_attn.out_proj", ah, ah)
        b.linear(f"{dst}.ffn_gate", f"{src}.mlp.gate_proj", hp.ae_ffn, ah)
        b.linear(f"{dst}.ffn_up", f"{src}.mlp.up_proj", hp.ae_ffn, ah)
        b.linear(f"{dst}.ffn_down", f"{src}.mlp.down_proj", ah, hp.ae_ffn)
        if hp.raw.get("action_expert_depth_gate"):
            # nn.Linear(llm_kv_dim, 1) per layer, gating that layer's context KV.
            b.linear(f"{dst}.depth_gate", f"{PT_DEPTH_GATE}.{i}", 1, hp.ae_kv_input_dim)
    b.linear("expert.final.modulation", f"{PT_EXPERT}.final_layer.modulation.linear",
             len(FINAL_MODULATION_LAYOUT) * ah, ah)
    b.linear("expert.action_out", f"{PT_EXPERT}.final_layer.linear", hp.max_action_dim, ah)

    skipped = {
        PT_ROPE_INV_FREQ: "RoPE buffer, recomputed from molmoact2.text.rope_freq_base",
    }
    if not include_lm_head:
        skipped[PT_LM_HEAD] = ("text logits; the continuous action path "
                               "(generate_actions_from_inputs) never calls lm_head")
    _check_coverage(ckpt, b.plans, skipped)
    return b.plans, skipped


def _check_coverage(ckpt: SafetensorsCheckpoint, plans: list[TensorPlan],
                    skipped: dict[str, str]) -> None:
    """Every source tensor is skipped on purpose or fully used exactly once."""
    used: dict[str, list[tuple[int, int]]] = {}
    for plan in plans:
        for p in plan.pieces:
            n = ckpt.shape(p.key)[0]
            used.setdefault(p.key, []).append(p.rows or (0, n))
    problems = []
    for key in ckpt.names():
        if key in skipped:
            if key in used:
                problems.append(f"{key} is both skipped and mapped")
            continue
        ranges = sorted(used.get(key, []))
        if not ranges:
            problems.append(f"{key} is not mapped")
            continue
        cursor = 0
        for begin, end in ranges:
            if begin != cursor:
                problems.append(f"{key} rows {cursor}..{begin} gap or overlap")
            cursor = end
        if cursor != ckpt.shape(key)[0]:
            problems.append(f"{key} rows {cursor}..{ckpt.shape(key)[0]} unused")
    if problems:
        raise ValueError("tensor plan does not cover the checkpoint:\n  " + "\n  ".join(problems))


# ---------------------------------------------------------------------------
# Output dtype policy.
# ---------------------------------------------------------------------------

OUTTYPES = ("f32", "f16")

# 2-D weights that stay F32 even in f16 output:
#   v.position_embd.weight  added to activations, not a matmul; small.
#   *.modulation.weight     adaLN shift/scale/gate on the residual path; same
#                           F32 guardrail pi05 keeps for its `.ada.` weights.
#   *.depth_gate.weight     (1, kv_dim) logit row of a sigmoid gate on the cross-attention
#                           context; tiny, and an F16 rounding shifts the gate on every step.
F32_KEEP_SUFFIXES = ("v.position_embd.weight", ".modulation.weight", ".depth_gate.weight")


def target_dtype(name: str, shape: Sequence[int], outtype: str) -> GGMLQuantizationType:
    if outtype == "f32":
        return GGMLQuantizationType.F32
    if outtype != "f16":
        raise ValueError(f"unknown outtype {outtype!r}")
    if len(shape) == 2 and name.endswith(".weight") and not name.endswith(F32_KEEP_SUFFIXES):
        return GGMLQuantizationType.F16
    return GGMLQuantizationType.F32


_NP_FOR_GGML = {GGMLQuantizationType.F32: np.float32, GGMLQuantizationType.F16: np.float16}


def materialise(ckpt: SafetensorsCheckpoint, plan: TensorPlan) -> np.ndarray:
    """Source data for one GGUF tensor, in source dtype (zero-copy when possible)."""
    parts = []
    for p in plan.pieces:
        arr = ckpt.array(p.key)
        parts.append(arr[p.rows[0]:p.rows[1]] if p.rows else arr)
    if len(parts) == 1:
        return parts[0]
    return np.concatenate(parts, axis=0)


# ---------------------------------------------------------------------------
# KV metadata.
# ---------------------------------------------------------------------------


def _add_f32_array(writer: GGUFWriter, key: str, values: Sequence[float]) -> None:
    writer.add_array(key, [float(v) for v in values])


def _add_i32_array(writer: GGUFWriter, key: str, values: Sequence[int]) -> None:
    writer.add_array(key, [int(v) for v in values])


def write_kv(writer: GGUFWriter, hp: Hparams, norm_stats: dict, outtype: str,
             include_lm_head: bool) -> None:
    cfg = hp.raw
    k = f"{ARCH}."
    writer.add_string("general.name", "MolmoAct2")
    writer.add_string("general.source.huggingface.repository", SOURCE_REPO)
    writer.add_string(k + "outtype", outtype)
    writer.add_bool(k + "has_lm_head", include_lm_head)

    # Vision tower.
    writer.add_uint32(k + "vision.image_size", hp.vit_image_size)
    writer.add_uint32(k + "vision.patch_size", hp.vit_patch_size)
    writer.add_uint32(k + "vision.num_patches", hp.vit_num_patches)
    writer.add_uint32(k + "vision.hidden_size", hp.vit_hidden)
    writer.add_uint32(k + "vision.num_heads", hp.vit_heads)
    writer.add_uint32(k + "vision.head_dim", hp.vit_head_dim)
    writer.add_uint32(k + "vision.ffn_length", hp.vit_ffn)
    writer.add_uint32(k + "vision.num_layers", hp.vit_layers_stored)
    writer.add_uint32(k + "vision.num_layers_config", hp.vit_layers_config)
    _add_i32_array(writer, k + "vision.feature_layers", hp.vit_feature_layers)
    writer.add_float32(k + "vision.layer_norm_eps", hp.vit_eps)
    writer.add_string(k + "vision.activation", hp.vit_act)
    _add_f32_array(writer, k + "vision.image_mean", hp.image_mean)
    _add_f32_array(writer, k + "vision.image_std", hp.image_std)
    writer.add_string(k + "vision.resample", hp.image_resample)
    writer.add_bool(k + "vision.requantize_uint8", True)
    writer.add_string(k + "vision.crop_mode", hp.crop_mode)
    writer.add_bool(k + "vision.use_single_crop_col_tokens", hp.use_single_crop_col_tokens)
    writer.add_bool(k + "vision.use_single_crop_start_token", hp.use_single_crop_start_token)

    # Connector.
    _add_i32_array(writer, k + "connector.pool_size", hp.pool_size)
    writer.add_uint32(k + "connector.pool_input_dim", hp.pool_input_dim)
    writer.add_uint32(k + "connector.pool_hidden_size", hp.pool_hidden)
    writer.add_uint32(k + "connector.pool_num_heads", hp.pool_heads)
    writer.add_uint32(k + "connector.pool_num_kv_heads", hp.pool_kv_heads)
    writer.add_uint32(k + "connector.pool_head_dim", hp.pool_head_dim)
    writer.add_bool(k + "connector.pool_attention_mask", hp.pool_attention_mask)
    writer.add_uint32(k + "connector.proj_ffn_length", hp.proj_ffn)
    writer.add_string(k + "connector.proj_activation", hp.proj_act)
    writer.add_uint32(k + "connector.out_dim", hp.llm_hidden)
    writer.add_uint32(k + "connector.tokens_per_image", hp.tokens_per_image)

    # LLM.
    writer.add_uint32(k + "text.num_layers", hp.llm_layers)
    writer.add_uint32(k + "text.hidden_size", hp.llm_hidden)
    writer.add_uint32(k + "text.num_heads", hp.llm_heads)
    writer.add_uint32(k + "text.num_kv_heads", hp.llm_kv_heads)
    writer.add_uint32(k + "text.head_dim", hp.llm_head_dim)
    writer.add_uint32(k + "text.ffn_length", hp.llm_ffn)
    writer.add_uint32(k + "text.vocab_size", hp.llm_vocab)
    writer.add_uint32(k + "text.additional_vocab_size", hp.llm_additional_vocab)
    writer.add_uint32(k + "text.embd_rows", hp.llm_vocab + hp.llm_additional_vocab)
    writer.add_float32(k + "text.rope_freq_base", hp.llm_rope_theta)
    writer.add_string(k + "text.rope_type", "neox")
    writer.add_float32(k + "text.rms_norm_eps", hp.llm_eps)
    writer.add_string(k + "text.qk_norm", hp.llm_qk_norm_type)
    writer.add_string(k + "text.activation", hp.llm_act)
    writer.add_uint32(k + "text.max_position_embeddings", hp.llm_max_pos)

    # Special token ids (config.json; <|im_start|> etc. come from tokenizer.json
    # but the prompt builder owns those).
    for key in ("bos_token_id", "eos_token_id", "pad_token_id",
                "image_start_token_id", "image_end_token_id", "image_patch_id",
                "image_col_id", "low_res_image_start_token_id", "image_low_res_id",
                "frame_start_token_id", "frame_end_token_id",
                "state_start_token_id", "state_end_token_id", "state_token_start_id",
                "action_output_token_id", "action_start_token_id", "action_end_token_id",
                "action_token_start_id"):
        writer.add_uint32(k + "token." + key.removesuffix("_id"), int(cfg[key]))
    writer.add_uint32(k + "token.num_state_tokens", hp.num_state_tokens)
    writer.add_uint32(k + "token.num_action_tokens", int(cfg["num_action_tokens"]))
    write_depth_kv(writer, hp)

    # Action expert.
    writer.add_string(k + "action_mode", str(cfg["action_mode"]))
    writer.add_uint32(k + "expert.num_layers", hp.ae_layers)
    writer.add_uint32(k + "expert.hidden_size", hp.ae_hidden)
    writer.add_uint32(k + "expert.num_heads", hp.ae_heads)
    writer.add_uint32(k + "expert.head_dim", hp.ae_head_dim)
    writer.add_uint32(k + "expert.ffn_length", hp.ae_ffn)
    writer.add_uint32(k + "expert.context_kv_dim", hp.ae_kv_input_dim)
    writer.add_bool(k + "expert.context_norm", hp.ae_context_layer_norm)
    writer.add_float32(k + "expert.rms_norm_eps", hp.ae_norm_eps)
    writer.add_float32(k + "expert.qk_norm_eps", hp.ae_qk_norm_eps)
    writer.add_float32(k + "expert.rope_freq_base", hp.ae_rope_theta)
    writer.add_string(k + "expert.rope_type", "neox")
    writer.add_bool(k + "expert.causal_attn", hp.ae_causal)
    writer.add_uint32(k + "expert.timestep_embed_dim", hp.ae_timestep_dim)
    writer.add_float32(k + "expert.timestep_max_period", AE_TIME_MAX_PERIOD)
    writer.add_array(k + "expert.modulation_layout", list(BLOCK_MODULATION_LAYOUT))
    writer.add_array(k + "expert.final_modulation_layout", list(FINAL_MODULATION_LAYOUT))
    # Cross-attention keys masked out (_get_encoder_attention_mask, action_mode
    # "both"): every eos-id position and every [action_start .. action_end] span.
    _add_i32_array(writer, k + "expert.cross_mask_token_ids", [cfg["eos_token_id"]])
    _add_i32_array(writer, k + "expert.cross_mask_span",
                   [cfg["action_start_token_id"], cfg["action_end_token_id"]])

    # Flow matching and action / state shape.
    writer.add_uint32(k + "flow.num_steps", hp.flow_steps)
    writer.add_float32(k + "flow.noise_time", 0.0)
    writer.add_string(k + "flow.schedule", "uniform")
    writer.add_string(k + "flow.integrator", "euler")
    writer.add_bool(k + "flow.mask_action_dim_padding", bool(cfg["mask_action_dim_padding"]))
    writer.add_uint32(k + "max_action_dim", hp.max_action_dim)
    writer.add_uint32(k + "max_action_horizon", hp.max_action_horizon)
    writer.add_uint32(k + "n_obs_steps", int(cfg["n_obs_steps"]))
    writer.add_string(k + "state_format", str(cfg["state_format"]))

    write_norm_stats_kv(writer, norm_stats)


def depth_gate_token_ids(cfg: dict) -> list[int]:
    # Mirrors MolmoAct2ForConditionalGeneration._resolve_depth_gate_token_ids:
    # the three marker tokens, then the depth token range, de-duplicated in order.
    ids = [int(cfg[key]) for key in ("depth_output_token_id", "depth_start_token_id",
                                     "depth_end_token_id") if cfg.get(key) is not None]
    if cfg.get("depth_token_start_id") is not None and int(cfg.get("num_depth_tokens") or 0) > 0:
        start = int(cfg["depth_token_start_id"])
        ids.extend(range(start, start + int(cfg["num_depth_tokens"])))
    return list(dict.fromkeys(ids))


def write_depth_kv(writer: GGUFWriter, hp: Hparams) -> None:
    cfg = hp.raw
    k = f"{ARCH}."
    enabled = depth_reasoning_enabled(hp)
    writer.add_bool(k + "depth.enabled", enabled)
    if not enabled:
        return
    num_codes = int(cfg["num_depth_codes"])
    writer.add_uint32(k + "depth.mode", int(cfg["depth_mode"]))
    writer.add_uint32(k + "depth.num_codes", num_codes)
    writer.add_uint32(k + "depth.num_tokens", int(cfg["num_depth_tokens"]))
    for key in ("depth_output_token_id", "depth_start_token_id", "depth_end_token_id",
                "depth_token_start_id"):
        writer.add_uint32(k + "token." + key.removesuffix("_id"), int(cfg[key]))
    # Same formula as MolmoAct2ForConditionalGeneration._max_depth_decode_steps.
    writer.add_uint32(k + "depth.max_decode_steps",
                      max(num_codes + DEPTH_DECODE_EXTRA_STEPS,
                          hp.max_action_horizon * DEPTH_DECODE_STEPS_PER_ACTION, 1))
    if cfg.get("action_expert_depth_gate"):
        _add_i32_array(writer, k + "expert.depth_gate_token_ids", depth_gate_token_ids(cfg))


def write_norm_stats_kv(writer: GGUFWriter, norm_stats: dict) -> None:
    """norm_stats.json as KV. The reference normaliser casts every stat to
    float32 (modeling_molmoact2._to_array), so F32 arrays lose nothing it uses."""
    k = f"{ARCH}.norm."
    tags = list(norm_stats["metadata_by_tag"])
    writer.add_string(k + "format", str(norm_stats["format"]))
    writer.add_string(k + "mode", str(norm_stats["norm_mode"]))
    writer.add_array(k + "tags", tags)
    for tag in tags:
        if "." in tag:
            raise ValueError(f"norm tag {tag!r} contains '.', which breaks the KV key scheme")
        meta = norm_stats["metadata_by_tag"][tag]
        t = f"{k}{tag}."
        writer.add_uint32(t + "action_horizon", int(meta["action_horizon"]))
        writer.add_uint32(t + "n_action_steps", int(meta["n_action_steps"]))
        writer.add_bool(t + "normalize_gripper", bool(meta["normalize_gripper"]))
        writer.add_string(t + "setup_type", str(meta["setup_type"]))
        writer.add_string(t + "control_mode", str(meta["control_mode"]))
        writer.add_string(t + "action_key", str(meta["action_key"]))
        writer.add_string(t + "state_key", str(meta["state_key"]))
        writer.add_uint32(t + "num_camera_keys", len(meta["camera_keys"]))
        if meta["camera_keys"]:
            writer.add_array(t + "camera_keys", [str(c) for c in meta["camera_keys"]])
        for feature in ("state", "action"):
            stats = meta[f"{feature}_stats"]
            f = f"{t}{feature}."
            writer.add_uint32(f + "dim", len(stats["q01"]))
            for field in NORM_STAT_FLOAT_FIELDS:
                _add_f32_array(writer, f + field, stats[field])
            writer.add_array(f + "mask", [bool(m) for m in stats["mask"]])
            writer.add_array(f + "names", [str(n) for n in stats["names"]])


# ---------------------------------------------------------------------------
# Conversion driver.
# ---------------------------------------------------------------------------


def convert(ckpt_dir: Path, out_path: Path, outtype: str = "f16",
            include_lm_head: bool | None = None) -> dict[str, Any]:
    ckpt = SafetensorsCheckpoint(ckpt_dir)
    hp = read_hparams(ckpt_dir, ckpt)
    include_lm_head = resolve_include_lm_head(hp, include_lm_head)
    plans, skipped = build_plan(hp, ckpt, include_lm_head)
    norm_stats_path = checkpoint_file(ckpt_dir, hp.raw.get("norm_stats_filename", "norm_stats.json"))
    norm_stats = json.loads(norm_stats_path.read_text())

    tmp_path = out_path.with_name(out_path.name + ".partial")
    if tmp_path.exists():
        tmp_path.unlink()
    writer = GGUFWriter(tmp_path, arch=ARCH)
    write_kv(writer, hp, norm_stats, outtype, include_lm_head)

    dtypes: dict[str, GGMLQuantizationType] = {}
    for plan in plans:
        dt = target_dtype(plan.name, plan.shape, outtype)
        np_dt = np.dtype(_NP_FOR_GGML[dt])
        nbytes = int(np.prod(plan.shape, dtype=np.int64)) * np_dt.itemsize
        writer.add_tensor_info(plan.name, plan.shape, np_dt, nbytes)
        dtypes[plan.name] = dt

    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_ti_data_to_file()
    t0 = time.time()
    for i, plan in enumerate(plans):
        data = materialise(ckpt, plan)
        out = np.ascontiguousarray(data, dtype=_NP_FOR_GGML[dtypes[plan.name]])
        writer.write_tensor_data(out)
        del data, out
        if (i + 1) % 200 == 0:
            log.info("  wrote %d / %d tensors (%.0f s)", i + 1, len(plans), time.time() - t0)
    writer.close()
    os.replace(tmp_path, out_path)

    by_dtype: dict[str, int] = {}
    for dt in dtypes.values():
        by_dtype[dt.name] = by_dtype.get(dt.name, 0) + 1
    return {"n_tensors": len(plans), "by_dtype": by_dtype, "skipped": skipped,
            "bytes": out_path.stat().st_size}


# ---------------------------------------------------------------------------
# Verification: re-open the GGUF and compare every tensor, streamed, against
# the safetensors bytes after undoing the documented row split / concat.
# ---------------------------------------------------------------------------


def verify(ckpt_dir: Path, gguf_path: Path, outtype: str,
           include_lm_head: bool | None = None) -> dict[str, Any]:
    from gguf import GGUFReader

    ckpt = SafetensorsCheckpoint(ckpt_dir)
    hp = read_hparams(ckpt_dir, ckpt)
    include_lm_head = resolve_include_lm_head(hp, include_lm_head)
    plans, skipped = build_plan(hp, ckpt, include_lm_head)
    reader = GGUFReader(str(gguf_path), "r")
    got = {t.name: t for t in reader.tensors}

    problems: list[str] = []
    want_names = {p.name for p in plans}
    for extra in sorted(set(got) - want_names):
        problems.append(f"unexpected tensor {extra}")
    source_keys_checked: set[str] = set()
    elements = 0
    for plan in plans:
        t = got.get(plan.name)
        if t is None:
            problems.append(f"missing tensor {plan.name}")
            continue
        want_dt = target_dtype(plan.name, plan.shape, outtype)
        if GGMLQuantizationType(t.tensor_type) != want_dt:
            problems.append(f"{plan.name}: dtype {GGMLQuantizationType(t.tensor_type).name} != {want_dt.name}")
            continue
        data = np.asarray(t.data)
        if tuple(data.shape) != plan.shape:
            problems.append(f"{plan.name}: shape {tuple(data.shape)} != {plan.shape}")
            continue
        np_dt = _NP_FOR_GGML[want_dt]
        bits = np.uint32 if np_dt == np.float32 else np.uint16
        row = 0
        for p in plan.pieces:
            src = ckpt.array(p.key)
            begin, end = p.rows or (0, src.shape[0])
            for c in range(begin, end, VERIFY_CHUNK_ROWS):
                c_end = min(c + VERIFY_CHUNK_ROWS, end)
                expect = np.asarray(src[c:c_end], dtype=np_dt)
                actual = data[row + (c - begin):row + (c_end - begin)]
                if not np.array_equal(expect.view(bits), actual.view(bits)):
                    problems.append(f"{plan.name}: bytes differ from {p.key} rows {c}..{c_end}")
                    break
            row += end - begin
            source_keys_checked.add(p.key)
            del src
        elements += int(np.prod(plan.shape, dtype=np.int64))

    unchecked = set(ckpt.names()) - source_keys_checked - set(skipped)
    for key in sorted(unchecked):
        problems.append(f"source tensor {key} not checked")
    if problems:
        raise RuntimeError("verify failed:\n  " + "\n  ".join(problems[:50]))
    return {"gguf_tensors": len(plans), "source_tensors_checked": len(source_keys_checked),
            "source_tensors_total": len(ckpt.tensors), "elements": elements,
            "skipped": skipped}


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", type=Path, required=True,
                        help="Local HF snapshot dir of allenai/MolmoAct2 or MolmoAct2-Think-LIBERO (safetensors + configs + norm_stats.json).")
    parser.add_argument("--out", type=Path, required=True, help="Output GGUF path.")
    parser.add_argument("--outtype", choices=OUTTYPES, default="f16",
                        help="f16 (default): 2-D matmul weights and the token embedding F16, "
                             "everything else F32. f32: bit-exact copy for parity.")
    parser.add_argument("--include-lm-head", action=argparse.BooleanOptionalAction, default=None,
                        help="Write lm_head as output.weight (discrete-action / text / depth "
                             "decoding). Default: on when config.json has "
                             "enable_depth_reasoning, off otherwise. --no-include-lm-head "
                             "is an error for a depth-reasoning checkpoint.")
    parser.add_argument("--verify", action="store_true",
                        help="After writing, re-read the GGUF and compare every tensor "
                             "against the safetensors bytes (bit-exact for f32, exact "
                             "F16 rounding for f16).")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="[%(name)s] %(message)s")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    info = convert(args.checkpoint, args.out, args.outtype, args.include_lm_head)
    log.info("wrote %d tensors -> %s (%.2f GB) in %.0f s [%s]", info["n_tensors"], args.out,
             info["bytes"] / 1e9, time.time() - t0, args.outtype)
    for name, n in sorted(info["by_dtype"].items()):
        log.info("  %s: %d tensors", name, n)
    for key, reason in info["skipped"].items():
        log.info("  skipped %s: %s", key, reason)

    if args.verify:
        t0 = time.time()
        v = verify(args.checkpoint, args.out, args.outtype, args.include_lm_head)
        log.info("verify OK in %.0f s: %d GGUF tensors, %d / %d source tensors compared "
                 "(%d skipped), %d elements", time.time() - t0, v["gguf_tensors"],
                 v["source_tensors_checked"], v["source_tensors_total"], len(v["skipped"]),
                 v["elements"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
