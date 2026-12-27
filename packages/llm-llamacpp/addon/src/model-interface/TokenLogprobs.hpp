#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include <common/common.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>

struct TokenLogprob {
  int32_t id = 0;
  std::string text;
  float logprob = 0.0F;
};

struct TokenLogprobs {
  TokenLogprob token;
  std::vector<TokenLogprob> top;
};

using TokenLogprobsCallback = std::function<void(const TokenLogprobs&)>;

inline constexpr int K_MAX_TOP_LOGPROBS = 50;

/// Log-softmax of the raw logits over the whole vocabulary, before any
/// sampler, for the sampled token and the @p topK most likely, best first.
inline TokenLogprobs computeTokenLogprobs(
    const float* logits, int32_t nVocab, int32_t sampled, int topK,
    const std::function<std::string(int32_t)>& pieceOf) {
  const float maxLogit = *std::max_element(logits, logits + nVocab);
  double sum = 0.0;
  for (int32_t i = 0; i < nVocab; ++i) {
    sum += std::exp(static_cast<double>(logits[i] - maxLogit));
  }
  const double logNorm = static_cast<double>(maxLogit) + std::log(sum);
  const auto logprobOf = [&](int32_t id) {
    return static_cast<float>(static_cast<double>(logits[id]) - logNorm);
  };

  // A k-sized heap keeps the cost at O(nVocab log k) with no vocab-sized copy.
  const auto better = [logits](int32_t a, int32_t b) {
    return logits[a] > logits[b] || (logits[a] == logits[b] && a < b);
  };
  const auto k = static_cast<size_t>(std::clamp(topK, 0, nVocab));
  std::vector<int32_t> ids;
  ids.reserve(k);
  for (int32_t i = 0; i < nVocab && k > 0; ++i) {
    if (ids.size() < k) {
      ids.push_back(i);
      std::push_heap(ids.begin(), ids.end(), better);
    } else if (better(i, ids.front())) {
      std::pop_heap(ids.begin(), ids.end(), better);
      ids.back() = i;
      std::push_heap(ids.begin(), ids.end(), better);
    }
  }
  std::sort_heap(ids.begin(), ids.end(), better);

  TokenLogprobs out;
  out.token = {sampled, pieceOf(sampled), logprobOf(sampled)};
  out.top.reserve(k);
  for (size_t i = 0; i < k; ++i) {
    if (ids[i] == sampled) {
      out.top.push_back(out.token);
    } else {
      out.top.push_back({ids[i], pieceOf(ids[i]), logprobOf(ids[i])});
    }
  }
  return out;
}

/// Reports the sampled token at @p logitIdx; a no-op when @p topK is 0.
inline void reportTokenLogprobs(
    llama_context* lctx, int logitIdx, llama_token sampled, int topK,
    const TokenLogprobsCallback& callback) {
  if (topK <= 0 || !callback) {
    return;
  }
  // Backstop for `LlamaModel::rejectUnsupportedLogprobs`. When a backend
  // sampler picked the token or left only its candidates' logits or probs, the
  // row `llama_get_logits_ith` returns is not this step's raw logits. Same
  // test as fabric's `sample_greedy`.
  if (llama_get_sampled_token_ith(lctx, logitIdx) != LLAMA_TOKEN_NULL ||
      llama_get_sampled_logits_ith(lctx, logitIdx) != nullptr ||
      llama_get_sampled_probs_ith(lctx, logitIdx) != nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "generationParams.top_logprobs is not supported with backend "
        "sampling");
  }
  const float* logits = llama_get_logits_ith(lctx, logitIdx);
  if (logits == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "top_logprobs: no logits for the sampled position " +
            std::to_string(logitIdx));
  }
  const llama_vocab* vocab = llama_model_get_vocab(llama_get_model(lctx));
  callback(computeTokenLogprobs(
      logits, llama_vocab_n_tokens(vocab), sampled, topK, [lctx](int32_t id) {
        return common_token_to_piece(lctx, id, true);
      }));
}
