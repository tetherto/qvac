include(FetchContent)

function(qvac_fabric_fetch_translation_source source_dir)
  set(pin "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/translation-source.json")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${pin}")
  file(READ "${pin}" manifest)
  string(JSON revision GET "${manifest}" revision)
  string(JSON checksum GET "${manifest}" sha512)
  FetchContent_Declare(qvac_translation
    URL "https://github.com/tetherto/qvac-fabric-llm.cpp/archive/${revision}.tar.gz"
    URL_HASH "SHA512=${checksum}"
    DOWNLOAD_EXTRACT_TIMESTAMP FALSE
    SOURCE_SUBDIR qvac-npm-engine-only)
  FetchContent_MakeAvailable(qvac_translation)
  set(${source_dir} "${qvac_translation_SOURCE_DIR}/engines/translation" PARENT_SCOPE)
endfunction()

function(qvac_fabric_stage_translation host module)
  qvac_fabric_fetch_translation_source(source)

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
  # Keep the existing thread cap available to translation-nmtcpp's C++ tests.
  target_compile_definitions(fabric-indictrans PRIVATE QVAC_TRANSLATION_NMTCPP_TESTING)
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
  install(TARGETS fabric-translation fabric-indictrans
    ARCHIVE DESTINATION "${host}/${module}/translation")
  install(FILES "${source}/bergamot-ggml.h" DESTINATION include/qvac-fabric/translation/bergamot)
  install(DIRECTORY "${source}/indictrans/" DESTINATION include/qvac-fabric/translation/indictrans
    FILES_MATCHING PATTERN "*.hpp" PATTERN "cmake" EXCLUDE)
endfunction()
