cmake_minimum_required(VERSION 3.25)
project(qvac_tts_piper LANGUAGES C CXX)
# PIPER_CMAKE_BARE:   node_modules directory holding cmake-bare
# PIPER_BARE_HEADERS: Bare headers (bare-headers/include) for the runtime version of the target app
# PIPER_ORT_HEADERS:  ONNX Runtime C API headers for the runtime library the app ships
find_package(cmake-bare REQUIRED PATHS "${PIPER_CMAKE_BARE}/cmake-bare" NO_DEFAULT_PATH)
add_library(bare::headers INTERFACE IMPORTED)
target_include_directories(bare::headers INTERFACE "${PIPER_BARE_HEADERS}")
add_bare_module(piper_native)
target_sources(${piper_native} PRIVATE native/binding.cc)
target_compile_features(${piper_native} PRIVATE cxx_std_17)
target_include_directories(${piper_native} PRIVATE "${PIPER_ORT_HEADERS}")
target_link_libraries(${piper_native} PRIVATE ${CMAKE_DL_LIBS})
if(ANDROID)
  target_link_options(${piper_native} INTERFACE "-Wl,-z,max-page-size=16384")
  # Inside an app the Bare symbols come from libbare-kit.so; a standalone `bare` binary exports them itself.
  if(PIPER_BARE_KIT_LIB)
    add_library(piper_bare_kit SHARED IMPORTED)
    set_target_properties(piper_bare_kit PROPERTIES IMPORTED_LOCATION "${PIPER_BARE_KIT_LIB}")
    target_link_libraries(${piper_native} PRIVATE piper_bare_kit)
  else()
    # INTERFACE: cmake-bare links a separate "<target>_module" library from this target.
    target_link_options(${piper_native} INTERFACE "-Wl,-z,undefs" "-Wl,--unresolved-symbols=ignore-all")
  endif()
endif()
