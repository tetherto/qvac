#include "LiveConversation.hpp"

#include <atomic>
#include <chrono>
#include <mutex>
#include <sstream>
#include <stdexcept>
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
#include <thread>
#endif
#include <utility>

#include "LiveConversationTurns.hpp"
#include "events.h"
#include "live_input.h"
#include "reply_language.h"
#include "speech_classifier.h"
#include "startup.h"

namespace qvac::asrggml {
namespace {
namespace app = conversation::app;

constexpr size_t MAX_PENDING_EVENTS = 256;
constexpr auto SESSION_BUSY = "A live conversation is already open";
std::mutex g_liveDeviceMutex;

class EventBuffer : public std::stringbuf {
public:
  EventBuffer(std::atomic<bool>& stopped, conversation::Cancellation& session)
      : stopped_(stopped), session_(session) {}

  auto poll() -> std::vector<std::string> {
    std::lock_guard lock(mutex_);
    return std::exchange(events_, {});
  }

protected:
  auto sync() -> int override {
    auto line = str();
    str(std::string{});
    if (line.empty())
      return 0;

    std::lock_guard lock(mutex_);
    if (overflow_)
      return 0;
    if (events_.size() == MAX_PENDING_EVENTS) {
      overflow_ = true;
      events_.clear();
      events_.emplace_back(
          R"({"type":"state","state":"error","message":"The live conversation event queue overflowed."})");
      session_.cancel();
      stopped_.store(true);
      return 0;
    }
    events_.push_back(std::move(line));
    return 0;
  }

private:
  std::atomic<bool>& stopped_;
  conversation::Cancellation& session_;
  std::mutex mutex_;
  std::vector<std::string> events_;
  bool overflow_ = false;
};

class PlaybackReference {
public:
  PlaybackReference(app::AudioOutput& output, app::PersistentAudioInput& input)
      : output_(output) {
    output_.set_playback_reference(
        [&input](const float* pcm, size_t count, int rate) {
          input.record_playback(pcm, count, rate);
        });
  }
  ~PlaybackReference() { output_.set_playback_reference({}); }

private:
  app::AudioOutput& output_;
};

auto captureOptions(const LiveConversationOptions& options)
    -> app::CaptureOptions {
  app::CaptureOptions capture;
  capture.device = options.captureDevice;
  if (!options.speechVadModelPath.empty()) {
    auto classifier = app::make_speech_classifier(options.speechVadModelPath);
    capture.speech_probability = [classifier](const float* pcm, size_t count) {
      return classifier->process(pcm, count);
    };
    capture.speech_probability_reset = [classifier] { classifier->reset(); };
  }
  return capture;
}

void runMicrophone(
    const LiveConversationOptions& options, int playbackRate,
    conversation::Recognizer& recognizer, conversation::Pipeline& pipeline,
    app::EventWriter& events, conversation::Cancellation& session,
    const std::atomic<bool>& stopped) {
  app::LiveInputTranscription transcription(
      recognizer, session, [&events](int turn, const std::string& text) {
        events.text("transcript_partial", text, turn);
      });
  const auto notice = [&events](const std::string& text) {
    events.notice(text);
  };
  auto duplex = app::open_voice_processing_audio(
      options.captureDevice, options.playbackDevice, playbackRate, notice);
  app::AudioOutput output(true, options.playbackDevice, {}, stopped, duplex);
  app::PersistentAudioInput input(
      captureOptions(options),
      stopped,
      [&events] { events.set_microphone_active(true); },
      [&events] { events.notice("Please repeat in a shorter turn.", true); },
      {},
      notice,
      [&transcription](const app::CaptureUpdate& update) {
        return transcription.observe(update);
      },
      duplex);
  PlaybackReference reference(output, input);
  input.wait_ready();
  live_conversation::runTurns(
      input, output, transcription, pipeline, events, session);
}

void runConversation(
    const LiveConversationOptions& options, app::EventWriter& events,
    conversation::Cancellation& session, const std::atomic<bool>& stopped) {
  std::unique_lock devices(g_liveDeviceMutex, std::try_to_lock);
  if (!devices)
    throw std::runtime_error(SESSION_BUSY);
  if (session.cancelled())
    return;
  events.state("loading", "Loading conversation models...");
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  if (options.delayModelLoad) {
    constexpr auto modelLoadDelay = std::chrono::seconds(2);
    std::this_thread::sleep_for(modelLoadDelay);
    if (session.cancelled())
      return;
  }
#endif
  const auto models = prepareConversationModels(options.models);
  auto recognizer = conversation::make_recognizer(models.asr);
  if (session.cancelled())
    return;
  auto model = conversation::make_language_model(models.llm);
  if (session.cancelled())
    return;
  auto synthesizer = conversation::make_synthesizer(models.tts);
  const auto rate = app::warm_up_models(
      *recognizer,
      *model,
      *synthesizer,
      session,
      [&events](const std::string& text) { events.state("warming", text); });
  if (session.cancelled())
    return;
  conversation::PipelineConfig config;
  config.runtime_context =
      std::string(conversation::defaults::host_context) +
      app::reply_language_policy("speech", options.models.asr.language);
  conversation::Pipeline pipeline(*recognizer, *model, *synthesizer, config);
  runMicrophone(options, rate, *recognizer, pipeline, events, session, stopped);
}
} // namespace

class LiveConversation::Impl {
public:
  auto poll() -> LiveConversationUpdate {
    const bool done = done_.load();
    return {buffer_.poll(), done};
  }

  void stop() noexcept {
    session_.cancel();
    stopped_.store(true);
  }

  void run(const LiveConversationOptions& options) {
    std::ostream sink(&buffer_);
    app::EventWriter events(true, sink);
    try {
      runConversation(options, events, session_, stopped_);
    } catch (const std::exception& error) {
      if (!session_.cancelled())
        events.state("error", error.what());
    }
    events.set_microphone_active(false);
    events.state("stopped");
    done_.store(true);
  }

private:
  conversation::Cancellation session_;
  std::atomic<bool> stopped_{false};
  std::atomic<bool> done_{false};
  EventBuffer buffer_{stopped_, session_};
};

LiveConversation::LiveConversation() : impl_(std::make_shared<Impl>()) {}
LiveConversation::~LiveConversation() { stop(); }

auto LiveConversation::work(LiveConversationOptions options)
    -> std::function<void()> {
  return [state = impl_, options = std::move(options)] { state->run(options); };
}

auto LiveConversation::poll() -> LiveConversationUpdate {
  return impl_->poll();
}
void LiveConversation::stop() noexcept { impl_->stop(); }

} // namespace qvac::asrggml
