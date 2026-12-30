#include "bergamot.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>

#include <qvac-fabric/translation/bergamot/bergamot-ggml.h>

#include "common/logging.h"
#include "common/options.h"
#include "inference-addon-cpp/Logger.hpp"
#include "translator/annotation.h"
#include "translator/parser.h"
#include "translator/response.h"
#include "translator/response_options.h"
#include "translator/service.h"
#include "translator/text_processor.h"
#include "translator/translation_model.h"

struct BergamotGgmlRuntime {
  using VocabMemories =
      std::vector<std::shared_ptr<marian::bergamot::AlignedMemory>>;

  // Small autoregressive graphs spend more time synchronizing at high thread
  // counts.
  static constexpr int MAX_GGML_THREADS = 4;

  BergamotGgmlRuntime(
      const bergamot_params& params,
      const std::shared_ptr<marian::Options>& options)
      : engine(
            std::filesystem::path(
                std::u8string(
                    params.model_path.begin(), params.model_path.end())),
            std::min(params.num_workers, MAX_GGML_THREADS)),
        vocabs(options, VocabMemories{}),
        textProcessor(options, vocabs, std::string{}),
        decode{
            static_cast<size_t>(params.beam_size),
            static_cast<float>(params.normalize),
            static_cast<float>(params.max_length_factor),
            static_cast<int32_t>(vocabs.target()->getEosId().toWordIndex()),
            static_cast<int32_t>(vocabs.target()->getUnkId().toWordIndex())} {}

  fabric::marian::bergamot_model engine;
  marian::bergamot::Vocabs vocabs;
  marian::bergamot::TextProcessor textProcessor;
  fabric::marian::bergamot_decode_options decode;
};

#ifdef USE_INTGEMM
#include "intgemm/intgemm.h"

// Helper to convert intgemm CPUType to string
static const char* cpuTypeToString(intgemm::CPUType type) {
  switch (type) {
    case intgemm::CPUType::SSE2: return "SSE2";
    case intgemm::CPUType::SSSE3: return "SSSE3";
    case intgemm::CPUType::AVX2: return "AVX2";
    case intgemm::CPUType::AVX512BW: return "AVX512BW";
    case intgemm::CPUType::AVX512VNNI: return "AVX512VNNI";
    default: return "UNSUPPORTED";
  }
}
#endif

// Helper function to validate file paths and extensions
// Returns empty string on success, error message on failure
static std::string validateBergamotFile(
    const std::string& path, const std::string& expectedExt,
    const std::string& fileType) {

  if (path.empty()) {
    return fileType + " path is empty";
  }

  // u8path interprets the string as UTF-8, avoiding ANSI
  // code-page corruption on Windows for non-ASCII paths.
  // NOLINTNEXTLINE(clang-diagnostic-deprecated-declarations)
  auto pathObj = std::filesystem::u8path(path);

  if (!std::filesystem::exists(pathObj)) {
    return fileType + " file not found: " + path;
  }

  if (!std::filesystem::is_regular_file(pathObj)) {
    return fileType + " path is not a regular file: " + path;
  }

  std::string ext = pathObj.extension().string();

  if (ext != expectedExt) {
    return fileType + " file must have " + expectedExt +
           " extension, got: " + ext + " (path: " + path + ")";
  }

  std::ifstream test(pathObj);
  if (!test.good()) {
    return fileType + " file is not readable: " + path;
  }

  return ""; // Success
}

namespace {

// Bergamot wraps sentences longer than this many tokens (EOS included) into
// separate segments. The target-prefix splitter mirrors it.
constexpr size_t MAX_LENGTH_BREAK = 128;

void initializeLegacyBergamot(bergamot_context& ctx) {
  marian::bergamot::BlockingService::Config config;
  config.cacheSize = ctx.cache_size;
  auto service = std::make_shared<marian::bergamot::BlockingService>(config);
  ctx.model = std::make_shared<marian::bergamot::TranslationModel>(
      ctx.options, /*replicas=*/1);
  ctx.service = std::move(service);
}

// Tokens the target prefix encodes to with the model's source vocabulary.
size_t prefixTokens(const bergamot_context& ctx, const std::string& prefix) {
  return ctx.vocabs->sources()
      .front()
      ->encode(prefix, /*addEOS=*/false, /*inference=*/true)
      .size();
}

} // namespace

// Initialize bergamot context from model path
bergamot_context*
bergamotInit(const char* modelPath, const bergamot_params& params) {
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      std::string("[BERGAMOT_INIT] Entry, model_path=") + modelPath);

  // Enable throwing exceptions instead of abort() to get meaningful error messages
  marian::setThrowExceptionOnAbort(true);
  // Keep the host's std::terminate and SIGSEGV/SIGFPE handlers: a JVM raises
  // SIGSEGV on purpose, and Marian's handler would turn it into an abort.
  marian::setInstallErrorHandlers(false);
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[BERGAMOT_INIT] Enabled throwExceptionOnAbort");

  try {
    // Validate model file (.bin extension)
    std::string error = validateBergamotFile(
        params.model_path, ".bin", "Model");
    if (!error.empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[BERGAMOT_INIT] " + error);
      return nullptr;
    }

    // Validate source vocab file (.spm extension)
    error = validateBergamotFile(
        params.src_vocab_path, ".spm", "Source vocabulary");
    if (!error.empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[BERGAMOT_INIT] " + error);
      return nullptr;
    }

    // Validate destination vocab file (.spm extension)
    error = validateBergamotFile(
        params.dst_vocab_path, ".spm", "Destination vocabulary");
    if (!error.empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[BERGAMOT_INIT] " + error);
      return nullptr;
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] All file validations passed");

#ifdef USE_INTGEMM
    // Log detected CPU type for debugging SIMD issues
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        std::string("[BERGAMOT_INIT] Detected CPU type: ") + cpuTypeToString(intgemm::kCPU));
#else
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] intgemm not enabled, using RUY for matrix operations");
#endif

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Creating context");

    auto ctx = std::make_unique<bergamot_context>();

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Using explicit model and vocab paths");

    // Use explicit paths from params
    std::string modelPathFull = params.model_path;
    std::string srcvocabPathFull = params.src_vocab_path;
    std::string dstvocabPathFull = params.dst_vocab_path;

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Model path: " + modelPathFull);
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Source vocab: " + srcvocabPathFull);
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Dest vocab: " + dstvocabPathFull);

    // Build a YAML/JSON config string matching Firefox translations config
    std::ostringstream configStr;
    configStr << "models:\n"
              << "  - " << modelPathFull << "\n"
              << "vocabs:\n"
              << "  - " << srcvocabPathFull << "\n"
              << "  - " << dstvocabPathFull << "\n";

    configStr << "beam-size: " << params.beam_size << "\n"
              << "normalize: " << params.normalize << "\n"
              << "word-penalty: 0\n"
              << "max-length-break: " << MAX_LENGTH_BREAK << "\n"
              << "mini-batch-words: 1024\n"
              << "mini-batch: 64\n"
              << "workspace: 128\n"
              << "alignment: soft\n"
              << "max-length-factor: " << params.max_length_factor << "\n"
              << "gemm-precision: int8shiftAlphaAll\n"
              << "skip-cost: true\n"
              << "cpu-threads: " << params.num_workers << "\n"
              << "quiet: true\n"
              << "quiet-translation: true\n";

    // With a target prefix the addon splits and wraps every input itself and
    // hands Bergamot one tagged piece per line. One sentence per line keeps
    // Bergamot from splitting a piece again, which would leave the new piece
    // untagged.
    if (!params.target_prefix.empty()) {
      configStr << "ssplit-mode: sentence\n";
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Parsing options from config string");

    // Parse configuration from string
    auto options = marian::bergamot::parseOptionsFromString(
        configStr.str(), /*validate=*/false);

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Options parsed, creating translation model");

    ctx->options = options;
    ctx->cache_size = params.cache_size;
    try {
      ctx->ggmlRuntime = std::make_shared<BergamotGgmlRuntime>(params, options);
    } catch (const fabric::marian::bergamot_unsupported& error) {
      QLOG(qvac_lib_inference_addon_cpp::logger::Priority::DEBUG, error.what());
    }
    if (!ctx->ggmlRuntime) {
      initializeLegacyBergamot(*ctx);
    }
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        (ctx->ggmlRuntime ? "[BERGAMOT_INIT] Using Fabric GGML"
                          : "[BERGAMOT_INIT] Using legacy Marian"));

    if (!params.target_prefix.empty()) {
      ctx->target_prefix = params.target_prefix;
      ctx->max_length_break = MAX_LENGTH_BREAK;
      // The model's own source vocabulary file, so pieces are measured in the
      // tokens Bergamot wraps by. Bergamot does not expose the model's loaded
      // vocabularies, and Vocabs needs a source and a target: naming the source
      // file twice loads it once, and the target vocabulary is never loaded.
      using VocabMemories =
          std::vector<std::shared_ptr<marian::bergamot::AlignedMemory>>;
      ctx->vocabs = std::make_shared<marian::bergamot::Vocabs>(
          options->with(
              "vocabs",
              std::vector<std::string>{srcvocabPathFull, srcvocabPathFull}),
          VocabMemories{});

      // A tagged piece holds the tag, at least one source token and EOS
      // within one segment.
      const size_t tagTokens = prefixTokens(*ctx, ctx->target_prefix);
      if (tagTokens + 2 > MAX_LENGTH_BREAK) {
        throw std::invalid_argument(
            "target_prefix '" + ctx->target_prefix + "' encodes to " +
            std::to_string(tagTokens) + " tokens; a tag must leave room in a " +
            std::to_string(MAX_LENGTH_BREAK) + "-token Bergamot segment (" +
            std::to_string(MAX_LENGTH_BREAK - 2) + " tokens at most)");
      }
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          "[BERGAMOT_INIT] Target prefix '" + ctx->target_prefix +
              "' goes on every sentence and wrapped segment");
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[BERGAMOT_INIT] Translation model created successfully");

    return ctx.release();
  } catch (const std::invalid_argument& e) {
    // A configuration error: load() reports it with its message instead of a
    // generic load failure.
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        std::string("[BERGAMOT_INIT] ") + e.what());
    throw;
  } catch (const std::exception& e) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        std::string("[BERGAMOT_INIT] Failed to initialize bergamot: ") + e.what());
    return nullptr;
  }
}

namespace {

bool hasBergamotModel(const bergamot_context* ctx) {
  return ctx && (ctx->ggmlRuntime || (ctx->service && ctx->model));
}

std::string runFabricBergamot(
    BergamotGgmlRuntime& runtime, std::string input, int& totalTokens) {
  marian::bergamot::AnnotatedText source;
  marian::bergamot::Segments segments;
  runtime.textProcessor.process(std::move(input), source, segments);

  std::string output;
  for (size_t i = 0; i < segments.size(); ++i) {
    std::vector<int32_t> ids;
    ids.reserve(segments[i].size());
    for (const auto word : segments[i]) {
      ids.push_back(static_cast<int32_t>(word.toWordIndex()));
    }
    std::vector<int32_t> decoded;
    try {
      decoded = runtime.engine.translate(ids, runtime.decode);
    } catch (const std::invalid_argument& error) {
      throw fabric::marian::bergamot_unsupported(error.what());
    }
    marian::Words words;
    words.reserve(decoded.size());
    for (const auto id : decoded) {
      words.push_back(marian::Word::fromWordIndex(id));
    }
    const auto gap = source.gap(i);
    output.append(gap.data(), gap.size());
    output += runtime.vocabs.target()->decode(words);
    totalTokens += static_cast<int>(words.size());
  }
  if (!segments.empty()) {
    const auto gap = source.gap(segments.size());
    output.append(gap.data(), gap.size());
  }
  return output;
}

// Translates `inputs` as separate Bergamot inputs, one response each, and
// updates the runtime statistics. Throws on a Bergamot failure.
std::vector<std::string>
runBergamot(bergamot_context* ctx, std::vector<std::string>&& inputs) {
  if (inputs.empty()) {
    return {};
  }

  if (ctx->ggmlRuntime) {
    const auto start = std::chrono::steady_clock::now();
    std::vector<std::string> outputs(inputs.size());
    int totalTokens = 0;
    // Keep the request intact and commit stats only if every segment succeeds.
    try {
      for (size_t i = 0; i < inputs.size(); ++i) {
        outputs[i] =
            runFabricBergamot(*ctx->ggmlRuntime, inputs[i], totalTokens);
      }
      ctx->total_tokens += totalTokens;
      ctx->total_decode_time += std::chrono::duration<double>(
                                    std::chrono::steady_clock::now() - start)
                                    .count();
      return outputs;
    } catch (const fabric::marian::bergamot_unsupported& error) {
      initializeLegacyBergamot(*ctx);
      ctx->ggmlRuntime.reset();
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          std::string("[BERGAMOT_TRANSLATE] Using legacy Marian: ") +
              error.what());
    }
  }

  std::vector<std::string> outputs(inputs.size());
  std::vector<marian::bergamot::ResponseOptions> options(inputs.size());
  for (auto& opt : options) {
    opt.qualityScores = false;
    opt.alignment = false;
    opt.HTML = false;
  }

  auto start = std::chrono::high_resolution_clock::now();
  auto responses =
      ctx->service->translateMultiple(ctx->model, std::move(inputs), options);
  auto end = std::chrono::high_resolution_clock::now();
  auto duration =
      std::chrono::duration_cast<std::chrono::microseconds>(end - start);

  // Update statistics (approximate - bergamot doesn't separate encode/decode)
  // NOLINTNEXTLINE(bugprone-narrowing-conversions,cppcoreguidelines-narrowing-conversions,cppcoreguidelines-avoid-magic-numbers,readability-magic-numbers)
  ctx->total_decode_time += duration.count() / 1000000.0;

  for (size_t i = 0; i < responses.size() && i < outputs.size(); ++i) {
    // Count tokens for this response (all sentences in the target)
    size_t numSentences = responses[i].target.numSentences();
    for (size_t si = 0; si < numSentences; ++si) {
      ctx->total_tokens += static_cast<int>(responses[i].target.numWords(si));
    }
    outputs[i] = std::move(responses[i].target.text);
  }
  return outputs;
}

// Translates `texts` on a model with a target prefix: every text is cut into
// tagged pieces, all pieces go to Bergamot in one call, and each text's
// translated pieces are joined back with its own whitespace.
std::vector<std::string>
translateTagged(bergamot_context* ctx, const std::vector<std::string>& texts) {
  std::vector<bergamot_target_prefix::Split> splits;
  splits.reserve(texts.size());
  std::vector<std::string> pieces;
  for (const auto& text : texts) {
    splits.push_back(bergamot_target_prefix::split(ctx, text));
    const auto& split = splits.back();
    pieces.insert(pieces.end(), split.pieces.begin(), split.pieces.end());
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "[BERGAMOT_TRANSLATE] " + std::to_string(texts.size()) +
          " input(s) cut into " + std::to_string(pieces.size()) +
          " tagged piece(s)");

  std::vector<std::string> outputs = runBergamot(ctx, std::move(pieces));

  std::vector<std::string> results;
  results.reserve(texts.size());
  size_t offset = 0;
  for (const auto& split : splits) {
    auto first = outputs.begin() + static_cast<std::ptrdiff_t>(offset);
    std::vector<std::string> own(
        first, first + static_cast<std::ptrdiff_t>(split.pieces.size()));
    results.push_back(bergamot_target_prefix::join(split, own));
    offset += split.pieces.size();
  }
  return results;
}

} // namespace

// Translate text
std::string bergamotTranslate(bergamot_context* ctx, const char* input) {
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[BERGAMOT_TRANSLATE] Starting translation");

  if (!hasBergamotModel(ctx)) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "[BERGAMOT_TRANSLATE] Invalid context");
    return "";
  }

  try {
    if (!ctx->target_prefix.empty()) {
      return translateTagged(ctx, {std::string(input)}).front();
    }
    std::vector<std::string> outputs = runBergamot(ctx, {std::string(input)});
    return outputs.empty() ? std::string() : std::move(outputs.front());
  } catch (const std::exception& e) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        std::string("[BERGAMOT_TRANSLATE] Translation failed: ") + e.what());
    return "";
  }
}

bergamot_batch_result bergamotTranslateBatch(
    bergamot_context* ctx, const std::vector<std::string>& texts) {
  bergamot_batch_result result;
  result.translations.resize(texts.size());
  result.success.resize(texts.size());

  if (!hasBergamotModel(ctx)) {
    result.error = "invalid context";
    return result;
  }

  if (texts.empty()) {
    return result;
  }

  try {
    std::vector<std::string> outputs =
        ctx->target_prefix.empty()
            ? runBergamot(ctx, std::vector<std::string>{texts})
            : translateTagged(ctx, texts);
    for (size_t i = 0; i < outputs.size() && i < texts.size(); ++i) {
      result.translations[i] = std::move(outputs[i]);
      result.success[i] = true;
    }
  } catch (const std::exception& e) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        std::string("[BERGAMOT_TRANSLATE] Translation failed: ") + e.what());
    result.error = e.what();
  }
  return result;
}

// Get runtime statistics
int bergamotGetRuntimeStats(
    bergamot_context* ctx,
    double* encodeTime, // NOLINT(bugprone-easily-swappable-parameters)
    double* decodeTime, int* totalTokens) {
  if (ctx == nullptr) {
    return -1;
  }

  if (encodeTime != nullptr) {
    *encodeTime = ctx->total_encode_time;
  }
  if (decodeTime != nullptr) {
    *decodeTime = ctx->total_decode_time;
  }
  if (totalTokens != nullptr) {
    *totalTokens = ctx->total_tokens;
  }

  return 0;
}

// Reset runtime statistics
void bergamotResetRuntimeStats(bergamot_context* ctx) {
  if (ctx != nullptr) {
    ctx->total_encode_time = 0.0;
    ctx->total_decode_time = 0.0;
    ctx->total_tokens = 0;
  }
}

// Free bergamot context
void bergamotFree(bergamot_context* ctx) {
  delete ctx; // NOLINT(cppcoreguidelines-owning-memory)
}

namespace bergamot_target_prefix {

namespace {

bool isSpace(char chr) {
  return std::isspace(static_cast<unsigned char>(chr)) != 0;
}

bool isUpper(char chr) { return chr >= 'A' && chr <= 'Z'; }

bool isTagLetter(char chr) {
  return (chr >= 'a' && chr <= 'z') || (chr >= 'A' && chr <= 'Z') || chr == '_';
}

size_t skipSpace(std::string_view text, size_t pos) {
  while (pos < text.size() && isSpace(text[pos])) {
    ++pos;
  }
  return pos;
}

// Length of a "##XX" / "##XXX" tag at `pos`, or 0.
size_t hashTagLength(std::string_view text, size_t pos) {
  if (text.substr(pos, 2) != "##") {
    return 0;
  }
  size_t end = pos + 2;
  while (end < text.size() && isUpper(text[end]) && end - pos < 5) {
    ++end;
  }
  size_t letters = end - pos - 2;
  if (letters < 2 || (end < text.size() && !isSpace(text[end]))) {
    return 0;
  }
  return end - pos;
}

// Length of a ">>xxx<<" tag at `pos`, or 0. `looseSpace` also accepts
// whitespace before the closing "<<", which models sometimes echo.
size_t angleTagLength(std::string_view text, size_t pos, bool looseSpace) {
  constexpr size_t kMaxLetters = 8;
  if (text.substr(pos, 2) != ">>") {
    return 0;
  }
  size_t end = pos + 2;
  while (end < text.size() && isTagLetter(text[end]) &&
         end - pos - 2 < kMaxLetters) {
    ++end;
  }
  if (end == pos + 2) {
    return 0;
  }
  if (looseSpace) {
    end = skipSpace(text, end);
  }
  if (text.substr(end, 2) != "<<") {
    return 0;
  }
  return end + 2 - pos;
}

bool isHashForm(std::string_view prefix) {
  return hashTagLength(prefix, 0) == prefix.size();
}

bool isAngleForm(std::string_view prefix) {
  return angleTagLength(prefix, 0, false) == prefix.size();
}

std::shared_ptr<marian::bergamot::TextProcessor>
splitterFor(bergamot_context* ctx, size_t maxLengthBreak) {
  auto iter = ctx->splitters.find(maxLengthBreak);
  if (iter != ctx->splitters.end()) {
    return iter->second;
  }
  // Bergamot's own sentence splitter (ssplit, paragraph mode, no prefix file:
  // what the model uses for untagged input) with a wrap length shortened by
  // the tag's tokens.
  auto options = ctx->options->with(
      "max-length-break",
      maxLengthBreak,
      "ssplit-mode",
      std::string("paragraph"));
  auto splitter = std::make_shared<marian::bergamot::TextProcessor>(
      options, *ctx->vocabs, std::string());
  ctx->splitters.emplace(maxLengthBreak, splitter);
  return splitter;
}

} // namespace

std::string validate(std::string_view prefix) {
  if (prefix.empty()) {
    return "target_prefix must not be empty";
  }
  if (std::any_of(prefix.begin(), prefix.end(), isSpace)) {
    return "target_prefix must be a single tag without whitespace, got '" +
           std::string(prefix) + "'";
  }
  return "";
}

std::optional<std::string>
leadingTag(std::string_view input, std::string_view prefix, size_t& tagEnd) {
  size_t start = skipSpace(input, 0);
  size_t length = 0;
  if (isHashForm(prefix)) {
    length = hashTagLength(input, start);
  } else if (isAngleForm(prefix)) {
    length = angleTagLength(input, start, false);
    if (length != 0 && start + length < input.size() &&
        !isSpace(input[start + length])) {
      length = 0;
    }
  }
  if (length == 0) {
    return std::nullopt;
  }
  tagEnd = start + length;
  return std::string(input.substr(start, length));
}

std::string stripEchoedTag(std::string_view output, std::string_view tag) {
  if (tag.empty()) {
    return std::string(output);
  }
  size_t start = skipSpace(output, 0);
  size_t length = 0;
  if (isAngleForm(tag)) {
    // ">>por<<" also matches an echoed ">>por <<": the same letters, with
    // whitespace before the closing "<<".
    std::string_view letters = tag.substr(2, tag.size() - 4);
    size_t echoed = angleTagLength(output, start, /*looseSpace=*/true);
    if (echoed != 0) {
      std::string_view inner = output.substr(start + 2, echoed - 4);
      if (inner.substr(0, letters.size()) == letters &&
          skipSpace(inner, letters.size()) == inner.size()) {
        length = echoed;
      }
    }
  } else if (output.substr(start, tag.size()) == tag) {
    size_t end = start + tag.size();
    // "##DE" must not strip the start of "##DEAL". A tag that ends in
    // punctuation, such as "<2de>", needs no boundary after it.
    bool wordEnd = std::isalnum(static_cast<unsigned char>(tag.back())) != 0;
    if (!wordEnd || end == output.size() || isSpace(output[end])) {
      length = tag.size();
    }
  }
  if (length == 0) {
    return std::string(output);
  }
  return std::string(output.substr(skipSpace(output, start + length)));
}

Split split(bergamot_context* ctx, const std::string& input) {
  std::string_view body = input;
  std::string tag = ctx->target_prefix;
  size_t tagEnd = 0;
  if (auto own = leadingTag(input, ctx->target_prefix, tagEnd)) {
    // The input's own tag and the whitespace around it are not translated.
    tag = std::move(*own);
    body = body.substr(skipSpace(body, tagEnd));
  }

  const auto& vocab = ctx->vocabs->sources().front();
  // Tokens a segment holds before Bergamot appends EOS.
  const size_t limit = ctx->max_length_break - 1;
  // load() rejects a configured prefix this long, and an input's own tag is a
  // few characters; this guards the arithmetic below.
  const size_t tagTokens =
      vocab->encode(tag, /*addEOS=*/false, /*inference=*/true).size();
  if (tagTokens >= limit) {
    throw std::runtime_error(
        "target tag '" + tag + "' is too long for one Bergamot segment");
  }

  // Pieces are cut at limit - tagTokens so the tagged piece still fits in one
  // segment. SentencePiece can tokenize a piece slightly differently next to
  // the tag; a tagged piece that overflows cuts the input again, shorter.
  size_t wrap = limit - tagTokens;
  constexpr int kMaxAttempts = 4;
  for (int attempt = 0; attempt < kMaxAttempts; ++attempt) {
    marian::bergamot::AnnotatedText source;
    marian::bergamot::Segments segments;
    splitterFor(ctx, wrap + 1)->process(std::string(body), source, segments);

    Split result;
    result.tag = tag;
    if (source.numSentences() == 0) {
      result.gaps.emplace_back();
      return result;
    }

    auto gap = source.gap(0);
    result.gaps.emplace_back(gap.data(), gap.size());
    size_t overflow = 0;
    for (size_t i = 0; i < source.numSentences(); ++i) {
      auto sentence = source.sentence(i);
      std::string_view text(sentence.data(), sentence.size());
      // Whitespace a wrapped segment starts with stays in the output.
      size_t lead = skipSpace(text, 0);
      result.gaps.back().append(text.substr(0, lead));

      std::string piece = tag;
      piece.push_back(' ');
      piece.append(text.substr(lead));
      // Bergamot reads one piece per line; a sentence never spans lines, but
      // a stray line break must not split the piece.
      std::replace(piece.begin(), piece.end(), '\n', ' ');
      std::replace(piece.begin(), piece.end(), '\r', ' ');

      size_t tokens =
          vocab->encode(piece, /*addEOS=*/false, /*inference=*/true).size();
      if (tokens > limit) {
        overflow = std::max(overflow, tokens - limit);
      }
      result.pieces.push_back(std::move(piece));

      auto after = source.gap(i + 1);
      result.gaps.emplace_back(after.data(), after.size());
    }

    if (overflow == 0) {
      return result;
    }
    if (overflow >= wrap) {
      break;
    }
    wrap -= overflow;
  }
  throw std::runtime_error(
      "could not cut the input into pieces that fit one Bergamot segment with "
      "target tag '" +
      tag + "'");
}

std::string join(const Split& split, const std::vector<std::string>& outputs) {
  std::string text = split.gaps.empty() ? std::string() : split.gaps.front();
  for (size_t i = 0; i < split.pieces.size(); ++i) {
    if (i < outputs.size()) {
      text += stripEchoedTag(outputs[i], split.tag);
    }
    if (i + 1 < split.gaps.size()) {
      text += split.gaps[i + 1];
    }
  }
  return text;
}

} // namespace bergamot_target_prefix
