#include "WorldGround3DModel.hpp"

#include <algorithm>
#include <chrono>
#include <span>
#include <utility>
#include <vector>

#include <inference-addon-cpp/Errors.hpp>
#include <stb_image.h>

#include "WorldGround3DBackbone.hpp"
#include "WorldGround3DCanvas.hpp"
#include "WorldGround3DHead.hpp"
#include "WorldGround3DHeadGraph.hpp"
#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ImagePreprocessor.hpp"

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

[[noreturn]] void invalid(const std::string& detail) {
  throw StatusError(InvalidArgument, std::string(MODEL_NAME) + " " + detail);
}

struct SourceImage {
  std::vector<uint8_t> rgb;
  uint32_t width = 0;
  uint32_t height = 0;
};

void checkPixels(uint64_t width, uint64_t height) {
  if (width == 0 || height == 0 || width * height > MAX_IMAGE_PIXELS)
    invalid(
        "images must have between 1 and " + std::to_string(MAX_IMAGE_PIXELS) +
        " pixels");
}

SourceImage decodeImage(const ImageInput& input) {
  const std::span<const uint8_t> data(input.data);
  if (data.empty())
    invalid("image buffer is empty");
  SourceImage image;
  if (input.rawRgb) {
    const auto& dims = *input.rawRgb;
    checkPixels(dims.width, dims.height);
    preprocess::validateRawRgb(data, dims.width, dims.height, dims.channels);
    image.rgb.assign(data.begin(), data.end());
    image.width = dims.width;
    image.height = dims.height;
    return image;
  }
  // The header first, so an oversized image is rejected before decoding.
  int width = 0;
  int height = 0;
  int channels = 0;
  if (!preprocess::isEncodedImage(data) || !stbi_info_from_memory(
                                               data.data(),
                                               static_cast<int>(data.size()),
                                               &width,
                                               &height,
                                               &channels))
    invalid("expects JPEG/PNG, or raw RGB with its dimensions");
  checkPixels(
      static_cast<uint64_t>(std::max(width, 0)),
      static_cast<uint64_t>(std::max(height, 0)));
  image.rgb = preprocess::decodeToRgb(data, image.width, image.height);
  return image;
}

} // namespace

struct WorldGround3DModel::Impl {
  Impl(const Config& config, const HeadFile& file)
      : backends(
            config.backend, config.backendsDir, config.threads, MODEL_NAME,
            GgmlBackends::OpenClPolicy::Disallow),
        head(file, backends.device()),
        backbone(
            config.textModelPath, config.mmprojPath, file.config(),
            ggml_backend_get_device(backends.device()), config.threads),
        headConfig(file.config()),
        graph(head, headConfig, backends.device(), backends.cpu()) {}

  DetectOutput detect(const DetectInput& input, const CancelCheck& cancelled) {
    const auto stopIfCancelled = [&] {
      if (cancelled())
        throwCancelled();
    };
    // Every argument check runs before the image is decoded.
    DecodeOptions options{headConfig.scoreThreshold, headConfig.topK};
    if (input.scoreThreshold) {
      if (!(*input.scoreThreshold >= 0.0F && *input.scoreThreshold <= 1.0F))
        invalid("scoreThreshold must be between 0 and 1");
      options.scoreThreshold = *input.scoreThreshold;
    }
    if (input.topK) {
      if (*input.topK == 0 || *input.topK > headConfig.queries)
        invalid(
            "topK must be an integer from 1 to " +
            std::to_string(headConfig.queries));
      options.topK = *input.topK;
    }
    std::optional<Intrinsics> sourceK;
    if (input.intrinsics)
      sourceK = checkIntrinsics(*input.intrinsics);

    stopIfCancelled();
    const SourceImage source = decodeImage(input.image);
    const auto transform = canvasTransform(
        source.width,
        source.height,
        headConfig.canvasWidth,
        headConfig.canvasHeight);
    std::optional<Intrinsics> canvasK;
    if (sourceK)
      canvasK = canvasIntrinsics(*sourceK, transform);
    const PreparedQuery query =
        prepareQuery(input.query, transform, headConfig);

    const auto prompt = backbone.tokenize(
        makeCanvas(source.rgb, transform, headConfig.padRgb), query.promptText);
    const BackboneOutput hidden = backbone.run(prompt, cancelled);
    lastTokens = hidden.tokens;
    lastReusedImage = hidden.reusedImage;
    stopIfCancelled();
    const HeadOutput output = graph.run(
        {hidden.hidden, hidden.tokens, hidden.imageStart, query.anchors});
    // A cancel that arrived while the head ran still rejects the job.
    stopIfCancelled();
    DetectOutput result;
    result.width = source.width;
    result.height = source.height;
    result.kind = query.kind;
    result.decoded = decode(
        output,
        transform,
        canvasK,
        query.kind == QueryKind::Visual,
        options,
        headConfig);
    return result;
  }

  GgmlBackends backends;
  HeadWeights head;
  Backbone backbone;
  HeadConfig headConfig;
  HeadGraph graph;
  uint32_t lastTokens = 0;
  bool lastReusedImage = false;
};

WorldGround3DModel::WorldGround3DModel(Config config)
    : config_(std::move(config)) {}
WorldGround3DModel::~WorldGround3DModel() = default;

namespace {

// ModelFootprint::hostStagingBytes for WorldGround3D.
uint64_t hostStagingBytes(
    const HeadConfig& head, const HeadWeights& weights,
    const BackboneFootprint& backbone, uint64_t sourceWidth,
    uint64_t sourceHeight) {
  constexpr uint64_t floatBytes = sizeof(float);
  const uint64_t sourcePixels = sourceWidth * sourceHeight;
  const uint64_t tokenWidth =
      head.layerInpIds.size() * static_cast<uint64_t>(head.hiddenSize);
  const uint64_t canvas =
      static_cast<uint64_t>(head.canvasWidth) * head.canvasHeight * 3;
  const uint64_t encoding = head.pointEncodingWidth();

  const uint64_t keptImage = Backbone::keptImageBound(head, backbone);
  // HeadGraph's learned references and their encoding, and the image
  // tokens' position encoding.
  const uint64_t tables =
      (static_cast<uint64_t>(head.queries) * (2 + encoding) +
       static_cast<uint64_t>(head.imageTokens) * head.width) *
      floatBytes;
  const uint64_t betweenJobs = backbone.outputBytes +
                               backbone.visionOutputBytes + keptImage + tables +
                               ggml_get_mem_size(weights.context());

  const uint64_t queries = std::max(head.queries, head.maxVisualPrompts);
  // Per query: its point encoding and reference, then the targetness logit,
  // the 4 box and the 12 regression outputs.
  const uint64_t queryBytes =
      queries * (encoding + 2 + 1 + 4 + 12) * floatBytes;
  // The image copied from JS stays for the whole job. Next to it, the larger
  // of decoding it and what follows the decode: its RGB, the canvases, the
  // prompt and the head.
  const uint64_t afterDecode = sourcePixels * 3 + 3 * canvas +
                               canvas * floatBytes +
                               static_cast<uint64_t>(CONTEXT_TOKENS) *
                                   (tokenWidth + head.width) * floatBytes +
                               queryBytes + head.hiddenSize * floatBytes +
                               HeadGraph::graphMetadataBytes();
  const uint64_t job =
      INPUT_BYTES_PER_PIXEL * sourcePixels +
      std::max(decodePeakBytes(sourceWidth, sourceHeight), afterDecode);
  return betweenJobs + std::max(job, weights.largestTensorBytes());
}

} // namespace

ModelFootprint WorldGround3DModel::measure(
    const Config& config, uint32_t width, uint32_t height) {
  if (config.textModelPath.empty() || config.mmprojPath.empty())
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) +
            " needs textModelPath and mmprojPath next to the head path");
  checkPixels(width, height);
  const HeadFile file(config.modelPath);
  const HeadConfig& head = file.config();
  checkCompanionFiles(config.textModelPath, config.mmprojPath, head);
  const GgmlBackends backends(
      config.backend,
      config.backendsDir,
      config.threads,
      MODEL_NAME,
      GgmlBackends::OpenClPolicy::Disallow);
  const HeadWeights weights(
      file, backends.device(), HeadWeights::MeasureOnly{});
  const BufferFootprint headBuffers = HeadGraph::measure(
      weights, head, backends.device(), backends.cpu(), CONTEXT_TOKENS);
  const BackboneFootprint backbone = Backbone::measure(
      config.textModelPath,
      config.mmprojPath,
      head,
      ggml_backend_get_device(backends.device()),
      config.threads);

  ModelFootprint result;
  result.kind = ModelKind::WorldGround3D;
  result.deviceName = deviceName(backends.device());
  result.deviceIsCpu = backends.device() == backends.cpu();
  // Backbone device fields are 0 on a CPU load, and the head scheduler's one
  // buffer is then its device buffer.
  const BackboneBuffers& text = backbone.text;
  const BackboneBuffers& vision = backbone.vision;
  if (result.deviceIsCpu) {
    result.hostWeightBytes = weights.bytes();
    result.hostComputeBytes = headBuffers.deviceComputeBytes;
  } else {
    result.deviceWeightBytes =
        weights.bytes() + text.deviceWeightBytes + vision.deviceWeightBytes;
    result.deviceComputeBytes = headBuffers.deviceComputeBytes +
                                text.deviceComputeBytes +
                                vision.deviceComputeBytes;
    result.deviceContextBytes = text.deviceContextBytes;
    result.hostComputeBytes = headBuffers.cpuComputeBytes;
  }
  result.hostWeightBytes += text.hostWeightBytes + vision.hostWeightBytes;
  result.hostComputeBytes += text.hostComputeBytes + vision.hostComputeBytes;
  result.hostContextBytes = text.hostContextBytes;
  result.hostWorkBytes = headBuffers.cpuWorkBytes;
  result.hostStagingBytes =
      hostStagingBytes(head, weights, backbone, width, height);
  return result;
}

void WorldGround3DModel::load() {
  std::scoped_lock lock(mutex_);
  if (impl_)
    return;
  if (config_.textModelPath.empty() || config_.mmprojPath.empty())
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) +
            " needs textModelPath and mmprojPath next to the head path");
  // Every check that reads metadata only runs before any weight is loaded.
  const HeadFile file(config_.modelPath);
  checkCompanionFiles(config_.textModelPath, config_.mmprojPath, file.config());
  impl_ = std::make_unique<Impl>(config_, file);
}

HeadConfig WorldGround3DModel::headConfig() const {
  std::scoped_lock lock(mutex_);
  if (!impl_)
    throw StatusError(
        InternalError, std::string(MODEL_NAME) + " is not loaded");
  return impl_->headConfig;
}

std::string WorldGround3DModel::getName() const { return "worldground3d-2b"; }

void WorldGround3DModel::claim(Mode mode) {
  Mode current = Mode::Unset;
  if (mode_.compare_exchange_strong(current, mode) || current == mode)
    return;
  throw StatusError(
      InternalError,
      std::string(MODEL_NAME) +
          (current == Mode::Scheduled
               ? " is run by a job scheduler: call process(input, id)"
               : " is run by process(input) calls, not by a job scheduler"));
}

std::any WorldGround3DModel::process(const std::any& input) {
  claim(Mode::Direct);
  return run(input, ++directJobs_);
}

void WorldGround3DModel::jobStarting(qvac_lib_inference_addon_cpp::JobId id) {
  claim(Mode::Scheduled);
  running_.store(id);
}

std::any WorldGround3DModel::process(
    const std::any& input, qvac_lib_inference_addon_cpp::JobId id) {
  claim(Mode::Scheduled);
  return run(input, id);
}

std::any WorldGround3DModel::run(const std::any& input, uint64_t id) {
  std::scoped_lock lock(mutex_);
  // jobStarting(id) already stored it for a scheduler job; process(input)
  // stores it here. Cleared on every exit, before the lock is released.
  running_.store(id);
  struct Finished {
    std::atomic<uint64_t>& running;
    ~Finished() { running.store(0); }
  } finished{running_};
  const CancelCheck cancelled = [this, id] { return cancelled_.load() == id; };
  // Cancelled after jobStarting(id), before this call started.
  if (cancelled())
    throwCancelled();
  const auto* job = std::any_cast<DetectInput>(&input);
  if (!job)
    throw StatusError(
        InvalidArgument, std::string("Invalid ") + MODEL_NAME + " input");
  if (!impl_)
    throw StatusError(
        InternalError, std::string(MODEL_NAME) + " is not loaded");
  const auto start = std::chrono::steady_clock::now();
  auto output = impl_->detect(*job, cancelled);
  lastInferenceMs_ = std::chrono::duration<double, std::milli>(
                         std::chrono::steady_clock::now() - start)
                         .count();
  return std::any(std::move(output));
}

void WorldGround3DModel::cancel() const {
  // Pinned to the job running now: if it ends before the store, the next
  // job has another id and is not cancelled.
  if (const uint64_t id = running_.load(); id != 0)
    cancelled_.store(id);
}

void WorldGround3DModel::cancelById(
    qvac_lib_inference_addon_cpp::JobId id) const {
  if (id != 0 && running_.load() == id)
    cancelled_.store(id);
}

qvac_lib_inference_addon_cpp::RuntimeStats
WorldGround3DModel::runtimeStats() const {
  std::scoped_lock lock(mutex_);
  qvac_lib_inference_addon_cpp::RuntimeStats stats{
      {"total_time_ms", lastInferenceMs_}};
  if (impl_) {
    stats.emplace_back(
        "backend_id",
        static_cast<int64_t>(
            backendId(ggml_backend_name(impl_->backends.device()))));
    stats.emplace_back(
        "head_weight_bytes", static_cast<int64_t>(impl_->head.bytes()));
    stats.emplace_back(
        "prompt_tokens", static_cast<int64_t>(impl_->lastTokens));
    stats.emplace_back(
        "image_reused", static_cast<int64_t>(impl_->lastReusedImage ? 1 : 0));
    stats.emplace_back(
        "kept_image_bytes",
        static_cast<int64_t>(impl_->backbone.keptImageBytes()));
  }
  return stats;
}

} // namespace classification_ggml::worldground3d
