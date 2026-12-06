#include "handlers/FinetuneParamHandlers.hpp"

#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>

namespace qvac_lib_inference_addon_llama {

// Integers are read as the Bare binding always read them: as an int64, a
// non-finite number as 0 and one out of range saturated, then narrowed to the
// field, so -1 still reaches an unsigned field as its maximum.
static int64_t toInt64(double value) {
  if (!std::isfinite(value))
    return 0;
  if (value <= static_cast<double>(std::numeric_limits<int64_t>::min()))
    return std::numeric_limits<int64_t>::min();
  if (value >= static_cast<double>(std::numeric_limits<int64_t>::max()))
    return std::numeric_limits<int64_t>::max();
  return static_cast<int64_t>(value);
}

template <typename FieldT>
static void
readNumber(const GenerationParamSource& src, const char* key, FieldT& field) {
  const std::optional<double> value = src.number(key);
  if (!value.has_value())
    return;
  if constexpr (std::is_integral_v<FieldT>)
    field = static_cast<FieldT>(toInt64(*value));
  else
    field = static_cast<FieldT>(*value);
}

static void readString(
    const GenerationParamSource& src, const char* key, std::string& field) {
  if (std::optional<std::string> value = src.string(key); value.has_value())
    field = std::move(*value);
}

static void
readBoolean(const GenerationParamSource& src, const char* key, bool& field) {
  if (const std::optional<bool> value = src.boolean(key); value.has_value())
    field = *value;
}

const FinetuneParamHandlerList FINETUNE_PARAM_HANDLERS = {
    {"numberOfEpochs",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "numberOfEpochs", p.numberOfEpochs);
     }},
    {"learningRate",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "learningRate", p.learningRate);
     }},
    {"evalDatasetPath",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readString(src, "evalDatasetPath", p.evalDatasetPath);
     }},
    {"contextLength",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "contextLength", p.contextLength);
     }},
    {"microBatchSize",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "microBatchSize", p.microBatchSize);
     }},
    {"assistantLossOnly",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readBoolean(src, "assistantLossOnly", p.assistantLossOnly);
     }},
    {"checkpointSaveDir",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readString(src, "checkpointSaveDir", p.checkpointSaveDir);
     }},
    {"loraModules",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readString(src, "loraModules", p.loraModules);
     }},
    {"loraRank",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "loraRank", p.loraRank);
     }},
    {"loraAlpha",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "loraAlpha", p.loraAlpha);
     }},
    {"loraInitStd",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "loraInitStd", p.loraInitStd);
     }},
    {"loraSeed",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "loraSeed", p.loraSeed);
     }},
    {"chatTemplatePath",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readString(src, "chatTemplatePath", p.chatTemplatePath);
     }},
    {"checkpointSaveSteps",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "checkpointSaveSteps", p.checkpointSaveSteps);
     }},
    {"lrMin",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "lrMin", p.lrMin);
     }},
    {"lrScheduler",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readString(src, "lrScheduler", p.lrScheduler);
     }},
    {"warmupRatio",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "warmupRatio", p.warmupRatio);
     }},
    {"batchSize",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "batchSize", p.batchSize);
     }},
    {"weightDecay",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "weightDecay", p.weightDecay);
     }},
    {"warmupStepsSet",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readBoolean(src, "warmupStepsSet", p.warmupStepsSet);
     }},
    {"warmupSteps",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "warmupSteps", p.warmupSteps);
     }},
    {"warmupRatioSet",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readBoolean(src, "warmupRatioSet", p.warmupRatioSet);
     }},
    {"validationSplit",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readNumber(src, "validationSplit", p.validationSplit);
     }},
    {"useEvalDatasetForValidation",
     [](const GenerationParamSource& src, LlamaFinetuningParams& p) {
       readBoolean(
           src, "useEvalDatasetForValidation", p.useEvalDatasetForValidation);
     }},
};

void applyFinetuneParamHandlers(
    const GenerationParamSource& source, LlamaFinetuningParams& params) {
  for (const auto& [key, handler] : FINETUNE_PARAM_HANDLERS) {
    handler(source, params);
  }
}

} // namespace qvac_lib_inference_addon_llama
