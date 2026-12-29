#include <optional>
#include <string>

#include <gtest/gtest.h>
#include <tts-cpp/fit.h>

#include "addon/FitResultMapping.hpp"
#include "inference-addon-cpp/Errors.hpp"

namespace qvac::ttsggml::addon_js {
namespace {

tts_cpp::FitResult
unsized(const std::string& reason, const std::string& route) {
  tts_cpp::FitResult fit;
  fit.status = tts_cpp::FitStatus::Error;
  fit.reason = reason;
  fit.coreml.route = route;
  return fit;
}

TEST(FitResultMapping, AnUnsizedLoadKeepsItsCoremlRouteWithoutSizing) {
  const FitResult result =
      toFitResult(unsized("coreml-memory-estimate-unavailable", "prebuilt"));
  EXPECT_EQ(result.status, "unknown");
  EXPECT_EQ(
      result.reason,
      std::optional<std::string>("coreml-memory-estimate-unavailable"));
  EXPECT_TRUE(result.devices.empty());
  ASSERT_TRUE(result.coreml.has_value());
  EXPECT_EQ(result.coreml->route, "prebuilt");
  EXPECT_FALSE(result.coreml->sizing.has_value())
      << "the fitter did not size the prebuilt sidecar";
}

TEST(FitResultMapping, AnUnsizedLoadWithoutCoremlHasNoCoremlPart) {
  const FitResult result = toFitResult(unsized("measurement-failed", "none"));
  EXPECT_EQ(result.status, "unknown");
  EXPECT_FALSE(result.coreml.has_value());
}

TEST(FitResultMapping, ARefusedRequestStillThrows) {
  EXPECT_THROW(
      toFitResult(unsized("invalid-arguments", "prebuilt")),
      qvac_errors::StatusError);
}

TEST(FitResultMapping, ASizedLoadCarriesTheCoremlVerdicts) {
  tts_cpp::FitResult fit;
  fit.status = tts_cpp::FitStatus::Success;
  fit.fits = true;
  fit.device_is_cpu = true;
  fit.device_name = "CPU";
  fit.coreml.route = "generate";
  fit.coreml.fits = false;
  fit.coreml.bytes = 4096;
  fit.coreml.validated = true;
  fit.coreml.ggml_only_fits = true;
  fit.coreml.disabled_reason = "memory";
  const FitResult result = toFitResult(fit);
  EXPECT_EQ(result.status, "fits");
  ASSERT_TRUE(result.coreml.has_value());
  EXPECT_EQ(result.coreml->route, "generate");
  ASSERT_TRUE(result.coreml->sizing.has_value());
  EXPECT_FALSE(result.coreml->sizing->fits);
  EXPECT_EQ(result.coreml->sizing->bytes, 4096);
  EXPECT_TRUE(result.coreml->sizing->validated);
  EXPECT_TRUE(result.coreml->sizing->ggmlOnlyFits);
  EXPECT_EQ(result.coreml->sizing->disabledReason, "memory");
}

} // namespace
} // namespace qvac::ttsggml::addon_js
