#pragma once

#include <array>
#include <cstddef>
#include <memory>
#include <span>
#include <string>
#include <vector>

#include <ggml-backend.h>

#include "model-interface/ModelFootprint.hpp"

namespace classification_ggml::rtmdet {

inline constexpr int IMAGE_SIZE = 640;
inline constexpr int CLASS_COUNT = 80;
inline constexpr int MASK_CHANNELS = 8;
inline constexpr int MASK_SIDE = IMAGE_SIZE / 8;
inline constexpr int KERNEL_PARAMS = 169;
inline constexpr std::array<int, 3> STRIDES{8, 16, 32};

struct HeadOutput {
  std::vector<float> classes;
  std::vector<float> distances;
  std::vector<float> kernels;
};

struct GraphOutput {
  std::array<HeadOutput, 3> levels;
  std::vector<float> maskFeatures;
};

class RtmDetGraph {
public:
  RtmDetGraph(
      const std::string& path, ggml_backend_t device, ggml_backend_t cpu);
  ~RtmDetGraph();
  RtmDetGraph(const RtmDetGraph&) = delete;
  RtmDetGraph& operator=(const RtmDetGraph&) = delete;

  GraphOutput infer(std::span<const float> planar);
  [[nodiscard]] BufferFootprint
  allocatedBuffers(ggml_backend_t device, ggml_backend_t cpu) const;
  static MeasuredBuffers measure(
      const std::string& path, ggml_backend_t device, ggml_backend_t cpu,
      uint64_t inferenceBytes);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace classification_ggml::rtmdet
