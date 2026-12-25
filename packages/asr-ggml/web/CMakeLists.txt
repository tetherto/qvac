# Browser build: the Whisper and Parakeet engine sources of the Bare addon,
# compiled with Emscripten against a statically linked Fabric ggml with the
# WebGPU backend. Both engines come from the same speech pin as the Bare addon
# (cmake/qvac-addon/speech-source.json), built with the same options.
# Driven by scripts/build-web.mjs, which fetches and verifies the sources.
cmake_minimum_required(VERSION 3.25)
project(asr-ggml-web LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure with the pinned Emscripten toolchain (emcmake)")
endif()
foreach(dir FABRIC_SOURCE_DIR SPEECH_SOURCE_DIR EMDAWNWEBGPU_DIR INFERENCE_ADDON_CPP_DIR OUTPUT_DIR)
  if(NOT DEFINED ${dir} OR NOT EXISTS "${${dir}}")
    message(FATAL_ERROR "${dir} must point to an existing directory")
  endif()
endforeach()

foreach(option
    BUILD_SHARED_LIBS GGML_BACKEND_DL GGML_WEBGPU_JSPI GGML_NATIVE GGML_OPENMP
    GGML_METAL GGML_VULKAN GGML_CUDA GGML_HIP GGML_OPENCL GGML_BLAS GGML_RPC
    GGML_LLAMAFILE LLAMA_BUILD_TESTS LLAMA_BUILD_EXAMPLES LLAMA_BUILD_TOOLS
    LLAMA_BUILD_SERVER LLAMA_BUILD_APP LLAMA_BUILD_HTML LLAMA_BUILD_MTMD
    LLAMA_OPENSSL LLAMA_SUBPROCESS FABRIC_BUILD_SPEECH LLAMA_WASM_MEM64)
  set(${option} OFF CACHE BOOL "" FORCE)
endforeach()
set(GGML_WEBGPU ON CACHE BOOL "" FORCE)

# wasm32 only: Fabric defaults LLAMA_WASM_MEM64 on, which would compile the
# speech engine as wasm64 objects.
add_compile_options(-sMEMORY64=0 "$<$<COMPILE_LANGUAGE:CXX>:-fexceptions>")
add_link_options(-sMEMORY64=0 -fexceptions)
add_subdirectory("${FABRIC_SOURCE_DIR}" fabric EXCLUDE_FROM_ALL)

set(ADDON_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/..")
include("${ADDON_ROOT}/../../cmake/qvac-addon/speech-engines.cmake")
qvac_addon_speech_engine(whisper "${SPEECH_SOURCE_DIR}/engines/speech" "${CMAKE_CURRENT_BINARY_DIR}/speech")
qvac_addon_speech_engine(parakeet "${SPEECH_SOURCE_DIR}/engines/speech" "${CMAKE_CURRENT_BINARY_DIR}/speech")
include("${ADDON_ROOT}/cmake/engine-sources.cmake")

add_executable(asr-ggml
  "${ADDON_ROOT}/addon/src/js-interface/web/binding.cpp"
  ${ASR_WHISPER_ENGINE_SOURCES}
  ${ASR_PARAKEET_ENGINE_SOURCES}
  ${ASR_MOSS_ENGINE_SOURCES})
target_compile_features(asr-ggml PRIVATE cxx_std_20)
target_include_directories(asr-ggml PRIVATE
  "${ADDON_ROOT}/addon"
  "${ADDON_ROOT}/addon/src"
  "${CMAKE_CURRENT_SOURCE_DIR}/include"
  "${INFERENCE_ADDON_CPP_DIR}"
  "${FABRIC_SOURCE_DIR}/vendor")
target_link_libraries(asr-ggml PRIVATE whisper::whisper qvac::parakeet)
set_target_properties(asr-ggml PROPERTIES
  SUFFIX ".mjs"
  RUNTIME_OUTPUT_DIRECTORY "${OUTPUT_DIR}")
target_link_options(asr-ggml PRIVATE
  --no-entry
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createAsrGgml
  -sENVIRONMENT=worker
  -sEXIT_RUNTIME=0
  -sALLOW_MEMORY_GROWTH=1
  -sSTACK_SIZE=8388608
  -sMAXIMUM_MEMORY=4294967296
  -lworkerfs.js
  "-sEXPORTED_FUNCTIONS=_qvac_web_create,_qvac_web_activate,_qvac_web_reload,_qvac_web_stage_audio,_qvac_web_stage_floats,_qvac_web_run,_qvac_web_run_parakeet,_qvac_web_run_moss,_qvac_web_stream_start,_qvac_web_stream_step,_qvac_web_stream_cancel,_qvac_web_backend_info,_qvac_web_fit,_qvac_web_destroy,_qvac_web_result,_malloc,_free"
  "-sEXPORTED_RUNTIME_METHODS=ccall,FS"
  -sASYNCIFY=1
  -sASYNCIFY_STACK_SIZE=1048576)
