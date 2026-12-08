cmake_minimum_required(VERSION 3.25)

# Include config file to override options (must be before option() calls).
if(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/config.cmake)
  include(${CMAKE_CURRENT_SOURCE_DIR}/config.cmake)
endif()

# Shared addon build helpers. See docs/architecture/ADDON-CMAKE-TEMPLATE.md.
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/qvac-addon.cmake)
qvac_addon_preproject()
option(USE_BERGAMOT "Enable Bergamot backend support" ON)
# Off by default: Adreno 830 ggml-opencl M%4 assertion (QVAC-17790)
option(USE_OPENCL "Prefer/allow OpenCL backend for GPU inference" OFF)
if(USE_OPENCL AND NOT BUILD_FUZZING)
  list(APPEND VCPKG_MANIFEST_FEATURES indictrans-opencl)
endif()

# NMT's production graph (sentencepiece / marian-dev / bergamot) resolves
# abseil@onnxruntime#1. FuzzTest needs abseil[asan] 20260526.0. Those cannot
# share a vcpkg prefix, so fuzz has its own manifest (test/fuzz/vcpkg.json)
# and its own build tree. See docs/architecture/ADDON-FUZZING.md.
if(BUILD_FUZZING AND BUILD_TESTING)
  message(FATAL_ERROR
    "translation-nmtcpp cannot configure BUILD_TESTING and BUILD_FUZZING in one "
    "tree: production NMT pins abseil@onnxruntime#1, which cannot coexist with "
    "FuzzTest's abseil[asan] 20260526.0. Configure fuzz in a separate tree "
    "(-D BUILD_FUZZING=ON -D BUILD_TESTING=OFF, npm run fuzz:build).")
endif()
if(BUILD_FUZZING)
  set(VCPKG_MANIFEST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/test/fuzz")
endif()

project(translation-nmtcpp
  LANGUAGES C CXX)

qvac_addon_project_setup(VALGRIND_SUPP PRE_COMMIT_HOOK)

# Fuzz-only configure: skip sentencepiece / Bergamot / protobuf / the .bare
# module. Headers for ggml.h still come from the npm @qvac/fabric package.
if(BUILD_FUZZING)
  qvac_addon_use_fabric()
  enable_testing()
  add_subdirectory(test/fuzz)
  return()
endif()

# Required by Tokenizers
if(ANDROID)
  set(ANDROID_TOOLCHAIN_ROOT "$ENV{ANDROID_TOOLCHAIN_ROOT}")
  set(ANDROID_NATIVE_API_LEVEL "$ENV{ANDROID_NATIVE_API_LEVEL}")
endif()

find_path(QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS "inference-addon-cpp/BlobsStream.hpp")

find_package(absl CONFIG QUIET)
find_package(protobuf CONFIG REQUIRED)

if(NOT WIN32 AND NOT CMAKE_SYSTEM_NAME STREQUAL "Android")
  find_package(Iconv REQUIRED)
endif()

find_package(PkgConfig QUIET)

find_package(sentencepiece CONFIG QUIET)
if(sentencepiece_FOUND)
  set(SENTENCEPIECE_TARGET sentencepiece::sentencepiece)
elseif(NOT WIN32)
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(sentencepiece REQUIRED IMPORTED_TARGET sentencepiece)
  set(SENTENCEPIECE_TARGET PkgConfig::sentencepiece)
else()
  find_path(SENTENCEPIECE_INCLUDE_DIR
    NAMES sentencepiece_processor.h
    PATHS ${CMAKE_PREFIX_PATH}
    PATH_SUFFIXES include
  )

  find_library(SENTENCEPIECE_LIBRARY
    NAMES sentencepiece
    PATHS ${CMAKE_PREFIX_PATH}
    PATH_SUFFIXES lib
  )

  if(USE_BERGAMOT)
    find_library(SENTENCEPIECE_TRAIN_LIBRARY
	NAMES sentencepiece_train
    	PATHS ${CMAKE_PREFIX_PATH}
    	PATH_SUFFIXES lib
    )
  endif(USE_BERGAMOT)

  if(SENTENCEPIECE_INCLUDE_DIR AND SENTENCEPIECE_LIBRARY)
    add_library(sentencepiece::sentencepiece UNKNOWN IMPORTED)
    set_target_properties(sentencepiece::sentencepiece PROPERTIES
      IMPORTED_LOCATION "${SENTENCEPIECE_LIBRARY}"
      INTERFACE_INCLUDE_DIRECTORIES "${SENTENCEPIECE_INCLUDE_DIR}"
    )

    if(USE_BERGAMOT)
      if(SENTENCEPIECE_TRAIN_LIBRARY)
        set_property(TARGET sentencepiece::sentencepiece APPEND PROPERTY
	INTERFACE_LINK_LIBRARIES "${SENTENCEPIECE_TRAIN_LIBRARY}"
      )
      endif(SENTENCEPIECE_TRAIN_LIBRARY)
    endif(USE_BERGAMOT)

    set(SENTENCEPIECE_TARGET sentencepiece::sentencepiece)
    set(SENTENCEPIECE_INCLUDE_DIRS "${SENTENCEPIECE_INCLUDE_DIR}")
  else()
    if(PkgConfig_FOUND)
      pkg_check_modules(sentencepiece QUIET IMPORTED_TARGET sentencepiece)
      if(sentencepiece_FOUND)
        set(SENTENCEPIECE_TARGET PkgConfig::sentencepiece)
      else()
        message(FATAL_ERROR "sentencepiece not found. Please install it via vcpkg.")
      endif()
    else()
      message(FATAL_ERROR "sentencepiece not found. Please install it via vcpkg.")
    endif()
  endif()
endif()

# Configure and add bergamot-translator if enabled
if(USE_BERGAMOT)
  find_package(bergamot-translator CONFIG REQUIRED)
endif()

# ggml runtime is the shared @qvac/fabric prebuild (dynamically linked, loaded
# once per process); sets qvac_fabric_target.
qvac_addon_use_fabric()
find_package(fabric-indictrans CONFIG REQUIRED)

# The archive must use the same GGML ABI as the runtime that loads the addon.
get_filename_component(_fabric_install_root "${fabric-indictrans_DIR}/../.." ABSOLUTE)
qvac_fabric_installed_port_version("${_fabric_install_root}" _indictrans_fabric_version)
if(NOT _indictrans_fabric_version STREQUAL QVAC_FABRIC_PORT_VERSION)
  message(FATAL_ERROR
    "fabric-indictrans uses qvac-fabric ${_indictrans_fabric_version}, "
    "but the installed @qvac/fabric uses ${QVAC_FABRIC_PORT_VERSION}.")
endif()

set(_indictrans_port_header_dir "${CMAKE_CURRENT_BINARY_DIR}/indictrans-fabric-port")
qvac_fabric_write_port_header(
  "${_indictrans_port_header_dir}/qvac-fabric-indictrans-port.h"
  QVAC_FABRIC_INDICTRANS_PORT "${_indictrans_fabric_version}")

function(link_fabric_indictrans target)
  target_include_directories(${target} PRIVATE
    $<TARGET_PROPERTY:fabric-indictrans::fabric-indictrans,INTERFACE_INCLUDE_DIRECTORIES>)
  # The addon resolves GGML from @qvac/fabric, so link only the engine archive.
  target_link_libraries(${target} PRIVATE "$<TARGET_LINKER_FILE:fabric-indictrans::fabric-indictrans>")
endfunction()

add_bare_module(translation-nmtcpp EXPORTS)

target_sources(
  ${translation-nmtcpp}
  PRIVATE
    ${PROJECT_SOURCE_DIR}/addon/src/js-interface/binding.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/TranslationModel.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/PivotTranslationModel.cpp
    ${PROJECT_SOURCE_DIR}/addon/src/model-interface/NmtLazyInitializeBackend.cpp
)

# Add bergamot source files if enabled
if(USE_BERGAMOT)
  target_sources(
    ${translation-nmtcpp}
    PRIVATE
      ${PROJECT_SOURCE_DIR}/addon/src/model-interface/bergamot.cpp
  )
endif()
target_include_directories(
  ${translation-nmtcpp}
  PRIVATE
    ${PROJECT_SOURCE_DIR}/addon/src
    ${QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS}
    ${_indictrans_port_header_dir}
)

if("${CMAKE_SYSTEM_PROCESSOR}" MATCHES "^(arm|aarch64|ARM64)")
  target_compile_definitions(
    ${translation-nmtcpp}
    PRIVATE
    ARM FMA SSE
  )
endif()

# Add bergamot compile definition if enabled
if(USE_BERGAMOT)
  target_compile_definitions(
    ${translation-nmtcpp}
    PRIVATE
      HAVE_BERGAMOT
  )
endif()

if(DEFINED SENTENCEPIECE_INCLUDE_DIRS)
  target_include_directories(
    ${translation-nmtcpp}
    PRIVATE
      ${SENTENCEPIECE_INCLUDE_DIRS}
  )
endif()

link_fabric_indictrans(${translation-nmtcpp})
qvac_addon_link_fabric(${translation-nmtcpp} ${qvac_fabric_target})

# When using Bergamot, we configured SPM_PROTOBUF_PROVIDER=package, which means sentencepiece
# uses external protobuf (from vcpkg) instead of its built-in protobuf-lite.
# Therefore, we must link vcpkg's protobuf to provide the protobuf symbols.
# Note: Bergamot includes its own sentencepiece, so we don't link vcpkg's sentencepiece.
if(USE_BERGAMOT)
  target_link_libraries(
    ${translation-nmtcpp}
    PRIVATE
      protobuf::libprotobuf
  )
else()
  # When NOT using Bergamot, link vcpkg's sentencepiece and protobuf
  target_link_libraries(
    ${translation-nmtcpp}
    PRIVATE
      ${SENTENCEPIECE_TARGET}
      protobuf::libprotobuf
  )
endif()

if(absl_FOUND)
  target_link_libraries(
    ${translation-nmtcpp}
    PRIVATE
      absl::flags
      absl::flags_internal
  )
endif()

# Link bergamot library if enabled
if(USE_BERGAMOT)
  target_link_libraries(
    ${translation-nmtcpp}
    PRIVATE
      bergamot-translator::bergamot-translator
  )
endif()

qvac_addon_finalize(${translation-nmtcpp})

if(BUILD_TESTING)
  enable_testing()
  add_subdirectory(addon/tests)
endif()


