#pragma once

#include <chrono>
#include <functional>
#include <mutex>
#include <utility>
#include <vector>

#include "audio.h"
#include "events.h"
#include "speech_outcome.h"

namespace qvac::asrggml::live_conversation {
namespace app = conversation::app;

template <typename Input, typename Output> class Reply {
public:
  Reply(
      Input& input, Output& output, app::EventWriter& events,
      conversation::Cancellation& session, int turn)
      : input_(input), output_(output), events_(events), cancel_(&session),
        turn_(turn) {
    output_.reset_interrupt();
    output_.set_speech_progress([this](size_t spoken, size_t speaking) {
      progress_.observe(spoken, speaking);
      events_.assistant_progress(turn_, spoken, speaking);
    });
    input_.set_interrupt_handler(
        [this](app::AudioClock::time_point) { interrupt(); });
    input_.set_responding(true);
  }

  ~Reply() { close(); }

  auto run(conversation::Pipeline& pipeline, const std::string& transcript)
      -> conversation::TurnResult {
    auto result = pipeline.run_text(transcript, cancel_, callbacks());
    output_.drain();
    close();
    app::finalize_speech_outcome(pipeline, result, cancel_, progress_, true);
    return result;
  }

private:
  void close() {
    if (std::exchange(closed_, true))
      return;
    input_.set_responding(false);
    input_.set_interrupt_handler({});
    output_.set_speech_progress({});
  }

  void interrupt() {
    cancel_.interrupt();
    output_.interrupt();
    std::lock_guard lock(eventMutex_);
    events_.notice("Response interrupted.");
  }

  void publishText(const char* type, const std::string& text) {
    std::lock_guard lock(eventMutex_);
    if (!cancel_.cancelled())
      events_.text(type, text, turn_);
  }

  auto callbacks() -> conversation::TurnCallbacks {
    conversation::TurnCallbacks callbacks;
    callbacks.on_transcript = [this](const std::string& text) {
      publishText("transcript", text);
    };
    callbacks.on_text = [this](const std::string& text) {
      publishText("assistant_text", text);
    };
    callbacks.on_audio = [this](const float* pcm, size_t count, int rate) {
      if (cancel_.cancelled())
        return false;
      if (count)
        events_.state("speaking", {}, turn_);
      output_.write(pcm, count, rate);
      return !cancel_.cancelled();
    };
    callbacks.on_speech_boundary = [this](size_t end, bool finished) {
      output_.mark_speech_boundary(end, finished);
    };
    return callbacks;
  }

  Input& input_;
  Output& output_;
  app::EventWriter& events_;
  conversation::Cancellation cancel_;
  int turn_;
  app::SpeechOutcomeTracker progress_;
  std::mutex eventMutex_;
  bool closed_ = false;
};

template <typename Input, typename Output, typename Transcription>
void runTurns(
    Input& input, Output& output, Transcription& transcription,
    conversation::Pipeline& pipeline, app::EventWriter& events,
    conversation::Cancellation& session,
    const std::function<void(const std::vector<float>&)>& recordCapture = {}) {
  for (int turn = 1; !session.cancelled(); ++turn) {
    events.state("listening", "Ready. Listening now.", turn);
    const auto audio = input.wait_turn();
    if (audio.empty() || session.cancelled())
      break;
    if (recordCapture)
      recordCapture(audio);
    const auto start = std::chrono::steady_clock::now();
    Reply reply(input, output, events, session, turn);
    events.state("transcribing", {}, turn);
    const auto result = reply.run(pipeline, transcription.take(turn));
    if (result.transcript.empty())
      events.text("transcript_partial", {}, turn);
    if (result.speech_failed)
      events.notice(result.speech_error, true);
    const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start);
    events.turn_end(turn, elapsed.count(), pipeline.history().size(), result);
  }
}

} // namespace qvac::asrggml::live_conversation
