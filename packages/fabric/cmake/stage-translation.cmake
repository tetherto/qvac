include(FetchContent)
include("${CMAKE_CURRENT_LIST_DIR}/qvac-fabric-port.cmake")

function(qvac_fabric_fetch_translation_source source_dir)
  set(pin "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/translation-source.json")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${pin}")
  file(READ "${pin}" manifest)
  string(JSON pinned_version GET "${manifest}" version)
  string(REGEX REPLACE "#[0-9]+$" "" version "${QVAC_FABRIC_PORT_VERSION}")
  if(NOT pinned_version STREQUAL version)
    message(FATAL_ERROR
      "Fabric translation source is pinned to v${pinned_version}, but the installed port is ${QVAC_FABRIC_PORT_VERSION}. Update translation-source.json for v${version}.")
  endif()
  string(JSON checksum GET "${manifest}" sha512)
  # A non-CMake subdirectory makes FetchContent populate the source without
  # configuring Fabric's top-level project.
  FetchContent_Declare(qvac_translation
    URL "https://codeload.github.com/tetherto/qvac-fabric/tar.gz/refs/tags/v${version}"
    URL_HASH "SHA512=${checksum}"
    DOWNLOAD_EXTRACT_TIMESTAMP FALSE
    SOURCE_SUBDIR qvac-npm-engine-only)
  FetchContent_MakeAvailable(qvac_translation)
  set(${source_dir} "${qvac_translation_SOURCE_DIR}/engines/translation" PARENT_SCOPE)
endfunction()

function(qvac_fabric_stage_translation host module)
  qvac_fabric_fetch_translation_source(source)

  # The upstream engine links a target named ggml. Map that name to the
  # vcpkg-provided runtime so the engine uses Fabric's shared GGML.
  add_library(ggml INTERFACE)
  target_link_libraries(ggml INTERFACE ggml::ggml)
  find_path(TRANSLATION_SPM_INCLUDE sentencepiece_processor.h
    PATHS "${VCPKG_INSTALLED_PATH}/include" NO_DEFAULT_PATH REQUIRED)
  find_library(TRANSLATION_SPM_LIBRARY sentencepiece
    PATHS "${VCPKG_INSTALLED_PATH}/lib" NO_DEFAULT_PATH REQUIRED)
  add_library(sentencepiece::sentencepiece UNKNOWN IMPORTED)
  set_target_properties(sentencepiece::sentencepiece PROPERTIES
    IMPORTED_LOCATION "${TRANSLATION_SPM_LIBRARY}"
    INTERFACE_INCLUDE_DIRECTORIES "${TRANSLATION_SPM_INCLUDE}")
  set(TRANSLATION_BUILD_INDICTRANS ON)
  add_subdirectory("${source}" "${CMAKE_CURRENT_BINARY_DIR}/translation-engines")
  if(MSVC)
    foreach(target fabric-translation fabric-indictrans)
      target_compile_options(${target} PRIVATE /utf-8)
      target_compile_definitions(${target} PRIVATE NOMINMAX)
    endforeach()
  endif()

  set_target_properties(fabric-translation fabric-indictrans PROPERTIES
    CXX_VISIBILITY_PRESET hidden
    VISIBILITY_INLINES_HIDDEN ON)
  set_target_properties(fabric-translation PROPERTIES OUTPUT_NAME qvac-fabric-bergamot)
  set_target_properties(fabric-indictrans PROPERTIES OUTPUT_NAME qvac-fabric-indictrans)
  if(NOT WIN32)
    # Prebuild stripping drops .a runtime artifacts. These archives are SDK inputs.
    set_target_properties(fabric-translation fabric-indictrans PROPERTIES SUFFIX ".archive")
  endif()
  set(destination "${host}/${module}/translation")
  install(TARGETS fabric-translation fabric-indictrans ARCHIVE DESTINATION "${destination}")

  set(dependencies "{}")
  foreach(port sentencepiece protobuf abseil)
    qvac_fabric_installed_port_version("${VCPKG_INSTALLED_PATH}" version "${port}")
    string(JSON dependencies SET "${dependencies}" "${port}" "\"${version}\"")
  endforeach()
  file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/translation-dependencies.json"
    CONTENT "${dependencies}\n" @ONLY)
  install(FILES "${CMAKE_CURRENT_BINARY_DIR}/translation-dependencies.json" DESTINATION "${destination}")
  install(FILES "${source}/bergamot-ggml.h" DESTINATION include/qvac-fabric/translation/bergamot)
  install(DIRECTORY "${source}/indictrans/" DESTINATION include/qvac-fabric/translation/indictrans
    FILES_MATCHING PATTERN "*.hpp" PATTERN "cmake" EXCLUDE)
endfunction()
