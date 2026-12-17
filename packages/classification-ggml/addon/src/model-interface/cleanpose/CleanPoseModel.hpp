#pragma once

#include <any>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include <inference-addon-cpp/ModelInterfaces.hpp>
#include <inference-addon-cpp/RuntimeStats.hpp>

#include "model-interface/ModelFootprint.hpp"

namespace classification_ggml::cleanpose {

inline constexpr int BANK_SAMPLE_COUNT = 12;
inline constexpr int64_t INFERENCE_TENSOR_COUNT = 691;
inline constexpr int64_t RECONSTRUCTION_TENSOR_COUNT = 16;

struct Config {
  std::string modelPath;
  std::string backendsDir;
  std::string backend;
  int threads;
};

struct PoseInput {
  std::vector<float> rgb;
  std::vector<float> points;
  std::vector<int32_t> pixels;
  std::vector<int32_t> bankIndices;
  int category;
};

struct PoseOutput {
  std::vector<float> rotation;
  std::vector<float> translation;
  std::vector<float> size;
  std::vector<float> keypoints;
  std::vector<float> nocs;
};

class CleanPoseModel : public qvac_lib_inference_addon_cpp::model::IModel {
public:
  explicit CleanPoseModel(Config config);
  ~CleanPoseModel() override;

  void load();
  [[nodiscard]] std::string getName() const override;
  std::any process(const std::any& input) override;
  [[nodiscard]] qvac_lib_inference_addon_cpp::RuntimeStats
  runtimeStats() const override;
  [[nodiscard]] BufferFootprint allocatedBuffers() const;

  static MeasuredBuffers measure(const Config& config);

private:
  struct Impl;
  Config config_;
  std::unique_ptr<Impl> impl_;
  mutable std::mutex mutex_;
  double lastInferenceMs_ = 0;
};

} // namespace classification_ggml::cleanpose
