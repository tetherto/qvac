#include "ChatTemplateUtils.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <map>
#include <ranges>
#include <set>
#include <string_view>
#include <utility>
#include <vector>

#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>
#include <nlohmann/json.hpp>

#include "addon/LlmErrors.hpp"
#include "utils/LogSafeString.hpp"
#include "utils/LoggingMacros.hpp"

using namespace qvac_lib_inference_addon_cpp::logger;

namespace qvac_lib_inference_addon_llama {
namespace utils {

namespace {

// Lowercased literal used for case-insensitive equality against
// `general.basename` GGUF metadata to identify MedPsy models.
inline constexpr std::string_view MEDPSY_BASENAME_LOWER{"medpsy"};

// Basename substrings used to identify Gemma 4 GGUFs by `general.basename`.
inline constexpr std::array<std::string_view, 3> GEMMA4_BASENAME_MARKERS{
    "gemma-4", "gemma 4", "gemma4"};

std::string toLower(std::string_view value) {
  std::string lowered(value.size(), '\0');
  std::ranges::transform(value, lowered.begin(), [](unsigned char ch) {
    return std::tolower(ch);
  });
  return lowered;
}

std::string normalizeArchitecture(std::string_view architecture) {
  return toLower(architecture);
}

bool isHarmonyArchitecture(std::string_view architecture) {
  return normalizeArchitecture(architecture) == "gpt-oss";
}

bool isGemma4Architecture(std::string_view architecture) {
  return normalizeArchitecture(architecture) == "gemma4";
}

// Architectures in the Qwen3 family that emit `<think>`/`</think>`.
// Deliberately narrower than the full
// `qwen3*` HuggingFace lineage — explicit list keeps unrelated
// `qwen3*`-named archs from silently inheriting the wrong tags.
inline constexpr std::array<std::string_view, 6> QWEN3_REASONING_FAMILY_ARCHES{
    "qwen3", "qwen3moe", "qwen35", "qwen35moe", "qwen36", "qwen36moe"};

std::optional<std::string>
readMetadataString(const ::llama_model* model, const char* key) {
  if (model == nullptr || key == nullptr) {
    return std::nullopt;
  }

  char buffer[256] = {0};
  int32_t len = llama_model_meta_val_str(model, key, buffer, sizeof(buffer));
  if (len > 0 && static_cast<size_t>(len) < sizeof(buffer)) {
    buffer[len] = '\0';
    return std::string(buffer);
  }
  return std::nullopt;
}

std::optional<std::string> getModelBasename(const ::llama_model* model) {
  return readMetadataString(model, "general.basename");
}

} // namespace

std::optional<std::string> getModelArchitecture(const ::llama_model* model) {
  if (model == nullptr) {
    return std::nullopt;
  }

  // Check architecture metadata first; this drives family-specific template
  // selection.
  char arch[64] = {0};
  int32_t len = llama_model_meta_val_str(
      model, "general.architecture", arch, sizeof(arch));
  if (len > 0 && static_cast<size_t>(len) < sizeof(arch)) {
    arch[len] = '\0';
    return normalizeArchitecture(arch);
  }
  return std::nullopt;
}

bool isMedPsyBasename(std::string_view basename) {
  return !basename.empty() && toLower(basename) == MEDPSY_BASENAME_LOWER;
}

bool isInklingTemplate(const struct common_chat_templates* tmpls) {
  if (tmpls == nullptr) {
    return false;
  }
  // Same markers fabric's `is_inkling_template` keys its handler on.
  const std::string src = common_chat_templates_source(tmpls);
  return src.find("<|message_user|>") != std::string::npos &&
         src.find("<|content_image|>") != std::string::npos;
}

bool isGemma4Basename(std::string_view basename) {
  if (basename.empty()) {
    return false;
  }
  const std::string lowered = toLower(basename);
  for (std::string_view marker : GEMMA4_BASENAME_MARKERS) {
    if (lowered.find(marker) != std::string::npos) {
      return true;
    }
  }
  return false;
}

bool isHarmonyModel(const ::llama_model* model) {
  if (model == nullptr) {
    return false;
  }
  std::optional<std::string> arch = getModelArchitecture(model);
  return arch.has_value() && isHarmonyArchitecture(arch.value());
}

bool isGemma4Model(const ::llama_model* model) {
  if (model == nullptr) {
    return false;
  }
  const std::optional<std::string> arch = getModelArchitecture(model);
  if (arch.has_value() && isGemma4Architecture(arch.value())) {
    return true;
  }
  return isGemma4Basename(getModelBasename(model).value_or(""));
}

llama_token getHarmonyCallToken(::llama_context* lctx) {
  std::vector<llama_token> tokens =
      common_tokenize(lctx, "<|call|>", false, true);
  if (tokens.size() == 1) {
    return tokens[0];
  }
  return LLAMA_TOKEN_NULL;
}

bool isQwen3ReasoningFamilyArchitecture(std::string_view architecture) {
  const std::string normalised = normalizeArchitecture(architecture);
  return std::ranges::find(QWEN3_REASONING_FAMILY_ARCHES, normalised) !=
         QWEN3_REASONING_FAMILY_ARCHES.end();
}

bool isDeepSeekV4Architecture(std::string_view architecture) {
  return normalizeArchitecture(architecture) == "deepseek4";
}

std::optional<ReasoningTags> selectReasoningTagsForArchitecture(
    const std::optional<std::string>& architecture) {
  if (architecture.has_value() &&
      (isQwen3ReasoningFamilyArchitecture(architecture.value()) ||
       isDeepSeekV4Architecture(architecture.value()))) {
    return ReasoningTags{.open = "<think>", .close = "</think>"};
  }
  return std::nullopt;
}

std::optional<ReasoningTags> selectReasoningTagSource(
    const std::string& templateThinkingStartTag,
    const std::string& templateThinkingEndTag,
    const std::optional<ReasoningTags>& fallbackTags) {
  // Both template tags must be present to take effect; one without the
  // other is ambiguous (we cannot detect a channel with only an open
  // or only a close marker) and falls back to the model-family table.
  if (!templateThinkingStartTag.empty() && !templateThinkingEndTag.empty()) {
    return ReasoningTags{
        .open = templateThinkingStartTag, .close = templateThinkingEndTag};
  }
  return fallbackTags;
}

ReasoningBudgetTags selectReasoningBudgetTags(
    const std::string& templateThinkingStartTag,
    const std::string& templateThinkingEndTag,
    const std::vector<std::string>& templateThinkingEndTags,
    const std::optional<ReasoningTags>& fallbackTags) {
  // Same both-or-neither test as `selectReasoningTagSource`, so the budget and
  // the detector cannot disagree about which source is in play. Written out
  // rather than derived from that function's return because the template
  // branch keeps the full end-tag list, which `ReasoningTags` cannot hold.
  if (!templateThinkingStartTag.empty() && !templateThinkingEndTag.empty()) {
    return ReasoningBudgetTags{
        .startTag = templateThinkingStartTag,
        .endTags = templateThinkingEndTags};
  }
  if (!fallbackTags.has_value()) {
    return ReasoningBudgetTags{};
  }
  return ReasoningBudgetTags{
      .startTag = fallbackTags->open, .endTags = {fallbackTags->close}};
}

bool reasoningBudgetSamplerBuilt(const common_params_sampling& sampling) {
  // Mirrors qvac-fabric `common/sampling.cpp`: both marker lists must be
  // non-empty, and something must actually want the sampler — a lazy grammar
  // (which needs it for thinking-block suppression), a finite cap, or
  // `reasoning_control`.
  return !sampling.reasoning_budget_start.empty() &&
         !sampling.reasoning_budget_end.empty() &&
         (sampling.grammar_lazy || sampling.reasoning_budget_tokens >= 0 ||
          sampling.reasoning_control);
}

std::optional<ReasoningTags>
selectReasoningTagsForModel(const ::llama_model* model) {
  if (model == nullptr) {
    return std::nullopt;
  }
  const std::optional<ReasoningTags> archTags =
      selectReasoningTagsForArchitecture(getModelArchitecture(model));
  if (archTags.has_value()) {
    return archTags;
  }
  if (isGemma4Model(model)) {
    return ReasoningTags{.open = "<|channel>thought", .close = "<channel|>"};
  }
  return std::nullopt;
}

namespace {

/// Whether a rendered prompt actually names any of the tools it was given.
///
/// Only ever an optimisation now. A name in the prompt that the conversation
/// cannot have supplied proves the template put it there, which lets the
/// healthy path answer "not dropped" without a second render. It is not used
/// to prove the converse: a name being *absent* is not a drop, because the
/// template may have emitted it in a form this scan cannot see — a case fold,
/// `\uXXXX`-escaped JSON, a serialiser that splits the name. Those go to
/// `renderIsUnchangedWithoutTools` like every other unproven case. See
/// `jinjaRenderOmittedTools`, the entry point.
///
/// Substring, not parse: a template that emitted the definitions verbatim
/// cannot have done so without their names. Any name is enough — a partial
/// render still put tools in front of the model, and reporting a drop for
/// that would be a false positive.
bool promptNamesAnyTool(
    const std::string& prompt, const std::vector<common_chat_tool>& tools) {
  for (const common_chat_tool& tool : tools) {
    // An empty name is unnameable and matches everywhere; `validateToolNames`
    // rejects it before a real request reaches here, and skipping it keeps a
    // directly-constructed `getPrompt` call from reading as "rendered".
    if (!tool.name.empty() && prompt.find(tool.name) != std::string::npos) {
      return true;
    }
  }
  return false;
}

/// Whether the conversation itself carries any of the tool names, in any field
/// the renderer can put into the prompt.
///
/// This is the masking source. It is not exotic: the ordinary multi-turn tool
/// loop replays prior calls, and `tool_calls[].name` and `tool_name` hold the
/// tool's own name by construction — so the second turn of every tool
/// conversation reaches the prompt carrying a name the template need not have
/// rendered.
bool messagesNameAnyTool(
    const std::vector<common_chat_msg>& messages,
    const std::vector<common_chat_tool>& tools) {
  auto mentions = [&tools](const std::string& text) {
    if (text.empty()) {
      return false;
    }
    for (const common_chat_tool& tool : tools) {
      if (!tool.name.empty() && text.find(tool.name) != std::string::npos) {
        return true;
      }
    }
    return false;
  };
  for (const common_chat_msg& message : messages) {
    if (mentions(message.content) || mentions(message.reasoning_content) ||
        mentions(message.tool_name)) {
      return true;
    }
    for (const common_chat_msg_content_part& part : message.content_parts) {
      if (mentions(part.text)) {
        return true;
      }
    }
    for (const common_chat_tool_call& call : message.tool_calls) {
      if (mentions(call.name) || mentions(call.arguments)) {
        return true;
      }
    }
  }
  return false;
}

/// Renders the same inputs with the tools removed and reports whether that
/// changed the prompt at all.
///
/// An identical prompt is a *proof* of omission rather than a heuristic: the
/// only thing that differs between the two renders is the tool list, so a
/// byte-identical result means supplying the tools had no effect on what the
/// model will read. The conversation text is present in both renders, which is
/// precisely why this survives masking where a substring scan cannot.
///
/// Everything else is held identical by copying `inputs` — including `now`,
/// which is a plain `time_point` member, so there is no clock skew between the
/// two renders. `tool_choice` is left alone because it never reaches Jinja; it
/// is consumed on the grammar side.
bool renderIsUnchangedWithoutTools(
    const struct common_chat_templates* tmpls,
    const common_chat_templates_inputs& inputs,
    const std::string& promptWithTools) {
  common_chat_templates_inputs probe = inputs;
  probe.tools.clear();
  try {
    auto probeParams = common_chat_templates_apply(tmpls, probe);
    return probeParams.prompt.str() == promptWithTools;
  } catch (...) {
    // A template that cannot render this conversation without tools raises
    // here. That is not evidence the definitions were emitted — but it is not
    // evidence they were dropped either, and this flag *strips the tool list*,
    // so it must never fire on a guess. Fail towards leaving the caller's
    // tools alone.
    return false;
  }
}

/// Whether a successful Jinja render left the tool definitions out.
///
/// Every drop reported here is decided by the render itself, never by a name
/// scan: the answer is always "removing the tools left this prompt
/// byte-identical". That is what makes a reported drop a proof rather than a
/// guess, which matters because the caller acts on it by stripping the tool
/// list and by refusing an explicit `tool_choice: "required"`.
///
/// It still does not claim the converse — see the note on
/// `PromptRenderResult::toolDefinitionsDropped` for the partial-render
/// residual that no prompt-side check can close.
///
/// A capability answer cannot stand in for any of this.
/// `common_chat_templates_get_caps()` decides `supports_tools` by executing the
/// template against fabric's own synthetic probe conversation and checking
/// whether the probe touched `tools[0].function.name`
/// (common/jinja/caps.cpp:255-256). That probe leads with a user turn, so a
/// template guarding its tool block on the conversation shape reports
/// "capable" and can still omit the block for a request shaped differently —
/// the shape-sensitivity QVAC-23251 hit.
bool jinjaRenderOmittedTools(
    const struct common_chat_templates* tmpls,
    const common_chat_templates_inputs& inputs, const std::string& prompt) {
  // The one case a scan can settle, and it is the healthy one: a tool name is
  // in the prompt and nowhere in the conversation, so the template is the only
  // thing that can have put it there. Keeps the second render off the path
  // every well-behaved tools request takes.
  if (promptNamesAnyTool(prompt, inputs.tools) &&
      !messagesNameAnyTool(inputs.messages, inputs.tools)) {
    return false;
  }
  // Everything else is decided by rendering again without the tools. Both
  // remaining shapes are unproven for the same reason — the prompt text does
  // not say who put a name there, or whether an absent name was emitted in a
  // form the scan cannot match — and the differential render answers both.
  return renderIsUnchangedWithoutTools(tmpls, inputs, prompt);
}

// Single export point for every render path (`getPrompt` and
// `renderWithoutUserTurn`). Takes ownership: every caller hands over a
// local it no longer reads, and the payload carries several strings plus
// three vectors.
PromptRenderResult exportParams(
    common_chat_params&& params, bool renderedByJinja,
    bool toolDefinitionsDropped) {
  PromptRenderResult out;
  out.prompt = params.prompt.str();
  out.thinkingForcedOpen = params.thinking_forced_open;
  out.thinkingStartTag = std::move(params.thinking_start_tag);
  out.thinkingEndTag = params.thinking_end_tags.empty()
                           ? std::string()
                           : params.thinking_end_tags.front();
  out.thinkingEndTags = std::move(params.thinking_end_tags);
  out.generationPrompt = std::move(params.generation_prompt);
  out.grammar = std::move(params.grammar);
  out.grammarLazy = params.grammar_lazy;
  out.grammarTriggers = std::move(params.grammar_triggers);
  out.preservedTokens = std::move(params.preserved_tokens);
  out.additionalStops = std::move(params.additional_stops);
  out.renderedByJinja = renderedByJinja;
  out.toolDefinitionsDropped = toolDefinitionsDropped;
  return out;
}

} // namespace

ReasoningEffortLevels loadReasoningEffortLevels(
    const common_chat_templates* tmpls, const llama_model* model) {
  const bool harmony = isHarmonyModel(model);
  const auto readLevels = [harmony](const common_chat_templates* templates) {
    const auto caps = common_chat_templates_get_caps(templates);
    const auto& reportedLevels = caps.at("reasoning_effort_levels");
    std::vector<std::string> levels;
    levels.reserve(reportedLevels.size());
    for (const auto& level : reportedLevels) {
      std::string name = level;
      // GPT-OSS renders arbitrary strings, but Harmony defines three levels.
      if (!harmony || name == "low" || name == "medium" || name == "high") {
        levels.push_back(std::move(name));
      }
    }
    return levels;
  };
  ReasoningEffortLevels levels{
      .defaultLevels = readLevels(tmpls), .toolUseLevels = std::nullopt};

  // Fabric reports tool-use caps when that template is available. If it
  // differs from the default, probe the default once at load.
  const auto toolSource = common_chat_templates_source(tmpls, "tool_use");
  if (!toolSource.empty()) {
    const auto defaultSource = common_chat_templates_source(tmpls);
    if (defaultSource != toolSource) {
      const auto defaultTemplate =
          common_chat_templates_init(model, defaultSource);
      levels.toolUseLevels = std::move(levels.defaultLevels);
      levels.defaultLevels = readLevels(defaultTemplate.get());
    }
  }
  return levels;
}

void applyReasoningEffort(
    const ReasoningEffortLevels& levels, common_chat_templates_inputs& inputs,
    const std::optional<std::string>& effort) {
  if (!effort) {
    return;
  }
  using qvac_errors::general_error::InvalidArgument;
  if (!inputs.enable_thinking) {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.reasoning_effort requires reasoning_budget != 0");
  }
  if (!inputs.use_jinja) {
    throw qvac_errors::StatusError(
        InvalidArgument, "generationParams.reasoning_effort requires Jinja");
  }
  const auto& activeLevels = !inputs.tools.empty() && levels.toolUseLevels
                                 ? *levels.toolUseLevels
                                 : levels.defaultLevels;
  if (std::ranges::find(activeLevels, *effort) == activeLevels.end()) {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.reasoning_effort is unsupported by this chat "
        "template");
  }
  inputs.chat_template_kwargs["reasoning_effort"] = common_json(*effort).dump();
}

namespace {

// Marks a render that was given the request's `json_schema`, so its grammar
// is the template's response-format grammar.
void markResponseFormat(
    PromptRenderResult& out, const common_chat_templates_inputs& inputs) {
  out.responseFormatRendered = inputs.use_jinja && !inputs.json_schema.empty();
}

} // namespace

void requireContinuableMessage(
    const std::vector<common_chat_msg>& messages, bool useJinja,
    const std::optional<ReasoningTags>& reasoningTags) {
  using qvac_errors::general_error::InvalidArgument;
  if (messages.empty() || messages.back().role != "assistant") {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.continue_final_message requires the last message "
        "to be an assistant message");
  }
  const common_chat_msg& last = messages.back();
  if (!last.tool_calls.empty()) {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.continue_final_message cannot continue a message "
        "with tool_calls");
  }
  // Only the content is continued, so an empty one leaves nothing to continue.
  const bool hasText =
      !last.content.empty() ||
      std::ranges::any_of(
          last.content_parts, [](const common_chat_msg_content_part& part) {
            return part.type == "text" && !part.text.empty();
          });
  if (!hasText) {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.continue_final_message cannot continue a message "
        "with empty content");
  }
  // The legacy renderer ignores `continue_final_message`.
  if (!useJinja) {
    throw qvac_errors::StatusError(
        InvalidArgument,
        "generationParams.continue_final_message requires Jinja");
  }
  // The render closes reasoning before the content, so an opener the content
  // leaves open ends the prompt inside a second block.
  if (reasoningTags.has_value() && !reasoningTags->open.empty()) {
    // Text parts are joined only when there are any.
    std::string joined;
    if (!last.content_parts.empty()) {
      joined = last.content;
      for (const common_chat_msg_content_part& part : last.content_parts) {
        if (part.type == "text") {
          joined += part.text;
        }
      }
    }
    const std::string_view text =
        last.content_parts.empty() ? last.content : joined;
    const size_t open = text.rfind(reasoningTags->open);
    if (open != std::string_view::npos &&
        (reasoningTags->close.empty() ||
         text.find(reasoningTags->close, open + reasoningTags->open.size()) ==
             std::string_view::npos)) {
      throw qvac_errors::StatusError(
          InvalidArgument,
          "generationParams.continue_final_message cannot continue a message "
          "whose reasoning block is not closed");
    }
  }
}

void requireNoLoadedOutputGrammar(const common_grammar& loaded) {
  if ((loaded.type == COMMON_GRAMMAR_TYPE_USER ||
       loaded.type == COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT) &&
      !loaded.grammar.empty()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "generationParams.continue_final_message cannot be combined with a "
        "grammar or json_schema set at load");
  }
}

void continueFinalMessage(common_chat_templates_inputs& inputs) {
  requireContinuableMessage(inputs.messages, inputs.use_jinja);
  inputs.continue_final_message = COMMON_CHAT_CONTINUATION_CONTENT;
}

void requireClosedReasoning(const PromptRenderResult& rendered) {
  if (rendered.thinkingForcedOpen) {
    throw ContinuationRefusal(
        qvac_errors::general_error::InvalidArgument,
        "generationParams.continue_final_message cannot continue a message "
        "whose reasoning block is not closed");
  }
}

PromptRenderResult getPrompt(
    const struct common_chat_templates* tmpls,
    struct common_chat_templates_inputs& inputs, bool forRequest) {
  const auto fallbackPriority = forRequest ? Priority::ERROR : Priority::DEBUG;
  // A template can fail either because it rejects the tool definitions or
  // because it rejects the shape of the message list (e.g. Qwen3.5 raises
  // when there is no user turn to anchor its tool block on). Retry without
  // tools to tell the two apart, and only drop to the legacy renderer —
  // which ignores tools and can disagree with the Jinja template — when the
  // template cannot render the conversation at all.
  std::string firstError;
  try {
    auto params = common_chat_templates_apply(tmpls, inputs);
    // Two ways a *successful* render still leaves the tools out. The legacy
    // (non-Jinja) renderer ignores `inputs.tools` outright. And a Jinja
    // template can render happily without them — because it references tools
    // nowhere, or because whatever guards its tool block did not hold for this
    // conversation. That second one is the silent case this flag exists to
    // expose, since nothing else in the pipeline can tell it from a
    // tools-aware render.
    const bool legacyDroppedTools = !inputs.use_jinja && !inputs.tools.empty();
    const bool jinjaOmittedTools =
        forRequest && inputs.use_jinja && !inputs.tools.empty() &&
        jinjaRenderOmittedTools(tmpls, inputs, params.prompt.str());
    const bool droppedTools = legacyDroppedTools || jinjaOmittedTools;
    if (jinjaOmittedTools) {
      QLOG_IF(
          fallbackPriority,
          "[ChatTemplateUtils] supplying the tools did not change the rendered "
          "prompt; the chat template left the definitions out and the model "
          "never saw them\n");
    }
    if (droppedTools) {
      // Keep the header's contract: callers never see a tool list the
      // rendered prompt does not carry. That is also what stops a tool
      // grammar being applied for tools the model cannot have read.
      inputs.tools.clear();
    }
    PromptRenderResult out = exportParams(
        std::move(params),
        /* renderedByJinja = */ inputs.use_jinja,
        /* toolDefinitionsDropped = */ droppedTools);
    markResponseFormat(out, inputs);
    return out;
  } catch (const std::exception& e) {
    firstError = e.what();
  } catch (...) {
    firstError = "unknown exception";
  }

  if (inputs.chat_template_kwargs.contains("reasoning_effort")) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "the chat template could not render the request with "
        "reasoning_effort: " +
            forLogMessage(firstError, K_MAX_LOG_DIAGNOSTIC));
  }

  if (!inputs.tools.empty()) {
    common_chat_templates_inputs withoutTools = inputs;
    withoutTools.tools.clear();
    try {
      auto params = common_chat_templates_apply(tmpls, withoutTools);
      QLOG_IF(
          fallbackPriority,
          string_format(
              "[ChatTemplateUtils] chat template rejected the tool "
              "definitions; rendering without tools. Error: %s\n",
              forLogMessage(firstError, K_MAX_LOG_DIAGNOSTIC).c_str()));
      inputs.tools.clear();
      PromptRenderResult out = exportParams(
          std::move(params),
          /* renderedByJinja = */ inputs.use_jinja,
          /* toolDefinitionsDropped = */ true);
      markResponseFormat(out, withoutTools);
      return out;
    } catch (...) {
      // Falls through: the template rejects this conversation with or
      // without tools, so tools were not the cause.
    }
  }

  // The legacy renderer ignores it.
  if (inputs.continue_final_message != COMMON_CHAT_CONTINUATION_NONE) {
    throw ContinuationRefusal(
        qvac_errors::general_error::InvalidArgument,
        "the chat template could not render the request with "
        "continue_final_message: " +
            forLogMessage(firstError, K_MAX_LOG_DIAGNOSTIC));
  }
  QLOG_IF(
      fallbackPriority,
      string_format(
          "[ChatTemplateUtils] chat template could not render this "
          "conversation; falling back to the legacy renderer, which ignores "
          "tools. Error: %s\n",
          forLogMessage(firstError, K_MAX_LOG_DIAGNOSTIC).c_str()));
  inputs.use_jinja = false;
  auto params = common_chat_templates_apply(tmpls, inputs);
  const bool legacyDroppedTools = !inputs.tools.empty();
  // Keep the header's contract: callers never see a tool list the rendered
  // prompt does not carry.
  inputs.tools.clear();
  return exportParams(
      std::move(params),
      /* renderedByJinja = */ false,
      /* toolDefinitionsDropped = */ legacyDroppedTools);
}

namespace {

// Placeholder user contents for `renderWithoutUserTurn`. Differing first
// characters, and leading whitespace, keep the cut in front of any token the
// template's text merges with the start of the content.
inline constexpr std::array<std::string_view, 6> PLACEHOLDER_USER_CONTENTS{
    "A", "z", "7", "?", " q", "\nq"};

// Bounds the token-safe back-off below; a cut needs a few steps at most, so
// running out means the renders never agree on a token boundary.
inline constexpr size_t MAX_CUT_BACKOFF_STEPS = 256;

bool isTokenPrefix(
    const std::vector<llama_token>& prefix,
    const std::vector<llama_token>& tokens) {
  return prefix.size() <= tokens.size() &&
         std::equal(prefix.begin(), prefix.end(), tokens.begin());
}

// Start of the UTF-8 character before byte `pos` of `text`.
size_t previousUtf8Boundary(const std::string& text, size_t pos) {
  if (pos == 0) {
    return 0;
  }
  --pos;
  while (pos > 0 && (static_cast<unsigned char>(text[pos]) & 0xC0U) == 0x80U) {
    --pos;
  }
  return pos;
}

// Whether the Jinja render of `inputs` as they are cannot be cached for a
// later request: the template raises on them, or leaves the tools out.
bool plainRenderFallsShort(
    const struct common_chat_templates* tmpls,
    const common_chat_templates_inputs& inputs) {
  try {
    const auto params = common_chat_templates_apply(tmpls, inputs);
    return !inputs.tools.empty() &&
           jinjaRenderOmittedTools(tmpls, inputs, params.prompt.str());
  } catch (...) {
    return true;
  }
}

} // namespace

bool hasUserTurn(const std::vector<common_chat_msg>& messages) {
  return std::ranges::any_of(messages, [](const common_chat_msg& message) {
    return message.role == "user" || message.role == "tool";
  });
}

std::optional<PromptRenderResult> renderWithoutUserTurn(
    const struct common_chat_templates* tmpls,
    const common_chat_templates_inputs& inputs, const Tokenizer& tokenize) {
  if (!inputs.use_jinja || hasUserTurn(inputs.messages) ||
      !plainRenderFallsShort(tmpls, inputs)) {
    return std::nullopt;
  }

  std::optional<common_chat_params> first;
  std::vector<std::string> prompts;
  prompts.reserve(PLACEHOLDER_USER_CONTENTS.size());
  try {
    for (std::string_view content : PLACEHOLDER_USER_CONTENTS) {
      common_chat_templates_inputs withUser = inputs;
      common_chat_msg placeholder;
      placeholder.role = "user";
      placeholder.content = std::string(content);
      withUser.messages.push_back(std::move(placeholder));
      withUser.add_generation_prompt = false;
      auto params = common_chat_templates_apply(tmpls, withUser);
      prompts.push_back(params.prompt.str());
      if (!first.has_value()) {
        first = std::move(params);
      }
    }
  } catch (const std::exception& e) {
    QLOG_IF(
        Priority::WARNING,
        string_format(
            "[ChatTemplateUtils] chat template cannot render this "
            "conversation with a placeholder user message either: %s\n",
            forLogMessage(e.what(), K_MAX_LOG_DIAGNOSTIC).c_str()));
    return std::nullopt;
  } catch (...) {
    return std::nullopt;
  }

  size_t cut = prompts.front().size();
  for (const std::string& prompt : prompts) {
    const auto mismatch = std::ranges::mismatch(prompts.front(), prompt);
    cut = std::min(
        cut, static_cast<size_t>(mismatch.in1 - prompts.front().begin()));
  }

  std::optional<std::string> promptWithoutTools;
  if (!inputs.tools.empty()) {
    try {
      common_chat_templates_inputs withUserNoTools = inputs;
      common_chat_msg placeholder;
      placeholder.role = "user";
      placeholder.content = std::string(PLACEHOLDER_USER_CONTENTS.front());
      withUserNoTools.messages.push_back(std::move(placeholder));
      withUserNoTools.add_generation_prompt = false;
      withUserNoTools.tools.clear();
      promptWithoutTools =
          common_chat_templates_apply(tmpls, withUserNoTools).prompt.str();
    } catch (...) {
      QLOG_IF(
          Priority::WARNING,
          "[ChatTemplateUtils] cannot verify the tools prefix; using the "
          "plain render\n");
      return std::nullopt;
    }
  }

  std::vector<std::vector<llama_token>> variantTokens;
  variantTokens.reserve(prompts.size());
  for (const std::string& prompt : prompts) {
    variantTokens.push_back(tokenize(prompt));
  }
  for (size_t step = 0; cut > 0 && step < MAX_CUT_BACKOFF_STEPS; ++step) {
    const std::vector<llama_token> cutTokens =
        tokenize(prompts.front().substr(0, cut));
    const bool tokenSafe =
        !cutTokens.empty() &&
        std::ranges::all_of(variantTokens, [&](const auto& tokens) {
          return isTokenPrefix(cutTokens, tokens);
        });
    if (tokenSafe) {
      // Check the final cut: back-off must not remove tools, and removing
      // tools must leave the user content and everything after it unchanged.
      if (promptWithoutTools.has_value() &&
          (promptWithoutTools->compare(0, cut, prompts.front(), 0, cut) == 0 ||
           !promptWithoutTools->ends_with(
               std::string_view(prompts.front()).substr(cut)))) {
        QLOG_IF(
            Priority::WARNING,
            "[ChatTemplateUtils] tools do not fit in the cached prefix; "
            "using the plain render\n");
        return std::nullopt;
      }
      PromptRenderResult out = exportParams(
          std::move(*first),
          /* renderedByJinja = */ true,
          /* toolDefinitionsDropped = */ false);
      out.prompt = prompts.front().substr(0, cut);
      out.generationPrompt.clear();
      out.thinkingForcedOpen = false;
      QLOG_IF(
          Priority::INFO,
          string_format(
              "[ChatTemplateUtils] chat template needs a user message to "
              "render this conversation; rendered with a placeholder and kept "
              "the %zu tokens in front of it\n",
              cutTokens.size()));
      return out;
    }
    cut = previousUtf8Boundary(prompts.front(), cut);
  }
  QLOG_IF(
      Priority::WARNING,
      "[ChatTemplateUtils] placeholder renders share no token-safe prefix; "
      "using the plain render\n");
  return std::nullopt;
}

namespace {

void applyReasoningBudget(
    common_params_sampling& next, const common_params& params,
    const Tokenizer& tokenize, const std::string& thinkingStartTag,
    const std::vector<std::string>& thinkingEndTags,
    const std::string& generationPrompt) {
  // The token cap is what `reasoning_budget` controls; -1 means unlimited.
  next.reasoning_budget_tokens =
      params.reasoning_budget > 0 ? params.reasoning_budget : -1;
  next.reasoning_budget_start.clear();
  next.reasoning_budget_end.clear();
  next.reasoning_budget_forced.clear();
  next.generation_prompt.clear();

  // The tag vectors are populated whenever reasoning markers are known at
  // all, *regardless* of the cap — llama-server does the same
  // (tools/server/server-common.cpp). "Known at all" is the caller's
  // `selectReasoningBudgetTags` result, which is template-first with a
  // model-family fallback, not the template alone: fabric only builds the
  // reasoning-budget sampler when these are non-empty, and that sampler is
  // also what keeps a lazy tool grammar from arming inside the reasoning
  // block: without it, `grammar_should_apply` returns true unconditionally
  // and a `<tool_call>` written inside `<think>` would trigger tool-call
  // syntax mid-reasoning. With an unlimited cap and no lazy grammar fabric
  // still builds nothing, so this costs only the tokenization.
  //
  // `generation_prompt` doubles as the grammar-prefill input, and fabric feeds
  // it to any eager prefill-needing grammar (common/sampling.cpp). An
  // OUTPUT_FORMAT grammar built from json_schema_to_grammar starts at a JSON
  // value, and a USER grammar starts wherever the caller says, so prefilling
  // an assistant header into either makes common_sampler_init throw.
  //
  // So it is set only when the grammar this request will carry can accept it:
  // NONE (where `common_grammar_needs_prefill` is false and the value is
  // inert) or TOOL_CALLS (which is rendered from a template that emitted this
  // very prefix). Without the type check, a model loaded with a positive
  // `reasoning_budget` — a load-time config key — failed *every* json_schema
  // request against a thinking template for as long as it stayed loaded.
  const bool grammarAcceptsPrefill =
      next.grammar.type == COMMON_GRAMMAR_TYPE_NONE ||
      next.grammar.type == COMMON_GRAMMAR_TYPE_TOOL_CALLS;
  if (tokenize && !thinkingEndTags.empty() &&
      !thinkingEndTags.front().empty()) {
    if (params.reasoning_budget > 0 && grammarAcceptsPrefill) {
      next.generation_prompt = generationPrompt;
    }
    if (!thinkingStartTag.empty()) {
      next.reasoning_budget_start = tokenize(thinkingStartTag);
    }

    next.reasoning_budget_end.reserve(thinkingEndTags.size());
    for (const std::string& thinkingEndTag : thinkingEndTags) {
      if (!thinkingEndTag.empty()) {
        next.reasoning_budget_end.emplace_back(tokenize(thinkingEndTag));
      }
    }
    next.reasoning_budget_forced = tokenize(
        params.sampling.reasoning_budget_message + thinkingEndTags.front());
  }
}

bool sameTriggers(
    const std::vector<common_grammar_trigger>& a,
    const std::vector<common_grammar_trigger>& b) {
  return std::ranges::equal(
      a,
      b,
      [](const common_grammar_trigger& x, const common_grammar_trigger& y) {
        return x.type == y.type && x.value == y.value && x.token == y.token;
      });
}

bool samplingChanged(
    const common_params_sampling& before, const common_params_sampling& next) {
  return before.reasoning_budget_tokens != next.reasoning_budget_tokens ||
         before.reasoning_budget_start != next.reasoning_budget_start ||
         before.reasoning_budget_end != next.reasoning_budget_end ||
         before.reasoning_budget_forced != next.reasoning_budget_forced ||
         before.generation_prompt != next.generation_prompt ||
         before.grammar.type != next.grammar.type ||
         before.grammar.grammar != next.grammar.grammar ||
         before.grammar_lazy != next.grammar_lazy ||
         !sameTriggers(before.grammar_triggers, next.grammar_triggers) ||
         before.preserved_tokens != next.preserved_tokens;
}

// Mirrors tools/server/server-schema.cpp: preserved tokens keep only strings
// that tokenize to a single id; a WORD trigger that tokenizes to a single id
// is promoted to a TOKEN trigger. Returns false when the resulting grammar
// would be rejected by common_sampler_init (lazy with no triggers).
bool applyToolGrammar(
    common_params_sampling& next, const Tokenizer& tokenize,
    const PromptRenderResult& rendered) {
  std::set<llama_token> preserved =
      preservedTokenIds(tokenize, rendered.preservedTokens);

  std::vector<common_grammar_trigger> triggers;
  triggers.reserve(rendered.grammarTriggers.size());
  for (const common_grammar_trigger& trigger : rendered.grammarTriggers) {
    if (trigger.type != COMMON_GRAMMAR_TRIGGER_TYPE_WORD) {
      triggers.push_back(trigger);
      continue;
    }
    const auto ids = tokenize(trigger.value);
    if (ids.size() == 1) {
      if (!preserved.contains(ids[0])) {
        QLOG_IF(
            Priority::ERROR,
            string_format(
                "[ChatTemplateUtils] tool grammar trigger word is not a "
                "preserved token; not applying the tool grammar: %s\n",
                forLogMessage(trigger.value).c_str()));
        return false;
      }
      common_grammar_trigger promoted;
      promoted.type = COMMON_GRAMMAR_TRIGGER_TYPE_TOKEN;
      promoted.value = trigger.value;
      promoted.token = ids[0];
      triggers.push_back(std::move(promoted));
    } else {
      triggers.push_back(trigger);
    }
  }

  if (rendered.grammarLazy && triggers.empty()) {
    QLOG_IF(
        Priority::ERROR,
        "[ChatTemplateUtils] template produced a lazy tool grammar with no "
        "triggers; not applying the tool grammar\n");
    return false;
  }

  next.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, rendered.grammar);
  next.grammar_lazy = rendered.grammarLazy;
  next.grammar_triggers = std::move(triggers);
  next.preserved_tokens = std::move(preserved);
  // The grammar sampler must skip the assistant prefix already in the prompt.
  next.generation_prompt = rendered.generationPrompt;
  return true;
}

} // namespace

namespace {

/// Two ways a declared name cannot be used to select its own tool, both
/// rejected at declaration time so the invariant holds that every accepted
/// definition can be named.
///
/// `auto`, `none` and `required` are the `tool_choice` mode words, matched by
/// `resolveToolChoiceCore` before it ever looks a function up: such a tool
/// would be advertised in the prompt and yet unselectable, with `none`
/// silently disabling tools rather than choosing one and `required` meaning
/// "any tool".
///
/// An empty name is unselectable for the same reason from both directions —
/// the JS layer rejects `tool_choice: ""` outright, and natively an empty
/// choice is read as `auto` — and it would also give the tool the bare
/// `"tool-"` grammar rule. Note two empty names already collide under the
/// fold below; only a single one reached here.
void rejectUnselectableToolName(const std::string& name) {
  if (name.empty()) {
    throw qvac_errors::StatusError(
        errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "prompt declares a tool with an empty name, which could never be "
        "selected by generationParams.tool_choice");
  }
  if (name != "auto" && name != "none" && name != "required") {
    return;
  }
  throw qvac_errors::StatusError(
      errors::ADDON_ID,
      qvac_errors::general_error::toString(
          qvac_errors::general_error::InvalidArgument),
      string_format(
          "prompt declares a tool named %s, which is reserved as a "
          "generationParams.tool_choice mode and so could never be selected "
          "by name",
          forLogMessage(name).c_str()));
}

/// Four conditions are rejected outright, because each one makes a tool the
/// caller declared unreachable or ambiguous:
///  - two tools sharing a name: `tool_choice: "<name>"` cannot say which, and
///    the template gets two blocks the model cannot tell apart;
///  - a name equal to one of the `tool_choice` mode words, and an empty name:
///    both are matched by `resolveToolChoiceCore` before the function lookup,
///    so neither tool can ever be selected by name (see
///    `rejectUnselectableToolName`);
///  - two names that fold to the same grammar rule, which lets one shadow the
///    other while both stay advertised in the prompt.
///
/// One condition remains a warning: a name outside `[A-Za-z0-9_.-]` that does
/// *not* collide with another tool. Exotic characters alone are harmless — the
/// fold below turns them into a rule name that is still unique — so the
/// warning exists only to explain the collision if a second such name arrives.
void validateToolNames(const std::vector<common_chat_tool>& tools) {
  std::set<std::string> seen;
  // Names folded the way fabric's rule-name sanitiser folds them, to catch two
  // tools that are distinct here but collapse to one grammar rule. Maps each
  // folded form back to the first raw name that produced it, for the error.
  std::map<std::string, std::string> folded;
  for (const common_chat_tool& tool : tools) {
    if (!seen.insert(tool.name).second) {
      throw qvac_errors::StatusError(
          errors::ADDON_ID,
          qvac_errors::general_error::toString(
              qvac_errors::general_error::InvalidArgument),
          string_format(
              "prompt declares two tools named %s",
              forLogMessage(tool.name).c_str()));
    }
    rejectUnselectableToolName(tool.name);
    // Mirrors fabric's `rule_name()` (common/peg-parser.cpp), which is
    // `std::regex_replace(name, "[^a-zA-Z0-9-]+", "-")`: every byte outside
    // `[A-Za-z0-9-]` folds to '-', and a *run* of them collapses to a single
    // '-'. An explicit ASCII range rather than `std::isalnum`, which is
    // locale-dependent and can accept bytes >= 0x80 that the regex rejects.
    // Getting this wrong in either direction produces a false negative: an
    // earlier version treated '_' and '.' as safe and so missed `get_weather`
    // vs `get-weather`, the most plausible real collision.
    const auto isRuleSafe = [](char c) {
      return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
             (c >= '0' && c <= '9') || c == '-';
    };
    std::string foldedName;
    foldedName.reserve(tool.name.size());
    bool plain = true;
    bool lastWasFolded = false;
    for (const char c : tool.name) {
      const bool safe = isRuleSafe(c);
      // '_' and '.' fold in fabric but are conventional in tool names, so they
      // do not trip the "exotic characters" warning below.
      plain = plain && (safe || c == '_' || c == '.');
      if (safe) {
        foldedName += c;
        lastWasFolded = false;
      } else if (!lastWasFolded) {
        foldedName += '-';
        lastWasFolded = true;
      }
    }
    if (!plain) {
      QLOG_IF(
          Priority::WARNING,
          string_format(
              "[ChatTemplateUtils] tool name %s contains characters outside "
              "[A-Za-z0-9_.-]; its grammar rule name may collide with another "
              "tool's\n",
              forLogMessage(tool.name).c_str()));
    }
    // A rejection, not a warning, because the fold above is byte-exact rather
    // than a guess: fabric's `rule_name()` (common/peg-parser.cpp:1036) is
    // `std::regex_replace(name, "[^a-zA-Z0-9-]+", "-")`, and the loop above
    // reproduces it character for character. Every fabric handler that builds
    // a tool grammar names its rules `"tool-" + name` (chat.cpp:1071, 1227,
    // 1402, 1557, 1661, 1801) and registers them through
    // `common_peg_parser_builder::rule`, which stores `rules_[clean_name]` and
    // returns a `ref` resolved by name — so two folded-identical names leave
    // both refs pointing at the last rule registered. Under `auto` or
    // `required` both tools stay advertised in the prompt while only one
    // argument schema constrains decoding, and the caller sees a well-formed
    // call against the wrong schema with nothing in the response to say so. A
    // log line the API caller never reads is not a proportionate answer to
    // that.
    const auto collision = folded.emplace(foldedName, tool.name);
    if (!collision.second) {
      throw qvac_errors::StatusError(
          errors::ADDON_ID,
          qvac_errors::general_error::toString(
              qvac_errors::general_error::InvalidArgument),
          string_format(
              "prompt declares tools %s and %s, whose names fold to the same "
              "grammar rule (%s); one would shadow the other while both stay "
              "advertised in the prompt",
              forLogMessage(collision.first->second).c_str(),
              forLogMessage(tool.name).c_str(),
              forLogMessage(foldedName).c_str()));
    }
  }
}

} // namespace

namespace {

/// Every validity rule for `tool_choice`, with no copy of the tool list.
/// `namedIndex` is set only when the choice names one declared function.
struct ToolChoiceCore {
  common_chat_tool_choice choice = COMMON_CHAT_TOOL_CHOICE_AUTO;
  std::optional<size_t> namedIndex;
};

ToolChoiceCore resolveToolChoiceCore(
    const std::optional<std::string>& rawToolChoice,
    const std::vector<common_chat_tool>& tools) {
  // Runs on every path deliberately, which means twice per single-prompt
  // request (once from `validateToolChoice` before the KV-invalidating try,
  // once from `resolveToolChoice` at render time) and once on the batch path,
  // which never calls `validateToolChoice`. Validating twice costs two small
  // container allocations per request and duplicates any warning; validating
  // only in `validateToolChoice` would leave the batch path unchecked, which is
  // the worse trade.
  validateToolNames(tools);
  ToolChoiceCore core;
  if (!rawToolChoice || rawToolChoice->empty() || *rawToolChoice == "auto") {
    return core;
  }
  const std::string& raw = *rawToolChoice;
  if (raw == "none" || raw == "required") {
    // Set directly rather than through common_chat_tool_choice_parse_oaicompat,
    // whose signature differs between the Fabric the native build links and
    // the one web/source-lock.json pins for the browser build.
    core.choice = raw == "none" ? COMMON_CHAT_TOOL_CHOICE_NONE
                                : COMMON_CHAT_TOOL_CHOICE_REQUIRED;
    if (core.choice == COMMON_CHAT_TOOL_CHOICE_REQUIRED && tools.empty()) {
      throw qvac_errors::StatusError(
          errors::ADDON_ID,
          qvac_errors::general_error::toString(
              qvac_errors::general_error::InvalidArgument),
          "generationParams.tool_choice is \"required\" but the prompt "
          "declares no tools");
    }
    return core;
  }
  // Anything else names one declared function.
  const auto it = std::ranges::find_if(
      tools, [&](const common_chat_tool& t) { return t.name == raw; });
  if (it == tools.end()) {
    throw qvac_errors::StatusError(
        errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        string_format(
            "generationParams.tool_choice names an undeclared function: %s",
            forLogMessage(raw).c_str()));
  }
  core.choice = COMMON_CHAT_TOOL_CHOICE_REQUIRED;
  core.namedIndex = static_cast<size_t>(std::distance(tools.begin(), it));
  return core;
}

} // namespace

void validateToolChoice(
    const std::optional<std::string>& rawToolChoice,
    const std::vector<common_chat_tool>& tools) {
  (void)resolveToolChoiceCore(rawToolChoice, tools);
}

ResolvedToolChoice resolveToolChoice(
    const std::optional<std::string>& rawToolChoice,
    const std::vector<common_chat_tool>& tools) {
  const ToolChoiceCore core = resolveToolChoiceCore(rawToolChoice, tools);
  ResolvedToolChoice resolved;
  resolved.choice = core.choice;
  if (core.namedIndex) {
    resolved.tools = {tools[*core.namedIndex]};
  } else {
    resolved.tools = tools;
  }
  return resolved;
}

void requireToolChoiceHonoured(
    common_chat_tool_choice choice, bool toolDefinitionsDropped,
    bool toolGrammarApplied, const char* logTag) {
  // Only REQUIRED is a demand. "auto" tolerates a prose answer by definition,
  // and "none" asked for no constraint, so neither can be violated here.
  if (choice != COMMON_CHAT_TOOL_CHOICE_REQUIRED) {
    return;
  }
  if (toolDefinitionsDropped) {
    throw qvac_errors::StatusError(
        errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        string_format(
            "%s generationParams.tool_choice demanded a tool call, but the "
            "chat template did not render the tool definitions",
            logTag));
  }
  if (!toolGrammarApplied) {
    throw qvac_errors::StatusError(
        errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        string_format(
            "%s generationParams.tool_choice demanded a tool call, but no "
            "tool-call grammar could be applied to constrain it",
            logTag));
  }
}

size_t countRenderedChatTokens(
    const struct common_chat_templates* tmpls,
    const std::vector<common_chat_msg>& messages,
    const std::vector<common_chat_tool>& tools, bool useJinja,
    bool enableThinking, const Tokenizer& tokenize) {
  common_chat_templates_inputs inputs;
  inputs.use_jinja = useJinja;
  inputs.enable_thinking = enableThinking;
  inputs.messages = messages;
  inputs.add_generation_prompt =
      !messages.empty() &&
      (messages.back().role == "user" || messages.back().role == "tool");
  ResolvedToolChoice toolChoice = resolveToolChoice(std::nullopt, tools);
  if (!toolChoice.tools.empty()) {
    inputs.tools = std::move(toolChoice.tools);
    inputs.tool_choice = toolChoice.choice;
  }
  return tokenize(getPrompt(tmpls, inputs, /* forRequest = */ false).prompt)
      .size();
}

bool configureTemplateDerivedSampling(
    common_params& params, const Tokenizer& tokenize,
    const PromptRenderResult& rendered, bool toolsRequested,
    const std::optional<ReasoningTags>& fallbackReasoningTags) {
  common_params_sampling next = params.sampling;
  // Not `rendered.thinkingStartTag` / `rendered.thinkingEndTags` directly:
  // those are the template's markers alone, while the reasoning detector
  // falls back to the model-family table. See `selectReasoningBudgetTags`.
  const ReasoningBudgetTags budgetTags = selectReasoningBudgetTags(
      rendered.thinkingStartTag,
      rendered.thinkingEndTag,
      rendered.thinkingEndTags,
      fallbackReasoningTags);
  applyReasoningBudget(
      next,
      params,
      tokenize,
      budgetTags.startTag,
      budgetTags.endTags,
      rendered.generationPrompt);

  // Only a TOOL_CALLS grammar is ours to clear. A USER or OUTPUT_FORMAT
  // grammar was set by load-time config or per-request generationParams and
  // must survive a tools-free request untouched.
  if (next.grammar.type == COMMON_GRAMMAR_TYPE_TOOL_CALLS) {
    next.grammar = {};
  }
  // The companion fields, however, are cleared unconditionally. There are two
  // writers — this function and `applyGenerationOverridesToSampling`, which
  // clears them when it installs a USER / OUTPUT_FORMAT grammar — and both own
  // them per request, so whatever is in them belongs to an earlier request's
  // grammar either way. Leaving them behind would attach a stale
  // `grammar_lazy` and its `<tool_call>` trigger to a USER / OUTPUT_FORMAT
  // grammar installed later, making the caller's grammar lazy on a trigger it
  // can never emit — i.e. silently unenforced. A third writer would need the
  // same per-request ownership to stay safe.
  next.grammar_lazy = false;
  next.grammar_triggers.clear();
  next.preserved_tokens.clear();

  // The template built the response-format grammar for the request's
  // json_schema (see `isInklingTemplate`): it replaces the bare
  // OUTPUT_FORMAT grammar `applyGenerationOverridesToSampling` installed, so
  // the answer may open its block before the JSON. Eager only: a lazy
  // response-format grammar would leave the schema unenforced.
  if (rendered.responseFormatRendered && rendered.renderedByJinja &&
      !rendered.grammar.empty() && !rendered.grammarLazy &&
      next.grammar.type == COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT) {
    next.grammar =
        common_grammar(COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, rendered.grammar);
    next.preserved_tokens =
        preservedTokenIds(tokenize, rendered.preservedTokens);
    // The grammar sampler must skip the assistant prefix already in the prompt.
    next.generation_prompt = rendered.generationPrompt;
  }

  bool toolGrammarApplied = false;
  if (toolsRequested && rendered.renderedByJinja && !rendered.grammar.empty() &&
      tokenize) {
    if (next.grammar.type == COMMON_GRAMMAR_TYPE_USER ||
        next.grammar.type == COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT) {
      QLOG_IF(
          Priority::WARNING,
          "[ChatTemplateUtils] a user grammar or json_schema is active; the "
          "template's tool-call grammar is not applied\n");
    } else {
      toolGrammarApplied = applyToolGrammar(next, tokenize, rendered);
    }
  }

  // A tool grammar is stateful: the previous request may have driven it to
  // its terminal state, and common_sampler_reset() rewinds only the sampler
  // chain, never the grammar. So an applied tool grammar always needs a fresh
  // sampler, even when the grammar text is identical to the last request's.
  //
  // The reasoning-budget sampler needs the same treatment, for a narrower but
  // real case. `common_sampler::reset()` clears `prev` and the chain and
  // nothing else (common/sampling.cpp:124-128), so an `rbudget` left in
  // REASONING_BUDGET_DONE by a request that exhausted its cap survives into
  // the next one, and an identical render is `samplingChanged`-false.
  //
  // That is harmless when the model emits its own reasoning opener: DONE
  // re-arms on a sampled start tag and resets `remaining` to the full budget
  // (common/reasoning-budget.cpp:146-160), which is how the Qwen3 family
  // behaves. It is not harmless when the *template* force-opens the channel
  // (a DeepSeek-R1-style prompt ending in `<think>`): then no start tag is
  // ever sampled, the matcher is armed only by the prefill feed inside
  // `common_sampler_init` (sampling.cpp:319-322), and without a rebuild the
  // second request's cap goes unenforced for as long as the model stays
  // loaded. Forced unconditionally rather than gated on a force-open
  // predicate, because the cost is one `common_sampler_init` on a request
  // that already asked for a reasoning cap — the same trade the tool-grammar
  // term above already makes.
  const bool statefulSamplerApplied =
      toolGrammarApplied || reasoningBudgetSamplerBuilt(next);
  const bool changed =
      statefulSamplerApplied || samplingChanged(params.sampling, next);
  if (changed) {
    params.sampling = std::move(next);
  }
  return changed;
}

std::set<llama_token> preservedTokenIds(
    const Tokenizer& tokenize, const std::vector<std::string>& texts) {
  std::set<llama_token> preserved;
  if (!tokenize) {
    return preserved;
  }
  for (const std::string& text : texts) {
    const auto ids = tokenize(text);
    if (ids.size() == 1) {
      preserved.insert(ids[0]);
    }
  }
  return preserved;
}

bool rendersTokenAsText(
    bool special, const std::set<llama_token>& preserved,
    const llama_vocab* vocab, llama_token token) {
  // llama-server also renders a preserved end-of-generation token and strips
  // it with its chat parser; the addon passes the text through unparsed.
  return special ||
         (preserved.contains(token) && !llama_vocab_is_eog(vocab, token));
}

size_t generationPromptTailLength(
    llama_context* lctx, const std::string& generationPrompt,
    const std::vector<llama_token>& promptTokens) {
  if (lctx == nullptr || generationPrompt.empty()) {
    return 0;
  }
  // Templates open the generation prompt with a special token, which never
  // merges with the text before it, so tokenizing it alone reproduces the
  // prompt's own tail.
  const std::vector<llama_token> tail =
      common_tokenize(lctx, generationPrompt, false, true);
  if (tail.empty() || tail.size() >= promptTokens.size() ||
      !std::equal(tail.rbegin(), tail.rend(), promptTokens.rbegin())) {
    return 0;
  }
  return tail.size();
}

std::string getThinkingForcedOpenText(
    const std::string& generationPrompt, const std::string& thinkingStartTag) {
  if (thinkingStartTag.empty()) {
    return {};
  }
  const auto start = generationPrompt.rfind(thinkingStartTag);
  if (start == std::string::npos) {
    return thinkingStartTag;
  }
  return generationPrompt.substr(start);
}

std::optional<ReasoningTags> historyReasoningTags(
    const common_chat_templates* tmpls, const ::llama_model* model,
    bool useJinja) {
  const std::optional<ReasoningTags> fallback =
      selectReasoningTagsForModel(model);
  if (tmpls == nullptr || !useJinja) {
    return fallback;
  }
  common_chat_templates_inputs probe;
  probe.use_jinja = true;
  probe.add_generation_prompt = true;
  probe.enable_thinking = true;
  common_chat_msg user;
  user.role = "user";
  user.content = "Hi";
  probe.messages = {user};
  PromptRenderResult rendered;
  try {
    rendered = getPrompt(tmpls, probe);
  } catch (const std::exception&) {
    return fallback;
  }
  const auto trim = [](const std::string& text) {
    constexpr const char* whitespace = " \t\r\n";
    const size_t first = text.find_first_not_of(whitespace);
    return first == std::string::npos
               ? std::string()
               : text.substr(
                     first, text.find_last_not_of(whitespace) - first + 1);
  };
  const std::string open = trim(rendered.thinkingStartTag);
  // Harmony (gpt-oss) answers are channels, not a block then the answer:
  // cutting the analysis channel would leave the final channel's header
  // in front of the answer. Left whole until it has a Harmony parser.
  if (isHarmonyModel(model) || open.starts_with("<|channel|>")) {
    return std::nullopt;
  }
  // A close tag the template also ends ordinary messages with (Inkling's
  // `<|end_message|>`) does not mark where reasoning stops: cutting at it
  // would move an answer into the reasoning. Left whole, as Harmony is. Only
  // a close after the probe's user text and before the generation prompt
  // counts: a default system prompt may name the tag pair (SmolLM3), and a
  // generation prompt may close an empty thinking block.
  const std::string close = trim(rendered.thinkingEndTag);
  const std::string_view prompt(rendered.prompt);
  const std::string_view body =
      prompt.ends_with(rendered.generationPrompt)
          ? prompt.substr(0, prompt.size() - rendered.generationPrompt.size())
          : prompt;
  if (const size_t userAt = body.rfind(user.content);
      !close.empty() && userAt != std::string_view::npos &&
      body.find(close, userAt + user.content.size()) !=
          std::string_view::npos) {
    return std::nullopt;
  }
  return selectReasoningTagSource(open, close, fallback);
}

} // namespace utils
} // namespace qvac_lib_inference_addon_llama
