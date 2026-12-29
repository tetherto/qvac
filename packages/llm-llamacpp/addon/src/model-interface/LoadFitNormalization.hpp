#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <variant>
#include <vector>

#include <common/common.h>

#include "model-interface/ModelMetadata.hpp"
#include "utils/BackendSelection.hpp"

struct FinetuneConfigOverrides {
  bool active{false};
  int64_t batchSize{128};
  int64_t microBatchSize{128};
  int64_t contextLength{128};
  bool gpuSupportsF16OutProd{true};
  bool flashAttn{false};
};

namespace load_fit_normalization {

using ConfigMap = std::unordered_map<std::string, std::string>;

struct CanonicalTensorBufferOverride {
  std::string pattern;
  std::string bufferType;
  bool operator==(const CanonicalTensorBufferOverride&) const = default;
};

using CanonicalModelKvValue = std::variant<int64_t, double, bool, std::string>;

struct CanonicalModelKvOverride {
  std::string key;
  int32_t type = 0;
  CanonicalModelKvValue value = int64_t{0};
  bool operator==(const CanonicalModelKvOverride&) const = default;
};

struct NormalizedFitSnapshot {
  int32_t nGpuLayers = 0;
  uint32_t nCtx = 0;
  uint32_t nBatch = 0;
  uint32_t nUbatch = 0;
  uint32_t nParallel = 0;
  int32_t splitMode = 0;
  int32_t mainGpu = 0;
  std::vector<float> tensorSplit;
  int32_t typeK = 0;
  int32_t typeV = 0;
  int32_t flashAttnType = 0;
  bool useMmap = true;
  bool useMlock = false;
  bool kvOffload = true;
  bool opOffload = true;
  bool swaFull = false;
  bool kvUnified = false;
  bool useExtraBufferTypes = true;
  bool useHostBuffer = true;
  bool fitParams = true;
  int32_t fitParamsMinCtx = 4096;
  std::vector<uint64_t> fitParamsTargetBytes;
  std::vector<CanonicalModelKvOverride> modelKvOverrides;
  std::vector<CanonicalTensorBufferOverride> tensorBufferOverrides;
  bool operator==(const NormalizedFitSnapshot&) const = default;
};

struct SelectedBackend {
  backend_selection::BackendType type = backend_selection::BackendType::CPU;
  std::string name = "none";
  std::optional<int> adrenoVersion;
  bool isMaliGpu = false;
  bool isOpenCl = false;
  bool isMetal = false;
};

/// Args: preferred type, main-gpu override, model metadata, isFinetuning,
/// and the parsed `backend` priority list (empty when the caller did not set
/// one). QVAC-23763.
using BackendResolver = std::function<SelectedBackend(
    backend_selection::BackendType,
    const std::optional<backend_selection::MainGpu>&, const ModelMetaData&,
    bool, const std::vector<std::string>&)>;

// Registers the comma-separated 'host:port' endpoints as ggml RPC devices and
// returns their process-global ggml device names in endpoint/device order.
// Throws qvac_errors::StatusError (InvalidArgument) on an empty list, a
// missing RPC backend, or an endpoint that cannot be reached.
using RpcDeviceRegistrar =
    std::function<std::vector<std::string>(const std::string&)>;

// Consume every successful prefetch before reporting a failed endpoint, so
// fabric cannot retain an idle connection for a later endpoint.
std::vector<ggml_backend_reg_t> collectRpcRegistrations(
    const std::vector<std::string>& endpoints,
    const std::vector<uint8_t>& prefetchOk, bool didPrefetch,
    const std::function<ggml_backend_reg_t(const char*)>& addServer);

struct NormalizationDependencies {
  BackendResolver resolveBackend;
  /// Authoritative eligible device set for explicit placement and every
  /// multi-GPU split mode.
  std::function<backend_selection::SplitDeviceSelection()> splitDevices;
  RpcDeviceRegistrar registerRpcDevices;
  /// Process-wide RPC devices registered by this addon, including earlier
  /// loads.
  std::function<std::unordered_set<std::string>()> addonRpcDeviceNames;
};

struct NormalizedLoad {
  common_params params;
  NormalizedFitSnapshot fitSnapshot;
  std::optional<int> adrenoVersion;
  // The `backendDevice` stat: 0 = CPU, 1 = GPU, 2 = NPU.
  int64_t runtimeBackendDevice = 0;
  // Every device the load places the model on is a Vulkan device, and the
  // load does not pin a block to the CPU. Auto-fit can still leave blocks on
  // the CPU.
  bool vulkanOnly = false;
};

NormalizationDependencies
productionDependencies(backend_selection::llamaLogCallbackF logCallback);

NormalizedFitSnapshot
makeNormalizedFitSnapshot(const common_params& params, uint32_t trainedContext);

void tuneLoadConfigMap(
    ConfigMap& configFilemap, const ModelMetaData& metadata,
    const std::optional<int>& adrenoVersion,
    const FinetuneConfigOverrides& finetuneOverrides = {},
    bool isOpenCl = false, bool isMetal = false, bool isGpu = false,
    bool isCuda = false, bool isTensorSplit = false, bool isXdna = false);

// True when a GPU load runs on a device of `family` (lowercase, e.g. "xdna"):
// the selected backend or any device of the split.
bool usesBackendFamily(
    bool isGpu, const std::string& selectedName,
    const std::vector<backend_selection::SplitDevice>& splitDevices,
    std::string_view family);

// True when every device of a non-empty explicit or split set is the NPU, so
// the load reports as an NPU load. A mixed set such as XDNA0,Vulkan0 is a GPU
// load.
bool runsOnNpuOnly(const std::vector<backend_selection::SplitDevice>& devices);

// True when the load places the model on Vulkan devices alone: the selected
// device, or every device of a non-empty split or explicit set.
bool runsOnVulkanOnly(
    const std::string& selectedName,
    const std::vector<backend_selection::SplitDevice>& splitDevices);

// True when `nGpuLayers` places every one of the model's `blockCount` blocks
// on a GPU, as fabric counts them: negative means all, and one goes to the
// output layer. An unknown block count (0) only passes a negative count.
bool offloadsEveryLayer(int32_t nGpuLayers, uint32_t blockCount);

// The first local GPU of a device set: not RPC and not the NPU. Empty when
// there is none. An NPU-led load runs its projector there.
std::string
firstLocalGpu(const std::vector<backend_selection::SplitDevice>& devices);

void validateMobileMultiDeviceConfig(
    const ConfigMap& configFilemap, llama_split_mode splitMode);

void canonicalizeCpuTensorBufferOverrides(
    std::vector<llama_model_tensor_buft_override>& overrides,
    ggml_backend_buffer_type_t parsedCpuBuft);

// Load mode selected by one of llama's deprecated load flags (mmap, no-mmap,
// direct-io, no-direct-io, mlock), which fabric's argument table no longer
// has. std::nullopt for any other key; std::invalid_argument for a value the
// flag does not take.
std::optional<llama_load_mode>
deprecatedLoadFlagMode(const std::string& flag, const std::string& value);

NormalizedLoad normalizeLoadForFit(
    const std::string& modelPath, ConfigMap configFilemap,
    const ModelMetaData& metadata,
    const FinetuneConfigOverrides& finetuneOverrides,
    const NormalizationDependencies& dependencies);

} // namespace load_fit_normalization
