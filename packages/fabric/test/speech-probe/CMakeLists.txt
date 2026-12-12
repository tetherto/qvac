cmake_minimum_required(VERSION 3.25)
project(qvac_fabric_speech_probe LANGUAGES C CXX)

find_package(ggml CONFIG REQUIRED)
find_package(whisper CONFIG REQUIRED)
find_package(qvac-parakeet CONFIG REQUIRED)
find_package(tts-cpp CONFIG REQUIRED)
find_package(audiogen-cpp CONFIG REQUIRED)

function(qvac_add_speech_probe name)
  add_library(${name} SHARED ${name}.cpp)
  target_compile_features(${name} PRIVATE cxx_std_17)
  target_link_libraries(${name} PRIVATE ${ARGN} ggml::ggml)
endfunction()

qvac_add_speech_probe(speech_probe_asr whisper::whisper qvac::parakeet)
qvac_add_speech_probe(speech_probe_tts tts-cpp::tts-cpp audiogen-cpp::audiogen-cpp)
