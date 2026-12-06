#pragma once

#include <functional>
#include <string>
#include <utility>
#include <vector>

#include "handlers/GenerationParamHandlers.hpp"
#include "model-interface/LlamaFinetuningParams.hpp"

namespace qvac_lib_inference_addon_llama {

// Reads one optional finetuning key into the params struct, through the same
// typed lookups the generation params use (a JS object on Bare, JSON in the
// browser build).
using FinetuneParamHandler =
    std::function<void(const GenerationParamSource&, LlamaFinetuningParams&)>;
using FinetuneParamHandlerList =
    std::vector<std::pair<std::string, FinetuneParamHandler>>;

extern const FinetuneParamHandlerList FINETUNE_PARAM_HANDLERS;

// Apply all handlers; absent keys keep the struct default. Required fields
// (outputParametersDir, trainDatasetDir) are read by the caller.
void applyFinetuneParamHandlers(
    const GenerationParamSource& source, LlamaFinetuningParams& params);

} // namespace qvac_lib_inference_addon_llama
