#include "model-interface/molmoact2.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <memory>
#include <mutex>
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

// Prefix for every load-time error, so a failed load names the loader, as
// grootLoadModel: does.
constexpr const char* LOAD_WHO = "molmoact2LoadModel";

constexpr const char* ARCH = "molmoact2";

// Capture name that asks prefill() for the logits of every depth decode
// step, returned as `depth.step_<i>.logits` (step 0 = after the prompt).
constexpr const char* DEPTH_LOGITS_CAPTURE = "depth.logits";
// runExpert() capture of the per-layer depth gates the expert graph computed.
constexpr const char* DEPTH_GATE_CAPTURE = "expert.depth_gate";

// Graph nodes per phase: about 35 nodes per ViT block and 45 per text block,
// so the per-block budget leaves headroom, and the fixed part covers the
// connector, embeddings, captures and leaves. The size grows with the layer
// count, so a GGUF with more layers than the shipped 36-block model gets a
// big enough graph instead of a GGML_ASSERT at graph build. The MIN values
// are the fixed sizes that model used.
constexpr size_t PHASE_NODES_PER_BLOCK = 64;
constexpr size_t PHASE_NODES_FIXED = 2048;
constexpr size_t VISION_GRAPH_MIN = 4096;
constexpr size_t TEXT_GRAPH_MIN = 8192;
// Tensor-struct slots in each graph's no_alloc context: views and reshapes
// add tensors that are not graph nodes, so phases keep two slots per node
// (16384 for the 8192-node text graph).
constexpr size_t GRAPH_TENSOR_SLOTS = 16384;
constexpr size_t TENSOR_SLOTS_PER_NODE = 2;
// The expert graph unrolls every flow step. Measured 73 nodes per block per
// step for the 36-block model; the bounds leave headroom, and the fixed part
// covers the context projection, time MLP, per-step embed and final layer,
// captures and leaves.
constexpr size_t EXPERT_NODES_PER_BLOCK_STEP = 96;
constexpr size_t EXPERT_NODES_PER_BLOCK = 16;
constexpr size_t EXPERT_NODES_PER_STEP = 64;
constexpr size_t EXPERT_NODES_FIXED = 1024;

// Chunk order of the fused adaLN outputs. The GGUF layout KVs must list
// exactly these names, so a re-ordered checkpoint fails the load instead of
// mixing shift, scale and gate.
enum BlockMod : int {
  ModShiftMsa = 0,
  ModScaleMsa,
  ModGateMsa,
  ModShiftMca,
  ModScaleMca,
  ModGateMca,
  ModShiftMlp,
  ModScaleMlp,
  ModGateMlp,
  ModBlockChunks,
};
constexpr std::array<const char*, ModBlockChunks> BLOCK_MOD_LAYOUT = {
    "shift_msa",
    "scale_msa",
    "gate_msa",
    "shift_mca",
    "scale_mca",
    "gate_mca",
    "shift_mlp",
    "scale_mlp",
    "gate_mlp",
};
constexpr std::array<int, 3> BLOCK_SCALE_CHUNKS = {
    ModScaleMsa, ModScaleMca, ModScaleMlp};
enum FinalMod : int { ModFinalShift = 0, ModFinalScale, ModFinalChunks };
constexpr std::array<const char*, ModFinalChunks> FINAL_MOD_LAYOUT = {
    "shift", "scale"};

constexpr const char* DEFAULT_NORM_TAG = "franka_droid";
// The normalised action range the q01/q99 statistics map onto.
constexpr float NORM_LO = -1.0f;
constexpr float NORM_HI = 1.0f;

// MolmoAct2VisionBackbone rounds float pixels onto the uint8 grid before the
// ViT: x in [-1, 1] -> round((x + 1) / 2 * 255) / 255 * 2 - 1.
constexpr float U8_MAX = 255.0f;

// Sanity bounds that reject a crafted GGUF before any allocation is sized
// from it. Far above any MolmoAct2 variant.
constexpr int MAX_LAYERS = 512;
constexpr int MAX_DIM = 65536;
constexpr int MAX_VOCAB = 1 << 22;
constexpr int MAX_CAMERAS = MOLMOACT2_MAX_CAMERAS;
constexpr int MAX_FLOW_STEPS = 1000;
// The frequency spacing divides by dim / 2 - 1, so dim / 2 must be at least 2.
constexpr int MIN_TIME_EMBED_DIM = 4;
// Keeps grid * grid (grid = image_size / patch_size, at most image_size) in
// int range. MolmoAct2 uses 378.
constexpr int MAX_IMAGE_SIZE = 4096;
constexpr int MAX_PATCHES = MAX_IMAGE_SIZE * MAX_IMAGE_SIZE;

// PUBLIC ERROR-CODE CONTRACT: the JS wrapper matches this prefix to report
// INVALID_CONFIG for a rejected embodiment request (see NATIVE_ERR_MARKERS in
// src/index.ts). Keep it verbatim.
constexpr const char* RESOLVE_WHO = "molmoact2ResolveNormTag:";

// The part of an embodiment request that can be checked without a GGUF.
void checkEmbodimentRequest(const VlaEmbodimentRequest& request) {
  if (request.cat_id >= 0) {
    throw std::invalid_argument(
        std::string(RESOLVE_WHO) +
        " embodiments are selected by norm tag, not by cat_id");
  }
  if (request.num_cameras > MAX_CAMERAS) {
    throw std::invalid_argument(
        std::string(RESOLVE_WHO) + " num_cameras " +
        std::to_string(request.num_cameras) + " is above the limit of " +
        std::to_string(MAX_CAMERAS));
  }
}

double msSince(std::chrono::steady_clock::time_point t0) {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now() - t0)
      .count();
}

} // namespace

// ── Host-side helpers (pure, unit-tested) ───────────────────────────────────

std::vector<int32_t>
molmoact2BuildPoolingIndices(int gridSize, int poolH, int poolW) {
  if (gridSize <= 0 || poolH <= 0 || poolW <= 0 || poolH > gridSize ||
      poolW > gridSize) {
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

namespace {

// Pillow's fixed-point resample (libImaging/Resample.c): coefficients carry
// PRECISION_BITS fraction bits and every pass rounds back to uint8.
constexpr int PIL_PRECISION_BITS = 32 - 8 - 2;
constexpr int RGB_CHANNELS = 3;
constexpr int UINT8_LEVELS = 256;
// Pillow's bilinear filter reaches one source pixel each side at scale 1.
constexpr double PIL_BILINEAR_SUPPORT = 1.0;
// _compute_depth_update_mask: a cell whose norm product is below this is
// treated as unchanged; the epsilon keeps the division finite.
constexpr double DEPTH_SIMILARITY_MIN_DENOM = 1.0e-8;
constexpr double DEPTH_SIMILARITY_EPS = 1.0e-12;

// precompute_coeffs + normalize_coeffs_8bpc for one axis: per output pixel
// the first source pixel, the count, and ksize fixed-point weights.
struct PilAxis {
  int ksize = 0;
  std::vector<int> first;
  std::vector<int> count;
  std::vector<int32_t> weights;
};

PilAxis pilBilinearAxis(int inSize, int outSize) {
  const double scale = static_cast<double>(inSize) / outSize;
  const double filterScale = std::max(scale, 1.0);
  const double support = PIL_BILINEAR_SUPPORT * filterScale;
  PilAxis a;
  a.ksize = static_cast<int>(std::ceil(support)) * 2 + 1;
  a.first.resize(outSize);
  a.count.resize(outSize);
  a.weights.assign(static_cast<size_t>(outSize) * a.ksize, 0);
  std::vector<double> k(a.ksize);
  // Multiplied, not divided, as Pillow does: the last bit can differ.
  const double ss = 1.0 / filterScale;
  for (int xx = 0; xx < outSize; ++xx) {
    const double center = (xx + 0.5) * scale;
    // Pillow rounds by truncating x + 0.5, so (int) and not lround.
    const int xmin = std::max(static_cast<int>(center - support + 0.5), 0);
    const int xmax =
        std::min(static_cast<int>(center + support + 0.5), inSize) - xmin;
    double ww = 0.0;
    for (int x = 0; x < xmax; ++x) {
      const double t = std::fabs((x + xmin - center + 0.5) * ss);
      k[x] = t < 1.0 ? 1.0 - t : 0.0;
      ww += k[x];
    }
    for (int x = 0; x < xmax; ++x) {
      const double w = ww != 0.0 ? k[x] / ww : k[x];
      const double fixed = w * (1 << PIL_PRECISION_BITS);
      a.weights[static_cast<size_t>(xx) * a.ksize + x] =
          static_cast<int32_t>(fixed < 0 ? fixed - 0.5 : fixed + 0.5);
    }
    a.first[xx] = xmin;
    a.count[xx] = xmax;
  }
  return a;
}

uint8_t pilClip8(int32_t v) {
  if (v >= (UINT8_LEVELS << PIL_PRECISION_BITS)) {
    return UINT8_LEVELS - 1;
  }
  if (v <= 0) {
    return 0;
  }
  return static_cast<uint8_t>(v >> PIL_PRECISION_BITS);
}

} // namespace

std::vector<uint8_t> molmoact2ResizeDepthImage(
    const uint8_t* rgb, int width, int height, int target) {
  if (rgb == nullptr || width <= 0 || height <= 0 || target <= 0) {
    throw std::invalid_argument("molmoact2ResizeDepthImage: empty image");
  }
  const auto row = static_cast<size_t>(width) * RGB_CHANNELS;
  if (width == target && height == target) {
    return {rgb, rgb + row * height};
  }
  const int32_t half = 1 << (PIL_PRECISION_BITS - 1);
  // ImagingResampleInner: a horizontal pass over the source rows the
  // vertical pass reads, then the vertical pass. A pass is skipped when its
  // axis keeps its size.
  const PilAxis vert = pilBilinearAxis(height, target);
  const int yFirst = vert.first[0];
  const int yLast = vert.first[target - 1] + vert.count[target - 1];
  std::vector<uint8_t> tmp;
  const uint8_t* src = rgb;
  int srcWidth = width;
  int rowOffset = 0;
  if (width != target) {
    const PilAxis hor = pilBilinearAxis(width, target);
    tmp.resize(static_cast<size_t>(yLast - yFirst) * target * RGB_CHANNELS);
    for (int y = yFirst; y < yLast; ++y) {
      const uint8_t* in = rgb + static_cast<size_t>(y) * row;
      uint8_t* out =
          tmp.data() + static_cast<size_t>(y - yFirst) * target * RGB_CHANNELS;
      for (int xx = 0; xx < target; ++xx) {
        const int32_t* k =
            hor.weights.data() + static_cast<size_t>(xx) * hor.ksize;
        for (int c = 0; c < RGB_CHANNELS; ++c) {
          int32_t ss = half;
          for (int x = 0; x < hor.count[xx]; ++x) {
            ss += in[(x + hor.first[xx]) * RGB_CHANNELS + c] * k[x];
          }
          out[xx * RGB_CHANNELS + c] = pilClip8(ss);
        }
      }
    }
    src = tmp.data();
    srcWidth = target;
    rowOffset = yFirst;
  }
  if (height == target) {
    return {src, src + static_cast<size_t>(target) * target * RGB_CHANNELS};
  }
  const auto srcRow = static_cast<size_t>(srcWidth) * RGB_CHANNELS;
  std::vector<uint8_t> out(static_cast<size_t>(target) * srcRow);
  for (int yy = 0; yy < target; ++yy) {
    const int32_t* k =
        vert.weights.data() + static_cast<size_t>(yy) * vert.ksize;
    const int y0 = vert.first[yy] - rowOffset;
    for (size_t e = 0; e < srcRow; ++e) {
      int32_t ss = half;
      for (int y = 0; y < vert.count[yy]; ++y) {
        ss += src[static_cast<size_t>(y0 + y) * srcRow + e] * k[y];
      }
      out[yy * srcRow + e] = pilClip8(ss);
    }
  }
  return out;
}

std::vector<double> molmoact2DepthCellSimilarity(
    const uint8_t* current, int currentWidth, int currentHeight,
    const uint8_t* previous, int previousWidth, int previousHeight,
    int numCodes) {
  const auto side = static_cast<int>(std::lround(std::sqrt(numCodes)));
  if (numCodes <= 0 || side * side != numCodes) {
    throw std::invalid_argument(
        "molmoact2DepthCellSimilarity: adaptive depth needs a square depth "
        "grid, got " +
        std::to_string(numCodes) + " cells");
  }
  const int target = side * MOLMOACT2_DEPTH_CELL_PIXELS;
  const std::vector<uint8_t> a =
      molmoact2ResizeDepthImage(current, currentWidth, currentHeight, target);
  const std::vector<uint8_t> b = molmoact2ResizeDepthImage(
      previous, previousWidth, previousHeight, target);
  std::vector<double> dot(numCodes, 0.0);
  std::vector<double> na(numCodes, 0.0);
  std::vector<double> nb(numCodes, 0.0);
  for (int y = 0; y < target; ++y) {
    for (int x = 0; x < target; ++x) {
      const int cell = (y / MOLMOACT2_DEPTH_CELL_PIXELS) * side +
                       x / MOLMOACT2_DEPTH_CELL_PIXELS;
      const size_t at = (static_cast<size_t>(y) * target + x) * RGB_CHANNELS;
      for (int c = 0; c < RGB_CHANNELS; ++c) {
        const double p = a[at + c];
        const double q = b[at + c];
        dot[cell] += p * q;
        na[cell] += p * p;
        nb[cell] += q * q;
      }
    }
  }
  std::vector<double> sim(numCodes);
  for (int i = 0; i < numCodes; ++i) {
    const double denom = std::sqrt(na[i]) * std::sqrt(nb[i]);
    sim[i] = denom < DEPTH_SIMILARITY_MIN_DENOM
                 ? 1.0
                 : dot[i] / (denom + DEPTH_SIMILARITY_EPS);
  }
  return sim;
}

std::vector<uint8_t> molmoact2DepthUpdateMask(
    const uint8_t* current, int currentWidth, int currentHeight,
    const uint8_t* previous, int previousWidth, int previousHeight,
    int numCodes) {
  const std::vector<double> sim = molmoact2DepthCellSimilarity(
      current,
      currentWidth,
      currentHeight,
      previous,
      previousWidth,
      previousHeight,
      numCodes);
  std::vector<uint8_t> mask(sim.size());
  for (size_t i = 0; i < sim.size(); ++i) {
    mask[i] = sim[i] < MOLMOACT2_DEPTH_CHANGE_THRESHOLD ? 1 : 0;
  }
  return mask;
}

std::vector<int32_t> molmoact2DepthBins(
    const std::vector<int32_t>& tokens, int startToken, int endToken,
    int codeToken, int numCodeTokens) {
  auto it = std::find(tokens.begin(), tokens.end(), startToken);
  auto first = it == tokens.end() ? tokens.begin() : it + 1;
  auto last = std::find(first, tokens.end(), endToken);
  std::vector<int32_t> bins;
  for (auto t = first; t != last; ++t) {
    if (*t >= codeToken && *t - codeToken < numCodeTokens) {
      bins.push_back(*t - codeToken);
    }
  }
  return bins;
}

std::vector<float> molmoact2ApplyDepthGate(
    MolmoAct2PrefillOutput& kv, const std::vector<uint8_t>& depthMask,
    const std::vector<float>& gateWeights) {
  const auto n = static_cast<size_t>(kv.n_tokens);
  const auto dim = static_cast<size_t>(kv.kv_dim);
  const size_t nl = kv.layer_v.size();
  if (depthMask.size() != n || kv.cross_mask_valid.size() != n ||
      kv.layer_k.size() != nl || gateWeights.size() != nl * (dim + 1)) {
    throw std::invalid_argument("molmoact2ApplyDepthGate: size mismatch");
  }
  std::vector<uint8_t> pool(n);
  bool anyPool = false;
  for (size_t i = 0; i < n; ++i) {
    pool[i] = kv.cross_mask_valid[i] != 0 && depthMask[i] == 0 ? 1 : 0;
    anyPool = anyPool || pool[i] != 0;
  }
  if (!anyPool) {
    pool = kv.cross_mask_valid;
  }
  size_t poolCount = 0;
  for (uint8_t p : pool) {
    poolCount += p;
  }
  std::vector<float> gates(nl);
  std::vector<double> pooled(dim);
  for (size_t l = 0; l < nl; ++l) {
    std::fill(pooled.begin(), pooled.end(), 0.0);
    const float* v = kv.layer_v[l].data();
    for (size_t i = 0; i < n; ++i) {
      if (pool[i] != 0) {
        for (size_t d = 0; d < dim; ++d) {
          pooled[d] += v[i * dim + d];
        }
      }
    }
    // The reference clamps the divisor to 1.
    const double denom = static_cast<double>(std::max<size_t>(poolCount, 1));
    const float* w = gateWeights.data() + l * (dim + 1);
    double logit = w[dim];
    for (size_t d = 0; d < dim; ++d) {
      logit += static_cast<double>(w[d]) * (pooled[d] / denom);
    }
    const auto gate = static_cast<float>(1.0 / (1.0 + std::exp(-logit)));
    gates[l] = gate;
    for (size_t i = 0; i < n; ++i) {
      if (depthMask[i] == 0) {
        continue;
      }
      for (size_t d = 0; d < dim; ++d) {
        kv.layer_k[l][i * dim + d] *= gate;
        kv.layer_v[l][i * dim + d] *= gate;
      }
    }
  }
  return gates;
}

std::vector<float> molmoact2TimeEmbedding(float t, int dim, float maxPeriod) {
  if (dim < MIN_TIME_EMBED_DIM || dim % 2 != 0 || maxPeriod <= 0.0f) {
    throw std::invalid_argument("molmoact2TimeEmbedding: bad geometry");
  }
  const int half = dim / 2;
  const float step = -std::log(maxPeriod) / static_cast<float>(half - 1);
  std::vector<float> emb(static_cast<size_t>(dim));
  for (int i = 0; i < half; ++i) {
    const float arg = t * std::exp(static_cast<float>(i) * step);
    emb[i] = std::sin(arg);
    emb[half + i] = std::cos(arg);
  }
  return emb;
}

std::vector<float> molmoact2UnnormalizeActions(
    const float* trajectory, int trajectoryRows, int rowStride, int firstRow,
    int nRows, const MolmoAct2NormTag& tag) {
  const int dim = tag.action_dim;
  if (trajectory == nullptr || dim <= 0 || dim > rowStride || firstRow < 0 ||
      nRows <= 0 || int64_t{firstRow} + nRows > trajectoryRows ||
      static_cast<int>(tag.action_q01.size()) != dim ||
      static_cast<int>(tag.action_q99.size()) != dim ||
      static_cast<int>(tag.action_mask.size()) != dim) {
    throw std::invalid_argument("molmoact2UnnormalizeActions: bad shapes");
  }
  std::vector<float> out(static_cast<size_t>(nRows) * dim);
  for (int r = 0; r < nRows; ++r) {
    const float* row =
        trajectory + static_cast<size_t>(firstRow + r) * rowStride;
    for (int d = 0; d < dim; ++d) {
      const float x = std::clamp(row[d], NORM_LO, NORM_HI);
      out[static_cast<size_t>(r) * dim + d] =
          tag.action_mask[d] != 0
              ? (x - NORM_LO) * (tag.action_q99[d] - tag.action_q01[d]) /
                        (NORM_HI - NORM_LO) +
                    tag.action_q01[d]
              : x;
    }
  }
  return out;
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

struct ExpertBlockW {
  ggml_tensor* mod_w;
  ggml_tensor* mod_b;
  ggml_tensor* q_w;
  ggml_tensor* q_b;
  ggml_tensor* k_w;
  ggml_tensor* k_b;
  ggml_tensor* v_w;
  ggml_tensor* v_b;
  ggml_tensor* out_w;
  ggml_tensor* out_b;
  ggml_tensor* cross_q_w;
  ggml_tensor* cross_q_b;
  ggml_tensor* cross_out_w;
  ggml_tensor* cross_out_b;
  ggml_tensor* gate_w;
  ggml_tensor* gate_b;
  ggml_tensor* up_w;
  ggml_tensor* up_b;
  ggml_tensor* down_w;
  ggml_tensor* down_b;
};

// Allocator for one phase: gallocr on the CPU path, a scheduler over
// {gpu, cpu} on the GPU path. Cached across calls.
struct PhaseSched {
  ggml_gallocr_t galloc = nullptr;
  ggml_backend_sched_t sched = nullptr;
  size_t graph_cap = 0;
};

// Graph context sized for struct space only (no_alloc); the allocator places
// the data.
size_t phaseGraphSize(int numLayers, size_t minSize) {
  return std::max(
      minSize,
      PHASE_NODES_FIXED +
          static_cast<size_t>(numLayers) * PHASE_NODES_PER_BLOCK);
}

size_t phaseTensorSlots(size_t graphSize) {
  return std::max(GRAPH_TENSOR_SLOTS, graphSize * TENSOR_SLOTS_PER_NODE);
}

struct GraphCtx {
  std::vector<uint8_t> mem;
  ggml_context* ctx = nullptr;
  explicit GraphCtx(size_t graphSize, size_t tensorSlots = GRAPH_TENSOR_SLOTS) {
    mem.resize(
        ggml_tensor_overhead() * tensorSlots +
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

// A graph node copied back to the host, optionally a contiguous slice of it.
struct Readback {
  std::string name;
  ggml_tensor* t;
  size_t offset_elems;
  size_t n_elems;
};

// The expert graph of the last infer(), kept with its allocation so the
// next call with the same shape only rewrites the inputs. Building and
// allocating the 10-step unrolled graph costs about 35 ms on an M5 Pro, a
// quarter of the expert phase. Calls that capture stages build their own.
//
// The context is the whole KvStore and the cross mask hides the rows past
// the call's own length. With depth reasoning the store holds the prompt plus
// the whole decode budget, so the graph is reused when only the number of
// decoded tokens changes. Dropped whenever the store is reallocated.
struct ExpertGraph {
  std::unique_ptr<GraphCtx> g;
  ggml_cgraph* gf = nullptr;
  ggml_tensor* cross_mask = nullptr;
  // Depth reasoning only, see buildExpertGraph.
  ggml_tensor* gate_w = nullptr;
  ggml_tensor* gate_b = nullptr;
  ggml_tensor* gate_pool = nullptr;
  ggml_tensor* gate_depth_rows = nullptr;
  ggml_tensor* gate_other_rows = nullptr;
  ggml_tensor* time_emb = nullptr;
  ggml_tensor* one_plus_block = nullptr;
  ggml_tensor* one_plus_final = nullptr;
  ggml_tensor* pos = nullptr;
  ggml_tensor* dim_mask = nullptr;
  ggml_tensor* x_in = nullptr;
  std::vector<Readback> rb;
  int n_steps = 0;
  int horizon = 0;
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

// The text K/V of the last prefill, kept on the compute backend: the prefill
// graph writes the prompt rows, each depth decode step writes and attends to
// its own row, and the expert graph reads the tensors in place. Nothing
// crosses to the host unless the caller asks for a host copy.
//
// `k` and `v` are F32 [kv_dim, capacity, layers]; a layer's rows are
// row-major (row, kv_dim) with the heads contiguous in a row, as
// MolmoAct2PrefillOutput documents. The capacity is the prefix length, plus
// the decode budget with depth reasoning.
//
// Depth reasoning keeps a second copy per layer in the layout the decode
// step's attention reads as is: `attn_k` [head_dim, capacity, kv_heads] and
// `attn_v` [capacity, head_dim, kv_heads], the operands of the two attention
// matmuls. Rebuilding those from `k` and `v` would copy the whole cache for
// every layer of every decoded token.
struct KvStore {
  ggml_context* ctx = nullptr;
  ggml_backend_buffer_t buf = nullptr;
  ggml_tensor* k = nullptr;
  ggml_tensor* v = nullptr;
  std::vector<ggml_tensor*> attn_k;
  std::vector<ggml_tensor*> attn_v;
  int capacity = 0;
  // Bumped each time the rows are rewritten. A prefill output that left its
  // K/V here carries the value it wrote and is stale once they differ.
  uint64_t epoch = 0;
};

void kvStoreFree(KvStore& c) {
  if (c.buf != nullptr) {
    ggml_backend_buffer_free(c.buf);
  }
  if (c.ctx != nullptr) {
    ggml_free(c.ctx);
  }
  // The epoch outlives the allocation, so an output of the freed store never
  // matches a later one.
  const uint64_t epoch = c.epoch;
  c = {};
  c.epoch = epoch;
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
  // F32 accumulation for the text GEMMs, Vulkan only. With F16 weights, the
  // RADV kernels lose enough per layer that the layer-35 V cache misses the
  // f16 gate (Radeon 8060S: cos 0.9972, 0.99993 with this, same prefill time).
  // On CUDA it did not move that number and nearly doubled the text prefill.
  bool text_prec_f32 = false;
  // Fused attention in the vision tower, Metal only: 15 ms off the 163 ms
  // vision phase on an M5 Pro with the stages slightly closer to the
  // reference. CUDA's kernel rounds K and V to F16, which the ViT
  // precision fix above exists to avoid, and it was not measured elsewhere.
  bool vision_flash_attn = false;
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

  ggml_tensor* time_in_w = nullptr;
  ggml_tensor* time_in_b = nullptr;
  ggml_tensor* time_out_w = nullptr;
  ggml_tensor* time_out_b = nullptr;
  ggml_tensor* action_in_w = nullptr;
  ggml_tensor* action_in_b = nullptr;
  ggml_tensor* ctx_k_w = nullptr;
  ggml_tensor* ctx_v_w = nullptr;
  std::vector<ExpertBlockW> eblocks;
  ggml_tensor* final_mod_w = nullptr;
  ggml_tensor* final_mod_b = nullptr;
  ggml_tensor* action_out_w = nullptr;
  ggml_tensor* action_out_b = nullptr;

  // Depth reasoning only.
  ggml_tensor* lm_head = nullptr;
  // Per layer: kv_dim gate weights then the bias, as F32 on the host.
  std::vector<float> depth_gate;

  std::vector<MolmoAct2NormTag> norm_tags;
  // Guards active_tag: setEmbodiment runs on the JS thread while infer runs
  // on the worker.
  mutable std::mutex tag_mutex;
  size_t active_tag = 0;
  // Camera limit for the active tag: the tag's own count, or the caller's
  // override.
  int active_num_cameras = 0;

  PhaseSched sched_vision;
  PhaseSched sched_text;
  PhaseSched sched_expert;
  PhaseSched sched_decode;
  // Depth reasoning: the multi-token steps that replay unchanged cells.
  PhaseSched sched_replay;
  // Valid only while sched_expert holds its allocation and kv_store its
  // tensors.
  ExpertGraph expert_graph;
  // Expert graphs built so far, cached and capturing ones alike.
  size_t expert_graph_builds = 0;
  KvStore kv_store;

  MolmoAct2ModelInternal() = default;
  MolmoAct2ModelInternal(const MolmoAct2ModelInternal&) = delete;
  MolmoAct2ModelInternal& operator=(const MolmoAct2ModelInternal&) = delete;

  ~MolmoAct2ModelInternal() {
    phaseFree(sched_vision);
    phaseFree(sched_text);
    phaseFree(sched_expert);
    phaseFree(sched_decode);
    phaseFree(sched_replay);
    kvStoreFree(kv_store);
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

std::string key(const char* suffix) { return std::string(ARCH) + "." + suffix; }

int requireInt(gguf_context* g, const char* suffix) {
  return static_cast<int>(ggufRequireU32(g, key(suffix), LOAD_WHO));
}

void requireStrEquals(
    gguf_context* g, const char* suffix, const char* expected) {
  const std::string v = ggufRequireStr(g, key(suffix), LOAD_WHO);
  if (v != expected) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": unsupported " + key(suffix) + "='" + v +
        "' (expected '" + expected + "')");
  }
}

bool hasKey(gguf_context* g, const char* suffix) {
  return gguf_find_key(g, key(suffix).c_str()) >= 0;
}

// preprocessMolmoAct2Image (src/addon.ts) stretches with bilinear sampling and
// maps pixels with mean and std 0.5, so a GGUF that records another
// preprocessing would get wrong pixels. A GGUF without the keys still loads.
void requirePreprocessingIfPresent(gguf_context* g) {
  constexpr float preprocessMeanStd = 0.5f;
  constexpr size_t rgbChannels = 3;
  if (hasKey(g, "vision.crop_mode")) {
    requireStrEquals(g, "vision.crop_mode", "resize");
  }
  if (hasKey(g, "vision.resample")) {
    requireStrEquals(g, "vision.resample", "bilinear");
  }
  for (const char* suffix : {"vision.image_mean", "vision.image_std"}) {
    if (!hasKey(g, suffix)) {
      continue;
    }
    const std::vector<float> v =
        ggufRequireArray<float>(g, key(suffix), GGUF_TYPE_FLOAT32, LOAD_WHO);
    bool same = v.size() == rgbChannels;
    for (const float x : v) {
      same = same && x == preprocessMeanStd;
    }
    if (!same) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": unsupported " + key(suffix) +
          " (preprocessMolmoAct2Image uses 0.5 per RGB channel)");
    }
  }
}

template <size_t N>
void requireLayout(
    gguf_context* g, const char* suffix,
    const std::array<const char*, N>& expected) {
  const std::vector<std::string> got =
      ggufRequireStrArray(g, key(suffix), LOAD_WHO);
  bool same = got.size() == N;
  for (size_t i = 0; same && i < N; ++i) {
    same = got[i] == expected[i];
  }
  if (!same) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": unsupported " + key(suffix) +
        " chunk order");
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
  requirePreprocessingIfPresent(g);

  const std::vector<int> pool = ggufRequireArray<int32_t>(
      g, key("connector.pool_size"), GGUF_TYPE_INT32, LOAD_WHO);
  if (pool.size() != 2) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": connector.pool_size must have 2 dims");
  }
  h.pool_h = pool[0];
  h.pool_w = pool[1];
  h.pool_input_dim = requireInt(g, "connector.pool_input_dim");
  h.pool_hidden_size = requireInt(g, "connector.pool_hidden_size");
  h.pool_num_heads = requireInt(g, "connector.pool_num_heads");
  h.pool_head_dim = requireInt(g, "connector.pool_head_dim");
  if (requireInt(g, "connector.pool_num_kv_heads") != h.pool_num_heads) {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": grouped attention pooling (pool_num_kv_heads != "
        "pool_num_heads) is not supported");
  }
  if (!ggufRequireBool(g, key("connector.pool_attention_mask"), LOAD_WHO)) {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": connector.pool_attention_mask=false is not supported");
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
        std::string(LOAD_WHO) +
        ": expert.cross_mask_span must be [start, end]");
  }
  h.cross_mask_span_start = span[0];
  h.cross_mask_span_end = span[1];

  h.expert_num_layers = requireInt(g, "expert.num_layers");
  h.expert_context_kv_dim = requireInt(g, "expert.context_kv_dim");
  h.expert_hidden_size = requireInt(g, "expert.hidden_size");
  h.expert_num_heads = requireInt(g, "expert.num_heads");
  h.expert_head_dim = requireInt(g, "expert.head_dim");
  h.expert_ffn_length = requireInt(g, "expert.ffn_length");
  h.expert_rms_norm_eps =
      ggufRequireF32(g, key("expert.rms_norm_eps"), LOAD_WHO);
  h.expert_qk_norm_eps = ggufRequireF32(g, key("expert.qk_norm_eps"), LOAD_WHO);
  h.expert_rope_freq_base =
      ggufRequireF32(g, key("expert.rope_freq_base"), LOAD_WHO);
  h.expert_timestep_embed_dim = requireInt(g, "expert.timestep_embed_dim");
  h.expert_timestep_max_period =
      ggufRequireF32(g, key("expert.timestep_max_period"), LOAD_WHO);
  requireStrEquals(g, "expert.rope_type", "neox");
  if (!ggufRequireBool(g, key("expert.context_norm"), LOAD_WHO) ||
      ggufRequireBool(g, key("expert.causal_attn"), LOAD_WHO)) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": only expert.context_norm=true with "
                                "expert.causal_attn=false is supported");
  }
  requireLayout(g, "expert.modulation_layout", BLOCK_MOD_LAYOUT);
  requireLayout(g, "expert.final_modulation_layout", FINAL_MOD_LAYOUT);
  h.max_action_dim = requireInt(g, "max_action_dim");
  h.max_action_horizon = requireInt(g, "max_action_horizon");

  h.flow_num_steps = requireInt(g, "flow.num_steps");
  h.flow_mask_action_dim_padding =
      ggufRequireBool(g, key("flow.mask_action_dim_padding"), LOAD_WHO);
  requireStrEquals(g, "flow.schedule", "uniform");
  requireStrEquals(g, "flow.integrator", "euler");
  // The loop below starts from noise at t = 0 and integrates towards 1.
  if (ggufRequireF32(g, key("flow.noise_time"), LOAD_WHO) != 0.0f) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": flow.noise_time must be 0");
  }
  h.n_obs_steps = requireInt(g, "n_obs_steps");

  // GGUFs converted before depth reasoning have no depth.enabled key.
  h.depth_enabled = gguf_find_key(g, key("depth.enabled").c_str()) >= 0 &&
                    ggufRequireBool(g, key("depth.enabled"), LOAD_WHO);
  if (h.depth_enabled) {
    h.depth_start_token = requireInt(g, "token.depth_start_token");
    h.depth_end_token = requireInt(g, "token.depth_end_token");
    h.depth_code_token = requireInt(g, "token.depth_token_start");
    h.depth_num_tokens = requireInt(g, "depth.num_tokens");
    h.depth_num_codes = requireInt(g, "depth.num_codes");
    h.depth_max_decode_steps = requireInt(g, "depth.max_decode_steps");
    h.depth_gate_token_ids = ggufRequireArray<int32_t>(
        g, key("expert.depth_gate_token_ids"), GGUF_TYPE_INT32, LOAD_WHO);
  }
}

void readNormTags(MolmoAct2ModelInternal& m) {
  gguf_context* g = m.gguf;
  requireStrEquals(g, "norm.mode", "q01_q99");
  const std::vector<std::string> tags =
      ggufRequireStrArray(g, key("norm.tags"), LOAD_WHO);
  if (tags.empty()) {
    throw std::runtime_error(std::string(LOAD_WHO) + ": norm.tags is empty");
  }
  for (const std::string& name : tags) {
    const std::string p = "norm." + name + ".";
    auto sub = [&](const char* suffix) { return p + suffix; };
    MolmoAct2NormTag t;
    t.tag = name;
    t.action_horizon = requireInt(g, sub("action_horizon").c_str());
    t.n_action_steps = requireInt(g, sub("n_action_steps").c_str());
    t.action_dim = requireInt(g, sub("action.dim").c_str());
    t.num_cameras = requireInt(g, sub("num_camera_keys").c_str());
    t.action_q01 = ggufRequireArray<float>(
        g, key(sub("action.q01").c_str()), GGUF_TYPE_FLOAT32, LOAD_WHO);
    t.action_q99 = ggufRequireArray<float>(
        g, key(sub("action.q99").c_str()), GGUF_TYPE_FLOAT32, LOAD_WHO);
    t.action_mask = ggufRequireArray<uint8_t>(
        g, key(sub("action.mask").c_str()), GGUF_TYPE_BOOL, LOAD_WHO);
    molmoact2ValidateNormTag(t, m.hp);
    if (name == DEFAULT_NORM_TAG) {
      m.active_tag = m.norm_tags.size();
    }
    m.norm_tags.push_back(std::move(t));
  }
}

// Floats per camera in a processor patch buffer: num_patches *
// patch_size^2 * 3 (RGB). In int64 so a crafted GGUF cannot wrap it.
int64_t imagePatchElems(const MolmoAct2Hparams& h) {
  constexpr int64_t rgbChannels = 3;
  return static_cast<int64_t>(h.vision_num_patches) * h.vision_patch_size *
         h.vision_patch_size * rgbChannels;
}

} // namespace

void molmoact2ValidateHparams(const MolmoAct2Hparams& h) {
  auto inRange = [](int v, int hi) { return v > 0 && v <= hi; };
  // Products of two GGUF ints, in int64 so a crafted value cannot wrap them.
  auto mul = [](int a, int b) { return int64_t{a} * b; };
  const int grid =
      h.vision_patch_size > 0 ? h.vision_image_size / h.vision_patch_size : 0;
  const int64_t pooledH =
      h.pool_h > 0 ? (int64_t{grid} + h.pool_h - 1) / h.pool_h : 0;
  const int64_t pooledW =
      h.pool_w > 0 ? (int64_t{grid} + h.pool_w - 1) / h.pool_w : 0;
  bool ok =
      inRange(h.vision_num_layers, MAX_LAYERS) &&
      inRange(h.text_num_layers, MAX_LAYERS) &&
      inRange(h.vision_hidden_size, MAX_DIM) &&
      inRange(h.vision_num_heads, MAX_DIM) &&
      inRange(h.vision_patch_size, MAX_DIM) &&
      inRange(h.vision_image_size, MAX_IMAGE_SIZE) &&
      inRange(h.vision_num_patches, MAX_PATCHES) &&
      imagePatchElems(h) <= std::numeric_limits<int>::max() &&
      inRange(h.text_hidden_size, MAX_DIM) &&
      inRange(h.text_num_heads, MAX_DIM) &&
      inRange(h.text_num_kv_heads, MAX_DIM) &&
      inRange(h.text_head_dim, MAX_DIM) &&
      inRange(h.text_embd_rows, MAX_VOCAB) && inRange(h.pool_h, MAX_DIM) &&
      inRange(h.pool_w, MAX_DIM) && inRange(h.pool_num_heads, MAX_DIM) &&
      // A window wider than the grid pools to one token whatever its size,
      // so tokens_per_image alone cannot bound pool_h * pool_w.
      h.pool_h <= grid && h.pool_w <= grid &&
      h.vision_image_size % h.vision_patch_size == 0 &&
      grid * grid == h.vision_num_patches &&
      mul(h.vision_num_heads, h.vision_head_dim) == h.vision_hidden_size &&
      mul(h.pool_num_heads, h.pool_head_dim) == h.pool_hidden_size &&
      pooledH * pooledW == h.tokens_per_image &&
      h.text_num_heads % h.text_num_kv_heads == 0 &&
      mul(h.text_num_heads, h.text_head_dim) <= MAX_DIM &&
      // runVision concatenates these block outputs; an empty list with
      // pool_input_dim 0 would otherwise pass the width check below.
      !h.vision_feature_layers.empty() && inRange(h.pool_input_dim, MAX_DIM) &&
      static_cast<int64_t>(h.vision_feature_layers.size()) *
              h.vision_hidden_size ==
          h.pool_input_dim &&
      h.connector_out_dim == h.text_hidden_size &&
      // The action expert block i cross-attends to LLM layer i's K/V.
      h.expert_num_layers == h.text_num_layers &&
      h.expert_context_kv_dim == mul(h.text_num_kv_heads, h.text_head_dim) &&
      inRange(h.expert_hidden_size, MAX_DIM) &&
      inRange(h.expert_num_heads, MAX_DIM) &&
      inRange(h.expert_ffn_length, MAX_DIM) &&
      mul(h.expert_num_heads, h.expert_head_dim) == h.expert_hidden_size &&
      // Half-split RoPE and the [sin | cos] time embedding need even dims.
      h.expert_head_dim % 2 == 0 && h.expert_timestep_embed_dim % 2 == 0 &&
      inRange(h.expert_timestep_embed_dim / 2 - 1, MAX_DIM) &&
      h.expert_timestep_max_period > 0.0f &&
      inRange(h.max_action_dim, MAX_DIM) &&
      inRange(h.max_action_horizon, MAX_DIM) &&
      // The chunk starts at row n_obs_steps - 1 of the horizon.
      inRange(h.n_obs_steps, h.max_action_horizon) &&
      inRange(h.flow_num_steps, MAX_FLOW_STEPS);
  for (int l : h.vision_feature_layers) {
    ok = ok && l >= 0 && l < h.vision_num_layers;
  }
  if (h.depth_enabled) {
    ok = ok && inRange(h.depth_num_tokens, MAX_VOCAB) &&
         inRange(h.depth_num_codes, h.depth_max_decode_steps) &&
         inRange(h.depth_max_decode_steps, MAX_VOCAB) &&
         h.depth_code_token >= 0 && !h.depth_gate_token_ids.empty();
  }
  if (!ok) {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": GGUF hparams are out of range or inconsistent");
  }
}

void molmoact2ValidateNormTag(
    const MolmoAct2NormTag& t, const MolmoAct2Hparams& h) {
  const auto dim = static_cast<size_t>(t.action_dim);
  // The chunk is rows [n_obs_steps - 1, n_obs_steps - 1 + n_action_steps)
  // of the generated horizon.
  const bool ok =
      t.action_dim > 0 && t.action_dim <= h.max_action_dim &&
      t.action_horizon > 0 && t.action_horizon <= h.max_action_horizon &&
      t.n_action_steps > 0 && h.n_obs_steps > 0 && t.num_cameras >= 0 &&
      t.num_cameras <= MAX_CAMERAS &&
      int64_t{h.n_obs_steps} - 1 + t.n_action_steps <= t.action_horizon &&
      t.action_q01.size() == dim && t.action_q99.size() == dim &&
      t.action_mask.size() == dim;
  if (!ok) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": norm tag '" + t.tag +
        "' is out of range or inconsistent");
  }
  // hparams.chunkSize is action_horizon: it sizes the caller's noise, and
  // callers also read it as the number of returned action rows, which is
  // n_action_steps. Every published tag has the two equal; a tag that does
  // not would return a chunk of a different shape than the one reported.
  if (t.n_action_steps != t.action_horizon) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": norm tag '" + t.tag +
        "' has n_action_steps " + std::to_string(t.n_action_steps) +
        " != action_horizon " + std::to_string(t.action_horizon) +
        ", which is not supported");
  }
}

void molmoact2ValidateDepthTokens(const MolmoAct2Hparams& h) {
  auto inVocab = [&](int id) { return id >= 0 && id < h.text_vocab_size; };
  const bool ok =
      inVocab(h.depth_start_token) && inVocab(h.depth_end_token) &&
      inVocab(h.depth_code_token) && h.depth_num_tokens > 0 &&
      int64_t{h.depth_code_token} + h.depth_num_tokens <= h.text_vocab_size;
  if (!ok) {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": depth marker or code token ids are outside the lm_head "
        "vocab of " +
        std::to_string(h.text_vocab_size));
  }
}

namespace {

ggml_tensor* mustGet(
    MolmoAct2ModelInternal& m, const std::string& name, int64_t ne0,
    int64_t ne1 = 1) {
  ggml_tensor* t = ggml_get_tensor(m.ctx_w, name.c_str());
  if (t == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": tensor missing from GGUF: " + name);
  }
  if (t->ne[0] != ne0 || t->ne[1] != ne1 || t->ne[2] != 1 || t->ne[3] != 1) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": tensor " + name + " has shape [" +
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
  // attn_out keeps the adapter width (adapter.hidden_size), which the
  // projector then reads; shipped checkpoints happen to match the ViT width.
  m.pool_out_w = mustGet(m, "mm.pool.attn_out.weight", ph, ph);
  m.pool_out_b = mustGet(m, "mm.pool.attn_out.bias", ph);
  m.proj_gate_w = mustGet(m, "mm.proj.ffn_gate.weight", ph, h.proj_ffn_length);
  m.proj_up_w = mustGet(m, "mm.proj.ffn_up.weight", ph, h.proj_ffn_length);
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

  const int ed = h.expert_hidden_size;
  const int ef = h.expert_ffn_length;
  const int ad = h.max_action_dim;
  m.time_in_w =
      mustGet(m, "expert.time_mlp_in.weight", h.expert_timestep_embed_dim, ed);
  m.time_in_b = mustGet(m, "expert.time_mlp_in.bias", ed);
  m.time_out_w = mustGet(m, "expert.time_mlp_out.weight", ed, ed);
  m.time_out_b = mustGet(m, "expert.time_mlp_out.bias", ed);
  m.action_in_w = mustGet(m, "expert.action_in.weight", ad, ed);
  m.action_in_b = mustGet(m, "expert.action_in.bias", ed);
  m.ctx_k_w = mustGet(m, "expert.ctx_k_proj.weight", kvd, ed);
  m.ctx_v_w = mustGet(m, "expert.ctx_v_proj.weight", kvd, ed);
  m.final_mod_w =
      mustGet(m, "expert.final.modulation.weight", ed, ModFinalChunks * ed);
  m.final_mod_b =
      mustGet(m, "expert.final.modulation.bias", ModFinalChunks * ed);
  m.action_out_w = mustGet(m, "expert.action_out.weight", ed, ad);
  m.action_out_b = mustGet(m, "expert.action_out.bias", ad);
  m.eblocks.resize(h.expert_num_layers);
  for (int i = 0; i < h.expert_num_layers; ++i) {
    const std::string p = "expert.blk." + std::to_string(i) + ".";
    ExpertBlockW& b = m.eblocks[i];
    b.mod_w = mustGet(m, p + "modulation.weight", ed, ModBlockChunks * ed);
    b.mod_b = mustGet(m, p + "modulation.bias", ModBlockChunks * ed);
    b.q_w = mustGet(m, p + "attn_q.weight", ed, ed);
    b.q_b = mustGet(m, p + "attn_q.bias", ed);
    b.k_w = mustGet(m, p + "attn_k.weight", ed, ed);
    b.k_b = mustGet(m, p + "attn_k.bias", ed);
    b.v_w = mustGet(m, p + "attn_v.weight", ed, ed);
    b.v_b = mustGet(m, p + "attn_v.bias", ed);
    b.out_w = mustGet(m, p + "attn_out.weight", ed, ed);
    b.out_b = mustGet(m, p + "attn_out.bias", ed);
    b.cross_q_w = mustGet(m, p + "cross_q.weight", ed, ed);
    b.cross_q_b = mustGet(m, p + "cross_q.bias", ed);
    b.cross_out_w = mustGet(m, p + "cross_out.weight", ed, ed);
    b.cross_out_b = mustGet(m, p + "cross_out.bias", ed);
    b.gate_w = mustGet(m, p + "ffn_gate.weight", ed, ef);
    b.gate_b = mustGet(m, p + "ffn_gate.bias", ef);
    b.up_w = mustGet(m, p + "ffn_up.weight", ed, ef);
    b.up_b = mustGet(m, p + "ffn_up.bias", ef);
    b.down_w = mustGet(m, p + "ffn_down.weight", ef, ed);
    b.down_b = mustGet(m, p + "ffn_down.bias", ed);
  }

  if (m.hp.depth_enabled) {
    ggml_tensor* head = ggml_get_tensor(m.ctx_w, "output.weight");
    if (head == nullptr || head->ne[0] != td || head->ne[1] <= 0 ||
        head->ne[1] > h.text_embd_rows) {
      throw std::runtime_error(
          std::string(LOAD_WHO) +
          ": depth reasoning needs output.weight [text_hidden, "
          "vocab] with vocab <= text.embd_rows");
    }
    m.lm_head = mustGet(m, "output.weight", td, head->ne[1]);
    m.hp.text_vocab_size = static_cast<int>(head->ne[1]);
    molmoact2ValidateDepthTokens(m.hp);
    for (int i = 0; i < h.expert_num_layers; ++i) {
      const std::string p = "expert.blk." + std::to_string(i) + ".depth_gate.";
      mustGet(m, p + "weight", kvd, 1);
      mustGet(m, p + "bias", 1);
    }
  }
}

// Host F32 copy of the depth gates, read after the weights are loaded.
void readDepthGate(MolmoAct2ModelInternal& m) {
  const MolmoAct2Hparams& h = m.hp;
  const int kvd = h.text_num_kv_heads * h.text_head_dim;
  m.depth_gate.assign(static_cast<size_t>(h.expert_num_layers) * (kvd + 1), 0);
  auto read = [](ggml_tensor* t, float* dst) {
    const int64_t n = ggml_nelements(t);
    if (t->type == GGML_TYPE_F32) {
      ggml_backend_tensor_get(t, dst, 0, n * sizeof(float));
    } else if (t->type == GGML_TYPE_F16) {
      std::vector<ggml_fp16_t> tmp(n);
      ggml_backend_tensor_get(t, tmp.data(), 0, n * sizeof(ggml_fp16_t));
      ggml_fp16_to_fp32_row(tmp.data(), dst, n);
    } else {
      throw std::runtime_error(
          std::string(std::string(LOAD_WHO) + ": depth gate tensor type ") +
          ggml_type_name(t->type) + " is not supported");
    }
  };
  for (int i = 0; i < h.expert_num_layers; ++i) {
    const std::string p = "expert.blk." + std::to_string(i) + ".depth_gate.";
    float* dst = m.depth_gate.data() + static_cast<size_t>(i) * (kvd + 1);
    read(ggml_get_tensor(m.ctx_w, (p + "weight").c_str()), dst);
    read(ggml_get_tensor(m.ctx_w, (p + "bias").c_str()), dst + kvd);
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
// Read-ahead of the whole mapping only pays off when it stays resident:
// on a file near the RAM size it evicts pages the load is about to touch.
// Half the RAM keeps the f16 GGUF (about 10 GB) on a 24 GB machine and skips
// the f32 one (about 20 GB).
constexpr double READ_AHEAD_MAX_RAM_FRACTION = 0.5;

bool fitsReadAhead(size_t fileSize) {
  const long pages = sysconf(_SC_PHYS_PAGES);
  const long pageSize = sysconf(_SC_PAGE_SIZE);
  if (pages <= 0 || pageSize <= 0) {
    return false;
  }
  const double ram = static_cast<double>(pages) * static_cast<double>(pageSize);
  return static_cast<double>(fileSize) <= ram * READ_AHEAD_MAX_RAM_FRACTION;
}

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
  if (fitsReadAhead(fileSize)) {
    madvise(addr, fileSize, MADV_WILLNEED);
  }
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
    // The weights are split into ranges of the buft max size (1 GiB on
    // Vulkan). When a later range fails, ggml-alloc frees the earlier buffers
    // but leaves their tensors pointing into them, so the CPU retry would
    // abort in ggml_backend_tensor_alloc or reuse freed memory.
    unwireTensors(m);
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

// The fused node one visionBlock builds, offered to the backend: an older
// Apple GPU's Metal kernel can lack it, and the scheduler would then run that
// op on the CPU in every layer.
bool visionFlashAttnSupported(
    ggml_backend_t backend, const MolmoAct2Hparams& h) {
  // q, k, v, their three permuted views and the fused node.
  constexpr size_t probeTensors = 7;
  ggml_init_params p{ggml_tensor_overhead() * probeTensors, nullptr, true};
  ggml_context* ctx = ggml_init(p);
  if (ctx == nullptr) {
    return false;
  }
  const int64_t hd = h.vision_head_dim;
  const int64_t nh = h.vision_num_heads;
  const int64_t np = h.vision_num_patches;
  auto qkv = [&]() {
    return ggml_permute(
        ctx, ggml_new_tensor_4d(ctx, GGML_TYPE_F32, hd, nh, np, 1), 0, 2, 1, 3);
  };
  ggml_tensor* q = qkv();
  ggml_tensor* k = qkv();
  ggml_tensor* v = qkv();
  ggml_tensor* o = ggml_flash_attn_ext(
      ctx,
      q,
      k,
      v,
      nullptr,
      1.0f / std::sqrt(static_cast<float>(hd)),
      0.0f,
      0.0f);
  ggml_prec_set_acc(o, GGML_PREC_F32);
  const bool ok = ggml_backend_supports_op(backend, o);
  ggml_free(ctx);
  return ok;
}

std::unique_ptr<MolmoAct2ModelInternal> loadModel(
    const std::string& path, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride,
    const VlaEmbodimentRequest& embodiment) {
  using vla_backend_selection::StrictGpuFailure;
  using vla_backend_selection::strictGpuRefusal;
  // A request no MolmoAct2 GGUF can honour fails before the file is opened.
  checkEmbodimentRequest(embodiment);
  vla_backend_selection::loadBackendsOnce(backendsDir);
  auto m = std::make_unique<MolmoAct2ModelInternal>();

  ggml_backend_dev_t cpuDev =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (cpuDev == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": no CPU backend available");
  }
  m->backend_cpu = ggml_backend_dev_init(cpuDev, nullptr);
  if (m->backend_cpu == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": failed to init CPU backend");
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
        const std::string reg =
            ggml_backend_reg_name(ggml_backend_dev_backend_reg(gpu));
        m->text_prec_f32 = reg == "Vulkan";
        m->vision_flash_attn = reg == "MTL";
      } else if (strictGpu) {
        throw std::runtime_error(
            std::string(LOAD_WHO) + ": " +
            strictGpuRefusal(
                StrictGpuFailure::DeviceInitFailed, backendOverride));
      }
    } else if (strictGpu) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": " +
          strictGpuRefusal(StrictGpuFailure::NoDevice, backendOverride));
    }
  }

  gguf_init_params gp{};
  gp.no_alloc = true;
  gp.ctx = &m->ctx_w;
  m->gguf = gguf_init_from_file(path.c_str(), gp);
  if (m->gguf == nullptr) {
    throw std::runtime_error(
        std::string(LOAD_WHO) + ": gguf_init_from_file failed: " + path);
  }
  const std::string arch = ggufGetStrOr(m->gguf, "general.architecture", "");
  if (arch != ARCH) {
    throw std::runtime_error(
        std::string(LOAD_WHO) +
        ": expected general.architecture=molmoact2, got '" + arch + "'");
  }
  readHparams(*m);
  molmoact2ValidateHparams(m->hp);
  m->vision_flash_attn =
      m->vision_flash_attn && visionFlashAttnSupported(m->backend, m->hp);
  readNormTags(*m);
  // Resolved before the weights are read, so an unknown tag does not cost a
  // multi-GB load.
  const MolmoAct2NormSelection sel =
      molmoact2ResolveNormTag(m->norm_tags, m->active_tag, embodiment);
  m->active_tag = sel.index;
  m->active_num_cameras = sel.num_cameras;
  bindWeights(*m);

  if (!loadWeights(*m, path)) {
    if (!m->has_gpu || strictGpu) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": " +
          (m->has_gpu ? strictGpuRefusal(
                            StrictGpuFailure::WeightLoadFailed,
                            backendOverride,
                            m->backend_name)
                      : std::string("weight load failed")));
    }
    QLOG_IF(
        Priority::WARNING,
        "MolmoAct2: GPU weight load failed, falling back to CPU");
    // Every failure path already unwires; repeated here so the CPU load
    // never starts from a tensor still bound to a GPU buffer, and before the
    // GPU backend that owns those buffers is freed.
    unwireTensors(*m);
    ggml_backend_free(m->backend);
    m->backend = m->backend_cpu;
    m->has_gpu = false;
    // Both pick a GPU-only path; CPU runs the tested default.
    m->vision_flash_attn = false;
    m->text_prec_f32 = false;
    m->backend_name = ggml_backend_name(m->backend_cpu);
    if (!loadWeights(*m, path)) {
      throw std::runtime_error(
          std::string(LOAD_WHO) + ": weight load failed on CPU");
    }
  }
  if (m->hp.depth_enabled) {
    readDepthGate(*m);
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

// The vision tower and connector GEMMs ask for F32 accumulation. With F16
// weights, CUDA's cuBLAS path otherwise rounds the activations to F16 and
// Vulkan picks its F16-accumulator kernels; the vision error then grows
// through the 36 text layers until the layer-35 V cache misses the f16 gate
// (DGX Spark: cos 0.9970 on CUDA and 0.9990 on Vulkan, 0.9997 and 0.9995 with
// this). Text and expert GEMMs are left alone: making them F32 did not move
// that number and nearly doubled the CUDA text prefill. CPU and Metal ignore
// the flag.
ggml_tensor* mulMatF32(ggml_context* ctx, ggml_tensor* w, ggml_tensor* x) {
  ggml_tensor* y = ggml_mul_mat(ctx, w, x);
  ggml_prec_set_acc(y, GGML_PREC_F32);
  return y;
}

ggml_tensor*
linearF32(ggml_context* ctx, ggml_tensor* x, ggml_tensor* w, ggml_tensor* b) {
  ggml_tensor* y = mulMatF32(ctx, w, x);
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
    const MolmoAct2Hparams& h, bool flashAttn) {
  const int hd = h.vision_head_dim;
  const int nh = h.vision_num_heads;
  const int64_t np = x->ne[1];
  const int64_t nc = x->ne[2];
  ggml_tensor* cur =
      layerNorm(ctx, x, w.ln1_w, w.ln1_b, h.vision_layer_norm_eps);
  ggml_tensor* q =
      ggml_reshape_4d(ctx, linearF32(ctx, cur, w.q_w, w.q_b), hd, nh, np, nc);
  ggml_tensor* k =
      ggml_reshape_4d(ctx, linearF32(ctx, cur, w.k_w, w.k_b), hd, nh, np, nc);
  ggml_tensor* v =
      ggml_reshape_4d(ctx, linearF32(ctx, cur, w.v_w, w.v_b), hd, nh, np, nc);
  const float scale = 1.0f / std::sqrt(static_cast<float>(hd));
  ggml_tensor* o = nullptr;
  if (flashAttn) {
    // [hd, np, nh, nc] views in, [hd, nh, np, nc] out.
    o = ggml_flash_attn_ext(
        ctx,
        ggml_permute(ctx, q, 0, 2, 1, 3),
        ggml_permute(ctx, k, 0, 2, 1, 3),
        ggml_permute(ctx, v, 0, 2, 1, 3),
        nullptr,
        scale,
        0.0f,
        0.0f);
    ggml_prec_set_acc(o, GGML_PREC_F32);
  } else {
    q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3)); // [hd, np, nh, nc]
    k = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
    v = ggml_cont(ctx, ggml_permute(ctx, v, 1, 2, 0, 3)); // [np, hd, nh, nc]
    ggml_tensor* kq = ggml_mul_mat(ctx, k, q); // [np_k, np_q, nh, nc]
    kq = ggml_soft_max_ext(ctx, kq, nullptr, scale, 0.0f);
    o = ggml_mul_mat(ctx, v, kq); // [hd, np_q, nh, nc]
    o = ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3));
  }
  o = ggml_reshape_3d(ctx, o, hd * nh, np, nc);
  x = ggml_add(ctx, x, linearF32(ctx, o, w.out_w, w.out_b));
  cur = layerNorm(ctx, x, w.ln2_w, w.ln2_b, h.vision_layer_norm_eps);
  cur = ggml_gelu(ctx, linearF32(ctx, cur, w.up_w, w.up_b));
  return ggml_add(ctx, x, linearF32(ctx, cur, w.down_w, w.down_b));
}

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

  const size_t graphSize =
      phaseGraphSize(h.vision_num_layers, VISION_GRAPH_MIN);
  GraphCtx g(graphSize, phaseTensorSlots(graphSize));
  ggml_context* ctx = g.ctx;
  ggml_cgraph* gf = ggml_new_graph_custom(ctx, graphSize, false);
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

  ggml_tensor* x = linearF32(ctx, px, m.patch_w, m.patch_b); // [vd, np, nc]
  wantCam("vit.patch_embed_out", x);
  x = ggml_add(ctx, x, toF32(ctx, m.pos_embd));
  wantCam("vit.pos_embed_out", x);

  const int lastLayer = *std::max_element(
      h.vision_feature_layers.begin(), h.vision_feature_layers.end());
  std::vector<ggml_tensor*> blockOut(lastLayer + 1, nullptr);
  for (int l = 0; l <= lastLayer; ++l) {
    x = visionBlock(ctx, x, m.vblocks[l], h, m.vision_flash_attn);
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
  ggml_tensor* q = linearF32(ctx, query, m.pool_q_w, m.pool_q_b);
  q = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, q, phd, pnh, 1, nTok), 0, 2, 1, 3));
  ggml_tensor* masked2d =
      ggml_reshape_2d(ctx, masked, pin, static_cast<int64_t>(window) * nTok);
  ggml_tensor* k = linearF32(ctx, masked2d, m.pool_k_w, m.pool_k_b);
  k = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, k, phd, pnh, window, nTok), 0, 2, 1, 3));
  ggml_tensor* v = linearF32(ctx, masked2d, m.pool_v_w, m.pool_v_b);
  v = ggml_cont(
      ctx,
      ggml_permute(
          ctx, ggml_reshape_4d(ctx, v, phd, pnh, window, nTok), 1, 2, 0, 3));
  ggml_tensor* scores = ggml_mul_mat(ctx, k, q); // [window, 1, pnh, nTok]
  scores = ggml_scale(ctx, scores, 1.0f / std::sqrt(static_cast<float>(phd)));
  scores = ggml_soft_max(ctx, ggml_add(ctx, scores, poolMask));
  ggml_tensor* pooled = ggml_mul_mat(ctx, v, scores); // [phd, 1, pnh, nTok]
  pooled = ggml_reshape_2d(ctx, pooled, phd * pnh, nTok);
  pooled = linearF32(ctx, pooled, m.pool_out_w, m.pool_out_b);
  want("connector.pool_out", pooled);

  ggml_tensor* act = ggml_mul(
      ctx,
      ggml_silu(ctx, mulMatF32(ctx, m.proj_gate_w, pooled)),
      mulMatF32(ctx, m.proj_up_w, pooled));
  ggml_tensor* proj = mulMatF32(ctx, m.proj_down_w, act);
  want("connector.proj_out", proj);
  want("vision.features", proj);
  markOut(gf, rb, "__features", proj);

  phaseAlloc(m.sched_vision, m, gf);

  // Inputs. Each camera is uploaded from the caller's buffer, through a
  // scratch copy only when the pixels are requantized.
  const size_t camElems = static_cast<size_t>(patchFlat) * np;
  std::vector<float> requantized(h.vision_requantize_uint8 ? camElems : 0);
  for (int c = 0; c < nc; ++c) {
    const float* src = in.camera_pixels != nullptr
                           ? in.camera_pixels[c]
                           : in.pixel_values + camElems * c;
    if (h.vision_requantize_uint8) {
      for (size_t i = 0; i < camElems; ++i) {
        const float u8 = std::clamp(
            std::nearbyint((src[i] + 1.0f) * 0.5f * U8_MAX), 0.0f, U8_MAX);
        requantized[i] = u8 / U8_MAX * 2.0f - 1.0f;
      }
      src = requantized.data();
    }
    ggml_backend_tensor_set(
        px, src, camElems * c * sizeof(float), camElems * sizeof(float));
  }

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

// ── K/V store ───────────────────────────────────────────────────────────────

// _generate_depth_prefix with adaptive depth on: at most this many greedy
// steps after the depth codes to reach <depth_end>, or the action horizon
// when that is longer.
constexpr int DEPTH_END_MIN_STEPS = 8;

// The adaptive branch forces this one <depth_start> before the codes.
constexpr int DEPTH_START_TOKENS = 1;

// Tokens the depth decode may write past the prompt. The full mode stops at
// depth_max_decode_steps (_max_depth_decode_steps); the adaptive one writes
// <depth_start>, one token per cell and up to max(DEPTH_END_MIN_STEPS,
// max_action_horizon) more, which can be longer when the horizon is short.
// Both fit the reference's static cache, which holds the prompt plus
// _max_depth_decode_steps() + max(8, horizon) + 16 * horizon rows.
int depthDecodeBudget(const MolmoAct2Hparams& h) {
  const int adaptive = DEPTH_START_TOKENS + h.depth_num_codes +
                       std::max(DEPTH_END_MIN_STEPS, h.max_action_horizon);
  return std::max(h.depth_max_decode_steps, adaptive);
}

// Rows a store holds past the prompt: the decode budget with depth
// reasoning, none without.
int kvStoreSpare(const MolmoAct2Hparams& h) {
  return h.depth_enabled ? depthDecodeBudget(h) : 0;
}

// The cached codes an adaptive run replays: one per cell, each a code id.
// Checked before any compute so a bad cache costs nothing.
void requirePreviousDepthBins(
    const MolmoAct2Hparams& h, const std::vector<int32_t>& bins,
    const std::string& who) {
  if (bins.size() != static_cast<size_t>(h.depth_num_codes)) {
    throw std::invalid_argument(
        who + ": the depth cache holds " + std::to_string(bins.size()) +
        " depth codes, the model decodes " + std::to_string(h.depth_num_codes));
  }
  for (int32_t b : bins) {
    if (b < 0 || b >= h.depth_num_tokens) {
      throw std::invalid_argument(
          who + ": a previous depth bin is outside [0, " +
          std::to_string(h.depth_num_tokens) + ")");
    }
  }
}

// Keeps a store whose capacity is within [minCapacity, maxCapacity], and
// with it the expert graph built on it; otherwise drops both and allocates
// the store for `capacity` rows.
void ensureKvStore(
    MolmoAct2ModelInternal& m, int minCapacity, int maxCapacity, int capacity) {
  KvStore& c = m.kv_store;
  const MolmoAct2Hparams& h = m.hp;
  if (c.buf != nullptr && c.capacity >= minCapacity &&
      c.capacity <= maxCapacity) {
    return;
  }
  m.expert_graph = ExpertGraph{};
  kvStoreFree(c);
  const int hd = h.text_head_dim;
  const int nkv = h.text_num_kv_heads;
  const int nl = h.text_num_layers;
  // k and v, plus attn_k and attn_v per layer with depth reasoning.
  const size_t storeTensors =
      2 + (h.depth_enabled ? 2 * static_cast<size_t>(nl) : 0);
  ggml_init_params p{ggml_tensor_overhead() * storeTensors, nullptr, true};
  c.ctx = ggml_init(p);
  if (c.ctx == nullptr) {
    throw std::runtime_error("MolmoAct2: K/V store ggml_init failed");
  }
  c.k = ggml_new_tensor_3d(c.ctx, GGML_TYPE_F32, nkv * hd, capacity, nl);
  c.v = ggml_new_tensor_3d(c.ctx, GGML_TYPE_F32, nkv * hd, capacity, nl);
  for (int l = 0; h.depth_enabled && l < nl; ++l) {
    c.attn_k.push_back(
        ggml_new_tensor_3d(c.ctx, GGML_TYPE_F32, hd, capacity, nkv));
    c.attn_v.push_back(
        ggml_new_tensor_3d(c.ctx, GGML_TYPE_F32, capacity, hd, nkv));
  }
  c.buf = ggml_backend_alloc_ctx_tensors(c.ctx, m.backend);
  if (c.buf == nullptr) {
    kvStoreFree(c);
    throw std::runtime_error("MolmoAct2: K/V store allocation failed");
  }
  // Rows past the prefix get a zero attention weight, but the matmuls still
  // read them: an Inf or NaN left in reused pool memory would turn 0 * x
  // into NaN.
  ggml_backend_buffer_clear(c.buf, 0);
  c.capacity = capacity;
}

// One layer's rows of a store tensor, [kv_dim, capacity].
ggml_tensor* kvStoreLayer(ggml_context* ctx, ggml_tensor* t, int layer) {
  return ggml_view_2d(
      ctx,
      t,
      t->ne[0],
      t->ne[1],
      t->nb[1],
      static_cast<size_t>(layer) * t->nb[2]);
}

// Adds the nodes that copy one layer's prompt K and V, [kv_dim, s], into the
// store. With spare rows the copy is zero-padded to the whole layer, so the
// rows the decode does not reach never hold an earlier call's values.
void storePromptKv(
    ggml_context* ctx, ggml_cgraph* gf, const KvStore& store, int layer,
    ggml_tensor* k, ggml_tensor* v) {
  const int spare = store.capacity - static_cast<int>(k->ne[1]);
  for (const auto& [src, dst] :
       {std::pair{k, store.k}, std::pair{v, store.v}}) {
    ggml_tensor* rows = spare > 0 ? ggml_pad(ctx, src, 0, spare, 0, 0) : src;
    ggml_build_forward_expand(
        gf, ggml_cpy(ctx, rows, kvStoreLayer(ctx, dst, layer)));
  }
}

// The same for the decode step's copy: `kp` [head_dim, s, kv_heads] and `vt`
// [s, head_dim, kv_heads] are the prefill attention's own operands.
void storePromptAttnKv(
    ggml_context* ctx, ggml_cgraph* gf, const KvStore& store, int layer,
    ggml_tensor* kp, ggml_tensor* vt) {
  const int spare = store.capacity - static_cast<int>(vt->ne[0]);
  ggml_build_forward_expand(
      gf,
      ggml_cpy(ctx, ggml_pad(ctx, kp, 0, spare, 0, 0), store.attn_k[layer]));
  ggml_build_forward_expand(
      gf,
      ggml_cpy(ctx, ggml_pad(ctx, vt, spare, 0, 0, 0), store.attn_v[layer]));
}

// Host copy of the store's first `rows` rows, per layer.
void readKvStore(const KvStore& store, int rows, MolmoAct2PrefillOutput& out) {
  const auto nl = static_cast<size_t>(store.k->ne[2]);
  const size_t elems = static_cast<size_t>(rows) * store.k->ne[0];
  out.layer_k.assign(nl, std::vector<float>(elems));
  out.layer_v.assign(nl, std::vector<float>(elems));
  for (size_t l = 0; l < nl; ++l) {
    ggml_backend_tensor_get(
        store.k,
        out.layer_k[l].data(),
        l * store.k->nb[2],
        elems * sizeof(float));
    ggml_backend_tensor_get(
        store.v,
        out.layer_v[l].data(),
        l * store.v->nb[2],
        elems * sizeof(float));
  }
}

// Uploads a host prefix into the store's first rows and zeroes the rest, so
// no row keeps an earlier call's values.
void writeKvStore(KvStore& store, const MolmoAct2PrefillOutput& pre) {
  const size_t usedBytes = static_cast<size_t>(pre.n_tokens) * store.k->nb[1];
  const size_t layerBytes = store.k->nb[2];
  const auto nl = static_cast<size_t>(store.k->ne[2]);
  for (size_t l = 0; l < nl; ++l) {
    for (const auto& [dst, src] :
         {std::pair{store.k, &pre.layer_k[l]},
          std::pair{store.v, &pre.layer_v[l]}}) {
      ggml_backend_tensor_set(dst, src->data(), layerBytes * l, usedBytes);
      if (layerBytes > usedBytes) {
        ggml_backend_tensor_memset(
            dst, 0, layerBytes * l + usedBytes, layerBytes - usedBytes);
      }
    }
  }
  ++store.epoch;
}

// ── Phase 2: embedding + image injection + text prefill ─────────────────────

// Returns the argmax token after the prompt when depth reasoning is on, else
// -1.
int32_t runText(
    MolmoAct2ModelInternal& m, const MolmoAct2PrefillInput& in,
    const std::vector<float>& features, MolmoAct2PrefillOutput& out) {
  const MolmoAct2Hparams& h = m.hp;
  const int s = in.n_tokens;
  const int td = h.text_hidden_size;
  const int hd = h.text_head_dim;
  const int nh = h.text_num_heads;
  const int nkv = h.text_num_kv_heads;
  const int kvd = nkv * hd;
  const int nTok = h.tokens_per_image * in.n_cameras;

  const size_t graphSize = phaseGraphSize(h.text_num_layers, TEXT_GRAPH_MIN);
  GraphCtx g(graphSize, phaseTensorSlots(graphSize));
  ggml_context* ctx = g.ctx;
  ggml_cgraph* gf = ggml_new_graph_custom(ctx, graphSize, false);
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
  auto textMulMat = [&m](ggml_context* c, ggml_tensor* a, ggml_tensor* b) {
    return m.text_prec_f32 ? mulMatF32(c, a, b) : ggml_mul_mat(c, a, b);
  };
  for (int l = 0; l < h.text_num_layers; ++l) {
    const TextBlockW& w = m.tblocks[l];
    ggml_tensor* cur = rmsNorm(ctx, x, w.attn_norm, eps);
    ggml_tensor* q =
        ggml_reshape_3d(ctx, textMulMat(ctx, w.q_w, cur), hd, nh, s);
    ggml_tensor* k =
        ggml_reshape_3d(ctx, textMulMat(ctx, w.k_w, cur), hd, nkv, s);
    ggml_tensor* v = textMulMat(ctx, w.v_w, cur); // [nkv * hd, s]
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
    // k [hd, nkv, s] is row-major (s, nkv * hd), the store's layout.
    storePromptKv(ctx, gf, m.kv_store, l, ggml_reshape_2d(ctx, k, kvd, s), v);

    ggml_tensor* qp = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
    ggml_tensor* kp = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
    ggml_tensor* vt = ggml_cont(
        ctx,
        ggml_permute(ctx, ggml_reshape_3d(ctx, v, hd, nkv, s), 1, 2, 0, 3));
    if (h.depth_enabled) {
      storePromptAttnKv(ctx, gf, m.kv_store, l, kp, vt);
    }
    // K/V broadcast over each GQA group inside mul_mat (head i -> kv head
    // i / (nh / nkv)), matching the reference's repeat_interleave.
    ggml_tensor* kq = textMulMat(ctx, kp, qp); // [s_k, s_q, nh]
    kq = ggml_soft_max_ext(ctx, kq, mask, scale, 0.0f);
    ggml_tensor* o = textMulMat(ctx, vt, kq); // [hd, s_q, nh]
    o = ggml_reshape_2d(
        ctx, ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3)), hd * nh, s);
    x = ggml_add(ctx, x, textMulMat(ctx, w.out_w, o));

    cur = rmsNorm(ctx, x, w.ffn_norm, eps);
    cur = ggml_mul(
        ctx,
        ggml_silu(ctx, textMulMat(ctx, w.gate_w, cur)),
        textMulMat(ctx, w.up_w, cur));
    x = ggml_add(ctx, x, textMulMat(ctx, w.down_w, cur));
    want("llm.blk_" + std::to_string(l) + ".out", x);
  }
  if (in.capture.count("llm.final_norm_out") != 0) {
    want("llm.final_norm_out", rmsNorm(ctx, x, m.output_norm, eps));
  }
  ggml_tensor* nextToken = nullptr;
  if (h.depth_enabled) {
    ggml_tensor* last =
        ggml_view_2d(ctx, x, td, 1, x->nb[1], x->nb[1] * (s - 1));
    ggml_tensor* logits =
        textMulMat(ctx, m.lm_head, rmsNorm(ctx, last, m.output_norm, eps));
    if (in.capture.count(DEPTH_LOGITS_CAPTURE) != 0) {
      markOut(gf, rb, "depth.step_0.logits", logits);
    }
    nextToken = ggml_argmax(ctx, logits);
    ggml_set_output(nextToken);
    ggml_build_forward_expand(gf, nextToken);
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

  for (const Readback& r : rb) {
    out.captures[r.name] = readF32(r);
  }
  int32_t first = -1;
  if (nextToken != nullptr) {
    ggml_backend_tensor_get(nextToken, &first, 0, sizeof(first));
  }
  return first;
}

// ── Phase 2b: depth reasoning decode ────────────────────────────────────────

// A text-model step over `n` new tokens against the K/V store, which the
// prefill left holding the prompt rows. The attention spans the whole store
// and the mask hides the rows not written yet and, inside the step, the later
// tokens, so n tokens in one step give the K/V and the last token's logits
// that n single-token steps give. Each token's K and V are written twice: into
// `k` and `v` for the expert, and into `attn_k` and `attn_v`, which the
// step's own attention then reads without a copy.
struct DecodeGraph {
  std::unique_ptr<GraphCtx> g;
  ggml_cgraph* gf = nullptr;
  int n = 0;
  ggml_tensor* tok = nullptr;
  ggml_tensor* pos = nullptr;
  ggml_tensor* row = nullptr;
  ggml_tensor* head_rows = nullptr;
  ggml_tensor* elem_rows = nullptr;
  ggml_tensor* mask = nullptr;
  // Of the last token: the full logits, their argmax, and the argmax over
  // the depth code tokens only (an index into the codes).
  ggml_tensor* logits = nullptr;
  ggml_tensor* next = nullptr;
  ggml_tensor* next_code = nullptr;
};

DecodeGraph buildDecodeGraph(MolmoAct2ModelInternal& m, int n) {
  const MolmoAct2Hparams& h = m.hp;
  const int hd = h.text_head_dim;
  const int nh = h.text_num_heads;
  const int nkv = h.text_num_kv_heads;
  const int kvd = nkv * hd;
  const int td = h.text_hidden_size;
  const KvStore& store = m.kv_store;
  const int cap = store.capacity;

  DecodeGraph d;
  d.n = n;
  const size_t graphSize = phaseGraphSize(h.text_num_layers, TEXT_GRAPH_MIN);
  d.g = std::make_unique<GraphCtx>(graphSize, phaseTensorSlots(graphSize));
  ggml_context* ctx = d.g->ctx;
  d.gf = ggml_new_graph_custom(ctx, graphSize, false);
  d.tok = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, n);
  setInput(d.tok, "depth_token");
  d.pos = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, n);
  setInput(d.pos, "depth_pos");
  d.row = ggml_new_tensor_1d(ctx, GGML_TYPE_I64, n);
  setInput(d.row, "depth_row");
  // Where the step's rows land in attn_k seen as [hd, cap * nkv] (one index
  // per token and kv head) and in attn_v seen as [1, cap * kvd] (one per
  // element), the way llama.cpp's KV cache writes its transposed V.
  d.head_rows = ggml_new_tensor_1d(ctx, GGML_TYPE_I64, int64_t{nkv} * n);
  setInput(d.head_rows, "depth_head_rows");
  d.elem_rows = ggml_new_tensor_1d(ctx, GGML_TYPE_I64, int64_t{kvd} * n);
  setInput(d.elem_rows, "depth_elem_rows");
  d.mask = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, cap, n);
  setInput(d.mask, "depth_mask");

  auto textMulMat = [&m](ggml_context* c, ggml_tensor* a, ggml_tensor* b) {
    return m.text_prec_f32 ? mulMatF32(c, a, b) : ggml_mul_mat(c, a, b);
  };
  auto rope = [&](ggml_tensor* t) {
    return ggml_rope_ext(
        ctx,
        t,
        d.pos,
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
  };
  const float eps = h.text_rms_norm_eps;
  const float scale = 1.0f / std::sqrt(static_cast<float>(hd));
  ggml_tensor* x = ggml_get_rows(ctx, m.token_embd, d.tok); // [td, n]
  for (int l = 0; l < h.text_num_layers; ++l) {
    const TextBlockW& w = m.tblocks[l];
    ggml_tensor* cur = rmsNorm(ctx, x, w.attn_norm, eps);
    ggml_tensor* q =
        ggml_reshape_3d(ctx, textMulMat(ctx, w.q_w, cur), hd, nh, n);
    ggml_tensor* k =
        ggml_reshape_3d(ctx, textMulMat(ctx, w.k_w, cur), hd, nkv, n);
    ggml_tensor* v = textMulMat(ctx, w.v_w, cur); // [kvd, n]
    q = rope(rmsNorm(ctx, q, w.q_norm, eps));
    k = rope(rmsNorm(ctx, k, w.k_norm, eps));
    ggml_build_forward_expand(
        d.gf,
        ggml_set_rows(
            ctx,
            kvStoreLayer(ctx, store.k, l),
            ggml_reshape_2d(ctx, k, kvd, n),
            d.row));
    ggml_build_forward_expand(
        d.gf, ggml_set_rows(ctx, kvStoreLayer(ctx, store.v, l), v, d.row));
    ggml_tensor* kAll = ggml_set_rows(
        ctx,
        ggml_reshape_2d(
            ctx, store.attn_k[l], hd, static_cast<int64_t>(cap) * nkv),
        ggml_reshape_2d(ctx, k, hd, int64_t{nkv} * n),
        d.head_rows);
    ggml_tensor* vAll = ggml_set_rows(
        ctx,
        ggml_reshape_2d(
            ctx, store.attn_v[l], 1, static_cast<int64_t>(cap) * kvd),
        ggml_reshape_2d(ctx, v, 1, int64_t{kvd} * n),
        d.elem_rows);

    // [hd, nh, n] -> [hd, n, nh]; for one token the same bytes.
    ggml_tensor* qp = n == 1 ? ggml_reshape_3d(ctx, q, hd, 1, nh)
                             : ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
    ggml_tensor* kp = ggml_reshape_3d(ctx, kAll, hd, cap, nkv);
    ggml_tensor* vt = ggml_reshape_3d(ctx, vAll, cap, hd, nkv);
    ggml_tensor* kq = textMulMat(ctx, kp, qp); // [cap, n, nh]
    kq = ggml_soft_max_ext(ctx, kq, d.mask, scale, 0.0f);
    ggml_tensor* o = textMulMat(ctx, vt, kq); // [hd, n, nh]
    o = n == 1 ? ggml_reshape_2d(ctx, o, hd * nh, 1)
               : ggml_reshape_2d(
                     ctx,
                     ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3)),
                     hd * nh,
                     n);
    x = ggml_add(ctx, x, textMulMat(ctx, w.out_w, o));

    cur = rmsNorm(ctx, x, w.ffn_norm, eps);
    cur = ggml_mul(
        ctx,
        ggml_silu(ctx, textMulMat(ctx, w.gate_w, cur)),
        textMulMat(ctx, w.up_w, cur));
    x = ggml_add(ctx, x, textMulMat(ctx, w.down_w, cur));
  }
  ggml_tensor* last =
      n == 1 ? x : ggml_view_2d(ctx, x, td, 1, x->nb[1], x->nb[1] * (n - 1));
  d.logits = textMulMat(ctx, m.lm_head, rmsNorm(ctx, last, m.output_norm, eps));
  d.next = ggml_argmax(ctx, d.logits);
  // _project_depth_logits: the code rows of lm_head, the same dot products
  // as those rows of the full logits.
  d.next_code = ggml_argmax(
      ctx,
      ggml_cont(
          ctx,
          ggml_view_1d(
              ctx,
              d.logits,
              h.depth_num_tokens,
              static_cast<size_t>(h.depth_code_token) * sizeof(float))));
  ggml_set_output(d.logits);
  ggml_set_output(d.next);
  ggml_set_output(d.next_code);
  ggml_build_forward_expand(d.gf, d.next);
  ggml_build_forward_expand(d.gf, d.next_code);
  return d;
}

// Feeds tokens [0, d.n) at store rows [firstRow, firstRow + d.n) and computes.
// The rows before firstRow must already hold the prompt and the earlier
// decoded tokens.
void runDecodeGraph(
    MolmoAct2ModelInternal& m, PhaseSched& sched, DecodeGraph& d,
    const int32_t* tokens, int firstRow) {
  const MolmoAct2Hparams& h = m.hp;
  const int nkv = h.text_num_kv_heads;
  const int kvd = nkv * h.text_head_dim;
  const int cap = m.kv_store.capacity;
  const int n = d.n;
  for (int j = 0; j < n; ++j) {
    if (tokens[j] < 0 || tokens[j] >= h.text_embd_rows) {
      throw std::runtime_error("MolmoAct2: decoded token id out of range");
    }
  }
  std::vector<int32_t> pos(n);
  std::vector<int64_t> rows(n);
  std::vector<int64_t> headRows(static_cast<size_t>(nkv) * n);
  std::vector<int64_t> elemRows(static_cast<size_t>(kvd) * n);
  std::vector<float> mask(static_cast<size_t>(cap) * n, -INFINITY);
  for (int j = 0; j < n; ++j) {
    const int p = firstRow + j;
    pos[j] = p;
    rows[j] = p;
    for (int i = 0; i < nkv; ++i) {
      headRows[static_cast<size_t>(j) * nkv + i] =
          static_cast<int64_t>(i) * cap + p;
    }
    for (int i = 0; i < kvd; ++i) {
      elemRows[static_cast<size_t>(j) * kvd + i] =
          static_cast<int64_t>(i) * cap + p;
    }
    // Causal over the prompt, the earlier decoded tokens and this step's
    // own earlier tokens, as _make_depth_decode_attention_bias.
    std::fill_n(mask.begin() + static_cast<size_t>(j) * cap, p + 1, 0.0f);
  }
  ggml_backend_tensor_set(d.tok, tokens, 0, n * sizeof(int32_t));
  ggml_backend_tensor_set(d.pos, pos.data(), 0, n * sizeof(int32_t));
  ggml_backend_tensor_set(d.row, rows.data(), 0, n * sizeof(int64_t));
  ggml_backend_tensor_set(
      d.head_rows, headRows.data(), 0, headRows.size() * sizeof(int64_t));
  ggml_backend_tensor_set(
      d.elem_rows, elemRows.data(), 0, elemRows.size() * sizeof(int64_t));
  ggml_backend_tensor_set(d.mask, mask.data(), 0, mask.size() * sizeof(float));
  phaseCompute(sched, m, d.gf);
}

// Decodes the depth tokens after the prompt into the K/V store, so the K/V of
// every decoded token, <depth_end> included, end up after the prompt's.
//
// adaptive_depth off: greedy from the prompt's argmax `firstToken` until
// <depth_end> is consumed, as _generate_depth_prefix with adaptive depth off.
//
// adaptive_depth on, as its adaptive branch: <depth_start> is forced, then
// each cell's code is the argmax over the code tokens, or with an update mask
// the cached code of an unchanged cell. A run of unchanged cells is one
// multi-token step, as _run_depth_decode_step does with the replayed ids.
// Then greedy for at most max(DEPTH_END_MIN_STEPS, max_action_horizon) steps
// until <depth_end>.
void runDepthDecode(
    MolmoAct2ModelInternal& m, const MolmoAct2PrefillInput& in,
    int32_t firstToken, MolmoAct2PrefillOutput& out) {
  const MolmoAct2Hparams& h = m.hp;
  const int s = in.n_tokens;
  const int cap = m.kv_store.capacity;
  const int budget = depthDecodeBudget(h);
  if (cap < s + budget) {
    throw std::runtime_error(
        "MolmoAct2: K/V store too small for the depth decode");
  }
  DecodeGraph step = buildDecodeGraph(m, 1);
  phaseAlloc(m.sched_decode, m, step.gf);

  const bool wantLogits = in.capture.count(DEPTH_LOGITS_CAPTURE) != 0;
  // What the last step predicts: the full-vocab argmax and the code argmax.
  int32_t nextToken = 0;
  int32_t nextCode = 0;
  // Feeds tokens through `d` and records them; captured logits are named
  // after the index of the token they predict.
  auto consume = [&](DecodeGraph& d, PhaseSched& sched, const int32_t* tokens) {
    const int row = s + static_cast<int>(out.depth_tokens.size());
    if (row + d.n > s + budget) {
      throw std::runtime_error(
          "MolmoAct2: depth decode ran past its budget of " +
          std::to_string(budget) + " tokens");
    }
    runDecodeGraph(m, sched, d, tokens, row);
    out.depth_tokens.insert(out.depth_tokens.end(), tokens, tokens + d.n);
    ggml_backend_tensor_get(d.next, &nextToken, 0, sizeof(nextToken));
    ggml_backend_tensor_get(d.next_code, &nextCode, 0, sizeof(nextCode));
    if (wantLogits) {
      const Readback rb{
          "", d.logits, 0, static_cast<size_t>(h.text_vocab_size)};
      out.captures
          ["depth.step_" + std::to_string(out.depth_tokens.size()) +
           ".logits"] = readF32(rb);
    }
  };

  if (!in.adaptive_depth) {
    int32_t cur = firstToken;
    for (int i = 0; i < h.depth_max_decode_steps; ++i) {
      consume(step, m.sched_decode, &cur);
      if (cur == h.depth_end_token) {
        out.n_tokens = s + static_cast<int>(out.depth_tokens.size());
        out.depth_bins = molmoact2DepthBins(
            out.depth_tokens,
            h.depth_start_token,
            h.depth_end_token,
            h.depth_code_token,
            h.depth_num_tokens);
        return;
      }
      cur = nextToken;
    }
    throw std::runtime_error(
        "MolmoAct2: depth decode did not emit <depth_end> within " +
        std::to_string(h.depth_max_decode_steps) + " steps");
  }

  // prefill() checked the mask and the previous bins before any compute.
  const int nCodes = h.depth_num_codes;
  const std::vector<uint8_t>& update = in.depth_update_mask;
  int32_t cur = h.depth_start_token;
  consume(step, m.sched_decode, &cur);
  out.depth_bins.assign(nCodes, 0);
  for (int cell = 0; cell < nCodes;) {
    const bool decode = update.empty() || update[cell] != 0;
    int end = cell + 1;
    while (end < nCodes && (update.empty() || (update[end] != 0) == decode)) {
      ++end;
    }
    if (decode) {
      for (; cell < end; ++cell) {
        out.depth_bins[cell] = nextCode;
        cur = h.depth_code_token + nextCode;
        consume(step, m.sched_decode, &cur);
      }
      continue;
    }
    std::vector<int32_t> replay;
    for (; cell < end; ++cell) {
      out.depth_bins[cell] = in.depth_previous_bins[cell];
      replay.push_back(h.depth_code_token + in.depth_previous_bins[cell]);
    }
    if (replay.size() == 1) {
      consume(step, m.sched_decode, replay.data());
    } else {
      // Its own allocator, so the single-token graph keeps its allocation.
      DecodeGraph chunk = buildDecodeGraph(m, static_cast<int>(replay.size()));
      phaseAlloc(m.sched_replay, m, chunk.gf);
      consume(chunk, m.sched_replay, replay.data());
    }
  }
  const int endSteps = std::max(DEPTH_END_MIN_STEPS, h.max_action_horizon);
  for (int i = 0; i < endSteps; ++i) {
    cur = nextToken;
    consume(step, m.sched_decode, &cur);
    if (cur == h.depth_end_token) {
      out.n_tokens = s + static_cast<int>(out.depth_tokens.size());
      return;
    }
  }
  throw std::runtime_error(
      "MolmoAct2: depth decode did not emit <depth_end> within " +
      std::to_string(endSteps) + " steps after the adaptive depth codes");
}

// ── Phase 3: action expert + flow loop ──────────────────────────────────────

// adaLN: rms(x) * (1 + scale) + shift. `scale1p` already holds 1 + scale.
ggml_tensor* modulate(
    ggml_context* ctx, ggml_tensor* x, ggml_tensor* shift, ggml_tensor* scale1p,
    float eps) {
  return ggml_add(
      ctx, ggml_mul(ctx, ggml_rms_norm(ctx, x, eps), scale1p), shift);
}

// q [hd, n_q, nh], k [hd, n_k, nh], v [n_k, hd, nh] -> [hd * nh, n_q].
ggml_tensor* attend(
    ggml_context* ctx, ggml_tensor* q, ggml_tensor* k, ggml_tensor* v,
    ggml_tensor* mask) {
  const int64_t hd = q->ne[0];
  const int64_t nq = q->ne[1];
  const int64_t nh = q->ne[2];
  ggml_tensor* kq = ggml_mul_mat(ctx, k, q); // [n_k, n_q, nh]
  kq = ggml_soft_max_ext(
      ctx, kq, mask, 1.0f / std::sqrt(static_cast<float>(hd)), 0.0f);
  ggml_tensor* o = ggml_mul_mat(ctx, v, kq); // [hd, n_q, nh]
  return ggml_reshape_2d(
      ctx, ggml_cont(ctx, ggml_permute(ctx, o, 0, 2, 1, 3)), hd * nh, nq);
}

// Everything one expert block needs that does not change across flow steps.
struct ExpertBlockCtx {
  // [chunks * hidden, n_steps], scale chunks already 1 + scale.
  ggml_tensor* mod;
  ggml_tensor* cross_k; // [hd, S, nh]
  ggml_tensor* cross_v; // [S, hd, nh]
};

ggml_tensor* expertBlock(
    ggml_context* ctx, ggml_tensor* x, const ExpertBlockW& w,
    const ExpertBlockCtx& c, int step, ggml_tensor* pos, ggml_tensor* crossMask,
    const MolmoAct2Hparams& h) {
  const int ed = h.expert_hidden_size;
  const int hd = h.expert_head_dim;
  const int nh = h.expert_num_heads;
  const int64_t n = x->ne[1];
  const float eps = h.expert_rms_norm_eps;
  const float qkEps = h.expert_qk_norm_eps;
  const size_t stepOffs = static_cast<size_t>(step) * c.mod->nb[1];
  auto chunk = [&](int which) {
    return ggml_view_1d(
        ctx,
        c.mod,
        ed,
        stepOffs + static_cast<size_t>(which) * ed * c.mod->nb[0]);
  };
  auto rope = [&](ggml_tensor* t) {
    return ggml_rope_ext(
        ctx,
        t,
        pos,
        nullptr,
        hd,
        GGML_ROPE_TYPE_NEOX,
        h.max_action_horizon,
        h.expert_rope_freq_base,
        1.0f,
        0.0f,
        1.0f,
        0.0f,
        0.0f);
  };
  auto heads = [&](ggml_tensor* t) {
    return ggml_reshape_3d(ctx, t, hd, nh, n);
  };

  // Self-attention over the action horizon, bidirectional.
  ggml_tensor* cur =
      modulate(ctx, x, chunk(ModShiftMsa), chunk(ModScaleMsa), eps);
  ggml_tensor* q = heads(linear(ctx, cur, w.q_w, w.q_b));
  ggml_tensor* k = heads(linear(ctx, cur, w.k_w, w.k_b));
  ggml_tensor* v = heads(linear(ctx, cur, w.v_w, w.v_b));
  q = rope(ggml_rms_norm(ctx, q, qkEps));
  k = rope(ggml_rms_norm(ctx, k, qkEps));
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3)); // [hd, n, nh]
  k = ggml_cont(ctx, ggml_permute(ctx, k, 0, 2, 1, 3));
  v = ggml_cont(ctx, ggml_permute(ctx, v, 1, 2, 0, 3)); // [n, hd, nh]
  ggml_tensor* o = linear(ctx, attend(ctx, q, k, v, nullptr), w.out_w, w.out_b);
  x = ggml_add(ctx, x, ggml_mul(ctx, o, chunk(ModGateMsa)));

  // Cross-attention to this block's LLM layer. No RoPE on either side.
  cur = modulate(ctx, x, chunk(ModShiftMca), chunk(ModScaleMca), eps);
  q = ggml_rms_norm(
      ctx, heads(linear(ctx, cur, w.cross_q_w, w.cross_q_b)), qkEps);
  q = ggml_cont(ctx, ggml_permute(ctx, q, 0, 2, 1, 3));
  o = linear(
      ctx,
      attend(ctx, q, c.cross_k, c.cross_v, crossMask),
      w.cross_out_w,
      w.cross_out_b);
  x = ggml_add(ctx, x, ggml_mul(ctx, o, chunk(ModGateMca)));

  cur = modulate(ctx, x, chunk(ModShiftMlp), chunk(ModScaleMlp), eps);
  cur = ggml_mul(
      ctx,
      ggml_silu(ctx, linear(ctx, cur, w.gate_w, w.gate_b)),
      linear(ctx, cur, w.up_w, w.up_b));
  cur = linear(ctx, cur, w.down_w, w.down_b);
  return ggml_add(ctx, x, ggml_mul(ctx, cur, chunk(ModGateMlp)));
}

// One graph for the whole flow: the context projection and the time
// conditioning are step-independent, so they are nodes shared by every
// unrolled step, and the trajectory never leaves the device between steps.
// The context is the K/V store, read in place: all of its rows, of which a
// call fills the first n_tokens. Builds into `eg`; the caller allocates it
// and sets the inputs.
void buildExpertGraph(
    MolmoAct2ModelInternal& m, const MolmoAct2ExpertInput& in, int nSteps,
    int horizon, size_t graphSize, ExpertGraph& eg) {
  const MolmoAct2Hparams& h = m.hp;
  const int s = in.prefill->n_tokens;
  const int cap = m.kv_store.capacity;
  const int nl = h.expert_num_layers;
  const int ed = h.expert_hidden_size;
  const int hd = h.expert_head_dim;
  const int nh = h.expert_num_heads;
  const int kvd = h.expert_context_kv_dim;
  const int ad = h.max_action_dim;
  const int td = h.expert_timestep_embed_dim;
  const float eps = h.expert_rms_norm_eps;
  ggml_context* ctx = eg.g->ctx;
  eg.gf = ggml_new_graph_custom(ctx, graphSize, false);
  ggml_cgraph* gf = eg.gf;
  std::vector<Readback>& rb = eg.rb;
  auto wanted = [&](const std::string& name) {
    return in.capture.count(name) != 0;
  };
  auto want = [&](const std::string& name, ggml_tensor* t) {
    if (wanted(name)) {
      markOut(gf, rb, name, t);
    }
  };

  ggml_tensor* kIn = m.kv_store.k; // [kvd, cap, nl]
  ggml_tensor* vIn = m.kv_store.v;
  ggml_tensor* crossMask = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, cap, horizon);
  setInput(crossMask, "cross_mask");
  ggml_tensor* timeEmb = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, td, nSteps);
  setInput(timeEmb, "time_embedding");
  ggml_tensor* onePlusBlock =
      ggml_new_tensor_1d(ctx, GGML_TYPE_F32, ModBlockChunks * ed);
  setInput(onePlusBlock, "one_plus_block");
  ggml_tensor* onePlusFinal =
      ggml_new_tensor_1d(ctx, GGML_TYPE_F32, ModFinalChunks * ed);
  setInput(onePlusFinal, "one_plus_final");
  ggml_tensor* pos = ggml_new_tensor_1d(ctx, GGML_TYPE_I32, horizon);
  setInput(pos, "action_positions");
  ggml_tensor* dimMask = ggml_new_tensor_1d(ctx, GGML_TYPE_F32, ad);
  setInput(dimMask, "action_dim_mask");
  ggml_tensor* xIn = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, ad, horizon);
  setInput(xIn, "trajectory");
  ggml_tensor* x = xIn;

  if (h.depth_enabled) {
    // Depth gate, as _apply_depth_gate_to_layer_kv_states and
    // molmoact2ApplyDepthGate: per layer, gate = sigmoid(w . pooled + b) with
    // pooled the mean V row over the pooled positions, and the K and V of the
    // depth positions are scaled by it. `gate_pool` holds 1 / count on the
    // pooled rows and 0 elsewhere, so the mean is a weighted sum of each
    // row's w . v. A depth row's factor is 1 * gate + 0 and any other row's
    // 0 * gate + 1, which leaves those rows bit-identical. A prefill that
    // already gated its K/V on the host sets no depth rows.
    eg.gate_w = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, kvd, 1, nl);
    setInput(eg.gate_w, "depth_gate_w");
    eg.gate_b = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, 1, 1, nl);
    setInput(eg.gate_b, "depth_gate_b");
    eg.gate_pool = ggml_new_tensor_1d(ctx, GGML_TYPE_F32, cap);
    setInput(eg.gate_pool, "depth_gate_pool");
    eg.gate_depth_rows = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, 1, cap, nl);
    setInput(eg.gate_depth_rows, "depth_gate_depth_rows");
    eg.gate_other_rows = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, 1, cap);
    setInput(eg.gate_other_rows, "depth_gate_other_rows");
    // [cap, 1, nl]: each row's w . v. F32 accumulation, as the host sum.
    ggml_tensor* rowDot = mulMatF32(ctx, vIn, eg.gate_w);
    ggml_tensor* gate = ggml_sigmoid(
        ctx,
        ggml_add(
            ctx,
            ggml_sum_rows(ctx, ggml_mul(ctx, rowDot, eg.gate_pool)),
            eg.gate_b)); // [1, 1, nl]
    want(DEPTH_GATE_CAPTURE, gate);
    ggml_tensor* factor = ggml_add(
        ctx,
        ggml_mul(ctx, eg.gate_depth_rows, gate),
        eg.gate_other_rows); // [1, cap, nl]
    kIn = ggml_mul(ctx, kIn, factor);
    vIn = ggml_mul(ctx, vIn, factor);
  }

  // Context: shared projection of every LLM layer's K and V, RMSNorm over
  // the hidden width, then K alone gets the per-head RMSNorm of its block
  // (non-affine, so one node covers all blocks).
  ggml_tensor* kc = ggml_rms_norm(ctx, ggml_mul_mat(ctx, m.ctx_k_w, kIn), eps);
  ggml_tensor* vc = ggml_rms_norm(ctx, ggml_mul_mat(ctx, m.ctx_v_w, vIn), eps);
  kc = ggml_rms_norm(
      ctx, ggml_reshape_4d(ctx, kc, hd, nh, cap, nl), h.expert_qk_norm_eps);
  vc = ggml_reshape_4d(ctx, vc, hd, nh, cap, nl);
  // A layer's rows start every `cap` rows; only the call's own are read back.
  const size_t rowElems = static_cast<size_t>(hd) * nh;
  const size_t layerElems = rowElems * cap;
  const size_t ctxElems = rowElems * s;
  for (int l = 0; l < nl; ++l) {
    const std::string name = "expert.ctx_" + std::to_string(l);
    if (wanted(name + ".K")) {
      markOut(gf, rb, name + ".K", kc, layerElems * l, ctxElems);
    }
    if (wanted(name + ".V")) {
      markOut(gf, rb, name + ".V", vc, layerElems * l, ctxElems);
    }
  }
  ggml_tensor* kp = ggml_cont(ctx, ggml_permute(ctx, kc, 0, 2, 1, 3));
  ggml_tensor* vp = ggml_cont(ctx, ggml_permute(ctx, vc, 1, 2, 0, 3));

  // Time conditioning and every block's modulation, for all steps at once.
  ggml_tensor* cond = linear(
      ctx,
      ggml_silu(ctx, linear(ctx, timeEmb, m.time_in_w, m.time_in_b)),
      m.time_out_w,
      m.time_out_b); // [ed, nSteps]
  ggml_tensor* condAct = ggml_silu(ctx, cond);
  std::vector<ExpertBlockCtx> blocks(nl);
  for (int l = 0; l < nl; ++l) {
    const ExpertBlockW& w = m.eblocks[l];
    blocks[l].mod =
        ggml_add(ctx, linear(ctx, condAct, w.mod_w, w.mod_b), onePlusBlock);
    blocks[l].cross_k =
        ggml_view_3d(ctx, kp, hd, cap, nh, kp->nb[1], kp->nb[2], l * kp->nb[3]);
    blocks[l].cross_v =
        ggml_view_3d(ctx, vp, cap, hd, nh, vp->nb[1], vp->nb[2], l * vp->nb[3]);
  }
  ggml_tensor* finalMod = ggml_add(
      ctx, linear(ctx, condAct, m.final_mod_w, m.final_mod_b), onePlusFinal);

  const float dt = 1.0f / static_cast<float>(h.flow_num_steps);
  for (int i = 0; i < nSteps; ++i) {
    const std::string step = std::to_string(in.first_step + i);
    const std::string stage = "expert.step_" + step + ".";
    if (wanted(stage + "cond")) {
      markOut(gf, rb, stage + "cond", cond, static_cast<size_t>(ed) * i, ed);
    }
    ggml_tensor* cur = linear(ctx, x, m.action_in_w, m.action_in_b);
    want(stage + "action_embed_out", cur);
    for (int l = 0; l < nl; ++l) {
      cur =
          expertBlock(ctx, cur, m.eblocks[l], blocks[l], i, pos, crossMask, h);
      want(stage + "blk_" + std::to_string(l) + ".out", cur);
    }
    const size_t stepOffs = static_cast<size_t>(i) * finalMod->nb[1];
    auto chunk = [&](int which) {
      return ggml_view_1d(
          ctx,
          finalMod,
          ed,
          stepOffs + static_cast<size_t>(which) * ed * finalMod->nb[0]);
    };
    cur = modulate(ctx, cur, chunk(ModFinalShift), chunk(ModFinalScale), eps);
    cur = linear(ctx, cur, m.action_out_w, m.action_out_b); // [ad, horizon]
    want(stage + "final_out", cur);
    // Padded action dims carry no signal: keep them at zero. The trajectory
    // enters with those dims zeroed, so masking the velocity is enough.
    ggml_tensor* v = ggml_mul(ctx, cur, dimMask);
    want("flow.step_" + step + ".v", v);
    x = ggml_add(ctx, x, ggml_scale(ctx, v, dt));
    want("flow.step_" + step + ".x_next", x);
  }
  markOut(gf, rb, "__trajectory", x);

  eg.cross_mask = crossMask;
  eg.time_emb = timeEmb;
  eg.one_plus_block = onePlusBlock;
  eg.one_plus_final = onePlusFinal;
  eg.pos = pos;
  eg.dim_mask = dimMask;
  eg.x_in = xIn;
}

// Rows a store allocated for a host prefix gets. Without depth reasoning
// that is the prefix itself. With it, the prompt plus the whole decode
// budget, the capacity prefill() uses, so every decode length of one prompt
// shares a store and the expert graph built on it.
int hostPrefixCapacity(
    const MolmoAct2Hparams& h, const MolmoAct2PrefillOutput& p) {
  const int decoded =
      std::min(static_cast<int>(p.depth_tokens.size()), kvStoreSpare(h));
  return p.n_tokens - decoded + kvStoreSpare(h);
}

// Host inputs of the depth gate nodes for one prefix, see buildExpertGraph.
void setDepthGateInputs(
    const MolmoAct2ModelInternal& m, const MolmoAct2PrefillOutput& pre,
    const ExpertGraph& eg) {
  const MolmoAct2Hparams& h = m.hp;
  const auto cap = static_cast<size_t>(m.kv_store.capacity);
  const auto n = static_cast<size_t>(pre.n_tokens);
  const auto nl = static_cast<size_t>(h.expert_num_layers);
  const auto kvd = static_cast<size_t>(h.expert_context_kv_dim);
  // m.depth_gate interleaves each layer's weights and bias.
  std::vector<float> w(kvd * nl);
  std::vector<float> b(nl);
  for (size_t l = 0; l < nl; ++l) {
    const float* src = m.depth_gate.data() + l * (kvd + 1);
    std::copy_n(src, kvd, w.begin() + l * kvd);
    b[l] = src[kvd];
  }
  std::vector<float> pool(cap, 0.0f);
  std::vector<float> depthRow(cap, 0.0f);
  if (pre.kv_on_device) {
    // The pooled positions, as molmoact2ApplyDepthGate picks them.
    size_t count = 0;
    for (size_t i = 0; i < n; ++i) {
      depthRow[i] = pre.depth_gate_mask[i] != 0 ? 1.0f : 0.0f;
      pool[i] = pre.cross_mask_valid[i] != 0 && pre.depth_gate_mask[i] == 0
                    ? 1.0f
                    : 0.0f;
      count += pool[i] != 0.0f ? 1 : 0;
    }
    if (count == 0) {
      for (size_t i = 0; i < n; ++i) {
        pool[i] = pre.cross_mask_valid[i] != 0 ? 1.0f : 0.0f;
        count += pool[i] != 0.0f ? 1 : 0;
      }
    }
    const float inv = 1.0f / static_cast<float>(std::max<size_t>(count, 1));
    for (float& p : pool) {
      p *= inv;
    }
  }
  std::vector<float> otherRow(cap);
  std::vector<float> depthRows(cap * nl);
  for (size_t i = 0; i < cap; ++i) {
    otherRow[i] = 1.0f - depthRow[i];
  }
  for (size_t l = 0; l < nl; ++l) {
    std::copy(depthRow.begin(), depthRow.end(), depthRows.begin() + l * cap);
  }
  auto set = [](ggml_tensor* t, const std::vector<float>& v) {
    ggml_backend_tensor_set(t, v.data(), 0, v.size() * sizeof(float));
  };
  set(eg.gate_w, w);
  set(eg.gate_b, b);
  set(eg.gate_pool, pool);
  set(eg.gate_depth_rows, depthRows);
  set(eg.gate_other_rows, otherRow);
}

// Runs the flow, reusing the cached graph when the shape matches.
void runExpertGraph(
    MolmoAct2ModelInternal& m, const MolmoAct2NormTag& tag,
    const MolmoAct2ExpertInput& in, int nSteps, MolmoAct2ExpertOutput& out) {
  const MolmoAct2Hparams& h = m.hp;
  const MolmoAct2PrefillOutput& pre = *in.prefill;
  const int s = pre.n_tokens;
  const int nl = h.expert_num_layers;
  const int ed = h.expert_hidden_size;
  const int kvd = h.expert_context_kv_dim;
  const int ad = h.max_action_dim;
  const int horizon = tag.action_horizon;
  const int td = h.expert_timestep_embed_dim;

  const size_t graphSize =
      EXPERT_NODES_FIXED + static_cast<size_t>(nl) * EXPERT_NODES_PER_BLOCK +
      static_cast<size_t>(nSteps) *
          (EXPERT_NODES_PER_STEP +
           static_cast<size_t>(nl) * EXPERT_NODES_PER_BLOCK_STEP);
  // A capturing call builds a throwaway graph; either way, a new graph
  // reallocates sched_expert, so the cached one is dropped.
  const bool capture = !in.capture.empty();
  if (!pre.kv_on_device) {
    // A host prefix fits any store with room for it and no more spare rows
    // than the decode budget, so one decoded to another length keeps the
    // store and the cached graph.
    ensureKvStore(m, s, s + kvStoreSpare(h), hostPrefixCapacity(h, pre));
    writeKvStore(m.kv_store, pre);
  }
  const int cap = m.kv_store.capacity;
  const bool reuse = !capture && m.expert_graph.gf != nullptr &&
                     m.expert_graph.n_steps == nSteps &&
                     m.expert_graph.horizon == horizon;
  ExpertGraph captureGraph;
  ExpertGraph& eg = capture ? captureGraph : m.expert_graph;
  if (!reuse) {
    m.expert_graph = ExpertGraph{};
    eg.g = std::make_unique<GraphCtx>(graphSize, graphSize);
    buildExpertGraph(m, in, nSteps, horizon, graphSize, eg);
    ++m.expert_graph_builds;
    phaseAlloc(m.sched_expert, m, eg.gf);
    if (!capture) {
      // Set last: a graph whose allocation threw is never reused.
      eg.n_steps = nSteps;
      eg.horizon = horizon;
    }
  }
  ggml_tensor* crossMask = eg.cross_mask;
  ggml_tensor* timeEmb = eg.time_emb;
  ggml_tensor* onePlusBlock = eg.one_plus_block;
  ggml_tensor* onePlusFinal = eg.one_plus_final;
  ggml_tensor* pos = eg.pos;
  ggml_tensor* dimMask = eg.dim_mask;
  ggml_tensor* xIn = eg.x_in;

  if (h.depth_enabled) {
    setDepthGateInputs(m, pre, eg);
  }
  std::vector<float> maskHost(static_cast<size_t>(cap) * horizon, -INFINITY);
  for (int q = 0; q < horizon; ++q) {
    for (int i = 0; i < s; ++i) {
      if (pre.cross_mask_valid[i] != 0) {
        maskHost[static_cast<size_t>(q) * cap + i] = 0.0f;
      }
    }
  }
  ggml_backend_tensor_set(
      crossMask, maskHost.data(), 0, maskHost.size() * sizeof(float));
  std::vector<float> timeHost;
  timeHost.reserve(static_cast<size_t>(td) * nSteps);
  for (int i = 0; i < nSteps; ++i) {
    // Uniform schedule: step k sees t = k / N, noise at t = 0.
    const float t = static_cast<float>(in.first_step + i) /
                    static_cast<float>(h.flow_num_steps);
    const std::vector<float> emb =
        molmoact2TimeEmbedding(t, td, h.expert_timestep_max_period);
    timeHost.insert(timeHost.end(), emb.begin(), emb.end());
  }
  ggml_backend_tensor_set(
      timeEmb, timeHost.data(), 0, timeHost.size() * sizeof(float));
  auto onePlus = [&](int chunks, const int* scaleChunks, size_t nScale) {
    std::vector<float> v(static_cast<size_t>(chunks) * ed, 0.0f);
    for (size_t c = 0; c < nScale; ++c) {
      std::fill_n(
          v.begin() + static_cast<size_t>(scaleChunks[c]) * ed, ed, 1.0f);
    }
    return v;
  };
  const std::vector<float> onePlusBlockHost = onePlus(
      ModBlockChunks, BLOCK_SCALE_CHUNKS.data(), BLOCK_SCALE_CHUNKS.size());
  const int finalScale = ModFinalScale;
  const std::vector<float> onePlusFinalHost =
      onePlus(ModFinalChunks, &finalScale, 1);
  ggml_backend_tensor_set(
      onePlusBlock,
      onePlusBlockHost.data(),
      0,
      onePlusBlockHost.size() * sizeof(float));
  ggml_backend_tensor_set(
      onePlusFinal,
      onePlusFinalHost.data(),
      0,
      onePlusFinalHost.size() * sizeof(float));
  std::vector<int32_t> posHost(horizon);
  for (int i = 0; i < horizon; ++i) {
    posHost[i] = i;
  }
  ggml_backend_tensor_set(pos, posHost.data(), 0, horizon * sizeof(int32_t));
  const bool maskPad = h.flow_mask_action_dim_padding;
  std::vector<float> dimMaskHost(ad);
  for (int d = 0; d < ad; ++d) {
    dimMaskHost[d] = (!maskPad || d < tag.action_dim) ? 1.0f : 0.0f;
  }
  ggml_backend_tensor_set(dimMask, dimMaskHost.data(), 0, ad * sizeof(float));
  std::vector<float> xHost(
      in.trajectory, in.trajectory + static_cast<size_t>(ad) * horizon);
  for (size_t i = 0; i < xHost.size(); ++i) {
    xHost[i] *= dimMaskHost[i % ad];
  }
  ggml_backend_tensor_set(xIn, xHost.data(), 0, xHost.size() * sizeof(float));

  phaseCompute(m.sched_expert, m, eg.gf);

  for (const Readback& r : eg.rb) {
    if (r.name == "__trajectory") {
      out.trajectory = readF32(r);
    } else {
      out.captures[r.name] = readF32(r);
    }
  }
}

} // namespace

// ── MolmoAct2Model ──────────────────────────────────────────────────────────

namespace {

void applyNormTag(
    const MolmoAct2NormTag& tag, int numCameras, VlaHparamsGeneric& hp) {
  hp.chunk_size = tag.action_horizon;
  hp.action_dim = tag.action_dim;
  hp.num_cameras = numCameras;
  hp.selected_embodiment_tag = tag.tag;
}

} // namespace

MolmoAct2NormSelection molmoact2ResolveNormTag(
    const std::vector<MolmoAct2NormTag>& tags, size_t current,
    const VlaEmbodimentRequest& request) {
  checkEmbodimentRequest(request);
  MolmoAct2NormSelection sel;
  sel.index = current;
  if (!request.tag.empty()) {
    const auto it =
        std::find_if(tags.begin(), tags.end(), [&](const MolmoAct2NormTag& t) {
          return t.tag == request.tag;
        });
    if (it == tags.end()) {
      throw std::invalid_argument(
          std::string(RESOLVE_WHO) + " unknown norm tag '" + request.tag + "'");
    }
    sel.index = static_cast<size_t>(it - tags.begin());
  }
  if (sel.index >= tags.size()) {
    throw std::invalid_argument(
        std::string(RESOLVE_WHO) + " no norm tag is loaded");
  }
  const MolmoAct2NormTag& tag = tags[sel.index];
  sel.num_cameras =
      request.num_cameras > 0 ? request.num_cameras : tag.num_cameras;
  // Some tags ship without a camera list (so100_so101_molmoact2 in the base
  // checkpoint), so the limit has to come from the caller.
  if (sel.num_cameras <= 0) {
    throw std::invalid_argument(
        std::string(RESOLVE_WHO) + " norm tag '" + tag.tag +
        "' stores no camera count, pass numCameras with it");
  }
  return sel;
}

MolmoAct2Model::MolmoAct2Model(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const std::vector<std::string>& backendOverride,
    const VlaEmbodimentRequest& embodiment)
    : impl_(loadModel(
          ggufPath, forceCpu, backendsDir, backendOverride, embodiment)) {
  const MolmoAct2Hparams& h = impl_->hp;
  hparams_.architecture = ARCH;
  hparams_.max_action_dim = h.max_action_dim;
  hparams_.vision_image_size = h.vision_image_size;
  hparams_.state_input_mode = VlaHparamsGeneric::StateInputMode::Discrete;
  // The processor's resize, normalisation and patchify stay with the caller,
  // as for GR00T: prefill() consumes its `pixel_values` unchanged.
  hparams_.image_input_mode = VlaHparamsGeneric::ImageInputMode::Patches;
  // validateHparams bounded this to int range.
  hparams_.image_patch_elems = static_cast<int>(imagePatchElems(h));
  hparams_.depth_reasoning = h.depth_enabled;
  hparams_.depth_codes = h.depth_num_codes;
  applyNormTag(
      impl_->norm_tags[impl_->active_tag], impl_->active_num_cameras, hparams_);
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

size_t MolmoAct2Model::expertGraphBuilds() const {
  return impl_->expert_graph_builds;
}

MolmoAct2PrefillOutput
MolmoAct2Model::prefill(const MolmoAct2PrefillInput& input) {
  const MolmoAct2Hparams& h = impl_->hp;
  if ((input.pixel_values == nullptr && input.camera_pixels == nullptr) ||
      input.token_ids == nullptr || input.n_cameras <= 0 ||
      input.n_cameras > MAX_CAMERAS || input.n_tokens <= 0 ||
      input.n_tokens > impl_->max_position_embeddings) {
    throw std::invalid_argument("MolmoAct2::prefill: invalid input sizes");
  }
  for (int c = 0; input.camera_pixels != nullptr && c < input.n_cameras; ++c) {
    if (input.camera_pixels[c] == nullptr) {
      throw std::invalid_argument("MolmoAct2::prefill: missing camera buffer");
    }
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

  if (h.depth_enabled && input.adaptive_depth &&
      !input.depth_update_mask.empty()) {
    if (input.depth_update_mask.size() !=
        static_cast<size_t>(h.depth_num_codes)) {
      throw std::invalid_argument(
          "MolmoAct2::prefill: the depth update mask needs one entry per "
          "depth cell (" +
          std::to_string(h.depth_num_codes) + ")");
    }
    requirePreviousDepthBins(
        h, input.depth_previous_bins, "MolmoAct2::prefill");
  }

  const int capacity = input.n_tokens + kvStoreSpare(h);
  if (capacity > impl_->max_position_embeddings) {
    throw std::invalid_argument(
        "MolmoAct2::prefill: prompt too long for depth reasoning");
  }

  MolmoAct2PrefillOutput out;
  out.n_tokens = input.n_tokens;
  out.kv_dim = h.text_num_kv_heads * h.text_head_dim;
  // Exactly the prompt plus the decode budget: the decode writes up to the
  // last row, and the expert graph stays keyed on the prompt length.
  ensureKvStore(*impl_, capacity, capacity, capacity);
  // The text graph rewrites the rows: an earlier output that points at the
  // store is stale from here on.
  out.kv_epoch = ++impl_->kv_store.epoch;
  out.kv_on_device = input.kv_on_device;
  auto t0 = std::chrono::steady_clock::now();
  const std::vector<float> features = runVision(*impl_, input, out);
  out.vision_ms = msSince(t0);
  t0 = std::chrono::steady_clock::now();
  const int32_t firstDepthToken = runText(*impl_, input, features, out);
  out.prefill_ms = msSince(t0);
  std::vector<int32_t> ids(input.token_ids, input.token_ids + input.n_tokens);
  if (h.depth_enabled) {
    t0 = std::chrono::steady_clock::now();
    runDepthDecode(*impl_, input, firstDepthToken, out);
    ids.insert(ids.end(), out.depth_tokens.begin(), out.depth_tokens.end());
  }
  out.cross_mask_valid = molmoact2BuildCrossMask(
      ids.data(),
      out.n_tokens,
      h.cross_mask_enabled,
      h.cross_mask_token_ids,
      h.cross_mask_span_start,
      h.cross_mask_span_end);
  if (!input.kv_on_device) {
    readKvStore(impl_->kv_store, out.n_tokens, out);
  }
  if (h.depth_enabled) {
    std::vector<uint8_t> depthMask(ids.size());
    for (size_t i = 0; i < ids.size(); ++i) {
      depthMask[i] = out.cross_mask_valid[i] != 0 &&
                             std::find(
                                 h.depth_gate_token_ids.begin(),
                                 h.depth_gate_token_ids.end(),
                                 ids[i]) != h.depth_gate_token_ids.end()
                         ? 1
                         : 0;
    }
    const bool wantGate = input.capture.count("gate") != 0;
    if (wantGate) {
      out.captures["gate.depth_mask"] =
          std::vector<float>(depthMask.begin(), depthMask.end());
    }
    if (input.kv_on_device) {
      // The expert graph gates the store's rows, see buildExpertGraph.
      out.depth_gate_mask = std::move(depthMask);
    } else {
      const std::vector<float> gates =
          molmoact2ApplyDepthGate(out, depthMask, impl_->depth_gate);
      for (size_t l = 0; wantGate && l < gates.size(); ++l) {
        out.captures["gate.layer_" + std::to_string(l)] = {gates[l]};
      }
    }
    out.depth_ms = msSince(t0);
  }
  return out;
}

std::vector<std::string> MolmoAct2Model::normTags() const {
  std::vector<std::string> tags;
  for (const MolmoAct2NormTag& t : impl_->norm_tags) {
    tags.push_back(t.tag);
  }
  return tags;
}

std::vector<int32_t> MolmoAct2Model::lastDepthBins() const {
  const std::lock_guard<std::mutex> guard(depth_bins_mutex_);
  return last_depth_bins_;
}

void MolmoAct2Model::clearLastDepthBins() {
  const std::lock_guard<std::mutex> guard(depth_bins_mutex_);
  last_depth_bins_.clear();
}

void MolmoAct2Model::setDepthRequest(VlaDepthRequest request) {
  depth_request_ = std::move(request);
}

namespace {

void requireRgbFrame(const VlaRgbFrame& f, const char* what) {
  if (f.width <= 0 || f.height <= 0 ||
      f.pixels.size() !=
          static_cast<size_t>(f.width) * f.height * RGB_CHANNELS) {
    throw std::invalid_argument(
        std::string("MolmoAct2::infer: ") + what +
        " must be width * height * 3 RGB bytes with a positive width and "
        "height");
  }
}

} // namespace

MolmoAct2NormTag MolmoAct2Model::activeNormTag() const {
  const std::lock_guard<std::mutex> guard(impl_->tag_mutex);
  return impl_->norm_tags[impl_->active_tag];
}

void MolmoAct2Model::setEmbodiment(const VlaEmbodimentRequest& request) {
  const std::lock_guard<std::mutex> guard(impl_->tag_mutex);
  const MolmoAct2NormSelection sel =
      molmoact2ResolveNormTag(impl_->norm_tags, impl_->active_tag, request);
  impl_->active_tag = sel.index;
  impl_->active_num_cameras = sel.num_cameras;
  applyNormTag(impl_->norm_tags[sel.index], sel.num_cameras, hparams_);
}

MolmoAct2ExpertOutput
MolmoAct2Model::runExpert(const MolmoAct2ExpertInput& input) {
  const MolmoAct2Hparams& h = impl_->hp;
  const MolmoAct2NormTag tag = activeNormTag();
  if (input.prefill == nullptr || input.trajectory == nullptr) {
    throw std::invalid_argument("MolmoAct2::runExpert: missing input");
  }
  const MolmoAct2PrefillOutput& pre = *input.prefill;
  const auto nl = static_cast<size_t>(h.expert_num_layers);
  const auto nTokens = static_cast<size_t>(std::max(pre.n_tokens, 0));
  bool ok = pre.n_tokens > 0 &&
            pre.n_tokens <= impl_->max_position_embeddings &&
            pre.kv_dim == h.expert_context_kv_dim &&
            pre.cross_mask_valid.size() == nTokens;
  if (pre.kv_on_device) {
    const KvStore& store = impl_->kv_store;
    if (pre.kv_epoch != store.epoch || store.buf == nullptr) {
      throw std::invalid_argument(
          "MolmoAct2::runExpert: the prefill output's K/V were left on the "
          "device and a later prefill or runExpert has replaced them");
    }
    ok = ok && pre.n_tokens <= store.capacity &&
         (!h.depth_enabled || pre.depth_gate_mask.size() == nTokens);
  } else {
    ok = ok && pre.layer_k.size() == nl && pre.layer_v.size() == nl;
    const size_t kvElems = nTokens * pre.kv_dim;
    for (size_t l = 0; ok && l < nl; ++l) {
      ok = pre.layer_k[l].size() == kvElems && pre.layer_v[l].size() == kvElems;
    }
  }
  if (!ok) {
    throw std::invalid_argument(
        "MolmoAct2::runExpert: prefill output does not match the model");
  }
  // A fully masked prefix would turn every cross-attention row into NaN.
  if (std::find(pre.cross_mask_valid.begin(), pre.cross_mask_valid.end(), 1) ==
      pre.cross_mask_valid.end()) {
    throw std::invalid_argument(
        "MolmoAct2::runExpert: the cross mask hides every prefix position");
  }
  const int nSteps =
      input.n_steps > 0 ? input.n_steps : h.flow_num_steps - input.first_step;
  if (input.first_step < 0 || nSteps <= 0 ||
      input.first_step + nSteps > h.flow_num_steps) {
    throw std::invalid_argument("MolmoAct2::runExpert: flow step out of range");
  }

  MolmoAct2ExpertOutput out;
  const auto t0 = std::chrono::steady_clock::now();
  runExpertGraph(*impl_, tag, input, nSteps, out);
  out.n_actions = tag.n_action_steps;
  out.action_dim = tag.action_dim;
  out.actions = molmoact2UnnormalizeActions(
      out.trajectory.data(),
      static_cast<int>(out.trajectory.size() / h.max_action_dim),
      h.max_action_dim,
      h.n_obs_steps - 1,
      tag.n_action_steps,
      tag);
  out.expert_ms = msSince(t0);
  return out;
}

bool MolmoAct2Model::infer(
    const float** images, int nImages, int imgWidth, int imgHeight,
    const float* /*state*/, int /*stateDim*/, const int32_t* langTokens,
    const bool* /*langMask*/, int langLen, const float* noise,
    float* actionsOut, int* nActionsOut, VlaTimingGeneric* timingOut) {
  const MolmoAct2Hparams& h = impl_->hp;
  // Cleared first so a failed run never leaves the previous frame's map to be
  // read as this one's.
  clearLastDepthBins();
  // Taken first so a refused call does not leave it to the next one.
  const VlaDepthRequest depth = std::exchange(depth_request_, {});
  if (images == nullptr || langTokens == nullptr || noise == nullptr ||
      actionsOut == nullptr || nActionsOut == nullptr || nImages < 1 ||
      nImages > MAX_CAMERAS || langLen < 1 || imgWidth != h.vision_image_size ||
      imgHeight != h.vision_image_size) {
    return false;
  }
  for (int c = 0; c < nImages; ++c) {
    if (images[c] == nullptr) {
      return false;
    }
  }
  if (nImages > hparams_.num_cameras) {
    throw std::invalid_argument(
        "MolmoAct2::infer: got " + std::to_string(nImages) +
        " images, norm tag '" + hparams_.selected_embodiment_tag +
        "' takes 1.." + std::to_string(hparams_.num_cameras));
  }
  try {
    const auto t0 = std::chrono::steady_clock::now();
    MolmoAct2PrefillInput pin;
    pin.camera_pixels = images;
    pin.n_cameras = nImages;
    pin.token_ids = langTokens;
    pin.n_tokens = langLen;
    pin.kv_on_device = true;
    pin.adaptive_depth = depth.adaptive;
    // predict_action replays cached cells only with both frames and the
    // cache's codes; otherwise every cell is decoded.
    if (h.depth_enabled && depth.adaptive && !depth.frame.empty() &&
        !depth.cache_frame.empty()) {
      requireRgbFrame(depth.frame, "the depth frame");
      requireRgbFrame(depth.cache_frame, "the depth cache frame");
      requirePreviousDepthBins(h, depth.cache_bins, "MolmoAct2::infer");
      pin.depth_update_mask = molmoact2DepthUpdateMask(
          depth.frame.pixels.data(),
          depth.frame.width,
          depth.frame.height,
          depth.cache_frame.pixels.data(),
          depth.cache_frame.width,
          depth.cache_frame.height,
          h.depth_num_codes);
      pin.depth_previous_bins = depth.cache_bins;
    }
    const MolmoAct2PrefillOutput pre = prefill(pin);

    MolmoAct2ExpertInput ein;
    ein.prefill = &pre;
    ein.trajectory = noise;
    const MolmoAct2ExpertOutput act = runExpert(ein);
    // The addon sized actionsOut as chunk_size * action_dim from hparams();
    // a setEmbodiment racing this call must not overrun it.
    if (act.n_actions > hparams_.chunk_size ||
        act.action_dim != hparams_.action_dim) {
      return false;
    }
    std::copy(act.actions.begin(), act.actions.end(), actionsOut);
    *nActionsOut = act.n_actions;
    if (h.depth_enabled) {
      const std::lock_guard<std::mutex> guard(depth_bins_mutex_);
      last_depth_bins_ = pre.depth_bins;
    }
    if (timingOut != nullptr) {
      timingOut->vision_ms = pre.vision_ms;
      timingOut->prefill_compute_ms = pre.prefill_ms;
      timingOut->prefill_total_ms = pre.prefill_ms;
      timingOut->depth_ms = pre.depth_ms;
      timingOut->ode_ms = act.expert_ms;
      timingOut->total_ms = msSince(t0);
    }
    return true;
  } catch (const std::invalid_argument&) {
    // The images and the prompt do not fit the model (e.g. two images with a
    // three-image prompt). Passed on so the caller reads the reason instead of
    // a bare failed run.
    throw;
  } catch (const std::exception& e) {
    QLOG_IF(
        Priority::ERROR, std::string("MolmoAct2::infer failed: ") + e.what());
    return false;
  }
}

} // namespace qvac_lib_infer_vla_ggml
