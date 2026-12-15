#include <limits>

#include <gtest/gtest.h>

#include "model-interface/acestep/AcestepDuration.hpp"

using qvac::audiogenggml::isValidAcestepDuration;
using qvac::audiogenggml::K_ACESTEP_MAX_DURATION_SECONDS;

TEST(AcestepDurationTest, ZeroLetsTheLmDecide) {
  EXPECT_TRUE(isValidAcestepDuration(0.0));
}

TEST(AcestepDurationTest, AcceptsUpToTheEngineCap) {
  EXPECT_TRUE(isValidAcestepDuration(0.5));
  EXPECT_TRUE(isValidAcestepDuration(150.0));
  EXPECT_TRUE(isValidAcestepDuration(K_ACESTEP_MAX_DURATION_SECONDS));
}

// Finite float32 values whose int conversion in the engine would overflow,
// or that the engine would only clamp after converting.
TEST(AcestepDurationTest, RejectsFiniteFloat32ValuesPastTheCap) {
  EXPECT_FALSE(isValidAcestepDuration(600.5));
  EXPECT_FALSE(isValidAcestepDuration(3e9));
  EXPECT_FALSE(isValidAcestepDuration(std::numeric_limits<float>::max()));
}

TEST(AcestepDurationTest, RejectsNegativeAndNonFiniteValues) {
  EXPECT_FALSE(isValidAcestepDuration(-1.0));
  EXPECT_FALSE(isValidAcestepDuration(std::numeric_limits<double>::infinity()));
  EXPECT_FALSE(
      isValidAcestepDuration(std::numeric_limits<double>::quiet_NaN()));
}
