#include "StreamingProcessor.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <stdexcept>

#include "inference-addon-cpp/Logger.hpp"
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "whisper/WhisperModel.hpp"

namespace {
struct VadSegmentsDeleter {
  void operator()(whisper_vad_segments* s) const {
    if (s != nullptr)
      whisper_vad_free_segments(s);
  }
};
using VadSegmentsPtr =
    std::unique_ptr<whisper_vad_segments, VadSegmentsDeleter>;

// whisper.cpp VAD segment timestamps are reported in centiseconds.
constexpr float K_CENTISECONDS_TO_SECONDS = 0.01F;
} // namespace

namespace qvac::asrggml::whisper {

int StreamingProcessor::Config::maxSpeechSamples(
    double seconds, int sampleRate) {
  if (!std::isfinite(seconds) || seconds <= 0.0) {
    throw std::invalid_argument(
        "maxSpeechDurationS must be a finite number greater than 0");
  }
  const double samples = seconds * static_cast<double>(sampleRate);
  if (samples < 1.0) {
    throw std::invalid_argument(
        "maxSpeechDurationS is shorter than one audio sample");
  }
  if (samples > static_cast<double>(std::numeric_limits<int>::max())) {
    throw std::invalid_argument(
        "maxSpeechDurationS exceeds the streaming buffer limit");
  }
  return static_cast<int>(samples);
}

void StreamingProcessor::BufferTimeline::restart(std::int64_t sessionSample) {
  start = sessionSample;
  gaps.clear();
}

void StreamingProcessor::BufferTimeline::addGap(
    std::int64_t index, std::int64_t samples) {
  if (samples <= 0) {
    return;
  }
  if (index <= 0) {
    start += samples;
    return;
  }
  if (!gaps.empty() && gaps.back().index == index) {
    gaps.back().samples += samples;
    return;
  }
  gaps.push_back(Gap{index, samples});
}

std::int64_t
StreamingProcessor::BufferTimeline::sessionSample(std::int64_t index) const {
  std::int64_t sample = start + index;
  for (const auto& gap : gaps) {
    if (gap.index <= index) {
      sample += gap.samples;
    }
  }
  return sample;
}

void StreamingProcessor::BufferTimeline::trim(std::int64_t count) {
  if (count <= 0) {
    return;
  }
  std::vector<Gap> kept;
  for (const auto& gap : gaps) {
    if (gap.index <= count) {
      start += gap.samples;
    } else {
      kept.push_back(Gap{gap.index - count, gap.samples});
    }
  }
  gaps = std::move(kept);
  start += count;
}

std::vector<StreamingProcessor::SliceGap>
StreamingProcessor::BufferTimeline::gapsWithin(
    std::int64_t begin, std::int64_t end, int sampleRate) const {
  std::vector<SliceGap> within;
  for (const auto& gap : gaps) {
    if (gap.index > begin && gap.index < end) {
      within.push_back(SliceGap{gap.index - begin, gap.samples, sampleRate});
    }
  }
  return within;
}

void StreamingProcessor::rebaseSliceTranscripts(
    std::vector<Transcript>& transcripts, double sliceOffsetS,
    std::size_t& nextId, const std::vector<SliceGap>& gaps, bool formatCaptions,
    bool omitSegmentTimes) {
  // A start at a gap belongs to the audio after it; an end at a gap, to the
  // audio before it. Compared in samples: whisper's times are centiseconds
  // stored as float seconds, so 0.1 s arrives as 0.099999994 and would miss
  // a gap at exactly 0.1 s if compared in seconds.
  const auto rebase = [sliceOffsetS, &gaps](float& seconds, bool isEnd) {
    if (seconds < 0.0F) {
      return;
    }
    const auto sliceS = static_cast<double>(seconds);
    double sessionS = sliceS + sliceOffsetS;
    for (const auto& gap : gaps) {
      const auto rate = static_cast<double>(gap.sampleRate);
      const std::int64_t atSample = std::llround(sliceS * rate);
      if (isEnd ? gap.atSample < atSample : gap.atSample <= atSample) {
        sessionS += static_cast<double>(gap.lengthSamples) / rate;
      }
    }
    seconds = static_cast<float>(sessionS);
  };
  for (auto& transcript : transcripts) {
    if (!omitSegmentTimes) {
      rebase(transcript.start, false);
      rebase(transcript.end, true);
    }
    if (transcript.tokens.has_value()) {
      for (auto& token : *transcript.tokens) {
        rebase(token.start, false);
        rebase(token.end, true);
      }
    }
    transcript.id = nextId++;
    if (formatCaptions && !omitSegmentTimes) {
      WhisperModel::formatCaptionOutput(transcript);
    }
  }
}

StreamingProcessor::StreamingProcessor(
    WhisperModel& model,
    std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> outputQueue,
    Config config)
    : model_(model), outputQueue_(std::move(outputQueue)),
      config_(std::move(config)) {

  whisper_vad_context_params vadCParams = whisper_vad_default_context_params();
  vadCtx_ = whisper_vad_init_from_file_with_params(
      config_.vadModelPath.c_str(), vadCParams);
  if (vadCtx_ == nullptr) {
    throw std::runtime_error(
        "StreamingProcessor: failed to initialize VAD context from " +
        config_.vadModelPath);
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "StreamingProcessor: VAD context initialized from " +
          config_.vadModelPath);

  // The spawn is deliberately the ctor's last statement, so nothing can throw
  // once the worker is running. It can throw itself (std::system_error under
  // thread exhaustion), and a throwing ctor means ~StreamingProcessor never
  // runs -- so free the VAD context here instead of leaking it. Pre-merge
  // whisper had the same raw-handle shape; combined with the registry's
  // validate-then-construct factory (StreamingSessionRegistry.hpp), a failed
  // start now leaves neither a registry entry nor a native handle behind.
  // Slices are timed from their own start; captions are formatted here,
  // after each slice is moved onto the session clock.
  model_.setCaptionFormattingDeferred(true);
  try {
    if (config_.threadless) {
      begin();
    } else {
      thread_ = std::thread([this]() { processLoop(); });
    }
  } catch (...) {
    if (config_.cancelRequested) {
      model_.setStreamingCancelHook(nullptr);
    }
    model_.setCaptionFormattingDeferred(false);
    whisper_vad_free(vadCtx_);
    vadCtx_ = nullptr;
    throw;
  }
}

StreamingProcessor::~StreamingProcessor() {
  {
    std::lock_guard lock(mtx_);
    ended_ = true;
  }
  cv_.notify_one();
  if (thread_.joinable()) {
    thread_.join();
  }
  if (config_.cancelRequested) {
    model_.setStreamingCancelHook(nullptr);
  }
  model_.setCaptionFormattingDeferred(false);
  if (vadCtx_ != nullptr) {
    whisper_vad_free(vadCtx_);
    vadCtx_ = nullptr;
  }
}

void StreamingProcessor::appendAudio(std::vector<float>&& samples) {
  appendAudio(std::move(samples), 0);
}

void StreamingProcessor::appendAudio(
    std::vector<float>&& samples, std::int64_t droppedBefore) {
  {
    std::lock_guard lock(mtx_);
    if (ended_) {
      return;
    }
    // drainPendingAudio() places dropped samples before the pending audio.
    // Threadless callers append only after a step drained it, so the caller's
    // drop lands exactly where it happened.
    pendingDroppedSamples_ += std::max<std::int64_t>(droppedBefore, 0);
    if (pendingAudio_.empty()) {
      pendingAudio_ = std::move(samples);
    } else {
      pendingAudio_.insert(pendingAudio_.end(), samples.begin(), samples.end());
    }
    // Drop oldest audio when backlog exceeds safety cap
    if (static_cast<int>(pendingAudio_.size()) > config_.maxBufferSamples) {
      int excess =
          static_cast<int>(pendingAudio_.size()) - config_.maxBufferSamples;
      pendingAudio_.erase(
          pendingAudio_.begin(), pendingAudio_.begin() + excess);
      // The dropped audio keeps its place on the session clock.
      pendingDroppedSamples_ += excess;
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "StreamingProcessor: dropped " + std::to_string(excess) +
              " samples from pendingAudio_ (backpressure)");
    }
  }
  cv_.notify_one();
}

void StreamingProcessor::end() {
  {
    std::lock_guard lock(mtx_);
    ended_ = true;
  }
  cv_.notify_one();
  if (thread_.joinable()) {
    thread_.join();
  }
}

void StreamingProcessor::cancel() {
  model_.cancel();
  {
    std::lock_guard lock(mtx_);
    cancelled_ = true;
    ended_ = true;
  }
  cv_.notify_one();
  if (thread_.joinable()) {
    thread_.join();
  }
}

void StreamingProcessor::processAudioRange(int startSample, int endSample) {
  int len = endSample - startSample;
  if (len <= 0) {
    return;
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "StreamingProcessor: processing " + std::to_string(len) + " samples (" +
          std::to_string(
              static_cast<double>(len) /
              static_cast<double>(config_.sampleRate)) +
          "s)");

  std::vector<float> segment(
      processBuffer_.begin() + startSample, processBuffer_.begin() + endSample);

  try {
    model_.process(segment);
    auto transcripts = model_.takeOutput();
    if (!transcripts.empty()) {
      const double sliceOffsetS =
          static_cast<double>(timeline_.sessionSample(startSample)) /
          static_cast<double>(config_.sampleRate);
      // The model leaves caption tags to us while a session is open
      // (setCaptionFormattingDeferred), so they carry session-clock times.
      rebaseSliceTranscripts(
          transcripts,
          sliceOffsetS,
          nextSegmentId_,
          timeline_.gapsWithin(startSample, endSample, config_.sampleRate),
          model_.isCaptionModeEnabled(),
          model_.isNoTimestampsEnabled());
      outputQueue_->queueResult(std::any(std::move(transcripts)));
    }
  } catch (const std::exception& e) {
    hasError_ = true;
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        std::string("StreamingProcessor: processing error: ") + e.what());
  }
}

void StreamingProcessor::emitConversationEvents(
    bool speaking, float probability) {
  if (config_.emitVadEvents) {
    VadStateUpdate update;
    update.speaking = speaking;
    update.probability = probability;
    outputQueue_->queueResult(std::any(update));
  }

  if (speaking) {
    wasSpeaking_ = true;
    silenceStartSample_ = 0;
    endOfTurnEmitted_ = false;
    return;
  }

  if (wasSpeaking_) {
    silenceStartSample_ = lastSpeechEndSample_;
    wasSpeaking_ = false;
  }

  if (!hasSeenSpeech_ || config_.endOfTurnSilenceMs <= 0 || endOfTurnEmitted_) {
    return;
  }

  if (silenceStartSample_ == 0) {
    silenceStartSample_ = lastSpeechEndSample_;
  }

  const std::int64_t currentSample =
      timeline_.sessionSample(static_cast<std::int64_t>(processBuffer_.size()));
  const int silenceDurationMs = static_cast<int>(
      (currentSample - silenceStartSample_) * 1000 /
      static_cast<std::int64_t>(config_.sampleRate));

  if (silenceDurationMs >= config_.endOfTurnSilenceMs) {
    EndOfTurnEvent event;
    event.silenceDurationMs = silenceDurationMs;
    outputQueue_->queueResult(std::any(event));
    endOfTurnEmitted_ = true;
  }
}

whisper_vad_params StreamingProcessor::buildVadParams() const {
  whisper_vad_params vadParams = whisper_vad_default_params();
  vadParams.threshold = config_.vadThreshold;
  vadParams.min_speech_duration_ms = config_.minSpeechDurationMs;
  vadParams.min_silence_duration_ms = config_.minSilenceDurationMs;
  vadParams.max_speech_duration_s = config_.maxSpeechDurationS;
  vadParams.speech_pad_ms = config_.speechPadMs;
  vadParams.samples_overlap = config_.samplesOverlap;
  return vadParams;
}

float StreamingProcessor::speechPadSeconds() const {
  return static_cast<float>(config_.speechPadMs) / 1000.0F;
}

float StreamingProcessor::segmentEndSeconds(
    whisper_vad_segments* segments, int index) const {
  return whisper_vad_segments_get_segment_t1(segments, index) *
         K_CENTISECONDS_TO_SECONDS;
}

int StreamingProcessor::secondsToSample(float seconds) const {
  return static_cast<int>(seconds * static_cast<float>(config_.sampleRate));
}

bool StreamingProcessor::hasEnoughNewAudioForVad(
    int bufferSize, bool done) const {
  const int newSamplesSinceLastRun = bufferSize - bufferSizeAtLastVadRun_;
  return newSamplesSinceLastRun >= config_.vadRunIntervalSamples || done;
}

void StreamingProcessor::drainPendingAudio(
    bool& done, bool& wasCancelled, bool wait) {
  std::unique_lock lock(mtx_);
  if (wait) {
    cv_.wait(lock, [this]() { return ended_ || !pendingAudio_.empty(); });
  }

  // Audio dropped from the front of pendingAudio_ came between what the
  // buffer holds and what it is about to receive.
  const std::int64_t droppedSampleCount = pendingDroppedSamples_;
  pendingDroppedSamples_ = 0;
  if (processBuffer_.empty()) {
    timeline_.restart(totalSamplesReceived_ + droppedSampleCount);
  } else {
    timeline_.addGap(
        static_cast<std::int64_t>(processBuffer_.size()), droppedSampleCount);
  }
  const std::int64_t pendingSampleCount =
      static_cast<std::int64_t>(pendingAudio_.size());
  processBuffer_.insert(
      processBuffer_.end(), pendingAudio_.begin(), pendingAudio_.end());
  pendingAudio_.clear();
  totalSamplesReceived_ += droppedSampleCount + pendingSampleCount;

  done = ended_;
  wasCancelled = cancelled_;
}

void StreamingProcessor::updateSpeakingState(
    whisper_vad_segments* segments, int nSeg, float totalDurationS,
    int bufferSize) {
  bool speaking = false;
  if (nSeg > 0) {
    const float lastSegmentT1S = segmentEndSeconds(segments, nSeg - 1);
    speaking = lastSegmentT1S + speechPadSeconds() >= totalDurationS;
    lastSpeechEndSample_ = timeline_.sessionSample(
        std::min(secondsToSample(lastSegmentT1S), bufferSize));
    hasSeenSpeech_ = true;
  }
  // whisper.cpp's public VAD API gives us the speech decision here; it does
  // not expose per-run probabilities in the installed header.
  emitConversationEvents(speaking, speaking ? 1.0F : 0.0F);
}

int StreamingProcessor::findLastCompleteSegment(
    whisper_vad_segments* segments, int nSeg, float totalDurationS,
    bool done) const {
  int lastComplete = -1;
  for (int i = 0; i < nSeg; i++) {
    if (segmentEndSeconds(segments, i) + speechPadSeconds() < totalDurationS) {
      lastComplete = i;
    }
  }
  // When the stream has ended, the trailing segment is final even without the
  // usual speech-pad margin.
  if (done && nSeg > 0) {
    lastComplete = nSeg - 1;
  }
  return lastComplete;
}

void StreamingProcessor::dispatchCompleteSegments(
    whisper_vad_segments* segments, int lastComplete, int bufferSize) {
  for (int i = 0; i <= lastComplete; i++) {
    const float t0S = whisper_vad_segments_get_segment_t0(segments, i) *
                      K_CENTISECONDS_TO_SECONDS;
    const float t1S = segmentEndSeconds(segments, i);
    const int startSample = std::max(0, secondsToSample(t0S));
    const int endSample = std::min(secondsToSample(t1S), bufferSize);
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "StreamingProcessor: segment " + std::to_string(i) + " [" +
            std::to_string(t0S) + "s - " + std::to_string(t1S) +
            "s] samples=[" + std::to_string(startSample) + ", " +
            std::to_string(endSample) + "]");
    if (endSample > startSample) {
      processAudioRange(startSample, endSample);
    }
  }
}

void StreamingProcessor::trimProcessedAudio(
    whisper_vad_segments* segments, int lastComplete, int bufferSize) {
  const float lastT1S = segmentEndSeconds(segments, lastComplete);
  const int trimPoint = std::min(secondsToSample(lastT1S), bufferSize);
  processBuffer_.erase(
      processBuffer_.begin(), processBuffer_.begin() + trimPoint);
  timeline_.trim(trimPoint);
  bufferSizeAtLastVadRun_ = 0;
}

void StreamingProcessor::forceProcessOnOverflow() {
  if (static_cast<int>(processBuffer_.size()) < config_.maxBufferSamples) {
    return;
  }
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "StreamingProcessor: buffer overflow, force-processing " +
          std::to_string(processBuffer_.size()) + " samples");
  processAudioRange(0, static_cast<int>(processBuffer_.size()));
  processBuffer_.clear();
  timeline_.restart(totalSamplesReceived_);
  bufferSizeAtLastVadRun_ = 0;
}

void StreamingProcessor::runVadSegmentation(
    const whisper_vad_params& vadParams, bool done) {
  const int bufferSize = static_cast<int>(processBuffer_.size());

  if (!hasEnoughNewAudioForVad(bufferSize, done) || bufferSize <= 0) {
    return;
  }

  bufferSizeAtLastVadRun_ = bufferSize;
  VadSegmentsPtr segments(whisper_vad_segments_from_samples(
      vadCtx_, vadParams, processBuffer_.data(), bufferSize));

  if (segments) {
    const int nSeg = whisper_vad_segments_n_segments(segments.get());
    const float totalDurationS =
        static_cast<float>(bufferSize) / static_cast<float>(config_.sampleRate);

    updateSpeakingState(segments.get(), nSeg, totalDurationS, bufferSize);

    const int lastComplete =
        findLastCompleteSegment(segments.get(), nSeg, totalDurationS, done);
    if (lastComplete >= 0) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "StreamingProcessor: VAD found " + std::to_string(nSeg) +
              " segment(s), " + std::to_string(lastComplete + 1) +
              " complete, totalDuration=" + std::to_string(totalDurationS) +
              "s");
      dispatchCompleteSegments(segments.get(), lastComplete, bufferSize);
      trimProcessedAudio(segments.get(), lastComplete, bufferSize);
    }
  }

  forceProcessOnOverflow();
}

void StreamingProcessor::finalizeStream() {
  {
    std::lock_guard lock(mtx_);
    if (cancelled_) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "StreamingProcessor: cancelled, queueing cancellation");
      outputQueue_->queueException(std::runtime_error("Job cancelled"));
      return;
    }
  }

  if (!processBuffer_.empty()) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "StreamingProcessor: processing final buffer of " +
            std::to_string(processBuffer_.size()) + " samples");
    processAudioRange(0, static_cast<int>(processBuffer_.size()));
    processBuffer_.clear();
    timeline_.restart(totalSamplesReceived_);
  }

  // A threadless session can be cancelled while the final flush decodes (the
  // hook aborts it): that ends the session as cancelled, not as failed.
  if (config_.cancelRequested && config_.cancelRequested()) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "StreamingProcessor: cancelled during the final flush");
    outputQueue_->queueException(std::runtime_error("Job cancelled"));
    return;
  }

  if (hasError_) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "StreamingProcessor: stream ended with errors");
    outputQueue_->queueException(
        std::runtime_error(
            "StreamingProcessor: one or more segments failed during "
            "processing"));
  } else {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "StreamingProcessor: stream ended, queueing job completion");
    outputQueue_->queueJobEnded();
  }
}

void StreamingProcessor::begin() {
  model_.prepareForStreaming();
  if (config_.cancelRequested) {
    model_.setStreamingCancelHook(config_.cancelRequested);
  }
  vadParams_ = buildVadParams();
}

bool StreamingProcessor::step(bool wait) {
  bool done = false;
  bool wasCancelled = false;
  drainPendingAudio(done, wasCancelled, wait);
  if (wasCancelled) {
    return true;
  }
  runVadSegmentation(vadParams_, done);
  return done;
}

bool StreamingProcessor::step() { return step(false); }

void StreamingProcessor::finish() { finalizeStream(); }

void StreamingProcessor::processLoop() {
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "StreamingProcessor: thread started (VAD-based segmentation)");

  begin();
  while (!step(true)) {
  }

  finalizeStream();
}

} // namespace qvac::asrggml::whisper
