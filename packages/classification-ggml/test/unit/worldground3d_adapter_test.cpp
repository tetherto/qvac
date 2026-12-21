#include <any>
#include <cstdint>
#include <exception>
#include <string>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "addon/FabricModel.hpp"

namespace wg3d = classification_ggml::worldground3d;

TEST(WorldGround3DAdapter, TranslatesFabricErrorCodes) {
  classification_ggml::bindings::WorldGround3DAdapter model(wg3d::Config{});
  const auto expectError =
      [&](uint64_t id,
          const std::any& input,
          qvac_errors::general_error::GeneralErrorCode code) {
        model.jobStarting(id);
        try {
          (void)model.process(input, id);
          FAIL() << "expected the job to fail";
        } catch (const qvac_errors::StatusError& error) {
          EXPECT_EQ(
              error.codeString(),
              qvac_errors::StatusError(code, "").codeString());
        }
      };

  expectError(1, std::any{}, qvac_errors::general_error::InvalidArgument);
  expectError(
      2, wg3d::DetectInput{}, qvac_errors::general_error::InternalError);
}

// The scheduler marks a job as starting under its lock before it calls
// process(input, id). A cancel in between reaches that job, which fails
// with "Job cancelled" before it checks anything else; it needs no bundle,
// as an unloaded model otherwise fails with "not loaded".
TEST(WorldGround3DAdapter, ReachesAJobAdmittedButNotYetProcessing) {
  classification_ggml::bindings::WorldGround3DAdapter model(wg3d::Config{});
  const auto outcome = [&](uint64_t id) {
    try {
      (void)model.process(std::any(wg3d::DetectInput{}), id);
      return std::string("no error");
    } catch (const std::exception& e) {
      return std::string(e.what());
    }
  };
  const auto notLoaded = [](const std::string& text) {
    return text.find("not loaded") != std::string::npos;
  };

  model.jobStarting(1);
  model.cancelById(1);
  model.cancelById(1); // the scheduler may deliver a cancel twice
  EXPECT_EQ(outcome(1), "Job cancelled");

  // The cancel without an id, as at teardown, also reaches it.
  model.jobStarting(2);
  model.cancel();
  EXPECT_EQ(outcome(2), "Job cancelled");

  // A cancel for another id, or after the job ended, reaches no job.
  model.jobStarting(3);
  model.cancelById(4);
  EXPECT_TRUE(notLoaded(outcome(3)));
  model.cancelById(3);
  model.cancel();
  model.jobStarting(5);
  EXPECT_TRUE(notLoaded(outcome(5)));
  EXPECT_TRUE(notLoaded(outcome(6)));

  // A direct call would share the admitted job's cancellation state, so it
  // is refused, and a cancel after it still reaches that job.
  model.jobStarting(7);
  try {
    (void)model.process(std::any(wg3d::DetectInput{}));
    ADD_FAILURE() << "expected the direct call to be refused";
  } catch (const std::exception& e) {
    EXPECT_NE(std::string(e.what()).find("job scheduler"), std::string::npos)
        << e.what();
  }
  model.cancelById(7);
  EXPECT_EQ(outcome(7), "Job cancelled");
}

// An instance driven by process(input) refuses the scheduler's calls.
TEST(WorldGround3DAdapter, RefusesASchedulerAfterDirectCalls) {
  classification_ggml::bindings::WorldGround3DAdapter model(wg3d::Config{});
  try {
    (void)model.process(std::any(wg3d::DetectInput{}));
    ADD_FAILURE() << "expected not loaded";
  } catch (const std::exception& e) {
    EXPECT_NE(std::string(e.what()).find("not loaded"), std::string::npos)
        << e.what();
  }
  EXPECT_THROW(model.jobStarting(1), qvac_errors::StatusError);
  EXPECT_THROW(
      (void)model.process(std::any(wg3d::DetectInput{}), 1),
      qvac_errors::StatusError);
}
