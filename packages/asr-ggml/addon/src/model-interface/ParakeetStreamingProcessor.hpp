#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <vector>

#include <parakeet/diarization.h>
#include <parakeet/streaming.h>

#include "addon/StreamingSessionRegistry.hpp"
#include "inference-addon-cpp/queue/OutputQueue.hpp"
#include "model-interface/ParakeetTypes.hpp"
#include "model-interface/parakeet/ParakeetConfig.hpp"

namespace qvac::asrggml::parakeet {

// Inside `namespace qvac::asrggml::parakeet` the unqualified name `parakeet`
// resolves to this namespace itself, so the external parakeet-cpp library is
// referenced through the `pkt` alias.
namespace pkt = ::parakeet;

class ParakeetModel;

// Long-lived worker that bridges JS-side audio chunks and the
// pkt::StreamSession (or SortformerStreamSession) without going
// through the addon framework's append() -> runJob() -> process()
// lifecycle. One processor per addon instance; lifetime is bound to
// the JS startStreaming() / endStreaming() control verbs.
//
// Threading model:
//   - JS thread (binding) calls appendAudio() per chunk; samples are
//     pushed to pending_ under mtx_, then cv_ is notified.
//   - Worker thread (started in the constructor) waits on cv_, swaps
//     pending_ into a local buffer, drops mtx_, then calls
//     session_->feed_pcm_f32() with the buffered samples. The session's
//     own callback (provided at construction) fires synchronously
//     inside feed_pcm_f32 / finalize and pushes per-segment Transcripts
//     into output_queue_->queueResult().
//   - end() flips ended_, notifies cv_; the worker drains the last
//     batch, calls session_->finalize() to flush the trailing
//     right-lookahead window (and emit any terminal EOU boundary), then
//     joins.
//   - cancel() flips cancelled_, calls session_->cancel(), notifies
//     cv_; the worker exits without finalizing.
class ParakeetStreamingProcessor : public qvac::asrggml::IStreamingSession {
public:
  struct Config {
    int sampleRate = 16000;
    int chunkMs = 1000;
    int historyMs = ParakeetConfig::DEFAULT_STREAMING_HISTORY_MS;
    bool emitPartials = true;
    bool emitEnergyVad = false;
    float energyVadThresholdDb =
        ParakeetConfig::DEFAULT_STREAMING_ENERGY_VAD_THRESHOLD_DB;
    int energyVadWindowMs =
        ParakeetConfig::DEFAULT_STREAMING_ENERGY_VAD_WINDOW_MS;
    int energyVadHangoverMs =
        ParakeetConfig::DEFAULT_STREAMING_ENERGY_VAD_HANGOVER_MS;
    // Sortformer only: queue a VadEvent on every speaker-activity change.
    bool emitSpeakerVad = false;
    float diarizationThreshold = ParakeetConfig::DEFAULT_DIARIZATION_THRESHOLD;
    int diarizationMinSegmentMs =
        ParakeetConfig::DEFAULT_DIARIZATION_MIN_SEGMENT_MS;
    // ASR-only knobs (Sortformer ignores them). <0 means "leave the
    // parakeet engine default in place" (10000 / 2000 ms respectively).
    int leftContextMs = -1;
    int rightLookaheadMs = -1;
    // AOSC (v2.1+ Sortformer only); ignored on v1/v2 and non-Sortformer.
    bool spkCacheEnable = true;
    int spkCacheLen = ParakeetConfig::DEFAULT_STREAMING_SPK_CACHE_LEN;
    int fifoLen = ParakeetConfig::DEFAULT_STREAMING_FIFO_LEN;
    int chunkLeftContextMs =
        ParakeetConfig::DEFAULT_STREAMING_CHUNK_LEFT_CONTEXT_MS;
    int chunkRightContextMs =
        ParakeetConfig::DEFAULT_STREAMING_CHUNK_RIGHT_CONTEXT_MS;
    int spkCacheUpdatePeriod =
        ParakeetConfig::DEFAULT_STREAMING_SPK_CACHE_UPDATE_PERIOD;
    // No worker thread: the caller drives the session with feed() and
    // finish() (the single-threaded browser build). appendAudio() and end()
    // are not used then.
    bool threadless = false;
  };

  ParakeetStreamingProcessor(
      ParakeetModel& model,
      std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> outputQueue,
      Config config);

  ~ParakeetStreamingProcessor() override;

  ParakeetStreamingProcessor(const ParakeetStreamingProcessor&) = delete;
  ParakeetStreamingProcessor&
  operator=(const ParakeetStreamingProcessor&) = delete;
  ParakeetStreamingProcessor(ParakeetStreamingProcessor&&) = delete;
  ParakeetStreamingProcessor& operator=(ParakeetStreamingProcessor&&) = delete;

  // Push s16le or float32 samples already converted to float32 in [-1,1].
  // Thread-safe; safe to call from the JS-binding thread.
  void appendAudio(std::vector<float>&& samples) override;

  // Graceful shutdown: flush trailing audio via finalize(), drain
  // remaining segments, then join the worker thread.
  void end() override;

  // Forceful shutdown: cancel the underlying session, drop pending
  // audio, then join the worker thread.
  void cancel() override;

  // Cumulative seconds of audio fed to the underlying parakeet streaming
  // session so far. Used by the JS layer to populate the synthetic
  // `JobEnded` stats object on `endStreaming()` so consumers reading
  // `response.stats.audioDurationMs` / `totalSamples` after a duplex run
  // get a non-zero value (the framework's RuntimeStats path is bypassed
  // by this processor entirely).
  double audioSeconds() const override { return audio_seconds_; }

  // One step of the worker loop, run on the caller's thread: feeds the
  // samples and queues the segments they complete. A failed feed queues its
  // error and returns false; the session is then finished.
  bool feed(const float* samples, size_t count);
  // The worker loop's end of stream: flushes the session (a failed flush is
  // logged), queues the remaining segments, then the terminal stats.
  void finish();
  int sampleRate() const override { return config_.sampleRate; }

private:
  void processLoop();
  void onAsrSegment(const pkt::StreamingSegment& seg);
  void onDiarSegment(const pkt::StreamingDiarizationSegment& seg);
  void onStreamEvent(const pkt::StreamEvent& event, VadSource source);
  void emitPending();
  // Terminal RuntimeStats queued FIFO behind the drained segments; the JS
  // driver waits for it before marking the streaming job finished.
  void queueTerminalStats();
  void joinWorkerOnce();

  ParakeetModel& model_;
  std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> output_queue_;
  Config config_;

  std::unique_ptr<pkt::StreamSession> asr_session_;
  std::unique_ptr<pkt::SortformerStreamSession> diar_session_;

  mutable std::mutex mtx_;
  std::condition_variable cv_;
  std::vector<float> pending_;
  bool ended_ = false;
  bool cancelled_ = false;

  // Segments queued by the streaming callback during a single
  // feed_pcm_f32 call; flushed to output_queue_ as one Array<Transcript>
  // update so the JS onUpdate handler keeps getting one notification per
  // chunk (rather than N micro-notifications).
  std::vector<Transcript> seg_buffer_;
  // Per-session id of the next emitted segment.
  size_t nextSegmentId_ = 0;

  std::atomic_bool worker_done_{false};
  std::thread thread_;

  // Joins the worker exactly once across racing end()/cancel()/dtor calls.
  std::once_flag teardown_once_;

  // Energy-VAD feed slicing (ParakeetModel::energyVadFeedSliceSamples) and
  // the last forwarded VAD state, so repeats are dropped.
  size_t feedSliceSamples_ = 0;
  std::optional<bool> lastVadSpeaking_;

  // Wall-clock seconds of audio fed so far; mirrors what the legacy
  // process() path tracked, used to translate per-session relative
  // timestamps into a monotonic timeline matching the offline path.
  double audio_seconds_ = 0.0;
};

} // namespace qvac::asrggml::parakeet
