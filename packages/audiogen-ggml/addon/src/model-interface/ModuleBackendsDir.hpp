#pragma once

#include <filesystem>
#include <string>

#include <qvac-fabric.h>

namespace qvac::audiogenggml {

inline std::filesystem::path
resolveBackendsDir(const std::string& /*configured*/) {
  qvac_fabric_load_backends();
  return std::filesystem::path(qvac_fabric_backends_dir());
}

} // namespace qvac::audiogenggml
