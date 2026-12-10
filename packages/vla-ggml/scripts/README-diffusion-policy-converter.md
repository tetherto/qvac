# Diffusion Policy weight converter

`convert_diffusion_policy_to_gguf.py` turns a UMI Diffusion Policy
(`DiffusionUnetTimmPolicy`: timm CLIP ViT obs encoder + `ConditionalUnet1D` + diffusers
`DDIMScheduler`) into one GGUF with `general.architecture = "diffusion_policy"`.

## Usage

```
# policy state_dict + resolved training cfg (same layout as the checkpoint's cfg), the default
python3 convert_diffusion_policy_to_gguf.py --state-dict policy_state_dict.safetensors \
  --config config.yaml --outtype f32 --out dp-vitb-f32.gguf \
  --verify --reference-dir <step-1 dump dir>

# UMI workspace checkpoint: uses state_dicts.ema_model when cfg.training.use_ema is true
python3 convert_diffusion_policy_to_gguf.py --checkpoint cup_wild_vit_l_1img.ckpt \
  --trust-pickle --out dp-vitl-f16.gguf
```

Needs `torch numpy gguf omegaconf safetensors`, plus `dill` for `--checkpoint`.
Unpickling a `.ckpt` runs code from the file, so `--checkpoint` errors out unless
`--trust-pickle` is also given. Pass it only for checkpoints you trust; otherwise
export the policy `state_dict()` to safetensors and use `--state-dict`.

`--outtype f16` (default) stores matmul and conv weights F16; norm weights, biases,
`cls_token`, `pos_embed` and the normalizer stay F32. `--outtype f32` stores every
tensor F32, use it for parity.

`--verify` re-reads the GGUF and checks every tensor is bit-equal to its source
(after the F16 cast when F16 was chosen) and every KV round-trips. `--reference-dir`
also checks the KVs against a step-1 `manifest.json`, and `alphas_cumprod`,
`timesteps`, `final_alpha_cumprod` and the ViT shapes against its
`activations.safetensors`.

Unsupported configs abort instead of converting: unknown timm model name, a
`beta_schedule` other than `squaredcos_cap_v2`, non-leading timestep spacing,
thresholding, `share_rgb_model`, `inpaint_fixed_action_prefix`, unknown policy
kwargs (they are passed to `scheduler.step`), or any unmapped state-dict key.
Values the runtime loader would refuse abort here too, naming the key:
`cond_predict_scale=false`, a `prediction_type` other than `epsilon`, a nonzero
`eta`, an even `kernel_size`, `down_dims` that are not multiples of `n_groups`
(and of 8 for the first), an odd or too small `diffusion_step_embed_dim`, an
action horizon not divisible by `2^(len(down_dims) - 1)`, or more inference than
train steps. U-Net keys missing from a trimmed cfg take the
`DiffusionUnetTimmPolicy.__init__` defaults.

## KV metadata

All keys are prefixed `diffusion_policy.`.

| Key | Meaning |
|---|---|
| `source`, `weights` | input file name; `ema_model`, `model` or `state_dict` |
| `obs.rgb_keys`, `obs.rgb_horizons`, `obs.image_shape` | camera keys (sorted), frames per key, `[C, H, W]` |
| `obs.low_dim_keys`, `obs.low_dim_dims`, `obs.low_dim_horizons` | low-dim keys in cond order (sorted, `ignore_by_policy` dropped), flat dim and frames per key |
| `obs.global_cond_dim` | `sum(rgb_h * embed_dim) + sum(low_h * low_dim)` |
| `vit.model_name`, `vit.image_size`, `vit.patch_size`, `vit.num_patches`, `vit.num_tokens` | timm name, 224, patch, grid cells, grid + CLS |
| `vit.embed_dim`, `vit.num_heads`, `vit.head_dim`, `vit.num_blocks`, `vit.mlp_dim` | encoder dims |
| `vit.layer_norm_eps`, `vit.activation` | `1e-5`, `gelu` (exact erf GELU, not QuickGELU) |
| `vit.norm_pre`, `vit.feature`, `vit.pixel_norm` | true (LayerNorm before block 0), `cls_after_final_norm`, `none` (pixels in [0,1], no CLIP mean/std) |
| `unet.input_dim`, `unet.down_dims`, `unet.kernel_size`, `unet.n_groups`, `unet.group_norm_eps` | action dim, level widths, conv kernel, GroupNorm groups and eps |
| `unet.step_embed_dim`, `unet.sinusoidal_max_period` | sinusoidal width (`[sin, cos]` halves) and its base |
| `unet.cond_predict_scale`, `unet.cond_dim` | FiLM scale+bias; `step_embed_dim + global_cond_dim` |
| `action.horizon`, `action.dim`, `action.rotation_rep` | 16, 10, `rotation_6d` (`none` when the cfg has none) |
| `scheduler.type`, `scheduler.num_train_timesteps`, `scheduler.beta_schedule`, `scheduler.beta_start`, `scheduler.beta_end` | `ddim` and its training schedule |
| `scheduler.num_inference_steps`, `scheduler.timestep_spacing`, `scheduler.steps_offset`, `scheduler.timesteps` | inference steps and the derived timestep list (int32) |
| `scheduler.alphas_cumprod`, `scheduler.final_alpha_cumprod`, `scheduler.set_alpha_to_one` | float32 array as diffusers computes it, and the value used past step 0 |
| `scheduler.clip_sample`, `scheduler.clip_sample_range`, `scheduler.prediction_type`, `scheduler.eta` | DDIM step options |

## Tensor names

Every tensor keeps its PyTorch shape; GGUF `ne` is that shape reversed. Nothing is
fused, split, transposed or folded. `<c>` is the index into `obs.rgb_keys`.

| GGUF | PyTorch source | Note |
|---|---|---|
| `vit.<c>.patch_embed.weight` | `obs_encoder.key_model_map.<key>.patch_embed.proj.weight` | `[D, 3, p, p]`, no bias |
| `vit.<c>.cls_token`, `vit.<c>.pos_embed` | `.cls_token`, `.pos_embed` | `[1, 1, D]`, `[1, tokens, D]` |
| `vit.<c>.norm_pre.{weight,bias}` | `.norm_pre` | CLIP pre-LN after cls + pos |
| `vit.<c>.blk.N.{ln1,ln2}.{weight,bias}` | `.blocks.N.norm1`, `.norm2` | |
| `vit.<c>.blk.N.attn_qkv.{weight,bias}` | `.blocks.N.attn.qkv` | fused as in timm, rows `[q; k; v]`, heads contiguous in each |
| `vit.<c>.blk.N.attn_out.{weight,bias}` | `.blocks.N.attn.proj` | |
| `vit.<c>.blk.N.{fc1,fc2}.{weight,bias}` | `.blocks.N.mlp.fc1`, `.fc2` | |
| `vit.<c>.norm.{weight,bias}` | `.norm` | final LN, CLS token taken after it |
| `unet.step_enc.fc1`, `unet.step_enc.fc2` | `model.diffusion_step_encoder.1`, `.3` | Linear, Mish between |
| `unet.{down,up}.L.res{0,1}.conv0`, `.gn0`, `.conv1`, `.gn1` | `model.{down,up}_modules.L.{0,1}.blocks.{0,1}.block.{0,1}` | Conv1d `[out, in, k]`, GroupNorm |
| `unet.{down,up}.L.res{0,1}.film` | `...cond_encoder.1` | Linear `[2*out, cond_dim]`: rows `[0, out)` scale, `[out, 2*out)` bias |
| `unet.{down,up}.L.res{0,1}.res_conv` | `...residual_conv` | 1x1 Conv1d, only where in != out |
| `unet.down.L.downsample` | `model.down_modules.L.2.conv` | Conv1d k3 s2 p1, absent on the last level |
| `unet.up.L.upsample` | `model.up_modules.L.2.conv` | ConvTranspose1d k4 s2 p1, weight `[in, out, k]` |
| `unet.mid.{0,1}.*` | `model.mid_modules.{0,1}` | same sub-names as res blocks |
| `unet.final.conv0`, `unet.final.gn0`, `unet.final.out` | `model.final_conv.0.block.{0,1}`, `model.final_conv.1` | |
| `normalizer.<key>.{scale,offset}` | `normalizer.params_dict.<key>.{scale,offset}` | every obs key and `action`; `x*scale+offset` forward, `(x-offset)/scale` inverse |

Torch Conv1d `[out, in, k]` and ConvTranspose1d `[in, out, k]` are already the
kernel layouts `ggml_conv_1d` and `ggml_conv_transpose_1d` read. `ggml_conv_transpose_1d`
supports only padding 0, so the graph has to crop one step from each end to match
torch padding 1.

Skipped on purpose: `_dummy_variable` and `obs_encoder._dummy_variable` (zero-size
device probes) and `normalizer.params_dict.*.input_stats.*` (fit statistics, not used
by normalize or unnormalize).

## Checked against

Step-1 PyTorch dumps (`manifest.json` + `activations.safetensors`, UMI at `d095ba9`,
diffusers 0.43.0, timm 1.0.31):

* ViT-L/14: UMI `cup_wild_vit_l_1img.ckpt`, EMA weights.
* ViT-B/16: policy built from `train_diffusion_unet_timm_umi_workspace.yaml`, CLIP
  encoder pretrained, U-Net and normalizer random.

The converter writes the `RandomCrop` ratio of `obs_encoder.transforms` as
`vit.crop_ratio`, `0` when `transforms` is null (no crop), and refuses any other first
transform or any later one other than `ColorJitter`. The dumps replace the transforms with Identity, so they feed the full frame
to the ViT. UMI applies its `RandomCrop` (ratio 0.95, then `Resize(224,
antialias=True)`) and `ColorJitter` at eval too. The port takes the crop from the
center at `vit.crop_ratio`, `DP_CROP_RATIO` (0.95) for a GGUF converted before that key
existed, and skips `ColorJitter`, which is random noise. Users pass the full
frame; the load option `centerCrop: false` turns the crop off. The parity tests load
with the crop off to match the dumps; `DP_TEST_CENTER_CROP=1` turns it on for a dump
taken with `CenterCrop` + `Resize` in place of Identity. The crop itself is checked
against torchvision by `DiffusionPolicyCrop.*`, with reference values from
`scripts/generate_dp_center_crop_reference.py`.

The test `scripts/__tests__/test_convert_diffusion_policy.py` runs both conversions
with `--verify --reference-dir` and skips when `DP_FIXTURE_DIR`, the fixtures or the
python deps are absent:
`DP_FIXTURE_DIR=<dir> python -m unittest scripts/__tests__/test_convert_diffusion_policy.py`.
