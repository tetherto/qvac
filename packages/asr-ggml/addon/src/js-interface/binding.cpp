#include <cstdlib>

#include <bare.h>
#include <qvac-addon/fabric-bind.h>

#include "src/addon/AddonJs.hpp"
#include "src/addon/StreamingSessionRegistry.hpp"

#ifdef QVAC_ASR_CONVERSATION
#include "ConversationBinding.hpp"
#endif

namespace {
void atexitCleanup() {
  // Abortive teardown for every surviving streaming session (both engines):
  // cancel() bounds the worker join, then the sessions are destroyed.
  qvac::asrggml::clearAllStreamingSessions();
}
} // namespace

// NOLINTBEGIN(cppcoreguidelines-macro-usage,readability-function-cognitive-complexity,modernize-use-trailing-return-type,readability-identifier-naming)
auto qvac_asr_ggml_exports(js_env_t* env, js_value_t* exports)
    -> js_value_t* { // NOLINT(readability-identifier-naming)
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }

  static bool registered = false;
  if (!registered) {
    std::atexit(atexitCleanup);
    registered = true;
  }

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

  V("createInstance", qvac::asrggml::addon_js::createInstance)
  V("runJob", qvac::asrggml::addon_js::runJob)
  V("reload", qvac::asrggml::addon_js::reload)
  V("getBackendInfo", qvac::asrggml::addon_js::getBackendInfo)
  V("assessFit", qvac::asrggml::addon_js::assessFit)
  V("startStreaming", qvac::asrggml::addon_js::startStreaming)
  V("appendStreamingAudio", qvac::asrggml::addon_js::appendStreamingAudio)
  V("endStreaming", qvac::asrggml::addon_js::endStreaming)
  V("getCoremlStatus", qvac::asrggml::addon_js::getCoremlStatus)
  V("coremlPrewarm", qvac::asrggml::addon_js::coremlPrewarm)
  V("loadWeights", qvac_lib_inference_addon_cpp::JsInterface::loadWeights)
  // Replaces the framework's synchronous activate: Parakeet loads on a
  // JsAsyncTask worker and returns a Promise.
  V("activate", qvac::asrggml::addon_js::activate)
  V("cancel", qvac::asrggml::addon_js::cancelWithStreaming)
  V("destroyInstance", qvac::asrggml::addon_js::destroyInstanceWithStreaming)
  V("setLogger", qvac_lib_inference_addon_cpp::JsInterface::setLogger)
  V("releaseLogger", qvac_lib_inference_addon_cpp::JsInterface::releaseLogger)
#ifdef QVAC_ASR_CONVERSATION
  V("runConversationTurn", qvac::asrggml::runConversationTurn)
  V("openLiveConversation", qvac::asrggml::openLiveConversation)
  V("pollLiveConversation", qvac::asrggml::pollLiveConversation)
  V("stopLiveConversation", qvac::asrggml::stopLiveConversation)
  V("respondLiveConversationTool", qvac::asrggml::respondLiveConversationTool)
  V("listLiveConversationDevices", qvac::asrggml::listLiveConversationDevices)
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  V("testLiveConversationInterruption",
    qvac::asrggml::testLiveConversationInterruption)
  V("testLiveConversationFinished", qvac::asrggml::testLiveConversationFinished)
  V("testLiveConversationPendingTools",
    qvac::asrggml::testLiveConversationPendingTools)
#endif
#endif
#undef V

  return exports;
}

BARE_MODULE(qvac_asr_ggml, qvac_asr_ggml_exports)
// NOLINTEND(cppcoreguidelines-macro-usage,readability-function-cognitive-complexity,modernize-use-trailing-return-type,readability-identifier-naming)
