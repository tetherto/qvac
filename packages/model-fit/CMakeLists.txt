cmake_minimum_required(VERSION 3.25)

# Shared addon build helpers. See docs/architecture/ADDON-CMAKE-TEMPLATE.md.
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/qvac-addon.cmake)
qvac_addon_preproject()

project(model-fit LANGUAGES C CXX)

qvac_addon_project_setup()

# Header-only JS<->C++ marshalling helpers (JsArgsParser / jsu / JSCATCH).
find_path(QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS "inference-addon-cpp/JsInterface.hpp")

# llama.cpp + ggml are supplied by @qvac/fabric's shared bare runtime, which
# also loads its ggml backends (qvac_fabric_load_backends).
qvac_addon_use_fabric()

add_bare_module(model-fit EXPORTS)

set(ADDON_SOURCES
  ${PROJECT_SOURCE_DIR}/addon/src/js-interface/binding.cpp
  ${PROJECT_SOURCE_DIR}/addon/src/fit/FitParams.cpp
  ${PROJECT_SOURCE_DIR}/addon/src/fit/FitParamsApplication.cpp
  ${PROJECT_SOURCE_DIR}/addon/src/fit/FitResultContext.cpp
  ${PROJECT_SOURCE_DIR}/addon/src/fit/LlamaLoadConfig.cpp
)

target_sources(${model-fit} PRIVATE ${ADDON_SOURCES})

target_include_directories(
  ${model-fit}
  PRIVATE
    ${QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS}
    ${PROJECT_SOURCE_DIR}/addon/src
)

# The fitter lives in Fabric's exported libcommon surface as well as its llama
# ABI, so compile against Fabric headers and dynamically link its one runtime.
qvac_addon_link_fabric(${model-fit} ${qvac_fabric_target})
qvac_addon_finalize(${model-fit})

if(BUILD_TESTING)
  enable_testing()

  # Exercise the public/native JS entry points in isolated Bare processes,
  # with a library that records any load from the caller's directory.
  add_library(model-fit-backend-marker SHARED test/fixtures/backend-load-marker.c)
  set_target_properties(model-fit-backend-marker PROPERTIES
    OUTPUT_NAME "qvac-ggml-cpu-backends-dir-test"
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/test-fixtures"
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/test-fixtures")
  # ggml scans .so candidates on every non-Windows host, including Apple.
  if(NOT WIN32)
    set_target_properties(model-fit-backend-marker PROPERTIES SUFFIX ".so")
  endif()
  add_executable(model-fit-backend-control test/fixtures/backend-load-control.c)
  target_link_libraries(model-fit-backend-control PRIVATE ${CMAKE_DL_LIBS})
  find_program(MODEL_FIT_NODE_EXECUTABLE NAMES node REQUIRED)
  add_test(NAME ModelFitBackendsDirIsolation
    COMMAND "${MODEL_FIT_NODE_EXECUTABLE}"
      "${PROJECT_SOURCE_DIR}/test/node/backends-dir-isolation.cjs"
      "${CMAKE_CURRENT_BINARY_DIR}"
      "$<TARGET_FILE:${model-fit}_module>"
      "$<TARGET_FILE:model-fit-backend-marker>"
      "$<TARGET_FILE:model-fit-backend-control>")
  set_tests_properties(ModelFitBackendsDirIsolation PROPERTIES TIMEOUT 1020)

  add_executable(
    model-fit-context-test
    test/unit/FitResultContext.test.cpp
    addon/src/fit/FitResultContext.cpp
  )
  target_include_directories(model-fit-context-test PRIVATE ${PROJECT_SOURCE_DIR}/addon/src)
  target_compile_features(model-fit-context-test PRIVATE cxx_std_17)
  target_link_libraries(
    model-fit-context-test
    PRIVATE
      qvac-fabric::headers
      ${qvac_fabric_target}_module
  )
  qvac_addon_stage_fabric_for_test(model-fit-context-test ${qvac_fabric_target})
  add_test(NAME ModelFitContextUnit COMMAND model-fit-context-test)

  add_executable(
    model-fit-params-application-test
    test/unit/FitParamsApplication.test.cpp
    addon/src/fit/FitParamsApplication.cpp
  )
  target_include_directories(
    model-fit-params-application-test
    PRIVATE
      ${PROJECT_SOURCE_DIR}/addon/src
  )
  target_compile_features(model-fit-params-application-test PRIVATE cxx_std_17)
  target_link_libraries(
    model-fit-params-application-test
    PRIVATE
      qvac-fabric::headers
      ${qvac_fabric_target}_module
  )
  qvac_addon_stage_fabric_for_test(
    model-fit-params-application-test ${qvac_fabric_target})
  add_test(NAME ModelFitParamsApplicationUnit COMMAND model-fit-params-application-test)

  add_executable(
    model-fit-llama-load-config-test
    test/unit/LlamaLoadConfig.test.cpp
    addon/src/fit/LlamaLoadConfig.cpp
  )
  target_include_directories(
    model-fit-llama-load-config-test
    PRIVATE
      ${PROJECT_SOURCE_DIR}/addon/src
  )
  target_compile_features(model-fit-llama-load-config-test PRIVATE cxx_std_20)
  target_link_libraries(
    model-fit-llama-load-config-test
    PRIVATE
      qvac-fabric::headers
      ${qvac_fabric_target}_module
  )
  qvac_addon_stage_fabric_for_test(
    model-fit-llama-load-config-test ${qvac_fabric_target})
  if(APPLE)
    target_link_libraries(model-fit-llama-load-config-test PRIVATE objc)
    target_link_options(model-fit-llama-load-config-test PRIVATE -fuse-ld=/usr/bin/ld)
  endif()
  add_test(NAME ModelFitLlamaLoadConfigUnit COMMAND model-fit-llama-load-config-test)
endif()

# Let CMake select the CRT through MSVC_RUNTIME_LIBRARY. The shared addon
# setup and vcpkg triplet both select /MD; do not add CRT libraries explicitly.
