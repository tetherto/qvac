include_guard(GLOBAL)

# Call after project(): bare-make's toolchain otherwise overwrites this default.
macro(qvac_use_windows_shared_crt)
  if(MSVC)
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL")
  endif()
endmacro()

function(qvac_windows_runtime_libraries out)
  # CI pins this independently of CUDA's compiler environment. CMake otherwise
  # searches newer VS installations, even when INCLUDE/LIB use the older tools.
  if(DEFINED ENV{QVAC_MSVC_REDIST_DIR})
    set(MSVC_REDIST_DIR "$ENV{QVAC_MSVC_REDIST_DIR}")
    if(NOT IS_DIRECTORY "${MSVC_REDIST_DIR}")
      message(FATAL_ERROR "Pinned MSVC redistributable directory is missing: ${MSVC_REDIST_DIR}")
    endif()
  endif()
  set(CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS_SKIP TRUE)
  set(CMAKE_INSTALL_DEBUG_LIBRARIES FALSE)
  set(CMAKE_INSTALL_DEBUG_LIBRARIES_ONLY FALSE)
  set(CMAKE_INSTALL_UCRT_LIBRARIES FALSE)
  include(InstallRequiredSystemLibraries)
  if(NOT CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS)
    message(FATAL_ERROR "No redistributable MSVC runtime DLLs found; set MSVC_REDIST_DIR")
  endif()
  set(${out} "${CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS}" PARENT_SCOPE)
endfunction()

# Compare actual DLL versions, not npm ranges or clang's own version. The
# selected redistributables account for servicing updates within a toolset.
function(qvac_check_windows_runtime directory)
  if(NOT MSVC)
    return()
  endif()
  qvac_windows_runtime_libraries(libraries)
  string(SHA256 key "${directory};${libraries};${MSVC_VERSION}")
  get_property(checked GLOBAL PROPERTY "QVAC_WINDOWS_RUNTIME_${key}")
  if(checked)
    return()
  endif()
  find_program(QVAC_POWERSHELL NAMES pwsh powershell REQUIRED)
  set(reference_file "${CMAKE_BINARY_DIR}/CMakeFiles/qvac-crt-${key}.txt")
  string(REPLACE ";" "\n" references "${libraries}")
  file(WRITE "${reference_file}" "${references}\n")
  execute_process(COMMAND "${QVAC_POWERSHELL}"
    -NoProfile -NonInteractive -ExecutionPolicy Bypass
    -File "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/check-windows-runtime.ps1"
    -Directory "${directory}" -References "${reference_file}"
    -MsvcVersion "${MSVC_VERSION}"
    RESULT_VARIABLE result OUTPUT_VARIABLE output ERROR_VARIABLE error)
  if(NOT result STREQUAL "0")
    message(FATAL_ERROR "MSVC runtime compatibility check failed:\n${output}${error}")
  endif()
  set_property(GLOBAL PROPERTY "QVAC_WINDOWS_RUNTIME_${key}" TRUE)
endfunction()

# Runtime owners stage redistributable DLLs beside their .bare entry point.
# UCRT comes from Windows; Debug runtimes are never redistributed.
function(qvac_install_windows_runtime destination)
  if(NOT MSVC)
    return()
  endif()
  qvac_windows_runtime_libraries(libraries)
  # Check the selected redistributables against the active compiler too.
  list(GET libraries 0 first_library)
  get_filename_component(directory "${first_library}" DIRECTORY)
  qvac_check_windows_runtime("${directory}")
  install(FILES ${libraries}
    DESTINATION "${destination}" CONFIGURATIONS Release RelWithDebInfo MinSizeRel)
endfunction()
