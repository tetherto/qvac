cmake_minimum_required(VERSION 3.25)

# Shared fuzz helpers. Unmigrated addons call qvac_addon_fuzz_manifest()
# rather than qvac_addon_preproject() so overlay triplets and Android STL
# stay as this listfile already sets them. See docs/architecture/ADDON-FUZZING.md.
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/qvac-addon.cmake)

option(ANDROID_STL "Android STL linkage" c++_shared)
option(BUILD_TESTING "Build tests" OFF)
qvac_addon_fuzz_manifest()
if(BUILD_TESTING)
  list(APPEND VCPKG_MANIFEST_FEATURES "tests")
endif()

include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/ConfigureCuda.cmake)

option(SD_OPENCL "Enable OpenCL GPU backend (Android/Adreno)" OFF)
if(SD_OPENCL)
  list(APPEND VCPKG_MANIFEST_FEATURES "opencl")
endif()

find_package(cmake-bare REQUIRED PATHS node_modules/cmake-bare)
find_package(cmake-vcpkg REQUIRED PATHS node_modules/cmake-vcpkg)

set(VCPKG_OVERLAY_TRIPLETS "${CMAKE_CURRENT_SOURCE_DIR}/../../vcpkg-overlays/triplets;${VCPKG_OVERLAY_TRIPLETS}")
include("${CMAKE_CURRENT_SOURCE_DIR}/../../vcpkg-overlays/toolchains/export-bare-make-env.cmake")

project(inference-addon-sd C CXX)
qvac_use_windows_shared_crt()

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  add_compile_options(-stdlib=libc++)
endif()

find_path(VCPKG_INSTALLED_PATH share/lint-cpp/.clang-format REQUIRED)
configure_file(${VCPKG_INSTALLED_PATH}/share/lint-cpp/.clang-format
               ${CMAKE_CURRENT_SOURCE_DIR}/.clang-format COPYONLY)
configure_file(${VCPKG_INSTALLED_PATH}/share/lint-cpp/.clang-tidy
               ${CMAKE_CURRENT_SOURCE_DIR}/.clang-tidy COPYONLY)

find_path(PICOJSON_INCLUDE_DIRS "picojson/picojson.h")
find_path(QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS "inference-addon-cpp/JsInterface.hpp")

# Fuzz-only configure (BUILD_FUZZING without BUILD_TESTING): build just the
# fuzz targets and skip engine find_package() + the .bare module so pure
# parse/transform drivers keep full ASan + LSan.
qvac_addon_fuzz_only_return()

qvac_addon_use_fabric()
include(cmake/FabricDiffusion.cmake)
qvac_addon_diffusion_engine()
qvac_fabric_write_port_header(
  "${CMAKE_CURRENT_BINARY_DIR}/diffusion-fabric-port.h"
  QVAC_DIFFUSION_FABRIC_PORT "${QVAC_FABRIC_PORT_VERSION}")

find_path(STB_IMAGE_WRITE_INCLUDE_DIR "stb_image_write.h" REQUIRED)

if(WIN32)
  add_definitions(-DNOMINMAX -DWIN32_LEAN_AND_MEAN -DNOGDI)
endif()

bare_target(bare_target_value)
qvac_install_windows_runtime("${bare_target_value}")
if(bare_target_value MATCHES "^ios-")
  set(module_name "qvac__diffusion-cpp-ios")
else()
  set(module_name "qvac__diffusion-cpp-${bare_target_value}")
endif()
message("Building inference-addon-sd module '${module_name}'")

add_bare_module(inference-addon-sd NAME ${module_name} EXPORTS)
qvac_addon_link_fabric(${inference-addon-sd} ${qvac_fabric_target})

  set(ADDON_SOURCES
    ${PROJECT_SOURCE_DIR}/addon/src/js-interface/binding.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/handlers/SdCtxHandlers.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/handlers/SdGenHandlers.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/handlers/SdParsers.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/handlers/SdVidGenHandlers.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/handlers/WorldSessionHandlers.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/EsrganUpscalerModel.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/SdModel.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/WorldSessionModel.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/BackendLoader.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/PerformanceProfiles.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/EsrganUpscaler.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/ImageCodec.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/AviWriter.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/ImageUtils.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/LoggingMacros.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/BackendSelection.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/utils/VideoModelCapabilities.cpp
  )

  target_sources(
    ${inference-addon-sd}
    PRIVATE
      ${ADDON_SOURCES}
  )

  target_include_directories(
    ${inference-addon-sd}
    PRIVATE
      ${PICOJSON_INCLUDE_DIRS}
      ${QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS}
      ${STB_IMAGE_WRITE_INCLUDE_DIR}
      ${PROJECT_SOURCE_DIR}/addon/src
      ${CMAKE_CURRENT_BINARY_DIR}
  )

  target_link_libraries(
    ${inference-addon-sd}
    PRIVATE
      stable-diffusion::stable-diffusion
  )

target_compile_features(${inference-addon-sd} PRIVATE cxx_std_20)
target_compile_definitions(${inference-addon-sd} PUBLIC JS_LOGGER)
target_compile_definitions(${inference-addon-sd} PRIVATE
  QVAC_ADDON_MODULE_NAME="${module_name}")

if(WIN32)
  # cmake-bare enables WINDOWS_EXPORT_ALL_SYMBOLS. Exporting addon internals
  # makes them linker roots, preventing otherwise-unused code from being removed.
  # This addon exposes its JS API through Bare's two registration entry points;
  # no consumer links against its C++ implementation.
  set_target_properties(${inference-addon-sd}_module PROPERTIES WINDOWS_EXPORT_ALL_SYMBOLS OFF)
  target_sources(${inference-addon-sd}_module PRIVATE ${PROJECT_SOURCE_DIR}/addon/windows-exports.def)

  if(MSVC)
    # clang-cl and MSVC use the same COFF options. Preserve the existing compiler
    # optimization level and debug settings; package functions/data separately
    # so the release linker can discard unused sections and fold identical code.
    target_compile_options(${inference-addon-sd} PRIVATE
      "$<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:/Gy>"
      "$<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:/Gw>")
    target_link_options(${inference-addon-sd}_module PRIVATE
      "$<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:/OPT:REF>"
      "$<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:/OPT:ICF>")

    # The registry ports enable upstream LTO for ggml and
    # stable-diffusion. Optimize across those static-library boundaries at the
    # final lld-link step, while retaining the existing optimization level.
    if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
      target_compile_options(${inference-addon-sd} PRIVATE
        "$<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:-flto=thin>")
    endif()
  endif()
endif()

if(GGML_BACKEND_DL)
  target_compile_definitions(${inference-addon-sd} PRIVATE GGML_BACKEND_DL)
endif()

if(BUILD_TESTING)
  find_package(GTest CONFIG REQUIRED)
  include(GoogleTest)
  enable_testing()
  add_test(NAME cuda-options
    COMMAND ${CMAKE_COMMAND} -P ${CMAKE_CURRENT_SOURCE_DIR}/test/cmake/cuda-options.cmake)
  add_subdirectory(test/unit)
endif()

# Symbol-export hygiene: hide this addon's statically linked ggml /
# stable-diffusion symbols so they cannot interpose on another ggml addon
# loaded into the same process (see
# .github/actions/verify-prebuild-symbols/verify-prebuild-symbols.mjs). Matches
# every other ggml addon, which all rely on --exclude-libs,ALL alone;
# diffusion-cpp previously shipped nothing.
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  target_link_options(${inference-addon-sd}_module PRIVATE -Wl,--exclude-libs,ALL)
endif()

qvac_addon_add_fuzz_subdirectory()
