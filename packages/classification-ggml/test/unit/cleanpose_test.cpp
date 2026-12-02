#include <array>
#include <stdexcept>

#include <gtest/gtest.h>

#include "model-interface/cleanpose/CleanPoseRgb.hpp"

namespace {

namespace cp = classification_ggml::cleanpose;

TEST(CleanPoseTest, BilinearTapsMatchClampedPixelCenters) {
  std::array<int, cp::POINT_COUNT> pixels{};
  pixels[1] = cp::IMAGE_SIDE * cp::IMAGE_SIDE - 1;
  pixels[2] = 7 * cp::IMAGE_SIDE + 7;
  std::array<int, 4 * cp::POINT_COUNT> indices{};
  std::array<float, 4 * cp::POINT_COUNT> weights{};
  cp::rgbTaps(pixels.data(), indices.data(), weights.data());
  EXPECT_EQ(indices[0], 0);
  EXPECT_FLOAT_EQ(weights[0], 1.0f);
  for (int plane = 0; plane < 4; ++plane)
    EXPECT_EQ(indices[1 + plane * cp::POINT_COUNT], 255);
  EXPECT_EQ(indices[2], 0);
  EXPECT_EQ(indices[2 + cp::POINT_COUNT], 1);
  EXPECT_EQ(indices[2 + 2 * cp::POINT_COUNT], 16);
  EXPECT_EQ(indices[2 + 3 * cp::POINT_COUNT], 17);
  float sum = 0;
  for (int plane = 0; plane < 4; ++plane)
    sum += weights[2 + plane * cp::POINT_COUNT];
  EXPECT_FLOAT_EQ(sum, 1.0f);
}

TEST(CleanPoseTest, RejectsInvalidPixelIndex) {
  std::array<int, cp::POINT_COUNT> pixels{};
  pixels.back() = cp::IMAGE_SIDE * cp::IMAGE_SIDE;
  std::array<int, 4 * cp::POINT_COUNT> indices{};
  std::array<float, 4 * cp::POINT_COUNT> weights{};
  EXPECT_THROW(
      cp::rgbTaps(pixels.data(), indices.data(), weights.data()),
      std::invalid_argument);
}

} // namespace
