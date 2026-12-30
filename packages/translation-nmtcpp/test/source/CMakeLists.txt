cmake_minimum_required(VERSION 3.25)
project(translation_test_source LANGUAGES NONE)

# Stage the checksum-verified source pinned by the SDK before the fuzz build.
find_package(qvac-fabric CONFIG REQUIRED
  PATHS "${CMAKE_CURRENT_SOURCE_DIR}/../../node_modules/@qvac/fabric/prebuilds/share/qvac-fabric/cmake"
  NO_DEFAULT_PATH)
include("${CMAKE_CURRENT_SOURCE_DIR}/translation-source.cmake")
qvac_fabric_fetch_translation_source(translation_source)
file(CONFIGURE OUTPUT "${CMAKE_BINARY_DIR}/translation-source-dir.txt" CONTENT "${translation_source}")
file(COPY_FILE "${translation_sdk_pin}"
  "${CMAKE_BINARY_DIR}/translation-source.json" ONLY_IF_DIFFERENT)
