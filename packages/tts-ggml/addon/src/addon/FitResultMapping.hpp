#pragma once

#include <cstring>
#include <optional>
#include <string>
#include <vector>

#include <ggml-backend.h>
#include <inference-addon-cpp/Errors.hpp>
#include <tts-cpp/fit.h>

namespace qvac::ttsggml::addon_js {

// The plain C++ shape of an assessFit() result, mapped from tts-cpp's
// FitResult; AddonJs.hpp builds the JS object from it.

struct FitDevice {
  std::string id;
  std::string name;
  bool unified;
  double usedBytes;
  double freeBytes;
  double totalBytes;
};

// The Core ML part of a projection whose route is not "none". A sized one
// carries the verdict with the stage's Core ML envelope, beside the ggml-only
// one; an unknown projection (a prebuilt sidecar, whose memory the fitter does
// not project) carries the route alone.
struct FitCoremlSizing {
  bool fits;
  double bytes;
  bool validated;
  bool ggmlOnlyFits;
  std::string disabledReason;
};

struct FitCoreml {
  std::string route;
  std::optional<FitCoremlSizing> sizing;
};

struct FitResult {
  std::string status;
  std::vector<FitDevice> devices;
  std::optional<std::string> reason;
  std::optional<FitCoreml> coreml;
};

// The PCI bus ID when the backend reports one, so the same GPU matches across
// addons built on different backends; the device name otherwise.
//
// Unified marks memory the host owns: the CPU, an integrated GPU, a GPU that
// shares host memory, Android's OpenCL GPU, and a device that reports no
// memory of its own. A unified device that reports none takes the CPU's
// figures.
inline FitDevice fitDevice(
    ggml_backend_dev_t device, const std::string& name, bool sharesHostMemory,
    double usedBytes, double freeBytes, double totalBytes) {
  std::string id = name;
  std::string deviceName = name;
  const bool reportsNoMemory = totalBytes == 0;
  bool unified = sharesHostMemory || reportsNoMemory;
  if (device != nullptr) {
    ggml_backend_dev_props props{};
    ggml_backend_dev_get_props(device, &props);
    id = props.device_id != nullptr ? props.device_id : props.name;
    deviceName = props.name;
    unified = unified || props.memory_unified ||
              props.type == GGML_BACKEND_DEVICE_TYPE_IGPU ||
              props.type == GGML_BACKEND_DEVICE_TYPE_CPU;
#if defined(__ANDROID__)
    const char* registry =
        ggml_backend_reg_name(ggml_backend_dev_backend_reg(device));
    unified = unified ||
              (registry != nullptr && std::strcmp(registry, "OpenCL") == 0);
#endif
  }
  if (unified && reportsNoMemory) {
    if (ggml_backend_dev_t host =
            ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU)) {
      size_t hostFree = 0;
      size_t hostTotal = 0;
      ggml_backend_dev_memory(host, &hostFree, &hostTotal);
      freeBytes = static_cast<double>(hostFree);
      totalBytes = static_cast<double>(hostTotal);
    }
  }
  return {id, deviceName, unified, usedBytes, freeBytes, totalBytes};
}

// A load the fitter could not measure would still start, so it is unknown:
// Supertonic's compute paths outside the fused graph it models, a Core ML
// stage with no memory estimate, and a failed measurement. A request or model
// file the fitter refuses rejects as an invalid argument, and any other
// failure as an internal one.
inline FitResult unsizedOrThrow(const std::string& reason) {
  if (reason == "compute-path-not-supported" ||
      reason == "coreml-memory-estimate-unavailable" ||
      reason == "measurement-failed") {
    return FitResult{"unknown", {}, reason};
  }
  const bool invalid = reason == "invalid-arguments" ||
                       reason == "workload-too-large" ||
                       reason == "model-unreadable";
  throw qvac_errors::StatusError(
      invalid ? qvac_errors::general_error::InvalidArgument
              : qvac_errors::general_error::InternalError,
      "assessFit: " + reason);
}

// One row for the device the load resolved to, then the host CPU, which holds
// the host-side buffers. A load on the CPU is one row holding both.
inline FitResult toFitResult(const tts_cpp::FitResult& fit) {
  if (fit.status == tts_cpp::FitStatus::Error) {
    FitResult result = unsizedOrThrow(fit.reason);
    // The route that made the load unsized stays visible, without the sizing
    // the fitter skipped.
    if (fit.coreml.route != "none") {
      result.coreml = FitCoreml{fit.coreml.route, std::nullopt};
    }
    return result;
  }
  FitResult result;
  result.status =
      fit.status == tts_cpp::FitStatus::Success ? "fits" : "does-not-fit";
  if (fit.coreml.route != "none") {
    result.coreml = FitCoreml{
        fit.coreml.route,
        FitCoremlSizing{
            fit.coreml.fits,
            static_cast<double>(fit.coreml.bytes),
            fit.coreml.validated,
            fit.coreml.ggml_only_fits,
            fit.coreml.disabled_reason}};
  }

  ggml_backend_dev_t host =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (fit.device_is_cpu) {
    result.devices.push_back(fitDevice(
        host,
        fit.device_name,
        true,
        static_cast<double>(fit.device.total_bytes + fit.host_bytes),
        static_cast<double>(fit.device_free_bytes),
        static_cast<double>(fit.device_total_bytes)));
    return result;
  }

  result.devices.push_back(fitDevice(
      ggml_backend_dev_by_name(fit.device_name.c_str()),
      fit.device_name,
      fit.device_shares_host_memory,
      static_cast<double>(fit.device.total_bytes),
      static_cast<double>(fit.device_free_bytes),
      static_cast<double>(fit.device_total_bytes)));

  size_t hostFree = 0;
  size_t hostTotal = 0;
  if (host != nullptr) {
    ggml_backend_dev_memory(host, &hostFree, &hostTotal);
  }
  result.devices.push_back(fitDevice(
      host,
      "CPU",
      true,
      static_cast<double>(fit.host_bytes),
      static_cast<double>(hostFree),
      static_cast<double>(hostTotal)));
  return result;
}

} // namespace qvac::ttsggml::addon_js
