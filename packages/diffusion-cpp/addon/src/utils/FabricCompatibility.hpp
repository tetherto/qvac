#pragma once

#include <cstring>

#include <qvac-fabric.h>

#include "diffusion-fabric-port.h"

namespace qvac_lib_inference_addon_sd {

inline bool hasMatchingFabricRuntime() {
  return std::strcmp(qvac_fabric_port_version(), QVAC_DIFFUSION_FABRIC_PORT) ==
         0;
}

} // namespace qvac_lib_inference_addon_sd
