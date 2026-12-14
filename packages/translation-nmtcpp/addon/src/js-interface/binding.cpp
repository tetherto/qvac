#include <string>
#include <string_view>

#include <bare.h>
#include <qvac-addon/fabric-bind.h>
#include <qvac-fabric.h>
#include <qvac-translation-fabric-port.h>

#include "../addon/AddonJs.hpp"

js_value_t*
qvac_lib_infer_nmtcpp_exports( // NOLINT(readability-identifier-naming)
    js_env_t* env, js_value_t* exports) {
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }

  const char* runtimeVersion = qvac_fabric_port_version();
  if (runtimeVersion == nullptr ||
      std::string_view(runtimeVersion) != QVAC_TRANSLATION_FABRIC_PORT) {
    const std::string message =
        std::string("Translation requires qvac-fabric ") +
        QVAC_TRANSLATION_FABRIC_PORT + ", but the loaded runtime is " +
        (runtimeVersion != nullptr ? runtimeVersion : "unknown");
    js_throw_error(env, nullptr, message.c_str());
    return nullptr;
  }

// NOLINTBEGIN(cppcoreguidelines-macro-usage)
#define V(name, fn)                                                            \
  {                                                                            \
    js_value_t* val;                                                           \
    if (js_create_function(env, name, -1, fn, nullptr, &val) != 0) {           \
      return nullptr;                                                          \
    }                                                                          \
    if (js_set_named_property(env, exports, name, val) != 0) {                 \
      return nullptr;                                                          \
    }                                                                          \
  }

  V("createInstance", qvac_lib_inference_addon_nmt::createInstance)
  V("assessFit", qvac_lib_inference_addon_nmt::assessFit)
  V("runJob", qvac_lib_inference_addon_nmt::runJob)
  V("getActiveBackendName", qvac_lib_inference_addon_nmt::getActiveBackendName)
  V("getActiveBackendDescription",
    qvac_lib_inference_addon_nmt::getActiveBackendDescription)

  V("loadWeights", qvac_lib_inference_addon_cpp::JsInterface::loadWeights)
  V("activate", qvac_lib_inference_addon_cpp::JsInterface::activate)
  V("cancel", qvac_lib_inference_addon_cpp::JsInterface::cancel)
  V("destroyInstance",
    qvac_lib_inference_addon_cpp::JsInterface::destroyInstance)
  V("setLogger", qvac_lib_inference_addon_cpp::JsInterface::setLogger)
  V("releaseLogger", qvac_lib_inference_addon_cpp::JsInterface::releaseLogger)
#undef V
  // NOLINTEND(cppcoreguidelines-macro-usage)

  return exports;
}

BARE_MODULE(qvac - lib - infer - nmtcpp, qvac_lib_infer_nmtcpp_exports)
