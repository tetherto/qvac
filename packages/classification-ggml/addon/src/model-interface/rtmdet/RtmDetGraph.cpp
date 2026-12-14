#include "RtmDetGraph.hpp"

#include <algorithm>
#include <cstdint>
#include <fstream>
#include <string_view>

#include <ggml-alloc.h>
#include <gguf.h>
#include <inference-addon-cpp/Errors.hpp>

#include "model-interface/GgmlBackend.hpp"

namespace classification_ggml::rtmdet {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;
using Tensor = ggml_tensor*;
using Features = std::array<Tensor, 3>;
using GgufMetadata = std::unique_ptr<gguf_context, decltype(&gguf_free)>;
constexpr size_t GRAPH_CAPACITY = 4096;
constexpr int64_t TENSOR_COUNT = 262;

void check(bool valid, const std::string& message) {
  if (!valid)
    throw StatusError(InvalidArgument, "RTMDet-Ins-m: " + message);
}

struct Builder {
  ggml_context* graph;
  ggml_context* weights;

  Tensor tensor(
      const std::string& name, ggml_type type,
      const std::array<int64_t, 4>& shape) const {
    const auto value = ggml_get_tensor(weights, name.c_str());
    check(
        value && value->type == type &&
            std::equal(shape.begin(), shape.end(), value->ne),
        "missing or invalid tensor " + name);
    return value;
  }

  Tensor conv(
      Tensor input, const std::string& name, int kernel, int channels,
      int stride = 1, bool activate = true, bool depthwise = false) const {
    const auto weight = tensor(
        name + ".weight",
        GGML_TYPE_F16,
        {kernel, kernel, depthwise ? 1 : input->ne[2], channels});
    const auto bias =
        tensor(name + ".bias", GGML_TYPE_F32, {channels, 1, 1, 1});
    const int pad = kernel / 2;
    auto result =
        depthwise ? ggml_conv_2d_dw(
                        graph, weight, input, stride, stride, pad, pad, 1, 1)
                  : ggml_conv_2d(
                        graph, weight, input, stride, stride, pad, pad, 1, 1);
    result =
        ggml_add(graph, result, ggml_reshape_3d(graph, bias, 1, 1, channels));
    return activate ? ggml_silu(graph, result) : result;
  }

  Tensor concat(Tensor first, Tensor second) const {
    return ggml_concat(graph, first, second, 2);
  }

  Tensor
  csp(Tensor input, const std::string& name, int channels, int blocks,
      bool residual, bool attention) const {
    const int hidden = channels / 2;
    auto main = conv(input, name + ".main_conv", 1, hidden);
    const auto side = conv(input, name + ".short_conv", 1, hidden);
    for (int i = 0; i < blocks; ++i) {
      const auto prefix = name + ".blocks." + std::to_string(i);
      auto x = conv(main, prefix + ".conv1", 3, hidden);
      x = conv(x, prefix + ".conv2.depthwise", 5, hidden, 1, true, true);
      x = conv(x, prefix + ".conv2.pointwise", 1, hidden);
      main = residual ? ggml_add(graph, main, x) : x;
    }
    auto x = concat(main, side);
    if (attention) {
      const auto width = static_cast<int>(x->ne[0]);
      const auto height = static_cast<int>(x->ne[1]);
      auto pooled = ggml_pool_2d(
          graph, x, GGML_OP_POOL_AVG, width, height, width, height, 0, 0);
      pooled = conv(pooled, name + ".attention.fc", 1, channels, 1, false);
      x = ggml_mul(graph, x, ggml_hardsigmoid(graph, pooled));
    }
    return conv(x, name + ".final_conv", 1, channels);
  }

  Tensor spp(Tensor input) const {
    const auto x = conv(input, "backbone.stage4.1.conv1", 1, 384);
    auto joined = x;
    for (const int kernel : {5, 9, 13}) {
      const int pad = kernel / 2;
      joined = concat(
          joined,
          ggml_pool_2d(
              graph, x, GGML_OP_POOL_MAX, kernel, kernel, 1, 1, pad, pad));
    }
    return conv(joined, "backbone.stage4.1.conv2", 1, 768);
  }

  Features backbone(Tensor input) const {
    auto x = conv(input, "backbone.stem.0", 3, 24, 2);
    x = conv(x, "backbone.stem.1", 3, 24);
    x = conv(x, "backbone.stem.2", 3, 48);
    x = conv(x, "backbone.stage1.0", 3, 96, 2);
    x = csp(x, "backbone.stage1.1", 96, 2, true, true);
    const auto fine =
        csp(conv(x, "backbone.stage2.0", 3, 192, 2),
            "backbone.stage2.1",
            192,
            4,
            true,
            true);
    const auto medium =
        csp(conv(fine, "backbone.stage3.0", 3, 384, 2),
            "backbone.stage3.1",
            384,
            4,
            true,
            true);
    const auto coarse =
        csp(spp(conv(medium, "backbone.stage4.0", 3, 768, 2)),
            "backbone.stage4.2",
            768,
            2,
            false,
            true);
    return {fine, medium, coarse};
  }

  Features neck(const Features& stages) const {
    const auto coarse = conv(stages[2], "neck.reduce_layers.0", 1, 384);
    auto medium = csp(
        concat(
            ggml_upscale(graph, coarse, 2, GGML_SCALE_MODE_NEAREST), stages[1]),
        "neck.top_down_blocks.0",
        384,
        2,
        false,
        false);
    medium = conv(medium, "neck.reduce_layers.1", 1, 192);
    const auto fine = csp(
        concat(
            ggml_upscale(graph, medium, 2, GGML_SCALE_MODE_NEAREST), stages[0]),
        "neck.top_down_blocks.1",
        192,
        2,
        false,
        false);
    const auto mergedMedium =
        csp(concat(conv(fine, "neck.downsamples.0", 3, 192, 2), medium),
            "neck.bottom_up_blocks.0",
            384,
            2,
            false,
            false);
    const auto mergedCoarse =
        csp(concat(conv(mergedMedium, "neck.downsamples.1", 3, 384, 2), coarse),
            "neck.bottom_up_blocks.1",
            768,
            2,
            false,
            false);
    return {
        conv(fine, "neck.out_convs.0", 3, 192),
        conv(mergedMedium, "neck.out_convs.1", 3, 192),
        conv(mergedCoarse, "neck.out_convs.2", 3, 192)};
  }

  Tensor tower(Tensor x, const std::string& name) const {
    return conv(conv(x, name + ".0", 3, 192), name + ".1", 3, 192);
  }

  Tensor maskFeatures(const Features& features) const {
    auto joined = concat(
        features[0],
        ggml_upscale(graph, features[1], 2, GGML_SCALE_MODE_BILINEAR));
    joined = concat(
        joined, ggml_upscale(graph, features[2], 4, GGML_SCALE_MODE_BILINEAR));
    auto x = conv(joined, "head.mask_head.fusion_conv", 1, 192, 1, false);
    for (int i = 0; i < 4; ++i)
      x = conv(x, "head.mask_head.stacked_convs." + std::to_string(i), 3, 192);
    return conv(x, "head.mask_head.projection", 1, MASK_CHANNELS, 1, false);
  }
};

std::vector<float> readOutput(Tensor tensor) {
  std::vector<float> values(static_cast<size_t>(ggml_nelements(tensor)));
  ggml_backend_tensor_get(
      tensor, values.data(), 0, values.size() * sizeof(float));
  return values;
}

} // namespace

struct RtmDetGraph::Impl {
  std::unique_ptr<ggml_context, decltype(&ggml_free)> weights{
      nullptr, ggml_free};
  std::unique_ptr<ggml_context, decltype(&ggml_free)> graphContext{
      nullptr, ggml_free};
  std::unique_ptr<ggml_backend_buffer, decltype(&ggml_backend_buffer_free)>
      weightBuffer{nullptr, ggml_backend_buffer_free};
  std::unique_ptr<ggml_backend_sched, decltype(&ggml_backend_sched_free)>
      scheduler{nullptr, ggml_backend_sched_free};
  ggml_cgraph* graph = nullptr;
  Tensor input = nullptr;
  std::array<Features, 3> heads{};
  Tensor masks = nullptr;
  size_t maxTensorBytes = 0;

  GgufMetadata declareWeights(const std::string& path, std::ifstream& stream);
  void build();
  void makeScheduler(ggml_backend_t device, ggml_backend_t cpu);
  void load(const std::string& path, ggml_backend_t device, ggml_backend_t cpu);
};

void RtmDetGraph::Impl::build() {
  graphContext.reset(ggml_init(
      {GRAPH_CAPACITY * ggml_tensor_overhead() +
           ggml_graph_overhead_custom(GRAPH_CAPACITY, false),
       nullptr,
       true}));
  if (!graphContext)
    throw StatusError(
        InternalError, "Could not allocate RTMDet-Ins-m graph metadata");
  auto* ctx = graphContext.get();
  graph = ggml_new_graph_custom(ctx, GRAPH_CAPACITY, false);
  input = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, IMAGE_SIZE, IMAGE_SIZE, 3);
  ggml_set_input(input);
  const Builder builder{ctx, weights.get()};
  const auto features = builder.neck(builder.backbone(input));
  const auto keep = [&](Tensor value) {
    auto contiguous = ggml_cont(ctx, value);
    ggml_set_output(contiguous);
    ggml_build_forward_expand(graph, contiguous);
    return contiguous;
  };
  for (size_t i = 0; i < features.size(); ++i) {
    const auto index = std::to_string(i);
    const auto category = builder.tower(features[i], "head.cls_convs." + index);
    const auto kernel =
        builder.tower(features[i], "head.kernel_convs." + index);
    heads[i] = {
        keep(builder.conv(
            category, "head.rtm_cls." + index, 1, CLASS_COUNT, 1, false)),
        keep(ggml_scale(
            ctx,
            ggml_relu(
                ctx,
                builder.conv(
                    category, "head.rtm_reg." + index, 1, 4, 1, false)),
            static_cast<float>(STRIDES[i]))),
        keep(builder.conv(
            kernel, "head.rtm_kernel." + index, 1, KERNEL_PARAMS, 1, false))};
  }
  masks = keep(builder.maskFeatures(features));
}

GgufMetadata RtmDetGraph::Impl::declareWeights(
    const std::string& path, std::ifstream& stream) {
  check(stream.good(), "could not open GGUF");
  const auto end = stream.tellg();
  check(end > 0 && end <= 72 * 1024 * 1024, "unsupported GGUF file size");
  ggml_context* tensors = nullptr;
  GgufMetadata metadata{
      gguf_init_from_file(path.c_str(), {true, &tensors}), gguf_free};
  weights.reset(tensors);
  check(metadata && weights, "could not read GGUF metadata");
  const auto architecture =
      gguf_find_key(metadata.get(), "general.architecture");
  const auto precision = gguf_find_key(metadata.get(), "rtmdet-ins.precision");
  const auto integer = [&](const char* name, uint32_t expected) {
    const auto id = gguf_find_key(metadata.get(), name);
    return id >= 0 &&
           gguf_get_kv_type(metadata.get(), id) == GGUF_TYPE_UINT32 &&
           gguf_get_val_u32(metadata.get(), id) == expected;
  };
  check(
      architecture >= 0 &&
          gguf_get_kv_type(metadata.get(), architecture) == GGUF_TYPE_STRING &&
          std::string_view(gguf_get_val_str(metadata.get(), architecture)) ==
              "rtmdet-ins" &&
          precision >= 0 &&
          gguf_get_kv_type(metadata.get(), precision) == GGUF_TYPE_STRING &&
          std::string_view(gguf_get_val_str(metadata.get(), precision)) ==
              "f16" &&
          integer("rtmdet-ins.format_version", 1) &&
          integer("rtmdet-ins.image_size", IMAGE_SIZE) &&
          integer("rtmdet-ins.class_count", CLASS_COUNT) &&
          gguf_get_n_tensors(metadata.get()) == TENSOR_COUNT,
      "expected the FP16 RTMDet-Ins-m COCO GGUF");
  const auto dataOffset = gguf_get_data_offset(metadata.get());
  check(dataOffset <= static_cast<size_t>(end), "invalid GGUF data offset");
  const auto dataSize = static_cast<size_t>(end) - dataOffset;
  for (int64_t i = 0; i < TENSOR_COUNT; ++i) {
    auto* tensor =
        ggml_get_tensor(weights.get(), gguf_get_tensor_name(metadata.get(), i));
    const auto offset = gguf_get_tensor_offset(metadata.get(), i);
    check(tensor && offset <= dataSize, "GGUF tensor exceeds file bounds");
    const size_t bytes = ggml_nbytes(tensor);
    check(bytes <= dataSize - offset, "GGUF tensor exceeds file bounds");
    maxTensorBytes = std::max(maxTensorBytes, bytes);
  }
  return metadata;
}

void RtmDetGraph::Impl::makeScheduler(
    ggml_backend_t device, ggml_backend_t cpu) {
  std::array<ggml_backend_t, 2> backends{device, cpu};
  scheduler.reset(ggml_backend_sched_new(
      backends.data(),
      nullptr,
      device == cpu ? 1 : 2,
      GRAPH_CAPACITY,
      false,
      true));
  if (!scheduler)
    throw StatusError(InternalError, "Could not create RTMDet-Ins-m scheduler");
}

void RtmDetGraph::Impl::load(
    const std::string& path, ggml_backend_t device, ggml_backend_t cpu) {
  std::ifstream stream(path, std::ios::binary | std::ios::ate);
  const auto metadata = declareWeights(path, stream);
  const auto dataOffset = gguf_get_data_offset(metadata.get());
  build();
  weightBuffer.reset(ggml_backend_alloc_ctx_tensors(weights.get(), device));
  if (!weightBuffer)
    throw StatusError(InternalError, "Could not allocate RTMDet-Ins-m weights");
  ggml_backend_buffer_set_usage(
      weightBuffer.get(), GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
  std::vector<uint8_t> bytes(maxTensorBytes);
  for (int64_t i = 0; i < TENSOR_COUNT; ++i) {
    auto* tensor =
        ggml_get_tensor(weights.get(), gguf_get_tensor_name(metadata.get(), i));
    const size_t size = ggml_nbytes(tensor);
    stream.seekg(
        static_cast<std::streamoff>(
            dataOffset + gguf_get_tensor_offset(metadata.get(), i)));
    check(
        static_cast<bool>(stream.read(
            reinterpret_cast<char*>(bytes.data()),
            static_cast<std::streamsize>(size))),
        "could not read GGUF tensor data");
    ggml_backend_tensor_set(tensor, bytes.data(), 0, size);
  }
  makeScheduler(device, cpu);
  if (!ggml_backend_sched_alloc_graph(scheduler.get(), graph))
    throw StatusError(
        InternalError, "Could not allocate RTMDet-Ins-m compute graph");
}

RtmDetGraph::RtmDetGraph(
    const std::string& path, ggml_backend_t device, ggml_backend_t cpu)
    : impl_(std::make_unique<Impl>()) {
  impl_->load(path, device, cpu);
}

RtmDetGraph::~RtmDetGraph() = default;

GraphOutput RtmDetGraph::infer(std::span<const float> planar) {
  check(
      planar.size_bytes() == ggml_nbytes(impl_->input),
      "invalid graph input size");
  ggml_backend_tensor_set(impl_->input, planar.data(), 0, planar.size_bytes());
  if (ggml_backend_sched_graph_compute(impl_->scheduler.get(), impl_->graph) !=
      GGML_STATUS_SUCCESS)
    throw StatusError(InternalError, "RTMDet-Ins-m graph execution failed");
  GraphOutput out;
  for (size_t i = 0; i < out.levels.size(); ++i) {
    const auto& head = impl_->heads[i];
    out.levels[i] = {
        readOutput(head[0]), readOutput(head[1]), readOutput(head[2])};
  }
  out.maskFeatures = readOutput(impl_->masks);
  return out;
}

BufferFootprint
RtmDetGraph::allocatedBuffers(ggml_backend_t device, ggml_backend_t cpu) const {
  auto buffers = schedulerBuffers(impl_->scheduler.get(), device, cpu);
  buffers.weightBytes = allocatedCtxBytes(impl_->weights.get());
  return buffers;
}

MeasuredBuffers RtmDetGraph::measure(
    const std::string& path, ggml_backend_t device, ggml_backend_t cpu,
    uint64_t inferenceBytes) {
  EmptyWeightBuffers emptyWeights;
  Impl state;
  {
    std::ifstream stream(path, std::ios::binary | std::ios::ate);
    state.declareWeights(path, stream);
  }
  MeasuredBuffers result;
  result.deviceName = deviceName(device);
  result.deviceIsCpu = device == cpu;
  result.buffers.weightBytes = ctxBufferBytes(state.weights.get(), device);
  state.build();
  emptyWeights = placeOnEmptyWeightBuffers(state.weights.get(), device);
  state.makeScheduler(device, cpu);
  if (!measureSchedulerBuffers(
          state.scheduler.get(), state.graph, device, cpu, result.buffers))
    throw StatusError(InternalError, "RTMDet-Ins-m graph measurement failed");
  result.hostStagingBytes =
      ggml_get_mem_size(state.weights.get()) +
      ggml_get_mem_size(state.graphContext.get()) +
      std::max<uint64_t>(state.maxTensorBytes, inferenceBytes);
  return result;
}

} // namespace classification_ggml::rtmdet
