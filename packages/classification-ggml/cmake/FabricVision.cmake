include(FetchContent)

# Fetch only sources. The addon and native tests share the npm Fabric runtime,
# and the standalone fuzzer compiles just the preprocessor.
set(manifest "${CMAKE_CURRENT_LIST_DIR}/vision-source.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${manifest}")
file(READ "${manifest}" source)
string(JSON repository GET "${source}" repository)
string(JSON revision GET "${source}" revision)
string(JSON checksum GET "${source}" sha512)
FetchContent_Declare(qvac_vision
  URL "https://github.com/${repository}/archive/${revision}.tar.gz"
  URL_HASH "SHA512=${checksum}"
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR qvac-npm-engine-only)
FetchContent_MakeAvailable(qvac_vision)
set(vision_dir "${qvac_vision_SOURCE_DIR}/engines/vision")

function(qvac_addon_vision_engine)
  if(NOT TARGET qvac-fabric::headers OR TARGET ggml)
    message(FATAL_ERROR "Vision requires the shared Fabric runtime without a private ggml target")
  endif()
  add_library(ggml INTERFACE)
  target_link_libraries(ggml INTERFACE qvac-fabric::headers)
  if(TARGET qvac-fabric::ggml)
    target_link_libraries(ggml INTERFACE qvac-fabric::ggml)
  endif()
  # WorldGround3D uses the llama and mtmd APIs exported by the same runtime.
  get_target_property(fabric_includes qvac-fabric::headers INTERFACE_INCLUDE_DIRECTORIES)
  find_path(fabric_common_include fit.h PATHS ${fabric_includes} PATH_SUFFIXES common
    NO_DEFAULT_PATH NO_CMAKE_FIND_ROOT_PATH NO_CACHE REQUIRED)
  find_path(fabric_mtmd_include mtmd.h PATHS ${fabric_includes} PATH_SUFFIXES mtmd
    NO_DEFAULT_PATH NO_CMAKE_FIND_ROOT_PATH NO_CACHE REQUIRED)
  add_library(llama-common INTERFACE)
  target_include_directories(llama-common SYSTEM INTERFACE "${fabric_common_include}")
  add_library(mtmd INTERFACE)
  target_include_directories(mtmd SYSTEM INTERFACE "${fabric_mtmd_include}")
  set(VISION_WORLDGROUND3D ON)
  set(VISION_STB_INCLUDE_DIR "${STB_INCLUDE_DIRS}")
  # Keep the engine and its consumers on the same visibility settings.
  # Apple libc++ uses type identity for std::any across these objects.
  add_subdirectory("${vision_dir}" "${qvac_vision_BINARY_DIR}" EXCLUDE_FROM_ALL)
endfunction()
