#include <cmath>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "handlers/GenerationParamHandlers.hpp"
#include "model-interface/GenerationParamsApply.hpp"
#include "model-interface/TokenLogprobs.hpp"
#include "utils/ChatTemplateUtils.hpp"

using qvac_lib_inference_addon_llama::utils::configureTemplateDerivedSampling;
using qvac_lib_inference_addon_llama::utils::preservedTokenIds;
using qvac_lib_inference_addon_llama::utils::PromptRenderResult;
using qvac_lib_inference_addon_llama::utils::reasoningBudgetSamplerBuilt;
using qvac_lib_inference_addon_llama::utils::ReasoningTags;
using qvac_lib_inference_addon_llama::utils::Tokenizer;

namespace {

std::vector<llama_token> tokens(std::initializer_list<llama_token> values) {
  return std::vector<llama_token>(values);
}

// Fixed string -> ids table standing in for a real vocab. "multi" tokenizes
// to two ids so single-id filtering has something to drop.
Tokenizer stubTokenizer() {
  return [](const std::string& text) -> std::vector<llama_token> {
    static const std::map<std::string, std::vector<llama_token>> table{
        {"<tool_call>", {101}},
        {"</tool_call>", {102}},
        {"multi", {7, 8}},
        {"<|im_start|>assistant\n", {5, 6}},
    };
    const auto it = table.find(text);
    return it == table.end() ? std::vector<llama_token>{} : it->second;
  };
}

PromptRenderResult toolRender() {
  PromptRenderResult rendered;
  rendered.prompt = "<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n";
  rendered.generationPrompt = "<|im_start|>assistant\n";
  rendered.grammar = "root ::= \"<tool_call>\" [^<]* \"</tool_call>\"";
  rendered.grammarLazy = true;
  rendered.grammarTriggers = {
      common_grammar_trigger{COMMON_GRAMMAR_TRIGGER_TYPE_WORD, "<tool_call>"}};
  rendered.preservedTokens = {"<tool_call>", "</tool_call>", "multi"};
  rendered.renderedByJinja = true;
  return rendered;
}

common_params paramsWithoutReasoningBudget() {
  common_params params;
  params.reasoning_budget = 0;
  return params;
}

} // namespace

TEST(GenerationParamsApplyTest, EmptyNativeReasoningEffortIsUnset) {
  using qvac_lib_inference_addon_llama::applyGenerationParamHandlers;
  using qvac_lib_inference_addon_llama::GenerationParamSource;

  std::string effort;
  const GenerationParamSource source{
      .number = [](const char*) { return std::nullopt; },
      .string = [&effort](std::string_view key) -> std::optional<std::string> {
        if (key == "reasoning_effort") {
          return effort;
        }
        return std::nullopt;
      },
      .boolean = [](const char*) { return std::nullopt; }};
  GenerationParams params;
  applyGenerationParamHandlers(source, params);
  EXPECT_FALSE(params.reasoning_effort.has_value());

  effort = "low";
  applyGenerationParamHandlers(source, params);
  EXPECT_EQ(params.reasoning_effort, "low");
}

TEST(
    GenerationParamsApplyTest,
    ContinueFinalMessageRefusesAnOutputGrammarOrDemandedCall) {
  using qvac_lib_inference_addon_llama::applyGenerationParamHandlers;
  using qvac_lib_inference_addon_llama::GenerationParamSource;

  std::string constraint;
  bool continueFinal = true;
  const GenerationParamSource source{
      .number = [](const char*) { return std::nullopt; },
      .string =
          [&constraint](std::string_view key) -> std::optional<std::string> {
        if (key != constraint) {
          return std::nullopt;
        }
        if (key == "tool_choice") {
          return "required";
        }
        return key == "grammar" ? R"(root ::= "a")" : R"({"type":"object"})";
      },
      .boolean = [&continueFinal](std::string_view key) -> std::optional<bool> {
        if (key == "continue_final_message") {
          return continueFinal;
        }
        return std::nullopt;
      }};
  for (const char* key : {"grammar", "json_schema", "tool_choice"}) {
    constraint = key;
    GenerationParams params;
    EXPECT_THROW(
        applyGenerationParamHandlers(source, params), qvac_errors::StatusError)
        << key;
  }
  continueFinal = false;
  constraint = "json_schema";
  GenerationParams params;
  applyGenerationParamHandlers(source, params);
  EXPECT_TRUE(params.json_schema.has_value());
}

TEST(TemplateDerivedSamplingTest, ToolGrammarTaggedAsToolCalls) {
  common_params params = paramsWithoutReasoningBudget();
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_TOOL_CALLS);
  EXPECT_EQ(params.sampling.grammar.grammar, toolRender().grammar);
  EXPECT_TRUE(params.sampling.grammar_lazy);
}

// A TOOL_CALLS grammar needs prefill, so the assistant header already in the
// prompt has to be handed to the sampler or it would be re-validated as
// generated text. Covered on an *eager* grammar because a lazy one is not
// checked against the grammar until its trigger fires, which would hide a
// missing `generation_prompt`.
TEST(TemplateDerivedSamplingTest, EagerToolGrammarCarriesGenerationPrompt) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered = toolRender();
  rendered.grammarLazy = false;
  rendered.grammarTriggers.clear();

  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_FALSE(params.sampling.grammar_lazy);
  ASSERT_TRUE(common_grammar_needs_prefill(params.sampling.grammar));
  EXPECT_EQ(params.sampling.generation_prompt, "<|im_start|>assistant\n");
}

namespace {

// A json_schema request after `applyGenerationOverridesToSampling`: the bare
// OUTPUT_FORMAT grammar is installed and its companions cleared.
common_params paramsWithBareJsonGrammar() {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, "root ::= \"{}\"");
  return params;
}

PromptRenderResult responseFormatRender() {
  PromptRenderResult rendered;
  rendered.prompt = "<|message_user|><|content_text|>hi<|end_message|>";
  rendered.grammar = "root ::= \"<tool_call>\" \"{}\" \"</tool_call>\"";
  rendered.preservedTokens = {"<tool_call>", "</tool_call>", "multi"};
  rendered.renderedByJinja = true;
  rendered.responseFormatRendered = true;
  return rendered;
}

} // namespace

TEST(
    TemplateDerivedSamplingTest, ResponseFormatGrammarReplacesBareJsonGrammar) {
  common_params params = paramsWithBareJsonGrammar();
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      responseFormatRender(),
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT);
  EXPECT_EQ(params.sampling.grammar.grammar, responseFormatRender().grammar);
  EXPECT_FALSE(params.sampling.grammar_lazy);
  EXPECT_EQ(
      params.sampling.preserved_tokens,
      preservedTokenIds(
          stubTokenizer(), responseFormatRender().preservedTokens));
}

// Not every template builds an eager response-format grammar; a lazy one
// would leave the schema unenforced until a trigger that may never come.
TEST(
    TemplateDerivedSamplingTest,
    LazyResponseFormatGrammarKeepsBareJsonGrammar) {
  common_params params = paramsWithBareJsonGrammar();
  PromptRenderResult rendered = responseFormatRender();
  rendered.grammarLazy = true;
  configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ false,
      std::nullopt);
  EXPECT_EQ(params.sampling.grammar.grammar, "root ::= \"{}\"");
}

// Every template but Inkling's renders without the schema, and a USER grammar
// is the caller's own: neither is replaced.
TEST(
    TemplateDerivedSamplingTest,
    BareJsonGrammarKeptWithoutResponseFormatRender) {
  common_params params = paramsWithBareJsonGrammar();
  PromptRenderResult rendered = responseFormatRender();
  rendered.responseFormatRendered = false;
  configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ false,
      std::nullopt);
  EXPECT_EQ(params.sampling.grammar.grammar, "root ::= \"{}\"");

  common_params user = paramsWithoutReasoningBudget();
  user.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_USER, "root ::= \"x\"");
  configureTemplateDerivedSampling(
      user,
      stubTokenizer(),
      responseFormatRender(),
      /* toolsRequested = */ false,
      std::nullopt);
  EXPECT_EQ(user.sampling.grammar.grammar, "root ::= \"x\"");
}

TEST(TemplateDerivedSamplingTest, LegacyRenderedGrammarNeverTaggedToolCalls) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered = toolRender();
  rendered.renderedByJinja = false; // legacy renderer echoed a user GBNF
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
  EXPECT_TRUE(params.sampling.grammar.empty());
}

TEST(TemplateDerivedSamplingTest, ToolsAbsentClearsToolGrammar) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, "root ::= \"x\"");
  params.sampling.grammar_lazy = true;
  params.sampling.grammar_triggers = {
      common_grammar_trigger{COMMON_GRAMMAR_TRIGGER_TYPE_TOKEN, "<t>", 101}};
  params.sampling.preserved_tokens = {101};

  PromptRenderResult rendered;
  rendered.generationPrompt = "<|im_start|>assistant\n";
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
  EXPECT_TRUE(params.sampling.grammar.empty());
  EXPECT_FALSE(params.sampling.grammar_lazy);
  EXPECT_TRUE(params.sampling.grammar_triggers.empty());
  EXPECT_TRUE(params.sampling.preserved_tokens.empty());
}

TEST(TemplateDerivedSamplingTest, UserGrammarSurvivesToolRender) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_USER, "root ::= \"yes\" | \"no\"");
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_USER);
  EXPECT_EQ(params.sampling.grammar.grammar, "root ::= \"yes\" | \"no\"");
  EXPECT_FALSE(params.sampling.grammar_lazy);
  EXPECT_TRUE(params.sampling.grammar_triggers.empty());
}

// Regression: the companion fields are cleared unconditionally, not only when
// the grammar itself is TOOL_CALLS. Request 1 carries tools and no
// generationParams, so its lazy grammar + trigger are written into the
// long-lived params with no restore lambda to roll them back; request 2
// installs a USER grammar and carries no tools. If the companions survived,
// common_sampler_init would build a *lazy* sampler for the caller's grammar,
// arming only on a `<tool_call>` the caller never asked for.
TEST(TemplateDerivedSamplingTest, CompanionFieldsClearedBeforeUserGrammar) {
  common_params params = paramsWithoutReasoningBudget();
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));
  ASSERT_TRUE(params.sampling.grammar_lazy);
  ASSERT_FALSE(params.sampling.grammar_triggers.empty());

  // Request 2: the caller's own grammar, no tools.
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_USER, "root ::= \"yes\" | \"no\"");
  PromptRenderResult rendered;
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ false,
      std::nullopt));

  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_USER);
  EXPECT_FALSE(params.sampling.grammar_lazy)
      << "a stale lazy flag makes the caller's grammar arm only on a trigger";
  EXPECT_TRUE(params.sampling.grammar_triggers.empty());
  EXPECT_TRUE(params.sampling.preserved_tokens.empty());
}

TEST(TemplateDerivedSamplingTest, LoadTimeUserGrammarSurvivesToolsAbsentClear) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_USER, "root ::= \"loaded\"");
  PromptRenderResult rendered;
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      rendered,
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_USER);
  EXPECT_EQ(params.sampling.grammar.grammar, "root ::= \"loaded\"");
}

// A per-request json_schema is enforced by the sampler-side OUTPUT_FORMAT
// grammar and must suppress the tool grammar — it is never handed to the
// template, because fabric returns a response-format-only parser that
// excludes tool calls anyway.
TEST(TemplateDerivedSamplingTest, JsonSchemaGrammarSuppressesToolGrammar) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, "root ::= \"{}\"");
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT);
  EXPECT_EQ(params.sampling.grammar.grammar, "root ::= \"{}\"");
}

TEST(TemplateDerivedSamplingTest, ToolChoiceDoesNotCountAsSamplerOverride) {
  GenerationParams overrides;
  overrides.tool_choice = "required";
  EXPECT_FALSE(overrides.hasOverrides())
      << "tool_choice is a render override; it must not force a no-op "
         "common_sampler_init in applyGenerationParamsToContext";
}

TEST(
    TemplateDerivedSamplingTest,
    ParallelToolCallsDoesNotCountAsSamplerOverride) {
  GenerationParams overrides;
  overrides.parallel_tool_calls = false;
  EXPECT_FALSE(overrides.hasOverrides())
      << "parallel_tool_calls is a render override, like tool_choice";
}

TEST(TemplateDerivedSamplingTest, ParallelToolCallsReachesRenderOverrides) {
  GenerationParams overrides;
  EXPECT_FALSE(renderOverridesFrom(overrides).parallelToolCalls.has_value());
  overrides.parallel_tool_calls = false;
  EXPECT_EQ(renderOverridesFrom(overrides).parallelToolCalls, false);
}

TEST(TemplateDerivedSamplingTest, OutputFormatGrammarSuppressesToolGrammar) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, "root ::= \"{}\"");
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params,
      stubTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT);
}

TEST(TemplateDerivedSamplingTest, ChangeDetectionFiresOnGrammarOnlyDelta) {
  common_params params = paramsWithoutReasoningBudget();
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), toolRender(), true, std::nullopt));
  PromptRenderResult rendered = toolRender();
  rendered.grammar += " | \"extra\"";
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, true, std::nullopt));
  EXPECT_EQ(params.sampling.grammar.grammar, rendered.grammar);
}

// common_sampler_reset() rewinds the sampler chain but not the grammar, so a
// tool grammar that a previous request drove to completion would reject every
// token if the sampler were reused. Re-applying a tool grammar must therefore
// always report a change, even when the grammar text is identical.
TEST(TemplateDerivedSamplingTest, ReappliedToolGrammarAlwaysRequestsRebuild) {
  common_params params = paramsWithoutReasoningBudget();
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), toolRender(), true, std::nullopt));
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), toolRender(), true, std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_TOOL_CALLS);
}

TEST(TemplateDerivedSamplingTest, NoGrammarAndNothingMovedStaysFalse) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered;
  rendered.generationPrompt = "<|im_start|>assistant\n";
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, false, std::nullopt));
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, false, std::nullopt));
}

TEST(
    TemplateDerivedSamplingTest,
    GenerationPromptSetForToolGrammarWithoutReasoningBudget) {
  common_params params = paramsWithoutReasoningBudget();
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), toolRender(), true, std::nullopt));
  EXPECT_EQ(params.sampling.generation_prompt, toolRender().generationPrompt);
}

TEST(TemplateDerivedSamplingTest, GenerationPromptClearedForUserGrammar) {
  common_params params = paramsWithoutReasoningBudget();
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_USER, "root ::= \"x\"");
  params.sampling.generation_prompt = "stale";
  PromptRenderResult rendered;
  rendered.generationPrompt = "<|im_start|>assistant\n";
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, false, std::nullopt));
  EXPECT_TRUE(params.sampling.generation_prompt.empty());
}

TEST(
    TemplateDerivedSamplingTest,
    LazyGrammarWithNoTriggersIsRejectedNotApplied) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered = toolRender();
  rendered.grammarTriggers.clear();
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, true, std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
}

TEST(TemplateDerivedSamplingTest, TriggerWordNotPreservedIsRejected) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered = toolRender();
  rendered.preservedTokens = {"</tool_call>"}; // trigger word missing
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, true, std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
}

TEST(
    TemplateDerivedSamplingTest,
    PreservedTokenConversionKeepsOnlySingleIdTokens) {
  common_params params = paramsWithoutReasoningBudget();
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), toolRender(), true, std::nullopt));
  EXPECT_EQ(params.sampling.preserved_tokens, (std::set<llama_token>{101, 102}))
      << "\"multi\" tokenizes to two ids and must be dropped";
  // The shared conversion the contexts use for the tokens they render.
  EXPECT_EQ(
      preservedTokenIds(
          stubTokenizer(), {"<tool_call>", "</tool_call>", "multi", "unknown"}),
      (std::set<llama_token>{101, 102}));
  EXPECT_TRUE(preservedTokenIds(Tokenizer{}, {"<tool_call>"}).empty());
}

TEST(TemplateDerivedSamplingTest, WordTriggerPromotedToTokenWhenSingleId) {
  common_params params = paramsWithoutReasoningBudget();
  PromptRenderResult rendered = toolRender();
  rendered.grammarTriggers.push_back(
      common_grammar_trigger{COMMON_GRAMMAR_TRIGGER_TYPE_WORD, "multi"});
  ASSERT_TRUE(configureTemplateDerivedSampling(
      params, stubTokenizer(), rendered, true, std::nullopt));
  ASSERT_EQ(params.sampling.grammar_triggers.size(), 2u);
  EXPECT_EQ(
      params.sampling.grammar_triggers[0].type,
      COMMON_GRAMMAR_TRIGGER_TYPE_TOKEN);
  EXPECT_EQ(params.sampling.grammar_triggers[0].token, 101);
  EXPECT_EQ(
      params.sampling.grammar_triggers[1].type,
      COMMON_GRAMMAR_TRIGGER_TYPE_WORD)
      << "a multi-token word stays a WORD trigger";
}

TEST(TemplateDerivedSamplingTest, ToolGrammarNotAppliedWithoutTokenizer) {
  common_params params = paramsWithoutReasoningBudget();
  EXPECT_FALSE(configureTemplateDerivedSampling(
      params, Tokenizer{}, toolRender(), true, std::nullopt));
  EXPECT_EQ(params.sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
}

TEST(GenerationParamsApplyTest, NoReasoningBudgetOverrideLeavesSamplingState) {
  common_params_sampling sampling;
  sampling.reasoning_budget_tokens = 12;
  sampling.reasoning_budget_start = tokens({1, 2});
  sampling.reasoning_budget_end = {tokens({3})};
  sampling.reasoning_budget_forced = tokens({4, 5});
  int nPredict = 32;

  GenerationParams overrides;
  overrides.temp = 0.25f;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.reasoning_budget_tokens, 12);
  EXPECT_EQ(sampling.reasoning_budget_start, tokens({1, 2}));
  EXPECT_EQ(
      sampling.reasoning_budget_end, std::vector<llama_tokens>{tokens({3})});
  EXPECT_EQ(sampling.reasoning_budget_forced, tokens({4, 5}));
}

TEST(GenerationParamsApplyTest, PositiveReasoningBudgetUpdatesOnlyTokenCap) {
  common_params_sampling sampling;
  sampling.reasoning_budget_tokens = -1;
  sampling.reasoning_budget_start = tokens({10});
  sampling.reasoning_budget_end = {tokens({11})};
  sampling.reasoning_budget_forced = tokens({12});
  int nPredict = 32;

  GenerationParams overrides;
  overrides.reasoning_budget = 16;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.reasoning_budget_tokens, 16);
  EXPECT_EQ(sampling.reasoning_budget_start, tokens({10}));
  EXPECT_EQ(
      sampling.reasoning_budget_end, std::vector<llama_tokens>{tokens({11})});
  EXPECT_EQ(sampling.reasoning_budget_forced, tokens({12}));
}

TEST(GenerationParamsApplyTest, ZeroReasoningBudgetClearsBudgetSamplerState) {
  common_params_sampling sampling;
  sampling.reasoning_budget_tokens = 16;
  sampling.reasoning_budget_start = tokens({10});
  sampling.reasoning_budget_end = {tokens({11})};
  sampling.reasoning_budget_forced = tokens({12});
  int nPredict = 32;

  GenerationParams overrides;
  overrides.reasoning_budget = 0;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.reasoning_budget_tokens, -1);
  EXPECT_TRUE(sampling.reasoning_budget_start.empty());
  EXPECT_TRUE(sampling.reasoning_budget_end.empty());
  EXPECT_TRUE(sampling.reasoning_budget_forced.empty());
}

TEST(
    GenerationParamsApplyTest,
    UnrestrictedReasoningBudgetClearsBudgetSamplerState) {
  common_params_sampling sampling;
  sampling.reasoning_budget_tokens = 16;
  sampling.reasoning_budget_start = tokens({10});
  sampling.reasoning_budget_end = {tokens({11})};
  sampling.reasoning_budget_forced = tokens({12});
  int nPredict = 32;

  GenerationParams overrides;
  overrides.reasoning_budget = -1;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.reasoning_budget_tokens, -1);
  EXPECT_TRUE(sampling.reasoning_budget_start.empty());
  EXPECT_TRUE(sampling.reasoning_budget_end.empty());
  EXPECT_TRUE(sampling.reasoning_budget_forced.empty());
}

// `stubTokenizer` plus the model-family thinking markers, so a render that
// exposes no template thinking tags can still exercise the family fallback.
static Tokenizer thinkingTokenizer() {
  return [](const std::string& text) -> std::vector<llama_token> {
    static const std::map<std::string, std::vector<llama_token>> table{
        {"<tool_call>", {101}},
        {"</tool_call>", {102}},
        {"multi", {7, 8}},
        {"<|im_start|>assistant\n", {5, 6}},
        {"<think>", {201}},
        {"</think>", {202}},
    };
    const auto it = table.find(text);
    return it == table.end() ? std::vector<llama_token>{} : it->second;
  };
}

// Builds the render a reasoning-budget test needs: thinking tags present, no
// tool grammar, so only the budget half of the pass is exercised.
static PromptRenderResult reasoningRender() {
  PromptRenderResult rendered;
  rendered.renderedByJinja = true;
  rendered.thinkingStartTag = "<think>";
  rendered.thinkingEndTags = {"</think>", "<tool_call>"};
  // `getPrompt` always exports the scalar as `thinkingEndTags.front()`; the
  // two are the template-tags-present test in `selectReasoningBudgetTags`, so
  // a fixture that set only the vector would model a render that cannot occur.
  rendered.thinkingEndTag = rendered.thinkingEndTags.front();
  rendered.generationPrompt = "<assistant><think>";
  return rendered;
}

TEST(TemplateDerivedSamplingTest, ReasoningBudgetClearsStaleStateWhenDisabled) {
  common_params params;
  params.reasoning_budget = 0;
  params.sampling.reasoning_budget_tokens = 16;
  params.sampling.reasoning_budget_start = tokens({10});
  params.sampling.reasoning_budget_end = {tokens({11})};
  params.sampling.reasoning_budget_forced = tokens({12});
  params.sampling.generation_prompt = "<assistant><think>";

  // No tokenizer: the tag vectors cannot be built, so they must end up empty
  // rather than keeping the previous request's ids.
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      Tokenizer{},
      reasoningRender(),
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.reasoning_budget_tokens, -1);
  EXPECT_TRUE(params.sampling.reasoning_budget_start.empty());
  EXPECT_TRUE(params.sampling.reasoning_budget_end.empty());
  EXPECT_TRUE(params.sampling.reasoning_budget_forced.empty());
  EXPECT_TRUE(params.sampling.generation_prompt.empty());
}

TEST(
    TemplateDerivedSamplingTest,
    ReasoningBudgetKeepsPositiveCapWithoutTokenizer) {
  common_params params;
  params.reasoning_budget = 8;
  params.sampling.reasoning_budget_tokens = -1;
  params.sampling.reasoning_budget_start = tokens({10});
  params.sampling.reasoning_budget_end = {tokens({11})};
  params.sampling.reasoning_budget_forced = tokens({12});
  params.sampling.generation_prompt = "<assistant><think>";

  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      Tokenizer{},
      reasoningRender(),
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.reasoning_budget_tokens, 8);
  EXPECT_TRUE(params.sampling.reasoning_budget_start.empty());
  EXPECT_TRUE(params.sampling.reasoning_budget_end.empty());
  EXPECT_TRUE(params.sampling.reasoning_budget_forced.empty());
  EXPECT_TRUE(params.sampling.generation_prompt.empty());
}

// Regression: the reasoning-budget markers and the reasoning *detector* must
// be built from the same source. `selectReasoningTagSource`, which drives
// detection, has always fallen back
// to the model-family table when the template exposes no thinking tags. The
// budget used to read the template alone and therefore tokenised nothing, so
// fabric built no reasoning-budget sampler (`common/sampling.cpp` needs both
// marker lists non-empty). `grammar_should_apply` then returns true for the
// whole request, which arms the lazy tool grammar *inside* `<think>` — the one
// thing the budget sampler is there to prevent.
TEST(TemplateDerivedSamplingTest, ReasoningBudgetFallsBackToModelFamilyTags) {
  common_params params = paramsWithoutReasoningBudget();
  // toolRender() carries no thinking tags at all: this is the tagless
  // template against a model whose family has a known reasoning channel.
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      thinkingTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      ReasoningTags{.open = "<think>", .close = "</think>"}));

  ASSERT_TRUE(params.sampling.grammar_lazy);
  EXPECT_EQ(params.sampling.reasoning_budget_start, tokens({201}));
  ASSERT_EQ(params.sampling.reasoning_budget_end.size(), 1u);
  EXPECT_EQ(params.sampling.reasoning_budget_end.front(), tokens({202}));
  EXPECT_TRUE(reasoningBudgetSamplerBuilt(params.sampling))
      << "a lazy tool grammar with no budget sampler arms inside <think>";
}

// The template stays authoritative when it exposes both markers, and keeps
// its full end-tag list — which the single-marker family fallback cannot
// express, so preferring the fallback would silently drop the extra markers.
TEST(TemplateDerivedSamplingTest, ReasoningBudgetPrefersTemplateOverFamily) {
  common_params params = paramsWithoutReasoningBudget();

  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      thinkingTokenizer(),
      reasoningRender(),
      /* toolsRequested = */ false,
      ReasoningTags{.open = "<other>", .close = "</other>"}));

  EXPECT_EQ(params.sampling.reasoning_budget_start, tokens({201}));
  ASSERT_EQ(params.sampling.reasoning_budget_end.size(), 2u)
      << "both template end tags must survive";
  EXPECT_EQ(params.sampling.reasoning_budget_end.front(), tokens({202}));
  EXPECT_EQ(params.sampling.reasoning_budget_end.back(), tokens({101}));
}

// No template tags and no family entry: nothing to build the budget from, and
// the accept in the two contexts must stay closed.
TEST(TemplateDerivedSamplingTest, NoReasoningTagsLeavesNoBudgetSampler) {
  common_params params = paramsWithoutReasoningBudget();
  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      thinkingTokenizer(),
      toolRender(),
      /* toolsRequested = */ true,
      std::nullopt));

  ASSERT_TRUE(params.sampling.grammar_lazy);
  EXPECT_TRUE(params.sampling.reasoning_budget_start.empty());
  EXPECT_TRUE(params.sampling.reasoning_budget_end.empty());
  EXPECT_FALSE(reasoningBudgetSamplerBuilt(params.sampling));
}

// Mirrors qvac-fabric's own construction condition, which has no public
// accessor: both marker lists non-empty, and a reason to want the sampler.
TEST(ReasoningBudgetSamplerBuiltTest, MirrorsFabricConstructionCondition) {
  common_params_sampling sampling;
  sampling.reasoning_budget_tokens = -1;
  EXPECT_FALSE(reasoningBudgetSamplerBuilt(sampling)) << "no markers";

  sampling.reasoning_budget_start = tokens({201});
  EXPECT_FALSE(reasoningBudgetSamplerBuilt(sampling)) << "no end markers";

  sampling.reasoning_budget_end = {tokens({202})};
  EXPECT_FALSE(reasoningBudgetSamplerBuilt(sampling))
      << "unlimited cap, no lazy grammar, no reasoning_control";

  sampling.grammar_lazy = true;
  EXPECT_TRUE(reasoningBudgetSamplerBuilt(sampling));

  sampling.grammar_lazy = false;
  sampling.reasoning_budget_tokens = 0;
  EXPECT_TRUE(reasoningBudgetSamplerBuilt(sampling)) << "a zero cap is finite";

  sampling.reasoning_budget_tokens = -1;
  sampling.reasoning_control = true;
  EXPECT_TRUE(reasoningBudgetSamplerBuilt(sampling));

  sampling.reasoning_budget_start.clear();
  EXPECT_FALSE(reasoningBudgetSamplerBuilt(sampling))
      << "markers are required whatever else is set";
}

// Regression: a tools request leaves `generation_prompt` (and the rest of the
// tool grammar's companion fields) in the context's long-lived sampling block,
// because `tool_choice` is excluded from `hasOverrides()` and so takes no
// restore snapshot. `common_grammar_needs_prefill` is true for OUTPUT_FORMAT
// too, so inheriting an assistant prefix into a json_schema request made
// fabric prefill it into a JSON grammar and throw — permanently, since that
// happens before `tokenizeChat` and so before the clear there could run.
TEST(GenerationParamsApplyTest, InstallingASchemaClearsToolGrammarCompanions) {
  common_params_sampling sampling;
  // State a preceding `tool_choice: "required"` request would leave behind.
  sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, "root ::= \"x\"");
  sampling.generation_prompt = "<|im_start|>assistant\n<think>\n";
  sampling.grammar_lazy = true;
  sampling.grammar_triggers = {
      common_grammar_trigger{COMMON_GRAMMAR_TRIGGER_TYPE_TOKEN, "<t>", 101}};
  sampling.preserved_tokens = {101};

  GenerationParams overrides;
  overrides.json_schema = R"({"type":"object"})";
  int nPredict = -1;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.grammar.type, COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT);
  EXPECT_TRUE(sampling.generation_prompt.empty())
      << "an assistant prefix prefilled into a JSON grammar throws";
  EXPECT_FALSE(sampling.grammar_lazy);
  EXPECT_TRUE(sampling.grammar_triggers.empty());
  EXPECT_TRUE(sampling.preserved_tokens.empty());
}

// fabric's schema-to-grammar conversion recurses per level, so a schema deep
// enough to overflow a worker thread's stack is rejected before it runs.
TEST(GenerationParamsApplyTest, DeeplyNestedSchemaIsRejected) {
  // A schema whose objects nest @p depth levels.
  const auto nestedSchema = [](int depth) {
    std::string schema;
    for (int i = 1; i < depth; ++i) {
      schema += R"({"type":"array","items":)";
    }
    return schema + R"({"type":"string"})" + std::string(depth - 1, '}');
  };
  int nPredict = -1;

  common_params_sampling accepted;
  GenerationParams atLimit;
  atLimit.json_schema = nestedSchema(128);
  applyGenerationOverridesToSampling(accepted, nPredict, atLimit);
  EXPECT_EQ(accepted.grammar.type, COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT);

  for (const int depth : {129, 2001}) {
    common_params_sampling sampling;
    GenerationParams overrides;
    overrides.json_schema = nestedSchema(depth);
    try {
      applyGenerationOverridesToSampling(sampling, nPredict, overrides);
      ADD_FAILURE() << "accepted a schema nested " << depth << " levels";
    } catch (const qvac_errors::StatusError& e) {
      EXPECT_NE(e.codeString().find("InvalidArgument"), std::string::npos)
          << e.codeString() << " " << e.what();
    }
    EXPECT_EQ(sampling.grammar.type, COMMON_GRAMMAR_TYPE_NONE);
  }
}

// The same clear applies to a per-request `grammar`, which is USER-typed and
// does not need prefill — but inheriting a stale lazy trigger would make the
// caller's own grammar arm on a token it never asked for.
TEST(
    GenerationParamsApplyTest,
    InstallingAUserGrammarClearsToolGrammarCompanions) {
  common_params_sampling sampling;
  sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, "root ::= \"x\"");
  sampling.generation_prompt = "<|im_start|>assistant\n";
  sampling.grammar_lazy = true;

  GenerationParams overrides;
  overrides.grammar = "root ::= \"yes\" | \"no\"";
  int nPredict = -1;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.grammar.type, COMMON_GRAMMAR_TYPE_USER);
  EXPECT_TRUE(sampling.generation_prompt.empty());
  EXPECT_FALSE(sampling.grammar_lazy);
}

// A request that installs no grammar must not touch the companions: the tool
// grammar it inherits is still the live one, and
// `configureTemplateDerivedSampling` owns clearing it at render time.
TEST(GenerationParamsApplyTest, NoGrammarOverrideLeavesCompanionsAlone) {
  common_params_sampling sampling;
  sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, "root ::= \"x\"");
  sampling.generation_prompt = "<|im_start|>assistant\n";
  sampling.grammar_lazy = true;

  GenerationParams overrides;
  overrides.temp = 0.5F;
  int nPredict = -1;
  applyGenerationOverridesToSampling(sampling, nPredict, overrides);

  EXPECT_EQ(sampling.grammar.type, COMMON_GRAMMAR_TYPE_TOOL_CALLS);
  EXPECT_EQ(sampling.generation_prompt, "<|im_start|>assistant\n");
  EXPECT_TRUE(sampling.grammar_lazy);
}

// The `generation_prompt` guard: it is set only when the grammar this request
// will carry can accept the prefix, NONE or TOOL_CALLS. Reaching it needs a
// positive `reasoning_budget` *and* a real tokenizer together — the enclosing
// `if (tokenize && ...)` short-circuits otherwise, which is why the
// without-tokenizer case above leaves the branch unexercised.
//
// OUTPUT_FORMAT is the case the guard exists for: a model loaded with a
// positive `reasoning_budget` used to fail every `json_schema` request against
// a thinking template, for as long as it stayed loaded.
TEST(
    TemplateDerivedSamplingTest,
    ReasoningBudgetWithheldGenerationPromptFromJsonSchemaGrammar) {
  common_params params;
  params.reasoning_budget = 8;
  params.sampling.grammar =
      common_grammar(COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, "root ::= \"{}\"");

  EXPECT_TRUE(configureTemplateDerivedSampling(
      params,
      thinkingTokenizer(),
      reasoningRender(),
      /* toolsRequested = */ false,
      std::nullopt));
  EXPECT_EQ(params.sampling.reasoning_budget_tokens, 8)
      << "the cap itself still applies; only the prefix is withheld";
  EXPECT_FALSE(params.sampling.reasoning_budget_start.empty())
      << "the budget sampler must still be built";
  EXPECT_TRUE(params.sampling.generation_prompt.empty())
      << "a json_schema grammar cannot accept the template's thinking prefix";
}

// The permissive half of the same guard, so the assertion above cannot pass
// merely because something else cleared `generation_prompt`.
TEST(
    TemplateDerivedSamplingTest,
    ReasoningBudgetKeepsGenerationPromptForAcceptingGrammars) {
  for (const auto type :
       {COMMON_GRAMMAR_TYPE_NONE, COMMON_GRAMMAR_TYPE_TOOL_CALLS}) {
    common_params params;
    params.reasoning_budget = 8;
    if (type != COMMON_GRAMMAR_TYPE_NONE) {
      params.sampling.grammar = common_grammar(type, "root ::= \"x\"");
    }

    EXPECT_TRUE(configureTemplateDerivedSampling(
        params,
        thinkingTokenizer(),
        reasoningRender(),
        /* toolsRequested = */ false,
        std::nullopt));
    EXPECT_EQ(params.sampling.generation_prompt, "<assistant><think>")
        << "grammar type " << static_cast<int>(type)
        << " admits the thinking prefix and must keep it";
  }
}

TEST(GenerationParamsApplyTest, TopLogprobsAcceptsOneToFiftyOnly) {
  using qvac_lib_inference_addon_llama::applyGenerationParamHandlers;
  using qvac_lib_inference_addon_llama::GenerationParamSource;

  double value = 0;
  const GenerationParamSource source{
      .number = [&value](std::string_view key) -> std::optional<double> {
        if (key == "top_logprobs") {
          return value;
        }
        return std::nullopt;
      },
      .string = [](const char*) { return std::nullopt; },
      .boolean = [](const char*) { return std::nullopt; }};
  for (const double bad : {0.0, 51.0, 2.5, -1.0}) {
    value = bad;
    GenerationParams params;
    EXPECT_THROW(
        applyGenerationParamHandlers(source, params), qvac_errors::StatusError)
        << bad;
  }
  value = 50;
  GenerationParams params;
  applyGenerationParamHandlers(source, params);
  EXPECT_EQ(params.top_logprobs, 50);
  EXPECT_FALSE(params.hasOverrides());
}

TEST(TokenLogprobsTest, LogSoftmaxOverWholeVocabSortedBestFirst) {
  const std::vector<float> logits = {1.0F, 3.0F, 2.0F, 3.0F, -1.0F};
  const TokenLogprobs out = computeTokenLogprobs(
      logits.data(), static_cast<int32_t>(logits.size()), 2, 3, [](int32_t id) {
        return "t" + std::to_string(id);
      });

  double norm = 0;
  for (const float logit : logits) {
    norm += std::exp(logit);
  }
  const double logNorm = std::log(norm);
  ASSERT_EQ(out.top.size(), 3U);
  EXPECT_EQ(out.top[0].id, 1);
  EXPECT_EQ(out.top[1].id, 3);
  EXPECT_EQ(out.top[2].id, 2);
  EXPECT_EQ(out.top[2].text, "t2");
  EXPECT_NEAR(out.top[0].logprob, 3.0 - logNorm, 1e-6);
  EXPECT_NEAR(out.top[2].logprob, 2.0 - logNorm, 1e-6);
  EXPECT_EQ(out.token.id, 2);
  EXPECT_NEAR(out.token.logprob, 2.0 - logNorm, 1e-6);

  const TokenLogprobs all = computeTokenLogprobs(
      logits.data(),
      static_cast<int32_t>(logits.size()),
      0,
      static_cast<int>(logits.size()),
      [](int32_t) { return std::string{}; });
  double total = 0;
  for (const TokenLogprob& entry : all.top) {
    total += std::exp(entry.logprob);
  }
  EXPECT_NEAR(total, 1.0, 1e-6);
}

TEST(TokenLogprobsTest, TheSampledTokenIsRenderedOnce) {
  const std::vector<float> logits = {1.0F, 3.0F, 2.0F, 3.0F, -1.0F};
  int conversions = 0;
  const auto counted = [&conversions](int32_t id) {
    ++conversions;
    return "t" + std::to_string(id);
  };

  // Token 2 is among the top 3: k conversions, and its entry matches `token`.
  const TokenLogprobs in = computeTokenLogprobs(
      logits.data(), static_cast<int32_t>(logits.size()), 2, 3, counted);
  EXPECT_EQ(conversions, 3);
  ASSERT_EQ(in.top.size(), 3U);
  EXPECT_EQ(in.top[2].id, 2);
  EXPECT_EQ(in.top[2].text, in.token.text);
  EXPECT_EQ(in.top[2].logprob, in.token.logprob);

  // Token 4 is not: k + 1 conversions.
  conversions = 0;
  const TokenLogprobs out = computeTokenLogprobs(
      logits.data(), static_cast<int32_t>(logits.size()), 4, 3, counted);
  EXPECT_EQ(conversions, 4);
  EXPECT_EQ(out.token.text, "t4");
}

TEST(TokenLogprobsTest, TopKIsCappedAtTheVocabSize) {
  const std::vector<float> logits = {0.0F, 0.0F};
  const TokenLogprobs out = computeTokenLogprobs(
      logits.data(), 2, 0, 50, [](int32_t) { return std::string{}; });
  ASSERT_EQ(out.top.size(), 2U);
  EXPECT_NEAR(out.top[0].logprob, std::log(0.5), 1e-6);
}
