#pragma once

#include <string_view>

inline bool
qvacAddonFabricPortMatches(const char* loaded, std::string_view expected) {
  return loaded != nullptr && expected == loaded;
}
