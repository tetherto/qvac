#include "CleanPoseHead.hpp"

#include <algorithm>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string>

namespace classification_ggml::cleanpose {
namespace {

using Tensor = ggml_tensor;

struct PoseGraph {
  ggml_context* ctx;
  ggml_context* weights;

  Tensor* weight(const std::string& name) const {
    auto* tensor = ggml_get_tensor(weights, name.c_str());
    if (!tensor)
      throw std::invalid_argument("Missing CleanPose tensor " + name);
    return tensor;
  }

  Tensor* linear(Tensor* x, Tensor* w, Tensor* b) const {
    if (w->ne[0] == 1 && w->ne[2] > 1)
      w = ggml_reshape_2d(ctx, w, w->ne[1], w->ne[2]);
    const int64_t n = x->ne[1];
    const int64_t batch = x->ne[2];
    if (batch > 1)
      x = ggml_reshape_2d(ctx, x, x->ne[0], n * batch);
    auto* y = ggml_add(ctx, ggml_mul_mat(ctx, w, x), b);
    return batch == 1 ? y : ggml_reshape_3d(ctx, y, y->ne[0], n, batch);
  }

  Tensor* layer(Tensor* x, const std::string& p) const {
    return linear(x, weight(p + ".weight"), weight(p + ".bias"));
  }

  Tensor*
  mlp(Tensor* x, const std::string& p, std::initializer_list<int> stages,
      bool finalRelu = false) const {
    for (auto it = stages.begin(); it != stages.end(); ++it) {
      x = layer(x, p + "." + std::to_string(*it));
      if (it + 1 != stages.end() || finalRelu)
        x = ggml_relu(ctx, x);
    }
    return x;
  }

  Tensor* bn(Tensor* x, const std::string& p) const {
    auto* variance = ggml_sqrt(
        ctx, ggml_scale_bias(ctx, weight(p + ".running_var"), 1, 1e-5f));
    auto* scale = ggml_div(ctx, weight(p + ".weight"), variance);
    auto* bias = ggml_sub(
        ctx,
        weight(p + ".bias"),
        ggml_mul(ctx, weight(p + ".running_mean"), scale));
    return ggml_add(ctx, ggml_mul(ctx, x, scale), bias);
  }

  Tensor* ln(Tensor* x, const std::string& p) const {
    x = ggml_norm(ctx, x, 1e-5f);
    return ggml_add(
        ctx, ggml_mul(ctx, x, weight(p + ".weight")), weight(p + ".bias"));
  }

  Tensor* attention(Tensor* query, Tensor* source, const std::string& p) const {
    constexpr int heads = 4;
    constexpr int width = 64;
    const int64_t channels = query->ne[0];
    auto* w = weight(p + ".in_proj_weight");
    auto* b = weight(p + ".in_proj_bias");
    auto project = [&](Tensor* x, int part) {
      auto* rows = ggml_view_2d(
          ctx, w, channels, channels, w->nb[1], part * channels * w->nb[1]);
      auto* bias = ggml_view_1d(ctx, b, channels, part * channels * b->nb[0]);
      auto* y = linear(x, rows, bias);
      y = ggml_reshape_3d(ctx, y, width, heads, y->ne[1]);
      return ggml_cont(ctx, ggml_permute(ctx, y, 0, 2, 1, 3));
    };
    auto* q = project(query, 0);
    auto* k = project(source, 1);
    auto* v = project(source, 2);
    auto* prob =
        ggml_soft_max_ext(ctx, ggml_mul_mat(ctx, k, q), nullptr, 0.125f, 0);
    auto* value = weighted(v, prob);
    value = ggml_cont(ctx, ggml_permute(ctx, value, 0, 2, 1, 3));
    return layer(
        ggml_reshape_2d(ctx, value, channels, query->ne[1]), p + ".out_proj");
  }

  Tensor*
  attnLayers(Tensor* x, Tensor* source, const std::string& p, int depth) const {
    for (int i = 0; i < depth; ++i) {
      const auto name = p + ".layers." + std::to_string(i);
      if (source)
        x = ggml_add(
            ctx, x, attention(ln(x, name + ".norm1"), source, name + ".mha"));
      auto* self = ln(x, name + (source ? ".norm2" : ".norm1"));
      x = ggml_add(ctx, x, attention(self, self, name + ".self_attn"));
      auto* feedForward = ln(x, name + (source ? ".norm3" : ".norm2"));
      x = ggml_add(ctx, x, mlp(feedForward, name + ".ffn", {0, 3}));
    }
    return x;
  }

  Tensor* norm(Tensor* x) const {
    return ggml_sqrt(ctx, ggml_sum_rows(ctx, ggml_sqr(ctx, x)));
  }

  Tensor* unit(Tensor* x) const {
    auto* length =
        ggml_clamp(ctx, norm(x), 1e-8f, std::numeric_limits<float>::max());
    return ggml_div(ctx, x, length);
  }

  Tensor* weighted(Tensor* values, Tensor* scores) const {
    return ggml_mul_mat(
        ctx, ggml_cont(ctx, ggml_transpose(ctx, values)), scores);
  }

  Tensor* meanTokens(Tensor* x) const {
    auto* mean = ggml_mean(ctx, ggml_cont(ctx, ggml_transpose(ctx, x)));
    return ggml_reshape_2d(ctx, mean, x->ne[0], x->ne[2]);
  }

  Tensor* centeredOffsets(Tensor* points, Tensor* queries) const {
    auto* q = ggml_reshape_3d(ctx, queries, 3, 1, queries->ne[1]);
    q = ggml_repeat_4d(ctx, q, 3, points->ne[1], queries->ne[1], 1);
    return ggml_sub(ctx, q, points);
  }

  Tensor* gathered(Tensor* values, Tensor* indices) const {
    auto* flat =
        ggml_reshape_1d(ctx, ggml_cont(ctx, indices), ggml_nelements(indices));
    return ggml_reshape_3d(
        ctx,
        ggml_get_rows(ctx, values, flat),
        values->ne[0],
        indices->ne[0],
        indices->ne[1]);
  }

  Tensor* geometry(
      Tensor* x, Tensor* keypoints, Tensor* features, Tensor* points) const {
    const int64_t n = keypoints->ne[1];
    auto* d2 =
        ggml_sum_rows(ctx, ggml_sqr(ctx, centeredOffsets(points, keypoints)));
    d2 = ggml_reshape_2d(ctx, d2, points->ne[1], n);
    auto* neighbors = ggml_argsort_top_k(ctx, ggml_scale(ctx, d2, -1), 32);
    auto* keypointOffsets = centeredOffsets(keypoints, keypoints);

    for (int i = 0; i < 2; ++i) {
      const auto p = "geometry.layers." + std::to_string(i);
      const int count = i == 0 ? 16 : 32;
      auto* local = ggml_view_2d(ctx, neighbors, count, n, neighbors->nb[1], 0);
      auto* input = layer(x, p + ".fc_in.0");
      input = layer(ggml_relu(ctx, bn(input, p + ".fc_in.1")), p + ".fc_in.3");
      input = ggml_reshape_3d(ctx, input, input->ne[0], 1, n);

      auto* offsets = gathered(points, local);
      auto* query = ggml_reshape_3d(ctx, keypoints, 3, 1, n);
      query = ggml_repeat_4d(ctx, query, 3, count, n, 1);
      auto* relative =
          mlp(ggml_sub(ctx, query, offsets), p + ".fc_delta", {0, 2, 4});
      auto* values = ggml_concat(ctx, gathered(features, local), relative, 0);
      values = mlp(values, p + ".fc_delta_1", {0, 2});
      auto* similarity = ggml_mul_mat(ctx, unit(values), unit(input));
      similarity = ggml_soft_max_ext(ctx, similarity, nullptr, 0.2f, 0);
      auto* average =
          ggml_reshape_2d(ctx, weighted(values, similarity), values->ne[0], n);
      x = ggml_relu(ctx, ggml_add(ctx, average, x));

      auto* position = mlp(keypoints, p + ".fc_delta_abs", {0, 2, 4});
      auto* relativeMean =
          meanTokens(mlp(keypointOffsets, p + ".fc_delta_l", {0, 2, 4}));
      position = ggml_add(ctx, position, relativeMean);
      auto* global = ggml_repeat(ctx, meanTokens(x), x);
      auto* fused =
          ggml_concat(ctx, ggml_concat(ctx, x, global, 0), position, 0);
      fused = ggml_relu(
          ctx, bn(layer(fused, p + ".fuse_mlp.0"), p + ".fuse_mlp.1"));
      fused = ggml_relu(
          ctx, bn(layer(fused, p + ".fuse_mlp.3"), p + ".fuse_mlp.4"));
      x = ggml_relu(ctx, ggml_add(ctx, x, fused));
      x = ggml_relu(ctx, ggml_add(ctx, x, mlp(x, p + ".out_mlp", {0, 2})));
    }
    return x;
  }

  Tensor* frontdoor(Tensor* x, Tensor* bankIndices) const {
    auto* bank = weight("feature_bank");
    bank = ggml_reshape_2d(ctx, bank, bank->ne[0], bank->ne[1] * bank->ne[2]);
    bank = ggml_get_rows(ctx, bank, bankIndices);
    auto* local = attnLayers(
        layer(x, "frontdoor.mlp_local"),
        nullptr,
        "frontdoor.self_attn_layer",
        2);
    auto* global = attnLayers(
        layer(x, "frontdoor.mlp_global"),
        bank,
        "frontdoor.cross_attn_layer",
        4);
    auto* fused = ln(ggml_add(ctx, local, global), "frontdoor.ln");
    auto* gate = ggml_sigmoid(
        ctx,
        ggml_add(
            ctx,
            layer(fused, "frontdoor.aug_linear"),
            layer(x, "frontdoor.ori_linear")));
    return ggml_add(
        ctx,
        ggml_mul(ctx, fused, gate),
        ggml_mul(ctx, x, ggml_scale_bias(ctx, gate, -1, 1)));
  }

  Tensor* canonical(Tensor* x, Tensor* categoryRows) const {
    constexpr int bins = 64;
    const auto points = x->ne[1];
    x = ggml_relu(ctx, bn(layer(x, "nocs.nocs_mlp.0"), "nocs.nocs_mlp.1"));
    x = ggml_relu(ctx, bn(layer(x, "nocs.nocs_mlp.3"), "nocs.nocs_mlp.4"));
    x = bn(layer(x, "nocs.nocs_mlp.6"), "nocs.nocs_mlp.7");
    x = attnLayers(x, nullptr, "nocs.self_attn_layer", 2);
    x = mlp(x, "nocs.atten_mlp", {0, 2}, true);
    auto* w = weight("nocs.atten_mlp.4.weight");
    w = ggml_reshape_2d(ctx, w, w->ne[1], w->ne[2]);
    w = ggml_get_rows(ctx, w, categoryRows);
    auto* b = ggml_get_rows(
        ctx,
        ggml_reshape_2d(
            ctx,
            weight("nocs.atten_mlp.4.bias"),
            1,
            weight("nocs.atten_mlp.4.bias")->ne[0]),
        categoryRows);
    x = linear(x, w, ggml_reshape_1d(ctx, b, 3 * bins));
    x = ggml_reshape_2d(ctx, x, bins, 3 * points);
    x = ggml_soft_max(ctx, x);
    auto* centers = ggml_scale_bias(
        ctx, ggml_arange(ctx, 0, bins, 1), 1.0f / bins, -0.5f + 0.5f / bins);
    x = ggml_sum_rows(ctx, ggml_mul(ctx, x, centers));
    return ggml_reshape_2d(ctx, x, 3, points);
  }

  Tensor* cross(Tensor* a, Tensor* b) const {
    auto term = [&](int i, int j) {
      auto* av = ggml_view_1d(ctx, a, 1, i * a->nb[0]);
      auto* bv = ggml_view_1d(ctx, b, 1, j * b->nb[0]);
      return ggml_mul(ctx, av, bv);
    };
    auto axis = [&](int i, int j) {
      return ggml_sub(ctx, term(i, j), term(j, i));
    };
    return ggml_concat(
        ctx, ggml_concat(ctx, axis(1, 2), axis(2, 0), 0), axis(0, 1), 0);
  }

  Tensor* ortho6d(Tensor* x) const {
    auto* first = ggml_view_1d(ctx, x, 3, 0);
    auto* y = unit(ggml_view_1d(ctx, x, 3, 3 * x->nb[0]));
    auto* z = unit(cross(first, y));
    auto* joined = ggml_concat(ctx, ggml_concat(ctx, cross(y, z), y, 1), z, 1);
    return ggml_cont(ctx, ggml_transpose(ctx, joined));
  }
};

} // namespace

PoseTensors buildPose(
    ggml_context* ctx, ggml_context* weights, ggml_tensor* centered,
    ggml_tensor* center, ggml_tensor* rgbFeatures, ggml_tensor* pointFeatures,
    ggml_tensor* bankIndices, ggml_tensor* categoryRows) {
  PoseGraph graph{ctx, weights};
  auto* features = ggml_concat(ctx, pointFeatures, rgbFeatures, 0);
  auto* queries = graph.attnLayers(
      graph.weight("keypoint.kpt_query"), features, "keypoint.attn_layer", 4);
  auto* denominator =
      ggml_mul_mat(ctx, graph.norm(features), graph.norm(queries));
  auto* scores = ggml_div(
      ctx,
      ggml_mul_mat(ctx, features, queries),
      ggml_scale_bias(ctx, denominator, 1, 1e-7f));
  scores = ggml_soft_max_ext(ctx, scores, nullptr, 10, 0);
  auto* keypoints = graph.weighted(centered, scores);
  auto* local = graph.weighted(features, scores);
  local = graph.geometry(local, keypoints, features, centered);
  local = graph.frontdoor(local, bankIndices);
  auto* nocs = graph.canonical(local, categoryRows);
  auto* points1 = graph.mlp(keypoints, "pose.pts_mlp1", {0, 2}, true);
  auto* points2 = graph.mlp(nocs, "pose.pts_mlp2", {0, 2}, true);
  auto* pose =
      ggml_concat(ctx, ggml_concat(ctx, points1, local, 0), points2, 0);
  pose = graph.mlp(pose, "pose.pose_mlp1", {0, 2}, true);
  pose =
      ggml_concat(ctx, pose, ggml_repeat(ctx, graph.meanTokens(pose), pose), 0);
  pose = graph.meanTokens(graph.mlp(pose, "pose.pose_mlp2", {0, 2}, true));

  return {
      graph.ortho6d(graph.mlp(pose, "pose.rotation_estimator", {0, 2, 4})),
      ggml_add(
          ctx,
          graph.mlp(pose, "pose.translation_estimator", {0, 2, 4}),
          center),
      graph.mlp(pose, "pose.size_estimator", {0, 2, 4}),
      ggml_add(ctx, keypoints, center),
      nocs,
  };
}

} // namespace classification_ggml::cleanpose
