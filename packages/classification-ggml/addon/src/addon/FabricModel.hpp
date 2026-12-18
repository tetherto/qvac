#pragma once

#include <utility>

#include <inference-addon-cpp/Errors.hpp>
#include <inference-addon-cpp/ModelInterfaces.hpp>

#include "model-interface/Runtime.hpp"
#include "model-interface/worldground3d/WorldGround3DModel.hpp"

namespace classification_ggml::bindings {

// Keep the addon's error codes at the JS and job scheduler boundaries.
template <typename Fn> decltype(auto) callFabric(Fn&& fn) {
  try {
    return std::forward<Fn>(fn)();
  } catch (const classification_ggml::StatusError& error) {
    const auto code = error.code() == ErrorCode::InvalidArgument
                          ? qvac_errors::general_error::InvalidArgument
                          : qvac_errors::general_error::InternalError;
    throw qvac_errors::StatusError(code, error.what());
  }
}

template <typename Engine>
class FabricModel : public qvac_lib_inference_addon_cpp::model::IModel {
public:
  template <typename Config>
  explicit FabricModel(Config config) : engine_(std::move(config)) {}

  void load() {
    callFabric([&] { engine_.load(); });
  }

  [[nodiscard]] std::string getName() const override {
    return engine_.getName();
  }

  std::any process(const std::any& input) override {
    return callFabric([&] { return engine_.process(input); });
  }

  [[nodiscard]] RuntimeStats runtimeStats() const override {
    return engine_.runtimeStats();
  }

protected:
  Engine engine_;
};

// Only WorldGround3D needs the scheduler's admission and cancellation hooks.
class WorldGround3DAdapter final
    : public FabricModel<worldground3d::WorldGround3DModel>,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelMultiprocessor,
      public qvac_lib_inference_addon_cpp::model::IModelJobLifecycle,
      public qvac_lib_inference_addon_cpp::model::IModelCancelById {
public:
  using FabricModel::FabricModel;
  using FabricModel::process;

  void jobStarting(qvac_lib_inference_addon_cpp::JobId id) override {
    callFabric([&] { engine_.jobStarting(id); });
  }

  std::any process(
      const std::any& input, qvac_lib_inference_addon_cpp::JobId id) override {
    return callFabric([&] { return engine_.process(input, id); });
  }

  void cancel() const override { engine_.cancel(); }

  void cancelById(qvac_lib_inference_addon_cpp::JobId id) const override {
    engine_.cancelById(id);
  }
};

} // namespace classification_ggml::bindings
