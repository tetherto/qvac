#include "BackendSelection.hpp"

#include <algorithm>
#include <cctype>
#include <exception>
#include <regex>
#include <string_view>
#include <vector>

#include <common/common.h>

namespace qvac_lib_inference_addon_decision::backend_selection {

namespace {

constexpr int K_ADRENO_PROJECTOR_GPU_THRESHOLD = 800;

std::string lowerCopy(const char* value) {
  if (value == nullptr) {
    return {};
  }
  std::string lower(value);
  std::ranges::transform(lower, lower.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return lower;
}

bool hasBackendFamily(
    std::string_view deviceName, std::string_view registryName,
    std::string_view family) {
  if (registryName == family) {
    return true;
  }
  if (family == "opencl") {
    return deviceName == "gpuopencl" || deviceName.starts_with("opencl");
  }
  return deviceName.starts_with(family);
}

// Accept Metal device prefixes alongside ggml's MTL registry identity.
bool hasMetalFamily(
    std::string_view deviceName, std::string_view registryName) {
  const auto hasMetalPrefix = [](std::string_view name) {
    return name.starts_with("mtl") || name.starts_with("metal");
  };
  return hasMetalPrefix(deviceName) || registryName == "mtl" ||
         registryName == "metal";
}

std::string
registryNameOf(const BackendInterface& bckI, const ggml_backend_dev_t dev) {
  const ggml_backend_reg_t reg = bckI.ggml_backend_dev_backend_reg(dev);
  return lowerCopy(reg != nullptr ? bckI.ggml_backend_reg_name(reg) : nullptr);
}

std::string
deviceIdentity(const BackendInterface& bckI, const ggml_backend_dev_t dev) {
  const ggml_backend_reg_t reg = bckI.ggml_backend_dev_backend_reg(dev);
  const char* namePtr = bckI.ggml_backend_dev_name(dev);
  const char* registryPtr =
      reg != nullptr ? bckI.ggml_backend_reg_name(reg) : nullptr;
  const std::string name = namePtr != nullptr ? namePtr : "unnamed";
  const std::string registry =
      registryPtr != nullptr ? registryPtr : "unknown registry";
  return name + " (" + registry + ")";
}

const char* typeName(enum ggml_backend_dev_type type) {
  switch (type) {
  case GGML_BACKEND_DEVICE_TYPE_CPU:
    return "CPU";
  case GGML_BACKEND_DEVICE_TYPE_GPU:
    return "GPU";
  case GGML_BACKEND_DEVICE_TYPE_IGPU:
    return "IGPU";
  case GGML_BACKEND_DEVICE_TYPE_ACCEL:
    return "ACCEL";
  default:
    return "unknownEnum";
  }
}

} // namespace

BackendInterface registryInterface(llamaLogCallbackF logCallback) {
  return BackendInterface{
      .ggml_backend_dev_count = ggml_backend_dev_count,
      .ggml_backend_dev_backend_reg = ggml_backend_dev_backend_reg,
      .ggml_backend_dev_get = ggml_backend_dev_get,
      .ggml_backend_reg_name = ggml_backend_reg_name,
      .ggml_backend_dev_description = ggml_backend_dev_description,
      .ggml_backend_dev_name = ggml_backend_dev_name,
      .ggml_backend_dev_type = ggml_backend_dev_type,
      .llamaLogCallback = logCallback};
}

ChosenBackend chooseGpuBackend(const BackendInterface& bckI) {
  const auto log = [&bckI](ggml_log_level level, const std::string& text) {
    if (bckI.llamaLogCallback != nullptr) {
      bckI.llamaLogCallback(level, text.c_str(), nullptr);
    }
  };

  // Buckets in priority order; each keeps registry order.
  std::vector<ChosenBackend> openCl;
  std::vector<ChosenBackend> cuda;
  std::vector<ChosenBackend> gpu;
  std::vector<ChosenBackend> igpu;
  std::vector<std::string> rejected;
  std::optional<int> adrenoVersion;
  bool maliGpu = false;

  for (size_t i = 0; i < bckI.ggml_backend_dev_count(); ++i) {
    const ggml_backend_dev_t dev = bckI.ggml_backend_dev_get(i);
    const enum ggml_backend_dev_type type = bckI.ggml_backend_dev_type(dev);
    ChosenBackend candidate{
        .type = BackendType::GPU,
        .name = lowerCopy(bckI.ggml_backend_dev_name(dev)),
        .device = dev,
        .isOpenCl = false,
        .description = lowerCopy(bckI.ggml_backend_dev_description(dev))};
    log(GGML_LOG_LEVEL_INFO,
        string_format(
            "Backend detected: description = %s, backend = %s, type = %s",
            candidate.description.c_str(),
            candidate.name.c_str(),
            typeName(type)));
    if (type != GGML_BACKEND_DEVICE_TYPE_GPU &&
        type != GGML_BACKEND_DEVICE_TYPE_IGPU) {
      continue;
    }
    const std::string registry = registryNameOf(bckI, dev);
    // RPC devices only join a load by name, never automatically.
    if (hasBackendFamily(candidate.name, registry, "rpc")) {
      continue;
    }
    candidate.isOpenCl = hasBackendFamily(candidate.name, registry, "opencl");
    const bool eligibleOpenCl =
        candidate.isOpenCl &&
        candidate.description.find("adreno") != std::string::npos;
    const bool eligible =
        eligibleOpenCl ||
        (!candidate.isOpenCl &&
         (hasBackendFamily(candidate.name, registry, "cuda") ||
          hasBackendFamily(candidate.name, registry, "vulkan") ||
          hasMetalFamily(candidate.name, registry)));
    if (eligible) {
      // Across every eligible device, as llm does: one Adreno shows up as both
      // an OpenCL and a Vulkan device, and only one name may carry its tier.
      if (const std::optional<int> tier =
              parseAdrenoVersion(candidate.description);
          tier.has_value() && (!adrenoVersion.has_value() ||
                               tier.value() > adrenoVersion.value())) {
        adrenoVersion = tier;
      }
      maliGpu =
          maliGpu || candidate.description.find("mali") != std::string::npos;
    }
    if (candidate.isOpenCl) {
      // OpenCL is only reliable on Adreno.
      if (candidate.description.find("adreno") == std::string::npos) {
        rejected.emplace_back(deviceIdentity(bckI, dev));
        continue;
      }
      openCl.push_back(std::move(candidate));
    } else if (hasBackendFamily(candidate.name, registry, "cuda")) {
      cuda.push_back(std::move(candidate));
    } else if (
        hasBackendFamily(candidate.name, registry, "vulkan") ||
        hasMetalFamily(candidate.name, registry)) {
      (type == GGML_BACKEND_DEVICE_TYPE_GPU ? gpu : igpu)
          .push_back(std::move(candidate));
    } else {
      rejected.emplace_back(deviceIdentity(bckI, dev));
    }
  }

  // Adreno runs OpenCL; CUDA before the generic bucket, where Vulkan lands;
  // a discrete GPU before an integrated one.
  for (const auto& [bucket, label] :
       {std::pair{&openCl, "GPU OpenCL"},
        std::pair{&cuda, "GPU CUDA"},
        std::pair{&gpu, "GPU Backend"},
        std::pair{&igpu, "iGPU Backend"}}) {
    if (!bucket->empty()) {
      log(GGML_LOG_LEVEL_INFO,
          string_format("Chosen %s: %s", label, bucket->front().name.c_str()));
      ChosenBackend chosen = bucket->front();
      chosen.adrenoVersion = adrenoVersion;
      chosen.maliGpu = maliGpu;
      return chosen;
    }
  }

  if (!rejected.empty()) {
    std::string message = "No eligible GPU backend found; rejected ";
    for (size_t index = 0; index < rejected.size(); ++index) {
      message += (index > 0 ? ", " : "") + rejected[index];
    }
    log(GGML_LOG_LEVEL_WARN, message + "; falling back to CPU");
  }
  log(GGML_LOG_LEVEL_INFO, "Chosen CPU");
  return {};
}

std::optional<int> parseAdrenoVersion(const std::string& gpuDescription) {
  static const std::regex adrenoRegex(R"(dreno.*?(\d+))");
  std::smatch matches;
  if (std::regex_search(gpuDescription, matches, adrenoRegex) &&
      matches.size() > 1) {
    try {
      return std::stoi(matches[1].str());
    } catch (const std::exception&) {
      return std::nullopt;
    }
  }
  return std::nullopt;
}

ProjectorPlacement
projectorPlacement(const ChosenBackend& chosen, bool android) {
  if (chosen.type != BackendType::GPU) {
    return {.onGpu = false, .reason = "the model runs on the CPU"};
  }
  if (!android) {
    return {.onGpu = true, .reason = "auto-default"};
  }
  if (chosen.adrenoVersion.has_value() &&
      chosen.adrenoVersion.value() >= K_ADRENO_PROJECTOR_GPU_THRESHOLD) {
    return {.onGpu = true, .reason = "auto-default, Adreno 800+"};
  }
  return {
      .onGpu = false,
      .reason = chosen.maliGpu ? "auto-default, Mali GPU"
                : chosen.adrenoVersion.has_value()
                    ? "auto-default, Adreno <800"
                    : "auto-default, non-Adreno-800+ GPU"};
}

} // namespace qvac_lib_inference_addon_decision::backend_selection
