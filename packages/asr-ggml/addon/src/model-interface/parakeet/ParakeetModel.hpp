#pragma once

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <streambuf>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include <parakeet/attributed.h>
#include <parakeet/diarization.h>
#include <parakeet/engine.h>
#include <parakeet/streaming.h>

#include "ParakeetConfig.hpp"
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/ParakeetTypes.hpp"

namespace parakeet {
class Engine;
struct EngineResult;
} // namespace parakeet

namespace qvac::asrggml::parakeet {

// Inside `namespace qvac::asrggml::parakeet` the unqualified name `parakeet`
// resolves to this namespace itself, so the external parakeet-cpp library is
// referenced through the `pkt` alias.
namespace pkt = ::parakeet;

class ParakeetModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad {
public:
  using OutputCallback = std::function<void(const Transcript&)>;
  using VadEventCallback = std::function<void(const VadEvent&)>;
  using EndOfTurnCallback = std::function<void(const EndOfTurnEvent&)>;
  using ValueType = float;
  using Input = std::vector<ValueType>;
  using InputView = std::span<const ValueType>;
  using Output = std::vector<Transcript>;
  struct AnyInput {
    Input input;
    bool includeSpeakerProbabilities = false;
  };

  explicit ParakeetModel(const ParakeetConfig& config);
  ~ParakeetModel();

  ParakeetModel(const ParakeetModel&) = delete;
  ParakeetModel& operator=(const ParakeetModel&) = delete;
  ParakeetModel(ParakeetModel&&) = delete;
  ParakeetModel& operator=(ParakeetModel&&) = delete;

  // ── Lifecycle ──────────────────────────────────────────────────────────
  void initializeBackend();
  void load();
  void unload();
  void unloadWeights() { unload(); }
  void reload();
  void reset();
  // Finalises the streaming session (if open) so the trailing partial
  // chunk's segments are flushed via the on-segment callback before the
  // session is torn down on unload(). For offline mode this is just a
  // flag flip.
  //
  // SCOPE: framework path only. The duplex `runStreaming()` path
  // (ParakeetStreamingProcessor) owns its own parakeet streaming session
  // and never calls endOfStream() / sets stream_ended_. Consumers must
  // not gate their cleanup on `isStreamEnded()` after `runStreaming()`.
  void endOfStream();
  bool isStreamEnded() const { return stream_ended_; }
  bool isLoaded() const { return is_loaded_; }
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;
  std::any process(const std::any& input) override;
  std::string getName() const override;
  void cancel() const override;
  void warmup();

#ifdef QVAC_ASR_GGML_TESTING
  // Runs inside cancel() while it holds the open streaming session, just
  // before cancelling it. Tests hold cancel() there to check that another
  // thread cannot close and destroy the session meanwhile.
  void setSessionCancelHookForTesting(std::function<void()> hook) {
    sessionCancelHookForTesting_ = std::move(hook);
  }
  // Runs where process() calls the engine; a hook that throws stands in for
  // an engine failure.
  void setInferenceHookForTesting(std::function<void()> hook) {
    inferenceHookForTesting_ = std::move(hook);
  }
  // Runs just before a framework-path streaming run finalizes its session;
  // a hook that throws stands in for a failed tail-window decode.
  void setStreamingFinalizeHookForTesting(std::function<void()> hook) {
    streamingFinalizeHookForTesting_ = std::move(hook);
  }
#endif

  // ── Processing ─────────────────────────────────────────────────────────
  void process(const Input& input);
  Output
  process(const Input& input, std::function<void(const Output&)> callback);

  // ── Duplex streaming helpers ───────────────────────────────────────────
  // Open a long-lived parakeet StreamSession owned by the caller (e.g.
  // ParakeetStreamingProcessor). Bypasses the framework's per-call
  // process() lifecycle: the caller drives feed_pcm_f32 / finalize /
  // cancel directly on its own thread, and the on_segment callback fires
  // synchronously inside feed_pcm_f32 / finalize whenever the engine
  // emits a segment. Throws if the engine isn't loaded.
  std::unique_ptr<pkt::StreamSession> createDuplexAsrSession(
      const pkt::StreamingOptions& opts, pkt::StreamingCallback onSegment);

  // Same idea for Sortformer-flavoured GGUFs.
  std::unique_ptr<pkt::SortformerStreamSession> createDuplexDiarizationSession(
      const pkt::SortformerStreamingOptions& opts,
      pkt::SortformerSegmentCallback onSegment);

  // Cheap accessors used by the duplex processor (and unit tests) to
  // build session opts from cfg_ when the JS caller doesn't override
  // them. Reads only; safe without holding engine_mutex_.
  int getSampleRate() const { return sample_rate_; }

  // Active backend identity captured at load(); surfaced to JS via the addon's
  // getBackendInfo(). getBackendId() codes: 0=CPU 1=Metal 2=CUDA 3=Vulkan
  // 4=OpenCL 99=other. getBackendDeviceClass(): 0=CPU 1=GPU 2=NPU.
  // These getters return copies under backend_mutex_: getBackendInfo() calls
  // them on the JS thread while activate() runs load() on a worker.
  int getBackendId() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return backend_id_;
  }
  int getBackendDeviceClass() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return backend_device_;
  }
  std::string getBackendName() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return backend_name_;
  }
  std::string getBackendDescription() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return backend_description_;
  }
  // Encoder compute backend captured at load(): the Core ML label (for
  // example "coreml-ane") when a Core ML encoder or diarizer sidecar was
  // ready by then, else identical to getBackendName(). Sidecars load in the
  // background, so this is usually the ggml backend unless coreml.wait is
  // "construct"; it does not track later loads or per-call fallback (see
  // the per-job labels in runtimeStats() and coremlStatus()).
  // getEncoderOnCoreml() is the 0/1 mirror surfaced in runtimeStats() and
  // getBackendInfo().
  std::string getEncoderBackend() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return encoder_backend_;
  }
  int getEncoderOnCoreml() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return encoder_on_coreml_;
  }

  // Core ML status of the loaded engines as the engine's JSON: `model` for
  // this model, `speakerAttribution` for the speaker-attribution diarizer
  // when one is configured. coremlStatus() returns nullopt while no engine
  // is loaded, and while load() or unload() holds the engines, so it never
  // blocks the caller. coremlPrewarm() requests a prewarm group on each
  // engine and, with `wait`, blocks until every sidecar in it is ready or
  // has failed; it throws when no engine is loaded.
  //
  // stopCoremlPrewarms() is for teardown and does not block: a waiting
  // coremlPrewarm() returns at the engines' next cancellation check (every
  // 50 ms) and throws, and later calls throw at once. A prewarm's worker
  // keeps the model alive, so without it the model would stay loaded until
  // the Core ML work finished.
  struct CoremlReport {
    std::string model;
    std::optional<std::string> speakerAttribution;
  };
  std::optional<CoremlReport> coremlStatus() const;
  CoremlReport coremlPrewarm(pkt::CoremlOptions::Prewarm scope, bool wait);
  void stopCoremlPrewarms();

  // Folds one call's backend label into the job's: the first call sets it,
  // a call with a different label makes it "mixed".
  static void foldBackendLabel(std::string& job, const std::string& call);
  bool supportsCacheAwareStreaming() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return supports_cache_aware_streaming_;
  }
  void recordTranscriptionResult(const pkt::EngineResult& result);
  void recordDiarizationResult(const pkt::DiarizationResult& result);
  // Folds a diarization pass into the job's diarizer label and
  // coremlPending. recordDiarizationResult() calls it; the speaker-
  // attribution diarizer's pass records only this, since the job's timings
  // and encoder counts describe its transcription passes.
  void recordDiarizerBackend(const pkt::DiarizationResult& result);
  int getStreamingChunkMs() const {
    return resolveStreamingChunkMs(cfg_.modelType, cfg_.streamingChunkMs);
  }
  int getStreamingHistoryMs() const {
    return cfg_.streamingHistoryMs > 0
               ? cfg_.streamingHistoryMs
               : ParakeetConfig::DEFAULT_STREAMING_HISTORY_MS;
  }
  // <0 = "not set; keep parakeet's own defaults". Returned verbatim so
  // callers treat the negative value as "skip the override".
  int getStreamingLeftContextMs() const { return cfg_.streamingLeftContextMs; }
  int getStreamingRightLookaheadMs() const {
    return cfg_.streamingRightLookaheadMs;
  }
  bool getStreamingEmitPartials() const { return cfg_.streamingEmitPartials; }
  bool getStreamingEnergyVad() const { return cfg_.streamingEnergyVad; }
  float getStreamingEnergyVadThresholdDb() const {
    return cfg_.streamingEnergyVadThresholdDb;
  }
  int getStreamingEnergyVadWindowMs() const {
    return cfg_.streamingEnergyVadWindowMs;
  }
  int getStreamingEnergyVadHangoverMs() const {
    return cfg_.streamingEnergyVadHangoverMs;
  }
  bool getStreamingSpeakerVad() const { return cfg_.streamingSpeakerVad; }
  // AOSC accessors (v2.1+ Sortformer only). Forwarded verbatim from
  // ParakeetConfig; parakeet-cpp ignores them for non-Sortformer engines
  // and for v1/v2 Sortformer GGUFs.
  bool getStreamingSpkCacheEnable() const {
    return cfg_.streamingSpkCacheEnable;
  }
  int getStreamingSpkCacheLen() const { return cfg_.streamingSpkCacheLen; }
  int getStreamingFifoLen() const { return cfg_.streamingFifoLen; }
  int getStreamingChunkLeftContextMs() const {
    return cfg_.streamingChunkLeftContextMs;
  }
  int getStreamingChunkRightContextMs() const {
    return cfg_.streamingChunkRightContextMs;
  }
  int getStreamingSpkCacheUpdatePeriod() const {
    return cfg_.streamingSpkCacheUpdatePeriod;
  }
  bool isSortformer() const { return cfg_.modelType == ModelType::SORTFORMER; }
  bool isDiarization() const {
    return isSortformer() || cfg_.modelType == ModelType::NemotronDiarization;
  }
  bool isNemotron() const { return cfg_.modelType == ModelType::NEMOTRON; }
  // Sortformer segmentation knobs with the addon defaults applied.
  float getDiarizationThreshold() const {
    return resolveDiarizationThreshold(cfg_);
  }
  int getDiarizationMinSegmentMs() const {
    return resolveDiarizationMinSegmentMs(cfg_);
  }
  // speech-cpp's `parakeet.model.type` string ("ctc", "tdt", "rnnt", "eou",
  // "nemotron", "sortformer"); empty before load().
  std::string getModelTypeName() const {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    return modelTypeName_;
  }

  // ── Configuration ──────────────────────────────────────────────────────
  void setConfig(const ParakeetConfig& config) {
    validateConfig(config);
    cfg_ = config;
  }
  void setOnSegmentCallback(const OutputCallback& callback) {
    on_segment_ = callback;
  }
  void setOnStreamingSegmentCallback(OutputCallback callback) {
    onStreamingSegment_ = std::move(callback);
  }
  // Receives the VAD transitions of the framework-path streaming session
  // (cfg_.streaming). Called from inside feed_pcm_f32 / finalize, i.e. on
  // the processing thread or the endOfStream() caller's.
  void setOnVadEventCallback(VadEventCallback callback) {
    onVadEvent_ = std::move(callback);
  }
  void setOnEndOfTurnCallback(EndOfTurnCallback callback) {
    onEndOfTurn_ = std::move(callback);
  }
  static Transcript toStreamingTranscript(const pkt::StreamingSegment& segment);
  static Transcript toStreamingDiarizationTranscript(
      const pkt::StreamingDiarizationSegment& segment);
  static EndOfTurnEvent toEndOfTurnEvent(const pkt::StreamEvent& event);
  static pkt::AttributedTranscriptionOptions
  buildAttributionOptions(const ParakeetConfig& config);
  static Output toAttributedTranscripts(
      const pkt::AttributedTranscriptionResult& result, float offset = 0.0F);
  // TEST-ONLY hook: directly append a Transcript to output_ so unit
  // tests can exercise the framework's drainage path without driving a
  // real engine. Production callers should never invoke this -- any
  // segment pushed here will be flushed verbatim with the next
  // process() call.
  void addTranscription(const Transcript& transcript) {
    output_.push_back(transcript);
  }

  void saveLoadParams(const ParakeetConfig& config) { cfg_ = config; }

  template <typename T, typename... Args>
  typename std::enable_if<
      !std::is_same<typename std::decay<T>::type, ParakeetConfig>::value,
      void>::type
  saveLoadParams(T&&, Args&&...) {}

  void setWeightsForFile(
      const std::string& filename,
      std::unique_ptr<std::basic_streambuf<char>>&& streambuf) override;
  void waitForLoadInitialization() override { load(); }

  // Two streaming overloads. The ggml backend doesn't actually care about
  // chunking; it just buffers the bytes until `completed=true`, then
  // materialises them into a temp file on `load()`.
  //
  // These deliberately keep snake_case names: the natural camelBack
  // (setWeightsForFile) would collide with the framework override declared
  // above, so they are exempted from the identifier-naming check.
  // NOLINTNEXTLINE(readability-identifier-naming)
  void set_weights_for_file(
      const std::string& filename, std::span<const uint8_t> contents,
      bool completed);

  // NOLINTNEXTLINE(readability-identifier-naming)
  void set_weights_for_file(
      const std::string& filename,
      std::unique_ptr<std::basic_streambuf<char>> streambuf);

  template <typename T>
  // NOLINTNEXTLINE(readability-identifier-naming)
  void set_weights_for_file(const std::string& filename, T&& contents) {}

  // ── Queries ────────────────────────────────────────────────────────────
  [[nodiscard]] std::string getDisplayName() const { return getName(); }

  // Convenience helper -- decode raw int16 PCM bytes into normalised
  // float samples. Kept for back-compat with callers that used to pipe
  // raw mic captures straight into `process()`.
  [[nodiscard]] static std::vector<float> preprocessAudioData(
      const std::vector<uint8_t>& audioData,
      const std::string& audioFormat = "s16le");
  [[nodiscard]] static ModelType
  modelTypeFromMetadata(const std::string& detected, ModelType fallback);
  [[nodiscard]] static int
  resolveStreamingChunkMs(ModelType modelType, int configuredChunkMs);
  // Rejects out-of-range values speech-cpp does not clamp itself; called by
  // the constructor and setConfig(). Throws InvalidArgument.
  static void validateConfig(const ParakeetConfig& cfg);
  [[nodiscard]] static float
  resolveDiarizationThreshold(const ParakeetConfig& cfg);
  [[nodiscard]] static int
  resolveDiarizationMinSegmentMs(const ParakeetConfig& cfg);

  // ParakeetConfig -> speech-cpp option structs. Public so the forwarding
  // of every key can be unit-tested without a model.
  [[nodiscard]] static pkt::EngineOptions buildEngineOptions(
      const ParakeetConfig& cfg, const std::filesystem::path& ggufPath);
  [[nodiscard]] static pkt::CoremlOptions
  buildCoremlOptions(const ParakeetConfig& cfg);
  // The speakerAttribution diarizer: the primary model's options without
  // Clean Mode, which only a transcription GGUF can carry.
  [[nodiscard]] static pkt::EngineOptions buildAttributionEngineOptions(
      const ParakeetConfig& cfg, const std::filesystem::path& diarizerPath);
  [[nodiscard]] static pkt::StreamingOptions
  buildAsrStreamingOptions(const ParakeetConfig& cfg, int sampleRate);
  [[nodiscard]] static pkt::SortformerStreamingOptions
  buildSortformerStreamingOptions(const ParakeetConfig& cfg, int sampleRate);
  [[nodiscard]] static pkt::DiarizationOptions
  buildDiarizationOptions(const ParakeetConfig& cfg);
  // A VadStateChanged event with a known state becomes a VadEvent; every
  // other event (EndOfTurn, Unknown state) yields nullopt.
  [[nodiscard]] static std::optional<VadEvent>
  toVadEvent(const pkt::StreamEvent& event, VadSource source);
  // speech-cpp's energy detector reports only the last transition of each
  // feed call, so with it on audio is fed one RMS window at a time (a feed
  // call only appends until a chunk is full), capped like the engine caps
  // the window. 0 = energy VAD off, feed whole buffers.
  [[nodiscard]] static size_t
  energyVadFeedSliceSamples(bool enabled, int windowMs, int sampleRate);
  static void feedInSlices(
      pkt::StreamSession& session, const float* samples, size_t count,
      size_t sliceSamples);

private:
  void throwIfCancelled() const;
  static bool isCancellationError(const std::exception& e);

  // load() decomposition.
  std::filesystem::path resolveGgufPath();
  void detectModelType();
  void captureBackend();
  // Leaves the in-flight prewarm count; true when stopCoremlPrewarms() ran.
  bool finishCoremlPrewarm();
  void warnOnGpuFallback() const;
  void warnOnSampleRateMismatch() const;
  void openStreamingSessionOrThrow();

  // ── GGUF buffer staging ────────────────────────────────────────────────
  // The addon framework streams the GGUF bytes via setWeightsForFile().
  // We accumulate them into `gguf_buffer_` keyed by the (single) GGUF
  // filename; on load() we materialise the buffer into a temp file and
  // hand the path to pkt::Engine.
  std::string gguf_filename_;
  std::vector<uint8_t> gguf_buffer_;
  std::filesystem::path gguf_temp_path_;
  bool gguf_completed_ = false;

  std::filesystem::path writeBufferToTempFile();
  void cleanupTempFile();

  // ── State ──────────────────────────────────────────────────────────────
  ParakeetConfig cfg_;
  OutputCallback on_segment_;
  Output output_;

  bool stream_ended_ = false;
  bool is_loaded_ = false;
  bool is_warmed_up_ = false;

  // The Engine itself (pimpl-owned via unique_ptr to keep the
  // qvac-parakeet headers out of the binding's public include surface).
  std::unique_ptr<pkt::Engine> engine_;
  std::unique_ptr<pkt::Engine> attribution_engine_;
  std::unique_ptr<pkt::Engine> createAttributionEngine() const;
  Output runAttributedProcess(const Input& input, float offset);
  mutable std::mutex engine_mutex_;

  // coremlPrewarm() calls in flight and the engines they wait on, so
  // stopCoremlPrewarms() can cancel those waits without engine_mutex_,
  // which load() holds for the whole engine construction.
  std::mutex prewarm_mutex_;
  int prewarms_in_flight_ = 0;
  bool prewarms_stopped_ = false;
  pkt::Engine* prewarm_engine_ = nullptr;
  pkt::Engine* prewarm_diarizer_ = nullptr;

  // Only one session is open at a time (model_type decides which).
  // session_mutex_ guards the unique_ptrs against the race between cancel()
  // (callable from any thread) and the open/close/unload lifecycle.
  mutable std::mutex session_mutex_;
  std::unique_ptr<pkt::StreamSession> asr_session_;
  std::unique_ptr<pkt::SortformerStreamSession> diar_session_;

  // Wall-clock seconds of audio fed to the streaming sessions so far,
  // used to translate per-session relative segment timestamps into a
  // monotonically growing wall-clock-style timeline that mirrors what
  // the offline path emits in `process(input)`.
  double streaming_audio_seconds_ = 0.0;
  bool streaming_finalized_ = false;

  // Sample rate in Hz; copied from cfg_.sampleRate at load time. The
  // ggml engine does not currently support non-16 kHz models, so anything
  // other than 16 000 throws on load.
  int sample_rate_ = 16000;

  // Guards the backend fields below, and modelTypeName_: captureBackend()
  // writes them on the load thread while getBackendInfo() reads them.
  mutable std::mutex backend_mutex_;
  // Active backend, captured once at load(). backend_device_ is the
  // post-fallback truth (0 = CPU, 1 = GPU): a GPU init failure leaves it at
  // CPU even when cfg_.useGPU was true. backend_id_ codes are mirrored on
  // the JS side: 0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL,
  // 99 = other.
  int backend_device_ = 0;
  int backend_id_ = 0;
  int backend_gpu_unsupported_ = 0;
  std::string backend_name_ = "CPU";
  // Human-readable GPU device name recovered from the ggml device registry
  // at load(); empty on CPU. Surfaced to JS via getBackendInfo().
  std::string backend_description_;
  // FastConformer encoder compute backend captured at load(). On Apple with a
  // loaded Core ML sidecar this is "coreml" while the decoder stays on
  // backend_name_; otherwise it mirrors backend_name_. encoder_on_coreml_ is
  // the 0/1 form for stats.
  std::string encoder_backend_ = "CPU";
  int encoder_on_coreml_ = 0;
  bool supports_cache_aware_streaming_ = false;

  // ── Token / sentinel constants ─────────────────────────────────────────
  // The engine itself uses different vocab IDs internally; we surface only
  // the "[No speech detected]" / "[Audio too short]" / ... text sentinels
  // through Transcript::text.
  static constexpr const char* ERR_NO_SPEECH = "[No speech detected]";
  static constexpr const char* ERR_AUDIO_SHORT = "[Audio too short]";
  static constexpr const char* ERR_MODEL_NOT_READY = "[Model not ready]";
  static constexpr const char* ERR_MODEL_NOT_LOADED = "[Model not loaded]";
  static constexpr const char* ERR_NO_SPEAKERS = "[No speakers detected]";
  static constexpr const char* ERR_JOB_CANCELLED = "Job cancelled";

  static bool isSentinel(const std::string& text) {
    return text == ERR_NO_SPEECH || text == ERR_AUDIO_SHORT ||
           text == ERR_MODEL_NOT_READY || text == ERR_MODEL_NOT_LOADED ||
           text == ERR_NO_SPEAKERS;
  }

  // ── Audio constants ────────────────────────────────────────────────────
  // The Engine handles its own mel-spectrogram internally; these are
  // here only so JS-facing logging / metric reporting keeps the same
  // numbers as the old binding.
  static constexpr int HOP_LENGTH = 160;
  static constexpr float SAMPLE_RATE = 16000.0f;

  void processInput(const Input& input, bool includeSpeakerProbabilities);

  // ── Sortformer head dispatch ───────────────────────────────────────────
  // Returns the "Speaker N: ..." text and fills segmentsOut with the same
  // segments in structured form.
  std::string runSortformerProcess(
      const Input& input, std::vector<SpeakerSegment>& segmentsOut,
      std::optional<SpeakerProbabilities>* probabilities = nullptr);

  // ── ASR head dispatch ──────────────────────────────────────────────────
  std::string runAsrProcess(const Input& input, Transcript* details = nullptr);

  // ── Streaming session helpers ──────────────────────────────────────────
  // LEGACY framework path (cfg_.streaming): opened in load(), driven by
  // runStreamingProcess() via process(). The duplex `runStreaming(...)`
  // path uses createDuplexAsrSession() / createDuplexDiarizationSession()
  // and ParakeetStreamingProcessor instead.
  void openStreamingSession();
  void openSortformerStreamingSession(pkt::Engine& engine);
  void openAsrStreamingSession(pkt::Engine& engine);
  void closeStreamingSession();
  void pushPendingSegment(Transcript segment);
  std::vector<Transcript> takePendingStreamingSegments();
  void emitStreamingSegments(const std::vector<Transcript>& segments);
  void emitStreamingTranscript(const Transcript& segment);
  int64_t feedStreamingChunk(const Input& input);
  void runStreamingFinalizeHookForTesting();
  void reopenStreamingSession();

  // Streaming-session callbacks fire mid-feed (and from a different thread
  // on finalize()), so segments are stashed here under streaming_mutex_ and
  // flushed into output_ at the end of each process() call.
  std::mutex streaming_mutex_;
  std::vector<Transcript> pending_streaming_segments_;
  // Guarded by streaming_mutex_.
  size_t nextStreamingSegmentId_ = 0;

  VadEventCallback onVadEvent_;
  EndOfTurnCallback onEndOfTurn_;
  OutputCallback onStreamingSegment_;
  bool streamingSegmentsDelivered_ = false;
  // Last state forwarded by the framework-path session; repeats are dropped.
  // Guarded by streaming_mutex_ (finalize() can run on another thread).
  std::optional<bool> lastVadSpeaking_;
  // Forwards a session StreamEvent to onVadEvent_ when it is a VAD change.
  void forwardStreamEvent(const pkt::StreamEvent& event, VadSource source);

  // Feeds a cfg_.streaming chunk and returns the concatenated text of the
  // segments fired during the call. Sentinel strings are applied when the
  // session emitted nothing so the Transcript-shaped JS contract holds.
  std::string runStreamingProcess(const Input& input);

  // ── Runtime stats (subset of legacy fields; we now derive most numbers
  //     from the Engine's own per-call timings) ────────────────────────
  float processed_time_ = 0.0f;
  int64_t totalSamples_ = 0;
  int64_t totalTokens_ = 0;
  int64_t totalTranscriptions_ = 0;
  int64_t processCalls_ = 0;
  int64_t totalWallMs_ = 0;
  int64_t modelLoadMs_ = 0;
  int64_t melSpecMs_ = 0;
  int64_t encoderMs_ = 0;
  int64_t decoderMs_ = 0;
  double segmentPlanMs_ = 0;
  double assembleMs_ = 0;
  int64_t totalEncodedFrames_ = 0;
  int64_t jobEncoderCalls_ = 0;
  int64_t jobCoremlEncoderCalls_ = 0;
  // Offline transcriptions only: diarization has no TDT decoder.
  int64_t jobTranscriptionCalls_ = 0;
  int64_t jobCoremlDecoderCalls_ = 0;
  // Per-job backend labels ("ggml", a Core ML label, or "mixed"); empty
  // until a call of that kind ran in the job. The encoder label covers
  // offline transcriptions; the diarizer label covers batch diarization
  // and the speaker-attribution diarizer.
  std::string jobEncoderBackend_;
  std::string jobDiarizerBackend_;
  // A call in the job ran on ggml only because its sidecar was loading.
  bool jobCoremlPending_ = false;
  // Sortformer streaming: 1 once the v2.1 AOSC speaker cache drove a
  // session, 0 for the v1 sliding window.
  int64_t aoscActive_ = 0;

  std::string modelTypeName_;

  mutable std::atomic_uint64_t nextGeneration_ = 1;
  mutable std::atomic_uint64_t activeGeneration_ = 0;
  mutable std::atomic_uint64_t cancelGeneration_ = 0;
#ifdef QVAC_ASR_GGML_TESTING
  std::function<void()> sessionCancelHookForTesting_;
  std::function<void()> inferenceHookForTesting_;
  std::function<void()> streamingFinalizeHookForTesting_;
#endif
};

} // namespace qvac::asrggml::parakeet
