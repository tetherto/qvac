include_guard(GLOBAL)

function(qvac_fabric_import_translation_engines prebuilds host)
  file(READ "${prebuilds}/../package.json" manifest)
  string(JSON version GET "${manifest}" version)
  if(NOT version STREQUAL "${qvac-fabric_VERSION}")
    message(FATAL_ERROR
      "Fabric translation headers are from ${qvac-fabric_VERSION}, but the ${host} platform package is ${version}. Install matching Fabric versions.")
  endif()

  qvac_fabric_module_name("${host}" module)
  get_filename_component(directory "${prebuilds}/${host}/${module}/translation" ABSOLUTE)
  foreach(engine bergamot indictrans)
    if(host MATCHES "^win32-")
      set(location "${directory}/qvac-fabric-${engine}.lib")
    else()
      set(location "${directory}/libqvac-fabric-${engine}.archive")
    endif()
    if(NOT EXISTS "${location}")
      message(FATAL_ERROR "Missing Fabric translation engine: ${location}. Use matching @qvac/fabric and platform packages with translation support.")
    endif()
    add_library(qvac-fabric::${engine} STATIC IMPORTED)
    set_target_properties(qvac-fabric::${engine} PROPERTIES
      IMPORTED_LOCATION "${location}"
      INTERFACE_LINK_LIBRARIES qvac-fabric::headers)
  endforeach()
endfunction()
