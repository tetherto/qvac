// CoremlExit.hpp: createInstance() arms audiogen-cpp's Core ML exit guard
// on the JS thread, which holds only on the process's main thread of a
// build with Core ML; coremlShutdownForExit() validates its timeout before
// the engine sees it.

#include <limits>
#include <thread>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "addon/CoremlExit.hpp"

using qvac::audiogenggml::armCoremlExitGuard;
using qvac::audiogenggml::COREML_EXIT_MAX_WAIT_MS;
using qvac::audiogenggml::coremlExitTimeoutMs;

namespace {

// The addon builds audiogen-cpp with Core ML on Apple platforms only.
#if defined(__APPLE__)
constexpr bool COREML_BUILD = true;
#else
constexpr bool COREML_BUILD = false;
#endif

bool armOnAnotherThread() {
  bool armed = true;
  std::thread worker([&armed] { armed = armCoremlExitGuard(); });
  worker.join();
  return armed;
}

} // namespace

// gtest runs every test on the process's main thread.
TEST(CoremlExitGuard, ArmsOnTheMainThreadOfACoremlBuild) {
  EXPECT_EQ(armCoremlExitGuard(), COREML_BUILD);
  // A second call reports the guard that is already armed.
  EXPECT_EQ(armCoremlExitGuard(), COREML_BUILD);
}

TEST(CoremlExitGuard, DoesNotArmOffTheMainThread) {
  EXPECT_FALSE(armOnAnotherThread());
}

TEST(CoremlExitTimeout, PassesWholeMillisecondsThrough) {
  EXPECT_EQ(coremlExitTimeoutMs(0), 0);
  EXPECT_EQ(coremlExitTimeoutMs(1500), 1500);
  EXPECT_EQ(coremlExitTimeoutMs(1500.9), 1500);
}

TEST(CoremlExitTimeout, ClampsToOneHour) {
  EXPECT_EQ(coremlExitTimeoutMs(3'600'000), COREML_EXIT_MAX_WAIT_MS);
  EXPECT_EQ(coremlExitTimeoutMs(1e300), COREML_EXIT_MAX_WAIT_MS);
}

TEST(CoremlExitTimeout, RejectsNegativeAndNonFiniteValues) {
  EXPECT_THROW(coremlExitTimeoutMs(-1), qvac_errors::StatusError);
  EXPECT_THROW(
      coremlExitTimeoutMs(std::numeric_limits<double>::quiet_NaN()),
      qvac_errors::StatusError);
  EXPECT_THROW(
      coremlExitTimeoutMs(std::numeric_limits<double>::infinity()),
      qvac_errors::StatusError);
}
