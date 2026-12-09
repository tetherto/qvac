#include "BackendLoader.hpp"

#include <mutex>

#include <ggml-backend.h>
#include <qvac-fabric.h>

namespace qvac_lib_inference_addon_sd {

void loadBackendModulesOnce(const std::string& backendsDir) {
  qvac_fabric_load_backends();
  if (backendsDir.empty()) {
    return;
  }
  static std::once_flag customBackendsLoaded;
  std::call_once(customBackendsLoaded, [&backendsDir]() {
    ggml_backend_load_all_from_path(backendsDir.c_str());
  });
}

} // namespace qvac_lib_inference_addon_sd
