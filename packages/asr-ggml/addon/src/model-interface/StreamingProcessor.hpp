#pragma once

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <whisper.h>

#include "addon/StreamingSessionRegistry.hpp"
#include "inference-addon-cpp/queue/OutputQueue.hpp"
#include "model-interface/WhisperTypes.hpp"

namespace qvac::asrggml::whisper {

class WhisperModel;

struct VadStateUpdate {
  bool speaking = false;
  float probability = 0.0F;
};

struct EndOfTurnEvent {
  int silenceDurationMs = 0;
};

class StreamingProcessor : public qvac::asrggml::IStreamingSession {
public:
  struct Config {
    std::uint64_t jobId = 0;
    static constexpr int K_DEFAULT_SAMPLE_RATE = 16000;
    static constexpr float K_DEFAULT_MAX_SPEECH_DURATION_S = 30.0F;
    static constexpr float K_VAD_RUN_INTERVAL_S = 0.3F;

    int sampleRate = K_DEFAULT_SAMPLE_RATE;
    std::string vadModelPath;
    float vadThreshold = 0.5F;
    int minSilenceDurationMs = 500;
    int minSpeechDurationMs = 250;
    float maxSpeechDurationS = K_DEFAULT_MAX_SPEECH_DURATION_S;
    int speechPadMs = 30;
    float samplesOverlap = 0.1F;
    int maxBufferSamples = static_cast<int>(K_DEFAULT_MAX_SPEECH_DURATION_S) *
                           K_DEFAULT_SAMPLE_RATE;
    int vadRunIntervalSamples =
        static_cast<int>(K_VAD_RUN_INTERVAL_S * K_DEFAULT_SAMPLE_RATE);
    bool emitVadEvents = false;
    int endOfTurnSilenceMs = 0;
    // No worker thread: the caller drives the session with step() and
    // finish() (the single-threaded browser build).
    bool threadless = false;
    // Polled with WhisperModel::cancel() while a segment decodes.
    std::function<bool()> cancelRequested = nullptr;

    // Sample cap for a speech limit given in seconds. Multiplies before
    // converting, so a fractional limit keeps its samples (0.5 s at 16 kHz
    // is 8000 samples, not 0, which would drop every appended chunk).
    // Throws std::invalid_argument for a limit that is not a finite positive
    // number, is shorter than one sample, or exceeds what the sample
    // counters hold.
    static int maxSpeechSamples(double seconds, int sampleRate);
  };

  StreamingProcessor(
      WhisperModel& model,
      std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> outputQueue,
      Config config);

  ~StreamingProcessor() override;

  StreamingProcessor(const StreamingProcessor&) = delete;
  StreamingProcessor& operator=(const StreamingProcessor&) = delete;
  StreamingProcessor(StreamingProcessor&&) = delete;
  StreamingProcessor& operator=(StreamingProcessor&&) = delete;

  void appendAudio(std::vector<float>&& samples) override;
  // Appends `samples`, preceded on the session clock by `droppedBefore`
  // samples the caller already dropped under backpressure.
  void appendAudio(std::vector<float>&& samples, std::int64_t droppedBefore);
  void end() override;
  void cancel() override;

  // Threadless sessions only. step() drains the appended audio and
  // transcribes every speech segment that is complete, returning true once
  // the session is ended or cancelled; finish() then flushes the remaining
  // audio and queues the terminal event.
  bool step();
  void finish();

  // Cumulative seconds of audio received so far. Used by endStreaming() to
  // populate the synthetic `JobEnded` stats object (audioDurationMs /
  // totalSamples). Only valid after end()/cancel() returned: both join
  // `thread_` first, so reading totalSamplesReceived_ is race-free.
  double audioSeconds() const override {
    return static_cast<double>(totalSamplesReceived_) /
           static_cast<double>(config_.sampleRate);
  }
  int sampleRate() const override { return config_.sampleRate; }

  // Audio the session received but dropped under backpressure, as seen from
  // one VAD slice: `atSample` samples into the slice, `lengthSamples` samples
  // of audio are missing. Kept in samples so a gap on a timestamp boundary
  // compares exactly; whisper's centisecond times are matched to it by
  // rounding to the nearest sample.
  struct SliceGap {
    std::int64_t atSample;
    std::int64_t lengthSamples;
    int sampleRate;
  };

  // Where the samples of the processing buffer sit on the session clock.
  // Backpressure drops the oldest pending audio, so audio drained after a
  // drop follows a gap: buffer index i holds session sample
  // `start + i + every gap recorded at or before i`.
  struct BufferTimeline {
    struct Gap {
      std::int64_t index;
      std::int64_t samples;
    };

    std::int64_t start = 0;
    std::vector<Gap> gaps;

    // The buffer was emptied; its next sample is `sessionSample`.
    void restart(std::int64_t sessionSample);
    // `samples` dropped samples precede buffer index `index`.
    void addGap(std::int64_t index, std::int64_t samples);
    // The session sample held at buffer index `index`.
    std::int64_t sessionSample(std::int64_t index) const;
    // The first `count` buffer samples were erased.
    void trim(std::int64_t count);
    // Gaps strictly inside buffer range (begin, end), relative to `begin`.
    std::vector<SliceGap>
    gapsWithin(std::int64_t begin, std::int64_t end, int sampleRate) const;
  };

  // Whisper times each VAD slice from the slice's own start and numbers its
  // segments from 0. Moves one slice's transcripts onto the session
  // timeline: adds `sliceOffsetS` (seconds from the session start to the
  // slice) to segment and token times, plus the length of every gap in
  // `gaps` that the time falls after, and renumbers segments from `nextId`,
  // which it advances. Unknown (negative) times stay unknown. With
  // `formatCaptions`, each segment's text then gets caption-mode timestamp
  // tags from its session-clock times, so the embedded and structured
  // timestamps agree. With `omitSegmentTimes` (no_timestamps), segment times
  // stay as the model left them, 0, and no caption tags are added; token
  // times are still rebased.
  static void rebaseSliceTranscripts(
      std::vector<Transcript>& transcripts, double sliceOffsetS,
      std::size_t& nextId, const std::vector<SliceGap>& gaps = {},
      bool formatCaptions = false, bool omitSegmentTimes = false);

private:
  void begin();
  bool step(bool wait);
  void processLoop();
  whisper_vad_params buildVadParams() const;
  float speechPadSeconds() const;
  float segmentEndSeconds(whisper_vad_segments* segments, int index) const;
  int secondsToSample(float seconds) const;
  bool hasEnoughNewAudioForVad(int bufferSize, bool done) const;
  void drainPendingAudio(bool& done, bool& wasCancelled, bool wait);
  void runVadSegmentation(const whisper_vad_params& vadParams, bool done);
  void updateSpeakingState(
      whisper_vad_segments* segments, int nSeg, float totalDurationS,
      int bufferSize);
  int findLastCompleteSegment(
      whisper_vad_segments* segments, int nSeg, float totalDurationS,
      bool done) const;
  void dispatchCompleteSegments(
      whisper_vad_segments* segments, int lastComplete, int bufferSize);
  void trimProcessedAudio(
      whisper_vad_segments* segments, int lastComplete, int bufferSize);
  void forceProcessOnOverflow();
  void finalizeStream();
  void processAudioRange(int startSample, int endSample);
  void emitConversationEvents(bool speaking, float probability);

  WhisperModel& model_;
  std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> outputQueue_;
  Config config_;

  mutable std::mutex mtx_;
  std::condition_variable cv_;
  std::vector<float> pendingAudio_;
  std::vector<float> processBuffer_;
  bool ended_ = false;
  bool cancelled_ = false;
  bool hasError_ = false;

  whisper_vad_context* vadCtx_ = nullptr;
  whisper_vad_params vadParams_{};
  int bufferSizeAtLastVadRun_ = 0;
  // Session samples received, including any dropped under backpressure.
  std::int64_t totalSamplesReceived_ = 0;
  // Samples dropped from pendingAudio_ since it was last drained.
  std::int64_t pendingDroppedSamples_ = 0;
  BufferTimeline timeline_;
  std::int64_t lastSpeechEndSample_ = 0;
  bool hasSeenSpeech_ = false;
  bool wasSpeaking_ = false;
  std::int64_t silenceStartSample_ = 0;
  bool endOfTurnEmitted_ = false;
  // Next session-wide segment id; see rebaseSliceTranscripts().
  std::size_t nextSegmentId_ = 0;

  std::thread thread_;
};

} // namespace qvac::asrggml::whisper
