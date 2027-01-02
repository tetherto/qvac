cmake_minimum_required(VERSION 3.25)

option(ANDROID_STL "Android STL linkage" c++_shared)

option(QVAC_FABRIC_SERVER_POC "Embed the experimental llama-server C service" OFF)
if(QVAC_FABRIC_SERVER_POC)
  list(APPEND VCPKG_MANIFEST_FEATURES "server-service")
  list(PREPEND VCPKG_OVERLAY_PORTS "${CMAKE_CURRENT_SOURCE_DIR}/poc/overlay-ports")
endif()
option(QVAC_FABRIC_POC_CPU_ONLY "Validate the server PoC with a private CPU-only package" OFF)
if(QVAC_FABRIC_POC_CPU_ONLY)
  if(NOT QVAC_FABRIC_SERVER_POC)
    message(FATAL_ERROR "QVAC_FABRIC_POC_CPU_ONLY requires QVAC_FABRIC_SERVER_POC")
  endif()
  set(VCPKG_MANIFEST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/poc/cpu")
endif()

option(VK_PROFILING "Force vk performance logging in qvac-fabric" OFF)
if(VK_PROFILING)
  list(APPEND VCPKG_MANIFEST_FEATURES "vk-profiling")
endif()

option(QVAC_CUDA_JETSON "Build the CUDA 12 Jetson backend module" OFF)
if(QVAC_CUDA_JETSON)
  list(APPEND VCPKG_MANIFEST_FEATURES "cuda-jetson")
endif()

find_package(cmake-bare REQUIRED PATHS node_modules/cmake-bare)
find_package(cmake-vcpkg REQUIRED PATHS node_modules/cmake-vcpkg)

set(VCPKG_OVERLAY_TRIPLETS "${CMAKE_CURRENT_SOURCE_DIR}/../../vcpkg-overlays/triplets;${VCPKG_OVERLAY_TRIPLETS}")
include("${CMAKE_CURRENT_SOURCE_DIR}/../../vcpkg-overlays/toolchains/export-bare-make-env.cmake")

set(VCPKG_INSTALL_OPTIONS --clean-after-build)

file(READ "${CMAKE_CURRENT_SOURCE_DIR}/package.json" _pkg_json)
string(JSON _pkg_version GET "${_pkg_json}" "version")

project(qvac-fabric VERSION ${_pkg_version} LANGUAGES C CXX)
include("${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/windows-runtime.cmake")
qvac_use_windows_shared_crt()

# The shared-core package is not an ASan-instrumented runtime. Consumer-only
# ASan runs remain limited; fully instrumented core builds are separate work.
if(DEFINED ENV{QVAC_FABRIC_ASAN} AND NOT "$ENV{QVAC_FABRIC_ASAN}" STREQUAL "0")
  message(FATAL_ERROR "ASan-instrumented Fabric is not supported by shared-core packaging; use standalone fuzz targets or limited consumer-only ASan coverage")
endif()

find_package(OpenSSL)
find_package(llama CONFIG REQUIRED)
find_package(ggml CONFIG REQUIRED)
get_target_property(_ggml_base_type ggml::ggml-base TYPE)
set(QVAC_FABRIC_SHARED_CORE OFF)
if(_ggml_base_type STREQUAL "SHARED_LIBRARY")
  set(QVAC_FABRIC_SHARED_CORE ON)
endif()
if(GGML_BACKEND_DL AND NOT QVAC_FABRIC_SHARED_CORE)
  message(FATAL_ERROR "Dynamic backends require the shared-core qvac-fabric port")
endif()
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  if(NOT QVAC_FABRIC_SHARED_CORE)
    message(FATAL_ERROR "Linux Fabric requires the shared-core qvac-fabric port")
  endif()
  add_compile_options(-stdlib=libc++)
  add_link_options(-stdlib=libc++ -nostdlib++)
endif()

find_path(VCPKG_INSTALLED_PATH share/lint-cpp/.clang-format REQUIRED)
configure_file(${VCPKG_INSTALLED_PATH}/share/lint-cpp/.clang-format
               ${CMAKE_CURRENT_SOURCE_DIR}/.clang-format COPYONLY)
configure_file(${VCPKG_INSTALLED_PATH}/share/lint-cpp/.clang-tidy
               ${CMAKE_CURRENT_SOURCE_DIR}/.clang-tidy COPYONLY)

# The qvac-fabric port this runtime is built from, read from what vcpkg
# installed. It goes into the CMake config (QVAC_FABRIC_PORT_VERSION) and the
# runtime (qvac_fabric_port_version()), so an addon that links code from its
# own build of the port can check it is the same when it configures and when it
# loads. The same on every triplet.
#
# package.json records the pinned port (qvac["qvac-fabric"]), which
# verify-qvac-fabric-lockstep checks against the vcpkg.json pin. A build that
# installs another port only warns: a rollout's overlay validation installs the
# new port while the pin and the record stay at the old one.
include(cmake/qvac-fabric-port.cmake)
qvac_fabric_installed_port_version("${VCPKG_INSTALLED_PATH}" QVAC_FABRIC_PORT_VERSION)
string(JSON _pkg_port ERROR_VARIABLE _pkg_port_error GET "${_pkg_json}" qvac qvac-fabric)
if(_pkg_port_error OR NOT _pkg_port STREQUAL QVAC_FABRIC_PORT_VERSION)
  message(WARNING
    "qvac-fabric: package.json records qvac[\"qvac-fabric\"] '${_pkg_port}', but this "
    "build installed qvac-fabric ${QVAC_FABRIC_PORT_VERSION}. The runtime records "
    "${QVAC_FABRIC_PORT_VERSION}. Expected only while validating a port overlay.")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# The qvac-fabric[vector-index] feature exports the ANN index API
# (ggml_vec_index_*) as a static library separate from the ggml core. We request
# the feature unconditionally, so a missing target is a port contract break
# rather than a supported configuration. Assert it here because the miss is
# otherwise silent on ELF/Mach-O: the whole-archive loop below skips absent
# targets, leaving a runtime that builds and links fine but exports none of the
# API, and the failure only surfaces a package away when @qvac/embed-llamacpp
# cannot resolve ggml_vec_index_*.
if(NOT TARGET ggml::ggml-vector-index)
  message(FATAL_ERROR
    "qvac-fabric did not export ggml::ggml-vector-index despite the "
    "vector-index feature being requested in vcpkg.json")
endif()

# --- ggml backends -----------------------------------------------------------
# When ggml backends are built as separate shared libraries (e.g. Android, or a
# GGML_BACKEND_DL build) they are loaded at runtime via
# ggml_backend_load_all_from_path(). Stage those next to the shared module so
# they ship with @qvac/fabric and resolve their ggml_* references against this
# single loaded runtime (exported via symbols.map).
#
# Without GGML_BACKEND_DL the backends are static archives that get linked
# directly into the runtime module, so there is nothing to stage.
set(BACKEND_DL_LIBS "")
bare_target(_fabric_host)
qvac_install_windows_runtime("${_fabric_host}")
set(_fabric_split_backends OFF)
if(_fabric_host STREQUAL "linux-x64" AND NOT QVAC_FABRIC_POC_CPU_ONLY)
  set(_fabric_split_backends ON)
endif()
set(QVAC_FABRIC_cuda_LIBS "")
if((ANDROID OR UNIX OR WIN32) AND NOT APPLE)
  foreach(_backend ${GGML_AVAILABLE_BACKENDS})
    if(TARGET ggml::${_backend})
      get_target_property(_backend_type ggml::${_backend} TYPE)
      # GGML_BACKEND_DL backends are imported as MODULE libraries (dlopen'd at
      # runtime), not SHARED_LIBRARY: ggml-targets.cmake emits each as
      # `add_library(ggml::ggml-cpu-* MODULE IMPORTED)`, so TYPE is
      # MODULE_LIBRARY. Accept both so the backend modules are staged next to
      # the runtime (matching only SHARED_LIBRARY silently shipped nothing).
      if(_backend_type STREQUAL "SHARED_LIBRARY" OR _backend_type STREQUAL "MODULE_LIBRARY")
        if(_fabric_split_backends AND _backend STREQUAL "ggml-cuda")
          list(APPEND QVAC_FABRIC_cuda_LIBS TARGET ggml::${_backend})
        else()
          list(APPEND BACKEND_DL_LIBS INSTALL TARGET ggml::${_backend})
        endif()
      endif()
    endif()
  endforeach()
endif()

if(QVAC_FABRIC_SHARED_CORE)
  foreach(_core ggml::ggml-base ggml::ggml ggml::ggml-vector-index)
    get_target_property(_core_type ${_core} TYPE)
    if(NOT _core_type STREQUAL "SHARED_LIBRARY")
      message(FATAL_ERROR "Core target ${_core} must be shared, got ${_core_type}")
    endif()
    if(NOT WIN32)
      list(APPEND BACKEND_DL_LIBS INSTALL TARGET ${_core})
    endif()
  endforeach()
endif()

# The module is named after the platform package that ships it,
# qvac__fabric-<suffix>, so that package is an ordinary addon: require.addon(),
# bare-pack and bare-link all find prebuilds/<host>/qvac__fabric-<suffix>.bare
# there without an inner manifest posing as @qvac/fabric.
include(cmake/qvac-fabric-hosts.cmake)
qvac_fabric_module_name("${_fabric_host}" _fabric_module_name)
include(cmake/stage-translation.cmake)
qvac_fabric_stage_translation("${_fabric_host}" "${_fabric_module_name}")

add_bare_module(qvac-fabric NAME ${_fabric_module_name} EXPORTS ${BACKEND_DL_LIBS})
if(QVAC_FABRIC_SHARED_CORE AND ANDROID)
  # cmake-bare sets a companion-directory RUNPATH on Linux only.
  target_link_options(${qvac-fabric}_module PRIVATE
    "LINKER:--enable-new-dtags" "LINKER:-rpath,$ORIGIN/${_fabric_module_name}")
endif()
if(QVAC_FABRIC_SHARED_CORE)
  # Platform-specific metadata must stay beside that platform's libraries.
  file(GENERATE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/qvac-shared-core.cmake"
    CONTENT "set(_qvac_core_abi 1)\nset(_qvac_core_definitions \"$<TARGET_PROPERTY:ggml::ggml-base,INTERFACE_COMPILE_DEFINITIONS>\")\n")
  install(FILES "${CMAKE_CURRENT_BINARY_DIR}/qvac-shared-core.cmake"
    DESTINATION ${_fabric_host}/${_fabric_module_name})
endif()
if(QVAC_FABRIC_SHARED_CORE AND WIN32)
  # Eager DLL dependencies are needed before the addon can run backend discovery.
  foreach(_core ggml::ggml-base ggml::ggml ggml::ggml-vector-index)
    install(FILES $<TARGET_FILE:${_core}> DESTINATION ${_fabric_host})
    install(FILES $<TARGET_LINKER_FILE:${_core}> DESTINATION ${_fabric_host}/${_fabric_module_name})
  endforeach()
endif()


if(QVAC_FABRIC_SHARED_CORE AND CMAKE_SYSTEM_NAME STREQUAL "Linux")
  add_custom_command(TARGET ${qvac-fabric}_module POST_BUILD
    COMMAND ${CMAKE_COMMAND}
      "-DREADELF=${CMAKE_READELF}"
      "-DMODULE=$<TARGET_FILE:${qvac-fabric}_module>"
      "-DPROVIDER=$<TARGET_FILE:ggml::ggml-base>"
      -P "${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/assert-fabric-cxx-runtime.cmake"
    VERBATIM)
endif()

# The XDNA module loads its NPU kernels from its own directory, so they ship
# beside the staged backend modules.
if(GGML_XDNA_KERNEL_FILES)
  install(FILES ${GGML_XDNA_KERNEL_FILES} DESTINATION ${_fabric_host}/${_fabric_module_name})
endif()

# The port for qvac_fabric_port_version() (addon/port.cpp), in a generated
# header: a compile definition would lose a port-version suffix ('#').
qvac_fabric_write_port_header(
  "${CMAKE_CURRENT_BINARY_DIR}/generated/qvac-fabric-port-version.h"
  QVAC_FABRIC_PORT_VERSION "${QVAC_FABRIC_PORT_VERSION}")

target_sources(${qvac-fabric} PRIVATE addon/binding.cpp addon/backends.cpp addon/port.cpp)
if(QVAC_FABRIC_SERVER_POC)
  if(NOT TARGET llama::qvac-server-service)
    message(FATAL_ERROR "The server PoC requires a qvac-fabric overlay with qvac-server-service")
  endif()
  target_link_libraries(${qvac-fabric} PRIVATE
    "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama::qvac-server-service>")
endif()
target_include_directories(${qvac-fabric} PRIVATE include "${CMAKE_CURRENT_BINARY_DIR}/generated")
target_compile_definitions(${qvac-fabric} PRIVATE
  QVAC_FABRIC_BUILD
  QVAC_FABRIC_MODULE_NAME="${_fabric_module_name}")

# Keep CUDA in a separate addon package. Its tiny carrier registers its
# directory and makes bare-pack/bare-link carry its native files. HIP stays in
# the base package alongside the remaining backends.
if(_fabric_split_backends)
  foreach(backend cuda)
    if(NOT QVAC_FABRIC_${backend}_LIBS)
      message(FATAL_ERROR "Missing ${backend} backend for the Linux x64 package")
    endif()
    set(_backend_module_name "${_fabric_module_name}-${backend}")
    set(_backend_source_dir "${CMAKE_CURRENT_BINARY_DIR}/backend-packages/${backend}")
    file(MAKE_DIRECTORY "${_backend_source_dir}")
    file(WRITE "${_backend_source_dir}/package.json"
      "{\"name\":\"@qvac/fabric-linux-x64-${backend}\",\"version\":\"${PROJECT_VERSION}\"}\n")
    configure_file(cmake/backend-package.cmake.in
      "${_backend_source_dir}/CMakeLists.txt" @ONLY)
    add_subdirectory("${_backend_source_dir}" "${_backend_source_dir}/build")
  endforeach()
endif()

# Force-include the full llama / common / mtmd object code into the shared
# module so the entire public API is present (the carrier addon itself does not
# reference these symbols). The symbol map then controls what is exported.
target_link_libraries(
  ${qvac-fabric}
  PRIVATE
    "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama::llama>"
    "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama::llama-common>"
    "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama::mtmd>"
)

# llama-common-base (formerly build_info) is a small separate static library
# defining the LLAMA_BUILD_NUMBER / LLAMA_COMMIT globals that llama-common
# references; whole-archive it so those symbols are present and can be exported.
# Upstream #21936 renamed the OBJECT `build_info` target to the STATIC
# `llama-common-base` target (a PUBLIC dep of llama-common), so it is no longer
# transitively pulled in by whole-archiving llama-common and must be listed
# explicitly here.
if(TARGET llama::llama-common-base)
  target_link_libraries(${qvac-fabric}
    PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama::llama-common-base>")
endif()

# Force-include the full ggml core (ggml + ggml-base) object code on every Unix
# target (Linux, Android and macOS) so the entire ggml_* / gguf_* surface
# promised by symbols.map / exports.txt is actually present in the module.
# Whole-archiving llama above only pulls the ggml members llama itself
# references, which omits APIs no llama code calls (e.g. the gguf writer
# functions, since llama only reads models) and can leave the dlopen'd backend
# .so files or header-only consumers with unresolved ggml_* / gguf_* symbols at
# load/link time. A version script / exported-symbols list only filters
# already-present symbols; it never pulls archive members in. This mirrors the
# Windows path, which scans ggml::ggml / ggml::ggml-base when generating the
# export .def. Static archives only: the DL compute backends are separate
# MODULE targets (staged via BACKEND_DL_LIBS) and must not be
# whole-archived here; the type guard also skips ggml core if a build exposes it
# as a shared/interface target.
#
# The vector-index library is whole-archived for a stronger version of the same
# reason: no llama or ggml code calls ggml_vec_index_*, so nothing references
# those members and a plain link would pull in none of them at all.
#
# Windows has no whole-archive equivalent here: the generated .def EXPORTS
# entries are the references that pull members in, the same way ggml-base is
# handled. ggml-base is already on the link line via llama; vector-index is
# not (it is a standalone archive), so it must still be linked or those
# EXPORTS have nowhere to resolve from (LNK2001).
if(QVAC_FABRIC_SHARED_CORE)
  target_link_libraries(${qvac-fabric} PRIVATE ggml::ggml-vector-index)
  if(WIN32)
    # Keep a real import so loading Fabric also loads the vector-index DLL.
    # An unused import library is discarded, and addons in other package
    # directories rely on Fabric to preload this shared dependency.
    target_link_options(${qvac-fabric}_module PRIVATE
      "/INCLUDE:__imp_ggml_vec_index_free")
  endif()
endif()
if(UNIX)
  foreach(_ggml_static ggml::ggml ggml::ggml-base ggml::ggml-vector-index)
    if(TARGET ${_ggml_static})
      get_target_property(_ggml_static_type ${_ggml_static} TYPE)
      if(_ggml_static_type STREQUAL "STATIC_LIBRARY")
        target_link_libraries(${qvac-fabric}
          PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,${_ggml_static}>")
      endif()
    endif()
  endforeach()
elseif(WIN32)
  target_link_libraries(${qvac-fabric} PRIVATE ggml::ggml-vector-index)
endif()

# Override install_name so that consumers using @loader_path rpath can resolve
# this library as a companion dependency (cmake-bare sets INSTALL_NAME_DIR ""
# which produces a bare filename install_name that dyld cannot resolve via rpath).
if(APPLE)
  set_target_properties(${qvac-fabric}_module PROPERTIES
    INSTALL_NAME_DIR "@rpath"
    BUILD_WITH_INSTALL_NAME_DIR ON)
endif()

# Export Fabric's API; Linux libc++ exports and versioning belong to ggml-base.
if(UNIX AND NOT APPLE)
  set(_fabric_version_script "${CMAKE_CURRENT_SOURCE_DIR}/symbols.map")
  target_link_options(${qvac-fabric}_module PRIVATE
    -Wl,--version-script=${_fabric_version_script})
  set_property(TARGET ${qvac-fabric}_module APPEND PROPERTY
    LINK_DEPENDS "${_fabric_version_script}")
elseif(APPLE)
  target_link_options(${qvac-fabric}_module PRIVATE
    -Wl,-exported_symbols_list,${CMAKE_CURRENT_SOURCE_DIR}/exports.txt)
elseif(WIN32)
  # Consumers link against the import library generated for the runtime module,
  # so the Windows module must export the llama/ggml/common runtime surface.
  #
  # cmake-bare enables WINDOWS_EXPORT_ALL_SYMBOLS by default, but CMake only
  # scans this target's own object files for that, not the llama/common/mtmd
  # static libraries that carry the runtime API. There is also no MSVC-mode
  # "export everything" linker switch (-export-all-symbols only works in
  # lld-link's MinGW mode, which abandons the MSVC CRT/import libraries).
  #
  # Instead, generate a module-definition file by scanning the static archives
  # for the same symbol prefixes the ELF/Mach-O builds export, and feed it via
  # /DEF. The export entries double as references that pull the matching members
  # out of the archives, so the listed symbols are always present in the image.
  # npm's Windows bin for llvm-nm is three files. The bare name is a
  # #!/bin/sh script, which find_program selects when generate runs under
  # Git bash. CreateProcess cannot run that script. The .cmd shim can.
  find_program(FABRIC_NM NAMES llvm-nm.cmd llvm-nm.exe nm.cmd nm.exe)
  if(NOT FABRIC_NM)
    find_program(FABRIC_NM NAMES llvm-nm nm)
  endif()
  if(NOT FABRIC_NM)
    set(FABRIC_NM "${CMAKE_NM}")
  endif()
  if(NOT FABRIC_NM)
    message(FATAL_ERROR "llvm-nm not found; required to generate the qvac-fabric Windows export def")
  endif()

  set(_fabric_export_libs
    "$<TARGET_FILE:llama::llama>"
    "$<TARGET_FILE:llama::llama-common>"
    "$<TARGET_FILE:llama::mtmd>"
    "$<TARGET_FILE:ggml::ggml>"
    "$<TARGET_FILE:ggml::ggml-base>"
    # Scanning the vector-index archive is what exports ggml_vec_index_*: the
    # generated EXPORTS entries double as references that pull those members in,
    # so unlike the ELF/Mach-O builds this needs no whole-archive. The archive
    # itself is linked above; without that, EXPORTS would be unresolved
    # (LNK2001) because llama/ggml do not depend on this target.
    "$<TARGET_FILE:ggml::ggml-vector-index>")
  if(QVAC_FABRIC_SHARED_CORE)
    list(REMOVE_ITEM _fabric_export_libs
      "$<TARGET_FILE:ggml::ggml>" "$<TARGET_FILE:ggml::ggml-base>"
      "$<TARGET_FILE:ggml::ggml-vector-index>")
  endif()
  # llama-common-base (formerly build_info) carries the LLAMA_BUILD_NUMBER /
  # LLAMA_COMMIT data globals. Scan it only when it is a real archive; if the
  # vcpkg export ships it as an INTERFACE (or OBJECT) target with no TARGET_FILE,
  # those objects are merged into llama-common.lib and the symbols are picked up
  # from there. These data globals are not exported from the runtime at all: bare
  # delay-loads sibling .bare modules on Windows and delay-loading cannot resolve
  # data imports, so consumers define module-local copies instead (see
  # windows_fabric_data.cpp).
  if(TARGET llama::llama-common-base)
    get_target_property(_fabric_build_info_type llama::llama-common-base TYPE)
    if(NOT _fabric_build_info_type STREQUAL "OBJECT_LIBRARY"
       AND NOT _fabric_build_info_type STREQUAL "INTERFACE_LIBRARY")
      list(APPEND _fabric_export_libs "$<TARGET_FILE:llama::llama-common-base>")
    endif()
  endif()

  # The port's vendored helper archives, scanned only for the two functions
  # the decision addon calls from them (hash_sha256, hosted_at; see
  # cmake/generate-windows-def.cmake). The runtime links both already, through
  # mtmd and llama-common, and an EXPORTS entry pulls the member in.
  set(_fabric_vendor_export_libs "")
  foreach(_fabric_vendor_lib llama::vendor-hash llama::cpp-httplib)
    if(TARGET ${_fabric_vendor_lib})
      list(APPEND _fabric_vendor_export_libs "$<TARGET_FILE:${_fabric_vendor_lib}>")
    endif()
  endforeach()

  set(_fabric_def "${CMAKE_CURRENT_BINARY_DIR}/qvac-fabric-exports.def")
  add_custom_command(
    OUTPUT "${_fabric_def}"
    COMMAND "${CMAKE_COMMAND}"
      "-DNM=${FABRIC_NM}"
      "-DOUTPUT=${_fabric_def}"
      "-DINPUTS=$<JOIN:${_fabric_export_libs},|>"
      "-DVENDOR_INPUTS=$<JOIN:${_fabric_vendor_export_libs},|>"
      -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/generate-windows-def.cmake"
    DEPENDS
      ${_fabric_export_libs}
      ${_fabric_vendor_export_libs}
      "${CMAKE_CURRENT_SOURCE_DIR}/cmake/generate-windows-def.cmake"
    VERBATIM
    COMMENT "Generating qvac-fabric Windows export def")
  add_custom_target(qvac-fabric-windows-def DEPENDS "${_fabric_def}")
  add_dependencies(${qvac-fabric}_module qvac-fabric-windows-def)

  # Replace CMake's per-target symbol scan with our archive-wide def.
  set_target_properties(${qvac-fabric}_module PROPERTIES
    WINDOWS_EXPORT_ALL_SYMBOLS OFF)
  # The main bare module uses symbol-based registration (cmake-bare defines
  # BARE_MODULE_NAME without BARE_MODULE_REGISTER_CONSTRUCTOR), so the bare
  # runtime locates the module by resolving these exported entry points by name.
  # WINDOWS_EXPORT_ALL_SYMBOLS normally exports them; since we disable it in
  # favour of the generated def, export them explicitly here. The "v0" suffix is
  # the bare module ABI version (BARE_MODULE_VERSION in bare/module.h).
  target_link_options(${qvac-fabric}_module PRIVATE
    "/DEF:${_fabric_def}"
    "/EXPORT:bare_get_module_name_v0"
    "/EXPORT:bare_register_module_v0")
endif()

# Strip the .bare module (keep dynamic symbols required for export). Skip when
# building the ASan test runtime so fabric frames keep their symbols in reports.
if(CMAKE_STRIP AND NOT WIN32)
  if(APPLE)
    set(_strip_flags -x)
  else()
    set(_strip_flags --strip-unneeded)
  endif()
  add_custom_command(
    TARGET ${qvac-fabric}_module POST_BUILD
    COMMAND ${CMAKE_STRIP} ${_strip_flags} $<TARGET_FILE:${qvac-fabric}_module>
    COMMENT "Stripping ${qvac-fabric}_module")
endif()

if(_fabric_host STREQUAL "linux-arm64" AND NOT QVAC_CUDA_JETSON)
  install(FILES
    "${VCPKG_INSTALLED_PATH}/share/qvac-fabric/flash-attention.txt"
    "${VCPKG_INSTALLED_PATH}/share/qvac-fabric/cutlass-spark.txt"
    DESTINATION "${_fabric_host}/${_fabric_module_name}")
endif()

# --- Export headers and cmake config for consumer addons ---------------------
# Headers ship with a nested layout: ggml*.h / gguf.h live at include/, while
# llama.h, llama-cpp.h, common/*.h and mtmd/*.h live under include/llama/.
# Expose both roots so consumers can use <ggml.h>, <llama.h> and <common/...>.
add_library(qvac-fabric-headers INTERFACE)
set_target_properties(qvac-fabric-headers PROPERTIES EXPORT_NAME headers)
target_include_directories(qvac-fabric-headers INTERFACE
  $<INSTALL_INTERFACE:include>
  $<INSTALL_INTERFACE:include/llama>)

# --- Installs ----------------------------------------------------------------
# Ship the llama / ggml / common / mtmd / gguf public headers from the vcpkg
# install tree. Keep private dependencies from shadowing consumer headers.
install(DIRECTORY ${VCPKG_INSTALLED_PATH}/include/ DESTINATION include
  PATTERN "lint-cpp" EXCLUDE
  PATTERN "gtest" EXCLUDE
  PATTERN "gmock" EXCLUDE
  PATTERN "absl" EXCLUDE
  PATTERN "google/protobuf" EXCLUDE
  PATTERN "sentencepiece*.h" EXCLUDE)
install(FILES include/qvac-fabric.h DESTINATION include)

# --- qvac-fabric cmake package config ----------------------------------------
install(TARGETS qvac-fabric-headers EXPORT qvac-fabricTargets)
install(EXPORT qvac-fabricTargets NAMESPACE qvac-fabric:: DESTINATION share/qvac-fabric/cmake)

include(CMakePackageConfigHelpers)
configure_package_config_file(
  cmake/qvac-fabricConfig.cmake.in
  ${CMAKE_CURRENT_BINARY_DIR}/qvac-fabricConfig.cmake
  INSTALL_DESTINATION share/qvac-fabric/cmake)
write_basic_package_version_file(
  ${CMAKE_CURRENT_BINARY_DIR}/qvac-fabricConfigVersion.cmake
  VERSION ${PROJECT_VERSION} COMPATIBILITY SameMajorVersion)
install(FILES
  ${CMAKE_CURRENT_BINARY_DIR}/qvac-fabricConfig.cmake
  ${CMAKE_CURRENT_BINARY_DIR}/qvac-fabricConfigVersion.cmake
  cmake/qvac-fabric-hosts.cmake
  cmake/qvac-fabric-port.cmake
  cmake/qvac-fabric-shared-core.cmake
  cmake/qvac-fabric-translation.cmake
  cmake/translation-source.json
  ../../cmake/qvac-addon/windows-runtime.cmake
  ../../cmake/qvac-addon/check-windows-runtime.ps1
  DESTINATION share/qvac-fabric/cmake)

# --- Platform-specific -------------------------------------------------------
if(ANDROID)
  target_link_libraries(${qvac-fabric} PRIVATE log)
endif()

if(WIN32)
  add_definitions(-DNOMINMAX -DWIN32_LEAN_AND_MEAN -DNOGDI)
  target_compile_options(${qvac-fabric} PRIVATE "/utf-8")
endif()
