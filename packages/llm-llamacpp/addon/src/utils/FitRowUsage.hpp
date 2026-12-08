#pragma once
#include <vector>

#include <common/fit.h>

namespace qvac_lib_inference_addon_llama {

/// The bytes a fit breakdown row charges its device. The trailing host row
/// charges the host weights fabric's fit counts as resident for the load
/// (common_fit_host_model_resident), so @p devices is the probe's device list.
inline double fitRowUsedBytes(
    const common_device_memory_data& row, bool hostRow,
    const llama_model_params& mparams,
    const std::vector<ggml_backend_dev_t>& devices) {
  const size_t model =
      hostRow ? common_fit_host_model_resident(mparams, devices, row)
              : row.model;
  return static_cast<double>(model) + static_cast<double>(row.context) +
         static_cast<double>(row.compute);
}

} // namespace qvac_lib_inference_addon_llama
