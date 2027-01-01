# Engine sources shared by the Bare addon and the browser (WebAssembly) build in
# web/. They must not use the Bare JS API: that stays in
# addon/src/js-interface and addon/src/addon.
set(ASR_WHISPER_ENGINE_SOURCES
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/whisper/WhisperConfig.cpp
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/whisper/WhisperModel.cpp
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/whisper/WhisperHandlers.cpp
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/StreamingProcessor.cpp
)
set(ASR_PARAKEET_ENGINE_SOURCES
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/ParakeetStreamingProcessor.cpp
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/parakeet/ParakeetModel.cpp
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/parakeet/ParakeetConfig.cpp
)
set(ASR_MOSS_ENGINE_SOURCES
  ${CMAKE_CURRENT_LIST_DIR}/../addon/src/model-interface/moss/MossTranscribeModel.cpp
)
