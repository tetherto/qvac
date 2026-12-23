#include "LlamaModel.hpp"

#include <algorithm>
#include <cctype>
#include <cinttypes>
#include <cstddef>
#include <filesystem>
#include <functional>
#include <iterator>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include <common/arg.h>
#include <common/chat.h>
#include <common/common.h>
#include <common/json.h>
#include <common/log.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#endif
#include <llama/mtmd/mtmd.h>
#include <picojson/picojson.h>

#include "BatchEntryGuard.hpp"
#include "CacheFileIndex.hpp"
#include "ImagePixelLimit.hpp"
#include "MediaLoadOrder.hpp"
#include "MtmdLlmContext.hpp"
#include "SpeculativeRuntime.hpp"
#include "TextLlmContext.hpp"
#include "addon/LlmErrors.hpp"
#include "handlers/LoadConfigHandlers.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/ChatTemplateUtils.hpp"
#include "utils/JsonDepth.hpp"
#include "utils/LoggingMacros.hpp"
#include "utils/ModelMemoryPolicy.hpp"
#include "utils/ScopeGuard.hpp"
#include "utils/SequenceStateSnapshot.hpp"
#include "utils/SharedSnapshot.hpp"

using namespace qvac_lib_inference_addon_llama::errors;
using namespace qvac_lib_inference_addon_cpp::logger;
using namespace qvac_lib_inference_addon_llama::logging;

namespace {

void requireDraftModelMatch(
    const common_params& params, const std::string& modelPath) {
  const std::string mismatch =
      common_speculative_draft_mismatch(params, modelPath);
  if (mismatch.empty()) {
    return;
  }
  throw qvac_errors::StatusError(
      ADDON_ID,
      toString(qvac_lib_inference_addon_llama::errors::UnableToLoadModel),
      "[Speculative] the draft model '" +
          params.speculative.draft.mparams.path +
          "' does not match the model: " + mismatch);
}

// llama-server's `draft_n` / `draft_n_accepted` timings, reported only when
// the model decodes speculatively, and its acceptance log lines.
void appendSpeculativeStats(
    qvac_lib_inference_addon_cpp::RuntimeStats& stats, bool enabled,
    const qvac_lib_inference_addon_llama::speculative::SpeculativeStats&
        speculative) {
  if (!enabled) {
    return;
  }
  stats.emplace_back(
      "draftTokens", static_cast<int64_t>(speculative.draftTokens));
  stats.emplace_back(
      "draftAcceptedTokens", static_cast<int64_t>(speculative.draftAccepted));
  if (speculative.draftTokens == 0) {
    return;
  }
  // llama-server's "draft acceptance" and per-position rate lines.
  const auto verifySteps = static_cast<double>(speculative.verifySteps);
  std::string perPos;
  for (size_t i = 0;
       speculative.verifySteps > 0 && i < speculative.acceptedPerPos.size();
       ++i) {
    perPos += string_format(
        "%s%.3f",
        i > 0 ? ", " : "",
        static_cast<double>(speculative.acceptedPerPos[i]) / verifySteps);
  }
  QLOG_IF(
      Priority::DEBUG,
      string_format(
          "[Speculative] draft acceptance = %0.5f (%llu accepted / %llu "
          "generated), mean len = %5.2f, acc per pos = (%s)\n",
          static_cast<double>(speculative.draftAccepted) /
              static_cast<double>(speculative.draftTokens),
          static_cast<unsigned long long>(speculative.draftAccepted),
          static_cast<unsigned long long>(speculative.draftTokens),
          speculative.verifySteps > 0
              ? 1.0 +
                    static_cast<double>(speculative.draftAccepted) / verifySteps
              : 1.0,
          perPos.c_str()));
}

} // namespace

static void preflightImagePixels(
    const ParsedPromptPayload& parsed,
    const std::vector<std::vector<uint8_t>>& media, uint64_t maxPixels) {
  validateByteBufferCount(parsed.mediaPlan, media.size());
  for (const auto& step : computeMediaLoadOrder(parsed.mediaPlan)) {
    if (step.source == MediaSource::ByteBuffer) {
      const auto& bytes = media[step.byteIndex];
      image_pixel_limit::checkBuffer(bytes.data(), bytes.size(), maxPixels);
    } else {
      image_pixel_limit::checkFile(step.path, maxPixels);
    }
  }
}

LlamaModel::LlamaModel(
    std::string&& modelPath, std::string&& projectionPath,
    std::unordered_map<std::string, std::string>&& configFilemap)
    : constructionArgs_{
          std::move(modelPath),
          std::move(projectionPath),
          std::move(configFilemap)} {
  // This is an addon admission limit, not a common_params load setting.
  maxImagePixels_ =
      image_pixel_limit::takeMaxPixels(constructionArgs_.configFilemap);
  setInitLoader(InitLoader::LOADER_TYPE::DELAYED);
}

void LlamaModel::reload(
    std::optional<FinetuneConfigOverrides> newFinetuneOverrides) {
  setInitLoader(InitLoader::LOADER_TYPE::IMMEDIATE, newFinetuneOverrides);
}

LlamaModel::~LlamaModel() {
  cancelInference();
  std::unique_lock lock(stateMtx_);
  // A clean unload writes every conversation with unsaved turns, except the
  // ephemeral ones, so only a crash or a kill loses what was only in memory.
  if (state_) {
    flushResidentCaches();
  }
}

void LlamaModel::flushResidentCaches() noexcept {
  // Conversations kept in memory between requests have turns their files may
  // not hold yet; a clean unload must not lose them. Order: the scheduler
  // first (its parked sequences share the context with the single-prompt
  // session), then the active session, then the RAM tier.
  if (!state_) {
    return;
  }
  try {
    if (state_->batchScheduler_) {
      state_->batchScheduler_->flushForUnload();
    }
    // The session lives in the shared context: only touch it when no job
    // can still be decoding there.
    if (state_->cacheManager_.has_value() && activeSingleJobs_.load() == 0 &&
        activeBatchJobs_.load() == 0) {
      state_->cacheManager_->flushForUnload();
    }
    if (state_->ramTier_) {
      state_->ramTier_->flushDirty();
    }
  } catch (const std::exception& e) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[LlamaModel] flushing cached conversations failed: %s\n",
            e.what()));
  } catch (...) {
    QLOG_IF(
        Priority::WARNING,
        "[LlamaModel] flushing cached conversations failed\n");
  }
}

void LlamaModel::setInitLoader(
    std::optional<InitLoader::LOADER_TYPE> loaderType,
    std::optional<FinetuneConfigOverrides> newFinetuneOverrides) {
  cancelInference();
  std::unique_lock lock(stateMtx_);
  // A reload discards the contexts while the process keeps serving the same
  // conversations (finetuning reloads before training, and the finetuner
  // saves the active session for the same reason): keep what they hold,
  // with or without the RAM tier.
  flushResidentCaches();
  // Unconditionally stop the old contexts before destroying them, regardless
  // of job counters. cancel() above only routes to active engines (counters >
  // 0), but reload() must clean up *any* residual state in the old context
  // (e.g. after finetuning, which doesn't increment the counters) before
  // discarding it. Without this, stale stop flags or other state can survive
  // into the next operation and cause decode failures.
  if (state_) {
    if (state_->batchScheduler_) {
      state_->batchScheduler_->requestCancelAll();
    }
    if (state_->llmContext_) {
      state_->llmContext_->stop();
    }
  }
  if (newFinetuneOverrides.has_value()) {
    pendingFinetuneOverrides_ = *newFinetuneOverrides;
  }
  if (loaderType.has_value()) {
    constructionArgs_.loaderType = loaderType.value();
  }
  state_ = std::make_shared<ReloadableState>();
  bool callerHoldsLock =
      constructionArgs_.loaderType == InitLoader::LOADER_TYPE::IMMEDIATE;
  state_->initLoader_.init(
      constructionArgs_.loaderType,
      [this, acquireLock = !callerHoldsLock]() { this->init(acquireLock); });
}

void LlamaModel::init(bool acquireLock) {
  SharedSnapshot snap(state_, stateMtx_);
  if (!acquireLock) {
    snap.disable();
  }
  snap.lockRead();

  // Defensive guard: not reachable under normal usage because reload() is
  // only called after waitForLoadInitialization() returns, at which point the
  // delayed init callback has already completed. Protects against a misuse
  // scenario where reload() races with the initial delayed load.
  if (snap->llmContext_) {
    return;
  }

  const auto& modelPath = constructionArgs_.modelPath;
  auto configFilemap = constructionArgs_.configFilemap;

  setVerbosityLevel(configFilemap);

  metadata_.parse(modelPath, ADDON_ID);
  {
    auto fileType = metadata_.tryGetU32("general.file_type");
    QLOG_IF(
        Priority::DEBUG,
        string_format(
            "[LlamaModel] general.file_type = %s\n",
            fileType.has_value() ? std::to_string(*fileType).c_str()
                                 : "unknown"));
  }

  if (!snap.promoteToWrite()) {
    return;
  }

  {
    std::string backendsDir;
    if (auto it = configFilemap.find("backendsDir");
        it != configFilemap.end()) {
      backendsDir = it->second;
      configFilemap.erase(it);
    }
    std::string openclCacheDir;
    if (auto it = configFilemap.find("openclCacheDir");
        it != configFilemap.end()) {
      openclCacheDir = it->second;
      configFilemap.erase(it);
    }
    snap->backendsHandle_ = LlamaBackendsHandle(backendsDir, openclCacheDir);
  }

  // Addon-only knobs: consume them here so they are not forwarded to
  // llama.cpp's argument parser, which would reject them as unknown. The
  // speculative keys are llama-server flags that the parser only registers
  // for the server and CLI examples.
  qvac_lib_inference_addon_llama::speculative::SpeculativeConfig
      speculativeConfig;
  try {
    snap->cacheCheckpointPolicy_ =
        qvac_lib_inference_addon_llama::cache::parseCheckpointPolicy(
            configFilemap);
    snap->cacheRamBytes_ =
        qvac_lib_inference_addon_llama::cache::parseCacheRamBytes(
            configFilemap);
    snap->cacheShareAcrossKeys_ =
        qvac_lib_inference_addon_llama::cache::parseCacheShareAcrossKeys(
            configFilemap);
    speculativeConfig =
        qvac_lib_inference_addon_llama::speculative::parseSpeculativeConfig(
            configFilemap);
    qvac_lib_inference_addon_llama::speculative::requireDraftModelFile(
        speculativeConfig);
  } catch (const std::invalid_argument& e) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, e.what());
  }
  // Disk snapshots only ever go to a private directory; one that cannot be
  // created fails the load here rather than a request later.
  if (snap->cacheCheckpointPolicy_.storage ==
      qvac_lib_inference_addon_llama::utils::SnapshotStorage::Disk) {
    try {
      qvac_lib_inference_addon_llama::utils::requireSnapshotDirectory(
          snap->cacheCheckpointPolicy_.directory);
    } catch (const std::exception& e) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          std::string("cache_checkpoint_storage 'disk': ") + e.what());
    }
  }

  auto normalized = load_fit_normalization::normalizeLoadForFit(
      modelPath,
      std::move(configFilemap),
      metadata_,
      pendingFinetuneOverrides_,
      load_fit_normalization::productionDependencies(
          LlamaModel::llamaLogCallback));
  snap->normalizedFitSnapshot_ = normalized.fitSnapshot;
  runtimeBackendDevice_ = normalized.runtimeBackendDevice;
  common_params params = std::move(normalized.params);
  try {
    qvac_lib_inference_addon_llama::speculative::applySpeculativeConfig(
        speculativeConfig, params);
  } catch (const std::invalid_argument& e) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, e.what());
  }
  requireDraftModelMatch(params, modelPath);
  // Fabric reads LLAMA_GDN_DEFERRED while it creates the model's and the
  // draft's contexts.
  std::optional<GdnDeferredLease> gdnDeferredLease(
      std::in_place, normalized.vulkanOnly);

  snap.demoteToRead();
  common_init_result_ptr llamaInit = common_init_from_params(params);

  if (!snap.promoteToWrite()) {
    return;
  }

  std::unique_ptr<
      qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
      speculative;
  if (llamaInit && llamaInit->model() != nullptr &&
      llamaInit->context() != nullptr) {
    speculative =
        qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime::create(
            params, llamaInit->model(), llamaInit->context());
  }
  gdnDeferredLease.reset();

  snap->isTextLlm_ = constructionArgs_.projectionPath.empty();
  snap->llmContext_ = createContext(
      std::string(constructionArgs_.projectionPath),
      params,
      std::move(llamaInit),
      std::move(speculative));

  if (snap->llmContext_) {
    snap->llmContext_->setCacheCheckpointPolicy(snap->cacheCheckpointPolicy_);
    snap->llmContext_->setSharesCacheAcrossKeys(snap->cacheShareAcrossKeys_);
    validateCheckpointBudget(*snap);
    snap->cacheManager_.emplace(
        snap->llmContext_.get(),
        [this](bool resetStats) { this->resetState(resetStats); });
    snap->ramTier_ =
        std::make_shared<batching::SlotStateCache>(snap->cacheRamBytes_);
    snap->cacheManager_->setRamTier(snap->ramTier_);
    snap->fileIndex_ = std::make_shared<
        qvac_lib_inference_addon_llama::cache::CacheFileIndex>();
    snap->cacheManager_->setFileIndex(snap->fileIndex_);
  }

  if (isMultiBatchActivated(*snap)) {
    snap->batchScheduler_ = initBatchScheduler(*snap);
  }
}

void LlamaModel::validateCheckpointBudget(ReloadableState& state) {
  namespace utils = qvac_lib_inference_addon_llama::utils;
  const auto& policy = state.cacheCheckpointPolicy_;
  if (policy.maxBytes == 0 || policy.maxCount == 0) {
    return;
  }
  llama_model* mdl = state.llmContext_->getModel();
  llama_context* ctx = state.llmContext_->getCtx();
  if (mdl == nullptr || ctx == nullptr) {
    return;
  }
  // Only models that cannot trim a KV tail, and sliding-window models, keep
  // checkpoints; a budget on any other model is inert and needs no
  // validation.
  const std::optional<std::string> architecture =
      utils::getModelArchitecture(mdl);
  const bool isDeepSeekV4 = architecture.has_value() &&
                            utils::isDeepSeekV4Architecture(*architecture);
  const auto& params = state.llmContext_->getParams();
  const bool fullState = utils::needsFullStateSnapshot(
      llama_model_is_recurrent(mdl), llama_model_is_hybrid(mdl), isDeepSeekV4);
  const int32_t nSwa = llama_model_n_swa(mdl);
  // The slot limit, not n_ctx_seq, which is the whole pool when unified.
  const uint32_t nCtxSeq =
      batching::perSeqCeiling(llama_n_ctx(ctx), llama_n_seq_max(ctx));
  const bool slidingWindow = !fullState && utils::takesSlidingWindowCheckpoints(
                                               nSwa, params.swa_full, nCtxSeq);
  if (!fullState && !slidingWindow) {
    return;
  }
  // A sliding-window checkpoint grows per token only until the window is
  // full, so the extrapolation stops there.
  const uint32_t perSeqTokens =
      slidingWindow ? utils::slidingWindowCheckpointCells(nSwa) : nCtxSeq;
  const uint64_t worstCase = utils::estimateMaxSequenceStateBytes(
      ctx,
      llama_model_get_vocab(mdl),
      perSeqTokens,
      utils::untrimmableSnapshotScope());
  if (worstCase == 0) {
    QLOG_IF(
        Priority::WARNING,
        "[LlamaModel] could not measure the sequence state size; "
        "cache_checkpoints_max_bytes is enforced at runtime only\n");
    return;
  }
  const uint64_t needed = worstCase * static_cast<uint64_t>(policy.maxCount);
  if (needed > policy.maxBytes) {
    const uint64_t fit = policy.maxBytes / worstCase;
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        string_format(
            "[LlamaModel] cache_checkpoints_max_bytes=%llu cannot hold "
            "cache_checkpoints=%zu checkpoints: one checkpoint covering "
            "%u tokens takes up to %llu bytes, so %zu need %llu. "
            "Lower cache_checkpoints to %llu or raise the budget.",
            static_cast<unsigned long long>(policy.maxBytes),
            policy.maxCount,
            perSeqTokens,
            static_cast<unsigned long long>(worstCase),
            policy.maxCount,
            static_cast<unsigned long long>(needed),
            static_cast<unsigned long long>(fit)));
  }
}

bool LlamaModel::isMultiBatchActivated(ReloadableState& state) {
  return state.llmContext_ && llama_n_seq_max(state.llmContext_->getCtx()) > 1;
}

namespace {

// Single source of truth for per-slot driver selection. The model layer owns
// this decision because driver construction needs model-owned handles (the
// shared llama context and the already-loaded mmproj); the scheduler stays
// agnostic of any concrete driver type. `sharedVision` is the loaded mmproj
// (`state.llmContext_` outlives the scheduler, see ReloadableState
// declaration order); null for text-only contexts selects the text driver.
// Capability is queried via `visionContext()` rather than an RTTI cast, so a
// future multimodal context is picked up without inheriting MtmdLlmContext.
batching::DriverFactory buildDriverFactory(
    LlmModelContext shared, mtmd_context* sharedVision,
    qvac_lib_inference_addon_llama::cache::CheckpointPolicy checkpointPolicy,
    bool sharesCacheAcrossKeys, uint64_t maxImagePixels) {
  return [shared,
          sharedVision,
          checkpointPolicy,
          sharesCacheAcrossKeys,
          maxImagePixels](
             const common_params& params,
             uint32_t seqId,
             llama_pos perSeqCtxCeiling) -> std::unique_ptr<SequenceDriver> {
    const auto sid = static_cast<llama_seq_id>(seqId);
    std::unique_ptr<SequenceDriver> driver;
    if (sharedVision != nullptr) {
      driver = std::make_unique<MtmdLlmContext>(
          params, shared, sharedVision, sid, perSeqCtxCeiling, maxImagePixels);
    } else {
      driver = std::make_unique<TextLlmContext>(
          params, shared, sid, perSeqCtxCeiling);
    }
    driver->setCacheCheckpointPolicy(checkpointPolicy);
    driver->setSharesCacheAcrossKeys(sharesCacheAcrossKeys);
    return driver;
  };
}

} // namespace

std::unique_ptr<batching::ContinuousBatchScheduler>
LlamaModel::initBatchScheduler(ReloadableState& state) {
  llama_context* ctx = state.llmContext_->getCtx();
  llama_model* mdl = state.llmContext_->getModel();
  const common_params& cparams = state.llmContext_->getParams();
  const auto batchSize = static_cast<size_t>(llama_n_seq_max(ctx));
  const auto ctxTotalTokens = static_cast<unsigned>(llama_n_ctx(ctx));
  const auto batchCapacity = static_cast<int32_t>(cparams.n_batch);
  const auto maxChunkSize = static_cast<unsigned>(cparams.n_ubatch);
  LlmModelContext shared{
      .model = mdl,
      .lctx = ctx,
      .vocab = mdl != nullptr ? llama_model_get_vocab(mdl) : nullptr,
      .speculative = state.llmContext_->getSpeculative(),
  };
  // The scheduler validates its own geometry (ctxTotalTokens / batchSize, and
  // batchCapacity >= batchSize) with std::invalid_argument, which would escape
  // load unmapped. Both traps are really a `parallel` misconfiguration, so
  // they are reported as InvalidArgument naming the knobs the caller sets.
  try {
#ifdef __EMSCRIPTEN__
    constexpr auto driveMode =
        batching::ContinuousBatchScheduler::DriveMode::Cooperative;
#else
    constexpr auto driveMode =
        batching::ContinuousBatchScheduler::DriveMode::BackgroundThread;
#endif
    auto scheduler = std::make_unique<batching::ContinuousBatchScheduler>(
        shared,
        maxChunkSize,
        ctxTotalTokens,
        batchSize,
        batchCapacity,
        cparams,
        buildDriverFactory(
            shared,
            state.llmContext_->visionContext(),
            state.cacheCheckpointPolicy_,
            state.cacheShareAcrossKeys_,
            maxImagePixels_),
        driveMode);
    scheduler->setRamTier(state.ramTier_);
    scheduler->setFileIndex(state.fileIndex_);
    return scheduler;
  } catch (const std::invalid_argument& e) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        string_format(
            "[LlamaModel] parallel=%zu is too large for this context "
            "(ctx_size=%u, batch_size=%d): %s",
            batchSize,
            ctxTotalTokens,
            batchCapacity,
            e.what()));
  }
}

void LlamaModel::setWeightsForFile(
    const std::string&, std::unique_ptr<std::basic_streambuf<char>>&&) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      "Weight streaming is no longer supported. Pass a disk path; for a "
      "sharded model, pass only the first shard path.");
}

bool LlamaModel::isLoaded() {
  std::shared_lock lock(stateMtx_);
  return static_cast<bool>(state_->llmContext_);
}

llama_context* LlamaModel::getContext() {
  if (!state_->llmContext_) {
    return nullptr;
  }
  return state_->llmContext_->getCtx();
}

llama_model* LlamaModel::getModel() {
  if (!state_->llmContext_) {
    return nullptr;
  }
  return state_->llmContext_->getModel();
}

common_params& LlamaModel::getCommonParams() {
  if (!state_->llmContext_) {
    throw std::runtime_error("Model context not initialized");
  }
  return state_->llmContext_->getParams();
}

void LlamaModel::llamaLogCallback(
    ggml_log_level level, const char* text, void* userData) {
  (void)userData;
  // Convert ggml_log_level to QLOG Priority
  Priority priority = Priority::DEBUG;
  switch (level) {
  case GGML_LOG_LEVEL_ERROR:
    priority = Priority::ERROR;
    break;
  case GGML_LOG_LEVEL_WARN:
    priority = Priority::WARNING;
    break;
  case GGML_LOG_LEVEL_INFO:
    priority = Priority::INFO;
    break;
  case GGML_LOG_LEVEL_DEBUG:
  case GGML_LOG_LEVEL_NONE:
  case GGML_LOG_LEVEL_CONT:
  default:
    priority = Priority::DEBUG;
    break;
  }

  // Only log if the message priority is at or above the configured verbosity
  // level
  QLOG_IF(priority, string_format("[Llama.cpp] %s", text));
}

void LlamaModel::cancel() const {
  const auto finetuneId = currentFinetuneJobId_.load();
  if (finetuneId != qvac_lib_inference_addon_cpp::kNoJobId) {
    requestFinetuneCancel(finetuneId);
  }
  std::shared_lock lock(stateMtx_, std::try_to_lock);
  if (!lock.owns_lock()) {
    // If lock could not be acquired, it means reload
    // is in progress. It would be pointless to cancel
    // after it finishes reloading since there would be
    // nothing executing.
    return;
  }
  cancelImpl();
}

void LlamaModel::cancelInference() const {
  std::shared_lock lock(stateMtx_, std::try_to_lock);
  if (lock.owns_lock()) {
    cancelImpl();
  }
}

void LlamaModel::cancelImpl() const {
  // Guarded by the run counters, never by the scheduler's `hasWork()`:
  // the per-token streaming callback runs on the scheduler's worker
  // thread while it holds the scheduler `mutex_`, so any locking
  // scheduler method called from a cancel issued inside that callback
  // self-deadlocks. The counters are also what keeps cancel state
  // isolated per engine: only the engine with work in flight gets its
  // stop flag set (see `processPromptImpl` for a cancel landing in a run's
  // tail).
  if (state_ && state_->batchScheduler_ && activeBatchJobs_.load() > 0) {
    state_->batchScheduler_->requestCancelAll();
  }
  if (state_ && state_->llmContext_ && activeSingleJobs_.load() > 0) {
    state_->llmContext_->stop();
  }
  // Park a cancel on every registered job. The engine stops above only reach
  // work the run counters already see; a job the scheduler dequeued but that
  // has not armed its cancel action yet (jobStarting ran, the engine slot has
  // not) is invisible to them — it consumes the parked cancel when it arms
  // and stops before its first decode. Park-only: running armed actions here
  // could take engine locks, and this cancel may be issued from a streaming
  // callback on the engine's own worker thread (see above).
  liveJobs_.parkAll();
}

void LlamaModel::setFinetuneCancelSavesCheckpoint(
    const bool save,
    const std::vector<qvac_lib_inference_addon_cpp::JobId>& cancelledJobs) {
  std::scoped_lock lock(finetuneCancelMtx_);
  // Keyed by the snapshot itself, never by currentFinetuneJobId_: the
  // canceller can arm while its snapshotted finetune still sits between the
  // scheduler queue and beginFinetuneJob(), and the mode must still be
  // waiting when that job's per-id cancel dispatches after bind. Scheduler
  // ids are never reused, so an entry can only ever reach the job it names.
  for (const auto id : cancelledJobs) {
    finetuneCancelSaveModes_[id] = save;
  }
}

void LlamaModel::discardFinetuneCancelSaveModes(
    const std::vector<qvac_lib_inference_addon_cpp::JobId>& cancelledJobs) {
  std::scoped_lock lock(finetuneCancelMtx_);
  for (const auto id : cancelledJobs) {
    finetuneCancelSaveModes_.erase(id);
  }
}

void LlamaModel::requestFinetuneCancel(
    const qvac_lib_inference_addon_cpp::JobId id) const {
  std::scoped_lock lock(finetuneCancelMtx_);
  if (currentFinetuneJobId_.load() != id) {
    return;
  }
  // One-shot take of exactly this job's mode; absent means the canceller
  // never chose one (whole-model teardown, internal paths) — no checkpoint.
  bool save = false;
  if (const auto found = finetuneCancelSaveModes_.find(id);
      found != finetuneCancelSaveModes_.end()) {
    save = found->second;
    finetuneCancelSaveModes_.erase(found);
  }
  finetuneCancelRequests_.fetch_add(1);
#ifndef STANDALONE_TEST_BUILD
  finetuner_.requestPause(save);
#else
  static_cast<void>(save);
#endif
}

void LlamaModel::beginFinetuneJob(
    const qvac_lib_inference_addon_cpp::JobId id) {
  std::scoped_lock lock(finetuneCancelMtx_);
  currentFinetuneJobId_.store(id);
}

void LlamaModel::closeFinetuneCancellationWindow() {
  std::scoped_lock lock(finetuneCancelMtx_);
  // Defensive teardown: the job is gone and its id is never reissued, so a
  // mode its cancel never consumed is dead weight from here on.
  finetuneCancelSaveModes_.erase(currentFinetuneJobId_.load());
  currentFinetuneJobId_.store(qvac_lib_inference_addon_cpp::kNoJobId);
}

void LlamaModel::jobStarting(const qvac_lib_inference_addon_cpp::JobId id) {
  // Runs under the scheduler's admission lock (see IModelJobLifecycle), so
  // it must stay quick and must not call back into the scheduler. Registering
  // unarmed here makes every later cancel park instead of no-op.
  liveJobs_.add(id);
}

std::any LlamaModel::process(const std::any& input) {
  return processInput(input, /*clearStaleStop=*/true);
}

std::any LlamaModel::processInput(const std::any& input, bool clearStaleStop) {
  std::shared_lock lock(stateMtx_);
  if (input.type() != typeid(Prompt) &&
      input.type() != typeid(std::vector<Prompt>)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "Invalid input type");
  }
  if (input.type() == typeid(std::vector<Prompt>)) {
    const auto& prompts = std::any_cast<const std::vector<Prompt>&>(input);
    return {processPromptBatchImpl(prompts).outputs};
  }
  validateBitnetQuantization();
  const auto& prompt = std::any_cast<const Prompt&>(input);
#ifndef STANDALONE_TEST_BUILD
  if (prompt.finetuningParams.has_value()) {
    FinetuneTerminalResult::Stats stats{};
    // Release the shared lock before finetune() because reload() inside it
    // acquires an exclusive lock on stateMtx_; safe because finetuning is
    // admitted through MultiJobScheduler::runExclusiveJob, so no inference job
    // holds stateMtx_ while this one runs.
    lock.unlock();
    std::string status = finetuner_.finetune(
        *prompt.finetuningParams,
        &stats,
        prompt.progressCallback,
        prompt.controlCallback,
        prompt.checkpointCallback);
    FinetuneTerminalResult result{"finetune", std::move(status)};
    if (stats.globalSteps > 0 || stats.epochsCompleted > 0) {
      result.stats = stats;
    }
    return std::any(std::move(result));
  }
#else
  if (prompt.finetuningParams.has_value()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "Finetuning not available in standalone test build");
  }
#endif
  return {processPromptImpl(prompt, clearStaleStop)};
}

bool LlamaModel::isConcurrentEligible(const Prompt& prompt) {
  if (prompt.finetuningParams.has_value()) {
    return false;
  }
  // A prefill earns a lane exactly when its product survives the slot
  // teardown as a conversation: a keyed one stays in its sequence for the
  // next request on that key. A lane keeps a keyless request's state at most
  // anonymously, first to be evicted, which no request can count on.
  return !prompt.prefill || !prompt.cacheKey.empty();
}

std::any LlamaModel::process(
    const std::any& input, qvac_lib_inference_addon_cpp::JobId id) {
  const bool isSingle = input.type() == typeid(Prompt);
  const bool isBatch = input.type() == typeid(std::vector<Prompt>);
  // The scheduler registered this id at dequeue (jobStarting); make sure no
  // path out of here — bad input type, finetune, batch, or an early throw —
  // leaves that entry behind. Inner guards removing the same id first are
  // fine: remove is idempotent, unknown ids (kNoJobId) are a no-op.
  ScopeGuard lifecycleGuard([this, id] { liveJobs_.remove(id); });
  if (id == qvac_lib_inference_addon_cpp::kNoJobId || (!isSingle && !isBatch)) {
    return process(input);
  }
  // A tagged single-path prompt owns no scheduler slot: its cancel action
  // stops the single-prompt context. The run-counter gate keeps a late
  // cancel from leaving a stale stop flag on an idle engine, and the
  // ownership check keeps a cancel that outlived its job — the registry
  // entry is still live through the run's completion tail, and cancel()
  // executes an action copy outside the registry lock — from stopping a
  // successor; the action runs under the canceller's shared stateMtx_ (see
  // cancelById), so state_ stays valid.
  const auto processSinglePath = [this, &input, id] {
    // An escaped cancel for a previous job may have set the context's stop
    // flag after that run's last check. Cleared before the run counter is
    // visible and before the parked-cancel re-issue below, so every stop
    // aimed at THIS job — counter-gated or re-issued — lands after the
    // clear.
    {
      std::shared_lock stateLock(stateMtx_);
      if (state_ && state_->llmContext_) {
        state_->llmContext_->resetStopFlag();
      }
    }
    // Counted before arming: both the armed action and the whole-model
    // cancelImpl gate their context stop on this counter, so a cancel landing
    // any time from arming onwards can stop the eval loop; the loop consumes
    // the flag at its first check, before any decode.
    activeSingleJobs_.fetch_add(1);
    currentSingleJobId_.store(id);
    ScopeGuard countGuard([this] {
      currentSingleJobId_.store(qvac_lib_inference_addon_cpp::kNoJobId);
      activeSingleJobs_.fetch_sub(1);
    });
    const bool parkedCancel = liveJobs_.add(id, [this, id] {
      if (state_ && state_->llmContext_ && activeSingleJobs_.load() > 0 &&
          currentSingleJobId_.load() == id) {
        state_->llmContext_->stop();
      }
    });
    ScopeGuard registrationGuard([this, id] { liveJobs_.remove(id); });
    if (parkedCancel) {
      // A cancel landed while the job sat between the scheduler queue and
      // this slot (jobStarting parked it). Re-issue it through the armed
      // action: the counter above is already visible, so the context stop
      // lands and the request cancels with the usual rollback.
      cancelById(id);
    }
    return processInput(input, /*clearStaleStop=*/false);
  };
  if (isSingle) {
    const auto& prompt = std::any_cast<const Prompt&>(input);
    if (prompt.finetuningParams.has_value()) {
      beginFinetuneJob(id);
      ScopeGuard finetuneGuard([this] {
        // Window first: once currentFinetuneJobId_ is cleared no cancel can
        // latch a new pause (requestFinetuneCancel serializes on the same
        // mutex), so the discard leaves nothing behind for the next finetune.
        // Covers the exits finetune() never sees: the parked-cancel PAUSED
        // return below and setup throws before the finetuner's own catch.
        closeFinetuneCancellationWindow();
        finetuner_.discardPendingPauseRequest();
      });
      // Arm the finetune cancel so cancelById(id) reaches the finetuner; a
      // cancel parked before this point aborts the job before training starts.
      if (liveJobs_.bind(id, [this, id] { requestFinetuneCancel(id); })) {
        return std::any(FinetuneTerminalResult{"finetune", "PAUSED"});
      }
      return process(input);
    }
    if (!isConcurrentEligible(prompt)) {
      // Live-only prefill: its warmed single-context state is unreachable by
      // lane-based followups, and running it beside admitted peers would race
      // on the shared context. Reject on a parallel model; without a
      // scheduler the single path is the only worker and stays safe.
      {
        std::shared_lock rejectLock(stateMtx_);
        if (state_ && state_->batchScheduler_) {
          throw qvac_errors::StatusError(
              ADDON_ID,
              toString(qvac_errors::general_error::InvalidArgument),
              "prefill without a cacheKey cannot run on a parallel model: "
              "its warmed context is unreachable by concurrent jobs; set a "
              "cacheKey or load with parallel=1");
        }
      }
      return processSinglePath();
    }
  }
  std::shared_lock lock(stateMtx_);
  if (!state_ || !state_->batchScheduler_) {
    lock.unlock();
    return isSingle ? processSinglePath() : process(input);
  }
  if (isBatch) {
    return {processConcurrentBatch(
        std::any_cast<const std::vector<Prompt>&>(input), id)};
  }
  return {processConcurrent(std::any_cast<const Prompt&>(input), id)};
}

std::vector<std::string> LlamaModel::processConcurrentBatch(
    const std::vector<Prompt>& prompts,
    const qvac_lib_inference_addon_cpp::JobId id) {
  // Tag the scheduler group with the job id so a cancel can target it before
  // any admission. Job ids are minted monotonically and never reused, so a tag
  // cannot be confused with a later group's.
  const auto groupTag = static_cast<uint64_t>(id);
  // The group's live slots, shared with its cancel action: every admission's
  // (seqId -> admissionId) ownership pair. A slot joins at admission and
  // leaves the moment it ends — the scheduler may recycle the seqId to a
  // peer job, so a late group cancel must never see it; and because a
  // snapshot taken before that removal can still race the recycle, each
  // cancel also carries the admissionId so the scheduler itself rejects a
  // stale target. `cancelled` marks the whole group: requests admitted after
  // the cancel are torn down at admission instead of outliving their group.
  struct GroupSlots {
    std::mutex mtx;
    std::unordered_map<uint32_t, uint64_t> seqs;
    bool cancelled = false;
  };
  auto slots = std::make_shared<GroupSlots>();

  // The group's cancel action: tear down every slot it currently holds, and
  // settle the group when some of its requests are still queued — those have
  // no slot to tear down, and waiting for them to be admitted means waiting on
  // whichever unrelated group currently holds the pool. Runs under the
  // canceller's shared stateMtx_ (see cancelById), so state_ stays valid; it
  // releases slots->mtx before touching the scheduler, so it never holds both
  // locks at once.
  const auto cancelGroup = [this, slots, groupTag] {
    std::vector<std::pair<uint32_t, uint64_t>> seqs;
    {
      std::lock_guard<std::mutex> seqsLock(slots->mtx);
      slots->cancelled = true;
      seqs.assign(slots->seqs.begin(), slots->seqs.end());
      slots->seqs.clear();
    }
    if (state_ && state_->batchScheduler_) {
      for (const auto& [seqId, admissionId] : seqs) {
        state_->batchScheduler_->cancel(seqId, admissionId);
      }
      // No-op once every request of the group holds a slot: the loop above
      // already covers it, and the scheduler keeps the graceful in-slot cancel.
      state_->batchScheduler_->cancelGroupQueued(groupTag);
    }
  };

  // Armed BEFORE submission: a cancel that arrives while the group is still
  // entirely queued must reach the drain above, not sit parked until the group
  // is finally admitted. The arming registration also hands back a cancel
  // parked between the scheduler dequeue and here (jobStarting -> parkAll),
  // which is refused as Cancelled — the structured code consumers already
  // match on for every other cancellation terminal, rather than a bare
  // runtime_error whose message they would have to string-match.
  if (liveJobs_.add(id, cancelGroup)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_lib_inference_addon_llama::errors::toString(
            qvac_lib_inference_addon_llama::errors::Cancelled),
        "LlamaModel: batch cancelled before it could run (cancelled between "
        "the scheduler dequeue and admission)");
  }
  ScopeGuard mapGuard([this, id] { liveJobs_.remove(id); });

  const SeqAssignedObserver onSeqAssigned =
      [this, id, slots, cancelGroup](
          size_t, uint32_t seqId, uint64_t admissionId) {
        {
          std::lock_guard<std::mutex> seqsLock(slots->mtx);
          if (slots->cancelled) {
            return true;
          }
          slots->seqs[seqId] = admissionId;
        }
        // Re-arming per admission is idempotent — the action reads the live
        // set. A true return means a cancel parked before the group had any
        // slot: mark the group so later admissions die too, and let the
        // scheduler kill this one before it decodes.
        if (liveJobs_.bind(id, cancelGroup)) {
          std::lock_guard<std::mutex> seqsLock(slots->mtx);
          slots->cancelled = true;
          slots->seqs.erase(seqId);
          return true;
        }
        return false;
      };
  const SeqObserver onSeqDone = [slots](size_t, uint32_t seqId) {
    std::lock_guard<std::mutex> seqsLock(slots->mtx);
    slots->seqs.erase(seqId);
  };

  batching::BatchResult result =
      processPromptBatchImpl(prompts, onSeqAssigned, onSeqDone, groupTag);
  // Leave the group's complete terminal snapshot behind for the tagged
  // jobEnded event: model-level figures from the run's own stats snapshot,
  // TTFT/TPS averaged over the group's requests that produced them, token
  // counts summed (see aggregateObservedStats).
  if (!result.requestStats.empty()) {
    qvac_lib_inference_addon_cpp::RuntimeStats terminal = jobTerminalStats(
        result, batching::aggregateObservedStats(result.requestStats));
    std::lock_guard<std::mutex> statsLock(jobStatsMtx_);
    jobStats_[id] = std::move(terminal);
  }
  return std::move(result.outputs);
}

std::string LlamaModel::processConcurrent(
    const Prompt& prompt, qvac_lib_inference_addon_cpp::JobId id) {
  // Tagged like the batch path, so a cancel arriving while this request is
  // still queued behind a wider group settles it now instead of waiting for
  // that group to release a slot.
  const auto groupTag = static_cast<uint64_t>(id);
  // The job's slot identity, shared with its ONE cancel action — the same
  // shape the batch path uses (GroupSlots), for the same reason: the action is
  // installed once and re-reads live state, so ordering against admission
  // cannot matter. Replacing the action at admission instead (the previous
  // design) lost exactly that race: JobCancelRegistry::cancel copies the
  // action out and runs it outside the registry lock, so a copy of the
  // queued-only action could run after admission had already made
  // cancelGroupQueued a no-op (admittedCount == totalCount) — the freshly
  // bound slot action was never invoked, the cancel evaporated, and the
  // caller's promise waited out the whole generation.
  struct SlotIdentity {
    std::mutex mtx;
    std::optional<std::pair<uint32_t, uint64_t>> admission;
    bool cancelled = false;
  };
  auto slot = std::make_shared<SlotIdentity>();

  // The cancel action: tear down the slot when one is held (the scheduler
  // validates the admission id, so a stale pair can never hit the seqId's
  // next occupant), and settle the request through cancelGroupQueued while it
  // is still queued (a no-op once admitted). Whichever side of admission the
  // cancel lands on, exactly one mechanism acts. Runs under the canceller's
  // shared stateMtx_ (see cancelById), so state_ stays valid; slot->mtx is
  // released before touching the scheduler, so it never holds both locks.
  const auto cancelSingle = [this, slot, groupTag] {
    std::optional<std::pair<uint32_t, uint64_t>> admission;
    {
      std::lock_guard<std::mutex> slotLock(slot->mtx);
      slot->cancelled = true;
      admission = slot->admission;
    }
    if (state_ && state_->batchScheduler_) {
      if (admission.has_value()) {
        state_->batchScheduler_->cancel(admission->first, admission->second);
      }
      state_->batchScheduler_->cancelGroupQueued(groupTag);
    }
  };
  // Armed BEFORE submission, for the same reason the batch path is: until
  // admission there is no slot to cancel, and a parked cancel would otherwise
  // only be consumed once a slot frees. Arming here also surfaces a cancel
  // parked between the scheduler dequeue and this call (jobStarting ->
  // parkAll), refused as Cancelled — the same structured terminal the batch
  // path gives it, so consumers never string-match a message.
  if (liveJobs_.add(id, cancelSingle)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_lib_inference_addon_llama::errors::toString(
            qvac_lib_inference_addon_llama::errors::Cancelled),
        "LlamaModel: request cancelled before it could run (cancelled between "
        "the scheduler dequeue and admission)");
  }
  ScopeGuard mapGuard([this, id] { liveJobs_.remove(id); });

  const SeqAssignedObserver onSeqAssigned =
      [this, id, slot, cancelSingle](
          size_t, uint32_t seqId, uint64_t admissionId) {
        {
          std::lock_guard<std::mutex> slotLock(slot->mtx);
          if (slot->cancelled) {
            return true;
          }
          slot->admission = {seqId, admissionId};
        }
        // Idempotent re-arm of the SAME action, exactly like the batch path:
        // a true return means a whole-model cancel parked between add() and
        // this admission — mark the job cancelled and let the scheduler kill
        // the slot before it decodes.
        if (liveJobs_.bind(id, cancelSingle)) {
          std::lock_guard<std::mutex> slotLock(slot->mtx);
          slot->cancelled = true;
          slot->admission.reset();
          return true;
        }
        return false;
      };
  // Drop the job the moment the slot ends. The scheduler frees the seqId
  // here and may hand it to a peer job before this call returns and mapGuard
  // runs; removing now stops the stale action from making cancelById target
  // that peer's slot.
  const SeqObserver onSeqDone = [this, id](size_t, uint32_t) {
    liveJobs_.remove(id);
  };

  const std::vector<Prompt> singleBatch{prompt};
  batching::BatchResult result =
      processPromptBatchImpl(singleBatch, onSeqAssigned, onSeqDone, groupTag);
  // Leave the job's complete terminal snapshot behind for the tagged
  // jobEnded event (consumeJobStats), queued right after this returns. A
  // throwing job never gets a jobEnded, so nothing is stored on that path.
  if (!result.requestStats.empty()) {
    qvac_lib_inference_addon_cpp::RuntimeStats terminal =
        jobTerminalStats(result, result.requestStats.front());
    std::lock_guard<std::mutex> statsLock(jobStatsMtx_);
    jobStats_[id] = std::move(terminal);
  }
  if (prompt.outputCallback) {
    return {};
  }
  return result.outputs.empty() ? std::string{}
                                : std::move(result.outputs.front());
}

qvac_lib_inference_addon_cpp::RuntimeStats LlamaModel::jobTerminalStats(
    const batching::BatchResult& result,
    const batching::ObservedRequestStats& observed) const {
  // batchRuntimeStatsLocked's key set with the job's own observed figures in
  // place of the aggregate values. Composed purely from the run's returned
  // snapshot — no live scheduler read, no llama_perf_context_reset: a peer
  // job may be mid-decode on the shared context, and the reset belongs only
  // to the explicitly requested whole-model runtimeStats().
  qvac_lib_inference_addon_cpp::RuntimeStats terminal = {
      {"TTFT", observed.ttftMs},
      {"TPS", observed.genTps},
      {"ppTPS", result.prefillTps},
      {"CacheTokens", observed.cacheTokens},
      {"generatedTokens", observed.generatedTokens},
      {"promptTokens", observed.promptTokens},
      // This comes from `observed`, not the aggregate: the aggregate is
      // `group->stats = stats_`, a copy of the scheduler-wide accumulator, so
      // under overlapping top-level `run()` calls it reports a peer's figures
      // as this job's. `toolDefinitionsDropped` cannot tolerate that at all —
      // it answers "did *my* render lose its tools", which is what the SDK
      // consumes in place of a heuristic (QVAC-23460).
      {"toolDefinitionsDropped", observed.toolDefinitionsDropped},
      // visionEncodeMs/Tiles intentionally omitted, matching
      // batchRuntimeStatsLocked: concurrent prompts share the one
      // per-context accumulator, so a per-job value would be misattributed.
      // Unlike the two above, those have no per-slot source to move to.
      {"avgConcurrentSeq", result.stats.avgConcurrentSeq()},
      {"backendDevice", runtimeBackendDevice_}};
  // Unlike the vision counters, the stop reason IS per-sequence, so a job can
  // report its own without misattribution — a single concurrent prompt would
  // otherwise silently lose the stat the sequential path emits. Present only
  // when it is honest: absent for a group whose requests disagree (see
  // aggregateObservedStats), which addon.js tolerates by mapping only a
  // numeric value.
  if (observed.stopReason.has_value()) {
    terminal.emplace_back(
        "stopReason", static_cast<int64_t>(*observed.stopReason));
  }
  if (state_->llmContext_->getSpeculative() != nullptr) {
    terminal.emplace_back("draftTokens", observed.draftTokens);
    terminal.emplace_back("draftAcceptedTokens", observed.draftAcceptedTokens);
  }
  return terminal;
}

qvac_lib_inference_addon_cpp::RuntimeStats LlamaModel::consumeJobStats(
    const qvac_lib_inference_addon_cpp::JobId id) const {
  // Pure take of the snapshot built when the job finished (see
  // jobTerminalStats): the jobEnded path must not touch live model state.
  std::lock_guard<std::mutex> statsLock(jobStatsMtx_);
  const auto found = jobStats_.find(id);
  if (found == jobStats_.end()) {
    return {};
  }
  qvac_lib_inference_addon_cpp::RuntimeStats stats = std::move(found->second);
  jobStats_.erase(found);
  return stats;
}

void LlamaModel::cancelById(qvac_lib_inference_addon_cpp::JobId id) const {
  // The shared lock keeps state_ alive for whatever cancel action runs —
  // each job registered the action that stops its own engine.
  std::shared_lock lock(stateMtx_);
  if (!state_) {
    return;
  }
  liveJobs_.cancel(id);
}

void LlamaModel::rejectUnsupportedLogprobs(
    const Prompt& prompt, const LlmContext& context) {
  if (!prompt.generationParams.top_logprobs.has_value()) {
    return;
  }
  if (context.getSpeculative() != nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "generationParams.top_logprobs is not supported with speculative "
        "decoding");
  }
  // A backend sampler keeps only its own output, not the raw row.
  if (context.samplesOnBackend()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "generationParams.top_logprobs is not supported with backend "
        "sampling");
  }
}

void LlamaModel::rejectUnsupportedContinuation(
    const Prompt& prompt, const LlmContext& context,
    const common_params& params, const std::vector<common_chat_msg>& messages) {
  if (!prompt.generationParams.continue_final_message.value_or(false)) {
    return;
  }
  qvac_lib_inference_addon_llama::utils::requireContinuableMessage(
      messages, params.use_jinja, context.historyReasoningTags());
  qvac_lib_inference_addon_llama::utils::requireNoLoadedOutputGrammar(
      params.sampling.grammar);
}

LlamaModel::ResolvedPrompt
LlamaModel::resolveChatAndTools(const Prompt& prompt) {
  ResolvedPrompt resolved;
  auto parseAndPreflight = [this, &prompt](const std::string& input) {
    auto parsed = formatPrompt(input);
    // handleCache mutates the active session after parsing, so these refusals
    // leave it untouched.
    if (!state_->isTextLlm_) {
      preflightImagePixels(parsed, prompt.media, maxImagePixels_);
    }
    rejectUnsupportedContinuation(
        prompt,
        *state_->llmContext_,
        state_->llmContext_->getParams(),
        parsed.chatMsgs);
    return parsed;
  };
  // Load all prompt media (hoisted byte buffers and inline paths) in
  // prompt-marker order so each bitmap binds to its own MTMD marker.
  auto validateAndLoadPlannedMedia =
      [this, &prompt](const ParsedPromptPayload& parsed) {
        // `tool_choice` is checked against the freshly parsed tool list here,
        // before the first bitmap reaches the long-lived multimodal context.
        // `bitmaps_` is drained only by `tokenizeChat`, so a choice rejected
        // after the load would leave this request's media behind — and the next
        // multimodal request would then hand `mtmd_tokenize` more bitmaps than
        // its text has markers, which fabric refuses outright in
        // `mtmd_tokenizer`'s constructor (tools/mtmd/mtmd.cpp). One caller's
        // bad argument would cost the *following* request its turn. Both call
        // sites below have the parsed tools in hand before they load anything,
        // so the ordering costs nothing.
        qvac_lib_inference_addon_llama::utils::validateToolChoice(
            prompt.generationParams.tool_choice, parsed.tools);
        if (state_->isTextLlm_ && !parsed.mediaPlan.empty()) {
          throw qvac_errors::StatusError(
              ADDON_ID,
              toString(MediaNotSupported),
              "Media not supported by text-only models");
        }
        validateByteBufferCount(parsed.mediaPlan, prompt.media.size());
        for (const auto& step : computeMediaLoadOrder(parsed.mediaPlan)) {
          if (step.source == MediaSource::ByteBuffer) {
            loadMedia(prompt.media[step.byteIndex]);
          } else {
            state_->llmContext_->loadMedia(step.path);
          }
        }
      };
  if (state_->cacheManager_.has_value()) {
    // The base key's file is a source like any file this model has used.
    if (state_->fileIndex_) {
      state_->fileIndex_->note(prompt.baseCacheKey);
    }
    ParsedPromptPayload parsedPrompt;
    resolved.isCacheLoaded = state_->cacheManager_->handleCache(
        parsedPrompt,
        prompt.input,
        parseAndPreflight,
        prompt.cacheKey,
        prompt.ephemeral);
    validateAndLoadPlannedMedia(parsedPrompt);
    resolved.chatMsgs = std::move(parsedPrompt.chatMsgs);
    resolved.tools = std::move(parsedPrompt.tools);
    // A context that shares its cache across keys keeps a request's state
    // without a key too, for the prefix the next request may share with it.
    resolved.shouldResetAfterInference =
        !state_->llmContext_->sharesCacheAcrossKeys() &&
        (state_->cacheManager_->isCacheDisabled() ||
         !state_->cacheManager_->wasCacheUsedInLastPrompt());
  } else {
    ParsedPromptPayload parsedPrompt = parseAndPreflight(prompt.input);
    validateAndLoadPlannedMedia(parsedPrompt);
    resolved.chatMsgs = std::move(parsedPrompt.chatMsgs);
    resolved.tools = std::move(parsedPrompt.tools);
    resolved.shouldResetAfterInference = true;
  }
  return resolved;
}

std::string LlamaModel::processPrompt(const Prompt& prompt) {
  std::shared_lock lock(stateMtx_);
  return processPromptImpl(prompt, /*clearStaleStop=*/true);
}

std::string
LlamaModel::processPromptImpl(const Prompt& prompt, bool clearStaleStop) {
  // Held for the whole request so an explicit `saveCache` waits for it and
  // writes its committed result, never a request in progress.
  std::scoped_lock singleRunLock(singleRunMtx_);
  if (clearStaleStop) {
    // A cancel that lands while the previous run unwinds (its rollback runs
    // after the loop consumed the flag, and the run counter still counts it)
    // sets the flag again. Cleared before this run is counted, so a cancel
    // meant for this run lands after the clear. Untagged entries only: the
    // tagged path clears before it re-issues a parked cancel.
    state_->llmContext_->resetStopFlag();
  }
  activeSingleJobs_.fetch_add(1);
  ScopeGuard jobGuard([this] { activeSingleJobs_.fetch_sub(1); });
  state_->lastRun_.store(
      ReloadableState::LastRunInfo{.wasPrefill = prompt.prefill},
      std::memory_order_relaxed);
  if (state_->batchScheduler_) {
    state_->batchScheduler_->resetRuntimeStats();
    // The single-prompt context runs on seq 0, which the scheduler may hold
    // a parked batch conversation on: write that out of the way first.
    state_->batchScheduler_->evictParked(0);
  }

  // Reset per-inference counters so they don't leak across runs.
  state_->llmContext_->resetToolDefinitionsDropped();
  state_->llmContext_->resetVisionEncodeMs();

  // Prompt media (both hoisted byte buffers and inline paths) is loaded by
  // resolveChatAndTools in prompt-marker order; see computeMediaLoadOrder.
  std::string out;
  // Before the cache session is resolved, so a refusal leaves it untouched.
  rejectUnsupportedLogprobs(prompt, *state_->llmContext_);
  ResolvedPrompt resolved = resolveChatAndTools(prompt);
  state_->llmContext_->setCacheReconciliationEnabled(
      state_->cacheManager_.has_value() &&
      (state_->cacheManager_->wasCacheUsedInLastPrompt() ||
       state_->llmContext_->sharesCacheAcrossKeys()));

  // Media staged above is consumed by `tokenizeChat`, which drains `bitmaps_`
  // on both its success and its `mtmd_tokenize`-failure paths — but only if it
  // is reached. Nothing else clears them: `resetState` does not touch
  // `bitmaps_`, so neither does the catch-all's
  // `resetAndInvalidateActiveCache()`. A bitmap left staged makes the *next*
  // multimodal request hand `mtmd_tokenize` more bitmaps than its text has
  // markers, which fabric refuses outright — one request's failure costing the
  // following one its turn.
  //
  // Four ways out of this function skip `tokenizeChat`, which is why the guard
  // sits here rather than inside it: the early return just below, a throw from
  // `applyGenerationParams` (an invalid per-request `grammar` / `json_schema`),
  // and — inside `tokenizeChat` but ahead of the drain — `requireSampler()`
  // and `requireToolChoiceHonoured()`. Dismissed once eval has returned,
  // whatever it returned: by then the drain has run or the throw has been
  // handled. `resetMedia()` on an already-drained list is an empty `clear()`,
  // and a no-op virtual on text-only contexts.
  ScopeGuard mediaGuard(
      [this] { state_->llmContext_->resetMedia(); }, "mediaGuard/staged-media");

  if (resolved.shouldResetAfterInference &&
      state_->llmContext_->getNPast() > 0) {
    resetState(true);
  }

  auto resetAndInvalidateActiveCache = [this]() {
    resetState(false);
    if (state_->cacheManager_.has_value()) {
      state_->cacheManager_->invalidate();
    }
  };

  bool shouldResetAfterInference = false;

  if (resolved.chatMsgs.empty() && resolved.tools.empty()) {
    QLOG_IF(Priority::INFO, "No messages to process - returning early\n");
    return out;
  }

  // `tool_choice` was validated inside `resolveChatAndTools` above, before it
  // loaded any media — see the comment there. Both properties that ordering
  // buys are worth naming here, where the failure would be felt: the throw is
  // outside the try below, whose catch-all runs
  // `resetAndInvalidateActiveCache()`, so a bad value costs the caller an
  // error rather than the active KV cache (matching how an invalid
  // `json_schema` already behaves via applyGenerationParams); and no bitmap
  // has been appended yet, so it cannot cost the *next* request its turn. The
  // cache *session* is a third thing this ordering does NOT save —
  // `resolveChatAndTools` calls `handleCache` itself, so the session is
  // already resolved by the time the tool list exists to validate against.
  auto restore =
      state_->llmContext_->applyGenerationParams(prompt.generationParams);
  // Render-time overrides ride alongside the sampler overrides and are
  // cleared with them, so a request's `tool_choice` can never leak into the
  // next request's prompt render.
  state_->llmContext_->setRenderOverrides(
      renderOverridesFrom(prompt.generationParams));
  state_->llmContext_->setTokenLogprobs(
      prompt.generationParams.top_logprobs.value_or(0),
      prompt.logprobsCallback);

  try {
    // Labelled: `restore()` rebuilds the sampler and is the one guarded
    // callable here that can legitimately throw.
    ScopeGuard paramsGuard(
        [&] {
          state_->llmContext_->setRenderOverrides({});
          state_->llmContext_->setTokenLogprobs(0, {});
          restore();
        },
        "paramsGuard/generationParams-restore");

    const LlmContext::EvalMessageResult evalResult =
        resolved.tools.empty() ? state_->llmContext_->evalMessage(
                                     resolved.chatMsgs,
                                     resolved.isCacheLoaded,
                                     prompt.prefill,
                                     prompt.cancelRequested)
                               : state_->llmContext_->evalMessageWithTools(
                                     resolved.chatMsgs,
                                     resolved.tools,
                                     resolved.isCacheLoaded,
                                     prompt.prefill,
                                     prompt.cancelRequested);
    // Eval owns the media from here: `tokenizeChat` has drained it, or has
    // thrown past this line and left the guard to.
    mediaGuard.dismiss();

    if (!evalResult.ok) {
      QLOG_IF(
          Priority::DEBUG,
          "Inference was interrupted during prompt evaluation\n");
      if (!evalResult.rollbackOk) {
        resetAndInvalidateActiveCache();
      }
      return out;
    }

    if (prompt.prefill) {
      // On prefill no logits are read, so nothing else waits for the queued
      // decodes before the caller reads runtimeStats() or the cache is saved.
      llama_synchronize(state_->llmContext_->getCtx());
    } else {
      std::ostringstream oss;
      auto callback = prompt.outputCallback;
      if (!prompt.outputCallback) {
        callback = [&](const std::string& token) { oss << token; };
      }

      const LlmContext::GenerateResponseResult generationResult =
          state_->llmContext_->generateResponse(callback);
      if (!generationResult.ok) {
        resetState();
        std::string errorMsg =
            string_format("%s: context overflow\n", __func__);
        throw qvac_errors::StatusError(
            ADDON_ID, toString(ContextOverflow), errorMsg);
      }

      if (!prompt.outputCallback) {
        out = oss.str();
      }

      if (generationResult.rollbackOk) {
        shouldResetAfterInference = resolved.shouldResetAfterInference;
      } else {
        // The driver could not prove the live recurrent state was rolled back
        // to the pre-request cursor. The active cache session must be dropped:
        // otherwise a later same-key prompt could reuse dirty live state, or a
        // cache-key transition could save that dirty state under the old key.
        resetAndInvalidateActiveCache();
      }
    }
  } catch (const qvac_lib_inference_addon_llama::utils::ContinuationRefusal&) {
    // Refused while rendering, before reconciliation or any decode, so a
    // keyless request keeps the state it found. A keyed one rolls back as
    // below.
    const bool cachedRequest = state_->cacheManager_.has_value() &&
                               state_->cacheManager_->hasActiveCache();
    if (cachedRequest && !state_->llmContext_->rollbackFailedRequest()) {
      resetAndInvalidateActiveCache();
    }
    throw;
  } catch (...) {
    // Once `handleCache()` has activated or loaded a cache session, restore the
    // request transaction before deciding whether the session must be dropped.
    const bool cachedRequest = state_->cacheManager_.has_value() &&
                               state_->cacheManager_->hasActiveCache();
    if (!cachedRequest || !state_->llmContext_->rollbackFailedRequest()) {
      resetAndInvalidateActiveCache();
    }
    throw;
  }

  if (shouldResetAfterInference) {
    resetState(false);
  }
  return out;
}

void LlamaModel::saveCache(const std::string& cacheKey) {
  if (cacheKey.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "saveCache: cacheKey must be a non-empty string");
  }
  std::shared_lock lock(stateMtx_);
  if (!state_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "saveCache: the model is not loaded");
  }
  if (state_->fileIndex_) {
    state_->fileIndex_->note(cacheKey);
  }
  using Outcome = batching::SlotStateCache::SaveOutcome;
  Outcome outcome = Outcome::NotHere;
  if (state_->batchScheduler_) {
    // Parked sequences and the RAM tier, written by the scheduler's worker
    // between decode steps.
    outcome = state_->batchScheduler_->saveConversation(cacheKey);
  }
  if (outcome == Outcome::NotHere) {
    // The single-prompt session. On a parallel model it shares the context
    // with the scheduler, so it is only read while no batch job runs (the
    // first batch job invalidates it under the same lock).
    std::scoped_lock singleRunLock(singleRunMtx_);
    if (state_->cacheManager_.has_value() &&
        (!state_->batchScheduler_ || activeBatchJobs_.load() == 0)) {
      switch (state_->cacheManager_->saveForCaller(cacheKey)) {
      case CacheManager::SaveOutcome::Written:
        outcome = Outcome::Written;
        break;
      case CacheManager::SaveOutcome::Current:
        outcome = Outcome::Current;
        break;
      case CacheManager::SaveOutcome::NotHere:
        break;
      }
    }
    // The scheduler already looked in the RAM tier it shares.
    if (outcome == Outcome::NotHere && state_->ramTier_ &&
        !state_->batchScheduler_) {
      outcome = state_->ramTier_->save(cacheKey);
    }
  }
  if (outcome != Outcome::NotHere) {
    return;
  }
  // Nothing in memory: fine when the file already holds the conversation.
  std::error_code ec;
  if (std::filesystem::file_size(cacheKey, ec) > 0 && !ec) {
    return;
  }
  throw qvac_errors::StatusError(
      ADDON_ID,
      toString(qvac_errors::general_error::InvalidArgument),
      "saveCache: no conversation is cached under '" + cacheKey + "'");
}

void LlamaModel::discardCache(const std::string& cacheKey) {
  if (cacheKey.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "discardCache: cacheKey must be a non-empty string");
  }
  std::shared_lock lock(stateMtx_);
  if (!state_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "discardCache: the model is not loaded");
  }
  if (state_->batchScheduler_) {
    // Parked sequences, checkpoints and the RAM tier it shares.
    state_->batchScheduler_->discardConversation(cacheKey);
  }
  // The single-prompt session shares the context with the scheduler on a
  // parallel model, so it is only touched while no batch job runs (the first
  // batch job invalidates it under the same lock).
  std::scoped_lock singleRunLock(singleRunMtx_);
  if (state_->cacheManager_.has_value() &&
      (!state_->batchScheduler_ || activeBatchJobs_.load() == 0)) {
    state_->cacheManager_->discard(cacheKey);
  }
}

void LlamaModel::flushCachesForUnload() {
  std::unique_lock lock(stateMtx_);
  flushResidentCaches();
}

std::future<LlamaModel::CooperativeCacheOutcome>
LlamaModel::enqueueCooperativeCache(
    const std::string& cacheKey, const bool discard) {
  if (cacheKey.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        std::string(discard ? "discardCache" : "saveCache") +
            ": cacheKey must be a non-empty string");
  }
  std::shared_lock lock(stateMtx_);
  if (!state_ || !state_->batchScheduler_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        std::string(discard ? "discardCache" : "saveCache") +
            ": cooperative scheduler is not loaded");
  }
  if (!discard && state_->fileIndex_) {
    state_->fileIndex_->note(cacheKey);
  }
  return discard ? state_->batchScheduler_->enqueueDiscardConversation(cacheKey)
                 : state_->batchScheduler_->enqueueSaveConversation(cacheKey);
}

void LlamaModel::completeCooperativeCache(
    const std::string& cacheKey, const bool discard,
    const CooperativeCacheOutcome outcome) const {
  if (discard || outcome != CooperativeCacheOutcome::NotHere) {
    return;
  }
  std::error_code ec;
  if (std::filesystem::file_size(cacheKey, ec) > 0 && !ec) {
    return;
  }
  throw qvac_errors::StatusError(
      ADDON_ID,
      toString(qvac_errors::general_error::InvalidArgument),
      "saveCache: no conversation is cached under '" + cacheKey + "'");
}

std::vector<std::string>
LlamaModel::processPromptBatch(const std::vector<Prompt>& prompts) {
  std::shared_lock lock(stateMtx_);
  return processPromptBatchImpl(prompts).outputs;
}

void LlamaModel::submitCooperative(
    const std::vector<Prompt>& prompts,
    const qvac_lib_inference_addon_cpp::JobId id) {
  if (id == qvac_lib_inference_addon_cpp::kNoJobId || prompts.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "Cooperative inference requires a job id and at least one prompt");
  }

  auto run = std::make_shared<CooperativeRunState>();
  {
    std::shared_lock stateLock(stateMtx_);
    run->state = state_;
  }
  if (!run->state || !run->state->batchScheduler_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "Cooperative inference requires parallel > 1");
  }
  {
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    if (cooperativeJobs_.contains(id)) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "Duplicate cooperative job id");
    }
    cooperativeJobs_[id] = run;
  }
  ScopeGuard cleanup([this, id] {
    liveJobs_.remove(id);
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    cooperativeJobs_.erase(id);
  });

  auto* scheduler = run->state->batchScheduler_.get();
  const uint64_t groupTag = static_cast<uint64_t>(id);
  const auto cancelGroup = [run, scheduler, groupTag] {
    std::vector<std::pair<uint32_t, uint64_t>> slots;
    {
      std::scoped_lock slotsLock(run->slotsMtx);
      run->cancelled = true;
      slots.assign(run->slots.begin(), run->slots.end());
      run->slots.clear();
    }
    for (const auto& [seqId, admissionId] : slots) {
      scheduler->cancel(seqId, admissionId);
    }
    scheduler->cancelGroupQueued(groupTag);
  };
  if (liveJobs_.add(id, cancelGroup)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_lib_inference_addon_llama::errors::toString(
            qvac_lib_inference_addon_llama::errors::Cancelled),
        "Cooperative job was cancelled before submission");
  }

  const SeqAssignedObserver onSeqAssigned =
      [this, id, run, cancelGroup](
          size_t, uint32_t seqId, uint64_t admissionId) {
        {
          std::scoped_lock slotsLock(run->slotsMtx);
          if (run->cancelled) {
            return true;
          }
          run->slots[seqId] = admissionId;
        }
        if (liveJobs_.bind(id, cancelGroup)) {
          std::scoped_lock slotsLock(run->slotsMtx);
          run->cancelled = true;
          run->slots.erase(seqId);
          return true;
        }
        return false;
      };
  const SeqObserver onSeqDone = [run](size_t, uint32_t seqId) {
    std::scoped_lock slotsLock(run->slotsMtx);
    run->slots.erase(seqId);
  };

  run->batchGuard = enterBatchProcessing(*run->state);
  std::vector<batching::SubmitRequest> requests =
      prepareBatchRequests(*run->state, prompts, onSeqAssigned, onSeqDone);
  scheduler->submitCooperative(std::move(requests), groupTag);
  cleanup.dismiss();
}

bool LlamaModel::stepCooperative() {
  std::shared_ptr<CooperativeRunState> run;
  {
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    if (cooperativeJobs_.empty()) {
      return false;
    }
    run = cooperativeJobs_.begin()->second;
  }
  return run->state->batchScheduler_->stepCooperative();
}

std::optional<std::vector<std::string>>
LlamaModel::takeCooperative(const qvac_lib_inference_addon_cpp::JobId id) {
  std::shared_ptr<CooperativeRunState> run;
  {
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    const auto found = cooperativeJobs_.find(id);
    if (found == cooperativeJobs_.end()) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "Unknown cooperative job id");
    }
    run = found->second;
  }

  std::optional<batching::BatchResult> result;
  try {
    result = run->state->batchScheduler_->takeCooperativeResult(
        static_cast<uint64_t>(id));
  } catch (...) {
    liveJobs_.remove(id);
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    cooperativeJobs_.erase(id);
    throw;
  }
  if (!result.has_value()) {
    return std::nullopt;
  }
  if (!result->requestStats.empty()) {
    qvac_lib_inference_addon_cpp::RuntimeStats terminal = jobTerminalStats(
        *result, batching::aggregateObservedStats(result->requestStats));
    std::scoped_lock statsLock(jobStatsMtx_);
    jobStats_[id] = std::move(terminal);
  }
  liveJobs_.remove(id);
  {
    std::scoped_lock jobsLock(cooperativeJobsMtx_);
    cooperativeJobs_.erase(id);
  }
  return std::move(result->outputs);
}

bool LlamaModel::supportsBatching() const {
  std::shared_lock lock(stateMtx_);
  return state_ && isMultiBatchActivated(*state_);
}

unsigned LlamaModel::activeSlots() const {
  std::shared_lock lock(stateMtx_);
  if (!state_ || !state_->batchScheduler_) {
    return 0;
  }
  return state_->batchScheduler_->occupancy();
}

batching::BatchResult LlamaModel::processPromptBatchImpl(
    const std::vector<Prompt>& prompts,
    const SeqAssignedObserver& onSeqAssigned, const SeqObserver& onSeqDone,
    const uint64_t groupTag) {
  auto batchGuard = enterBatchProcessing(*state_);

  if (prompts.empty()) {
    return {};
  }

  if (!state_->batchScheduler_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "Model is not configured for continuous batching: requires "
        "n_seq_max > 1");
  }
  auto& scheduler = *state_->batchScheduler_;

  std::vector<batching::SubmitRequest> requests =
      prepareBatchRequests(*state_, prompts, onSeqAssigned, onSeqDone);
  return scheduler.processBatch(std::move(requests), groupTag);
}

std::unique_ptr<batching::BatchEntryGuard>
LlamaModel::enterBatchProcessing(ReloadableState& state) {
  // Serialize the entry section (prior-count check, cache invalidation, KV
  // wipe) under batchEntryMutex_: without it a second caller sees a prior
  // count of 1, skips the wipe, and reaches the scheduler while the first is
  // still clearing KV, wiping the second caller's sequences. The lock is
  // released on return so concurrent batch calls still overlap; the caller
  // keeps the guard for the whole job.
  std::lock_guard<std::mutex> entryLock(state.batchEntryMutex_);
  auto guard = std::make_unique<batching::BatchEntryGuard>(
      activeBatchJobs_, [this] { validateBitnetQuantization(); });
  state.lastRun_.store(
      ReloadableState::LastRunInfo{.wasBatch = true},
      std::memory_order_relaxed);
  if (guard->prior() == 0) {
    std::scoped_lock singleRunLock(singleRunMtx_);
    if (state.cacheManager_.has_value()) {
      state.cacheManager_->invalidate();
    }
    state.llmContext_->clearCacheReconciliationState();
    state.llmContext_->setNPast(0);
    state.llmContext_->setCacheTokens(0);
    if (state.batchScheduler_) {
      state.batchScheduler_->clearUnparkedSequences();
    } else if (
        llama_context* lctx = state.llmContext_->getCtx(); lctx != nullptr) {
      if (llama_memory_t mem = llama_get_memory(lctx); mem != nullptr) {
        llama_memory_seq_rm(mem, -1, -1, -1);
      }
      llama_perf_context_reset(lctx);
    }
  }
  return guard;
}

std::vector<batching::SubmitRequest> LlamaModel::prepareBatchRequests(
    ReloadableState& state, const std::vector<Prompt>& prompts,
    const SeqAssignedObserver& onSeqAssigned, const SeqObserver& onSeqDone) {

  std::vector<batching::SubmitRequest> requests;
  requests.reserve(prompts.size());
  for (size_t i = 0; i < prompts.size(); i++) {
    const Prompt& prompt = prompts[i];
    if (!prompt.media.empty() && state.isTextLlm_) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "processPromptBatch: media requires a multimodal model");
    }
    if (prompt.finetuningParams.has_value()) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "processPromptBatch: finetuning is not a batch processing operation");
    }
    // Same keyless prefill policy as the single-prompt path: batch items
    // always run in scheduler lanes, and a lane keeps a keyless request's
    // state at most anonymously, first to be evicted and never written.
    if (!isConcurrentEligible(prompt)) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "processPromptBatch: prefill without a cacheKey cannot run on a "
          "parallel model: its warmed state would belong to no conversation; "
          "set a cacheKey or load with parallel=1");
    }
    rejectUnsupportedLogprobs(prompt, *state.llmContext_);
    ParsedPromptPayload parsed = formatPrompt(prompt.input);
    if (parsed.chatMsgs.empty()) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(EmptyPrompt),
          "processPromptBatch: prompt produced no chat messages");
    }
    // The scheduler's base copy: a single request on seq 0 may be applying
    // its own overrides to the context's params meanwhile.
    rejectUnsupportedContinuation(
        prompt,
        *state.llmContext_,
        state.batchScheduler_->baseParams(),
        parsed.chatMsgs);
    if (!parsed.mediaPaths.empty() && state.isTextLlm_) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "processPromptBatch: media requires a multimodal model");
    }
    if (!state.isTextLlm_) {
      preflightImagePixels(parsed, prompt.media, maxImagePixels_);
    }
    // The base key's file is a source like any file this model has used.
    if (state.fileIndex_) {
      state.fileIndex_->note(prompt.baseCacheKey);
    }
    batching::SubmitRequest sr;
    sr.chatMsgs = std::move(parsed.chatMsgs);
    sr.tools = std::move(parsed.tools);
    sr.media = prompt.media;
    sr.mediaPlan = std::move(parsed.mediaPlan);
    sr.prefill = prompt.prefill;
    sr.cacheKey = prompt.cacheKey;
    sr.ephemeral = prompt.ephemeral;
    sr.overrides = prompt.generationParams;
    // `seen` fires the seq observer exactly once per slot: at admission
    // (onAdmitted), with onToken/onDone as a fallback latch. Only the
    // admission carries the slot's real ownership token; the fallback
    // latches pass the never-matching sentinel, so a cancel action armed
    // through them could never target a slot — acceptable because the
    // scheduler always fires onAdmitted first and the latches only close a
    // theoretical gap.
    auto seen = std::make_shared<std::atomic<bool>>(false);
    auto notifySeq = [onSeqAssigned, seen, requestIndex = i](
                         uint32_t seqId, uint64_t admissionId) {
      if (onSeqAssigned && !seen->exchange(true)) {
        return onSeqAssigned(requestIndex, seqId, admissionId);
      }
      return false;
    };
    sr.streams.onAdmitted = notifySeq;
    sr.streams.onToken = [userCb = prompt.outputCallback,
                          notifySeq](uint32_t seqId, const std::string& piece) {
      notifySeq(seqId, batching::K_UNKNOWN_ADMISSION_ID);
      if (userCb) {
        userCb(piece);
      }
    };
    sr.streams.onLogprobs = prompt.logprobsCallback;
    sr.streams.onDone =
        [notifySeq, onSeqDone, requestIndex = i](uint32_t seqId) {
          notifySeq(seqId, batching::K_UNKNOWN_ADMISSION_ID);
          if (onSeqDone) {
            onSeqDone(requestIndex, seqId);
          }
        };

    requests.push_back(std::move(sr));
  }

  return requests;
}

qvac_lib_inference_addon_cpp::RuntimeStats LlamaModel::runtimeStats() const {
  std::shared_lock lock(stateMtx_);
  const auto lastRun = state_->lastRun_.load(std::memory_order_relaxed);
  if (lastRun.wasBatch && state_->batchScheduler_) {
    return batchRuntimeStatsLocked();
  }
  return singleRuntimeStatsLocked();
}

qvac_lib_inference_addon_cpp::RuntimeStats
LlamaModel::batchRuntimeStatsLocked() const {
  // Pull the live snapshot from the scheduler. It already aggregates
  // across every `processBatch` caller in the current idle epoch
  // (`stats_.reset()` only fires when the queue is both empty and has no
  // in-flight work), so this composes correctly with multiple queued /
  // in-flight batches without LlamaModel having to cache state.
  const batching::RuntimeStatsSnapshot stats =
      state_->batchScheduler_->runtimeStats();
  // TTFT comes from the scheduler's prefill-step timer. No
  // `llama_perf_context_reset` here: this
  // runs under a shared stateMtx_ concurrently with in-flight batch
  // jobs, and the scheduler releases its own mutex around llama_decode,
  // so writing the context's non-atomic perf counters from this path
  // races a mid-decode peer. The counters are cleared instead at the
  // batch-entry epoch boundary (processPromptBatchImpl), which is
  // exclusive with respect to the scheduler.
  qvac_lib_inference_addon_cpp::RuntimeStats result{
      {"TTFT", stats.prefillTimeMs()},
      {"TPS", stats.decodeTokensPerSecond()},
      {"ppTPS", stats.prefillTokensPerSecond()},
      {"CacheTokens", stats.cacheTokens},
      {"generatedTokens", stats.generatedTokens},
      {"promptTokens", stats.promptTokens},
      {"toolDefinitionsDropped", stats.toolDefinitionsDropped},
      // visionEncodeMs/Tiles intentionally omitted in batch mode: multiple
      // prompts share the one per-context accumulator (reset per prompt), so a
      // per-batch value would be misattributed / racy. See singleRuntimeStats.
      {"avgConcurrentSeq", stats.avgConcurrentSeq()},
      {"backendDevice", runtimeBackendDevice_}};
  appendSpeculativeStats(
      result,
      state_->llmContext_->getSpeculative() != nullptr,
      stats.speculative);
  return result;
}

qvac_lib_inference_addon_cpp::RuntimeStats
LlamaModel::singleRuntimeStatsLocked() const {
  constexpr double kMillisInSecond = 1000.0;
  const bool wasPrefill =
      state_->lastRun_.load(std::memory_order_relaxed).wasPrefill;
  // Counted and timed where the work happens, not read from llama's perf
  // counters, which book a one-token decode (a fully cached prompt re-decoding
  // its last token) as generation. See `LlmContext::lastPromptTokenCount`.
  const LlmContext& context = *state_->llmContext_;
  const double promptEvalMs = context.lastPromptEvalMs();
  const int64_t promptTokenCount = context.lastPromptTokenCount();
  const double timeToFirstToken = wasPrefill ? 0.0 : promptEvalMs;
  const int64_t generatedTokens =
      wasPrefill ? 0 : static_cast<int64_t>(context.lastGeneratedTokenCount());
  const int64_t promptTokens = wasPrefill ? 0 : promptTokenCount;
  const double generationMs = context.lastGenerationMs();
  const double tokensPerSecond = (!wasPrefill && generationMs > 0)
                                     ? kMillisInSecond / generationMs *
                                           static_cast<double>(generatedTokens)
                                     : 0.0;
  const double promptProcessingTPS =
      promptEvalMs > 0 ? kMillisInSecond / promptEvalMs *
                             static_cast<double>(promptTokenCount)
                       : 0.0;
  llama_perf_context_reset(state_->llmContext_->getCtx());
  qvac_lib_inference_addon_cpp::RuntimeStats stats{
      {"TTFT", timeToFirstToken},
      {"TPS", tokensPerSecond},
      {"ppTPS", promptProcessingTPS},
      {"CacheTokens",
       static_cast<int64_t>(state_->llmContext_->getCacheTokens())},
      {"generatedTokens", generatedTokens},
      {"promptTokens", promptTokens},
      {"toolDefinitionsDropped",
       static_cast<int64_t>(state_->llmContext_->getToolDefinitionsDropped())},
      // Why the generation stopped, as the numeric GenerationStopReason
      // value; addon.js maps it to a string (same pattern as
      // backendDevice). Prefill-only requests report None rather than
      // echoing the previous generation's reason. Single-sequence
      // semantics — intentionally NOT emitted from
      // batchRuntimeStatsLocked, where one reason cannot describe
      // multiple aggregated requests.
      {"stopReason",
       static_cast<int64_t>(
           wasPrefill ? GenerationStopReason::None
                      : state_->llmContext_->getGenerationStopReason())},
      // Vision-encode time + slice count for the most recent inference.
      // Single-sequence semantics: the context accumulator resets per prompt,
      // so these are only meaningful on this single-prompt path — intentionally
      // NOT emitted from batchRuntimeStatsLocked (multiple prompts share one
      // context, so a per-batch value would be misattributed).
      {"visionEncodeMs", state_->llmContext_->getVisionEncodeMs()},
      {"visionEncodeTiles",
       static_cast<int64_t>(state_->llmContext_->getVisionEncodeTiles())},
      {"avgConcurrentSeq", 1.0},
      {"backendDevice", runtimeBackendDevice_}};
  appendSpeculativeStats(
      stats,
      state_->llmContext_->getSpeculative() != nullptr,
      wasPrefill
          ? qvac_lib_inference_addon_llama::speculative::SpeculativeStats{}
          : state_->llmContext_->speculativeStats());
  return stats;
}

namespace {

// Prefix of the prompt parser's errors, as `run()` reports them.
constexpr std::string_view K_PROMPT_PARSE_TAG = "formatPrompt";

[[noreturn]] void throwInvalidToolTurn(const char* what) {
  throw qvac_errors::StatusError(
      ADDON_ID,
      toString(InvalidInputFormat),
      string_format("%s: %s\n", K_PROMPT_PARSE_TAG.data(), what));
}

std::string optionalString(
    const picojson::object& obj, const char* key, const char* typeError) {
  auto it = obj.find(key);
  if (it == obj.end()) {
    return "";
  }
  if (!it->second.is<std::string>()) {
    throwInvalidToolTurn(typeError);
  }
  return it->second.get<std::string>();
}

[[noreturn]] void throwInvalidContentPart(const std::string& what) {
  throwInvalidToolTurn(what.c_str());
}

// Expands an OpenAI-shaped `content` array into one turn's text. Text parts are
// concatenated; each media part leaves an `<__media__>` marker at its own
// position and records its source in the media plan, in marker order. This is
// what lets a single message interleave text and images, which separate
// `type: "media"` messages cannot express without splitting the turn.
void appendContentParts(
    const picojson::array& parts, const std::string& role, bool isTextLlm,
    std::string& content, std::vector<PlannedMedia>& mediaPlan,
    std::vector<std::string>& mediaPaths) {
  for (const auto& partValue : parts) {
    if (!partValue.is<picojson::object>()) {
      throwInvalidContentPart("content parts must be objects");
    }
    const picojson::object& part = partValue.get<picojson::object>();
    auto typeIt = part.find("type");
    if (typeIt == part.end() || !typeIt->second.is<std::string>()) {
      throwInvalidContentPart("content parts require a string type");
    }
    const std::string& type = typeIt->second.get<std::string>();
    if (type == "text") {
      auto textIt = part.find("text");
      if (textIt == part.end() || !textIt->second.is<std::string>()) {
        throwInvalidContentPart("text content parts require a string text");
      }
      content += textIt->second.get<std::string>();
      continue;
    }
    if (type != "media") {
      throwInvalidContentPart(
          string_format("unsupported content part type: %s", type.c_str()));
    }
    if (role != "user") {
      throwInvalidContentPart(
          "media content parts are only valid on user messages");
    }
    if (isTextLlm) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(MediaNotSupported),
          "Media not supported by text-only models");
    }
    const auto partContentIt = part.find("content");
    if (partContentIt != part.end() &&
        !partContentIt->second.is<picojson::null>()) {
      if (!partContentIt->second.is<std::string>()) {
        throwInvalidContentPart(
            "media content parts require a string path or a byte buffer");
      }
      const std::string path = partContentIt->second.get<std::string>();
      if (!path.empty()) {
        mediaPaths.push_back(path);
        mediaPlan.push_back({MediaSource::Path, path});
        content += mtmd_default_marker();
        continue;
      }
    }
    // The JS layer hoists byte buffers into the leading media messages and
    // leaves the part path-less, the same placeholder a path-less media
    // message uses.
    mediaPlan.push_back({MediaSource::ByteBuffer, ""});
    content += mtmd_default_marker();
  }
}

using qvac_lib_inference_addon_llama::utils::K_MAX_JSON_DEPTH;
using qvac_lib_inference_addon_llama::utils::nestsTooDeep;

// The same value in an order-preserving parse of the request, or null when
// that parse failed or lacks it.
const common_json* orderedChild(const common_json* parent, const char* key) {
  if (parent == nullptr || !parent->is_object() || !parent->contains(key)) {
    return nullptr;
  }
  return &parent->at(key);
}

const common_json* orderedChild(const common_json* parent, size_t idx) {
  if (parent == nullptr || !parent->is_array() || idx >= parent->size()) {
    return nullptr;
  }
  return &parent->at(idx);
}

// A tool's schema and a past call's arguments are written out in the caller's
// key order. picojson's object is a std::map, so its serialize() sorts keys,
// and fabric builds the tool grammar with object properties in schema order:
// a sorted schema rejects arguments written in the order the caller declared
// them. `ordered` is the value from an order-preserving parse of the request;
// without it the value keeps picojson's order.
std::string serializeInCallerOrder(
    const picojson::value& value, const common_json* ordered) {
  return ordered != nullptr ? ordered->dump() : value.serialize();
}

// Past tool calls on an assistant turn, and the call a tool result answers, so
// the chat template renders them in the model's own format instead of the
// caller flattening them into `content`. `orderedMsg` is the same message from
// an order-preserving parse, see serializeInCallerOrder.
void readToolTurnFields(
    const picojson::object& obj, const common_json* orderedMsg,
    common_chat_msg& msg) {
  auto calls = obj.find("tool_calls");
  if (calls != obj.end()) {
    if (msg.role != "assistant") {
      throwInvalidToolTurn("tool_calls is only valid on assistant messages");
    }
    if (!calls->second.is<picojson::array>()) {
      throwInvalidToolTurn("tool_calls must be an array");
    }
    const picojson::array& entries = calls->second.get<picojson::array>();
    const common_json* orderedCalls = orderedChild(orderedMsg, "tool_calls");
    for (size_t idx = 0; idx < entries.size(); ++idx) {
      const picojson::value& entry = entries[idx];
      if (!entry.is<picojson::object>()) {
        throwInvalidToolTurn("each tool_calls entry must be an object");
      }
      const picojson::object& call = entry.get<picojson::object>();
      common_chat_tool_call toolCall;
      toolCall.name =
          optionalString(call, "name", "tool_calls name must be a string");
      if (toolCall.name.empty()) {
        throwInvalidToolTurn("each tool_calls entry needs a name");
      }
      toolCall.id =
          optionalString(call, "id", "tool_calls id must be a string");
      auto args = call.find("arguments");
      if (args == call.end()) {
        toolCall.arguments = "{}";
      } else if (args->second.is<std::string>()) {
        // Must be a JSON object: a template that parses it would otherwise fall
        // back to a render without tools. The iterator overload catches
        // trailing text.
        const std::string& text = args->second.get<std::string>();
        if (nestsTooDeep(text)) {
          throwInvalidToolTurn("tool_calls arguments nest too deep");
        }
        picojson::value parsedArgs;
        std::string parseErr;
        const auto stop =
            picojson::parse(parsedArgs, text.begin(), text.end(), &parseErr);
        if (!parseErr.empty() || !parsedArgs.is<picojson::object>() ||
            text.find_first_not_of(
                " \t\n\r", static_cast<size_t>(stop - text.begin())) !=
                std::string::npos) {
          throwInvalidToolTurn(
              "tool_calls arguments must be an object or a JSON object string");
        }
        toolCall.arguments = text;
      } else if (args->second.is<picojson::object>()) {
        toolCall.arguments = serializeInCallerOrder(
            args->second,
            orderedChild(orderedChild(orderedCalls, idx), "arguments"));
      } else {
        throwInvalidToolTurn(
            "tool_calls arguments must be an object or a JSON object string");
      }
      msg.tool_calls.push_back(std::move(toolCall));
    }
  }
  if (msg.role == "tool") {
    msg.tool_call_id =
        optionalString(obj, "tool_call_id", "tool_call_id must be a string");
    msg.tool_name = optionalString(obj, "name", "name must be a string");
  } else if (obj.find("tool_call_id") != obj.end()) {
    throwInvalidToolTurn("tool_call_id is only valid on tool messages");
  }
}

// Parses a JSON prompt into chat messages, tools and planned media without
// touching model state. `resetMedia` runs before each throw that must drop
// media the caller staged for this prompt. Input that is not an array of
// objects, or has text after the array, is accepted unless `requireObjects`
// is set.
// NOLINTNEXTLINE(readability-function-cognitive-complexity)
ParsedPromptPayload parsePromptPayload(
    const std::string& input, bool isTextLlm,
    const std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>&
        reasoningTags,
    const std::function<void()>& resetMedia, bool requireObjects = false) {
  const char* const parseTag = K_PROMPT_PARSE_TAG.data();
  if (input.empty()) {
    resetMedia();
    std::string errorMsg = string_format("%s: empty prompt\n", parseTag);
    throw qvac_errors::StatusError(ADDON_ID, toString(EmptyPrompt), errorMsg);
  }
  if (nestsTooDeep(input)) {
    resetMedia();
    std::string errorMsg = string_format(
        "%s: input nests deeper than %zu levels\n", parseTag, K_MAX_JSON_DEPTH);
    throw qvac_errors::StatusError(
        ADDON_ID, toString(InvalidInputFormat), errorMsg);
  }
  ParsedPromptPayload parsed;
  std::vector<common_chat_msg>& chatMsgs = parsed.chatMsgs;
  std::vector<common_chat_tool>& tools = parsed.tools;

  picojson::value chatJson;
  std::string err;
  const auto parseEnd =
      picojson::parse(chatJson, input.begin(), input.end(), &err);

  const auto isJsonSpace = [](char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
  };
  if (requireObjects && err.empty() &&
      !std::all_of(parseEnd, input.end(), isJsonSpace)) {
    resetMedia();
    std::string errorMsg =
        string_format("%s: input has text after the JSON value\n", parseTag);
    throw qvac_errors::StatusError(
        ADDON_ID, toString(InvalidInputFormat), errorMsg);
  }
  const auto isObject = [](const picojson::value& item) {
    return item.is<picojson::object>();
  };
  if (requireObjects && err.empty() &&
      (!chatJson.is<picojson::array>() ||
       !std::all_of(
           chatJson.get<picojson::array>().begin(),
           chatJson.get<picojson::array>().end(),
           isObject))) {
    resetMedia();
    std::string errorMsg =
        string_format("%s: input must be a JSON array of objects\n", parseTag);
    throw qvac_errors::StatusError(
        ADDON_ID, toString(InvalidInputFormat), errorMsg);
  }

  if (err.empty() && chatJson.is<picojson::array>()) {
    auto& obj = chatJson.get<picojson::array>();
    // Only read for key order, see serializeInCallerOrder.
    const common_json orderedJson = common_json::parse_no_throw(input);
    const common_json* ordered =
        orderedJson.is_discarded() ? nullptr : &orderedJson;
    if (ordered == nullptr) {
      // picojson accepts input common_json rejects: trailing text after the
      // array, raw invalid UTF-8, numbers like `01`.
      QLOG_IF(
          Priority::DEBUG,
          string_format(
              "[LlamaModel] %s: request is not strict JSON, so tool schemas "
              "and call arguments keep sorted key order\n",
              parseTag));
    }

    int addMediaPlaceholder = 0;
    bool isNextUser = false;
    for (size_t i = 0; i < obj.size(); ++i) {
      const auto& subObj = obj[i];
      if (subObj.is<picojson::object>()) {
        picojson::object jsonObj = subObj.get<picojson::object>();
        const common_json* orderedEntry = orderedChild(ordered, i);

        const std::string type =
            optionalString(jsonObj, "type", "type must be a string");
        if (type == "function") {
          common_chat_tool tool;
          tool.name =
              optionalString(jsonObj, "name", "tool name must be a string");
          if (tool.name.empty()) {
            throwInvalidToolTurn("each function tool needs a top-level name");
          }
          tool.description = optionalString(
              jsonObj, "description", "tool description must be a string");
          if (jsonObj.find("parameters") != jsonObj.end()) {
            tool.parameters = serializeInCallerOrder(
                jsonObj["parameters"],
                orderedChild(orderedEntry, "parameters"));
          }
          tools.push_back(tool);
          continue;
        }

        common_chat_msg newMsg;
        if (jsonObj.find("role") == jsonObj.end()) {
          const char* errorMsg = "role is required in the input\n";
          throw qvac_errors::StatusError(
              ADDON_ID, toString(NoRoleProvided), errorMsg);
        }
        newMsg.role = optionalString(jsonObj, "role", "role must be a string");

        // OpenAI-shaped history leaves `content` null or absent on an
        // assistant turn that only carries `tool_calls`.
        const auto contentIt = jsonObj.find("content");
        const bool contentMissing = contentIt == jsonObj.end() ||
                                    contentIt->second.is<picojson::null>();
        if (contentMissing && jsonObj.find("tool_calls") == jsonObj.end()) {
          const char* errorMsg = "content is required in the input\n";
          throw qvac_errors::StatusError(
              ADDON_ID, toString(NoContentProvided), errorMsg);
        }
        std::string content;
        if (contentMissing) {
          content = std::string();
        } else if (contentIt->second.is<std::string>()) {
          content = contentIt->second.get<std::string>();
        } else if (contentIt->second.is<picojson::array>()) {
          if (type == "media") {
            resetMedia();
            throwInvalidContentPart("media messages require string content");
          }
          try {
            appendContentParts(
                contentIt->second.get<picojson::array>(),
                newMsg.role,
                isTextLlm,
                content,
                parsed.mediaPlan,
                parsed.mediaPaths);
          } catch (...) {
            resetMedia();
            throw;
          }
        } else {
          std::string errorMsg = string_format(
              "%s: content must be a string or an array of content parts\n",
              parseTag);
          throw qvac_errors::StatusError(
              ADDON_ID, toString(InvalidInputFormat), errorMsg);
        }

        if (type == "media") {
          if (isTextLlm) {
            const char* errorMsg = "Media not supported by text-only models";
            throw qvac_errors::StatusError(
                ADDON_ID, toString(MediaNotSupported), errorMsg);
          }

          if (!content.empty()) {
            parsed.mediaPaths.push_back(content);
            parsed.mediaPlan.push_back({MediaSource::Path, content});
          } else {
            parsed.mediaPlan.push_back({MediaSource::ByteBuffer, ""});
          }
          addMediaPlaceholder++;
          isNextUser = true;
          continue;
        }
        if (newMsg.role == "user" && isNextUser) {
          isNextUser = false;
          while (addMediaPlaceholder > 0) {
            addMediaPlaceholder--;
            content.insert(0, mtmd_default_marker());
          }
        }
        if (newMsg.role != "user" && isNextUser) {
          resetMedia();
          std::string errorMsg = string_format(
              "%s: Must append a user question after loading "
              "media\n",
              parseTag);
          throw qvac_errors::StatusError(
              ADDON_ID, toString(UserMessageNotProvided), errorMsg);
        }
        newMsg.content = content;
        if (newMsg.role == "assistant") {
          const auto reasoning = jsonObj.find("reasoning_content");
          if (reasoning != jsonObj.end() &&
              reasoning->second.is<std::string>()) {
            newMsg.reasoning_content = reasoning->second.get<std::string>();
          }
        }
        try {
          readToolTurnFields(jsonObj, orderedEntry, newMsg);
        } catch (...) {
          resetMedia();
          throw;
        }
        chatMsgs.push_back(newMsg);
      }
    }

    if (addMediaPlaceholder > 0) {
      resetMedia();
      std::string errorMsg =
          string_format("%s: No request for media was made\n", parseTag);
      throw qvac_errors::StatusError(
          ADDON_ID, toString(MediaRequestNotProvided), errorMsg);
    }
  }
  if (!err.empty()) {
    resetMedia();
    std::string errorMsg =
        string_format("%s: Invalid input format: %s\n", parseTag, err.c_str());
    throw qvac_errors::StatusError(
        ADDON_ID, toString(InvalidInputFormat), errorMsg);
  }
  // An earlier answer comes back with its reasoning inline, as the addon
  // streamed it. Qwen's templates cut it out of `content` themselves; others
  // (DeepSeek V4, Gemma 4) read it only from `reasoning_content` and would
  // print it as part of the answer. Hand every template the split form, the
  // shape llama-server's OpenAI-compatible input has, cut with the markers
  // the template itself reports.
  if (reasoningTags.has_value()) {
    qvac_lib_inference_addon_llama::utils::moveReasoningOutOfContent(
        chatMsgs, *reasoningTags);
  }
  return parsed;
}

// Rethrows @p error as calcTokens reports every rejection: `InvalidArgument`,
// prefixed `calcTokens:` and, when given, the input @p field, instead of the
// prompt parser's prefix.
[[noreturn]] void
throwCountError(const qvac_errors::StatusError& error, const char* field) {
  std::string_view message = error.what();
  if (message.substr(0, K_PROMPT_PARSE_TAG.size()) == K_PROMPT_PARSE_TAG &&
      message.substr(K_PROMPT_PARSE_TAG.size(), 2) == ": ") {
    message.remove_prefix(K_PROMPT_PARSE_TAG.size() + 2);
  }
  while (!message.empty() && message.back() == '\n') {
    message.remove_suffix(1);
  }
  const std::string prefix = field == nullptr
                                 ? std::string("calcTokens: ")
                                 : string_format("calcTokens: %s: ", field);
  throw qvac_errors::StatusError(
      ADDON_ID,
      toString(qvac_errors::general_error::InvalidArgument),
      prefix + std::string(message));
}

// Parses one calcTokens input, strictly and without touching staged media.
ParsedPromptPayload parseCountInput(
    const std::string& json, const char* field, bool isTextLlm,
    const std::optional<qvac_lib_inference_addon_llama::utils::ReasoningTags>&
        reasoningTags) {
  try {
    // Never resets media: a request running beside this one may have staged
    // it.
    return parsePromptPayload(
        json,
        isTextLlm,
        reasoningTags,
        [] {},
        /* requireObjects = */ true);
  } catch (const qvac_errors::StatusError& error) {
    throwCountError(error, field);
  }
}

} // namespace

ParsedPromptPayload LlamaModel::formatPrompt(const std::string& input) {
  return parsePromptPayload(
      input,
      state_->isTextLlm_,
      state_->llmContext_->historyReasoningTags(),
      [this] { state_->llmContext_->resetMedia(); });
}

size_t LlamaModel::calcTokens(const CalcTokensRequest& request) const {
  std::shared_lock lock(stateMtx_);
  if (!state_ || !state_->llmContext_) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "calcTokens: the model is not loaded");
  }
  LlmContext& context = *state_->llmContext_;
  if (!request.text.has_value() && !request.history.has_value() &&
      !request.tools.has_value()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "calcTokens: pass text, history or tools");
  }
  if (!request.history.has_value() && !request.tools.has_value()) {
    return ::common_tokenize(
               llama_model_get_vocab(context.getModel()),
               *request.text,
               false,
               true)
        .size();
  }

  ParsedPromptPayload conversation;
  if (request.history.has_value()) {
    conversation = parseCountInput(
        *request.history,
        "history",
        state_->isTextLlm_,
        context.historyReasoningTags());
  }
  if (request.tools.has_value()) {
    ParsedPromptPayload tools = parseCountInput(
        *request.tools, "tools", state_->isTextLlm_, std::nullopt);
    if (!tools.chatMsgs.empty()) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(qvac_errors::general_error::InvalidArgument),
          "calcTokens: tools must hold only function definitions");
    }
    conversation.tools.insert(
        conversation.tools.end(),
        std::make_move_iterator(tools.tools.begin()),
        std::make_move_iterator(tools.tools.end()));
  }
  if (!conversation.mediaPlan.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "calcTokens: media messages cannot be counted");
  }
  if (request.text.has_value()) {
    common_chat_msg userTurn;
    userTurn.role = "user";
    userTurn.content = *request.text;
    conversation.chatMsgs.push_back(std::move(userTurn));
  }
  if (conversation.chatMsgs.empty()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(qvac_errors::general_error::InvalidArgument),
        "calcTokens: history and text hold no message to count");
  }
  try {
    return context.countChatTokens(conversation.chatMsgs, conversation.tools);
  } catch (const qvac_errors::StatusError& error) {
    throwCountError(error, nullptr);
  }
}

void LlamaModel::resetState(bool resetStats) {
  state_->llmContext_->resetState(resetStats);
}

std::unique_ptr<LlmContext> LlamaModel::createContext(
    std::string&& projectionPath, common_params& params,
    common_init_result_ptr llamaInit,
    std::unique_ptr<
        qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
        speculative) {
  if (!projectionPath.empty()) {
    params.mmproj.path = std::move(projectionPath);
    return std::make_unique<MtmdLlmContext>(
        params, std::move(llamaInit), maxImagePixels_, std::move(speculative));
  }
  return std::make_unique<TextLlmContext>(
      params, std::move(llamaInit), std::move(speculative));
}

bool LlamaModel::loadMedia(const std::vector<uint8_t>& input) {
  if (state_->isTextLlm_) {
    QLOG_IF(Priority::ERROR, "Media not supported by text-only models");
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(MediaNotSupported),
        "Media not supported by text-only models");
  }
  state_->llmContext_->loadMedia(input);
  return true;
}

bool LlamaModel::isBitnetModel() const {
  return metadata_.hasOneBitQuantization();
}

void LlamaModel::validateBitnetQuantization() {
  llama_model* mdl = getModel();
  if (mdl == nullptr) {
    return;
  }

  char arch[64] = {0};
  int len =
      llama_model_meta_val_str(mdl, "general.architecture", arch, sizeof(arch));
  if (len <= 0 || len >= static_cast<int>(sizeof(arch))) {
    return;
  }

  std::string archStr(arch, static_cast<size_t>(len));
  if (archStr == "bitnet" && !isBitnetModel()) {
    auto fileType = metadata_.tryGetU32("general.file_type");
    throw std::runtime_error(
        "Bitnet models are only supported with TQ1_0 or TQ2_0 quantization "
        "(file_type=" +
        std::to_string(fileType.value_or(0)) + ")");
  }
}

// Finetuning implementation moved to LlamaFinetuner.{hpp,cpp}.
