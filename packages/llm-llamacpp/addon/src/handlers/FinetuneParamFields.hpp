#pragma once

#include "model-interface/LlamaFinetuningParams.hpp"

namespace qvac_lib_inference_addon_llama {

// Every optional finetuning key, the field it sets and the type it is read as,
// for both bindings: the Bare addon reads a JS object, the browser build JSON.
// Absent keys keep the struct default. Required fields (outputParametersDir,
// trainDatasetDir) are read by the caller.
template <typename Reader>
void readFinetuneParamFields(Reader&& read, LlamaFinetuningParams& params) {
  read.int64("numberOfEpochs", params.numberOfEpochs);
  read.number("learningRate", params.learningRate);
  read.string("evalDatasetPath", params.evalDatasetPath);
  read.int64("contextLength", params.contextLength);
  read.int64("microBatchSize", params.microBatchSize);
  read.boolean("assistantLossOnly", params.assistantLossOnly);
  read.string("checkpointSaveDir", params.checkpointSaveDir);
  read.string("loraModules", params.loraModules);
  read.int32("loraRank", params.loraRank);
  read.number("loraAlpha", params.loraAlpha);
  read.number("loraInitStd", params.loraInitStd);
  read.int64("loraSeed", params.loraSeed);
  read.string("chatTemplatePath", params.chatTemplatePath);
  read.int64("checkpointSaveSteps", params.checkpointSaveSteps);
  read.number("lrMin", params.lrMin);
  read.string("lrScheduler", params.lrScheduler);
  read.number("warmupRatio", params.warmupRatio);
  read.int64("batchSize", params.batchSize);
  read.number("weightDecay", params.weightDecay);
  read.boolean("warmupStepsSet", params.warmupStepsSet);
  read.int64("warmupSteps", params.warmupSteps);
  read.boolean("warmupRatioSet", params.warmupRatioSet);
  read.number("validationSplit", params.validationSplit);
  read.boolean(
      "useEvalDatasetForValidation", params.useEvalDatasetForValidation);
}

} // namespace qvac_lib_inference_addon_llama
