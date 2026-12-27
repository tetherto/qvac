#pragma once

#include <utility>

#include <inference-addon-cpp/Errors.hpp>
#include <inference-addon-cpp/ModelInterfaces.hpp>

#include "model-interface/Runtime.hpp"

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
class FabricModel final : public qvac_lib_inference_addon_cpp::model::IModel {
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

private:
  Engine engine_;
};

} // namespace classification_ggml::bindings
