#include <bare.h>
#include <qvac-addon/fabric-bind.h>

#include "../addon/AddonJs.hpp"
#include "utils/FabricCompatibility.hpp"

js_value_t* qvacLibInferenceAddonSdExports(js_env_t* env, js_value_t* exports) {
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }
  if (!qvac_lib_inference_addon_sd::hasMatchingFabricRuntime()) {
    js_throw_error(
        env,
        nullptr,
        "diffusion requires the matching Fabric runtime used to build this "
        "addon");
    return nullptr;
  }

// NOLINTNEXTLINE(cppcoreguidelines-macro-usage)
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

  V("createInstance", qvac_lib_inference_addon_sd::createInstance)
  V("createUpscalerInstance",
    qvac_lib_inference_addon_sd::createUpscalerInstance)
  V("createWorldInstance", qvac_lib_inference_addon_sd::createWorldInstance)
  V("runJob", qvac_lib_inference_addon_sd::runJob)
  V("runUpscaleJob", qvac_lib_inference_addon_sd::runUpscaleJob)
  V("runWorldStepJob", qvac_lib_inference_addon_sd::runWorldStepJob)
  V("runWorldSceneJob", qvac_lib_inference_addon_sd::runWorldSceneJob)

  V("activate", qvac_lib_inference_addon_sd::activate)
  V("activateUpscaler", qvac_lib_inference_addon_sd::activateUpscaler)
  V("activateWorld", qvac_lib_inference_addon_sd::activateWorld)
  V("cancel", qvac_lib_inference_addon_cpp::JsInterface::cancel)
  V("destroyInstance",
    qvac_lib_inference_addon_cpp::JsInterface::destroyInstance)
  V("setLogger", qvac_lib_inference_addon_cpp::JsInterface::setLogger)
  V("releaseLogger", qvac_lib_inference_addon_cpp::JsInterface::releaseLogger)
  V("assessFit", qvac_lib_inference_addon_sd::assessFit)
  V("getExpectedEsrganBackendDevice",
    qvac_lib_inference_addon_sd::getExpectedEsrganBackendDevice)

#undef V
  return exports;
}

BARE_MODULE(qvac_lib_inference_addon_sd, qvacLibInferenceAddonSdExports)
