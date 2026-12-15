#pragma once

#include <cstdint>
#include <vector>

#include "ggml-backend.h"
#include "ggml.h"
#include "nmt.hpp"

void applyRepetitionPenalty(
    std::vector<float>& logits, const std::vector<int32_t>& generatedTokens,
    float penalty);

struct ggml_cgraph* nmtBuildGraphDecoder(
    nmt_context& ctx, nmt_state& state, const nmt_batch& batch, bool worstCase);

// Runs the decoder graph for every token in the batch and leaves the logits,
// one row per token, in state.logits_tensor.
bool nmtDecodeGraph(nmt_context& ctx, nmt_batch& batch, nmt_state& state);
bool nmtDecodeInternal(nmt_context& ctx, nmt_batch& batch, nmt_state& state);

#ifdef QVAC_TRANSLATION_NMTCPP_TESTING
// While set, every nmtDecodeGraph call (and so every nmtDecodeInternal call)
// fails, to test decoder error paths.
void nmtSetDecodeFailureForTesting(bool fail);
#endif

void indictransComputeSinusoidalPositionalEmbeddingsToBuffer(
    float* data, int dModel, int maxLen);

void applyTopKFilter(
    std::vector<float>& logits,
    std::vector<nmt_pair<float, nmt_vocab::id>>& logitsId, int topK);

void applyNoRepeatNgramFilter(
    std::vector<float>& logits, const std::vector<nmt_vocab::id>& tokens,
    int noRepeatNgramSize);

void nmtComputeLogprobs(
    const std::vector<float>& logits, int nLogits,
    std::vector<float>& logprobs);
