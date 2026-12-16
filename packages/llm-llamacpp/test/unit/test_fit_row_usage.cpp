#include <vector>

#include <common/fit.h>
#include <ggml-backend.h>
#include <gtest/gtest.h>
#include <llama.h>

#include "utils/FitRowUsage.hpp"

using qvac_lib_inference_addon_llama::fitRowUsedBytes;

namespace {

// 1000 bytes of weights: 200 the CPU holds repacked, 300 a device also maps.
common_device_memory_data hostRow() {
  return {
      .total = 0,
      .free = 0,
      .model = 1000,
      .context = 100,
      .compute = 10,
      .model_copied = 200,
      .model_wrapped = 300};
}

llama_model_params withLoadMode(llama_load_mode mode) {
  llama_model_params params = llama_model_default_params();
  params.load_mode = mode;
  return params;
}

ggml_backend_dev_t deviceSharingHostMemory() {
  for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
    ggml_backend_dev_t dev = ggml_backend_dev_get(i);
    const enum ggml_backend_dev_type type = ggml_backend_dev_type(dev);
    if (type == GGML_BACKEND_DEVICE_TYPE_IGPU) {
      return dev;
    }
    if (type != GGML_BACKEND_DEVICE_TYPE_GPU) {
      continue;
    }
    ggml_backend_dev_props props;
    ggml_backend_dev_get_props(dev, &props);
    if (props.memory_unified) {
      return dev;
    }
  }
  return nullptr;
}

} // namespace

TEST(FitRowUsageTest, ADeviceRowChargesAllItsWeights) {
  EXPECT_EQ(
      fitRowUsedBytes(hostRow(), false, withLoadMode(LLAMA_LOAD_MODE_MMAP), {}),
      1110);
}

TEST(FitRowUsageTest, AMappedHostRowChargesOnlyTheCopiedWeights) {
  EXPECT_EQ(
      fitRowUsedBytes(hostRow(), true, withLoadMode(LLAMA_LOAD_MODE_MMAP), {}),
      310);
}

TEST(FitRowUsageTest, AnUnmappedHostRowChargesTheWeightsNoDeviceWraps) {
  EXPECT_EQ(
      fitRowUsedBytes(hostRow(), true, withLoadMode(LLAMA_LOAD_MODE_NONE), {}),
      810);
}

TEST(FitRowUsageTest, AMappedHostRowNextToAHostSharingGpuKeepsItsWeights) {
  ggml_backend_dev_t dev = deviceSharingHostMemory();
  if (dev == nullptr) {
    GTEST_SKIP() << "no device here shares host memory";
  }
  EXPECT_EQ(
      fitRowUsedBytes(
          hostRow(), true, withLoadMode(LLAMA_LOAD_MODE_MMAP), {dev}),
      810);
}
