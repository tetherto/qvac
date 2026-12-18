#include <filesystem>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>

#include "model-interface/LlamaModel.hpp"
#include "prime_chat_templates.hpp"
#include "qwen3_chat_template.hpp"
#include "test_common.hpp"
#include "utils/ChatTemplateUtils.hpp"
#include "utils/LogSafeString.hpp"

namespace fs = std::filesystem;
using namespace qvac_lib_inference_addon_llama::utils;

class ChatTemplateUtilsTest : public ::testing::Test {
protected:
  void SetUp() override {
    config_files["device"] = test_common::getTestDevice();
    config_files["ctx_size"] = "2048";
    config_files["gpu_layers"] = test_common::getTestGpuLayers();
    config_files["n_predict"] = "10";

    test_model_path = test_common::BaseTestModelPath::get();
    test_projection_path = "";

    config_files["backendsDir"] = test_common::getTestBackendsDir().string();
  }

  std::unordered_map<std::string, std::string> config_files;
  std::string test_model_path;
  std::string test_projection_path;

  bool hasValidModel() { return fs::exists(test_model_path); }
};

TEST_F(ChatTemplateUtilsTest, IsMedPsyBasenameEmpty) {
  EXPECT_FALSE(isMedPsyBasename(std::string_view{}));
  EXPECT_FALSE(isMedPsyBasename(""));
}

TEST_F(ChatTemplateUtilsTest, IsMedPsyBasenameExactMatch) {
  EXPECT_TRUE(isMedPsyBasename("MedPsy"));
}

TEST_F(ChatTemplateUtilsTest, IsMedPsyBasenameCaseInsensitive) {
  EXPECT_TRUE(isMedPsyBasename("medpsy"));
  EXPECT_TRUE(isMedPsyBasename("MEDPSY"));
  EXPECT_TRUE(isMedPsyBasename("MedPSY"));
}

TEST_F(ChatTemplateUtilsTest, IsMedPsyBasenameRejectsOtherNames) {
  EXPECT_FALSE(isMedPsyBasename("Qwen3"));
  EXPECT_FALSE(isMedPsyBasename("Llama-3.1"));
  EXPECT_FALSE(isMedPsyBasename("MedPsy-7B"));
  EXPECT_FALSE(isMedPsyBasename("NotMedPsy"));
}

TEST_F(ChatTemplateUtilsTest, IsGemma4ModelWithNullptr) {
  EXPECT_FALSE(isGemma4Model(nullptr));
}

TEST_F(ChatTemplateUtilsTest, IsGemma4BasenameEmpty) {
  EXPECT_FALSE(isGemma4Basename(std::string_view{}));
  EXPECT_FALSE(isGemma4Basename(""));
}

TEST_F(ChatTemplateUtilsTest, IsGemma4BasenameAcceptsKnownPatterns) {
  EXPECT_TRUE(isGemma4Basename("gemma-4"));
  EXPECT_TRUE(isGemma4Basename("Gemma 4"));
  EXPECT_TRUE(isGemma4Basename("Gemma 4 E2B it"));
  EXPECT_TRUE(isGemma4Basename("google_gemma-4-E2B-it"));
  EXPECT_TRUE(isGemma4Basename("GEMMA-4-E4B"));
  EXPECT_TRUE(isGemma4Basename("gemma4"));
}

TEST_F(ChatTemplateUtilsTest, IsGemma4BasenameRejectsOtherFamilies) {
  EXPECT_FALSE(isGemma4Basename("Gemma 2"));
  EXPECT_FALSE(isGemma4Basename("gemma-3"));
  EXPECT_FALSE(isGemma4Basename("Qwen3"));
  EXPECT_FALSE(isGemma4Basename("Llama-3.1"));
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagsForNullModelReturnsNullopt) {
  EXPECT_FALSE(selectReasoningTagsForModel(nullptr).has_value());
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagsForArchitectureQwen3Family) {
  for (std::string_view arch :
       {"qwen3", "qwen3moe", "qwen35", "qwen35moe", "qwen36", "qwen36moe"}) {
    const std::optional<ReasoningTags> tags =
        selectReasoningTagsForArchitecture(std::string(arch));
    ASSERT_TRUE(tags.has_value()) << "arch=" << arch;
    EXPECT_EQ(tags->open, "<think>") << "arch=" << arch;
    EXPECT_EQ(tags->close, "</think>") << "arch=" << arch;
  }
}

TEST_F(ChatTemplateUtilsTest, IdentifiesDeepSeekV4Architecture) {
  EXPECT_TRUE(isDeepSeekV4Architecture("deepseek4"));
  EXPECT_TRUE(isDeepSeekV4Architecture("DeepSeek4"));
  EXPECT_FALSE(isDeepSeekV4Architecture("deepseek3"));
  EXPECT_FALSE(isDeepSeekV4Architecture("qwen35"));
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagsForArchitectureDeepSeekV4) {
  const std::optional<ReasoningTags> tags =
      selectReasoningTagsForArchitecture(std::string("deepseek4"));
  ASSERT_TRUE(tags.has_value());
  EXPECT_EQ(tags->open, "<think>");
  EXPECT_EQ(tags->close, "</think>");
  EXPECT_FALSE(isQwen3ReasoningFamilyArchitecture("deepseek4"));
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagsForArchitectureRejectsOthers) {
  // Unrelated arches.
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("llama")).has_value());
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("gemma3")).has_value());
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("gpt-oss")).has_value());
  EXPECT_FALSE(selectReasoningTagsForArchitecture(std::nullopt).has_value());

  // qwen3*-prefixed but not in the allow-list — explicit list (vs prefix
  // match) ensures these don't silently inherit `<think>` reasoning.
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("qwen37")).has_value());
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("qwen3vl")).has_value());
  EXPECT_FALSE(
      selectReasoningTagsForArchitecture(std::string("qwen30")).has_value());
}

// `selectReasoningTagSource` is the single source of truth for the
// "template-first, family-fallback" policy used by
// reasoning-channel detection. The tests below pin the
// preference order so future refactors cannot silently drift back to
// hardcoded family detection.
TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourcePrefersTemplate) {
  const ReasoningTags qwenFallback{.open = "<think>", .close = "</think>"};
  const std::optional<ReasoningTags> result = selectReasoningTagSource(
      "<custom_open>", "</custom_close>", qwenFallback);
  ASSERT_TRUE(result.has_value());
  EXPECT_EQ(result->open, "<custom_open>");
  EXPECT_EQ(result->close, "</custom_close>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourceFallsBackOnEmptyStart) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  const std::optional<ReasoningTags> result =
      selectReasoningTagSource("", "</custom_close>", fallback);
  ASSERT_TRUE(result.has_value());
  EXPECT_EQ(result->open, "<think>");
  EXPECT_EQ(result->close, "</think>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourceFallsBackOnEmptyEnd) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  const std::optional<ReasoningTags> result =
      selectReasoningTagSource("<custom_open>", "", fallback);
  ASSERT_TRUE(result.has_value());
  EXPECT_EQ(result->open, "<think>");
  EXPECT_EQ(result->close, "</think>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourceTemplateWithoutFallback) {
  // Template-driven detection must work even when the model family has
  // no entry in the hardcoded table (i.e. an as-yet-unsupported family
  // whose chat template still exposes thinking tags).
  const std::optional<ReasoningTags> result = selectReasoningTagSource(
      "<custom_open>", "</custom_close>", std::nullopt);
  ASSERT_TRUE(result.has_value());
  EXPECT_EQ(result->open, "<custom_open>");
  EXPECT_EQ(result->close, "</custom_close>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourceNoTemplateNoFallback) {
  EXPECT_FALSE(selectReasoningTagSource("", "", std::nullopt).has_value());
}

// Template tags that happen to match the family fallback exactly: the
// returned ReasoningTags should still come from the template branch
// (semantically: "the template wins"), not the fallback. This is a
// behavioural assertion only, since the values are identical here.
TEST_F(ChatTemplateUtilsTest, SelectReasoningTagSourceTemplateMatchesFallback) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  const std::optional<ReasoningTags> result =
      selectReasoningTagSource("<think>", "</think>", fallback);
  ASSERT_TRUE(result.has_value());
  EXPECT_EQ(result->open, "<think>");
  EXPECT_EQ(result->close, "</think>");
}

// `selectReasoningBudgetTags` decides which markers the reasoning-budget
// sampler is built from, and has to agree with `selectReasoningTagSource`
// above on every input — a disagreement means the reasoning detector arms
// while fabric builds no budget sampler.
TEST_F(ChatTemplateUtilsTest, SelectReasoningBudgetTagsPrefersTemplate) {
  const ReasoningTags fallback{.open = "<other>", .close = "</other>"};
  const ReasoningBudgetTags result = selectReasoningBudgetTags(
      "<think>", "</think>", {"</think>", "<tool_call>"}, fallback);
  EXPECT_EQ(result.startTag, "<think>");
  ASSERT_EQ(result.endTags.size(), 2u)
      << "the template's extra end markers must survive";
  EXPECT_EQ(result.endTags.front(), "</think>");
  EXPECT_EQ(result.endTags.back(), "<tool_call>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningBudgetTagsFallsBackOnEmptyStart) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  const ReasoningBudgetTags result =
      selectReasoningBudgetTags("", "</think>", {"</think>"}, fallback);
  EXPECT_EQ(result.startTag, "<think>");
  ASSERT_EQ(result.endTags.size(), 1u);
  EXPECT_EQ(result.endTags.front(), "</think>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningBudgetTagsFallsBackOnEmptyEnd) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  const ReasoningBudgetTags result =
      selectReasoningBudgetTags("<start>", "", {}, fallback);
  EXPECT_EQ(result.startTag, "<think>");
  ASSERT_EQ(result.endTags.size(), 1u);
  EXPECT_EQ(result.endTags.front(), "</think>");
}

TEST_F(ChatTemplateUtilsTest, SelectReasoningBudgetTagsEmptyWithoutAnySource) {
  const ReasoningBudgetTags result =
      selectReasoningBudgetTags("", "", {}, std::nullopt);
  EXPECT_TRUE(result.startTag.empty());
  EXPECT_TRUE(result.endTags.empty());
}

// The two selectors must never disagree about which source is in play: the
// budget having markers while the detector has none, or the reverse, is the
// state that silently disarms the tool grammar's reasoning-block guard.
TEST_F(ChatTemplateUtilsTest, ReasoningBudgetAndDetectorAgreeOnSource) {
  const ReasoningTags fallback{.open = "<think>", .close = "</think>"};
  struct Case {
    std::string startTag;
    std::string endTag;
    std::optional<ReasoningTags> fallback;
  };
  const std::vector<Case> cases{
      {"<t>", "</t>", fallback},
      {"<t>", "</t>", std::nullopt},
      {"", "</t>", fallback},
      {"<t>", "", fallback},
      {"", "", fallback},
      {"", "", std::nullopt},
      {"", "</t>", std::nullopt},
  };
  for (const Case& c : cases) {
    const std::optional<ReasoningTags> detector =
        selectReasoningTagSource(c.startTag, c.endTag, c.fallback);
    const ReasoningBudgetTags budget =
        selectReasoningBudgetTags(c.startTag, c.endTag, {c.endTag}, c.fallback);
    EXPECT_EQ(detector.has_value(), !budget.startTag.empty())
        << "start='" << c.startTag << "' end='" << c.endTag << "'";
    if (detector.has_value()) {
      EXPECT_EQ(budget.startTag, detector->open);
      ASSERT_FALSE(budget.endTags.empty());
      EXPECT_EQ(budget.endTags.front(), detector->close);
    }
  }
}

namespace {

common_chat_templates_inputs makeQwenInputs() {
  common_chat_templates_inputs inputs;
  inputs.use_jinja = true;
  inputs.enable_thinking = true;
  inputs.add_generation_prompt = true;
  inputs.messages = {common_chat_msg{
      /* role = */ "user",
      /* content = */ "What is the capital of France?",
  }};
  return inputs;
}

common_chat_tool makeWeatherTool() {
  common_chat_tool tool;
  tool.name = "get_weather";
  tool.description = "Get the weather for a city";
  tool.parameters =
      R"({"type":"object","properties":{"city":{"type":"string"},)"
      R"("days":{"type":"integer"}},"required":["city"]})";
  return tool;
}

common_chat_tool makeTimeTool() {
  common_chat_tool tool;
  tool.name = "get_time";
  tool.description = "Get the current time in a city";
  tool.parameters =
      R"({"type":"object","properties":{"city":{"type":"string"}},)"
      R"("required":["city"]})";
  return tool;
}

// Renders any conversation but raises as soon as tools are present, so
// getPrompt() must take its tools-stripped retry path.
constexpr const char* TOOL_REJECTING_TEMPLATE =
    "{%- if tools %}{{ raise_exception('no tools here') }}{%- endif %}"
    "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
    "{%- if add_generation_prompt %}<assistant>{%- endif %}";

// Raises unconditionally under Jinja. The `<|im_start|>` marker inside the
// message makes llama.cpp's legacy renderer recognise it as ChatML, so the
// legacy fallback succeeds instead of throwing.
constexpr const char* ALWAYS_RAISING_TEMPLATE =
    "{{ raise_exception('<|im_start|> always fails') }}";

} // namespace

TEST_F(ChatTemplateUtilsTest, GetPromptExportsQwenThinkingMetadata) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_NE(rendered.prompt.find("<|im_start|>assistant"), std::string::npos);
  EXPECT_EQ(rendered.thinkingStartTag, "<think>");
  EXPECT_EQ(rendered.thinkingEndTag, "</think>");
  EXPECT_EQ(rendered.thinkingEndTags, std::vector<std::string>{"</think>"});
  EXPECT_NE(
      rendered.generationPrompt.find("<|im_start|>assistant"),
      std::string::npos);
  EXPECT_FALSE(rendered.thinkingForcedOpen);
  EXPECT_TRUE(rendered.renderedByJinja);
  EXPECT_FALSE(rendered.toolDefinitionsDropped);
}

// A past call and its result render as the template's own tool-call and
// tool-response blocks, not as text the caller pasted into `content`.
TEST_F(ChatTemplateUtilsTest, GetPromptRendersPastToolCallsNatively) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  common_chat_msg call;
  call.role = "assistant";
  call.tool_calls = {{"get_weather", R"({"city":"Paris"})", "call_1"}};
  common_chat_msg result;
  result.role = "tool";
  result.content = R"({"temp_c":18})";
  result.tool_call_id = "call_1";
  result.tool_name = "get_weather";
  inputs.messages.push_back(call);
  inputs.messages.push_back(result);

  const std::string prompt = getPrompt(tmpls.get(), inputs).prompt;
  const size_t callAt = prompt.find("<tool_call>");
  ASSERT_NE(callAt, std::string::npos) << prompt;
  EXPECT_NE(prompt.find("\"get_weather\"", callAt), std::string::npos)
      << prompt;
  EXPECT_NE(prompt.find("Paris", callAt), std::string::npos) << prompt;
  EXPECT_NE(prompt.find("<tool_response>", callAt), std::string::npos)
      << prompt;
}

TEST_F(ChatTemplateUtilsTest, GetPromptExportsToolGrammarWhenToolsPresent) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos);
  EXPECT_FALSE(rendered.grammar.empty());
  EXPECT_FALSE(rendered.preservedTokens.empty());
  // A lazy grammar without triggers can never activate; the template must
  // supply them whenever it asks for laziness.
  if (rendered.grammarLazy) {
    EXPECT_FALSE(rendered.grammarTriggers.empty());
  }
  EXPECT_TRUE(rendered.renderedByJinja);
  EXPECT_FALSE(rendered.toolDefinitionsDropped);
  EXPECT_EQ(inputs.tools.size(), 1u) << "tools must not be stripped on success";
}

namespace {

// One token per byte, so a count is the rendered prompt's length.
std::vector<llama_token> byteTokens(const std::string& text) {
  return std::vector<llama_token>(text.size(), 0);
}

} // namespace

TEST_F(ChatTemplateUtilsTest, CountRenderedChatTokensCountsTheRender) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const size_t count = countRenderedChatTokens(
      tmpls.get(), inputs.messages, inputs.tools, true, true, byteTokens);

  EXPECT_EQ(count, getPrompt(tmpls.get(), inputs).prompt.size());
}

TEST_F(ChatTemplateUtilsTest, CountRenderedChatTokensIncludesTools) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  const common_chat_templates_inputs inputs = makeQwenInputs();
  const size_t withoutTools = countRenderedChatTokens(
      tmpls.get(), inputs.messages, {}, true, true, byteTokens);
  const size_t withTools = countRenderedChatTokens(
      tmpls.get(),
      inputs.messages,
      {makeWeatherTool()},
      true,
      true,
      byteTokens);

  EXPECT_GT(withTools, withoutTools);
}

// No generation prompt after an assistant turn, as in `tokenizeChat`.
TEST_F(ChatTemplateUtilsTest, CountRenderedChatTokensAfterAnAssistantTurn) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  common_chat_msg answer;
  answer.role = "assistant";
  answer.content = "Paris.";
  inputs.messages.push_back(answer);
  inputs.add_generation_prompt = false;
  const size_t count = countRenderedChatTokens(
      tmpls.get(), inputs.messages, {}, true, true, byteTokens);

  EXPECT_EQ(count, getPrompt(tmpls.get(), inputs).prompt.size());
}

TEST_F(ChatTemplateUtilsTest, CountRenderedChatTokensRejectsInvalidTools) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  const common_chat_templates_inputs inputs = makeQwenInputs();
  EXPECT_THROW(
      (void)countRenderedChatTokens(
          tmpls.get(),
          inputs.messages,
          {makeWeatherTool(), makeWeatherTool()},
          true,
          true,
          byteTokens),
      qvac_errors::StatusError);
}

TEST_F(ChatTemplateUtilsTest, ResolveToolChoicePassesThroughAutoNoneRequired) {
  // Two tools, so "tools are not narrowed" is observable: against a
  // one-element list the size assertion below would hold either way.
  common_chat_tool other = makeWeatherTool();
  other.name = "get_time";
  const std::vector<common_chat_tool> tools{makeWeatherTool(), other};
  EXPECT_EQ(
      resolveToolChoice(std::nullopt, tools).choice,
      COMMON_CHAT_TOOL_CHOICE_AUTO);
  EXPECT_EQ(
      resolveToolChoice(std::string("auto"), tools).choice,
      COMMON_CHAT_TOOL_CHOICE_AUTO);
  EXPECT_EQ(
      resolveToolChoice(std::string("none"), tools).choice,
      COMMON_CHAT_TOOL_CHOICE_NONE);
  const ResolvedToolChoice required =
      resolveToolChoice(std::string("required"), tools);
  EXPECT_EQ(required.choice, COMMON_CHAT_TOOL_CHOICE_REQUIRED);
  EXPECT_EQ(required.tools.size(), 2u) << "tools list is not narrowed";
}

TEST_F(
    ChatTemplateUtilsTest, ResolveToolChoiceNamedFunctionNarrowsAndRequires) {
  common_chat_tool other = makeWeatherTool();
  other.name = "get_time";
  const std::vector<common_chat_tool> tools{makeWeatherTool(), other};
  const ResolvedToolChoice named =
      resolveToolChoice(std::string("get_time"), tools);
  EXPECT_EQ(named.choice, COMMON_CHAT_TOOL_CHOICE_REQUIRED);
  ASSERT_EQ(named.tools.size(), 1u);
  EXPECT_EQ(named.tools[0].name, "get_time");
}

TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceRejectsDuplicateToolNames) {
  common_chat_tool duplicate = makeWeatherTool();
  duplicate.description = "a second, different weather tool";
  const std::vector<common_chat_tool> tools{makeWeatherTool(), duplicate};
  // Rejected even for "auto", where no name is being looked up: the duplicate
  // would still reach the template as two indistinguishable blocks.
  EXPECT_THROW(
      resolveToolChoice(std::nullopt, tools), qvac_errors::StatusError);
  EXPECT_THROW(
      resolveToolChoice(std::string("get_weather"), tools),
      qvac_errors::StatusError);
}

// An exotic name on its own is a warning, not an error: the fold still gives
// it a rule name no other tool claims, so nothing can be shadowed. Only a
// *collision* is rejected — see the next test.
TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceAllowsUnusualToolNames) {
  common_chat_tool odd = makeWeatherTool();
  odd.name = "get weather/now";
  const std::vector<common_chat_tool> tools{odd};
  EXPECT_NO_THROW(resolveToolChoice(std::nullopt, tools));
  EXPECT_EQ(
      resolveToolChoice(std::string("get weather/now"), tools).choice,
      COMMON_CHAT_TOOL_CHOICE_REQUIRED);
}

// Two names that fold to one grammar rule are rejected before rendering or
// sampling. `get_weather` and `get-weather` both become `get-weather` under
// fabric's `rule_name()`, and every handler that builds a tool grammar
// registers its rules as `"tool-" + name` — so both refs would resolve to the
// last rule registered, constraining a call to one tool with the other's
// argument schema while both stay advertised in the prompt.
//
// The argument schemas differ on purpose: with identical schemas the case
// could pass merely because either shadowed rule happens to accept the same
// payload, which would make the test blind to the bug it exists for.
TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceRejectsFoldedRuleNameCollision) {
  common_chat_tool underscored = makeWeatherTool();
  underscored.name = "get_weather";
  underscored.parameters =
      R"({"type":"object","properties":{"city":{"type":"string"}},"required":["city"]})";
  common_chat_tool hyphenated = makeWeatherTool();
  hyphenated.name = "get-weather";
  hyphenated.parameters =
      R"({"type":"object","properties":{"lat":{"type":"number"},"lon":{"type":"number"}},"required":["lat","lon"]})";
  const std::vector<common_chat_tool> tools{underscored, hyphenated};

  // Rejected under every choice that leaves both tools advertised, which is
  // where the shadowing bites; a named choice narrows to one tool, but the
  // check runs before the narrowing so it is refused there too.
  EXPECT_THROW(
      resolveToolChoice(std::nullopt, tools), qvac_errors::StatusError);
  EXPECT_THROW(
      resolveToolChoice(std::string("required"), tools),
      qvac_errors::StatusError);
  EXPECT_THROW(
      resolveToolChoice(std::string("get_weather"), tools),
      qvac_errors::StatusError);

  // Either tool alone is fine: the rejection is about the pair, not about
  // underscores or hyphens in a name.
  EXPECT_NO_THROW(resolveToolChoice(std::nullopt, {underscored}));
  EXPECT_NO_THROW(resolveToolChoice(std::nullopt, {hyphenated}));
}

// A run of unsafe bytes folds to a single '-' in fabric, so `a__b` and `a-b`
// collide while `a__b` and `a-_b` (which folds to `a--b`) do not. Pinned
// because getting the run-collapse wrong in either direction turns the check
// above into a false negative or a false positive.
TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceFoldCollapsesRunsOfUnsafeBytes) {
  auto named = [](const char* name) {
    common_chat_tool tool = makeWeatherTool();
    tool.name = name;
    return tool;
  };
  EXPECT_THROW(
      resolveToolChoice(std::nullopt, {named("a__b"), named("a-b")}),
      qvac_errors::StatusError)
      << "a run of unsafe bytes collapses to one '-'";
  EXPECT_NO_THROW(
      resolveToolChoice(std::nullopt, {named("a__b"), named("a-_b")}))
      << "'a-_b' folds to 'a--b', which is a different rule";
}

// The three `tool_choice` mode words are matched before any function lookup,
// so a tool carrying one could be advertised and yet never be selectable.
// Rejected at declaration time to keep the invariant that every accepted
// definition can be named.
TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceRejectsReservedToolNames) {
  for (const char* reserved : {"auto", "none", "required"}) {
    common_chat_tool tool = makeWeatherTool();
    tool.name = reserved;
    const std::vector<common_chat_tool> tools{tool};
    EXPECT_THROW(
        resolveToolChoice(std::nullopt, tools), qvac_errors::StatusError)
        << "tool named " << reserved << " must be rejected under auto";
    // And the mode words keep their mode meaning rather than being read as a
    // reference to the tool that tried to claim them.
    EXPECT_THROW(
        resolveToolChoice(std::string(reserved), tools),
        qvac_errors::StatusError)
        << "tool named " << reserved << " must be rejected when named";
  }

  // The reservation is exact: only these three strings, and only in full.
  common_chat_tool nearMiss = makeWeatherTool();
  nearMiss.name = "auto_select";
  EXPECT_NO_THROW(resolveToolChoice(std::nullopt, {nearMiss}));
}

// An empty name is unselectable from both directions — the JS layer rejects
// `tool_choice: ""` outright, and natively an empty choice is read as `auto` —
// so it breaks the same invariant as a reserved name and is rejected with it.
// It would also give the tool the bare `"tool-"` grammar rule.
TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceRejectsAnEmptyToolName) {
  common_chat_tool unnamed = makeWeatherTool();
  unnamed.name = "";
  EXPECT_THROW(
      resolveToolChoice(std::nullopt, {unnamed}), qvac_errors::StatusError)
      << "an unnameable tool must not be accepted under auto";
  EXPECT_THROW(
      resolveToolChoice(std::string("required"), {unnamed}),
      qvac_errors::StatusError);

  // Rejected as a single declaration, not only as a pair: two empty names
  // already fold to the same rule and would trip the collision check instead,
  // which is what hid this.
  common_chat_tool alsoUnnamed = makeWeatherTool();
  alsoUnnamed.name = "";
  alsoUnnamed.description = "a second unnamed tool";
  EXPECT_THROW(
      resolveToolChoice(std::nullopt, {unnamed, alsoUnnamed}),
      qvac_errors::StatusError);
}

TEST_F(ChatTemplateUtilsTest, ResolveToolChoiceRejectsUnknownOrToolless) {
  const std::vector<common_chat_tool> tools{makeWeatherTool()};
  EXPECT_THROW(
      resolveToolChoice(std::string("GET_WEATHER"), tools),
      qvac_errors::StatusError)
      << "function names are case-sensitive";
  EXPECT_THROW(
      resolveToolChoice(std::string("required"), {}), qvac_errors::StatusError);
  EXPECT_NO_THROW(resolveToolChoice(std::string("none"), {}));
}

TEST_F(ChatTemplateUtilsTest, GetPromptRequiredToolChoiceMakesGrammarEager) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  inputs.tool_choice = COMMON_CHAT_TOOL_CHOICE_REQUIRED;
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_FALSE(rendered.grammar.empty());
  EXPECT_FALSE(rendered.grammarLazy) << "required must not wait for a trigger";
}

TEST_F(ChatTemplateUtilsTest, GetPromptNoneToolChoiceKeepsToolsDropsGrammar) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  inputs.tool_choice = COMMON_CHAT_TOOL_CHOICE_NONE;
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos)
      << "none keeps the tool definitions in the prompt";
  EXPECT_TRUE(rendered.grammar.empty());
}

// Pins why the addon never hands a per-request json_schema to the template:
// fabric short-circuits on `has_response_format` and returns a
// response-format-only parser, so the rendered grammar excludes tool calls
// rather than composing with them.
TEST_F(ChatTemplateUtilsTest, TemplateResponseFormatExcludesToolCalls) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs plain = makeQwenInputs();
  plain.tools = {makeWeatherTool()};
  const PromptRenderResult toolsOnly = getPrompt(tmpls.get(), plain);
  ASSERT_FALSE(toolsOnly.grammar.empty());

  common_chat_templates_inputs withSchema = makeQwenInputs();
  withSchema.tools = {makeWeatherTool()};
  withSchema.json_schema =
      R"({"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]})";
  const PromptRenderResult withResponseFormat =
      getPrompt(tmpls.get(), withSchema);

  EXPECT_NE(withResponseFormat.grammar, toolsOnly.grammar)
      << "a response format must replace the tool-call grammar, not extend it";
}

namespace {

// Selects fabric's Inkling handler (`<|message_user|>` and
// `<|content_image|>`): every block, thinking or not, ends with
// `<|end_message|>`.
constexpr const char* INKLING_STYLE_TEMPLATE =
    "{%- for m in messages -%}"
    "{%- if m.role == 'user' -%}<|message_user|>"
    "{%- else -%}<|message_model|>{%- endif -%}"
    "{%- if m.content is string -%}"
    "<|content_text|>{{ m.content }}<|end_message|>"
    "{%- else -%}<|content_image|><|end_message|>{%- endif -%}"
    "{%- endfor -%}";

} // namespace

constexpr const char* TITLE_SCHEMA =
    R"({"type":"object","properties":{"title":{"type":"string"}},"required":["title"]})";

TEST_F(ChatTemplateUtilsTest, TemplateFramesResponseFormatOnlyForInkling) {
  common_chat_templates_ptr inkling =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  ASSERT_NE(inkling, nullptr);
  EXPECT_TRUE(isInklingTemplate(inkling.get()));

  common_chat_templates_ptr qwen = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(qwen, nullptr);
  EXPECT_FALSE(isInklingTemplate(qwen.get()));
  EXPECT_FALSE(isInklingTemplate(nullptr));
}

// The template's response-format grammar must let the answer open its text
// block before the JSON, or the JSON lands outside it and fills with junk.
TEST_F(ChatTemplateUtilsTest, InklingResponseFormatGrammarOpensTextBlock) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.json_schema = TITLE_SCHEMA;
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.responseFormatRendered);
  EXPECT_FALSE(rendered.grammarLazy);
  EXPECT_NE(rendered.grammar.find("<|content_text|>"), std::string::npos)
      << rendered.grammar;
  EXPECT_NE(rendered.grammar.find("title"), std::string::npos)
      << "the schema must still constrain the reply";
}

// With thinking off fabric's grammar must not admit a thinking block: the
// Inkling templates ask for thinking anyway, and the model would spend
// `predict` before it reaches the JSON.
TEST_F(
    ChatTemplateUtilsTest,
    InklingResponseFormatWithoutThinkingHasNoThinkingBlock) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.enable_thinking = false;
  inputs.json_schema = TITLE_SCHEMA;
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.responseFormatRendered);
  EXPECT_FALSE(rendered.grammarLazy);
  EXPECT_EQ(rendered.grammar.find("<|content_thinking|>"), std::string::npos)
      << rendered.grammar;
  EXPECT_NE(rendered.grammar.find("<|content_text|>"), std::string::npos)
      << rendered.grammar;
}

// Other templates keep fabric's render untouched, thinking off or not.
TEST_F(ChatTemplateUtilsTest, NonInklingResponseFormatGrammarNotReplaced) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.enable_thinking = false;
  inputs.json_schema = TITLE_SCHEMA;
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_EQ(rendered.grammar.find("<|content_text|>"), std::string::npos);
}

TEST_F(ChatTemplateUtilsTest, RenderWithoutJsonSchemaIsNotResponseFormat) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  EXPECT_FALSE(getPrompt(tmpls.get(), inputs).responseFormatRendered);
}

TEST_F(ChatTemplateUtilsTest, GetPromptWithoutToolsExportsNoGrammar) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.grammar.empty());
  EXPECT_FALSE(rendered.grammarLazy);
  EXPECT_TRUE(rendered.grammarTriggers.empty());
  // preservedTokens is deliberately not asserted empty: the template also
  // preserves its reasoning tags (<think>, </think>) with no tools present.
}

TEST_F(ChatTemplateUtilsTest, GetPromptFlagsToolDefinitionsDropped) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, TOOL_REJECTING_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.toolDefinitionsDropped);
  EXPECT_TRUE(rendered.renderedByJinja);
  EXPECT_TRUE(inputs.tools.empty())
      << "stripped tools must not leak to callers";
  EXPECT_NE(rendered.prompt.find("<user>"), std::string::npos);
  EXPECT_TRUE(rendered.grammar.empty());
}

// The silent case, and the one a successful render used to hide: a template
// that never references `tools` *or* tool calls renders happily and leaves the
// definitions out. Nothing downstream can tell that apart from a tools-aware
// render, which is exactly what `toolDefinitionsDropped` exists to answer.
//
// Not an exotic template: any GGUF whose embedded template has no tools branch
// behaves this way, which is most models not tuned for tool calling.
TEST_F(ChatTemplateUtilsTest, GetPromptFlagsAToolsIgnoringJinjaTemplate) {
  // Renders the conversation correctly and mentions neither tools nor tool
  // calls, so fabric's caps report support for neither.
  constexpr const char* kToolsIgnoringTemplate =
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kToolsIgnoringTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.renderedByJinja)
      << "the render succeeded; this is not the legacy fallback";
  EXPECT_EQ(rendered.prompt.find("get_weather"), std::string::npos)
      << "the tool never reached the prompt: " << rendered.prompt;
  EXPECT_TRUE(rendered.toolDefinitionsDropped)
      << "a successful render that omitted the tools must still report the "
         "drop, or the caller is told its tools were fine";
  EXPECT_TRUE(inputs.tools.empty())
      << "omitted tools must not leak to callers, or a tool grammar could be "
         "applied for definitions the model never read";
}

// The masking case, and the reason a substring scan cannot carry this flag on
// its own: the *same* tools-ignoring template, with the tool's name occurring
// in ordinary conversation text. A check that reads "the prompt names a tool,
// so the tools were rendered" reports no drop here and tells the caller its
// definitions were fine when the template never referenced them.
//
// A user can name a tool in prose, which is what this covers.
// `GetPromptFlagsAMaskedNameFromReplayedToolCalls` below covers the shape that
// makes masking routine rather than incidental.
TEST_F(ChatTemplateUtilsTest, GetPromptFlagsAToolNameFromTheConversation) {
  constexpr const char* kToolsIgnoringTemplate =
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kToolsIgnoringTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.messages = {common_chat_msg{
      /* role = */ "user",
      /* content = */ "please call get_weather for Paris",
  }};
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_TRUE(rendered.renderedByJinja);
  EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos)
      << "precondition: the name is in the prompt, from the user's text";
  EXPECT_TRUE(rendered.toolDefinitionsDropped)
      << "the template references tools nowhere; the name in the prompt came "
         "from the conversation, not from a rendered definition";
  EXPECT_TRUE(inputs.tools.empty())
      << "a masked omission must strip the tools like any other omission";
}

// Masking as the *ordinary* case rather than an odd one, which is what
// makes the substring scan untenable rather than merely imperfect.
//
// A tools-describing template whose definitions block is guarded on the
// conversation shape (the QVAC-23251 shape again) renders the message
// history either way. So the moment the loop takes its second turn, the
// history replays `tool_calls[].name`, the prompt carries the tool's own
// name, and the guard has still dropped every definition. Every
// multi-turn tool conversation on such a template reaches this state; a
// name-in-the-prompt check reports no drop for all of them.
TEST_F(ChatTemplateUtilsTest, GetPromptFlagsAMaskedNameFromReplayedToolCalls) {
  // Describes tools (so fabric applies no tool-call fallback of its own) and
  // renders call history, but emits the definitions only for a user-first
  // conversation.
  // `<def>` rather than `<tool>` for the definitions: `tool` is also a message
  // role, so `<{{ m.role }}>` would emit the same marker for the result turn.
  constexpr const char* kUserFirstWithHistoryTemplate =
      "{%- if messages[0].role == 'user' and tools %}"
      "{%- for t in tools %}<def>{{ t.function.name }}</def>{%- endfor %}"
      "{%- endif %}"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}"
      "{%- for c in m.tool_calls %}<call>{{ c.function.name }}</call>"
      "{%- endfor %}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kUserFirstWithHistoryTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_msg system;
  system.role = "system";
  system.content = "You are helpful.";
  common_chat_msg ask;
  ask.role = "user";
  ask.content = "What is the weather in Paris?";
  common_chat_msg call;
  call.role = "assistant";
  call.tool_calls = {common_chat_tool_call{
      /* name = */ "get_weather",
      /* arguments = */ R"({"city":"Paris"})",
      /* id = */ "call_1",
  }};
  common_chat_msg result;
  result.role = "tool";
  result.tool_name = "get_weather";
  result.content = "17C";

  // System-first, so the guard drops the definitions for this render.
  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.messages = {system, ask, call, result};
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_EQ(rendered.prompt.find("<def>"), std::string::npos)
      << "precondition: the guard dropped the definitions: " << rendered.prompt;
  EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos)
      << "precondition: the replayed call still put the name in the prompt: "
      << rendered.prompt;
  EXPECT_TRUE(rendered.toolDefinitionsDropped)
      << "a replayed tool call is not a rendered definition; removing the "
         "tools leaves this prompt byte-identical: "
      << rendered.prompt;
  EXPECT_TRUE(inputs.tools.empty())
      << "a masked omission must strip the tools like any other omission";
}

// The other direction of the same check, so the masking fix cannot be
// satisfied by reporting a drop for everything: a template that really does
// render the definitions, on a conversation that also names the tool. The
// differential render is what separates this from the case above — removing
// the tools changes this prompt and leaves the masked one identical.
TEST_F(ChatTemplateUtilsTest, GetPromptFlagsAMaskedNameOnARenderingTemplate) {
  constexpr const char* kToolsRenderingTemplate =
      "{%- if tools %}{%- for t in tools %}<tool>{{ t.function.name }}</tool>"
      "{%- endfor %}{%- endif %}"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kToolsRenderingTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.messages = {common_chat_msg{
      /* role = */ "user",
      /* content = */ "please call get_weather for Paris",
  }};
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_FALSE(rendered.toolDefinitionsDropped)
      << "the template rendered <tool>get_weather</tool>; a conversation that "
         "also names the tool must not turn that into a reported drop";
  EXPECT_FALSE(inputs.tools.empty())
      << "a rendered tool list must survive for the grammar to constrain";
}

// A tools-capable template that omits the definitions for *this* conversation.
// The guard fires on a leading user turn, which fabric's own capability probe
// supplies (common/jinja/caps.cpp feeds a synthetic user-first conversation),
// so `supports_tools` reports true — while a request whose first message is a
// system turn renders with no tools at all. A capability answer reports no
// drop here; only looking at what was rendered catches it.
//
// This is the shape QVAC-23251 hit, where the Qwen3.5 template rejected a
// prefix primed without a user turn. That template raised and so was caught by
// the retry path; one that silently omits instead needs this.
TEST_F(ChatTemplateUtilsTest, GetPromptFlagsAConditionalOmissionForThisRender) {
  constexpr const char* kUserFirstToolsTemplate =
      "{%- if messages[0].role == 'user' and tools %}"
      "{%- for t in tools %}<tool>{{ t.function.name }}</tool>{%- endfor %}"
      "{%- endif %}"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kUserFirstToolsTemplate);
  ASSERT_NE(tmpls, nullptr);

  // Same template, two conversations. User-first renders the tools.
  {
    common_chat_templates_inputs inputs = makeQwenInputs();
    inputs.tools = {makeWeatherTool()};
    const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
    EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos)
        << rendered.prompt;
    EXPECT_FALSE(rendered.toolDefinitionsDropped)
        << "the tools were rendered for this conversation";
  }

  // System-first does not, though the template is just as capable.
  {
    common_chat_templates_inputs inputs = makeQwenInputs();
    inputs.messages.insert(
        inputs.messages.begin(),
        common_chat_msg{/* role = */ "system", /* content = */ "Be brief."});
    inputs.tools = {makeWeatherTool()};
    const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
    EXPECT_EQ(rendered.prompt.find("get_weather"), std::string::npos)
        << "the guard did not fire, so nothing named the tool: "
        << rendered.prompt;
    EXPECT_TRUE(rendered.toolDefinitionsDropped)
        << "a capability check reports no drop here; the flag has to describe "
           "this render";
    EXPECT_TRUE(inputs.tools.empty())
        << "omitted tools must not leak to callers";
  }
}

// The other side of the same guard: a template that *does* describe tools must
// not be reported as dropping them. Without this the check would turn every
// tools request into a false positive, which is worse than the false negative
// it was added to fix.
TEST_F(ChatTemplateUtilsTest, GetPromptDoesNotFlagAToolsAwareTemplate) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_FALSE(rendered.toolDefinitionsDropped);
  EXPECT_NE(rendered.prompt.find("get_weather"), std::string::npos)
      << "the tool must be in the prompt: " << rendered.prompt;
  EXPECT_EQ(inputs.tools.size(), 1u) << "tools must not be stripped";
}

// A rendered definition the name scan cannot see. The template emits every
// tool it was given, upper-cased — a stand-in for the transforms a real
// template applies: a case fold, `\uXXXX`-escaped JSON from `tojson` on a
// non-ASCII name, a serialiser that splits the name across tokens.
//
// `resolveToolChoice` accepts unusual names (see
// `ResolveToolChoiceAllowsUnusualToolNames`), so this is reachable rather
// than theoretical. The consequence of getting it wrong is the worst the flag
// has: a reported drop strips the caller's tool list, disarms the grammar,
// and turns an explicit `tool_choice: "required"` into a thrown error — for a
// render that showed the model every definition it asked for.
TEST_F(ChatTemplateUtilsTest, GetPromptDoesNotFlagATransformedToolName) {
  constexpr const char* kUpperCasingTemplate =
      "{%- if tools %}{%- for t in tools %}"
      "<def>{{ t.function.name | upper }}</def>{%- endfor %}{%- endif %}"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kUpperCasingTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  ASSERT_NE(rendered.prompt.find("GET_WEATHER"), std::string::npos)
      << "precondition: the definition was rendered: " << rendered.prompt;
  ASSERT_EQ(rendered.prompt.find("get_weather"), std::string::npos)
      << "precondition: a substring scan cannot see it: " << rendered.prompt;
  EXPECT_FALSE(rendered.toolDefinitionsDropped)
      << "removing the tools changes this prompt, so nothing was dropped; a "
         "name scan reports a drop here and strips a tool list the template "
         "rendered in full";
  EXPECT_EQ(inputs.tools.size(), 1u)
      << "a rendered tool list must survive for the grammar to constrain";
}

// The documented residual, pinned so it cannot widen unnoticed. Two tools
// supplied, one rendered: the render changed, so the flag reports no drop —
// which is what the contract on `toolDefinitionsDropped` says `false` means
// and does not mean. Closing this needs the renderer to say what it consumed.
//
// The consequence is worth seeing in one place: the tools are *not* stripped,
// so the grammar still admits `get_time`, and the model can be constrained to
// call a tool whose definition it was never shown.
TEST_F(ChatTemplateUtilsTest, GetPromptDoesNotFlagAPartialToolRender) {
  constexpr const char* kFirstToolOnlyTemplate =
      "{%- if tools %}<def>{{ tools[0].function.name }}</def>{%- endif %}"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kFirstToolOnlyTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool(), makeTimeTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  ASSERT_NE(rendered.prompt.find("get_weather"), std::string::npos)
      << "precondition: the first definition was rendered: " << rendered.prompt;
  ASSERT_EQ(rendered.prompt.find("get_time"), std::string::npos)
      << "precondition: the second was not: " << rendered.prompt;
  EXPECT_FALSE(rendered.toolDefinitionsDropped)
      << "a partial render is not an omission under the documented contract; "
         "`false` never promised the model saw every definition";
  EXPECT_EQ(inputs.tools.size(), 2u)
      << "the caller keeps both tools, so the grammar admits a call to the "
         "definition the prompt never carried — the residual this pins";
}

// The probe's failure path, which the contract has to state rather than
// leave to chance. A template that cannot render without tools raises when
// `renderIsUnchangedWithoutTools` clears them, and an exception is not
// evidence either way.
//
// It resolves to "not dropped" for one reason: the flag *strips the caller's
// tool list*, so the conservative answer is the one that leaves the request
// alone. It is also the better guess — a template that raises once `tools` is
// gone is one that dereferences `tools` unconditionally.
TEST_F(ChatTemplateUtilsTest, GetPromptDoesNotFlagADropWhenTheProbeRaises) {
  // Needs tools to render at all, yet names none of them in the output, so
  // the name scan cannot settle it and the probe is what runs.
  constexpr const char* kToolsRequiredTemplate =
      "{%- if not tools %}{{ raise_exception('tools are required') }}"
      "{%- endif %}<count>{{ tools | length }}</count>"
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kToolsRequiredTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  ASSERT_TRUE(rendered.renderedByJinja)
      << "precondition: the with-tools render succeeded";
  ASSERT_EQ(rendered.prompt.find("get_weather"), std::string::npos)
      << "precondition: no name in the prompt, so the probe decides: "
      << rendered.prompt;
  EXPECT_FALSE(rendered.toolDefinitionsDropped)
      << "a raising probe is not proof of omission, and this flag strips the "
         "caller's tools, so it must not fire on one";
  EXPECT_EQ(inputs.tools.size(), 1u)
      << "an unprovable case must leave the caller's tools alone";
}

// What a reported drop leaves in `rendered.grammar`, asserted rather than
// assumed. Two reviewers disagreed on it: the tool-grammar gate reads the
// post-render tool list, so if fabric returns a tool grammar for a template
// that rendered no definitions, the strip is load-bearing; if the grammar is
// always empty here, the strip is belt-and-braces. Either way the gate must
// read the stripped list, and this records which world we are in.
//
// `GetPromptFlagsToolDefinitionsDropped` asserts an empty grammar only for
// the tools-*rejecting* retry path, which is a different branch: there the
// prompt is re-rendered with no tools at all.
TEST_F(ChatTemplateUtilsTest, GetPromptDropOnASilentTemplateExportsNoGrammar) {
  constexpr const char* kToolsIgnoringTemplate =
      "{%- for m in messages %}<{{ m.role }}>{{ m.content }}{%- endfor %}"
      "{%- if add_generation_prompt %}<assistant>{%- endif %}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, kToolsIgnoringTemplate);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.tools = {makeWeatherTool()};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  ASSERT_TRUE(rendered.toolDefinitionsDropped)
      << "precondition: the silent-omission path: " << rendered.prompt;
  ASSERT_TRUE(inputs.tools.empty()) << "precondition: the tools were stripped";
  EXPECT_TRUE(rendered.grammar.empty())
      << "a template that rendered no definitions must not also hand back a "
         "tool grammar; if this ever fails, the stripped list gating "
         "configureTemplateDerivedSampling is the only thing preventing a "
         "grammar for tools the model never read: "
      << rendered.grammar;
}

TEST_F(ChatTemplateUtilsTest, GetPromptLegacyFallbackMarksProvenance) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, ALWAYS_RAISING_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeQwenInputs();
  // The legacy renderer echoes the caller's grammar back untouched; it must
  // arrive tagged as non-Jinja so it is never mistaken for a tool grammar.
  inputs.grammar = "root ::= \"x\"";
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);

  EXPECT_FALSE(rendered.renderedByJinja);
  EXPECT_FALSE(inputs.use_jinja);
  EXPECT_EQ(rendered.grammar, "root ::= \"x\"");
  EXPECT_FALSE(rendered.prompt.empty());
}

TEST_F(ChatTemplateUtilsTest, ThinkingForcedOpenTextUsesTemplateSuffix) {
  EXPECT_EQ(
      getThinkingForcedOpenText("<|assistant|>\n<reason>\n", "<reason>"),
      "<reason>\n");
}

TEST_F(ChatTemplateUtilsTest, ThinkingForcedOpenTextFallsBackToStartTag) {
  EXPECT_EQ(
      getThinkingForcedOpenText("<|assistant|>\n", "<reason>"), "<reason>");
}

TEST_F(ChatTemplateUtilsTest, ThinkingForcedOpenTextEmptyWithoutStartTag) {
  EXPECT_EQ(getThinkingForcedOpenText("<|assistant|>\n", ""), "");
}

// `requireToolChoiceHonoured` is the whole fail-closed rule for an explicit
// tool_choice. It takes four plain values, so every path is testable with no
// model — which is what makes its previous zero coverage worth closing.
TEST(RequireToolChoiceHonouredTest, RequiredThrowsWhenDefinitionsDropped) {
  EXPECT_THROW(
      requireToolChoiceHonoured(
          COMMON_CHAT_TOOL_CHOICE_REQUIRED,
          /* toolDefinitionsDropped = */ true,
          /* toolGrammarApplied = */ true,
          "[test]"),
      qvac_errors::StatusError);
}

TEST(RequireToolChoiceHonouredTest, RequiredThrowsWhenNoGrammarApplied) {
  EXPECT_THROW(
      requireToolChoiceHonoured(
          COMMON_CHAT_TOOL_CHOICE_REQUIRED,
          /* toolDefinitionsDropped = */ false,
          /* toolGrammarApplied = */ false,
          "[test]"),
      qvac_errors::StatusError);
}

TEST(RequireToolChoiceHonouredTest, RequiredAcceptsAnAppliedGrammar) {
  EXPECT_NO_THROW(requireToolChoiceHonoured(
      COMMON_CHAT_TOOL_CHOICE_REQUIRED,
      /* toolDefinitionsDropped = */ false,
      /* toolGrammarApplied = */ true,
      "[test]"));
}

// AUTO tolerates a prose answer by definition and NONE asked for no
// constraint, so neither can be violated however the render turned out.
TEST(RequireToolChoiceHonouredTest, AutoAndNoneNeverThrow) {
  for (const bool dropped : {false, true}) {
    for (const bool applied : {false, true}) {
      EXPECT_NO_THROW(requireToolChoiceHonoured(
          COMMON_CHAT_TOOL_CHOICE_AUTO, dropped, applied, "[test]"))
          << "dropped=" << dropped << " applied=" << applied;
      EXPECT_NO_THROW(requireToolChoiceHonoured(
          COMMON_CHAT_TOOL_CHOICE_NONE, dropped, applied, "[test]"))
          << "dropped=" << dropped << " applied=" << applied;
    }
  }
}

// `forLogMessage` and `toLowerAscii` are declared in `utils/LogSafeString.hpp`,
// so their tests live in `test_log_safe_string.cpp` — one test file per header,
// as elsewhere in this directory.

// A template that reads an earlier answer's reasoning only from
// `reasoning_content` (DeepSeek V4, Gemma 4) prints inline reasoning as part
// of the answer. Moved out of `content`, it is the template's to drop.
TEST_F(ChatTemplateUtilsTest, ReasoningMovedOutOfContentIsTheTemplatesToDrop) {
  constexpr const char* REASONING_FIELD_TEMPLATE =
      "{%- for m in messages -%}"
      "<{{ m.role }}>{{ m.content }}"
      "{%- endfor -%}"
      "{%- if add_generation_prompt -%}<assistant>{%- endif -%}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, REASONING_FIELD_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);
  common_chat_templates_inputs inputs;
  inputs.use_jinja = true;
  inputs.add_generation_prompt = true;
  inputs.messages.resize(3);
  inputs.messages[0].role = "user";
  inputs.messages[0].content = "Name three colours.";
  inputs.messages[1].role = "assistant";
  inputs.messages[1].content =
      "<think>\nI reason here.\n</think>\n\nRed, green, blue.";
  inputs.messages[2].role = "user";
  inputs.messages[2].content = "Which is warmest?";

  const std::string inline_ = getPrompt(tmpls.get(), inputs).prompt;
  EXPECT_NE(inline_.find("I reason here."), std::string::npos);

  moveReasoningOutOfContent(
      inputs.messages, ReasoningTags{.open = "<think>", .close = "</think>"});
  const std::string split = getPrompt(tmpls.get(), inputs).prompt;
  EXPECT_EQ(split.find("I reason here."), std::string::npos) << split;
  EXPECT_NE(split.find("<assistant>Red, green, blue."), std::string::npos)
      << split;
}

// The markers for cutting an earlier answer's reasoning come from the
// template itself, as llama-server reads them, so a template outside the
// family table gets its own; the table is only the fallback.
TEST_F(ChatTemplateUtilsTest, HistoryReasoningTagsComeFromTheTemplate) {
  common_chat_templates_ptr qwen = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  const auto qwenTags = historyReasoningTags(qwen.get(), nullptr, true);
  ASSERT_TRUE(qwenTags.has_value());
  EXPECT_EQ(qwenTags->open, "<think>");
  EXPECT_EQ(qwenTags->close, "</think>");

  constexpr const char* CUSTOM_REASONING_TEMPLATE =
      "{%- for m in messages -%}"
      "{%- if m.role == 'assistant' -%}<|assistant|>"
      "{%- if m.reasoning_content -%}"
      "<reason>{{ m.reasoning_content }}</reason>"
      "{%- endif -%}{{ m.content }}<|end|>"
      "{%- else -%}<|{{ m.role }}|>{{ m.content }}<|end|>{%- endif -%}"
      "{%- endfor -%}"
      "{%- if add_generation_prompt -%}<|assistant|>{%- endif -%}";
  common_chat_templates_ptr custom =
      common_chat_templates_init(nullptr, CUSTOM_REASONING_TEMPLATE);
  const auto customTags = historyReasoningTags(custom.get(), nullptr, true);
  ASSERT_TRUE(customTags.has_value());
  EXPECT_EQ(customTags->open, "<reason>");
  EXPECT_EQ(customTags->close, "</reason>");

  // No reasoning in the template and no family entry: nothing to cut.
  constexpr const char* PLAIN_TEMPLATE =
      "{%- for m in messages -%}<|{{ m.role }}|>{{ m.content }}<|end|>"
      "{%- endfor -%}"
      "{%- if add_generation_prompt -%}<|assistant|>{%- endif -%}";
  common_chat_templates_ptr plain =
      common_chat_templates_init(nullptr, PLAIN_TEMPLATE);
  EXPECT_FALSE(historyReasoningTags(plain.get(), nullptr, true).has_value());
  // Without Jinja the template reports nothing; only the table applies.
  EXPECT_FALSE(historyReasoningTags(qwen.get(), nullptr, false).has_value());

  // Harmony channels are not a block followed by the answer; left whole.
  constexpr const char* HARMONY_STYLE_TEMPLATE =
      "{%- for m in messages -%}<|start|>{{ m.role }}"
      "{%- if m.role == 'assistant' and m.reasoning_content -%}"
      "<|channel|>analysis<|message|>{{ m.reasoning_content }}<|end|>"
      "<|start|>assistant{%- endif -%}"
      "<|channel|>final<|message|>{{ m.content }}<|end|>{%- endfor -%}"
      "{%- if add_generation_prompt -%}<|start|>assistant{%- endif -%}";
  common_chat_templates_ptr harmony =
      common_chat_templates_init(nullptr, HARMONY_STYLE_TEMPLATE);
  EXPECT_FALSE(historyReasoningTags(harmony.get(), nullptr, true).has_value());
}

// Inkling frames thinking, text and tool calls with special tokens. The
// render reports them as preserved without tools too, so generation can
// render them for a request that declares none.
TEST_F(ChatTemplateUtilsTest, GetPromptExportsInklingMarkersWithoutTools) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  common_chat_templates_inputs inputs;
  inputs.use_jinja = true;
  common_chat_msg user;
  user.role = "user";
  user.content = "Hi";
  inputs.messages = {user};

  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
  EXPECT_EQ(
      rendered.preservedTokens,
      (std::vector<std::string>{
          "<|message_model|>",
          "<|content_thinking|>",
          "<|content_text|>",
          "<|content_invoke_tool_json|>",
          "<|end_message|>"}));
}

// Inkling's thinking close, `<|end_message|>`, ends its answer blocks too, so
// it cannot mark where reasoning stops in a replayed answer: a text-only
// answer would move into `reasoning_content`. No tags, so history is left
// whole, as for Harmony.
TEST_F(
    ChatTemplateUtilsTest, HistoryReasoningTagsSkipACloseThatEndsEveryBlock) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  common_chat_templates_inputs inputs;
  inputs.use_jinja = true;
  common_chat_msg user;
  user.role = "user";
  user.content = "Hi";
  inputs.messages = {user};
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
  ASSERT_EQ(rendered.thinkingStartTag, "<|content_thinking|>");
  ASSERT_EQ(rendered.thinkingEndTag, "<|end_message|>");

  EXPECT_FALSE(historyReasoningTags(tmpls.get(), nullptr, true).has_value());

  // Also when the template wraps the user text, here in quotes.
  constexpr const char* QUOTED_INKLING_STYLE_TEMPLATE =
      "{%- for m in messages -%}"
      "{%- if m.role == 'user' -%}<|message_user|>"
      "{%- else -%}<|message_model|>{%- endif -%}"
      "{%- if m.content is string -%}"
      "<|content_text|>\"{{ m.content }}\"<|end_message|>"
      "{%- else -%}<|content_image|><|end_message|>{%- endif -%}"
      "{%- endfor -%}";
  common_chat_templates_ptr quoted =
      common_chat_templates_init(nullptr, QUOTED_INKLING_STYLE_TEMPLATE);
  EXPECT_FALSE(historyReasoningTags(quoted.get(), nullptr, true).has_value());
}

// A default system prompt that names the tag pair (as SmolLM3's does) puts the
// close tag in the prompt without ending a message with it, so the tags stay.
TEST_F(
    ChatTemplateUtilsTest,
    HistoryReasoningTagsKeepATagPairNamedInADefaultSystemPrompt) {
  constexpr const char* DEFAULT_SYSTEM_TEMPLATE =
      "{%- if messages[0].role != 'system' -%}"
      "<|system|>Reply as <reason> thoughts </reason> answer.<|end|>"
      "{%- endif -%}"
      "{%- for m in messages -%}"
      "{%- if m.role == 'assistant' -%}<|assistant|>"
      "{%- if m.reasoning_content -%}"
      "<reason>{{ m.reasoning_content }}</reason>"
      "{%- endif -%}{{ m.content }}<|end|>"
      "{%- else -%}<|{{ m.role }}|>{{ m.content }}<|end|>{%- endif -%}"
      "{%- endfor -%}"
      "{%- if add_generation_prompt -%}<|assistant|>{%- endif -%}";
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, DEFAULT_SYSTEM_TEMPLATE);
  const auto tags = historyReasoningTags(tmpls.get(), nullptr, true);
  ASSERT_TRUE(tags.has_value());
  EXPECT_EQ(tags->open, "<reason>");
  EXPECT_EQ(tags->close, "</reason>");
}

// llama-server's `accept_special_token` on a real vocabulary: a control token
// is rendered when preserved or under `special`; a preserved
// end-of-generation token is not.
TEST(RendersTokenAsTextTest, RendersPreservedControlTokensOnly) {
  const test_common::TestModelPath modelPath(
      "Qwen3.5-0.8B-Q8_0.gguf",
      "QWEN35_MODEL_PATH",
      test_common::TestModelPath::OnMissing::Fail);
  ASSERT_TRUE(modelPath.found()) << modelPath.missingMessage();
  auto params = llama_model_default_params();
  params.vocab_only = true;
  params.n_gpu_layers = 0;
  std::unique_ptr<llama_model, decltype(&llama_model_free)> model(
      llama_model_load_from_file(modelPath.path.c_str(), params),
      llama_model_free);
  ASSERT_NE(model, nullptr);
  const llama_vocab* vocab = llama_model_get_vocab(model.get());
  const Tokenizer tokenize = [vocab](const std::string& text) {
    return common_tokenize(vocab, text, false, true);
  };

  const std::set<llama_token> preserved =
      preservedTokenIds(tokenize, {"<|im_start|>", "<|im_end|>"});
  ASSERT_EQ(preserved.size(), 2U);
  const llama_token open = tokenize("<|im_start|>").front();
  const llama_token close = tokenize("<|im_end|>").front();
  ASSERT_TRUE(common_token_to_piece(vocab, open, false).empty())
      << "a control token is hidden by default";
  ASSERT_FALSE(llama_vocab_is_eog(vocab, open));
  ASSERT_TRUE(llama_vocab_is_eog(vocab, close));

  EXPECT_FALSE(rendersTokenAsText(false, {}, vocab, open));
  EXPECT_TRUE(rendersTokenAsText(false, preserved, vocab, open));
  EXPECT_FALSE(rendersTokenAsText(false, preserved, vocab, close));
  EXPECT_TRUE(rendersTokenAsText(true, {}, vocab, close));
}

namespace {

constexpr const char* AGENT_PREFIX = R"({"agent": ")";

common_chat_templates_inputs makeContinueInputs(bool thinking) {
  common_chat_templates_inputs inputs = makeQwenInputs();
  inputs.enable_thinking = thinking;
  inputs.add_generation_prompt = false;
  common_chat_msg prefix;
  prefix.role = "assistant";
  prefix.content = AGENT_PREFIX;
  inputs.messages.push_back(prefix);
  return inputs;
}

} // namespace

TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageLeavesTheAssistantTurnOpen) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN3_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeContinueInputs(false);
  continueFinalMessage(inputs);
  EXPECT_EQ(inputs.messages.size(), 2U);
  EXPECT_EQ(inputs.continue_final_message, COMMON_CHAT_CONTINUATION_CONTENT);

  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
  EXPECT_TRUE(rendered.renderedByJinja);
  EXPECT_TRUE(rendered.prompt.ends_with(AGENT_PREFIX)) << rendered.prompt;
  EXPECT_EQ(
      rendered.prompt.find(AGENT_PREFIX), rendered.prompt.rfind(AGENT_PREFIX))
      << "the kept text is rendered once: " << rendered.prompt;
  EXPECT_EQ(
      rendered.prompt.find("<|im_end|>", rendered.prompt.rfind("assistant")),
      std::string::npos)
      << rendered.prompt;
}

// Inkling opens a reply with a model header and a text block.
TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageOpensInklingsTextBlock) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, INKLING_STYLE_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeContinueInputs(false);
  continueFinalMessage(inputs);
  const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
  EXPECT_TRUE(rendered.prompt.ends_with(
      std::string("<|end_message|><|message_model|><|content_text|>") +
      AGENT_PREFIX))
      << rendered.prompt;
}

TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageRefusesWhatItCannotContinue) {
  common_chat_templates_inputs inputs = makeQwenInputs();
  EXPECT_THROW(continueFinalMessage(inputs), qvac_errors::StatusError);

  common_chat_msg call;
  call.role = "assistant";
  call.content = AGENT_PREFIX;
  call.tool_calls = {{"get_weather", R"({"city":"Paris"})", "call_1"}};
  inputs.messages.push_back(call);
  EXPECT_THROW(continueFinalMessage(inputs), qvac_errors::StatusError);

  common_chat_msg empty;
  empty.role = "assistant";
  empty.reasoning_content = "thinking";
  inputs.messages.back() = empty;
  EXPECT_THROW(continueFinalMessage(inputs), qvac_errors::StatusError);
  inputs.messages.back().content_parts = {{"text", ""}};
  EXPECT_THROW(continueFinalMessage(inputs), qvac_errors::StatusError);

  common_chat_templates_inputs legacy = makeContinueInputs(false);
  legacy.use_jinja = false;
  EXPECT_THROW(continueFinalMessage(legacy), qvac_errors::StatusError);
  EXPECT_EQ(legacy.continue_final_message, COMMON_CHAT_CONTINUATION_NONE);
}

// The legacy renderer would drop the open message instead of continuing it.
TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageRefusesTheLegacyFallback) {
  common_chat_templates_ptr tmpls =
      common_chat_templates_init(nullptr, ALWAYS_RAISING_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs inputs = makeContinueInputs(false);
  continueFinalMessage(inputs);
  // The dedicated type tells the caller nothing was touched yet.
  EXPECT_THROW(getPrompt(tmpls.get(), inputs), ContinuationRefusal);
}

// With reasoning on, the kept text goes after a closed reasoning block.
TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageClosesTheReasoningFirst) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN38_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);
  for (const bool thinking : {true, false}) {
    common_chat_templates_inputs inputs = makeContinueInputs(thinking);
    continueFinalMessage(inputs);
    const PromptRenderResult rendered = getPrompt(tmpls.get(), inputs);
    EXPECT_FALSE(rendered.thinkingForcedOpen) << rendered.prompt;
    EXPECT_TRUE(rendered.prompt.ends_with(AGENT_PREFIX)) << rendered.prompt;
    EXPECT_EQ(
        rendered.prompt.find(AGENT_PREFIX), rendered.prompt.rfind(AGENT_PREFIX))
        << "the kept text is rendered once: " << rendered.prompt;
    EXPECT_GT(
        rendered.prompt.rfind("</think>"), rendered.prompt.rfind("<think>"))
        << rendered.prompt;
  }
}

// Content that opens a reasoning block and leaves it open would end the prompt
// inside a second block, after the one the render closes.
TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageRefusesAnOpenReasoningBlock) {
  const ReasoningTags tags{.open = "<think>", .close = "</think>"};
  const auto continued = [](const std::string& content) {
    common_chat_msg message;
    message.role = "assistant";
    message.content = content;
    return std::vector<common_chat_msg>{message};
  };
  EXPECT_THROW(
      requireContinuableMessage(
          continued("<think>\nThe user wants"), true, tags),
      qvac_errors::StatusError);
  EXPECT_THROW(
      requireContinuableMessage(continued("Apples. <think>more"), true, tags),
      qvac_errors::StatusError);
  EXPECT_NO_THROW(requireContinuableMessage(
      continued("<think>plan</think>Apples"), true, tags));
  EXPECT_NO_THROW(
      requireContinuableMessage(continued(AGENT_PREFIX), true, tags));
  // Without the template's tags only the render-time check applies.
  EXPECT_NO_THROW(
      requireContinuableMessage(continued("<think>\nThe user wants"), true));

  // Text parts count as the content.
  std::vector<common_chat_msg> parts = continued("");
  parts.back().content_parts = {{"text", "<think>\nThe user wants"}};
  EXPECT_THROW(
      requireContinuableMessage(parts, true, tags), qvac_errors::StatusError);
  parts.back().content_parts = {{"text", "Apples"}};
  EXPECT_NO_THROW(requireContinuableMessage(parts, true, tags));
}

// The render-time check sees the same shape in what fabric rendered.
TEST_F(
    ChatTemplateUtilsTest, ContinueFinalMessageRefusesARenderLeftInReasoning) {
  common_chat_templates_ptr tmpls = common_chat_templates_init(
      nullptr, qvac_lib_inference_addon_llama::test::QWEN38_CHAT_TEMPLATE);
  ASSERT_NE(tmpls, nullptr);

  common_chat_templates_inputs open = makeContinueInputs(true);
  open.messages.back().content = "<think>\nThe user wants";
  continueFinalMessage(open);
  const PromptRenderResult openRender = getPrompt(tmpls.get(), open);
  EXPECT_TRUE(openRender.thinkingForcedOpen) << openRender.prompt;
  EXPECT_THROW(requireClosedReasoning(openRender), ContinuationRefusal);

  common_chat_templates_inputs closed = makeContinueInputs(true);
  continueFinalMessage(closed);
  EXPECT_NO_THROW(requireClosedReasoning(getPrompt(tmpls.get(), closed)));
}

// A grammar set at load is never given the kept text, so it would restart.
TEST_F(ChatTemplateUtilsTest, ContinueFinalMessageRefusesAGrammarSetAtLoad) {
  EXPECT_THROW(
      requireNoLoadedOutputGrammar(
          common_grammar(COMMON_GRAMMAR_TYPE_USER, R"(root ::= "ABC")")),
      qvac_errors::StatusError);
  EXPECT_THROW(
      requireNoLoadedOutputGrammar(common_grammar(
          COMMON_GRAMMAR_TYPE_OUTPUT_FORMAT, R"(root ::= "{}")")),
      qvac_errors::StatusError);
  // The render sets a tool grammar per request; it is not a load-time one.
  EXPECT_NO_THROW(requireNoLoadedOutputGrammar(
      common_grammar(COMMON_GRAMMAR_TYPE_TOOL_CALLS, R"(root ::= "call")")));
  EXPECT_NO_THROW(requireNoLoadedOutputGrammar(common_grammar()));
}
