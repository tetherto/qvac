#pragma once

#include "model-interface/LlamaFinetuner.hpp"
#include "model-interface/LlamaFinetuningHelpers.hpp"

namespace llama_finetuning_helpers {

// The fields of a finetuning progress event and of a terminal event's stats,
// as both bindings report them: the Bare addon as a JS object, the browser
// build as JSON. A new field added here reaches both.
template <typename Field>
void visitFinetuneProgressFields(
    const FinetuneProgressStats& stats, Field&& field) {
  field("is_train", stats.isTrain);
  field("loss", stats.loss);
  field("loss_uncertainty", stats.lossUncertainty);
  field("accuracy", stats.accuracy);
  field("accuracy_uncertainty", stats.accuracyUncertainty);
  field("global_steps", stats.globalSteps);
  field("current_epoch", stats.currentEpoch);
  field("current_batch", stats.currentBatch);
  field("total_batches", stats.totalBatches);
  field("elapsed_ms", stats.elapsedMs);
  field("eta_ms", stats.etaMs);
}

template <typename Field>
void visitFinetuneTerminalFields(
    const FinetuneTerminalResult::Stats& stats, Field&& field) {
  field("train_loss", stats.trainLoss);
  field("train_loss_uncertainty", stats.trainLossUncertainty);
  field("val_loss", stats.valLoss);
  field("val_loss_uncertainty", stats.valLossUncertainty);
  field("train_accuracy", stats.trainAccuracy);
  field("train_accuracy_uncertainty", stats.trainAccuracyUncertainty);
  field("val_accuracy", stats.valAccuracy);
  field("val_accuracy_uncertainty", stats.valAccuracyUncertainty);
  field("learning_rate", stats.learningRate);
  field("global_steps", stats.globalSteps);
  field("epochs_completed", stats.epochsCompleted);
}

} // namespace llama_finetuning_helpers
