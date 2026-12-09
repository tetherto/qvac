# MolmoAct2 weight converter

This document is the source of truth for how an `allenai/MolmoAct2` HF
checkpoint becomes the single GGUF that `vla-ggml` loads: the KV schema,
the tensor names, every layout change and the output dtype policy. The
converter is `convert_molmoact2_to_gguf.py`; its tests are
`__tests__/test_convert_molmoact2.py`.

One script, one output file: vision tower, connector, LLM, action expert,
hparams and per-robot normalisation stats. No tokenizer is embedded (see
[Tokenizer](#tokenizer)).

## Usage

The input is a local snapshot of the HF repo (sharded F32 safetensors,
`config.json`, `processor_config.json`, `norm_stats.json`).

```
# f16 (default): what the runtime loads
python3 convert_molmoact2_to_gguf.py \
  --checkpoint /path/to/MolmoAct2 \
  --out        /path/to/molmoact2-f16.gguf

# f32: bit-exact copy for parity work, with the streamed byte check
python3 convert_molmoact2_to_gguf.py \
  --checkpoint /path/to/MolmoAct2 \
  --out        /path/to/molmoact2-f32.gguf \
  --outtype f32 --verify
```

| Flag | Meaning |
|---|---|
| `--outtype f16\|f32` | Output dtype policy, default `f16`, see [Dtype policy](#dtype-policy). |
| `--include-lm-head` / `--no-include-lm-head` | Write `lm_head` as `output.weight`. Default is auto: on when `config.json` has `enable_depth_reasoning`, off otherwise. `--no-include-lm-head` is an error for a depth-reasoning checkpoint. See [Skipped tensors](#skipped-tensors). |
| `--verify` | Re-open the GGUF and compare every tensor against the safetensors bytes after undoing the layout changes below: bit-exact for F32, exact `astype(float16)` rounding for F16. Fails on any missing, extra, mis-shaped or mis-typed tensor and on any source tensor not checked. |

Tensors are mmapped out of the shards and written one at a time, so peak
memory is about the largest tensor (the token embedding), not the
checkpoint. The file is written as `<out>.partial` and renamed when done.

The converter reads hparams from `config.json` and `processor_config.json`
and checks each one against the tensor shapes. Config variants the schema
does not describe (a single shared depth gate, a per-layer depth gate whose layer count differs from the LLM, post-norm decoder, rope scaling layers,
qkv bias, continuous state, tied embeddings) are rejected, as is any
checkpoint tensor that is neither mapped nor in the skip list. Depth reasoning
needs the per-layer depth gate, so MolmoAct2-Think-LIBERO converts and the
base MolmoAct2-Think checkpoint (`action_expert_depth_gate=false`) is rejected.

## Tensor naming

`[n]` is a layer index. Weights are `[out, in]` in numpy order (ggml
`ne = [in, out]`), as `nn.Linear` stores them.

```
general.architecture = "molmoact2"

# Vision tower (fabric v.* style), 25 stored blocks
v.patch_embd.{weight,bias}          Linear 588 -> 1152 over pre-patchified pixels
v.position_embd.weight              (729, 1152)
v.blk.[n].{ln1,ln2}.{weight,bias}   LayerNorm (attention_norm, ffn_norm)
v.blk.[n].attn_{q,k,v,out}.{weight,bias}
v.blk.[n].ffn_up.{weight,bias}      feed_forward.w1
v.blk.[n].ffn_down.{weight,bias}    feed_forward.w2

# Connector
mm.pool.attn_{q,k,v}.{weight,bias}  2304 -> 1152 (attention pooling)
mm.pool.attn_out.{weight,bias}
mm.proj.ffn_gate.weight             image_projector.w1
mm.proj.ffn_up.weight               image_projector.w3
mm.proj.ffn_down.weight             image_projector.w2

# LLM (fabric qwen3 names), 36 blocks
token_embd.weight                   (154752, 2560)
blk.[n].attn_norm.weight
blk.[n].attn_{q,k,v}.weight         split from att_proj
blk.[n].attn_{q,k}_norm.weight      (128) per-head RMSNorm
blk.[n].attn_output.weight
blk.[n].ffn_norm.weight
blk.[n].ffn_{gate,up}.weight        split from ff_proj
blk.[n].ffn_down.weight
output_norm.weight
output.weight                       only with --include-lm-head

# Action expert, 36 blocks
expert.time_mlp_in.{weight,bias}    time_embed.1, 256 -> 768
expert.time_mlp_out.{weight,bias}   time_embed.3
expert.action_in.{weight,bias}      action_embed, 32 -> 768
expert.ctx_{k,v}_proj.weight        context_{k,v}_proj, 1024 -> 768, shared by all blocks
expert.blk.[n].modulation.{weight,bias}   (6912, 768), fused 9-way adaLN
expert.blk.[n].attn_{q,k,v}.{weight,bias} split from self_attn.qkv
expert.blk.[n].attn_out.{weight,bias}
expert.blk.[n].cross_q.{weight,bias}
expert.blk.[n].cross_out.{weight,bias}
expert.blk.[n].ffn_{gate,up,down}.{weight,bias}
expert.blk.[n].depth_gate.{weight,bias}      (1, 1024) and (1,), Think only, from model.action_expert_depth_gate.[n]
expert.final.modulation.{weight,bias}     (1536, 768), [shift | scale]
expert.action_out.{weight,bias}     final_layer.linear, 768 -> 32
```

There are no tensors for the action expert's RMSNorms (`self_norm`,
`cross_norm`, `ff_norm`, `context_norm`, final norm) or its q/k norms: they
are non-affine in the checkpoint, so the graph applies plain
`x * rsqrt(mean(x^2) + eps)`. The ViT has no post-LayerNorm.

### Layout changes

Every change is a row slice or a row concat, so the f32 file holds the
checkpoint bytes unchanged. `--verify` undoes each one.

| GGUF tensor | Source | Change |
|---|---|---|
| `token_embd.weight` | `wte.embedding` (154624 rows) + `wte.new_embedding` (128 rows) | concatenated, as `MolmoAct2Embedding.forward` does. Image tokens (`<im_patch>` 154626 etc.) are in the new rows. |
| `blk.[n].attn_{q,k,v}.weight` | `self_attn.att_proj.weight` (6144 rows) | rows `[0:4096]`, `[4096:5120]`, `[5120:6144]` (`fused_dims`). |
| `blk.[n].ffn_up.weight`, `ffn_gate.weight` | `mlp.ff_proj.weight` (19456 rows) | `x, gate = ff_proj(x).chunk(2)`: up = rows `[0:9728]`, gate = rows `[9728:19456]`. |
| `expert.blk.[n].attn_{q,k,v}.*` | `self_attn.qkv.{weight,bias}` (2304 rows) | `view(..., 3, heads, head_dim)`: rows `[0:768]`, `[768:1536]`, `[1536:2304]`. |

Kept fused on purpose: `expert.blk.[n].modulation` (one matmul per flow
step; row chunk `i` of 768 is `molmoact2.expert.modulation_layout[i]`) and
`expert.final.modulation` (`[shift | scale]`).

No q/k permutation: both the LLM and the expert use half-split (NEOX)
RoPE, which is what HF `rotate_half` and the expert's own rotation compute.

### Skipped tensors

| Source | Why |
|---|---|
| `lm_head.weight` | Text logits. The continuous action path (`predict_action(inference_action_mode="continuous")` -> `MolmoAct2Model.generate_actions_from_inputs`) runs the base model and reads the per-layer KV cache; it never calls `lm_head`. Discrete-action decoding and depth reasoning do, so `--include-lm-head` (automatic for depth-reasoning checkpoints) writes it as `output.weight` (`text.vocab_size` rows: 154624 for MolmoAct2, 155648 for MolmoAct2-Think; no rows for the 128 extra tokens). |
| `model.transformer.rotary_emb.inv_freq` | RoPE buffer, rebuilt from `molmoact2.text.rope_freq_base` and `head_dim`. The test checks the buffer equals `1 / theta^(2i/d)`. |

## Dtype policy

| Tensor | `f32` | `f16` |
|---|---|---|
| 2-D matmul weights (`*.weight`, rank 2), incl. `v.patch_embd.weight` | F32 | F16 |
| `token_embd.weight` | F32 | F16 (row lookup, standard llama.cpp practice) |
| `*.modulation.weight` (adaLN) | F32 | F32: shift/scale/gate sit on the residual path, the same guardrail pi05 keeps on its `.ada.` weights |
| `v.position_embd.weight` | F32 | F32: added to activations, small |
| `expert.blk.[n].depth_gate.weight` (Think only, shape `[1, 1024]`) | F32 | F32: logit row of a sigmoid gate on the cross-attention context, tiny |
| norms, biases (rank 1) | F32 | F32 |

No quantised profile yet. Quantisation needs its own parity sweep, as pi05
did.

## KV

All keys are prefixed `molmoact2.` unless they start with `general.`.

| Key | Type | Value for allenai/MolmoAct2 | Source |
|---|---|---|---|
| `general.name` | str | `MolmoAct2` | |
| `general.source.huggingface.repository` | str | `allenai/MolmoAct2` | |
| `outtype` | str | `f32` / `f16` | flag |
| `has_lm_head` | bool | `false` (`true` for Think) | flag or auto |
| `vision.image_size` | u32 | 378 | vit_config, processor |
| `vision.patch_size` | u32 | 14 | |
| `vision.num_patches` | u32 | 729 | `image_num_pos` |
| `vision.hidden_size` / `num_heads` / `head_dim` | u32 | 1152 / 16 / 72 | |
| `vision.ffn_length` | u32 | 4304 | |
| `vision.num_layers` | u32 | 25 | stored blocks = max tapped layer + 1 |
| `vision.num_layers_config` | u32 | 27 | config, not all instantiated |
| `vision.feature_layers` | i32[] | `[24, 18]` | `adapter_config.vit_layers = [-3, -9]`, in concat order |
| `vision.layer_norm_eps` | f32 | 1e-6 | |
| `vision.activation` | str | `gelu_pytorch_tanh` | |
| `vision.image_mean` / `image_std` | f32[] | `[0.5, 0.5, 0.5]` | processor |
| `vision.resample` | str | `bilinear` | processor `resample: 2` -> torchvision `Resize(..., BILINEAR, antialias=False)` |
| `vision.requantize_uint8` | bool | `true` | backbone rounds float pixels to the uint8 grid before the ViT |
| `vision.crop_mode` | str | `resize` | one crop per image |
| `vision.use_single_crop_col_tokens` / `use_single_crop_start_token` | bool | `false` / `true` | processor |
| `connector.pool_size` | i32[] | `[2, 2]` | processor `pooling_size` |
| `connector.pool_input_dim` | u32 | 2304 | 1152 x 2 tapped layers |
| `connector.pool_hidden_size` / `pool_num_heads` / `pool_num_kv_heads` / `pool_head_dim` | u32 | 1152 / 16 / 16 / 72 | adapter_config |
| `connector.pool_attention_mask` | bool | `true` | query = masked mean of valid patches, padded keys masked |
| `connector.proj_ffn_length` | u32 | 9728 | |
| `connector.proj_activation` | str | `silu` | |
| `connector.out_dim` | u32 | 2560 | |
| `connector.tokens_per_image` | u32 | 196 | `ceil(27/2)^2`, odd edge pooled with padding |
| `text.num_layers` / `hidden_size` | u32 | 36 / 2560 | text_config |
| `text.num_heads` / `num_kv_heads` / `head_dim` | u32 | 32 / 8 / 128 | |
| `text.ffn_length` | u32 | 9728 | |
| `text.vocab_size` / `additional_vocab_size` / `embd_rows` | u32 | 154624 / 128 / 154752 | |
| `text.rope_freq_base` | f32 | 5e6 | |
| `text.rope_type` | str | `neox` | |
| `text.rms_norm_eps` | f32 | 1e-6 | |
| `text.qk_norm` | str | `qwen3` | per-head RMSNorm on q and k, before RoPE |
| `text.activation` | str | `silu` | |
| `text.max_position_embeddings` | u32 | 16384 | |
| `token.bos_token` / `eos_token` / `pad_token` | u32 | 151645 / 151645 / 151643 | config.json |
| `token.image_start_token` / `image_end_token` / `image_patch` / `image_col` | u32 | 154624 / 154625 / 154626 / 154627 | |
| `token.low_res_image_start_token` / `image_low_res` / `frame_start_token` / `frame_end_token` | u32 | 154628 / 154630 / 154631 / 154632 | |
| `token.state_start_token` / `state_end_token` / `state_token_start` | u32 | 151673 / 151674 / 151675 | `<state_k>` = 151675 + k |
| `token.action_output_token` / `action_start_token` / `action_end_token` / `action_token_start` | u32 | 151931 / 151932 / 151933 / 151934 | |
| `token.num_state_tokens` / `num_action_tokens` | u32 | 256 / 2048 | |
| `depth.enabled` | bool | `false` (`true` for Think) | `enable_depth_reasoning` |
| `depth.mode` / `num_codes` / `num_tokens` | u32 | Think only: 2 / 100 / 128 | `depth_mode`, `num_depth_codes`, `num_depth_tokens` |
| `token.depth_output_token` / `depth_start_token` / `depth_end_token` / `depth_token_start` | u32 | Think only: 153982 / 153983 / 153984 / 153985 | `<depth_k>` = 153985 + k |
| `depth.max_decode_steps` | u32 | Think only: `max(num_codes + 8, max_action_horizon * 16, 1)` | `_max_depth_decode_steps` in modeling_molmoact2.py |
| `expert.depth_gate_token_ids` | i32[] | Think only: `[depth_output, depth_start, depth_end]` then `depth_token_start .. + num_tokens`, de-duplicated in order | `_resolve_depth_gate_token_ids`; positions the gate applies to |
| `action_mode` | str | `both` | |
| `expert.num_layers` / `hidden_size` / `num_heads` / `head_dim` | u32 | 36 / 768 / 8 / 96 | block `i` cross-attends to LLM layer `i` |
| `expert.ffn_length` | u32 | 3072 | `round_up(768 * 4.0, 256)` |
| `expert.context_kv_dim` | u32 | 1024 | 8 KV heads x 128 |
| `expert.context_norm` | bool | `true` | non-affine RMSNorm after `ctx_{k,v}_proj` |
| `expert.rms_norm_eps` / `qk_norm_eps` | f32 | 1e-6 / 1e-6 | hard-coded in the modeling code / config |
| `expert.rope_freq_base` / `rope_type` | f32 / str | 10000 / `neox` | self-attention only, positions 0..H-1; no RoPE on cross K |
| `expert.causal_attn` | bool | `false` | |
| `expert.timestep_embed_dim` / `timestep_max_period` | u32 / f32 | 256 / 10000 | `[sin, cos]`, freq `exp(-ln(10000) i / (128 - 1))` |
| `expert.modulation_layout` | str[] | `shift_msa scale_msa gate_msa shift_mca scale_mca gate_mca shift_mlp scale_mlp gate_mlp` | `modulate(x) = rms(x) * (1 + scale) + shift`, residual `x += gate * f(...)` |
| `expert.final_modulation_layout` | str[] | `shift scale` | |
| `expert.cross_mask_token_ids` | i32[] | `[151645]` | cross-attention keys at these ids are masked |
| `expert.cross_mask_span` | i32[] | `[151932, 151933]` | keys from each `action_start` through its `action_end` are masked |
| `flow.num_steps` | u32 | 10 | |
| `flow.noise_time` | f32 | 0 | noise at t=0, time runs 0 -> 1 (opposite of pi0.5) |
| `flow.schedule` / `integrator` | str | `uniform` / `euler` | `t_k = k / N`, `x += (1/N) * v` |
| `flow.mask_action_dim_padding` | bool | `true` | zero dims >= robot action dim on the noise and after every velocity and step |
| `max_action_dim` / `max_action_horizon` | u32 | 32 / 30 | default horizon is per tag, below |
| `n_obs_steps` | u32 | 1 | |
| `state_format` | str | `discrete` | |
| `norm.format` / `norm.mode` | str | `molmoact2_norm_stats.v1` / `q01_q99` | norm_stats.json |
| `norm.tags` | str[] | 7 tags, incl. `franka_droid` | |
| `norm.<tag>.action_horizon` / `n_action_steps` | u32 | `franka_droid`: 15 / 15 | |
| `norm.<tag>.normalize_gripper` | bool | | stored as is; the reference normaliser uses `mask` |
| `norm.<tag>.setup_type` / `control_mode` / `action_key` / `state_key` | str | | prompt text and dataset keys |
| `norm.<tag>.num_camera_keys` / `camera_keys` | u32 / str[] | `franka_droid`: 3 | `camera_keys` absent when empty |
| `norm.<tag>.{state,action}.dim` | u32 | `franka_droid`: 8 / 8 | |
| `norm.<tag>.{state,action}.{min,max,mean,std,q01,q10,q50,q90,q99}` | f32[] | | the reference casts stats to float32, so nothing it uses is lost |
| `norm.<tag>.{state,action}.mask` | bool[] | | false = pass through unnormalised (grippers) |
| `norm.<tag>.{state,action}.names` | str[] | | |

Training-only config (`flow_matching_time_offset/scale`, beta schedule,
dropouts) is not written.

## Tokenizer

Not embedded, same as pi05 and GR00T: the caller builds and tokenizes the
prompt with the checkpoint's `tokenizer.json` (Qwen2 BPE) and passes ids.
For one `norm.<tag>`:

1. Normalise the state with q01/q99 to [-1, 1] (clip; `mask = false` dims
   pass through), then bin into `num_state_tokens`:
   `k = clip(rint((x + 1) / 2 * 255), 0, 255)`, token `<state_k>`.
2. Prompt, for N cameras:
   `<|im_end|>` (BOS) then per camera `Image i<im_start><im_patch>x196<im_end>`,
   then `<|im_start|>user\nThe task is to <task>. The setup is <setup_start><setup_type><setup_end>. The current state of the robot is <state_start><state_k>...<state_end>. The expected control mode is <control_start><control_mode><control_end>. Given these, what action should the robot take to complete the task?<|im_end|>\n<|im_start|>assistant\n<action_output>`.
   The task text goes through `_normalize_question_text` in
   `modeling_molmoact2.py` first: whitespace collapsed, known prefixes and
   trailing punctuation stripped, sentences joined with `; `, lower-cased.
   Two cameras give 482 tokens.
3. Prefill attention is causal except that image tokens (`<im_patch>`,
   `<im_start>`, `<im_end>` of every camera) attend to each other both ways.
4. Pooling windows (2x2, row-major over the 27x27 patch grid, the odd last
   row and column padded with -1) index each image's own 729 patches, not
   the concatenation of all cameras. The 196 pooled features of camera `i`
   are added to that camera's `<im_patch>` token embeddings, not
   substituted.
5. Unnormalise the first `action dim` outputs with the action q01/q99.

## Checked against

The step-1 PyTorch fp32 reference dump (transformers remote code,
`predict_action(inference_action_mode="continuous")`, norm tag
`franka_droid`, seed 0, two 180x320 synthetic cameras, prompt "pick up the
red cup"). `DumpParityTests` recomputes these stages in numpy from the f32
GGUF tensors and compares them with the dump: patch and position embedding,
ViT block 0, attention pooling (proves the `[24, 18]` concat order), the
projector (gate = w1), token embedding lookup (bit-exact, incl. the extra
rows) and image-feature add, LLM block 0 with its layer-0 K and V (proves
the q/k/v and up/gate splits, qk-norm and RoPE), the expert time
conditioning, context K/V projection, action input, expert block 0 (proves
the 9-way modulation order and the expert q/k/v split) and the final layer.

```
MOLMOACT2_WEIGHTS=/path/to/MolmoAct2 \
MOLMOACT2_GGUF_F32=/path/to/molmoact2-f32.gguf \
MOLMOACT2_DUMP=/path/to/dump \
python3 -m unittest discover -s packages/vla-ggml/scripts/__tests__ -p 'test_convert_molmoact2.py'
```

Without the env vars only the synthetic-checkpoint tests run. From
`packages/vla-ggml`, `npm run test:converter` runs the same suite. It needs
numpy, safetensors and gguf; without them every test is skipped, not failed.
