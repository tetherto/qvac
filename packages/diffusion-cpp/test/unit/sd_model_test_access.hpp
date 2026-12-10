#pragma once

#include "model-interface/SdModel.hpp"

struct SdModelTestAccess {
  static void setWan(SdModel& model) {
    model.isLtxModel_ = false;
    model.videoModelCapabilities_ = {};
  }

  static void setLtx(SdModel& model) {
    model.isLtxModel_ = true;
    model.videoModelCapabilities_ = {};
    model.videoModelCapabilities_.spatialAlignment = 32;
  }

  static void setMiniMaxH3(SdModel& model) {
    model.isLtxModel_ = false;
    model.videoModelCapabilities_ = {};
    model.videoModelCapabilities_.spatialAlignment = 32;
    model.videoModelCapabilities_.frameCountStride = 17;
    model.videoModelCapabilities_.frameCountOffset = 5;
    model.videoModelCapabilities_.minimumVideoFrames = 5;
    model.videoModelCapabilities_.isMiniMaxH3 = true;
  }

  template <typename Inspect>
  static void inspectCtxParams(const SdModel& model, Inspect&& inspect) {
    SdModel::CtxParams ctx;
    model.fillCtxParams(ctx, true);
    inspect(static_cast<const sd_ctx_params_t&>(ctx.params));
  }
};
