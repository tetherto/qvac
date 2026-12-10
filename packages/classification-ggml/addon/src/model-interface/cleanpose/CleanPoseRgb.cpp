#include "CleanPoseRgb.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>

namespace classification_ggml::cleanpose {
namespace {

ggml_tensor* findWeight(ggml_context* weights, const std::string& name) {
  auto* tensor = ggml_get_tensor(weights, name.c_str());
  if (!tensor)
    throw std::invalid_argument("Missing CleanPose tensor " + name);
  return tensor;
}

ggml_tensor* linear(
    ggml_context* ctx, ggml_tensor* x, ggml_tensor* weight, ggml_tensor* bias) {
  return ggml_add(ctx, ggml_mul_mat(ctx, weight, x), bias);
}

ggml_tensor*
vitBlock(ggml_context* ctx, ggml_context* weights, ggml_tensor* x, int layer) {
  constexpr int heads = 6;
  constexpr int headWidth = EMBED_WIDTH / heads;
  const int64_t tokens = x->ne[1];
  const std::string prefix = "rgb.blocks." + std::to_string(layer) + ".";
  auto weight = [&](const char* name) {
    return findWeight(weights, prefix + name);
  };
  auto norm = [&](ggml_tensor* input, const char* scale, const char* bias) {
    return ggml_add(
        ctx,
        ggml_mul(ctx, ggml_norm(ctx, input, 1e-6f), weight(scale)),
        weight(bias));
  };

  auto* normalized = norm(x, "norm1.weight", "norm1.bias");
  auto* qkv = linear(
      ctx, normalized, weight("attn.qkv.weight"), weight("attn.qkv.bias"));
  auto head = [&](int part) {
    auto* view = ggml_view_3d(
        ctx,
        qkv,
        headWidth,
        heads,
        tokens,
        headWidth * sizeof(float),
        qkv->nb[1],
        part * EMBED_WIDTH * sizeof(float));
    return ggml_cont(ctx, ggml_permute(ctx, view, 0, 2, 1, 3));
  };
  auto* q = head(0);
  auto* k = head(1);
  auto* v = head(2);
  auto* scores = ggml_soft_max_ext(
      ctx, ggml_mul_mat(ctx, k, q), nullptr, 1.0f / std::sqrt(headWidth), 0);
  auto* transposed = ggml_cont(ctx, ggml_transpose(ctx, v));
  auto* attended = ggml_mul_mat(ctx, transposed, scores);
  auto* merged = ggml_cont(ctx, ggml_permute(ctx, attended, 0, 2, 1, 3));
  auto* projected = linear(
      ctx,
      ggml_reshape_2d(ctx, merged, EMBED_WIDTH, tokens),
      weight("attn.proj.weight"),
      weight("attn.proj.bias"));
  x = ggml_add(ctx, x, ggml_mul(ctx, projected, weight("ls1.gamma")));

  normalized = norm(x, "norm2.weight", "norm2.bias");
  auto* hidden =
      linear(ctx, normalized, weight("mlp.fc1.weight"), weight("mlp.fc1.bias"));
  hidden = ggml_gelu_erf(ctx, hidden);
  hidden =
      linear(ctx, hidden, weight("mlp.fc2.weight"), weight("mlp.fc2.bias"));
  return ggml_add(ctx, x, ggml_mul(ctx, hidden, weight("ls2.gamma")));
}

} // namespace

ggml_tensor* buildRgbFeatures(
    ggml_context* ctx, ggml_context* weights, ggml_tensor* rgb,
    ggml_tensor* position, ggml_tensor* tapIndices, ggml_tensor* tapWeights) {
  constexpr int patches = PATCH_GRID * PATCH_GRID;
  auto* kernel = findWeight(weights, "rgb.patch_embed.proj.weight");
  auto* patchColumns = ggml_im2col(
      ctx,
      kernel,
      rgb,
      PATCH_SIDE,
      PATCH_SIDE,
      0,
      0,
      1,
      1,
      true,
      GGML_TYPE_F32);
  kernel = ggml_reshape_2d(ctx, kernel, patchColumns->ne[0], EMBED_WIDTH);
  patchColumns =
      ggml_reshape_2d(ctx, patchColumns, patchColumns->ne[0], patches);
  auto* tokens = linear(
      ctx,
      patchColumns,
      kernel,
      findWeight(weights, "rgb.patch_embed.proj.bias"));
  auto* cls = ggml_reshape_2d(
      ctx, findWeight(weights, "rgb.cls_token"), EMBED_WIDTH, 1);
  tokens = ggml_add(ctx, ggml_concat(ctx, cls, tokens, 1), position);
  for (int layer = 0; layer < 12; ++layer)
    tokens = vitBlock(ctx, weights, tokens, layer);

  auto* patchTokens = ggml_view_2d(
      ctx, tokens, EMBED_WIDTH, patches, tokens->nb[1], tokens->nb[1]);
  // The linear projection commutes with bilinear sampling.
  auto* projection = ggml_reshape_2d(
      ctx,
      findWeight(weights, "rgb_proj.0.weight"),
      EMBED_WIDTH,
      FEATURE_WIDTH);
  auto* features = linear(
      ctx, patchTokens, projection, findWeight(weights, "rgb_proj.0.bias"));
  auto* values = ggml_get_rows(ctx, features, tapIndices);
  values = ggml_reshape_3d(ctx, values, FEATURE_WIDTH, POINT_COUNT, 4);
  values = ggml_mul(ctx, values, tapWeights);
  auto tap = [&](int plane) {
    return ggml_view_2d(
        ctx,
        values,
        FEATURE_WIDTH,
        POINT_COUNT,
        values->nb[1],
        plane * values->nb[2]);
  };
  return ggml_add(
      ctx, ggml_add(ctx, tap(0), tap(1)), ggml_add(ctx, tap(2), tap(3)));
}

void rgbTaps(const int* pixels, int* indices, float* weights) {
  auto coordinate = [](int pixel) {
    return std::max(
        (static_cast<float>(pixel) + 0.5f) / PATCH_SIDE - 0.5f, 0.0f);
  };
  for (int i = 0; i < POINT_COUNT; ++i) {
    if (pixels[i] < 0 || pixels[i] >= IMAGE_SIDE * IMAGE_SIDE)
      throw std::invalid_argument("CleanPose RGB pixel index is out of range");
    const float x = coordinate(pixels[i] % IMAGE_SIDE);
    const float y = coordinate(pixels[i] / IMAGE_SIDE);
    const int left = static_cast<int>(x);
    const int top = static_cast<int>(y);
    const int right = std::min(left + 1, PATCH_GRID - 1);
    const int bottom = std::min(top + 1, PATCH_GRID - 1);
    const float wx = x - left;
    const float wy = y - top;
    indices[i] = top * PATCH_GRID + left;
    indices[POINT_COUNT + i] = top * PATCH_GRID + right;
    indices[2 * POINT_COUNT + i] = bottom * PATCH_GRID + left;
    indices[3 * POINT_COUNT + i] = bottom * PATCH_GRID + right;
    weights[i] = (1 - wx) * (1 - wy);
    weights[POINT_COUNT + i] = wx * (1 - wy);
    weights[2 * POINT_COUNT + i] = (1 - wx) * wy;
    weights[3 * POINT_COUNT + i] = wx * wy;
  }
}

} // namespace classification_ggml::cleanpose
