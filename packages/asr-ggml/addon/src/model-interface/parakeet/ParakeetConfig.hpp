#pragma once

#include <optional>
#include <string>

#include <parakeet/coreml_options.h>

#include "model-interface/ParakeetTypes.hpp"

namespace qvac::asrggml::parakeet {

// Core ML option values as the JS API spells them. Each throws
// InvalidArgument for a value the engine does not take.
::parakeet::CoremlOptions::Use parseCoremlUse(const std::string& value);
::parakeet::CoremlOptions::Generate
parseCoremlGenerate(const std::string& value);
::parakeet::CoremlOptions::Wait parseCoremlWait(const std::string& value);
::parakeet::CoremlOptions::Prewarm parseCoremlPrewarm(const std::string& value);
void validateCoremlComputeUnits(const std::string& value);

bool coremlOptionsEqual(
    const ::parakeet::CoremlOptions& lhs, const ::parakeet::CoremlOptions& rhs);

struct SpeakerAttributionConfig {
  std::string modelPath;
  std::optional<bool> mergeSameSpeaker;
  std::optional<int> minSegmentMs;
  std::optional<int> padSegmentMs;
  bool operator==(const SpeakerAttributionConfig&) const = default;
};

struct ParakeetConfig {
  static constexpr int DEFAULT_STREAMING_CHUNK_MS = 2000;
  static constexpr int DEFAULT_NEMOTRON_STREAMING_CHUNK_MS = 320;
  static constexpr int DEFAULT_UNIFIED_STREAMING_CHUNK_MS = 560;
  static constexpr int DEFAULT_STREAMING_HISTORY_MS = 30000;
  static constexpr int DEFAULT_STREAMING_SPK_CACHE_LEN = 188;
  static constexpr int DEFAULT_STREAMING_FIFO_LEN = 188;
  static constexpr int DEFAULT_STREAMING_CHUNK_LEFT_CONTEXT_MS = -1;
  static constexpr int DEFAULT_STREAMING_CHUNK_RIGHT_CONTEXT_MS = 560;
  static constexpr int DEFAULT_STREAMING_SPK_CACHE_UPDATE_PERIOD = 144;
  // speech-cpp's StreamingOptions energy-VAD defaults.
  static constexpr float DEFAULT_STREAMING_ENERGY_VAD_THRESHOLD_DB = -35.0F;
  static constexpr int DEFAULT_STREAMING_ENERGY_VAD_WINDOW_MS = 30;
  static constexpr int DEFAULT_STREAMING_ENERGY_VAD_HANGOVER_MS = 200;
  // Sortformer segmentation defaults the addon has always sent (CallHome
  // tuning: onset 0.641, minimum 0.511 s, which truncates to 510 ms).
  static constexpr float DEFAULT_DIARIZATION_THRESHOLD = 0.641F;
  static constexpr int DEFAULT_DIARIZATION_MIN_SEGMENT_MS = 510;
  static constexpr float DEFAULT_NEMOTRON_DIARIZATION_THRESHOLD = 0.5F;
  static constexpr int DEFAULT_NEMOTRON_DIARIZATION_MIN_SEGMENT_MS = 200;
  // speech-cpp's EngineOptions prewarm default.
  static constexpr float DEFAULT_PREWARM_AUDIO_SECONDS = 1.0F;

  std::string modelPath;

  // ModelType is auto-detected by ParakeetModel::load() from the
  // engine's `parakeet.model.type` GGUF metadata; the default below
  // is just a placeholder until that override fires.
  ModelType modelType = ModelType::TDT;

  int maxThreads = 4;
  bool useGPU = false;
  std::string backend;
  std::optional<SpeakerAttributionConfig> speakerAttribution;
  int sampleRate = 16000;
  int channels = 1;
  bool captionEnabled = false;
  bool timestampsEnabled = true;
  int seed = -1;

  // Indic CTC language id or Nemotron locale alias. Empty selects Nemotron's
  // "auto" locale; it keeps existing behaviour for non-Nemotron models.
  std::string language;

  // ── Streaming mode ──────────────────────────────────────────────────────
  // When true, the model opens a long-lived qvac_parakeet streaming session
  // (StreamSession for ASR, SortformerStreamSession for diarization) at
  // load() time and routes each process() call through feed_pcm_f32(). The
  // session retains state (KV cache for ASR Mode 3, rolling speaker history
  // for Sortformer) across appends, so within a single run() call:
  //   - Sortformer speaker IDs stay stable from chunk to chunk.
  //   - EOU `<EOU>` boundaries surface as segment markers (and StreamEvents).
  //   - Optional energy-VAD events fire for CTC/TDT/RNNT/Nemotron.
  // Cross-call scope: a single run() invocation batches all of its append()
  // chunks into one process() call (see runStreamingProcess_), so cross-chunk
  // state is preserved within that run. Each NEW run() on the same model
  // instance starts a fresh streaming session: speaker history, EOU window,
  // and partial decode state do NOT carry over. For continuous live capture,
  // either feed a single long-running run() from a pushable stream, or use
  // the duplex `runStreaming()` API (ParakeetStreamingProcessor) which owns
  // a single long-lived session for the lifetime of one runStreaming() call
  // regardless of how many append-style chunks it ingests.
  // Off by default for batch-style transcription.
  bool streaming = false;
  // 0 selects the model default. The addon forwards the automatic value for
  // TDT so speech-cpp can select the default for the loaded variant.
  int streamingChunkMs = 0;
  int streamingHistoryMs =
      DEFAULT_STREAMING_HISTORY_MS; // Sortformer rolling window only
  bool streamingEmitPartials = true;
  bool streamingEnergyVad = false; // ASR only; ignored by EOU/Sortformer
  // Energy-VAD tuning, forwarded to pkt::StreamingOptions.energy_vad_*.
  // Only read when streamingEnergyVad is on.
  float streamingEnergyVadThresholdDb =
      DEFAULT_STREAMING_ENERGY_VAD_THRESHOLD_DB;
  int streamingEnergyVadWindowMs = DEFAULT_STREAMING_ENERGY_VAD_WINDOW_MS;
  int streamingEnergyVadHangoverMs = DEFAULT_STREAMING_ENERGY_VAD_HANGOVER_MS;
  // Sortformer only: emit a VAD event whenever any speaker starts or stops
  // talking, tagged with the dominant speaker (pkt::StreamEvent).
  bool streamingSpeakerVad = false;
  // Forwarded to pkt::StreamingOptions.left_context_ms /
  // right_lookahead_ms. ASR sessions only (Sortformer ignores both --
  // it has its own SortformerStreamingOptions::history_ms knob).
  // right_lookahead_ms adds directly to the per-segment latency floor
  // (effective latency >= chunk_ms + right_lookahead_ms); left_context_ms
  // bounds the rolling encoder context retained upstream of each chunk.
  // -1 keeps speech-cpp's defaults. Nemotron ignores both context overrides
  // because its context is selected by the chunk operating point.
  int streamingLeftContextMs = -1;
  int streamingRightLookaheadMs = -1;

  // === AOSC (Audio-Online Speaker Cache; v2.1+ Sortformer only) ───────────
  // Forwarded to pkt::SortformerStreamingOptions.spkcache_* /
  // fifo_len / chunk_{left,right}_context_ms / spkcache_update_period.
  // Ignored on non-Sortformer models and on v1/v2 Sortformer GGUFs;
  // parakeet-cpp auto-enables AOSC for v2.1 via the GGUF metadata tag
  // `parakeet.model_variant == "sortformer-streaming-v2.1-aosc"`.
  //
  // The cache anchors speaker-slot identity across silence and re-entry,
  // fixing the per-chunk permutation-invariance drift that v1's sliding
  // window suffers from. Defaults mirror parakeet-cpp's own (NeMo-port
  // tuning); override only when A/B comparing or for specialised audio.
  //
  // Setting streamingSpkCacheEnable = false on a v2.1 model forces the
  // v1 sliding-window code path (useful for regression comparison).
  bool streamingSpkCacheEnable = true;
  int streamingSpkCacheLen = DEFAULT_STREAMING_SPK_CACHE_LEN;
  int streamingFifoLen = DEFAULT_STREAMING_FIFO_LEN;
  int streamingChunkLeftContextMs = DEFAULT_STREAMING_CHUNK_LEFT_CONTEXT_MS;
  int streamingChunkRightContextMs = DEFAULT_STREAMING_CHUNK_RIGHT_CONTEXT_MS;
  int streamingSpkCacheUpdatePeriod = DEFAULT_STREAMING_SPK_CACHE_UPDATE_PERIOD;

  // ── Sortformer segmentation (offline and streaming) ────────────────────
  // Speaker-activity threshold (0..1) and shortest emitted segment in ms.
  // Negative keeps the DEFAULT_DIARIZATION_* values above, not speech-cpp's
  // own 0.5 / 0 ms.
  float diarizationThreshold = -1.0F;
  int diarizationMinSegmentMs = -1;

  // ── Engine construction (pkt::EngineOptions) ───────────────────────────
  // prewarm runs one synthetic encoder pass at load so the first request
  // skips the shader/kernel compile; prewarmAudioSeconds sizes that pass.
  bool prewarm = false;
  float prewarmAudioSeconds = DEFAULT_PREWARM_AUDIO_SECONDS;
  // Offline long-form encoder windowing, in encoder frames. Window: 0 =
  // auto, > 0 = explicit ceiling (clamped to the model's positional range),
  // < 0 = always single pass. Context: 0 = auto, < 0 = no shared context.
  int longFormWindowFrames = 0;
  int longFormContextFrames = 0;
  // Clean Mode: transcribe with the cleanup adapter a GGUF carries
  // (TranscribePsy 2). The load fails on a GGUF without one.
  bool cleanMode = false;

  std::string backendsDir;
  std::string openclCacheDir;

  // ── Apple Core ML sidecars (Core ML builds; ignored elsewhere) ─────────
  // The `coreml` switch. true: use Core ML, and let the engine generate
  // missing sidecars from the GGUF in the background, into coremlCache.
  // false: ggml only; sidecars are ignored and nothing is generated or
  // written to the cache. Unset: sidecars next to the GGUF or already in the
  // cache directory are used, and nothing is generated. coremlOptions
  // carries the coreml* keys; buildCoremlOptions() applies the switch and
  // the cache directory to it.
  std::optional<bool> coreml;
  std::string coremlCache;
  ::parakeet::CoremlOptions coremlOptions;

  ParakeetConfig() = default;
  explicit ParakeetConfig(const std::string& path) : modelPath(path) {}

  bool operator==(const ParakeetConfig& other) const {
    return modelPath == other.modelPath && modelType == other.modelType &&
           maxThreads == other.maxThreads && useGPU == other.useGPU &&
           backend == other.backend &&
           speakerAttribution == other.speakerAttribution &&
           sampleRate == other.sampleRate && channels == other.channels &&
           captionEnabled == other.captionEnabled &&
           timestampsEnabled == other.timestampsEnabled && seed == other.seed &&
           language == other.language && streaming == other.streaming &&
           streamingChunkMs == other.streamingChunkMs &&
           streamingHistoryMs == other.streamingHistoryMs &&
           streamingEmitPartials == other.streamingEmitPartials &&
           streamingEnergyVad == other.streamingEnergyVad &&
           streamingEnergyVadThresholdDb ==
               other.streamingEnergyVadThresholdDb &&
           streamingEnergyVadWindowMs == other.streamingEnergyVadWindowMs &&
           streamingEnergyVadHangoverMs == other.streamingEnergyVadHangoverMs &&
           streamingSpeakerVad == other.streamingSpeakerVad &&
           streamingLeftContextMs == other.streamingLeftContextMs &&
           streamingRightLookaheadMs == other.streamingRightLookaheadMs &&
           streamingSpkCacheEnable == other.streamingSpkCacheEnable &&
           streamingSpkCacheLen == other.streamingSpkCacheLen &&
           streamingFifoLen == other.streamingFifoLen &&
           streamingChunkLeftContextMs == other.streamingChunkLeftContextMs &&
           streamingChunkRightContextMs == other.streamingChunkRightContextMs &&
           streamingSpkCacheUpdatePeriod ==
               other.streamingSpkCacheUpdatePeriod &&
           diarizationThreshold == other.diarizationThreshold &&
           diarizationMinSegmentMs == other.diarizationMinSegmentMs &&
           prewarm == other.prewarm &&
           prewarmAudioSeconds == other.prewarmAudioSeconds &&
           longFormWindowFrames == other.longFormWindowFrames &&
           cleanMode == other.cleanMode &&
           longFormContextFrames == other.longFormContextFrames &&
           backendsDir == other.backendsDir &&
           openclCacheDir == other.openclCacheDir && coreml == other.coreml &&
           coremlCache == other.coremlCache &&
           coremlOptionsEqual(coremlOptions, other.coremlOptions);
  }

  bool operator!=(const ParakeetConfig& other) const {
    return !(*this == other);
  }
};

} // namespace qvac::asrggml::parakeet
