#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <numeric>
#include <optional>
#include <string>
#include <vector>

#include <common/chat.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>

#include "CacheLedger.hpp"
#include "CacheSourceSelection.hpp"
#include "MediaLoadOrder.hpp"
#include "RenderOverrides.hpp"
#include "SpeculativeSequence.hpp"
#include "TokenLogprobs.hpp"
#include "addon/LlmErrors.hpp"

class LlamaBatch;

enum class GenerationStopReason : uint8_t {
  None,
  Eos,
  Antiprompt,
  PredictionLimit,
  SequenceLimit,
  ContextOverflow,
};

// addon.js maps the numeric `stopReason` runtime stat back to a label by
// indexing its STOP_REASONS array with these values — keep them frozen.
static_assert(static_cast<uint8_t>(GenerationStopReason::None) == 0);
static_assert(static_cast<uint8_t>(GenerationStopReason::Eos) == 1);
static_assert(static_cast<uint8_t>(GenerationStopReason::Antiprompt) == 2);
static_assert(static_cast<uint8_t>(GenerationStopReason::PredictionLimit) == 3);
static_assert(static_cast<uint8_t>(GenerationStopReason::SequenceLimit) == 4);
static_assert(static_cast<uint8_t>(GenerationStopReason::ContextOverflow) == 5);

// `SequenceLimit` has no producer left: a batched slot that fills its window
// now reports `ContextOverflow`. The enumerator stays for ordinal stability
// (see the static_asserts above) and the branch below stays as defence in
// depth, so a future producer classifies rather than silently falls through.
[[nodiscard]] constexpr bool
isKnownReasoningTruncation(GenerationStopReason reason) {
  return reason == GenerationStopReason::PredictionLimit ||
         reason == GenerationStopReason::SequenceLimit ||
         reason == GenerationStopReason::ContextOverflow;
}

[[nodiscard]] constexpr GenerationStopReason
stopReasonAfterRequestRollback(GenerationStopReason reason) {
  return isKnownReasoningTruncation(reason) ? reason
                                            : GenerationStopReason::None;
}

/// Whether a generation that ended for `reason` commits its cache request.
/// A request commits when the caller received a completed answer: the model
/// stopped on its own (EOS or antiprompt) or the caller's own `n_predict`
/// budget ran out. The resident state is consistent in all three cases, and
/// the next full-history render will extend it, so discarding it would only
/// re-prefill the answer the model just produced. Cancellation commits too,
/// through `onCancel`, since the caller received every streamed token.
/// Everything that reaches `onGenerationFinished` with another reason
/// (`None` here means a decode error; `ContextOverflow` means the sequence
/// hit its window) rolls the request back so the cache never holds a turn
/// the caller did not get.
[[nodiscard]] constexpr bool commitsCacheRequest(GenerationStopReason reason) {
  return reason == GenerationStopReason::Eos ||
         reason == GenerationStopReason::Antiprompt ||
         reason == GenerationStopReason::PredictionLimit;
}

/// Per-sequence step outcome reported by `SequenceDriver::onLogitsReady`.
struct SequenceStepResult {
  llama_token token = LLAMA_TOKEN_NULL;
  bool finished = false;
  bool contextOverflow = false;
  GenerationStopReason stopReason = GenerationStopReason::None;
};

/// Outcome of verifying a speculative draft under the scheduler
/// (`SequenceDriver::onDraftLogitsReady`).
struct DraftStepResult {
  /// The draft could not be rolled back by trimming: the sequence was
  /// restored to `newPos` and the next step feeds the sampled token and
  /// `speculativeDraft()` again. Nothing was streamed.
  bool replay = false;
  /// Live memory of the sequence ends here after the step.
  llama_pos newPos = 0;
  /// Tokens streamed to the caller, in order. Unless the sequence finished,
  /// the last one is the new unfed sample.
  std::vector<llama_token> tokens;
  bool finished = false;
  bool contextOverflow = false;
  GenerationStopReason stopReason = GenerationStopReason::None;
};

/// A non-token unit of prefill work (image/audio embedding chunk) staged
/// between text tokens. `afterTextTokens` anchors the barrier inside
/// `PrefillPlan::tokens`: the batcher stops feeding that slot once it has
/// fed this many text tokens and waits for the scheduler to call
/// `SequenceDriver::evalMediaSegment(mediaIndex, pos)`. `nPos` is the
/// positional span the segment will occupy (M-RoPE media can occupy fewer
/// positions than KV cells) and is only used for admission-time sizing;
/// the authoritative post-eval position comes from `evalMediaSegment`.
/// `nKvTokens` is the number of KV cells the segment consumes; for M-RoPE
/// media `nKvTokens >= nPos`, so both must be checked against their caps
/// at admission time.
struct MediaBarrier {
  size_t afterTextTokens = 0;
  size_t mediaIndex = 0;
  llama_pos nPos = 0;
  llama_pos nKvTokens = 0;
};

/// Staged prefill returned by `SequenceDriver::preparePrefill`: the flat
/// text-token stream plus the media barriers interleaved into it, ordered
/// by `afterTextTokens`. Text-only drivers return an empty barrier list.
struct PrefillPlan {
  std::vector<llama_token> tokens;
  std::vector<MediaBarrier> mediaBarriers;
  /// Text-token index at which the driver wants its state checkpointed
  /// before the rest of the plan is fed: the end of the chat history, in
  /// front of the generation prompt. The scheduler stops feeding there,
  /// calls `captureHistoryCheckpoint`, then resumes. Always after the last
  /// media barrier and before the final token.
  std::optional<size_t> checkpointAtTextTokens;
  /// Shared-prefix checkpoint position for later prompts. Single-prompt path
  /// only; the batch scheduler ignores it.
  std::optional<size_t> prefixCheckpointAtTextTokens;

  /// Total positional span of the staged prompt (text + media).
  [[nodiscard]] llama_pos totalPositions() const {
    return std::accumulate(
        mediaBarriers.begin(),
        mediaBarriers.end(),
        static_cast<llama_pos>(tokens.size()),
        [](llama_pos acc, const MediaBarrier& b) { return acc + b.nPos; });
  }

  /// Total KV cells the staged prompt consumes (text + media). For M-RoPE
  /// media this exceeds `totalPositions()`, so admission must check it
  /// against the KV-cache budget independently of the position span.
  [[nodiscard]] llama_pos totalKvTokens() const {
    return std::accumulate(
        mediaBarriers.begin(),
        mediaBarriers.end(),
        static_cast<llama_pos>(tokens.size()),
        [](llama_pos acc, const MediaBarrier& b) { return acc + b.nKvTokens; });
  }
};

/// Whether `count` tokens (or KV cells) are too many for a `ceiling`-sized
/// per-slot window. Shared by every driver's prefill admission so the text and
/// MTMD paths apply the same rule and match the scheduler's own admission.
///
/// A prefill-only request may exactly fill the window: even when it is fully
/// occupied it will not generate more tokens later, so exactly full is fine and
/// only strictly over is rejected. A request that will generate needs at least
/// one more free slot for the next token, so a full window is already too many.
[[nodiscard]] inline bool exceedsContextWindow(
    llama_pos count, llama_pos ceiling, bool isPrefillOnlyRequest) {
  return isPrefillOnlyRequest ? count > ceiling : count >= ceiling;
}

/// Whether a slot at `pos` has no room for another token. The generation-time
/// half of the rule above, named so the four guards testing it cannot drift
/// apart again: a slot that will generate needs one free cell, so
/// `pos == ceiling` is already full.
[[nodiscard]] inline bool contextWindowFull(llama_pos pos, llama_pos ceiling) {
  return exceedsContextWindow(pos, ceiling, /*isPrefillOnlyRequest=*/false);
}

/// Standalone per-sequence driver interface exercised by the
/// `ContinuousBatchScheduler`. One instance owns the state of a single
/// in-flight sequence (KV-cache offset, sampler, antiprompt buffer, ...)
/// and reacts to scheduler-driven lifecycle events.
///
/// Intentionally decoupled from `LlmContext` so a new `LlmContext`
/// capability does not pollute the scheduler's view of a sequence.
/// `TextLlmContext` implements both interfaces.
///
/// Method ordering below mirrors a sequence's lifecycle:
///   `loadCache` -> `preparePrefill`
///   -> `snapshotPreRequestCursor` -> `snapshotPreRequestRollbackAnchor`
///   -> `onPrefillComplete` -> N x `onLogitsReady`
///   -> (`onGenerationFinished` | `onCancel` | `onFailure`) -> `onSequenceEnd`
///   -> `saveCache`
class SequenceDriver {
public:
  SequenceDriver() = default;
  SequenceDriver(const SequenceDriver&) = delete;
  SequenceDriver& operator=(const SequenceDriver&) = delete;
  SequenceDriver(SequenceDriver&&) = delete;
  SequenceDriver& operator=(SequenceDriver&&) = delete;
  virtual ~SequenceDriver() = default;

  [[nodiscard]] virtual llama_pos getNPast() const = 0;

  /// Physical KV-cell usage already committed for this sequence (e.g. a
  /// restored cache). Defaults to `getNPast()` for text drivers, where cells
  /// and positions coincide. M-RoPE media drivers commit more cells than
  /// positions, so admission must size the KV-cap and generation-budget checks
  /// from this value rather than `getNPast()`.
  [[nodiscard]] virtual llama_pos getKvCellsUsed() const { return getNPast(); }

  /// Renders where the template rejected the tool definitions (see
  /// `LlmContext::getToolDefinitionsDropped`).
  [[nodiscard]] virtual int32_t getToolDefinitionsDropped() const { return 0; }

  /// Why this sequence's generation stopped, once the scheduler has finalized
  /// the driver (`None` before that, for a prefill-only slot, or on a
  /// cancel/decode-error leg, which skips `onGenerationFinished`). Per
  /// sequence, so unlike the shared per-context vision counters it can be
  /// reported for one request without misattribution. Declared on both bases
  /// with the same signature as `LlmContext::getGenerationStopReason`, like
  /// `getNPast` — the concrete contexts' single `override` satisfies both.
  [[nodiscard]] virtual GenerationStopReason getGenerationStopReason() const {
    return GenerationStopReason::None;
  }

  /// Per-request `json_schema` / `tool_choice` for the chat-template render;
  /// see `LlmContext::setRenderOverrides`. The scheduler sets it before
  /// `preparePrefill`; the driver is destroyed with its slot, so no clear.
  virtual void setRenderOverrides(RenderOverrides overrides) {
    (void)overrides;
  }

  /// Per-request `top_logprobs` sink, set like `setRenderOverrides`.
  virtual void setTokenLogprobs(int topK, TokenLogprobsCallback callback) {
    (void)topK;
    (void)callback;
  }

  virtual void setCacheReconciliationEnabled(bool enabled) { (void)enabled; }

  /// Whether this driver reconciles every request against its sequence and
  /// may start one from another conversation's state (`cache::DonorState`),
  /// with or without a `cacheKey`. Every decoder-only driver does unless the
  /// load turned it off; encoder-decoder models encode each prompt afresh.
  [[nodiscard]] virtual bool sharesCacheAcrossKeys() const { return false; }

  /// `cache_share_across_keys` from the load config: false keeps every
  /// request to its own key's state, on drivers that would share. Set once
  /// at creation.
  virtual void setSharesCacheAcrossKeys(bool shares) { (void)shares; }

  /// See `LlmContext::holdsBorrowedState`.
  [[nodiscard]] virtual bool holdsBorrowedState() const { return false; }

  /// Where `preparePrefill` looks, after tokenizing the prompt, for a state
  /// kept outside this sequence that serves more of it than the sequence
  /// does. None (the default) keeps to the sequence's own state.
  virtual void setCacheSourceProvider(
      qvac_lib_inference_addon_llama::cache::CacheSourceProvider provider) {
    (void)provider;
  }

  /// See `LlmContext::setCacheCheckpointPolicy`; the scheduler applies the
  /// model-wide policy to every driver it creates.
  virtual void setCacheCheckpointPolicy(
      const qvac_lib_inference_addon_llama::cache::CheckpointPolicy& policy) {
    (void)policy;
  }

  /// Tokenize the prompt and stage it for prefill (without running
  /// generation). Returns the text tokens still pending decode by the
  /// scheduler at admission time plus any media barriers interleaved
  /// into that stream. `media` carries the raw inline byte payloads and
  /// `mediaPlan` the ordered media markers (byte buffers and paths interleaved
  /// in prompt order); the driver loads them via `computeMediaLoadOrder` so
  /// each bitmap binds to its marker. Text-only drivers must reject a
  /// non-empty `media` or `mediaPlan`.
  virtual PrefillPlan preparePrefill(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools,
      const std::vector<std::vector<uint8_t>>& media,
      const std::vector<PlannedMedia>& mediaPlan, bool isCacheLoaded,
      bool isPrefillOnlyRequest) = 0;

  /// Evaluate the staged media segment `mediaIndex` (an image/audio
  /// chunk produced by `preparePrefill`) at absolute position `pos` for
  /// this driver's sequence. Runs its own `llama_decode` internally
  /// (embedding batch), so the scheduler must NOT hold a batch in
  /// flight. Returns the new position past the segment. Text-only drivers
  /// stage no media barriers, so the default rejects any such call.
  virtual llama_pos evalMediaSegment(size_t mediaIndex, llama_pos pos) {
    (void)mediaIndex;
    (void)pos;
    throw qvac_errors::StatusError(
        qvac_lib_inference_addon_llama::errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InternalError),
        "SequenceDriver::evalMediaSegment: driver stages no media segments");
  }

  /// Hands the driver the process-local checkpoints kept for this request's
  /// `cacheKey` by an earlier request's driver. Called after `loadCache`,
  /// before `preparePrefill`. Drivers without checkpoints drop them.
  virtual void adoptCheckpoints(
      qvac_lib_inference_addon_llama::cache::Checkpoints checkpoints) {
    (void)checkpoints;
  }

  /// Gives up the driver's checkpoints when its request ends, so the next
  /// request with the same `cacheKey` can reuse them.
  virtual qvac_lib_inference_addon_llama::cache::Checkpoints
  releaseCheckpoints() {
    return {};
  }

  /// Appends the driver's checkpoints for the next turn to the cacheKey file
  /// being written at `path`, after its sequence state
  /// (`cache::appendCheckpointSection`), so a later process can restore them.
  /// Best effort: a failure leaves the file with the state only. Drivers
  /// without checkpoints write nothing.
  virtual void appendCheckpointsToCacheFile(const std::string& path) const {
    (void)path;
  }

  /// Adopts the checkpoint kept in the cacheKey file at `path`, whose
  /// sequence state ends at `offset`, after that state was loaded and
  /// accepted (`cache::readCheckpointSection`). Drivers without checkpoints
  /// ignore them.
  virtual void
  adoptCheckpointsFromCacheFile(const std::string& path, uint64_t offset) {
    (void)path;
    (void)offset;
  }

  /// The scheduler fed the plan up to `checkpointAtTextTokens` and decoded
  /// it; live memory for this sequence ends at `pos`. Drivers without
  /// checkpoints ignore it.
  virtual void captureHistoryCheckpoint(llama_pos pos) { (void)pos; }

  /// Notify the driver that the scheduler has finished prefill-decoding the
  /// prompt up to absolute position `currentPos`, filling `prefillKvCells`
  /// KV cells; on M-RoPE media that exceeds the positions it advanced.
  virtual void
  onPrefillComplete(llama_pos currentPos, size_t prefillKvCells) = 0;

  /// Reconcile the driver's KV position with the batcher's authoritative
  /// per-request position. Called by the scheduler before every
  /// `onLogitsReady` so context-window overflow decisions see
  /// the live value rather than one frozen at prefill time.
  virtual void syncPosition(llama_pos currentPos) = 0;

  /// Driven by the scheduler once `llama_decode` has produced logits for
  /// this sequence's last batch entry. Implementations sample the next
  /// token, run any driver-specific bookkeeping, and report back via
  /// `SequenceStepResult`. `inlineDecodeBatch` is non-null on the
  /// single-prompt path, which decodes the sampled token itself, and null
  /// under the scheduler, which decodes it in its next batch.
  virtual SequenceStepResult onLogitsReady(
      int logitIdx, unsigned generatedAfterAccept,
      const std::function<void(const std::string&)>& outputCallback,
      LlamaBatch* inlineDecodeBatch = nullptr) = 0;

  /// Speculative decoding under the scheduler, one step per generating
  /// sequence (see `speculative::SpeculativeSequence`): before the batch is
  /// filled, `prepareSpeculativeDraft` asks for a draft continuing the unfed
  /// `sampled` token at `pos`; the scheduler drafts for every sequence that
  /// asked at once, then calls `finishSpeculativeDraft` on them. The batch
  /// then carries `sampled` followed by `speculativeDraft()` with logits on
  /// every entry, and `onDraftLogitsReady` verifies it. A draft the batch
  /// had no room for is dropped with `discardSpeculativeDraft`. Drivers
  /// without speculative decoding keep the defaults.
  [[nodiscard]] virtual bool speculativeEnabled() const { return false; }
  virtual bool prepareSpeculativeDraft(
      llama_pos pos, llama_token sampled, unsigned generatedTokens) {
    (void)pos;
    (void)sampled;
    (void)generatedTokens;
    return false;
  }
  virtual void finishSpeculativeDraft() {}
  [[nodiscard]] virtual std::vector<llama_token> speculativeDraft() const {
    return {};
  }
  virtual void discardSpeculativeDraft() {}
  /// `firstLogitIdx` is the batch index of the sampled token, `posBefore`
  /// its position, `generatedBefore` the tokens streamed before this step.
  virtual DraftStepResult onDraftLogitsReady(
      int firstLogitIdx, llama_pos posBefore, unsigned generatedBefore,
      const std::function<void(const std::string&)>& outputCallback) {
    (void)firstLogitIdx;
    (void)generatedBefore;
    (void)outputCallback;
    return {.newPos = posBefore};
  }
  /// Speculative counters of the sequence's current request.
  [[nodiscard]] virtual qvac_lib_inference_addon_llama::speculative::
      SpeculativeStats
      speculativeStats() const {
    return {};
  }

  /// Final-token / clean-shutdown hook. Implementations should flush any
  /// pending UTF-8 buffer state and close streams. Called exactly once
  /// per admitted sequence by the scheduler, including the cancel /
  /// decode-error / scheduler-teardown paths.
  virtual void onSequenceEnd(
      const std::function<void(const std::string&)>& outputCallback) = 0;

  /// Fired when generation reaches a natural EOG / stop token, generation
  /// budget limit, or scheduler-imposed sequence limit. `terminalReason`
  /// carries reasons known only at finalization time (e.g. the scheduler's
  /// per-sequence slot cap). Returns `false` when finalisation had to roll
  /// back the request but could not prove live recurrent state matches
  /// metadata, in which case callers MUST skip cache persistence for this
  /// request.
  [[nodiscard]] virtual bool onGenerationFinished(
      const std::function<void(const std::string&)>& outputCallback,
      GenerationStopReason terminalReason = GenerationStopReason::None) = 0;

  /// Fired when the caller cancels the sequence. Once prefill completed the
  /// request keeps what the caller received, exactly like a prediction-limit
  /// stop: the prompt and every streamed token stay resident (and a cache
  /// transaction commits), so the next full-history turn extends them.
  /// Cancelled during prefill it rolls back, dropping everything the request
  /// added, since the caller received nothing. The rule is the same with
  /// or without `cacheKey`. Returns `true` when live memory
  /// matches the driver's metadata and callers may persist it via
  /// `saveCache`; `false` when a rollback could not be completed (e.g. a
  /// recurrent full-state restore was refused), in which case callers MUST
  /// skip cache persistence to preserve the last known-good on-disk cache.
  [[nodiscard]] virtual bool
  onCancel(const std::function<void(const std::string&)>& outputCallback) = 0;

  /// Fired when the sequence dies of a fatal error (decode failure). Unlike
  /// `onCancel`, a cached request rolls back to its pre-request state: the
  /// caller got no usable answer and live memory may be inconsistent. Same
  /// return contract as `onCancel`. Drivers without a transaction may treat
  /// it as a cancel.
  [[nodiscard]] virtual bool
  onFailure(const std::function<void(const std::string&)>& outputCallback) {
    return onCancel(outputCallback);
  }

  /// Try to populate this sequence's KV-cache from a previously
  /// persisted cache. Returns true when the cache was loaded
  /// successfully; the scheduler then skips the corresponding prefix
  /// tokens at admit time. With `adoptFileCheckpoints` the checkpoint kept
  /// in the file is adopted too (`adoptCheckpointsFromCacheFile`); the
  /// scheduler passes false when it holds checkpoints for the key that would
  /// replace it anyway.
  [[nodiscard]] virtual bool
  loadCache(const std::string& cacheKey, bool adoptFileCheckpoints) = 0;

  /// The sequence memory already holds a state whose ledger is `stateTokens`
  /// (a slot kept resident across requests, or one just restored from the
  /// scheduler's RAM tier). Validates it like a file load and adopts the
  /// ledger. On a mismatch it clears the sequence and returns false.
  [[nodiscard]] virtual bool
  adoptResidentState(const std::vector<llama_token>& stateTokens) {
    (void)stateTokens;
    return false;
  }

  /// The ledger words describing the committed state, in the format
  /// `adoptResidentState` and the cache file use.
  [[nodiscard]] virtual std::vector<llama_token> residentStateTokens() const {
    return {};
  }

  virtual void saveCache(const std::string& cacheKey) const = 0;

  /// Capture the cursor for a rollback outside a cache request. The scheduler
  /// calls this once after adopting kept state, so a failure before
  /// `preparePrefill` begins its cache request rolls back to that state, and
  /// again after `preparePrefill`, which may mutate existing KV state. No-op
  /// while a cache request is active. Cheap: bookkeeping only, no I/O.
  /// Default no-op for drivers whose cancel does not need it.
  virtual void snapshotPreRequestCursor() {}

  /// Capture the batch-path rollback anchor used by `onCancel` on
  /// drivers whose memory rejects partial `seq_rm` (hybrid / recurrent).
  /// Writes a full sequence-state snapshot to disk, so it is expensive
  /// and gated: pure-attention drivers no-op, and single-prompt drivers
  /// keep their own capture site rather than paying this cost twice.
  /// This is generic cancel-path bookkeeping. Overrides that fail the capture
  /// must log a warning and continue rather than throwing.
  virtual void snapshotPreRequestRollbackAnchor() {}

  /// False after a request was transactionally rolled back. The previous
  /// cache file already represents that state and must not be overwritten by
  /// a failed/cancelled slot.
  [[nodiscard]] virtual bool shouldPersistAfterFinalize() const { return true; }
};
