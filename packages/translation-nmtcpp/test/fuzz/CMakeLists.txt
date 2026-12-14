cmake_minimum_required(VERSION 3.25)

# Fuzz targets for translation-nmtcpp. Built only under -DBUILD_FUZZING=ON
# against test/fuzz/vcpkg.json, never the package-root manifest. See
# docs/architecture/ADDON-FUZZING.md and cmake/qvac-addon/qvac-addon.cmake
# (qvac_addon_add_fuzz_target).

include("${CMAKE_CURRENT_LIST_DIR}/../../../fabric/cmake/stage-translation.cmake")
qvac_fabric_fetch_translation_source(translation_source)
set(indictrans_source "${translation_source}/indictrans")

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
