#ifndef _WIN32
#define _FILE_OFFSET_BITS 64
#endif

#include "model-interface/diffusion_policy.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

#include <ggml-alloc.h>
#include <ggml-backend.h>
#include <ggml.h>
#include <gguf.h>

#include "model-interface/gguf_helpers.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/LoggingMacros.hpp"

#ifndef _WIN32
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

using Priority = qvac_lib_inference_addon_cpp::logger::Priority;

namespace qvac_lib_infer_vla_ggml {

namespace {

// Prefix for load errors, function-style like grootLoadModel: and
// molmoact2LoadModel:. Errors from a loaded model keep WHO.
constexpr const char* LOAD_WHO = "diffusionPolicyLoadModel";
constexpr const char* WHO = "DiffusionPolicyModel";
constexpr const char* KV = "diffusion_policy.";
// Same default the converter writes when the cfg has no action.rotation_rep.
constexpr const char* ROTATION_REP_DEFAULT = "none";

// Upper bounds on GGUF hparams. They only reject crafted or corrupt files
// before sizes feed allocations; real checkpoints sit far below them.
constexpr int MAX_IMAGE_SIZE = 4096;
constexpr int MAX_VIT_BLOCKS = 256;
constexpr int MAX_EMBED_DIM = 16384;
constexpr int MAX_MLP_DIM = 65536;
constexpr int MAX_FRAMES = 64;
// 4x the 16 heads of ViT-L/14, the widest encoder the converter maps.
constexpr int MAX_VIT_HEADS = 64;
// Each ViT block holds an F32 score tensor [tokens, tokens, heads, frames].
// The per-hparam caps alone allow hundreds of GB (image 4096 / patch 16 is
// 65537 tokens). At MAX_FRAMES, ViT-L/14 (257 tokens, 16 heads) needs about
// 270 MB and ViT-B/16 (197 tokens, 12 heads) about 120 MB, so 1 GiB keeps
// about 4x margin over the real checkpoints.
constexpr int64_t MAX_VIT_SCORE_BYTES = int64_t{1} << 30;
constexpr int MAX_LOW_DIM_TOTAL = 65536;
constexpr int MAX_COND_DIM = 1 << 20;
// UMI uses a kernel of 5.
constexpr int MAX_KERNEL_SIZE = 255;

// The converter only maps RGB ViTs.
constexpr int RGB_CHANNELS = 3;

// Graph capacity. One ViT block builds about 30 nodes; the margin keeps a
// later op change from overflowing the graph silently.
constexpr int GRAPH_NODES_PER_VIT_BLOCK = 64;
constexpr int GRAPH_NODES_FIXED = 256;
// One U-Net residual block builds about 60 nodes, a resample about 8.
constexpr int GRAPH_NODES_PER_UNET_BLOCK = 128;

// UMI conv1d_components.py hardcodes these: Downsample1d is
// Conv1d(dim, dim, 3, 2, 1), Upsample1d is ConvTranspose1d(dim, dim, 4, 2, 1).
constexpr int DOWNSAMPLE_KERNEL = 3;
constexpr int DOWNSAMPLE_PAD = 1;
constexpr int UPSAMPLE_KERNEL = 4;
constexpr int UPSAMPLE_PAD = 1;
constexpr int RESAMPLE_STRIDE = 2;
// ConditionalUnet1D: two residual blocks per level and two in the middle.
constexpr int RES_BLOCKS_PER_LEVEL = 2;
constexpr int MID_BLOCKS = 2;
// diffusion_step_encoder widens the sinusoidal embedding by 4 before Mish.
constexpr int STEP_ENC_HIDDEN_MULT = 4;
// SinusoidalPosEmb splits step_embed_dim into sin and cos halves and spaces
// the frequencies by log(max_period) / (half - 1), so half must be at least 2.
constexpr int MIN_STEP_EMBED_DIM = 4;
// UMI builds final_conv's Conv1dBlock without n_groups, so it keeps the
// Conv1dBlock default instead of unet.n_groups.
constexpr int FINAL_CONV_GROUPS = 8;
constexpr int MAX_UNET_LEVELS = 16;
constexpr int MAX_UNET_DIM = 16384;
constexpr int MAX_HORIZON = 4096;

struct DpVitBlockWeights {
  ggml_tensor* ln1_w = nullptr;
  ggml_tensor* ln1_b = nullptr;
  ggml_tensor* qkv_w = nullptr;
  ggml_tensor* qkv_b = nullptr;
  ggml_tensor* out_w = nullptr;
  ggml_tensor* out_b = nullptr;
  ggml_tensor* ln2_w = nullptr;
  ggml_tensor* ln2_b = nullptr;
  ggml_tensor* fc1_w = nullptr;
  ggml_tensor* fc1_b = nullptr;
  ggml_tensor* fc2_w = nullptr;
  ggml_tensor* fc2_b = nullptr;
};

struct DpVitWeights {
  ggml_tensor* patch_w = nullptr; // ne [p, p, C, D], no bias in CLIP
  ggml_tensor* cls_token = nullptr;
  ggml_tensor* pos_embed = nullptr;
  ggml_tensor* norm_pre_w = nullptr;
  ggml_tensor* norm_pre_b = nullptr;
  std::vector<DpVitBlockWeights> blocks;
  ggml_tensor* norm_w = nullptr;
  ggml_tensor* norm_b = nullptr;
};

// Conv1d weight ne [K, IC, OC], ConvTranspose1d ne [K, OC, IC], Linear ne
// [in, out]; bias ne [OC].
struct DpAffine {
  ggml_tensor* w = nullptr;
  ggml_tensor* b = nullptr;
};

struct DpResBlockWeights {
  DpAffine conv0;
  DpAffine gn0;
  DpAffine conv1;
  DpAffine gn1;
  DpAffine film;     // rows [0, out) scale, [out, 2*out) bias
  DpAffine res_conv; // 1x1, w null when in == out
  int out_channels = 0;
};

struct DpUnetLevelWeights {
  DpResBlockWeights res[RES_BLOCKS_PER_LEVEL];
  DpAffine resample; // downsample or upsample, w null when absent
};

struct DpUnetWeights {
  DpAffine step_fc1;
  DpAffine step_fc2;
  std::vector<DpUnetLevelWeights> down;
  DpResBlockWeights mid[MID_BLOCKS];
  std::vector<DpUnetLevelWeights> up;
  DpAffine final_conv;
  DpAffine final_gn;
  DpAffine final_out;
};

// Linear normalizer `x * scale + offset`, read to host at load.
struct DpNormalizer {
  std::vector<float> scale;
  std::vector<float> offset;
};

ggml_tensor* toF32(ggml_context* ctx, ggml_tensor* x) {
  return x->type == GGML_TYPE_F32 ? x : ggml_cast(ctx, x, GGML_TYPE_F32);
}

ggml_tensor* layerNorm(
    ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, ggml_tensor* b,
    float eps) {
  x = ggml_norm(ctx, x, eps);
  x = ggml_mul(ctx, x, toF32(ctx, w));
  return ggml_add(ctx, x, toF32(ctx, b));
}

ggml_tensor*
linear(ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, ggml_tensor* b) {
  return ggml_add(ctx, ggml_mul_mat(ctx, w, x), toF32(ctx, b));
}

// timm CLIP block: pre-LN attention and MLP, exact erf GELU. x is
// [D, T, B]; attention runs per (head, frame) with no mask. Attention is
// unfused in F32: flash attention casts K/V to F16, which costs parity
// across 24 blocks, and readHparams caps the score tensor at
// MAX_VIT_SCORE_BYTES.
ggml_tensor* vitBlock(
    ggml_context* ctx, ggml_tensor* x, const DpVitBlockWeights& w,
    const DpVitHparams& hp) {
  const int64_t nTok = x->ne[1];
  const int64_t batch = x->ne[2];
  const int hd = hp.head_dim;
  const int nh = hp.num_heads;

  ggml_tensor* h = layerNorm(ctx, x, w.ln1_w, w.ln1_b, hp.layer_norm_eps);
  ggml_tensor* qkv = linear(ctx, h, w.qkv_w, w.qkv_b); // [3D, T, B]

  // Rows of the fused weight are [q; k; v], heads contiguous in each.
  const size_t es = ggml_element_size(qkv);
  auto headView = [&](int part) {
    ggml_tensor* v = ggml_view_4d(
        ctx,
        qkv,
        hd,
        nh,
        nTok,
        batch,
        hd * es,
        qkv->nb[1],
        qkv->nb[2],
        static_cast<size_t>(part) * hp.embed_dim * es);
    // [hd, T, H, B]
    return ggml_cont(ctx, ggml_permute(ctx, v, 0, 2, 1, 3));
  };
  ggml_tensor* q = headView(0);
  ggml_tensor* k = headView(1);
  ggml_tensor* v = headView(2);

  ggml_tensor* kq = ggml_mul_mat(ctx, k, q); // [Tk, Tq, H, B]
  kq = ggml_soft_max_ext(
      ctx, kq, nullptr, 1.0f / std::sqrt(static_cast<float>(hd)), 0.0f);
  ggml_tensor* vT =
      ggml_cont(ctx, ggml_permute(ctx, v, 1, 0, 2, 3)); // [Tk, hd, H, B]
  ggml_tensor* kqv = ggml_mul_mat(ctx, vT, kq);         // [hd, Tq, H, B]
  kqv = ggml_cont(ctx, ggml_permute(ctx, kqv, 0, 2, 1, 3));
  kqv = ggml_reshape_3d(ctx, kqv, hp.embed_dim, nTok, batch);

  x = ggml_add(ctx, x, linear(ctx, kqv, w.out_w, w.out_b));

  h = layerNorm(ctx, x, w.ln2_w, w.ln2_b, hp.layer_norm_eps);
  h = ggml_gelu_erf(ctx, linear(ctx, h, w.fc1_w, w.fc1_b));
  return ggml_add(ctx, x, linear(ctx, h, w.fc2_w, w.fc2_b));
}

// U-Net activations are [T, C]: the layout ggml_im2col and
// ggml_conv_transpose_1d read, and row-major equal to torch's (C, T).

// A per-channel vector shaped to broadcast over T.
ggml_tensor* channelRow(ggml_context* ctx, ggml_tensor* v) {
  return ggml_reshape_2d(ctx, toF32(ctx, v), 1, v->ne[0]);
}

// torch Conv1d. ggml_conv_1d always unfolds to F16, which rounds the
// activations even with F32 weights, so this unfolds to F32. The weight is
// src0 and the unfolded input src1: with the operands the other way round
// (ggml_conv_1d's order) Metal multiplies a 16-row src0 by an F16 src1 and the
// U-Net step costs about 6 ms on an M5 Pro instead of 3.6.
ggml_tensor* conv1d(
    ggml_context* ctx, ggml_tensor* x, const DpAffine& c, int stride, int pad) {
  ggml_tensor* cols = ggml_im2col(
      ctx,
      c.w,
      x,
      stride,
      0,
      pad,
      0,
      /*d0=*/1,
      0,
      /*is_2D=*/false,
      GGML_TYPE_F32); // [IC*K, OL, 1]
  ggml_tensor* y = ggml_mul_mat(
      ctx,
      ggml_reshape_2d(ctx, c.w, c.w->ne[0] * c.w->ne[1], c.w->ne[2]),
      ggml_reshape_2d(ctx, cols, cols->ne[0], cols->ne[1])); // [OC, OL]
  y = ggml_cont(ctx, ggml_transpose(ctx, y));
  return ggml_add(ctx, y, channelRow(ctx, c.b)); // [OL, OC]
}

// torch ConvTranspose1d(k, stride, padding). ggml only has padding 0, whose
// output is the torch one with `pad` extra steps at each end. The kernel is
// F32: widenUpsampleKernels widens an F16 GGUF's kernel once at load.
ggml_tensor* convTranspose1d(
    ggml_context* ctx, ggml_tensor* x, const DpAffine& c, int stride, int pad) {
  ggml_tensor* y =
      ggml_conv_transpose_1d(ctx, c.w, x, stride, /*p0=*/0, /*d0=*/1);
  y = ggml_cont(
      ctx,
      ggml_view_2d(
          ctx,
          y,
          y->ne[0] - 2 * pad,
          y->ne[1],
          y->nb[1],
          static_cast<size_t>(pad) * y->nb[0]));
  return ggml_add(ctx, y, channelRow(ctx, c.b));
}

// torch GroupNorm over (C/groups, T). ggml_group_norm takes channels on
// ne[2], so T goes on ne[0] with a unit ne[1].
ggml_tensor* groupNorm(
    ggml_context* ctx, ggml_tensor* x, const DpAffine& gn, int groups,
    float eps) {
  const int64_t t = x->ne[0];
  const int64_t c = x->ne[1];
  x = ggml_reshape_4d(ctx, x, t, 1, c, 1);
  x = ggml_group_norm(ctx, x, groups, eps);
  x = ggml_reshape_2d(ctx, x, t, c);
  x = ggml_mul(ctx, x, channelRow(ctx, gn.w));
  return ggml_add(ctx, x, channelRow(ctx, gn.b));
}

// x * tanh(softplus(x)). ggml_softplus switches to identity above 20 like
// torch.nn.Mish does.
ggml_tensor* mish(ggml_context* ctx, ggml_tensor* x) {
  return ggml_mul(ctx, x, ggml_tanh(ctx, ggml_softplus(ctx, x)));
}

// UMI Conv1dBlock: Conv1d(padding k/2) -> GroupNorm -> Mish.
ggml_tensor* convBlock(
    ggml_context* ctx, ggml_tensor* x, const DpAffine& conv, const DpAffine& gn,
    const DpUnetHparams& hp, int groups) {
  x = conv1d(ctx, x, conv, 1, hp.kernel_size / 2);
  return mish(ctx, groupNorm(ctx, x, gn, groups, hp.group_norm_eps));
}

// UMI ConditionalResidualBlock1D with FiLM scale and bias. `condAct` is
// Mish(cond), shared by every block.
ggml_tensor* resBlock(
    ggml_context* ctx, ggml_tensor* x, ggml_tensor* condAct,
    const DpResBlockWeights& w, const DpUnetHparams& hp) {
  ggml_tensor* out = convBlock(ctx, x, w.conv0, w.gn0, hp, hp.n_groups);
  ggml_tensor* film = linear(ctx, condAct, w.film.w, w.film.b); // [2*out]
  const size_t es = ggml_element_size(film);
  const int64_t oc = w.out_channels;
  ggml_tensor* scale = ggml_view_2d(ctx, film, 1, oc, es, 0);
  ggml_tensor* bias =
      ggml_view_2d(ctx, film, 1, oc, es, static_cast<size_t>(oc) * es);
  out = ggml_add(ctx, ggml_mul(ctx, out, scale), bias);
  out = convBlock(ctx, out, w.conv1, w.gn1, hp, hp.n_groups);
  ggml_tensor* skip =
      w.res_conv.w != nullptr ? conv1d(ctx, x, w.res_conv, 1, 0) : x;
  return ggml_add(ctx, out, skip);
}

struct DpGraphRun {
  ggml_context* ctx = nullptr;
  ggml_gallocr_t allocr = nullptr;
  ggml_backend_sched_t sched = nullptr;
  DpGraphRun() = default;
  DpGraphRun(const DpGraphRun&) = delete;
  DpGraphRun& operator=(const DpGraphRun&) = delete;
  ~DpGraphRun() {
    if (sched != nullptr) {
      ggml_backend_sched_free(sched);
    }
    if (allocr != nullptr) {
      ggml_gallocr_free(allocr);
    }
    if (ctx != nullptr) {
      ggml_free(ctx);
    }
  }
};

struct DpCameraGraph {
  ggml_tensor* patches = nullptr;
  ggml_tensor* cls = nullptr; // [D, frames]
  std::vector<std::pair<std::string, ggml_tensor*>> stages;
};

// Every shape comes from the hparams, so the encoder and U-Net graphs are
// built and allocated on the first infer() and reused after it, with only
// their inputs rewritten. Calls that capture a trace build their own.
struct DpEncoderGraph {
  DpGraphRun run;
  ggml_cgraph* gf = nullptr;
  std::vector<DpCameraGraph> cams;
  std::vector<std::string> fallbackOps;
};

// ConditionalUnet1D graph, computed once per DDIM step.
struct DpUnetGraph {
  DpGraphRun run;
  ggml_cgraph* gf = nullptr;
  ggml_tensor* sample = nullptr; // [T, action dim]
  ggml_tensor* t_sin = nullptr;  // [step_embed_dim]
  ggml_tensor* cond = nullptr;   // [global_cond_dim]
  ggml_tensor* out = nullptr;    // [T, action dim]
  std::vector<std::pair<std::string, ggml_tensor*>> stages;
  std::vector<std::string> fallbackOps;
};

} // namespace

void dpCheckNormalizerSize(
    const std::string& base, size_t scaleElems, size_t offsetElems,
    int64_t wantElems) {
  if (static_cast<int64_t>(scaleElems) != wantElems ||
      offsetElems != scaleElems) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": " + base + " scale/offset have " +
        std::to_string(scaleElems) + "/" + std::to_string(offsetElems) +
        " entries, expected " + std::to_string(wantElems));
  }
}

struct DiffusionPolicyInternal {
  DiffusionPolicyHparams hp;
  std::vector<DpVitWeights> vits; // one per rgb key
  std::vector<DpNormalizer> rgbNorm;
  std::vector<DpNormalizer> lowDimNorm;
  DpNormalizer actionNorm;
  DpUnetWeights unet;
  bool centerCrop = DP_CENTER_CROP_DEFAULT;

  gguf_context* gguf = nullptr;
  ggml_context* ctxW = nullptr;
  ggml_backend_t backend = nullptr;
  ggml_backend_t backendCpu = nullptr;
  bool hasGpu = false;
  std::string backendName = "none";
  ggml_backend_buffer_t bufW = nullptr;
  // F32 copies of F16 upsample kernels, see widenUpsampleKernels.
  ggml_context* ctxWide = nullptr;
  ggml_backend_buffer_t bufWide = nullptr;
  // The CPU weight mapping bufW wraps; unmapped after bufW is freed.
  void* mmapAddr = nullptr;
  size_t mmapSize = 0;

  std::vector<std::string> lastFallbackOps;
  std::vector<std::string> lastDenoiseFallbackOps;
  // Graphs already named in the "ops off backend" warning.
  std::set<std::string> warnedFallback;

  // Built lazily by the first encodeObs and denoise; their schedulers hold
  // backend buffers.
  std::unique_ptr<DpEncoderGraph> encoderGraph;
  std::unique_ptr<DpUnetGraph> unetGraph;

  DiffusionPolicyInternal() = default;
  DiffusionPolicyInternal(const DiffusionPolicyInternal&) = delete;
  DiffusionPolicyInternal& operator=(const DiffusionPolicyInternal&) = delete;

  // Must run before the backends are freed.
  void freeGraphs() {
    encoderGraph.reset();
    unetGraph.reset();
  }

  ~DiffusionPolicyInternal() {
    freeGraphs();
    if (bufWide != nullptr) {
      ggml_backend_buffer_free(bufWide);
    }
    if (ctxWide != nullptr) {
      ggml_free(ctxWide);
    }
    if (bufW != nullptr) {
      ggml_backend_buffer_free(bufW);
    }
#ifndef _WIN32
    if (mmapAddr != nullptr) {
      munmap(mmapAddr, mmapSize);
    }
#endif
    if (gguf != nullptr) {
      gguf_free(gguf);
    }
    if (ctxW != nullptr) {
      ggml_free(ctxW);
    }
    if (backend != nullptr && backend != backendCpu) {
      ggml_backend_free(backend);
    }
    if (backendCpu != nullptr) {
      ggml_backend_free(backendCpu);
    }
  }
};

namespace {

std::vector<int> toInts(const std::vector<uint32_t>& v) {
  return {v.begin(), v.end()};
}

DiffusionPolicyHparams readHparams(gguf_context* g) {
  auto key = [](const char* k) { return std::string(KV) + k; };
  auto u32 = [&](const char* k) {
    return static_cast<int>(ggufRequireU32(g, key(k), LOAD_WHO));
  };
  auto f32 = [&](const char* k) { return ggufRequireF32(g, key(k), LOAD_WHO); };
  auto str = [&](const char* k) { return ggufRequireStr(g, key(k), LOAD_WHO); };
  auto u32s = [&](const char* k) {
    return toInts(
        ggufRequireArray<uint32_t>(g, key(k), GGUF_TYPE_UINT32, LOAD_WHO));
  };
  auto fail = [](const std::string& msg) {
    throw std::runtime_error(std::string(LOAD_WHO) + ": " + msg);
  };

  DiffusionPolicyHparams hp;

  // Encoder variants the graph implements; anything else must not load and
  // run silently wrong.
  if (str("vit.activation") != "gelu") {
    fail("vit.activation must be 'gelu' (exact erf)");
  }
  if (!ggufRequireBool(g, key("vit.norm_pre"), LOAD_WHO)) {
    fail("vit.norm_pre=false is not implemented");
  }
  if (str("vit.feature") != "cls_after_final_norm") {
    fail("vit.feature must be 'cls_after_final_norm'");
  }
  if (str("vit.pixel_norm") != "none") {
    fail("vit.pixel_norm must be 'none'");
  }

  DpVitHparams& v = hp.vit;
  v.image_size = u32("vit.image_size");
  v.patch_size = u32("vit.patch_size");
  v.num_patches = u32("vit.num_patches");
  v.num_tokens = u32("vit.num_tokens");
  v.embed_dim = u32("vit.embed_dim");
  v.num_heads = u32("vit.num_heads");
  v.head_dim = u32("vit.head_dim");
  v.num_blocks = u32("vit.num_blocks");
  v.mlp_dim = u32("vit.mlp_dim");
  v.layer_norm_eps = f32("vit.layer_norm_eps");
  v.crop_ratio = DP_CROP_RATIO;
  if (gguf_find_key(g, key("vit.crop_ratio").c_str()) >= 0) {
    v.crop_ratio = gguf_get_val_f64(
        g,
        ggufRequireKey(g, key("vit.crop_ratio"), GGUF_TYPE_FLOAT64, LOAD_WHO));
  }
  if (v.image_size <= 0 || v.image_size > MAX_IMAGE_SIZE || v.patch_size <= 0 ||
      v.image_size % v.patch_size != 0 || v.num_blocks <= 0 ||
      v.num_blocks > MAX_VIT_BLOCKS || v.embed_dim <= 0 ||
      v.embed_dim > MAX_EMBED_DIM || v.num_heads <= 0 ||
      v.num_heads > MAX_VIT_HEADS || v.head_dim <= 0 ||
      v.head_dim > MAX_EMBED_DIM ||
      int64_t{v.num_heads} * v.head_dim != v.embed_dim || v.mlp_dim <= 0 ||
      v.mlp_dim > MAX_MLP_DIM || !(v.layer_norm_eps > 0.0f)) {
    fail("vit hparams out of range");
  }
  // 0 is no crop; otherwise the crop must keep at least one pixel.
  if (v.crop_ratio != 0.0 && !(v.crop_ratio > 0.0 && v.crop_ratio <= 1.0 &&
                               dpCropSide(v.image_size, v.crop_ratio) >= 1)) {
    fail("vit.crop_ratio must be 0 or in (0, 1] with a crop of >= 1 pixel");
  }
  v.grid = v.image_size / v.patch_size;
  if (v.num_patches != v.grid * v.grid || v.num_tokens != v.num_patches + 1) {
    fail("vit.num_patches/num_tokens do not match image_size/patch_size");
  }

  DpObsHparams& o = hp.obs;
  o.rgb_keys = ggufRequireStrArray(g, key("obs.rgb_keys"), LOAD_WHO);
  o.rgb_horizons = u32s("obs.rgb_horizons");
  const std::vector<int> imageShape = u32s("obs.image_shape");
  o.low_dim_keys = ggufRequireStrArray(g, key("obs.low_dim_keys"), LOAD_WHO);
  o.low_dim_dims = u32s("obs.low_dim_dims");
  o.low_dim_horizons = u32s("obs.low_dim_horizons");
  o.global_cond_dim = u32("obs.global_cond_dim");
  if (o.rgb_keys.empty() || o.rgb_horizons.size() != o.rgb_keys.size()) {
    fail("obs.rgb_keys/rgb_horizons empty or of different length");
  }
  if (imageShape.size() != 3 || imageShape[0] != RGB_CHANNELS ||
      imageShape[1] != v.image_size || imageShape[2] != v.image_size) {
    fail("obs.image_shape must be [3, vit.image_size, vit.image_size]");
  }
  o.image_channels = imageShape[0];
  if (o.low_dim_dims.size() != o.low_dim_keys.size() ||
      o.low_dim_horizons.size() != o.low_dim_keys.size()) {
    fail("obs.low_dim_* arrays differ in length");
  }
  // Checked per key: the number of rgb keys is unbounded, so the sum could
  // wrap int before a check after the loop.
  for (int h : o.rgb_horizons) {
    if (h <= 0 || h > MAX_FRAMES) {
      fail("obs.rgb_horizons out of range");
    }
    if (h > MAX_FRAMES - o.total_frames) {
      fail("too many rgb frames");
    }
    o.total_frames += h;
  }
  // Every factor is capped above, so the product fits int64.
  const int64_t scoreBytes = int64_t{v.num_tokens} * v.num_tokens *
                             v.num_heads * o.total_frames *
                             static_cast<int64_t>(sizeof(float));
  if (scoreBytes > MAX_VIT_SCORE_BYTES) {
    fail(
        "vit attention scores need " + std::to_string(scoreBytes) +
        " bytes per block, over the " + std::to_string(MAX_VIT_SCORE_BYTES) +
        " cap");
  }
  int64_t lowDimTotal = 0;
  for (size_t i = 0; i < o.low_dim_keys.size(); ++i) {
    if (o.low_dim_dims[i] <= 0 || o.low_dim_horizons[i] <= 0 ||
        o.low_dim_dims[i] > MAX_LOW_DIM_TOTAL ||
        o.low_dim_horizons[i] > MAX_FRAMES) {
      fail("obs.low_dim_dims/horizons out of range");
    }
    lowDimTotal += int64_t{o.low_dim_dims[i]} * o.low_dim_horizons[i];
    if (lowDimTotal > MAX_LOW_DIM_TOTAL) {
      fail("obs low-dim total out of range");
    }
  }
  o.low_dim_total = static_cast<int>(lowDimTotal);
  // Every UMI DiffusionUnetTimmPolicy conditions on low-dim obs, and the JS
  // wrapper rejects an empty state, so a GGUF without them could never run.
  if (o.low_dim_total == 0) {
    fail("obs.low_dim_keys is empty; Diffusion Policy needs low-dim obs");
  }
  if (o.global_cond_dim != o.total_frames * v.embed_dim + o.low_dim_total) {
    fail(
        "obs.global_cond_dim " + std::to_string(o.global_cond_dim) +
        " != frames * embed_dim + low-dim total " +
        std::to_string(o.total_frames * v.embed_dim + o.low_dim_total));
  }

  DpUnetHparams& u = hp.unet;
  u.input_dim = u32("unet.input_dim");
  u.down_dims = u32s("unet.down_dims");
  u.kernel_size = u32("unet.kernel_size");
  u.n_groups = u32("unet.n_groups");
  u.group_norm_eps = f32("unet.group_norm_eps");
  u.step_embed_dim = u32("unet.step_embed_dim");
  u.sinusoidal_max_period = f32("unet.sinusoidal_max_period");
  u.cond_predict_scale =
      ggufRequireBool(g, key("unet.cond_predict_scale"), LOAD_WHO);
  u.cond_dim = u32("unet.cond_dim");
  // input_dim is the U-Net's input channel count, hence the U-Net width cap.
  if (u.down_dims.empty() || u.input_dim <= 0 || u.input_dim > MAX_UNET_DIM ||
      u.kernel_size <= 0 || u.kernel_size > MAX_KERNEL_SIZE ||
      u.n_groups <= 0 || u.step_embed_dim <= 0 ||
      u.step_embed_dim > MAX_EMBED_DIM || u.cond_dim <= 0 ||
      u.cond_dim > MAX_COND_DIM ||
      int64_t{u.cond_dim} != int64_t{u.step_embed_dim} + o.global_cond_dim) {
    fail("unet hparams out of range or cond_dim mismatch");
  }
  if (!u.cond_predict_scale) {
    fail("unet.cond_predict_scale=false is not implemented");
  }
  // An even kernel would not keep the length with padding k/2, and the
  // sinusoidal frequencies divide by step_embed_dim / 2 - 1.
  if (u.kernel_size % 2 == 0 || u.step_embed_dim % 2 != 0 ||
      u.step_embed_dim < MIN_STEP_EMBED_DIM || !(u.group_norm_eps > 0.0f) ||
      !(u.sinusoidal_max_period > 1.0f) ||
      static_cast<int>(u.down_dims.size()) > MAX_UNET_LEVELS) {
    fail("unet kernel/step-embed/eps/levels out of range");
  }
  if (u.down_dims[0] % FINAL_CONV_GROUPS != 0) {
    fail("unet.down_dims[0] must be a multiple of the final conv groups");
  }
  for (int dim : u.down_dims) {
    if (dim <= 0 || dim > MAX_UNET_DIM || dim % u.n_groups != 0) {
      fail("unet.down_dims entry out of range or not a multiple of n_groups");
    }
  }

  DpActionHparams& a = hp.action;
  a.horizon = u32("action.horizon");
  a.dim = u32("action.dim");
  // Informational only: older converters wrote it only when the cfg had it.
  a.rotation_rep =
      ggufGetStrOr(g, key("action.rotation_rep").c_str(), ROTATION_REP_DEFAULT);
  if (a.horizon <= 0 || a.dim <= 0 || a.dim != u.input_dim) {
    fail("action.horizon/dim out of range or != unet.input_dim");
  }
  // Every level but the last halves the horizon and the up path doubles it
  // back; the skip concat needs both to land on the same lengths.
  const int downsamples = static_cast<int>(u.down_dims.size()) - 1;
  if (a.horizon > MAX_HORIZON || a.horizon % (1 << downsamples) != 0) {
    fail("action.horizon must be a multiple of 2^(unet levels - 1)");
  }

  // What ddimStep implements; other schedulers or prediction types must be
  // added there before they can load.
  DpSchedulerHparams& s = hp.scheduler;
  if (str("scheduler.type") != "ddim") {
    fail("scheduler.type must be 'ddim'");
  }
  s.num_train_timesteps = u32("scheduler.num_train_timesteps");
  s.num_inference_steps = u32("scheduler.num_inference_steps");
  s.timesteps = ggufRequireArray<int32_t>(
      g, key("scheduler.timesteps"), GGUF_TYPE_INT32, LOAD_WHO);
  s.alphas_cumprod = ggufRequireArray<float>(
      g, key("scheduler.alphas_cumprod"), GGUF_TYPE_FLOAT32, LOAD_WHO);
  s.final_alpha_cumprod = f32("scheduler.final_alpha_cumprod");
  s.clip_sample = ggufRequireBool(g, key("scheduler.clip_sample"), LOAD_WHO);
  s.clip_sample_range = f32("scheduler.clip_sample_range");
  s.prediction_type = str("scheduler.prediction_type");
  s.eta = f32("scheduler.eta");
  if (s.prediction_type != "epsilon" || s.eta != 0.0f) {
    fail("only epsilon prediction with eta 0 is implemented");
  }
  if (s.num_train_timesteps <= 0 ||
      static_cast<int>(s.alphas_cumprod.size()) != s.num_train_timesteps ||
      s.num_inference_steps <= 0 ||
      static_cast<int>(s.timesteps.size()) != s.num_inference_steps) {
    fail("scheduler arrays do not match their step counts");
  }
  // DDIM steps by num_train_timesteps / num_inference_steps; more inference
  // steps than train steps makes that 0 and returns the noise unchanged.
  if (s.num_inference_steps > s.num_train_timesteps) {
    fail("scheduler.num_inference_steps exceeds num_train_timesteps");
  }
  for (int t : s.timesteps) {
    if (t < 0 || t >= s.num_train_timesteps) {
      fail("scheduler.timesteps entry out of range");
    }
  }
  // The DDIM update divides by sqrt(alpha_cumprod).
  const auto alphaOk = [](float al) { return al > 0.0f && al <= 1.0f; };
  if (!std::all_of(s.alphas_cumprod.begin(), s.alphas_cumprod.end(), alphaOk) ||
      !alphaOk(s.final_alpha_cumprod) ||
      (s.clip_sample && !(s.clip_sample_range > 0.0f))) {
    fail("scheduler alphas or clip_sample_range out of range");
  }
  return hp;
}

void expectShape(
    const ggml_tensor* t, const char* name, std::initializer_list<int64_t> ne) {
  int i = 0;
  for (int64_t want : ne) {
    if (t->ne[i] != want) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": tensor " + name + " ne[" +
          std::to_string(i) + "]=" + std::to_string(t->ne[i]) + ", expected " +
          std::to_string(want));
    }
    ++i;
  }
  for (; i < GGML_MAX_DIMS; ++i) {
    if (t->ne[i] != 1) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": tensor " + name + " has extra dims");
    }
  }
}

std::vector<float>
readF32Tensor(const ggml_tensor* t, const std::string& name) {
  if (t->type != GGML_TYPE_F32) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": " + name + " must be F32");
  }
  std::vector<float> out(static_cast<size_t>(ggml_nelements(t)));
  ggml_backend_tensor_get(t, out.data(), 0, ggml_nbytes(t));
  return out;
}

// Drops every weight tensor's binding and frees bufW, so a retry on another
// backend starts clean. ggml-alloc splits a large context into several
// buffers and, when a later one fails, frees the earlier ones while their
// tensors still point into them.
void unwireTensors(DiffusionPolicyInternal& m) {
  const int64_t n = gguf_get_n_tensors(m.gguf);
  for (int64_t i = 0; i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctxW, gguf_get_tensor_name(m.gguf, i));
    if (t != nullptr) {
      t->data = nullptr;
      t->buffer = nullptr;
    }
  }
  if (m.bufW != nullptr) {
    ggml_backend_buffer_free(m.bufW);
    m.bufW = nullptr;
  }
}

#ifndef _WIN32
// CPU weights: mmap the file and point every tensor into the mapping, so the
// GGUF stays in the page cache instead of a heap copy. Same scheme as
// MolmoAct2 and smolvla. Returns false, leaving no state behind, when the
// device or the file layout does not allow it.
bool tryLoadWeightsMmap(DiffusionPolicyInternal& m, const std::string& path) {
  ggml_backend_dev_t dev = ggml_backend_get_device(m.backend);
  if (dev == nullptr) {
    return false;
  }
  ggml_backend_dev_props props;
  ggml_backend_dev_get_props(dev, &props);
  if (!props.caps.buffer_from_host_ptr) {
    return false;
  }
  const int fd = open(path.c_str(), O_RDONLY);
  if (fd < 0) {
    return false;
  }
  struct stat st{};
  const size_t dataOffset = gguf_get_data_offset(m.gguf);
  if (fstat(fd, &st) != 0 || st.st_size <= 0 ||
      static_cast<uint64_t>(dataOffset) >= static_cast<uint64_t>(st.st_size)) {
    close(fd);
    return false;
  }
  const size_t fileSize = static_cast<size_t>(st.st_size);
  void* addr = mmap(nullptr, fileSize, PROT_READ, MAP_PRIVATE, fd, 0);
  close(fd);
  if (addr == MAP_FAILED) {
    return false;
  }
  char* base = static_cast<char*>(addr) + dataOffset;
  const size_t region = fileSize - dataOffset;
  const size_t alignment =
      ggml_backend_buft_get_alignment(ggml_backend_dev_buffer_type(dev));
  const int64_t n = gguf_get_n_tensors(m.gguf);
  bool ok =
      alignment == 0 || reinterpret_cast<uintptr_t>(base) % alignment == 0;
  for (int64_t i = 0; ok && i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctxW, gguf_get_tensor_name(m.gguf, i));
    const size_t off = gguf_get_tensor_offset(m.gguf, i);
    ok = t != nullptr && off <= region && ggml_nbytes(t) <= region - off &&
         (alignment == 0 || off % alignment == 0);
  }
  if (!ok) {
    munmap(addr, fileSize);
    return false;
  }
  madvise(addr, fileSize, MADV_WILLNEED);
  m.bufW = ggml_backend_dev_buffer_from_host_ptr(
      dev, base, region, ggml_get_max_tensor_size(m.ctxW));
  if (m.bufW == nullptr) {
    munmap(addr, fileSize);
    return false;
  }
  for (int64_t i = 0; i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctxW, gguf_get_tensor_name(m.gguf, i));
    if (ggml_backend_tensor_alloc(
            m.bufW, t, base + gguf_get_tensor_offset(m.gguf, i)) !=
        GGML_STATUS_SUCCESS) {
      unwireTensors(m);
      munmap(addr, fileSize);
      return false;
    }
  }
  ggml_backend_buffer_set_usage(m.bufW, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  m.mmapAddr = addr;
  m.mmapSize = fileSize;
  return true;
}
#endif

// GPU weights, and CPU weights on Windows or when the mmap path refuses:
// allocate one backend buffer for ctxW and read every tensor from the file
// into it. Unwires on failure.
bool loadWeightsAllocCopy(DiffusionPolicyInternal& m, const std::string& path) {
  m.bufW = ggml_backend_alloc_ctx_tensors_from_buft(
      m.ctxW, ggml_backend_get_default_buffer_type(m.backend));
  if (m.bufW == nullptr) {
    unwireTensors(m);
    return false;
  }
  ggml_backend_buffer_set_usage(m.bufW, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  FILE* f = std::fopen(path.c_str(), "rb");
  if (f == nullptr) {
    unwireTensors(m);
    return false;
  }
  const size_t dataOffset = gguf_get_data_offset(m.gguf);
  std::vector<uint8_t> buf;
  bool ok = true;
  for (int64_t i = 0; i < gguf_get_n_tensors(m.gguf) && ok; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctxW, gguf_get_tensor_name(m.gguf, i));
    if (t == nullptr) {
      continue;
    }
    const size_t off = dataOffset + gguf_get_tensor_offset(m.gguf, i);
    const size_t n = ggml_nbytes(t);
    buf.resize(n);
#ifdef _WIN32
    const int seekErr = _fseeki64(f, static_cast<int64_t>(off), SEEK_SET);
#else
    const int seekErr = fseeko(f, static_cast<off_t>(off), SEEK_SET);
#endif
    ok = seekErr == 0 && std::fread(buf.data(), 1, n, f) == n;
    if (ok) {
      ggml_backend_tensor_set(t, buf.data(), 0, n);
    }
  }
  std::fclose(f);
  if (!ok) {
    unwireTensors(m);
  }
  return ok;
}

// GPUs keep the copy into device memory; the mapping is used and measured on
// the CPU backend only.
bool loadWeights(DiffusionPolicyInternal& m, const std::string& path) {
#ifndef _WIN32
  if (!m.hasGpu && tryLoadWeightsMmap(m, path)) {
    return true;
  }
#endif
  return loadWeightsAllocCopy(m, path);
}

// Reads metadata only; loadWeights binds the tensor data on every backend.
void openGguf(DiffusionPolicyInternal& m, const std::string& path) {
  gguf_init_params gp{};
  gp.no_alloc = true;
  gp.ctx = &m.ctxW;
  m.gguf = gguf_init_from_file(path.c_str(), gp);
  if (m.gguf == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": gguf_init_from_file failed for " + path);
  }
}

void selectBackend(
    DiffusionPolicyInternal& m, bool forceCpu,
    const std::vector<std::string>& backendOverride) {
  using vla_backend_selection::StrictGpuFailure;
  using vla_backend_selection::strictGpuRefusal;
  ggml_backend_dev_t cpuDev =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (cpuDev == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": no CPU backend available");
  }
  m.backendCpu = ggml_backend_dev_init(cpuDev, nullptr);
  if (m.backendCpu == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": failed to init CPU backend");
  }
  m.backend = m.backendCpu;
  const char* cpuName = ggml_backend_name(m.backendCpu);
  m.backendName = cpuName != nullptr ? cpuName : "CPU";
  if (forceCpu) {
    return;
  }
  // A named backend list must not end on CPU; 'auto' keeps the fallback.
  const bool strict =
      vla_backend_selection::backendOverrideIsStrict(backendOverride);
  ggml_backend_dev_t gpu =
      vla_backend_selection::pickBestGpuDevice(backendOverride);
  if (gpu == nullptr) {
    if (strict) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": " +
          strictGpuRefusal(StrictGpuFailure::NoDevice, backendOverride));
    }
    return;
  }
  ggml_backend_t gpuBackend = ggml_backend_dev_init(gpu, nullptr);
  if (gpuBackend == nullptr) {
    if (strict) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": " +
          strictGpuRefusal(
              StrictGpuFailure::DeviceInitFailed, backendOverride));
    }
    QLOG_IF(
        Priority::WARNING,
        "DiffusionPolicyModel: ggml_backend_dev_init returned null; using CPU");
    return;
  }
  m.backend = gpuBackend;
  m.hasGpu = true;
  const char* name = ggml_backend_name(gpuBackend);
  m.backendName = name != nullptr ? name : "gpu";
  QLOG_IF(
      Priority::INFO,
      "DiffusionPolicyModel: using GPU backend " + m.backendName);
}

ggml_tensor* mustGet(DiffusionPolicyInternal& m, const std::string& name) {
  ggml_tensor* t = ggml_get_tensor(m.ctxW, name.c_str());
  if (t == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": tensor missing from GGUF: " + name);
  }
  return t;
}

DpNormalizer readNormalizer(
    DiffusionPolicyInternal& m, const std::string& key, int64_t wantElems) {
  const std::string base = "normalizer." + key;
  DpNormalizer n;
  n.scale = readF32Tensor(mustGet(m, base + ".scale"), base + ".scale");
  n.offset = readF32Tensor(mustGet(m, base + ".offset"), base + ".offset");
  dpCheckNormalizerSize(base, n.scale.size(), n.offset.size(), wantElems);
  return n;
}

void expectWeightType(const ggml_tensor* t, const std::string& name) {
  if (t->type != GGML_TYPE_F32 && t->type != GGML_TYPE_F16) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": tensor " + name + " must be F32 or F16");
  }
}

// Weight `<name>.weight` with ne `ne`, bias `<name>.bias` with ne[0] `nBias`.
DpAffine bindAffine(
    DiffusionPolicyInternal& m, const std::string& name,
    std::initializer_list<int64_t> ne, int64_t nBias) {
  DpAffine a;
  a.w = mustGet(m, name + ".weight");
  expectShape(a.w, (name + ".weight").c_str(), ne);
  expectWeightType(a.w, name + ".weight");
  a.b = mustGet(m, name + ".bias");
  expectShape(a.b, (name + ".bias").c_str(), {nBias});
  return a;
}

DpResBlockWeights bindResBlock(
    DiffusionPolicyInternal& m, const std::string& p, int64_t in, int64_t out) {
  const DpUnetHparams& u = m.hp.unet;
  const int64_t k = u.kernel_size;
  DpResBlockWeights w;
  w.out_channels = static_cast<int>(out);
  w.conv0 = bindAffine(m, p + "conv0", {k, in, out}, out);
  w.gn0 = bindAffine(m, p + "gn0", {out}, out);
  w.conv1 = bindAffine(m, p + "conv1", {k, out, out}, out);
  w.gn1 = bindAffine(m, p + "gn1", {out}, out);
  w.film = bindAffine(m, p + "film", {u.cond_dim, 2 * out}, 2 * out);
  if (in != out) {
    w.res_conv = bindAffine(m, p + "res_conv", {1, in, out}, out);
  }
  return w;
}

void bindUnet(DiffusionPolicyInternal& m) {
  const DpUnetHparams& u = m.hp.unet;
  DpUnetWeights& w = m.unet;
  const int64_t se = u.step_embed_dim;
  const int64_t seHidden = se * STEP_ENC_HIDDEN_MULT;
  w.step_fc1 = bindAffine(m, "unet.step_enc.fc1", {se, seHidden}, seHidden);
  w.step_fc2 = bindAffine(m, "unet.step_enc.fc2", {seHidden, se}, se);

  const size_t levels = u.down_dims.size();
  int64_t in = u.input_dim;
  for (size_t l = 0; l < levels; ++l) {
    const int64_t out = u.down_dims[l];
    const std::string p = "unet.down." + std::to_string(l) + ".";
    DpUnetLevelWeights lw;
    lw.res[0] = bindResBlock(m, p + "res0.", in, out);
    lw.res[1] = bindResBlock(m, p + "res1.", out, out);
    if (l + 1 < levels) {
      lw.resample =
          bindAffine(m, p + "downsample", {DOWNSAMPLE_KERNEL, out, out}, out);
    }
    w.down.push_back(lw);
    in = out;
  }
  for (int j = 0; j < MID_BLOCKS; ++j) {
    w.mid[j] = bindResBlock(m, "unet.mid." + std::to_string(j) + ".", in, in);
  }
  // Up level i takes [x, skip], both down_dims[levels-1-i] wide, down to
  // down_dims[levels-2-i]. UMI's `is_last` never fires in this loop, so every
  // up level upsamples.
  for (size_t i = 0; i + 1 < levels; ++i) {
    const int64_t wide = u.down_dims[levels - 1 - i];
    const int64_t out = u.down_dims[levels - 2 - i];
    const std::string p = "unet.up." + std::to_string(i) + ".";
    DpUnetLevelWeights lw;
    lw.res[0] = bindResBlock(m, p + "res0.", 2 * wide, out);
    lw.res[1] = bindResBlock(m, p + "res1.", out, out);
    lw.resample =
        bindAffine(m, p + "upsample", {UPSAMPLE_KERNEL, out, out}, out);
    w.up.push_back(lw);
  }
  const int64_t d0 = u.down_dims[0];
  w.final_conv = bindAffine(m, "unet.final.conv0", {u.kernel_size, d0, d0}, d0);
  w.final_gn = bindAffine(m, "unet.final.gn0", {d0}, d0);
  w.final_out =
      bindAffine(m, "unet.final.out", {1, d0, u.input_dim}, u.input_dim);
}

// CUDA and Vulkan only run CONV_TRANSPOSE_1D with an F32 kernel, so an F16
// GGUF's upsample kernels get an F32 copy on the weight backend (exact),
// instead of a cast node in every U-Net step or the op going to the CPU.
// Returns false, with the F16 kernels still bound, when the copies do not fit.
bool widenUpsampleKernels(DiffusionPolicyInternal& m) {
  std::vector<DpAffine*> narrow;
  for (DpUnetLevelWeights& lw : m.unet.up) {
    if (lw.resample.w->type == GGML_TYPE_F16) {
      narrow.push_back(&lw.resample);
    }
  }
  if (narrow.empty()) {
    return true;
  }
  ggml_init_params ip{};
  ip.mem_size = narrow.size() * ggml_tensor_overhead();
  ip.no_alloc = true;
  m.ctxWide = ggml_init(ip);
  if (m.ctxWide == nullptr) {
    throw std::runtime_error(std::string(LOAD_WHO) + ": ggml_init failed");
  }
  std::vector<ggml_tensor*> wide;
  for (const DpAffine* a : narrow) {
    wide.push_back(
        ggml_new_tensor(m.ctxWide, GGML_TYPE_F32, GGML_MAX_DIMS, a->w->ne));
  }
  m.bufWide = ggml_backend_alloc_ctx_tensors_from_buft(
      m.ctxWide, ggml_backend_get_default_buffer_type(m.backend));
  if (m.bufWide == nullptr) {
    ggml_free(m.ctxWide);
    m.ctxWide = nullptr;
    return false;
  }
  ggml_backend_buffer_set_usage(m.bufWide, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  std::vector<ggml_fp16_t> half;
  std::vector<float> full;
  for (size_t i = 0; i < narrow.size(); ++i) {
    const int64_t n = ggml_nelements(narrow[i]->w);
    half.resize(static_cast<size_t>(n));
    full.resize(static_cast<size_t>(n));
    ggml_backend_tensor_get(
        narrow[i]->w, half.data(), 0, ggml_nbytes(narrow[i]->w));
    ggml_fp16_to_fp32_row(half.data(), full.data(), n);
    ggml_backend_tensor_set(wide[i], full.data(), 0, ggml_nbytes(wide[i]));
    narrow[i]->w = wide[i];
  }
  return true;
}

void bindWeights(DiffusionPolicyInternal& m) {
  const DpVitHparams& v = m.hp.vit;
  const DpObsHparams& o = m.hp.obs;
  const int64_t d = v.embed_dim;
  for (size_t c = 0; c < o.rgb_keys.size(); ++c) {
    const std::string p = "vit." + std::to_string(c) + ".";
    auto get = [&](const std::string& n) { return mustGet(m, p + n); };
    DpVitWeights w;
    w.patch_w = get("patch_embed.weight");
    expectShape(
        w.patch_w,
        "patch_embed.weight",
        {v.patch_size, v.patch_size, o.image_channels, d});
    expectWeightType(w.patch_w, p + "patch_embed.weight");
    w.cls_token = get("cls_token");
    expectShape(w.cls_token, "cls_token", {d});
    w.pos_embed = get("pos_embed");
    expectShape(w.pos_embed, "pos_embed", {d, v.num_tokens});
    // Shape checks turn a bad file into a load error; a wrong length would
    // otherwise reach a ggml broadcast assert, which aborts the process.
    auto vec = [&](const std::string& n, int64_t len) {
      ggml_tensor* t = get(n);
      expectShape(t, (p + n).c_str(), {len});
      return t;
    };
    auto mat = [&](const std::string& n, int64_t in, int64_t out) {
      ggml_tensor* t = get(n);
      expectShape(t, (p + n).c_str(), {in, out});
      expectWeightType(t, p + n);
      return t;
    };
    w.norm_pre_w = vec("norm_pre.weight", d);
    w.norm_pre_b = vec("norm_pre.bias", d);
    w.norm_w = vec("norm.weight", d);
    w.norm_b = vec("norm.bias", d);
    for (int i = 0; i < v.num_blocks; ++i) {
      const std::string b = "blk." + std::to_string(i) + ".";
      DpVitBlockWeights bw;
      bw.ln1_w = vec(b + "ln1.weight", d);
      bw.ln1_b = vec(b + "ln1.bias", d);
      bw.qkv_w = mat(b + "attn_qkv.weight", d, 3 * d);
      bw.qkv_b = vec(b + "attn_qkv.bias", 3 * d);
      bw.out_w = mat(b + "attn_out.weight", d, d);
      bw.out_b = vec(b + "attn_out.bias", d);
      bw.ln2_w = vec(b + "ln2.weight", d);
      bw.ln2_b = vec(b + "ln2.bias", d);
      bw.fc1_w = mat(b + "fc1.weight", d, v.mlp_dim);
      bw.fc1_b = vec(b + "fc1.bias", v.mlp_dim);
      bw.fc2_w = mat(b + "fc2.weight", v.mlp_dim, d);
      bw.fc2_b = vec(b + "fc2.bias", d);
      w.blocks.push_back(bw);
    }
    m.vits.push_back(std::move(w));
  }
  std::vector<std::string> normKeys = o.rgb_keys;
  normKeys.insert(normKeys.end(), o.low_dim_keys.begin(), o.low_dim_keys.end());
  normKeys.emplace_back("action");
  for (const std::string& k : normKeys) {
    mustGet(m, "normalizer." + k + ".scale");
    mustGet(m, "normalizer." + k + ".offset");
  }
  bindUnet(m);
}

// Normalizers are copied to the host, so this runs after loadWeights.
void readNormalizers(DiffusionPolicyInternal& m) {
  const DpObsHparams& o = m.hp.obs;
  for (const std::string& key : o.rgb_keys) {
    m.rgbNorm.push_back(readNormalizer(m, key, DP_RGB_NORMALIZER_ELEMS));
  }
  for (size_t i = 0; i < o.low_dim_keys.size(); ++i) {
    m.lowDimNorm.push_back(
        readNormalizer(m, o.low_dim_keys[i], o.low_dim_dims[i]));
  }
  m.actionNorm = readNormalizer(m, "action", m.hp.action.dim);
  // Unnormalise divides by the scale.
  for (float sc : m.actionNorm.scale) {
    if (sc == 0.0f || !std::isfinite(sc)) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": normalizer.action.scale has a zero entry");
    }
  }
}

// Host patchify: [K = C*p*p, num_patches] per frame, K ordered (c, kh, kw)
// like the flattened Conv2d kernel, patches row-major over the grid as timm
// flattens them. The rgb normalizer is applied on the way. Patch embed is
// then one matmul, which every backend has, instead of conv2d/im2col.
// readNormalizers only accepts a scalar rgb normalizer.
void patchifyFrame(
    const float* chw, const DpVitHparams& v, int channels,
    const DpNormalizer& norm, float* out) {
  const int p = v.patch_size;
  const int s = v.image_size;
  const size_t k = static_cast<size_t>(channels) * p * p;
  const float sc = norm.scale[0];
  const float of = norm.offset[0];
  for (int py = 0; py < v.grid; ++py) {
    for (int px = 0; px < v.grid; ++px) {
      float* dst = out + (static_cast<size_t>(py) * v.grid + px) * k;
      for (int c = 0; c < channels; ++c) {
        for (int kh = 0; kh < p; ++kh) {
          const float* row = chw + static_cast<size_t>(c) * s * s +
                             static_cast<size_t>(py * p + kh) * s + px * p;
          for (int kw = 0; kw < p; ++kw) {
            *dst++ = row[kw] * sc + of;
          }
        }
      }
    }
  }
}

// Allocates `gf` on the GPU scheduler or the CPU allocator and returns the op
// names the scheduler placed off the GPU. Warns once per graph kind and model.
std::vector<std::string> allocGraph(
    DiffusionPolicyInternal& m, DpGraphRun& run, ggml_cgraph* gf, int maxNodes,
    const char* what) {
  std::set<std::string> ops;
  bool allocated = false;
  if (m.hasGpu) {
    // The scheduler runs ops the GPU lacks on CPU instead of failing.
    ggml_backend_t backends[] = {m.backend, m.backendCpu};
    run.sched = ggml_backend_sched_new(
        backends,
        nullptr,
        2,
        maxNodes,
        /*parallel=*/false,
        /*op_offload=*/true);
    allocated =
        run.sched != nullptr && ggml_backend_sched_alloc_graph(run.sched, gf);
    if (allocated) {
      for (int i = 0; i < ggml_graph_n_nodes(gf); ++i) {
        ggml_tensor* node = ggml_graph_node(gf, i);
        if (ggml_backend_sched_get_tensor_backend(run.sched, node) !=
            m.backend) {
          ops.insert(ggml_op_desc(node));
        }
      }
      if (!ops.empty() && m.warnedFallback.insert(what).second) {
        std::string list;
        for (const auto& op : ops) {
          list += (list.empty() ? "" : ", ") + op;
        }
        QLOG_IF(
            Priority::WARNING,
            std::string("DiffusionPolicyModel: ") + what + " ops off " +
                m.backendName + ": " + list);
      }
    }
  } else {
    run.allocr =
        ggml_gallocr_new(ggml_backend_get_default_buffer_type(m.backend));
    allocated =
        run.allocr != nullptr && ggml_gallocr_alloc_graph(run.allocr, gf);
  }
  if (!allocated) {
    throw std::runtime_error(
        std::string(WHO) + ": " + what + " graph alloc failed");
  }
  return {ops.begin(), ops.end()};
}

void computeGraph(
    DiffusionPolicyInternal& m, DpGraphRun& run, ggml_cgraph* gf,
    const char* what) {
  const ggml_status st = run.sched != nullptr
                             ? ggml_backend_sched_graph_compute(run.sched, gf)
                             : ggml_backend_graph_compute(m.backend, gf);
  if (st != GGML_STATUS_SUCCESS) {
    throw std::runtime_error(
        std::string(WHO) + ": " + what + " compute failed");
  }
}

std::vector<float> fetchTensor(ggml_tensor* t) {
  std::vector<float> out(static_cast<size_t>(ggml_nelements(t)));
  ggml_backend_tensor_get(t, out.data(), 0, ggml_nbytes(t));
  return out;
}

void setTensor(ggml_tensor* t, const std::vector<float>& v) {
  ggml_backend_tensor_set(t, v.data(), 0, v.size() * sizeof(float));
}

void buildUnetGraph(DiffusionPolicyInternal& m, DpUnetGraph& g, bool capture) {
  const DpUnetHparams& u = m.hp.unet;
  const DpUnetWeights& w = m.unet;
  const int levels = static_cast<int>(u.down_dims.size());
  // Down and up residual blocks, the middle ones, and one block's worth each
  // for the step encoder and the final conv.
  const int blocks = RES_BLOCKS_PER_LEVEL * (2 * levels - 1) + MID_BLOCKS + 2;
  const int maxNodes = GRAPH_NODES_FIXED + blocks * GRAPH_NODES_PER_UNET_BLOCK;
  ggml_init_params ip{
      ggml_tensor_overhead() * maxNodes +
          ggml_graph_overhead_custom(maxNodes, false),
      nullptr,
      /*no_alloc=*/true};
  g.run.ctx = ggml_init(ip);
  if (g.run.ctx == nullptr) {
    throw std::runtime_error(std::string(WHO) + ": ggml_init failed");
  }
  ggml_context* ctx = g.run.ctx;
  g.gf = ggml_new_graph_custom(ctx, maxNodes, false);
  auto stage = [&](const std::string& name, ggml_tensor* t) {
    if (capture) {
      ggml_set_output(t);
      g.stages.emplace_back(name, t);
    }
  };

  g.sample =
      ggml_new_tensor_2d(ctx, GGML_TYPE_F32, m.hp.action.horizon, u.input_dim);
  g.t_sin = ggml_new_tensor_1d(ctx, GGML_TYPE_F32, u.step_embed_dim);
  g.cond = ggml_new_tensor_1d(ctx, GGML_TYPE_F32, m.hp.obs.global_cond_dim);
  ggml_set_input(g.sample);
  ggml_set_input(g.t_sin);
  ggml_set_input(g.cond);

  ggml_tensor* te = linear(ctx, g.t_sin, w.step_fc1.w, w.step_fc1.b);
  te = linear(ctx, mish(ctx, te), w.step_fc2.w, w.step_fc2.b);
  stage("unet.t_embed", te);
  ggml_tensor* condAct = mish(ctx, ggml_concat(ctx, te, g.cond, 0));

  ggml_tensor* x = g.sample;
  std::vector<ggml_tensor*> skips;
  for (int l = 0; l < levels; ++l) {
    const DpUnetLevelWeights& lw = w.down[l];
    const std::string p = "unet.down_" + std::to_string(l) + ".";
    for (int r = 0; r < RES_BLOCKS_PER_LEVEL; ++r) {
      x = resBlock(ctx, x, condAct, lw.res[r], u);
      stage(p + "res" + std::to_string(r), x);
    }
    skips.push_back(x);
    if (lw.resample.w != nullptr) {
      x = conv1d(ctx, x, lw.resample, RESAMPLE_STRIDE, DOWNSAMPLE_PAD);
      stage(p + "downsample", x);
    }
  }
  for (int j = 0; j < MID_BLOCKS; ++j) {
    x = resBlock(ctx, x, condAct, w.mid[j], u);
    stage("unet.mid_" + std::to_string(j), x);
  }
  // The first level's skip is never consumed, as in UMI.
  for (size_t i = 0; i < w.up.size(); ++i) {
    const DpUnetLevelWeights& lw = w.up[i];
    const std::string p = "unet.up_" + std::to_string(i) + ".";
    x = ggml_concat(ctx, x, skips.back(), 1);
    skips.pop_back();
    for (int r = 0; r < RES_BLOCKS_PER_LEVEL; ++r) {
      x = resBlock(ctx, x, condAct, lw.res[r], u);
      stage(p + "res" + std::to_string(r), x);
    }
    x = convTranspose1d(ctx, x, lw.resample, RESAMPLE_STRIDE, UPSAMPLE_PAD);
    stage(p + "upsample", x);
  }
  x = convBlock(ctx, x, w.final_conv, w.final_gn, u, FINAL_CONV_GROUPS);
  x = conv1d(ctx, x, w.final_out, 1, 0);
  ggml_set_output(x);
  g.out = x;
  if (capture) {
    g.stages.emplace_back("unet.final_conv_out", x);
  }
  for (auto& s : g.stages) {
    ggml_build_forward_expand(g.gf, s.second);
  }
  ggml_build_forward_expand(g.gf, g.out);

  g.fallbackOps = allocGraph(m, g.run, g.gf, maxNodes, "U-Net");
}

// (rows, cols) row-major to (cols, rows) row-major.
std::vector<float> transpose(const float* src, int rows, int cols) {
  std::vector<float> out(static_cast<size_t>(rows) * cols);
  for (int r = 0; r < rows; ++r) {
    for (int c = 0; c < cols; ++c) {
      out[static_cast<size_t>(c) * rows + r] =
          src[static_cast<size_t>(r) * cols + c];
    }
  }
  return out;
}

// UMI SinusoidalPosEmb: [sin(t * f_i), cos(t * f_i)], f_i =
// max_period^(-i / (half - 1)).
std::vector<float> sinusoidalEmbedding(const DpUnetHparams& u, int timestep) {
  const int half = u.step_embed_dim / 2;
  const float rate = std::log(u.sinusoidal_max_period) / float(half - 1);
  std::vector<float> emb(static_cast<size_t>(u.step_embed_dim));
  for (int i = 0; i < half; ++i) {
    const float arg = float(timestep) * std::exp(-rate * float(i));
    emb[i] = std::sin(arg);
    emb[half + i] = std::cos(arg);
  }
  return emb;
}

// One U-Net evaluation. `sample` and the result are (horizon, dim)
// row-major. Every input is rewritten: the allocator may reuse input memory
// for later nodes.
std::vector<float> runUnet(
    DiffusionPolicyInternal& m, DpUnetGraph& g,
    const std::vector<float>& globalCond, const float* sample, int timestep,
    DpDenoiseTrace* trace) {
  const int horizon = m.hp.action.horizon;
  const int dim = m.hp.action.dim;
  const std::vector<float> tSin = sinusoidalEmbedding(m.hp.unet, timestep);
  setTensor(g.sample, transpose(sample, horizon, dim));
  setTensor(g.t_sin, tSin);
  setTensor(g.cond, globalCond);
  computeGraph(m, g.run, g.gf, "U-Net");
  if (trace != nullptr) {
    (*trace)["unet.t_sinusoidal"] = tSin;
    for (auto& s : g.stages) {
      (*trace)[s.first] = fetchTensor(s.second);
    }
  }
  return transpose(fetchTensor(g.out).data(), dim, horizon);
}

void expectCond(const DiffusionPolicyInternal& m, size_t condLen) {
  if (condLen != static_cast<size_t>(m.hp.obs.global_cond_dim)) {
    throw std::invalid_argument(
        std::string(WHO) + ": global cond has " + std::to_string(condLen) +
        " floats, expected " + std::to_string(m.hp.obs.global_cond_dim));
  }
}

double elapsedMs(std::chrono::steady_clock::time_point since) {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now() - since)
      .count();
}

// One ViT per camera, all frames of a camera batched. Inputs: each camera's
// `patches`; outputs: each camera's `cls`, plus the stages when `capture`.
void buildEncoderGraph(
    DiffusionPolicyInternal& m, DpEncoderGraph& g, bool capture) {
  const DpVitHparams& v = m.hp.vit;
  const DpObsHparams& o = m.hp.obs;
  const int64_t d = v.embed_dim;
  const int64_t kPatch =
      static_cast<int64_t>(o.image_channels) * v.patch_size * v.patch_size;
  const int maxNodes =
      GRAPH_NODES_FIXED +
      static_cast<int>(o.rgb_keys.size()) *
          (GRAPH_NODES_FIXED + v.num_blocks * GRAPH_NODES_PER_VIT_BLOCK);
  ggml_init_params ip{
      ggml_tensor_overhead() * maxNodes +
          ggml_graph_overhead_custom(maxNodes, false),
      nullptr,
      /*no_alloc=*/true};
  g.run.ctx = ggml_init(ip);
  if (g.run.ctx == nullptr) {
    throw std::runtime_error(std::string(WHO) + ": ggml_init failed");
  }
  ggml_context* ctx = g.run.ctx;
  g.gf = ggml_new_graph_custom(ctx, maxNodes, false);
  ggml_cgraph* gf = g.gf;

  std::vector<DpCameraGraph>& cams = g.cams;
  cams.resize(o.rgb_keys.size());
  for (size_t c = 0; c < cams.size(); ++c) {
    const DpVitWeights& w = m.vits[c];
    const int64_t nf = o.rgb_horizons[c];
    DpCameraGraph& cg = cams[c];
    const std::string pre = c == 0 ? "" : "cam" + std::to_string(c) + ".";
    auto stage = [&](const std::string& name, ggml_tensor* t) {
      if (capture) {
        ggml_set_output(t);
        cg.stages.emplace_back(pre + name, t);
      }
    };

    cg.patches =
        ggml_new_tensor_3d(ctx, GGML_TYPE_F32, kPatch, v.num_patches, nf);
    ggml_set_input(cg.patches);
    ggml_tensor* x = ggml_mul_mat(
        ctx, ggml_reshape_2d(ctx, w.patch_w, kPatch, d), cg.patches);
    stage("vit.patch_embed_out", x);

    ggml_tensor* cls =
        ggml_repeat_4d(ctx, toF32(ctx, w.cls_token), d, 1, nf, 1);
    x = ggml_concat(ctx, cls, x, 1); // [D, T, frames], CLS first
    x = ggml_add(ctx, x, toF32(ctx, w.pos_embed));
    x = layerNorm(ctx, x, w.norm_pre_w, w.norm_pre_b, v.layer_norm_eps);
    stage("vit.pos_embed_cls_norm_pre_out", x);

    for (int i = 0; i < v.num_blocks; ++i) {
      x = vitBlock(ctx, x, w.blocks[i], v);
      stage("vit.blk_" + std::to_string(i) + ".out", x);
    }
    x = layerNorm(ctx, x, w.norm_w, w.norm_b, v.layer_norm_eps);
    stage("vit.final_norm_out", x);

    cg.cls = ggml_cont(ctx, ggml_view_2d(ctx, x, d, nf, x->nb[2], 0));
    ggml_set_output(cg.cls);
    if (capture) {
      cg.stages.emplace_back(pre + "encoder.cls_per_frame", cg.cls);
    }
    for (auto& s : cg.stages) {
      ggml_build_forward_expand(gf, s.second);
    }
    ggml_build_forward_expand(gf, cg.cls);
  }

  g.fallbackOps = allocGraph(m, g.run, gf, maxNodes, "encoder");
}

// A failed build leaves no cache behind, so the next call retries.
DpEncoderGraph& cachedEncoderGraph(DiffusionPolicyInternal& m) {
  if (m.encoderGraph == nullptr) {
    auto g = std::make_unique<DpEncoderGraph>();
    buildEncoderGraph(m, *g, false);
    m.encoderGraph = std::move(g);
  }
  return *m.encoderGraph;
}

DpUnetGraph& cachedUnetGraph(DiffusionPolicyInternal& m) {
  if (m.unetGraph == nullptr) {
    auto g = std::make_unique<DpUnetGraph>();
    buildUnetGraph(m, *g, false);
    m.unetGraph = std::move(g);
  }
  return *m.unetGraph;
}

// Pixel centers sit at index + 0.5 (align_corners=False).
constexpr double HALF_PIXEL = 0.5;

// One output column's (or row's) two source taps and the weight of `hi`.
struct DpLerpTap {
  int lo;
  int hi;
  double w;
};

// PyTorch's upsample_bilinear2d source index with align_corners=False:
// src = (dst + 0.5) * in / out - 0.5, clamped at 0, `hi` clamped at the edge.
std::vector<DpLerpTap> dpLerpTaps(int inSide, int outSide, int offset) {
  const double scale = static_cast<double>(inSide) / outSide;
  std::vector<DpLerpTap> taps(static_cast<size_t>(outSide));
  for (int i = 0; i < outSide; ++i) {
    const double src = std::max(0.0, (i + HALF_PIXEL) * scale - HALF_PIXEL);
    const int lo = std::min(static_cast<int>(src), inSide - 1);
    const int hi = std::min(lo + 1, inSide - 1);
    taps[static_cast<size_t>(i)] = {lo + offset, hi + offset, src - lo};
  }
  return taps;
}

} // namespace

int dpCropSide(int side, double ratio) {
  return static_cast<int>(static_cast<double>(side) * ratio);
}

int dpCropOffset(int side, int crop) {
  const int diff = side - crop;
  int offset = diff / 2;
  // An odd diff is an exact .5, which Python's round sends to the even side.
  if (diff % 2 != 0 && offset % 2 != 0) {
    ++offset;
  }
  return offset;
}

void dpCenterCropResize(
    const float* chw, int channels, int side, double ratio, float* out) {
  const int crop = dpCropSide(side, ratio);
  const std::vector<DpLerpTap> taps =
      dpLerpTaps(crop, side, dpCropOffset(side, crop));
  const size_t plane = static_cast<size_t>(side) * side;
  for (int c = 0; c < channels; ++c) {
    const float* src = chw + plane * c;
    float* dst = out + plane * c;
    for (const DpLerpTap& ty : taps) {
      const float* rowLo = src + static_cast<size_t>(ty.lo) * side;
      const float* rowHi = src + static_cast<size_t>(ty.hi) * side;
      for (const DpLerpTap& tx : taps) {
        const double top = rowLo[tx.lo] + (rowLo[tx.hi] - rowLo[tx.lo]) * tx.w;
        const double bottom =
            rowHi[tx.lo] + (rowHi[tx.hi] - rowHi[tx.lo]) * tx.w;
        *dst++ = static_cast<float>(top + (bottom - top) * ty.w);
      }
    }
  }
}

DiffusionPolicyModel::DiffusionPolicyModel(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride, bool centerCrop)
    : impl_(std::make_unique<DiffusionPolicyInternal>()) {
  vla_backend_selection::loadBackendsOnce(backendsDir);
  DiffusionPolicyInternal& m = *impl_;
  m.centerCrop = centerCrop;
  selectBackend(m, forceCpu, backendOverride);
  openGguf(m, ggufPath);

  const std::string arch = ggufGetStrOr(m.gguf, "general.architecture", "");
  if (arch != "diffusion_policy") {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": expected general.architecture=diffusion_policy, "
        "got '" +
        arch + "'");
  }
  m.hp = readHparams(m.gguf);
  // Names and shapes only, so a bad file fails before the weights are read.
  bindWeights(m);

  // The widened upsample kernels live in their own buffer on the same
  // backend, so failing to fit them takes the same GPU-to-CPU fallback.
  if (!loadWeights(m, ggufPath) || !widenUpsampleKernels(m)) {
    if (!m.hasGpu) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": weight load failed on CPU");
    }
    if (vla_backend_selection::backendOverrideIsStrict(backendOverride)) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": " +
          vla_backend_selection::strictGpuRefusal(
              vla_backend_selection::StrictGpuFailure::WeightLoadFailed,
              backendOverride,
              m.backendName));
    }
    QLOG_IF(
        Priority::WARNING,
        "DiffusionPolicyModel: GPU weight load failed, falling back to CPU");
    // Frees the GPU weights when only the widen failed. After a failed load
    // loadWeightsAllocCopy already unwound; repeated so the CPU load never
    // starts from a tensor bound to a GPU buffer, and before the backend
    // that owns that buffer is freed.
    unwireTensors(m);
    m.freeGraphs();
    ggml_backend_free(m.backend);
    m.backend = m.backendCpu;
    m.hasGpu = false;
    const char* cpuName = ggml_backend_name(m.backendCpu);
    m.backendName = cpuName != nullptr ? cpuName : "CPU";
    if (!loadWeights(m, ggufPath) || !widenUpsampleKernels(m)) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": weight load failed on CPU");
    }
  }
  readNormalizers(m);

  const DiffusionPolicyHparams& hp = m.hp;
  hparams_.architecture = "diffusion_policy";
  hparams_.chunk_size = hp.action.horizon;
  hparams_.action_dim = hp.action.dim;
  hparams_.max_action_dim = hp.action.dim;
  hparams_.max_state_dim = hp.obs.low_dim_total;
  hparams_.vision_image_size = hp.vit.image_size;
  // Every frame of the obs history is one image buffer.
  hparams_.num_cameras = hp.obs.total_frames;
  hparams_.state_input_mode = VlaHparamsGeneric::StateInputMode::Continuous;
  hparams_.image_input_mode = VlaHparamsGeneric::ImageInputMode::Pixels;
}

DiffusionPolicyModel::~DiffusionPolicyModel() = default;

const DiffusionPolicyHparams& DiffusionPolicyModel::dpHparams() const {
  return impl_->hp;
}

std::string DiffusionPolicyModel::backendName() const {
  return impl_->backendName;
}

bool DiffusionPolicyModel::hasGpu() const { return impl_->hasGpu; }

bool DiffusionPolicyModel::centerCrop() const { return impl_->centerCrop; }

const std::vector<std::string>& DiffusionPolicyModel::lastFallbackOps() const {
  return impl_->lastFallbackOps;
}

std::vector<float> DiffusionPolicyModel::encodeObs(
    const float* const* frames, int nFrames, int imgWidth, int imgHeight,
    const float* lowDim, int lowDimLen, DpEncoderTrace* trace) {
  DiffusionPolicyInternal& m = *impl_;
  const DpVitHparams& v = m.hp.vit;
  const DpObsHparams& o = m.hp.obs;
  if (frames == nullptr || nFrames != o.total_frames ||
      imgWidth != v.image_size || imgHeight != v.image_size) {
    throw std::invalid_argument(
        std::string(WHO) + ": expected " + std::to_string(o.total_frames) +
        " frames of " + std::to_string(v.image_size) + "x" +
        std::to_string(v.image_size));
  }
  for (int i = 0; i < nFrames; ++i) {
    if (frames[i] == nullptr) {
      throw std::invalid_argument(std::string(WHO) + ": null frame");
    }
  }
  if (lowDimLen != o.low_dim_total || (lowDimLen > 0 && lowDim == nullptr)) {
    throw std::invalid_argument(
        std::string(WHO) + ": expected " + std::to_string(o.low_dim_total) +
        " low-dim floats, got " + std::to_string(lowDimLen));
  }
  const bool capture = trace != nullptr;
  const int64_t kPatch =
      static_cast<int64_t>(o.image_channels) * v.patch_size * v.patch_size;

  DpEncoderGraph captureGraph;
  DpEncoderGraph& g = capture ? captureGraph : cachedEncoderGraph(m);
  if (capture) {
    buildEncoderGraph(m, g, true);
  }
  m.lastFallbackOps = g.fallbackOps;
  std::vector<DpCameraGraph>& cams = g.cams;

  std::vector<float> patches;
  std::vector<float> cropped;
  const bool crop = m.centerCrop && v.crop_ratio > 0.0;
  if (crop) {
    cropped.resize(
        static_cast<size_t>(o.image_channels) * v.image_size * v.image_size);
  }
  int frame = 0;
  for (size_t c = 0; c < cams.size(); ++c) {
    const size_t perFrame = static_cast<size_t>(kPatch) * v.num_patches;
    patches.assign(perFrame * o.rgb_horizons[c], 0.0f);
    for (int t = 0; t < o.rgb_horizons[c]; ++t, ++frame) {
      const float* pixels = frames[frame];
      if (crop) {
        dpCenterCropResize(
            pixels,
            o.image_channels,
            v.image_size,
            v.crop_ratio,
            cropped.data());
        pixels = cropped.data();
      }
      patchifyFrame(
          pixels,
          v,
          o.image_channels,
          m.rgbNorm[c],
          patches.data() + perFrame * t);
    }
    ggml_backend_tensor_set(
        cams[c].patches, patches.data(), 0, patches.size() * sizeof(float));
  }

  computeGraph(m, g.run, g.gf, "encoder");

  std::vector<float> cond;
  cond.reserve(o.global_cond_dim);
  for (auto& cg : cams) {
    const std::vector<float> cls = fetchTensor(cg.cls);
    cond.insert(cond.end(), cls.begin(), cls.end());
    if (capture) {
      for (auto& s : cg.stages) {
        (*trace)[s.first] = fetchTensor(s.second);
      }
    }
  }

  const float* src = lowDim;
  for (size_t k = 0; k < o.low_dim_keys.size(); ++k) {
    const DpNormalizer& n = m.lowDimNorm[k];
    const int dim = o.low_dim_dims[k];
    const size_t len = static_cast<size_t>(dim) * o.low_dim_horizons[k];
    std::vector<float> normed(len);
    for (size_t i = 0; i < len; ++i) {
      normed[i] = src[i] * n.scale[i % dim] + n.offset[i % dim];
    }
    src += len;
    cond.insert(cond.end(), normed.begin(), normed.end());
    if (capture) {
      (*trace)["norm_obs." + o.low_dim_keys[k]] = std::move(normed);
    }
  }
  if (static_cast<int>(cond.size()) != o.global_cond_dim) {
    throw std::runtime_error(std::string(WHO) + ": global cond size mismatch");
  }
  if (capture) {
    (*trace)["encoder.global_cond"] = cond;
  }
  return cond;
}

const std::vector<std::string>&
DiffusionPolicyModel::lastDenoiseFallbackOps() const {
  return impl_->lastDenoiseFallbackOps;
}

std::vector<float> DiffusionPolicyModel::predictNoise(
    const std::vector<float>& globalCond, const float* sample, int timestep,
    DpDenoiseTrace* trace) {
  DiffusionPolicyInternal& m = *impl_;
  expectCond(m, globalCond.size());
  if (sample == nullptr || timestep < 0) {
    throw std::invalid_argument(
        std::string(WHO) + ": null sample or negative timestep");
  }
  DpUnetGraph captureGraph;
  DpUnetGraph& g = trace != nullptr ? captureGraph : cachedUnetGraph(m);
  if (trace != nullptr) {
    buildUnetGraph(m, g, true);
  }
  m.lastDenoiseFallbackOps = g.fallbackOps;
  return runUnet(m, g, globalCond, sample, timestep, trace);
}

std::vector<float> DiffusionPolicyModel::ddimStep(
    int timestep, const float* sample, const float* modelOut) const {
  const DpSchedulerHparams& s = impl_->hp.scheduler;
  if (sample == nullptr || modelOut == nullptr || timestep < 0 ||
      timestep >= s.num_train_timesteps) {
    throw std::invalid_argument(
        std::string(WHO) + ": ddimStep got a null input or a timestep outside "
                           "the training schedule");
  }
  // diffusers DDIMScheduler.step, epsilon prediction, eta 0 and
  // use_clipped_model_output false: the clamp changes x0 only, the direction
  // term keeps the raw model output.
  const int prev = timestep - s.num_train_timesteps / s.num_inference_steps;
  const double alpha = s.alphas_cumprod[timestep];
  const double alphaPrev =
      prev >= 0 ? s.alphas_cumprod[prev] : s.final_alpha_cumprod;
  const double sqrtAlpha = std::sqrt(alpha);
  const double sqrtBeta = std::sqrt(1.0 - alpha);
  const double sqrtAlphaPrev = std::sqrt(alphaPrev);
  const double sqrtBetaPrev = std::sqrt(1.0 - alphaPrev);
  const double range = s.clip_sample_range;
  const size_t n =
      static_cast<size_t>(impl_->hp.action.horizon) * impl_->hp.action.dim;
  std::vector<float> next(n);
  for (size_t i = 0; i < n; ++i) {
    const double eps = modelOut[i];
    double x0 = (double(sample[i]) - sqrtBeta * eps) / sqrtAlpha;
    if (s.clip_sample) {
      x0 = std::clamp(x0, -range, range);
    }
    next[i] = static_cast<float>(sqrtAlphaPrev * x0 + sqrtBetaPrev * eps);
  }
  return next;
}

std::vector<float> DiffusionPolicyModel::denoise(
    const std::vector<float>& globalCond, const float* noise,
    DpDenoiseTrace* trace) {
  DiffusionPolicyInternal& m = *impl_;
  expectCond(m, globalCond.size());
  if (noise == nullptr) {
    throw std::invalid_argument(std::string(WHO) + ": null noise");
  }
  const DpSchedulerHparams& s = m.hp.scheduler;
  const int dim = m.hp.action.dim;
  const size_t n = static_cast<size_t>(m.hp.action.horizon) * dim;
  const bool capture = trace != nullptr;

  DpUnetGraph captureGraph;
  DpUnetGraph& g = capture ? captureGraph : cachedUnetGraph(m);
  if (capture) {
    buildUnetGraph(m, g, true);
  }
  m.lastDenoiseFallbackOps = g.fallbackOps;
  std::vector<float> x(noise, noise + n);
  for (size_t k = 0; k < s.timesteps.size(); ++k) {
    const int t = s.timesteps[k];
    // U-Net internals are traced on the first step only, like the dumps.
    const std::vector<float> eps =
        runUnet(m, g, globalCond, x.data(), t, k == 0 ? trace : nullptr);
    std::vector<float> next = ddimStep(t, x.data(), eps.data());
    if (capture) {
      const std::string p = "ddim.step_" + std::to_string(k) + ".";
      (*trace)[p + "x_in"] = x;
      (*trace)[p + "unet_out"] = eps;
      (*trace)[p + "x_next"] = next;
    }
    x = std::move(next);
  }

  std::vector<float> action(n);
  for (size_t i = 0; i < n; ++i) {
    action[i] =
        (x[i] - m.actionNorm.offset[i % dim]) / m.actionNorm.scale[i % dim];
  }
  if (capture) {
    (*trace)["action.denoised_normalized"] = x;
    (*trace)["action.unnormalized"] = action;
  }
  return action;
}

bool DiffusionPolicyModel::infer(
    const float** images, int nImages, int imgWidth, int imgHeight,
    const float* state, int stateDim, const int32_t* /*langTokens*/,
    const bool* /*langMask*/, int /*langLen*/, const float* noise,
    float* actionsOut, int* nActionsOut, VlaTimingGeneric* timingOut) {
  if (actionsOut == nullptr || nActionsOut == nullptr || noise == nullptr) {
    return false;
  }
  // A shape mismatch or a ggml failure must surface as a failed run, not an
  // exception escaping into the addon's job loop.
  try {
    const auto start = std::chrono::steady_clock::now();
    const std::vector<float> cond =
        encodeObs(images, nImages, imgWidth, imgHeight, state, stateDim);
    const double visionMs = elapsedMs(start);
    const std::vector<float> actions = denoise(cond, noise);
    std::copy(actions.begin(), actions.end(), actionsOut);
    *nActionsOut = impl_->hp.action.horizon;
    if (timingOut != nullptr) {
      *timingOut = {};
      timingOut->vision_ms = visionMs;
      timingOut->total_ms = elapsedMs(start);
      timingOut->ode_ms = timingOut->total_ms - visionMs;
    }
    return true;
  } catch (const std::exception& e) {
    QLOG_IF(
        Priority::ERROR,
        std::string("DiffusionPolicy::infer failed: ") + e.what());
    return false;
  }
}

} // namespace qvac_lib_infer_vla_ggml
