#pragma once

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include <conversation/adapters.h>

namespace qvac::asrggml {

struct ConversationModels {
  conversation::RecognizerConfig asr;
  conversation::LanguageModelConfig llm;
  conversation::SynthesizerConfig tts;
  bool useGpu = false;
};

struct LiveConversationOptions {
  ConversationModels models;
  std::string speechVadModelPath;
  int captureDevice = -1;
  int playbackDevice = -1;
  std::string captureOutputPath;
  std::string replyOutputPath;
  bool emitInputLevel = false;
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  bool delayModelLoad = false;
  bool waitForStop = false;
  bool overflowEvents = false;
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
  void stop() noexcept;
  void abandonStartup() noexcept;
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  auto finishedForTest() const noexcept -> bool;
#endif

private:
  class Impl;
  std::shared_ptr<Impl> impl_;
};

} // namespace qvac::asrggml
