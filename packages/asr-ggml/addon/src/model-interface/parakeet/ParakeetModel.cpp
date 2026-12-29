#include "ParakeetModel.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <ios>
#include <random>
#include <sstream>
#include <stdexcept>
#include <vector>

#include <parakeet/parakeet.h>

#include "AttributedTranscription.hpp"
#include "addon/AsrErrors.hpp"
#include "ggml-backend.h"
#include "ggml.h"
#include "inference-addon-cpp/Errors.hpp"
#include "inference-addon-cpp/Logger.hpp"
#include "model-interface/ModuleBackendsDir.hpp"
#include "model-interface/PcmDecode.hpp"

namespace qvac::asrggml::parakeet {

// Inside `namespace qvac::asrggml::parakeet` the unqualified name `parakeet`
// resolves to this namespace itself, so the external parakeet-cpp library is
// referenced through the `pkt` alias.
namespace pkt = ::parakeet;

namespace fs = std::filesystem;
using namespace qvac_lib_inference_addon_cpp;

namespace {

// backendId family codes surfaced on JS as `RuntimeStats.backendId`; kept
// in sync with index.d.ts. Device classes for backend_device_ / getBackend
// DeviceClass().
enum BackendId {
  BackendCpu = 0,
  BackendMetal = 1,
  BackendCuda = 2,
  BackendVulkan = 3,
  BackendOpenCl = 4,
  BackendWebGpu = 5,
  BackendHexagon = 6,
  BackendOther = 99
};
enum BackendDeviceClass { DeviceCpu = 0, DeviceGpu = 1, DeviceNpu = 2 };

// n_gpu_layers value that offloads every layer to the GPU backend.
constexpr int OFFLOAD_ALL_LAYERS_TO_GPU = 999;

// speech-cpp's EnergyVad clamps its RMS window to this many samples (its
// window buffer: 1 s at 16 kHz).
constexpr int64_t ENERGY_VAD_MAX_WINDOW_SAMPLES = 16000;

void throwInvalidConfig(const std::string& message) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument, message);
}

// Match by prefix: ggml_backend_name() returns indexed strings like "CUDA0"
// / "Vulkan0" / "MTL0" on multi-GPU hosts. Metal reports as "MTL0" from
// ggml despite parakeet advertising "Metal", so accept both forms.
int backendIdFromName(const std::string& name) {
  if (name == "CPU")
    return BackendCpu;
  if (name.rfind("Metal", 0) == 0 || name.rfind("MTL", 0) == 0)
    return BackendMetal;
  if (name.rfind("CUDA", 0) == 0)
    return BackendCuda;
  if (name.rfind("Vulkan", 0) == 0)
    return BackendVulkan;
  if (name.rfind("OpenCL", 0) == 0)
    return BackendOpenCl;
  if (name.rfind("WebGPU", 0) == 0 || name.rfind("WEBGPU", 0) == 0)
    return BackendWebGpu;
  if (name.rfind("HTP", 0) == 0 || name.rfind("Hexagon", 0) == 0)
    return BackendHexagon;
  return BackendOther;
}

// Maps a ggml backend *registry* name to the same family code so the engine's
// device can be matched against the ggml device registry for its description.
int backendIdFromRegName(std::string regName) {
  std::transform(
      regName.begin(), regName.end(), regName.begin(), [](unsigned char c) {
        return std::tolower(c);
      });
  if (regName.rfind("metal", 0) == 0)
    return BackendMetal;
  if (regName.rfind("cuda", 0) == 0)
    return BackendCuda;
  if (regName.rfind("vulkan", 0) == 0)
    return BackendVulkan;
  if (regName.rfind("opencl", 0) == 0)
    return BackendOpenCl;
  if (regName.rfind("webgpu", 0) == 0)
    return BackendWebGpu;
  if (regName.rfind("hexagon", 0) == 0 || regName.rfind("htp", 0) == 0)
    return BackendHexagon;
  return BackendOther;
}

bool isGpuDevice(ggml_backend_dev_t dev) {
  const enum ggml_backend_dev_type type = ggml_backend_dev_type(dev);
  return type == GGML_BACKEND_DEVICE_TYPE_GPU ||
         type == GGML_BACKEND_DEVICE_TYPE_IGPU;
}

std::string deviceDescriptionOrName(ggml_backend_dev_t dev) {
  const char* desc = ggml_backend_dev_description(dev);
  if (desc != nullptr && desc[0] != '\0')
    return desc;
  const char* name = ggml_backend_dev_name(dev);
  return (name != nullptr) ? name : "";
}

int backendIdOfDevice(ggml_backend_dev_t dev) {
  ggml_backend_reg_t reg = ggml_backend_dev_backend_reg(dev);
  const char* regName = (reg != nullptr) ? ggml_backend_reg_name(reg) : "";
  return backendIdFromRegName(regName != nullptr ? regName : "");
}

// Finds the ggml GPU device whose backend family matches backendId, setting
// firstGpuOut to the first GPU device seen as a fallback.
ggml_backend_dev_t
findGpuDeviceForBackend(int backendId, ggml_backend_dev_t& firstGpuOut) {
  firstGpuOut = nullptr;
  const size_t devCount = ggml_backend_dev_count();
  for (size_t i = 0; i < devCount; ++i) {
    ggml_backend_dev_t dev = ggml_backend_dev_get(i);
    if (dev == nullptr || !isGpuDevice(dev))
      continue;
    if (firstGpuOut == nullptr)
      firstGpuOut = dev;
    if (backendIdOfDevice(dev) == backendId)
      return dev;
  }
  return nullptr;
}

// Human-readable GPU device name recovered from the ggml device registry;
// "" on CPU or when no GPU is registered. Prefers the device whose backend
// family matches the engine, else the first GPU/IGPU device.
ggml_backend_dev_t findDeviceByName(const std::string& name) {
  for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
    auto* device = ggml_backend_dev_get(i);
    const char* deviceName = device ? ggml_backend_dev_name(device) : nullptr;
    if (deviceName && name == deviceName)
      return device;
  }
  return nullptr;
}

std::string captureBackendDescription(
    const std::string& name, int backendId, int backendDevice) {
  if (backendDevice == DeviceCpu)
    return "";
  if (auto* device = findDeviceByName(name))
    return deviceDescriptionOrName(device);
  if (backendDevice == DeviceNpu)
    return "";
  ggml_backend_dev_t firstGpu = nullptr;
  ggml_backend_dev_t matched = findGpuDeviceForBackend(backendId, firstGpu);
  if (matched != nullptr)
    return deviceDescriptionOrName(matched);
  if (firstGpu != nullptr)
    return deviceDescriptionOrName(firstGpu);
  return "";
}

// HH:MM:SS.fff for Sortformer speaker-segment formatting
std::string formatSeconds(float seconds) {
  if (seconds < 0.0f)
    seconds = 0.0f;
  const int hours = static_cast<int>(seconds) / 3600;
  const int mins = (static_cast<int>(seconds) / 60) % 60;
  const float secs = seconds - (hours * 3600 + mins * 60);
  std::ostringstream os;
  os << std::setfill('0') << std::setw(2) << hours << ":" << std::setfill('0')
     << std::setw(2) << mins << ":" << std::fixed << std::setprecision(3)
     << std::setfill('0') << std::setw(6) << secs;
  return os.str();
}

template <typename Fn> int64_t measureMs(Fn&& fn) {
  const auto t0 = std::chrono::steady_clock::now();
  fn();
  const auto t1 = std::chrono::steady_clock::now();
  return std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
}

// ggml log routing note: the process-wide unbuffered forwarder
// (qvac::asrggml::forwardGgmlLog, see addon/GgmlLogForwarding.hpp) is
// installed once per process by the binding's createInstance() via
// installNativeLogForwarderOnce() -- it covers both engines, so this file's
// old line-buffered trampoline was deleted in the asr-ggml merge.

std::string formatSpeakerSegment(int speakerId, double startS, double endS) {
  std::ostringstream os;
  os << "Speaker " << speakerId << ": "
     << formatSeconds(static_cast<float>(startS)) << " - "
     << formatSeconds(static_cast<float>(endS));
  return os.str();
}

template <typename Segments>
std::string formatDiarizationSegments(const Segments& segments) {
  std::ostringstream os;
  bool first = true;
  for (const auto& s : segments) {
    if (!first)
      os << "\n";
    first = false;
    os << formatSpeakerSegment(s.speaker_id, s.start_s, s.end_s);
  }
  return os.str();
}

Transcript
makeDiarizationTranscript(const pkt::StreamingDiarizationSegment& seg) {
  Transcript t;
  if (seg.speaker_id >= 0)
    t.text = formatSpeakerSegment(seg.speaker_id, seg.start_s, seg.end_s);
  t.start = static_cast<float>(seg.start_s);
  t.end = static_cast<float>(seg.end_s);
  t.toAppend = true;
  t.speakerId = seg.speaker_id;
  t.isFinal = seg.is_final;
  t.chunkIndex = seg.chunk_index;
  return t;
}

Transcript makeAsrTranscript(const pkt::StreamingSegment& seg) {
  Transcript t;
  t.text = seg.text;
  t.start = static_cast<float>(seg.start_s);
  t.end = static_cast<float>(seg.end_s);
  t.toAppend = true;
  t.isEndOfTurn = seg.is_eou_boundary;
  t.startsWord = seg.starts_word;
  t.tokenIds = seg.token_ids;
  t.isFinal = seg.is_final;
  t.chunkIndex = seg.chunk_index;
  t.eotConfidence = seg.eot_confidence;
  t.encoderMs = seg.encoder_ms;
  t.decoderMs = seg.decode_ms;
  return t;
}

std::string joinTranscriptText(
    const std::vector<Transcript>& segments, const char* separator) {
  std::ostringstream os;
  for (size_t i = 0; i < segments.size(); ++i) {
    if (i > 0)
      os << separator;
    os << segments[i].text;
  }
  return os.str();
}

} // namespace

void ParakeetModel::validateConfig(const ParakeetConfig& cfg) {
  if (cfg.speakerAttribution) {
    if (cfg.speakerAttribution->modelPath.empty())
      throwInvalidConfig("speakerAttribution.modelPath is required");
    if (cfg.streaming)
      throwInvalidConfig(
          "speakerAttribution uses batch transcription, not streaming mode");
    if (cfg.speakerAttribution->minSegmentMs.value_or(0) < 0 ||
        cfg.speakerAttribution->padSegmentMs.value_or(0) < 0) {
      throwInvalidConfig("speakerAttribution durations must be non-negative");
    }
  }
  // The energy-VAD window and hangover and the long-form frame counts are
  // clamped inside speech-cpp, so only these need checking here.
  if (!std::isfinite(cfg.diarizationThreshold) ||
      cfg.diarizationThreshold > 1.0F) {
    throwInvalidConfig(
        "diarizationThreshold must be between 0 and 1 (negative keeps the "
        "default)");
  }
  if (cfg.prewarm && (!std::isfinite(cfg.prewarmAudioSeconds) ||
                      cfg.prewarmAudioSeconds <= 0.0F)) {
    throwInvalidConfig("prewarmAudioSeconds must be greater than 0");
  }
  if (!std::isfinite(cfg.streamingEnergyVadThresholdDb)) {
    throwInvalidConfig("streamingEnergyVadThresholdDb must be finite");
  }
  const pkt::CoremlOptions& coreml = cfg.coremlOptions;
  if (cfg.coreml != true &&
      coreml.generate == pkt::CoremlOptions::Generate::background) {
    throwInvalidConfig("coremlGenerate 'background' requires coreml: true");
  }
  if (cfg.coreml == false && coreml.use != pkt::CoremlOptions::Use::unset &&
      coreml.use != pkt::CoremlOptions::Use::off) {
    const bool require = coreml.use == pkt::CoremlOptions::Use::require;
    throwInvalidConfig(
        std::string("coreml: false conflicts with coremlUse '") +
        (require ? "require" : "auto") + "'");
  }
  if (coreml.strict_wait_ms.value_or(0) < 0) {
    throwInvalidConfig("coremlStrictWaitMs must be non-negative");
  }
  if (coreml.memory_budget_bytes.value_or(0) < 0) {
    throwInvalidConfig("coremlMemoryBudgetBytes must be non-negative");
  }
}

float ParakeetModel::resolveDiarizationThreshold(const ParakeetConfig& cfg) {
  if (cfg.diarizationThreshold >= 0.0F)
    return cfg.diarizationThreshold;
  return cfg.modelType == ModelType::NemotronDiarization
             ? ParakeetConfig::DEFAULT_NEMOTRON_DIARIZATION_THRESHOLD
             : ParakeetConfig::DEFAULT_DIARIZATION_THRESHOLD;
}

int ParakeetModel::resolveDiarizationMinSegmentMs(const ParakeetConfig& cfg) {
  if (cfg.diarizationMinSegmentMs >= 0)
    return cfg.diarizationMinSegmentMs;
  return cfg.modelType == ModelType::NemotronDiarization
             ? ParakeetConfig::DEFAULT_NEMOTRON_DIARIZATION_MIN_SEGMENT_MS
             : ParakeetConfig::DEFAULT_DIARIZATION_MIN_SEGMENT_MS;
}

pkt::EngineOptions ParakeetModel::buildEngineOptions(
    const ParakeetConfig& cfg, const fs::path& ggufPath) {
  pkt::EngineOptions eopts;
  eopts.model_gguf_path = ggufPath.string();
  // n_threads = 0 lets ggml pick hardware_concurrency; maxThreads is honoured
  // only when explicitly set non-zero.
  eopts.n_threads = cfg.maxThreads > 0 ? cfg.maxThreads : 0;
  eopts.n_gpu_layers = cfg.useGPU ? OFFLOAD_ALL_LAYERS_TO_GPU : 0;
  if (!cfg.backend.empty())
    eopts.backend = cfg.backend;
  eopts.verbose = false;
  eopts.language = cfg.language;
  eopts.backends_dir = resolveBackendsDir(cfg.backendsDir).string();
  // Empty -> leave $GGML_OPENCL_CACHE_DIR alone (Android-only, read once).
  eopts.opencl_cache_dir = cfg.openclCacheDir;
  eopts.prewarm = cfg.prewarm;
  eopts.prewarm_audio_seconds = cfg.prewarmAudioSeconds;
  eopts.long_form_window_frames = cfg.longFormWindowFrames;
  eopts.long_form_context_frames = cfg.longFormContextFrames;
  eopts.coreml = buildCoremlOptions(cfg);
  eopts.clean_mode = cfg.cleanMode;
  return eopts;
}

pkt::CoremlOptions
ParakeetModel::buildCoremlOptions(const ParakeetConfig& cfg) {
  // coreml: false is ggml only: Core ML off, nothing generated, and no cache
  // directory to write to. The other options were validated but are not
  // passed on: a memory budget would still make the engine run a fit.
  if (cfg.coreml == false) {
    pkt::CoremlOptions off;
    off.use = pkt::CoremlOptions::Use::off;
    off.generate = pkt::CoremlOptions::Generate::never;
    return off;
  }
  pkt::CoremlOptions coreml = cfg.coremlOptions;
  // An empty directory leaves cache_dir unset, so the engine still falls
  // back to QVAC_COREML_CACHE_DIR.
  if (!cfg.coremlCache.empty())
    coreml.cache_dir = cfg.coremlCache;
  // coreml: true is the only switch for generation: with it the engine builds
  // missing sidecars in the background unless coremlGenerate says never;
  // unset generates nothing, and prebuilt or cached sidecars are still used.
  if (cfg.coreml != true)
    coreml.generate = pkt::CoremlOptions::Generate::never;
  else if (coreml.generate == pkt::CoremlOptions::Generate::unset)
    coreml.generate = pkt::CoremlOptions::Generate::background;
  return coreml;
}

pkt::SortformerStreamingOptions ParakeetModel::buildSortformerStreamingOptions(
    const ParakeetConfig& cfg, int sampleRate) {
  pkt::SortformerStreamingOptions opts;
  opts.sample_rate = sampleRate;
  opts.chunk_ms = resolveStreamingChunkMs(cfg.modelType, cfg.streamingChunkMs);
  opts.history_ms = cfg.streamingHistoryMs > 0
                        ? cfg.streamingHistoryMs
                        : ParakeetConfig::DEFAULT_STREAMING_HISTORY_MS;
  opts.threshold = resolveDiarizationThreshold(cfg);
  opts.min_segment_ms = resolveDiarizationMinSegmentMs(cfg);
  opts.emit_partials = cfg.streamingEmitPartials;
  // AOSC (v2.1+ Sortformer only); parakeet-cpp ignores it on v1/v2 GGUFs.
  opts.spkcache_enable = cfg.streamingSpkCacheEnable;
  opts.spkcache_len = cfg.streamingSpkCacheLen;
  opts.fifo_len = cfg.streamingFifoLen;
  opts.chunk_left_context_ms = cfg.streamingChunkLeftContextMs;
  opts.chunk_right_context_ms = cfg.streamingChunkRightContextMs;
  opts.spkcache_update_period = cfg.streamingSpkCacheUpdatePeriod;
  return opts;
}

pkt::StreamingOptions ParakeetModel::buildAsrStreamingOptions(
    const ParakeetConfig& cfg, int sampleRate) {
  pkt::StreamingOptions opts;
  opts.sample_rate = sampleRate;
  opts.chunk_ms = resolveStreamingChunkMs(cfg.modelType, cfg.streamingChunkMs);
  if (cfg.streamingLeftContextMs > 0) {
    opts.left_context_ms = cfg.streamingLeftContextMs;
  }
  if (cfg.streamingRightLookaheadMs >= 0) {
    opts.right_lookahead_ms = cfg.streamingRightLookaheadMs;
  }
  opts.emit_partials = cfg.streamingEmitPartials;
  opts.enable_energy_vad = cfg.streamingEnergyVad;
  opts.energy_vad_threshold_db = cfg.streamingEnergyVadThresholdDb;
  opts.energy_vad_window_ms = cfg.streamingEnergyVadWindowMs;
  opts.energy_vad_hangover_ms = cfg.streamingEnergyVadHangoverMs;
  return opts;
}

pkt::DiarizationOptions
ParakeetModel::buildDiarizationOptions(const ParakeetConfig& cfg) {
  pkt::DiarizationOptions opts;
  opts.threshold = resolveDiarizationThreshold(cfg);
  opts.min_segment_ms = resolveDiarizationMinSegmentMs(cfg);
  return opts;
}

std::optional<VadEvent>
ParakeetModel::toVadEvent(const pkt::StreamEvent& event, VadSource source) {
  if (event.type != pkt::StreamEventType::VadStateChanged ||
      event.vad_state == pkt::VadState::Unknown) {
    return std::nullopt;
  }
  VadEvent out;
  out.speaking = event.vad_state == pkt::VadState::Speaking;
  out.score = event.vad_score;
  out.timestamp = event.timestamp_s;
  out.chunkIndex = event.chunk_index;
  out.speakerId = event.speaker_id;
  out.source = source;
  return out;
}

size_t ParakeetModel::energyVadFeedSliceSamples(
    bool enabled, int windowMs, int sampleRate) {
  if (!enabled)
    return 0;
  const int64_t samples = int64_t{std::max(windowMs, 1)} * sampleRate / 1000;
  return static_cast<size_t>(
      std::clamp<int64_t>(samples, 1, ENERGY_VAD_MAX_WINDOW_SAMPLES));
}

void ParakeetModel::feedInSlices(
    pkt::StreamSession& session, const float* samples, size_t count,
    size_t sliceSamples) {
  const size_t step = sliceSamples > 0 ? sliceSamples : count;
  for (size_t offset = 0; offset < count; offset += step) {
    const size_t n = std::min(step, count - offset);
    session.feed_pcm_f32(samples + offset, static_cast<int>(n));
  }
}

void ParakeetModel::forwardStreamEvent(
    const pkt::StreamEvent& event, VadSource source) {
  if (event.type == pkt::StreamEventType::EndOfTurn) {
    emitStreamingSegments(takePendingStreamingSegments());
    if (onEndOfTurn_)
      onEndOfTurn_(toEndOfTurnEvent(event));
    return;
  }
  if (!onVadEvent_)
    return;
  auto vad = toVadEvent(event, source);
  if (!vad)
    return;
  {
    std::lock_guard<std::mutex> lk(streaming_mutex_);
    if (lastVadSpeaking_ == vad->speaking)
      return;
    lastVadSpeaking_ = vad->speaking;
  }
  onVadEvent_(*vad);
}

ParakeetModel::ParakeetModel(const ParakeetConfig& config) : cfg_(config) {
  validateConfig(cfg_);
  if (cfg_.sampleRate != 0) {
    sample_rate_ = cfg_.sampleRate;
  }
}

ParakeetModel::~ParakeetModel() {
  try {
    unload();
  } catch (...) {
  }
}

void ParakeetModel::initializeBackend() {
  // Engine's constructor selects the ggml backend. ggml log routing is
  // process-wide and installed by the binding's createInstance()
  // (installNativeLogForwarderOnce), so there is nothing to do here.
}

std::filesystem::path ParakeetModel::writeBufferToTempFile() {
  if (gguf_buffer_.empty()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "ParakeetModel::load: no GGUF bytes received before load()");
  }

  // Per-process unique temp filename (std::tmpnam is racy/deprecated) so
  // multiple ParakeetModel instances in one process don't collide.
  const auto pid = static_cast<unsigned long>(std::random_device{}());
  const auto when = std::chrono::steady_clock::now().time_since_epoch().count();
  std::ostringstream name;
  name << "qvac-parakeet-" << pid << "-" << when << ".gguf";

  fs::path tmpDir;
  try {
    tmpDir = fs::temp_directory_path();
  } catch (...) {
    tmpDir = "/tmp";
  }
  fs::path out = tmpDir / name.str();

  std::ofstream f(out, std::ios::binary);
  if (!f) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        std::string("ParakeetModel::load: cannot open temp GGUF file ") +
            out.string());
  }
  f.write(
      reinterpret_cast<const char*>(gguf_buffer_.data()),
      static_cast<std::streamsize>(gguf_buffer_.size()));
  if (!f) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        std::string("ParakeetModel::load: failed writing GGUF to ") +
            out.string());
  }
  f.close();
  return out;
}

void ParakeetModel::cleanupTempFile() {
  if (!gguf_temp_path_.empty()) {
    std::error_code ec;
    fs::remove(gguf_temp_path_, ec);
    gguf_temp_path_.clear();
  }
}

std::filesystem::path ParakeetModel::resolveGgufPath() {
  // Prefer an existing cfg_.modelPath (skips the temp-file copy); otherwise
  // materialise streamed setWeightsForFile() bytes into a temp file.
  if (!cfg_.modelPath.empty() && fs::exists(cfg_.modelPath)) {
    return cfg_.modelPath;
  }
  if (gguf_completed_ && !gguf_buffer_.empty()) {
    gguf_temp_path_ = writeBufferToTempFile();
    return gguf_temp_path_;
  }
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      "ParakeetModel::load: no GGUF available "
      "(no setWeightsForFile() bytes and modelPath is missing or empty)");
}

void ParakeetModel::detectModelType() {
  if (!engine_)
    return;
  cfg_.modelType = modelTypeFromMetadata(engine_->model_type(), cfg_.modelType);
}

ModelType ParakeetModel::modelTypeFromMetadata(
    const std::string& detected, ModelType fallback) {
  if (detected == "ctc")
    return ModelType::CTC;
  if (detected == "tdt")
    return ModelType::TDT;
  if (detected == "eou")
    return ModelType::EOU;
  if (detected == "sortformer")
    return ModelType::SORTFORMER;
  if (detected == "nemotron-diarization")
    return ModelType::NemotronDiarization;
  if (detected == "rnnt")
    return ModelType::RNNT;
  if (detected == "nemotron")
    return ModelType::NEMOTRON;
  return fallback;
}

int ParakeetModel::resolveStreamingChunkMs(
    ModelType modelType, int configuredChunkMs) {
  if (configuredChunkMs > 0)
    return configuredChunkMs;
  // The engine selects the default for the specific TDT variant.
  if (modelType == ModelType::TDT)
    return pkt::StreamingOptions::automatic_chunk_ms;
  if (modelType == ModelType::NEMOTRON)
    return ParakeetConfig::DEFAULT_NEMOTRON_STREAMING_CHUNK_MS;
  if (modelType == ModelType::RNNT)
    return ParakeetConfig::DEFAULT_UNIFIED_STREAMING_CHUNK_MS;
  return ParakeetConfig::DEFAULT_STREAMING_CHUNK_MS;
}

void ParakeetModel::captureBackend() {
  if (!engine_)
    return;
  std::string message;
  {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    backend_device_ = static_cast<int>(engine_->backend_device());
    backend_name_ = engine_->backend_name();
    backend_id_ = backendIdFromName(backend_name_);
    if (backend_id_ == BackendHexagon)
      backend_device_ = DeviceNpu;
    backend_gpu_unsupported_ = engine_->gpu_unsupported() ? 1 : 0;
    backend_description_ =
        captureBackendDescription(backend_name_, backend_id_, backend_device_);
    encoder_backend_ = engine_->encoder_backend();
    encoder_on_coreml_ = engine_->encoder_on_coreml() ? 1 : 0;
    modelTypeName_ = engine_->model_type();
    supports_cache_aware_streaming_ = engine_->supports_cache_aware_streaming();

    message = std::string("Parakeet engine loaded; model_type=") +
              modelTypeName_ + " backend=" + backend_name_ + " (device=" +
              (backend_device_ == DeviceNpu   ? "NPU"
               : backend_device_ == DeviceGpu ? "GPU"
                                              : "CPU") +
              ", id=" + std::to_string(backend_id_) + ", gpu='" +
              backend_description_ + "', encoder=" + encoder_backend_ + ")";
  }
  QLOG(logger::Priority::INFO, message);
}

void ParakeetModel::warnOnGpuFallback() const {
  if ((cfg_.backend.empty() || cfg_.backend == "auto") && cfg_.useGPU &&
      backend_device_ != DeviceGpu && backend_device_ != DeviceNpu &&
      !backend_gpu_unsupported_) {
    QLOG(
        logger::Priority::WARNING,
        "Parakeet: useGPU=true was requested but the active backend is CPU. "
        "The platform's GPU backend either isn't compiled in or refused to "
        "initialise (e.g. missing OpenCL ICD, Adreno-tier policy, simulator "
        "without Metal). Falling back to CPU.");
  }
}

void ParakeetModel::openStreamingSessionOrThrow() {
  try {
    openStreamingSession();
  } catch (const std::exception& e) {
    QLOG(
        logger::Priority::ERROR,
        std::string("Failed to open streaming session: ") + e.what());
    throw;
  }
}

void ParakeetModel::warnOnSampleRateMismatch() const {
  // The engine's mel preprocessor is hardcoded to 16 kHz, so warn if the
  // caller asked for anything else.
  if (sample_rate_ != static_cast<int>(SAMPLE_RATE)) {
    QLOG(
        logger::Priority::WARNING,
        "Parakeet engine assumes 16 kHz audio; cfg.sampleRate=" +
            std::to_string(sample_rate_) +
            " will be ignored at the engine boundary");
  }
}

void ParakeetModel::load() {
  if (is_loaded_)
    return;

  QLOG(
      logger::Priority::INFO,
      "Loading Parakeet GGUF (modelType hint: " +
          std::to_string(static_cast<int>(cfg_.modelType)) + ")");

  modelLoadMs_ = measureMs([&] {
    const fs::path ggufPath = resolveGgufPath();
    const pkt::EngineOptions eopts = buildEngineOptions(cfg_, ggufPath);
    std::lock_guard<std::mutex> lk(engine_mutex_);
    auto engine = std::make_unique<pkt::Engine>(eopts);
    if (cfg_.speakerAttribution && !engine->is_transcription_model()) {
      throwInvalidConfig(
          "speakerAttribution requires a transcription model as its primary "
          "model");
    }
    auto attributionEngine = createAttributionEngine();
    engine_ = std::move(engine);
    attribution_engine_ = std::move(attributionEngine);
  });

  is_loaded_ = true;
  detectModelType();
  captureBackend();
  warnOnGpuFallback();

  if (cfg_.streaming) {
    openStreamingSessionOrThrow();
  }

  warnOnSampleRateMismatch();

  gguf_buffer_.clear();
  gguf_buffer_.shrink_to_fit();

  QLOG(
      logger::Priority::INFO,
      "Parakeet engine loaded in " + std::to_string(modelLoadMs_) + "ms");
}

void ParakeetModel::unload() {
  closeStreamingSession();
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine_.reset();
    attribution_engine_.reset();
  }
  is_loaded_ = false;
  is_warmed_up_ = false;
  cleanupTempFile();
}

void ParakeetModel::reload() {
  // Requires a persistent modelPath: unload() drops the in-memory GGUF
  // buffer, so a stream-only load has nothing to re-open.
  if (cfg_.modelPath.empty()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "ParakeetModel::reload requires a persistent modelPath; "
        "in-memory GGUF buffer is dropped on unload()");
  }
  unload();
  load();
}

void ParakeetModel::endOfStream() {
  stream_ended_ = true;
  if (!cfg_.streaming || streaming_finalized_)
    return;
  pkt::StreamSession* asr = nullptr;
  pkt::SortformerStreamSession* diar = nullptr;
  {
    std::lock_guard<std::mutex> lk(session_mutex_);
    asr = asr_session_.get();
    diar = diar_session_.get();
  }
  try {
    if (asr)
      asr->finalize();
    if (diar)
      diar->finalize();
  } catch (const std::exception& e) {
    QLOG(
        logger::Priority::WARNING,
        std::string("Streaming session finalize failed: ") + e.what());
  }
  streaming_finalized_ = true;

  // Surface segments emitted by finalize() so the trailing partial chunk
  // reaches the next process() return.
  emitStreamingSegments(takePendingStreamingSegments());
}

void ParakeetModel::reset() {
  output_.clear();
  streamingSegmentsDelivered_ = false;
  stream_ended_ = false;
  processed_time_ = 0.0f;
  jobEncoderCalls_ = 0;
  jobCoremlEncoderCalls_ = 0;
  jobTranscriptionCalls_ = 0;
  jobCoremlDecoderCalls_ = 0;
  jobEncoderBackend_.clear();
  jobDiarizerBackend_.clear();
  jobCoremlPending_ = false;
  cancelGeneration_.store(0, std::memory_order_relaxed);
  activeGeneration_.store(0, std::memory_order_relaxed);
}

void ParakeetModel::warmup() {
  if (is_warmed_up_ || !is_loaded_)
    return;
  Input silence(static_cast<size_t>(SAMPLE_RATE), 0.0f);
  try {
    runAsrProcess(silence);
  } catch (...) {
  }
  output_.clear();
  is_warmed_up_ = true;
}

void ParakeetModel::throwIfCancelled() const {
  const auto active = activeGeneration_.load(std::memory_order_relaxed);
  const auto cancel = cancelGeneration_.load(std::memory_order_relaxed);
  if (active != 0 && cancel >= active) {
    // The framework has no OperationCanceled code, so raise InternalError
    // with ERR_JOB_CANCELLED text that isCancellationError() recognises.
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError, ERR_JOB_CANCELLED);
  }
}

bool ParakeetModel::isCancellationError(const std::exception& e) {
  const std::string what = e.what();
  return what.find(ERR_JOB_CANCELLED) != std::string::npos;
}

void ParakeetModel::cancel() const {
  const auto active = activeGeneration_.load(std::memory_order_relaxed);
  cancelGeneration_.store(active, std::memory_order_relaxed);
  // Stop an in-flight offline transcribe_samples() at the engine's next
  // check (between long-form encoder windows); process() then reports the
  // cancellation from the generation stored above. Every engine call resets
  // the flag on entry. try_lock: the mutex is only held for long by
  // load()/unload(), when there is no call to cancel.
  {
    std::unique_lock<std::mutex> lk(engine_mutex_, std::try_to_lock);
    if (lk.owns_lock() && engine_) {
      engine_->cancel();
      if (attribution_engine_)
        attribution_engine_->cancel();
    }
  }
  // cancel() runs on the caller's thread while the processing thread may be
  // closing and reopening the session between runs
  // (reopenStreamingSession) or unloading. Cancel under session_mutex_:
  // closeStreamingSession() takes the session out under the same mutex
  // before destroying it, so a session can never be destroyed while
  // cancel() is still calling into it. A snapshot of the raw pointers taken
  // under the lock and used after releasing it would not hold the session
  // alive. The sessions' own cancel() only sets a flag, is safe from any
  // thread and does not block, so the lock is held briefly.
  std::lock_guard<std::mutex> lk(session_mutex_);
#ifdef QVAC_ASR_GGML_TESTING
  if ((asr_session_ || diar_session_) && sessionCancelHookForTesting_)
    sessionCancelHookForTesting_();
#endif
  if (asr_session_) {
    try {
      asr_session_->cancel();
    } catch (...) {
    }
  }
  if (diar_session_) {
    try {
      diar_session_->cancel();
    } catch (...) {
    }
  }
}

void ParakeetModel::set_weights_for_file(
    const std::string& filename, std::span<const uint8_t> contents,
    bool completed) {
  // Only a single GGUF is accepted; other extensions are rejected.
  const std::string lower = [&] {
    std::string s = filename;
    std::transform(s.begin(), s.end(), s.begin(), ::tolower);
    return s;
  }();
  const bool isGguf =
      lower.size() >= 5 && lower.compare(lower.size() - 5, 5, ".gguf") == 0;
  if (!isGguf) {
    QLOG(
        logger::Priority::WARNING,
        "Parakeet ggml backend ignores non-GGUF weight file '" + filename +
            "'");
    if (completed)
      gguf_completed_ = true;
    return;
  }

  if (gguf_filename_.empty()) {
    gguf_filename_ = filename;
  }

  if (!contents.empty()) {
    gguf_buffer_.insert(gguf_buffer_.end(), contents.begin(), contents.end());
  }
  if (completed)
    gguf_completed_ = true;
}

void ParakeetModel::set_weights_for_file(
    const std::string& filename,
    std::unique_ptr<std::basic_streambuf<char>> streambuf) {
  if (!streambuf)
    return;
  // Drain via sgetn in fixed chunks (not all streambufs support seekg/tellg).
  std::vector<uint8_t> buf;
  std::array<char, 64 * 1024> tmp{};
  while (true) {
    const std::streamsize got =
        streambuf->sgetn(tmp.data(), static_cast<std::streamsize>(tmp.size()));
    if (got <= 0)
      break;
    buf.insert(
        buf.end(),
        reinterpret_cast<const uint8_t*>(tmp.data()),
        reinterpret_cast<const uint8_t*>(tmp.data()) + got);
    if (got < static_cast<std::streamsize>(tmp.size()))
      break;
  }
  set_weights_for_file(
      filename,
      std::span<const uint8_t>(buf.data(), buf.size()),
      /*completed=*/true);
}

void ParakeetModel::setWeightsForFile(
    const std::string& filename,
    std::unique_ptr<std::basic_streambuf<char>>&& streambuf) {
  set_weights_for_file(filename, std::move(streambuf));
}

std::vector<float> ParakeetModel::preprocessAudioData(
    const std::vector<uint8_t>& audioData, const std::string& audioFormat) {
  if (audioFormat != "s16le") {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "ParakeetModel::preprocessAudioData: only s16le PCM is supported");
  }
  return qvac::asrggml::decodeS16lePcm(audioData);
}

std::string
ParakeetModel::runAsrProcess(const Input& input, Transcript* details) {
  if (input.empty())
    return ERR_AUDIO_SHORT;

  pkt::Engine* engine = nullptr;
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine = engine_.get();
  }
  if (!engine)
    return ERR_MODEL_NOT_LOADED;

  pkt::EngineResult result = engine->transcribe_samples(
      input.data(), static_cast<int>(input.size()), sample_rate_);
  recordTranscriptionResult(result);
  if (details) {
    details->tokenIds = std::move(result.token_ids);
  }

  if (result.text.empty())
    return ERR_NO_SPEECH;
  return result.text;
}

Transcript
ParakeetModel::toStreamingTranscript(const pkt::StreamingSegment& segment) {
  return makeAsrTranscript(segment);
}

Transcript ParakeetModel::toStreamingDiarizationTranscript(
    const pkt::StreamingDiarizationSegment& segment) {
  return makeDiarizationTranscript(segment);
}

EndOfTurnEvent ParakeetModel::toEndOfTurnEvent(const pkt::StreamEvent& event) {
  return {event.timestamp_s, event.chunk_index, event.eot_confidence};
}

pkt::AttributedTranscriptionOptions
ParakeetModel::buildAttributionOptions(const ParakeetConfig& config) {
  pkt::AttributedTranscriptionOptions options;
  if (config.diarizationThreshold >= 0)
    options.diarization.threshold = config.diarizationThreshold;
  if (config.diarizationMinSegmentMs >= 0)
    options.diarization.min_segment_ms = config.diarizationMinSegmentMs;
  if (config.speakerAttribution) {
    const auto& attribution = *config.speakerAttribution;
    if (attribution.mergeSameSpeaker)
      options.merge_same_speaker = *attribution.mergeSameSpeaker;
    if (attribution.minSegmentMs)
      options.min_segment_ms = *attribution.minSegmentMs;
    if (attribution.padSegmentMs)
      options.pad_segment_ms = *attribution.padSegmentMs;
  }
  return options;
}

pkt::EngineOptions ParakeetModel::buildAttributionEngineOptions(
    const ParakeetConfig& cfg, const std::filesystem::path& diarizerPath) {
  pkt::EngineOptions options = buildEngineOptions(cfg, diarizerPath);
  options.clean_mode = false;
  return options;
}

std::unique_ptr<pkt::Engine> ParakeetModel::createAttributionEngine() const {
  if (!cfg_.speakerAttribution)
    return nullptr;
  const auto options =
      buildAttributionEngineOptions(cfg_, cfg_.speakerAttribution->modelPath);
  auto engine = std::make_unique<pkt::Engine>(options);
  if (!engine->is_diarization_model()) {
    throwInvalidConfig(
        "speakerAttribution.modelPath must identify a diarization model");
  }
  return engine;
}

ParakeetModel::Output ParakeetModel::toAttributedTranscripts(
    const pkt::AttributedTranscriptionResult& result, float offset) {
  Output transcripts;
  transcripts.reserve(result.segments.size());
  for (const auto& segment : result.segments) {
    Transcript transcript;
    transcript.text = segment.text;
    transcript.speakerId = segment.speaker_id;
    transcript.start = offset + static_cast<float>(segment.start_s);
    transcript.end = offset + static_cast<float>(segment.end_s);
    transcript.toAppend = true;
    transcript.isFinal = true;
    transcripts.push_back(std::move(transcript));
  }
  return transcripts;
}

ParakeetModel::Output
ParakeetModel::runAttributedProcess(const Input& input, float offset) {
  pkt::Engine* asr = nullptr;
  pkt::Engine* diarizer = nullptr;
  {
    std::lock_guard<std::mutex> lock(engine_mutex_);
    asr = engine_.get();
    diarizer = attribution_engine_.get();
  }
  if (!asr || !diarizer)
    throwInvalidConfig("Speaker-attributed engines are not loaded");
  const auto options = buildAttributionOptions(cfg_);
  AttributedTranscription transcription(
      input,
      sample_rate_,
      options,
      [&] {
        auto result = diarizer->diarize_samples(
            input.data(),
            static_cast<int>(input.size()),
            sample_rate_,
            options.diarization);
        recordDiarizerBackend(result);
        return result;
      },
      [&](std::span<const float> slice) {
        auto result = asr->transcribe_samples(
            slice.data(), static_cast<int>(slice.size()), sample_rate_);
        recordTranscriptionResult(result);
        ++totalTranscriptions_;
        return std::move(result.text);
      },
      [this] { throwIfCancelled(); });
  return toAttributedTranscripts(transcription.run(), offset);
}

void ParakeetModel::recordTranscriptionResult(const pkt::EngineResult& result) {
  segmentPlanMs_ += result.segment_plan_ms;
  assembleMs_ += result.assemble_ms;
  encoderMs_ += static_cast<int64_t>(result.encoder_ms);
  decoderMs_ += static_cast<int64_t>(result.decode_ms);
  melSpecMs_ += static_cast<int64_t>(result.preprocess_ms);
  totalEncodedFrames_ += result.encoder_frames;
  totalTokens_ += static_cast<int64_t>(result.token_ids.size());
  ++jobEncoderCalls_;
  if (result.encoder_used_coreml)
    ++jobCoremlEncoderCalls_;
  ++jobTranscriptionCalls_;
  if (result.decoder_used_coreml)
    ++jobCoremlDecoderCalls_;
  foldBackendLabel(jobEncoderBackend_, result.encoder_backend);
  jobCoremlPending_ = jobCoremlPending_ || result.coreml_pending;
}

void ParakeetModel::recordDiarizationResult(
    const pkt::DiarizationResult& result) {
  // Same per-stage mapping as recordTranscriptionResult.
  melSpecMs_ += static_cast<int64_t>(result.preprocess_ms);
  encoderMs_ += static_cast<int64_t>(result.encoder_ms);
  decoderMs_ += static_cast<int64_t>(result.decode_ms);
  totalEncodedFrames_ += result.n_frames;
  ++jobEncoderCalls_;
  if (result.encoder_used_coreml)
    ++jobCoremlEncoderCalls_;
  recordDiarizerBackend(result);
}

void ParakeetModel::recordDiarizerBackend(
    const pkt::DiarizationResult& result) {
  foldBackendLabel(jobDiarizerBackend_, result.encoder_backend);
  jobCoremlPending_ = jobCoremlPending_ || result.coreml_pending;
}

void ParakeetModel::foldBackendLabel(
    std::string& job, const std::string& call) {
  if (job.empty())
    job = call;
  else if (job != call)
    job = "mixed";
}

std::optional<ParakeetModel::CoremlReport> ParakeetModel::coremlStatus() const {
  // try_lock: load() holds the mutex for the whole engine construction,
  // which can wait for Core ML (coreml.wait "construct"); a status query
  // must not block behind it.
  std::unique_lock<std::mutex> lock(engine_mutex_, std::try_to_lock);
  if (!lock.owns_lock() || !engine_)
    return std::nullopt;
  CoremlReport report;
  report.model = engine_->coreml_status_json();
  if (attribution_engine_)
    report.speakerAttribution = attribution_engine_->coreml_status_json();
  return report;
}

namespace {
[[noreturn]] void throwCoremlPrewarmStopped() {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InternalError,
      "coremlPrewarm: stopped because the model was unloaded");
}
} // namespace

ParakeetModel::CoremlReport
ParakeetModel::coremlPrewarm(pkt::CoremlOptions::Prewarm scope, bool wait) {
  pkt::Engine* engine = nullptr;
  pkt::Engine* diarizer = nullptr;
  {
    std::lock_guard<std::mutex> lock(engine_mutex_);
    engine = engine_.get();
    diarizer = attribution_engine_.get();
  }
  if (engine == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "coremlPrewarm: the Parakeet engine is not loaded");
  }
  {
    std::lock_guard<std::mutex> lock(prewarm_mutex_);
    if (prewarms_stopped_)
      throwCoremlPrewarmStopped();
    prewarm_engine_ = engine;
    prewarm_diarizer_ = diarizer;
    ++prewarms_in_flight_;
  }
  // Called outside the mutex, so cancel() and stopCoremlPrewarms() can still
  // reach the engines and interrupt a waiting prewarm. The caller keeps this
  // model (and so the engines) alive until the call returns.
  CoremlReport report;
  try {
    report.model = engine->coreml_prewarm(scope, wait);
    if (diarizer != nullptr)
      report.speakerAttribution = diarizer->coreml_prewarm(scope, wait);
  } catch (...) {
    finishCoremlPrewarm();
    throw;
  }
  if (finishCoremlPrewarm())
    throwCoremlPrewarmStopped();
  return report;
}

bool ParakeetModel::finishCoremlPrewarm() {
  std::lock_guard<std::mutex> lock(prewarm_mutex_);
  --prewarms_in_flight_;
  return prewarms_stopped_;
}

void ParakeetModel::stopCoremlPrewarms() {
  std::lock_guard<std::mutex> lock(prewarm_mutex_);
  prewarms_stopped_ = true;
  // The engines stay alive while a prewarm is in flight, and their cancel()
  // only sets a flag that the prewarm's wait polls.
  if (prewarms_in_flight_ == 0)
    return;
  prewarm_engine_->cancel();
  if (prewarm_diarizer_ != nullptr)
    prewarm_diarizer_->cancel();
}

std::string ParakeetModel::runSortformerProcess(
    const Input& input, std::vector<SpeakerSegment>& segmentsOut,
    std::optional<SpeakerProbabilities>* probabilities) {
  if (input.empty())
    return ERR_AUDIO_SHORT;

  pkt::Engine* engine = nullptr;
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine = engine_.get();
  }
  if (!engine)
    return ERR_MODEL_NOT_LOADED;

  const pkt::DiarizationOptions dopts = buildDiarizationOptions(cfg_);
  pkt::DiarizationResult diar = engine->diarize_samples(
      input.data(), static_cast<int>(input.size()), sample_rate_, dopts);
  recordDiarizationResult(diar);

  if (probabilities) {
    probabilities->emplace(
        SpeakerProbabilities{
            std::move(diar.speaker_probs),
            diar.n_frames,
            diar.num_spks,
            diar.frame_stride_s});
  }
  if (diar.segments.empty())
    return ERR_NO_SPEAKERS;

  segmentsOut.reserve(diar.segments.size());
  for (const auto& seg : diar.segments) {
    SpeakerSegment out;
    out.speakerId = seg.speaker_id;
    out.start = static_cast<float>(seg.start_s);
    out.end = static_cast<float>(seg.end_s);
    segmentsOut.push_back(out);
  }
  return formatDiarizationSegments(diar.segments);
}

std::unique_ptr<pkt::StreamSession> ParakeetModel::createDuplexAsrSession(
    const pkt::StreamingOptions& opts, pkt::StreamingCallback onSegment) {
  pkt::Engine* engine = nullptr;
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine = engine_.get();
  }
  if (!engine) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "ParakeetModel::createDuplexAsrSession: engine not loaded");
  }
  return engine->stream_start(opts, std::move(onSegment));
}

std::unique_ptr<pkt::SortformerStreamSession>
ParakeetModel::createDuplexDiarizationSession(
    const pkt::SortformerStreamingOptions& opts,
    pkt::SortformerSegmentCallback onSegment) {
  pkt::Engine* engine = nullptr;
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine = engine_.get();
  }
  if (!engine) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "ParakeetModel::createDuplexDiarizationSession: engine not loaded");
  }
  return engine->diarize_start(opts, std::move(onSegment));
}

void ParakeetModel::openStreamingSession() {
  pkt::Engine* engine = nullptr;
  {
    std::lock_guard<std::mutex> lk(engine_mutex_);
    engine = engine_.get();
  }
  if (!engine) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "ParakeetModel::openStreamingSession: engine not loaded");
  }

  streaming_audio_seconds_ = 0.0;
  streaming_finalized_ = false;
  {
    std::lock_guard<std::mutex> lk(streaming_mutex_);
    pending_streaming_segments_.clear();
    nextStreamingSegmentId_ = 0;
    lastVadSpeaking_.reset();
  }

  if (isDiarization()) {
    openSortformerStreamingSession(*engine);
  } else {
    openAsrStreamingSession(*engine);
  }
}

void ParakeetModel::openSortformerStreamingSession(pkt::Engine& engine) {
  pkt::SortformerStreamingOptions opts =
      buildSortformerStreamingOptions(cfg_, sample_rate_);
  if (cfg_.streamingSpeakerVad) {
    opts.on_event = [this](const pkt::StreamEvent& event) {
      forwardStreamEvent(event, VadSource::Sortformer);
    };
  }
  auto session = engine.diarize_start(
      opts, [this](const pkt::StreamingDiarizationSegment& seg) {
        // Negative speaker_id is the synthetic finalize terminator.
        if (seg.speaker_id < 0 && !seg.is_final)
          return;
        pushPendingSegment(makeDiarizationTranscript(seg));
      });
  std::lock_guard<std::mutex> lk(session_mutex_);
  diar_session_ = std::move(session);
}

void ParakeetModel::openAsrStreamingSession(pkt::Engine& engine) {
  if (cfg_.streamingHistoryMs > 0) {
    QLOG(
        logger::Priority::WARNING,
        "streamingHistoryMs is Sortformer-only and is ignored for ASR "
        "streaming sessions");
  }
  pkt::StreamingOptions opts = buildAsrStreamingOptions(cfg_, sample_rate_);
  // speech-cpp only runs the energy detector when on_event is set.
  opts.on_event = [this](const pkt::StreamEvent& event) {
    forwardStreamEvent(event, VadSource::Energy);
  };
  auto session =
      engine.stream_start(opts, [this](const pkt::StreamingSegment& seg) {
        if (seg.text.empty() && !seg.is_eou_boundary && !seg.is_final)
          return;
        pushPendingSegment(makeAsrTranscript(seg));
      });
  std::lock_guard<std::mutex> lk(session_mutex_);
  asr_session_ = std::move(session);
}

void ParakeetModel::pushPendingSegment(Transcript segment) {
  std::lock_guard<std::mutex> lk(streaming_mutex_);
  segment.id = nextStreamingSegmentId_++;
  pending_streaming_segments_.push_back(std::move(segment));
}

std::vector<Transcript> ParakeetModel::takePendingStreamingSegments() {
  std::vector<Transcript> drained;
  std::lock_guard<std::mutex> lk(streaming_mutex_);
  drained.swap(pending_streaming_segments_);
  return drained;
}

void ParakeetModel::emitStreamingSegments(
    const std::vector<Transcript>& segments) {
  for (const auto& seg : segments) {
    emitStreamingTranscript(seg);
  }
}

void ParakeetModel::emitStreamingTranscript(const Transcript& segment) {
  output_.push_back(segment);
  if (onStreamingSegment_) {
    onStreamingSegment_(segment);
    streamingSegmentsDelivered_ = true;
  }
  if (on_segment_)
    on_segment_(segment);
  ++totalTranscriptions_;
}

void ParakeetModel::closeStreamingSession() {
  // Take ownership of the sessions under session_mutex_ so a concurrent
  // cancel() can't see a half-destroyed session, then destroy outside it.
  std::unique_ptr<pkt::StreamSession> asrToDestroy;
  std::unique_ptr<pkt::SortformerStreamSession> diarToDestroy;
  {
    std::lock_guard<std::mutex> lk(session_mutex_);
    asrToDestroy = std::move(asr_session_);
    diarToDestroy = std::move(diar_session_);
  }
  if (asrToDestroy) {
    try {
      asrToDestroy->cancel();
    } catch (...) {
    }
  }
  if (diarToDestroy) {
    try {
      diarToDestroy->cancel();
    } catch (...) {
    }
  }
  asrToDestroy.reset();
  diarToDestroy.reset();
  {
    std::lock_guard<std::mutex> lk(streaming_mutex_);
    pending_streaming_segments_.clear();
  }
  streaming_audio_seconds_ = 0.0;
  streaming_finalized_ = false;
}

int64_t ParakeetModel::feedStreamingChunk(const Input& input) {
  // Feed the batch then finalize so flush_remainder() drains the trailing
  // right_lookahead window (otherwise the terminal <EOU> never surfaces).
  // A finalize() failure is a failed decode of the final window: it
  // propagates so process() fails the run instead of completing it with
  // partial output.
  return measureMs([&] {
    if (isDiarization()) {
      if (diar_session_) {
        diar_session_->feed_pcm_f32(
            input.data(), static_cast<int>(input.size()));
        runStreamingFinalizeHookForTesting();
        diar_session_->finalize();
        aoscActive_ = diar_session_->aosc_active() ? 1 : 0;
      }
    } else {
      if (asr_session_) {
        feedInSlices(
            *asr_session_,
            input.data(),
            input.size(),
            energyVadFeedSliceSamples(
                cfg_.streamingEnergyVad,
                cfg_.streamingEnergyVadWindowMs,
                sample_rate_));
        runStreamingFinalizeHookForTesting();
        asr_session_->finalize();
      }
    }
  });
}

void ParakeetModel::runStreamingFinalizeHookForTesting() {
#ifdef QVAC_ASR_GGML_TESTING
  if (streamingFinalizeHookForTesting_)
    streamingFinalizeHookForTesting_();
#endif
}

void ParakeetModel::reopenStreamingSession() {
  // Each framework-path run() is an independent utterance, so the finalized
  // session is closed and reopened. This WIPES engine-side cross-chunk state
  // (Sortformer speaker history, EOU window); "preserves state across
  // appends" holds only within a single run(). Use runStreaming() for a
  // long-lived session.
  closeStreamingSession();
  try {
    openStreamingSession();
  } catch (const std::exception& e) {
    QLOG(
        logger::Priority::WARNING,
        std::string("Failed to reopen streaming session: ") + e.what());
  }
}

std::string ParakeetModel::runStreamingProcess(const Input& input) {
  if (input.empty())
    return ERR_AUDIO_SHORT;
  if (streaming_finalized_) {
    QLOG(
        logger::Priority::WARNING,
        "process() called after streaming session was finalized; ignoring");
    return std::string();
  }

  // Each framework-path run() is one utterance on a session it finalizes.
  // Whatever way the run leaves (a transcript, no speech, or a failed
  // decode), the next run needs a fresh session: a finalized or failed one
  // cannot take more audio.
  struct ReopenOnExit {
    ParakeetModel& model;
    ~ReopenOnExit() {
      try {
        model.reopenStreamingSession();
      } catch (...) {
        // Never throw from unwinding; the next run reports a missing session.
      }
    }
  } reopenOnExit{*this};

  encoderMs_ += feedStreamingChunk(input);
  streaming_audio_seconds_ +=
      static_cast<double>(input.size()) / static_cast<double>(sample_rate_);

  std::vector<Transcript> drained = takePendingStreamingSegments();
  emitStreamingSegments(drained);
  if (output_.empty()) {
    return isDiarization() ? ERR_NO_SPEAKERS : ERR_NO_SPEECH;
  }

  // Diarization segments are pre-formatted ("Speaker N: ..."); join with
  // newlines so the JS parser keeps working. ASR joins with spaces.
  const char* separator = isDiarization() ? "\n" : " ";
  return joinTranscriptText(output_, separator);
}

void ParakeetModel::process(const Input& input) { processInput(input, false); }

void ParakeetModel::processInput(
    const Input& input, bool includeSpeakerProbabilities) {
  throwIfCancelled();
  if (includeSpeakerProbabilities &&
      (!isDiarization() || cfg_.streaming || cfg_.speakerAttribution)) {
    throwInvalidConfig(
        "includeSpeakerProbabilities requires standalone batch diarization");
  }

  if (input.empty()) {
    QLOG(logger::Priority::WARNING, "Empty audio input received");
    return;
  }

  ++processCalls_;
  totalSamples_ += static_cast<int64_t>(input.size());

  const float startTime = processed_time_;
  const float duration =
      static_cast<float>(input.size()) / static_cast<float>(SAMPLE_RATE);

  std::string text;
  std::vector<SpeakerSegment> speakerSegments;
  Transcript transcript;
  Output attributedSegments;
  bool attributed = false;
  bool streamed = false;
  const int64_t wall = measureMs([&] {
    if (!is_loaded_) {
      text = ERR_MODEL_NOT_LOADED;
      return;
    }
    try {
      throwIfCancelled();
#ifdef QVAC_ASR_GGML_TESTING
      if (inferenceHookForTesting_)
        inferenceHookForTesting_();
#endif
      const bool hasSession =
          (isDiarization() ? diar_session_ != nullptr
                           : asr_session_ != nullptr);
      if (cfg_.speakerAttribution) {
        attributedSegments = runAttributedProcess(input, startTime);
        attributed = true;
      } else if (cfg_.streaming && hasSession) {
        // runStreamingProcess already pushes per-segment Transcripts, so
        // skip the single-Transcript push below.
        text = runStreamingProcess(input);
        streamed = true;
      } else if (isDiarization()) {
        text = runSortformerProcess(
            input,
            speakerSegments,
            includeSpeakerProbabilities ? &transcript.speakerProbabilities
                                        : nullptr);
      } else {
        text = runAsrProcess(input, &transcript);
      }
      throwIfCancelled();
    } catch (const std::exception& e) {
      // Cancellation and engine failures both leave through the scheduler,
      // which reports them on the job's error channel. A failed decode must
      // fail the request: reported as a transcript, it would complete it
      // with a placeholder as if the audio had been transcribed.
      if (isCancellationError(e) || cfg_.speakerAttribution ||
          dynamic_cast<const qvac_errors::StatusError*>(&e) != nullptr)
        throw;
      throw errors::parakeet::makeStatus(
          errors::parakeet::Code::InferenceFailed,
          std::string("Inference error: ") + e.what());
    }
  });
  totalWallMs_ += wall;
  processed_time_ += duration;

  if (attributed) {
    for (auto& transcript : attributedSegments) {
      if (on_segment_)
        on_segment_(transcript);
      output_.push_back(std::move(transcript));
    }
    return;
  }

  if (streamed) {
    // On a silence sentinel the streaming drain emitted nothing, so push a
    // single "no speech" placeholder to keep one Output per process().
    if (text.empty() || isSentinel(text)) {
      Transcript transcript;
      transcript.text = text.empty() ? ERR_NO_SPEECH : text;
      transcript.start = startTime;
      transcript.end = startTime + duration;
      transcript.toAppend = true;
      emitStreamingTranscript(transcript);
    }
    return;
  }

  transcript.text = text;
  transcript.start = startTime;
  transcript.end = startTime + duration;
  transcript.toAppend = true;
  transcript.speakerSegments = std::move(speakerSegments);

  output_.push_back(transcript);
  ++totalTranscriptions_;

  if (on_segment_)
    on_segment_(transcript);
}

ParakeetModel::Output ParakeetModel::process(
    const Input& input, std::function<void(const Output&)> callback) {
  process(input);
  Output result = std::move(output_);
  output_.clear();
  if (callback)
    callback(result);
  return result;
}

std::any ParakeetModel::process(const std::any& input) {
  AnyInput modelInput;
  if (const auto* anyInput = std::any_cast<AnyInput>(&input)) {
    modelInput = *anyInput;
  } else if (const auto* inputVector = std::any_cast<Input>(&input)) {
    modelInput.input = *inputVector;
  } else {
    throw std::invalid_argument(
        std::string("Invalid input type for ParakeetModel::process: ") +
        input.type().name());
  }

  const auto generation =
      nextGeneration_.fetch_add(1, std::memory_order_relaxed);
  reset();
  activeGeneration_.store(generation, std::memory_order_relaxed);
  try {
    processInput(modelInput.input, modelInput.includeSpeakerProbabilities);
  } catch (...) {
    activeGeneration_.store(0, std::memory_order_relaxed);
    throw;
  }
  activeGeneration_.store(0, std::memory_order_relaxed);

  Output result = std::move(output_);
  output_.clear();
  if (streamingSegmentsDelivered_)
    return Output{};
  return result;
}

std::string ParakeetModel::getName() const { return "qvac-parakeet (ggml)"; }

RuntimeStats ParakeetModel::runtimeStats() const {
  RuntimeStats stats;
  stats.emplace_back("processCalls", static_cast<int64_t>(processCalls_));
  stats.emplace_back("totalSamples", static_cast<int64_t>(totalSamples_));
  stats.emplace_back("totalTokens", static_cast<int64_t>(totalTokens_));
  stats.emplace_back(
      "totalTranscriptions", static_cast<int64_t>(totalTranscriptions_));
  stats.emplace_back("totalWallMs", static_cast<int64_t>(totalWallMs_));
  // Legacy alias of totalWallMs; addon-cpp output handlers expect this key.
  stats.emplace_back("totalTime", static_cast<int64_t>(totalWallMs_));
  stats.emplace_back("modelLoadMs", static_cast<int64_t>(modelLoadMs_));
  stats.emplace_back("encoderMs", static_cast<int64_t>(encoderMs_));
  stats.emplace_back("decoderMs", static_cast<int64_t>(decoderMs_));
  stats.emplace_back("segmentPlanMs", segmentPlanMs_);
  stats.emplace_back("assembleMs", assembleMs_);
  stats.emplace_back("melSpecMs", static_cast<int64_t>(melSpecMs_));
  stats.emplace_back(
      "totalEncodedFrames", static_cast<int64_t>(totalEncodedFrames_));

  // Active backend captured at load(): backendDevice is the device class
  // (0 = CPU, 1 = GPU); backendId identifies the GPU backend family.
  {
    std::lock_guard<std::mutex> lock(backend_mutex_);
    stats.emplace_back("backendDevice", static_cast<int64_t>(backend_device_));
    stats.emplace_back("backendId", static_cast<int64_t>(backend_id_));
    stats.emplace_back(
        "gpuUnsupported", static_cast<int64_t>(backend_gpu_unsupported_));
    stats.emplace_back(
        "encoderOnCoreml", static_cast<int64_t>(encoder_on_coreml_));
  }
  if (jobEncoderCalls_ > 0) {
    stats.emplace_back(
        "encoderUsedCoreml",
        static_cast<int64_t>(
            jobCoremlEncoderCalls_ == jobEncoderCalls_ ? 1 : 0));
  }
  if (jobTranscriptionCalls_ > 0) {
    stats.emplace_back(
        "decoderUsedCoreml",
        static_cast<int64_t>(
            jobCoremlDecoderCalls_ == jobTranscriptionCalls_ ? 1 : 0));
  }
  // Per-job backend labels: "ggml", a Core ML label ("coreml-ane",
  // "coreml-all", ...) or "mixed", present once a call of that kind ran.
  if (!jobEncoderBackend_.empty())
    stats.emplace_back("encoderBackend", jobEncoderBackend_);
  if (!jobDiarizerBackend_.empty())
    stats.emplace_back("diarizerBackend", jobDiarizerBackend_);
  if (!jobEncoderBackend_.empty() || !jobDiarizerBackend_.empty()) {
    stats.emplace_back(
        "coremlPending", static_cast<int64_t>(jobCoremlPending_ ? 1 : 0));
  }
  if (isDiarization()) {
    stats.emplace_back("aoscActive", aoscActive_);
  }

  // audioDurationMs derived from samples / sample_rate
  const double sr = sample_rate_ > 0 ? static_cast<double>(sample_rate_)
                                     : static_cast<double>(SAMPLE_RATE);
  stats.emplace_back(
      "audioDurationMs",
      static_cast<int64_t>(static_cast<double>(totalSamples_) / sr * 1000.0));
  return stats;
}

} // namespace qvac::asrggml::parakeet
