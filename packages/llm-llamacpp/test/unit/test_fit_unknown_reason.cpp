#include <cmath>
#include <limits>
#include <optional>
#include <stdexcept>

#include <gtest/gtest.h>

#include "model-interface/FitLoadParams.hpp"

using qvac_lib_inference_addon_llama::fitUnknownReason;

namespace {

constexpr double K_NAN = std::numeric_limits<double>::quiet_NaN();
constexpr double K_INF = std::numeric_limits<double>::infinity();

} // namespace

// The Bare and browser fit share these checks, so their order is the contract.
TEST(FitUnknownReason, ProjectableLoadHasNoReason) {
  const common_params params{};
  EXPECT_EQ(fitUnknownReason(params, std::nullopt, std::nullopt), std::nullopt);
  EXPECT_EQ(fitUnknownReason(params, 512.0, 0.0), std::nullopt);
}

TEST(FitUnknownReason, LoraAndProjectorAnswerBeforeTheBudget) {
  common_params lora;
  lora.lora_adapters.emplace_back();
  EXPECT_EQ(fitUnknownReason(lora, -1.0, K_NAN), "lora-adapter");

  common_params projector;
  projector.mmproj.path = "projector.gguf";
  EXPECT_EQ(fitUnknownReason(projector, K_INF, -1.0), "projector");
}

TEST(FitUnknownReason, InvalidBudgetThrowsBeforeFitDisabled) {
  common_params disabled;
  disabled.fit_params = false;
  for (const double bad : {-1.0, K_NAN, K_INF}) {
    EXPECT_THROW(
        fitUnknownReason(disabled, bad, std::nullopt), std::invalid_argument);
    EXPECT_THROW(
        fitUnknownReason(disabled, std::nullopt, bad), std::invalid_argument);
  }
  EXPECT_EQ(
      fitUnknownReason(disabled, std::nullopt, std::nullopt), "fit-disabled");
}

TEST(FitUnknownReason, TooManyTensorOverridesThrowBeforeFitDisabled) {
  common_params disabled;
  disabled.fit_params = false;
  disabled.tensor_buft_overrides.resize(llama_max_tensor_buft_overrides() + 1);
  EXPECT_THROW(
      fitUnknownReason(disabled, std::nullopt, std::nullopt),
      std::invalid_argument);
  disabled.tensor_buft_overrides.resize(llama_max_tensor_buft_overrides());
  EXPECT_EQ(
      fitUnknownReason(disabled, std::nullopt, std::nullopt), "fit-disabled");
}
