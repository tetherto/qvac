#pragma once

#include <ggml.h>

namespace classification_ggml::cleanpose {

struct PoseTensors {
  ggml_tensor* rotation;
  ggml_tensor* translation;
  ggml_tensor* size;
  ggml_tensor* keypoints;
  ggml_tensor* nocs;
};

PoseTensors buildPose(
    ggml_context* graph, ggml_context* weights, ggml_tensor* centered,
    ggml_tensor* center, ggml_tensor* rgbFeatures, ggml_tensor* pointFeatures,
    ggml_tensor* bankIndices, ggml_tensor* categoryRows);

} // namespace classification_ggml::cleanpose
