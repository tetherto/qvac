# This file is included as a subdirectory from the main CMakeLists.txt
# GTest is already found in the parent, but we can find it here too for clarity
find_package(GTest CONFIG REQUIRED)
find_package(Threads REQUIRED)

# ENABLE_COVERAGE option should be set in parent CMakeLists.txt
# If not set, default to OFF
if(NOT DEFINED ENABLE_COVERAGE)
  set(ENABLE_COVERAGE OFF)
endif()

add_executable(
  addon-test
  test_backend_selection.cpp
  test_performance_profiles.cpp
  test_sd_ctx_handlers.cpp
  test_sd_model.cpp
  test_model_loading.cpp
  test_single_step_inference.cpp
  test_full_generation.cpp
  test_cancel_context.cpp
  test_cancel_stale_flag.cpp
  test_img2img.cpp
  test_sd_gen_handlers.cpp
  test_custom_sigmas.cpp
  test_sd_vid_gen_handlers.cpp
  test_sd_video_frames.cpp
  test_video_model_capabilities.cpp
  test_image_decoding_limits.cpp
  test_wan_video.cpp
  test_avi_writer.cpp
  test_world_session.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/BackendLoader.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/BackendSelection.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/PerformanceProfiles.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/EsrganUpscaler.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/ImageCodec.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/ImageUtils.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/LoggingMacros.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/AviWriter.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/VideoModelCapabilities.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/model-interface/EsrganUpscalerModel.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/model-interface/SdModel.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/model-interface/WorldSessionModel.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/handlers/SdCtxHandlers.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/handlers/SdGenHandlers.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/handlers/SdParsers.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/handlers/SdVidGenHandlers.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/handlers/WorldSessionHandlers.cpp
)

target_compile_options(
  addon-test
  PRIVATE
    -Wno-deprecated
    -Wfatal-errors
    -g)

if(NOT WIN32)
  target_compile_options(
    addon-test
    PRIVATE
      -fno-omit-frame-pointer
  )
endif()

target_include_directories(
  addon-test
  PRIVATE
  ${CMAKE_SOURCE_DIR}/addon/src
  ${QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS}
)

# Set C++20 standard for std::views support (required by inference-addon-cpp)
target_compile_features(addon-test PRIVATE cxx_std_20)

# Define test binary directory path for runtime use
get_filename_component(TEST_BINARY_DIR "${CMAKE_CURRENT_BINARY_DIR}" ABSOLUTE)
target_compile_definitions(addon-test PRIVATE
  TEST_BINARY_DIR="${TEST_BINARY_DIR}"
  PROJECT_ROOT="${CMAKE_SOURCE_DIR}"
  QVAC_ADDON_MODULE_NAME="${module_name}"
)

# Optional coverage instrumentation
if(ENABLE_COVERAGE)
  if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    MESSAGE(STATUS "ENABLING_PROFILING")

    target_compile_options(addon-test PRIVATE -fprofile-instr-generate -fcoverage-mapping)
    target_link_options(addon-test PRIVATE -fprofile-instr-generate)
  elseif(MSVC)
    message(WARNING "ENABLE_COVERAGE is not supported on MSVC in this script.")
  endif()
endif()

target_link_libraries(
  addon-test
  PRIVATE
    stable-diffusion::stable-diffusion
    qvac-fabric::headers
    ${qvac_fabric_target}_module
    GTest::gtest
    GTest::gtest_main
    GTest::gmock_main
)

if(NOT WIN32 AND NOT APPLE)
  target_link_libraries(
    addon-test
    PRIVATE
      -fsanitize=address
  )
endif()
qvac_addon_stage_fabric_for_test(addon-test ${qvac_fabric_target})

add_test(NAME SdModelTests COMMAND addon-test)
set_tests_properties(SdModelTests PROPERTIES
  WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
  TIMEOUT 900)  # 15 minutes
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  set_tests_properties(SdModelTests PROPERTIES
    ENVIRONMENT "LSAN_OPTIONS=suppressions=${CMAKE_SOURCE_DIR}/test/unit/lsan-libdbus.supp")
endif()

add_executable(test-fabric-backend-loader
  test_fabric_backend_loader.cpp
  ${CMAKE_SOURCE_DIR}/addon/src/utils/BackendLoader.cpp)
target_include_directories(test-fabric-backend-loader PRIVATE
  ${CMAKE_SOURCE_DIR}/addon/src ${CMAKE_BINARY_DIR} "${QVAC_ADDON_CMAKE_DIR}/include")
target_link_libraries(test-fabric-backend-loader PRIVATE qvac-fabric::headers Threads::Threads)
target_compile_features(test-fabric-backend-loader PRIVATE cxx_std_20)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  target_link_options(test-fabric-backend-loader PRIVATE -stdlib=libc++ -static-libstdc++)
endif()
target_compile_definitions(test-fabric-backend-loader PRIVATE QVAC_FABRIC_BUILD)
add_test(NAME FabricBackendLoader COMMAND test-fabric-backend-loader)

add_dependencies(addon-test test-fabric-backend-loader)
