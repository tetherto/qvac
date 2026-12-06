#include <string>

#include <parakeet/engine.h>
#include <whisper/whisper.h>

#if defined(_WIN32)
#define SPEECH_PROBE_EXPORT __declspec(dllexport)
#else
#define SPEECH_PROBE_EXPORT __attribute__((visibility("default")))
#endif

extern "C" SPEECH_PROBE_EXPORT const char* speechProbeWhisper() {
  return whisper_print_system_info();
}

extern "C" SPEECH_PROBE_EXPORT int speechProbeParakeet(const char* modelPath) {
  parakeet::EngineOptions options;
  options.model_gguf_path = modelPath;
  parakeet::Engine engine(options);
  return engine.is_transcription_model() ? 1 : 0;
}
