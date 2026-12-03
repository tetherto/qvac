#include <parakeet/engine.h>
#include <whisper/whisper.h>

#include <string>

#if defined(_WIN32)
#  define SPEECH_PROBE_EXPORT __declspec(dllexport)
#else
#  define SPEECH_PROBE_EXPORT __attribute__((visibility("default")))
#endif

extern "C" SPEECH_PROBE_EXPORT const char * speech_probe_whisper() {
    return whisper_print_system_info();
}

extern "C" SPEECH_PROBE_EXPORT int speech_probe_parakeet(const char * model_path) {
    parakeet::EngineOptions options;
    options.model_gguf_path = model_path;
    parakeet::Engine engine(options);
    return engine.is_transcription_model() ? 1 : 0;
}
