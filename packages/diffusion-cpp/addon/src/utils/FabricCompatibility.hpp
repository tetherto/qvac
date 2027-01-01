#pragma once

#include <qvac-addon/fabric-port.h>
#include <qvac-fabric.h>

#include "diffusion-fabric-port.h"

namespace qvac_lib_inference_addon_sd {

inline bool hasMatchingFabricRuntime() {
  return qvacAddonFabricPortMatches(
      qvac_fabric_port_version(), QVAC_DIFFUSION_FABRIC_PORT);
}

} // namespace qvac_lib_inference_addon_sd
