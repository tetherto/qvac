#pragma once

#include <algorithm>
#include <atomic>
#include <deque>
#include <optional>
#include <set>
#include <utility>
#include <vector>

#include <llama.h>
#include <llama/mtmd/mtmd.h>

#include "../utils/ChatTemplateUtils.hpp"
#include "../utils/ReasoningUtils.hpp"
#include "../utils/RequestRollbackState.hpp"
#include "../utils/SequenceStateSnapshot.hpp"
#include "../utils/UTF8TokenBuffer.hpp"
#include "LlmContext.hpp"
#include "SequenceDriver.hpp"
#include "SpeculativeRuntime.hpp"
#include "SpeculativeSequence.hpp"
#include "inference-addon-cpp/Logger.hpp"

/// Positional span paired with the KV-cell count it occupies. The two diverge
/// for M-RoPE media, where image embeddings take more cells than positions.
struct ContextUsage {
  llama_pos pos = 0;
  llama_pos cacheTokens = 0;
};

/// Multimodal LLM context. Implements both the legacy `LlmContext` API
/// (driven by the single-prompt path in `LlamaModel`) and the per-sequence
/// `SequenceDriver` API (driven by the `ContinuousBatchScheduler`).
/// Per-slot driver instances share the model's `mtmd_context` (mmproj
/// weights) instead of loading their own; safe because the scheduler's
/// single worker thread serialises all media encodes.
class MtmdLlmContext : public LlmContext, public SequenceDriver {
public:
  /**
   * The constructor.
   *
   * @param params - the parameters.
   * @param _llama_init - The result of initializing/loading the model using
   * .gguf file(s)
   */
  MtmdLlmContext(
      common_params& commonParams, common_init_result_ptr llamaInit,
      uint64_t maxImagePixels,
      std::unique_ptr<
          qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
          speculative = nullptr);

  /// Per-slot driver constructor for the continuous-batching path. Does
  /// not own llama handles or the vision context; `sharedVision` must
  /// outlive this instance.
  MtmdLlmContext(
      const common_params& commonParams, const LlmModelContext& shared,
      mtmd_context* sharedVision, llama_seq_id seqId,
      llama_pos perSeqCtxCeiling, uint64_t maxImagePixels);

  /**
   * The destructor.
   */
  ~MtmdLlmContext() override;
  MtmdLlmContext(const MtmdLlmContext&) = delete;
  MtmdLlmContext& operator=(const MtmdLlmContext&) = delete;
  MtmdLlmContext(MtmdLlmContext&&) = delete;
  MtmdLlmContext& operator=(MtmdLlmContext&&) = delete;

  /**
   * The eval message method. It evaluates the message.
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
   * The generate response method. It generates the response.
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

  /// SequenceDriver KV-cell usage: M-RoPE media commits more KV cells than
  /// positions, so admission must size the cap from `cacheTokens`, not
  /// `nPast`. Diverges from the base default after a cache load restores
  /// `cacheTokens > nPast`.
  [[nodiscard]] llama_pos getKvCellsUsed() const override;

  /**
   * The set n_past method. It sets the n_past.
   *
   * @param n_past - the n_past.
   */
  void setNPast(llama_pos nPast) override;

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

  /// Entries the last prompt reconciliation kept resident (0 = cold).
  /// Makes the next media chunk fail before it is encoded, as an image
  /// encode running out of memory would, so a test can drive the failure
  /// rollback in the middle of a prompt.
  void failNextMediaChunkForTesting() noexcept {
    failNextMediaChunkForTesting_ = true;
  }
  [[nodiscard]] size_t lastCacheReuseForTesting() const noexcept {
    return pendingReuseEntries_;
  }
  /// Requests that started from another conversation's state.
  [[nodiscard]] size_t donorAdoptionsForTesting() const noexcept {
    return donorAdoptions_;
  }
  [[nodiscard]] size_t sharedPrefixCheckpointCountForTesting() const noexcept {
    return static_cast<size_t>(std::count_if(
        cacheCheckpoints_.begin(),
        cacheCheckpoints_.end(),
        [](const CacheCheckpoint& kept) { return kept.sharedPrefix; }));
  }

  [[nodiscard]] llama_pos getCacheTokens() const override;
  void setCacheTokens(llama_pos cacheTokens) override;

  [[nodiscard]] double getVisionEncodeMs() const override;
  [[nodiscard]] int32_t getVisionEncodeTiles() const override;
  void resetVisionEncodeMs() override;

  [[nodiscard]] int32_t getToolDefinitionsDropped() const override;
  void resetToolDefinitionsDropped() override;

  void setRenderOverrides(RenderOverrides overrides) override {
    renderOverrides_ = std::move(overrides);
  }

  void setTokenLogprobs(int topK, TokenLogprobsCallback callback) override {
    topLogprobs_ = topK;
    logprobsCallback_ = std::move(callback);
  }

  void setCacheReconciliationEnabled(bool enabled) override {
    cacheReconciliationEnabled_ = enabled;
  }
  /// See TextLlmContext: the ledger, media entries included, describes the
  /// memory exactly whichever request left it there.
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

  [[nodiscard]] GenerationStopReason getGenerationStopReason() const override {
    return generationStopReason_;
  }

  /**
   * The load media method. It loads the media from memory buffer.
   *
   * @param media - the media memory buffer.
   */
  void loadMedia(const std::vector<uint8_t>& media) override;

  /**
   * The load media method. It loads the media from file.
   *
   * @param fname - the file name.
   */
  void loadMedia(const std::string& fname) override;

  /**
   * The reset state method. It resets the context.
   *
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

  /**
   * The reset media method. It resets the media.
   *
   */
  void resetMedia() override;

  /// Raw vision context in use: the shared one in per-slot driver mode,
  /// else the owned one. Exposed so `LlamaModel` can hand the loaded
  /// mmproj to per-slot batch drivers.
  [[nodiscard]] mtmd_context* visionContext() const override {
    return sharedVision_ != nullptr ? sharedVision_ : ctxVision_.get();
  }

  // SequenceDriver interface (continuous-batching path)

  PrefillPlan preparePrefill(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools,
      const std::vector<std::vector<uint8_t>>& media,
      const std::vector<PlannedMedia>& mediaPlan, bool isCacheLoaded,
      bool isPrefillOnlyRequest) override;

  llama_pos evalMediaSegment(size_t mediaIndex, llama_pos pos) override;

  void onPrefillComplete(llama_pos currentPos, size_t prefillKvCells) override;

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

  /// Disk prompt-cache for a multimodal batch slot, embedding the versioned
  /// token/media ledger in the sequence-state file.
  [[nodiscard]] bool
  loadCache(const std::string& cacheKey, bool adoptFileCheckpoints) override;
  void saveCache(const std::string& cacheKey) const override;

  void snapshotPreRequestCursor() override;
  void snapshotPreRequestRollbackAnchor() override;

  /// The live sampler, for tests probing fabric-side sampler state — the
  /// reasoning-budget matcher's in particular. Null when a failed restore
  /// left the context without one.
  [[nodiscard]] common_sampler* samplerForTesting() const noexcept {
    return smpl_.get();
  }

private:
  friend class MtmdLlmContextTestPeer;

  /**
   * The check antiprompt method. It checks the antiprompt.
   * See TextLlmContext::checkAntiprompt for `unemittedTail` / `emitted`.
   *
   * @return - true if the antiprompt is found, false otherwise.
   */
  bool checkAntiprompt(
      size_t unemittedTail = 0, llama_token emitted = LLAMA_TOKEN_NULL);

  /**
   * The tokenize chat method. It tokenizes the chat.
   *
   * @param chatMsgs - chat messages.
   * @param tools - tools.
   * @param chunks - output chunks.
   * @param isCacheLoaded - whether the cache is loaded.
   */
  void tokenizeChat(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools, mtmd::input_chunks& chunks,
      bool isCacheLoaded);

  // See TextLlmContext::requireSampler.
  void requireSampler();

  /**
   * The init vision context method. It initializes the vision context.
   *
   */
  void initVisionContext();

  void flushPendingUtf8ToCallback(
      const std::function<void(const std::string&)>& outputCallback);
  void refreshCurrentCacheTokensFromMemory();
  /// Advance the logical position to `newPos`, growing physical KV-cell usage
  /// 1:1. Prompt trailing text and every scheduler-fed generated token consume
  /// one KV cell per position; media cells are added separately by
  /// evalMediaSegment(). Single source of truth tying cacheTokens to pos for
  /// text spans, so every position advance keeps the KV-cell count honest.
  void advanceTextSpan(llama_pos newPos);
  void initializeCommonState();
  [[nodiscard]] llama_pos ctxCeiling() const;

  // Reasoning-channel tracking is retained for output parsing and stop
  // handling. Generated reasoning stays resident until reconciliation.
  // See TextLlmContext::configureReasoningTags: `fallbackTags` is the
  // model-family reasoning channel, resolved by the caller so the
  // reasoning-budget markers come from the same value.
  void configureReasoningTags(
      const std::string& thinkingStartTag, const std::string& thinkingEndTag,
      const std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>&
          fallbackTags);

  using CacheCheckpoint = qvac_lib_inference_addon_llama::cache::Checkpoint;
  void beginCacheRequest();
  void capturePreRequestCacheSnapshot();
  PrefillPlan reconcilePrompt(
      PrefillPlan fullPlan,
      const qvac_lib_inference_addon_llama::cache::Ledger& fullLedger,
      bool isPrefillOnlyRequest);
  qvac_lib_inference_addon_llama::cache::Ledger
  ledgerFromChunks(const mtmd::input_chunks& chunks) const;
  void rebuildSamplerFromLedger(
      const qvac_lib_inference_addon_llama::cache::Ledger& ledger);
  /// See TextLlmContext::adoptBestCacheSource. This, `adoptDonorState` and
  /// `resetStateKeepingMemory` repeat TextLlmContext's: a change to one
  /// belongs in both.
  void adoptBestCacheSource(
      const qvac_lib_inference_addon_llama::cache::Ledger& fullPrompt,
      bool isPrefillOnlyRequest);
  /// See TextLlmContext::adoptDonorState.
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
  /// The part of `sampleFromLogits` after sampling; see
  /// `TextLlmContext::emitSampledToken`.
  SequenceStepResult emitSampledToken(
      llama_token tokenId, unsigned generatedAfterAccept,
      const std::function<void(const std::string&)>& outputCallback,
      LlamaBatch* inlineDecodeBatch, size_t unemittedTail = 0);
  /// Single-prompt speculative generation loop; see
  /// `TextLlmContext::generateSpeculative`. `nRemain` follows the plain
  /// loop's prediction budget.
  void generateSpeculative(
      const std::function<void(const std::string&)>& outputCallback,
      int& nRemain);
  /// See `TextLlmContext::processSpeculativeBatch`.
  void processSpeculativeBatch(const llama_batch& batch);
  /// Encodes and decodes an audio chunk like `mtmd_helper_eval_chunk_single`,
  /// handing each decoded batch to the speculative state.
  int32_t evalAudioChunkSpeculative(
      const mtmd_input_chunk* chunk, llama_pos nPast, llama_seq_id seqId,
      llama_pos* newNPast);
  /// Advances both cursors over one decoded text token.
  void advanceDecodedTextToken(llama_token token);

  // Cancel-during-generation cleanup. On recurrent / hybrid memory, restores
  // the request-entry snapshot; pure-attention memory removes the decoded
  // tail directly.
  // Returns `true` when the rollback (metadata + live memory) is
  // coherent with the pre-request cursor and any downstream cache save
  // is safe. Returns `false` when the recurrent full-state restore was
  // refused: metadata is still forced back to `preRequestUsage_` so
  // callers see a sane cursor, but live
  // recurrent state may not match, so callers must skip `saveCache`
  // for this request. The continuous-batch path consumes this directly
  // from `onCancel`; the single-prompt path propagates it through
  // `GenerateResponseResult::rollbackOk`.
  [[nodiscard]] bool cancelGenerationCleanup(
      const std::function<void(const std::string&)>& outputCallback);
  // User cancel entry point: after prefill completed the request keeps its
  // state (`commitCancelledRequest`), during prefill it rolls back
  // (`cancelGenerationCleanup`).
  [[nodiscard]] bool handleUserCancel(
      const std::function<void(const std::string&)>& outputCallback);
  [[nodiscard]] bool commitCancelledRequest(
      const std::function<void(const std::string&)>& outputCallback);

  common_init_result_ptr llamaInit_;
  /// Owned speculative state of the single-prompt context; declared after
  /// `llamaInit_` so the draft context goes before the target context.
  std::unique_ptr<
      qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
      speculative_;
  mtmd::context_ptr ctxVision_;
  /// Non-owning vision context for per-slot batch drivers; null in
  /// single-prompt mode (where `ctxVision_` owns the mmproj).
  mtmd_context* sharedVision_ = nullptr;
  LlmModelContext modelCtx_;
  CommonSamplerPtr smpl_;

  common_params params_;
  bool samplesOnBackend_ = false;
  uint64_t maxImagePixels_;
  common_chat_templates_ptr tmpls_;
  qvac_lib_inference_addon_llama::utils::ReasoningEffortLevels
      reasoningEffortLevels_;
  std::vector<llama_token> antipromptTokens_;
  // Per-request stop strings supplied by the chat template
  // (`common_chat_params::additional_stops`). Refreshed on every
  // `tokenizeChat`, unlike the load-time `params_.antiprompt`.
  std::vector<std::string> templateStops_;
  std::vector<llama_token> templateStopTokens_;
  // Lowercased copy of the caller-supplied antiprompts only; see
  // TextLlmContext for why `templateStops_` has no folded twin.
  std::vector<std::string> antipromptLower_;
  // Renders in the current request where the template dropped the tools.
  int32_t toolDefinitionsDropped_ = 0;
  // Per-request `tool_choice` for the chat-template render.
  RenderOverrides renderOverrides_;
  int topLogprobs_ = 0;
  TokenLogprobsCallback logprobsCallback_;

  mtmd::bitmaps bitmaps_;
  /// Chunks staged by `preparePrefill` for the batch path; media barriers
  /// index into this container until the scheduler evaluates them.
  mtmd::input_chunks stagedChunks_;
  ContextUsage current_;
  llama_pos perSeqCtxCeiling_ = -1;
  double visionEncodeMs_ = 0.0;
  int32_t visionEncodeTiles_ = 0;
  GenerationStopReason generationStopReason_ = GenerationStopReason::None;
  // Snapshot of `current_` at `evalMessageWithTools` entry. Restored by
  // `cancelGenerationCleanup` to roll back to the pre-request cursor.
  ContextUsage preRequestUsage_;

  // UTF-8 token buffer for handling incomplete emoji sequences
  qvac_lib_inference_addon_llama::UTF8TokenBuffer utf8Buffer_;

  /// Speculative draft / verify state of this sequence; disabled when the
  /// model has no speculative runtime.
  qvac_lib_inference_addon_llama::speculative::SpeculativeSequence spec_;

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
  // The batch path owes the opener to this request's stream: set by
  // `onPrefillComplete`, cleared once the first `onLogitsReady` emits it.
  bool thinkingOpenerPending_ = false;

  // Reasoning channel detection state (Qwen3 / Gemma 4 / ...). Empty
  // tags when the active model has no recognised channel.
  qvac_lib_inference_addon_llama::utils::ReasoningState reasoningState_;
  bool reasoningEnabled_ = false;
  // Reasoning markers of an earlier assistant turn, read from the template at
  // load; see `historyReasoningTags`.
  std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>
      historyReasoningTags_;
  // See TextLlmContext: load-time render settings for `countChatTokens`.
  bool loadUseJinja_ = false;
  bool loadEnableThinking_ = false;

  // True when this model requires full-state snapshots for request rollback
  // and divergent-history checkpoints. Decided once by
  // `needsFullStateSnapshot` in ModelMemoryPolicy.hpp, shared with
  // TextLlmContext so both contexts gate identically.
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

  bool cacheReconciliationEnabled_ = false;
  // `cache_share_across_keys`; see `sharesCacheAcrossKeys`.
  bool cacheSharedAcrossKeys_ = true;
  bool cacheRequestActive_ = false;
  bool cacheRequestRolledBack_ = false;
  // Request phase, reset at request entry and set by `onPrefillComplete`.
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
  ContextUsage preRequestCacheUsage_;
  qvac_lib_inference_addon_llama::utils::SequenceStateSnapshot
      preRequestCacheSnapshot_;
  qvac_lib_inference_addon_llama::cache::Checkpoints cacheCheckpoints_;
  // See TextLlmContext: the end-of-history checkpoint of the request in
  // flight, the generation prompt's token count in the last rendered prompt,
  // and the ledger entries up to the end of the history (0 = none).
  std::optional<CacheCheckpoint> pendingHistoryCheckpoint_;
  size_t generationPromptTokens_ = 0;
  size_t historyCheckpointEntries_ = 0;
  bool historyEndsAtUserTurn_ = false;
  // See TextLlmContext: the shared-prefix checkpoint of the request in flight
  // and the ledger entries up to its mark (0 = none).
  std::optional<CacheCheckpoint> pendingPrefixCheckpoint_;
  size_t prefixCheckpointEntries_ = 0;
  qvac_lib_inference_addon_llama::cache::CheckpointPolicy
      cacheCheckpointPolicy_;
  size_t pendingReuseEntries_ = 0;
  size_t donorAdoptions_ = 0;
  qvac_lib_inference_addon_llama::cache::CacheSourceProvider
      cacheSourceProvider_;
  bool failNextMediaChunkForTesting_ = false;

  // Generic request-entry snapshot for cancellation on memory that cannot
  // remove an arbitrary decoded tail.
  qvac_lib_inference_addon_llama::utils::RequestRollbackState requestRollback_;

  std::atomic<bool> stopGeneration_ = false;
};
