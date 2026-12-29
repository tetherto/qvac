#include <cstdint>
#include <string>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "js-interface/CoremlOptionsParse.hpp"
#include "model-interface/EngineOptions.hpp"

namespace qvac::audiogenggml {
namespace {

using Options = tts_cpp::acestep::CoremlOptions;

std::string errorOf(const CoremlFields& fields) {
  try {
    toCoremlOptions(fields);
  } catch (const qvac_errors::StatusError& error) {
    return error.what();
  }
  return {};
}

TEST(CoremlOptions, AbsentFieldsStayUnsetForTheEngineToResolve) {
  const Options options = toCoremlOptions(CoremlFields{});
  EXPECT_EQ(options.use, Options::Use::unset);
  EXPECT_EQ(options.generate, Options::Generate::unset);
  EXPECT_EQ(options.wait, Options::Wait::unset);
  EXPECT_EQ(options.prewarm, Options::Prewarm::unset);
  EXPECT_FALSE(options.cache_dir.has_value());
  EXPECT_FALSE(options.compute_units.has_value());
  EXPECT_FALSE(options.strict_wait_ms.has_value());
  EXPECT_FALSE(options.memory_budget_bytes.has_value());
  EXPECT_FALSE(options.memory_degrade.has_value());
}

TEST(CoremlOptions, EveryFieldMapsOntoTheEngineOptions) {
  CoremlFields fields;
  fields.use = "require";
  fields.generate = "background";
  fields.wait = "construct";
  fields.prewarm = "all";
  fields.cacheDir = "/cache/coreml";
  fields.computeUnits = "cpu_and_ane";
  fields.strictWaitMs = 0;
  fields.memoryBudgetBytes = 8589934592.0;
  fields.memoryDegrade = true;

  const Options options = toCoremlOptions(fields);
  EXPECT_EQ(options.use, Options::Use::require);
  EXPECT_EQ(options.generate, Options::Generate::background);
  EXPECT_EQ(options.wait, Options::Wait::construct);
  EXPECT_EQ(options.prewarm, Options::Prewarm::all);
  EXPECT_EQ(options.cache_dir, "/cache/coreml");
  EXPECT_EQ(options.compute_units, "cpu_and_ane");
  EXPECT_EQ(options.strict_wait_ms, 0);
  EXPECT_EQ(options.memory_budget_bytes, INT64_C(8589934592));
  EXPECT_EQ(options.memory_degrade, true);
}

TEST(CoremlOptions, EnumVocabulariesMatchTheJsOptions) {
  EXPECT_EQ(parseCoremlUse("auto"), Options::Use::automatic);
  EXPECT_EQ(parseCoremlUse("off"), Options::Use::off);
  EXPECT_EQ(parseCoremlUse("require"), Options::Use::require);
  EXPECT_EQ(parseCoremlGenerate("never"), Options::Generate::never);
  EXPECT_EQ(parseCoremlGenerate("background"), Options::Generate::background);
  EXPECT_EQ(parseCoremlWait("none"), Options::Wait::none);
  EXPECT_EQ(parseCoremlWait("construct"), Options::Wait::construct);
  EXPECT_EQ(parseCoremlWait("call"), Options::Wait::call);
  EXPECT_EQ(parseCoremlPrewarm("none"), Options::Prewarm::none);
  EXPECT_EQ(parseCoremlPrewarm("minimal"), Options::Prewarm::minimal);
  EXPECT_EQ(parseCoremlPrewarm("predicted"), Options::Prewarm::predicted);
  EXPECT_EQ(parseCoremlPrewarm("all"), Options::Prewarm::all);
  for (const char* units : {"all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"}) {
    EXPECT_EQ(parseCoremlComputeUnits(units), units);
  }
}

TEST(CoremlOptions, InvalidValuesThrowInvalidArgument) {
  EXPECT_THROW(parseCoremlUse("automatic"), qvac_errors::StatusError);
  EXPECT_THROW(parseCoremlGenerate("always"), qvac_errors::StatusError);
  EXPECT_THROW(parseCoremlWait(""), qvac_errors::StatusError);
  EXPECT_THROW(parseCoremlPrewarm("some"), qvac_errors::StatusError);
  EXPECT_THROW(parseCoremlComputeUnits("CPU_AND_NE"), qvac_errors::StatusError);
  EXPECT_THROW(parseCoremlCacheDir(""), qvac_errors::StatusError);
  EXPECT_THROW(
      parseCoremlCacheDir(std::string("/cache\0dir", 10)),
      qvac_errors::StatusError);

  CoremlFields negativeWait;
  negativeWait.strictWaitMs = -1;
  EXPECT_THROW(toCoremlOptions(negativeWait), qvac_errors::StatusError);
  CoremlFields fractionalWait;
  fractionalWait.strictWaitMs = 1.5;
  EXPECT_THROW(toCoremlOptions(fractionalWait), qvac_errors::StatusError);
  CoremlFields zeroBudget;
  zeroBudget.memoryBudgetBytes = 0;
  EXPECT_THROW(toCoremlOptions(zeroBudget), qvac_errors::StatusError);
  CoremlFields unsafeBudget;
  unsafeBudget.memoryBudgetBytes = 9007199254740992.0;
  EXPECT_THROW(toCoremlOptions(unsafeBudget), qvac_errors::StatusError);
  CoremlFields degradeWithoutBudget;
  degradeWithoutBudget.memoryDegrade = false;
  EXPECT_THROW(toCoremlOptions(degradeWithoutBudget), qvac_errors::StatusError);
}

TEST(CoremlOptions, ErrorsNameTheFlatJsKeys) {
  CoremlFields use;
  use.use = "automatic";
  EXPECT_NE(errorOf(use).find("coremlUse"), std::string::npos);
  CoremlFields generate;
  generate.generate = "always";
  EXPECT_NE(errorOf(generate).find("coremlGenerate"), std::string::npos);
  CoremlFields wait;
  wait.wait = "forever";
  EXPECT_NE(errorOf(wait).find("coremlWait"), std::string::npos);
  CoremlFields prewarm;
  prewarm.prewarm = "some";
  EXPECT_NE(errorOf(prewarm).find("coremlPrewarm"), std::string::npos);
  CoremlFields units;
  units.computeUnits = "CPU_AND_NE";
  EXPECT_NE(errorOf(units).find("coremlComputeUnits"), std::string::npos);
  CoremlFields cache;
  cache.cacheDir = "";
  EXPECT_NE(errorOf(cache).find("coremlCache"), std::string::npos);
  CoremlFields strictWait;
  strictWait.strictWaitMs = -1;
  EXPECT_NE(errorOf(strictWait).find("coremlStrictWaitMs"), std::string::npos);
  CoremlFields budget;
  budget.memoryBudgetBytes = 0;
  EXPECT_NE(errorOf(budget).find("coremlMemoryBudgetBytes"), std::string::npos);
  CoremlFields degrade;
  degrade.memoryDegrade = true;
  EXPECT_NE(errorOf(degrade).find("coremlMemoryDegrade"), std::string::npos);
}

TEST(CoremlOptions, AcestepEngineOptionsCarryTheConfiguredCoreml) {
  acestep::AcestepConfig config{};
  CoremlFields fields;
  fields.generate = "never";
  fields.wait = "call";
  fields.cacheDir = "/cache/coreml";
  config.coreml = toCoremlOptions(fields);

  const auto options = engineOptions(config);
  EXPECT_EQ(options.coreml.generate, Options::Generate::never);
  EXPECT_EQ(options.coreml.wait, Options::Wait::call);
  EXPECT_EQ(options.coreml.cache_dir, "/cache/coreml");
  EXPECT_EQ(options.coreml.use, Options::Use::unset);
}

} // namespace
} // namespace qvac::audiogenggml
