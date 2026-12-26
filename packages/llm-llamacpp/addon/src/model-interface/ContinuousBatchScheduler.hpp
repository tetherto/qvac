#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <exception>
#include <functional>
#include <future>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <common/sampling.h>
#include <concurrentqueue/concurrentqueue.h>
#include <llama.h>

#include "CacheSourceSelection.hpp"
#include "LlmContext.hpp"
#include "MediaLoadOrder.hpp"
#include "MultiRequestBatcher.hpp"
#include "SequenceDriver.hpp"
#include "SlotStateCache.hpp"

namespace qvac_lib_inference_addon_llama::cache {
class CacheFileIndex;
} // namespace qvac_lib_inference_addon_llama::cache

/// Defined in test/unit/test_internal_peers.hpp (tests only); befriended below
/// so unit tests can inject decode/media-eval stubs. Never defined in
/// production builds, where it is only ever named as a friend.
class ContinuousBatchSchedulerTestPeer;

namespace qvac_lib_inference_addon_llama::batching {

/// Fire the terminal lifecycle hook for a finished sequence. A cancelled
/// sequence goes through onCancel (which commits a cached request that was
/// generating and rolls back one still in prefill), a decode error through
/// onFailure (which always rolls back), and a
/// natural stop through onGenerationFinished (which commits or rolls back by
/// stop reason); a prefill-only slot only flushes via onSequenceEnd. One
/// place for the mapping every terminal path shares (normal drain,
/// cancel-all, decode-error finalization).
///
/// Returns `true` when the terminal hook left the driver in a state safe
/// to persist via `saveCache`: each hook forwards its own signal, so a
/// refused recurrent restore or a rolled-back stop reason vetoes
/// persistence. Prefill-only paths always return `true`. Callers that
/// persist cache MUST skip `saveCache` when this returns `false` so a
/// failed rollback cannot leak the request into the on-disk cache.
[[nodiscard]] bool finalizeTerminalDriver(
    SequenceDriver& driver, StopReason reason, bool prefillOnly,
    const std::function<void(const std::string&)>& outputCallback);

/// Whether prompt + generation budget overruns the per-sequence cap at
/// admission. `promptSize` is the position span and `promptKvSize` the KV-cell
/// span of the prompt; for M-RoPE media `promptKvSize >= promptSize`, so the
/// KV-cell span is the binding quantity that must also leave room for
/// `nPredict`. `nPredict <= 0` means "no scheduler cap" (the batcher's ceiling
/// governs), so the budget is never exceeded in that case.
[[nodiscard]] bool generationBudgetExceeded(
    unsigned promptSize, unsigned promptKvSize, int nPredict,
    unsigned perSeqMaxTokens);

/// Per-sequence hard ceiling: the slot's even share of the pool,
/// `ctxTotalTokens / batchSize`. When the KV cache is one shared pool, this
/// ceiling, not the cache, keeps a slot to its share.
[[nodiscard]] unsigned perSeqCeiling(unsigned ctxTotalTokens, size_t batchSize);

/// Observed end-to-end figures for one finished request, computed from its
/// wall-clock stamps at drain. This is what the submitting caller experienced
/// (queue wait + shared-GPU decode) — NOT the request's isolated compute
/// speed, which is unmeasurable under fused batch decode.
struct ObservedRequestStats {
  /// Enqueue -> first sampled token, ms. 0 when no token was ever sampled.
  double ttftMs = 0.0;
  /// Observed generation rate: (generatedTokens - 1) inter-token gaps over
  /// firstTokenAt -> lastTokenAt, tok/s. 0 with fewer than two tokens.
  double genTps = 0.0;
  int64_t generatedTokens = 0;
  int64_t promptTokens = 0;
  int64_t cacheTokens = 0;
  /// Renders where this request's own chat template dropped the tool
  /// definitions. Read off the slot driver at drain rather than off the
  /// scheduler-wide accumulator: that
  /// accumulator is copied wholesale into every group (`group->stats =
  /// stats_`), so under overlapping top-level `run()` calls it attributes a
  /// peer's figures to this request. `toolDefinitionsDropped` in particular is
  /// the per-response signal the SDK is to consume in place of its current
  /// user-message heuristic (QVAC-23460), so an aggregate cannot stand in for
  /// it.
  int64_t toolDefinitionsDropped = 0;
  /// Speculative draft tokens proposed for / accepted by this request, read
  /// off the slot driver at drain; summed across a group.
  int64_t draftTokens = 0;
  int64_t draftAcceptedTokens = 0;
  /// Why this request's generation stopped. Per-sequence, so it is honest for
  /// a single request; `nullopt` when unknown (never finalized) or when a
  /// group's requests disagree, since one reason cannot describe many.
  std::optional<GenerationStopReason> stopReason;
};

/// Compute a request's observed stats from its stamps. @p enqueuedAt is when
/// the caller handed the request to the scheduler (queue wait included).
/// @p stopReason is the finalized driver's reason, when it is known.
[[nodiscard]] ObservedRequestStats computeObservedStats(
    std::chrono::steady_clock::time_point enqueuedAt, const Request& req,
    std::optional<GenerationStopReason> stopReason = std::nullopt);

/// Group-level view of one submitted batch: TTFT and rate average across the
/// requests that actually produced them (a request that never sampled a token
/// does not drag the averages down), token counts sum over all. `stopReason`
/// survives only when every request agrees (so a one-item group keeps its
/// reason); a mixed group reports none rather than picking a winner.
[[nodiscard]] ObservedRequestStats
aggregateObservedStats(const std::vector<ObservedRequestStats>& all);

/// The never-matching admission id: no slot is ever stamped with it, so a
/// cancel carrying it is always a no-op. Real admission ids start at 1.
inline constexpr uint64_t K_UNKNOWN_ADMISSION_ID = 0;

/// Per-request streaming sinks. All are optional; missing callbacks
/// are no-ops.
struct StreamCallbacks {
  std::function<void(uint32_t seqId, const std::string& text)> onToken;
  std::function<void(uint32_t seqId)> onDone;
  /// Fired once when the request is admitted into a slot, before that slot
  /// decodes anything. Runs with the scheduler lock held (on the worker
  /// thread once it is driving), so it must not call back into the
  /// scheduler. `admissionId` is the slot's ownership token for this
  /// admission — the only handle `cancel()` accepts, because the seqId
  /// alone is a recyclable slot index that may already name a successor by
  /// the time a cancel fires. Returning true means the caller already holds
  /// a cancel for this request — the scheduler tears the slot down before
  /// it ever decodes.
  std::function<bool(uint32_t seqId, uint64_t admissionId)> onAdmitted;
  /// Each sampled token's log-probabilities, when `top_logprobs` is set.
  TokenLogprobsCallback onLogprobs;
};

struct SubmitRequest {
  std::vector<common_chat_msg> chatMsgs;
  std::vector<common_chat_tool> tools;
  /// Raw media payloads (images/audio) referenced by the prompt. Only
  /// accepted when the scheduler's driver factory builds multimodal
  /// drivers; text drivers reject a non-empty list at admission.
  std::vector<std::vector<uint8_t>> media;
  /// Every media marker in prompt order, byte buffers and paths interleaved as
  /// they appear in the prompt. The per-slot driver loads media via this plan
  /// (see `computeMediaLoadOrder`), consuming byte payloads from `media` by
  /// index and paths inline, so each bitmap binds to its marker in order. Like
  /// `media`, only multimodal drivers accept a non-empty list.
  std::vector<PlannedMedia> mediaPlan;
  bool prefill = false;
  std::string cacheKey;
  /// Keep the conversation in memory only: an eviction or an unload drops it
  /// instead of writing its `cacheKey` file. Only `saveCache` writes it.
  bool ephemeral = false;
  /// Per-request sampling/generation overrides on top of the scheduler's
  /// baseline `common_params_sampling` + `n_predict`. When empty the
  /// slot reuses its pre-built base sampler; otherwise the scheduler
  /// builds a per-request override sampler via
  /// `applyGenerationParamsToContext`. The merged `n_predict` is enforced
  /// strictly against the scheduler's per-seq ceiling (`perSeqCeiling`);
  /// requests with `prompt + n_predict` over that ceiling
  /// are rejected at admission rather than silently truncated.
  GenerationParams overrides;
  StreamCallbacks streams;
  /// When the caller built this request — the start of the observed timeline
  /// (ObservedRequestStats.ttftMs counts queue wait from here).
  std::chrono::steady_clock::time_point enqueuedAt =
      std::chrono::steady_clock::now();
};

using SchedulerDecodeFunc = std::function<int(llama_context*, llama_batch&)>;
using SchedulerSynchronizeFunc = std::function<void(llama_context*)>;

struct TimedDecodeResult {
  int rc = 0;
  std::chrono::nanoseconds duration{};
};

/// Time one scheduler decode step through backend completion: llama_decode can
/// run asynchronously, so synchronize before recording time or mutating state.
[[nodiscard]] TimedDecodeResult timeDecodeStep(
    llama_context* ctx, llama_batch& batch, const SchedulerDecodeFunc& decode,
    const SchedulerSynchronizeFunc& synchronize);

/// Aggregated per-scheduler runtime stats. `avgConcurrentSeq`/`elapsedMs`
/// are derived getters computed from live state, not stored.
struct RuntimeStatsSnapshot {
  int64_t cacheTokens = 0;
  int64_t toolDefinitionsDropped = 0;
  int64_t generatedTokens = 0;
  int64_t promptTokens = 0;

  void reset();

  /// Account for one `llama_decode` step of `stepDuration`. Mixed
  /// prefill+decode steps are split proportionally by token count between
  /// the prefill and decode buckets, so batch TTFT / ppTPS reflect the
  /// prompt work that piggybacks a decode step during continuous batching.
  void recordDecodeStep(
      uint64_t numActiveSequences, uint64_t prefillTokens,
      uint64_t decodeTokens, std::chrono::nanoseconds stepDuration);

  /// Fold one completed slot's contribution into the running totals. Every
  /// counter is required: a defaulted one would let a future caller drop a
  /// stat silently, with no compile error.
  void
  accumulateSlot(int64_t kvCells, int64_t toolsDropped, const Request& req);

  /// Speculative steps feed the sample plus a draft but stream only the
  /// accepted tokens, and spend time drafting outside `llama_decode`.
  /// `tokenDelta` (streamed minus fed, <= 0) and `draftDuration` correct
  /// the decode bucket so `TPS` stays streamed tokens per second.
  void recordSpeculativeStep(
      int64_t tokenDelta, std::chrono::nanoseconds draftDuration);

  /// Speculative counters of every slot folded in this epoch.
  qvac_lib_inference_addon_llama::speculative::SpeculativeStats speculative;

  /// How busy the shared backend was, NOT a property of any one request: the
  /// mean number of sequences decoded together, averaged over the epoch's
  /// tokens rather than its steps
  /// (`concurrentSeqTokenSum_ / weightedTokenTotal_`).
  /// A request contributes at most 1; the rest is other traffic on the same
  /// backend, capped by its configuration (`parallel`). 1.0 = the model was
  /// effectively yours alone; ~N = your tokens shared compute with N-1 others,
  /// so a request's observed `TPS` is roughly the aggregate rate divided by N
  /// (`observed TPS * avgConcurrentSeq ~= aggregate TPS`). Useful even on a
  /// single request: it tells apart "slow model" from "busy backend". Always
  /// reported model-level, never overridden per job.
  ///
  /// Weighting by tokens is what makes that `TPS` relation hold, and it is
  /// also what keeps the number independent of how the scheduler happens to
  /// chunk its work: a step feeding 512 tokens of a co-resident prefill is
  /// 512 tokens' worth of sharing, not one step's worth. A step-weighted mean
  /// would instead read *higher* the more finely prefill is sliced, so
  /// speeding prefill up would look like a concurrency regression while the
  /// backend does exactly the same work. See docs/continuous-batching.md
  /// ("Stats").
  [[nodiscard]] double avgConcurrentSeq() const;
  [[nodiscard]] double elapsedMs() const;

  /// Generation throughput (tok/s) from decode-step timing, 0 if none. Batch
  /// analogue of single-prompt `TPS`. Mixed-step time is split
  /// proportionally with the prefill bucket (see `recordDecodeStep`).
  [[nodiscard]] double decodeTokensPerSecond() const;
  /// Prompt-processing throughput (tok/s) from prefill-step timing, 0 if
  /// none. Batch analogue of `ppTPS`. Mixed steps contribute their prefill
  /// share of both tokens and time (see `recordDecodeStep`).
  [[nodiscard]] double prefillTokensPerSecond() const;
  /// Wall-clock time (ms) attributed to prefill across batch steps
  /// (pure-prefill steps plus the prefill share of mixed steps). Batch
  /// analogue of single-prompt `TTFT`.
  [[nodiscard]] double prefillTimeMs() const noexcept { return prefillTimeMs_; }

private:
  uint64_t decodeStepCount_ = 0;
  uint64_t concurrentSeqSum_ = 0;
  // Token-weighted numerator/denominator for `avgConcurrentSeq`. Separate
  // from the step counters above, which remain the fallback for an epoch
  // whose steps all carried zero tokens.
  uint64_t concurrentSeqTokenSum_ = 0;
  uint64_t weightedTokenTotal_ = 0;
  double decodeTimeMs_ = 0.0;
  double prefillTimeMs_ = 0.0;
  uint64_t decodeTokenCount_ = 0;
  uint64_t prefillTokenCount_ = 0;
  std::chrono::steady_clock::time_point start_ =
      std::chrono::steady_clock::now();
};

struct BatchResult {
  std::vector<std::string> outputs;
  RuntimeStatsSnapshot stats;
  /// Per-request observed figures, in input order (parallel to `outputs`).
  std::vector<ObservedRequestStats> requestStats;
  double prefillTps = 0.0;
};

/// Builds the per-slot `SequenceDriver` at admission time. The model layer
/// owns the concrete context selection (text vs multimodal) and supplies this
/// factory, so the scheduler depends on no concrete driver type. `params`
/// already carries the merged per-request sampling overrides.
using DriverFactory = std::function<std::unique_ptr<SequenceDriver>(
    const common_params& params, uint32_t seqId, llama_pos perSeqCtxCeiling)>;

/// Continuous-batching driver: owns the underlying `MultiRequestBatcher`,
/// per-slot `common_sampler` + UTF-8 buffers, and the production wiring
/// to `llama_decode`, `common_sampler_*`, `common_token_to_piece`,
/// `llama_vocab_is_eog` and `llama_memory_seq_rm`.
///
/// In background-thread mode callers enqueue request groups and wait while a
/// scheduler-owned worker admits requests, decodes chunks and refills free
/// slots. In cooperative mode the caller drives the same state machine with
/// `stepCooperative()` and drains completed groups with
/// `takeCooperativeResult()`.
///
/// It is also where an admitted request looks for a conversation that serves
/// more of its prompt than its own sequence (`cache::CacheSourceProvider`):
/// other parked sequences, the RAM tier and the cacheKey files the model has
/// used.
class ContinuousBatchScheduler {
public:
  enum class DriveMode { BackgroundThread, Cooperative };
  /// @param shared             Live llama handles. Must outlive `*this`.
  /// @param maxChunkSize       Tokens fed per slot per step (typically
  /// n_batch).
  /// @param ctxTotalTokens     Whole-pool KV-cache size (== llama_n_ctx).
  ///                            Shared by the `batchSize` slots; per-seq
  ///                            ceiling is `perSeqCeiling`.
  /// @param batchSize          Concurrent slots (== llama_n_seq_max).
  /// @param batchCapacity      Underlying llama_batch token capacity.
  /// @param baseParams          Baseline llama/common params copied into each
  ///                            admitted slot policy before request overrides
  ///                            are applied.
  /// @param driverFactory       Per-slot driver builder. Required and
  ///                            non-empty: the model layer owns the single
  ///                            text-vs-multimodal selection, so the scheduler
  ///                            never names a concrete driver type.
  /// @param driveMode          Background worker or caller-driven execution.
  ContinuousBatchScheduler(
      LlmModelContext shared, unsigned maxChunkSize, unsigned ctxTotalTokens,
      size_t batchSize, int32_t batchCapacity, const common_params& baseParams,
      DriverFactory driverFactory,
      DriveMode driveMode = DriveMode::BackgroundThread);

  ContinuousBatchScheduler(const ContinuousBatchScheduler&) = delete;
  ContinuousBatchScheduler& operator=(const ContinuousBatchScheduler&) = delete;
  ContinuousBatchScheduler(ContinuousBatchScheduler&&) = delete;
  ContinuousBatchScheduler& operator=(ContinuousBatchScheduler&&) = delete;

  ~ContinuousBatchScheduler();

  /// Queue a group of requests and block until every request in the group has
  /// completed, failed, or been cancelled. Outputs are returned in input order.
  /// @p groupTag (non-zero) lets the submitter target this group through
  /// `cancelGroupQueued` for as long as this call is on the stack; the tag must
  /// be unique among live groups and is forgotten when the call returns. Pass 0
  /// for an untargetable group.
  [[nodiscard]] BatchResult
  processBatch(std::vector<SubmitRequest>&& requests, uint64_t groupTag = 0);

  /// Queue a tagged group without starting the scheduler thread. The caller
  /// drives it with `stepCooperative()` and takes the terminal result with
  /// `takeCooperativeResult()`. This is the no-pthread equivalent of
  /// `processBatch`: it reuses the same slots, cancellation and statistics,
  /// but returns to the host event loop between decode steps.
  void
  submitCooperative(std::vector<SubmitRequest>&& requests, uint64_t groupTag);

  /// Drive at most one scheduler quantum without creating a worker thread.
  /// Returns whether queued or active scheduler work remains. Completed
  /// groups stay available to `takeCooperativeResult()` but do not keep the
  /// pump spinning.
  [[nodiscard]] bool stepCooperative();

  /// Return and forget a completed cooperative group. `nullopt` means the
  /// group is still live. Unknown tags are rejected so a caller cannot
  /// mistake a consumed result for a pending one.
  [[nodiscard]] std::optional<BatchResult>
  takeCooperativeResult(uint64_t groupTag);

  /// Admit one request and return the assigned slot id (`seqId`).
  ///
  /// When `request.overrides.hasOverrides()` is true, builds a
  /// per-request `common_sampler` via `applyGenerationParamsToContext`
  /// (matching the validation surface of the single-prompt path);
  /// otherwise resets and reuses the slot's pre-built base sampler.
  ///
  /// Throws `qvac_errors::StatusError(InvalidArgument)` for any failure:
  /// invalid per-request overrides (malformed `json_schema` or `grammar`
  /// rejected by `common_sampler_init`), no free slot, empty prompt,
  /// prompt exceeding the per-sequence token cap, or
  /// `prompt + n_predict` exceeding the per-sequence cap. Caller is
  /// responsible for tearing down already-admitted slots (e.g. via
  /// `clear()`) when admitting a batch and any one request fails.
  [[nodiscard]] uint32_t submit(SubmitRequest&& request);

  [[nodiscard]] bool hasWork() const;

  [[nodiscard]] unsigned numActive() const;

  /// Requests occupying or waiting for a slot: active slots plus the pending
  /// backlog. This is the resource that actually runs out, so it — not a job
  /// count — is what an at-capacity admission check must compare against
  /// `parallel` (one batch job of N prompts consumes up to N of these).
  /// The pending part is `size_approx()`, so the total may momentarily be off
  /// by a request in either direction; callers use it as a fast-fail hint,
  /// never as an invariant.
  [[nodiscard]] unsigned occupancy() const;

  /// The load-time params every request's sampling starts from; set once at
  /// construction, so safe to read from any thread.
  [[nodiscard]] const common_params& baseParams() const { return baseParams_; }

  void resetRuntimeStats();
  [[nodiscard]] RuntimeStatsSnapshot runtimeStats() const;

  /// Cancel the admission identified by (`seqId`, `admissionId`): frees the
  /// per-slot sampler and KV-cache entries and fires onDone with
  /// `Cancelled`. `admissionId` is the ownership token onAdmitted handed
  /// out for this admission; a slot whose current admission id differs
  /// (the targeted request already finished and the seqId was recycled)
  /// is left untouched -- the cancel quietly no-ops. Ownership is checked
  /// when the cancel is requested (cross-thread calls) and re-checked when
  /// a deferred cancel is applied, so a stale cancel can never land on the
  /// slot's next occupant. While the worker thread is running, the
  /// cancellation is only recorded and applied by the worker between
  /// decode steps -- the worker releases `mutex_` across `llama_decode`,
  /// so mutating the shared `llama_context` from the calling thread would
  /// race the in-flight decode. Applied synchronously when no worker has
  /// been started.
  ///
  /// Safe to call from the scheduler's own streaming callbacks
  /// (onToken/onAdmitted/onDone run on the worker thread with `mutex_`
  /// held): a call on the worker thread never takes `mutex_`, it only
  /// records the cancel for the worker's next teardown reconciliation.
  /// @return whether the targeted admission was still live when the cancel
  /// was issued; a worker-thread call cannot check that (no lock) and
  /// always returns true -- the recorded cancel no-ops later if the
  /// admission is already gone.
  bool cancel(uint32_t seqId, uint64_t admissionId);

  /// Settle the group tagged @p groupTag when it still has requests waiting in
  /// `pending_`, so cancelling it does not have to wait for a *foreign* group
  /// to release the slots those requests need. `cancel(seqId, admissionId)`
  /// only reaches admitted requests, and `pending_` is FIFO across groups with
  /// no selective removal, so without this a fully-queued group is settled only
  /// when it is eventually admitted and refused — arbitrarily far in the
  /// future, with its caller's cancel blocked for the whole wait.
  ///
  /// A group whose every request already holds a slot is left alone: slot
  /// teardown reaches all of it, and that path keeps the documented graceful
  /// partial-output cancel. Stale `pending_` entries are not removed; the
  /// group is marked done and `admitPendingIntoFreeSlotsLocked` discards them
  /// when it next dequeues, so no request can run after this.
  ///
  /// Same threading contract as `cancel(seqId, admissionId)`: safe from the
  /// worker's own streaming callbacks (records only, no lock), applied by the
  /// worker between decode steps otherwise, synchronous when no worker runs.
  /// @return whether the tag named a live group when the cancel was issued; a
  /// worker-thread call cannot check that (no lock) and always returns true --
  /// the recorded cancel no-ops later if the group is already gone. Always
  /// false for tag 0, which is the untagged sentinel.
  bool cancelGroupQueued(uint64_t groupTag);

  void requestCancelAll();

  /// Cancel every active request. Deferred to the worker thread when it
  /// is running, for the same reason as `cancel(seqId)`.
  void clear();

  /// RAM tier that keeps conversation states moved out of their slot
  /// (`cache_ram_mib`), shared with the single-prompt path. Null or a zero
  /// budget disables it. Resident slots do not depend on it.
  void setRamTier(std::shared_ptr<SlotStateCache> ramTier);

  /// cacheKey files the model has used, shared with the single-prompt path.
  /// Every key a request names is noted in it.
  void setFileIndex(std::shared_ptr<cache::CacheFileIndex> fileIndex);

  /// Writes every parked, non-ephemeral conversation with unsaved turns to
  /// its `cacheKey` file. Run when the model is reloaded or unloaded; skipped
  /// while a slot is decoding.
  void flushForUnload();

  /// The caller's explicit save (`saveCache`): writes the conversation kept
  /// for `cacheKey`, parked in a sequence or in the RAM tier, to its file
  /// unless the file already holds it. Runs on the worker between decode
  /// steps, after any request running on that key has finished, so it always
  /// writes a committed state. Blocks until done; a failed write throws
  /// `UnableToSaveSessionFile` and keeps the conversation, still unsaved.
  SlotStateCache::SaveOutcome saveConversation(const std::string& cacheKey);

  /// No-thread equivalent used by browser cooperative driving. Queues the
  /// operation and lets stepCooperative() service it before admitting a
  /// queued request on the same key.
  std::future<SlotStateCache::SaveOutcome>
  enqueueSaveConversation(const std::string& cacheKey);

  /// The caller's explicit discard (`discardCache`): drops the conversation
  /// kept for `cacheKey` (parked sequence, RAM-tier entry, checkpoints)
  /// without writing it. Ordered like `saveConversation`: it waits for a
  /// request running on that key. Blocks until done.
  void discardConversation(const std::string& cacheKey);
  std::future<SlotStateCache::SaveOutcome>
  enqueueDiscardConversation(const std::string& cacheKey);

  /// Sequences that hold a parked conversation (a committed keyed request's
  /// state kept for the next request on its `cacheKey`).
  [[nodiscard]] std::vector<uint32_t> parkedSeqIds() const;

  /// Clears every sequence that holds no parked conversation and resets the
  /// llama perf counters. Runs under the scheduler lock, so a queued save or
  /// discard job never touches the context at the same time. For the batch
  /// entry, when no batch job is in flight.
  void clearUnparkedSequences();

  /// Moves the conversation parked on `seqId` out of the way: unsaved turns
  /// are written to its `cacheKey` file, the state goes to the RAM tier when
  /// enabled, and the sequence is cleared. For callers that need the raw
  /// sequence (the single-prompt path shares seq 0). No-op when nothing is
  /// parked there.
  void evictParked(uint32_t seqId);

  /// Test seams: how often admission reused a parked slot or a RAM-tier state.
  [[nodiscard]] uint64_t residentHitsForTesting() const;
  [[nodiscard]] uint64_t ramTierHitsForTesting() const;
  /// How often an admitted request started from another conversation.
  [[nodiscard]] uint64_t donorHitsForTesting() const;

  /// Decode function used by stepLocked() (defaults to llama_decode), context
  /// synchronization used before recording decode/media step time (defaults to
  /// llama_synchronize), and media-segment eval used by
  /// serviceNextMediaSegmentLocked() (defaults to driver.evalMediaSegment()).
  /// Unit tests override decode/media through ContinuousBatchSchedulerTestPeer.
  using DecodeFunc = SchedulerDecodeFunc;
  using SynchronizeFunc = SchedulerSynchronizeFunc;
  using EvalMediaFunc =
      std::function<llama_pos(SequenceDriver&, size_t, llama_pos)>;

private:
  // Test peer (global namespace) sets decodeFunc_ and evalMediaFunc_ directly.
  // See test_internal_peers.hpp.
  friend class ::ContinuousBatchSchedulerTestPeer;

  /// RAII for the points where a step must drop `mutex_` for a blocking call
  /// (media-segment eval, `llama_decode`, driver finalize): unlocks on
  /// construction and reacquires on destruction. It does not apply the
  /// teardown (`cancel(seqId)` / `clear()`) recorded while the lock was
  /// dropped: the batcher has not yet counted the work the window just did,
  /// so a teardown there would see a cursor behind live memory. Each call
  /// site applies it once that bookkeeping is recorded (after `advance()` /
  /// `completeMediaBarrier`) and before anything is sampled, streamed or fed
  /// for the slot. A null `lock` (no worker driving the step) is a no-op on
  /// both ends.
  class StepUnlockGuard {
  public:
    StepUnlockGuard(
        ContinuousBatchScheduler& scheduler,
        std::unique_lock<std::mutex>* lock);
    /// `noexcept`, although re-acquiring `mutex_` is not. The only exception
    /// that step can raise is the `std::system_error` `std::mutex::lock()` is
    /// permitted to throw on an unrecoverable lock failure -- i.e. the OS
    /// failing to honour its `pthread_mutex_lock` contract for an initialised
    /// normal mutex. That is not recoverable: the worker's sole mutex is gone
    /// and, crucially, we are no longer holding it, so letting it escape would
    /// hand a lock-free state to the worker's catch handler (which assumes the
    /// lock is held). The destructor catches it, logs, and `std::abort()`s
    /// instead -- a clean stop at the point of failure rather than UB
    /// downstream.
    ~StepUnlockGuard() noexcept;
    StepUnlockGuard(const StepUnlockGuard&) = delete;
    StepUnlockGuard& operator=(const StepUnlockGuard&) = delete;
    StepUnlockGuard(StepUnlockGuard&&) = delete;
    StepUnlockGuard& operator=(StepUnlockGuard&&) = delete;

  private:
    ContinuousBatchScheduler& scheduler_;
    std::unique_lock<std::mutex>* lock_;
  };

  /// RAII that suspends deferred-teardown application while a step has
  /// dropped `mutex_` around work that owns a specific slot.
  ///
  /// The decode and media-eval windows apply recorded teardown right after
  /// their bookkeeping, which is safe because they touch no slot the teardown
  /// could pull out from under them. The finalize window in
  /// `drainFinishedLocked` is different: it holds a reference into `slots_`
  /// across the unlock. A cancel recorded during that window still passes
  /// `slotOwnedByLocked` (the slot keeps its `admissionId` until `freeSlot`,
  /// and `extractFinished` only removed it from the batcher), so applying it
  /// before the loop finishes would run `onCancel` on a driver mid-finalize
  /// and free the slot the loop is still using. A cross-thread `cancel()`
  /// sees the flag and records instead of tearing down directly.
  ///
  /// Suspending leaves every record queued: `applyDeferredTeardownLocked`
  /// returns before it swaps the pending vectors out, and `clearRequested_`
  /// stays set. The worker applies them at its loop top once the step
  /// returns, where the apply-time ownership re-check drops the ones whose
  /// slot has since been freed.
  class TeardownDeferGuard {
  public:
    explicit TeardownDeferGuard(ContinuousBatchScheduler& scheduler) noexcept
        : scheduler_(scheduler) {
      scheduler_.teardownDeferred_ = true;
    }
    ~TeardownDeferGuard() noexcept { scheduler_.teardownDeferred_ = false; }
    TeardownDeferGuard(const TeardownDeferGuard&) = delete;
    TeardownDeferGuard& operator=(const TeardownDeferGuard&) = delete;
    TeardownDeferGuard(TeardownDeferGuard&&) = delete;
    TeardownDeferGuard& operator=(TeardownDeferGuard&&) = delete;

  private:
    ContinuousBatchScheduler& scheduler_;
  };

  struct BatchGroup {
    explicit BatchGroup(size_t requestCount)
        : outputs(requestCount), requestStats(requestCount) {}

    std::vector<std::string> outputs;
    std::vector<ObservedRequestStats> requestStats;
    RuntimeStatsSnapshot stats;
    uint64_t prefillTokens = 0;
    std::chrono::nanoseconds prefillDuration{};
    uint64_t lastPrefillDecodeStep = 0;
    size_t completedCount = 0;
    size_t totalCount = 0;
    /// Requests of this group that have reached a slot. `< totalCount` means
    /// some are still queued in `pending_`, i.e. a targeted cancel cannot
    /// reach them through slot teardown alone (see cancelGroupQueued).
    size_t admittedCount = 0;
    /// The submitter's opaque handle for this group, used to target it while
    /// it may still be entirely queued. 0 when untagged.
    uint64_t tag = 0;
    bool done = false;
    std::exception_ptr error;
  };

  struct QueuedRequest {
    SubmitRequest request;
    std::shared_ptr<BatchGroup> group;
    size_t outputIndex = 0;
  };

  struct SlotState {
    StreamCallbacks streams;
    std::unique_ptr<SequenceDriver> driver;
    std::string cacheKey;
    std::shared_ptr<BatchGroup> group;
    size_t outputIndex = 0;
    bool ephemeral = false;
    bool activeCacheSavedToDisk = false;
    bool prefillOnly = false;
    /// Set at finalize: the request committed coherent keyed state, so
    /// `freeSlot` parks the sequence instead of it being cleared.
    bool parkable = false;
    /// The request started from a kept conversation (resident, RAM tier or
    /// file). A coherent rollback lands back on it, so it is parked again
    /// with these flags instead of the request's.
    bool adoptedState = false;
    bool adoptedDirty = false;
    bool adoptedEphemeral = false;
    /// Set at finalize when the request rolled back onto the adopted state.
    bool parkAsAdopted = false;
    /// Carried from SubmitRequest so the drain can compute observed stats.
    std::chrono::steady_clock::time_point enqueuedAt{};
    /// Ownership token for this admission, strictly incrementing across the
    /// scheduler's lifetime and never `K_UNKNOWN_ADMISSION_ID`. `cancel()`
    /// only tears the slot down when the caller presents this exact id, so
    /// a cancel aimed at a finished request cannot hit the recycled seqId's
    /// next occupant.
    uint64_t admissionId = K_UNKNOWN_ADMISSION_ID;
  };

  void ensureWorkerStartedLocked();
  void workerLoop();
  void driveOneLocked(std::unique_lock<std::mutex>& lock);
  void enqueueGroupLocked(
      const std::shared_ptr<BatchGroup>& group,
      std::vector<SubmitRequest>&& requests);
  void admitPendingIntoFreeSlotsLocked();
  [[nodiscard]] uint32_t submitLocked(QueuedRequest&& queued);
  /// Drives one fillBatch + decode + advance + sample iteration.
  /// Returns `true` on a successful decode *or* a no-op (no slot had
  /// tokens to feed). Returns `false` if `llama_decode` reported a
  /// non-zero rc; in that case every still-active slot has already
  /// been finalised with `StopReason::DecodeError`, KV-cleared, and
  /// drained, so the caller's only obligation is to break out of its
  /// driving loop.
  [[nodiscard]] bool stepLocked(std::unique_lock<std::mutex>* lock = nullptr);
  /// Capture every slot stopped at its end-of-history checkpoint and let it
  /// resume. A capture that throws fails that slot only.
  void serviceCheckpointStopsLocked();
  /// Speculative decoding: asks every generating slot for a draft, drafts
  /// for all of them in one go, and attaches the drafts to the batcher so
  /// the next `fillBatch` feeds them (llama-server's draft phase of
  /// `update_slots`). No-op without a speculative runtime.
  void prepareSpeculativeDraftsLocked(std::unique_lock<std::mutex>* lock);
  /// Verifies the drafts the last step fed (llama-server's `post_decode`
  /// speculative branch), streaming the accepted tokens.
  void verifySpeculativeDraftsLocked();
  /// Evaluate the head media barrier of one awaiting slot (lowest seqId)
  /// via its driver, unlocking around the embedded `llama_decode`. A
  /// media failure only fails that slot's request, never the whole
  /// scheduler.
  void serviceNextMediaSegmentLocked(std::unique_lock<std::mutex>* lock);
  void failSlotLocked(uint32_t seqId, std::exception_ptr error);
  [[nodiscard]] MultiRequestBatcher::PrefillCompleteFn prefillCompleteFn();
  /// Extract finished requests and run the full per-slot drain (terminal
  /// driver hook with output flushing, stats, cache save, KV clear). A
  /// cache-save throw is contained per slot: it fails only that slot's
  /// group (via failSlotLocked), never the sibling slots decoding for
  /// other groups.
  void drainFinishedLocked(std::unique_lock<std::mutex>* lock);
  [[nodiscard]] bool hasWorkLocked() const noexcept;
  [[nodiscard]] unsigned numActiveLocked() const noexcept;
  /// One deferred targeted cancel, kept as the full (seqId, admissionId)
  /// identity so the apply side can re-validate ownership: the slot may
  /// have drained and been re-admitted between record and apply.
  struct PendingSlotCancel {
    uint32_t seqId = 0;
    uint64_t admissionId = K_UNKNOWN_ADMISSION_ID;
  };

  /// Append one deferred per-slot cancel under `pendingCancelsMtx_` only.
  /// The single mutation path shared by worker-thread callers (which must
  /// not touch `mutex_`) and cross-thread callers (which already hold it).
  void recordPendingSlotCancel(uint32_t seqId, uint64_t admissionId);
  /// Same, for a deferred group cancel (see cancelGroupQueued).
  void recordPendingGroupCancel(uint64_t groupTag);
  /// Whether any deferred cancel (per-slot or per-group) is waiting to be
  /// applied by the worker.
  [[nodiscard]] bool hasPendingCancels() const;
  /// Whether the next `applyDeferredTeardownLocked` (or the cancel-all flag)
  /// will tear down `seqId`'s current admission. Output produced before that
  /// teardown runs must not reach the caller.
  [[nodiscard]] bool teardownPendingForLocked(uint32_t seqId) const;
  /// Settle a tagged group that still has queued requests. The apply half of
  /// `cancelGroupQueued`, re-resolving the tag because the group may have
  /// finished, or become fully admitted, between record and apply.
  void applyGroupQueuedCancelLocked(uint64_t groupTag) noexcept;
  /// Whether `seqId` currently holds the admission identified by
  /// `admissionId`. False for free slots, out-of-range ids, and slots whose
  /// admission id differs (the seqId was recycled to a newer request).
  [[nodiscard]] bool
  slotOwnedByLocked(uint32_t seqId, uint64_t admissionId) const noexcept;
  void
  completeGroupRequestLocked(const std::shared_ptr<BatchGroup>& group) noexcept;
  void cancelPendingLocked();
  void clearLocked() noexcept;
  /// Policy for `cancelSlotLocked`. `Save` is the default and matches the
  /// graceful-cancel semantics that the drain path already runs: on cancel
  /// during generation, `onCancel` commits the cached request's prompt and
  /// streamed tokens, and the slot keeps that committed state for the
  /// caller's `cacheKey`.
  ///
  /// `KeepAdopted` is the request-failure variant (decode error, failed
  /// admission, failed driver hook): the driver rolls the request back with
  /// `onFailure`, and when that leaves memory coherent the slot keeps the
  /// conversation it was admitted with, as the drain does. That conversation
  /// may hold turns its `cacheKey` file does not have yet.
  ///
  /// `Skip` is for state of unknown health (the worker's catch-all): the
  /// sequence is cleared and the last written file stays as it was.
  enum class SaveCachePolicy { Save, KeepAdopted, Skip };

  /// Settle `group` with `error` and tear down its slots with `savePolicy`.
  void failGroupLocked(
      const std::shared_ptr<BatchGroup>& group, std::exception_ptr error,
      SaveCachePolicy savePolicy) noexcept;

  /// Tear down a single slot (cancel path). `noexcept`: callers run it from
  /// the StepUnlockGuard destructor and the worker loop, so the teardown itself
  /// must never throw. Every throwing step (driver finalize + cache save, and
  /// the onDone callback inside notifyDone) is contained; the cleanup tail
  /// (notifyDone/batcher cancel/freeSlot) always runs.
  void cancelSlotLocked(
      uint32_t seqId,
      SaveCachePolicy savePolicy = SaveCachePolicy::Save) noexcept;
  /// Apply teardown requests recorded by cancel()/clear() while the
  /// worker was mid-step. Must run before admitting pending requests so
  /// a deferred cancel can never hit a freed-and-reused slot. `noexcept` so the
  /// StepUnlockGuard destructor's teardown step cannot throw -- the only thing
  /// that destructor can throw is the mutex re-acquire (see its declaration).
  void applyDeferredTeardownLocked() noexcept;
  /// Fire the slot's onDone stream callback, then complete its group. Throwing
  /// variant for the normal-completion path: a throwing onDone propagates so
  /// the worker loop surfaces it as a batch error rather than silently
  /// completing the group as a success.
  void notifyDone(uint32_t seqId);
  /// `noexcept` teardown variant (cancel/clear/fail paths). Contains the
  /// caller-provided onDone internally so a throwing callback can neither
  /// escape a noexcept path nor skip the group-completion below.
  void notifyDoneNoexcept(uint32_t seqId) noexcept;
  void freeSlot(uint32_t seqId) noexcept;
  /// Free sequence for a request on `cacheKey`: the one parked with that key,
  /// else one with nothing parked, else the least recently used parked one
  /// (anonymous ones first), evicted first. Nullopt when every sequence is
  /// busy. An evicted conversation's cells stay in the sequence and its
  /// ledger words are returned in `evicted`, so the request can reuse the
  /// prefix it shares with them.
  [[nodiscard]] std::optional<uint32_t> chooseSeqIdLocked(
      const std::string& cacheKey,
      std::optional<std::vector<llama_token>>& evicted);
  /// Moves the conversation parked on `seqId` to the RAM tier or its file
  /// (see `evictParked`) and clears the sequence, unless `keepCells` is set:
  /// the cells then stay, and the ledger words describing them are returned.
  std::optional<std::vector<llama_token>>
  evictParkedLocked(uint32_t seqId, bool keepCells = false) noexcept;
  /// Neither the batcher nor the scheduler holds a request on `seqId` (see
  /// the note in `submitLocked` on the drain window).
  [[nodiscard]] bool isFreeLocked(uint32_t seqId) const;
  /// The `cache::CacheSourceProvider` of the driver admitted on `seqId`,
  /// called from its `preparePrefill` under the scheduler lock. A parked
  /// sequence, the RAM tier and the files each lend a copy; none of them
  /// changes.
  bool offerDonorLocked(
      llama_seq_id seqId, const cache::Ledger& prompt, bool trimmable,
      size_t minimum, const cache::DonorAdopter& adopt);
  /// Writes the live state of `seqId`, described by `ledgerWords`, to
  /// `cacheKey` through a temp file, followed by the conversation's checkpoints
  /// for the next turn (see `cache::appendCheckpointSection`).
  /// Returns false (logged) on failure.
  bool writeStateToFileLocked(
      uint32_t seqId, const std::string& cacheKey,
      const std::vector<llama_token>& ledgerWords,
      const cache::Checkpoints& checkpoints) noexcept;
  /// Throwing variant for the caller's explicit save.
  void writeStateToFileOrThrowLocked(
      uint32_t seqId, const std::string& cacheKey,
      const std::vector<llama_token>& ledgerWords,
      const cache::Checkpoints& checkpoints);
  /// Runs the explicit saves whose key has no request in a slot.
  void serviceSaveJobsLocked() noexcept;
  /// Drops everything kept for `cacheKey` without writing it.
  void discardKeyLocked(const std::string& cacheKey) noexcept;
  /// Shared by `saveConversation` and `discardConversation`.
  std::future<SlotStateCache::SaveOutcome>
  enqueueSaveJob(const std::string& cacheKey, bool discard);
  [[nodiscard]] bool hasRunnableSaveJobLocked() const noexcept;
  /// Fails every pending explicit save (the scheduler is being torn down).
  void failSaveJobsLocked() noexcept;
  /// Fails every key-deferred request's group with a `Cancelled` error.
  void cancelKeyDeferredLocked() noexcept;
  /// Remove every KV-cache cell owned by `seqId` from the shared context.
  /// Single home for the cleanup repeated across all slot-teardown paths.
  void clearSeqKv(uint32_t seqId) noexcept;
  void finalizeFinishedSequences();
  std::function<void(const std::string&)>
  getOutputCallback(SlotState& slot, uint32_t seqId);
  std::function<bool(const Request&)> hasValidDriverF() const;
  void accumulateSlotRuntimeStats(const SlotState& slot, const Request& req);

  LlmModelContext shared_;

  /// Baseline sampling block + n_predict, used when admitting requests
  /// to derive per-request sampling and cap.
  common_params_sampling baseSampling_;
  int baseNPredict_;
  common_params baseParams_;
  DriverFactory driverFactory_;

  /// Per-seq hard ceiling, from `perSeqCeiling`. Drives prompt-size
  /// admission and per-request `prompt + n_predict` validation.
  unsigned perSeqMaxTokens_;
  MultiRequestBatcher batcher_;
  LlamaBatch batch_;
  std::vector<std::optional<SlotState>> slots_;
  std::atomic<bool> cancelRequested_ = false;
  mutable std::mutex mutex_;
  std::condition_variable workCv_;
  moodycamel::ConcurrentQueue<QueuedRequest> pending_;
  std::thread worker_;
  bool workerStarted_ = false;
  bool stopping_ = false;
  DriveMode driveMode_ = DriveMode::BackgroundThread;
  /// The current driver thread id: the permanent worker in native mode, or
  /// the host thread for the duration of one cooperative step. Lets
  /// cancel() detect a call from the worker's own callbacks -- which hold
  /// `mutex_` -- and record instead of self-deadlocking on it.
  std::atomic<std::thread::id> driverThreadId_{};
  /// Guarded by `pendingCancelsMtx_`, NOT `mutex_`: worker-thread callers
  /// of cancel() (streaming callbacks fired with `mutex_` held) must be able
  /// to record a cancel without touching the scheduler lock. Lock order is
  /// always `mutex_` -> `pendingCancelsMtx_`, never the reverse.
  mutable std::mutex pendingCancelsMtx_;
  std::vector<PendingSlotCancel> pendingSlotCancels_;
  /// Deferred group cancels, same threading rationale as pendingSlotCancels_.
  std::vector<uint64_t> pendingGroupCancels_;
  bool clearRequested_ = false;
  /// Set while a step has dropped `mutex_` around work that owns a slot; see
  /// `TeardownDeferGuard`. Written only by the worker and only while `mutex_`
  /// is held (the guard is declared before `StepUnlockGuard`, so it flips
  /// before the release and back after the reacquire); `cancel`, `clear`,
  /// `cancelGroupQueued` and `submitLocked` read it under the same lock. So it
  /// only writer is the thread holding `mutex_` when the window opens.
  /// Process-local checkpoints per `cacheKey`, kept between the requests
  /// that use it because each request gets a fresh slot driver. Moved into
  /// the driver at admission and back out when its slot is freed. Bounded
  /// per key by the checkpoint policy, and to one key per slot overall: the
  /// least recently stored key goes first (`storeCheckpointsLocked`), so a
  /// long-lived server with many keys keeps at most as many checkpoint sets
  /// as it has resident slots. Dropped on `clear()`.
  struct StoredCheckpoints {
    cache::Checkpoints checkpoints;
    uint64_t storedAt = 0;
  };
  std::unordered_map<std::string, StoredCheckpoints> checkpointStore_;
  uint64_t checkpointClock_ = 0;
  /// Keeps `checkpoints` for `cacheKey`, evicting the oldest stored key when
  /// the store already holds one set per slot.
  void storeCheckpointsLocked(
      const std::string& cacheKey, cache::Checkpoints&& checkpoints);

  /// A committed conversation kept in its sequence after its request ended,
  /// for the next request on the same `cacheKey` and as a state other
  /// requests can start from. A request without a key parks anonymously
  /// (empty `cacheKey`, ephemeral): never written, dropped when evicted
  /// without a RAM tier. The sequence is free for admission; claiming it for
  /// another key evicts this first.
  struct ParkedState {
    std::string cacheKey;
    std::vector<llama_token> ledgerWords;
    cache::Checkpoints checkpoints;
    /// Has turns its `cacheKey` file does not hold yet.
    bool dirty = false;
    bool activeCacheSavedToDisk = false;
    bool ephemeral = false;
    uint64_t lastUse = 0;
  };
  std::vector<std::optional<ParkedState>> parked_;
  uint64_t parkClock_ = 0;
  std::shared_ptr<SlotStateCache> ramTier_;
  std::shared_ptr<cache::CacheFileIndex> fileIndex_;
  /// Keys with a request in a slot. A request on a busy key waits in
  /// `keyDeferred_` so each key is served in order and never forks.
  std::unordered_set<std::string> busyKeys_;
  std::deque<QueuedRequest> keyDeferred_;
  /// Explicit saves waiting for the worker (see `saveConversation`).
  struct SaveJob {
    std::string cacheKey;
    std::promise<SlotStateCache::SaveOutcome> done;
    /// Drop the conversation instead of writing it (`discardConversation`).
    bool discard = false;
  };
  std::deque<std::shared_ptr<SaveJob>> saveJobs_;
  uint64_t residentHits_ = 0;
  uint64_t ramTierHits_ = 0;
  uint64_t donorHits_ = 0;
  bool teardownDeferred_ = false;
  /// Live tagged groups, so a cancel can find a group that holds no slot yet.
  /// Guarded by `mutex_`; an entry lives exactly as long as its `processBatch`
  /// call. Weak, so a group settled and abandoned by its submitter cannot be
  /// kept alive here. Tags come from the submitter (never reused while live),
  /// so an entry can never be mistaken for a later group.
  std::unordered_map<uint64_t, std::weak_ptr<BatchGroup>> taggedGroups_;
  /// Strong ownership for no-thread groups between submit and result take.
  /// Native `processBatch` keeps its group alive on its own stack and never
  /// enters this map.
  std::unordered_map<uint64_t, std::shared_ptr<BatchGroup>> cooperativeGroups_;
  /// Source of the strictly-incrementing per-admission ownership tokens.
  /// Guarded by `mutex_` (minted inside submitLocked). Starts past
  /// `K_UNKNOWN_ADMISSION_ID` so the sentinel never matches a live slot.
  uint64_t nextAdmissionId_ = K_UNKNOWN_ADMISSION_ID + 1;
  RuntimeStatsSnapshot stats_;
  uint64_t decodeStep_ = 0;

  /// Decode function used in stepLocked(). Defaults to llama_decode; a test
  /// stub can be injected via
  /// ContinuousBatchSchedulerTestPeer::setDecodeFunc().
  DecodeFunc decodeFunc_;

  /// Context synchronization used after a successful decode/media eval and
  /// before recording step time. Defaults to llama_synchronize.
  SynchronizeFunc synchronizeFunc_;

  /// Media-segment eval used in serviceNextMediaSegmentLocked(). Defaults to
  /// driver.evalMediaSegment(); a test stub can be injected via
  /// ContinuousBatchSchedulerTestPeer::setEvalMediaFunc().
  EvalMediaFunc evalMediaFunc_;
};

} // namespace qvac_lib_inference_addon_llama::batching
