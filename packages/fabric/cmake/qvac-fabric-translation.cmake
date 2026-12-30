include_guard(GLOBAL)
include("${CMAKE_CURRENT_LIST_DIR}/qvac-fabric-port.cmake")

function(qvac_fabric_import_translation_engines prebuilds host)
  file(READ "${prebuilds}/../package.json" manifest)
  string(JSON version GET "${manifest}" version)
  if(NOT version STREQUAL "${qvac-fabric_VERSION}")
    message(FATAL_ERROR
      "Fabric translation headers are from ${qvac-fabric_VERSION}, but the ${host} platform package is ${version}. Install matching Fabric versions.")
  endif()

  qvac_fabric_module_name("${host}" module)
  get_filename_component(directory "${prebuilds}/${host}/${module}/translation" ABSOLUTE)
  file(READ "${directory}/translation-dependencies.json" dependencies)
  set(installed_root "${VCPKG_INSTALLED_PATH}")
  if(ARGC GREATER 2)
    set(installed_root "${ARGV2}")
  endif()
  foreach(port sentencepiece protobuf abseil)
    string(JSON expected GET "${dependencies}" "${port}")
    if(installed_root)
      qvac_fabric_installed_port_version("${installed_root}" actual "${port}")
      if(NOT expected STREQUAL actual)
        message(FATAL_ERROR
          "Fabric IndicTrans was built with ${port} ${expected}, but the consumer has ${actual}. Use matching dependency versions.")
      endif()
    endif()
  endforeach()
  foreach(engine bergamot indictrans)
    set(target qvac-fabric::${engine})
    if(host MATCHES "^win32-")
      set(location "${directory}/qvac-fabric-${engine}.lib")
    else()
      set(location "${directory}/libqvac-fabric-${engine}.archive")
    endif()
    if(NOT EXISTS "${location}")
      message(FATAL_ERROR "Missing Fabric translation engine: ${location}. Use matching @qvac/fabric and platform packages with translation support.")
    endif()
    if(TARGET ${target})
      get_target_property(existing ${target} IMPORTED_LOCATION)
      if(NOT existing STREQUAL location)
        message(FATAL_ERROR "Cannot mix Fabric translation packages: ${existing} and ${location}")
      endif()
      continue()
    endif()
    add_library(${target} STATIC IMPORTED)
    set_target_properties(${target} PROPERTIES
      IMPORTED_LOCATION "${location}"
      INTERFACE_LINK_LIBRARIES qvac-fabric::headers)
  endforeach()
endfunction()

function(qvac_fabric_fetch_translation_source source_dir)
  include(FetchContent)
  set(pin "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/translation-source.json")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${pin}")
  file(READ "${pin}" manifest)
  string(JSON pinned_version GET "${manifest}" version)
  string(REGEX REPLACE "#[0-9]+$" "" installed_version "${QVAC_FABRIC_PORT_VERSION}")
  if(NOT pinned_version STREQUAL installed_version)
    message(WARNING
      "Fabric translation source is pinned to v${pinned_version}, but the installed port is ${QVAC_FABRIC_PORT_VERSION}. Using the pinned engine source for overlay validation.")
  endif()
  string(JSON checksum GET "${manifest}" sha512)
  # A non-CMake subdirectory makes FetchContent populate the source without
  # configuring Fabric's top-level project.
  FetchContent_Declare(qvac_translation
    URL "https://codeload.github.com/tetherto/qvac-fabric/tar.gz/refs/tags/v${pinned_version}"
    URL_HASH "SHA512=${checksum}"
    DOWNLOAD_EXTRACT_TIMESTAMP FALSE
    SOURCE_SUBDIR qvac-npm-engine-only)
  FetchContent_MakeAvailable(qvac_translation)
  set(${source_dir} "${qvac_translation_SOURCE_DIR}/engines/translation" PARENT_SCOPE)
endfunction()
