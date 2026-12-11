#include <cstdint>
#include <iterator>
#include <limits>
#include <memory>
#include <optional>
#include <set>
#include <string>

#include <gtest/gtest.h>
#include <tts-cpp/coreml_options.h>

#include "inference-addon-cpp/Errors.hpp"
#include "js-interface/CoremlOptionsParse.hpp"
#include "model-interface/CoremlSupport.hpp"

namespace qvac::ttsggml {
namespace {

using qvac_errors::StatusError;
using Use = tts_cpp::CoremlOptions::Use;
using Generate = tts_cpp::CoremlOptions::Generate;
using Wait = tts_cpp::CoremlOptions::Wait;
using Prewarm = tts_cpp::CoremlOptions::Prewarm;

std::string errorOf(const CoremlOptionFields& fields) {
  try {
    toCoremlOptions(fields);
  } catch (const StatusError& error) {
    return error.what();
  }
  return {};
}

TEST(CoremlOptionsParse, AbsentFieldsStayUnsetForTheEngineToResolve) {
  const tts_cpp::CoremlOptions options = toCoremlOptions({});
  EXPECT_EQ(options.use, Use::unset);
  EXPECT_EQ(options.generate, Generate::unset);
  EXPECT_EQ(options.wait, Wait::unset);
  EXPECT_EQ(options.prewarm, Prewarm::unset);
  EXPECT_FALSE(options.cache_dir.has_value());
  EXPECT_FALSE(options.compute_units.has_value());
  EXPECT_FALSE(options.strict_wait_ms.has_value());
  EXPECT_FALSE(options.memory_budget_bytes.has_value());
}

TEST(CoremlOptionsParse, EveryFieldMapsToItsEngineValue) {
  CoremlOptionFields fields;
  fields.use = "require";
  fields.generate = "background";
  fields.wait = "construct";
  fields.prewarm = "all";
  fields.cacheDir = "/tmp/coreml-cache";
  fields.computeUnits = "cpu_and_ane";
  fields.strictWaitMs = 0;
  fields.memoryBudgetBytes = 9007199254740991.0;
  const tts_cpp::CoremlOptions options = toCoremlOptions(fields);
  EXPECT_EQ(options.use, Use::require);
  EXPECT_EQ(options.generate, Generate::background);
  EXPECT_EQ(options.wait, Wait::construct);
  EXPECT_EQ(options.prewarm, Prewarm::all);
  EXPECT_EQ(options.cache_dir, std::optional<std::string>("/tmp/coreml-cache"));
  EXPECT_EQ(options.compute_units, std::optional<std::string>("cpu_and_ane"));
  EXPECT_EQ(options.strict_wait_ms, std::optional<int64_t>(0));
  EXPECT_EQ(
      options.memory_budget_bytes, std::optional<int64_t>(9007199254740991LL));
}

TEST(CoremlOptionsParse, EnumSpellingsMatchTheJsVocabulary) {
  EXPECT_EQ(parseCoremlUse("auto"), Use::automatic);
  EXPECT_EQ(parseCoremlUse("off"), Use::off);
  EXPECT_EQ(parseCoremlGenerate("never"), Generate::never);
  EXPECT_EQ(parseCoremlWait("none"), Wait::none);
  EXPECT_EQ(parseCoremlWait("call"), Wait::call);
  EXPECT_EQ(parseCoremlPrewarm("none", "scope"), Prewarm::none);
  EXPECT_EQ(parseCoremlPrewarm("minimal", "scope"), Prewarm::minimal);
  EXPECT_EQ(parseCoremlPrewarm("predicted", "scope"), Prewarm::predicted);
  for (const char* units : {"all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"}) {
    EXPECT_EQ(parseCoremlComputeUnits(units), units);
  }
}

TEST(CoremlOptionsParse, InvalidValuesRejectWithTheKeyInTheMessage) {
  CoremlOptionFields use;
  use.use = "automatic";
  EXPECT_NE(errorOf(use).find("coremlUse"), std::string::npos);

  CoremlOptionFields generate;
  generate.generate = "always";
  EXPECT_NE(errorOf(generate).find("coremlGenerate"), std::string::npos);

  CoremlOptionFields wait;
  wait.wait = "forever";
  EXPECT_NE(errorOf(wait).find("coremlWait"), std::string::npos);

  CoremlOptionFields prewarm;
  prewarm.prewarm = "some";
  EXPECT_NE(errorOf(prewarm).find("coremlPrewarm"), std::string::npos);

  CoremlOptionFields units;
  units.computeUnits = "ane";
  EXPECT_NE(errorOf(units).find("coremlComputeUnits"), std::string::npos);

  CoremlOptionFields emptyDir;
  emptyDir.cacheDir = "";
  EXPECT_NE(errorOf(emptyDir).find("coremlCache"), std::string::npos);

  EXPECT_THROW(parseCoremlPrewarm("all ", "scope"), StatusError);
}

TEST(CoremlOptionsParse, CountsMustBeExactIntegersInRange) {
  for (const double bad : {-1.0, 0.5, 9007199254740992.0}) {
    CoremlOptionFields fields;
    fields.strictWaitMs = bad;
    EXPECT_NE(errorOf(fields).find("coremlStrictWaitMs"), std::string::npos)
        << bad;
  }
  for (const double bad : {0.0, 1.5, -4.0}) {
    CoremlOptionFields fields;
    fields.memoryBudgetBytes = bad;
    EXPECT_NE(
        errorOf(fields).find("coremlMemoryBudgetBytes"), std::string::npos)
        << bad;
  }
  CoremlOptionFields notFinite;
  notFinite.strictWaitMs = std::numeric_limits<double>::infinity();
  EXPECT_THROW(toCoremlOptions(notFinite), StatusError);
  CoremlOptionFields nan;
  nan.memoryBudgetBytes = std::numeric_limits<double>::quiet_NaN();
  EXPECT_THROW(toCoremlOptions(nan), StatusError);
}

TEST(CoremlOptionsParse, PerCallKeysCoverTheSwitchAndEveryResolvedKey) {
  const std::set<std::string> keys(
      std::begin(COREML_OPTION_KEYS), std::end(COREML_OPTION_KEYS));
  EXPECT_EQ(
      keys,
      (std::set<std::string>{
          "coreml",
          "coremlCache",
          "coremlUse",
          "coremlGenerate",
          "coremlWait",
          "coremlComputeUnits",
          "coremlPrewarm",
          "coremlStrictWaitMs",
          "coremlMemoryBudgetBytes"}));
}

struct OptionsWithCoreml {
  tts_cpp::CoremlOptions coreml;
};
struct OptionsWithoutCoreml {
  int unrelated = 0;
};
struct ResultWithPending {
  bool coreml_pending = true;
};
struct ResultWithoutPending {};

// Mirrors tts-cpp's engine API, so the method names follow tts-cpp's style.
struct EngineWithCoreml {
  // NOLINTNEXTLINE(readability-identifier-naming)
  std::string coreml_status() const { return R"({"schema":1})"; }
  // NOLINTNEXTLINE(readability-identifier-naming)
  std::string coreml_prewarm(Prewarm scope, bool wait) {
    lastScope = scope;
    lastWait = wait;
    return R"({"group":"prewarm"})";
  }
  Prewarm lastScope = Prewarm::unset;
  bool lastWait = false;
};
struct EngineWithoutCoreml {};

static_assert(AcceptsCoremlOptions<OptionsWithCoreml>);
static_assert(!AcceptsCoremlOptions<OptionsWithoutCoreml>);
static_assert(ReportsCoremlStatus<EngineWithCoreml>);
static_assert(!ReportsCoremlStatus<EngineWithoutCoreml>);
static_assert(PrewarmsCoreml<EngineWithCoreml>);
static_assert(!PrewarmsCoreml<EngineWithoutCoreml>);
static_assert(ReportsCoremlPending<ResultWithPending>);
static_assert(!ReportsCoremlPending<ResultWithoutPending>);

TEST(CoremlSupport, OptionsReachOnlyEnginesThatTakeThem) {
  tts_cpp::CoremlOptions coreml;
  coreml.use = Use::off;
  OptionsWithCoreml with;
  assignCoremlOptions(with, coreml);
  EXPECT_EQ(with.coreml.use, Use::off);
  OptionsWithoutCoreml without;
  assignCoremlOptions(without, coreml);
  EXPECT_EQ(without.unrelated, 0);
}

TEST(CoremlSupport, PendingIsFalseForAnEngineThatDoesNotReportIt) {
  EXPECT_TRUE(coremlPending(ResultWithPending{}));
  EXPECT_FALSE(coremlPending(ResultWithPending{false}));
  EXPECT_FALSE(coremlPending(ResultWithoutPending{}));
}

TEST(CoremlSupport, StatusAndPrewarmNeedALoadedEngineWithTheEntryPoint) {
  EXPECT_EQ(coremlStatusOf(std::shared_ptr<EngineWithCoreml>{}), std::nullopt);
  EXPECT_EQ(
      coremlStatusOf(std::make_shared<EngineWithoutCoreml>()), std::nullopt);
  EXPECT_EQ(
      coremlStatusOf(std::make_shared<EngineWithCoreml>()),
      std::optional<std::string>(R"({"schema":1})"));

  auto engine = std::make_shared<EngineWithCoreml>();
  EXPECT_EQ(
      coremlPrewarmOf(engine, Prewarm::all, true),
      std::optional<std::string>(R"({"group":"prewarm"})"));
  EXPECT_EQ(engine->lastScope, Prewarm::all);
  EXPECT_TRUE(engine->lastWait);
  EXPECT_EQ(
      coremlPrewarmOf(
          std::make_shared<EngineWithoutCoreml>(), Prewarm::all, false),
      std::nullopt);
  EXPECT_EQ(
      coremlPrewarmOf(
          std::shared_ptr<EngineWithCoreml>{}, Prewarm::none, false),
      std::nullopt);
}

} // namespace
} // namespace qvac::ttsggml
