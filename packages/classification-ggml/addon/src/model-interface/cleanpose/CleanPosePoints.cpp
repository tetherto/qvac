#include "CleanPosePoints.hpp"

#include <array>
#include <stdexcept>
#include <string>

namespace classification_ggml::cleanpose {
namespace {

using Tensor = ggml_tensor;

struct PointGraph {
  ggml_context* ctx;
  ggml_context* weights;

  Tensor* weight(const std::string& name) const {
    auto* tensor = ggml_get_tensor(weights, name.c_str());
    if (!tensor)
      throw std::invalid_argument("Missing CleanPose tensor " + name);
    return tensor;
  }

  Tensor* distances(Tensor* points, Tensor* centers) const {
    const int64_t n = points->ne[1];
    const int64_t m = centers->ne[1];
    auto* allPoints = ggml_repeat_4d(ctx, points, 3, n, m, 1);
    auto* query = ggml_reshape_3d(ctx, centers, 3, 1, m);
    auto* delta = ggml_sub(ctx, allPoints, query);
    return ggml_reshape_2d(ctx, ggml_sum_rows(ctx, ggml_sqr(ctx, delta)), n, m);
  }

  Tensor* rowValues(Tensor* values, Tensor* indices) const {
    values = ggml_reshape_3d(ctx, values, 1, values->ne[0], values->ne[1]);
    return ggml_reshape_2d(
        ctx,
        ggml_get_rows(ctx, values, indices),
        indices->ne[0],
        indices->ne[1]);
  }

  Tensor* gather(Tensor* values, Tensor* indices) const {
    const int64_t samples = indices->ne[0];
    const int64_t centers = indices->ne[1];
    indices = ggml_reshape_1d(ctx, ggml_cont(ctx, indices), samples * centers);
    auto* selected = ggml_get_rows(ctx, values, indices);
    return ggml_reshape_3d(ctx, selected, values->ne[0], samples, centers);
  }

  Tensor* batchNorm(Tensor* x, const std::string& prefix) const {
    auto* mean = weight(prefix + "running_mean");
    auto* variance = weight(prefix + "running_var");
    auto* scale = weight(prefix + "weight");
    auto* bias = weight(prefix + "bias");
    scale = ggml_div(
        ctx, scale, ggml_sqrt(ctx, ggml_scale_bias(ctx, variance, 1, 1e-5f)));
    bias = ggml_sub(ctx, bias, ggml_mul(ctx, mean, scale));
    return ggml_add(ctx, ggml_mul(ctx, x, scale), bias);
  }

  Tensor* mlp(Tensor* x, const std::string& prefix, int count) const {
    const int64_t samples = x->ne[1];
    const int64_t centers = x->ne[2];
    x = ggml_reshape_2d(ctx, x, x->ne[0], samples * centers);
    for (int layer = 0; layer < count; ++layer) {
      const auto name = prefix + "layer" + std::to_string(layer) + ".";
      auto* conv = weight(name + "conv.weight");
      conv = ggml_reshape_2d(ctx, conv, conv->ne[2], conv->ne[3]);
      x = ggml_relu(
          ctx, batchNorm(ggml_mul_mat(ctx, conv, x), name + "normlayer.bn."));
    }
    return ggml_reshape_3d(ctx, x, x->ne[0], samples, centers);
  }

  Tensor* ballGroups(
      Tensor* squared, Tensor* inputIndex, float radius, int samples) const {
    auto* inRadius =
        ggml_step(ctx, ggml_scale_bias(ctx, squared, -1, radius * radius));
    const float points = static_cast<float>(squared->ne[0]);
    auto* priority =
        ggml_sub(ctx, ggml_scale(ctx, inRadius, points), inputIndex);
    auto* selected = ggml_argsort_top_k(ctx, priority, samples);
    auto* mask = rowValues(inRadius, selected);
    auto* numeric = ggml_cast(ctx, ggml_cont(ctx, selected), GGML_TYPE_F32);
    auto* first =
        ggml_view_2d(ctx, numeric, 1, numeric->ne[1], numeric->nb[1], 0);
    numeric = ggml_add(
        ctx,
        ggml_mul(ctx, numeric, mask),
        ggml_mul(ctx, ggml_scale_bias(ctx, mask, -1, 1), first));
    return ggml_cast(ctx, numeric, GGML_TYPE_I32);
  }

  Tensor* maxGroup(Tensor* x) const {
    const int width = static_cast<int>(x->ne[1]);
    auto* spatial = ggml_cont(ctx, ggml_permute(ctx, x, 2, 0, 1, 3));
    auto* pooled =
        ggml_pool_2d(ctx, spatial, GGML_OP_POOL_MAX, width, 1, width, 1, 0, 0);
    pooled = ggml_reshape_2d(ctx, pooled, pooled->ne[1], pooled->ne[2]);
    return ggml_cont(ctx, ggml_transpose(ctx, pooled));
  }

  Tensor* abstraction(
      Tensor* points, Tensor* features, Tensor* centers, int level) const {
    const auto name = "point.SA_modules." + std::to_string(level) + ".mlps.";
    constexpr std::array<float, 5> radii = {0.01f, 0.02f, 0.04f, 0.08f, 0.16f};
    auto* d2 = distances(points, centers);
    auto* inputIndex =
        ggml_arange(ctx, 0, static_cast<float>(points->ne[1]), 1);
    auto* centroid = ggml_reshape_3d(ctx, centers, 3, 1, centers->ne[1]);
    auto* first = ballGroups(d2, inputIndex, radii[level], 16);
    auto* second = ballGroups(d2, inputIndex, radii[level + 1], 32);
    auto encode = [&](Tensor* indices, const std::string& branch) {
      auto* x = ggml_sub(ctx, gather(points, indices), centroid);
      if (features)
        x = ggml_concat(ctx, x, gather(features, indices), 0);
      return maxGroup(mlp(x, name + branch + ".", 3));
    };
    auto* small = encode(first, "0");
    auto* large = encode(second, "1");
    return ggml_concat(ctx, small, large, 0);
  }

  Tensor* interpolate(Tensor* squared, Tensor* knownFeatures) const {
    constexpr int neighborsCount = 3;
    const auto points = static_cast<float>(squared->ne[0]);
    auto* top =
        ggml_argsort_top_k(ctx, ggml_scale(ctx, squared, -1), neighborsCount);
    auto* thresholds = rowValues(squared, top);
    auto* score = ggml_neg(ctx, ggml_arange(ctx, 0, points, 1));
    // Count how many of the three best distances are strictly smaller.
    // Exact integer scores preserve the reference order within each tie.
    for (int i = 0; i < neighborsCount; ++i) {
      auto* threshold = ggml_view_2d(
          ctx,
          thresholds,
          1,
          thresholds->ne[1],
          thresholds->nb[1],
          i * sizeof(float));
      auto* worse = ggml_step(ctx, ggml_sub(ctx, squared, threshold));
      score = ggml_add(ctx, ggml_scale(ctx, worse, -points), score);
    }
    auto* nearest = ggml_argsort_top_k(ctx, score, neighborsCount);
    auto* distance = ggml_sqrt(ctx, rowValues(squared, nearest));
    auto* inverse = ggml_div(
        ctx,
        ggml_scale_bias(ctx, distance, 0, 1),
        ggml_scale_bias(ctx, distance, 1, 1e-8f));
    auto* normalized = ggml_div(ctx, inverse, ggml_sum_rows(ctx, inverse));
    auto* neighbors = gather(knownFeatures, nearest);
    normalized =
        ggml_reshape_3d(ctx, normalized, 1, neighborsCount, squared->ne[1]);
    auto* combined = ggml_mul(ctx, neighbors, normalized);
    combined = ggml_cont(ctx, ggml_permute(ctx, combined, 1, 0, 2, 3));
    combined = ggml_sum_rows(ctx, combined);
    return ggml_reshape_2d(ctx, combined, knownFeatures->ne[0], squared->ne[1]);
  }

  Tensor* propagate(
      Tensor* points, Tensor* known, Tensor* features, Tensor* knownFeatures,
      int level) const {
    auto* combined =
        interpolatePointFeatures(ctx, distances(known, points), knownFeatures);
    if (features)
      combined = ggml_concat(ctx, combined, features, 0);
    return mlp(
        combined, "point.FP_modules." + std::to_string(level) + ".mlp.", 2);
  }
};

} // namespace

ggml_tensor* interpolatePointFeatures(
    ggml_context* graph, ggml_tensor* squared, ggml_tensor* features) {
  return PointGraph{graph, nullptr}.interpolate(squared, features);
}

ggml_tensor* buildPointFeatures(
    ggml_context* ctx, ggml_context* weights, ggml_tensor* centered) {
  PointGraph graph{ctx, weights};
  std::array<Tensor*, 5> coords = {centered};
  std::array<Tensor*, 5> features = {};
  for (int level = 0; level < 4; ++level) {
    auto* indices =
        ggml_farthest_point_sample(ctx, coords[level], 512 >> level, 0.001f);
    coords[level + 1] = ggml_get_rows(ctx, coords[level], indices);
    features[level + 1] = graph.abstraction(
        coords[level], features[level], coords[level + 1], level);
  }
  for (int level = 3; level >= 0; --level) {
    features[level] = graph.propagate(
        coords[level],
        coords[level + 1],
        features[level],
        features[level + 1],
        level);
  }
  return features[0];
}

} // namespace classification_ggml::cleanpose
