#include "BackendLoader.hpp"

#include <qvac-fabric.h>

namespace qvac_lib_inference_addon_sd {

void loadBackendModulesOnce(const std::string&) { qvac_fabric_load_backends(); }

} // namespace qvac_lib_inference_addon_sd
