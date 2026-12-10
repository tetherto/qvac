#!/usr/bin/env python3
"""UMI Diffusion Policy (TimmObsEncoder CLIP ViT + ConditionalUnet1D + DDIM) -> GGUF.

Tensor names, KV keys and layout notes live in ``README-diffusion-policy-converter.md``
next to this script; keep the two in sync.

Inputs, one of:

  * ``--state-dict X.safetensors --config cfg.yaml`` (preferred): a policy
    ``state_dict()`` plus the resolved training cfg (same layout as the checkpoint's
    ``cfg``). The state dict is taken as is, there is no EMA choice to make.
  * ``--checkpoint X.ckpt --trust-pickle``: a UMI / diffusion_policy workspace
    checkpoint (dill pickle holding ``cfg`` and ``state_dicts``). Uses
    ``state_dicts.ema_model`` when ``cfg.training.use_ema`` is true, as
    ``eval_real.py`` does. Unpickling runs code from the file, so ``--checkpoint``
    refuses to run without ``--trust-pickle``: pass it only for checkpoints you trust.

Every tensor keeps its PyTorch shape (the GGUF ne order is that shape reversed). No
tensor is fused, split, transposed or folded; ggml's conv_1d and conv_transpose_1d
kernel layouts already match torch Conv1d and ConvTranspose1d. Training-only
tensors are skipped by an explicit list (``SKIP_PATTERNS``) and any other unmapped
key aborts the conversion, so nothing is dropped silently.

Usage:

    python3 convert_diffusion_policy_to_gguf.py --checkpoint cup_wild_vit_l_1img.ckpt \\
        --trust-pickle --out dp-vitl-f16.gguf
    python3 convert_diffusion_policy_to_gguf.py --state-dict policy_state_dict.safetensors \\
        --config config.yaml --outtype f32 --out dp-vitb-f32.gguf --verify \\
        --reference-dir <step-1 dump dir with manifest.json + activations.safetensors>

``--verify`` re-reads the GGUF and checks every written tensor is bit-equal to its
source (after the F16 cast when F16 was chosen) and every KV round-trips.
``--reference-dir`` also checks the KVs against a step-1 ``manifest.json`` and the
scheduler arrays against its ``activations.safetensors``.

Needs: torch, numpy, gguf, omegaconf, safetensors; dill for ``--checkpoint``.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch
from gguf import GGMLQuantizationType, GGUFReader, GGUFValueType, GGUFWriter, LlamaFileType

ARCH = "diffusion_policy"
KV = ARCH + "."
# Written when the cfg has no action.rotation_rep; informational, the runtime
# does not branch on it.
ROTATION_REP_DEFAULT = "none"

# ---------------------------------------------------------------------------
# ViT spec per timm model name. Head count, activation and LayerNorm eps cannot be
# read from tensor shapes, so they come from this table; the shape-derived fields
# are cross-checked against the state dict in vit_spec(). Values read from
# timm 1.0.31 `create_model(name, global_pool='', num_classes=0)`.
# Trap: timm's `*_clip_224.openai` uses exact (erf) GELU, not CLIP's QuickGELU
# (that is the separate `*_clip_quickgelu_224` model), and LayerNorm eps 1e-5.
# ---------------------------------------------------------------------------
TIMM_CLIP_VITS = {
    "vit_base_patch16_clip_224.openai": dict(num_heads=12, act="gelu", ln_eps=1e-5),
    "vit_large_patch14_clip_224.openai": dict(num_heads=16, act="gelu", ln_eps=1e-5),
}

# torch.nn.GroupNorm default eps; UMI's Conv1dBlock does not override it.
GROUP_NORM_EPS = 1e-5
# diffusers betas_for_alpha_bar default cap, used by squaredcos_cap_v2.
COSINE_MAX_BETA = 0.999
# Improved-DDPM cosine schedule offset s (Nichol & Dhariwal 2021), as in diffusers.
COSINE_S = 0.008
# diffusers DDIMScheduler constructor defaults, used when the cfg omits the key.
DDIM_DEFAULT_BETA_START = 0.0001
DDIM_DEFAULT_BETA_END = 0.02
DDIM_DEFAULT_CLIP_SAMPLE_RANGE = 1.0
# SinusoidalPosEmb in UMI positional_embedding.py: log(10000) / (half_dim - 1).
SINUSOIDAL_MAX_PERIOD = 10000.0

# DiffusionUnetTimmPolicy.__init__ defaults in UMI
# diffusion_policy/policy/diffusion_unet_timm_policy.py, used when a trimmed cfg
# omits the key.
UMI_DEFAULT_STEP_EMBED_DIM = 256
UMI_DEFAULT_DOWN_DIMS = (256, 512, 1024)
UMI_DEFAULT_KERNEL_SIZE = 5
UMI_DEFAULT_N_GROUPS = 8
UMI_DEFAULT_COND_PREDICT_SCALE = True
# vit.crop_ratio for a checkpoint whose obs_encoder.transforms is null.
NO_CROP_RATIO = 0.0
# UMI final_conv builds its Conv1dBlock without n_groups, keeping this default.
FINAL_CONV_GROUPS = 8
# What the runtime's ddimStep implements; the loader rejects anything else.
SUPPORTED_PREDICTION_TYPE = "epsilon"
SUPPORTED_ETA = 0.0
# SinusoidalPosEmb splits the embedding into sin and cos halves and divides by
# half - 1, so the runtime needs an even size of at least this.
MIN_STEP_EMBED_DIM = 4

# State-dict keys that the inference path never reads.
SKIP_PATTERNS = [
    # Zero-size parameter ModuleAttrMixin adds to find the module device.
    (re.compile(r"^(obs_encoder\.)?_dummy_variable$"), "zero-size device probe"),
    # Fit statistics; normalize/unnormalize use only scale and offset.
    (re.compile(r"^normalizer\.params_dict\.[^.]+\.input_stats\.(min|max|mean|std)$"),
     "normalizer fit stats, not used by normalize/unnormalize"),
]

VIT_BLOCK_MAP = {
    "norm1.weight": "ln1.weight", "norm1.bias": "ln1.bias",
    "attn.qkv.weight": "attn_qkv.weight", "attn.qkv.bias": "attn_qkv.bias",
    "attn.proj.weight": "attn_out.weight", "attn.proj.bias": "attn_out.bias",
    "norm2.weight": "ln2.weight", "norm2.bias": "ln2.bias",
    "mlp.fc1.weight": "fc1.weight", "mlp.fc1.bias": "fc1.bias",
    "mlp.fc2.weight": "fc2.weight", "mlp.fc2.bias": "fc2.bias",
}
VIT_TOP_MAP = {
    "patch_embed.proj.weight": "patch_embed.weight",
    "cls_token": "cls_token",
    "pos_embed": "pos_embed",
    "norm_pre.weight": "norm_pre.weight", "norm_pre.bias": "norm_pre.bias",
    "norm.weight": "norm.weight", "norm.bias": "norm.bias",
}
# ConditionalResidualBlock1D sub-modules.
RES_MAP = {
    "blocks.0.block.0": "conv0", "blocks.0.block.1": "gn0",
    "blocks.1.block.0": "conv1", "blocks.1.block.1": "gn1",
    "cond_encoder.1": "film", "residual_conv": "res_conv",
}

# Names (GGUF side) that are matmul or conv weights and may be stored F16. Every
# other tensor (norm weights, biases, cls/pos embeddings, normalizer) stays F32.
F16_ELIGIBLE = re.compile(
    r"(\.patch_embed\.weight|\.attn_qkv\.weight|\.attn_out\.weight|\.fc[12]\.weight"
    r"|\.(conv0|conv1|res_conv|film)\.weight|\.(downsample|upsample)\.weight"
    r"|^unet\.step_enc\.fc[12]\.weight|^unet\.final\.(conv0|out)\.weight)$"
)


def map_name(src: str, rgb_index: dict[str, int]) -> str | None:
    """PyTorch state-dict key -> GGUF tensor name, or None when unmapped."""
    m = re.match(r"^obs_encoder\.key_model_map\.([^.]+)\.(.+)$", src)
    if m:
        key, rest = m.groups()
        if key not in rgb_index:
            return None
        pre = f"vit.{rgb_index[key]}."
        bm = re.match(r"^blocks\.(\d+)\.(.+)$", rest)
        if bm:
            sub = VIT_BLOCK_MAP.get(bm.group(2))
            return f"{pre}blk.{bm.group(1)}.{sub}" if sub else None
        sub = VIT_TOP_MAP.get(rest)
        return pre + sub if sub else None

    m = re.match(r"^model\.diffusion_step_encoder\.([13])\.(weight|bias)$", src)
    if m:
        return f"unet.step_enc.fc{1 if m.group(1) == '1' else 2}.{m.group(2)}"

    m = re.match(r"^model\.(down|up)_modules\.(\d+)\.([01])\.(.+)\.(weight|bias)$", src)
    if m:
        side, lvl, j, sub, wb = m.groups()
        dst = RES_MAP.get(sub)
        return f"unet.{side}.{lvl}.res{j}.{dst}.{wb}" if dst else None
    m = re.match(r"^model\.(down|up)_modules\.(\d+)\.2\.conv\.(weight|bias)$", src)
    if m:
        side, lvl, wb = m.groups()
        return f"unet.{side}.{lvl}.{'downsample' if side == 'down' else 'upsample'}.{wb}"
    m = re.match(r"^model\.mid_modules\.(\d+)\.(.+)\.(weight|bias)$", src)
    if m:
        j, sub, wb = m.groups()
        dst = RES_MAP.get(sub)
        return f"unet.mid.{j}.{dst}.{wb}" if dst else None

    final = {
        "model.final_conv.0.block.0": "unet.final.conv0",
        "model.final_conv.0.block.1": "unet.final.gn0",
        "model.final_conv.1": "unet.final.out",
    }
    m = re.match(r"^(model\.final_conv\.[01](?:\.block\.[01])?)\.(weight|bias)$", src)
    if m and m.group(1) in final:
        return f"{final[m.group(1)]}.{m.group(2)}"

    m = re.match(r"^normalizer\.params_dict\.([^.]+)\.(scale|offset)$", src)
    if m:
        return f"normalizer.{m.group(1)}.{m.group(2)}"
    return None


def skip_reason(src: str) -> str | None:
    for pat, why in SKIP_PATTERNS:
        if pat.match(src):
            return why
    return None


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


@dataclass
class Source:
    state_dict: dict[str, torch.Tensor]
    policy_cfg: dict[str, Any]  # resolved cfg.policy
    weights: str                # "ema_model", "model" or "state_dict"
    use_ema_cfg: bool | None
    name: str


def load_checkpoint(path: Path) -> Source:
    # Only reached with --trust-pickle: weights_only=False unpickles with dill and
    # runs whatever code the file carries.
    import dill  # noqa: F401  (pickle_module)
    from omegaconf import OmegaConf

    payload = torch.load(open(path, "rb"), map_location="cpu", pickle_module=dill,
                         weights_only=False)
    cfg = payload["cfg"]
    use_ema = bool(cfg.training.use_ema)
    which = "ema_model" if use_ema else "model"
    sd = payload["state_dicts"][which]
    return Source(sd, OmegaConf.to_container(cfg.policy, resolve=True), which, use_ema,
                  path.name)


def load_state_dict(path: Path, config: Path) -> Source:
    from omegaconf import OmegaConf
    from safetensors.torch import load_file

    cfg = OmegaConf.load(config)
    use_ema = cfg.get("training", {}).get("use_ema", None)
    return Source(load_file(str(path)), OmegaConf.to_container(cfg.policy, resolve=True),
                  "state_dict", None if use_ema is None else bool(use_ema), path.name)


# ---------------------------------------------------------------------------
# Hyperparameters
# ---------------------------------------------------------------------------


def vit_spec(model_name: str, sd: dict, prefix: str, image_hw: tuple[int, int]) -> dict:
    if model_name not in TIMM_CLIP_VITS:
        raise SystemExit(f"unsupported obs_encoder.model_name {model_name!r}; "
                         f"known: {sorted(TIMM_CLIP_VITS)}")
    t = TIMM_CLIP_VITS[model_name]
    pw = sd[prefix + "patch_embed.proj.weight"]
    dim, in_ch, ph, pw_ = (int(x) for x in pw.shape)
    if ph != pw_ or image_hw[0] != image_hw[1] or image_hw[0] % ph:
        raise SystemExit(f"non-square patch/image not supported: patch {ph}x{pw_}, image {image_hw}")
    n_patches = (image_hw[0] // ph) ** 2
    n_tokens = int(sd[prefix + "pos_embed"].shape[1])
    if n_tokens != n_patches + 1:
        raise SystemExit(f"pos_embed has {n_tokens} tokens, expected {n_patches} patches + CLS")
    depth = 1 + max(int(m.group(1)) for k in sd
                    if (m := re.match(re.escape(prefix) + r"blocks\.(\d+)\.", k)))
    mlp = int(sd[prefix + "blocks.0.mlp.fc1.weight"].shape[0])
    if dim % t["num_heads"]:
        raise SystemExit(f"embed dim {dim} not divisible by {t['num_heads']} heads")
    if prefix + "patch_embed.proj.bias" in sd:
        raise SystemExit("patch_embed has a bias; CLIP ViT does not, add it to the map first")
    for need in ("norm_pre.weight", "cls_token"):
        if prefix + need not in sd:
            raise SystemExit(f"missing {prefix + need}: not a CLIP pre-norm ViT with CLS token")
    return dict(image_size=image_hw[0], in_channels=in_ch, patch_size=ph, num_patches=n_patches,
                num_tokens=n_tokens, embed_dim=dim, num_heads=t["num_heads"],
                head_dim=dim // t["num_heads"], num_blocks=depth, mlp_dim=mlp,
                ln_eps=t["ln_eps"], act=t["act"])


def scheduler_arrays(sch: dict, num_inference_steps: int) -> tuple[list, float, list]:
    """alphas_cumprod (float32, as diffusers computes it), final_alpha_cumprod, timesteps."""
    if sch.get("_target_", "").split(".")[-1] != "DDIMScheduler":
        raise SystemExit(f"only diffusers DDIMScheduler is supported, got {sch.get('_target_')}")
    if sch.get("beta_schedule") != "squaredcos_cap_v2":
        raise SystemExit(f"beta_schedule {sch.get('beta_schedule')!r} not implemented")
    for k, bad in (("trained_betas", None), ("thresholding", False),
                   ("rescale_betas_zero_snr", False)):
        if sch.get(k, bad) not in (bad,):
            raise SystemExit(f"scheduler {k}={sch.get(k)!r} not supported")
    if sch.get("timestep_spacing", "leading") != "leading":
        raise SystemExit(f"timestep_spacing {sch['timestep_spacing']!r} not supported")
    n = int(sch["num_train_timesteps"])

    def alpha_bar(t: float) -> float:
        return math.cos((t + COSINE_S) / (1 + COSINE_S) * math.pi / 2) ** 2

    betas = torch.tensor([min(1 - alpha_bar((i + 1) / n) / alpha_bar(i / n), COSINE_MAX_BETA)
                          for i in range(n)], dtype=torch.float32)
    acp = torch.cumprod(1.0 - betas, dim=0)
    final = 1.0 if sch.get("set_alpha_to_one", True) else float(acp[0])
    step_ratio = n // num_inference_steps
    ts = (np.arange(0, num_inference_steps) * step_ratio).round()[::-1].astype(np.int64)
    ts = ts + int(sch.get("steps_offset", 0))
    return acp.tolist(), final, ts.tolist()


def check_runtime_support(down_dims: list[int], step_dim: int, kernel_size: int, n_groups: int,
                          cond_predict_scale: bool, action_h: int, sch: dict, p: dict,
                          num_inference_steps: int) -> None:
    """Rejects values the runtime loader refuses, so a bad GGUF fails here, not on device."""
    if not cond_predict_scale:
        raise SystemExit("cond_predict_scale=false not supported")
    if sch.get("prediction_type", SUPPORTED_PREDICTION_TYPE) != SUPPORTED_PREDICTION_TYPE:
        raise SystemExit(f"noise_scheduler.prediction_type {sch['prediction_type']!r} not "
                         f"supported, only {SUPPORTED_PREDICTION_TYPE!r}")
    if float(p.get("eta", SUPPORTED_ETA)) != SUPPORTED_ETA:
        raise SystemExit(f"eta={p['eta']!r} not supported, only {SUPPORTED_ETA}")
    if kernel_size <= 0 or kernel_size % 2 == 0:
        raise SystemExit(f"kernel_size={kernel_size} not supported, must be odd")
    if step_dim < MIN_STEP_EMBED_DIM or step_dim % 2:
        raise SystemExit(f"diffusion_step_embed_dim={step_dim} must be even and >= "
                         f"{MIN_STEP_EMBED_DIM}")
    if not down_dims or n_groups <= 0 or any(d <= 0 or d % n_groups for d in down_dims):
        raise SystemExit(f"down_dims {down_dims} must be positive multiples of n_groups={n_groups}")
    if down_dims[0] % FINAL_CONV_GROUPS:
        raise SystemExit(f"down_dims[0]={down_dims[0]} must be a multiple of the final conv "
                         f"groups {FINAL_CONV_GROUPS}")
    # Every U-Net level but the last halves the horizon.
    if action_h <= 0 or action_h % (1 << (len(down_dims) - 1)):
        raise SystemExit(f"shape_meta.action.horizon={action_h} must be a multiple of "
                         f"2^(len(down_dims) - 1)")
    if num_inference_steps <= 0 or num_inference_steps > int(sch["num_train_timesteps"]):
        raise SystemExit(f"num_inference_steps={num_inference_steps} must be in "
                         f"[1, noise_scheduler.num_train_timesteps]")


# Transforms TimmObsEncoder may run after the crop that the runtime skips on
# purpose: ColorJitter is random noise, so a deterministic port leaves it out.
SKIPPED_TRANSFORMS = {"torchvision.transforms.ColorJitter"}


def crop_ratio(enc: dict[str, Any]) -> float:
    """vit.crop_ratio from obs_encoder.transforms, as TimmObsEncoder reads it.

    TimmObsEncoder turns a leading {type: RandomCrop, ratio} entry into
    RandomCrop(int(side * ratio)) + Resize(side), runs the remaining entries after it,
    and applies all of them at eval too. A null list means no crop (0). Any other first
    entry, or a later entry outside SKIPPED_TRANSFORMS, is a transform the runtime does
    not apply, so the conversion stops instead of writing a model that sees other pixels.
    """
    transforms = enc.get("transforms")
    if not transforms:
        return NO_CROP_RATIO
    first = transforms[0]
    if not isinstance(first, dict) or first.get("type") != "RandomCrop":
        raise SystemExit(f"obs_encoder.transforms[0] must be {{type: RandomCrop, ratio}} or "
                         f"transforms null; got {first!r}")
    ratio = float(first["ratio"])
    if not 0.0 < ratio <= 1.0:
        raise SystemExit(f"obs_encoder.transforms[0].ratio={ratio} must be in (0, 1]")
    for i, t in enumerate(transforms[1:], start=1):
        target = t.get("_target_") if isinstance(t, dict) else None
        if target not in SKIPPED_TRANSFORMS:
            raise SystemExit(f"obs_encoder.transforms[{i}] is not supported, the runtime does not "
                             f"apply it; only {sorted(SKIPPED_TRANSFORMS)} may follow the crop; "
                             f"got {t!r}")
    return ratio


def collect_hparams(src: Source) -> dict[str, Any]:
    """Every KV the C++ graph reads, as (key -> python value)."""
    p = src.policy_cfg
    sm = p["shape_meta"]
    enc = p["obs_encoder"]
    if enc.get("share_rgb_model", False):
        raise SystemExit("share_rgb_model=true not supported (one ViT per rgb key expected)")
    if not p.get("obs_as_global_cond", True):
        raise SystemExit("obs_as_global_cond=false not supported")
    obs = sm["obs"]
    # Same key selection and order as TimmObsEncoder: sorted, ignore_by_policy dropped.
    rgb_keys = sorted(k for k, a in obs.items() if a.get("type", "low_dim") == "rgb")
    low_keys = sorted(k for k, a in obs.items()
                      if a.get("type", "low_dim") == "low_dim" and not a.get("ignore_by_policy", False))
    if not rgb_keys:
        raise SystemExit("no rgb obs key")
    img_shape = [int(x) for x in obs[rgb_keys[0]]["shape"]]
    for k in rgb_keys:
        if [int(x) for x in obs[k]["shape"]] != img_shape:
            raise SystemExit("rgb keys with different image shapes")

    sd = src.state_dict
    vit = vit_spec(enc["model_name"], sd, f"obs_encoder.key_model_map.{rgb_keys[0]}.",
                   (img_shape[1], img_shape[2]))
    if vit["in_channels"] != img_shape[0]:
        raise SystemExit(f"patch_embed in_channels {vit['in_channels']} != image C {img_shape[0]}")
    for k in rgb_keys[1:]:
        if vit_spec(enc["model_name"], sd, f"obs_encoder.key_model_map.{k}.",
                    (img_shape[1], img_shape[2])) != vit:
            raise SystemExit(f"rgb key {k} has a different ViT shape")

    rgb_h = [int(obs[k]["horizon"]) for k in rgb_keys]
    low_d = [int(np.prod(obs[k]["shape"])) for k in low_keys]
    low_h = [int(obs[k]["horizon"]) for k in low_keys]
    # TimmObsEncoder.forward: per rgb key T CLS vectors flattened, then each low-dim key (T*d).
    global_cond = sum(h * vit["embed_dim"] for h in rgb_h) + sum(h * d for h, d in zip(low_h, low_d))

    action_dim = int(sm["action"]["shape"][0])
    action_h = int(sm["action"]["horizon"])
    down_dims = [int(x) for x in p.get("down_dims", UMI_DEFAULT_DOWN_DIMS)]
    step_dim = int(p.get("diffusion_step_embed_dim", UMI_DEFAULT_STEP_EMBED_DIM))
    kernel_size = int(p.get("kernel_size", UMI_DEFAULT_KERNEL_SIZE))
    n_groups = int(p.get("n_groups", UMI_DEFAULT_N_GROUPS))
    cond_predict_scale = bool(p.get("cond_predict_scale", UMI_DEFAULT_COND_PREDICT_SCALE))
    cond_dim = step_dim + global_cond
    film = sd["model.mid_modules.0.cond_encoder.1.weight"]
    if int(film.shape[1]) != cond_dim:
        raise SystemExit(f"U-Net cond dim {int(film.shape[1])} != step {step_dim} + obs {global_cond}")

    nis = p.get("num_inference_steps")
    if nis is None:
        raise SystemExit("cfg.policy.num_inference_steps is missing (UMI defaults it to the "
                         "train step count; set it explicitly)")
    sch = p["noise_scheduler"]
    check_runtime_support(down_dims, step_dim, kernel_size, n_groups, cond_predict_scale,
                          action_h, sch, p, int(nis))
    acp, final_acp, timesteps = scheduler_arrays(sch, int(nis))
    if p.get("inpaint_fixed_action_prefix", False):
        raise SystemExit("inpaint_fixed_action_prefix=true not supported")
    known_kwargs = {"eta"}
    extra = sorted(set(p) - {
        "_target_", "shape_meta", "noise_scheduler", "obs_encoder", "num_inference_steps",
        "obs_as_global_cond", "diffusion_step_embed_dim", "down_dims", "kernel_size", "n_groups",
        "cond_predict_scale", "input_pertub", "inpaint_fixed_action_prefix",
        "train_diffusion_n_samples"} - known_kwargs)
    if extra:
        # DiffusionUnetTimmPolicy forwards unknown kwargs to scheduler.step().
        raise SystemExit(f"unhandled policy kwargs (passed to scheduler.step): {extra}")

    hp: dict[str, Any] = {
        "weights": src.weights,
        "obs.rgb_keys": rgb_keys,
        "obs.rgb_horizons": rgb_h,
        "obs.image_shape": img_shape,
        "obs.low_dim_keys": low_keys,
        "obs.low_dim_dims": low_d,
        "obs.low_dim_horizons": low_h,
        "obs.global_cond_dim": global_cond,
        "vit.model_name": enc["model_name"],
        "vit.image_size": vit["image_size"],
        "vit.patch_size": vit["patch_size"],
        "vit.num_patches": vit["num_patches"],
        "vit.num_tokens": vit["num_tokens"],
        "vit.embed_dim": vit["embed_dim"],
        "vit.num_heads": vit["num_heads"],
        "vit.head_dim": vit["head_dim"],
        "vit.num_blocks": vit["num_blocks"],
        "vit.mlp_dim": vit["mlp_dim"],
        "vit.layer_norm_eps": vit["ln_eps"],
        "vit.crop_ratio": crop_ratio(enc),
        "vit.activation": vit["act"],
        "vit.norm_pre": True,
        "vit.feature": "cls_after_final_norm",
        "vit.pixel_norm": "none",
        "unet.input_dim": action_dim,
        "unet.down_dims": down_dims,
        "unet.kernel_size": kernel_size,
        "unet.n_groups": n_groups,
        "unet.group_norm_eps": GROUP_NORM_EPS,
        "unet.step_embed_dim": step_dim,
        "unet.sinusoidal_max_period": SINUSOIDAL_MAX_PERIOD,
        "unet.cond_predict_scale": cond_predict_scale,
        "unet.cond_dim": cond_dim,
        "action.horizon": action_h,
        "action.dim": action_dim,
        "scheduler.type": "ddim",
        "scheduler.num_train_timesteps": int(sch["num_train_timesteps"]),
        "scheduler.beta_schedule": sch["beta_schedule"],
        "scheduler.beta_start": float(sch.get("beta_start", DDIM_DEFAULT_BETA_START)),
        "scheduler.beta_end": float(sch.get("beta_end", DDIM_DEFAULT_BETA_END)),
        "scheduler.num_inference_steps": int(nis),
        "scheduler.timestep_spacing": sch.get("timestep_spacing", "leading"),
        "scheduler.steps_offset": int(sch.get("steps_offset", 0)),
        "scheduler.clip_sample": bool(sch.get("clip_sample", True)),
        "scheduler.clip_sample_range": float(sch.get("clip_sample_range", DDIM_DEFAULT_CLIP_SAMPLE_RANGE)),
        "scheduler.set_alpha_to_one": bool(sch.get("set_alpha_to_one", True)),
        "scheduler.prediction_type": sch.get("prediction_type", SUPPORTED_PREDICTION_TYPE),
        "scheduler.eta": float(p.get("eta", 0.0)),
        "scheduler.alphas_cumprod": acp,
        "scheduler.final_alpha_cumprod": final_acp,
        "scheduler.timesteps": timesteps,
    }
    # The runtime reads it as optional with the same default.
    hp["action.rotation_rep"] = sm["action"].get("rotation_rep", ROTATION_REP_DEFAULT)
    return hp


# ---------------------------------------------------------------------------
# Writing
# ---------------------------------------------------------------------------

# Arrays of these keys are float32; all other numeric arrays are int32/uint32.
FLOAT_ARRAY_KEYS = {"scheduler.alphas_cumprod"}
FLOAT_KEYS = {"vit.layer_norm_eps", "unet.group_norm_eps", "unet.sinusoidal_max_period",
              "scheduler.beta_start", "scheduler.beta_end", "scheduler.clip_sample_range",
              "scheduler.eta", "scheduler.final_alpha_cumprod"}
STRING_ARRAY_KEYS = {"obs.rgb_keys", "obs.low_dim_keys"}
INT_ARRAY_KEYS = {"scheduler.timesteps"}  # int32: steps_offset could in principle shift them
# float64 so the runtime's int(side * ratio) matches Python's; a float32 0.95 truncates
# one pixel lower whenever side * 0.95 is a whole number.
DOUBLE_KEYS = {"vit.crop_ratio"}


def write_kv(w: GGUFWriter, key: str, val: Any) -> None:
    full = KV + key
    if isinstance(val, bool):
        w.add_bool(full, val)
    elif isinstance(val, str):
        w.add_string(full, val)
    elif isinstance(val, list):
        # add_key_value, not add_array: add_array drops empty arrays and types python
        # ints as INT32. An empty list (e.g. no low-dim keys) must still be written.
        if key in FLOAT_ARRAY_KEYS:
            w.add_key_value(full, [float(x) for x in val], GGUFValueType.ARRAY, GGUFValueType.FLOAT32)
        elif key in STRING_ARRAY_KEYS:
            w.add_key_value(full, [str(x) for x in val], GGUFValueType.ARRAY, GGUFValueType.STRING)
        elif key in INT_ARRAY_KEYS:
            w.add_key_value(full, [int(x) for x in val], GGUFValueType.ARRAY, GGUFValueType.INT32)
        else:
            w.add_key_value(full, [int(x) for x in val], GGUFValueType.ARRAY, GGUFValueType.UINT32)
    elif key in FLOAT_KEYS:
        w.add_float32(full, float(val))
    elif key in DOUBLE_KEYS:
        w.add_float64(full, float(val))
    elif isinstance(val, int):
        w.add_uint32(full, val)
    else:
        raise TypeError(f"no GGUF type for {key}={val!r}")


def plan_tensors(src: Source, rgb_keys: list[str]) -> tuple[dict[str, str], dict[str, str]]:
    """Returns (gguf_name -> src_key, src_key -> skip reason). Aborts on unmapped keys."""
    rgb_index = {k: i for i, k in enumerate(rgb_keys)}
    plan: dict[str, str] = {}
    skipped: dict[str, str] = {}
    unmapped = []
    for k in src.state_dict:
        why = skip_reason(k)
        if why:
            skipped[k] = why
            continue
        g = map_name(k, rgb_index)
        if g is None:
            unmapped.append(k)
            continue
        if g in plan:
            raise SystemExit(f"two source tensors map to {g}: {plan[g]}, {k}")
        plan[g] = k
    if unmapped:
        raise SystemExit("unmapped state-dict tensors (add a mapping or a documented skip):\n  "
                         + "\n  ".join(sorted(unmapped)))
    return plan, skipped


def target_dtype(gname: str, outtype: str) -> np.dtype:
    if outtype == "f16" and F16_ELIGIBLE.search(gname):
        return np.dtype(np.float16)
    return np.dtype(np.float32)


def convert(src: Source, out: Path, outtype: str) -> tuple[dict, dict, dict]:
    hp = collect_hparams(src)
    plan, skipped = plan_tensors(src, hp["obs.rgb_keys"])
    w = GGUFWriter(str(out), ARCH)
    w.add_name(f"{ARCH} {hp['vit.model_name']}")
    w.add_file_type(LlamaFileType.MOSTLY_F16 if outtype == "f16" else LlamaFileType.ALL_F32)
    w.add_string(KV + "source", src.name)
    for k, v in hp.items():
        write_kv(w, k, v)
    for g in sorted(plan):
        arr = src.state_dict[plan[g]].detach().to(torch.float32).contiguous().numpy()
        w.add_tensor(g, arr.astype(target_dtype(g, outtype)))
    w.write_header_to_file()
    w.write_kv_data_to_file()
    w.write_tensors_to_file()
    w.close()
    return hp, plan, skipped


# ---------------------------------------------------------------------------
# Verification
# ---------------------------------------------------------------------------


def read_kv(reader: GGUFReader, key: str) -> Any:
    f = reader.fields[KV + key]
    return f.contents()


def kv_equal(a: Any, b: Any, key: str) -> bool:
    if key in FLOAT_KEYS or key in FLOAT_ARRAY_KEYS:
        # Both sides are float32 on disk: compare at float32 precision, exactly.
        return np.array_equal(np.asarray(a, dtype=np.float32), np.asarray(b, dtype=np.float32))
    return a == b


def verify(out: Path, src: Source, hp: dict, plan: dict, outtype: str) -> int:
    reader = GGUFReader(str(out), "r")
    fails = 0
    got = {t.name: t for t in reader.tensors}
    extra = sorted(set(got) - set(plan))
    missing = sorted(set(plan) - set(got))
    for n in extra + missing:
        print(f"  FAIL tensor set: {n} {'extra' if n in extra else 'missing'}")
    fails += len(extra) + len(missing)
    n_f16 = 0
    bad = 0
    for g, s in plan.items():
        if g not in got:
            continue
        ref = src.state_dict[s].detach().to(torch.float32).contiguous().numpy()
        want_dt = target_dtype(g, outtype)
        ref = ref.astype(want_dt)
        t = got[g]
        want_type = GGMLQuantizationType.F16 if want_dt == np.float16 else GGMLQuantizationType.F32
        data = np.asarray(t.data).reshape(ref.shape)  # GGUF ne is the torch shape reversed
        ok = (t.tensor_type == want_type and data.dtype == ref.dtype
              and tuple(int(x) for x in t.shape[::-1]) == ref.shape
              and np.array_equal(data.view(np.uint8), ref.view(np.uint8)))
        n_f16 += want_dt == np.float16
        if not ok:
            bad += 1
            print(f"  FAIL tensor {g} <- {s}: type {t.tensor_type.name} shape {list(t.shape)}")
    fails += bad
    print(f"  tensors: {len(plan) - bad - len(missing)}/{len(plan)} bit-equal to source "
          f"({n_f16} F16, {len(plan) - n_f16} F32), {len(extra)} extra")
    kv_fail = 0
    for k, v in hp.items():
        r = read_kv(reader, k)
        if not kv_equal(r, v, k):
            kv_fail += 1
            print(f"  FAIL kv {k}: wrote {v!r} read {r!r}")
    if reader.fields["general.architecture"].contents() != ARCH:
        kv_fail += 1
        print("  FAIL general.architecture")
    print(f"  kv: {len(hp) - kv_fail}/{len(hp)} round-trip")
    return fails + kv_fail


def verify_reference(out: Path, ref_dir: Path) -> int:
    """KVs vs step-1 manifest.json, scheduler arrays and ViT shapes vs activations."""
    from safetensors.numpy import load_file

    man = json.loads((ref_dir / "manifest.json").read_text())
    c = man["config"]
    act = load_file(str(ref_dir / "activations.safetensors"))
    reader = GGUFReader(str(out), "r")
    kv = lambda k: read_kv(reader, k)  # noqa: E731
    sch = c["scheduler"]
    checks = [
        ("vit.model_name", kv("vit.model_name"), c["model_name"]),
        ("obs.image_shape", kv("obs.image_shape"), c["image_shape"]),
        ("obs.rgb_keys", kv("obs.rgb_keys"), c["rgb_keys"]),
        ("obs.low_dim_keys", kv("obs.low_dim_keys"), c["low_dim_keys"]),
        ("obs.rgb_horizons", kv("obs.rgb_horizons"), [c["obs_horizon"][k] for k in c["rgb_keys"]]),
        ("obs.low_dim_horizons", kv("obs.low_dim_horizons"),
         [c["obs_horizon"][k] for k in c["low_dim_keys"]]),
        ("obs.global_cond_dim", kv("obs.global_cond_dim"), c["global_cond_dim"]),
        ("action.horizon", kv("action.horizon"), c["action_horizon"]),
        ("action.dim", kv("action.dim"), c["action_dim"]),
        ("unet.down_dims", kv("unet.down_dims"), c["down_dims"]),
        ("unet.kernel_size", kv("unet.kernel_size"), c["kernel_size"]),
        ("unet.n_groups", kv("unet.n_groups"), c["n_groups"]),
        ("unet.step_embed_dim", kv("unet.step_embed_dim"), c["diffusion_step_embed_dim"]),
        ("unet.cond_predict_scale", kv("unet.cond_predict_scale"), c["cond_predict_scale"]),
        ("scheduler.num_inference_steps", kv("scheduler.num_inference_steps"), c["num_inference_steps"]),
        ("scheduler.eta", kv("scheduler.eta"), float(c["policy_kwargs"].get("eta", 0.0))),
    ]
    for k in ("num_train_timesteps", "beta_schedule", "clip_sample", "set_alpha_to_one",
              "steps_offset", "prediction_type", "timestep_spacing"):
        checks.append((f"scheduler.{k}", kv(f"scheduler.{k}"), sch[k]))
    for k in ("beta_start", "beta_end", "clip_sample_range"):
        checks.append((f"scheduler.{k}", kv(f"scheduler.{k}"), float(np.float32(sch[k]))))
    if kv("weights") != "state_dict":
        want = "ema_model" if c["use_ema"] else "model"
        checks.append(("weights", kv("weights"), want))
    # Arrays from the dump: must be bit-equal (same float32 math as diffusers).
    checks.append(("scheduler.alphas_cumprod (bits)",
                   np.asarray(kv("scheduler.alphas_cumprod"), np.float32).tobytes(),
                   act["ddim.alphas_cumprod"].astype(np.float32).tobytes()))
    checks.append(("scheduler.timesteps", kv("scheduler.timesteps"),
                   [int(x) for x in act["ddim.timesteps"]]))
    checks.append(("scheduler.final_alpha_cumprod", float(np.float32(kv("scheduler.final_alpha_cumprod"))),
                   float(act["ddim.final_alpha_cumprod"][0])))
    fin = act["vit.final_norm_out"].shape  # (B*T, tokens, dim)
    checks.append(("vit.num_tokens", kv("vit.num_tokens"), fin[1]))
    checks.append(("vit.embed_dim", kv("vit.embed_dim"), fin[2]))
    checks.append(("vit.num_blocks", kv("vit.num_blocks"),
                   sum(1 for k in act if re.match(r"^vit\.blk_\d+\.out$", k))))
    checks.append(("vit.num_patches", kv("vit.num_patches"), act["vit.patch_embed_out"].shape[1]))
    checks.append(("obs.global_cond_dim (dump)", kv("obs.global_cond_dim"),
                   act["encoder.global_cond"].shape[1]))
    checks.append(("unet.cond_dim", kv("unet.cond_dim"),
                   c["diffusion_step_embed_dim"] + c["global_cond_dim"]))
    fails = 0
    for name, got, want in checks:
        if got != want:
            fails += 1
            print(f"  FAIL ref {name}: gguf {got!r} reference {want!r}")
    print(f"  reference: {len(checks) - fails}/{len(checks)} match {ref_dir}")
    return fails


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--checkpoint", type=Path,
                     help="UMI workspace .ckpt (dill pickle, needs --trust-pickle)")
    src.add_argument("--state-dict", type=Path, help="policy state_dict as .safetensors")
    ap.add_argument("--config", type=Path, help="resolved training cfg yaml (with --state-dict)")
    ap.add_argument("--trust-pickle", action="store_true",
                    help="allow --checkpoint to unpickle the file, which runs code from it")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--outtype", choices=["f16", "f32"], default="f16",
                    help="f16: matmul/conv weights F16, everything else F32. f32: all F32 (parity)")
    ap.add_argument("--verify", action="store_true", help="re-read and bit-compare every tensor and KV")
    ap.add_argument("--reference-dir", type=Path,
                    help="step-1 dump dir: also check KVs vs manifest.json and activations")
    a = ap.parse_args()
    if a.state_dict and not a.config:
        ap.error("--state-dict needs --config")
    if a.checkpoint and not a.trust_pickle:
        ap.error("--checkpoint unpickles the file and runs code from it. Pass --trust-pickle "
                 "only for a checkpoint you trust, otherwise export the policy to "
                 "--state-dict X.safetensors --config cfg.yaml")
    s = load_checkpoint(a.checkpoint) if a.checkpoint else load_state_dict(a.state_dict, a.config)
    hp, plan, skipped = convert(s, a.out, a.outtype)
    print(f"wrote {a.out}: {len(plan)} tensors, {len(hp) + 1} {KV}* KVs, weights={s.weights}, "
          f"outtype={a.outtype}, {a.out.stat().st_size} bytes")
    by_reason: dict[str, int] = {}
    for why in skipped.values():
        by_reason[why] = by_reason.get(why, 0) + 1
    for why, n in by_reason.items():
        print(f"  skipped {n}: {why}")
    fails = 0
    if a.verify:
        fails += verify(a.out, s, hp, plan, a.outtype)
    if a.reference_dir:
        fails += verify_reference(a.out, a.reference_dir)
    if fails:
        print(f"FAILED: {fails} check(s)")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
