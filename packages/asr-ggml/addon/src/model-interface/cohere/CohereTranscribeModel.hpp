#pragma once

#include <any>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <streambuf>
#include <string>
#include <vector>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/ParakeetTypes.hpp"
#include "model-interface/cohere/CohereTranscribeConfig.hpp"

namespace qvac::asrggml::cohere {

inline constexpr int COHERE_TRANSCRIBE_SAMPLE_RATE = 16000;

/**
 * Cohere Transcribe 2.0 on Fabric's libllama (decoder) and libmtmd (audio
 * encoder). libmtmd cuts a recording at quiet points into chunks of at most
 * 35 s; each chunk is encoded and decoded on its own and becomes one segment.
 */
class CohereTranscribeModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad {
public:
  using Output = std::vector<parakeet::Transcript>;

  struct AnyInput {
    std::vector<float> samples;
    CohereTranscribeRequest request;
    /** Cancellations seen before this job was submitted; see makeInput(). */
    uint64_t cancelEpoch = 0;
  };

  /** One decoded audio chunk, sized in 80 ms encoder tokens. */
  struct ChunkText {
    std::string text;
    size_t audioTokens = 0;
  };

  explicit CohereTranscribeModel(CohereTranscribeConfig config);
  ~CohereTranscribeModel() noexcept override;

  std::string getName() const override { return "CohereTranscribeModel"; }
  /**
   * Builds a job before it is submitted. Any later cancel() stops it, even one
   * that arrives before process() starts; an earlier one does not.
   */
  AnyInput
  makeInput(std::vector<float> samples, CohereTranscribeRequest request) const;
  std::any process(const std::any& input) override;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  void cancel() const override;

  void load();
  void unload();
  bool isLoaded() const {
    std::lock_guard lk(sessionMu_);
    return static_cast<bool>(session_);
  }

  void waitForLoadInitialization() override { load(); }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  int getBackendId() const { return backendId_; }
  int getBackendDeviceClass() const { return backendDevice_; }
  const std::string& getBackendName() const { return backendName_; }
  const std::string& getBackendDescription() const {
    return backendDescription_;
  }
  /** Differs from the backend name when the encoder did not fit the GPU. */
  const std::string& getEncoderBackend() const { return encoderBackend_; }

  static void validateConfig(const CohereTranscribeConfig& cfg);
  static void validateRequest(const CohereTranscribeRequest& request);
  /** The decoder prompt: the audio marker, then the task tokens. */
  static std::string buildPrompt(const CohereTranscribeRequest& request);
  /**
   * One segment per chunk that has text. libmtmd reports a chunk's length only
   * in encoder tokens, so the bounds share the duration out over the tokens.
   */
  static Output
  toTranscripts(const std::vector<ChunkText>& chunks, double durationSeconds);

private:
  struct Session;

  void claimJob();
  std::shared_ptr<Session> snapshot() const;
  bool isCancelled() const;
  void throwIfCancelled() const;
  void recordBackend(const Session& session);
  std::vector<ChunkText> runChunks(Session& session, const AnyInput& input);
  std::string decodeText(Session& session);
  Output transcribe(const AnyInput& input);

  CohereTranscribeConfig cfg_;

  mutable std::mutex sessionMu_;
  std::shared_ptr<Session> session_;

  std::atomic_bool jobInProgress_{false};
  mutable std::atomic_uint64_t cancelEpoch_{0};
  std::atomic_uint64_t jobEpoch_{0};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  double realTimeFactor_ = 0.0;
  int64_t segments_ = 0;
  int64_t audioTokens_ = 0;
  int64_t generatedTokens_ = 0;
  double encodeMs_ = 0.0;
  double decodeMs_ = 0.0;

  int backendDevice_ = 0;
  int backendId_ = 0;
  std::string backendName_ = "CPU";
  std::string backendDescription_ = "CPU";
  std::string encoderBackend_ = "CPU";
};

} // namespace qvac::asrggml::cohere
