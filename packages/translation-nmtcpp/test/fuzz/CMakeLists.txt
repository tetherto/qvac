cmake_minimum_required(VERSION 3.25)

# Fuzz targets for translation-nmtcpp. Built only under -DBUILD_FUZZING=ON
# against test/fuzz/vcpkg.json, never the package-root manifest. See
# docs/architecture/ADDON-FUZZING.md and cmake/qvac-addon/qvac-addon.cmake
# (qvac_addon_add_fuzz_target).

include("${CMAKE_SOURCE_DIR}/test/source/translation-source.cmake")
load_staged_translation_source(translation_source)

# Compile the production parser with full ASan and LeakSanitizer. It only
# needs GGML headers, so the shared Fabric runtime is unnecessary here.
qvac_addon_add_fuzz_target(nmt-weight-header-fuzz
  SOURCES
    nmt_weight_header_fuzz.cpp
    "${translation_source}/indictrans/nmt_loader_parse.cpp"
  INCLUDE_DIRS
    "${translation_source}/indictrans"
  LINK_LIBS
    qvac-fabric::headers
)
