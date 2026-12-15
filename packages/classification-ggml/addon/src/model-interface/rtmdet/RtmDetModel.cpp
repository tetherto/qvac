#include "RtmDetModel.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <span>
#include <utility>

#include <inference-addon-cpp/Errors.hpp>
#include <stb_image.h>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ImagePreprocessor.hpp"
#include "model-interface/bridgedepth/BridgeDepthModel.hpp"

namespace classification_ggml::rtmdet {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

struct PreparedInput {
  ImageGeometry geometry;
  std::vector<float> planar;
};

uint64_t
inferenceStagingBytes(const ImageGeometry& image, uint32_t maxInstances) {
  constexpr uint64_t rgbChannels = 3;
  constexpr uint64_t decodePeakBytesPerPixel = 16;
  constexpr uint64_t inputBytes =
      IMAGE_SIZE * IMAGE_SIZE * rgbChannels * sizeof(float);
  const uint64_t pixels = static_cast<uint64_t>(image.width) * image.height;
  const uint64_t rgbBytes = rgbChannels * pixels;
  const uint64_t resizedBytes = static_cast<uint64_t>(image.resizedWidth) *
                                image.resizedHeight * rgbChannels *
                                sizeof(float);
  const uint64_t resizeTaps = (image.resizedWidth + image.resizedHeight) *
                              (2 * sizeof(uint32_t) + sizeof(float));
  const uint64_t prepareBytes = std::max(
      pixels * decodePeakBytesPerPixel,
      rgbBytes + resizedBytes + std::max(resizeTaps, inputBytes));

  uint64_t outputValues = MASK_CHANNELS * MASK_SIDE * MASK_SIDE;
  for (const int stride : STRIDES) {
    const auto side = static_cast<uint64_t>(IMAGE_SIZE / stride);
    outputValues += side * side * (CLASS_COUNT + 4 + KERNEL_PARAMS);
  }
  const uint64_t maskBytes = packedMaskBytes(image);
  const uint64_t resultsBytes = maxInstances * (sizeof(Instance) + maskBytes);
  const uint64_t inferBytes = inputBytes + outputValues * sizeof(float) +
                              maskWorkspaceBytes(image) + resultsBytes;
  const uint64_t copyBytes =
      resultsBytes + maxInstances * (maskBytes + sizeof(Instance::box));
  return rgbBytes + std::max({prepareBytes, inferBytes, copyBytes});
}

PreparedInput prepare(const ImageInput& input) {
  std::span<const uint8_t> rgb(input.data);
  if (rgb.empty() || rgb.size() > MAX_ENCODED_BYTES)
    throw StatusError(
        InvalidArgument,
        "RTMDet-Ins-m image buffer exceeds the supported limits");
  std::vector<uint8_t> decoded;
  ImageGeometry geometry{};
  if (input.rawRgb) {
    geometry = inputGeometry(input.rawRgb->width, input.rawRgb->height);
    preprocess::validateRawRgb(
        rgb, geometry.width, geometry.height, input.rawRgb->channels);
  } else {
    int width = 0;
    int height = 0;
    int channels = 0;
    if (!preprocess::isEncodedImage(rgb) ||
        !stbi_info_from_memory(
            rgb.data(),
            static_cast<int>(rgb.size()),
            &width,
            &height,
            &channels) ||
        width <= 0 || height <= 0)
      throw StatusError(
          InvalidArgument,
          "RTMDet-Ins-m expects JPEG/PNG or raw RGB with dimensions");
    inputGeometry(static_cast<uint32_t>(width), static_cast<uint32_t>(height));
    uint32_t decodedWidth = 0;
    uint32_t decodedHeight = 0;
    decoded = preprocess::decodeToRgb(rgb, decodedWidth, decodedHeight);
    geometry = inputGeometry(decodedWidth, decodedHeight);
    rgb = decoded;
  }

  const auto resized = bridgedepth::resizeToPlanar(
      rgb,
      {geometry.width, geometry.height},
      {geometry.resizedWidth, geometry.resizedHeight});
  constexpr std::array<float, 3> mean{103.53F, 116.28F, 123.675F};
  constexpr std::array<float, 3> deviation{57.375F, 57.12F, 58.395F};
  constexpr size_t plane = IMAGE_SIZE * IMAGE_SIZE;
  const auto resizedPlane =
      static_cast<size_t>(geometry.resizedWidth) * geometry.resizedHeight;
  std::vector<float> planar(3 * plane);
  for (size_t channel = 0; channel < mean.size(); ++channel) {
    auto output = std::span(planar).subspan(channel * plane, plane);
    const auto source =
        std::span(resized).subspan((2 - channel) * resizedPlane, resizedPlane);
    std::ranges::fill(output, (114.F - mean[channel]) / deviation[channel]);
    for (size_t row = 0; row < geometry.resizedHeight; ++row) {
      for (size_t col = 0; col < geometry.resizedWidth; ++col) {
        output[row * IMAGE_SIZE + col] =
            (source[row * geometry.resizedWidth + col] - mean[channel]) /
            deviation[channel];
      }
    }
  }
  return {geometry, std::move(planar)};
}

} // namespace

struct RtmDetModel::Impl {
  explicit Impl(const Config& config)
      : backends(
            config.backend, config.backendsDir, config.threads, "RTMDet-Ins-m",
            GgmlBackends::OpenClPolicy::Disallow),
        graph(config.modelPath, backends.device(), backends.cpu()) {}

  GgmlBackends backends;
  RtmDetGraph graph;
};

RtmDetModel::RtmDetModel(Config config) : config_(std::move(config)) {}
RtmDetModel::~RtmDetModel() = default;

MeasuredBuffers RtmDetModel::measure(
    const Config& config, uint32_t width, uint32_t height,
    uint32_t maxInstances) {
  const auto image = inputGeometry(width, height);
  if (!maxInstances || maxInstances > MAX_INSTANCES)
    throw StatusError(
        InvalidArgument, "Invalid RTMDet-Ins-m inference options");
  GgmlBackends backends(
      config.backend,
      config.backendsDir,
      config.threads,
      "RTMDet-Ins-m",
      GgmlBackends::OpenClPolicy::Disallow);
  return RtmDetGraph::measure(
      config.modelPath,
      backends.device(),
      backends.cpu(),
      inferenceStagingBytes(image, maxInstances));
}

BufferFootprint RtmDetModel::allocatedBuffers() const {
  std::scoped_lock lock(mutex_);
  if (!impl_)
    throw StatusError(InternalError, "RTMDet-Ins-m is not loaded");
  return impl_->graph.allocatedBuffers(
      impl_->backends.device(), impl_->backends.cpu());
}

void RtmDetModel::load() {
  std::scoped_lock lock(mutex_);
  if (!impl_)
    impl_ = std::make_unique<Impl>(config_);
}

std::string RtmDetModel::getName() const { return "rtmdet-ins-m"; }

std::any RtmDetModel::process(const std::any& input) {
  std::scoped_lock lock(mutex_);
  const auto* job = std::any_cast<SegmentationInput>(&input);
  if (!job)
    throw StatusError(InvalidArgument, "Invalid RTMDet-Ins-m inference input");
  if (!impl_)
    throw StatusError(InternalError, "RTMDet-Ins-m is not loaded");
  const auto start = std::chrono::steady_clock::now();
  const auto prepared = prepare(job->image);
  auto output = decode(
      impl_->graph.infer(prepared.planar),
      prepared.geometry,
      job->scoreThreshold,
      job->maxInstances);
  lastInferenceMs_ = std::chrono::duration<double, std::milli>(
                         std::chrono::steady_clock::now() - start)
                         .count();
  return std::any(std::move(output));
}

qvac_lib_inference_addon_cpp::RuntimeStats RtmDetModel::runtimeStats() const {
  std::scoped_lock lock(mutex_);
  qvac_lib_inference_addon_cpp::RuntimeStats stats{
      {"total_time_ms", lastInferenceMs_}};
  if (impl_) {
    const auto buffers = impl_->graph.allocatedBuffers(
        impl_->backends.device(), impl_->backends.cpu());
    stats.emplace_back(
        "backend_id",
        static_cast<int64_t>(
            backendId(ggml_backend_name(impl_->backends.device()))));
    stats.emplace_back(
        "weight_bytes", static_cast<int64_t>(buffers.weightBytes));
    stats.emplace_back(
        "compute_bytes",
        static_cast<int64_t>(
            buffers.deviceComputeBytes + buffers.cpuComputeBytes));
  }
  return stats;
}

} // namespace classification_ggml::rtmdet
