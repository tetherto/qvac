#include "LiveConversation.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <map>
#include <mutex>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string_view>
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
constexpr auto TOOL_WAIT_SLICE = std::chrono::milliseconds(50);
constexpr auto SESSION_BUSY = "A live conversation is already open";
std::atomic_flag g_liveSessionActive;

void signalStop(
    conversation::Cancellation& session, std::atomic<bool>& stopped) noexcept {
  session.cancel();
  stopped.store(true);
  stopped.notify_all();
}

// A queued event line. A tool call carries its id, so poll() can drop a
// call that was cancelled before the host read it.
struct BufferedEvent {
  std::string line;
  std::string toolCallId;
};

class EventBuffer : public std::stringbuf {
public:
  EventBuffer(std::atomic<bool>& stopped, conversation::Cancellation& session)
      : stopped_(stopped), session_(session) {}

  auto poll() -> std::vector<BufferedEvent> {
    std::lock_guard lock(mutex_);
    return std::exchange(events_, {});
  }

  // For a tool call, written outside the EventWriter's stream from the
  // generation thread.
  void publishToolCall(std::string line, std::string id) {
    std::lock_guard lock(mutex_);
    append({std::move(line), std::move(id)});
  }

protected:
  auto sync() -> int override {
    auto line = str();
    str(std::string{});
    if (line.empty())
      return 0;

    std::lock_guard lock(mutex_);
    append({std::move(line), {}});
    return 0;
  }

private:
  void append(BufferedEvent event) {
    if (overflow_)
      return;
    if (events_.size() == MAX_PENDING_EVENTS) {
      overflow_ = true;
      events_.clear();
      events_.push_back(
          {R"({"type":"state","state":"error","message":"The live conversation event queue overflowed."})",
           {}});
      signalStop(session_, stopped_);
      return;
    }
    events_.push_back(std::move(event));
  }

  std::atomic<bool>& stopped_;
  conversation::Cancellation& session_;
  std::mutex mutex_;
  std::vector<BufferedEvent> events_;
  bool overflow_ = false;
};

void appendJsonString(std::string& out, std::string_view text) {
  out.push_back('"');
  for (const char character : text) {
    const auto byte = static_cast<unsigned char>(character);
    switch (character) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (byte < 0x20) {
        char escaped[7];
        std::snprintf(escaped, sizeof(escaped), "\\u%04x", byte);
        out += escaped;
      } else {
        out.push_back(character);
      }
    }
  }
  out.push_back('"');
}

// Runs each tool call through the host: the generation thread publishes a
// `tool_call` event, then waits until the host answers it, the turn is
// cancelled or interrupted, or the session stops. A call that ended that way
// is no longer awaiting a result: poll() drops its unread event and
// resolve() refuses its reply.
class ToolBridge {
public:
  explicit ToolBridge(EventBuffer& events) : events_(events) {}

  auto call(
      const std::string& name, std::string_view arguments,
      conversation::Cancellation& cancellation) -> std::string {
    std::unique_lock lock(mutex_);
    if (closed_)
      throw std::runtime_error("The conversation is stopping");
    const auto id = std::to_string(++nextId_);
    std::string event = R"({"type":"tool_call","id":)";
    appendJsonString(event, id);
    event += R"(,"name":)";
    appendJsonString(event, name);
    event += R"(,"arguments":)";
    appendJsonString(event, arguments);
    event += "}";
    // The entry holds a pointer to this call's cancellation, so every exit
    // from this function erases it.
    pending_.emplace(id, PendingCall{std::nullopt, &cancellation});
    lock.unlock();
    try {
      events_.publishToolCall(std::move(event), id);
    } catch (...) {
      lock.lock();
      pending_.erase(id);
      throw;
    }

    lock.lock();
    for (;;) {
      auto entry = pending_.find(id);
      if (entry->second.result) {
        auto result = std::move(*entry->second.result);
        pending_.erase(entry);
        return result;
      }
      if (closed_ || cancellation.cancelled()) {
        pending_.erase(entry);
        // The tool registry reports a throwing handler to the model as a
        // failed call, and drops the result of a cancelled turn.
        throw std::runtime_error("The tool call did not complete");
      }
      changed_.wait_for(lock, TOOL_WAIT_SLICE);
    }
  }

  auto resolve(const std::string& id, std::string result) -> bool {
    {
      std::lock_guard lock(mutex_);
      auto entry = pending_.find(id);
      if (entry == pending_.end() || !awaitingLocked(entry->second))
        return false;
      entry->second.result = std::move(result);
    }
    changed_.notify_all();
    return true;
  }

  // True while the call still waits for the host: not answered, and neither
  // its turn nor the session has ended.
  auto awaiting(const std::string& id) -> bool {
    std::lock_guard lock(mutex_);
    const auto entry = pending_.find(id);
    return entry != pending_.end() && awaitingLocked(entry->second);
  }

#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  auto pendingCount() -> size_t {
    std::lock_guard lock(mutex_);
    return pending_.size();
  }
#endif

  void close() noexcept {
    {
      std::lock_guard lock(mutex_);
      closed_ = true;
    }
    changed_.notify_all();
  }

private:
  struct PendingCall {
    std::optional<std::string> result;
    // Valid while the entry exists: call() erases it before returning.
    const conversation::Cancellation* cancellation;
  };

  auto awaitingLocked(const PendingCall& call) const -> bool {
    return !call.result && !closed_ && !call.cancellation->cancelled();
  }

  EventBuffer& events_;
  std::mutex mutex_;
  std::condition_variable changed_;
  std::map<std::string, PendingCall> pending_;
  unsigned long long nextId_ = 0;
  bool closed_ = false;
};

auto makeTools(
    const std::vector<ConversationToolSpec>& specs, ToolBridge& bridge)
    -> std::vector<conversation::ConversationTool> {
  std::vector<conversation::ConversationTool> tools;
  tools.reserve(specs.size());
  for (const auto& spec : specs) {
    conversation::ConversationTool tool;
    tool.name = spec.name;
    tool.description = spec.description;
    tool.parameters_json = spec.parametersJson;
    tool.read_only = spec.readOnly;
    tool.handler = [&bridge, name = spec.name](
                       std::string_view arguments,
                       conversation::Cancellation& cancellation) {
      return bridge.call(name, arguments, cancellation);
    };
    tools.push_back(std::move(tool));
  }
  return tools;
}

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

auto captureOptions(
    const LiveConversationOptions& options, app::EventWriter& events)
    -> app::CaptureOptions {
  app::CaptureOptions capture;
  capture.device = options.captureDevice;
  capture.playback_barge_in_ms = options.playbackBargeInMs;
  capture.interruption_speech_ms = options.interruptionSpeechMs;
  capture.speech_probability_threshold = options.speechVadThreshold;
  if (!options.amphionLive.yield_path.empty()) {
    events.state("loading", "Loading AmphionLive barge-in models...");
    capture.playback_yield =
        conversation::make_amphionlive_barge_in(options.amphionLive);
    capture.playback_yield_threshold = options.amphionLive.threshold;
  }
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
  app::AudioOutput output(
      true, options.playbackDevice, options.replyOutputPath, stopped, duplex);
  app::AudioOutput captureRecording(
      false, options.captureDevice, options.captureOutputPath, stopped);
  std::function<void(const std::vector<float>&)> recordCapture;
  if (!options.captureOutputPath.empty()) {
    recordCapture = [&captureRecording](const std::vector<float>& audio) {
      captureRecording.write(
          audio.data(), audio.size(), app::capture_sample_rate);
    };
  }
  std::function<void(float)> inputLevel;
  if (options.emitInputLevel)
    inputLevel = [&events](float level) { events.input_level(level); };
  app::PersistentAudioInput input(
      captureOptions(options, events),
      stopped,
      [&events] { events.set_microphone_active(true); },
      [&events] { events.notice("Please repeat in a shorter turn.", true); },
      std::move(inputLevel),
      notice,
      [&transcription](const app::CaptureUpdate& update) {
        return transcription.observe(update);
      },
      duplex);
  PlaybackReference reference(output, input);
  input.wait_ready();
  live_conversation::runTurns(
      input, output, transcription, pipeline, events, session, recordCapture);
}

void runConversation(
    LiveConversationOptions options, app::EventWriter& events,
    conversation::Cancellation& session, const std::atomic<bool>& stopped,
    ToolBridge& tools) {
  if (session.cancelled())
    return;
  events.state("loading", "Loading conversation models...");
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  if (options.waitForStop || options.overflowEvents) {
    events.state("listening");
    if (options.overflowEvents) {
      for (size_t index = 0; index <= MAX_PENDING_EVENTS; ++index) {
        events.notice("Overflow fixture event");
      }
    }
    if (options.toolCall) {
      std::string outcome;
      try {
        outcome = "result: " +
                  tools.call("test_tool", R"({"city":"Paris"})", session);
      } catch (const std::exception& error) {
        outcome = std::string("failed: ") + error.what();
      }
      events.notice(outcome);
    }
    stopped.wait(false);
    if (!session.cancelled()) {
      throw std::logic_error("The worker stopped without cancellation");
    }
    return;
  }
  if (options.delayModelLoad) {
    constexpr auto modelLoadDelay = std::chrono::seconds(2);
    std::this_thread::sleep_for(modelLoadDelay);
    if (session.cancelled())
      return;
  }
#endif
  auto models = prepareConversationModels(options.models);
  models.llm.tools = makeTools(options.tools, tools);
  if (options.amphionLive.backends_dir.empty())
    options.amphionLive.backends_dir = models.asr.backends_dir;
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
  if (!options.models.systemPrompt.empty())
    config.system_prompt = options.models.systemPrompt;
  config.runtime_context =
      std::string(conversation::defaults::host_context) +
      app::reply_language_policy("speech", options.models.asr.language);
  conversation::Pipeline pipeline(*recognizer, *model, *synthesizer, config);
  runMicrophone(options, rate, *recognizer, pipeline, events, session, stopped);
}
} // namespace

auto liveConversationDevices() -> std::string {
  std::ostringstream output;
  app::EventWriter events(true, output);
  events.devices(app::audio_devices());
  return output.str();
}

class LiveConversation::Impl {
public:
  Impl() {
    if (g_liveSessionActive.test_and_set()) {
      throw std::runtime_error(SESSION_BUSY);
    }
  }
  ~Impl() { releaseAdmission(); }

  auto poll() -> LiveConversationUpdate {
    const bool done = done_.load();
    LiveConversationUpdate update{{}, done};
    for (auto& event : buffer_.poll()) {
      // A call cancelled by stop or barge-in before the host read it must not
      // reach the host, which would run it for a turn that is gone.
      if (!event.toolCallId.empty() && !tools_.awaiting(event.toolCallId))
        continue;
      update.events.push_back(std::move(event.line));
    }
    return update;
  }

  auto respondToTool(const std::string& id, std::string result) -> bool {
    return tools_.resolve(id, std::move(result));
  }

  void stop() noexcept {
    tools_.close();
    signalStop(session_, stopped_);
  }

  void releaseAdmission() noexcept {
    if (ownsAdmission_.exchange(false)) {
      g_liveSessionActive.clear();
    }
  }

#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  auto finished() const noexcept -> bool {
    return done_.load() && stopped_.load() && session_.cancelled();
  }
  auto pendingToolCalls() -> size_t { return tools_.pendingCount(); }
#endif

  void run(const LiveConversationOptions& options) {
    std::ostream sink(&buffer_);
    app::EventWriter events(true, sink);
    try {
      runConversation(options, events, session_, stopped_, tools_);
    } catch (const std::exception& error) {
      if (!session_.cancelled())
        events.state("error", error.what());
    }
    tools_.close();
    events.set_microphone_active(false);
    events.state("stopped");
    releaseAdmission();
    done_.store(true);
  }

private:
  conversation::Cancellation session_;
  std::atomic<bool> stopped_{false};
  std::atomic<bool> done_{false};
  std::atomic<bool> ownsAdmission_{true};
  EventBuffer buffer_{stopped_, session_};
  ToolBridge tools_{buffer_};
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
auto LiveConversation::respondToTool(const std::string& id, std::string result)
    -> bool {
  return impl_->respondToTool(id, std::move(result));
}
void LiveConversation::stop() noexcept { impl_->stop(); }
void LiveConversation::abandonStartup() noexcept { impl_->releaseAdmission(); }
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
auto LiveConversation::finishedForTest() const noexcept -> bool {
  return impl_->finished();
}
auto LiveConversation::pendingToolCallsForTest() -> size_t {
  return impl_->pendingToolCalls();
}
#endif

} // namespace qvac::asrggml
