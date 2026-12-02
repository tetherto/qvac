#pragma once

#include <ggml.h>

namespace classification_ggml::cleanpose {

inline constexpr int IMAGE_SIDE = 224;
inline constexpr int PATCH_SIDE = 14;
inline constexpr int PATCH_GRID = IMAGE_SIDE / PATCH_SIDE;
inline constexpr int POINT_COUNT = 1024;
inline constexpr int EMBED_WIDTH = 384;
inline constexpr int FEATURE_WIDTH = 128;

// RGB [224,224,3], position [384,257], and four bilinear taps per point.
ggml_tensor* buildRgbFeatures(
    ggml_context* graph, ggml_context* weights, ggml_tensor* rgb,
    ggml_tensor* position, ggml_tensor* tapIndices, ggml_tensor* tapWeights);

// Tap planes are contiguous. Each plane follows the order of the input pixels.
void rgbTaps(const int* pixels, int* indices, float* weights);

} // namespace classification_ggml::cleanpose
