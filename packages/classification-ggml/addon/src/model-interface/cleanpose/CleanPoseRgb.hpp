#pragma once

#include <ggml.h>

namespace classification_ggml::cleanpose {

inline constexpr int imageSide = 224;
inline constexpr int patchSide = 14;
inline constexpr int patchGrid = imageSide / patchSide;
inline constexpr int pointCount = 1024;
inline constexpr int embedWidth = 384;
inline constexpr int featureWidth = 128;

// RGB [224,224,3], position [384,257], and four bilinear taps per point.
ggml_tensor* buildRgbFeatures(
    ggml_context* graph, ggml_context* weights, ggml_tensor* rgb,
    ggml_tensor* position, ggml_tensor* tapIndices, ggml_tensor* tapWeights);

// Tap planes are contiguous. Each plane follows the order of the input pixels.
void rgbTaps(const int* pixels, int* indices, float* weights);

} // namespace classification_ggml::cleanpose
