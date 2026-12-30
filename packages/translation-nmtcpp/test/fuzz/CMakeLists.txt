cmake_minimum_required(VERSION 3.25)

# Fuzz targets for translation-nmtcpp. Built only under -DBUILD_FUZZING=ON
# against test/fuzz/vcpkg.json, never the package-root manifest. See
# docs/architecture/ADDON-FUZZING.md and cmake/qvac-addon/qvac-addon.cmake
# (qvac_addon_add_fuzz_target).

set(stage "${CMAKE_SOURCE_DIR}/build-fuzz-source")
set(sdk_pin "${qvac-fabric_DIR}/translation-source.json")
set(staged_pin "${stage}/translation-source.json")
set(staged_directory "${stage}/translation-source-dir.txt")
if(NOT EXISTS "${staged_pin}" OR NOT EXISTS "${staged_directory}")
  message(FATAL_ERROR "Fabric translation source is missing. Run npm run fuzz:stage before configuring.")
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${sdk_pin}" "${staged_pin}" "${staged_directory}")
file(SHA512 "${sdk_pin}" expected_pin)
file(SHA512 "${staged_pin}" actual_pin)
if(NOT expected_pin STREQUAL actual_pin)
  message(FATAL_ERROR "Fabric translation source does not match the SDK. Run npm run fuzz:stage again.")
endif()
file(READ "${staged_directory}" translation_source)
set(indictrans_source "${translation_source}/indictrans")
if(NOT EXISTS "${indictrans_source}/nmt_loader_parse.cpp")
  message(FATAL_ERROR "Staged IndicTrans parser is missing. Run npm run fuzz:stage again.")
endif()

# Compile the production parser with full ASan and LeakSanitizer. It only
# needs GGML headers, so the shared Fabric runtime is unnecessary here.
qvac_addon_add_fuzz_target(nmt-weight-header-fuzz
  SOURCES
    nmt_weight_header_fuzz.cpp
    "${indictrans_source}/nmt_loader_parse.cpp"
  INCLUDE_DIRS
    "${indictrans_source}"
  LINK_LIBS
    qvac-fabric::headers
)
