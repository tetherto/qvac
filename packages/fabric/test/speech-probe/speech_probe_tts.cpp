#include <audiogen-cpp/acestep/fit.h>
#include <tts-cpp/tts-cpp.h>

#if defined(_WIN32)
#  define SPEECH_PROBE_EXPORT __declspec(dllexport)
#else
#  define SPEECH_PROBE_EXPORT __attribute__((visibility("default")))
#endif

extern "C" SPEECH_PROBE_EXPORT int speech_probe_tts(int argc, char ** argv) {
    return tts_cpp_cli_main(argc, argv);
}

extern "C" SPEECH_PROBE_EXPORT const char * speech_probe_audiogen() {
    return tts_cpp::acestep::fit_status_name(tts_cpp::acestep::FitStatus::Success);
}
