#include <functional>
#include <iterator>
#include <sstream>
#include <stdexcept>
#include <utility>

#include <inference-addon-cpp/JsUtils.hpp>

#include "js-interface/ConversationBinding.hpp"
#include "model-interface/LiveConversationTurns.hpp"

namespace qvac::asrggml {
namespace {
constexpr auto FIRST_TRANSCRIPT = "Tell me a story.";
constexpr auto NEXT_TRANSCRIPT = "What is two plus two?";

struct SimulatedCapture {
  std::function<void()> interrupt;
  bool responding = false;
  bool nextUtterance = true;

  // Match Fabric's capture interface.
  // NOLINTBEGIN(readability-identifier-naming)
  void set_responding(bool active) { responding = active; }
  void set_interrupt_handler(std::function<void()> handler) {
    interrupt = std::move(handler);
  }
  auto wait_turn() -> std::vector<float> {
    return std::exchange(nextUtterance, false) ? std::vector<float>{0.1f}
                                               : std::vector<float>{};
  }
  // NOLINTEND(readability-identifier-naming)
  void speakDuringPlayback() {
    if (!responding || !interrupt)
      throw std::runtime_error("Capture did not arm interruption");
    nextUtterance = true;
    interrupt();
  }
};

struct SimulatedPlayback {
  SimulatedCapture& input;
  int writes = 0;
  int queued = 0;
  int dropped = 0;
  int played = 0;
  bool interrupted = false;

  // Match Fabric's playback interface.
  // NOLINTBEGIN(readability-identifier-naming)
  void reset_interrupt() { interrupted = false; }
  void set_speech_progress(std::function<void(size_t, size_t)>) {}
  void mark_speech_boundary(size_t, bool) {}
  // NOLINTEND(readability-identifier-naming)

  void interrupt() {
    interrupted = true;
    dropped += std::exchange(queued, 0);
  }
  void write(const float*, size_t, int) {
    if (interrupted)
      throw std::runtime_error("Playback received stale interrupted PCM");
    ++queued;
    if (++writes == 1)
      input.speakDuringPlayback();
  }
  void drain() { played += std::exchange(queued, 0); }
};

struct ScriptedTranscription {
  auto take(int turn) -> std::string {
    return turn == 1 ? FIRST_TRANSCRIPT : NEXT_TRANSCRIPT;
  }
};

struct UnusedRecognizer : conversation::Recognizer {
  auto transcribe(const conversation::Audio&, conversation::Cancellation&)
      -> std::string override {
    throw std::logic_error("The fixture supplies its own transcripts");
  }
};

struct ScriptedModel : conversation::LanguageModel {
  std::vector<conversation::Message> lastPrompt;
  void generate(
      const std::vector<conversation::Message>& messages,
      const conversation::TokenCallback& emit,
      conversation::Cancellation&) override {
    lastPrompt = messages;
    if (messages.back().content == FIRST_TRANSCRIPT)
      emit("Once upon a time, there was a small dog in the woods.");
    else
      emit("The answer is four.");
  }
};

struct ScriptedSynthesizer : conversation::Synthesizer {
  void synthesize(
      const conversation::SpeechSegment&,
      const conversation::AudioCallback& emit,
      conversation::Cancellation& cancellation) override {
    constexpr float pcm[] = {0.1f, -0.1f};
    if (emit(pcm, std::size(pcm), conversation::input_sample_rate) &&
        !cancellation.cancelled())
      emit(pcm, std::size(pcm), conversation::input_sample_rate);
  }
};
} // namespace

auto testLiveConversationInterruption(js_env_t* env, js_callback_info_t*)
    -> js_value_t* try {
  UnusedRecognizer recognizer;
  ScriptedModel model;
  ScriptedSynthesizer synthesizer;
  conversation::Pipeline pipeline(recognizer, model, synthesizer);
  conversation::Cancellation session;
  std::ostringstream output;
  conversation::app::EventWriter events(true, output);
  SimulatedCapture capture;
  SimulatedPlayback playback{capture};
  ScriptedTranscription transcription;
  int recordedTurns = 0;
  live_conversation::runTurns(
      capture,
      playback,
      transcription,
      pipeline,
      events,
      session,
      [&](const std::vector<float>& audio) {
        if (audio != std::vector<float>{0.1f})
          throw std::runtime_error(
              "The microphone recording lost captured PCM");
        ++recordedTurns;
      });

  if (recordedTurns != 2)
    throw std::runtime_error(
        "The microphone recording missed a completed turn");

  if (playback.dropped != 1 || playback.played != 2 || playback.writes != 3)
    throw std::runtime_error(
        "The interrupted reply played or leaked queued PCM");
  if (pipeline.history().size() != 5 ||
      model.lastPrompt.back().content != NEXT_TRANSCRIPT)
    throw std::runtime_error(
        "The next utterance did not use the same conversation");
  return qvac_lib_inference_addon_cpp::js::String::create(env, output.str());
}
JSCATCH

} // namespace qvac::asrggml
