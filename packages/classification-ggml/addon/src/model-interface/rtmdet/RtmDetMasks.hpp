#pragma once

#include <array>
#include <cstdint>
#include <vector>

#include "RtmDetGraph.hpp"

namespace classification_ggml::rtmdet {

inline constexpr uint32_t MAX_SIDE = 4096;
inline constexpr uint32_t MAX_PIXELS = 1920 * 1080;
// Allow up to 16 encoded bytes per supported pixel for image data and metadata.
inline constexpr size_t MAX_ENCODED_BYTES = 16 * MAX_PIXELS;
inline constexpr uint32_t MAX_INSTANCES = 100;

struct ImageGeometry {
  uint32_t width;
  uint32_t height;
  uint32_t resizedWidth;
  uint32_t resizedHeight;
};

struct Instance {
  uint32_t classId;
  float score;
  std::array<float, 4> box;
  std::vector<uint8_t> mask;
};

struct SegmentationOutput {
  uint32_t width;
  uint32_t height;
  std::vector<Instance> instances;
};

ImageGeometry inputGeometry(uint32_t width, uint32_t height);
size_t packedMaskBytes(const ImageGeometry& image);
size_t maskWorkspaceBytes(const ImageGeometry& image);
SegmentationOutput decode(
    const GraphOutput& graph, const ImageGeometry& image, float scoreThreshold,
    uint32_t maxInstances);

} // namespace classification_ggml::rtmdet
