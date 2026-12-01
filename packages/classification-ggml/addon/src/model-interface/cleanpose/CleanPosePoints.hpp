#pragma once

#include <ggml.h>

namespace classification_ggml::cleanpose {

// PointNet++ MSG encoder and feature propagation. Input is centered [3,1024].
ggml_tensor* buildPointFeatures(
    ggml_context* graph, ggml_context* weights, ggml_tensor* centered);

} // namespace classification_ggml::cleanpose
