#pragma once

#include <any>
#include <memory>
#include <mutex>
#include <string>

#include <inference-addon-cpp/ModelInterfaces.hpp>
#include <inference-addon-cpp/RuntimeStats.hpp>

#include "RtmDetMasks.hpp"
#include "model-interface/ImageInput.hpp"

namespace classification_ggml::rtmdet {

struct Config {
  std::string modelPath;
  std::string backendsDir;
  std::string backend;
  int threads;
};

struct SegmentationInput {
  ImageInput image;
  float scoreThreshold = 0.05F;
  uint32_t maxInstances = MAX_INSTANCES;
};

class RtmDetModel : public qvac_lib_inference_addon_cpp::model::IModel {
public:
  explicit RtmDetModel(Config config);
  ~RtmDetModel() override;

  void load();
  static MeasuredBuffers measure(
      const Config& config, uint32_t width, uint32_t height,
      uint32_t maxInstances);
  [[nodiscard]] BufferFootprint allocatedBuffers() const;
  [[nodiscard]] std::string getName() const override;
  std::any process(const std::any& input) override;
  [[nodiscard]] qvac_lib_inference_addon_cpp::RuntimeStats
  runtimeStats() const override;

private:
  struct Impl;
  Config config_;
  std::unique_ptr<Impl> impl_;
  mutable std::mutex mutex_;
  double lastInferenceMs_ = 0;
};

} // namespace classification_ggml::rtmdet
