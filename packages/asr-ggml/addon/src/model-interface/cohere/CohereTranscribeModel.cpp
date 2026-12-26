#include "model-interface/cohere/CohereTranscribeModel.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <filesystem>
#include <stdexcept>
#include <string_view>
#include <utility>

#include <ggml-backend.h>
#include <ggml.h>
#include <llama-cpp.h>
#include <llama.h>
#include <mtmd/mtmd-helper.h>
#include <mtmd/mtmd.h>

#include "addon/AsrErrors.hpp"
#include "addon/GgmlLogForwarding.hpp"
#include "inference-addon-cpp/Errors.hpp"
#include "model-interface/BackendIdentity.hpp"
#include "model-interface/ModuleBackendsDir.hpp"

namespace qvac::asrggml::cohere {

namespace {

namespace general_error = qvac_errors::general_error;
using errors::parakeet::Code;
using errors::parakeet::makeStatus;
using Clock = std::chrono::steady_clock;

constexpr double MS_PER_SECOND = 1000.0;
constexpr std::string_view ARCHITECTURE = "cohere_asr_v2";
constexpr std::string_view AUTO = "auto";

// The limits Fabric's own Cohere runner uses. A 35 s chunk is 438 encoder
// tokens, which the cross attention takes in one microbatch.
constexpr uint32_t CONTEXT_TOKENS = 1024;
constexpr uint32_t BATCH_TOKENS = 512;
constexpr int MAX_CHUNK_TEXT_TOKENS = 512;
// Two 10 ms feature frames; libmtmd cannot normalize anything shorter.
constexpr size_t MIN_SAMPLES = 320;

// The vocabulary has a token for 184 languages, but the model was trained on
// these 14 (https://huggingface.co/CohereLabs/cohere-transcribe-2.0).
constexpr std::array<std::string_view, 14> LANGUAGES = {
    "ar",
    "de",
    "el",
    "en",
    "es",
    "fr",
    "it",
    "ja",
    "ko",
    "nl",
    "pl",
    "pt",
    "vi",
    "zh"};

[[noreturn]] void invalid(const std::string& message) {
  throw qvac_errors::StatusError(general_error::InvalidArgument, message);
}

[[noreturn]] void loadFailed(const std::string& message) {
  throw makeStatus(
      Code::SessionInitFailed, "CohereTranscribeModel::load: " + message);
}

[[noreturn]] void inferenceFailed(const std::string& message) {
  throw makeStatus(Code::InferenceFailed, "cohere.transcribe: " + message);
}

void requireFile(const std::string& path, const std::string& what) {
  if (path.empty())
    invalid(what + " path is required for the cohere-transcribe engine");
  // JavaScript passes UTF-8, which a std::string path would not be on Windows.
  if (!std::filesystem::exists(
          std::filesystem::path(std::u8string(path.begin(), path.end()))))
    invalid("cohere-transcribe " + what + " not found: " + path);
}

// llama.cpp and libmtmd keep their own log callbacks. llama_log_set also
// replaces ggml's, which the host may own, so that one is put back.
void forwardLogsOnce() {
  static std::once_flag once;
  std::call_once(once, [] {
    ggml_log_callback runtimeCallback = nullptr;
    void* runtimeData = nullptr;
    ggml_log_get(&runtimeCallback, &runtimeData);
    llama_log_set(&forwardGgmlLog, nullptr);
    ggml_log_set(runtimeCallback, runtimeData);
    mtmd_helper_log_set(&forwardGgmlLog, nullptr);
  });
}

ggml_backend_dev_t firstGpu() {
  const auto device = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
  return device ? device
                : ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU);
}

ggml_backend_dev_t firstOfFamily(int family) {
  const BackendRegistry registry;
  for (size_t i = 0; i < registry.count(); ++i) {
    const auto device = registry.get(i);
    const char* name = device ? registry.backend(device) : nullptr;
    if (name && backendFamily(name) == family)
      return device;
  }
  return nullptr;
}

// The one device both halves of the model run on; nullptr is the CPU.
ggml_backend_dev_t selectDevice(const CohereTranscribeConfig& cfg) {
  const std::string& selector = cfg.backend;
  if (selector.empty() || selector == AUTO)
    return cfg.useGPU ? firstGpu() : nullptr;
  if (selector == "cpu" || selector == "CPU")
    return nullptr;
  constexpr std::array<std::string_view, 5> families = {
      "cuda", "metal", "opencl", "vulkan", "webgpu"};
  const bool isFamily =
      std::find(families.begin(), families.end(), selector) != families.end();
  const auto device = isFamily ? firstOfFamily(backendFamily(selector))
                               : resolveBackendDevice(selector);
  if (!device)
    loadFailed("backend '" + selector + "' is not available");
  return device;
}

bool isCohereTranscribe(const llama_model* model) {
  std::array<char, 64> name{};
  const int length = llama_model_meta_val_str(
      model, "general.architecture", name.data(), name.size());
  return length > 0 && ARCHITECTURE == name.data();
}

std::string tokenPiece(const llama_vocab* vocab, llama_token token) {
  std::string piece(64, '\0');
  int size = llama_token_to_piece(
      vocab, token, piece.data(), static_cast<int>(piece.size()), 0, false);
  if (size < 0) {
    piece.resize(static_cast<size_t>(-size));
    size = llama_token_to_piece(
        vocab, token, piece.data(), static_cast<int>(piece.size()), 0, false);
  }
  piece.resize(static_cast<size_t>(std::max(size, 0)));
  return piece;
}

std::string trimmed(const std::string& text) {
  constexpr std::string_view whitespace = " \t\r\n";
  const size_t begin = text.find_first_not_of(whitespace);
  if (begin == std::string::npos)
    return {};
  return text.substr(begin, text.find_last_not_of(whitespace) - begin + 1);
}

double millisecondsSince(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start)
      .count();
}

} // namespace

// Members are released in reverse order: both contexts before the model.
struct CohereTranscribeModel::Session {
  ggml_backend_dev_t device = nullptr;
  llama_model_ptr decoder;
  mtmd::context_ptr encoder;
  llama_context_ptr context;
};

CohereTranscribeModel::CohereTranscribeModel(CohereTranscribeConfig config)
    : cfg_(std::move(config)) {
  validateConfig(cfg_);
}

CohereTranscribeModel::~CohereTranscribeModel() noexcept = default;

void CohereTranscribeModel::validateConfig(const CohereTranscribeConfig& cfg) {
  requireFile(cfg.modelPath, "model");
  requireFile(cfg.encoderPath, "encoder");
  if (cfg.maxThreads < 0)
    invalid("maxThreads must be >= 0 (0 = engine default)");
}

void CohereTranscribeModel::validateRequest(
    const CohereTranscribeRequest& request) {
  if (request.language == AUTO ||
      std::find(LANGUAGES.begin(), LANGUAGES.end(), request.language) !=
          LANGUAGES.end())
    return;
  std::string supported(AUTO);
  for (const auto language : LANGUAGES)
    supported += ", " + std::string(language);
  invalid(
      "unsupported cohere-transcribe language '" + request.language +
      "'; use one of: " + supported);
}

std::string
CohereTranscribeModel::buildPrompt(const CohereTranscribeRequest& request) {
  const std::string mode = request.clean ? "clean" : "verbatim";
  const std::string language =
      request.language == AUTO ? "unklang" : request.language;
  return std::string(mtmd_default_marker()) +
         "<|startofcontext|><|startoftranscript|><|pnc|><|" + mode + "|><|" +
         language + "|>";
}

CohereTranscribeModel::Output CohereTranscribeModel::toTranscripts(
    const std::vector<ChunkText>& chunks, double durationSeconds) {
  size_t total = 0;
  for (const auto& chunk : chunks)
    total += chunk.audioTokens;

  Output transcripts;
  size_t before = 0;
  for (const auto& chunk : chunks) {
    const size_t after = before + chunk.audioTokens;
    const std::string text = trimmed(chunk.text);
    if (!text.empty()) {
      parakeet::Transcript transcript(text);
      transcript.id = transcripts.size();
      transcript.start = static_cast<float>(
          durationSeconds * static_cast<double>(before) /
          static_cast<double>(total));
      transcript.end = static_cast<float>(
          durationSeconds * static_cast<double>(after) /
          static_cast<double>(total));
      transcripts.push_back(std::move(transcript));
    }
    before = after;
  }
  return transcripts;
}

void CohereTranscribeModel::load() {
  std::lock_guard lk(sessionMu_);
  if (session_)
    return;
  forwardLogsOnce();
  qvac_fabric_load_backends();

  auto session = std::make_shared<Session>();
  session->device = selectDevice(cfg_);

  std::array<ggml_backend_dev_t, 2> devices = {session->device, nullptr};
  auto modelParams = llama_model_default_params();
  modelParams.devices = devices.data();
  if (!session->device)
    modelParams.n_gpu_layers = 0;
  session->decoder.reset(
      llama_model_load_from_file(cfg_.modelPath.c_str(), modelParams));
  if (!session->decoder)
    loadFailed("cannot load the model " + cfg_.modelPath);
  if (!isCohereTranscribe(session->decoder.get()))
    loadFailed("not a Cohere Transcribe 2.0 model: " + cfg_.modelPath);

  auto encoderParams = mtmd_context_params_default();
  encoderParams.use_gpu = session->device != nullptr;
  encoderParams.device = session->device;
  encoderParams.backend_device =
      session->device ? ggml_backend_dev_name(session->device) : nullptr;
  encoderParams.warmup = false;
  if (cfg_.maxThreads > 0)
    encoderParams.n_threads = cfg_.maxThreads;
  session->encoder.reset(mtmd_init_from_file(
      cfg_.encoderPath.c_str(), session->decoder.get(), encoderParams));
  if (!session->encoder || !mtmd_support_audio(session->encoder.get()))
    loadFailed("cannot load the audio encoder " + cfg_.encoderPath);

  auto contextParams = llama_context_default_params();
  contextParams.n_ctx = CONTEXT_TOKENS;
  contextParams.n_batch = contextParams.n_ubatch = BATCH_TOKENS;
  if (cfg_.maxThreads > 0)
    contextParams.n_threads = contextParams.n_threads_batch = cfg_.maxThreads;
  contextParams.abort_callback = [](void* model) {
    return static_cast<const CohereTranscribeModel*>(model)->isCancelled();
  };
  contextParams.abort_callback_data = this;
  session->context.reset(
      llama_init_from_model(session->decoder.get(), contextParams));
  if (!session->context)
    loadFailed("cannot initialize the decoder");

  recordBackend(*session);
  session_ = std::move(session);
}

void CohereTranscribeModel::recordBackend(const Session& session) {
  const auto encoderDevice = mtmd_get_backend_device(session.encoder.get());
  // An encoder that does not fit the GPU moves to the CPU, which is a fallback
  // for automatic selection only.
  const bool automatic = cfg_.backend.empty() || cfg_.backend == AUTO;
  if (session.device && encoderDevice != session.device && !automatic)
    loadFailed("the audio encoder does not fit on " + cfg_.backend);

  backendName_ = session.device ? ggml_backend_dev_name(session.device) : "CPU";
  backendDescription_ =
      session.device ? ggml_backend_dev_description(session.device) : "CPU";
  encoderBackend_ = encoderDevice == session.device ? backendName_ : "CPU";
  const auto registry =
      session.device ? BackendRegistry{}.backend(session.device) : nullptr;
  backendId_ = backendFamily(registry ? registry : backendName_);
  backendDevice_ = backendDeviceClass(session.device, backendId_);
}

void CohereTranscribeModel::unload() {
  std::lock_guard lk(sessionMu_);
  session_.reset();
}

void CohereTranscribeModel::cancel() const {
  cancelEpoch_.fetch_add(1, std::memory_order_relaxed);
}

bool CohereTranscribeModel::isCancelled() const {
  return cancelEpoch_.load(std::memory_order_relaxed) !=
         jobEpoch_.load(std::memory_order_relaxed);
}

void CohereTranscribeModel::throwIfCancelled() const {
  if (isCancelled())
    throw makeStatus(Code::InferenceFailed, "transcription cancelled");
}

std::shared_ptr<CohereTranscribeModel::Session>
CohereTranscribeModel::snapshot() const {
  std::lock_guard lk(sessionMu_);
  if (!session_)
    throw makeStatus(
        Code::ModelNotReady, "CohereTranscribeModel: engine not loaded");
  return session_;
}

std::string CohereTranscribeModel::decodeText(Session& session) {
  const auto* vocab = llama_model_get_vocab(session.decoder.get());
  const llama_sampler_ptr sampler(llama_sampler_init_greedy());
  std::string text;
  for (int i = 0; i < MAX_CHUNK_TEXT_TOKENS; ++i) {
    throwIfCancelled();
    auto token = llama_sampler_sample(sampler.get(), session.context.get(), -1);
    if (llama_vocab_is_eog(vocab, token))
      return text;
    text += tokenPiece(vocab, token);
    ++generatedTokens_;
    if (llama_decode(session.context.get(), llama_batch_get_one(&token, 1)) !=
        0) {
      throwIfCancelled();
      inferenceFailed("the decoder failed");
    }
  }
  inferenceFailed(
      "a chunk did not end within " + std::to_string(MAX_CHUNK_TEXT_TOKENS) +
      " tokens");
}

std::vector<CohereTranscribeModel::ChunkText>
CohereTranscribeModel::runChunks(Session& session, const AnyInput& input) {
  const mtmd::bitmap_ptr audio(
      mtmd_bitmap_init_from_audio(input.samples.size(), input.samples.data()));
  const auto prompt = buildPrompt(input.request);
  const mtmd_input_text text{prompt.c_str(), prompt.size(), true, true};
  const mtmd::input_chunks_ptr inputs(mtmd_input_chunks_init());
  const auto* bitmap = audio.get();
  if (mtmd_tokenize(session.encoder.get(), inputs.get(), &text, &bitmap, 1) !=
      0)
    inferenceFailed("cannot prepare the audio");

  std::vector<const mtmd_input_chunk*> audioChunks;
  const mtmd_input_chunk* task = nullptr;
  for (size_t i = 0; i < mtmd_input_chunks_size(inputs.get()); ++i) {
    const auto* chunk = mtmd_input_chunks_get(inputs.get(), i);
    const auto type = mtmd_input_chunk_get_type(chunk);
    if (type == MTMD_INPUT_CHUNK_TYPE_AUDIO)
      audioChunks.push_back(chunk);
    else if (type == MTMD_INPUT_CHUNK_TYPE_TEXT)
      task = chunk;
  }
  if (audioChunks.empty() || !task)
    inferenceFailed("expected audio and a decoder prompt");

  auto* context = session.context.get();
  const auto evaluate = [&](const mtmd_input_chunk* chunk, bool logits) {
    llama_pos past = 0;
    throwIfCancelled();
    if (mtmd_helper_eval_chunk_single(
            session.encoder.get(),
            context,
            chunk,
            0,
            0,
            static_cast<int32_t>(BATCH_TOKENS),
            logits,
            &past) != 0) {
      throwIfCancelled();
      inferenceFailed("cannot evaluate an audio chunk");
    }
  };

  // The cross attention sees one chunk, so every chunk starts from an empty
  // context and gets the task prompt again.
  std::vector<ChunkText> texts;
  for (const auto* chunk : audioChunks) {
    llama_memory_clear(llama_get_memory(context), true);
    const auto encodeStart = Clock::now();
    evaluate(chunk, false);
    encodeMs_ += millisecondsSince(encodeStart);
    const auto decodeStart = Clock::now();
    evaluate(task, true);
    texts.push_back(
        {decodeText(session), mtmd_input_chunk_get_n_tokens(chunk)});
    decodeMs_ += millisecondsSince(decodeStart);
    audioTokens_ += static_cast<int64_t>(texts.back().audioTokens);
  }
  return texts;
}

CohereTranscribeModel::Output
CohereTranscribeModel::transcribe(const AnyInput& input) {
  const auto session = snapshot();
  const auto start = Clock::now();
  audioTokens_ = generatedTokens_ = 0;
  encodeMs_ = decodeMs_ = 0.0;
  audioDurationMs_ = static_cast<double>(input.samples.size()) * MS_PER_SECOND /
                     COHERE_TRANSCRIBE_SAMPLE_RATE;

  Output transcripts;
  if (input.samples.size() >= MIN_SAMPLES)
    transcripts = toTranscripts(
        runChunks(*session, input), audioDurationMs_ / MS_PER_SECOND);

  segments_ = static_cast<int64_t>(transcripts.size());
  const double elapsedMs = millisecondsSince(start);
  totalTime_ = elapsedMs / MS_PER_SECOND;
  realTimeFactor_ = audioDurationMs_ > 0.0 ? elapsedMs / audioDurationMs_ : 0.0;
  return transcripts;
}

void CohereTranscribeModel::claimJob() {
  bool expected = false;
  if (jobInProgress_.compare_exchange_strong(
          expected, true, std::memory_order_acq_rel))
    return;
  throw qvac_errors::StatusError(
      general_error::InternalError,
      "CohereTranscribeModel::process: job already in progress");
}

CohereTranscribeModel::AnyInput CohereTranscribeModel::makeInput(
    std::vector<float> samples, CohereTranscribeRequest request) const {
  return {
      std::move(samples),
      std::move(request),
      cancelEpoch_.load(std::memory_order_relaxed)};
}

std::any CohereTranscribeModel::process(const std::any& input) {
  const auto* anyInput = std::any_cast<AnyInput>(&input);
  if (!anyInput)
    invalid("CohereTranscribeModel::process: input must be AnyInput");
  validateRequest(anyInput->request);
  claimJob();
  struct InProgressGuard {
    std::atomic_bool& flag;
    ~InProgressGuard() { flag.store(false, std::memory_order_release); }
  } guard{jobInProgress_};

  jobEpoch_.store(anyInput->cancelEpoch, std::memory_order_relaxed);
  throwIfCancelled();
  return std::any(transcribe(*anyInput));
}

qvac_lib_inference_addon_cpp::RuntimeStats
CohereTranscribeModel::runtimeStats() const {
  qvac_lib_inference_addon_cpp::RuntimeStats stats;
  stats.emplace_back("totalTime", totalTime_);
  stats.emplace_back("realTimeFactor", realTimeFactor_);
  stats.emplace_back("audioDurationMs", audioDurationMs_);
  stats.emplace_back("segments", segments_);
  stats.emplace_back("audioTokens", audioTokens_);
  stats.emplace_back("generatedTokens", generatedTokens_);
  stats.emplace_back("encodeMs", encodeMs_);
  stats.emplace_back("decodeMs", decodeMs_);
  stats.emplace_back("backendDevice", static_cast<int64_t>(backendDevice_));
  stats.emplace_back("backendId", static_cast<int64_t>(backendId_));
  return stats;
}

} // namespace qvac::asrggml::cohere
