#include "WorldGround3DHeadGraph.hpp"

#include <algorithm>
#include <cmath>
#include <memory>
#include <numbers>
#include <string>

#include <ggml-alloc.h>
#include <ggml.h>
#include <inference-addon-cpp/Errors.hpp>

#include "WorldGround3DHead.hpp"
#include "model-interface/GgmlBackend.hpp"

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

// Nodes of one head graph: about 70 per decoder layer plus the query builder
// and heads; far below this for any head readHeadConfig accepts.
constexpr size_t GRAPH_SIZE = 8192;
// The backbone context holds 4096 tokens; this only bounds the arithmetic.
constexpr uint32_t MAX_TOKENS = 1U << 16;
constexpr float POSITION_TEMPERATURE = 10000.0F;

[[noreturn]] void invalid(const std::string& detail) {
  throw StatusError(InvalidArgument, std::string(MODEL_NAME) + ": " + detail);
}

[[noreturn]] void internal(const std::string& detail) {
  throw StatusError(InternalError, std::string(MODEL_NAME) + ": " + detail);
}

float sigmoid(float value) { return 1.0F / (1.0F + std::exp(-value)); }

// An F32 or F16 weight read back to the host as F32.
std::vector<float> readFloats(const ggml_tensor* tensor) {
  const auto count = static_cast<size_t>(ggml_nelements(tensor));
  std::vector<float> values(count);
  if (tensor->type == GGML_TYPE_F32) {
    ggml_backend_tensor_get(tensor, values.data(), 0, ggml_nbytes(tensor));
    return values;
  }
  std::vector<ggml_fp16_t> half(count);
  ggml_backend_tensor_get(tensor, half.data(), 0, ggml_nbytes(tensor));
  ggml_fp16_to_fp32_row(
      half.data(), values.data(), static_cast<int64_t>(count));
  return values;
}

// The graph of one run. Tensor names follow headTensors().
class Builder {
public:
  Builder(
      ggml_context* ctx, const HeadWeights& weights, const HeadConfig& config)
      : ctx_(ctx), weights_(weights), config_(config) {}

  ggml_tensor* input(int64_t ne0, int64_t ne1, const char* name) {
    auto* tensor = ggml_new_tensor_2d(ctx_, GGML_TYPE_F32, ne0, ne1);
    ggml_set_name(tensor, name);
    ggml_set_input(tensor);
    return tensor;
  }

  ggml_tensor* weight(const std::string& name) const {
    return weights_.get(name);
  }

  ggml_tensor* linear(ggml_tensor* x, const std::string& prefix, bool bias) {
    auto* y = ggml_mul_mat(ctx_, weight(prefix + ".weight"), x);
    return bias ? ggml_add(ctx_, y, weight(prefix + ".bias")) : y;
  }

  ggml_tensor* rmsNorm(ggml_tensor* x, const std::string& name) {
    return ggml_mul(
        ctx_, ggml_rms_norm(ctx_, x, config_.rmsNormEps), weight(name));
  }

  // nn.Sequential of Linear layers with exact GELU between them, named
  // <prefix>.0, <prefix>.2, ...
  ggml_tensor* mlp(ggml_tensor* x, const std::string& prefix, int layers) {
    for (int layer = 0; layer < layers; ++layer) {
      if (layer > 0)
        x = ggml_gelu_erf(ctx_, x);
      x = linear(x, prefix + "." + std::to_string(2 * layer), true);
    }
    return x;
  }

  // nn.MultiheadAttention: in_proj rows are the query, key and value
  // projections, scaled dot-product attention per head in F32, out_proj.
  ggml_tensor* attention(
      ggml_tensor* query, ggml_tensor* key, ggml_tensor* value,
      const std::string& prefix) {
    const int64_t width = config_.width;
    const int64_t heads = config_.heads;
    const int64_t headWidth = width / heads;
    auto* inWeight = weight(prefix + ".in_proj_weight");
    auto* inBias = weight(prefix + ".in_proj_bias");
    const auto project = [&](ggml_tensor* x, int64_t part) {
      auto* w = ggml_view_2d(
          ctx_,
          inWeight,
          width,
          width,
          inWeight->nb[1],
          part * width * inWeight->nb[1]);
      auto* b = ggml_view_1d(
          ctx_, inBias, width, part * width * ggml_element_size(inBias));
      return ggml_add(ctx_, ggml_mul_mat(ctx_, w, x), b);
    };
    const int64_t queries = query->ne[1];
    const int64_t keys = key->ne[1];
    auto* q = ggml_permute(
        ctx_,
        ggml_reshape_3d(ctx_, project(query, 0), headWidth, heads, queries),
        0,
        2,
        1,
        3);
    auto* k = ggml_permute(
        ctx_,
        ggml_reshape_3d(ctx_, project(key, 1), headWidth, heads, keys),
        0,
        2,
        1,
        3);
    auto* v = ggml_cont(
        ctx_,
        ggml_permute(
            ctx_,
            ggml_reshape_3d(ctx_, project(value, 2), headWidth, heads, keys),
            1,
            2,
            0,
            3));
    auto* scores = ggml_mul_mat(ctx_, k, q);
    if (!ggml_prec_set_acc(scores, GGML_PREC_F32))
      internal("F32 attention accumulation is unavailable");
    scores = ggml_soft_max_ext(
        ctx_,
        scores,
        nullptr,
        1.0F / std::sqrt(static_cast<float>(headWidth)),
        0.0F);
    auto* out = ggml_mul_mat(ctx_, v, scores);
    out = ggml_cont(ctx_, ggml_permute(ctx_, out, 0, 2, 1, 3));
    out = ggml_reshape_2d(ctx_, out, width, queries);
    return linear(out, prefix + ".out_proj", true);
  }

  // DirectDETRDecoderLayer: pre-norm self-attention, cross-attention over the
  // memory with the position encoding on the keys only, SwiGLU FFN.
  ggml_tensor* decoderLayer(
      ggml_tensor* queries, ggml_tensor* memory, ggml_tensor* position,
      uint32_t layer) {
    const std::string p = "bridge.layers." + std::to_string(layer) + ".";
    auto* normalized = rmsNorm(queries, p + "self_norm.weight");
    queries = ggml_add(
        ctx_,
        queries,
        attention(normalized, normalized, normalized, p + "self_attention"));
    auto* memoryValue = rmsNorm(memory, p + "memory_norm.weight");
    auto* memoryKey = ggml_add(ctx_, memoryValue, position);
    queries = ggml_add(
        ctx_,
        queries,
        attention(
            rmsNorm(queries, p + "cross_norm.weight"),
            memoryKey,
            memoryValue,
            p + "cross_attention"));
    auto* ffnInput = rmsNorm(queries, p + "ffn_norm.weight");
    auto* gated = ggml_mul(
        ctx_,
        ggml_silu(ctx_, linear(ffnInput, p + "ffn.gate_proj", false)),
        linear(ffnInput, p + "ffn.up_proj", false));
    return ggml_add(ctx_, queries, linear(gated, p + "ffn.down_proj", false));
  }

  ggml_context* ctx() const { return ctx_; }

private:
  ggml_context* ctx_;
  const HeadWeights& weights_;
  const HeadConfig& config_;
};

void readOutput(const ggml_tensor* tensor, std::vector<float>& out) {
  out.resize(static_cast<size_t>(ggml_nelements(tensor)));
  ggml_backend_tensor_get(tensor, out.data(), 0, ggml_nbytes(tensor));
}

// The head graph for one query, in a context sized by graphContext().
struct Graph {
  ggml_cgraph* graph = nullptr;
  ggml_tensor* hidden = nullptr;
  ggml_tensor* position = nullptr;
  ggml_tensor* encoding = nullptr;
  ggml_tensor* pooled = nullptr;
  ggml_tensor* boxLogits = nullptr;
  ggml_tensor* reg3d = nullptr;
  ggml_tensor* logits = nullptr;
  ggml_tensor* camera = nullptr;
  ggml_tensor* memory = nullptr;
  ggml_tensor* initialQueries = nullptr;
  ggml_tensor* states = nullptr;
};

using GraphContext = std::unique_ptr<ggml_context, decltype(&ggml_free)>;

GraphContext graphContext() {
  GraphContext context{
      ggml_init({HeadGraph::graphMetadataBytes(), nullptr, true}), ggml_free};
  if (!context)
    internal("head graph context allocation failed");
  return context;
}

// `queryCount` visual queries, or the learned queries when `visual` is
// false. With `intermediates` the fused memory, the initial queries and the
// decoder states are graph outputs too.
Graph buildGraph(
    ggml_context* ctx, const HeadWeights& weights, const HeadConfig& config,
    uint32_t tokens, uint32_t queryCount, bool visual, bool intermediates) {
  const auto tokenWidth = static_cast<int64_t>(
      config.layerInpIds.size() * static_cast<size_t>(config.hiddenSize));
  Builder b(ctx, weights, config);
  Graph g;
  g.hidden = b.input(tokenWidth, tokens, "hidden");
  g.position = b.input(config.width, tokens, "memory_position");
  g.encoding = b.input(config.pointEncodingWidth(), queryCount, "query_points");
  g.pooled = b.input(config.hiddenSize, 1, "camera_pooled");

  g.memory = b.rmsNorm(
      b.linear(g.hidden, "bridge.context_fusion.projection", false),
      "bridge.context_fusion.norm.weight");
  auto* queries =
      b.mlp(g.encoding, "detr_query_builder.matching_point_projection.net", 2);
  if (!visual) {
    // A matrix, so F16 in an F16 head; ggml adds F32 tensors only.
    auto* table = b.weight("detr_query_builder.matching_query_table");
    if (table->type != GGML_TYPE_F32)
      table = ggml_cast(ctx, table, GGML_TYPE_F32);
    queries = ggml_add(ctx, queries, table);
  }
  g.initialQueries = queries;
  for (uint32_t layer = 0; layer < config.layers; ++layer)
    queries = b.decoderLayer(queries, g.memory, g.position, layer);
  // Upstream also replaces non-finite states with zeros; decode drops any
  // query whose outputs are not finite instead.
  g.states = b.rmsNorm(queries, "bridge.output_norm.weight");

  g.boxLogits = b.mlp(g.states, "detection_head.box2d_head.net", 3);
  g.reg3d = b.mlp(g.states, "detection_head.reg3d_head.net", 3);
  g.logits = b.mlp(g.states, "detection_head.targetness_head.net", 2);
  auto* camera = ggml_add(
      ctx,
      ggml_mul(
          ctx,
          ggml_norm(ctx, g.pooled, config.cameraLayerNormEps),
          b.weight("camera_intrinsics_head.0.weight")),
      b.weight("camera_intrinsics_head.0.bias"));
  g.camera = b.linear(
      ggml_silu(ctx, b.linear(camera, "camera_intrinsics_head.1", true)),
      "camera_intrinsics_head.3",
      true);

  std::vector<ggml_tensor*> outputs{g.boxLogits, g.reg3d, g.logits, g.camera};
  if (intermediates)
    outputs.insert(outputs.end(), {g.memory, g.initialQueries, g.states});
  g.graph = ggml_new_graph_custom(ctx, GRAPH_SIZE, false);
  for (auto* output : outputs) {
    ggml_set_output(output);
    ggml_build_forward_expand(g.graph, output);
  }
  return g;
}

ggml_backend_sched_t newScheduler(ggml_backend_t device, ggml_backend_t cpu) {
  ggml_backend_t backends[] = {device, cpu};
  auto* scheduler = ggml_backend_sched_new(
      backends, nullptr, device == cpu ? 1 : 2, GRAPH_SIZE, false, true);
  if (!scheduler)
    internal("head scheduler creation failed");
  return scheduler;
}

} // namespace

std::vector<float> memoryPositionEncoding(
    uint32_t gridWidth, uint32_t gridHeight, uint32_t width) {
  // Float32 like the upstream torch code: dim_t, the scaled grid and the
  // angles are float32 tensors.
  const uint32_t features = width / 2;
  std::vector<float> dimT(features);
  for (uint32_t i = 0; i < features; ++i)
    dimT[i] = std::pow(
        POSITION_TEMPERATURE,
        static_cast<float>(2 * (i / 2)) / static_cast<float>(features));
  const auto scale = static_cast<float>(2.0 * std::numbers::pi);
  std::vector<float> encoding(
      static_cast<size_t>(gridWidth) * gridHeight * width);
  for (uint32_t row = 0; row < gridHeight; ++row) {
    for (uint32_t column = 0; column < gridWidth; ++column) {
      const float y =
          static_cast<float>(row + 1) / static_cast<float>(gridHeight) * scale;
      const float x = static_cast<float>(column + 1) /
                      static_cast<float>(gridWidth) * scale;
      float* out = encoding.data() +
                   (static_cast<size_t>(row) * gridWidth + column) * width;
      for (uint32_t i = 0; i < features; ++i) {
        const float angleY = y / dimT[i];
        const float angleX = x / dimT[i];
        out[i] = i % 2 ? std::cos(angleY) : std::sin(angleY);
        out[features + i] = i % 2 ? std::cos(angleX) : std::sin(angleX);
      }
    }
  }
  return encoding;
}

std::vector<float>
fourierEncode(std::span<const float> points, uint32_t frequencies) {
  const size_t perValue = 2 * static_cast<size_t>(frequencies) + 1;
  std::vector<float> encoded(points.size() * perValue);
  const auto pi = static_cast<float>(std::numbers::pi);
  for (size_t i = 0; i < points.size(); ++i) {
    const float value = std::clamp(points[i], 0.0F, 1.0F);
    float* out = encoded.data() + i * perValue;
    out[0] = value;
    for (uint32_t k = 0; k < frequencies; ++k) {
      const float angle = value * static_cast<float>(uint64_t{1} << k) * pi;
      out[1 + k] = std::sin(angle);
      out[1 + frequencies + k] = std::cos(angle);
    }
  }
  return encoded;
}

struct HeadGraph::Impl {
  Impl(
      const HeadWeights& weights, const HeadConfig& config,
      ggml_backend_t device, ggml_backend_t cpu)
      : weights(weights), config(config), device(device), cpu(cpu),
        scheduler(newScheduler(device, cpu), ggml_backend_sched_free) {
    const auto logits =
        readFloats(weights.get("detr_query_builder.matching_reference_logits"));
    learnedReferences.resize(logits.size());
    std::ranges::transform(logits, learnedReferences.begin(), sigmoid);
    learnedEncoding = fourierEncode(learnedReferences, config.pointFrequencies);
    imagePosition = memoryPositionEncoding(
        config.canvasWidth / TOKEN_PIXELS,
        config.canvasHeight / TOKEN_PIXELS,
        config.width);
  }

  ~Impl() = default;
  Impl(const Impl&) = delete;
  Impl& operator=(const Impl&) = delete;

  void check(const HeadInput& input) const {
    const size_t tokenWidth =
        config.layerInpIds.size() * static_cast<size_t>(config.hiddenSize);
    if (input.tokens == 0 || input.tokens > MAX_TOKENS ||
        input.hidden.size() != input.tokens * tokenWidth)
      invalid("the head input does not match its token count");
    if (input.imageStart > input.tokens ||
        config.imageTokens > input.tokens - input.imageStart)
      invalid("the image tokens lie outside the head input");
    if (input.anchors.size() % 2 ||
        input.anchors.size() / 2 > config.maxVisualPrompts)
      invalid("the head takes 1 to maxVisualPrompts anchors");
    if (!std::ranges::all_of(input.anchors, [](float v) {
          return std::isfinite(v) && v >= 0.0F && v <= 1.0F;
        }))
      invalid("visual prompt anchors must be normalized coordinates");
  }

  // Mean of the last selected layer over the image tokens: the camera head's
  // input.
  std::vector<float> pooledImage(const HeadInput& input) const {
    const size_t tokenWidth =
        config.layerInpIds.size() * static_cast<size_t>(config.hiddenSize);
    const size_t offset = tokenWidth - config.hiddenSize;
    std::vector<double> sum(config.hiddenSize);
    for (uint32_t t = 0; t < config.imageTokens; ++t) {
      const float* row =
          input.hidden.data() + (input.imageStart + t) * tokenWidth + offset;
      for (uint32_t j = 0; j < config.hiddenSize; ++j)
        sum[j] += row[j];
    }
    std::vector<float> pooled(config.hiddenSize);
    const auto count = static_cast<float>(config.imageTokens);
    for (uint32_t j = 0; j < config.hiddenSize; ++j)
      pooled[j] = static_cast<float>(sum[j]) / count;
    return pooled;
  }

  HeadOutput run(const HeadInput& input, bool intermediates) {
    check(input);
    const bool visual = !input.anchors.empty();
    const auto queryCount =
        visual ? static_cast<uint32_t>(input.anchors.size() / 2)
               : config.queries;
    const GraphContext context = graphContext();
    const Graph g = buildGraph(
        context.get(),
        weights,
        config,
        input.tokens,
        queryCount,
        visual,
        intermediates);
    auto* graph = g.graph;

    ggml_backend_sched_reset(scheduler.get());
    if (!ggml_backend_sched_alloc_graph(scheduler.get(), graph))
      internal("head graph allocation failed");

    HeadOutput result;
    result.queries = queryCount;
    if (visual)
      result.references.assign(input.anchors.begin(), input.anchors.end());
    else
      result.references = learnedReferences;
    const auto& points =
        visual ? fourierEncode(input.anchors, config.pointFrequencies)
               : learnedEncoding;
    std::vector<float> memoryPosition(
        static_cast<size_t>(input.tokens) * config.width, 0.0F);
    std::ranges::copy(
        imagePosition,
        memoryPosition.begin() +
            static_cast<ptrdiff_t>(input.imageStart) * config.width);
    const auto cameraInput = pooledImage(input);
    ggml_backend_tensor_set(
        g.hidden, input.hidden.data(), 0, ggml_nbytes(g.hidden));
    ggml_backend_tensor_set(
        g.position, memoryPosition.data(), 0, ggml_nbytes(g.position));
    ggml_backend_tensor_set(
        g.encoding, points.data(), 0, ggml_nbytes(g.encoding));
    ggml_backend_tensor_set(
        g.pooled, cameraInput.data(), 0, ggml_nbytes(g.pooled));

    if (ggml_backend_sched_graph_compute(scheduler.get(), graph) !=
        GGML_STATUS_SUCCESS)
      internal("head graph computation failed");

    readOutput(g.boxLogits, result.boxLogits);
    readOutput(g.reg3d, result.reg3d);
    readOutput(g.logits, result.logits);
    ggml_backend_tensor_get(
        g.camera, result.camera.data(), 0, ggml_nbytes(g.camera));
    if (intermediates) {
      readOutput(g.memory, result.fusedMemory);
      readOutput(g.initialQueries, result.initialQueries);
      readOutput(g.states, result.states);
    }
    return result;
  }

  const HeadWeights& weights;
  const HeadConfig config;
  ggml_backend_t device;
  ggml_backend_t cpu;
  // Owned from the initializer list, so a throw later in the constructor
  // still frees it.
  std::unique_ptr<ggml_backend_sched, decltype(&ggml_backend_sched_free)>
      scheduler;
  std::vector<float> learnedReferences; // [queries][2]
  std::vector<float> learnedEncoding;   // [queries][encoding width]
  std::vector<float> imagePosition;     // [imageTokens][width]
};

HeadGraph::HeadGraph(
    const HeadWeights& weights, const HeadConfig& config, ggml_backend_t device,
    ggml_backend_t cpu)
    : impl_(std::make_unique<Impl>(weights, config, device, cpu)) {}

HeadGraph::~HeadGraph() = default;

HeadOutput HeadGraph::run(const HeadInput& input, bool intermediates) {
  return impl_->run(input, intermediates);
}

uint64_t HeadGraph::graphMetadataBytes() {
  return GRAPH_SIZE * ggml_tensor_overhead() +
         ggml_graph_overhead_custom(GRAPH_SIZE, false);
}

BufferFootprint HeadGraph::allocatedBuffers() const {
  return schedulerBuffers(impl_->scheduler.get(), impl_->device, impl_->cpu);
}

BufferFootprint HeadGraph::measure(
    const HeadWeights& weights, const HeadConfig& config, ggml_backend_t device,
    ggml_backend_t cpu, uint32_t tokens) {
  if (tokens == 0 || tokens > MAX_TOKENS || tokens < config.imageTokens)
    invalid("the head is measured over 1 image and up to 65536 tokens");
  BufferFootprint largest;
  // A scheduler keeps each compute buffer at the largest size any graph has
  // needed, so the two graphs are measured apart and combined per buffer.
  for (const bool visual : {false, true}) {
    const GraphContext context = graphContext();
    const Graph g = buildGraph(
        context.get(),
        weights,
        config,
        tokens,
        visual ? config.maxVisualPrompts : config.queries,
        visual,
        false);
    const std::
        unique_ptr<ggml_backend_sched, decltype(&ggml_backend_sched_free)>
            scheduler{newScheduler(device, cpu), ggml_backend_sched_free};
    BufferFootprint buffers;
    if (!measureSchedulerBuffers(
            scheduler.get(), g.graph, device, cpu, buffers))
      internal("head graph measurement failed");
    largest.deviceComputeBytes =
        std::max(largest.deviceComputeBytes, buffers.deviceComputeBytes);
    largest.cpuComputeBytes =
        std::max(largest.cpuComputeBytes, buffers.cpuComputeBytes);
    largest.cpuWorkBytes = std::max(largest.cpuWorkBytes, buffers.cpuWorkBytes);
  }
  return largest;
}

} // namespace classification_ggml::worldground3d
