#pragma once

#include <functional>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include <inference-addon-cpp/Errors.hpp>

#include "ReasoningUtils.hpp"
#include "common/chat.h"
#include "common/common.h"

// Forward declaration from llama.h
struct llama_model;
struct llama_context;

namespace qvac_lib_inference_addon_llama {
namespace utils {

bool isHarmonyModel(const ::llama_model* model);
bool isGemma4Model(const ::llama_model* model);
llama_token getHarmonyCallToken(::llama_context* lctx);
std::optional<std::string> getModelArchitecture(const ::llama_model* model);

// Reasoning channel markers for the model family, or std::nullopt
// when the family has no recognised channel. Extend the table here
// to add support for new families.
std::optional<ReasoningTags>
selectReasoningTagsForModel(const ::llama_model* model);

// Architecture-only variant. Covers families identifiable from
// `general.architecture` alone (Qwen3-family: `qwen3`, `qwen35`,
// `qwen35moe`, and DeepSeek V4: `deepseek4`). Gemma 4 needs basename
// and is resolved in `selectReasoningTagsForModel`.
std::optional<ReasoningTags> selectReasoningTagsForArchitecture(
    const std::optional<std::string>& architecture);

/**
 * @brief Selects reasoning detection tags by preferring chat-template-derived
 * values over the model-family fallback.
 *
 * Returns `{templateThinkingStartTag, templateThinkingEndTag}` when both
 * template tags are non-empty. Otherwise returns `fallbackTags`, which may
 * itself be `std::nullopt` when the model family has no recognised
 * reasoning channel.
 *
 * Single source of truth for the "template-first, family-fallback" policy
 * used by reasoning-channel detection. Pure
 * function with no runtime dependencies, so it is unit-testable in
 * isolation.
 */
std::optional<ReasoningTags> selectReasoningTagSource(
    const std::string& templateThinkingStartTag,
    const std::string& templateThinkingEndTag,
    const std::optional<ReasoningTags>& fallbackTags);

/// The reasoning markers the reasoning-budget sampler is built from.
struct ReasoningBudgetTags {
  std::string startTag;
  std::vector<std::string> endTags;
};

/**
 * @brief Picks the markers `applyReasoningBudget` tokenizes, mirroring
 * `selectReasoningTagSource`'s decision exactly.
 *
 * The two must agree. The reasoning *detector* has always been
 * template-first with a model-family fallback, while the reasoning *budget*
 * read the template's markers alone — so on a model whose family is in the
 * table but whose active chat template exposes no thinking tags, the detector
 * tracked the reasoning block while the budget tokenized nothing.
 * qvac-fabric then builds no reasoning-budget sampler at all
 * (`common/sampling.cpp`, which requires both marker lists non-empty), and
 * `grammar_should_apply` returns true unconditionally — so a lazy tool grammar
 * is armed *inside* the reasoning block, which is precisely what the budget
 * sampler exists to prevent.
 *
 * The template branch keeps the full `templateEndTags` list, which the
 * single-marker fallback cannot express.
 */
[[nodiscard]] ReasoningBudgetTags selectReasoningBudgetTags(
    const std::string& templateThinkingStartTag,
    const std::string& templateThinkingEndTag,
    const std::vector<std::string>& templateThinkingEndTags,
    const std::optional<ReasoningTags>& fallbackTags);

/**
 * @brief True when `common_sampler_init` will build a reasoning-budget
 * sampler for these params.
 *
 * Mirrors qvac-fabric's own condition in `common/sampling.cpp`; there is no
 * public accessor for it, and `grammar_should_apply` returns true when the
 * budget sampler is absent.
 */
[[nodiscard]] bool
reasoningBudgetSamplerBuilt(const common_params_sampling& sampling);

/**
 * @brief Returns true when `architecture` is in the Qwen3 reasoning
 * family (`qwen3`, `qwen3moe`, `qwen35`, `qwen35moe`).
 *
 * Selects the family's `<think>` / `</think>` reasoning markers. Empty /
 * unknown architectures return false.
 */
bool isQwen3ReasoningFamilyArchitecture(std::string_view architecture);

/**
 * @brief Returns true when `architecture` is DeepSeek V4 (`deepseek4`).
 *
 * DeepSeek V4 requires the same full-state request rollback and cache
 * checkpoint lifecycle as hybrid Qwen3.5.
 */
bool isDeepSeekV4Architecture(std::string_view architecture);

/**
 * @brief Returns true when the GGUF metadata basename identifies a MedPsy
 * model. Exposed for unit testing without requiring a real ::llama_model.
 *
 * Comparison is case-insensitive against the literal "MedPsy"; an empty
 * basename returns false (callers should pass `value_or("")` from the
 * upstream `std::optional<std::string>` metadata accessor).
 */
bool isMedPsyBasename(std::string_view basename);

/**
 * @brief Returns true when `basename` (case-insensitive) contains a
 * Gemma 4 marker substring. Exposed for unit testing without requiring
 * a real ::llama_model.
 */
bool isGemma4Basename(std::string_view basename);

/**
 * @brief Whether the template is Inkling 1 or 2, so a per-request
 * `json_schema` is handed to the render.
 *
 * Inkling writes every answer as `<|message_model|><|content_text|>` ...
 * `<|end_message|>`. A bare JSON grammar active from the first generated
 * token forces `{` before that opener, and the string fields fill with junk.
 * fabric's Inkling handler builds the response-format grammar inside the text
 * block, so the addon takes that grammar instead. With thinking off it admits
 * no thinking block, since the templates ask for thinking whatever
 * `enable_thinking` says.
 *
 * Matches the way fabric's `is_inkling_template` selects that handler. Every
 * other template keeps the bare OUTPUT_FORMAT grammar: several of fabric's
 * other response-format handlers change the reply's shape (a fenced block,
 * a reasoning prefix), which would change what callers receive.
 */
[[nodiscard]] bool isInklingTemplate(const struct common_chat_templates* tmpls);

/**
 * @brief Everything a chat-template render produces besides the prompt text.
 *
 * Filled in one place for every render path (Jinja success, tools-stripped
 * retry, legacy fallback) so a field cannot be exported on one path and
 * silently left default on another.
 */
struct PromptRenderResult {
  std::string prompt;

  // Reasoning-channel metadata.
  bool thinkingForcedOpen = false;
  std::string thinkingStartTag;
  /// First entry of `thinkingEndTags`, or empty. Used for forced-close text.
  std::string thinkingEndTag;
  std::vector<std::string> thinkingEndTags;
  /// Assistant generation prompt already appended to `prompt`.
  std::string generationPrompt;

  // Tool-calling sampler machinery computed by the template. `grammar` is
  // untyped here; `configureTemplateDerivedSampling` tags it TOOL_CALLS only
  // when `renderedByJinja` is true.
  std::string grammar;
  bool grammarLazy = false;
  std::vector<common_grammar_trigger> grammarTriggers;
  std::vector<std::string> preservedTokens;
  std::vector<std::string> additionalStops;

  /// False when the legacy (non-Jinja) renderer produced this result. The
  /// legacy renderer echoes the caller's own grammar into `grammar`, which
  /// must never be treated as a tool grammar.
  bool renderedByJinja = true;

  /// True when this render provably left the tool definitions out: either the
  /// template raised on them and the tools-stripped retry produced the
  /// prompt, or rendering the same inputs without the tools produced a
  /// byte-identical prompt.
  ///
  /// Read it in one direction only. `true` is a proof of omission and never a
  /// guess: it also clears `inputs.tools`, which is what gates the tool
  /// grammar downstream, so a false positive would disarm a legitimate tools
  /// request. `false` is *not* a promise that the model saw every definition
  /// — a template that renders one of three tools changes the render and so
  /// reports no drop. Closing that residual needs the renderer to report what
  /// it consumed, which fabric does not currently expose.
  bool toolDefinitionsDropped = false;

  /// True when the Jinja render was given the request's `json_schema`, so
  /// `grammar` is the template's response-format grammar rather than a tool
  /// grammar. `configureTemplateDerivedSampling` then installs it in place of
  /// the bare OUTPUT_FORMAT grammar.
  bool responseFormatRendered = false;
};

struct ReasoningEffortLevels {
  std::vector<std::string> defaultLevels;
  std::optional<std::vector<std::string>> toolUseLevels;
};

ReasoningEffortLevels loadReasoningEffortLevels(
    const common_chat_templates* tmpls, const llama_model* model);

void applyReasoningEffort(
    const ReasoningEffortLevels& levels, common_chat_templates_inputs& inputs,
    const std::optional<std::string>& effort);

/// A `continue_final_message` refusal raised while rendering, before the KV
/// state or the cache is touched, so a caller may keep that state.
class ContinuationRefusal : public qvac_errors::StatusError {
public:
  using qvac_errors::StatusError::StatusError;
};

/// Refuses a `continue_final_message` request whose trailing message cannot be
/// continued: not an assistant message, with `tool_calls`, with no text, on
/// the legacy renderer, or, given the template's @p reasoningTags, with a
/// reasoning block it opens and does not close.
void requireContinuableMessage(
    const std::vector<common_chat_msg>& messages, bool useJinja,
    const std::optional<ReasoningTags>& reasoningTags = std::nullopt);

/// Refuses a continuation under a grammar the model was loaded with: that
/// grammar is never given the kept text, so it would restart at the first
/// generated token.
void requireNoLoadedOutputGrammar(const common_grammar& loaded);

/// Has the render leave the trailing assistant message open after its
/// content, as llama-server's assistant prefill does.
void continueFinalMessage(common_chat_templates_inputs& inputs);

/// Refuses a render made by `continueFinalMessage` that ends inside a
/// reasoning block: the kept text would be replayed as the reply's start. The
/// render-time backstop for `requireContinuableMessage`'s reasoning check.
void requireClosedReasoning(const PromptRenderResult& rendered);

/**
 * @brief Applies chat templates to generate a prompt, with fallback handling
 * for models that don't support tools.
 *
 * On a tools-stripped retry `inputs.tools` is cleared so callers never see a
 * tool list the prompt does not carry. Dropped tools and the legacy fallback
 * are logged at ERROR.
 *
 * With @p forRequest false the render only measures a prompt: those logs drop
 * to DEBUG, and the second render that checks whether a successful render
 * left the tools out is skipped, so `toolDefinitionsDropped` then reports
 * only a template that rejected the tools or the legacy renderer.
 */
PromptRenderResult getPrompt(
    const struct common_chat_templates* tmpls,
    struct common_chat_templates_inputs& inputs, bool forRequest = true);

/**
 * @brief The reasoning markers an earlier assistant turn carries, for cutting
 * its reasoning out of `content` before a render.
 *
 * Read the way llama-server reads them: from what the chat template reports
 * (`thinking_start_tag` / `thinking_end_tags`, found by fabric's template
 * handlers or its differential autoparser) on one probe render, trimmed of
 * surrounding whitespace. Falls back to `selectReasoningTagsForModel` when the
 * template reports none, the order the reasoning detector uses. A template
 * that cannot render the probe falls back too. Harmony (gpt-oss) returns
 * `std::nullopt`: its answers are channels, which this split cannot cut. So
 * does a template whose close tag also ends the probe's user message, found
 * after the user text and before the generation prompt (Inkling's
 * `<|end_message|>`), since cutting at it would cut an answer.
 */
std::optional<ReasoningTags> historyReasoningTags(
    const struct common_chat_templates* tmpls, const ::llama_model* model,
    bool useJinja);

/// Tokenizes one string the way the sampler expects (`common_tokenize(lctx,
/// text, false, true)`). Injected so the conversion below is testable
/// without a model.
using Tokenizer = std::function<std::vector<llama_token>(const std::string&)>;

/// True when any message has role `user` or `tool`.
[[nodiscard]] bool hasUserTurn(const std::vector<common_chat_msg>& messages);

/**
 * @brief Renders a conversation without a user turn, with or without tools,
 * whose chat template only renders it, or its tools, once a user turn exists.
 *
 * Qwen3.5 / Qwen3.8 raise "No user query found" on a system prompt alone,
 * with or without tools, so `getPrompt` falls back to a render without the
 * tools, or to the legacy renderer when there are none. Here the conversation
 * is rendered with a placeholder user message instead, and only the text in
 * front of the placeholder's content is kept: the part every later request
 * with the same system prompt and tools starts with. A prefill of it leaves a
 * cache that is an exact prefix of that request, so the request prefills only
 * its own user turn.
 *
 * The cut is the common prefix of renders with several placeholder contents,
 * so it holds wherever the template puts the tools, and it is moved back
 * until its tokens are an exact prefix of every one of those renders' tokens.
 *
 * Returns `std::nullopt`, leaving the request to `getPrompt`, when:
 * - `inputs` has a user or tool turn, or is not rendered by Jinja;
 * - the template already renders the conversation, and its tools, without a
 *   user turn;
 * - a placeholder render or tool-prefix check fails, or the tools affect
 *   text beyond the final token-safe cut.
 *
 * On success `prompt` is the cut text, `generationPrompt` is empty and
 * `toolDefinitionsDropped` is false.
 */
[[nodiscard]] std::optional<PromptRenderResult> renderWithoutUserTurn(
    const struct common_chat_templates* tmpls,
    const common_chat_templates_inputs& inputs, const Tokenizer& tokenize);

/**
 * @brief Configures every template-derived sampling field in one pass: the
 * reasoning-budget fields and the tool-call grammar.
 *
 * Grammar precedence is decided from `params.sampling.grammar.type`:
 *   - TOOL_CALLS is owned by this function. It is always cleared first, so a
 *     grammar applied for a previous request never survives into one that
 *     carries no tools.
 *   - USER / OUTPUT_FORMAT belong to the caller (load-time config or
 *     per-request generationParams) and are left untouched; a rendered tool
 *     grammar is then suppressed and logged.
 *   - NONE: the rendered tool grammar is applied when `toolsRequested` and
 *     the render came from the Jinja engine.
 *
 * Returns true when `params.sampling` changed and the caller must rebuild
 * the common_sampler.
 *
 * @p toolsRequested must be read from the `common_chat_templates_inputs`
 * *after* `getPrompt` returned, not from the caller's original tool list.
 * `getPrompt` clears that list when the render dropped the definitions, and
 * this flag is the only thing standing between a dropped render and a tool
 * grammar armed for definitions the model never read.
 *
 * @p fallbackReasoningTags is the model-family reasoning channel
 * (`selectReasoningTagsForModel`), or `std::nullopt` when the family has
 * none. Required rather than defaulted: it is what keeps the reasoning-budget
 * markers on the same source as the reasoning detector, and a caller that
 * silently omitted it would reintroduce exactly the divergence
 * `selectReasoningBudgetTags` documents.
 */
bool configureTemplateDerivedSampling(
    common_params& params, const Tokenizer& tokenize,
    const PromptRenderResult& rendered, bool toolsRequested,
    const std::optional<ReasoningTags>& fallbackReasoningTags);

/**
 * @brief The ids of a render's `preservedTokens`, keeping only strings that
 * tokenize to a single id, as fabric's `common_sampling_add_preserved_tokens`
 * does. Empty when @p tokenize is empty.
 */
[[nodiscard]] std::set<llama_token> preservedTokenIds(
    const Tokenizer& tokenize, const std::vector<std::string>& texts);

/**
 * @brief Whether a generated token is rendered with its special-token text.
 *
 * As llama-server's `accept_special_token`: under @p special, or when the
 * request's chat format preserves the token (@p preserved, from every render
 * with or without tools), so the format's markers reach the caller. Unlike
 * llama-server, a preserved end-of-generation token stays hidden: the addon
 * has no chat parser to strip it from the text.
 */
[[nodiscard]] bool rendersTokenAsText(
    bool special, const std::set<llama_token>& preserved,
    const llama_vocab* vocab, llama_token token);

/**
 * @brief The template-side view of a request's `tool_choice`.
 *
 * llama.cpp knows only auto / none / required. A named function is realised
 * as "render only that tool and require a call", so `tools` is the list to
 * hand to the template, not necessarily the list the caller sent.
 */
struct ResolvedToolChoice {
  common_chat_tool_choice choice = COMMON_CHAT_TOOL_CHOICE_AUTO;
  std::vector<common_chat_tool> tools;
};

/**
 * @brief Applies every `tool_choice` validity rule and throws on a violation,
 * without copying the tool list.
 *
 * For callers that only need the request rejected early — before a warm KV
 * session is at risk — and will resolve properly later. Same throws as
 * `resolveToolChoice`.
 */
void validateToolChoice(
    const std::optional<std::string>& rawToolChoice,
    const std::vector<common_chat_tool>& tools);

/**
 * @brief Resolves a raw `tool_choice` string against the declared tools.
 *
 * - unset / "auto" / "none" / "required": the matching enum, tools unchanged.
 *   "required" with no tools is an InvalidArgument.
 * - any other string: the name of one declared function; returns REQUIRED with
 *   `tools` narrowed to that function. An unknown name is an InvalidArgument.
 */
ResolvedToolChoice resolveToolChoice(
    const std::optional<std::string>& rawToolChoice,
    const std::vector<common_chat_tool>& tools);

/**
 * @brief Fails the request when an explicit tool choice cannot be honoured.
 *
 * `REQUIRED` (from `"required"` or a named function) is a demand, not a hint.
 * If the template dropped the tool definitions, or refused to produce a
 * grammar, the model would answer in prose instead — silently, since the only
 * other trace is a log line. Throws `InvalidArgument` in that case.
 *
 * @p toolGrammarApplied is the return of `configureTemplateDerivedSampling`'s
 *    tool-grammar step, i.e. whether a TOOL_CALLS grammar is actually live.
 */
void requireToolChoiceHonoured(
    common_chat_tool_choice choice, bool toolDefinitionsDropped,
    bool toolGrammarApplied, const char* logTag);

/**
 * @brief Tokens @p messages and @p tools take as the opening request of a
 * fresh conversation, rendered the way `tokenizeChat` renders one with no
 * per-request overrides. @p tokenize must add BOS the way a fresh prompt does.
 *
 * The tools are validated like a request's (`resolveToolChoice`).
 */
[[nodiscard]] size_t countRenderedChatTokens(
    const struct common_chat_templates* tmpls,
    const std::vector<common_chat_msg>& messages,
    const std::vector<common_chat_tool>& tools, bool useJinja,
    bool enableThinking, const Tokenizer& tokenize);

std::string getThinkingForcedOpenText(
    const std::string& generationPrompt, const std::string& thinkingStartTag);

/**
 * How many trailing tokens of @p promptTokens the template's
 * @p generationPrompt occupies, or 0 when the prompt does not end in exactly
 * those tokens (or there is no generation prompt). Everything before them is
 * the chat history, which the next turn renders unchanged; that is where an
 * end-of-history cache checkpoint goes.
 */
size_t generationPromptTailLength(
    llama_context* lctx, const std::string& generationPrompt,
    const std::vector<llama_token>& promptTokens);

} // namespace utils
} // namespace qvac_lib_inference_addon_llama
