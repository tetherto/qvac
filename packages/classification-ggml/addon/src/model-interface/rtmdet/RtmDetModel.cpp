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

PreparedInput prepare(const ImageInput& input) {
  std::span<const uint8_t> rgb(input.data);
  if (rgb.empty() || rgb.size() > 16 * MAX_PIXELS)
    throw StatusError(
        InvalidArgument, "RTMDet image buffer exceeds the supported limits");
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
          "RTMDet expects JPEG/PNG or raw RGB with dimensions");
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
            config.backend, config.backendsDir, config.threads, "RTMDet-Ins-m"),
        graph(config.modelPath, backends.device(), backends.cpu()) {}

  GgmlBackends backends;
  RtmDetGraph graph;
};

RtmDetModel::RtmDetModel(Config config) : config_(std::move(config)) {}
RtmDetModel::~RtmDetModel() = default;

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
    throw StatusError(InvalidArgument, "Invalid RTMDet inference input");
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
    stats.emplace_back(
        "backend_id",
        static_cast<int64_t>(
            backendId(ggml_backend_name(impl_->backends.device()))));
    stats.emplace_back(
        "weight_bytes", static_cast<int64_t>(impl_->graph.weightBytes()));
  }
  return stats;
}

} // namespace classification_ggml::rtmdet
