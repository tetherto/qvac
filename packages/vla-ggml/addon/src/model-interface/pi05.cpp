#ifndef _WIN32
#define _FILE_OFFSET_BITS 64
#endif

#include "model-interface/pi05.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include <ggml-alloc.h>
#include <ggml-backend.h>
#include <ggml-cpu.h>
#include <ggml.h>
#include <gguf.h>

#include "model-interface/gguf_helpers.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/LoggingMacros.hpp"

// Short alias so the QLOG_IF priorities read the same here as in
// smolvla.cpp / BackendSelection.cpp.
using Priority = qvac_lib_inference_addon_cpp::logger::Priority;

namespace qvac_lib_infer_vla_ggml {

// Cast a tensor to F32 if it isn't already. ggml's CPU backend rejects
// `ggml_add`/`ggml_mul` between F32 and F16 directly, so any weight stored
// at lower precision in the GGUF (bias, pos_embed, etc.) has to be
// promoted on the graph side before participating in arithmetic with an
// F32 activation. Mirrors `smolvla.cpp::to_f32`.
static struct ggml_tensor*
toF32(struct ggml_context* ctx, struct ggml_tensor* x) {
  if (x != nullptr && x->type != GGML_TYPE_F32) {
    return ggml_cast(ctx, x, GGML_TYPE_F32);
  }
  return x;
}

// ── M3.1: SigLIP patch + position embed ──────────────────────────────────
Pi05PatchPosOutputs pi05BuildSiglipPatchPosGraph(
    struct ggml_context* ctx, struct ggml_tensor* pixelValues,
    struct ggml_tensor* patchEmbedW, struct ggml_tensor* patchEmbedB,
    struct ggml_tensor* posEmbed, int patchSize) {
  Pi05PatchPosOutputs out{nullptr, nullptr};
  if (ctx == nullptr || pixelValues == nullptr || patchEmbedW == nullptr ||
      posEmbed == nullptr) {
    return out;
  }

  // ggml_conv_2d(stride_w, stride_h, pad_w, pad_h, dil_w, dil_h). SigLIP-
  // So400m/14 uses a 14×14 patch with no padding and stride = patch size,
  // matching PyTorch's `Conv2d(3, 1152, kernel_size=14, stride=14)`.
  struct ggml_tensor* x = ggml_conv_2d(
      ctx, patchEmbedW, pixelValues, patchSize, patchSize, 0, 0, 1, 1);

  // Conv2d output is (W_out, H_out, C_out, N). Flatten the spatial dims
  // into a single "patch" axis (16*16 = 256) and the channels (1152) stay
  // along the fast dim — so the resulting tensor's ne=[C_out, n_patches].
  // That matches the byte layout of numpy's (n_patches, C_out) row-major
  // array, which is what the PyTorch reference stores.
  const int nPatches = static_cast<int>(x->ne[0]) * static_cast<int>(x->ne[1]);
  const int hidden = static_cast<int>(x->ne[2]);
  // Batch = number of camera images stacked on the conv's N axis. 1 for the
  // single-image path; nImages when the towers are processed in one batched
  // pass (the matmuls then run at full occupancy instead of 3× tiny launches).
  const int batch = static_cast<int>(x->ne[3]);

  // Reshape (W, H, C, B) → (n_patches, C, B) — note: in ggml, dim 0 is the
  // fastest axis, so we put n_patches first to keep (W,H) flattened in
  // memory order. Then transpose to put C on the fast axis so the bias
  // (which has shape (C,)) broadcasts across the slow axes (patches, batch),
  // which is the only direction ggml_add supports without an explicit
  // repeat.
  x = ggml_reshape_3d(ctx, x, nPatches, hidden, batch);
  x = ggml_cont(ctx, ggml_transpose(ctx, x));

  if (patchEmbedB != nullptr) {
    // Conv2d in PyTorch fuses bias into the convolution output. We add
    // it post-reshape; numerically identical for an additive bias.
    // The bias is stored F16 in the GGUF — promote on-graph so the F32
    // conv output and the bias share a dtype.
    x = ggml_add(ctx, x, toF32(ctx, patchEmbedB));
  }

  // Parity gate #1 from plan §5: `vision.patch_embed_out[cam_i]`.
  out.patch_embed_out = x;

  // pos_embed is laid out as (C=1152, n_patches=256) in ggml (the GGUF
  // converter writes it as numpy (n_patches, C), which the ggml loader
  // re-interprets with the last numpy dim as the fast ggml dim). It's
  // stored F16; promote before the add for the same reason as the bias.
  out.pos_embed_out = ggml_add(ctx, x, toF32(ctx, posEmbed));
  return out;
}

// ── Small shared helpers, mirrored from smolvla.cpp's static defs ────────
// LayerNorm with weight + bias.
static struct ggml_tensor* pi05LayerNorm(
    struct ggml_context* ctx, struct ggml_tensor* x, struct ggml_tensor* weight,
    struct ggml_tensor* bias, float eps) {
  x = ggml_norm(ctx, x, eps);
  if (weight != nullptr) {
    x = ggml_mul(ctx, x, toF32(ctx, weight));
  }
  if (bias != nullptr) {
    x = ggml_add(ctx, x, toF32(ctx, bias));
  }
  return x;
}

// Linear: y = x @ W^T (+ b). ggml_mul_mat takes (weight, input) and
// produces (out_features, ...) so the caller treats `x` as (..., in_feat).
static struct ggml_tensor* pi05Linear(
    struct ggml_context* ctx, struct ggml_tensor* x, struct ggml_tensor* weight,
    struct ggml_tensor* bias) {
  struct ggml_tensor* out = ggml_mul_mat(ctx, weight, x);
  if (bias != nullptr) {
    out = ggml_add(ctx, out, toF32(ctx, bias));
  }
  return out;
}

// ── M3.2: one SigLIP transformer block ──────────────────────────────────
struct ggml_tensor* pi05BuildSiglipBlockGraph(
    struct ggml_context* ctx, struct ggml_tensor* x,
    const Pi05SiglipBlockWeights& w, int nPatches, int hidden, int nHeads,
    float layerNormEps) {
  if (ctx == nullptr || x == nullptr) {
    return nullptr;
  }
  // Reject missing required tensors up front — the caller is the test
  // harness, which prefers a nullptr return over an undiagnosable
  // crash deep in the graph executor.
  if (w.ln1_w == nullptr || w.ln1_b == nullptr || w.ln2_w == nullptr ||
      w.ln2_b == nullptr || w.attn_q_w == nullptr || w.attn_q_b == nullptr ||
      w.attn_k_w == nullptr || w.attn_k_b == nullptr || w.attn_v_w == nullptr ||
      w.attn_v_b == nullptr || w.attn_out_w == nullptr ||
      w.attn_out_b == nullptr || w.fc1_w == nullptr || w.fc1_b == nullptr ||
      w.fc2_w == nullptr || w.fc2_b == nullptr) {
    return nullptr;
  }
  if (nHeads <= 0 || hidden <= 0 || hidden % nHeads != 0) {
    return nullptr;
  }
  const int headDim = hidden / nHeads;
  // Batch dim (number of camera images processed together); 1 for the
  // single-image path. Threads through every reshape so the attention runs
  // independently per (head, image) without an explicit mask.
  const int batch = static_cast<int>(x->ne[2]);

  // ── Pre-attention LayerNorm + MHSA + residual ───────────────────────
  struct ggml_tensor* residual = x;
  struct ggml_tensor* h = pi05LayerNorm(ctx, x, w.ln1_w, w.ln1_b, layerNormEps);

  struct ggml_tensor* q = pi05Linear(ctx, h, w.attn_q_w, w.attn_q_b);
  struct ggml_tensor* k = pi05Linear(ctx, h, w.attn_k_w, w.attn_k_b);
  struct ggml_tensor* v = pi05Linear(ctx, h, w.attn_v_w, w.attn_v_b);

  // Reshape (hidden, n_patches, B) → (head_dim, n_heads, n_patches, B).
  q = ggml_reshape_4d(ctx, q, headDim, nHeads, nPatches, batch);
  k = ggml_reshape_4d(ctx, k, headDim, nHeads, nPatches, batch);
  v = ggml_reshape_4d(ctx, v, headDim, nHeads, nPatches, batch);

  // Permute to (head_dim, n_patches, n_heads, B) so ggml_mul_mat sees each
  // (head, image) as an independent (n_patches × head_dim) matmul.
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
  k = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
  v = ggml_cont(ctx, ggml_permute(ctx, v, 0, 2, 1, 3));

  // Fused flash-attention: q/k/v are [head_dim, n_patches, n_heads, B].
  // SigLIP is full (non-causal) MHA, so the mask is null. F16 K/V with F32
  // accumulation. FA output is [head_dim, n_heads, n_patches, B] → reshape
  // straight to [hidden, n_patches, B].
  //
  // FA portability note (canonical for all three pi0.5 FA sites — VLM
  // prefill block and expert block reference this one): ggml_flash_attn_ext
  // here is benchmarked accuracy-neutral and faster than the unfused
  // path on HIP/gfx1151 (Strix Halo, end-to-end cos 0.9994), and correct on
  // Strix Vulkan (cos 0.9990) and CPU. It is NOT yet benchmarked on Intel
  // Iris Xe / Adreno / Metal — where smolvla measured FA ~3× slower on Iris
  // Xe Vulkan (see smolvla.cpp). pi0.5 is a desktop-class target, so FA is
  // the right default here; revisit if a mobile GPU backend is added.
  struct ggml_tensor* kf16 = ggml_cast(ctx, k, GGML_TYPE_F16);
  struct ggml_tensor* vf16 = ggml_cast(ctx, v, GGML_TYPE_F16);
  struct ggml_tensor* attnOut = ggml_flash_attn_ext(
      ctx, q, kf16, vf16, /*mask=*/nullptr,
      1.0f / std::sqrt(static_cast<float>(headDim)), /*max_bias=*/0.0f,
      /*logit_softcap=*/0.0f);
  ggml_prec_set_acc(attnOut, GGML_PREC_F32);
  attnOut = ggml_reshape_3d(ctx, attnOut, hidden, nPatches, batch);

  // Output projection + residual.
  struct ggml_tensor* proj =
      pi05Linear(ctx, attnOut, w.attn_out_w, w.attn_out_b);
  h = ggml_add(ctx, proj, residual);

  // ── Post-attention LayerNorm + MLP + residual ───────────────────────
  residual = h;
  h = pi05LayerNorm(ctx, h, w.ln2_w, w.ln2_b, layerNormEps);
  h = pi05Linear(ctx, h, w.fc1_w, w.fc1_b);
  // HF SigLIP uses GELU (default activation in SiglipMLP for the So400m
  // checkpoint). ggml_gelu is the tanh approximation, which matches
  // pytorch's `nn.functional.gelu(approximate="tanh")` to within F32
  // rounding noise.
  h = ggml_gelu(ctx, h);
  h = pi05Linear(ctx, h, w.fc2_w, w.fc2_b);
  return ggml_add(ctx, h, residual);
}

// ── M3.3: full SigLIP-So400m/14 vision tower ────────────────────────────
Pi05VisionTowerOutputs pi05BuildSiglipTowerGraph(
    struct ggml_context* ctx, struct ggml_tensor* pixelValues,
    const Pi05VisionTowerWeights& w, int nPatches, int hidden, int projDim,
    int nHeads, int patchSize, float layerNormEps) {
  Pi05VisionTowerOutputs out{nullptr};
  if (ctx == nullptr || pixelValues == nullptr || w.blocks.empty() ||
      w.post_ln_w == nullptr || w.post_ln_b == nullptr || w.head_w == nullptr ||
      w.head_b == nullptr) {
    return out;
  }

  // Patch + pos embed (M3.1).
  Pi05PatchPosOutputs pp = pi05BuildSiglipPatchPosGraph(
      ctx,
      pixelValues,
      w.patch_embed_w,
      w.patch_embed_b,
      w.pos_embed,
      patchSize);
  if (pp.pos_embed_out == nullptr) {
    return out;
  }
  struct ggml_tensor* x = pp.pos_embed_out;

  // Transformer stack (M3.2 × N).
  for (const auto& bw : w.blocks) {
    x = pi05BuildSiglipBlockGraph(
        ctx, x, bw, nPatches, hidden, nHeads, layerNormEps);
    if (x == nullptr) {
      return out;
    }
  }

  // Post-LayerNorm — the LeRobot SigLIP wrapper applies this
  // immediately before the head Linear; HF naming is
  // `vision_model.post_layernorm`.
  x = pi05LayerNorm(ctx, x, w.post_ln_w, w.post_ln_b, layerNormEps);

  // "Connector" head — Linear(hidden → proj_dim). For pi05_base this
  // is the `_siglip.Module(num_classes=2048, pool_type="none")` head,
  // i.e. just a single Linear, no pixel-shuffle (plan §2).
  out.head_out = pi05Linear(ctx, x, w.head_w, w.head_b);
  (void)projDim; // shape is inferred from head_w — kept in the signature
                 //  for documentation + caller-side sanity-checking.
  return out;
}

// ── M3.4: PaliGemma token embedder + sqrt(hidden) scaling ────────────────
struct ggml_tensor* pi05BuildVlmEmbedGraph(
    struct ggml_context* ctx, struct ggml_tensor* tokens,
    struct ggml_tensor* embedTokens, int hidden) {
  if (ctx == nullptr || tokens == nullptr || embedTokens == nullptr) {
    return nullptr;
  }
  // Embedding lookup: row[i] = embed_tokens[tokens[i]]. ggml_get_rows
  // produces ne=[hidden, n_tokens] (it picks columns of the I32 indices
  // out of `embed_tokens` whose ne=[hidden, vocab]).
  struct ggml_tensor* e = ggml_get_rows(ctx, embedTokens, tokens);
  // Gemma-1 embedding scale. Pre-norm RMSNorm divides by sqrt(mean(x²)),
  // so without this scale every block sees inputs ≈ 1/sqrt(hidden)
  // smaller than the checkpoint expects.
  const float scale = std::sqrt(static_cast<float>(hidden));
  return ggml_scale(ctx, e, scale);
}

// Gemma-1 RMSNorm: `(1 + scale) * normed`. The GGUF converter
// copies the raw PyTorch tensor as `.scale`, so the `+1` happens
// here on the graph side. We compute `normed * scale + normed` to
// avoid needing a one-tensor.
static struct ggml_tensor* pi05GemmaRmsNorm(
    struct ggml_context* ctx, struct ggml_tensor* x, struct ggml_tensor* scale,
    float eps) {
  struct ggml_tensor* normed = ggml_rms_norm(ctx, x, eps);
  if (scale == nullptr) {
    return normed;
  }
  struct ggml_tensor* scaleF32 = toF32(ctx, scale);
  // (1 + scale) * normed = normed + normed * scale
  return ggml_add(ctx, normed, ggml_mul(ctx, normed, scaleF32));
}

// ── M3.5: one Gemma-1 VLM block ─────────────────────────────────────────
struct ggml_tensor* pi05BuildGemmaVlmBlockGraph(
    struct ggml_context* ctx, struct ggml_tensor* x,
    struct ggml_tensor* positions, struct ggml_tensor* attnMask,
    const Pi05GemmaBlockWeights& w, int hidden, int nHeads, int nKvHeads,
    int headDim, int seqLen, float rmsNormEps, float ropeFreqBase,
    struct ggml_tensor** outKPostRope, struct ggml_tensor** outV) {
  if (ctx == nullptr || x == nullptr || positions == nullptr ||
      w.pre_attn_norm_scale == nullptr || w.attn_q_w == nullptr ||
      w.attn_k_w == nullptr || w.attn_v_w == nullptr || w.attn_o_w == nullptr ||
      w.pre_ffw_norm_scale == nullptr || w.mlp_gate_w == nullptr ||
      w.mlp_up_w == nullptr || w.mlp_down_w == nullptr) {
    return nullptr;
  }

  // ── Pre-attn RMSNorm ───────────────────────────────────────────────
  struct ggml_tensor* residual = x;
  struct ggml_tensor* h =
      pi05GemmaRmsNorm(ctx, x, w.pre_attn_norm_scale, rmsNormEps);

  // ── Q, K, V projections (Gemma-1 has no attn bias) ────────────────
  struct ggml_tensor* q = pi05Linear(ctx, h, w.attn_q_w, nullptr);
  struct ggml_tensor* k = pi05Linear(ctx, h, w.attn_k_w, nullptr);
  struct ggml_tensor* v = pi05Linear(ctx, h, w.attn_v_w, nullptr);

  // Reshape to per-head views. MQA: Q is split into n_heads, K/V into
  // n_kv_heads (1 for pi05). ggml broadcasts the kv-head dim against
  // the q-head dim when n_kv_heads < n_heads.
  q = ggml_reshape_3d(ctx, q, headDim, nHeads, seqLen);
  k = ggml_reshape_3d(ctx, k, headDim, nKvHeads, seqLen);
  v = ggml_reshape_3d(ctx, v, headDim, nKvHeads, seqLen);

  // RoPE on Q and K (NEOX style, Gemma-1 freq_base = 10000). Per-head
  // — ggml_rope_ext walks the seq dim using `positions`.
  const int nRot = headDim;
  const int ropeMode = GGML_ROPE_TYPE_NEOX;
  q = ggml_rope_ext(
      ctx,
      q,
      positions,
      /*freq_factors=*/nullptr,
      nRot,
      ropeMode,
      /*n_ctx_orig=*/0,
      ropeFreqBase,
      /*freq_scale=*/1.0f,
      /*ext_factor=*/0.0f,
      /*attn_factor=*/1.0f,
      /*beta_fast=*/32.0f,
      /*beta_slow=*/1.0f);
  k = ggml_rope_ext(
      ctx,
      k,
      positions,
      /*freq_factors=*/nullptr,
      nRot,
      ropeMode,
      /*n_ctx_orig=*/0,
      ropeFreqBase,
      /*freq_scale=*/1.0f,
      /*ext_factor=*/0.0f,
      /*attn_factor=*/1.0f,
      /*beta_fast=*/32.0f,
      /*beta_slow=*/1.0f);

  // Permute to (head_dim, seq, heads) — the layout ggml_mul_mat
  // consumes per-head as independent (seq × head_dim) batches.
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
  k = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
  v = ggml_cont(ctx, ggml_permute(ctx, v, 0, 2, 1, 3));

  // Expose post-RoPE K/V to callers that want to cache them for the
  // expert path's joint attention. Layout is ne=[head_dim, seq,
  // n_kv_heads] — identical to what `pi05BuildExpertBlockGraph`
  // accepts as cached_k/cached_v. `ggml_set_output` is critical: it
  // prevents `ggml_gallocr` from reusing the K/V buffers after their
  // last in-graph consumer (the flash-attention node), which would
  // otherwise corrupt them by the time the caller reads back via
  // `ggml_backend_tensor_get`.
  // Cache K/V as F16 (llama.cpp-style KV cache) — the ODE expert reads these
  // through flash-attention, which consumes F16 K/V, so caching F16 halves the
  // prefix-KV bandwidth and avoids per-step casts. Numerics unchanged. The
  // SAME F16 K/V feed THIS block's flash-attention below, so cast k/v once and
  // reuse for both the cache tap and the kernel — no second cast dispatch.
  struct ggml_tensor* kf16 = ggml_cast(ctx, k, GGML_TYPE_F16);
  struct ggml_tensor* vf16 = ggml_cast(ctx, v, GGML_TYPE_F16);
  if (outKPostRope != nullptr) {
    ggml_set_output(kf16);
    *outKPostRope = kf16;
  }
  if (outV != nullptr) {
    ggml_set_output(vf16);
    *outV = vf16;
  }

  // Attention via fused flash-attention. q is [head_dim, seq, n_heads],
  // k/v are [head_dim, seq, n_kv_heads] (MQA broadcast handled inside FA).
  // F32 accumulation keeps the numerics within the cos>0.999 bar. Output is
  // [head_dim, n_heads, seq], which reshapes straight back to [hidden, seq] —
  // no permute needed.
  // FA portability: see the canonical note at the SigLIP block FA site
  // (accuracy-neutral + faster on HIP/gfx1151 & Vulkan & CPU; not yet
  // benchmarked on Intel Iris Xe / Adreno / Metal; desktop-class target).
  const float scale = 1.0f / std::sqrt(static_cast<float>(headDim));
  struct ggml_tensor* attnOut = ggml_flash_attn_ext(
      ctx, q, kf16, vf16, attnMask, scale, /*max_bias=*/0.0f,
      /*logit_softcap=*/0.0f);
  ggml_prec_set_acc(attnOut, GGML_PREC_F32);
  attnOut = ggml_reshape_2d(ctx, attnOut, hidden, seqLen);

  // O proj + residual.
  struct ggml_tensor* proj = pi05Linear(ctx, attnOut, w.attn_o_w, nullptr);
  h = ggml_add(ctx, proj, residual);

  // ── Pre-FFW RMSNorm + GeGLU MLP + residual ────────────────────────
  residual = h;
  h = pi05GemmaRmsNorm(ctx, h, w.pre_ffw_norm_scale, rmsNormEps);
  struct ggml_tensor* gate = pi05Linear(ctx, h, w.mlp_gate_w, nullptr);
  struct ggml_tensor* up = pi05Linear(ctx, h, w.mlp_up_w, nullptr);
  // GeGLU: gelu(gate) * up, as ONE fused op. ggml_geglu uses the tanh-approx
  // gelu (matches PyTorch's gelu_pytorch_tanh). Fusing gelu+mul keeps the
  // intermediate on-chip (one read+write instead of three) and lets ggml-cuda
  // fuse it with the gate/up matmuls — reduces DRAM traffic on the
  // memory-bound iGPU. ggml_geglu_split(a,b) = gelu(a)*b.
  struct ggml_tensor* ff = ggml_geglu_split(ctx, gate, up);
  struct ggml_tensor* down = pi05Linear(ctx, ff, w.mlp_down_w, nullptr);
  return ggml_add(ctx, down, residual);
}

// ── M3.6: full VLM prefill (18 blocks + final RMSNorm) ──────────────────
struct ggml_tensor* pi05BuildVlmPrefillGraph(
    struct ggml_context* ctx, struct ggml_tensor* x,
    struct ggml_tensor* positions, struct ggml_tensor* attnMask,
    const std::vector<Pi05GemmaBlockWeights>& blocks,
    struct ggml_tensor* finalNormScale, int hidden, int nHeads, int nKvHeads,
    int headDim, int seqLen, float rmsNormEps, float ropeFreqBase,
    std::vector<struct ggml_tensor*>* outKeys,
    std::vector<struct ggml_tensor*>* outValues) {
  if (ctx == nullptr || x == nullptr || positions == nullptr ||
      blocks.empty() || finalNormScale == nullptr) {
    return nullptr;
  }
  if (outKeys != nullptr) {
    outKeys->assign(blocks.size(), nullptr);
  }
  if (outValues != nullptr) {
    outValues->assign(blocks.size(), nullptr);
  }
  struct ggml_tensor* h = x;
  for (size_t i = 0; i < blocks.size(); ++i) {
    struct ggml_tensor* kOut = nullptr;
    struct ggml_tensor* vOut = nullptr;
    h = pi05BuildGemmaVlmBlockGraph(
        ctx,
        h,
        positions,
        attnMask,
        blocks[i],
        hidden,
        nHeads,
        nKvHeads,
        headDim,
        seqLen,
        rmsNormEps,
        ropeFreqBase,
        (outKeys != nullptr) ? &kOut : nullptr,
        (outValues != nullptr) ? &vOut : nullptr);
    if (h == nullptr) {
      return nullptr;
    }
    if (outKeys != nullptr) {
      (*outKeys)[i] = kOut;
    }
    if (outValues != nullptr) {
      (*outValues)[i] = vOut;
    }
  }
  return pi05GemmaRmsNorm(ctx, h, finalNormScale, rmsNormEps);
}

// ── M3.7a: sin-cos time embedding ───────────────────────────────────────
//
// Reference: openpi `create_sinusoidal_pos_embedding`
// (lerobot/pi05/modeling_pi05.py:81). The reference computes
// internally in float64 and casts the output to F32; we do the same
// to avoid F32 cancellation between `t / period` and
// `2π · t / period` at the tiniest periods (4 ms × 1 → tens of
// thousands of radians, where F32 loses precision).
void pi05ComputeTimeSincos(
    float t, int dim, float minPeriod, float maxPeriod, float* out) {
  if (out == nullptr || dim <= 0 || (dim & 1) != 0) {
    return;
  }
  const int n = dim / 2;
  const double td = static_cast<double>(t);
  const double logMin = std::log(static_cast<double>(minPeriod));
  const double logMax = std::log(static_cast<double>(maxPeriod));
  const double twoPi = 2.0 * 3.14159265358979323846;
  for (int i = 0; i < n; ++i) {
    const double fraction =
        (n > 1) ? (static_cast<double>(i) / static_cast<double>(n - 1)) : 0.0;
    const double period = std::exp(logMin + fraction * (logMax - logMin));
    const double phase = (twoPi / period) * td;
    out[i] = static_cast<float>(std::sin(phase));
    out[n + i] = static_cast<float>(std::cos(phase));
  }
}

// ── M3.7b: MLP + swish chain ────────────────────────────────────────────
struct ggml_tensor* pi05BuildTimeMlpGraph(
    struct ggml_context* ctx, struct ggml_tensor* timeEmb,
    struct ggml_tensor* timeMlpInW, struct ggml_tensor* timeMlpInB,
    struct ggml_tensor* timeMlpOutW, struct ggml_tensor* timeMlpOutB) {
  if (ctx == nullptr || timeEmb == nullptr || timeMlpInW == nullptr ||
      timeMlpInB == nullptr || timeMlpOutW == nullptr ||
      timeMlpOutB == nullptr) {
    return nullptr;
  }
  // Linear → SiLU → Linear → SiLU. SiLU is swish (x * sigmoid(x)) —
  // openpi uses `nn.swish` which is JAX's alias for SiLU; ggml_silu
  // matches.
  struct ggml_tensor* h = pi05Linear(ctx, timeEmb, timeMlpInW, timeMlpInB);
  h = ggml_silu(ctx, h);
  h = pi05Linear(ctx, h, timeMlpOutW, timeMlpOutB);
  h = ggml_silu(ctx, h);
  return h;
}

// ── M3.8: adaRMSNorm split (scale, shift, gate) ─────────────────────────
Pi05AdaSplit pi05BuildAdarmsSplitGraph(
    struct ggml_context* ctx, struct ggml_tensor* cond,
    struct ggml_tensor* adaDenseW, struct ggml_tensor* adaDenseB, int hidden) {
  Pi05AdaSplit out{nullptr, nullptr, nullptr};
  if (ctx == nullptr || cond == nullptr || adaDenseW == nullptr ||
      adaDenseB == nullptr || hidden <= 0) {
    return out;
  }
  // modulation = cond @ W^T + b  →  (3*hidden,)
  struct ggml_tensor* mod = pi05Linear(ctx, cond, adaDenseW, adaDenseB);
  // Chunk into three contiguous (hidden,) slices. `mod` is 1-D
  // (ne[0] = 3*hidden), so a 1-D view with the right offset suffices.
  const size_t es = ggml_element_size(mod);
  out.scale = ggml_view_1d(ctx, mod, hidden, /*offset=*/0);
  out.shift = ggml_view_1d(ctx, mod, hidden, /*offset=*/hidden * es);
  out.gate = ggml_view_1d(ctx, mod, hidden, /*offset=*/2 * hidden * es);
  return out;
}

// Views-only adaRMSNorm split: takes a PRECOMPUTED modulation vector
// `mod` (ne[0] = 3*hidden) — already the result of the per-site Linear(cond)
// — and slices it into (scale, shift, gate). Used by the batched-conditioning
// path: because the modulations depend only on the diffusion timestep (not on
// the evolving action latent), they're computed once for all ODE steps in a
// single batched matmul and then fed per step, replacing 10× batch-1 gemvs.
static Pi05AdaSplit pi05AdaViewsFromMod(
    struct ggml_context* ctx, struct ggml_tensor* mod, int hidden) {
  Pi05AdaSplit out{nullptr, nullptr, nullptr};
  if (ctx == nullptr || mod == nullptr || hidden <= 0) {
    return out;
  }
  const size_t es = ggml_element_size(mod);
  out.scale = ggml_view_1d(ctx, mod, hidden, /*offset=*/0);
  out.shift = ggml_view_1d(ctx, mod, hidden, /*offset=*/hidden * es);
  out.gate = ggml_view_1d(ctx, mod, hidden, /*offset=*/2 * hidden * es);
  return out;
}

// ── adaRMSNorm application: `(1 + ada_scale) * rms_norm(x) + ada_shift` ─
// Per openpi/gemma.py:130. `adaScalePlus1` already holds (1 + ada_scale) —
// the `+1` is folded into the precomputed modulation (see the ODE precompute)
// so this is a single `rms_norm(x) * weight + bias`, which ggml-cuda fuses
// into ONE kernel ({RMS_NORM, MUL, ADD} → rms_norm_fused_add). That collapses
// the previous rms_norm + mul + add + add (4 DRAM round-trips) — a real win on
// the memory-bound iGPU since this runs N_layers × N_steps times in the ODE.
static struct ggml_tensor* pi05AdarmsApply(
    struct ggml_context* ctx, struct ggml_tensor* x,
    struct ggml_tensor* adaScalePlus1, struct ggml_tensor* adaShift,
    float eps) {
  struct ggml_tensor* normed = ggml_rms_norm(ctx, x, eps);
  return ggml_add(ctx, ggml_mul(ctx, normed, adaScalePlus1), adaShift);
}

// ── M3.9: one expert block (Gemma-1 300M) with joint attention ──────────
struct ggml_tensor* pi05BuildExpertBlockGraph(
    struct ggml_context* ctx, struct ggml_tensor* xExp,
    struct ggml_tensor* actPositions, struct ggml_tensor* kBuf,
    struct ggml_tensor* vBuf, struct ggml_tensor* modPreAttn,
    struct ggml_tensor* modPreFfw,
    std::vector<struct ggml_tensor*>& kvWrites,
    const Pi05ExpertBlockWeights& w, int expertHidden, int nHeads, int nKvHeads,
    int headDim, int prefixLen, int nAct, float rmsNormEps,
    float ropeFreqBase) {
  if (ctx == nullptr || xExp == nullptr || actPositions == nullptr ||
      kBuf == nullptr || vBuf == nullptr || modPreAttn == nullptr ||
      modPreFfw == nullptr ||
      w.attn_q_w == nullptr || w.attn_k_w == nullptr || w.attn_v_w == nullptr ||
      w.attn_o_w == nullptr || w.mlp_gate_w == nullptr ||
      w.mlp_up_w == nullptr || w.mlp_down_w == nullptr) {
    return nullptr;
  }

  // ── Pre-attn adaRMSNorm (modulation precomputed for this ODE step) ──
  Pi05AdaSplit a = pi05AdaViewsFromMod(ctx, modPreAttn, expertHidden);
  if (a.scale == nullptr) {
    return nullptr;
  }

  struct ggml_tensor* h =
      pi05AdarmsApply(ctx, xExp, a.scale, a.shift, rmsNormEps);

  // ── Q, K, V projections (Gemma-1 expert has no attn bias) ─────────
  struct ggml_tensor* q = pi05Linear(ctx, h, w.attn_q_w, nullptr);
  struct ggml_tensor* kExp = pi05Linear(ctx, h, w.attn_k_w, nullptr);
  struct ggml_tensor* vExp = pi05Linear(ctx, h, w.attn_v_w, nullptr);

  // Reshape to per-head layout. Q goes through 8-head expansion; K/V
  // stay at 1 head (MQA).
  q = ggml_reshape_3d(ctx, q, headDim, nHeads, nAct);
  kExp = ggml_reshape_3d(ctx, kExp, headDim, nKvHeads, nAct);
  vExp = ggml_reshape_3d(ctx, vExp, headDim, nKvHeads, nAct);

  // RoPE on Q and expert K (NEOX, base 10000 like the VLM). The
  // cached prefix K from the VLM was already RoPE-rotated at prefill
  // time and uses positions 0..prefix_len-1; the expert's positions
  // continue from there (act_positions).
  const int nRot = headDim;
  const int ropeMode = GGML_ROPE_TYPE_NEOX;
  q = ggml_rope_ext(
      ctx,
      q,
      actPositions,
      /*freq_factors=*/nullptr,
      nRot,
      ropeMode,
      0,
      ropeFreqBase,
      1.0f,
      0.0f,
      1.0f,
      32.0f,
      1.0f);
  kExp = ggml_rope_ext(
      ctx,
      kExp,
      actPositions,
      /*freq_factors=*/nullptr,
      nRot,
      ropeMode,
      0,
      ropeFreqBase,
      1.0f,
      0.0f,
      1.0f,
      32.0f,
      1.0f);

  // Permute Q/K/V to ggml's attention layout (head_dim, seq, heads).
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
  kExp = ggml_cont(ctx, ggml_permute(ctx, kExp, 0, 2, 1, 3));
  vExp = ggml_cont(ctx, ggml_permute(ctx, vExp, 0, 2, 1, 3));

  // Unified KV cache (llama.cpp-style): kBuf/vBuf are a single persistent F16
  // buffer ne=[head_dim, prefix_len + n_act, n_kv_heads]. The prefix slice
  // [0:prefix_len] was written once (from the VLM prefill); here we write this
  // step's fresh action K/V into the tail slice [prefix_len:] via an in-graph
  // copy (F32→F16), then flash-attend over the WHOLE buffer. This replaces the
  // per-step F32 concat + full-join F16 cast with a tail-only F16 write — no
  // concat (which the HIP backend only supports in F32), half the KV bandwidth
  // in attention, and the prefix is never re-touched. The copy nodes are
  // returned via `kvWrites` so the caller expands them into the graph (they
  // are side-effects not reachable from the attention output). Math unchanged.
  const size_t es = ggml_element_size(kBuf);
  const int jointLen = static_cast<int>(kBuf->ne[1]);
  // The tail write targets buffer rows [prefixLen : prefixLen + nAct]. If the
  // caller's prefix + action lengths exceed the unified buffer's seq extent,
  // the view (and the ggml_cpy below) would overrun kBuf/vBuf. This has held
  // only by caller convention across call sites; enforce it here so a bad
  // prefixLen/nAct fails the graph build instead of corrupting memory.
  if (prefixLen < 0 || nAct < 0 || prefixLen + nAct > jointLen) {
    return nullptr;
  }
  struct ggml_tensor* kAct = ggml_view_3d(
      ctx, kBuf, headDim, nAct, nKvHeads, static_cast<size_t>(headDim) * es,
      static_cast<size_t>(jointLen) * headDim * es,
      static_cast<size_t>(prefixLen) * headDim * es);
  struct ggml_tensor* vAct = ggml_view_3d(
      ctx, vBuf, headDim, nAct, nKvHeads, static_cast<size_t>(headDim) * es,
      static_cast<size_t>(jointLen) * headDim * es,
      static_cast<size_t>(prefixLen) * headDim * es);
  // Ordering invariant: these tail writes must execute BEFORE this block's
  // flash-attention reads kBuf/vBuf below. There is NO data-flow (DAG) edge
  // from the cpy nodes to the FA node — FA reads kBuf/vBuf directly, not the
  // cpy output — so ggml's topological sort cannot order them on its own.
  // The caller guarantees it by `ggml_build_forward_expand`-ing every
  // kvWrites entry FIRST (insertion order), then the final output. Do not
  // reorder or drop that expansion or the prefix+stale-tail will be attended.
  kvWrites.push_back(ggml_cpy(ctx, kExp, kAct));
  kvWrites.push_back(ggml_cpy(ctx, vExp, vAct));

  // Joint attention: q is [head_dim, n_act, n_heads]; kBuf/vBuf are
  // [head_dim, prefix_len + n_act, n_kv_heads] (MQA broadcast inside FA).
  // F32 accumulation holds accuracy. Output is [head_dim, n_heads, n_act] →
  // reshape to [n_heads*head_dim, n_act].
  // FA portability: see the canonical note at the SigLIP block FA site
  // (accuracy-neutral + faster on HIP/gfx1151 & Vulkan & CPU; not yet
  // benchmarked on Intel Iris Xe / Adreno / Metal; desktop-class target).
  const float scale = 1.0f / std::sqrt(static_cast<float>(headDim));
  struct ggml_tensor* attnOut = ggml_flash_attn_ext(
      ctx, q, kBuf, vBuf, /*mask=*/nullptr, scale, /*max_bias=*/0.0f,
      /*logit_softcap=*/0.0f);
  ggml_prec_set_acc(attnOut, GGML_PREC_F32);
  attnOut = ggml_reshape_2d(ctx, attnOut, nHeads * headDim, nAct);

  // O-proj + gated residual.
  struct ggml_tensor* proj = pi05Linear(ctx, attnOut, w.attn_o_w, nullptr);
  // Gated residual: x + ada_gate * proj  (per-channel multiply,
  // broadcasts the (expert_hidden,) gate across n_act).
  h = ggml_add(ctx, xExp, ggml_mul(ctx, proj, a.gate));

  // ── Pre-FFW adaRMSNorm + GeGLU MLP + gated residual ────────────────
  Pi05AdaSplit b = pi05AdaViewsFromMod(ctx, modPreFfw, expertHidden);
  if (b.scale == nullptr) {
    return nullptr;
  }
  struct ggml_tensor* normedFfw =
      pi05AdarmsApply(ctx, h, b.scale, b.shift, rmsNormEps);
  struct ggml_tensor* gate = pi05Linear(ctx, normedFfw, w.mlp_gate_w, nullptr);
  struct ggml_tensor* up = pi05Linear(ctx, normedFfw, w.mlp_up_w, nullptr);
  // Fused GeGLU (gelu(gate)*up) — see VLM block for the memory-traffic
  // rationale; runs 10× per inference here so the saving compounds.
  struct ggml_tensor* ff = ggml_geglu_split(ctx, gate, up);
  struct ggml_tensor* down = pi05Linear(ctx, ff, w.mlp_down_w, nullptr);
  return ggml_add(ctx, h, ggml_mul(ctx, down, b.gate));
}

// ── M3.10: full expert pass (18 blocks + final adaRMSNorm + action_out) ─
Pi05ExpertODEStepOutputs pi05BuildExpertOdeStepGraph(
    struct ggml_context* ctx, struct ggml_tensor* xExp,
    struct ggml_tensor* actPositions,
    const std::vector<struct ggml_tensor*>& kBufs,
    const std::vector<struct ggml_tensor*>& vBufs,
    const std::vector<struct ggml_tensor*>& modsPreAttn,
    const std::vector<struct ggml_tensor*>& modsPreFfw,
    struct ggml_tensor* modFinal,
    std::vector<struct ggml_tensor*>& kvWrites,
    const std::vector<Pi05ExpertBlockWeights>& blocks,
    struct ggml_tensor* actionOutProjW, struct ggml_tensor* actionOutProjB,
    int expertHidden, int nHeads, int nKvHeads, int headDim, int prefixLen,
    int nAct, float rmsNormEps, float ropeFreqBase) {
  Pi05ExpertODEStepOutputs out{nullptr, nullptr};
  if (ctx == nullptr || xExp == nullptr || actPositions == nullptr ||
      modFinal == nullptr || blocks.empty() ||
      kBufs.size() != blocks.size() ||
      vBufs.size() != blocks.size() ||
      modsPreAttn.size() != blocks.size() ||
      modsPreFfw.size() != blocks.size() || actionOutProjW == nullptr ||
      actionOutProjB == nullptr) {
    return out;
  }
  struct ggml_tensor* h = xExp;
  for (size_t i = 0; i < blocks.size(); ++i) {
    h = pi05BuildExpertBlockGraph(
        ctx,
        h,
        actPositions,
        kBufs[i],
        vBufs[i],
        modsPreAttn[i],
        modsPreFfw[i],
        kvWrites,
        blocks[i],
        expertHidden,
        nHeads,
        nKvHeads,
        headDim,
        prefixLen,
        nAct,
        rmsNormEps,
        ropeFreqBase);
    if (h == nullptr) {
      return out;
    }
  }
  // Final adaRMSNorm — modulation precomputed for this ODE step.
  Pi05AdaSplit fin = pi05AdaViewsFromMod(ctx, modFinal, expertHidden);
  if (fin.scale == nullptr) {
    return out;
  }
  out.final_out = pi05AdarmsApply(ctx, h, fin.scale, fin.shift, rmsNormEps);

  // action_out_proj — Linear(expert_hidden → action_dim).
  out.v_t = pi05Linear(ctx, out.final_out, actionOutProjW, actionOutProjB);
  return out;
}

// ── M3.11: explicit-Euler ODE step ──────────────────────────────────────
struct ggml_tensor* pi05BuildEulerStepGraph(
    struct ggml_context* ctx, struct ggml_tensor* xT, struct ggml_tensor* vT,
    float dt) {
  if (ctx == nullptr || xT == nullptr || vT == nullptr) {
    return nullptr;
  }
  return ggml_add(ctx, xT, ggml_scale(ctx, vT, dt));
}

// ─────────────────────────────────────────────────────────────────────────
// Production loader, inference, and Pi05Model wiring.
//
// The implementation composes the sub-graph helpers into a single
// `IVlaModel` entry point. Per-camera SigLIP towers, PaliGemma embedding
// lookup, VLM prefill with K/V taps, and the 10-step ODE loop all happen
// in a single `infer()` call.
//
// Known limitations:
//   * Backends: CPU and GPU (Vulkan/Metal/OpenCL) are supported, but
//     joint-attention shader compatibility varies by driver.
//   * Attention masks: the inference fast-path slices the prefix to its
//     leading-contiguous valid range and runs the VLM prefill /
//     joint-attn without a softmax mask. Same trick the M3.5/M3.6/M3.13
//     tests use. Holes in the middle of `lang_mask` are rejected up
//     front. Adding a proper additive attention mask is a follow-up.
//   * No mmap fast path. `gguf_init_from_file` with `no_alloc=false`
//     drops weights into a malloc'd `ggml_context`. Adds a few hundred
//     MB to the resident set vs the smolvla mmap path; not a blocker
//     for the desktop integration test, will revisit for mobile.
// ─────────────────────────────────────────────────────────────────────────

struct Pi05ModelInternal {
  // hparams (also mirrored into Pi05Model::hparams_)
  int vision_image_size = 224;
  int vision_patch_size = 14;
  int vision_n_patches = 256;
  int vision_n_layers = 27;
  int vision_hidden = 1152;
  int vision_n_heads = 16;
  int vision_proj_dim = 2048;
  float vision_layer_norm_eps = 1e-6f;

  int vlm_n_layers = 18;
  int vlm_hidden = 2048;
  int vlm_n_heads = 8;
  int vlm_n_kv_heads = 1;
  int vlm_head_dim = 256;
  int vlm_vocab_size = 257152;

  int expert_n_layers = 18;
  int expert_hidden = 1024;
  int expert_n_heads = 8;
  int expert_n_kv_heads = 1;
  int expert_head_dim = 256;

  int action_dim = 32;
  int action_horizon = 50;
  int max_token_len = 200;
  int num_cameras = 3;
  int cond_dim = 1024;
  int n_inference_steps = 10;
  float rms_norm_eps = 1e-6f;
  float rope_freq_base = 10000.0f;
  float min_period = 4e-3f;
  float max_period = 4.0f;

  // weight pointers — all owned by `ctx_w` below.
  struct ggml_tensor* vision_patch_embed_w = nullptr;
  struct ggml_tensor* vision_patch_embed_b = nullptr;
  struct ggml_tensor* vision_pos_embed = nullptr;
  std::vector<Pi05SiglipBlockWeights> vision_blocks;
  struct ggml_tensor* vision_post_ln_w = nullptr;
  struct ggml_tensor* vision_post_ln_b = nullptr;
  struct ggml_tensor* vision_head_w = nullptr;
  struct ggml_tensor* vision_head_b = nullptr;

  struct ggml_tensor* vlm_embed_tokens = nullptr;
  std::vector<Pi05GemmaBlockWeights> vlm_blocks;
  struct ggml_tensor* vlm_final_norm_w = nullptr;

  std::vector<Pi05ExpertBlockWeights> expert_blocks;
  struct ggml_tensor* expert_final_norm_ada_w = nullptr;
  struct ggml_tensor* expert_final_norm_ada_b = nullptr;

  struct ggml_tensor* action_in_w = nullptr;
  struct ggml_tensor* action_in_b = nullptr;
  struct ggml_tensor* action_out_w = nullptr;
  struct ggml_tensor* action_out_b = nullptr;
  struct ggml_tensor* time_mlp_in_w = nullptr;
  struct ggml_tensor* time_mlp_in_b = nullptr;
  struct ggml_tensor* time_mlp_out_w = nullptr;
  struct ggml_tensor* time_mlp_out_b = nullptr;

  // backends + memory
  struct gguf_context* gguf = nullptr;
  struct ggml_context* ctx_w = nullptr;
  ggml_backend_t backend = nullptr;
  ggml_backend_t backend_cpu = nullptr;
  bool has_gpu = false;
  std::string backend_name = "none";

  // Backend buffer(s) that own the weight tensor storage. Populated by
  // load_weights_alloc_copy after the backends are initialised; freed
  // before ctx_w in the destructor so any tensors they reference stay
  // valid through the free callback.
  std::vector<ggml_backend_buffer_t> bufs_w;

  ~Pi05ModelInternal() {
    // Free weight buffers FIRST — they reference ctx_w's tensors.
    for (ggml_backend_buffer_t buf : bufs_w) {
      if (buf != nullptr) {
        ggml_backend_buffer_free(buf);
      }
    }
    bufs_w.clear();
    // gguf next — owns the tensor metadata.
    if (gguf != nullptr) {
      gguf_free(gguf);
      gguf = nullptr;
    }
    if (ctx_w != nullptr) {
      ggml_free(ctx_w);
      ctx_w = nullptr;
    }
    // Only free the GPU backend if it's a distinct handle.
    if (backend != nullptr && backend != backend_cpu) {
      ggml_backend_free(backend);
    }
    if (backend_cpu != nullptr) {
      ggml_backend_free(backend_cpu);
    }
  }
};

namespace {

// ── Multi-backend graph scheduler helpers ─────────────────────────────────
// Cloned from smolvla.cpp's staged_graph pattern. The scheduler routes
// each op to the first backend that supports it — ops the GPU rejects
// (typically Conv2d on Adreno OpenCL / older Vulkan) auto-fall-back to
// CPU. On CPU-only configs we use the simpler gallocr path to avoid
// scheduler overhead.

struct Pi05StagedGraph {
  struct ggml_context* ctx = nullptr;
  struct ggml_cgraph* gf = nullptr;
  ggml_gallocr_t allocr = nullptr;
  ggml_backend_sched_t sched = nullptr;
};

static Pi05StagedGraph pi05BuildStaged(size_t ctxBytes, int maxNodes) {
  Pi05StagedGraph sg{};
  struct ggml_init_params params{ctxBytes, nullptr, /*no_alloc=*/true};
  sg.ctx = ggml_init(params);
  if (sg.ctx == nullptr)
    return sg;
  sg.gf = ggml_new_graph_custom(sg.ctx, maxNodes, false);
  return sg;
}

static bool pi05AllocStagedSimple(Pi05StagedGraph& sg, ggml_backend_t backend) {
  sg.allocr = ggml_gallocr_new(ggml_backend_get_default_buffer_type(backend));
  if (sg.allocr == nullptr)
    return false;
  return ggml_gallocr_alloc_graph(sg.allocr, sg.gf);
}

static bool pi05AllocStagedSched(
    Pi05StagedGraph& sg, ggml_backend_t gpu, ggml_backend_t cpu) {
  ggml_backend_t backends[] = {gpu, cpu};
  sg.sched = ggml_backend_sched_new(
      backends, nullptr, 2, GGML_DEFAULT_GRAPH_SIZE, false, true);
  if (sg.sched == nullptr)
    return false;
  return ggml_backend_sched_alloc_graph(sg.sched, sg.gf);
}

static bool pi05ComputeStaged(Pi05StagedGraph& sg, ggml_backend_t backend) {
  if (sg.sched != nullptr) {
    return ggml_backend_sched_graph_compute(sg.sched, sg.gf) ==
           GGML_STATUS_SUCCESS;
  }
  return ggml_backend_graph_compute(backend, sg.gf) == GGML_STATUS_SUCCESS;
}

static void pi05FreeStaged(Pi05StagedGraph& sg) {
  if (sg.sched != nullptr)
    ggml_backend_sched_free(sg.sched);
  if (sg.allocr != nullptr)
    ggml_gallocr_free(sg.allocr);
  if (sg.ctx != nullptr)
    ggml_free(sg.ctx);
  sg = {};
}

// RAII wrapper so the four graph-compute sites stay readable.
struct Pi05StagedGuard {
  Pi05StagedGraph sg;
  ~Pi05StagedGuard() { pi05FreeStaged(sg); }
};

// alloc+copy weight loader. Allocates a backend buffer of the right
// type for every tensor metadata in ctx_w, then reads each tensor's
// bytes from the GGUF file and copies into the buffer via
// ggml_backend_tensor_set. Direct port of smolvla.cpp's
// load_weights_alloc_copy, scoped to pi05's model struct.
//
// On CPU backends this still works (ggml_backend_alloc_ctx_tensors_from_buft
// produces a host-side buffer). On GPU backends (Vulkan / Metal / OpenCL)
// the buffer lives in device memory so the scheduler can run weighted
// ops directly without per-op host→device copies.
static bool pi05LoadWeightsAllocCopy(
    Pi05ModelInternal& m, const char* path, gguf_context* gguf,
    ggml_backend_buffer_type_t buft, size_t dataOffset,
    int64_t nTensorsInGguf) {
  size_t totalSize = 0;
  for (struct ggml_tensor* t = ggml_get_first_tensor(m.ctx_w); t != nullptr;
       t = ggml_get_next_tensor(m.ctx_w, t)) {
    totalSize += ggml_nbytes(t);
  }
  QLOG_IF(
      Priority::INFO,
      "pi05LoadModel: alloc+copy path, total weights " +
          std::to_string((int)(totalSize / (1024 * 1024))) + " MB");

  ggml_backend_buffer_t buf =
      ggml_backend_alloc_ctx_tensors_from_buft(m.ctx_w, buft);
  if (buf == nullptr) {
    const char* bname = ggml_backend_name(m.backend);
    QLOG_IF(
        Priority::ERROR,
        std::string(
            "pi05LoadModel: ggml_backend_alloc_ctx_tensors_from_buft "
            "FAILED for ") +
            std::to_string((int)(totalSize / (1024 * 1024))) +
            " MB on backend '" + (bname != nullptr ? bname : "?") + "'");
    return false;
  }
  ggml_backend_buffer_set_usage(buf, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  m.bufs_w.push_back(buf);

  FILE* f = std::fopen(path, "rb");
  if (f == nullptr) {
    QLOG_IF(
        Priority::ERROR,
        std::string("pi05LoadModel: fopen failed for '") + path + "'");
    return false;
  }
  std::vector<uint8_t> readBuf;
  int nCopied = 0;
  for (int64_t i = 0; i < nTensorsInGguf; i++) {
    const char* name = gguf_get_tensor_name(gguf, i);
    struct ggml_tensor* t = ggml_get_tensor(m.ctx_w, name);
    if (t == nullptr) {
      continue;
    }
    size_t off = dataOffset + gguf_get_tensor_offset(gguf, i);
    size_t nbytes = ggml_nbytes(t);
    if (readBuf.size() < nbytes) {
      readBuf.resize(nbytes);
    }
#ifdef _WIN32
    int seekErr = _fseeki64(f, (int64_t)off, SEEK_SET);
#else
    int seekErr = fseeko(f, static_cast<off_t>(off), SEEK_SET);
#endif
    if (seekErr != 0 || std::fread(readBuf.data(), 1, nbytes, f) != nbytes) {
      QLOG_IF(
          Priority::ERROR,
          std::string("pi05LoadModel: failed to read tensor '") + name +
              "' at offset " + std::to_string(off));
      std::fclose(f);
      return false;
    }
    ggml_backend_tensor_set(t, readBuf.data(), 0, nbytes);
    nCopied++;
  }
  std::fclose(f);
  const char* bname = ggml_backend_name(m.backend);
  QLOG_IF(
      Priority::INFO,
      "pi05LoadModel: alloc+copy buffer ready, " + std::to_string(nCopied) +
          " tensors, backend='" + (bname != nullptr ? bname : "?") + "'");
  return true;
}

} // namespace

// pi05LoadModel — opens the GGUF, allocates backends, populates the
// model struct's tensor pointers. Throws std::runtime_error on any
// missing tensor or wrong architecture key.
static std::unique_ptr<Pi05ModelInternal> pi05LoadModel(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride = {}) {
  vla_backend_selection::loadBackendsOnce(backendsDir);
  auto m = std::make_unique<Pi05ModelInternal>();

  ggml_backend_dev_t cpuDev =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (cpuDev == nullptr) {
    throw std::runtime_error("pi05LoadModel: no CPU backend available");
  }
  m->backend_cpu = ggml_backend_dev_init(cpuDev, nullptr);
  if (m->backend_cpu == nullptr) {
    throw std::runtime_error("pi05LoadModel: failed to init CPU backend");
  }
  m->backend = m->backend_cpu;
  const char* cpuName = ggml_backend_name(m->backend_cpu);
  m->backend_name = cpuName != nullptr ? cpuName : "CPU";
  m->has_gpu = false;

  // Try to upgrade to a GPU device unless the caller forced CPU.
  // Under 'auto' a failure here is non-fatal — we keep the CPU backend
  // already wired above. Adreno GPUs are filtered out by
  // vla_backend_selection::pickBestGpuDevice() so older Snapdragon
  // devices fall through to CPU rather than crash on
  // ggml_backend_dev_init. Mirrors smolvla.cpp::try_init_gpu_backend.
  // An explicit `backend` family list is a request, not a hint. Landing on
  // CPU after one looks like success at 50x the latency (Jetson Orin 8GB,
  // weight cudaMalloc failed with NvMap error 12 and warmup went from 1 s to
  // 50 s per chunk), so every CPU fallback below throws instead when the
  // caller named a backend. 'auto', alone or in the list, keeps the fallback.
  // The refusal text comes from strictGpuRefusal, which owns the error-code
  // contract.
  using vla_backend_selection::StrictGpuFailure;
  using vla_backend_selection::strictGpuRefusal;
  const bool strictGpu =
      vla_backend_selection::backendOverrideIsStrict(backendOverride);
  if (!forceCpu) {
    ggml_backend_dev_t gpu =
        vla_backend_selection::pickBestGpuDevice(backendOverride);
    if (gpu != nullptr) {
      ggml_backend_t gpuBackend = ggml_backend_dev_init(gpu, nullptr);
      if (gpuBackend != nullptr) {
        m->backend = gpuBackend;
        m->has_gpu = true;
        const char* bname = ggml_backend_name(gpuBackend);
        const char* ddesc = ggml_backend_dev_description(gpu);
        m->backend_name = bname != nullptr ? bname : "gpu";
        QLOG_IF(
            Priority::INFO,
            std::string("pi05LoadModel: using GPU backend: ") +
                (bname != nullptr ? bname : "?") + " (" +
                (ddesc != nullptr ? ddesc : "?") + ")");
      } else if (strictGpu) {
        throw std::runtime_error(
            "pi05LoadModel: " +
            strictGpuRefusal(
                StrictGpuFailure::DeviceInitFailed, backendOverride));
      } else {
        QLOG_IF(
            Priority::WARNING,
            "pi05LoadModel: ggml_backend_dev_init returned null; "
            "staying on CPU");
      }
    } else if (strictGpu) {
      throw std::runtime_error(
          "pi05LoadModel: " +
          strictGpuRefusal(StrictGpuFailure::NoDevice, backendOverride));
    } else {
      QLOG_IF(Priority::INFO, "pi05LoadModel: no GPU device picked; using CPU");
    }
  } else {
    QLOG_IF(
        Priority::INFO,
        "pi05LoadModel: forceCpu=true — skipping GPU selection");
  }

  // GPU path: no_alloc=true so the GGUF loader doesn't mmap; we then
  // allocate a backend (device) buffer via pi05LoadWeightsAllocCopy
  // and read the weights into it. Required for GPU compute — without
  // it the scheduler would copy weights per-op every step.
  //
  // CPU path: no_alloc=false so gguf_init_from_file mmap's the file
  // and the tensors' `data` pointers point straight at the OS page
  // cache. Zero extra heap allocation, lazy paging, low resident
  // footprint. Critical for iOS pi05 — iPhone 16/17 have 8 GB RAM
  // and iOS jetsam kills foreground apps that hit ~3–4 GB resident.
  // The previous code path called pi05LoadWeightsAllocCopy
  // unconditionally, which allocated a CPU-heap buffer of ~4 GB
  // for the GGUF data even on CPU backend — that copy was tripping
  // the jetsam kill mid-load (confirmed via bare_console.log in run
  // 26285927725: app process died right after the sha256-verify
  // step, before any inference output).
  struct gguf_init_params gp{};
  gp.no_alloc = m->has_gpu;
  gp.ctx = &m->ctx_w;
  m->gguf = gguf_init_from_file(ggufPath.c_str(), gp);
  if (m->gguf == nullptr) {
    throw std::runtime_error(
        "pi05LoadModel: gguf_init_from_file failed for " + ggufPath);
  }

  const std::string arch = ggufGetStrOr(m->gguf, "general.architecture", "");
  if (arch != "pi05") {
    throw std::runtime_error(
        "pi05LoadModel: expected general.architecture=pi05, got '" + arch +
        "'");
  }

  // hparams (all keys per the converter's stamp_metadata).
  m->vision_image_size = ggufDimensionOr(m->gguf, "pi05.image_resolution", 224);
  m->vision_n_layers = ggufDimensionOr(m->gguf, "pi05.vision.num_layers", 27);
  m->vlm_n_layers = ggufDimensionOr(m->gguf, "pi05.vlm.num_layers", 18);
  m->vlm_hidden = ggufDimensionOr(m->gguf, "pi05.vlm.hidden_size", 2048);
  m->vlm_n_heads = ggufDimensionOr(m->gguf, "pi05.vlm.num_heads", 8);
  m->vlm_n_kv_heads = ggufDimensionOr(m->gguf, "pi05.vlm.num_kv_heads", 1);
  m->vlm_head_dim = ggufDimensionOr(m->gguf, "pi05.vlm.head_dim", 256);
  m->vlm_vocab_size = ggufDimensionOr(m->gguf, "pi05.vocab_size", 257152);
  m->expert_hidden = ggufDimensionOr(m->gguf, "pi05.expert.hidden_size", 1024);
  m->expert_n_layers = ggufDimensionOr(m->gguf, "pi05.expert.num_layers", 18);
  m->action_dim = ggufDimensionOr(m->gguf, "pi05.action_dim", 32);
  m->action_horizon = ggufDimensionOr(m->gguf, "pi05.action_horizon", 50);
  m->max_token_len = ggufDimensionOr(m->gguf, "pi05.max_token_len", 200);
  m->num_cameras = ggufDimensionOr(m->gguf, "pi05.num_cameras", 3);
  auto requireDimension = [&](const char* key, int expected) {
    if (ggufDimensionOr(m->gguf, key, expected) != expected) {
      throw std::runtime_error(
          std::string("pi05LoadModel: expected ") + key + " = " +
          std::to_string(expected));
    }
  };
  requireDimension("pi05.vision.patch_size", m->vision_patch_size);
  requireDimension("pi05.vision.embed_dim", m->vision_hidden);
  requireDimension("pi05.vision.num_heads", m->vision_n_heads);
  requireDimension("pi05.vision.head_out_dim", m->vision_proj_dim);
  requireDimension("pi05.vlm.hidden_size", m->vision_proj_dim);
  requireDimension("pi05.expert.hidden_size", m->cond_dim);
  requireDimension("pi05.expert.adarms_cond_dim", m->cond_dim);
  requireDimension("pi05.expert.num_heads", m->expert_n_heads);
  requireDimension("pi05.expert.num_kv_heads", m->expert_n_kv_heads);
  requireDimension("pi05.expert.head_dim", m->expert_head_dim);

  // Sanity-check hparams — reject zeros (division/scaling UB), unreasonable
  // upper bounds (OOM / integer overflow from crafted GGUFs), and
  // consistency constraints (head_dim compatibility, patch divisibility).
  if (m->vision_n_layers == 0 || m->vision_n_layers > 512 ||
      m->vlm_n_layers == 0 || m->vlm_n_layers > 512 ||
      m->expert_n_layers == 0 || m->expert_n_layers > 512 ||
      m->action_horizon == 0 || m->action_horizon > 1024 ||
      m->max_token_len == 0 || m->max_token_len > 8192 || m->num_cameras == 0 ||
      m->num_cameras > 16 || m->action_dim == 0 || m->action_dim > 512 ||
      m->vision_image_size == 0 || m->vision_image_size > 2048 ||
      m->expert_hidden == 0 || m->expert_hidden > 16384 || m->vlm_hidden == 0 ||
      m->vlm_n_heads == 0 || m->vlm_n_kv_heads == 0 || m->vlm_head_dim == 0 ||
      m->expert_n_heads == 0 || m->expert_n_kv_heads == 0 ||
      m->expert_head_dim == 0 || m->vlm_vocab_size == 0 ||
      m->vlm_vocab_size > 1048576 ||
      m->vision_image_size % m->vision_patch_size != 0 ||
      m->vlm_hidden % m->vlm_n_heads != 0 ||
      m->expert_hidden % m->expert_n_heads != 0) {
    throw std::runtime_error(
        "pi05LoadModel: one or more GGUF hparams are out of expected range");
  }
  m->vision_n_patches = (m->vision_image_size / m->vision_patch_size) *
                        (m->vision_image_size / m->vision_patch_size);

  // The ODE loop indexes k_cache (sized vlm_n_layers) with expert_n_layers.
  // Both are 18 for pi05_base; reject any checkpoint where they differ.
  if (m->vlm_n_layers != m->expert_n_layers) {
    throw std::runtime_error(
        "pi05LoadModel: vlm_n_layers (" + std::to_string(m->vlm_n_layers) +
        ") != expert_n_layers (" + std::to_string(m->expert_n_layers) +
        "); this implementation requires them to match");
  }

  // VLM prefill K/V cache is copied into expert-sized KV tensors. Reject
  // mismatched geometry to prevent buffer overflows.
  if (m->vlm_head_dim != m->expert_head_dim ||
      m->vlm_n_kv_heads != m->expert_n_kv_heads) {
    throw std::runtime_error(
        "pi05LoadModel: VLM/expert KV geometry mismatch (vlm_head_dim=" +
        std::to_string(m->vlm_head_dim) +
        " expert_head_dim=" + std::to_string(m->expert_head_dim) +
        " vlm_n_kv_heads=" + std::to_string(m->vlm_n_kv_heads) +
        " expert_n_kv_heads=" + std::to_string(m->expert_n_kv_heads) + ")");
  }

  // The unified F16 KV cache writes the VLM prefix slice into the
  // [0:prefix_len] head of each per-layer buffer assuming MQA — a single
  // K/V head, so the prefix is contiguous at offset 0 with no per-head
  // stride. A checkpoint with n_kv_heads > 1 would silently corrupt the
  // layout (prefix bytes landing across head boundaries) and read past the
  // intended region. The prefix is produced from `vlm_n_kv_heads` (perLayerKv)
  // and consumed by the expert buffer sized for `expert_n_kv_heads`, so BOTH
  // must be 1. The geometry check above already ties them together, but assert
  // each explicitly so the MQA invariant is local and survives reordering.
  if (m->expert_n_kv_heads != 1 || m->vlm_n_kv_heads != 1) {
    throw std::runtime_error(
        "pi05LoadModel: unified KV cache requires MQA (n_kv_heads==1), got "
        "vlm_n_kv_heads=" +
        std::to_string(m->vlm_n_kv_heads) +
        " expert_n_kv_heads=" + std::to_string(m->expert_n_kv_heads));
  }

  const std::string weightError =
      strictGpu ? "pi05LoadModel: " + strictGpuRefusal(
                                          StrictGpuFailure::WeightLoadFailed,
                                          backendOverride,
                                          m->backend_name)
                : "pi05LoadModel";
  auto bindWeights = [&] {
    const GgufWeights mustGet{m->ctx_w, weightError};
    const int patch = m->vision_patch_size;
    const int vision = m->vision_hidden;
    const int vlm = m->vlm_hidden;
    const int expert = m->expert_hidden;
    const int64_t query = int64_t{m->vlm_n_heads} * m->vlm_head_dim;
    const int64_t expertQuery = int64_t{m->expert_n_heads} * m->expert_head_dim;
    const int kv = m->vlm_head_dim; // one shared KV head
    const int modulation = 3 * expert;
    const int visionMlp = ggufDimensionOr(m->gguf, "pi05.vision.mlp_dim", 4304);
    const int vlmMlp = ggufDimensionOr(m->gguf, "pi05.vlm.mlp_dim", 16384);
    const int expertMlp = ggufDimensionOr(m->gguf, "pi05.expert.mlp_dim", 4096);

    // Vision
    m->vision_patch_embed_w =
        mustGet("vision.patch_embed.weight", patch, patch, 3, vision);
    m->vision_patch_embed_b = mustGet("vision.patch_embed.bias", vision);
    m->vision_pos_embed =
        mustGet("vision.pos_embed", vision, m->vision_n_patches);
    m->vision_post_ln_w = mustGet("vision.post_ln.weight", vision);
    m->vision_post_ln_b = mustGet("vision.post_ln.bias", vision);
    m->vision_head_w = mustGet("vision.head.weight", vision, vlm);
    m->vision_head_b = mustGet("vision.head.bias", vlm);
    m->vision_blocks.resize(m->vision_n_layers);
    for (int i = 0; i < m->vision_n_layers; ++i) {
      const std::string b = "vision.blk." + std::to_string(i);
      auto& bw = m->vision_blocks[i];
      bw.ln1_w = mustGet(b + ".ln1.weight", vision);
      bw.ln1_b = mustGet(b + ".ln1.bias", vision);
      bw.attn_q_w = mustGet(b + ".attn_q.weight", vision, vision);
      bw.attn_q_b = mustGet(b + ".attn_q.bias", vision);
      bw.attn_k_w = mustGet(b + ".attn_k.weight", vision, vision);
      bw.attn_k_b = mustGet(b + ".attn_k.bias", vision);
      bw.attn_v_w = mustGet(b + ".attn_v.weight", vision, vision);
      bw.attn_v_b = mustGet(b + ".attn_v.bias", vision);
      bw.attn_out_w = mustGet(b + ".attn_out.weight", vision, vision);
      bw.attn_out_b = mustGet(b + ".attn_out.bias", vision);
      bw.ln2_w = mustGet(b + ".ln2.weight", vision);
      bw.ln2_b = mustGet(b + ".ln2.bias", vision);
      bw.fc1_w = mustGet(b + ".fc1.weight", vision, visionMlp);
      bw.fc1_b = mustGet(b + ".fc1.bias", visionMlp);
      bw.fc2_w = mustGet(b + ".fc2.weight", visionMlp, vision);
      bw.fc2_b = mustGet(b + ".fc2.bias", vision);
    }

    // VLM
    m->vlm_embed_tokens = mustGet("vlm.embed_tokens", vlm, m->vlm_vocab_size);
    m->vlm_final_norm_w = mustGet("vlm.final_norm.scale", vlm);
    m->vlm_blocks.resize(m->vlm_n_layers);
    for (int i = 0; i < m->vlm_n_layers; ++i) {
      const std::string b = "vlm.blk." + std::to_string(i);
      auto& bw = m->vlm_blocks[i];
      bw.pre_attn_norm_scale = mustGet(b + ".pre_attn_norm.scale", vlm);
      bw.attn_q_w = mustGet(b + ".attn.q.weight", vlm, query);
      bw.attn_k_w = mustGet(b + ".attn.k.weight", vlm, kv);
      bw.attn_v_w = mustGet(b + ".attn.v.weight", vlm, kv);
      bw.attn_o_w = mustGet(b + ".attn.o.weight", query, vlm);
      bw.pre_ffw_norm_scale = mustGet(b + ".pre_ffw_norm.scale", vlm);
      bw.mlp_gate_w = mustGet(b + ".mlp.gate.weight", vlm, vlmMlp);
      bw.mlp_up_w = mustGet(b + ".mlp.up.weight", vlm, vlmMlp);
      bw.mlp_down_w = mustGet(b + ".mlp.down.weight", vlmMlp, vlm);
    }

    // Expert
    m->expert_final_norm_ada_w =
        mustGet("expert.final_norm.ada.weight", expert, modulation);
    m->expert_final_norm_ada_b =
        mustGet("expert.final_norm.ada.bias", modulation);
    m->expert_blocks.resize(m->expert_n_layers);
    for (int i = 0; i < m->expert_n_layers; ++i) {
      const std::string b = "expert.blk." + std::to_string(i);
      auto& bw = m->expert_blocks[i];
      bw.pre_attn_ada_w =
          mustGet(b + ".pre_attn_norm.ada.weight", expert, modulation);
      bw.pre_attn_ada_b = mustGet(b + ".pre_attn_norm.ada.bias", modulation);
      bw.pre_ffw_ada_w =
          mustGet(b + ".pre_ffw_norm.ada.weight", expert, modulation);
      bw.pre_ffw_ada_b = mustGet(b + ".pre_ffw_norm.ada.bias", modulation);
      bw.attn_q_w = mustGet(b + ".attn.q.weight", expert, expertQuery);
      bw.attn_k_w = mustGet(b + ".attn.k.weight", expert, kv);
      bw.attn_v_w = mustGet(b + ".attn.v.weight", expert, kv);
      bw.attn_o_w = mustGet(b + ".attn.o.weight", expertQuery, expert);
      bw.mlp_gate_w = mustGet(b + ".mlp.gate.weight", expert, expertMlp);
      bw.mlp_up_w = mustGet(b + ".mlp.up.weight", expert, expertMlp);
      bw.mlp_down_w = mustGet(b + ".mlp.down.weight", expertMlp, expert);
    }

    // Projections
    m->action_in_w = mustGet("proj.action_in.weight", m->action_dim, expert);
    m->action_in_b = mustGet("proj.action_in.bias", expert);
    m->action_out_w = mustGet("proj.action_out.weight", expert, m->action_dim);
    m->action_out_b = mustGet("proj.action_out.bias", m->action_dim);
    m->time_mlp_in_w = mustGet("proj.time_mlp_in.weight", expert, expert);
    m->time_mlp_in_b = mustGet("proj.time_mlp_in.bias", expert);
    m->time_mlp_out_w = mustGet("proj.time_mlp_out.weight", expert, expert);
    m->time_mlp_out_b = mustGet("proj.time_mlp_out.bias", expert);
  };
  bindWeights();

  // GPU only: allocate a backend buffer and copy the GGUF data into
  // it. Required for GPU compute — without it the tensors' `data`
  // pointers stay NULL (no_alloc=true) and graph_compute segfaults
  // the moment a kernel tries to read a weight. (skipping smolvla's
  // mmap+host_ptr fast path; that's a follow-up optimisation.)
  //
  // CPU only: NO buffer copy. `data` pointers are already valid from
  // the mmap path (no_alloc=false above). Allocating + copying here
  // would double the resident footprint and trip iOS jetsam on 8 GB
  // iPhones (see comment on `gp.no_alloc = m->has_gpu` above).
  if (m->has_gpu) {
    ggml_backend_buffer_type_t buft =
        ggml_backend_get_default_buffer_type(m->backend);
    const size_t dataOffset = gguf_get_data_offset(m->gguf);
    const int64_t nTensorsInGguf = gguf_get_n_tensors(m->gguf);
    if (!pi05LoadWeightsAllocCopy(
            *m, ggufPath.c_str(), m->gguf, buft, dataOffset, nTensorsInGguf)) {
      if (strictGpu) {
        // ~Pi05ModelInternal frees the GPU backend, gguf and ctx_w.
        throw std::runtime_error(weightError);
      }
      QLOG_IF(
          Priority::WARNING,
          "pi05LoadModel: GPU weight alloc failed — falling back to CPU");
      ggml_backend_free(m->backend);
      m->backend = m->backend_cpu;
      m->has_gpu = false;
      const char* cpuName = ggml_backend_name(m->backend_cpu);
      m->backend_name = cpuName != nullptr ? cpuName : "CPU";
      // Reopen GGUF with no_alloc=false so tensor data is mmap'd.
      gguf_free(m->gguf);
      ggml_free(m->ctx_w);
      m->ctx_w = nullptr;
      m->gguf = nullptr;
      struct gguf_init_params gp2{};
      gp2.no_alloc = false;
      gp2.ctx = &m->ctx_w;
      m->gguf = gguf_init_from_file(ggufPath.c_str(), gp2);
      if (m->gguf == nullptr) {
        throw std::runtime_error(
            "pi05LoadModel: gguf re-open for CPU fallback failed");
      }
      bindWeights();
    }
  }

  return m;
}

// pi05Inference — composes M3.1 (vision per cam) + M3.4 (embedder)
// + M3.6 (VLM prefill with KV taps) + M3.12 (ODE loop) into a single
// pass. Returns true on success.
static bool pi05Inference(
    Pi05ModelInternal& m, const float** images, int nImages,
    const int32_t* langTokens, const bool* langMask, int langLen,
    const float* noise, float* actionsOut, int* nActionsOut,
    VlaTimingGeneric* timingOut) {
  if (actionsOut == nullptr || nActionsOut == nullptr) {
    return false;
  }
  if (images == nullptr || langTokens == nullptr || langMask == nullptr) {
    return false;
  }
  if (noise == nullptr) {
    return false;
  }
  const auto tStart = std::chrono::steady_clock::now();
  if (nImages < 1 || nImages > m.num_cameras) {
    return false;
  }
  for (int i = 0; i < nImages; ++i) {
    if (images[i] == nullptr) {
      return false;
    }
  }
  if (langLen != m.max_token_len) {
    return false;
  }
  for (int i = 0; i < langLen; ++i) {
    if (langTokens[i] < 0 || langTokens[i] >= m.vlm_vocab_size) {
      return false;
    }
  }
  // Find leading-contiguous valid range; reject holes.
  int validLang = 0;
  while (validLang < langLen && langMask[validLang]) {
    ++validLang;
  }
  for (int i = validLang; i < langLen; ++i) {
    if (langMask[i]) {
      return false;
    }
  }
  const int prefixLen = nImages * m.vision_n_patches + validLang;

  // ── Vision tower per camera ────────────────────────────────────────
  const auto tVisStart = std::chrono::steady_clock::now();
  const int h = m.vision_image_size;
  const size_t perImageOut =
      static_cast<size_t>(m.vision_n_patches) * m.vision_proj_dim;
  std::vector<std::vector<float>> imageFeatures(nImages);
  const size_t imgFloats = static_cast<size_t>(3) * h * h;

  // P5: construct vision tower weight struct once (all fields are immutable
  // pointers into the model's weight context).
  Pi05VisionTowerWeights tw{};
  tw.patch_embed_w = m.vision_patch_embed_w;
  tw.patch_embed_b = m.vision_patch_embed_b;
  tw.pos_embed = m.vision_pos_embed;
  tw.blocks = m.vision_blocks;
  tw.post_ln_w = m.vision_post_ln_w;
  tw.post_ln_b = m.vision_post_ln_b;
  tw.head_w = m.vision_head_w;
  tw.head_b = m.vision_head_b;

  // All cameras run the identical SigLIP tower over independent images, so
  // we stack them on the conv's batch (N) axis and run ONE batched pass.
  // Each (head, image) attention is independent in ggml's high dims, so no
  // cross-image masking is needed and the result is numerically identical to
  // N separate passes — but the matmuls run at full GPU occupancy (e.g.
  // 768 patches at once) instead of N tiny back-to-back launches.
  {
    Pi05StagedGuard vg;
    vg.sg = pi05BuildStaged(size_t{32} * 1024 * 1024, 8192);
    if (vg.sg.ctx == nullptr) {
      return false;
    }
    struct ggml_tensor* pixels =
        ggml_new_tensor_4d(vg.sg.ctx, GGML_TYPE_F32, h, h, 3, nImages);
    ggml_set_input(pixels);
    // The per-camera loop below writes nImages slots of imgFloats each into
    // `pixels`. That equals the tensor's capacity by construction here, but
    // assert it so a future divergence between nImages and the batch (N) dim
    // can't silently overrun the buffer during the uploads.
    if (static_cast<size_t>(nImages) * imgFloats * sizeof(float) !=
        ggml_nbytes(pixels)) {
      return false;
    }

    auto outs = pi05BuildSiglipTowerGraph(
        vg.sg.ctx,
        pixels,
        tw,
        m.vision_n_patches,
        m.vision_hidden,
        m.vision_proj_dim,
        m.vision_n_heads,
        m.vision_patch_size,
        m.vision_layer_norm_eps);
    if (outs.head_out == nullptr) {
      return false;
    }
    ggml_set_output(outs.head_out);
    ggml_build_forward_expand(vg.sg.gf, outs.head_out);

    // Vision tower has Conv2d in patch embed — that's the op that may
    // need to fall back to CPU on some GPU backends (Adreno OpenCL,
    // older Vulkan). The scheduler routes Conv2d to CPU if the GPU
    // doesn't support it; rest of the SigLIP tower stays on GPU.
    const bool ok = m.has_gpu
                        ? pi05AllocStagedSched(vg.sg, m.backend, m.backend_cpu)
                        : pi05AllocStagedSimple(vg.sg, m.backend_cpu);
    if (!ok) {
      return false;
    }
    // Upload every camera's CHW pixels into its slot on the batch axis.
    for (int cam = 0; cam < nImages; ++cam) {
      ggml_backend_tensor_set(
          pixels,
          images[cam],
          static_cast<size_t>(cam) * imgFloats * sizeof(float),
          imgFloats * sizeof(float));
    }
    if (!pi05ComputeStaged(vg.sg, m.backend)) {
      return false;
    }
    // head_out is (proj_dim, n_patches, nImages) contiguous → camera `cam`
    // occupies the [cam*perImageOut, (cam+1)*perImageOut) slice, which is
    // exactly the per-camera (n_patches, proj_dim) layout the prefix expects.
    for (int cam = 0; cam < nImages; ++cam) {
      imageFeatures[cam].resize(perImageOut);
      ggml_backend_tensor_get(
          outs.head_out,
          imageFeatures[cam].data(),
          static_cast<size_t>(cam) * perImageOut * sizeof(float),
          perImageOut * sizeof(float));
    }
  }
  const auto tVisEnd = std::chrono::steady_clock::now();

  // ── Language embedding (valid tokens only) ─────────────────────────
  std::vector<float> langEmbeds(static_cast<size_t>(validLang) * m.vlm_hidden);
  {
    Pi05StagedGuard eg;
    eg.sg = pi05BuildStaged(size_t{32} * 1024 * 1024, GGML_DEFAULT_GRAPH_SIZE);
    if (eg.sg.ctx == nullptr) {
      return false;
    }
    struct ggml_tensor* tok =
        ggml_new_tensor_1d(eg.sg.ctx, GGML_TYPE_I32, validLang);
    struct ggml_tensor* emb = pi05BuildVlmEmbedGraph(
        eg.sg.ctx, tok, m.vlm_embed_tokens, m.vlm_hidden);
    if (emb == nullptr) {
      return false;
    }
    ggml_build_forward_expand(eg.sg.gf, emb);
    const bool ok = m.has_gpu
                        ? pi05AllocStagedSched(eg.sg, m.backend, m.backend_cpu)
                        : pi05AllocStagedSimple(eg.sg, m.backend_cpu);
    if (!ok) {
      return false;
    }
    ggml_backend_tensor_set(
        tok, langTokens, 0, static_cast<size_t>(validLang) * sizeof(int32_t));
    if (!pi05ComputeStaged(eg.sg, m.backend)) {
      return false;
    }
    ggml_backend_tensor_get(
        emb, langEmbeds.data(), 0, langEmbeds.size() * sizeof(float));
  }

  // ── Concat prefix (images + lang) ──────────────────────────────────
  std::vector<float> prefix(static_cast<size_t>(prefixLen) * m.vlm_hidden);
  {
    size_t off = 0;
    for (int cam = 0; cam < nImages; ++cam) {
      std::memcpy(
          prefix.data() + off,
          imageFeatures[cam].data(),
          imageFeatures[cam].size() * sizeof(float));
      off += imageFeatures[cam].size();
    }
    std::memcpy(
        prefix.data() + off,
        langEmbeds.data(),
        langEmbeds.size() * sizeof(float));
  }

  // ── VLM prefill with K/V taps ──────────────────────────────────────
  const auto tPrefillStart = std::chrono::steady_clock::now();
  const size_t perLayerKv =
      static_cast<size_t>(m.vlm_head_dim) * prefixLen * m.vlm_n_kv_heads;
  // Flat F16 buffers — taps are cached as F16 (see VLM block) for the
  // unified F16 KV cache the ODE expert flash-attends over.
  std::vector<ggml_fp16_t> kCache(
      static_cast<size_t>(m.vlm_n_layers) * perLayerKv);
  std::vector<ggml_fp16_t> vCache(
      static_cast<size_t>(m.vlm_n_layers) * perLayerKv);
  {
    Pi05StagedGuard pg;
    pg.sg = pi05BuildStaged(size_t{64} * 1024 * 1024, 65536);
    if (pg.sg.ctx == nullptr) {
      return false;
    }
    struct ggml_tensor* x =
        ggml_new_tensor_2d(pg.sg.ctx, GGML_TYPE_F32, m.vlm_hidden, prefixLen);
    struct ggml_tensor* pos =
        ggml_new_tensor_1d(pg.sg.ctx, GGML_TYPE_I32, prefixLen);

    std::vector<struct ggml_tensor*> outKeys;
    std::vector<struct ggml_tensor*> outValues;
    struct ggml_tensor* finalOut = pi05BuildVlmPrefillGraph(
        pg.sg.ctx,
        x,
        pos,
        /*attn_mask=*/nullptr,
        m.vlm_blocks,
        m.vlm_final_norm_w,
        m.vlm_hidden,
        m.vlm_n_heads,
        m.vlm_n_kv_heads,
        m.vlm_head_dim,
        prefixLen,
        m.rms_norm_eps,
        m.rope_freq_base,
        &outKeys,
        &outValues);
    if (finalOut == nullptr) {
      return false;
    }
    ggml_build_forward_expand(pg.sg.gf, finalOut);
    for (auto* kT : outKeys) {
      ggml_build_forward_expand(pg.sg.gf, kT);
    }
    for (auto* vT : outValues) {
      ggml_build_forward_expand(pg.sg.gf, vT);
    }
    const bool ok = m.has_gpu
                        ? pi05AllocStagedSched(pg.sg, m.backend, m.backend_cpu)
                        : pi05AllocStagedSimple(pg.sg, m.backend_cpu);
    if (!ok) {
      return false;
    }
    std::vector<int32_t> posData(prefixLen);
    for (int i = 0; i < prefixLen; ++i) {
      posData[i] = i;
    }
    ggml_backend_tensor_set(x, prefix.data(), 0, prefix.size() * sizeof(float));
    ggml_backend_tensor_set(
        pos, posData.data(), 0, posData.size() * sizeof(int32_t));
    if (!pi05ComputeStaged(pg.sg, m.backend)) {
      return false;
    }
    for (int l = 0; l < m.vlm_n_layers; ++l) {
      ggml_backend_tensor_get(
          outKeys[l],
          kCache.data() + static_cast<size_t>(l) * perLayerKv,
          0,
          perLayerKv * sizeof(ggml_fp16_t));
      ggml_backend_tensor_get(
          outValues[l],
          vCache.data() + static_cast<size_t>(l) * perLayerKv,
          0,
          perLayerKv * sizeof(ggml_fp16_t));
    }
  }
  const auto tPrefillEnd = std::chrono::steady_clock::now();

  // ── ODE loop (10 steps) ────────────────────────────────────────────
  // The expert graph topology, the cached VLM K/V, and the action positions
  // are identical across all N steps — only xT (the evolving action latent)
  // and the time-conditioning sincos change. So we build the graph + the
  // multi-backend scheduler ONCE, upload the constant inputs (K/V, positions)
  // ONCE, and per step only re-set the two changing inputs and recompute.
  // This removes the per-step scheduler creation + full K/V re-upload that
  // previously dominated the loop's non-compute time (math is identical, so
  // accuracy is unchanged). After the first compute allocates the graph, the
  // scheduler keeps is_alloc=true, so subsequent computes skip the re-split
  // and re-allocation; ggml_set_input keeps the constant K/V buffers pinned.
  const auto tOdeStart = std::chrono::steady_clock::now();
  const int nSteps = m.n_inference_steps;
  const float dt = -1.0f / nSteps;
  std::vector<float> xT(static_cast<size_t>(m.action_horizon) * m.action_dim);
  std::memcpy(xT.data(), noise, xT.size() * sizeof(float));
  std::vector<int32_t> actPosData(m.action_horizon);
  for (int i = 0; i < m.action_horizon; ++i) {
    actPosData[i] = prefixLen + i;
  }
  std::vector<float> xNextBuf(xT.size());

  // ── Batched adaRMSNorm conditioning precompute ─────────────────────
  // The per-layer adaRMSNorm modulations (scale/shift/gate) are a function
  // of the diffusion timestep ONLY (cond = TimeMLP(sincos(t))), not of the
  // evolving action latent. Computing them inside the ODE step graph meant
  // ~3·18·N batch-1 gemvs (one weight read each). Instead we compute the
  // TimeMLP + every site's ada-projection ONCE for all N steps as batched
  // (n=N) matmuls — each weight is read once instead of N times — and feed
  // the right column per step. Math is identical → accuracy unchanged.
  const int nBlocks = m.expert_n_layers;
  const int modDim = static_cast<int>(m.expert_final_norm_ada_w->ne[1]);
  std::vector<float> modPreAttnAll(
      static_cast<size_t>(nBlocks) * modDim * nSteps);
  std::vector<float> modPreFfwAll(
      static_cast<size_t>(nBlocks) * modDim * nSteps);
  std::vector<float> modFinalAll(static_cast<size_t>(modDim) * nSteps);
  {
    std::vector<float> sincosAll(static_cast<size_t>(m.cond_dim) * nSteps);
    for (int s = 0; s < nSteps; ++s) {
      pi05ComputeTimeSincos(
          1.0f + s * dt, m.cond_dim, m.min_period, m.max_period,
          sincosAll.data() + static_cast<size_t>(s) * m.cond_dim);
    }
    Pi05StagedGuard pc;
    pc.sg = pi05BuildStaged(size_t{64} * 1024 * 1024, 8192);
    if (pc.sg.ctx == nullptr) {
      return false;
    }
    struct ggml_tensor* sincosAllT =
        ggml_new_tensor_2d(pc.sg.ctx, GGML_TYPE_F32, m.cond_dim, nSteps);
    ggml_set_input(sincosAllT);
    struct ggml_tensor* condsAll = pi05BuildTimeMlpGraph(
        pc.sg.ctx, sincosAllT, m.time_mlp_in_w, m.time_mlp_in_b,
        m.time_mlp_out_w, m.time_mlp_out_b);
    if (condsAll == nullptr) {
      return false;
    }
    std::vector<struct ggml_tensor*> mA(nBlocks), mF(nBlocks);
    for (int l = 0; l < nBlocks; ++l) {
      mA[l] = pi05Linear(
          pc.sg.ctx, condsAll, m.expert_blocks[l].pre_attn_ada_w,
          m.expert_blocks[l].pre_attn_ada_b);
      mF[l] = pi05Linear(
          pc.sg.ctx, condsAll, m.expert_blocks[l].pre_ffw_ada_w,
          m.expert_blocks[l].pre_ffw_ada_b);
      ggml_set_output(mA[l]);
      ggml_set_output(mF[l]);
      ggml_build_forward_expand(pc.sg.gf, mA[l]);
      ggml_build_forward_expand(pc.sg.gf, mF[l]);
    }
    struct ggml_tensor* mFin = pi05Linear(
        pc.sg.ctx, condsAll, m.expert_final_norm_ada_w,
        m.expert_final_norm_ada_b);
    ggml_set_output(mFin);
    ggml_build_forward_expand(pc.sg.gf, mFin);
    // Every op here (TimeMLP + ada projections) runs on the GPU, so use the
    // lightweight single-backend gallocr instead of the multi-backend
    // scheduler — it skips the ~14ms ggml_backend_sched_new setup.
    const bool ok =
        pi05AllocStagedSimple(pc.sg, m.has_gpu ? m.backend : m.backend_cpu);
    if (!ok) {
      return false;
    }
    ggml_backend_tensor_set(
        sincosAllT, sincosAll.data(), 0, sincosAll.size() * sizeof(float));
    if (!pi05ComputeStaged(pc.sg, m.backend)) {
      return false;
    }
    const size_t perSite = static_cast<size_t>(modDim) * nSteps;
    for (int l = 0; l < nBlocks; ++l) {
      ggml_backend_tensor_get(
          mA[l], modPreAttnAll.data() + static_cast<size_t>(l) * perSite, 0,
          perSite * sizeof(float));
      ggml_backend_tensor_get(
          mF[l], modPreFfwAll.data() + static_cast<size_t>(l) * perSite, 0,
          perSite * sizeof(float));
    }
    ggml_backend_tensor_get(
        mFin, modFinalAll.data(), 0, perSite * sizeof(float));
    // Fold the adaRMSNorm `+1` into the scale half of each modulation column
    // (scale occupies the first expert_hidden of each modDim block) so the
    // apply becomes a single fusable rms_norm*scale+shift. modDim layout per
    // column is [scale | shift | gate], each `expert_hidden` wide.
    const int eh = m.expert_hidden;
    auto addOneToScale = [&](std::vector<float>& buf, int nSites) {
      for (int site = 0; site < nSites; ++site) {
        for (int s = 0; s < nSteps; ++s) {
          float* col = buf.data() + static_cast<size_t>(site) * perSite +
                       static_cast<size_t>(s) * modDim;
          for (int i = 0; i < eh; ++i) col[i] += 1.0f;
        }
      }
    };
    addOneToScale(modPreAttnAll, nBlocks);
    addOneToScale(modPreFfwAll, nBlocks);
    addOneToScale(modFinalAll, 1);
  }

  // ── Unified F16 KV cache (llama.cpp-style) ─────────────────────────
  // One persistent F16 buffer per layer, ne=[head_dim, prefix+action,
  // n_kv_heads], allocated outside the per-step graph (like weights). The
  // prefix slice is written ONCE from the VLM prefill below; each ODE step
  // writes its fresh action K/V into the tail slice in-graph (see the expert
  // block). Avoids the F32-only HIP concat, halves attention KV bandwidth,
  // and never re-touches the prefix. RAII guard frees the buffer on all exits.
  //
  // Declared BEFORE `og` on purpose: the per-step graph/scheduler in `og`
  // reference these buffers as leaf tensors, and guards destruct in reverse
  // declaration order — so `kvg` must be declared first to outlive `og` and
  // its graph, avoiding a use-after-free at teardown.
  const int jointLen = prefixLen + m.action_horizon;
  ggml_backend_t kvBackend = m.has_gpu ? m.backend : m.backend_cpu;
  struct Pi05KvBufGuard {
    ggml_backend_buffer_t buf = nullptr;
    struct ggml_context* ctx = nullptr;
    ~Pi05KvBufGuard() {
      if (buf) ggml_backend_buffer_free(buf);
      if (ctx) ggml_free(ctx);
    }
  } kvg;
  {
    struct ggml_init_params kvParams{
        ggml_tensor_overhead() *
            (static_cast<size_t>(2) * m.expert_n_layers + 8),
        nullptr, /*no_alloc=*/true};
    kvg.ctx = ggml_init(kvParams);
    if (kvg.ctx == nullptr) {
      return false;
    }
  }
  std::vector<struct ggml_tensor*> kBufs(m.expert_n_layers);
  std::vector<struct ggml_tensor*> vBufs(m.expert_n_layers);
  for (int l = 0; l < m.expert_n_layers; ++l) {
    kBufs[l] = ggml_new_tensor_3d(
        kvg.ctx, GGML_TYPE_F16, m.expert_head_dim, jointLen,
        m.expert_n_kv_heads);
    vBufs[l] = ggml_new_tensor_3d(
        kvg.ctx, GGML_TYPE_F16, m.expert_head_dim, jointLen,
        m.expert_n_kv_heads);
  }
  kvg.buf = ggml_backend_alloc_ctx_tensors(kvg.ctx, kvBackend);
  if (kvg.buf == nullptr) {
    return false;
  }
  // Write the prefix slice once (F16). MQA (n_kv_heads=1) → contiguous at 0.
  for (int l = 0; l < m.expert_n_layers; ++l) {
    ggml_backend_tensor_set(
        kBufs[l], kCache.data() + static_cast<size_t>(l) * perLayerKv, 0,
        perLayerKv * sizeof(ggml_fp16_t));
    ggml_backend_tensor_set(
        vBufs[l], vCache.data() + static_cast<size_t>(l) * perLayerKv, 0,
        perLayerKv * sizeof(ggml_fp16_t));
  }

  Pi05StagedGuard og;
  og.sg = pi05BuildStaged(size_t{96} * 1024 * 1024, 32768);
  if (og.sg.ctx == nullptr) {
    return false;
  }
  struct ggml_tensor* xTT = ggml_new_tensor_2d(
      og.sg.ctx, GGML_TYPE_F32, m.action_dim, m.action_horizon);
  struct ggml_tensor* actPosT =
      ggml_new_tensor_1d(og.sg.ctx, GGML_TYPE_I32, m.action_horizon);
  ggml_set_input(xTT);
  ggml_set_input(actPosT);
  // Per-step adaRMSNorm modulation inputs (sliced from the batched precompute).
  std::vector<struct ggml_tensor*> modPreAttnT(nBlocks);
  std::vector<struct ggml_tensor*> modPreFfwT(nBlocks);
  for (int l = 0; l < nBlocks; ++l) {
    modPreAttnT[l] = ggml_new_tensor_1d(og.sg.ctx, GGML_TYPE_F32, modDim);
    modPreFfwT[l] = ggml_new_tensor_1d(og.sg.ctx, GGML_TYPE_F32, modDim);
    ggml_set_input(modPreAttnT[l]);
    ggml_set_input(modPreFfwT[l]);
  }
  struct ggml_tensor* modFinalT =
      ggml_new_tensor_1d(og.sg.ctx, GGML_TYPE_F32, modDim);
  ggml_set_input(modFinalT);

  struct ggml_tensor* xExpT = ggml_mul_mat(og.sg.ctx, m.action_in_w, xTT);
  xExpT = ggml_add(
      og.sg.ctx, xExpT, ggml_cast(og.sg.ctx, m.action_in_b, GGML_TYPE_F32));

  std::vector<struct ggml_tensor*> kvWrites;
  auto outs = pi05BuildExpertOdeStepGraph(
      og.sg.ctx,
      xExpT,
      actPosT,
      kBufs,
      vBufs,
      modPreAttnT,
      modPreFfwT,
      modFinalT,
      kvWrites,
      m.expert_blocks,
      m.action_out_w,
      m.action_out_b,
      m.expert_hidden,
      m.expert_n_heads,
      m.expert_n_kv_heads,
      m.expert_head_dim,
      prefixLen,
      m.action_horizon,
      m.rms_norm_eps,
      m.rope_freq_base);
  if (outs.v_t == nullptr) {
    return false;
  }
  struct ggml_tensor* xNext =
      pi05BuildEulerStepGraph(og.sg.ctx, xTT, outs.v_t, dt);
  ggml_set_output(xNext);
  // Expand the action-K/V writes FIRST so each block's copy node is inserted
  // before that block's flash-attention read (which is pulled in by the next
  // block's copy / the final output). This guarantees the tail slice is
  // written before it is attended over, every step.
  for (struct ggml_tensor* w : kvWrites) {
    ggml_build_forward_expand(og.sg.gf, w);
  }
  ggml_build_forward_expand(og.sg.gf, xNext);

  const bool odeOk = m.has_gpu
                         ? pi05AllocStagedSched(og.sg, m.backend, m.backend_cpu)
                         : pi05AllocStagedSimple(og.sg, m.backend_cpu);
  if (!odeOk) {
    return false;
  }
  // Upload the step-invariant action positions once. The cached prefix K/V
  // already lives in the persistent unified buffer (written above); only the
  // action tail is written in-graph each step.
  ggml_backend_tensor_set(
      actPosT, actPosData.data(), 0, actPosData.size() * sizeof(int32_t));

  const size_t perSite = static_cast<size_t>(modDim) * nSteps;
  for (int step = 0; step < nSteps; ++step) {
    ggml_backend_tensor_set(xTT, xT.data(), 0, xT.size() * sizeof(float));
    // Feed this step's precomputed modulations (column `step` of each site).
    const size_t col = static_cast<size_t>(step) * modDim;
    for (int l = 0; l < nBlocks; ++l) {
      ggml_backend_tensor_set(
          modPreAttnT[l],
          modPreAttnAll.data() + static_cast<size_t>(l) * perSite + col, 0,
          static_cast<size_t>(modDim) * sizeof(float));
      ggml_backend_tensor_set(
          modPreFfwT[l],
          modPreFfwAll.data() + static_cast<size_t>(l) * perSite + col, 0,
          static_cast<size_t>(modDim) * sizeof(float));
    }
    ggml_backend_tensor_set(
        modFinalT, modFinalAll.data() + col, 0,
        static_cast<size_t>(modDim) * sizeof(float));
    // GPU (multi-backend scheduler) pins graph inputs in dedicated split
    // buffers, so action positions uploaded once above survive every
    // recompute. The CPU-only gallocr path packs inputs alongside reused
    // intermediates, so re-set the step-invariant action positions each step.
    // (The unified KV buffer is external/persistent on both paths, so its
    // prefix slice is never clobbered and needs no re-upload.)
    if (!m.has_gpu) {
      ggml_backend_tensor_set(
          actPosT, actPosData.data(), 0, actPosData.size() * sizeof(int32_t));
    }
    if (!pi05ComputeStaged(og.sg, m.backend)) {
      return false;
    }
    ggml_backend_tensor_get(
        xNext, xNextBuf.data(), 0, xNextBuf.size() * sizeof(float));
    std::swap(xT, xNextBuf);
  }
  const auto tOdeEnd = std::chrono::steady_clock::now();

  std::memcpy(actionsOut, xT.data(), xT.size() * sizeof(float));
  *nActionsOut = m.action_horizon;

  if (timingOut != nullptr) {
    const auto tEnd = std::chrono::steady_clock::now();
    auto toMs = [](auto a, auto b) {
      return std::chrono::duration<double, std::milli>(b - a).count();
    };
    timingOut->vision_ms = toMs(tVisStart, tVisEnd);
    timingOut->prefill_compute_ms = toMs(tPrefillStart, tPrefillEnd);
    timingOut->prefill_total_ms = toMs(tPrefillStart, tPrefillEnd);
    timingOut->ode_ms = toMs(tOdeStart, tOdeEnd);
    timingOut->total_ms = toMs(tStart, tEnd);
  }
  return true;
}

Pi05Model::Pi05Model(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride) {
  impl_ = pi05LoadModel(ggufPath, forceCpu, backendsDir, backendOverride);
  hparams_.architecture = "pi05";
  hparams_.chunk_size = impl_->action_horizon;
  hparams_.action_dim = impl_->action_dim;
  hparams_.max_action_dim = impl_->action_dim;
  hparams_.max_state_dim = impl_->action_dim;
  hparams_.tokenizer_max_length = impl_->max_token_len;
  hparams_.vision_image_size = impl_->vision_image_size;
  hparams_.num_cameras = impl_->num_cameras;
  hparams_.state_input_mode = VlaHparamsGeneric::StateInputMode::Discrete;
}

Pi05Model::~Pi05Model() = default;

std::string Pi05Model::backendName() const {
  return impl_ ? impl_->backend_name : std::string("none");
}

bool Pi05Model::hasGpu() const { return impl_ && impl_->has_gpu; }

bool Pi05Model::infer(
    const float** images, int nImages, int imgWidth, int imgHeight,
    const float* /*state*/, // pi05 uses discrete state in the prompt
    int /*state_dim*/, const int32_t* langTokens, const bool* langMask,
    int langLen, const float* noise, float* actionsOut, int* nActionsOut,
    VlaTimingGeneric* timingOut) {
  if (!impl_) {
    return false;
  }
  const int expected = impl_->vision_image_size;
  if (imgWidth != expected || imgHeight != expected) {
    return false;
  }
  return pi05Inference(
      *impl_,
      images,
      nImages,
      langTokens,
      langMask,
      langLen,
      noise,
      actionsOut,
      nActionsOut,
      timingOut);
}

} // namespace qvac_lib_infer_vla_ggml
