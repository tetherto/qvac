#pragma once

#include <cstddef>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include <conversation/adapters.h>
#include <conversation/amphionlive_barge_in.h>

namespace qvac::asrggml {

struct ConversationModels {
  conversation::RecognizerConfig asr;
  conversation::LanguageModelConfig llm;
  conversation::SynthesizerConfig tts;
  bool useGpu = false;
  // Empty keeps the engine's default voice-assistant prompt.
  std::string systemPrompt;
};

// A tool the host answers: the session publishes a `tool_call` event and the
// generation thread waits for respondToTool() with the same id.
struct ConversationToolSpec {
  std::string name;
  std::string description;
  std::string parametersJson;
  bool readOnly = false;
};

struct LiveConversationOptions {
  ConversationModels models;
  std::string speechVadModelPath;
  int captureDevice = -1;
  int playbackDevice = -1;
  std::string captureOutputPath;
  std::string replyOutputPath;
  bool emitInputLevel = false;
  std::vector<ConversationToolSpec> tools;
  // An empty yield_path leaves AmphionLive off.
  conversation::AmphionLiveConfig amphionLive;
  int playbackBargeInMs = 0;
  int interruptionSpeechMs = 200;
  float speechVadThreshold = 0.6f;
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  bool delayModelLoad = false;
  bool waitForStop = false;
  bool overflowEvents = false;
  // With waitForStop: make one tool call and report its outcome as a notice.
  bool toolCall = false;
#endif
};

struct LiveConversationUpdate {
  std::vector<std::string> events;
  bool done = false;
};

auto prepareConversationModels(ConversationModels models) -> ConversationModels;
auto liveConversationDevices() -> std::string;

class LiveConversation {
public:
  LiveConversation();
  ~LiveConversation();

  auto work(LiveConversationOptions options) -> std::function<void()>;
  auto poll() -> LiveConversationUpdate;
  // False when no tool call with this id is waiting for a result.
  auto respondToTool(const std::string& id, std::string result) -> bool;
  void stop() noexcept;
  void abandonStartup() noexcept;
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  auto finishedForTest() const noexcept -> bool;
  // Tool calls the bridge holds, whether or not the host has read them.
  auto pendingToolCallsForTest() -> size_t;
#endif

private:
  class Impl;
  std::shared_ptr<Impl> impl_;
};

} // namespace qvac::asrggml
