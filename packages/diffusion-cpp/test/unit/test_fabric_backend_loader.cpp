#include <string>

#include <ggml-backend.h>
#include <qvac-fabric.h>

#include "utils/BackendLoader.hpp"
#include "utils/FabricCompatibility.hpp"

namespace {
size_t fabricLoads = 0;
size_t customLoads = 0;
std::string loadedPath;
const char* runtimePort = QVAC_DIFFUSION_FABRIC_PORT;
} // namespace

extern "C" size_t qvac_fabric_load_backends(void) {
  ++fabricLoads;
  return 1;
}

extern "C" void ggml_backend_load_all_from_path(const char* path) {
  ++customLoads;
  loadedPath = path;
}

extern "C" const char* qvac_fabric_port_version(void) { return runtimePort; }

int main() {
  if (!qvac_lib_inference_addon_sd::hasMatchingFabricRuntime()) {
    return 3;
  }
  runtimePort = "incompatible-runtime";
  if (qvac_lib_inference_addon_sd::hasMatchingFabricRuntime()) {
    return 4;
  }
  using qvac_lib_inference_addon_sd::loadBackendModulesOnce;
  loadBackendModulesOnce("");
  if (fabricLoads != 1 || customLoads != 0) {
    return 1;
  }
  const std::string customPath = "custom-backends";
  loadBackendModulesOnce(customPath);
  loadBackendModulesOnce(customPath);
  return fabricLoads == 3 && customLoads == 1 && loadedPath == customPath ? 0
                                                                          : 2;
}
