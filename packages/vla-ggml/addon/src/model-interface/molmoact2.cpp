#include "model-interface/molmoact2.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <utility>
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

// Prefix for GGUF load errors, so a missing key names the model.
constexpr const char* LOAD_WHO = "MolmoAct2";

constexpr const char* K_ARCH = "molmoact2";

// Upper bounds on graph nodes per phase: about 35 nodes per ViT block and 45
// per text block, with headroom for the connector, captures and leaves.
constexpr size_t K_VISION_GRAPH_SIZE = 4096;
constexpr size_t K_TEXT_GRAPH_SIZE = 8192;
// Tensor-struct slots in each graph's no_alloc context.
constexpr size_t K_GRAPH_TENSOR_SLOTS = 16384;

// MolmoAct2VisionBackbone rounds float pixels onto the uint8 grid before the
// ViT: x in [-1, 1] -> round((x + 1) / 2 * 255) / 255 * 2 - 1.
constexpr float K_U8_MAX = 255.0f;

// Sanity bounds that reject a crafted GGUF before any allocation is sized
// from it. Far above any MolmoAct2 variant.
constexpr int K_MAX_LAYERS = 512;
constexpr int K_MAX_DIM = 65536;
constexpr int K_MAX_VOCAB = 1 << 22;
constexpr int K_MAX_CAMERAS = 16;

double msSince(std::chrono::steady_clock::time_point t0) {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now() - t0)
      .count();
}

} // namespace

// ── Host-side helpers (pure, unit-tested) ───────────────────────────────────

std::vector<int32_t>
molmoact2BuildPoolingIndices(int gridSize, int poolH, int poolW) {
  if (gridSize <= 0 || poolH <= 0 || poolW <= 0) {
    throw std::invalid_argument("molmoact2BuildPoolingIndices: bad geometry");
  }
  const int outH = (gridSize + poolH - 1) / poolH;
  const int outW = (gridSize + poolW - 1) / poolW;
  std::vector<int32_t> idx;
  idx.reserve(static_cast<size_t>(outH) * outW * poolH * poolW);
  for (int r = 0; r < outH; ++r) {
    for (int c = 0; c < outW; ++c) {
      for (int dr = 0; dr < poolH; ++dr) {
        for (int dc = 0; dc < poolW; ++dc) {
          const int pr = r * poolH + dr;
          const int pc = c * poolW + dc;
          idx.push_back(
              (pr < gridSize && pc < gridSize) ? pr * gridSize + pc : -1);
        }
      }
    }
  }
  return idx;
}

std::vector<uint8_t> molmoact2BuildImageTokenMask(
    const int32_t* tokens, int nTokens, const std::vector<int>& imageTokenIds) {
  std::vector<uint8_t> mask(static_cast<size_t>(nTokens), 0);
  for (int i = 0; i < nTokens; ++i) {
    mask[i] =
        std::find(imageTokenIds.begin(), imageTokenIds.end(), tokens[i]) !=
                imageTokenIds.end()
            ? 1
            : 0;
  }
  return mask;
}

std::vector<float>
molmoact2BuildPrefillMask(const std::vector<uint8_t>& imageTokenMask) {
  const size_t n = imageTokenMask.size();
  std::vector<float> mask(n * n, -INFINITY);
  for (size_t q = 0; q < n; ++q) {
    for (size_t k = 0; k < n; ++k) {
      if (k <= q || (imageTokenMask[q] != 0 && imageTokenMask[k] != 0)) {
        mask[q * n + k] = 0.0f;
      }
    }
  }
  return mask;
}

std::vector<uint8_t> molmoact2BuildCrossMask(
    const int32_t* tokens, int nTokens, bool enabled,
    const std::vector<int>& maskedIds, int spanStart, int spanEnd) {
  std::vector<uint8_t> valid(static_cast<size_t>(nTokens), 1);
  if (!enabled) {
    return valid;
  }
  for (int i = 0; i < nTokens; ++i) {
    if (std::find(maskedIds.begin(), maskedIds.end(), tokens[i]) !=
        maskedIds.end()) {
      valid[i] = 0;
    }
  }
  // Pair each span start with the first unused end at or after it.
  int endSearch = 0;
  for (int i = 0; i < nTokens; ++i) {
    if (tokens[i] != spanStart) {
      continue;
    }
    endSearch = std::max(endSearch, i);
    while (endSearch < nTokens && tokens[endSearch] != spanEnd) {
      ++endSearch;
    }
    const int last = endSearch < nTokens ? endSearch : nTokens - 1;
    for (int j = i; j <= last; ++j) {
      valid[j] = 0;
    }
    if (endSearch >= nTokens) {
      break;
    }
    ++endSearch;
  }
  return valid;
}

// ── Weights and model state ─────────────────────────────────────────────────

namespace {

struct VisionBlockW {
  ggml_tensor* ln1_w;
  ggml_tensor* ln1_b;
  ggml_tensor* q_w;
  ggml_tensor* q_b;
  ggml_tensor* k_w;
  ggml_tensor* k_b;
  ggml_tensor* v_w;
  ggml_tensor* v_b;
  ggml_tensor* out_w;
  ggml_tensor* out_b;
  ggml_tensor* ln2_w;
  ggml_tensor* ln2_b;
  ggml_tensor* up_w;
  ggml_tensor* up_b;
  ggml_tensor* down_w;
  ggml_tensor* down_b;
};

struct TextBlockW {
  ggml_tensor* attn_norm;
  ggml_tensor* q_w;
  ggml_tensor* k_w;
  ggml_tensor* v_w;
  ggml_tensor* q_norm;
  ggml_tensor* k_norm;
  ggml_tensor* out_w;
  ggml_tensor* ffn_norm;
  ggml_tensor* gate_w;
  ggml_tensor* up_w;
  ggml_tensor* down_w;
};

// Allocator for one phase: gallocr on the CPU path, a scheduler over
// {gpu, cpu} on the GPU path. Cached across prefill() calls.
struct PhaseSched {
  ggml_gallocr_t galloc = nullptr;
  ggml_backend_sched_t sched = nullptr;
  size_t graph_cap = 0;
};

void phaseFree(PhaseSched& s) {
  if (s.sched != nullptr) {
    ggml_backend_sched_free(s.sched);
  }
  if (s.galloc != nullptr) {
    ggml_gallocr_free(s.galloc);
  }
  s = {};
}

} // namespace

struct MolmoAct2ModelInternal {
  MolmoAct2Hparams hp;
  std::string outtype;
  int max_position_embeddings = 0;

  gguf_context* gguf = nullptr;
  ggml_context* ctx_w = nullptr;
  ggml_backend_t backend = nullptr;
  ggml_backend_t backend_cpu = nullptr;
  bool has_gpu = false;
  std::string backend_name = "none";
  std::vector<ggml_backend_buffer_t> bufs_w;
  void* mmap_addr = nullptr;
  size_t mmap_size = 0;

  ggml_tensor* patch_w = nullptr;
  ggml_tensor* patch_b = nullptr;
  ggml_tensor* pos_embd = nullptr;
  std::vector<VisionBlockW> vblocks;
  ggml_tensor* pool_q_w = nullptr;
  ggml_tensor* pool_q_b = nullptr;
  ggml_tensor* pool_k_w = nullptr;
  ggml_tensor* pool_k_b = nullptr;
  ggml_tensor* pool_v_w = nullptr;
  ggml_tensor* pool_v_b = nullptr;
  ggml_tensor* pool_out_w = nullptr;
  ggml_tensor* pool_out_b = nullptr;
  ggml_tensor* proj_gate_w = nullptr;
  ggml_tensor* proj_up_w = nullptr;
  ggml_tensor* proj_down_w = nullptr;
  ggml_tensor* token_embd = nullptr;
  std::vector<TextBlockW> tblocks;
  ggml_tensor* output_norm = nullptr;

  PhaseSched sched_vision;
  PhaseSched sched_text;

  MolmoAct2ModelInternal() = default;
  MolmoAct2ModelInternal(const MolmoAct2ModelInternal&) = delete;
  MolmoAct2ModelInternal& operator=(const MolmoAct2ModelInternal&) = delete;

  ~MolmoAct2ModelInternal() {
    phaseFree(sched_vision);
    phaseFree(sched_text);
    for (ggml_backend_buffer_t b : bufs_w) {
      ggml_backend_buffer_free(b);
    }
    bufs_w.clear();
#ifndef _WIN32
    if (mmap_addr != nullptr) {
      munmap(mmap_addr, mmap_size);
    }
#endif
    if (gguf != nullptr) {
      gguf_free(gguf);
    }
    if (ctx_w != nullptr) {
      ggml_free(ctx_w);
    }
    if (backend != nullptr && backend != backend_cpu) {
      ggml_backend_free(backend);
    }
    if (backend_cpu != nullptr) {
      ggml_backend_free(backend_cpu);
    }
  }
};

namespace {

// ── Loading ─────────────────────────────────────────────────────────────────

std::string key(const char* suffix) {
  return std::string(K_ARCH) + "." + suffix;
}

int requireInt(gguf_context* g, const char* suffix) {
  return static_cast<int>(ggufRequireU32(g, key(suffix), LOAD_WHO));
}

void requireStrEquals(
    gguf_context* g, const char* suffix, const char* expected) {
  const std::string v = ggufRequireStr(g, key(suffix), LOAD_WHO);
  if (v != expected) {
    throw std::runtime_error(
        "MolmoAct2: unsupported " + key(suffix) + "='" + v + "' (expected '" +
        expected + "')");
  }
}

void readHparams(MolmoAct2ModelInternal& m) {
  gguf_context* g = m.gguf;
  MolmoAct2Hparams& h = m.hp;
  m.outtype = ggufRequireStr(g, key("outtype"), LOAD_WHO);

  h.vision_image_size = requireInt(g, "vision.image_size");
  h.vision_patch_size = requireInt(g, "vision.patch_size");
  h.vision_num_patches = requireInt(g, "vision.num_patches");
  h.vision_hidden_size = requireInt(g, "vision.hidden_size");
  h.vision_num_heads = requireInt(g, "vision.num_heads");
  h.vision_head_dim = requireInt(g, "vision.head_dim");
  h.vision_ffn_length = requireInt(g, "vision.ffn_length");
  h.vision_num_layers = requireInt(g, "vision.num_layers");
  h.vision_feature_layers = ggufRequireArray<int32_t>(
      g, key("vision.feature_layers"), GGUF_TYPE_INT32, LOAD_WHO);
  h.vision_layer_norm_eps =
      ggufRequireF32(g, key("vision.layer_norm_eps"), LOAD_WHO);
  h.vision_requantize_uint8 =
      ggufRequireBool(g, key("vision.requantize_uint8"), LOAD_WHO);
  requireStrEquals(g, "vision.activation", "gelu_pytorch_tanh");

  const std::vector<int> pool = ggufRequireArray<int32_t>(
      g, key("connector.pool_size"), GGUF_TYPE_INT32, LOAD_WHO);
  if (pool.size() != 2) {
    throw std::runtime_error("MolmoAct2: connector.pool_size must have 2 dims");
  }
  h.pool_h = pool[0];
  h.pool_w = pool[1];
  h.pool_input_dim = requireInt(g, "connector.pool_input_dim");
  h.pool_hidden_size = requireInt(g, "connector.pool_hidden_size");
  h.pool_num_heads = requireInt(g, "connector.pool_num_heads");
  h.pool_head_dim = requireInt(g, "connector.pool_head_dim");
  if (requireInt(g, "connector.pool_num_kv_heads") != h.pool_num_heads) {
    throw std::runtime_error(
        "MolmoAct2: grouped attention pooling (pool_num_kv_heads != "
        "pool_num_heads) is not supported");
  }
  if (!ggufRequireBool(g, key("connector.pool_attention_mask"), LOAD_WHO)) {
    throw std::runtime_error(
        "MolmoAct2: connector.pool_attention_mask=false is not supported");
  }
  h.proj_ffn_length = requireInt(g, "connector.proj_ffn_length");
  requireStrEquals(g, "connector.proj_activation", "silu");
  h.connector_out_dim = requireInt(g, "connector.out_dim");
  h.tokens_per_image = requireInt(g, "connector.tokens_per_image");

  h.text_num_layers = requireInt(g, "text.num_layers");
  h.text_hidden_size = requireInt(g, "text.hidden_size");
  h.text_num_heads = requireInt(g, "text.num_heads");
  h.text_num_kv_heads = requireInt(g, "text.num_kv_heads");
  h.text_head_dim = requireInt(g, "text.head_dim");
  h.text_ffn_length = requireInt(g, "text.ffn_length");
  h.text_embd_rows = requireInt(g, "text.embd_rows");
  h.text_rope_freq_base =
      ggufRequireF32(g, key("text.rope_freq_base"), LOAD_WHO);
  h.text_rms_norm_eps = ggufRequireF32(g, key("text.rms_norm_eps"), LOAD_WHO);
  requireStrEquals(g, "text.rope_type", "neox");
  requireStrEquals(g, "text.qk_norm", "qwen3");
  requireStrEquals(g, "text.activation", "silu");
  m.max_position_embeddings = requireInt(g, "text.max_position_embeddings");

  h.eos_token = requireInt(g, "token.eos_token");
  h.image_patch_token = requireInt(g, "token.image_patch");
  // processing_molmoact2.IMAGE_TOKENS: every id flagged in token_type_ids.
  h.image_token_ids = {
      h.image_patch_token,
      requireInt(g, "token.image_col"),
      requireInt(g, "token.image_start_token"),
      requireInt(g, "token.low_res_image_start_token"),
      requireInt(g, "token.frame_start_token"),
      requireInt(g, "token.image_end_token"),
      requireInt(g, "token.frame_end_token"),
      requireInt(g, "token.image_low_res"),
  };
  h.cross_mask_enabled =
      ggufRequireStr(g, key("action_mode"), LOAD_WHO) == "both";
  h.cross_mask_token_ids = ggufRequireArray<int32_t>(
      g, key("expert.cross_mask_token_ids"), GGUF_TYPE_INT32, LOAD_WHO);
  const std::vector<int> span = ggufRequireArray<int32_t>(
      g, key("expert.cross_mask_span"), GGUF_TYPE_INT32, LOAD_WHO);
  if (span.size() != 2) {
    throw std::runtime_error(
        "MolmoAct2: expert.cross_mask_span must be [start, end]");
  }
  h.cross_mask_span_start = span[0];
  h.cross_mask_span_end = span[1];

  h.expert_num_layers = requireInt(g, "expert.num_layers");
  h.expert_context_kv_dim = requireInt(g, "expert.context_kv_dim");
  h.max_action_dim = requireInt(g, "max_action_dim");
  h.max_action_horizon = requireInt(g, "max_action_horizon");
}

void validateHparams(const MolmoAct2Hparams& h) {
  auto inRange = [](int v, int hi) { return v > 0 && v <= hi; };
  const int grid =
      h.vision_patch_size > 0 ? h.vision_image_size / h.vision_patch_size : 0;
  const int pooledH = h.pool_h > 0 ? (grid + h.pool_h - 1) / h.pool_h : 0;
  const int pooledW = h.pool_w > 0 ? (grid + h.pool_w - 1) / h.pool_w : 0;
  bool ok =
      inRange(h.vision_num_layers, K_MAX_LAYERS) &&
      inRange(h.text_num_layers, K_MAX_LAYERS) &&
      inRange(h.vision_hidden_size, K_MAX_DIM) &&
      inRange(h.vision_num_heads, K_MAX_DIM) &&
      inRange(h.vision_patch_size, K_MAX_DIM) &&
      inRange(h.text_hidden_size, K_MAX_DIM) &&
      inRange(h.text_num_heads, K_MAX_DIM) &&
      inRange(h.text_num_kv_heads, K_MAX_DIM) &&
      inRange(h.text_head_dim, K_MAX_DIM) &&
      inRange(h.text_embd_rows, K_MAX_VOCAB) && inRange(h.pool_h, K_MAX_DIM) &&
      inRange(h.pool_w, K_MAX_DIM) && inRange(h.pool_num_heads, K_MAX_DIM) &&
      h.vision_image_size % h.vision_patch_size == 0 &&
      grid * grid == h.vision_num_patches &&
      h.vision_num_heads * h.vision_head_dim == h.vision_hidden_size &&
      h.pool_num_heads * h.pool_head_dim == h.pool_hidden_size &&
      pooledH * pooledW == h.tokens_per_image &&
      h.text_num_heads % h.text_num_kv_heads == 0 &&
      static_cast<int>(h.vision_feature_layers.size()) * h.vision_hidden_size ==
          h.pool_input_dim &&
      h.connector_out_dim == h.text_hidden_size &&
      // The action expert block i cross-attends to LLM layer i's K/V.
      h.expert_num_layers == h.text_num_layers &&
      h.expert_context_kv_dim == h.text_num_kv_heads * h.text_head_dim;
  for (int l : h.vision_feature_layers) {
    ok = ok && l >= 0 && l < h.vision_num_layers;
  }
  if (!ok) {
    throw std::runtime_error(
        "MolmoAct2: GGUF hparams are out of range or inconsistent");
  }
}

ggml_tensor* mustGet(
    MolmoAct2ModelInternal& m, const std::string& name, int64_t ne0,
    int64_t ne1 = 1) {
  ggml_tensor* t = ggml_get_tensor(m.ctx_w, name.c_str());
  if (t == nullptr) {
    throw std::runtime_error("MolmoAct2: tensor missing from GGUF: " + name);
  }
  if (t->ne[0] != ne0 || t->ne[1] != ne1 || t->ne[2] != 1 || t->ne[3] != 1) {
    throw std::runtime_error(
        "MolmoAct2: tensor " + name + " has shape [" +
        std::to_string(t->ne[0]) + ", " + std::to_string(t->ne[1]) +
        "], expected [" + std::to_string(ne0) + ", " + std::to_string(ne1) +
        "]");
  }
  return t;
}

void bindWeights(MolmoAct2ModelInternal& m) {
  const MolmoAct2Hparams& h = m.hp;
  const int vd = h.vision_hidden_size;
  const int patchFlat = h.vision_patch_size * h.vision_patch_size * 3;
  m.patch_w = mustGet(m, "v.patch_embd.weight", patchFlat, vd);
  m.patch_b = mustGet(m, "v.patch_embd.bias", vd);
  m.pos_embd = mustGet(m, "v.position_embd.weight", vd, h.vision_num_patches);
  m.vblocks.resize(h.vision_num_layers);
  for (int i = 0; i < h.vision_num_layers; ++i) {
    const std::string p = "v.blk." + std::to_string(i) + ".";
    VisionBlockW& b = m.vblocks[i];
    b.ln1_w = mustGet(m, p + "ln1.weight", vd);
    b.ln1_b = mustGet(m, p + "ln1.bias", vd);
    b.q_w = mustGet(m, p + "attn_q.weight", vd, vd);
    b.q_b = mustGet(m, p + "attn_q.bias", vd);
    b.k_w = mustGet(m, p + "attn_k.weight", vd, vd);
    b.k_b = mustGet(m, p + "attn_k.bias", vd);
    b.v_w = mustGet(m, p + "attn_v.weight", vd, vd);
    b.v_b = mustGet(m, p + "attn_v.bias", vd);
    b.out_w = mustGet(m, p + "attn_out.weight", vd, vd);
    b.out_b = mustGet(m, p + "attn_out.bias", vd);
    b.ln2_w = mustGet(m, p + "ln2.weight", vd);
    b.ln2_b = mustGet(m, p + "ln2.bias", vd);
    b.up_w = mustGet(m, p + "ffn_up.weight", vd, h.vision_ffn_length);
    b.up_b = mustGet(m, p + "ffn_up.bias", h.vision_ffn_length);
    b.down_w = mustGet(m, p + "ffn_down.weight", h.vision_ffn_length, vd);
    b.down_b = mustGet(m, p + "ffn_down.bias", vd);
  }

  const int pin = h.pool_input_dim;
  const int ph = h.pool_hidden_size;
  m.pool_q_w = mustGet(m, "mm.pool.attn_q.weight", pin, ph);
  m.pool_q_b = mustGet(m, "mm.pool.attn_q.bias", ph);
  m.pool_k_w = mustGet(m, "mm.pool.attn_k.weight", pin, ph);
  m.pool_k_b = mustGet(m, "mm.pool.attn_k.bias", ph);
  m.pool_v_w = mustGet(m, "mm.pool.attn_v.weight", pin, ph);
  m.pool_v_b = mustGet(m, "mm.pool.attn_v.bias", ph);
  // attn_out maps the pooled heads back to the ViT width.
  m.pool_out_w = mustGet(m, "mm.pool.attn_out.weight", ph, vd);
  m.pool_out_b = mustGet(m, "mm.pool.attn_out.bias", vd);
  m.proj_gate_w = mustGet(m, "mm.proj.ffn_gate.weight", vd, h.proj_ffn_length);
  m.proj_up_w = mustGet(m, "mm.proj.ffn_up.weight", vd, h.proj_ffn_length);
  m.proj_down_w = mustGet(
      m, "mm.proj.ffn_down.weight", h.proj_ffn_length, h.connector_out_dim);

  const int td = h.text_hidden_size;
  const int qd = h.text_num_heads * h.text_head_dim;
  const int kvd = h.text_num_kv_heads * h.text_head_dim;
  m.token_embd = mustGet(m, "token_embd.weight", td, h.text_embd_rows);
  m.output_norm = mustGet(m, "output_norm.weight", td);
  m.tblocks.resize(h.text_num_layers);
  for (int i = 0; i < h.text_num_layers; ++i) {
    const std::string p = "blk." + std::to_string(i) + ".";
    TextBlockW& b = m.tblocks[i];
    b.attn_norm = mustGet(m, p + "attn_norm.weight", td);
    b.q_w = mustGet(m, p + "attn_q.weight", td, qd);
    b.k_w = mustGet(m, p + "attn_k.weight", td, kvd);
    b.v_w = mustGet(m, p + "attn_v.weight", td, kvd);
    b.q_norm = mustGet(m, p + "attn_q_norm.weight", h.text_head_dim);
    b.k_norm = mustGet(m, p + "attn_k_norm.weight", h.text_head_dim);
    b.out_w = mustGet(m, p + "attn_output.weight", qd, td);
    b.ffn_norm = mustGet(m, p + "ffn_norm.weight", td);
    b.gate_w = mustGet(m, p + "ffn_gate.weight", td, h.text_ffn_length);
    b.up_w = mustGet(m, p + "ffn_up.weight", td, h.text_ffn_length);
    b.down_w = mustGet(m, p + "ffn_down.weight", h.text_ffn_length, td);
  }
}

void unwireTensors(MolmoAct2ModelInternal& m) {
  const int64_t n = gguf_get_n_tensors(m.gguf);
  for (int64_t i = 0; i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctx_w, gguf_get_tensor_name(m.gguf, i));
    if (t != nullptr) {
      t->data = nullptr;
      t->buffer = nullptr;
    }
  }
  for (ggml_backend_buffer_t b : m.bufs_w) {
    ggml_backend_buffer_free(b);
  }
  m.bufs_w.clear();
}

#ifndef _WIN32
// Zero-copy path for devices that can wrap host memory (CPU, Apple Metal):
// mmap the file and point every tensor into the mapping, so the f32 GGUF
// (larger than half of a 24 GB machine's RAM) stays in the page cache instead
// of being read into anonymous memory. Same scheme as smolvla's
// tryLoadWeightsMmap. Returns false, leaving no state behind, when the device
// or file layout does not allow it.
bool tryLoadWeightsMmap(MolmoAct2ModelInternal& m, const std::string& path) {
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
    ggml_tensor* t = ggml_get_tensor(m.ctx_w, gguf_get_tensor_name(m.gguf, i));
    const size_t off = gguf_get_tensor_offset(m.gguf, i);
    ok = t != nullptr && off <= region && ggml_nbytes(t) <= region - off &&
         (alignment == 0 || off % alignment == 0);
  }
  if (!ok) {
    munmap(addr, fileSize);
    return false;
  }
  madvise(addr, fileSize, MADV_WILLNEED);
  ggml_backend_buffer_t buf = ggml_backend_dev_buffer_from_host_ptr(
      dev, base, region, ggml_get_max_tensor_size(m.ctx_w));
  if (buf == nullptr) {
    munmap(addr, fileSize);
    return false;
  }
  m.bufs_w.push_back(buf);
  for (int64_t i = 0; i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctx_w, gguf_get_tensor_name(m.gguf, i));
    if (ggml_backend_tensor_alloc(
            buf, t, base + gguf_get_tensor_offset(m.gguf, i)) !=
        GGML_STATUS_SUCCESS) {
      unwireTensors(m);
      munmap(addr, fileSize);
      return false;
    }
  }
  ggml_backend_buffer_set_usage(buf, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  m.mmap_addr = addr;
  m.mmap_size = fileSize;
  return true;
}
#endif

// Fallback for devices without host-pointer buffers (Vulkan, CUDA) and
// Windows: allocate device memory and stream each tensor in from the file.
bool loadWeightsAllocCopy(MolmoAct2ModelInternal& m, const std::string& path) {
  ggml_backend_buffer_t buf = ggml_backend_alloc_ctx_tensors_from_buft(
      m.ctx_w, ggml_backend_get_default_buffer_type(m.backend));
  if (buf == nullptr) {
    return false;
  }
  ggml_backend_buffer_set_usage(buf, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  m.bufs_w.push_back(buf);
  FILE* f = std::fopen(path.c_str(), "rb");
  if (f == nullptr) {
    unwireTensors(m);
    return false;
  }
  const size_t dataOffset = gguf_get_data_offset(m.gguf);
  std::vector<uint8_t> chunk;
  const int64_t n = gguf_get_n_tensors(m.gguf);
  for (int64_t i = 0; i < n; ++i) {
    ggml_tensor* t = ggml_get_tensor(m.ctx_w, gguf_get_tensor_name(m.gguf, i));
    const size_t off = dataOffset + gguf_get_tensor_offset(m.gguf, i);
    const size_t nbytes = ggml_nbytes(t);
    chunk.resize(nbytes);
#ifdef _WIN32
    const int seekErr = _fseeki64(f, static_cast<int64_t>(off), SEEK_SET);
#else
    const int seekErr = fseeko(f, static_cast<off_t>(off), SEEK_SET);
#endif
    if (seekErr != 0 || std::fread(chunk.data(), 1, nbytes, f) != nbytes) {
      std::fclose(f);
      unwireTensors(m);
      return false;
    }
    ggml_backend_tensor_set(t, chunk.data(), 0, nbytes);
  }
  std::fclose(f);
  return true;
}

bool loadWeights(MolmoAct2ModelInternal& m, const std::string& path) {
#ifndef _WIN32
  if (tryLoadWeightsMmap(m, path)) {
    QLOG_IF(
        Priority::INFO,
        "MolmoAct2: weights mmapped on backend '" + m.backend_name + "'");
    return true;
  }
#endif
  if (loadWeightsAllocCopy(m, path)) {
    QLOG_IF(
        Priority::INFO,
        "MolmoAct2: weights copied to backend '" + m.backend_name + "'");
    return true;
  }
  return false;
}

std::unique_ptr<MolmoAct2ModelInternal> loadModel(
    const std::string& path, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride) {
  using vla_backend_selection::StrictGpuFailure;
  using vla_backend_selection::strictGpuRefusal;
  vla_backend_selection::loadBackendsOnce(backendsDir);
  auto m = std::make_unique<MolmoAct2ModelInternal>();

  ggml_backend_dev_t cpuDev =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (cpuDev == nullptr) {
    throw std::runtime_error("MolmoAct2: no CPU backend available");
  }
  m->backend_cpu = ggml_backend_dev_init(cpuDev, nullptr);
  if (m->backend_cpu == nullptr) {
    throw std::runtime_error("MolmoAct2: failed to init CPU backend");
  }
  m->backend = m->backend_cpu;
  m->backend_name = ggml_backend_name(m->backend_cpu);

  // A named backend never lands on CPU silently (same rule as pi05/groot).
  const bool strictGpu =
      vla_backend_selection::backendOverrideIsStrict(backendOverride);
  if (!forceCpu) {
    ggml_backend_dev_t gpu =
        vla_backend_selection::pickBestGpuDevice(backendOverride);
    if (gpu != nullptr) {
      ggml_backend_t gb = ggml_backend_dev_init(gpu, nullptr);
      if (gb != nullptr) {
        m->backend = gb;
        m->has_gpu = true;
        m->backend_name = ggml_backend_name(gb);
      } else if (strictGpu) {
        throw std::runtime_error(
            "MolmoAct2: " +
            strictGpuRefusal(
                StrictGpuFailure::DeviceInitFailed, backendOverride));
      }
    } else if (strictGpu) {
      throw std::runtime_error(
          "MolmoAct2: " +
          strictGpuRefusal(StrictGpuFailure::NoDevice, backendOverride));
    }
  }

  gguf_init_params gp{};
  gp.no_alloc = true;
  gp.ctx = &m->ctx_w;
  m->gguf = gguf_init_from_file(path.c_str(), gp);
  if (m->gguf == nullptr) {
    throw std::runtime_error("MolmoAct2: gguf_init_from_file failed: " + path);
  }
  const std::string arch = ggufGetStrOr(m->gguf, "general.architecture", "");
  if (arch != K_ARCH) {
    throw std::runtime_error(
        "MolmoAct2: expected general.architecture=molmoact2, got '" + arch +
        "'");
  }
  readHparams(*m);
  validateHparams(m->hp);
  bindWeights(*m);

  if (!loadWeights(*m, path)) {
    if (!m->has_gpu || strictGpu) {
      throw std::runtime_error(
          "MolmoAct2: " + (m->has_gpu ? strictGpuRefusal(
                                            StrictGpuFailure::WeightLoadFailed,
                                            backendOverride,
                                            m->backend_name)
                                      : std::string("weight load failed")));
    }
    QLOG_IF(
        Priority::WARNING,
        "MolmoAct2: GPU weight load failed, falling back to CPU");
    ggml_backend_free(m->backend);
    m->backend = m->backend_cpu;
    m->has_gpu = false;
    m->backend_name = ggml_backend_name(m->backend_cpu);
    if (!loadWeights(*m, path)) {
      throw std::runtime_error("MolmoAct2: weight load failed on CPU");
    }
  }
  return m;
}

// ── Graph helpers ───────────────────────────────────────────────────────────

ggml_tensor* toF32(ggml_context* ctx, ggml_tensor* t) {
  return t->type == GGML_TYPE_F32 ? t : ggml_cast(ctx, t, GGML_TYPE_F32);
}

ggml_tensor*
linear(ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, ggml_tensor* b) {
  ggml_tensor* y = ggml_mul_mat(ctx, w, x);
  return b != nullptr ? ggml_add(ctx, y, toF32(ctx, b)) : y;
}

ggml_tensor* layerNorm(
    ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, ggml_tensor* b,
    float eps) {
  x = ggml_norm(ctx, x, eps);
  return ggml_add(ctx, ggml_mul(ctx, x, toF32(ctx, w)), toF32(ctx, b));
}

ggml_tensor*
rmsNorm(ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, float eps) {
  return ggml_mul(ctx, ggml_rms_norm(ctx, x, eps), toF32(ctx, w));
}

// One ViT block over x [hidden, patches, cameras]. Unfused F32 attention: the
// cameras ride the batch dim, so each image only attends to its own patches.
ggml_tensor* visionBlock(
    ggml_context* ctx, ggml_tensor* x, const VisionBlockW& w,
    const MolmoAct2Hparams& h) {
  const int hd = h.vision_head_dim;
  const int nh = h.vision_num_heads;
  const int64_t np = x->ne[1];
  const int64_t nc = x->ne[2];
  ggml_tensor* cur =
      layerNorm(ctx, x, w.ln1_w, w.ln1_b, h.vision_layer_norm_eps);
  ggml_tensor* q =
      ggml_reshape_4d(ctx, linear(ctx, cur, w.q_w, w.q_b), hd, nh, np, nc);
  ggml_tensor* k =
      ggml_reshape_4d(ctx, linear(ctx, cur, w.k_w, w.k_b), hd, nh, np, nc);
  ggml_tensor* v =
      ggml_reshape_4d(ctx, linear(ctx, cur, w.v_w, w.v_b), hd, nh, np, nc);
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3)); // [hd, np, nh, nc]
  k = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
  v = ggml_cont(ctx, ggml_permute(ctx, v, 1, 2, 0, 3)); // [np, hd, nh, nc]
  ggml_tensor* kq = ggml_mul_mat(ctx, k, q);            // [np_k, np_q, nh, nc]
  kq = ggml_soft_max_ext(
      ctx, kq, nullptr, 1.0f / std::sqrt(static_cast<float>(hd)), 0.0f);
  ggml_tensor* o = ggml_mul_mat(ctx, v, kq); // [hd, np_q, nh, nc]
  o = ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3));
  o = ggml_reshape_3d(ctx, o, hd * nh, np, nc);
  x = ggml_add(ctx, x, linear(ctx, o, w.out_w, w.out_b));
  cur = layerNorm(ctx, x, w.ln2_w, w.ln2_b, h.vision_layer_norm_eps);
  cur = ggml_gelu(ctx, linear(ctx, cur, w.up_w, w.up_b));
  return ggml_add(ctx, x, linear(ctx, cur, w.down_w, w.down_b));
}

// Graph context sized for struct space only (no_alloc); the allocator places
// the data.
struct GraphCtx {
  std::vector<uint8_t> mem;
  ggml_context* ctx = nullptr;
  explicit GraphCtx(size_t graphSize) {
    mem.resize(
        ggml_tensor_overhead() * K_GRAPH_TENSOR_SLOTS +
        ggml_graph_overhead_custom(graphSize, false));
    ggml_init_params p{mem.size(), mem.data(), true};
    ctx = ggml_init(p);
    if (ctx == nullptr) {
      throw std::runtime_error("MolmoAct2: ggml_init failed");
    }
  }
  ~GraphCtx() { ggml_free(ctx); }
  GraphCtx(const GraphCtx&) = delete;
  GraphCtx& operator=(const GraphCtx&) = delete;
};

void phaseAlloc(PhaseSched& s, MolmoAct2ModelInternal& m, ggml_cgraph* gf) {
  const size_t gsize = ggml_graph_size(gf);
  bool ok = false;
  if (m.has_gpu) {
    if (s.sched != nullptr && gsize > s.graph_cap) {
      phaseFree(s);
    }
    if (s.sched == nullptr) {
      ggml_backend_t backends[2] = {m.backend, m.backend_cpu};
      s.sched = ggml_backend_sched_new(
          backends, nullptr, 2, gsize, /*parallel=*/false, /*op_offload=*/true);
      s.graph_cap = gsize;
    } else {
      ggml_backend_sched_reset(s.sched);
    }
    ok = s.sched != nullptr && ggml_backend_sched_alloc_graph(s.sched, gf);
  } else {
    if (s.galloc == nullptr) {
      s.galloc =
          ggml_gallocr_new(ggml_backend_get_default_buffer_type(m.backend_cpu));
      s.graph_cap = gsize;
    }
    ok = s.galloc != nullptr && ggml_gallocr_alloc_graph(s.galloc, gf);
  }
  if (!ok) {
    phaseFree(s);
    throw std::runtime_error("MolmoAct2: graph allocation failed");
  }
}

void phaseCompute(PhaseSched& s, MolmoAct2ModelInternal& m, ggml_cgraph* gf) {
  const ggml_status st = s.sched != nullptr
                             ? ggml_backend_sched_graph_compute(s.sched, gf)
                             : ggml_backend_graph_compute(m.backend_cpu, gf);
  if (st != GGML_STATUS_SUCCESS) {
    throw std::runtime_error("MolmoAct2: graph compute failed");
  }
}

// A graph node copied back to the host, optionally a contiguous slice of it.
struct Readback {
  std::string name;
  ggml_tensor* t;
  size_t offset_elems;
  size_t n_elems;
};

void markOut(
    ggml_cgraph* gf, std::vector<Readback>& rb, std::string name,
    ggml_tensor* t, size_t offset = 0, size_t n = 0) {
  ggml_set_output(t);
  ggml_build_forward_expand(gf, t);
  rb.push_back(
      {std::move(name),
       t,
       offset,
       n == 0 ? static_cast<size_t>(ggml_nelements(t)) : n});
}

std::vector<float> readF32(const Readback& r) {
  std::vector<float> out(r.n_elems);
  ggml_backend_tensor_get(
      r.t,
      out.data(),
      r.offset_elems * sizeof(float),
      r.n_elems * sizeof(float));
  return out;
}

void setInput(ggml_tensor* t, const char* name) {
  ggml_set_name(t, name);
  ggml_set_input(t);
}

// ── Phase 1: vision tower + connector ───────────────────────────────────────

std::vector<float> runVision(
    MolmoAct2ModelInternal& m, const MolmoAct2PrefillInput& in,
    MolmoAct2PrefillOutput& out) {
  const MolmoAct2Hparams& h = m.hp;
  const int nc = in.n_cameras;
  const int np = h.vision_num_patches;
  const int vd = h.vision_hidden_size;
  const int patchFlat = h.vision_patch_size * h.vision_patch_size * 3;
  const int window = h.pool_h * h.pool_w;
  const int nTok = h.tokens_per_image * nc;
  const int grid = h.vision_image_size / h.vision_patch_size;

  GraphCtx g(K_VISION_GRAPH_SIZE);
  ggml_context* ctx = g.ctx;
  ggml_cgraph* gf = ggml_new_graph_custom(ctx, K_VISION_GRAPH_SIZE, false);
  std::vector<Readback> rb;
  auto wantCam = [&](const std::string& stem, ggml_tensor* t) {
    for (int c = 0; c < nc; ++c) {
      const std::string name = stem + "[cam" + std::to_string(c) + "]";
      if (in.capture.count(name) != 0) {
        const size_t per = static_cast<size_t>(vd) * np;
        markOut(gf, rb, name, t, per * c, per);
      }
    }
  };
  auto want = [&](const std::string& name, ggml_tensor* t) {
    if (in.capture.count(name) != 0) {
      markOut(gf, rb, name, t);
    }
  };

  ggml_tensor* px = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, patchFlat, np, nc);
  setInput(px, "pixels");
  ggml_tensor* poolIdx = ggml_new_tensor_1d(
      ctx, GGML_TYPE_I32, static_cast<int64_t>(window) * nTok);
  setInput(poolIdx, "pool_idx");
  ggml_tensor* poolValid =
      ggml_new_tensor_3d(ctx, GGML_TYPE_F32, 1, window, nTok);
  setInput(poolValid, "pool_valid");
  ggml_tensor* poolInvCount = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, 1, nTok);
  setInput(poolInvCount, "pool_inv_count");
  ggml_tensor* poolMask =
      ggml_new_tensor_4d(ctx, GGML_TYPE_F32, window, 1, 1, nTok);
  setInput(poolMask, "pool_mask");

  ggml_tensor* x = linear(ctx, px, m.patch_w, m.patch_b); // [vd, np, nc]
  wantCam("vit.patch_embed_out", x);
  x = ggml_add(ctx, x, toF32(ctx, m.pos_embd));
  wantCam("vit.pos_embed_out", x);

  const int lastLayer = *std::max_element(
      h.vision_feature_layers.begin(), h.vision_feature_layers.end());
  std::vector<ggml_tensor*> blockOut(lastLayer + 1, nullptr);
  for (int l = 0; l <= lastLayer; ++l) {
    x = visionBlock(ctx, x, m.vblocks[l], h);
    blockOut[l] = x;
    wantCam("vit.blk_" + std::to_string(l) + ".out", x);
  }
  ggml_tensor* feats = blockOut[h.vision_feature_layers[0]];
  for (size_t i = 1; i < h.vision_feature_layers.size(); ++i) {
    feats = ggml_concat(ctx, feats, blockOut[h.vision_feature_layers[i]], 0);
  }
  const int pin = h.pool_input_dim;
  feats = ggml_reshape_2d(ctx, feats, pin, static_cast<int64_t>(np) * nc);

  // Attention pooling: each output token's query is the masked mean of its
  // window, keys and values are the window's (zeroed when padded) features.
  ggml_tensor* rows = ggml_get_rows(ctx, feats, poolIdx);
  rows = ggml_reshape_3d(ctx, rows, pin, window, nTok);
  ggml_tensor* masked = ggml_mul(ctx, rows, poolValid);
  ggml_tensor* query =
      ggml_sum_rows(ctx, ggml_cont(ctx, ggml_permute(ctx, masked, 1, 0, 2, 3)));
  query = ggml_mul(ctx, ggml_reshape_2d(ctx, query, pin, nTok), poolInvCount);
  const int phd = h.pool_head_dim;
  const int pnh = h.pool_num_heads;
  ggml_tensor* q = linear(ctx, query, m.pool_q_w, m.pool_q_b);
  q = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, q, phd, pnh, 1, nTok), 0, 2, 1, 3));
  ggml_tensor* masked2d =
      ggml_reshape_2d(ctx, masked, pin, static_cast<int64_t>(window) * nTok);
  ggml_tensor* k = linear(ctx, masked2d, m.pool_k_w, m.pool_k_b);
  k = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, k, phd, pnh, window, nTok), 0, 2, 1, 3));
  ggml_tensor* v = linear(ctx, masked2d, m.pool_v_w, m.pool_v_b);
  v = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, v, phd, pnh, window, nTok), 1, 2, 0, 3));
  ggml_tensor* scores = ggml_mul_mat(ctx, k, q); // [window, 1, pnh, nTok]
  scores = ggml_scale(ctx, scores, 1.0f / std::sqrt(static_cast<float>(phd)));
  scores = ggml_soft_max(ctx, ggml_add(ctx, scores, poolMask));
  ggml_tensor* pooled = ggml_mul_mat(ctx, v, scores); // [phd, 1, pnh, nTok]
  pooled = ggml_reshape_2d(ctx, pooled, phd * pnh, nTok);
  pooled = linear(ctx, pooled, m.pool_out_w, m.pool_out_b);
  want("connector.pool_out", pooled);

  ggml_tensor* act = ggml_mul(
      ctx,
      ggml_silu(ctx, ggml_mul_mat(ctx, m.proj_gate_w, pooled)),
      ggml_mul_mat(ctx, m.proj_up_w, pooled));
  ggml_tensor* proj = ggml_mul_mat(ctx, m.proj_down_w, act);
  want("connector.proj_out", proj);
  want("vision.features", proj);
  markOut(gf, rb, "__features", proj);

  phaseAlloc(m.sched_vision, m, gf);

  // Inputs.
  const size_t pxCount = static_cast<size_t>(patchFlat) * np * nc;
  std::vector<float> pxHost(in.pixel_values, in.pixel_values + pxCount);
  if (h.vision_requantize_uint8) {
    for (float& p : pxHost) {
      const float u8 = std::clamp(
          std::nearbyint((p + 1.0f) * 0.5f * K_U8_MAX), 0.0f, K_U8_MAX);
      p = u8 / K_U8_MAX * 2.0f - 1.0f;
    }
  }
  ggml_backend_tensor_set(px, pxHost.data(), 0, pxCount * sizeof(float));

  const std::vector<int32_t> base =
      molmoact2BuildPoolingIndices(grid, h.pool_h, h.pool_w);
  std::vector<int32_t> idx(static_cast<size_t>(window) * nTok);
  std::vector<float> valid(idx.size());
  std::vector<float> invCount(nTok);
  std::vector<float> addMask(idx.size());
  for (int t = 0; t < nTok; ++t) {
    const int cam = t / h.tokens_per_image;
    const int local = t % h.tokens_per_image;
    int count = 0;
    for (int j = 0; j < window; ++j) {
      const int32_t b = base[static_cast<size_t>(local) * window + j];
      const size_t o = static_cast<size_t>(t) * window + j;
      // Indices are per image; offset into the stacked camera features.
      idx[o] = b >= 0 ? b + cam * np : 0;
      valid[o] = b >= 0 ? 1.0f : 0.0f;
      addMask[o] = b >= 0 ? 0.0f : -INFINITY;
      count += b >= 0 ? 1 : 0;
    }
    invCount[t] = 1.0f / static_cast<float>(std::max(count, 1));
  }
  ggml_backend_tensor_set(poolIdx, idx.data(), 0, idx.size() * sizeof(int32_t));
  ggml_backend_tensor_set(
      poolValid, valid.data(), 0, valid.size() * sizeof(float));
  ggml_backend_tensor_set(
      poolInvCount, invCount.data(), 0, invCount.size() * sizeof(float));
  ggml_backend_tensor_set(
      poolMask, addMask.data(), 0, addMask.size() * sizeof(float));

  phaseCompute(m.sched_vision, m, gf);

  std::vector<float> features;
  for (const Readback& r : rb) {
    if (r.name == "__features") {
      features = readF32(r);
    } else {
      out.captures[r.name] = readF32(r);
    }
  }
  return features;
}

// ── Phase 2: embedding + image injection + text prefill ─────────────────────

void runText(
    MolmoAct2ModelInternal& m, const MolmoAct2PrefillInput& in,
    const std::vector<float>& features, MolmoAct2PrefillOutput& out) {
  const MolmoAct2Hparams& h = m.hp;
  const int s = in.n_tokens;
  const int td = h.text_hidden_size;
  const int hd = h.text_head_dim;
  const int nh = h.text_num_heads;
  const int nkv = h.text_num_kv_heads;
  const int nTok = h.tokens_per_image * in.n_cameras;

  GraphCtx g(K_TEXT_GRAPH_SIZE);
  ggml_context* ctx = g.ctx;
  ggml_cgraph* gf = ggml_new_graph_custom(ctx, K_TEXT_GRAPH_SIZE, false);
  std::vector<Readback> rb;
  auto want = [&](const std::string& name, ggml_tensor* t) {
    if (in.capture.count(name) != 0) {
      markOut(gf, rb, name, t);
    }
  };

  ggml_tensor* ids = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, s);
  setInput(ids, "token_ids");
  ggml_tensor* featIdx = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, s);
  setInput(featIdx, "feature_idx");
  ggml_tensor* feats = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, td, nTok);
  setInput(feats, "image_features");
  ggml_tensor* pos = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, s);
  setInput(pos, "positions");
  ggml_tensor* mask = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, s, s);
  setInput(mask, "prefill_mask");

  ggml_tensor* x = ggml_get_rows(ctx, m.token_embd, ids); // [td, s]
  want("llm.wte_out", x);
  // Image features are added to the <im_patch> embeddings, not substituted.
  // Row nTok of the padded table is zero, so every other token gets +0.
  ggml_tensor* featPadded = ggml_pad(ctx, feats, 0, 1, 0, 0);
  x = ggml_add(ctx, x, ggml_get_rows(ctx, featPadded, featIdx));
  want("llm.embed_in", x);

  const float eps = h.text_rms_norm_eps;
  const float scale = 1.0f / std::sqrt(static_cast<float>(hd));
  std::vector<ggml_tensor*> kOut(h.text_num_layers);
  std::vector<ggml_tensor*> vOut(h.text_num_layers);
  for (int l = 0; l < h.text_num_layers; ++l) {
    const TextBlockW& w = m.tblocks[l];
    ggml_tensor* cur = rmsNorm(ctx, x, w.attn_norm, eps);
    ggml_tensor* q =
        ggml_reshape_3d(ctx, ggml_mul_mat(ctx, w.q_w, cur), hd, nh, s);
    ggml_tensor* k =
        ggml_reshape_3d(ctx, ggml_mul_mat(ctx, w.k_w, cur), hd, nkv, s);
    ggml_tensor* v = ggml_mul_mat(ctx, w.v_w, cur); // [nkv * hd, s]
    q = rmsNorm(ctx, q, w.q_norm, eps);
    k = rmsNorm(ctx, k, w.k_norm, eps);
    q = ggml_rope_ext(
        ctx,
        q,
        pos,
        nullptr,
        hd,
        GGML_ROPE_TYPE_NEOX,
        m.max_position_embeddings,
        h.text_rope_freq_base,
        1.0f,
        0.0f,
        1.0f,
        0.0f,
        0.0f);
    k = ggml_rope_ext(
        ctx,
        k,
        pos,
        nullptr,
        hd,
        GGML_ROPE_TYPE_NEOX,
        m.max_position_embeddings,
        h.text_rope_freq_base,
        1.0f,
        0.0f,
        1.0f,
        0.0f,
        0.0f);
    kOut[l] = k; // [hd, nkv, s] == row-major (s, nkv * hd)
    vOut[l] = v;

    ggml_tensor* qp = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
    ggml_tensor* kp = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
    ggml_tensor* vt = ggml_cont(
        ctx,
        ggml_permute(ctx, ggml_reshape_3d(ctx, v, hd, nkv, s), 1, 2, 0, 3));
    // K/V broadcast over each GQA group inside mul_mat (head i -> kv head
    // i / (nh / nkv)), matching the reference's repeat_interleave.
    ggml_tensor* kq = ggml_mul_mat(ctx, kp, qp); // [s_k, s_q, nh]
    kq = ggml_soft_max_ext(ctx, kq, mask, scale, 0.0f);
    ggml_tensor* o = ggml_mul_mat(ctx, vt, kq); // [hd, s_q, nh]
    o = ggml_reshape_2d(
        ctx, ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3)), hd * nh, s);
    x = ggml_add(ctx, x, ggml_mul_mat(ctx, w.out_w, o));

    cur = rmsNorm(ctx, x, w.ffn_norm, eps);
    cur = ggml_mul(
        ctx,
        ggml_silu(ctx, ggml_mul_mat(ctx, w.gate_w, cur)),
        ggml_mul_mat(ctx, w.up_w, cur));
    x = ggml_add(ctx, x, ggml_mul_mat(ctx, w.down_w, cur));
    want("llm.blk_" + std::to_string(l) + ".out", x);
  }
  if (in.capture.count("llm.final_norm_out") != 0) {
    want("llm.final_norm_out", rmsNorm(ctx, x, m.output_norm, eps));
  }
  const size_t kvElems = static_cast<size_t>(s) * nkv * hd;
  std::vector<size_t> kIdx(h.text_num_layers);
  std::vector<size_t> vIdx(h.text_num_layers);
  for (int l = 0; l < h.text_num_layers; ++l) {
    kIdx[l] = rb.size();
    markOut(gf, rb, "__k", kOut[l], 0, kvElems);
    vIdx[l] = rb.size();
    markOut(gf, rb, "__v", vOut[l], 0, kvElems);
  }

  phaseAlloc(m.sched_text, m, gf);

  std::vector<int32_t> fi(s, nTok);
  int next = 0;
  for (int i = 0; i < s; ++i) {
    if (in.token_ids[i] == h.image_patch_token) {
      fi[i] = next++;
    }
  }
  std::vector<int32_t> posHost(s);
  for (int i = 0; i < s; ++i) {
    posHost[i] = i;
  }
  const std::vector<float> maskHost = molmoact2BuildPrefillMask(
      molmoact2BuildImageTokenMask(in.token_ids, s, h.image_token_ids));
  ggml_backend_tensor_set(ids, in.token_ids, 0, s * sizeof(int32_t));
  ggml_backend_tensor_set(featIdx, fi.data(), 0, s * sizeof(int32_t));
  ggml_backend_tensor_set(
      feats, features.data(), 0, features.size() * sizeof(float));
  ggml_backend_tensor_set(pos, posHost.data(), 0, s * sizeof(int32_t));
  ggml_backend_tensor_set(
      mask, maskHost.data(), 0, maskHost.size() * sizeof(float));

  phaseCompute(m.sched_text, m, gf);

  out.layer_k.resize(h.text_num_layers);
  out.layer_v.resize(h.text_num_layers);
  for (int l = 0; l < h.text_num_layers; ++l) {
    out.layer_k[l] = readF32(rb[kIdx[l]]);
    out.layer_v[l] = readF32(rb[vIdx[l]]);
  }
  for (const Readback& r : rb) {
    if (r.name != "__k" && r.name != "__v") {
      out.captures[r.name] = readF32(r);
    }
  }
}

} // namespace

// ── MolmoAct2Model ──────────────────────────────────────────────────────────

MolmoAct2Model::MolmoAct2Model(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride)
    : impl_(loadModel(ggufPath, forceCpu, backendsDir, backendOverride)) {
  const MolmoAct2Hparams& h = impl_->hp;
  hparams_.chunk_size = h.max_action_horizon;
  hparams_.max_action_dim = h.max_action_dim;
  hparams_.vision_image_size = h.vision_image_size;
  hparams_.state_input_mode = VlaHparamsGeneric::StateInputMode::Discrete;
  hparams_.image_input_mode = VlaHparamsGeneric::ImageInputMode::Pixels;
  // action_dim and num_cameras depend on the norm tag the caller picks; the
  // action-expert step fills them in with the infer() path.
  QLOG_IF(
      Priority::INFO,
      "MolmoAct2: loaded " + impl_->outtype + " weights on '" +
          impl_->backend_name + "'");
}

MolmoAct2Model::~MolmoAct2Model() = default;

std::string MolmoAct2Model::backendName() const { return impl_->backend_name; }

bool MolmoAct2Model::hasGpu() const { return impl_->has_gpu; }

const MolmoAct2Hparams& MolmoAct2Model::molmoHparams() const {
  return impl_->hp;
}

std::string MolmoAct2Model::weightType() const { return impl_->outtype; }

MolmoAct2PrefillOutput
MolmoAct2Model::prefill(const MolmoAct2PrefillInput& input) {
  const MolmoAct2Hparams& h = impl_->hp;
  if (input.pixel_values == nullptr || input.token_ids == nullptr ||
      input.n_cameras <= 0 || input.n_cameras > K_MAX_CAMERAS ||
      input.n_tokens <= 0 || input.n_tokens > impl_->max_position_embeddings) {
    throw std::invalid_argument("MolmoAct2::prefill: invalid input sizes");
  }
  int nPatchTokens = 0;
  for (int i = 0; i < input.n_tokens; ++i) {
    if (input.token_ids[i] < 0 || input.token_ids[i] >= h.text_embd_rows) {
      throw std::invalid_argument(
          "MolmoAct2::prefill: token id out of range at position " +
          std::to_string(i));
    }
    nPatchTokens += input.token_ids[i] == h.image_patch_token ? 1 : 0;
  }
  if (nPatchTokens != h.tokens_per_image * input.n_cameras) {
    throw std::invalid_argument(
        "MolmoAct2::prefill: prompt has " + std::to_string(nPatchTokens) +
        " <im_patch> tokens, expected " +
        std::to_string(h.tokens_per_image * input.n_cameras) + " for " +
        std::to_string(input.n_cameras) + " cameras");
  }

  MolmoAct2PrefillOutput out;
  out.n_tokens = input.n_tokens;
  out.kv_dim = h.text_num_kv_heads * h.text_head_dim;
  auto t0 = std::chrono::steady_clock::now();
  const std::vector<float> features = runVision(*impl_, input, out);
  out.vision_ms = msSince(t0);
  t0 = std::chrono::steady_clock::now();
  runText(*impl_, input, features, out);
  out.prefill_ms = msSince(t0);
  out.cross_mask_valid = molmoact2BuildCrossMask(
      input.token_ids,
      input.n_tokens,
      h.cross_mask_enabled,
      h.cross_mask_token_ids,
      h.cross_mask_span_start,
      h.cross_mask_span_end);
  return out;
}

bool MolmoAct2Model::infer(
    const float** /*images*/, int /*nImages*/, int /*imgWidth*/,
    int /*imgHeight*/, const float* /*state*/, int /*stateDim*/,
    const int32_t* /*langTokens*/, const bool* /*langMask*/, int /*langLen*/,
    const float* /*noise*/, float* /*actionsOut*/, int* /*nActionsOut*/,
    VlaTimingGeneric* /*timingOut*/) {
  throw std::runtime_error(
      "MolmoAct2Model::infer: the action expert is not implemented yet; only "
      "prefill() is available");
}

} // namespace qvac_lib_infer_vla_ggml
