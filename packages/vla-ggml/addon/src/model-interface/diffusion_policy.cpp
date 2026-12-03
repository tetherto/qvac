#ifndef _WIN32
#define _FILE_OFFSET_BITS 64
#endif

#include "model-interface/diffusion_policy.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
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

using Priority = qvac_lib_inference_addon_cpp::logger::Priority;

namespace qvac_lib_infer_vla_ggml {

namespace {

constexpr const char* WHO = "DiffusionPolicyModel";
constexpr const char* KV = "diffusion_policy.";

// Upper bounds on GGUF hparams. They only reject crafted or corrupt files
// before sizes feed allocations; real checkpoints sit far below them.
constexpr int MAX_IMAGE_SIZE = 4096;
constexpr int MAX_VIT_BLOCKS = 256;
constexpr int MAX_EMBED_DIM = 16384;
constexpr int MAX_MLP_DIM = 65536;
constexpr int MAX_FRAMES = 64;
constexpr int MAX_LOW_DIM_TOTAL = 65536;
constexpr int MAX_COND_DIM = 1 << 20;

// The converter only maps RGB ViTs.
constexpr int RGB_CHANNELS = 3;

// Graph capacity. One ViT block builds about 30 nodes; the margin keeps a
// later op change from overflowing the graph silently.
constexpr int GRAPH_NODES_PER_VIT_BLOCK = 64;
constexpr int GRAPH_NODES_FIXED = 256;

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
// across 24 blocks, and T <= 257 keeps the score matrix small.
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

} // namespace

struct DiffusionPolicyInternal {
  DiffusionPolicyHparams hp;
  std::vector<DpVitWeights> vits; // one per rgb key
  std::vector<DpNormalizer> rgbNorm;
  std::vector<DpNormalizer> lowDimNorm;
  DpNormalizer actionNorm;

  gguf_context* gguf = nullptr;
  ggml_context* ctxW = nullptr;
  ggml_backend_t backend = nullptr;
  ggml_backend_t backendCpu = nullptr;
  bool hasGpu = false;
  std::string backendName = "none";
  ggml_backend_buffer_t bufW = nullptr;

  std::vector<std::string> lastFallbackOps;

  ~DiffusionPolicyInternal() {
    if (bufW != nullptr) {
      ggml_backend_buffer_free(bufW);
    }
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
    return static_cast<int>(ggufRequireU32(g, key(k), WHO));
  };
  auto f32 = [&](const char* k) { return ggufRequireF32(g, key(k), WHO); };
  auto str = [&](const char* k) { return ggufRequireStr(g, key(k), WHO); };
  auto u32s = [&](const char* k) {
    return toInts(ggufRequireArray<uint32_t>(g, key(k), GGUF_TYPE_UINT32, WHO));
  };
  auto fail = [](const std::string& msg) {
    throw std::runtime_error(std::string(WHO) + ": " + msg);
  };

  DiffusionPolicyHparams hp;

  // Encoder variants the graph implements; anything else must not load and
  // run silently wrong.
  if (str("vit.activation") != "gelu") {
    fail("vit.activation must be 'gelu' (exact erf)");
  }
  if (!ggufRequireBool(g, key("vit.norm_pre"), WHO)) {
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
  if (v.image_size <= 0 || v.image_size > MAX_IMAGE_SIZE || v.patch_size <= 0 ||
      v.image_size % v.patch_size != 0 || v.num_blocks <= 0 ||
      v.num_blocks > MAX_VIT_BLOCKS || v.embed_dim <= 0 ||
      v.embed_dim > MAX_EMBED_DIM || v.num_heads <= 0 || v.head_dim <= 0 ||
      v.num_heads * v.head_dim != v.embed_dim || v.mlp_dim <= 0 ||
      v.mlp_dim > MAX_MLP_DIM || !(v.layer_norm_eps > 0.0f)) {
    fail("vit hparams out of range");
  }
  v.grid = v.image_size / v.patch_size;
  if (v.num_patches != v.grid * v.grid || v.num_tokens != v.num_patches + 1) {
    fail("vit.num_patches/num_tokens do not match image_size/patch_size");
  }

  DpObsHparams& o = hp.obs;
  o.rgb_keys = ggufRequireStrArray(g, key("obs.rgb_keys"), WHO);
  o.rgb_horizons = u32s("obs.rgb_horizons");
  const std::vector<int> imageShape = u32s("obs.image_shape");
  o.low_dim_keys = ggufRequireStrArray(g, key("obs.low_dim_keys"), WHO);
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
  for (int h : o.rgb_horizons) {
    if (h <= 0 || h > MAX_FRAMES) {
      fail("obs.rgb_horizons out of range");
    }
    o.total_frames += h;
  }
  if (o.total_frames > MAX_FRAMES) {
    fail("too many rgb frames");
  }
  for (size_t i = 0; i < o.low_dim_keys.size(); ++i) {
    if (o.low_dim_dims[i] <= 0 || o.low_dim_horizons[i] <= 0 ||
        o.low_dim_dims[i] > MAX_LOW_DIM_TOTAL ||
        o.low_dim_horizons[i] > MAX_FRAMES) {
      fail("obs.low_dim_dims/horizons out of range");
    }
    o.low_dim_total += o.low_dim_dims[i] * o.low_dim_horizons[i];
  }
  if (o.low_dim_total > MAX_LOW_DIM_TOTAL) {
    fail("obs low-dim total out of range");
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
      ggufRequireBool(g, key("unet.cond_predict_scale"), WHO);
  u.cond_dim = u32("unet.cond_dim");
  if (u.down_dims.empty() || u.input_dim <= 0 || u.kernel_size <= 0 ||
      u.n_groups <= 0 || u.step_embed_dim <= 0 || u.cond_dim > MAX_COND_DIM ||
      u.cond_dim != u.step_embed_dim + o.global_cond_dim) {
    fail("unet hparams out of range or cond_dim mismatch");
  }

  DpActionHparams& a = hp.action;
  a.horizon = u32("action.horizon");
  a.dim = u32("action.dim");
  a.rotation_rep = str("action.rotation_rep");
  if (a.horizon <= 0 || a.dim <= 0 || a.dim != u.input_dim) {
    fail("action.horizon/dim out of range or != unet.input_dim");
  }

  // The DDIM step 3b implements; other schedulers or prediction types must
  // be added there before they can load.
  DpSchedulerHparams& s = hp.scheduler;
  if (str("scheduler.type") != "ddim") {
    fail("scheduler.type must be 'ddim'");
  }
  s.num_train_timesteps = u32("scheduler.num_train_timesteps");
  s.num_inference_steps = u32("scheduler.num_inference_steps");
  s.timesteps = ggufRequireArray<int32_t>(
      g, key("scheduler.timesteps"), GGUF_TYPE_INT32, WHO);
  s.alphas_cumprod = ggufRequireArray<float>(
      g, key("scheduler.alphas_cumprod"), GGUF_TYPE_FLOAT32, WHO);
  s.final_alpha_cumprod = f32("scheduler.final_alpha_cumprod");
  s.clip_sample = ggufRequireBool(g, key("scheduler.clip_sample"), WHO);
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
  for (int t : s.timesteps) {
    if (t < 0 || t >= s.num_train_timesteps) {
      fail("scheduler.timesteps entry out of range");
    }
  }
  return hp;
}

void expectShape(
    const ggml_tensor* t, const char* name, std::initializer_list<int64_t> ne) {
  int i = 0;
  for (int64_t want : ne) {
    if (t->ne[i] != want) {
      throw std::runtime_error(
          std::string(WHO) + ": tensor " + name + " ne[" + std::to_string(i) +
          "]=" + std::to_string(t->ne[i]) + ", expected " +
          std::to_string(want));
    }
    ++i;
  }
  for (; i < GGML_MAX_DIMS; ++i) {
    if (t->ne[i] != 1) {
      throw std::runtime_error(
          std::string(WHO) + ": tensor " + name + " has extra dims");
    }
  }
}

std::vector<float>
readF32Tensor(const ggml_tensor* t, const std::string& name) {
  if (t->type != GGML_TYPE_F32) {
    throw std::runtime_error(std::string(WHO) + ": " + name + " must be F32");
  }
  std::vector<float> out(static_cast<size_t>(ggml_nelements(t)));
  if (t->buffer != nullptr) {
    ggml_backend_tensor_get(t, out.data(), 0, ggml_nbytes(t));
  } else {
    // CPU path: data points into the mmap'd GGUF.
    std::memcpy(out.data(), t->data, ggml_nbytes(t));
  }
  return out;
}

// GPU weights: allocate one device buffer for ctxW and read every tensor
// from the file into it.
bool loadWeightsToBackend(DiffusionPolicyInternal& m, const std::string& path) {
  m.bufW = ggml_backend_alloc_ctx_tensors_from_buft(
      m.ctxW, ggml_backend_get_default_buffer_type(m.backend));
  if (m.bufW == nullptr) {
    return false;
  }
  ggml_backend_buffer_set_usage(m.bufW, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  FILE* f = std::fopen(path.c_str(), "rb");
  if (f == nullptr) {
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
  return ok;
}

void openGguf(DiffusionPolicyInternal& m, const std::string& path) {
  gguf_init_params gp{};
  // GPU: tensors get a device buffer below. CPU: mmap, no heap copy.
  gp.no_alloc = m.hasGpu;
  gp.ctx = &m.ctxW;
  m.gguf = gguf_init_from_file(path.c_str(), gp);
  if (m.gguf == nullptr) {
    throw std::runtime_error(
        std::string(WHO) + ": gguf_init_from_file failed for " + path);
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
    throw std::runtime_error(std::string(WHO) + ": no CPU backend available");
  }
  m.backendCpu = ggml_backend_dev_init(cpuDev, nullptr);
  if (m.backendCpu == nullptr) {
    throw std::runtime_error(std::string(WHO) + ": failed to init CPU backend");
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
          std::string(WHO) + ": " +
          strictGpuRefusal(StrictGpuFailure::NoDevice, backendOverride));
    }
    return;
  }
  ggml_backend_t gpuBackend = ggml_backend_dev_init(gpu, nullptr);
  if (gpuBackend == nullptr) {
    if (strict) {
      throw std::runtime_error(
          std::string(WHO) + ": " +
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
        std::string(WHO) + ": tensor missing from GGUF: " + name);
  }
  return t;
}

DpNormalizer readNormalizer(
    DiffusionPolicyInternal& m, const std::string& key, int64_t wantElems,
    bool allowScalar) {
  const std::string base = "normalizer." + key;
  DpNormalizer n;
  n.scale = readF32Tensor(mustGet(m, base + ".scale"), base + ".scale");
  n.offset = readF32Tensor(mustGet(m, base + ".offset"), base + ".offset");
  const auto ok = [&](size_t sz) {
    return static_cast<int64_t>(sz) == wantElems || (allowScalar && sz == 1);
  };
  if (!ok(n.scale.size()) || n.offset.size() != n.scale.size()) {
    throw std::runtime_error(
        std::string(WHO) + ": " + base + " scale/offset size mismatch");
  }
  return n;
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
    w.cls_token = get("cls_token");
    expectShape(w.cls_token, "cls_token", {d});
    w.pos_embed = get("pos_embed");
    expectShape(w.pos_embed, "pos_embed", {d, v.num_tokens});
    w.norm_pre_w = get("norm_pre.weight");
    w.norm_pre_b = get("norm_pre.bias");
    w.norm_w = get("norm.weight");
    w.norm_b = get("norm.bias");
    for (int i = 0; i < v.num_blocks; ++i) {
      const std::string b = "blk." + std::to_string(i) + ".";
      DpVitBlockWeights bw;
      bw.ln1_w = get(b + "ln1.weight");
      bw.ln1_b = get(b + "ln1.bias");
      bw.qkv_w = get(b + "attn_qkv.weight");
      expectShape(bw.qkv_w, "attn_qkv.weight", {d, 3 * d});
      bw.qkv_b = get(b + "attn_qkv.bias");
      bw.out_w = get(b + "attn_out.weight");
      expectShape(bw.out_w, "attn_out.weight", {d, d});
      bw.out_b = get(b + "attn_out.bias");
      bw.ln2_w = get(b + "ln2.weight");
      bw.ln2_b = get(b + "ln2.bias");
      bw.fc1_w = get(b + "fc1.weight");
      expectShape(bw.fc1_w, "fc1.weight", {d, v.mlp_dim});
      bw.fc1_b = get(b + "fc1.bias");
      bw.fc2_w = get(b + "fc2.weight");
      expectShape(bw.fc2_w, "fc2.weight", {v.mlp_dim, d});
      bw.fc2_b = get(b + "fc2.bias");
      w.blocks.push_back(bw);
    }
    m.vits.push_back(std::move(w));
    m.rgbNorm.push_back(
        readNormalizer(m, o.rgb_keys[c], o.image_channels, true));
  }
  for (size_t i = 0; i < o.low_dim_keys.size(); ++i) {
    m.lowDimNorm.push_back(
        readNormalizer(m, o.low_dim_keys[i], o.low_dim_dims[i], false));
  }
  m.actionNorm = readNormalizer(m, "action", m.hp.action.dim, false);
}

// Host patchify: [K = C*p*p, num_patches] per frame, K ordered (c, kh, kw)
// like the flattened Conv2d kernel, patches row-major over the grid as timm
// flattens them. The rgb normalizer is applied on the way. Patch embed is
// then one matmul, which every backend has, instead of conv2d/im2col.
void patchifyFrame(
    const float* chw, const DpVitHparams& v, int channels,
    const DpNormalizer& norm, float* out) {
  const int p = v.patch_size;
  const int s = v.image_size;
  const size_t k = static_cast<size_t>(channels) * p * p;
  for (int py = 0; py < v.grid; ++py) {
    for (int px = 0; px < v.grid; ++px) {
      float* dst = out + (static_cast<size_t>(py) * v.grid + px) * k;
      for (int c = 0; c < channels; ++c) {
        const float sc = norm.scale.size() == 1 ? norm.scale[0] : norm.scale[c];
        const float of =
            norm.offset.size() == 1 ? norm.offset[0] : norm.offset[c];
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

struct DpGraphRun {
  ggml_context* ctx = nullptr;
  ggml_gallocr_t allocr = nullptr;
  ggml_backend_sched_t sched = nullptr;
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

} // namespace

DiffusionPolicyModel::DiffusionPolicyModel(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride)
    : impl_(std::make_unique<DiffusionPolicyInternal>()) {
  vla_backend_selection::loadBackendsOnce(backendsDir);
  DiffusionPolicyInternal& m = *impl_;
  selectBackend(m, forceCpu, backendOverride);
  openGguf(m, ggufPath);

  const std::string arch = ggufGetStrOr(m.gguf, "general.architecture", "");
  if (arch != "diffusion_policy") {
    throw std::runtime_error(
        std::string(WHO) +
        ": expected general.architecture=diffusion_policy, "
        "got '" +
        arch + "'");
  }
  m.hp = readHparams(m.gguf);

  if (m.hasGpu && !loadWeightsToBackend(m, ggufPath)) {
    if (vla_backend_selection::backendOverrideIsStrict(backendOverride)) {
      throw std::runtime_error(
          std::string(WHO) + ": " +
          vla_backend_selection::strictGpuRefusal(
              vla_backend_selection::StrictGpuFailure::WeightLoadFailed,
              backendOverride,
              m.backendName));
    }
    QLOG_IF(
        Priority::WARNING,
        "DiffusionPolicyModel: GPU weight load failed, falling back to CPU");
    if (m.bufW != nullptr) {
      ggml_backend_buffer_free(m.bufW);
      m.bufW = nullptr;
    }
    gguf_free(m.gguf);
    m.gguf = nullptr;
    ggml_free(m.ctxW);
    m.ctxW = nullptr;
    ggml_backend_free(m.backend);
    m.backend = m.backendCpu;
    m.hasGpu = false;
    const char* cpuName = ggml_backend_name(m.backendCpu);
    m.backendName = cpuName != nullptr ? cpuName : "CPU";
    openGguf(m, ggufPath);
  }
  bindWeights(m);

  const DiffusionPolicyHparams& hp = m.hp;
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
  const int64_t d = v.embed_dim;
  const int64_t kPatch =
      static_cast<int64_t>(o.image_channels) * v.patch_size * v.patch_size;

  DpGraphRun run;
  const int maxNodes =
      GRAPH_NODES_FIXED +
      static_cast<int>(o.rgb_keys.size()) *
          (GRAPH_NODES_FIXED + v.num_blocks * GRAPH_NODES_PER_VIT_BLOCK);
  ggml_init_params ip{
      ggml_tensor_overhead() * maxNodes +
          ggml_graph_overhead_custom(maxNodes, false),
      nullptr,
      /*no_alloc=*/true};
  run.ctx = ggml_init(ip);
  if (run.ctx == nullptr) {
    throw std::runtime_error(std::string(WHO) + ": ggml_init failed");
  }
  ggml_context* ctx = run.ctx;
  ggml_cgraph* gf = ggml_new_graph_custom(ctx, maxNodes, false);

  std::vector<DpCameraGraph> cams(o.rgb_keys.size());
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

  m.lastFallbackOps.clear();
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
      std::set<std::string> ops;
      for (int i = 0; i < ggml_graph_n_nodes(gf); ++i) {
        ggml_tensor* node = ggml_graph_node(gf, i);
        if (ggml_backend_sched_get_tensor_backend(run.sched, node) !=
            m.backend) {
          ops.insert(ggml_op_desc(node));
        }
      }
      m.lastFallbackOps.assign(ops.begin(), ops.end());
      if (!ops.empty()) {
        std::string list;
        for (const auto& op : ops) {
          list += (list.empty() ? "" : ", ") + op;
        }
        QLOG_IF(
            Priority::WARNING,
            "DiffusionPolicyModel: encoder ops off " + m.backendName + ": " +
                list);
      }
    }
  } else {
    run.allocr =
        ggml_gallocr_new(ggml_backend_get_default_buffer_type(m.backend));
    allocated =
        run.allocr != nullptr && ggml_gallocr_alloc_graph(run.allocr, gf);
  }
  if (!allocated) {
    throw std::runtime_error(std::string(WHO) + ": encoder graph alloc failed");
  }

  std::vector<float> patches;
  int frame = 0;
  for (size_t c = 0; c < cams.size(); ++c) {
    const size_t perFrame = static_cast<size_t>(kPatch) * v.num_patches;
    patches.assign(perFrame * o.rgb_horizons[c], 0.0f);
    for (int t = 0; t < o.rgb_horizons[c]; ++t, ++frame) {
      patchifyFrame(
          frames[frame],
          v,
          o.image_channels,
          m.rgbNorm[c],
          patches.data() + perFrame * t);
    }
    ggml_backend_tensor_set(
        cams[c].patches, patches.data(), 0, patches.size() * sizeof(float));
  }

  const ggml_status st = run.sched != nullptr
                             ? ggml_backend_sched_graph_compute(run.sched, gf)
                             : ggml_backend_graph_compute(m.backend, gf);
  if (st != GGML_STATUS_SUCCESS) {
    throw std::runtime_error(std::string(WHO) + ": encoder compute failed");
  }

  auto fetch = [](ggml_tensor* t) {
    std::vector<float> out(static_cast<size_t>(ggml_nelements(t)));
    ggml_backend_tensor_get(t, out.data(), 0, ggml_nbytes(t));
    return out;
  };

  std::vector<float> cond;
  cond.reserve(o.global_cond_dim);
  for (auto& cg : cams) {
    const std::vector<float> cls = fetch(cg.cls);
    cond.insert(cond.end(), cls.begin(), cls.end());
    if (capture) {
      for (auto& s : cg.stages) {
        (*trace)[s.first] = fetch(s.second);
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

std::vector<float> DiffusionPolicyModel::denoise(
    const std::vector<float>& /*globalCond*/, const float* /*noise*/) {
  throw std::runtime_error(
      std::string(WHO) +
      ": U-Net and DDIM loop not implemented yet (QVAC-29151 step 3b)");
}

bool DiffusionPolicyModel::infer(
    const float** images, int nImages, int imgWidth, int imgHeight,
    const float* state, int stateDim, const int32_t* /*langTokens*/,
    const bool* /*langMask*/, int /*langLen*/, const float* noise,
    float* actionsOut, int* nActionsOut, VlaTimingGeneric* timingOut) {
  if (actionsOut == nullptr || nActionsOut == nullptr || noise == nullptr) {
    return false;
  }
  const std::vector<float> cond =
      encodeObs(images, nImages, imgWidth, imgHeight, state, stateDim);
  const std::vector<float> actions = denoise(cond, noise);
  std::copy(actions.begin(), actions.end(), actionsOut);
  *nActionsOut = impl_->hp.action.horizon;
  if (timingOut != nullptr) {
    *timingOut = {};
  }
  return true;
}

} // namespace qvac_lib_infer_vla_ggml
