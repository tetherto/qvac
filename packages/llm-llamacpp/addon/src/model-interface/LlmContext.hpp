#pragma once

#include <algorithm>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "../utils/ReasoningUtils.hpp"
#include "CacheLedger.hpp"
#include "RenderOverrides.hpp"
#include "SequenceDriver.hpp"
#include "SpeculativeSequence.hpp"
#include "addon/LlmErrors.hpp"
#include "common/chat.h"
#include "common/sampling.h"
#include "llama.h"

using namespace qvac_lib_inference_addon_llama::errors;

struct mtmd_context;

namespace qvac_lib_inference_addon_llama::speculative {
class SpeculativeRuntime;
} // namespace qvac_lib_inference_addon_llama::speculative

struct GenerationParams {
  std::optional<int> n_predict;
  std::optional<float> temp;
  std::optional<float> top_p;
  std::optional<int> top_k;
  std::optional<float> frequency_penalty;
  std::optional<float> presence_penalty;
  std::optional<float> repeat_penalty;
  std::optional<uint32_t> seed;
  // GBNF grammar applied per request to constrain sampling. When set, the
  // sampler is re-initialized with this grammar for the duration of the
  // request and the prior grammar is restored afterwards. Mirrors the
  // load-time `--grammar` flag but scoped to a single completion call.
  std::optional<std::string> grammar;
  // JSON-Schema applied per request. Converted to GBNF via llama.cpp's
  // `json_schema_to_grammar()` and applied identically to `grammar`.
  // Mutually exclusive with `grammar` — the JS wrapper rejects requests
  // that set both. Mirrors the load-time `--json-schema` flag.
  // On Inkling the schema goes to the template instead, and the JSON comes
  // inside its text block; see `isInklingTemplate`.
  std::optional<std::string> json_schema;
  // Reasoning channel budget override. `-1` keeps reasoning unrestricted, `0`
  // disables it, and positive values cap the reasoning channel at that many
  // tokens. Mirrors the load-time `reasoning-budget` config; the override is
  // applied to `params_.reasoning_budget` for the duration of the request and
  // restored on completion.
  std::optional<int> reasoning_budget;
  std::optional<std::string> reasoning_effort;
  // OpenAI-style tool choice for a request that carries tools: "auto"
  // (default), "none", "required", or the name of one declared function
  // (restricts the call to that function). Consumed at prompt render time,
  // not by the sampler, so it is deliberately absent from `hasOverrides()`.
  std::optional<std::string> tool_choice;
  // Whether one response may carry more than one tool call. Render-time like
  // `tool_choice`, so also absent from `hasOverrides()`.
  std::optional<bool> parallel_tool_calls;
  // Render-time: leave the trailing assistant message open and continue it.
  std::optional<bool> continue_final_message;
  // Per-token log-probabilities; not a sampler setting.
  std::optional<int> top_logprobs;

  // Reports overrides that need `applyGenerationParamsToContext` (sampler /
  // common_params rebuild). `tool_choice` is excluded because it
  // shapes the chat-template render, and the sampler rebuild it needs happens
  // in `tokenizeChat` when the rendered grammar is applied.
  [[nodiscard]] bool hasOverrides() const {
    return n_predict || temp || top_p || top_k || frequency_penalty ||
           presence_penalty || repeat_penalty || seed || grammar ||
           json_schema || reasoning_budget;
  }
};

/// The render-time subset of a request's `GenerationParams`.
inline RenderOverrides renderOverridesFrom(const GenerationParams& p) {
  return RenderOverrides{
      .toolChoice = p.tool_choice,
      .parallelToolCalls = p.parallel_tool_calls,
      .reasoningEffort = p.reasoning_effort,
      .jsonSchema = p.json_schema,
      .continueFinalMessage = p.continue_final_message.value_or(false)};
}

struct CommonSamplerDeleter {
  void operator()(common_sampler* ptr) {
    if (ptr != nullptr) {
      common_sampler_free(ptr);
    }
  }
};
using CommonSamplerPtr = std::unique_ptr<common_sampler, CommonSamplerDeleter>;

class LlamaBatch {
  llama_batch batch_;
  bool initialized_ = false;
  int32_t capacity_ = 0;

public:
  LlamaBatch() noexcept : batch_{}, initialized_(false) {}

  LlamaBatch(int32_t nTokens, int32_t embd, int32_t nSeqMax)
      : batch_(llama_batch_init(nTokens, embd, nSeqMax)), initialized_(true),
        capacity_(nTokens) {}

  LlamaBatch(LlamaBatch&& other) noexcept
      : batch_(other.batch_), initialized_(other.initialized_),
        capacity_(other.capacity_) {
    other.batch_ = llama_batch{};
    other.initialized_ = false;
    other.capacity_ = 0;
  }

  LlamaBatch& operator=(LlamaBatch&& other) noexcept {
    if (this != &other) {
      if (initialized_) {
        llama_batch_free(batch_);
      }
      batch_ = other.batch_;
      initialized_ = other.initialized_;
      capacity_ = other.capacity_;
      other.batch_ = llama_batch{};
      other.initialized_ = false;
      other.capacity_ = 0;
    }
    return *this;
  }

  LlamaBatch(const LlamaBatch&) = delete;
  LlamaBatch& operator=(const LlamaBatch&) = delete;

  ~LlamaBatch() {
    if (initialized_) {
      llama_batch_free(batch_);
    }
  }

  llama_batch* get() noexcept { return &batch_; }
  const llama_batch* get() const noexcept { return &batch_; }

  llama_batch& operator*() noexcept { return batch_; }
  const llama_batch& operator*() const noexcept { return batch_; }

  llama_batch* operator->() noexcept { return &batch_; }
  const llama_batch* operator->() const noexcept { return &batch_; }

  [[nodiscard]] int32_t capacity() const noexcept { return capacity_; }
};

struct LlmModelContext {
  llama_model* model = nullptr;
  llama_context* lctx = nullptr;
  const llama_vocab* vocab = nullptr;
  /// Speculative decoding for this model; null when it is off. Owned by the
  /// context that owns `lctx`, which outlives every sequence driver.
  qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime* speculative =
      nullptr;
};

/// Canonical layout of the per-session cache metadata that every cache
/// (de)serializer must persist and restore. Any driver implementing
class LlmContext { // NOLINT(cppcoreguidelines-special-member-functions)
public:
  using CancelRequested = std::function<bool()>;

  LlmContext() = default;
  LlmContext(const LlmContext&) = delete;
  LlmContext& operator=(const LlmContext&) = delete;
  LlmContext(LlmContext&&) = delete;
  LlmContext& operator=(LlmContext&&) = delete;
  /**
   * The destructor. It destroys the context.
   *
   */
  virtual ~LlmContext() = default;

  struct EvalMessageResult {
    bool ok = true;
    bool cancelled = false;
    bool rollbackOk = true;
  };

  /**
   * The eval message method. It evaluates the message and updates the context.
   *
   * @param chatMsgs - chat messages.
   * @param isCacheLoaded - whether the cache is loaded.
   * @param prefill - whether to only prefill context without generation setup.
   * @return - ok=false when inference is stopped during prefill;
   * cancelled=true when stopped by user cancellation; rollbackOk=false when a
   * cancellation could not restore the pre-request recurrent state and callers
   * must reset live state and invalidate cache persistence for this request.
   */
  virtual EvalMessageResult evalMessage(
      const std::vector<common_chat_msg>& chatMsgs, bool isCacheLoaded,
      bool prefill, const CancelRequested& cancelRequested = {}) = 0;

  /**
   * The eval message with tools method. It evaluates the message with tools and
   * updates the context.
   *
   * @param chatMsgs - chat messages.
   * @param tools - tools.
   * @param isCacheLoaded - whether the cache is loaded.
   * @param prefill - whether to only prefill context without generation setup.
   * @return - eval result (success / cancellation / rollback status).
   */
  virtual EvalMessageResult evalMessageWithTools(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools, bool isCacheLoaded,
      bool prefill, const CancelRequested& cancelRequested = {}) = 0;

  struct GenerateResponseResult {
    bool ok = true;
    bool cancelled = false;
    bool rollbackOk = true;
  };

  /**
   * The generate response method. It generates the response token by token.
   *
   * @param outputCallback - the output callback.
   * @return - cancelled=true when generation was stopped by user cancellation;
   * rollbackOk=false when a cancellation or prediction-limit truncation inside
   * reasoning could not restore the pre-request recurrent state and callers
   * must skip cache persistence for this request. Generation-time context
   * exhaustion is a successful terminal outcome exposed through runtime stats;
   * prompt admission overflow still throws before this method runs.
   */
  virtual GenerateResponseResult generateResponse(
      const std::function<void(const std::string&)>& outputCallback) = 0;

  /**
   * The stop method. It stops the model inference.
   */
  virtual void stop() = 0;

  /**
   * Clears a pending stop request no run consumed. stop() only sets a flag
   * read at fixed points of the eval loop, so a cancel landing after a run's
   * last check (its completion tail) survives it; the next run must start
   * unpoisoned.
   */
  virtual void resetStopFlag() = 0;

  /**
   * The get context method. It returns the context.
   *
   * @return - the context.
   */
  virtual llama_context* getCtx() = 0;

  /**
   * The get model method. It returns the underlying llama_model pointer.
   */
  virtual llama_model* getModel() = 0;

  /**
   * The get params method. It returns a reference to the common parameters
   * associated with this context.
   */
  virtual common_params& getParams() = 0;

  /**
   * Whether backend samplers were handed to the llama context when it was
   * created, which keeps only a sampler's output instead of each step's raw
   * logits. Read once at construction: `getParams().sampling.backend_sampling`
   * is cleared in place by fabric's `common_sampler_init` while the samplers
   * stay attached. Fabric can still decline a sampler (tensor split, or a chain
   * it cannot offload), so this errs towards true. Meaningful on the context
   * that owns the llama context; per-sequence drivers report false.
   */
  [[nodiscard]] virtual bool samplesOnBackend() const = 0;

  /**
   * Speculative decoding state shared by every sequence of this context;
   * null when speculative decoding is off.
   */
  [[nodiscard]] virtual qvac_lib_inference_addon_llama::speculative::
      SpeculativeRuntime*
      getSpeculative() const = 0;

  /**
   * The llama-side sequence id this context owns (0 for the single-prompt
   * path, the scheduler-assigned slot id under continuous batching). Used as
   * the `seq_id` argument when persisting/restoring per-sequence cache state.
   */
  [[nodiscard]] llama_seq_id getSeqId() const { return seqId_; }

  /**
   * The get nPast method. It returns the nPast.
   *
   * @return - the nPast.
   */
  [[nodiscard]] virtual llama_pos getNPast() const = 0;

  /**
   * The set nPast method. It sets the nPast.
   *
   * @param nPast - the nPast.
   */
  virtual void setNPast(llama_pos nPast) = 0;

  /**
   * Get the physical KV-cache token usage. This differs from nPast for
   * multimodal M-RoPE prompts where image embeddings can occupy more KV cells
   * than their positional span.
   */
  [[nodiscard]] virtual llama_pos getCacheTokens() const { return getNPast(); }

  /**
   * Set the physical KV-cache token usage.
   */
  virtual void setCacheTokens(llama_pos cacheTokens) { setNPast(cacheTokens); }

  /**
   * Versioned token/media ledger embedded in the same sequence-state file as
   * KV/recurrent state.
   */
  [[nodiscard]] virtual std::vector<llama_token> cacheStateTokens() const = 0;
  virtual void
  restoreCacheStateTokens(const std::vector<llama_token>& tokens) = 0;
  virtual void clearCacheReconciliationState() {}
  [[nodiscard]] virtual bool rollbackFailedRequest() { return true; }
  [[nodiscard]] virtual bool shouldPersistAfterFinalize() const { return true; }

  /// Cached requests carry the complete authoritative prompt. The model and
  /// scheduler set this before rendering so uncached callers retain their
  /// existing behavior.
  virtual void setCacheReconciliationEnabled(bool enabled) { (void)enabled; }

  /// See `SequenceDriver::sharesCacheAcrossKeys`.
  [[nodiscard]] virtual bool sharesCacheAcrossKeys() const { return false; }

  /// See `SequenceDriver::setSharesCacheAcrossKeys`.
  virtual void setSharesCacheAcrossKeys(bool shares) { (void)shares; }

  /// See `SequenceDriver::setCacheSourceProvider`.
  virtual void setCacheSourceProvider(
      qvac_lib_inference_addon_llama::cache::CacheSourceProvider provider) {
    (void)provider;
  }

  /// Ends the per-request state like `resetState`, but keeps the sequence
  /// memory and the ledger describing it, so the next request can reuse the
  /// prefix it shares with them whatever its `cacheKey`. Contexts that do
  /// not share their cache across keys reset fully.
  virtual void resetStateKeepingMemory(bool resetStats) {
    resetState(resetStats);
  }

  /// True while the memory holds another conversation's state that no
  /// request has reconciled against its own prompt yet: a conversation set
  /// aside in place or a donor just copied in. It belongs to no key, so it
  /// must not be saved as the active key's.
  [[nodiscard]] virtual bool holdsBorrowedState() const { return false; }

  /// Process-local checkpoint policy (count, byte budget, storage); see
  /// `cache::parseCheckpointPolicy`. Set once at model load.
  virtual void setCacheCheckpointPolicy(
      const qvac_lib_inference_addon_llama::cache::CheckpointPolicy& policy) {
    (void)policy;
  }

  /// The reasoning markers of an earlier assistant turn, read from the chat
  /// template once at load (`utils::historyReasoningTags`); `std::nullopt`
  /// when the model has no known reasoning channel.
  [[nodiscard]] virtual std::optional<
      qvac_lib_inference_addon_llama::utils::ReasoningTags>
  historyReasoningTags() const {
    return std::nullopt;
  }

  /// Tokens @p chatMsgs and @p tools take as the opening request of a fresh
  /// conversation, BOS included (`utils::countRenderedChatTokens`). Reads
  /// only what is fixed at load, so it is safe beside an in-flight request.
  [[nodiscard]] virtual size_t countChatTokens(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools) const = 0;

  /**
   * Number of renders in the most recent request where the chat template
   * rejected the tool definitions and the prompt was produced without them.
   * 0 when no tools were sent or the template accepted them.
   */
  [[nodiscard]] virtual int32_t getToolDefinitionsDropped() const { return 0; }
  virtual void resetToolDefinitionsDropped() {}

  /**
   * Install the per-request render overrides (`json_schema`, `tool_choice`)
   * consumed by the next `tokenizeChat`. Pass a default-constructed value to
   * clear. Default no-op for contexts that do not render chat templates.
   */
  virtual void setRenderOverrides(RenderOverrides overrides) {
    (void)overrides;
  }

  /// Reports the top @p topK log-probabilities of each sampled token to
  /// @p callback; 0 turns it off. Set and cleared like the render overrides.
  virtual void setTokenLogprobs(int topK, TokenLogprobsCallback callback) {
    (void)topK;
    (void)callback;
  }

  /**
   * Why the most recent generation stopped (`None` when no generation
   * has run or the context does not track it). Surfaced to runtime
   * stats as `stopReason` so callers can distinguish a prediction-limit
   * cutoff from a model-signalled EOS.
   */
  [[nodiscard]] virtual GenerationStopReason getGenerationStopReason() const {
    return GenerationStopReason::None;
  }

  /**
   * Tokens the most recent single-prompt inference actually generated.
   *
   * llama's `n_eval` cannot answer this. It counts decodes whose batch held
   * exactly one token (`llama-context.cpp`: `n_queued_tokens == 1`), so it
   * measures batch shape, not meaning. Generation happens to decode one at a
   * time, which is why the two used to agree. Counting where the tokens are
   * produced keeps the stat honest regardless of later cache maintenance.
   */
  [[nodiscard]] virtual int32_t lastGeneratedTokenCount() const {
    return lastGeneratedTokenCount_;
  }

  /**
   * Speculative-decoding counters of the most recent generation; empty when
   * speculative decoding is off.
   */
  [[nodiscard]] virtual qvac_lib_inference_addon_llama::speculative::
      SpeculativeStats
      speculativeStats() const {
    return {};
  }

  /**
   * Prompt tokens the most recent single-prompt prefill decoded, and the
   * wall-clock milliseconds it took (synchronized), and the milliseconds its
   * generation took. Measured here rather than read from llama's perf
   * counters for the same reason as `lastGeneratedTokenCount`: llama books a
   * decode of exactly one token as generation, so a prompt that was cached
   * but for the one token re-decoded for logits reported no prompt work at
   * all. llama-server times its slots itself for the same reason.
   */
  [[nodiscard]] int64_t lastPromptTokenCount() const {
    return lastPromptTokenCount_;
  }
  [[nodiscard]] double lastPromptEvalMs() const { return lastPromptEvalMs_; }
  [[nodiscard]] double lastGenerationMs() const { return lastGenerationMs_; }

protected:
  int32_t lastGeneratedTokenCount_ = 0;
  int64_t lastPromptTokenCount_ = 0;
  double lastPromptEvalMs_ = 0.0;
  double lastGenerationMs_ = 0.0;

public:
  /**
   * Wall-clock milliseconds spent in the vision encoder (mtmd/CLIP ViT
   * forward + projection) during the most recent inference. 0 for
   * text-only contexts, which never run a vision encoder.
   */
  [[nodiscard]] virtual double getVisionEncodeMs() const { return 0.0; }

  /**
   * Number of vision-encode slices (image chunks encoded) in the most recent
   * inference — the `tiles` the report shows next to the encode time. 0 for
   * text-only contexts.
   */
  [[nodiscard]] virtual int32_t getVisionEncodeTiles() const { return 0; }

  /**
   * Reset the vision-encode accumulators (ms + slice count) to zero. Called at
   * the start of each inference. No-op for text-only contexts.
   */
  virtual void resetVisionEncodeMs() {}

  /**
   * The load media method. It loads the media from memory buffer.
   * Default implementation does nothing (for text-only contexts).
   * Override in multimodal contexts to provide media loading functionality.
   *
   * @param media - the media memory buffer.
   * @throws std::runtime_error if media loading fails in multimodal contexts
   */
  virtual void loadMedia(const std::vector<uint8_t>& media) {};

  /**
   * The load media method. It loads the media from file.
   * Default implementation does nothing (for text-only contexts).
   * Override in multimodal contexts to provide media loading functionality.
   *
   * @param fname - the file name.
   * @throws std::runtime_error if media loading fails in multimodal contexts
   */
  virtual void loadMedia(const std::string& fname) {};

  /**
   * Apply per-inference generation parameter overrides and return a callable
   * that restores the original (load-time) values when invoked.
   * Default implementation is a no-op (e.g. for multimodal contexts).
   *
   * @param params - the generation parameter overrides to apply.
   * @return a callable that restores original parameters; safe to call
   *         multiple times (subsequent calls are no-ops).
   */
  virtual std::function<void()>
  applyGenerationParams(const GenerationParams& params) {
    return []() {};
  }

  /**
   * The reset state method. It resets the context.
   *
   */
  virtual void resetState(bool resetStats) = 0;

  /**
   * Remove the last N tokens from the model context.
   * This decrements nPast and removes the tokens from the KV cache.
   *
   * @param count - the number of tokens to remove
   * @return the actual number of tokens removed (may be less than requested if
   * not enough tokens exist)
   */
  virtual llama_pos removeLastNTokens(llama_pos count) = 0;

  /**
   * The reset media method. It resets the media.
   *
   */
  virtual void resetMedia() {};

  /// Loaded multimodal (mmproj) context this LLM context can hand to
  /// per-slot batch drivers, or null for text-only contexts. Used by the
  /// scheduler factory to detect media capability without a `dynamic_cast`.
  [[nodiscard]] virtual mtmd_context* visionContext() const { return nullptr; }

protected:
  void clearSequenceMemory(
      llama_context* lctx, llama_pos startPos = -1,
      llama_pos endPos = -1) const {
    if (auto* mem = llama_get_memory(lctx); mem == nullptr) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          qvac_errors::general_error::toString(
              qvac_errors::general_error::InternalError),
          "LlmContext: llama memory is null while clearing sequence");
    } else if (!llama_memory_seq_rm(mem, seqId_, startPos, endPos)) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          qvac_errors::general_error::toString(
              qvac_errors::general_error::InternalError),
          "LlmContext: failed to clear sequence from KV memory");
    }
  }

  /// Whether trimming this sequence back to `pos` leaves the attention
  /// window in front of it intact. Sliding-window layers (without
  /// `swa_full`) evict cells older than `n_swa` positions as decoding moves
  /// on, and a tail trim cannot bring them back. Same test llama-server
  /// applies before reusing a cached prefix.
  [[nodiscard]] bool
  canTrimSequenceTo(llama_context* lctx, llama_pos pos) const {
    const int32_t nSwa = llama_model_n_swa(llama_get_model(lctx));
    if (nSwa <= 0) {
      return true;
    }
    auto* mem = llama_get_memory(lctx);
    if (mem == nullptr) {
      return false;
    }
    return llama_memory_seq_pos_min(mem, seqId_) <=
           std::max<llama_pos>(0, pos - nSwa);
  }

  /// llama-side sequence id this context owns. Stamped onto every
  /// token added to a `llama_batch` and used as the `seq_id` argument
  /// to `llama_memory_seq_*` calls. Defaults to 0 so the legacy
  /// single-prompt path (one `LlmContext` per `llama_context`) keeps
  /// its old "always seq 0" behaviour byte-for-byte. Per-slot
  /// instances under `ContinuousBatchScheduler` set this to their
  /// scheduler-assigned slot id at construction.
  llama_seq_id seqId_ = 0;
};
