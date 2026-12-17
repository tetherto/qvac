#pragma once

#include <js.h>

namespace qvac::asrggml {

auto runConversationTurn(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto openLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto pollLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto respondLiveConversationTool(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto stopLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto listLiveConversationDevices(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
auto testLiveConversationInterruption(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto testLiveConversationFinished(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
auto testLiveConversationPendingTools(js_env_t* env, js_callback_info_t* info)
    -> js_value_t*;
#endif

} // namespace qvac::asrggml
