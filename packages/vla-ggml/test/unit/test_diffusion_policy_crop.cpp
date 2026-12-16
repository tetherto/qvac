// Diffusion Policy center crop (dpCenterCropResize) vs torchvision
// CenterCrop + Resize(antialias=True) on synthetic images. Needs no model:
// the reference is test/unit/fixtures/dp-center-crop-reference.hpp, from
// scripts/generate_dp_center_crop_reference.py.
//
// Gate: max abs diff <= CROP_MAX_ABS (1e-6) on pixel values in [0, 1].

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "fixtures/dp-center-crop-reference.hpp"
#include "model-interface/diffusion_policy.hpp"

namespace {

using qvac_lib_infer_vla_ggml::DP_CROP_RATIO;
using qvac_lib_infer_vla_ggml::dpCenterCropResize;
using qvac_lib_infer_vla_ggml::dpCropOffset;
using qvac_lib_infer_vla_ggml::dpCropSide;

// The reference is torchvision in float64, which is the exact bilinear
// result; the port lerps in double and rounds once to float32, at most
// 6e-8 on values in [0, 1]. Measured max 6e-8. A crop one pixel off or a
// half-pixel shift moves outputs by about 1e-2.
constexpr double CROP_MAX_ABS = 1e-6;
constexpr int BYTE_VALUES = 256;
constexpr float UINT8_MAX_F = 255.0f;
// UMI's frame side and the crop it takes: int(224 * 0.95) = 212, centered at
// (224 - 212) / 2 = 6.
constexpr int UMI_SIDE = 224;
constexpr int UMI_CROP = 212;
constexpr int UMI_OFFSET = 6;

std::vector<float> syntheticImage(int side) {
  const size_t n =
      static_cast<size_t>(dp_crop_reference::CHANNELS) * side * side;
  std::vector<float> img(n);
  for (size_t i = 0; i < n; ++i) {
    const int64_t idx = static_cast<int64_t>(i);
    const int64_t level = (idx * dp_crop_reference::PIXEL_MUL +
                           idx / dp_crop_reference::PIXEL_DIV) %
                          BYTE_VALUES;
    img[i] = static_cast<float>(level) / UINT8_MAX_F;
  }
  return img;
}

TEST(DiffusionPolicyCrop, UmiFrameGeometry) {
  EXPECT_EQ(dpCropSide(UMI_SIDE, DP_CROP_RATIO), UMI_CROP);
  EXPECT_EQ(dpCropOffset(UMI_SIDE, UMI_CROP), UMI_OFFSET);
}

TEST(DiffusionPolicyCrop, MatchesTorchvision) {
  for (const auto& tc : dp_crop_reference::CASES) {
    SCOPED_TRACE("side " + std::to_string(tc.side));
    EXPECT_EQ(dpCropSide(tc.side, DP_CROP_RATIO), tc.cropSide);
    EXPECT_EQ(dpCropOffset(tc.side, tc.cropSide), tc.offset);

    const std::vector<float> img = syntheticImage(tc.side);
    std::vector<float> out(img.size());
    dpCenterCropResize(
        img.data(),
        dp_crop_reference::CHANNELS,
        tc.side,
        DP_CROP_RATIO,
        out.data());

    ASSERT_EQ(
        tc.values.size(),
        static_cast<size_t>(dp_crop_reference::CHANNELS) * tc.rows.size() *
            tc.cols.size());
    double maxAbs = 0.0;
    size_t k = 0;
    for (int c = 0; c < dp_crop_reference::CHANNELS; ++c) {
      for (const int y : tc.rows) {
        for (const int x : tc.cols) {
          const size_t at =
              (static_cast<size_t>(c) * tc.side + y) * tc.side + x;
          maxAbs = std::max(
              maxAbs, std::fabs(double(out[at]) - double(tc.values[k++])));
        }
      }
    }
    std::cout << "[dp-crop side " << tc.side << "] max abs " << maxAbs << "\n";
    EXPECT_LE(maxAbs, CROP_MAX_ABS);
  }
}

} // namespace
