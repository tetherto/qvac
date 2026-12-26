#include "MtmdLlmContext.hpp"

#include <algorithm>
#include <cassert>
#include <chrono>
#include <cstddef>
#include <filesystem>
#include <system_error>
#include <vector>

#include <common/log.h>
#include <gguf.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama-coreml-ffn.h>
#include <llama/mtmd/mtmd-helper.h>
#include <llama/mtmd/mtmd.h>

#include "CacheCheckpointFile.hpp"
#include "CacheFileIndex.hpp"
#include "CacheManager.hpp"
#include "ContinuousBatchScheduler.hpp"
#include "GenerationParamsApply.hpp"
#include "ImagePixelLimit.hpp"
#include "ImageTokenBudget.hpp"
#include "MediaLoadOrder.hpp"
#include "RequestRecoveryHelpers.hpp"
#include "addon/LlmErrors.hpp"
#include "inference-addon-cpp/Logger.hpp"
#include "utils/ChatTemplateUtils.hpp"
#include "utils/LlamaBatch.hpp"
#include "utils/LogSafeString.hpp"
#include "utils/LoggingMacros.hpp"
#include "utils/ModelMemoryPolicy.hpp"
#include "utils/ScopeGuard.hpp"
#include "utils/SequenceStateSnapshot.hpp"
#include "utils/StopStringMatch.hpp"
// NOLINTNEXTLINE(readability-function-cognitive-complexity)
// NOLINTNEXTLINE(readability-function-cognitive-complexity)

using namespace qvac_lib_inference_addon_llama;
using namespace qvac_lib_inference_addon_llama::errors;
using namespace qvac_lib_inference_addon_llama::request_recovery;
using namespace qvac_lib_inference_addon_cpp::logger;
using namespace qvac_lib_inference_addon_llama::utils;

namespace {

bool isFileInitialized(const std::filesystem::path& path) {
  std::error_code errorCode;
  const auto size = std::filesystem::file_size(path, errorCode);
  return !errorCode && size != 0;
}

// llama-server's `process_mtmd_chunk` post-decode callback: hands each image
// or audio embedding batch to the speculative state. The helper's sub-batch is
// wrapped, without copying, in the llama_batch SpeculativeRuntime takes; both
// lay out positions section-major.
int32_t
speculativePostDecode(const mtmd_helper_embd_batch* embdBatch, void* userData) {
  const auto* runtime =
      static_cast<const speculative::SpeculativeRuntime*>(userData);
  const auto nTokens = static_cast<std::size_t>(embdBatch->n_tokens);
  llama_seq_id seqId = embdBatch->seq_id;
  std::vector<int32_t> nSeqId(nTokens, 1);
  std::vector<llama_seq_id*> seqIds(nTokens, &seqId);
  llama_batch batch{};
  batch.n_tokens = embdBatch->n_tokens;
  batch.embd = const_cast<float*>(embdBatch->embd);
  batch.pos = const_cast<llama_pos*>(embdBatch->pos);
  batch.n_seq_id = nSeqId.data();
  batch.seq_id = seqIds.data();
  return runtime->process(batch) ? 0 : 1;
}
} // namespace

// NOLINTNEXTLINE(readability-function-cognitive-complexity)
MtmdLlmContext::MtmdLlmContext(
    common_params& commonParams, common_init_result_ptr llamaInit,
    uint64_t maxImagePixels,
    std::unique_ptr<
        qvac_lib_inference_addon_llama::speculative::SpeculativeRuntime>
        speculative)
    : llamaInit_(std::move(llamaInit)), speculative_(std::move(speculative)),
      params_(commonParams),
      // See TextLlmContext.
      samplesOnBackend_(commonParams.sampling.backend_sampling),
      maxImagePixels_(maxImagePixels) {
  modelCtx_.model = llamaInit_->model();
  modelCtx_.lctx = llamaInit_->context();
  modelCtx_.speculative = speculative_.get();
  initializeCommonState();
}

MtmdLlmContext::MtmdLlmContext(
    const common_params& commonParams, const LlmModelContext& shared,
    mtmd_context* sharedVision, llama_seq_id seqId, llama_pos perSeqCtxCeiling,
    uint64_t maxImagePixels)
    : sharedVision_(sharedVision), modelCtx_(shared), params_(commonParams),
      maxImagePixels_(maxImagePixels), perSeqCtxCeiling_(perSeqCtxCeiling) {
  seqId_ = seqId;
  if (sharedVision_ == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadModel),
        "MtmdLlmContext: per-slot driver requires a shared vision context");
  }
  initializeCommonState();
}

MtmdLlmContext::~MtmdLlmContext() {
  // See ~TextLlmContext.
  if (llamaInit_ && modelCtx_.lctx != nullptr) {
    llama_synchronize(modelCtx_.lctx);
  }
}

// NOLINTNEXTLINE(readability-function-cognitive-complexity)
void MtmdLlmContext::initializeCommonState() {
  if (modelCtx_.model == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToLoadModel), "Failed to initialize model");
  }

  if (modelCtx_.lctx == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToLoadModel), "Failed to initialize context");
  }

  if (modelCtx_.vocab == nullptr) {
    modelCtx_.vocab = llama_model_get_vocab(modelCtx_.model);
  }
  spec_.bind(modelCtx_.speculative, seqId_);

  // An empty `chat_template` uses the template embedded in the GGUF.
  tmpls_ = common_chat_templates_init(modelCtx_.model, params_.chat_template);
  if (params_.use_jinja) {
    reasoningEffortLevels_ =
        loadReasoningEffortLevels(tmpls_.get(), modelCtx_.model);
  }
  historyReasoningTags_ =
      qvac_lib_inference_addon_llama::utils::historyReasoningTags(
          tmpls_.get(), modelCtx_.model, params_.use_jinja);
  loadUseJinja_ = params_.use_jinja;
  loadEnableThinking_ = params_.reasoning_budget != 0;

  smpl_.reset(common_sampler_init(modelCtx_.model, params_.sampling));
  if (!smpl_) {
    std::string errorMsg = string_format(
        "[MtmdLlm] %s: failed to initialize sampling subsystem\n", __func__);
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToCreateSamplingSystem), errorMsg);
  }

  if ((llama_model_chat_template(modelCtx_.model, nullptr) == nullptr) &&
      params_.chat_template.empty()) {
    QLOG_IF(
        Priority::ERROR,
        string_format(
            "[MtmdLlm] %s: Model does not have chat template\n", __func__));
    QLOG_IF(
        Priority::ERROR,
        "[MtmdLlm]   For old llava models, you may need to use "
        "'--chat-template "
        "vicuna'\n");
    QLOG_IF(
        Priority::ERROR,
        "[MtmdLlm]   For MobileVLM models, use '--chat-template deepseek'\n");
    QLOG_IF(
        Priority::ERROR,
        "[MtmdLlm]   For Mistral Small 3.1, use '--chat-template "
        "mistral-v7'\n");
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "Model does not have chat template");
  }

  if (sharedVision_ == nullptr) {
    initVisionContext();
  }

  // antiprompt init
  antipromptLower_.reserve(params_.antiprompt.size());
  for (const std::string& antiprompt : params_.antiprompt) {
    antipromptLower_.push_back(
        qvac_lib_inference_addon_llama::utils::toLowerAscii(antiprompt));
    auto ids = ::common_tokenize(modelCtx_.lctx, antiprompt, false, true);
    if (ids.size() == 1) {
      antipromptTokens_.push_back(ids[0]);
    }
  }

  // load antiprompt tokens for legacy templates
  if (params_.chat_template == "vicuna") {
    auto tempTokens =
        common_tokenize(modelCtx_.lctx, "ASSISTANT:", false, true);
    antipromptTokens_.insert(
        antipromptTokens_.end(), tempTokens.begin(), tempTokens.end());
  } else if (params_.chat_template == "deepseek") {
    auto tempTokens = common_tokenize(modelCtx_.lctx, "###", false, true);
    antipromptTokens_.insert(
        antipromptTokens_.end(), tempTokens.begin(), tempTokens.end());
  }

  isHarmonyModel_ =
      qvac_lib_inference_addon_llama::utils::isHarmonyModel(modelCtx_.model);
  if (isHarmonyModel_) {
    harmonyCallToken_ =
        qvac_lib_inference_addon_llama::utils::getHarmonyCallToken(
            modelCtx_.lctx);
    if (harmonyCallToken_ == LLAMA_TOKEN_NULL) {
      isHarmonyModel_ = false;
    }
  }
  QLOG_IF(
      Priority::DEBUG,
      string_format(
          "[MtmdLlm] Harmony detection: isHarmony=%d callToken=%d\n",
          isHarmonyModel_,
          harmonyCallToken_));

  // Snapshot-required detection mirrors TextLlmContext: gate on the
  // shared `needsFullStateSnapshot` policy rather than on
  // `llama_memory_can_shift`, which is about RoPE K-shift and reports
  // `true` for recurrent + hybrid memories. See TextLlmContext for
  // the full rationale.
  const auto* const model = modelCtx_.model;
  const std::optional<std::string> architecture =
      qvac_lib_inference_addon_llama::utils::getModelArchitecture(model);
  const bool isDeepSeekV4 =
      architecture.has_value() &&
      qvac_lib_inference_addon_llama::utils::isDeepSeekV4Architecture(
          architecture.value());
  needsFullStateSnapshot_ =
      (model != nullptr) &&
      qvac_lib_inference_addon_llama::utils::needsFullStateSnapshot(
          llama_model_is_recurrent(model),
          llama_model_is_hybrid(model),
          isDeepSeekV4);
  slidingWindowCheckpoints_ =
      (model != nullptr) && !needsFullStateSnapshot_ &&
      qvac_lib_inference_addon_llama::utils::takesSlidingWindowCheckpoints(
          llama_model_n_swa(model),
          params_.swa_full,
          std::min(
              llama_n_ctx_seq(modelCtx_.lctx),
              static_cast<uint32_t>(ctxCeiling())));
  snapshotScope_ =
      qvac_lib_inference_addon_llama::utils::untrimmableSnapshotScope();
  requestRollback_.setScope(snapshotScope_);
}

void MtmdLlmContext::initVisionContext() {
  const char* clipPath = params_.mmproj.path.c_str();
  mtmd_context_params mparams = mtmd_context_params_default();
  mparams.use_gpu = params_.mmproj_use_gpu;
  mparams.backend_device =
      params_.mmproj_backend.empty() ? nullptr : params_.mmproj_backend.c_str();
  mparams.print_timings = true;
  mparams.n_threads = params_.cpuparams.n_threads;
  mparams.image_tile_mode = params_.image_tile_mode;
  mparams.image_no_upscale = params_.image_no_upscale;
  // Defaulted to true in normalizeLoadForFit; mmproj-no-audio=0 turns it back
  // off. Independent of mmproj_use_gpu, which picks the backend rather than
  // the modality.
  mparams.skip_audio = params_.mmproj_no_audio;
  // Forward the per-image token budget to the vision encoder. These were
  // previously dropped: the addon parsed image_min/max_tokens into
  // common_params but never copied them into mtmd_context_params, so a
  // caller-set cap had no effect and the encoder always used the model-metadata
  // default (up to ~4M pixels -> thousands of patches). For dynamic-resolution
  // encoders (Qwen-VL, Pixtral, LFM2, ...) this lets callers bound the
  // O(n_patches^2) encode cost; for fixed-grid encoders it is a no-op.
  mparams.image_min_tokens = params_.image_min_tokens;
  mparams.image_max_tokens = params_.image_max_tokens;

  // When the caller has not set an explicit cap, apply the projector's default
  // from defaultImageMaxTokens. Fully overridable via image_max_tokens config.
  if (mparams.image_max_tokens <= 0) {
    gguf_init_params gp = {};
    gp.no_alloc = true;
    if (gguf_context* gc = gguf_init_from_file(clipPath, gp)) {
      // Mirror mtmd's projector-type resolution: it reads clip.projector_type
      // first and, for mixed vision+audio mmprojs, falls back to
      // clip.vision.projector_type. Qwen Omni and Gemma 4 store their vision
      // projector only under the vision key.
      auto readProjType = [&](const char* key) -> std::string {
        const int64_t id = gguf_find_key(gc, key);
        if (id >= 0 && gguf_get_kv_type(gc, id) == GGUF_TYPE_STRING) {
          return gguf_get_val_str(gc, id);
        }
        return {};
      };
      std::string projType = readProjType("clip.projector_type");
      if (projType.empty()) {
        projType = readProjType("clip.vision.projector_type");
      }
      const int defaultMax = defaultImageMaxTokens(projType);
      // Respect an explicit image_min_tokens floor. mtmd converts both knobs
      // into min/max pixel budgets and throws when max_pixels < min_pixels, so
      // a min at or above the default cap leaves the budget to the caller.
      if (defaultMax > 0 && mparams.image_min_tokens < defaultMax) {
        mparams.image_max_tokens = defaultMax;
      }
      gguf_free(gc);
    }
  }
  // coreml-ffn-vision, as fabric's mtmd tools pass it: the cache directory
  // turns the sidecar on, and mtmd keeps its own copy. Resolving the default
  // directory can throw, so only builds with the sidecar do it.
  std::string coremlFfnCache;
  if (params_.coreml_ffn_vision) {
    if (llama_supports_coreml_ffn()) {
      coremlFfnCache = common_coreml_ffn_cache(params_);
    } else {
      QLOG_IF(
          Priority::WARNING,
          "Core ML FFN is unavailable in this build; the vision encoder uses "
          "the normal FFN\n");
    }
  }
  mparams.coreml_ffn_cache =
      coremlFfnCache.empty() ? nullptr : coremlFfnCache.c_str();
  ctxVision_.reset(mtmd_init_from_file(clipPath, modelCtx_.model, mparams));
  if (ctxVision_.get() == nullptr) {
    std::string errorMsg = string_format(
        "[MtmdLlm] Failed to load vision model from %s\n", clipPath);
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToLoadModel), errorMsg);
  }
}

bool MtmdLlmContext::checkAntiprompt(
    size_t unemittedTail, llama_token emitted) {
  if (antipromptLower_.empty() && templateStops_.empty()) {
    return false;
  }
  constexpr int kNPrev = 32;
  const int tail = static_cast<int>(unemittedTail);
  std::string lastOutput =
      common_sampler_prev_str(smpl_.get(), modelCtx_.lctx, kNPrev + tail);
  if (tail > 0) {
    // See TextLlmContext::checkAntiprompt.
    const size_t unemittedBytes =
        common_sampler_prev_str(smpl_.get(), modelCtx_.lctx, tail).size();
    lastOutput.resize(
        lastOutput.size() - std::min(unemittedBytes, lastOutput.size()));
  }

  // See TextLlmContext::checkAntiprompt: the same shared matcher, so the
  // duplicated stop handling in the two contexts cannot drift apart on the
  // rule that antiprompts fold case and template stops do not.
  if (qvac_lib_inference_addon_llama::utils::matchesAnyStopString(
          lastOutput, antipromptLower_, templateStops_)) {
    return true;
  }

  // check for reverse prompt using special tokens
  const llama_token lastToken =
      unemittedTail > 0 ? emitted : common_sampler_last(smpl_.get());
  for (auto token : antipromptTokens_) {
    if (token == lastToken) {
      return true;
    }
  }
  for (auto token : templateStopTokens_) {
    if (token == lastToken) {
      return true;
    }
  }
  return false;
}

void MtmdLlmContext::requireSampler() {
  if (smpl_) {
    return;
  }
  // See TextLlmContext::requireSampler: one rebuild attempt, so a single
  // failed restore does not brick the context for every later request.
  try {
    smpl_.reset(common_sampler_init(modelCtx_.model, params_.sampling));
  } catch (const std::exception& ex) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] sampler rebuild threw: %s\n",
            forLogMessage(ex.what(), K_MAX_LOG_DIAGNOSTIC).c_str()));
  }
  if (smpl_) {
    QLOG_IF(
        Priority::WARNING,
        "[MtmdLlm] rebuilt the sampler after an earlier restore failure\n");
    return;
  }
  std::string errorMsg = string_format(
      "[MtmdLlm] %s: no sampler is installed and it could not be rebuilt from "
      "the current sampling parameters\n",
      __func__);
  throw qvac_errors::StatusError(
      ADDON_ID, toString(UnableToCreateSamplingSystem), errorMsg);
}

void MtmdLlmContext::tokenizeChat(
    const std::vector<common_chat_msg>& chatMsgs,
    const std::vector<common_chat_tool>& tools, mtmd::input_chunks& chunks,
    bool isCacheLoaded) {
  if (chatMsgs.empty()) {
    std::string errorMsg =
        string_format("[MtmdLlm] %s: no chat messages provided\n", __func__);
    throw qvac_errors::StatusError(ADDON_ID, toString(EmptyPrompt), errorMsg);
  }
  // See TextLlmContext::tokenizeChat: a null sampler left by a failed restore
  // must fail this request, not dereference at the next sample site.
  requireSampler();

  common_chat_templates_inputs inputs;
  std::string formattedChat;

  bool isLastMessageFromUser = false;
  bool addSpecial = false;

  if (cacheReconciliationEnabled_) {
    const auto& lastRole = chatMsgs.back().role;
    isLastMessageFromUser = lastRole == "user" || lastRole == "tool";
    historyEndsAtUserTurn_ = lastRole == "user";
    addSpecial = true;
  } else if (current_.pos == 0 && !isCacheLoaded) {
    const auto& lastRole = chatMsgs.back().role;
    isLastMessageFromUser = lastRole == "user" || lastRole == "tool";
    addSpecial = true;
  } else if (current_.pos > 0) {
    isLastMessageFromUser =
        chatMsgs.back().role == "user" || chatMsgs.back().role == "tool";
    common_sampler_reset(smpl_.get());
    addSpecial = false;
  }

  inputs.use_jinja = params_.use_jinja;
  inputs.enable_thinking = params_.reasoning_budget != 0;
  inputs.messages = chatMsgs;
  inputs.add_generation_prompt = isLastMessageFromUser;

  // See TextLlmContext::tokenizeChat for the tool_choice rules, and for why
  // this is not const.
  ResolvedToolChoice toolChoice =
      resolveToolChoice(renderOverrides_.toolChoice, tools);
  if (!toolChoice.tools.empty()) {
    inputs.tools = std::move(toolChoice.tools);
    inputs.tool_choice = toolChoice.choice;
    if (renderOverrides_.parallelToolCalls) {
      inputs.parallel_tool_calls = *renderOverrides_.parallelToolCalls;
    }
  }
  applyReasoningEffort(
      reasoningEffortLevels_, inputs, renderOverrides_.reasoningEffort);
  // See TextLlmContext::tokenizeChat.
  if (renderOverrides_.jsonSchema && isInklingTemplate(tmpls_.get())) {
    inputs.json_schema = *renderOverrides_.jsonSchema;
  }
  if (renderOverrides_.continueFinalMessage) {
    continueFinalMessage(inputs);
  }

  const Tokenizer tokenize = [this](const std::string& text) {
    return ::common_tokenize(modelCtx_.lctx, text, false, true);
  };
  // See TextLlmContext::tokenizeChat. Media markers must match the loaded
  // bitmaps, so a request carrying media keeps the full render.
  std::optional<PromptRenderResult> primed =
      isPrefillOnlyRequest_ && bitmaps_.entries.empty()
          ? renderWithoutUserTurn(tmpls_.get(), inputs, tokenize)
          : std::nullopt;
  // See TextLlmContext::tokenizeChat: not const so the prompt and stop list
  // move out instead of being copied per request.
  PromptRenderResult rendered =
      primed.has_value() ? std::move(*primed) : getPrompt(tmpls_.get(), inputs);
  if (renderOverrides_.continueFinalMessage) {
    requireClosedReasoning(rendered);
  }
  formattedChat = std::move(rendered.prompt);
  if (rendered.toolDefinitionsDropped) {
    ++toolDefinitionsDropped_;
  }
  // See TextLlmContext::tokenizeChat.
  preservedTokens_ = preservedTokenIds(tokenize, rendered.preservedTokens);
  thinkingForcedOpen_ = rendered.thinkingForcedOpen;
  thinkingForcedOpenText_ = thinkingForcedOpen_ ? getThinkingForcedOpenText(
                                                      rendered.generationPrompt,
                                                      rendered.thinkingStartTag)
                                                : std::string{};
  // See TextLlmContext::tokenizeChat: resolved once and shared with the
  // reasoning-budget markers below, or the two disagree about the tag source.
  const std::optional<ReasoningTags> fallbackReasoningTags =
      selectReasoningTagsForModel(modelCtx_.model);
  configureReasoningTags(
      rendered.thinkingStartTag,
      rendered.thinkingEndTag,
      fallbackReasoningTags);

  if (formattedChat.empty()) {
    std::string errorMsg = string_format(
        "[MtmdLlm] %s: formatted chat prompt is empty\n", __func__);
    throw qvac_errors::StatusError(ADDON_ID, toString(EmptyPrompt), errorMsg);
  }

  // Template stop strings are per request: replace, never accumulate. No
  // template any qvac package ships populates `additional_stops`, so these
  // lists are empty for those models — but see TextLlmContext::tokenizeChat:
  // a user-supplied model can populate them.
  // See TextLlmContext::tokenizeChat: stored raw, with no case-folded twin.
  templateStops_ = std::move(rendered.additionalStops);
  templateStopTokens_.clear();
  for (const std::string& stop : templateStops_) {
    const auto ids = tokenize(stop);
    if (ids.size() == 1) {
      templateStopTokens_.push_back(ids[0]);
    }
  }
  // See TextLlmContext::tokenizeChat: `common_sampler_init` throws on an
  // unparseable grammar, so the sampling block must roll back rather than
  // stay poisoned for the life of the loaded model.
  common_params_sampling savedSampling = params_.sampling;
  // See TextLlmContext::tokenizeChat: `inputs.tools` is the list `getPrompt`
  // clears on a drop, so it is the one that gates the tool grammar.
  if (configureTemplateDerivedSampling(
          params_,
          tokenize,
          rendered,
          !inputs.tools.empty(),
          fallbackReasoningTags)) {
    try {
      CommonSamplerPtr nextSmpl(
          common_sampler_init(modelCtx_.model, params_.sampling));
      if (!nextSmpl) {
        std::string errorMsg = string_format(
            "[MtmdLlm] %s: failed to initialize sampling subsystem\n",
            __func__);
        throw qvac_errors::StatusError(
            ADDON_ID, toString(UnableToCreateSamplingSystem), errorMsg);
      }
      smpl_ = std::move(nextSmpl);
    } catch (...) {
      params_.sampling = std::move(savedSampling);
      throw;
    }
  }
  // See TextLlmContext::tokenizeChat.
  requireToolChoiceHonoured(
      toolChoice.choice,
      rendered.toolDefinitionsDropped,
      params_.sampling.grammar.type == COMMON_GRAMMAR_TYPE_TOOL_CALLS,
      "[MtmdLlm]");

  QLOG_IF(
      Priority::DEBUG,
      string_format("[MtmdLlm] formatted prompt: %s\n", formattedChat.c_str()));

  mtmd_input_text text;
  text.text = formattedChat.c_str();
  text.text_len = formattedChat.size();
  text.add_special = addSpecial;
  text.parse_special = true;

  auto bitmapsCPtr = bitmaps_.c_ptr();
  int32_t res = mtmd_tokenize(
      visionContext(),
      chunks.ptr.get(), // output
      &text,            // text
      bitmapsCPtr.data(),
      bitmapsCPtr.size());
  if (res != 0) {
    resetMedia();
    std::string errorMsg = string_format(
        "[MtmdLlm] %s: Unable to tokenize prompt, res = %d\n", __func__, res);
    throw qvac_errors::StatusError(ADDON_ID, toString(EncoderFailed), errorMsg);
  }

  resetMedia();

  // The generation prompt is plain text at the end of the last chunk; see
  // TextLlmContext::tokenizeChat.
  generationPromptTokens_ = 0;
  const size_t nChunks = chunks.size();
  if (takesHistoryCheckpoints() && cacheReconciliationEnabled_ &&
      inputs.add_generation_prompt && nChunks > 0 &&
      mtmd_input_chunk_get_type(chunks[nChunks - 1]) ==
          MTMD_INPUT_CHUNK_TYPE_TEXT) {
    size_t count = 0;
    const llama_token* tokens =
        mtmd_input_chunk_get_tokens_text(chunks[nChunks - 1], &count);
    generationPromptTokens_ = generationPromptTailLength(
        modelCtx_.lctx,
        rendered.generationPrompt,
        std::vector<llama_token>(tokens, tokens + count));
  }
}

size_t MtmdLlmContext::countChatTokens(
    const std::vector<common_chat_msg>& chatMsgs,
    const std::vector<common_chat_tool>& tools) const {
  return countRenderedChatTokens(
      tmpls_.get(),
      chatMsgs,
      tools,
      loadUseJinja_,
      loadEnableThinking_,
      [this](const std::string& text) {
        return ::common_tokenize(modelCtx_.vocab, text, true, true);
      });
}

LlmContext::EvalMessageResult MtmdLlmContext::evalMessage(
    const std::vector<common_chat_msg>& chatMsgs, bool isCacheLoaded,
    bool prefill, const CancelRequested& cancelRequested) {
  return evalMessageWithTools(
      chatMsgs, {}, isCacheLoaded, prefill, cancelRequested);
}

LlmContext::EvalMessageResult MtmdLlmContext::evalMessageWithTools(
    const std::vector<common_chat_msg>& chatMsgs,
    const std::vector<common_chat_tool>& tools, bool isCacheLoaded,
    bool prefill, const CancelRequested& cancelRequested) {
  // Clear per-inference rollback state before capturing this request's generic
  // prefill-entry checkpoint.
  requestRollback_.clear();
  // Set before tokenization because reasoning setup and cache transactions
  // distinguish generation from prefill-only requests.
  isPrefillOnlyRequest_ = prefill;
  prefillComplete_ = false;

  lastGeneratedTokenCount_ = 0;
  lastPromptTokenCount_ = 0;
  lastPromptEvalMs_ = 0.0;
  lastGenerationMs_ = 0.0;

  mtmd::input_chunks chunks(mtmd_input_chunks_init());

  tokenizeChat(chatMsgs, tools, chunks, isCacheLoaded);

  const mtmd_input_chunks* chunksPtr = chunks.ptr.get();
  const llama_pos ceiling = ctxCeiling();
  const auto throwIfOverflows = [&](llama_pos cachedPositions,
                                    llama_pos cachedTokens,
                                    llama_pos nPositions,
                                    llama_pos nTokens) {
    if (exceedsContextWindow(nTokens, ceiling, isPrefillOnlyRequest_) ||
        exceedsContextWindow(nPositions, ceiling, isPrefillOnlyRequest_)) {
      std::string errorMsg = string_format(
          "[MtmdLlm] context overflow at prefill step (%d tokens, %d "
          "positions, max %d)\n",
          nTokens,
          nPositions,
          ceiling);
      throw qvac_errors::StatusError(
          ADDON_ID, toString(ContextOverflow), errorMsg);
    }
    // Cached conversation plus this prompt: the context is full, and there is
    // nothing to evict any more, so the request cannot proceed. Both measures
    // are checked because M-RoPE media occupies more KV cells than positions.
    if (exceedsContextWindow(
            cachedPositions + nPositions, ceiling, isPrefillOnlyRequest_) ||
        exceedsContextWindow(
            cachedTokens + nTokens, ceiling, isPrefillOnlyRequest_)) {
      std::string errorMsg = string_format(
          "[MtmdLlm] context overflow at prefill step: cached %d positions / "
          "%d KV cells plus %d positions / %d KV cells of prompt exceed the "
          "max context tokens %d\n",
          cachedPositions,
          cachedTokens,
          nPositions,
          nTokens,
          ceiling);
      throw qvac_errors::StatusError(
          ADDON_ID, toString(ContextOverflow), errorMsg);
    }
  };

  PrefillPlan reconciledPlan;
  if (cacheReconciliationEnabled_) {
    PrefillPlan fullPlan;
    for (size_t i = 0; i < chunks.size(); ++i) {
      const mtmd_input_chunk* chunk = chunks[i];
      if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
        size_t count = 0;
        const llama_token* tokens =
            mtmd_input_chunk_get_tokens_text(chunk, &count);
        fullPlan.tokens.insert(fullPlan.tokens.end(), tokens, tokens + count);
      } else {
        fullPlan.mediaBarriers.push_back(
            {.afterTextTokens = fullPlan.tokens.size(),
             .mediaIndex = i,
             .nPos = mtmd_input_chunk_get_n_pos(chunk),
             .nKvTokens =
                 static_cast<llama_pos>(mtmd_input_chunk_get_n_tokens(chunk))});
      }
    }
    const cache::Ledger fullLedger = ledgerFromChunks(chunks);
    // Reconciliation trims or replaces the cached conversation, so a prompt
    // that cannot fit is refused before it, against the prefix it shares
    // with the cache, and before another conversation's state is copied in
    // (see TextLlmContext::preparePrefill).
    const size_t shared = cache::commonPrefix(residentLedger_, fullLedger);
    const llama_pos sharedPositions = fullLedger.positions(shared);
    const llama_pos sharedTokens = fullLedger.cacheTokens(shared);
    throwIfOverflows(
        sharedPositions,
        sharedTokens,
        fullLedger.positions() - sharedPositions,
        fullLedger.cacheTokens() - sharedTokens);
    if (cacheSourceProvider_ && sharesCacheAcrossKeys()) {
      adoptBestCacheSource(fullLedger, prefill);
    }
    beginCacheRequest();
    reconciledPlan = reconcilePrompt(std::move(fullPlan), fullLedger, prefill);
  }

  const llama_pos nTokens =
      cacheReconciliationEnabled_
          ? reconciledPlan.totalKvTokens()
          : static_cast<llama_pos>(mtmd_helper_get_n_tokens(chunksPtr));
  const llama_pos nPositions = cacheReconciliationEnabled_
                                   ? reconciledPlan.totalPositions()
                                   : mtmd_helper_get_n_pos(chunksPtr);
  throwIfOverflows(current_.pos, current_.cacheTokens, nPositions, nTokens);
  spec_.setPromptEnd(current_.pos + nPositions);

  snapshotPreRequestCursor();

  size_t nChunks = mtmd_input_chunks_size(chunksPtr);
  if (nChunks == 0) {
    const char* errorMsg = "[MtmdLlm] Unable to eval prompt\n";
    throw qvac_errors::StatusError(ADDON_ID, toString(EncoderFailed), errorMsg);
  }

  // Snapshot the sequence state at prefill entry on full-state-snapshot
  // memory so a mid-prefill cancellation can roll back to the exact
  // pre-prefill cache. Captures both attention KV and the recurrent
  // hidden state, restored in one shot on cancel. Required because
  // `llama_memory_seq_pos_max` does not report image-chunk extended
  // metadata (Qwen3VL M-RoPE x/y), so a metadata-only resync cannot
  // recover the exact pre-cancel position between mtmd chunks.
  const ContextUsage prefillEntryUsage = current_;
  // A cached request rolls back through its own transaction snapshot
  // (cancel during prefill, failures), so it never needs this anchor.
  if (needsFullStateSnapshot_ && !cacheRequestActive_) {
    if (!requestRollback_.capture(modelCtx_.lctx, seqId_, current_.pos)) {
      // Capture failed: cancel falls back to best-effort positional cleanup.
      QLOG_IF(
          Priority::WARNING,
          "[MtmdLlm] failed to capture prefill-entry full-state snapshot; "
          "mid-prefill cancel will not roll back recurrent state\n");
    }
  }

  llama_pos nPastLocal = current_.pos;
  // Image chunks are decoded by mtmd's helper, so the prompt tokens decoded
  // are counted as the KV cells the prefill adds.
  const llama_pos cacheTokensAtPrefill = current_.cacheTokens;
  const auto prefillStart = std::chrono::steady_clock::now();

  size_t ledgerEntryIndex = 0;
  for (size_t i = 0; i < nChunks || stopGeneration_.load(); i++) {
    if (cancelRequested && cancelRequested()) {
      stopGeneration_.store(true);
    }
    // Checked before every chunk, reused or not, so a cancel lands before
    // anything in it is decoded, the reconciled suffix decoded by hand below
    // included.
    if (stopGeneration_.load()) {
      if (cacheRequestActive_) {
        // Cached request cancelled before it produced anything: restore the
        // state from before the prompt was sent. Publish the decoded cursor
        // first so the transaction rollback trims exactly what was added.
        current_.pos = nPastLocal;
        refreshCurrentCacheTokensFromMemory();
        stopGeneration_.store(false);
        return {
            .ok = false,
            .cancelled = true,
            .rollbackOk = cancelGenerationCleanup([](const std::string&) {})};
      }
      // A prior chunk may have queued GPU work whose logits are never read on
      // the cancel path. Finish it before rolling KV/recurrent state back.
      llama_synchronize(modelCtx_.lctx);
      bool rollbackOk = true;
      if (requestRollback_.hasSnapshot()) {
        // Recurrent / hybrid path: restore the pre-prefill snapshot to
        // drop partially decoded chunks (including any committed image
        // KV cells) in one call. `nPastLocal` is discarded because the
        // restore returns the cache to its pre-prefill cursor.
        const llama_pos restoredPos = requestRollback_.nPast();
        if (requestRollback_.restore(modelCtx_.lctx, seqId_)) {
          current_ = prefillEntryUsage;
          refreshCurrentCacheTokensFromMemory();
        } else {
          // Restore underflowed: the recurrent half is in an undefined
          // state. The fallback below is best-effort only; recurrent
          // memory does not honour `removeLastNTokens`. Report
          // rollbackOk=false so processPromptImpl resets live state and
          // invalidates the active cache session before any later save
          // can persist it.
          QLOG_IF(
              Priority::WARNING,
              string_format(
                  "[MtmdLlm] prefill-entry full-state snapshot restore "
                  "failed on cancel (nPastLocal=%d, snapshotPos=%d, "
                  "seqId=%d); recurrent state may be inconsistent until "
                  "the next full reset\n",
                  nPastLocal,
                  restoredPos,
                  seqId_));
          const llama_pos totalDelta = nPastLocal - current_.pos;
          current_.pos = nPastLocal;
          removeLastNTokens(totalDelta);
          current_ = prefillEntryUsage;
          rollbackOk = false;
        }
      } else {
        const llama_pos totalDelta = nPastLocal - current_.pos;
        current_.pos = nPastLocal;
        removeLastNTokens(totalDelta);
        if (needsFullStateSnapshot_ && current_.pos > prefillEntryUsage.pos) {
          current_ = prefillEntryUsage;
          rollbackOk = false;
        }
      }
      stopGeneration_.store(false);
      return {.ok = false, .cancelled = true, .rollbackOk = rollbackOk};
    }
    bool chunkLogitsLast = (i == nChunks - 1 && !prefill);
    const auto* chunk = mtmd_input_chunks_get(chunksPtr, i);

    size_t textTokenCount = 0;
    const llama_token* textTokens = nullptr;
    if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
      textTokens = mtmd_input_chunk_get_tokens_text(chunk, &textTokenCount);
      const size_t skip =
          cacheReconciliationEnabled_
              ? std::min(
                    textTokenCount,
                    pendingReuseEntries_ > ledgerEntryIndex
                        ? pendingReuseEntries_ - ledgerEntryIndex
                        : size_t{0})
              : 0;
      // The end-of-history checkpoint lands inside this chunk when the
      // history ends within its entries; the chunk is then decoded by hand so
      // the decode can stop there.
      const size_t chunkStart = ledgerEntryIndex;
      const std::optional<size_t> checkpointOffset =
          historyCheckpointEntries_ > chunkStart &&
                  historyCheckpointEntries_ < chunkStart + textTokenCount
              ? std::optional<size_t>(historyCheckpointEntries_ - chunkStart)
              : std::nullopt;
      // The shared-prefix mark may also end the chunk, before a media item.
      const std::optional<size_t> prefixOffset =
          prefixCheckpointEntries_ > chunkStart &&
                  prefixCheckpointEntries_ <= chunkStart + textTokenCount
              ? std::optional<size_t>(prefixCheckpointEntries_ - chunkStart)
              : std::nullopt;
      ledgerEntryIndex += textTokenCount;
      if (skip == textTokenCount) {
        continue;
      }
      // Speculative decoding needs every decoded text batch
      // (`processSpeculativeBatch`), which the mtmd helper does not expose.
      if (skip > 0 || checkpointOffset.has_value() ||
          prefixOffset.has_value() || spec_.enabled()) {
        LlamaBatch textBatch(params_.n_batch, 0, 1);
        for (size_t offset = skip; offset < textTokenCount;) {
          textBatch->n_tokens = 0;
          size_t chunkEnd = textTokenCount;
          if (prefixOffset.has_value() && offset < *prefixOffset) {
            chunkEnd = *prefixOffset;
          } else if (
              checkpointOffset.has_value() && offset < *checkpointOffset) {
            chunkEnd = *checkpointOffset;
          }
          while (offset < chunkEnd && textBatch->n_tokens < params_.n_batch) {
            const int32_t batchIndex = textBatch->n_tokens++;
            textBatch->token[batchIndex] = textTokens[offset++];
            textBatch->pos[batchIndex] = nPastLocal++;
            textBatch->n_seq_id[batchIndex] = 1;
            textBatch->seq_id[batchIndex][0] = seqId_;
            textBatch->logits[batchIndex] = static_cast<int8_t>(
                chunkLogitsLast && offset == textTokenCount);
          }
          if (llama_decode(modelCtx_.lctx, *textBatch) != 0) {
            throw qvac_errors::StatusError(
                ADDON_ID,
                toString(FailedToDecode),
                "[MtmdLlm] failed to decode reconciled text suffix");
          }
          processSpeculativeBatch(*textBatch);
          if (cancelRequested && cancelRequested()) {
            stopGeneration_.store(true);
            break;
          }
          if (prefixOffset.has_value() && offset == *prefixOffset) {
            capturePrefixCheckpoint(nPastLocal);
          }
          if (checkpointOffset.has_value() && offset == *checkpointOffset) {
            captureHistoryCheckpoint(nPastLocal);
          }
        }
        if (stopGeneration_.load()) {
          continue;
        }
        continue;
      }
    } else {
      const bool reused = cacheReconciliationEnabled_ &&
                          ledgerEntryIndex < pendingReuseEntries_;
      ++ledgerEntryIndex;
      if (reused) {
        continue;
      }
    }

    int32_t res;
    if (std::exchange(failNextMediaChunkForTesting_, false)) {
      res = -1;
    } else if (
        mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_IMAGE) {
      // Inlined copy of the IMAGE branch of qvac-fabric's
      // mtmd_helper_eval_chunk_single (tools/mtmd/mtmd-helper.cpp): encode ->
      // get_output_embd -> decode_image_chunk, called with the SAME args the
      // helper passes internally. We inline it ONLY to wrap mtmd_encode_chunk
      // with a timer (the helper neither returns nor exposes the encode time),
      // so the pure ViT-encode ms + slice count reach runtimeStats on EVERY
      // platform — including mobile, where the helper's native "slice encoded
      // in N ms" line is not captured (Android logcat / iOS console) and the
      // desktop stderr parse yields nothing. The slice count replaces the
      // `tiles` the stderr parse used to supply for addon legs.
      // KEEP IN SYNC with qvac-fabric's helper: mirrors it as of fabric 9341.x.
      // If the image branch gains fabric-specific logic (Vulkan sync, batching,
      // embd handling) on a fabric bump, replicate it here. Long-term, have
      // fabric expose the encode time so this copy can be dropped and the
      // helper called directly.
      const auto encT0 = std::chrono::steady_clock::now();
      res = mtmd_encode_chunk(visionContext(), chunk);
      visionEncodeMs_ += std::chrono::duration<double, std::milli>(
                             std::chrono::steady_clock::now() - encT0)
                             .count();
      ++visionEncodeTiles_;
      if (res == 0) {
        float* imageEmbd = mtmd_get_output_embd(visionContext());
        res = mtmd_helper_decode_image_chunk(
            visionContext(),
            modelCtx_.lctx,
            chunk,
            imageEmbd,
            nPastLocal,
            0,
            params_.n_batch,
            &nPastLocal,
            // llama-server's post-decode hook; MTP skips embedding batches.
            modelCtx_.speculative != nullptr ? speculativePostDecode : nullptr,
            modelCtx_.speculative);
      }
    } else if (
        modelCtx_.speculative != nullptr &&
        mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_AUDIO) {
      res = evalAudioChunkSpeculative(chunk, nPastLocal, 0, &nPastLocal);
    } else {
      res = mtmd_helper_eval_chunk_single(
          visionContext(),
          modelCtx_.lctx,
          chunk,
          nPastLocal,
          0,
          params_.n_batch,
          chunkLogitsLast,
          &nPastLocal);
    }
    if (res != 0) {
      std::string errorMsg =
          "[MtmdLlm] failed to eval chunk " + std::to_string(i);
      throw qvac_errors::StatusError(
          ADDON_ID, toString(EncoderFailed), errorMsg);
    }
    if (cancelRequested && cancelRequested()) {
      stopGeneration_.store(true);
    }
  }
  current_.pos = nPastLocal;
  refreshCurrentCacheTokensFromMemory();
  // See TextLlmContext::evalMessageWithTools.
  llama_synchronize(modelCtx_.lctx);
  lastPromptEvalMs_ = std::chrono::duration<double, std::milli>(
                          std::chrono::steady_clock::now() - prefillStart)
                          .count();
  lastPromptTokenCount_ =
      std::max<llama_pos>(0, current_.cacheTokens - cacheTokensAtPrefill);
  // The single-prompt path does not go through `onPrefillComplete`, so mark
  // the phase here: from now on a cancel keeps the request's state.
  prefillComplete_ = true;
  spec_.reset();
  spec_.resetStats();
  spec_.begin({});
  if (cacheRequestActive_) {
    residentLedger_ = pendingPromptLedger_;
    rebuildSamplerFromLedger(residentLedger_);
    if (prefill) {
      commitCacheRequest();
    }
  }

  return {};
}

void MtmdLlmContext::flushPendingUtf8ToCallback(
    const std::function<void(const std::string&)>& outputCallback) {
  if (!outputCallback || !utf8Buffer_.hasPendingBytes()) {
    return;
  }
  std::string remaining = utf8Buffer_.flush();
  if (!remaining.empty()) {
    outputCallback(remaining);
  }
}

bool MtmdLlmContext::handleUserCancel(
    const std::function<void(const std::string&)>& outputCallback) {
  // Same rule as TextLlmContext::onCancel, with or without `cacheKey`: after
  // prefill completed the request keeps its state, during prefill it rolls
  // back to the pre-request state like any failure.
  if (prefillComplete_) {
    return commitCancelledRequest(outputCallback);
  }
  return cancelGenerationCleanup(outputCallback);
}

bool MtmdLlmContext::commitCancelledRequest(
    const std::function<void(const std::string&)>& outputCallback) {
  // Same contract as TextLlmContext::commitCancelledRequest: a cancel after
  // prefill completed keeps what the caller received. Finish queued backend
  // work first so the memory the ledger describes is complete.
  llama_synchronize(modelCtx_.lctx);
  flushPendingUtf8ToCallback(outputCallback);
  if (cacheRequestActive_) {
    commitCacheRequest();
  }
  requestRollback_.clear();
  common_sampler_reset(smpl_.get());
  return true;
}

bool MtmdLlmContext::cancelGenerationCleanup(
    const std::function<void(const std::string&)>& outputCallback) {
  // Rollback = "request never happened": restore the pre-request cursor.
  // Reached for failures, context overflow and cancels during prefill; a
  // cancel after prefill completed keeps the state instead (see
  // `commitCancelledRequest`).
  // If cancellation lands after llama_decode() but before the next sampler
  // read, the implicit sampler-side synchronize is skipped. Finish any queued
  // backend work before mutating KV/recurrent state during rollback.
  llama_synchronize(modelCtx_.lctx);
  flushPendingUtf8ToCallback(outputCallback);

  if (cacheRequestActive_) {
    const bool ok = restorePreRequestCacheState();
    common_sampler_reset(smpl_.get());
    generationStopReason_ =
        stopReasonAfterRequestRollback(generationStopReason_);
    return ok;
  }

  const bool rollbackOk = rollbackCancelledRequest({
      .labelTag = "[MtmdLlm]",
      .ctx = modelCtx_.lctx,
      .seqId = seqId_,
      .needsFullStateSnapshot = needsFullStateSnapshot_,
      .currentPos = current_.pos,
      .preRequestPos = preRequestUsage_.pos,
      .rollback = requestRollback_,
      .onSnapshotRestored =
          [this](llama_pos restoredPos) {
            current_ = preRequestUsage_;
            current_.pos = restoredPos;
            refreshCurrentCacheTokensFromMemory();
          },
      .onSnapshotRestoreFailed =
          [this](llama_pos restoredPos) {
            current_ = preRequestUsage_;
            current_.pos = restoredPos;
            current_.cacheTokens = restoredPos;
          },
      .onMissingSnapshotAdvanced =
          [this]() {
            current_ = preRequestUsage_;
            current_.cacheTokens = preRequestUsage_.pos;
          },
      .removeLastNTokens =
          [this](llama_pos delta) { removeLastNTokens(delta); },
      .onPureAttentionRolledBack =
          [this]() {
            current_ = preRequestUsage_;
            refreshCurrentCacheTokensFromMemory();
          },
  });

  requestRollback_.clear();
  generationStopReason_ = stopReasonAfterRequestRollback(generationStopReason_);
  // The sampled tokens were accepted before rollback; clear sampler history so
  // the next clean request cannot inherit a request that "never happened".
  common_sampler_reset(smpl_.get());
  return rollbackOk;
}

void MtmdLlmContext::refreshCurrentCacheTokensFromMemory() {
  auto* mem = llama_get_memory(modelCtx_.lctx);
  if (mem == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(FailedToDecode),
        "[MtmdLlm] llama memory is null while refreshing cache token count");
  }

  current_.cacheTokens =
      static_cast<llama_pos>(llama_memory_seq_token_count(mem, seqId_));
}

LlmContext::GenerateResponseResult MtmdLlmContext::generateResponse(
    const std::function<void(const std::string&)>& outputCallback) {

  const auto generationStart = std::chrono::steady_clock::now();
  ScopeGuard recordGenerationTime([this, generationStart]() noexcept {
    lastGenerationMs_ = std::chrono::duration<double, std::milli>(
                            std::chrono::steady_clock::now() - generationStart)
                            .count();
  });
  int nRemain = params_.n_predict;
  LlamaBatch batch(1, 0, 1); // batch for next token generation

  // Per-inference reset of reasoning detection state.
  reasoningState_.inside_reasoning = false;
  reasoningState_.recent_output_buffer.clear();
  generationStopReason_ = GenerationStopReason::None;

  if (thinkingForcedOpen_) {
    if (outputCallback) {
      outputCallback(thinkingForcedOpenText_);
    }
    // Template force-opened the reasoning channel: the opening tokens are
    // already resident in the prompt.
    if (reasoningEnabled_) {
      reasoningState_.inside_reasoning = true;
    }
  }

  if (stopGeneration_.load()) {
    stopGeneration_.store(false);
    return {
        .ok = true,
        .cancelled = true,
        .rollbackOk = handleUserCancel(outputCallback)};
  }

  if (spec_.enabled()) {
    generateSpeculative(outputCallback, nRemain);
  }
  while (!spec_.enabled() && nRemain != 0) {
    if (stopGeneration_.load()) {
      stopGeneration_.store(false);
      return {
          .ok = true,
          .cancelled = true,
          .rollbackOk = handleUserCancel(outputCallback)};
    }
    // The context is 100% full on either measure: no room for one more
    // token, and nothing is evicted to make room any more.
    if (contextWindowFull(current_.pos, ctxCeiling()) ||
        contextWindowFull(current_.cacheTokens, ctxCeiling())) {
      QLOG_IF(
          Priority::WARNING,
          string_format(
              "[MtmdLlm] generation stopped: context is full, no space left "
              "for another token (nPast=%d, cacheTokens=%d, nCtx=%d)\n",
              current_.pos,
              current_.cacheTokens,
              ctxCeiling()));
      generationStopReason_ = GenerationStopReason::ContextOverflow;
      break;
    }

    const llama_token tokenId =
        common_sampler_sample(smpl_.get(), modelCtx_.lctx, -1);
    common_sampler_accept(smpl_.get(), tokenId, true);
    reportTokenLogprobs(
        modelCtx_.lctx, -1, tokenId, topLogprobs_, logprobsCallback_);
    --nRemain;

    std::string tokenStr = common_token_to_piece(
        modelCtx_.lctx,
        tokenId,
        rendersTokenAsText(
            params_.special, preservedTokens_, modelCtx_.vocab, tokenId));
    if (outputCallback) {
      std::string completeChars = utf8Buffer_.addToken(tokenStr);
      if (!completeChars.empty()) {
        outputCallback(completeChars);
      }
    }

    // Reasoning channel detection remains necessary for output framing.
    if (reasoningEnabled_) {
      qvac_lib_inference_addon_llama::utils::updateReasoningBuffer(
          tokenStr, reasoningState_);
    }

    bool isEos = llama_vocab_is_eog(modelCtx_.vocab, tokenId);

    if (isEos && isHarmonyModel_ && params_.use_jinja &&
        tokenId == harmonyCallToken_) {
      QLOG_IF(
          Priority::DEBUG,
          string_format(
              "[MtmdLlm] Harmony <|call|> stop: tokenId=%d\n", tokenId));
      if (outputCallback) {
        std::string callMarker =
            common_token_to_piece(modelCtx_.lctx, tokenId, true);
        if (!callMarker.empty()) {
          outputCallback(callMarker);
        }
      }
      flushPendingUtf8ToCallback(outputCallback);
      generationStopReason_ = GenerationStopReason::Eos;
      break;
    }

    const bool stoppedByAntiprompt = checkAntiprompt();
    if (isEos || stoppedByAntiprompt) {
      flushPendingUtf8ToCallback(outputCallback);
      generationStopReason_ =
          isEos ? GenerationStopReason::Eos : GenerationStopReason::Antiprompt;
      break;
    }

    // The token was already streamed, so it is decoded even when a cancel
    // landed meanwhile (see `TextLlmContext::generateResponse`).
    llamaBatchClear(*batch);
    llamaBatchAdd(*batch, tokenId, current_.pos, {seqId_}, true);

    // eval the token
    if (llama_decode(modelCtx_.lctx, *batch) != 0) {
      const char* errorMsg = "[MtmdLlm] failed to decode next token\n";
      throw qvac_errors::StatusError(
          ADDON_ID, toString(FailedToDecode), errorMsg);
    }
    ++current_.pos;
    ++current_.cacheTokens;
    appendResidentToken(tokenId);
    ++lastGeneratedTokenCount_;
  }

  // Unified post-loop cancel for both hybrid/recurrent and pure-attention.
  // Mid-loop cancel exits leave `stopGeneration_` set and skip EOT.
  if (stopGeneration_.load()) {
    stopGeneration_.store(false);
    return {
        .ok = true,
        .cancelled = true,
        .rollbackOk = handleUserCancel(outputCallback)};
  }
  if (generationStopReason_ == GenerationStopReason::None &&
      params_.n_predict > 0 && nRemain == 0) {
    generationStopReason_ = GenerationStopReason::PredictionLimit;
  }
  const bool rollbackOk =
      onGenerationFinished(outputCallback, generationStopReason_);
  return {.rollbackOk = rollbackOk};
}

std::function<void()>
MtmdLlmContext::applyGenerationParams(const GenerationParams& overrides) {
  auto restoreSampler = applyGenerationParamsToContext(
      params_, smpl_, modelCtx_.model, overrides);

  return restoreSampler;
}

void MtmdLlmContext::stop() { stopGeneration_.store(true); }

void MtmdLlmContext::resetStopFlag() { stopGeneration_.store(false); }

llama_context* MtmdLlmContext::getCtx() { return modelCtx_.lctx; }

llama_pos MtmdLlmContext::getNPast() const { return current_.pos; }

llama_pos MtmdLlmContext::getKvCellsUsed() const {
  return current_.cacheTokens;
}

void MtmdLlmContext::setNPast(llama_pos nPast) { current_.pos = nPast; }

void MtmdLlmContext::advanceTextSpan(llama_pos newPos) {
  current_.cacheTokens += newPos - current_.pos;
  current_.pos = newPos;
}

// Scheduler-fed generated tokens are decoded by the batcher, not by this
// driver, which learns of them only through syncPosition(). Each generated
// token is text: it advances the logical position and consumes exactly one
// KV cell, so advance both in lockstep. Without this, the per-slot KV-cell
// cap in onLogitsReady() is checked against the frozen prefill count and an
// M-RoPE slot (cacheTokens > pos) can generate past its KV-cell budget.
void MtmdLlmContext::syncPosition(llama_pos currentPos) {
  advanceTextSpan(currentPos);
  confirmPendingResidentToken(currentPos);
}

llama_pos MtmdLlmContext::getCacheTokens() const {
  return current_.cacheTokens;
}

void MtmdLlmContext::setCacheTokens(llama_pos cacheTokens) {
  current_.cacheTokens = cacheTokens;
}

double MtmdLlmContext::getVisionEncodeMs() const { return visionEncodeMs_; }
int32_t MtmdLlmContext::getVisionEncodeTiles() const {
  return visionEncodeTiles_;
}
void MtmdLlmContext::resetVisionEncodeMs() {
  visionEncodeMs_ = 0.0;
  visionEncodeTiles_ = 0;
}

int32_t MtmdLlmContext::getToolDefinitionsDropped() const {
  return toolDefinitionsDropped_;
}

void MtmdLlmContext::resetToolDefinitionsDropped() {
  toolDefinitionsDropped_ = 0;
}

void MtmdLlmContext::configureReasoningTags(
    const std::string& thinkingStartTag, const std::string& thinkingEndTag,
    const std::optional<ReasoningTags>& fallbackTags) {
  // Family-default tags act as the fallback when the active chat template
  // does not expose reasoning tags. Resolved by the caller so the lookup runs
  // at most once per prompt render and the reasoning-budget markers can be
  // derived from the same value.
  const std::optional<ReasoningTags> reasoningTags =
      selectReasoningTagSource(thinkingStartTag, thinkingEndTag, fallbackTags);

  reasoningState_ = ReasoningState{};
  reasoningEnabled_ = false;
  if (!reasoningTags.has_value()) {
    return;
  }

  const bool reasoningInitOk =
      initializeReasoningState(modelCtx_.lctx, reasoningState_, *reasoningTags);
  if (reasoningInitOk) {
    reasoningEnabled_ = true;
    return;
  }

  QLOG_IF(
      Priority::WARNING,
      string_format(
          "[MtmdLlm] reasoning detection disabled for marker '%s'\n",
          reasoningTags->open.c_str()));
}

void MtmdLlmContext::loadMedia(const std::vector<uint8_t>& media) {
  if (media.empty()) {
    resetMedia();
    const char* errorMsg = "[MtmdLlm] Media buffer is empty\n";
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        errorMsg);
  }

  if (visionContext() == nullptr) {
    resetMedia();
    const char* errorMsg = "[MtmdLlm] Vision context is not initialized\n";
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToLoadModel), errorMsg);
  }

  // Rejects an image stb_image cannot size (WebP, a video), so mtmd never
  // hands it to ffmpeg. mtmd then bounds the decode itself.
  try {
    image_pixel_limit::checkBuffer(media.data(), media.size(), maxImagePixels_);
  } catch (const qvac_errors::StatusError&) {
    resetMedia();
    throw;
  }
  mtmd_helper_init_opt decodeOptions = mtmd_helper_init_opt_default();
  decodeOptions.max_image_pixels = maxImagePixels_;
  const mtmd_helper_bitmap_wrapper decoded = mtmd_helper_bitmap_init_from_buf(
      visionContext(),
      media.data(),
      media.size(),
      /*placeholder=*/false,
      decodeOptions);
  mtmd::bitmap bmp(decoded.bitmap);
  if (decoded.status == MTMD_HELPER_BITMAP_IMAGE_TOO_LARGE) {
    resetMedia();
    const std::string errorMsg =
        "[MtmdLlm] Image exceeds the " +
        std::to_string(maxImagePixels_ / 1'000'000) +
        " MP limit. Increase image-max-megapixels to allow larger images.";
    QLOG_IF(qvac_lib_inference_addon_cpp::logger::Priority::WARNING, errorMsg);
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        errorMsg);
  }
  if (!bmp.ptr) {
    resetMedia();
    const char* errorMsg =
        "[MtmdLlm] Failed to load media from memory buffer\n";
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        errorMsg);
  }
  // The helper names the bitmap by the SHA-256 of its bytes. The ledger keeps
  // a 64-bit hash of that name (`ledgerFromChunks`), which the cache compares
  // across keys; llama-server compares the name itself.
  bitmaps_.entries.push_back(std::move(bmp));
}

void MtmdLlmContext::loadMedia(const std::string& fname) {
  if (fname.empty()) {
    resetMedia();
    const char* errorMsg = "[MtmdLlm] Filename is empty\n";
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        errorMsg);
  }

  if (visionContext() == nullptr) {
    resetMedia();
    const char* errorMsg = "[MtmdLlm] Vision context is not initialized\n";
    throw qvac_errors::StatusError(
        ADDON_ID, toString(UnableToLoadModel), errorMsg);
  }

  std::vector<uint8_t> media;
  try {
    media = image_pixel_limit::readRegularFile(fname);
  } catch (const qvac_errors::StatusError&) {
    resetMedia();
    throw;
  }
  try {
    loadMedia(media);
  } catch (const qvac_errors::StatusError& error) {
    resetMedia();
    std::string reason = error.what();
    reason.erase(reason.find_last_not_of(" \t\r\n") + 1);
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "[MtmdLlm] Failed to load media from file: " + fname + ": " + reason);
  }
}

void MtmdLlmContext::resetState(bool resetStats) {
  // Also finishes queued backend work before the memory is cleared.
  resetStateKeepingMemory(resetStats);
  current_ = {};
  clearCacheReconciliationState();
  clearSequenceMemory(modelCtx_.lctx);
}

void MtmdLlmContext::resetStateKeepingMemory(bool resetStats) {
  // Between requests the memory, `current_`, the ledger and the checkpoints
  // agree; only what a request leaves behind is dropped. What stays is no
  // longer any key's until a request reconciles it.
  residentStateBorrowed_ = current_.pos > 0;
  discardPendingResidentToken();
  pendingPromptLedger_.entries.clear();
  preRequestLedger_.entries.clear();
  preRequestCacheSnapshot_.clear();
  pendingHistoryCheckpoint_.reset();
  historyCheckpointEntries_ = 0;
  pendingPrefixCheckpoint_.reset();
  prefixCheckpointEntries_ = 0;
  cacheRequestActive_ = false;
  cacheRequestRolledBack_ = false;

  // On partial reset (resetStats=false), preserve vision-encode accumulators
  // so `runtimeStats()` can read the per-inference values.
  if (resetStats) {
    visionEncodeMs_ = 0.0;
    visionEncodeTiles_ = 0;
  }

  requestRollback_.clear();
  utf8Buffer_.clear();
  thinkingForcedOpen_ = false;
  thinkingForcedOpenText_.clear();
  thinkingOpenerPending_ = false;
  preservedTokens_.clear();
  llama_synchronize(modelCtx_.lctx);
  if (resetStats) {
    llama_perf_context_reset(modelCtx_.lctx);
  }
  common_sampler_reset(smpl_.get());
}

void MtmdLlmContext::resetMedia() { bitmaps_.entries.clear(); }

llama_pos MtmdLlmContext::removeLastNTokens(llama_pos count) {
  // Validate input
  if (count <= 0) {
    return 0;
  }

  // Calculate how many tokens we can actually remove
  llama_pos tokensToRemove = std::min(count, current_.pos);

  if (tokensToRemove == 0) {
    return 0;
  }

  if (needsFullStateSnapshot_) {
    // TODO: Re-enable tail-token removal for recurrent / hybrid SSM models
    // once QVAC supports llama.cpp sequence checkpoint save + restore. Until
    // then, partial `llama_memory_seq_rm` can fail because recurrent state
    // does not keep full per-token history (for example Qwen3.5 with
    // n_rs_seq=0).
    return 0;
  }

  clearSequenceMemory(modelCtx_.lctx, current_.pos - tokensToRemove, -1);

  current_.pos -= tokensToRemove;
  refreshCurrentCacheTokensFromMemory();

  // Note: The sampler doesn't have an "undo" function, so we leave it as is.
  // The sampler maintains its own history, but the removed tokens won't affect
  // future sampling since they're no longer in the KV cache.

  return tokensToRemove;
}

llama_pos MtmdLlmContext::ctxCeiling() const {
  // The slot's even share of the pool, so slots cannot overbook it.
  return perSeqCtxCeiling_ > 0 ? perSeqCtxCeiling_
                               : static_cast<llama_pos>(batching::perSeqCeiling(
                                     llama_n_ctx(modelCtx_.lctx),
                                     llama_n_seq_max(modelCtx_.lctx)));
}

cache::Ledger
MtmdLlmContext::ledgerFromChunks(const mtmd::input_chunks& chunks) const {
  cache::Ledger ledger;
  for (size_t i = 0; i < chunks.size(); ++i) {
    const mtmd_input_chunk* chunk = chunks[i];
    if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
      size_t count = 0;
      const llama_token* tokens =
          mtmd_input_chunk_get_tokens_text(chunk, &count);
      for (size_t j = 0; j < count; ++j) {
        ledger.appendToken(tokens[j]);
      }
    } else {
      const char* id = mtmd_input_chunk_get_id(chunk);
      const std::string identity = id == nullptr ? std::string{} : id;
      ledger.entries.push_back(
          {.kind = cache::EntryKind::Media,
           .identity = static_cast<int64_t>(
               cache::hashBytes(identity.data(), identity.size())),
           .positions = mtmd_input_chunk_get_n_pos(chunk),
           .cacheTokens =
               static_cast<llama_pos>(mtmd_input_chunk_get_n_tokens(chunk))});
    }
  }
  return ledger;
}

void MtmdLlmContext::beginCacheRequest() {
  discardPendingResidentToken();
  pendingHistoryCheckpoint_.reset();
  historyCheckpointEntries_ = 0;
  pendingPrefixCheckpoint_.reset();
  prefixCheckpointEntries_ = 0;
  cacheRequestActive_ = true;
  cacheRequestRolledBack_ = false;
  preRequestUsage_ = current_;
  preRequestCacheUsage_ = current_;
  preRequestLedger_ = residentLedger_;
  pendingPromptLedger_.entries.clear();
  preRequestCacheSnapshot_.clear();
  // Same policy as TextLlmContext: pure-attention memory never needs a dump,
  // its rollback target follows the divergence point in `reconcilePrompt`.
  // Models that cannot trim snapshot up front.
  if (needsFullStateSnapshot_) {
    capturePreRequestCacheSnapshot();
  }
}

void MtmdLlmContext::capturePreRequestCacheSnapshot() {
  if (!preRequestCacheSnapshot_.empty()) {
    return;
  }
  if (!snapshotSequenceState(
          modelCtx_.lctx,
          seqId_,
          current_.pos,
          preRequestCacheSnapshot_,
          cacheCheckpointPolicy_.storage,
          snapshotScope_,
          cacheCheckpointPolicy_.directory)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToSaveSessionFile),
        "[MtmdLlm] failed to snapshot cache before prompt reconciliation");
  }
}

void MtmdLlmContext::rebuildSamplerFromLedger(const cache::Ledger& ledger) {
  common_sampler_reset(smpl_.get());
  for (const cache::Entry& entry : ledger.entries) {
    if (entry.kind == cache::EntryKind::Token) {
      common_sampler_accept(
          smpl_.get(), static_cast<llama_token>(entry.identity), false);
    }
  }
}

void MtmdLlmContext::adoptBestCacheSource(
    const cache::Ledger& fullPrompt, bool isPrefillOnlyRequest) {
  // See TextLlmContext::adoptBestCacheSource.
  const cache::Ledger prompt =
      needsFullStateSnapshot_
          ? cache::servablePrompt(fullPrompt, isPrefillOnlyRequest)
          : fullPrompt;
  const size_t shared = cache::commonPrefix(residentLedger_, prompt);
  const bool trimmable =
      !needsFullStateSnapshot_ &&
      canTrimSequenceTo(modelCtx_.lctx, residentLedger_.positions(shared));
  const size_t own = cache::reusablePrefix(
      residentLedger_, &cacheCheckpoints_, prompt, trimmable);
  const bool donorTrimmable =
      !needsFullStateSnapshot_ && !slidingWindowCheckpoints_;
  (void)cacheSourceProvider_(
      prompt,
      std::max(fullPrompt.positions(), fullPrompt.cacheTokens()),
      donorTrimmable,
      own,
      [this, &prompt, own](const cache::DonorState& donor) {
        return adoptDonorState(donor, prompt, own > 0);
      });
}

bool MtmdLlmContext::adoptDonorState(
    const cache::DonorState& donor, const cache::Ledger& prompt,
    bool keepOwnOnFailure) {
  // See TextLlmContext::adoptDonorState.
  llama_synchronize(modelCtx_.lctx);
  SequenceStateSnapshot own;
  if (keepOwnOnFailure) {
    bool kept = false;
    try {
      kept = snapshotSequenceState(
          modelCtx_.lctx,
          seqId_,
          current_.pos,
          own,
          cacheCheckpointPolicy_.storage,
          SnapshotScope::Full,
          cacheCheckpointPolicy_.directory);
    } catch (const std::exception& ex) {
      QLOG_IF(
          Priority::WARNING,
          string_format("[MtmdLlm] own state snapshot threw: %s\n", ex.what()));
    }
    if (!kept) {
      QLOG_IF(
          Priority::WARNING,
          string_format(
              "[MtmdLlm] not starting from %s: the sequence's own state could "
              "not be kept aside\n",
              donor.source.c_str()));
      return false;
    }
  }
  cache::Ledger ownLedger = residentLedger_;
  const ContextUsage ownUsage = current_;
  const bool ownBorrowed = residentStateBorrowed_;
  cache::Checkpoints ownCheckpoints = std::exchange(cacheCheckpoints_, {});
  ScopeGuard fallbackGuard([&]() noexcept {
    try {
      clearSequenceMemory(modelCtx_.lctx);
      current_ = {};
      clearCacheReconciliationState();
      if (own.empty()) {
        return;
      }
      if (restoreSequenceState(modelCtx_.lctx, seqId_, own)) {
        residentLedger_ = std::move(ownLedger);
        current_ = ownUsage;
        residentStateBorrowed_ = ownBorrowed;
        cacheCheckpoints_ = std::move(ownCheckpoints);
      } else {
        clearSequenceMemory(modelCtx_.lctx);
      }
    } catch (...) {
      QLOG_IF(
          Priority::ERROR,
          "[MtmdLlm] failed to put the sequence back after rejecting a donor "
          "state\n");
      try {
        clearSequenceMemory(modelCtx_.lctx);
      } catch (...) {
      }
      current_ = {};
      clearCacheReconciliationState();
    }
  });
  clearSequenceMemory(modelCtx_.lctx);
  current_ = {};
  clearCacheReconciliationState();
  try {
    if (!donor.copyInto(modelCtx_.lctx, seqId_)) {
      QLOG_IF(
          Priority::WARNING,
          string_format(
              "[MtmdLlm] could not copy the state of %s\n",
              donor.source.c_str()));
      return false;
    }
    acceptRestoredState(*donor.ledgerWords, donor.source);
  } catch (const std::exception& ex) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] rejected the state of %s: %s\n",
            donor.source.c_str(),
            ex.what()));
    return false;
  }
  const size_t shared = cache::commonPrefix(residentLedger_, prompt);
  if (shared < residentLedger_.entries.size() &&
      (needsFullStateSnapshot_ ||
       !canTrimSequenceTo(modelCtx_.lctx, residentLedger_.positions(shared)))) {
    const CacheCheckpoint* best =
        cache::longestCheckpointWithin(donor.checkpoints, prompt, shared);
    if (best == nullptr ||
        !restoreSequenceState(modelCtx_.lctx, seqId_, best->state)) {
      return false;
    }
    residentLedger_ = best->ledger;
    current_ = {
        .pos = residentLedger_.positions(), .cacheTokens = best->cacheTokens};
  }
  residentStateBorrowed_ = true;
  fallbackGuard.dismiss();
  ++donorAdoptions_;
  QLOG_IF(
      Priority::DEBUG,
      string_format(
          "[MtmdLlm] starting from %s: %zu of %zu servable prompt entries "
          "resident\n",
          donor.source.c_str(),
          cache::commonPrefix(residentLedger_, prompt),
          prompt.entries.size()));
  return true;
}

PrefillPlan MtmdLlmContext::reconcilePrompt(
    PrefillPlan fullPlan, const cache::Ledger& fullLedger,
    bool isPrefillOnlyRequest) {
  pendingPromptLedger_ = fullLedger;
  const size_t prefix = cache::commonPrefix(residentLedger_, fullLedger);
  const size_t cachedLength = residentLedger_.entries.size();
  // Generation requires logits from the final prompt token. When the whole
  // authoritative prompt matches the resident ledger, back reuse up to the
  // last text entry so the scheduler decodes that token again. Chat prompts
  // end in text; the search is defensive for malformed/custom templates.
  size_t reuseTarget = prefix;
  if (!isPrefillOnlyRequest && reuseTarget == fullLedger.entries.size()) {
    while (reuseTarget > 0 && fullLedger.entries[reuseTarget - 1].kind !=
                                  cache::EntryKind::Token) {
      --reuseTarget;
    }
    if (reuseTarget > 0) {
      --reuseTarget;
    }
  }
  size_t reuse = reuseTarget;
  std::string checkpoint = "none";

  if (needsFullStateSnapshot_ && reuseTarget < cachedLength) {
    reuse = 0;
    // Longest usable checkpoint first; see TextLlmContext::reconcilePrompt.
    for (CacheCheckpoint* candidate : cache::usableCheckpointsLongestFirst(
             cacheCheckpoints_, fullLedger, reuseTarget)) {
      if (restoreSequenceState(modelCtx_.lctx, seqId_, candidate->state)) {
        residentLedger_ = candidate->ledger;
        current_ = {
            .pos = residentLedger_.positions(),
            .cacheTokens = candidate->cacheTokens};
        reuse = residentLedger_.entries.size();
        checkpoint = std::to_string(reuse);
        break;
      }
    }
    if (reuse == 0) {
      clearSequenceMemory(modelCtx_.lctx);
      residentLedger_.entries.clear();
      current_ = {};
      checkpoint = "cold";
    }
    // Checkpoint the re-decoded shared prefix at a message start; see
    // TextLlmContext::reconcilePrompt.
    if (cacheCheckpointPolicy_.maxCount > 0) {
      const size_t messageStart = cache::lastMessageStart(
          modelCtx_.vocab, fullLedger, reuse, reuseTarget);
      if (messageStart >= reuse + cache::MIN_PREFIX_CHECKPOINT_ENTRIES) {
        prefixCheckpointEntries_ = messageStart;
      } else if (reuseTarget >= reuse + cache::MIN_PREFIX_CHECKPOINT_ENTRIES) {
        prefixCheckpointEntries_ = reuseTarget;
      }
    }
    // Roll back to the restored state, not the pre-request one; see the same
    // branch in TextLlmContext::reconcilePrompt.
    preRequestLedger_ = residentLedger_;
    preRequestCacheUsage_ = current_;
    preRequestCacheSnapshot_.clear();
    if (current_.pos > 0) {
      capturePreRequestCacheSnapshot();
    }
  } else if (!needsFullStateSnapshot_ && reuseTarget < cachedLength) {
    // The rollback target moves to the divergence point (see the same branch
    // in TextLlmContext::reconcilePrompt); no snapshot is written.
    llama_pos reusePos = residentLedger_.positions(reuseTarget);
    bool restored = false;
    if (!canTrimSequenceTo(modelCtx_.lctx, reusePos)) {
      // Sliding-window cells before the divergence are gone; restore a
      // checkpoint within the shared prefix, or go cold (see
      // TextLlmContext::reconcilePrompt).
      const size_t sharedEntries = reuseTarget;
      reuseTarget = 0;
      reuse = 0;
      reusePos = 0;
      checkpoint = "cold";
      for (CacheCheckpoint* candidate : cache::usableCheckpointsLongestFirst(
               cacheCheckpoints_, fullLedger, sharedEntries)) {
        if (restoreSequenceState(modelCtx_.lctx, seqId_, candidate->state)) {
          residentLedger_ = candidate->ledger;
          reuse = residentLedger_.entries.size();
          reusePos = residentLedger_.positions();
          checkpoint = std::to_string(reuse);
          restored = true;
          break;
        }
      }
    }
    if (!restored) {
      clearSequenceMemory(modelCtx_.lctx, reusePos, -1);
      residentLedger_.truncate(reuseTarget);
    }
    current_.pos = reusePos;
    refreshCurrentCacheTokensFromMemory();
    preRequestLedger_ = residentLedger_;
    preRequestCacheUsage_ = current_;
  }

  for (auto it = cacheCheckpoints_.begin(); it != cacheCheckpoints_.end();) {
    const size_t count = it->ledger.entries.size();
    if (count > prefix ||
        cache::commonPrefix(it->ledger, fullLedger) != count) {
      it = cacheCheckpoints_.erase(it);
    } else {
      ++it;
    }
  }

  pendingReuseEntries_ = reuse;
  // Only the generation prompt follows the history; a history end strictly
  // inside the reused prefix has nothing left to capture, and with
  // `cache_checkpoints: 0` nothing would keep it.
  if (generationPromptTokens_ > 0 && cacheCheckpointPolicy_.maxCount > 0 &&
      fullLedger.entries.size() > generationPromptTokens_) {
    const size_t historyEnd =
        fullLedger.entries.size() - generationPromptTokens_;
    if (historyEnd > reuse) {
      historyCheckpointEntries_ = historyEnd;
    } else if (
        residentLedger_.entries.size() == historyEnd &&
        std::ranges::none_of(
            cacheCheckpoints_, [historyEnd](const CacheCheckpoint& kept) {
              return kept.ledger.entries.size() == historyEnd;
            })) {
      // See TextLlmContext::preparePrefill: the memory reused ends at the
      // history end without a checkpoint there, so it is taken now.
      historyCheckpointEntries_ = historyEnd;
      captureHistoryCheckpoint(current_.pos);
      // Taken: the decode has nothing left to capture.
      historyCheckpointEntries_ = 0;
    }
  }
  // Only inside what is decoded, and before the end-of-history checkpoint
  // (see TextLlmContext::preparePrefill).
  if (prefixCheckpointEntries_ > 0) {
    const size_t limit = historyCheckpointEntries_ > 0
                             ? historyCheckpointEntries_
                             : fullLedger.entries.size();
    if (prefixCheckpointEntries_ <= reuse ||
        prefixCheckpointEntries_ >= limit) {
      prefixCheckpointEntries_ = 0;
    }
  }
  // What is left is a prefix of this request's own prompt.
  residentStateBorrowed_ = false;
  rebuildSamplerFromLedger(residentLedger_);

  PrefillPlan suffix;
  size_t tokenIndex = 0;
  size_t mediaIndex = 0;
  for (size_t entryIndex = 0; entryIndex < fullLedger.entries.size();
       ++entryIndex) {
    const cache::Entry& entry = fullLedger.entries[entryIndex];
    if (entry.kind == cache::EntryKind::Token) {
      if (entryIndex >= reuse) {
        suffix.tokens.push_back(fullPlan.tokens[tokenIndex]);
      }
      ++tokenIndex;
    } else {
      const MediaBarrier& barrier = fullPlan.mediaBarriers[mediaIndex++];
      if (entryIndex >= reuse) {
        MediaBarrier adjusted = barrier;
        adjusted.afterTextTokens = suffix.tokens.size();
        suffix.mediaBarriers.push_back(adjusted);
      }
    }
  }

  QLOG_IF(
      Priority::DEBUG,
      string_format(
          "[MtmdLlm] cache reconcile: cached=%zu rendered=%zu common=%zu "
          "firstDivergence=%zu checkpoint=%s reuse=%zu nPast=%d\n",
          cachedLength,
          fullLedger.entries.size(),
          prefix,
          prefix,
          checkpoint.c_str(),
          reuse,
          current_.pos));
  return suffix;
}

void MtmdLlmContext::commitCacheRequest() {
  discardPendingResidentToken();
  if (!cacheRequestActive_) {
    return;
  }
  // Only this request's rollback uses the pre-request snapshot; see
  // `TextLlmContext::commitCacheRequest`.
  preRequestCacheSnapshot_.clear();
  // Neither pinned class may push the other out under `cache_checkpoints`.
  const auto bytesOf = [](const CacheCheckpoint& entry) {
    return entry.state.bytes();
  };
  const auto pinClassOf = [](const CacheCheckpoint& entry) {
    if (entry.sharedPrefix) {
      return 2;
    }
    return entry.endsAtUserTurn ? 1 : 0;
  };
  if (pendingPrefixCheckpoint_.has_value()) {
    cache::appendProcessCheckpointPinnedClasses(
        cacheCheckpoints_,
        std::move(*pendingPrefixCheckpoint_),
        cacheCheckpointPolicy_,
        bytesOf,
        pinClassOf);
    pendingPrefixCheckpoint_.reset();
  }
  if (pendingHistoryCheckpoint_.has_value()) {
    cache::appendProcessCheckpointPinnedClasses(
        cacheCheckpoints_,
        std::move(*pendingHistoryCheckpoint_),
        cacheCheckpointPolicy_,
        bytesOf,
        pinClassOf);
    pendingHistoryCheckpoint_.reset();
  }
  prefixCheckpointEntries_ = 0;
  cacheRequestActive_ = false;
  cacheRequestRolledBack_ = false;
}

void MtmdLlmContext::captureHistoryCheckpoint(llama_pos pos) {
  if (!takesHistoryCheckpoints() || !cacheRequestActive_ ||
      historyCheckpointEntries_ == 0) {
    return;
  }
  // See TextLlmContext::captureHistoryCheckpoint.
  cache::Ledger ledger = pendingPromptLedger_;
  ledger.truncate(historyCheckpointEntries_);
  if (ledger.positions() != pos) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] skipping end-of-history checkpoint: memory ends at %d, "
            "history at %d\n",
            pos,
            ledger.positions()));
    return;
  }
  CacheCheckpoint checkpoint{
      .ledger = std::move(ledger),
      .cacheTokens =
          pendingPromptLedger_.cacheTokens(historyCheckpointEntries_),
      .endsAtUserTurn = historyEndsAtUserTurn_};
  if (!snapshotSequenceState(
          modelCtx_.lctx,
          seqId_,
          pos,
          checkpoint.state,
          cacheCheckpointPolicy_.storage,
          snapshotScope_,
          cacheCheckpointPolicy_.directory)) {
    QLOG_IF(
        Priority::WARNING,
        "[MtmdLlm] failed to capture end-of-history checkpoint\n");
    return;
  }
  pendingHistoryCheckpoint_ = std::move(checkpoint);
}

void MtmdLlmContext::capturePrefixCheckpoint(llama_pos pos) {
  if (!needsFullStateSnapshot_ || !cacheRequestActive_ ||
      prefixCheckpointEntries_ == 0) {
    return;
  }
  // See TextLlmContext::capturePrefixCheckpoint.
  cache::Ledger ledger = pendingPromptLedger_;
  ledger.truncate(prefixCheckpointEntries_);
  if (ledger.positions() != pos) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] skipping shared-prefix checkpoint: memory ends at %d, "
            "prefix at %d\n",
            pos,
            ledger.positions()));
    return;
  }
  CacheCheckpoint checkpoint{
      .ledger = std::move(ledger),
      .cacheTokens = pendingPromptLedger_.cacheTokens(prefixCheckpointEntries_),
      .sharedPrefix = true};
  if (!snapshotSequenceState(
          modelCtx_.lctx,
          seqId_,
          pos,
          checkpoint.state,
          cacheCheckpointPolicy_.storage,
          snapshotScope_,
          cacheCheckpointPolicy_.directory)) {
    QLOG_IF(
        Priority::WARNING,
        "[MtmdLlm] failed to capture shared-prefix checkpoint\n");
    return;
  }
  pendingPrefixCheckpoint_ = std::move(checkpoint);
}

bool MtmdLlmContext::restorePreRequestCacheState() {
  bool ok = true;
  discardPendingResidentToken();
  pendingHistoryCheckpoint_.reset();
  pendingPrefixCheckpoint_.reset();
  if (!preRequestCacheSnapshot_.empty()) {
    ok = restoreSequenceState(modelCtx_.lctx, seqId_, preRequestCacheSnapshot_);
  } else {
    // Pure-attention memory: everything this request added sits after the
    // rollback target (the pre-request cursor, or the divergence point when
    // reconciliation trimmed), so dropping that tail restores it. Trimmed
    // whatever `current_` says: a chunk that throws mid-prompt leaves the
    // cursor short of the cells already decoded.
    try {
      // See TextLlmContext::restorePreRequestCacheState.
      const bool windowIntact =
          canTrimSequenceTo(modelCtx_.lctx, preRequestCacheUsage_.pos);
      clearSequenceMemory(modelCtx_.lctx, preRequestCacheUsage_.pos, -1);
      if (!windowIntact) {
        clearSequenceMemory(modelCtx_.lctx);
        preRequestLedger_.entries.clear();
        preRequestCacheUsage_ = {};
      }
    } catch (const std::exception& e) {
      QLOG_IF(
          Priority::WARNING,
          string_format(
              "[MtmdLlm] cache request tail trim failed on rollback "
              "(preRequestPos=%d, pos=%d): %s\n",
              preRequestCacheUsage_.pos,
              current_.pos,
              e.what()));
      ok = false;
    }
  }
  residentLedger_ = preRequestLedger_;
  current_ = preRequestCacheUsage_;
  pendingPromptLedger_.entries.clear();
  preRequestCacheSnapshot_.clear();
  cacheRequestActive_ = false;
  cacheRequestRolledBack_ = true;
  return ok;
}

void MtmdLlmContext::appendResidentToken(llama_token token) {
  if (cacheRequestActive_ && token != LLAMA_TOKEN_NULL) {
    residentLedger_.appendToken(token);
  }
}

void MtmdLlmContext::holdPendingResidentToken(
    llama_token token, llama_pos sampledAt) {
  pendingResidentToken_ = token;
  pendingResidentTokenPos_ = sampledAt;
}

void MtmdLlmContext::confirmPendingResidentToken(llama_pos decodedPos) {
  if (pendingResidentToken_ != LLAMA_TOKEN_NULL &&
      decodedPos > pendingResidentTokenPos_) {
    appendResidentToken(pendingResidentToken_);
    discardPendingResidentToken();
  }
}

void MtmdLlmContext::discardPendingResidentToken() {
  pendingResidentToken_ = LLAMA_TOKEN_NULL;
}

PrefillPlan MtmdLlmContext::preparePrefill(
    const std::vector<common_chat_msg>& chatMsgs,
    const std::vector<common_chat_tool>& tools,
    const std::vector<std::vector<uint8_t>>& media,
    const std::vector<PlannedMedia>& mediaPlan, bool isCacheLoaded,
    bool isPrefillOnlyRequest) {
  // Set BEFORE `tokenizeChat` so `configureReasoningTags` can suppress
  // the "will hard-fail" preemptive warning for cache-warm requests that
  // will never enter generation. Also consulted by `onPrefillComplete`
  // to commit the cache transaction right after prefill on
  // prefill-only turns.
  isPrefillOnlyRequest_ = isPrefillOnlyRequest;
  prefillComplete_ = false;
  resetMedia();
  validateByteBufferCount(mediaPlan, media.size());
  // Load media in prompt-marker order: byte buffers consume the next hoisted
  // payload from `media` by index, paths load inline. This binds each bitmap
  // to its own marker even when byte and path media interleave.
  for (const auto& step : computeMediaLoadOrder(mediaPlan)) {
    if (step.source == MediaSource::ByteBuffer) {
      loadMedia(media[step.byteIndex]);
    } else {
      loadMedia(step.path);
    }
  }

  mtmd::input_chunks chunks(mtmd_input_chunks_init());
  tokenizeChat(chatMsgs, tools, chunks, isCacheLoaded);

  const size_t nChunks = chunks.size();
  if (nChunks == 0) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(EncoderFailed),
        "[MtmdLlm] preparePrefill: prompt produced no chunks");
  }

  PrefillPlan plan;
  for (size_t i = 0; i < nChunks; i++) {
    const mtmd_input_chunk* chunk = chunks[i];
    if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
      size_t nTokens = 0;
      const llama_token* tokens =
          mtmd_input_chunk_get_tokens_text(chunk, &nTokens);
      plan.tokens.insert(plan.tokens.end(), tokens, tokens + nTokens);
    } else {
      plan.mediaBarriers.push_back(
          MediaBarrier{
              .afterTextTokens = plan.tokens.size(),
              .mediaIndex = i,
              .nPos = mtmd_input_chunk_get_n_pos(chunk),
              .nKvTokens = static_cast<llama_pos>(
                  mtmd_input_chunk_get_n_tokens(chunk))});
    }
  }

  const auto throwIfOverflows = [&](llama_pos nPositions, llama_pos nTokens) {
    // M-RoPE media spans fewer positions than the KV cells it occupies, so
    // both totals must clear the ceiling independently.
    if (exceedsContextWindow(nPositions, ctxCeiling(), isPrefillOnlyRequest) ||
        exceedsContextWindow(nTokens, ctxCeiling(), isPrefillOnlyRequest)) {
      std::string errorMsg = string_format(
          "[MtmdLlm] context overflow at batch prefill step: prompt spans %d "
          "positions / %d KV cells, max context tokens %d\n",
          nPositions,
          nTokens,
          ctxCeiling());
      throw qvac_errors::StatusError(
          ADDON_ID, toString(ContextOverflow), errorMsg);
    }
  };

  if (cacheReconciliationEnabled_) {
    const cache::Ledger fullLedger = ledgerFromChunks(chunks);
    // Reconciliation trims or replaces the cached conversation, so a prompt
    // that cannot fit even with its shared prefix reused is refused before it,
    // and before another conversation's state is copied in.
    throwIfOverflows(fullLedger.positions(), fullLedger.cacheTokens());
    if (cacheSourceProvider_ && sharesCacheAcrossKeys()) {
      adoptBestCacheSource(fullLedger, isPrefillOnlyRequest);
    }
    beginCacheRequest();
    plan = reconcilePrompt(std::move(plan), fullLedger, isPrefillOnlyRequest);
    if (historyCheckpointEntries_ > 0) {
      plan.checkpointAtTextTokens =
          plan.tokens.size() - generationPromptTokens_;
    }
  }

  // The batcher can only request logits on text tokens it feeds, so a
  // generating request must end on text (chat templates append the
  // generation prompt after the last media item, so this only rejects
  // malformed prompts).
  const bool endsWithMedia =
      !plan.mediaBarriers.empty() &&
      plan.mediaBarriers.back().afterTextTokens == plan.tokens.size();
  if (endsWithMedia && !isPrefillOnlyRequest) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "[MtmdLlm] preparePrefill: prompt must end with text after the "
        "last media item");
  }

  throwIfOverflows(plan.totalPositions(), plan.totalKvTokens());

  spec_.setPromptEnd(current_.pos + plan.totalPositions());

  // mtmd::input_chunks has a user-declared destructor and therefore no
  // move assignment; transfer the owning pointer directly.
  stagedChunks_.ptr = std::move(chunks.ptr);
  return plan;
}

llama_pos MtmdLlmContext::evalMediaSegment(size_t mediaIndex, llama_pos pos) {
  const bool indexInRange =
      stagedChunks_.ptr &&
      mediaIndex < mtmd_input_chunks_size(stagedChunks_.ptr.get());
  const mtmd_input_chunk* chunk =
      indexInRange ? mtmd_input_chunks_get(stagedChunks_.ptr.get(), mediaIndex)
                   : nullptr;
  if (chunk == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InternalError),
        "[MtmdLlm] evalMediaSegment: no staged media segment " +
            std::to_string(mediaIndex));
  }

  llama_pos newPos = pos;
  constexpr bool logitsLast = false;
  int32_t res;
  if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_IMAGE) {
    // Pure ViT-encode timing + slice count (see evalMessageWithTools for the
    // full rationale and the KEEP-IN-SYNC note); the image-token ingest below
    // mirrors qvac-fabric's mtmd_helper_eval_chunk_single image branch.
    const auto encT0 = std::chrono::steady_clock::now();
    res = mtmd_encode_chunk(visionContext(), chunk);
    visionEncodeMs_ += std::chrono::duration<double, std::milli>(
                           std::chrono::steady_clock::now() - encT0)
                           .count();
    ++visionEncodeTiles_;
    if (res == 0) {
      float* imageEmbd = mtmd_get_output_embd(visionContext());
      res = mtmd_helper_decode_image_chunk(
          visionContext(),
          modelCtx_.lctx,
          chunk,
          imageEmbd,
          pos,
          seqId_,
          params_.n_batch,
          &newPos,
          modelCtx_.speculative != nullptr ? speculativePostDecode : nullptr,
          modelCtx_.speculative);
    }
  } else if (
      modelCtx_.speculative != nullptr &&
      mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_AUDIO) {
    res = evalAudioChunkSpeculative(chunk, pos, seqId_, &newPos);
  } else {
    res = mtmd_helper_eval_chunk_single(
        visionContext(),
        modelCtx_.lctx,
        chunk,
        pos,
        seqId_,
        params_.n_batch,
        logitsLast,
        &newPos);
  }
  if (res != 0) {
    std::string errorMsg = string_format(
        "[MtmdLlm] evalMediaSegment: failed to eval media chunk %zu "
        "(res=%d)\n",
        mediaIndex,
        res);
    throw qvac_errors::StatusError(ADDON_ID, toString(EncoderFailed), errorMsg);
  }

  // Commit accounting only after a successful eval, so a throwing/failing
  // eval leaves cacheTokens and pos consistent. Trailing text the scheduler
  // fed since the last driver sync advances positions and KV cells 1:1; the
  // media chunk then adds its own cells on top while positions advance to
  // newPos.
  advanceTextSpan(pos);
  current_.cacheTokens +=
      static_cast<llama_pos>(mtmd_input_chunk_get_n_tokens(chunk));
  current_.pos = newPos;
  return newPos;
}

void MtmdLlmContext::onPrefillComplete(
    llama_pos currentPos, size_t prefillKvCells) {
  // Trailing text advances positions and KV cells 1:1; media cells were
  // already accounted by evalMediaSegment.
  advanceTextSpan(currentPos);
  prefillComplete_ = true;
  // See TextLlmContext::onPrefillComplete.
  spec_.reset();
  spec_.resetStats();
  spec_.begin({});
  if (cacheRequestActive_) {
    residentLedger_ = pendingPromptLedger_;
    rebuildSamplerFromLedger(residentLedger_);
    if (isPrefillOnlyRequest_) {
      commitCacheRequest();
    }
  }
  // Reset per-inference reasoning detection state shared by the single-prompt
  // and continuous-batching paths.
  reasoningState_.inside_reasoning = false;
  reasoningState_.recent_output_buffer.clear();
  if (thinkingForcedOpen_ && reasoningEnabled_) {
    reasoningState_.inside_reasoning = true;
  }
  thinkingOpenerPending_ = thinkingForcedOpen_;
}

int32_t MtmdLlmContext::evalAudioChunkSpeculative(
    const mtmd_input_chunk* chunk, llama_pos nPast, llama_seq_id seqId,
    llama_pos* newNPast) {
  // mtmd_helper_eval_chunk_single's audio branch, with llama-server's
  // post-decode hook so the speculative state sees the audio positions.
  int32_t res = mtmd_encode_chunk(visionContext(), chunk);
  if (res != 0) {
    return res;
  }
  return mtmd_helper_decode_image_chunk(
      visionContext(),
      modelCtx_.lctx,
      chunk,
      mtmd_get_output_embd(visionContext()),
      nPast,
      seqId,
      params_.n_batch,
      newNPast,
      speculativePostDecode,
      modelCtx_.speculative);
}

void MtmdLlmContext::processSpeculativeBatch(const llama_batch& batch) {
  if (modelCtx_.speculative != nullptr &&
      !modelCtx_.speculative->process(batch)) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(FailedToDecode),
        "[MtmdLlm] failed to process speculative batch\n");
  }
}

void MtmdLlmContext::advanceDecodedTextToken(llama_token token) {
  ++current_.pos;
  ++current_.cacheTokens;
  appendResidentToken(token);
  ++lastGeneratedTokenCount_;
}

void MtmdLlmContext::generateSpeculative(
    const std::function<void(const std::string&)>& outputCallback,
    int& nRemain) {
  using qvac_lib_inference_addon_llama::speculative::SpeculativeSequence;
  const auto& runtime = *spec_.runtime();
  LlamaBatch batch(std::max(1, runtime.nDraftMax() + 1), 0, 1);
  unsigned generated = 0;
  const auto decodeOrThrow = [&]() {
    if (llama_decode(modelCtx_.lctx, *batch) != 0) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(FailedToDecode),
          "[MtmdLlm] failed to decode next token\n");
    }
    processSpeculativeBatch(*batch);
  };
  // Accepted tokens are checked for a full context like every sample
  // (`sampleFromLogits` checks before sampling).
  const auto emit = [&](llama_token token,
                        size_t unemittedTail) -> SequenceStepResult {
    if (contextWindowFull(current_.pos, ctxCeiling()) ||
        contextWindowFull(current_.cacheTokens, ctxCeiling())) {
      return {
          .finished = true,
          .contextOverflow = true,
          .stopReason = GenerationStopReason::ContextOverflow};
    }
    --nRemain;
    return emitSampledToken(
        token, ++generated, outputCallback, &batch, unemittedTail);
  };
  const auto finish = [this](const SequenceStepResult& step) {
    generationStopReason_ = step.contextOverflow
                                ? GenerationStopReason::ContextOverflow
                                : step.stopReason;
  };

  // The first token comes from the prompt logits, as in the plain loop.
  if (nRemain == 0) {
    return;
  }
  --nRemain;
  SequenceStepResult step =
      sampleFromLogits(-1, ++generated, outputCallback, &batch);
  if (step.contextOverflow || step.finished) {
    finish(step);
    return;
  }
  llama_token sampled = step.token;

  while (true) {
    if (stopGeneration_.load() || nRemain == 0) {
      // See TextLlmContext::generateSpeculative: `sampled` was streamed, so
      // it is decoded before stopping.
      llamaBatchClear(*batch);
      llamaBatchAdd(*batch, sampled, current_.pos, {seqId_}, false);
      decodeOrThrow();
      advanceDecodedTextToken(sampled);
      return;
    }

    const llama_pos nTokens = std::max(current_.pos, current_.cacheTokens);
    const int nDraftMax = SpeculativeSequence::maxDraft(
        ctxCeiling(), nTokens, params_.n_predict > 0 ? nRemain : -1);
    if (spec_.prepareDraft(nDraftMax, current_.pos, sampled, {})) {
      SpeculativeSequence::draftPrepared(runtime);
      spec_.afterDraft();
    }

    llamaBatchClear(*batch);
    const bool verifying = spec_.hasDraft();
    if (verifying) {
      spec_.addToBatch(*batch, sampled, current_.pos);
    } else {
      llamaBatchAdd(*batch, sampled, current_.pos, {seqId_}, true);
    }
    decodeOrThrow();

    if (!verifying) {
      advanceDecodedTextToken(sampled);
      --nRemain;
      step = sampleFromLogits(-1, ++generated, outputCallback, &batch);
      if (step.contextOverflow || step.finished) {
        finish(step);
        return;
      }
      sampled = step.token;
      continue;
    }

    const auto verified = spec_.verify(smpl_.get(), current_.pos);
    if (verified.replay) {
      continue;
    }

    advanceDecodedTextToken(sampled);
    const auto& ids = verified.ids;
    // See TextLlmContext::generateSpeculative.
    const auto dropUnstreamed = [&](size_t from) {
      if (from + 1 < ids.size() &&
          !llama_memory_seq_rm(
              llama_get_memory(modelCtx_.lctx), seqId_, current_.pos, -1)) {
        for (size_t j = from; j + 1 < ids.size(); ++j) {
          ++current_.pos;
          ++current_.cacheTokens;
          appendResidentToken(ids[j]);
        }
      }
    };
    for (size_t i = 0; i < ids.size(); ++i) {
      const bool isLast = i + 1 == ids.size();
      if (stopGeneration_.load()) {
        // See TextLlmContext::generateSpeculative.
        dropUnstreamed(i);
        return;
      }
      step = emit(ids[i], ids.size() - 1 - i);
      if (step.contextOverflow || step.finished) {
        dropUnstreamed(i);
        finish(step);
        return;
      }
      if (isLast) {
        sampled = ids[i];
      } else {
        advanceDecodedTextToken(ids[i]);
      }
    }
  }
}

bool MtmdLlmContext::prepareSpeculativeDraft(
    llama_pos pos, llama_token sampled, unsigned generatedTokens) {
  using qvac_lib_inference_addon_llama::speculative::SpeculativeSequence;
  syncPosition(pos);
  const int32_t nRemaining =
      params_.n_predict > 0
          ? params_.n_predict - static_cast<int32_t>(generatedTokens)
          : -1;
  return spec_.prepareDraft(
      SpeculativeSequence::maxDraft(
          ctxCeiling(),
          std::max(current_.pos, current_.cacheTokens),
          nRemaining),
      current_.pos,
      sampled,
      {});
}

DraftStepResult MtmdLlmContext::onDraftLogitsReady(
    int firstLogitIdx, llama_pos posBefore, unsigned generatedBefore,
    const std::function<void(const std::string&)>& outputCallback) {
  DraftStepResult out;
  advanceTextSpan(posBefore);
  spec_.setBatchStart(firstLogitIdx);
  const auto verified = spec_.verify(smpl_.get(), posBefore);
  if (verified.replay) {
    advanceTextSpan(verified.keepTokens);
    out.replay = true;
    out.newPos = current_.pos;
    return out;
  }
  // The sampled token is decoded now; record it.
  syncPosition(posBefore + 1);
  const auto& ids = verified.ids;
  for (size_t i = 0; i < ids.size(); ++i) {
    const bool isLast = i + 1 == ids.size();
    SequenceStepResult step;
    if (contextWindowFull(current_.pos, ctxCeiling()) ||
        contextWindowFull(current_.cacheTokens, ctxCeiling())) {
      step = {
          .finished = true,
          .contextOverflow = true,
          .stopReason = GenerationStopReason::ContextOverflow};
      generationStopReason_ = GenerationStopReason::ContextOverflow;
    } else {
      step = emitSampledToken(
          ids[i],
          generatedBefore + static_cast<unsigned>(i) + 1,
          outputCallback,
          nullptr,
          ids.size() - 1 - i);
      out.tokens.push_back(ids[i]);
    }
    if (step.finished) {
      // See TextLlmContext::generateSpeculative.
      if (!isLast &&
          !llama_memory_seq_rm(
              llama_get_memory(modelCtx_.lctx), seqId_, current_.pos, -1)) {
        for (size_t j = i; j + 1 < ids.size(); ++j) {
          appendResidentToken(ids[j]);
          advanceTextSpan(current_.pos + 1);
        }
      }
      out.finished = true;
      out.contextOverflow = step.contextOverflow;
      out.stopReason = step.stopReason;
      break;
    }
    if (isLast) {
      holdPendingResidentToken(ids[i], current_.pos);
    } else {
      appendResidentToken(ids[i]);
      advanceTextSpan(current_.pos + 1);
    }
  }
  out.newPos = current_.pos;
  return out;
}

SequenceStepResult MtmdLlmContext::onLogitsReady(
    int logitIdx, unsigned generatedAfterAccept,
    const std::function<void(const std::string&)>& outputCallback,
    LlamaBatch* inlineDecodeBatch) {
  // See TextLlmContext::onLogitsReady.
  if (thinkingOpenerPending_) {
    thinkingOpenerPending_ = false;
    if (outputCallback && !thinkingForcedOpenText_.empty()) {
      outputCallback(thinkingForcedOpenText_);
    }
  }
  const SequenceStepResult result = sampleFromLogits(
      logitIdx, generatedAfterAccept, outputCallback, inlineDecodeBatch);
  // See TextLlmContext::onLogitsReady: the scheduler decodes the sample later.
  if (inlineDecodeBatch == nullptr) {
    holdPendingResidentToken(result.token, current_.pos);
  }
  return result;
}

SequenceStepResult MtmdLlmContext::sampleFromLogits(
    int logitIdx, unsigned generatedAfterAccept,
    const std::function<void(const std::string&)>& outputCallback,
    LlamaBatch* inlineDecodeBatch) {
  if (stopGeneration_.load()) {
    // Leave `stopGeneration_` set so the post-loop `handleUserCancel` in
    // `generateResponse` runs; do NOT emit EOT, the cancel path settles the
    // request itself. Aligns with `TextLlmContext::onLogitsReady` and avoids
    // routing an internal stop through the scheduler's normal-finish path
    // (which would trigger `onGenerationFinished` instead of `onCancel`).
    return {.finished = true};
  }

  // The per-slot window is 100% full on either measure: no room for one
  // more token, and nothing is evicted to make room any more.
  if (contextWindowFull(current_.pos, ctxCeiling()) ||
      contextWindowFull(current_.cacheTokens, ctxCeiling())) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] generation stopped: per-slot context is full, no space "
            "left for another token (nPast=%d, cacheTokens=%d, ceiling=%d)\n",
            current_.pos,
            current_.cacheTokens,
            ctxCeiling()));
    generationStopReason_ = GenerationStopReason::ContextOverflow;
    return {
        .finished = true,
        .contextOverflow = true,
        .stopReason = GenerationStopReason::ContextOverflow};
  }

  const llama_token tokenId =
      common_sampler_sample(smpl_.get(), modelCtx_.lctx, logitIdx);
  common_sampler_accept(smpl_.get(), tokenId, true);
  reportTokenLogprobs(
      modelCtx_.lctx, logitIdx, tokenId, topLogprobs_, logprobsCallback_);
  return emitSampledToken(
      tokenId, generatedAfterAccept, outputCallback, inlineDecodeBatch);
}

SequenceStepResult MtmdLlmContext::emitSampledToken(
    llama_token tokenId, unsigned generatedAfterAccept,
    const std::function<void(const std::string&)>& outputCallback,
    LlamaBatch* inlineDecodeBatch, size_t unemittedTail) {
  std::string tokenStr = common_token_to_piece(
      modelCtx_.lctx,
      tokenId,
      rendersTokenAsText(
          params_.special, preservedTokens_, modelCtx_.vocab, tokenId));
  const std::string completeChars = utf8Buffer_.addToken(tokenStr);
  if (!completeChars.empty() && outputCallback) {
    outputCallback(completeChars);
  }

  if (reasoningEnabled_) {
    qvac_lib_inference_addon_llama::utils::updateReasoningBuffer(
        tokenStr, reasoningState_);
  }

  const bool isEos = llama_vocab_is_eog(modelCtx_.vocab, tokenId);
  if (isEos && isHarmonyModel_ && params_.use_jinja &&
      tokenId == harmonyCallToken_) {
    QLOG_IF(
        Priority::DEBUG,
        string_format(
            "[MtmdLlm] Harmony <|call|> stop: tokenId=%d\n", tokenId));
    if (outputCallback) {
      const std::string callMarker =
          common_token_to_piece(modelCtx_.lctx, tokenId, true);
      if (!callMarker.empty()) {
        outputCallback(callMarker);
      }
    }
    flushPendingUtf8ToCallback(outputCallback);
    generationStopReason_ = GenerationStopReason::Eos;
    return {
        .token = tokenId,
        .finished = true,
        .stopReason = GenerationStopReason::Eos};
  }

  // Batch path only: scheduler stops solely on `finished` (see
  // TextLlmContext::onLogitsReady for the single-prompt rationale).
  const bool reachedBudget =
      inlineDecodeBatch == nullptr && params_.n_predict > 0 &&
      generatedAfterAccept >= static_cast<unsigned>(params_.n_predict);
  GenerationStopReason stopReason = GenerationStopReason::None;
  if (isEos) {
    stopReason = GenerationStopReason::Eos;
  } else if (reachedBudget) {
    stopReason = GenerationStopReason::PredictionLimit;
  } else if (checkAntiprompt(unemittedTail, tokenId)) {
    stopReason = GenerationStopReason::Antiprompt;
  }
  const bool finished = stopReason != GenerationStopReason::None;
  if (finished) {
    generationStopReason_ = stopReason;
    flushPendingUtf8ToCallback(outputCallback);
  }
  return {.token = tokenId, .finished = finished, .stopReason = stopReason};
}

void MtmdLlmContext::onSequenceEnd(
    const std::function<void(const std::string&)>& outputCallback) {
  flushPendingUtf8ToCallback(outputCallback);
}

bool MtmdLlmContext::onGenerationFinished(
    const std::function<void(const std::string&)>& outputCallback,
    GenerationStopReason terminalReason) {
  if (terminalReason != GenerationStopReason::None) {
    generationStopReason_ = terminalReason;
  }
  onSequenceEnd(outputCallback);
  // Same rule as TextLlmContext: the stop reason alone decides, and an
  // immediate-EOS answer commits.
  if (!commitsCacheRequest(generationStopReason_)) {
    return cancelGenerationCleanup(outputCallback);
  }
  commitCacheRequest();
  requestRollback_.clear();
  // `generationStopReason_` intentionally persists: runtime stats read
  // it after generation returns; it is re-initialized at the next
  // generation's entry.
  return true;
}

bool MtmdLlmContext::onCancel(
    const std::function<void(const std::string&)>& outputCallback) {
  // The single-prompt path reaches `handleUserCancel` directly from its own
  // loops; this is the batch-scheduler entry with the same semantics.
  return handleUserCancel(outputCallback);
}

bool MtmdLlmContext::onFailure(
    const std::function<void(const std::string&)>& outputCallback) {
  return cancelGenerationCleanup(outputCallback);
}

/// Multimodal cache files embed the versioned token/media ledger in the GGSQ
/// sequence-state file. Media entries retain both their logical position span
/// and physical KV-cell usage, which diverge for M-RoPE models.
std::vector<llama_token> MtmdLlmContext::cacheStateTokens() const {
  return cache::serialize(residentLedger_, current_.pos, current_.cacheTokens);
}

void MtmdLlmContext::restoreCacheStateTokens(
    const std::vector<llama_token>& tokens) {
  const cache::DecodedLedger decoded =
      cache::deserialize(tokens.data(), tokens.size());
  cache::requireTokensInVocab(
      decoded.ledger, llama_vocab_n_tokens(modelCtx_.vocab));
  residentLedger_ = decoded.ledger;
  current_ = {.pos = decoded.nPast, .cacheTokens = decoded.cacheTokens};
  residentStateBorrowed_ = false;
  cacheCheckpoints_.clear();
  pendingHistoryCheckpoint_.reset();
  pendingPrefixCheckpoint_.reset();
}

void MtmdLlmContext::clearCacheReconciliationState() {
  residentLedger_.entries.clear();
  residentStateBorrowed_ = false;
  pendingPromptLedger_.entries.clear();
  preRequestLedger_.entries.clear();
  preRequestCacheSnapshot_.clear();
  cacheCheckpoints_.clear();
  pendingHistoryCheckpoint_.reset();
  historyCheckpointEntries_ = 0;
  pendingPrefixCheckpoint_.reset();
  prefixCheckpointEntries_ = 0;
  pendingReuseEntries_ = 0;
  cacheRequestActive_ = false;
  cacheRequestRolledBack_ = false;
}

bool MtmdLlmContext::rollbackFailedRequest() {
  return !cacheRequestActive_ || restorePreRequestCacheState();
}

void MtmdLlmContext::acceptRestoredState(
    const std::vector<llama_token>& stateTokens, const std::string& cacheKey) {
  try {
    restoreCacheStateTokens(stateTokens);
  } catch (const std::exception& ex) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadSessionFile),
        "MtmdLlmContext::loadCache: malformed cache ledger in '" + cacheKey +
            "': " + ex.what());
  }

  // Positions and KV cells diverge for M-RoPE images; both must fit the slot.
  if (getNPast() > ctxCeiling() || getCacheTokens() > ctxCeiling()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(ContextLengthExeeded),
        "MtmdLlmContext::loadCache: cache '" + cacheKey +
            "' exceeds the context limit of " + std::to_string(ctxCeiling()) +
            " tokens");
  }

  auto* mem = llama_get_memory(modelCtx_.lctx);
  if (mem == nullptr) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadSessionFile),
        "MtmdLlmContext::loadCache: llama memory is null after loading cache "
        "'" +
            cacheKey + "'");
  }

  const llama_pos restoredNPast = llama_memory_seq_pos_max(mem, seqId_) + 1;
  if (restoredNPast != getNPast()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadSessionFile),
        string_format(
            "MtmdLlmContext::loadCache: cache '%s' restored nPast=%d, but "
            "metadata expected nPast=%d",
            cacheKey.c_str(),
            restoredNPast,
            getNPast()));
  }

  const llama_pos restoredCacheTokens =
      static_cast<llama_pos>(llama_memory_seq_token_count(mem, seqId_));
  if (restoredCacheTokens != getCacheTokens()) {
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadSessionFile),
        string_format(
            "MtmdLlmContext::loadCache: cache '%s' restored cacheTokens=%d, "
            "but metadata expected cacheTokens=%d",
            cacheKey.c_str(),
            restoredCacheTokens,
            getCacheTokens()));
  }

  llama_memory_seq_rm(mem, seqId_, getNPast(), -1);
}

bool MtmdLlmContext::adoptResidentState(
    const std::vector<llama_token>& stateTokens) {
  // The sequence memory already holds the state (a slot kept resident across
  // requests, or one just restored from the RAM tier); only the ledger has to
  // be adopted. Same acceptance checks as a file load, and the same cleanup
  // when they fail: the caller then falls back to the file.
  ScopeGuard residentGuard([this]() noexcept {
    try {
      clearSequenceMemory(modelCtx_.lctx);
    } catch (...) {
      QLOG_IF(
          Priority::ERROR,
          "[MtmdLlm] failed to clear sequence after rejecting a resident "
          "state\n");
    }
    current_ = {};
    clearCacheReconciliationState();
  });
  try {
    acceptRestoredState(stateTokens, "<resident>");
  } catch (const std::exception& ex) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[MtmdLlm] rejected a resident cache state: %s\n", ex.what()));
    return false;
  }
  residentGuard.dismiss();
  return true;
}

std::vector<llama_token> MtmdLlmContext::residentStateTokens() const {
  return cacheStateTokens();
}

bool MtmdLlmContext::loadCache(
    const std::string& cacheKey, bool adoptFileCheckpoints) {
  if (cacheKey.empty() || !isFileInitialized(cacheKey)) {
    return false;
  }

  size_t tokenCount = 0;
  std::vector<llama_token> stateTokens(
      cache::LEDGER_HEADER_WORDS +
      cache::LEDGER_ENTRY_WORDS *
          (static_cast<size_t>(llama_n_ctx(modelCtx_.lctx)) + 1));
  const auto loadedBytes = llama_state_seq_load_file(
      modelCtx_.lctx,
      cacheKey.c_str(),
      seqId_,
      stateTokens.data(),
      stateTokens.size(),
      &tokenCount);
  if (loadedBytes == 0) {
    // A file over the slot limit fails to load when the other slots leave too
    // few free cells; report it as the check after a load does.
    if (cache::CacheFileIndex::ledgerExceeds(cacheKey, ctxCeiling())) {
      throw qvac_errors::StatusError(
          ADDON_ID,
          toString(ContextLengthExeeded),
          "MtmdLlmContext::loadCache: cache '" + cacheKey +
              "' exceeds the context limit of " + std::to_string(ctxCeiling()) +
              " tokens");
    }
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToLoadSessionFile),
        "MtmdLlmContext::loadCache: failed to load cache '" + cacheKey + "'");
  }
  // Cache files hold the target state only, like llama-server's slot files.
  speculative::resetDraftSequence(modelCtx_.lctx, seqId_);

  // `llama_state_seq_load_file` has already restored this sequence's KV cells.
  // Every validation below runs after that restore, and the scheduler installs
  // its per-slot cleanup guard only once this function returns, so any throw in
  // between would strand the restored cells as orphan KV on the slot. Roll the
  // sequence (and the metadata it stamped) back unless we reach the accept
  // point, mirroring `TextLlmContext::loadCache` and `CacheManager::loadCache`.
  ScopeGuard restoredKvGuard([this]() noexcept {
    try {
      clearSequenceMemory(modelCtx_.lctx);
    } catch (...) {
      QLOG_IF(
          Priority::ERROR,
          "[MtmdLlm] failed to clear sequence after invalid cache load\n");
    }
    current_ = {};
    clearCacheReconciliationState();
  });

  stateTokens.resize(tokenCount);
  if (!cache::hasMarker(stateTokens.data(), stateTokens.size())) {
    clearCacheReconciliationState();
    return false;
  }
  acceptRestoredState(stateTokens, cacheKey);
  restoredKvGuard.dismiss();
  if (adoptFileCheckpoints) {
    adoptCheckpointsFromCacheFile(cacheKey, loadedBytes);
  }
  return true;
}

void MtmdLlmContext::saveCache(const std::string& cacheKey) const {
  if (cacheKey.empty()) {
    return;
  }

  const std::vector<llama_token> stateTokens = cacheStateTokens();
  const std::string tmpCacheKey = cacheKey + ".tmp";
  const auto savedBytes = llama_state_seq_save_file(
      modelCtx_.lctx,
      tmpCacheKey.c_str(),
      seqId_,
      stateTokens.data(),
      stateTokens.size());
  if (!CacheManager::savedCompletely(tmpCacheKey, savedBytes)) {
    std::error_code ec;
    std::filesystem::remove(tmpCacheKey, ec);
    throw qvac_errors::StatusError(
        ADDON_ID,
        toString(UnableToSaveSessionFile),
        "MtmdLlmContext::saveCache: failed to save cache '" + cacheKey + "'");
  }
  appendCheckpointsToCacheFile(tmpCacheKey);
  CacheManager::atomicPromoteFile(tmpCacheKey, cacheKey);
}

// Whatever checkpoints the context keeps: none on a model that takes none,
// so its file is unchanged.
void MtmdLlmContext::appendCheckpointsToCacheFile(
    const std::string& path) const {
  (void)cache::appendCheckpointSection(path, cacheCheckpoints_);
}

// Through `adoptCheckpoints`, so the file's checkpoint is kept exactly when
// the context would keep one it captured itself.
void MtmdLlmContext::adoptCheckpointsFromCacheFile(
    const std::string& path, uint64_t offset) {
  adoptCheckpoints(
      cache::readCheckpointSection(
          path, offset, residentLedger_, cacheCheckpointPolicy_));
}

void MtmdLlmContext::snapshotPreRequestCursor() {
  if (!cacheRequestActive_) {
    preRequestUsage_ = current_;
  }
}

void MtmdLlmContext::snapshotPreRequestRollbackAnchor() {
  if (cacheRequestActive_) {
    return;
  }
  // Pure-attention MTMD drivers roll back via `removeLastNTokens` in
  // `cancelGenerationCleanup`; no snapshot needed. The single-prompt
  // path takes its own capture after tokenize in
  // `evalMessageWithTools` — this hook exists so the batch path, which
  // never runs that site, has an equivalent rollback anchor.
  if (!needsFullStateSnapshot_) {
    return;
  }
  if (!requestRollback_.capture(modelCtx_.lctx, seqId_, current_.pos)) {
    // Silent failure would make `hasSnapshot()` false at cancel
    // time, turn `cancelGenerationCleanup`'s rollback into a no-op,
    // and let peak positions leak back into `CacheTokens`. This is
    // cancel-path bookkeeping, so we log a warning rather than hard-failing
    // the request.
    QLOG_IF(
        Priority::WARNING,
        "[MtmdLlm] failed to capture prefill-entry full-state snapshot at "
        "batch admission; cancel rollback will be a no-op and CacheTokens "
        "may report the transient peak\n");
  }
}
