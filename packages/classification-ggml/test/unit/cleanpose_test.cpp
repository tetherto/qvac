#include <array>
#include <stdexcept>

#include <gtest/gtest.h>

#include "model-interface/cleanpose/CleanPoseRgb.hpp"

namespace {

namespace cp = classification_ggml::cleanpose;

TEST(CleanPoseTest, BilinearTapsMatchClampedPixelCenters) {
  std::array<int, cp::pointCount> pixels{};
  pixels[1] = cp::imageSide * cp::imageSide - 1;
  pixels[2] = 7 * cp::imageSide + 7;
  std::array<int, 4 * cp::pointCount> indices{};
  std::array<float, 4 * cp::pointCount> weights{};
  cp::rgbTaps(pixels.data(), indices.data(), weights.data());
  EXPECT_EQ(indices[0], 0);
  EXPECT_FLOAT_EQ(weights[0], 1.0f);
  for (int plane = 0; plane < 4; ++plane)
    EXPECT_EQ(indices[1 + plane * cp::pointCount], 255);
  EXPECT_EQ(indices[2], 0);
  EXPECT_EQ(indices[2 + cp::pointCount], 1);
  EXPECT_EQ(indices[2 + 2 * cp::pointCount], 16);
  EXPECT_EQ(indices[2 + 3 * cp::pointCount], 17);
  float sum = 0;
  for (int plane = 0; plane < 4; ++plane)
    sum += weights[2 + plane * cp::pointCount];
  EXPECT_FLOAT_EQ(sum, 1.0f);
}

TEST(CleanPoseTest, RejectsInvalidPixelIndex) {
  std::array<int, cp::pointCount> pixels{};
  pixels.back() = cp::imageSide * cp::imageSide;
  std::array<int, 4 * cp::pointCount> indices{};
  std::array<float, 4 * cp::pointCount> weights{};
  EXPECT_THROW(
      cp::rgbTaps(pixels.data(), indices.data(), weights.data()),
      std::invalid_argument);
}

} // namespace
