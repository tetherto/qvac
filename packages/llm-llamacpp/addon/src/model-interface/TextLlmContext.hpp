#pragma once

#include <algorithm>
#include <atomic>
#include <deque>
#include <optional>
#include <set>
#include <utility>
#include <vector>

#include <llama.h>

#include "../utils/ChatTemplateUtils.hpp"
#include "../utils/ReasoningUtils.hpp"
#include "../utils/RequestRollbackState.hpp"
#include "../utils/SequenceStateSnapshot.hpp"
#include "../utils/UTF8TokenBuffer.hpp"
#include "LlmContext.hpp"
#include "SequenceDriver.hpp"
#include "SpeculativeRuntime.hpp"
#include "SpeculativeSequence.hpp"
#include "common/common.h"
#include "inference-addon-cpp/Logger.hpp"

/// Concrete text-only LLM context. Implements both the legacy
/// `LlmContext` API (driven by the single-prompt path in `LlamaModel`)
/// and the per-sequence `SequenceDriver` API (driven by the
/// `ContinuousBatchScheduler`). The overlapping state-query methods
/// (`getNPast`) appear on both
/// bases; a single override below satisfies both vtables.
class TextLlmContext : public LlmContext, public SequenceDriver {
public:
  TextLlmContext(const TextLlmContext&) = delete;
  TextLlmContext& operator=(const TextLlmContext&) = delete;
  TextLlmContext(TextLlmContext&&) = delete;
  TextLlmContext& operator=(TextLlmContext&&) = delete;
  // Constructor
  TextLlmContext(
      common_params& commonParams, common_init_result_ptr llamaInit,
      std::unique_ptr<
          qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
          speculative = nullptr);
  TextLlmContext(
      const common_params& commonParams, const LlmModelContext& shared,
      llama_seq_id seqId, llama_pos perSeqCtxCeiling = -1);

  // Destructor
  ~TextLlmContext() override;

  /**
   * The eval message method. It evaluates the message and updates the context.
   *
   * @param chatMsgs - chat messages.
   * @param is_cache_loaded - whether the cache is loaded.
   * @param prefill - whether to only prefill context without generation setup.
   * @return - eval result (success / cancellation / rollback status).
   */
  EvalMessageResult evalMessage(
      const std::vector<common_chat_msg>& chatMsgs, bool isCacheLoaded,
      bool prefill, const CancelRequested& cancelRequested = {}) override;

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
  EvalMessageResult evalMessageWithTools(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools, bool isCacheLoaded,
      bool prefill, const CancelRequested& cancelRequested = {}) override;

  /**
   * The generate response method. It generates the response token by token.
   *
   * @param output_callback - the output callback.
   * @return - generation result (success / cancellation / rollback status).
   */
  GenerateResponseResult generateResponse(
      const std::function<void(const std::string&)>& outputCallback) override;

  std::function<void()>
  applyGenerationParams(const GenerationParams& overrides) override;

  /**
   * The stop method. It stops the model inference.
   */
  void stop() override;

  void resetStopFlag() override;

  /**
   * The get context method. It returns the context.
   *
   * @return - the context.
   */
  llama_context* getCtx() override;

  /**
   * Access the underlying llama model pointer.
   */
  llama_model* getModel() override { return modelCtx_.model; }
  [[nodiscard]] qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime*
  getSpeculative() const override {
    return modelCtx_.speculative;
  }
  [[nodiscard]] qvac_lib_inference_addon_llama::speculative::SpeculativeStats
  speculativeStats() const override {
    return spec_.stats();
  }
  [[nodiscard]] bool speculativeEnabled() const override {
    return spec_.enabled();
  }
  bool prepareSpeculativeDraft(
      llama_pos pos, llama_token sampled, unsigned generatedTokens) override;
  void finishSpeculativeDraft() override { spec_.afterDraft(); }
  [[nodiscard]] std::vector<llama_token> speculativeDraft() const override {
    return spec_.draft();
  }
  void discardSpeculativeDraft() override { spec_.discardDraft(); }
  DraftStepResult onDraftLogitsReady(
      int firstLogitIdx, llama_pos posBefore, unsigned generatedBefore,
      const std::function<void(const std::string&)>& outputCallback) override;

  /**
   * Access the mutable common parameters associated with this context.
   */
  common_params& getParams() override { return params_; }

  /**
   * The get n_past method. It returns the n_past.
   *
   * @return - the n_past.
   */
  [[nodiscard]] llama_pos getNPast() const override;

  /**
   * The set n_past method. It sets the n_past.
   *
   * @param n_past - the n_past.
   */
  void setNPast(llama_pos nPast) override;

  [[nodiscard]] int32_t getToolDefinitionsDropped() const override;
  void resetToolDefinitionsDropped() override;

  void setRenderOverrides(RenderOverrides overrides) override {
    renderOverrides_ = std::move(overrides);
  }

  void setTokenLogprobs(int topK, TokenLogprobsCallback callback) override {
    topLogprobs_ = topK;
    logprobsCallback_ = std::move(callback);
  }

  [[nodiscard]] GenerationStopReason getGenerationStopReason() const override {
    return generationStopReason_;
  }

  void setCacheReconciliationEnabled(bool enabled) override {
    cacheReconciliationEnabled_ = enabled;
  }
  /// Every decoder-only text model, unless the load turned it off: the ledger
  /// describes its memory exactly, whichever request left it there.
  /// Encoder-decoder models encode each prompt afresh.
  [[nodiscard]] bool sharesCacheAcrossKeys() const override {
    return cacheSharedAcrossKeys_ && !llama_model_has_encoder(modelCtx_.model);
  }
  void setSharesCacheAcrossKeys(bool shares) override {
    cacheSharedAcrossKeys_ = shares;
  }
  void setCacheSourceProvider(
      qvac_lib_inference_addon_llama::cache::CacheSourceProvider provider)
      override {
    cacheSourceProvider_ = std::move(provider);
  }
  void resetStateKeepingMemory(bool resetStats) override;
  [[nodiscard]] bool holdsBorrowedState() const override {
    return residentStateBorrowed_;
  }
  void setCacheCheckpointPolicy(
      const qvac_lib_inference_addon_llama::cache::CheckpointPolicy& policy)
      override {
    cacheCheckpointPolicy_ = policy;
    requestRollback_.setStorage(policy.storage, policy.directory);
  }
  [[nodiscard]] std::vector<llama_token> cacheStateTokens() const override;
  void restoreCacheStateTokens(const std::vector<llama_token>& tokens) override;
  void clearCacheReconciliationState() override;
  [[nodiscard]] bool rollbackFailedRequest() override;
  [[nodiscard]] bool shouldPersistAfterFinalize() const override {
    return !cacheRequestRolledBack_;
  }

  /**
   * The reset state method. It resets the context.
   *
   * @param resetStats - whether to reset performance statistics
   */
  void resetState(bool resetStats) override;

  /**
   * Remove the last N tokens from the model context.
   * This decrements n_past and removes the tokens from the KV cache.
   *
   * @param count - the number of tokens to remove
   * @return the actual number of tokens removed (may be less than requested if
   * not enough tokens exist)
   */
  llama_pos removeLastNTokens(llama_pos count) override;

  PrefillPlan preparePrefill(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools,
      const std::vector<std::vector<uint8_t>>& media,
      const std::vector<PlannedMedia>& mediaPlan, bool isCacheLoaded,
      bool isPrefillOnlyRequest) override;

  void onPrefillComplete(llama_pos currentPos, size_t prefillKvCells) override;

  void syncPosition(llama_pos currentPos) override;

  void captureHistoryCheckpoint(llama_pos pos) override;

  void capturePrefixCheckpoint(llama_pos pos);

  bool adoptResidentState(const std::vector<llama_token>& stateTokens) override;
  [[nodiscard]] std::vector<llama_token> residentStateTokens() const override;

  void adoptCheckpoints(
      qvac_lib_inference_addon_llama::cache::Checkpoints checkpoints) override {
    if (takesHistoryCheckpoints()) {
      cacheCheckpoints_ = std::move(checkpoints);
    }
  }
  qvac_lib_inference_addon_llama::cache::Checkpoints
  releaseCheckpoints() override {
    return std::exchange(cacheCheckpoints_, {});
  }
  void appendCheckpointsToCacheFile(const std::string& path) const override;
  void adoptCheckpointsFromCacheFile(
      const std::string& path, uint64_t offset) override;
  [[nodiscard]] std::optional<
      qvac_lib_inference_addon_llama::utils::ReasoningTags>
  historyReasoningTags() const override {
    return historyReasoningTags_;
  }
  [[nodiscard]] bool samplesOnBackend() const override {
    return samplesOnBackend_;
  }
  [[nodiscard]] size_t countChatTokens(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools) const override;

  SequenceStepResult onLogitsReady(
      int logitIdx, unsigned generatedAfterAccept,
      const std::function<void(const std::string&)>& outputCallback,
      LlamaBatch* inlineDecodeBatch = nullptr) override;

  void onSequenceEnd(
      const std::function<void(const std::string&)>& outputCallback) override;

  [[nodiscard]] bool onGenerationFinished(
      const std::function<void(const std::string&)>& outputCallback,
      GenerationStopReason terminalReason =
          GenerationStopReason::None) override;

  [[nodiscard]] bool onCancel(
      const std::function<void(const std::string&)>& outputCallback) override;
  [[nodiscard]] bool onFailure(
      const std::function<void(const std::string&)>& outputCallback) override;

  [[nodiscard]] bool
  loadCache(const std::string& cacheKey, bool adoptFileCheckpoints) override;
  void saveCache(const std::string& cacheKey) const override;

  void snapshotPreRequestCursor() override;
  void snapshotPreRequestRollbackAnchor() override;

  /// Requests that started from another conversation's state.
  [[nodiscard]] size_t donorAdoptionsForTesting() const noexcept {
    return donorAdoptions_;
  }
  /// Entries the last prompt reconciliation kept resident (0 = cold).
  [[nodiscard]] size_t lastCacheReuseForTesting() const noexcept {
    return lastCacheReuse_;
  }
  [[nodiscard]] size_t cacheCheckpointCountForTesting() const noexcept {
    return cacheCheckpoints_.size();
  }
  [[nodiscard]] size_t sharedPrefixCheckpointCountForTesting() const noexcept {
    return static_cast<size_t>(std::count_if(
        cacheCheckpoints_.begin(),
        cacheCheckpoints_.end(),
        [](const CacheCheckpoint& kept) { return kept.sharedPrefix; }));
  }
  /// How many times a load read the checkpoint section of its cacheKey file.
  [[nodiscard]] size_t fileCheckpointReadsForTesting() const noexcept {
    return fileCheckpointReads_;
  }
  /// True while the active cache request holds a pre-request full-state
  /// dump. Lets tests prove pure-attention append-only requests never write
  /// one and roll back with a tail trim instead.
  [[nodiscard]] bool hasPreRequestCacheSnapshotForTesting() const noexcept {
    return !preRequestCacheSnapshot_.empty();
  }
  /// Forces this context's tools-dropped count, so a test can give a slot a
  /// known value without needing a chat template that actually rejects tool
  /// definitions — unreachable through the addon's config, since fabric
  /// defaults `use_jinja` to true and `--chat-template` is not registered for
  /// `LLAMA_EXAMPLE_COMMON`. Used to prove the count is reported per request
  /// rather than aggregated across concurrent ones.
  void forceToolDefinitionsDroppedForTesting(int32_t value) noexcept {
    toolDefinitionsDropped_ = value;
  }
  /// The live sampler, for tests that have to probe fabric-side sampler state
  /// no field on this class mirrors — the reasoning-budget matcher's, in
  /// particular. Null when a failed restore left the context without one.
  [[nodiscard]] common_sampler* samplerForTesting() const noexcept {
    return smpl_.get();
  }

private:
  /**
   * The check antiprompt method. It checks the antiprompt.
   *
   * @param unemittedTail - accepted tokens at the end of the sampler history
   * that are not streamed yet (speculative verification accepts a run at
   * once); they are left out of the check.
   * @param emitted - the token being streamed; required when
   * `unemittedTail > 0`, since it is then not the history's last token.
   * @return - true if the antiprompt is found, false otherwise.
   */
  bool checkAntiprompt(
      size_t unemittedTail = 0, llama_token emitted = LLAMA_TOKEN_NULL);

  /**
   * The Tokenize chat method. It tokenizes the chat.
   *
   * @param chatMsgs - chat messages.
   * @param inputTokens - output tokens.
   * @param isCacheLoaded - whether the cache is loaded.
   */
  void tokenizeChat(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools,
      std::vector<llama_token>& inputTokens, bool isCacheLoaded);

  // Ensures `smpl_` is non-null, which a failed per-request restore can leave
  // it. Attempts one rebuild from the current sampling params and throws if
  // that fails too. Called at request entry so the failure is a StatusError
  // rather than a null dereference inside fabric's sampler.
  void requireSampler();

  void flushPendingUtf8ToCallback(
      const std::function<void(const std::string&)>& outputCallback);
  void emitOutputPiece(
      const std::function<void(const std::string&)>& outputCallback,
      const std::string& text);
  void initializeCommonState();
  [[nodiscard]] llama_pos ctxCeiling() const;

  // Reasoning-channel tracking is retained for output parsing and stop
  // handling. Generated reasoning stays resident until the next complete
  // prompt is reconciled against the cache ledger.
  [[nodiscard]] bool rollbackCurrentRequest(
      const std::function<void(const std::string&)>& outputCallback);
  // Cancel after prefill completed: keep the prompt and streamed tokens
  // resident (and commit the cache transaction when one is active).
  [[nodiscard]] bool commitCancelledRequest(
      const std::function<void(const std::string&)>& outputCallback);
  // `fallbackTags` is the model-family reasoning channel, resolved by the
  // caller so `configureTemplateDerivedSampling` can build the
  // reasoning-budget markers from the same value.
  void configureReasoningTags(
      const std::string& thinkingStartTag, const std::string& thinkingEndTag,
      const std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>&
          fallbackTags);

  using CacheCheckpoint = qvac_lib_inference_addon_llama::cache::Checkpoint;
  void beginCacheRequest();
  void capturePreRequestCacheSnapshot();
  std::vector<llama_token> reconcilePrompt(
      const std::vector<llama_token>& fullPrompt, bool isPrefillOnlyRequest);
  void rebuildSamplerFromLedger(
      const qvac_lib_inference_addon_llama::cache::Ledger& ledger);
  /// Asks `cacheSourceProvider_` for a state that serves more of `fullPrompt`
  /// than this sequence does, and starts the request from a copy of it.
  /// `MtmdLlmContext` repeats this, `adoptDonorState` and
  /// `resetStateKeepingMemory`: a change to one belongs in both.
  void adoptBestCacheSource(
      const qvac_lib_inference_addon_llama::cache::Ledger& fullPrompt,
      bool isPrefillOnlyRequest);
  /// Replaces this sequence's state with a copy of `donor`, cut back to a
  /// checkpoint within the prefix it shares with `prompt` (on full-state
  /// memory, the servable prompt) when the memory cannot be trimmed there.
  /// False when the copy cannot be used: the sequence then holds what it held
  /// if `keepOwnOnFailure`, and nothing otherwise.
  bool adoptDonorState(
      const qvac_lib_inference_addon_llama::cache::DonorState& donor,
      const qvac_lib_inference_addon_llama::cache::Ledger& prompt,
      bool keepOwnOnFailure);
  void commitCacheRequest();
  bool restorePreRequestCacheState();
  // Checks a state `loadCache` or `adoptResidentState` just put in memory
  // against its ledger `stateTokens` and adopts the ledger; throws
  // UnableToLoadSessionFile / ContextLengthExeeded naming `cacheKey`.
  void acceptRestoredState(
      const std::vector<llama_token>& stateTokens, const std::string& cacheKey);
  void appendResidentToken(llama_token token);
  /// Batch-path ledger bookkeeping. The scheduler decodes a sample only after
  /// `onLogitsReady` returns it, and reports the decode through
  /// `syncPosition`. A sample is held here until a synced position shows it
  /// was decoded, so the ledger only ever describes decoded memory. A sample
  /// that is never decoded (a terminal token, a cancel before the next step)
  /// is discarded when the request commits or rolls back.
  void holdPendingResidentToken(llama_token token, llama_pos sampledAt);
  void confirmPendingResidentToken(llama_pos decodedPos);
  void discardPendingResidentToken();
  SequenceStepResult sampleFromLogits(
      int logitIdx, unsigned generatedAfterAccept,
      const std::function<void(const std::string&)>& outputCallback,
      LlamaBatch* inlineDecodeBatch);
  /// Streams a token the sampler already accepted and applies the stop
  /// conditions; the part of `sampleFromLogits` after sampling, shared with
  /// speculative verification, which samples several tokens at once.
  /// `unemittedTail` counts the accepted tokens after `tokenId` (see
  /// `checkAntiprompt`).
  SequenceStepResult emitSampledToken(
      llama_token tokenId, unsigned generatedAfterAccept,
      const std::function<void(const std::string&)>& outputCallback,
      LlamaBatch* inlineDecodeBatch, size_t unemittedTail = 0);
  /// Single-prompt generation loop with speculative decoding: llama-server's
  /// draft / verify / accept cycle on top of the same per-token streaming and
  /// stop handling as the plain loop. Sets `generationStopReason_` like the
  /// plain loop and leaves cancels and the prediction budget to the caller.
  void generateSpeculative(
      const std::function<void(const std::string&)>& outputCallback,
      unsigned& generatedAfterAccept);
  /// Feeds a decoded target batch to the speculative state; throws when the
  /// draft context fails to decode it.
  void processSpeculativeBatch(const llama_batch& batch);

  common_init_result_ptr llamaInit_;
  /// Owned speculative state of the single-prompt context; declared after
  /// `llamaInit_` so the draft context goes before the target context.
  std::unique_ptr<
      qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
      speculative_;
  LlmModelContext modelCtx_;
  CommonSamplerPtr smpl_;

  common_params params_;
  bool samplesOnBackend_ = false;
  common_chat_templates_ptr tmpls_;
  qvac_lib_inference_addon_llama::utils::ReasoningEffortLevels
      reasoningEffortLevels_;
  std::vector<llama_token> antipromptTokens_;
  // Per-request stop strings supplied by the chat template
  // (`common_chat_params::additional_stops`). Refreshed on every
  // `tokenizeChat`, unlike the load-time `params_.antiprompt`.
  std::vector<std::string> templateStops_;
  std::vector<llama_token> templateStopTokens_;
  // Lowercased copy of the caller-supplied antiprompts only. Those match
  // case-insensitively and are constant for a whole generation, so the fold is
  // done once rather than in `checkAntiprompt`'s per-token scan. There is
  // deliberately no twin for `templateStops_`: template delimiters match
  // byte-for-byte (see `utils::matchesAnyStopString`).
  std::vector<std::string> antipromptLower_;
  // Renders in the current request where the template dropped the tools.
  int32_t toolDefinitionsDropped_ = 0;
  // Per-request `tool_choice` for the chat-template render.
  RenderOverrides renderOverrides_;
  int topLogprobs_ = 0;
  TokenLogprobsCallback logprobsCallback_;

  llama_pos nPast_ = 0;
  llama_pos perSeqCtxCeiling_ = -1;
  // Snapshot of `nPast_` at `evalMessageWithTools` entry. Restored by
  // `onCancel` to roll back to the pre-request cursor.
  llama_pos preRequestNPast_ = 0;
  GenerationStopReason generationStopReason_ = GenerationStopReason::None;

  // UTF-8 token buffer for handling incomplete emoji sequences
  qvac_lib_inference_addon_llama::UTF8TokenBuffer utf8Buffer_;

  /// Speculative draft / verify state of this sequence; disabled when the
  /// model has no speculative runtime.
  qvac_lib_inference_addon_llama::speculative::SpeculativeSequence spec_;

  // Reasoning channel detection state (Qwen3 / Gemma 4 / ...). Empty
  // tags when the active model has no recognised channel.
  qvac_lib_inference_addon_llama::utils::ReasoningState reasoningState_;
  bool reasoningEnabled_ = false;
  // Reasoning markers of an earlier assistant turn, read from the template at
  // load; see `historyReasoningTags`.
  std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>
      historyReasoningTags_;
  // `params_.use_jinja` and `params_.reasoning_budget != 0` at load, for
  // `countChatTokens`: a request rewrites `params_.reasoning_budget` while it
  // runs.
  bool loadUseJinja_ = false;
  bool loadEnableThinking_ = false;

  // GPT-OSS Harmony: <|call|> is a frame delimiter, not a stop signal
  bool isHarmonyModel_ = false;
  llama_token harmonyCallToken_ = LLAMA_TOKEN_NULL;

  // The request's chat-format markers, rendered as text during generation;
  // see `rendersTokenAsText`.
  std::set<llama_token> preservedTokens_;

  // Force-opens the reasoning channel in the prompt suffix. The text mirrors
  // the template-specific visible reasoning opener so consumers see balanced
  // tags.
  bool thinkingForcedOpen_ = false;
  std::string thinkingForcedOpenText_;
  // The opener is owed to this request's stream: set by `onPrefillComplete`,
  // cleared once `generateResponse` or the first `onLogitsReady` emits it.
  bool thinkingOpenerPending_ = false;

  bool cacheReconciliationEnabled_ = false;
  // `cache_share_across_keys`; see `sharesCacheAcrossKeys`.
  bool cacheSharedAcrossKeys_ = true;
  bool cacheRequestActive_ = false;
  bool cacheRequestRolledBack_ = false;
  // Request phase, reset at `preparePrefill` and set by `onPrefillComplete`.
  // A cancel before it rolls the request back to the pre-request state; a
  // cancel after it keeps the prompt and streamed tokens, cached or not.
  bool prefillComplete_ = false;
  qvac_lib_inference_addon_llama::cache::Ledger residentLedger_;
  // See `holdsBorrowedState`.
  bool residentStateBorrowed_ = false;
  llama_token pendingResidentToken_ = LLAMA_TOKEN_NULL;
  // Scope of every rollback snapshot and checkpoint this context takes (see
  // `untrimmableSnapshotScope`). Only meaningful when
  // `needsFullStateSnapshot_`.
  qvac_lib_inference_addon_llama::utils::SnapshotScope snapshotScope_ =
      qvac_lib_inference_addon_llama::utils::SnapshotScope::Full;
  llama_pos pendingResidentTokenPos_ = 0;
  qvac_lib_inference_addon_llama::cache::Ledger pendingPromptLedger_;
  qvac_lib_inference_addon_llama::cache::Ledger preRequestLedger_;
  qvac_lib_inference_addon_llama::utils::SequenceStateSnapshot
      preRequestCacheSnapshot_;
  qvac_lib_inference_addon_llama::cache::Checkpoints cacheCheckpoints_;
  // End-of-history checkpoint of the request in flight (see
  // `captureHistoryCheckpoint`), pushed onto the checkpoints on commit.
  std::optional<CacheCheckpoint> pendingHistoryCheckpoint_;
  // Tokens the template's generation prompt occupies at the end of the last
  // rendered prompt; 0 when there is no end-of-history checkpoint to take.
  size_t generationPromptTokens_ = 0;
  // Ledger entries up to the end of the history for the request in flight;
  // 0 when this request takes no end-of-history checkpoint.
  size_t historyCheckpointEntries_ = 0;
  bool historyEndsAtUserTurn_ = false;
  std::optional<CacheCheckpoint> pendingPrefixCheckpoint_;
  // 0 when this request takes no shared-prefix checkpoint.
  size_t prefixCheckpointEntries_ = 0;
  size_t lastCacheReuse_ = 0;
  size_t donorAdoptions_ = 0;
  qvac_lib_inference_addon_llama::cache::CacheSourceProvider
      cacheSourceProvider_;
  size_t fileCheckpointReads_ = 0;
  qvac_lib_inference_addon_llama::cache::CheckpointPolicy
      cacheCheckpointPolicy_;

  // True when this context's model needs full-state snapshots for request
  // rollback and divergent-history checkpoints because arbitrary tail
  // removal is unsafe. Decided once by `needsFullStateSnapshot` in
  // ModelMemoryPolicy.hpp (recurrent, hybrid, DeepSeek V4, ...); every
  // non-standard memory layout must be added there, not at call sites.
  bool needsFullStateSnapshot_ = false;
  // A sliding-window model: it trims for rollback but takes end-of-history
  // checkpoints (see `takesSlidingWindowCheckpoints`).
  bool slidingWindowCheckpoints_ = false;

  [[nodiscard]] bool takesHistoryCheckpoints() const noexcept {
    return needsFullStateSnapshot_ || slidingWindowCheckpoints_;
  }

  // Tracks whether the current request is prefill-only so the cache
  // transaction can commit immediately after successful prefill.
  bool isPrefillOnlyRequest_ = false;

  // Generic request-entry snapshot for cancellation on memory that cannot
  // remove an arbitrary decoded tail.
  qvac_lib_inference_addon_llama::utils::RequestRollbackState requestRollback_;

  std::atomic<bool> stopGeneration_ = false;
};
