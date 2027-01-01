#include <string>
#include <utility>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/BackendSelection.hpp"
#include "model-interface/DecisionEngineModel.hpp"

using namespace qvac_lib_inference_addon_decision::backend_selection;

namespace {

struct MockDevice {
  std::string name;
  std::string description;
  std::string registry;
  enum ggml_backend_dev_type type;
};

/// A fake ggml registry: a device handle is a pointer to its MockDevice, and
/// its registry handle is the same pointer. interface() makes this registry
/// the one the callbacks read, so several may live in one test.
class MockRegistry {
public:
  explicit MockRegistry(std::vector<MockDevice> devices)
      : devices_(std::move(devices)) {}
  MockRegistry(const MockRegistry&) = delete;
  MockRegistry& operator=(const MockRegistry&) = delete;
  ~MockRegistry() {
    if (current_ == this) {
      current_ = nullptr;
    }
  }

  [[nodiscard]] BackendInterface interface() {
    current_ = this;
    return BackendInterface{
        .ggml_backend_dev_count = [] { return current_->devices_.size(); },
        .ggml_backend_dev_backend_reg =
            [](ggml_backend_dev_t dev) {
              return reinterpret_cast<ggml_backend_reg_t>(dev);
            },
        .ggml_backend_dev_get =
            [](size_t index) {
              return reinterpret_cast<ggml_backend_dev_t>(
                  &current_->devices_.at(index));
            },
        .ggml_backend_reg_name =
            [](ggml_backend_reg_t reg) {
              return reinterpret_cast<MockDevice*>(reg)->registry.c_str();
            },
        .ggml_backend_dev_description =
            [](ggml_backend_dev_t dev) {
              return reinterpret_cast<MockDevice*>(dev)->description.c_str();
            },
        .ggml_backend_dev_name =
            [](ggml_backend_dev_t dev) {
              return reinterpret_cast<MockDevice*>(dev)->name.c_str();
            },
        .ggml_backend_dev_type =
            [](ggml_backend_dev_t dev) {
              return reinterpret_cast<MockDevice*>(dev)->type;
            },
        .llamaLogCallback =
            [](ggml_log_level level, const char* text, void*) {
              current_->logs.emplace_back(level, text);
            }};
  }

  [[nodiscard]] ggml_backend_dev_t handle(size_t index) {
    return reinterpret_cast<ggml_backend_dev_t>(&devices_.at(index));
  }

  std::vector<std::pair<ggml_log_level, std::string>> logs;

private:
  std::vector<MockDevice> devices_;
  static MockRegistry* current_;
};
MockRegistry* MockRegistry::current_ = nullptr;

const MockDevice kCpu{"CPU", "Apple M4", "CPU", GGML_BACKEND_DEVICE_TYPE_CPU};
const MockDevice kAdreno830OpenCl{
    "GPUOpenCL",
    "QUALCOMM Adreno(TM) 830",
    "OpenCL",
    GGML_BACKEND_DEVICE_TYPE_GPU};
// Some drivers' OpenCL device name carries no tier.
const MockDevice kAdrenoOpenClNoTier{
    "GPUOpenCL", "QUALCOMM Adreno(TM)", "OpenCL", GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kAdreno830Vulkan{
    "Vulkan0", "Adreno (TM) 830", "Vulkan", GGML_BACKEND_DEVICE_TYPE_IGPU};
const MockDevice kAdreno740Vulkan{
    "Vulkan0", "Adreno (TM) 740", "Vulkan", GGML_BACKEND_DEVICE_TYPE_IGPU};
const MockDevice kMaliOpenCl{
    "GPUOpenCL", "Mali-G715", "OpenCL", GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kMaliVulkan{
    "Vulkan0", "Mali-G715", "Vulkan", GGML_BACKEND_DEVICE_TYPE_IGPU};
const MockDevice kRtxVulkan{
    "Vulkan0",
    "NVIDIA GeForce RTX 5090",
    "Vulkan",
    GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kRtxCuda{
    "CUDA0", "NVIDIA GeForce RTX 5090", "CUDA", GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kRtx4090Vulkan{
    "Vulkan1",
    "NVIDIA GeForce RTX 4090",
    "Vulkan",
    GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kIntelVulkan{
    "Vulkan1", "Intel(R) Graphics", "Vulkan", GGML_BACKEND_DEVICE_TYPE_IGPU};
// ggml-metal always reports a discrete GPU.
const MockDevice kMetal{
    "MTL0", "Apple M4", "MTL", GGML_BACKEND_DEVICE_TYPE_GPU};
// A family decision does not run, e.g. SYCL.
const MockDevice kSycl{
    "SYCL0", "Intel(R) Arc(TM) A770", "SYCL", GGML_BACKEND_DEVICE_TYPE_GPU};
// Known as Vulkan only through its registry name.
const MockDevice kVulkanByRegistry{
    "GPU0", "AMD Radeon RX 7900", "Vulkan", GGML_BACKEND_DEVICE_TYPE_GPU};
const MockDevice kRpc{
    "RPC[10.0.0.2:50052]", "RPC", "RPC", GGML_BACKEND_DEVICE_TYPE_GPU};

bool logged(
    const MockRegistry& registry, ggml_log_level level,
    const std::string& text) {
  for (const auto& [l, t] : registry.logs) {
    if (l == level && t.find(text) != std::string::npos) {
      return true;
    }
  }
  return false;
}

} // namespace

TEST(DecisionBackendSelectionTest, AdrenoPrefersOpenClOverVulkan) {
  MockRegistry registry({kCpu, kAdreno830Vulkan, kAdreno830OpenCl});
  const ChosenBackend chosen = chooseGpuBackend(registry.interface());
  EXPECT_EQ(chosen.type, BackendType::GPU);
  EXPECT_EQ(chosen.name, "gpuopencl");
  EXPECT_EQ(chosen.device, registry.handle(2));
  EXPECT_TRUE(chosen.isOpenCl);
}

TEST(DecisionBackendSelectionTest, OpenClOffAdrenoIsRejectedForVulkan) {
  MockRegistry registry({kCpu, kMaliOpenCl, kMaliVulkan});
  const ChosenBackend chosen = chooseGpuBackend(registry.interface());
  EXPECT_EQ(chosen.name, "vulkan0");
  EXPECT_FALSE(chosen.isOpenCl);
}

TEST(DecisionBackendSelectionTest, CudaBeforeVulkanOnOneCard) {
  MockRegistry registry({kCpu, kRtxVulkan, kRtxCuda});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).name, "cuda0");
}

TEST(DecisionBackendSelectionTest, DiscreteBeforeIntegrated) {
  MockRegistry registry({kCpu, kIntelVulkan, kRtxVulkan});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).device, registry.handle(2));
}

TEST(DecisionBackendSelectionTest, MetalIsChosen) {
  MockRegistry registry({kMetal, kCpu});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).name, "mtl0");
}

TEST(DecisionBackendSelectionTest, TwoCardsOfOneBackendTakeTheFirst) {
  MockRegistry registry({kCpu, kRtxVulkan, kRtx4090Vulkan});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).device, registry.handle(1));
}

TEST(DecisionBackendSelectionTest, AnUnknownFamilyIsRejected) {
  MockRegistry registry({kCpu, kSycl});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).type, BackendType::CPU);
  EXPECT_TRUE(logged(registry, GGML_LOG_LEVEL_WARN, "rejected SYCL0 (SYCL)"));
}

TEST(DecisionBackendSelectionTest, TheRegistryNameIdentifiesTheFamily) {
  MockRegistry registry({kCpu, kVulkanByRegistry});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).name, "gpu0");
}

TEST(DecisionBackendSelectionTest, RpcIsNeverChosenAutomatically) {
  MockRegistry registry({kCpu, kRpc, kRtxVulkan});
  EXPECT_EQ(chooseGpuBackend(registry.interface()).name, "vulkan0");

  MockRegistry rpcOnly({kCpu, kRpc});
  EXPECT_EQ(chooseGpuBackend(rpcOnly.interface()).type, BackendType::CPU);
}

TEST(DecisionBackendSelectionTest, NoEligibleGpuFallsBackToCpuNamingRejected) {
  MockRegistry registry({kCpu, kMaliOpenCl});
  const ChosenBackend chosen = chooseGpuBackend(registry.interface());
  EXPECT_EQ(chosen.type, BackendType::CPU);
  EXPECT_EQ(chosen.device, nullptr);
  EXPECT_TRUE(logged(
      registry,
      GGML_LOG_LEVEL_WARN,
      "rejected GPUOpenCL (OpenCL); falling back to CPU"));

  MockRegistry cpuOnly({kCpu});
  EXPECT_EQ(chooseGpuBackend(cpuOnly.interface()).type, BackendType::CPU);
  EXPECT_FALSE(logged(cpuOnly, GGML_LOG_LEVEL_WARN, "rejected"));
}

TEST(DecisionBackendSelectionTest, ParsesTheAdrenoTier) {
  EXPECT_EQ(parseAdrenoVersion("qualcomm adreno(tm) 830"), 830);
  EXPECT_EQ(parseAdrenoVersion("adreno (tm) 740"), 740);
  EXPECT_EQ(parseAdrenoVersion("mali-g715"), std::nullopt);
  EXPECT_EQ(parseAdrenoVersion("qualcomm adreno(tm)"), std::nullopt);
}

TEST(DecisionBackendSelectionTest, TheAdrenoTierIsTheHighestAcrossDevices) {
  // As llm reads it: the OpenCL device is chosen, the tier comes from Vulkan.
  MockRegistry registry({kCpu, kAdreno830Vulkan, kAdrenoOpenClNoTier});
  const ChosenBackend chosen = chooseGpuBackend(registry.interface());
  EXPECT_EQ(chosen.name, "gpuopencl");
  EXPECT_EQ(chosen.adrenoVersion, 830);
  EXPECT_TRUE(projectorPlacement(chosen, true).onGpu);
}

TEST(DecisionBackendSelectionTest, AndroidProjectorOnGpuOnlyFromAdreno800) {
  MockRegistry adreno830({kAdreno830Vulkan});
  MockRegistry adreno740({kAdreno740Vulkan});
  MockRegistry mali({kMaliVulkan});
  MockRegistry rtx({kRtxVulkan});
  const auto placement = [](MockRegistry& registry, bool android) {
    return projectorPlacement(chooseGpuBackend(registry.interface()), android);
  };
  EXPECT_TRUE(placement(adreno830, true).onGpu);
  EXPECT_STREQ(placement(adreno830, true).reason, "auto-default, Adreno 800+");
  EXPECT_FALSE(placement(adreno740, true).onGpu);
  EXPECT_STREQ(placement(adreno740, true).reason, "auto-default, Adreno <800");
  EXPECT_FALSE(placement(mali, true).onGpu);
  EXPECT_STREQ(placement(mali, true).reason, "auto-default, Mali GPU");
  EXPECT_FALSE(placement(rtx, true).onGpu);
  EXPECT_STREQ(
      placement(rtx, true).reason, "auto-default, non-Adreno-800+ GPU");
  // Off Android the projector follows the model.
  EXPECT_TRUE(placement(mali, false).onGpu);
  EXPECT_TRUE(placement(rtx, false).onGpu);
  EXPECT_STREQ(placement(rtx, false).reason, "auto-default");
  EXPECT_FALSE(projectorPlacement(ChosenBackend{}, false).onGpu);
}

TEST(DecisionUseBackendTest, PinsTheModelAndProjectorToTheChosenDevice) {
  MockRegistry registry({kCpu, kIntelVulkan, kRtxVulkan});
  const ChosenBackend chosen = chooseGpuBackend(registry.interface());
  common_params params = DecisionEngineModel::loadParams(
      "/m.gguf", {{"device", "gpu"}, {"mmproj", "/p.gguf"}});
  DecisionEngineModel::useBackend(params, chosen, false);
  ASSERT_EQ(params.devices.size(), 2U);
  EXPECT_EQ(params.devices[0], registry.handle(2));
  EXPECT_EQ(params.devices[1], nullptr);
  EXPECT_EQ(params.split_mode, LLAMA_SPLIT_MODE_NONE);
  EXPECT_EQ(params.main_gpu, 0);
  EXPECT_TRUE(params.mmproj_use_gpu);
  EXPECT_EQ(params.mmproj_device, registry.handle(2));
  EXPECT_EQ(params.flash_attn_type, common_params{}.flash_attn_type);
}

TEST(DecisionUseBackendTest, KeepsTheRequestedGpuLayers) {
  MockRegistry registry({kRtxVulkan});
  common_params params = DecisionEngineModel::loadParams(
      "/m.gguf", {{"device", "gpu"}, {"gpu_layers", "12"}});
  DecisionEngineModel::useBackend(
      params, chooseGpuBackend(registry.interface()), false);
  EXPECT_EQ(params.n_gpu_layers, 12);
}

TEST(DecisionUseBackendTest, OpenClKeepsUpstreamsFlashAttention) {
  // Flash attention is left at upstream's automatic choice; llm does not turn
  // it off on OpenCL either.
  MockRegistry registry({kAdreno830OpenCl});
  common_params params =
      DecisionEngineModel::loadParams("/m.gguf", {{"device", "gpu"}});
  DecisionEngineModel::useBackend(
      params, chooseGpuBackend(registry.interface()), true);
  EXPECT_EQ(params.flash_attn_type, common_params{}.flash_attn_type);
  EXPECT_TRUE(params.mmproj_use_gpu) << "Adreno 830 runs the projector";
}

TEST(DecisionUseBackendTest, AndroidMaliKeepsTheProjectorOnTheCpu) {
  MockRegistry registry({kMaliVulkan});
  common_params params = DecisionEngineModel::loadParams(
      "/m.gguf", {{"device", "gpu"}, {"mmproj", "/p.gguf"}});
  DecisionEngineModel::useBackend(
      params, chooseGpuBackend(registry.interface()), true);
  EXPECT_EQ(params.devices[0], registry.handle(0)) << "the model stays on GPU";
  EXPECT_FALSE(params.mmproj_use_gpu);
  EXPECT_EQ(params.mmproj_device, nullptr);
}

TEST(DecisionUseBackendTest, NoEligibleGpuIsTheCpuLoad) {
  MockRegistry registry({kCpu, kMaliOpenCl});
  common_params params = DecisionEngineModel::loadParams(
      "/m.gguf", {{"device", "gpu"}, {"gpu_layers", "99"}});
  DecisionEngineModel::useBackend(
      params, chooseGpuBackend(registry.interface()), false);
  const common_params cpu =
      DecisionEngineModel::loadParams("/m.gguf", {{"device", "cpu"}});
  EXPECT_EQ(params.devices, cpu.devices);
  EXPECT_EQ(params.n_gpu_layers, 0);
  EXPECT_EQ(params.split_mode, cpu.split_mode);
  EXPECT_EQ(params.main_gpu, cpu.main_gpu);
  EXPECT_FALSE(params.mmproj_use_gpu);
}
