#include "CleanPoseModel.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <fstream>
#include <numeric>
#include <random>
#include <span>
#include <stdexcept>
#include <string_view>
#include <utility>

#include <ggml-alloc.h>
#include <gguf.h>
#include <inference-addon-cpp/Errors.hpp>

#include "CleanPoseHead.hpp"
#include "CleanPosePoints.hpp"
#include "CleanPoseRgb.hpp"
#include "model-interface/GgmlBackend.hpp"
#include "model-interface/bridgedepth/BridgeDepthGraph.hpp"

namespace classification_ggml::cleanpose {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

constexpr int KEYPOINT_COUNT = 96;
constexpr int CATEGORY_ROWS = 3 * 64;

struct WeightFile {
  std::ifstream stream;
  std::unique_ptr<gguf_context, decltype(&gguf_free)> metadata;
  size_t dataOffset;
  size_t maxTensorBytes;
};

struct WeightSpec {
  const char* name;
  std::array<int64_t, GGML_MAX_DIMS> shape;
  bool reduced = false;
};

struct LayerGroup {
  const char* prefix;
  int depth;
  std::span<const WeightSpec> weights;
};

#include "CleanPoseWeights.inc"

void check(bool valid, const std::string& message) {
  if (!valid)
    throw StatusError(InvalidArgument, "CleanPose: " + message);
}

void verifyWeight(
    ggml_context* ctx, const std::string& name,
    const std::array<int64_t, GGML_MAX_DIMS>& shape, ggml_type type) {
  auto* tensor = ggml_get_tensor(ctx, name.c_str());
  if (!tensor || tensor->type != type)
    throw StatusError(
        InvalidArgument,
        "CleanPose: missing tensor or invalid type for " + name);
  for (size_t axis = 0; axis < shape.size(); ++axis) {
    const int64_t size = shape[axis] == 0 ? 1 : shape[axis];
    if (tensor->ne[axis] != size)
      throw StatusError(
          InvalidArgument, "CleanPose: wrong tensor shape for " + name);
  }
}

void verifyWeights(
    ggml_context* ctx, ggml_type matrixType, int vectors, int categories) {
  for (const auto& weight : FIXED_WEIGHTS)
    verifyWeight(ctx, weight.name, weight.shape, GGML_TYPE_F32);
  for (const auto& group : LAYER_GROUPS) {
    for (int i = 0; i < group.depth; ++i) {
      const auto prefix = std::string(group.prefix) + std::to_string(i) + ".";
      for (const auto& weight : group.weights)
        verifyWeight(
            ctx,
            prefix + weight.name,
            weight.shape,
            weight.reduced ? matrixType : GGML_TYPE_F32);
    }
  }
  verifyWeight(ctx, "feature_bank", {256, vectors, categories}, GGML_TYPE_F32);
  verifyWeight(
      ctx,
      "nocs.atten_mlp.4.weight",
      {1, 512, categories * CATEGORY_ROWS},
      GGML_TYPE_F32);
  verifyWeight(
      ctx,
      "nocs.atten_mlp.4.bias",
      {categories * CATEGORY_ROWS},
      GGML_TYPE_F32);
}

uint32_t integer(const gguf_context* gguf, const char* key) {
  const auto id = gguf_find_key(gguf, key);
  if (id < 0 || gguf_get_kv_type(gguf, id) != GGUF_TYPE_UINT32)
    throw StatusError(
        InvalidArgument, std::string("CleanPose: invalid GGUF field ") + key);
  return gguf_get_val_u32(gguf, id);
}

std::string value(const gguf_context* gguf, const char* key) {
  const auto id = gguf_find_key(gguf, key);
  if (id < 0 || gguf_get_kv_type(gguf, id) != GGUF_TYPE_STRING)
    throw StatusError(
        InvalidArgument, std::string("CleanPose: invalid GGUF field ") + key);
  return gguf_get_val_str(gguf, id);
}

template <typename T>
void writeTensor(ggml_tensor* tensor, std::span<const T> data) {
  ggml_backend_tensor_set(tensor, data.data(), 0, data.size_bytes());
}

std::vector<float> readOutput(ggml_tensor* tensor) {
  std::vector<float> data(ggml_nelements(tensor));
  ggml_backend_tensor_get(tensor, data.data(), 0, ggml_nbytes(tensor));
  if (!std::all_of(
          data.begin(), data.end(), [](float x) { return std::isfinite(x); }))
    throw StatusError(InternalError, "CleanPose produced a non-finite result");
  return data;
}

} // namespace

struct CleanPoseModel::Impl {
  explicit Impl(const Config& config)
      : backends(
            config.backend, config.backendsDir, config.threads, "CleanPose",
            GgmlBackends::OpenClPolicy::Disallow) {}

  GgmlBackends backends;
  std::unique_ptr<ggml_context, decltype(&ggml_free)> model{nullptr, ggml_free};
  std::unique_ptr<ggml_context, decltype(&ggml_free)> ctx{nullptr, ggml_free};
  std::unique_ptr<ggml_backend_buffer, decltype(&ggml_backend_buffer_free)>
      weightBuffer{nullptr, ggml_backend_buffer_free};
  std::unique_ptr<ggml_gallocr, decltype(&ggml_gallocr_free)> allocator{
      nullptr, ggml_gallocr_free};
  uint64_t computeBytes = 0;
  ggml_cgraph* graph = nullptr;
  ggml_tensor* rgb = nullptr;
  ggml_tensor* points = nullptr;
  ggml_tensor* tapIndices = nullptr;
  ggml_tensor* tapWeights = nullptr;
  ggml_tensor* bank = nullptr;
  ggml_tensor* rows = nullptr;
  PoseTensors output{};
  int categoryCount = 0;
  int bankVectors = 0;
  std::mt19937 random{std::random_device{}()};

  WeightFile declareWeights(const std::string& path);
  void loadWeights(const std::string& path);
  ggml_tensor* buildGraph();
  void load(const std::string& path);
  MeasuredBuffers measure(const std::string& path);
  PoseOutput infer(const PoseInput& input);
};

WeightFile CleanPoseModel::Impl::declareWeights(const std::string& path) {
  std::ifstream input(path, std::ios::binary | std::ios::ate);
  check(input.good(), "could not open GGUF");
  const auto fileSize = input.tellg();
  check(
      fileSize > 0 && fileSize <= 160 * 1024 * 1024,
      "unsupported GGUF file size");
  ggml_context* tensors = nullptr;
  std::unique_ptr<gguf_context, decltype(&gguf_free)> gguf{
      gguf_init_from_file(path.c_str(), {true, &tensors}), gguf_free};
  std::unique_ptr<ggml_context, decltype(&ggml_free)> metadata{
      tensors, ggml_free};
  check(gguf && metadata, "could not read GGUF");
  check(
      value(gguf.get(), "general.architecture") == "cleanpose" &&
          integer(gguf.get(), "cleanpose.format_version") == 1,
      "unsupported GGUF architecture or version");
  check(
      integer(gguf.get(), "cleanpose.image_size") == IMAGE_SIDE &&
          integer(gguf.get(), "cleanpose.point_count") == POINT_COUNT &&
          integer(gguf.get(), "cleanpose.keypoint_count") == KEYPOINT_COUNT &&
          integer(gguf.get(), "cleanpose.bank_sample_count") ==
              BANK_SAMPLE_COUNT,
      "unsupported inference dimensions");
  const auto profile = value(gguf.get(), "cleanpose.profile");
  check(
      profile == "real275" || profile == "housecat6d",
      "unsupported checkpoint profile");
  categoryCount = profile == "real275" ? 6 : 10;
  bankVectors = profile == "real275" ? 80 : 100;
  check(
      integer(gguf.get(), "cleanpose.categories") ==
              static_cast<uint32_t>(categoryCount) &&
          integer(gguf.get(), "cleanpose.bank_vectors_per_category") ==
              static_cast<uint32_t>(bankVectors),
      "invalid category feature bank");
  const auto precision = value(gguf.get(), "cleanpose.precision");
  check(
      precision == "f32" || precision == "f16" || precision == "q8_0",
      "unsupported precision");
  const auto type = precision == "f32"   ? GGML_TYPE_F32
                    : precision == "f16" ? GGML_TYPE_F16
                                         : GGML_TYPE_Q8_0;
  verifyWeights(metadata.get(), type, bankVectors, categoryCount);

  const auto bufferEnd = static_cast<uint64_t>(fileSize);
  const auto dataOffset = gguf_get_data_offset(gguf.get());
  const auto count = gguf_get_n_tensors(gguf.get());
  const bool legacy =
      count == INFERENCE_TENSOR_COUNT + RECONSTRUCTION_TENSOR_COUNT;
  check(
      dataOffset <= bufferEnd && (count == INFERENCE_TENSOR_COUNT || legacy),
      "invalid GGUF data");
  const int id = backendId(ggml_backend_name(backends.device()));
  check(id >= 0 && id <= 3, "use a CPU, Metal, CUDA, or Vulkan backend");
  if (legacy) {
    model.reset(ggml_init(
        {INFERENCE_TENSOR_COUNT * ggml_tensor_overhead(), nullptr, true}));
    if (!model)
      throw StatusError(
          InternalError, "CleanPose weight metadata allocation failed");
  }
  int64_t inferenceTensors = 0;
  size_t maxTensorBytes = 0;
  for (int64_t i = 0; i < count; ++i) {
    const auto* name = gguf_get_tensor_name(gguf.get(), i);
    const auto* tensor = ggml_get_tensor(metadata.get(), name);
    const auto offset = gguf_get_tensor_offset(gguf.get(), i);
    check(
        offset <= bufferEnd - dataOffset &&
            ggml_nbytes(tensor) <= bufferEnd - dataOffset - offset,
        "truncated GGUF tensor data");
    if (legacy && std::string_view(name).starts_with("recon."))
      continue;
    check(inferenceTensors < INFERENCE_TENSOR_COUNT, "unexpected GGUF tensor");
    ++inferenceTensors;
    if (legacy)
      ggml_set_name(ggml_dup_tensor(model.get(), tensor), name);
    maxTensorBytes = std::max(maxTensorBytes, ggml_nbytes(tensor));
  }
  check(inferenceTensors == INFERENCE_TENSOR_COUNT, "missing GGUF tensors");
  if (!legacy)
    model = std::move(metadata);
  return {std::move(input), std::move(gguf), dataOffset, maxTensorBytes};
}

void CleanPoseModel::Impl::loadWeights(const std::string& path) {
  auto file = declareWeights(path);
  const auto* gguf = file.metadata.get();
  weightBuffer.reset(
      ggml_backend_alloc_ctx_tensors(model.get(), backends.device()));
  if (!weightBuffer)
    throw StatusError(
        InternalError, "CleanPose weight buffer allocation failed");
  std::vector<std::byte> bytes(file.maxTensorBytes);
  for (auto* tensor = ggml_get_first_tensor(model.get()); tensor;
       tensor = ggml_get_next_tensor(model.get(), tensor)) {
    const auto offset = gguf_get_tensor_offset(
        gguf, gguf_find_tensor(gguf, ggml_get_name(tensor)));
    const auto size = ggml_nbytes(tensor);
    file.stream.seekg(static_cast<std::streamoff>(file.dataOffset + offset));
    if (!file.stream.read(
            reinterpret_cast<char*>(bytes.data()),
            static_cast<std::streamsize>(size)))
      throw StatusError(InvalidArgument, "CleanPose GGUF tensor read failed");
    ggml_backend_tensor_set(tensor, bytes.data(), 0, size);
  }
}

ggml_tensor* CleanPoseModel::Impl::buildGraph() {
  constexpr int maxNodes = 4096;
  ctx.reset(ggml_init(
      {ggml_tensor_overhead() * (maxNodes + 4) +
           ggml_graph_overhead_custom(maxNodes, false),
       nullptr,
       true}));
  if (!ctx)
    throw StatusError(
        InternalError, "CleanPose graph context allocation failed");
  auto* g = ctx.get();
  graph = ggml_new_graph_custom(g, maxNodes, false);
  rgb = ggml_new_tensor_3d(g, GGML_TYPE_F32, IMAGE_SIDE, IMAGE_SIDE, 3);
  points = ggml_new_tensor_2d(g, GGML_TYPE_F32, 3, POINT_COUNT);
  auto* position = ggml_new_tensor_2d(
      g, GGML_TYPE_F32, EMBED_WIDTH, 1 + PATCH_GRID * PATCH_GRID);
  tapIndices = ggml_new_tensor_1d(g, GGML_TYPE_I32, 4 * POINT_COUNT);
  tapWeights = ggml_new_tensor_3d(g, GGML_TYPE_F32, 1, POINT_COUNT, 4);
  bank = ggml_new_tensor_1d(g, GGML_TYPE_I32, BANK_SAMPLE_COUNT);
  rows = ggml_new_tensor_1d(g, GGML_TYPE_I32, CATEGORY_ROWS);
  for (auto* tensor :
       {rgb, points, position, tapIndices, tapWeights, bank, rows}) {
    ggml_set_input(tensor);
    ggml_set_output(tensor);
  }
  auto* center = ggml_mean(g, ggml_cont(g, ggml_transpose(g, points)));
  center = ggml_reshape_1d(g, center, 3);
  auto* centered = ggml_sub(g, points, center);
  auto* colors =
      buildRgbFeatures(g, model.get(), rgb, position, tapIndices, tapWeights);
  auto* geometry = buildPointFeatures(g, model.get(), centered);
  output =
      buildPose(g, model.get(), centered, center, colors, geometry, bank, rows);
  for (auto* tensor :
       {output.rotation,
        output.translation,
        output.size,
        output.keypoints,
        output.nocs}) {
    ggml_set_output(tensor);
    ggml_build_forward_expand(graph, tensor);
  }
  const auto device = backends.device();
  for (int i = 0; i < ggml_graph_n_nodes(graph); ++i) {
    const auto* node = ggml_graph_node(graph, i);
    if (!ggml_backend_supports_op(device, node))
      throw StatusError(
          InvalidArgument,
          std::string("CleanPose backend cannot execute ") +
              ggml_op_desc(node));
  }
  return position;
}

void CleanPoseModel::Impl::load(const std::string& path) {
  loadWeights(path);
  auto* position = buildGraph();
  allocator.reset(ggml_gallocr_new(
      ggml_backend_get_default_buffer_type(backends.device())));
  if (!allocator || !ggml_gallocr_alloc_graph(allocator.get(), graph))
    throw StatusError(InternalError, "CleanPose graph allocation failed");
  computeBytes = allocatedCtxBytes(ctx.get());
  const auto* table = ggml_get_tensor(model.get(), "rgb.pos_embed");
  std::vector<float> stored(ggml_nelements(table));
  ggml_backend_tensor_get(table, stored.data(), 0, ggml_nbytes(table));
  const auto interpolated =
      bridgedepth::interpolatePosEmbed(stored, 37, PATCH_GRID, PATCH_GRID);
  writeTensor(position, std::span<const float>(interpolated));
}

MeasuredBuffers CleanPoseModel::Impl::measure(const std::string& path) {
  const size_t readBytes = declareWeights(path).maxTensorBytes;
  const auto device = backends.device();
  const auto type = ggml_backend_get_default_buffer_type(device);
  MeasuredBuffers result;
  result.deviceName = deviceName(device);
  result.deviceIsCpu = device == backends.cpu();
  result.buffers.weightBytes = ctxBufferBytes(model.get(), device);
  const auto emptyWeights = placeOnEmptyWeightBuffers(model.get(), device);
  const auto* position = buildGraph();
  const std::unique_ptr<ggml_gallocr, decltype(&ggml_gallocr_free)> sizing{
      ggml_gallocr_new(type), ggml_gallocr_free};
  if (!sizing)
    throw StatusError(InternalError, "CleanPose graph measurement failed");
  size_t graphBytes = 0;
  ggml_gallocr_reserve_n_size(
      sizing.get(), graph, nullptr, nullptr, &graphBytes);
  result.buffers.deviceComputeBytes =
      ggml_backend_buft_get_buffer_alloc_size(type, graphBytes);
  if (result.deviceIsCpu)
    result.buffers.cpuWorkBytes =
        ggml_backend_graph_get_work_size(device, graph);

  // Graph and weight metadata persist. Weight reads, position resizing and
  // inference each have their own temporary storage.
  const size_t positionBytes =
      ggml_nbytes(ggml_get_tensor(model.get(), "rgb.pos_embed")) +
      ggml_nbytes(position);
  const size_t inputBytes = ggml_nbytes(rgb) + ggml_nbytes(points) +
                            POINT_COUNT * sizeof(int32_t) + ggml_nbytes(bank);
  size_t outputBytes = 0;
  for (const auto* tensor :
       {output.rotation,
        output.translation,
        output.size,
        output.keypoints,
        output.nocs})
    outputBytes += ggml_nbytes(tensor);
  const size_t jobBytes =
      inputBytes + std::max(
                       ggml_nbytes(tapIndices) + ggml_nbytes(tapWeights) +
                           ggml_nbytes(rows) + ggml_nbytes(bank) + outputBytes,
                       2 * outputBytes);
  result.hostStagingBytes = ggml_get_mem_size(model.get()) +
                            ggml_get_mem_size(ctx.get()) +
                            std::max({readBytes, positionBytes, jobBytes});
  return result;
}

PoseOutput CleanPoseModel::Impl::infer(const PoseInput& input) {
  auto finite = [](const std::vector<float>& values) {
    return std::all_of(
        values.begin(), values.end(), [](float x) { return std::isfinite(x); });
  };
  check(
      input.rgb.size() == 3 * IMAGE_SIDE * IMAGE_SIDE && finite(input.rgb),
      "expected 224x224 normalized RGB");
  check(
      input.points.size() == 3 * POINT_COUNT && finite(input.points),
      "expected 1024 finite XYZ points");
  check(input.pixels.size() == POINT_COUNT, "expected 1024 RGB pixel indices");
  check(
      input.category >= 0 && input.category < categoryCount,
      "category is out of range");

  std::array<int32_t, BANK_SAMPLE_COUNT> bankRows;
  if (input.bankIndices.empty()) {
    std::array<int32_t, 100> candidates;
    std::iota(candidates.begin(), candidates.begin() + bankVectors, 0);
    std::shuffle(candidates.begin(), candidates.begin() + bankVectors, random);
    std::copy_n(candidates.begin(), BANK_SAMPLE_COUNT, bankRows.begin());
  } else {
    check(
        input.bankIndices.size() == BANK_SAMPLE_COUNT,
        "expected 12 feature-bank indices");
    std::array<bool, 100> seen{};
    for (size_t i = 0; i < bankRows.size(); ++i) {
      const auto index = input.bankIndices[i];
      check(
          index >= 0 && index < bankVectors && !seen[index],
          "invalid or repeated feature-bank index");
      seen[index] = true;
      bankRows[i] = index;
    }
  }
  for (auto& index : bankRows)
    index += input.category * bankVectors;
  std::array<int32_t, CATEGORY_ROWS> nocsRows;
  std::iota(nocsRows.begin(), nocsRows.end(), input.category * CATEGORY_ROWS);

  std::array<int32_t, 4 * POINT_COUNT> indices;
  std::array<float, 4 * POINT_COUNT> alphas;
  try {
    rgbTaps(input.pixels.data(), indices.data(), alphas.data());
  } catch (const std::invalid_argument& error) {
    throw StatusError(InvalidArgument, error.what());
  }
  writeTensor(rgb, std::span<const float>(input.rgb));
  writeTensor(points, std::span<const float>(input.points));
  writeTensor(tapIndices, std::span<const int32_t>(indices));
  writeTensor(tapWeights, std::span<const float>(alphas));
  writeTensor(bank, std::span<const int32_t>(bankRows));
  writeTensor(rows, std::span<const int32_t>(nocsRows));
  if (ggml_backend_graph_compute(backends.device(), graph) !=
      GGML_STATUS_SUCCESS)
    throw StatusError(InternalError, "CleanPose graph failed");
  return {
      readOutput(output.rotation),
      readOutput(output.translation),
      readOutput(output.size),
      readOutput(output.keypoints),
      readOutput(output.nocs)};
}

CleanPoseModel::CleanPoseModel(Config config) : config_(std::move(config)) {}
CleanPoseModel::~CleanPoseModel() = default;

MeasuredBuffers CleanPoseModel::measure(const Config& config) {
  Impl state(config);
  return state.measure(config.modelPath);
}

void CleanPoseModel::load() {
  std::scoped_lock lock(mutex_);
  if (impl_)
    return;
  auto next = std::make_unique<Impl>(config_);
  next->load(config_.modelPath);
  impl_ = std::move(next);
}

std::string CleanPoseModel::getName() const { return "cleanpose-ggml"; }

std::any CleanPoseModel::process(const std::any& input) {
  std::scoped_lock lock(mutex_);
  const auto* object = std::any_cast<PoseInput>(&input);
  check(object != nullptr, "expected a pose input");
  if (!impl_)
    throw StatusError(InternalError, "CleanPose is not loaded");
  const auto start = std::chrono::steady_clock::now();
  auto result = impl_->infer(*object);
  lastInferenceMs_ = std::chrono::duration<double, std::milli>(
                         std::chrono::steady_clock::now() - start)
                         .count();
  return std::any(std::move(result));
}

BufferFootprint CleanPoseModel::allocatedBuffers() const {
  std::scoped_lock lock(mutex_);
  if (!impl_)
    throw StatusError(InternalError, "CleanPose is not loaded");
  return {
      allocatedCtxBytes(impl_->model.get()),
      allocatedCtxBytes(impl_->ctx.get()),
      0,
      ggml_backend_get_work_size(impl_->backends.device())};
}

qvac_lib_inference_addon_cpp::RuntimeStats
CleanPoseModel::runtimeStats() const {
  std::scoped_lock lock(mutex_);
  qvac_lib_inference_addon_cpp::RuntimeStats stats{
      {"total_time_ms", lastInferenceMs_}};
  if (impl_) {
    stats.emplace_back("cpu_fallback_nodes", int64_t{0});
    stats.emplace_back(
        "backend_id",
        static_cast<int64_t>(
            backendId(ggml_backend_name(impl_->backends.device()))));
    stats.emplace_back(
        "weight_bytes",
        static_cast<int64_t>(
            ggml_backend_buffer_get_size(impl_->weightBuffer.get())));
    stats.emplace_back(
        "compute_bytes", static_cast<int64_t>(impl_->computeBytes));
  }
  return stats;
}

} // namespace classification_ggml::cleanpose
