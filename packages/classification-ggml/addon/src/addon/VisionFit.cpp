#include "VisionFit.hpp"

#include <cstring>
#include <initializer_list>
#include <memory>
#include <utility>

#include <gguf.h>

#include "FabricModel.hpp"
#include "model-interface/GgmlBackend.hpp"
#include "model-interface/worldground3d/WorldGround3DModel.hpp"

#if defined(__APPLE__)
#include <TargetConditionals.h>
#if TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
#include <os/proc.h>
#endif
#endif

#include <ggml-backend.h>
#include <inference-addon-cpp/Errors.hpp>

namespace classification_ggml::fit {

namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

bool isWorldGround3D(const std::string& path) {
  // No ggml context is requested, so only the header and the key-value and
  // tensor tables are read.
  const std::unique_ptr<gguf_context, decltype(&gguf_free)> gguf(
      gguf_init_from_file(path.c_str(), {/*no_alloc=*/true, /*ctx=*/nullptr}),
      gguf_free);
  if (!gguf)
    throw StatusError(InvalidArgument, "cannot read GGUF metadata: " + path);
  const int64_t key = gguf_find_key(gguf.get(), "general.architecture");
  const std::string architecture =
      key >= 0 && gguf_get_kv_type(gguf.get(), key) == GGUF_TYPE_STRING
          ? gguf_get_val_str(gguf.get(), key)
          : "";
  if (architecture == worldground3d::ARCHITECTURE)
    return true;
  if (architecture == "megaloc" || architecture == "bridgedepth" ||
      architecture == "cleanpose" || architecture == "rtmdet-ins")
    return false;
  // The MobileNet loader never reads general.architecture; it takes any file
  // that has its tensors, so the first and the last one identify it.
  if (gguf_find_tensor(gguf.get(), "features.0.0.weight") >= 0 &&
      gguf_find_tensor(gguf.get(), "classifier.3.weight") >= 0)
    return false;
  throw StatusError(
      InvalidArgument,
      "not a MobileNet, MegaLoc, BridgeDepth, CleanPose, RTMDet-Ins-m or "
      "WorldGround3D head GGUF: " +
          path +
          (architecture.empty()
               ? std::string()
               : " (general.architecture " + architecture + ")"));
}

uint64_t checkedSum(std::initializer_list<uint64_t> terms) {
  uint64_t total = 0;
  for (const uint64_t term : terms) {
    if (term > MAX_JS_SAFE_INTEGER - total)
      throw StatusError(
          InternalError, "assessFit: the footprint overflows a safe integer");
    total += term;
  }
  return total;
}

// The PCI bus ID when the backend reports one, so the same GPU matches across
// addons built on different backends; the device name otherwise.
//
// Unified marks memory the host owns: the CPU, an integrated GPU, a GPU that
// says it shares host memory, Android's OpenCL GPU, and a device that reports
// no memory of its own. A unified device that reports none takes the CPU's
// figures.
FitDevice fitDevice(
    ggml_backend_dev_t device, ggml_backend_dev_t host, uint64_t usedBytes) {
  ggml_backend_dev_props props{};
  ggml_backend_dev_get_props(device, &props);
  uint64_t freeBytes = static_cast<uint64_t>(props.memory_free);
  uint64_t totalBytes = static_cast<uint64_t>(props.memory_total);
  const bool reportsNoMemory = totalBytes == 0;
#if defined(__ANDROID__)
  const char* registry =
      ggml_backend_reg_name(ggml_backend_dev_backend_reg(device));
  const bool androidOpenCl =
      registry != nullptr && std::strcmp(registry, "OpenCL") == 0;
#else
  const bool androidOpenCl = false;
#endif
  const bool unified = props.memory_unified ||
                       props.type == GGML_BACKEND_DEVICE_TYPE_IGPU ||
                       props.type == GGML_BACKEND_DEVICE_TYPE_CPU ||
                       androidOpenCl || reportsNoMemory;
  if (unified && reportsNoMemory) {
    size_t hostFree = 0;
    size_t hostTotal = 0;
    ggml_backend_dev_memory(host, &hostFree, &hostTotal);
    freeBytes = static_cast<uint64_t>(hostFree);
    totalBytes = static_cast<uint64_t>(hostTotal);
  }
  const std::string name = props.name != nullptr ? props.name : "";
  return {
      props.device_id != nullptr ? props.device_id : name,
      name,
      unified,
      usedBytes,
      freeBytes,
      totalBytes};
}

} // namespace

FitResult assessVisionFit(
    const std::string& path, const std::string& backend,
    const std::string& backendsDir, int width, int height, int threads,
    uint64_t marginBytes, std::optional<uint32_t> maxInstances,
    const std::string& textModelPath, const std::string& mmprojPath) {
  if (!isWorldGround3D(path)) {
    return bindings::callFabric([&] {
      return assessModelFit(
          path,
          backend,
          backendsDir,
          width,
          height,
          threads,
          marginBytes,
          maxInstances);
    });
  }
  if (width <= 0 || height <= 0)
    throw StatusError(
        InvalidArgument, "WorldGround3D: width and height are required");
  const auto footprint = bindings::callFabric([&] {
    return worldground3d::WorldGround3DModel::measure(
        {path, textModelPath, mmprojPath, backendsDir, backend, threads},
        static_cast<uint32_t>(width),
        static_cast<uint32_t>(height));
  });
  const uint64_t hostBytes = checkedSum(
      {footprint.hostWeightBytes,
       footprint.hostComputeBytes,
       footprint.hostWorkBytes,
       footprint.hostContextBytes,
       footprint.hostStagingBytes});

  // The selected device first, then the host CPU. A CPU load is one row that
  // carries every host term. A verdict always carries the host row, so a
  // registry without a CPU device to name it by leaves the load unsized.
  FitResult result;
  ggml_backend_dev_t host = nullptr;
  ggml_backend_dev_t device = nullptr;
  {
    // Only the lookups read the registry. The memory queries below ask the
    // driver, which can be slow on a first call, so they run outside the
    // lock: the MobileNet load takes this mutex on the JS thread.
    const std::lock_guard<std::mutex> lock(backendRegistryMutex());
    host = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
    if (!footprint.deviceIsCpu)
      device = ggml_backend_dev_by_name(footprint.deviceName.c_str());
  }
  if (host == nullptr)
    return result;
  std::vector<FitDevice> rows;
  if (!footprint.deviceIsCpu) {
    if (device == nullptr)
      return result;
    rows.push_back(fitDevice(
        device,
        host,
        checkedSum(
            {footprint.deviceWeightBytes,
             footprint.deviceComputeBytes,
             footprint.deviceContextBytes})));
  }
  rows.push_back(fitDevice(host, host, hostBytes));
  if (!memoryIsReadable(rows))
    return result;

#if defined(__APPLE__) && TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
  capToAppLimit(rows, static_cast<uint64_t>(os_proc_available_memory()));
#endif

  result.status = fitVerdict(rows, marginBytes);
  result.devices = std::move(rows);
  return result;
}

} // namespace classification_ggml::fit
