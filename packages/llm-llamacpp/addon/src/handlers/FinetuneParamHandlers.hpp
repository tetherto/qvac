#pragma once

#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/JsUtils.hpp>

#include "model-interface/LlamaFinetuningParams.hpp"

namespace qvac_lib_inference_addon_llama {

namespace js = qvac_lib_inference_addon_cpp::js;

// Reads the optional finetuning keys (FinetuneParamFields.hpp) off the JS
// object into the params struct; absent keys keep the struct default. Required
// fields (outputParametersDir, trainDatasetDir) are read by the caller.
void applyFinetuneParamHandlers(
    js_env_t* env, js::Object& obj, LlamaFinetuningParams& params);

} // namespace qvac_lib_inference_addon_llama
