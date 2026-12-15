#include "TranslationModel.hpp"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <climits>
#include <cmath>
#include <cstddef>
#include <filesystem>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <vector>

#include <ggml-backend.h>
#include <inference-addon-cpp/Errors.hpp>

#include "inference-addon-cpp/Logger.hpp"
#include "nmt_utils.hpp"

namespace qvac_lib_inference_addon_nmt {

std::string TranslationModel::getName() const {
  switch (backendType_) {
  case BackendType::GGML:
    return std::string("GGML : ") + srcLang_ + "->" + tgtLang_;
#ifdef HAVE_BERGAMOT
  case BackendType::BERGAMOT:
    return std::string("BERGAMOT : ") + srcLang_ + "->" + tgtLang_;

#endif
  default:
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError, "Invalid backend type.");
  }
}

TranslationModel::TranslationModel(const std::string& modelPath) {
  if (!modelPath.empty()) {
    saveLoadParams(modelPath);
    backendType_ = detectBackendType(modelPath);
  }
}

BackendType TranslationModel::
    detectBackendType( // NOLINT(readability-convert-member-functions-to-static)
        const std::string& modelPath) {
#ifdef HAVE_BERGAMOT
  // Check for bergamot model indicators
  // Bergamot models typically have .intgemm in the filename or vocab.spm files
  try {
    std::filesystem::path pathObj(modelPath);

    // Check if this is a directory
    if (std::filesystem::is_directory(pathObj)) {
      // Look for bergamot-specific files in the directory
      for (const auto& entry : std::filesystem::directory_iterator(pathObj)) {
        std::string filename = entry.path().filename().string();
        // Check for bergamot model signatures
        if (filename.find(".intgemm") != std::string::npos ||
            (filename.find("vocab.") != std::string::npos &&
             filename.find(".spm") != std::string::npos)) {
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "[TRANSLATION MODEL] Detected Bergamot backend based on model "
              "files");
          return BackendType::BERGAMOT;
        }
      }
    } else {
      // Check if the model file path itself indicates bergamot
      std::string pathStr = pathObj.string();
      if (pathStr.find(".intgemm") != std::string::npos) {
        QLOG(
            qvac_lib_inference_addon_cpp::logger::Priority::INFO,
            "[TRANSLATION MODEL] Detected Bergamot backend based on model "
            "filename");
        return BackendType::BERGAMOT;
      }
    }
  } catch (const std::exception& e) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "[TRANSLATION MODEL] Error during backend detection: " +
            std::string(e.what()));
  }
#endif

  // Default to GGML backend
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[TRANSLATION MODEL] Using GGML backend (default)");
  return BackendType::GGML;
}

void TranslationModel::unload() {
  std::scoped_lock<std::mutex> lock(mtx_);
  activeBackendName_.clear();
  activeBackendDescription_.clear();
  nmtCtx_ = nullptr;
#ifdef HAVE_BERGAMOT
  bergamotCtx_ = nullptr;
#endif
}

void TranslationModel::
    load() { // NOLINT(readability-function-cognitive-complexity)
  // Read backend loading config and initialize backends before any model
  // loading. Keys are preserved in config_ so reload() can re-initialize with
  // the same backends directory.
  std::string backendsDir;
  if (auto iter = config_.find("backendsdir"); iter != config_.end()) {
    if (const auto* value = std::get_if<std::string>(&iter->second)) {
      backendsDir = *value;
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'backendsdir' config value is not a string; "
          "ignoring");
    }
  }
  std::string openclCacheDir;
  if (auto iter = config_.find("openclcachedir"); iter != config_.end()) {
    if (const auto* value = std::get_if<std::string>(&iter->second)) {
      openclCacheDir = *value;
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'openclcachedir' config value is not a string; "
          "ignoring");
    }
  }
  backendsHandle_.emplace(backendsDir, openclCacheDir);

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[TRANSLATION MODEL] modelPath_: " + modelPath_);

  if (modelPath_.empty()) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "[TRANSLATION MODEL] ERROR: modelPath_ is empty!");
    throw std::runtime_error("Failed to load model.");
  }

#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Loading with Bergamot backend");

    bergamot_params params;
    params.use_gpu = useGpu_;
    params.num_workers = get_optimal_thread_count();
    params.cache_size = 0;

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Bergamot using " +
            std::to_string(params.num_workers) + " CPU thread(s)");

    // Set model path
    params.model_path = modelPath_;

    auto setBergamotParam =
        [&]<typename TValue>(const std::string& key, auto setter) {
          auto iter = config_.find(key);
          if (iter == config_.end()) {
            return;
          }

          if (std::holds_alternative<TValue>(iter->second)) {
            setter(std::get<TValue>(iter->second));
            return;
          }

          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
              "[TRANSLATION MODEL] Ignoring Bergamot config '" + key +
                  "' because the value type is unsupported");
        };

    setBergamotParam.operator()<int64_t>("beamsize", [&](double value) {
      params.beam_size = static_cast<int>(value);
    });
    setBergamotParam.operator()<int64_t>(
        "normalize", [&](int64_t value) { params.normalize = (bool)value; });
    setBergamotParam.operator()<double>("max_length_factor", [&](double value) {
      params.max_length_factor = value;
    });
    if (auto prefixIter = config_.find("target_prefix");
        prefixIter != config_.end()) {
      const auto* prefix = std::get_if<std::string>(&prefixIter->second);
      std::string error = prefix == nullptr
                              ? std::string("target_prefix must be a string")
                              : bergamot_target_prefix::validate(*prefix);
      if (!error.empty()) {
        throw std::invalid_argument(error);
      }
      params.target_prefix = *prefix;
    }
    // Extract vocab paths from config
    auto srcVocabIter = config_.find("src_vocab");
    auto dstVocabIter = config_.find("dst_vocab");

    // Check vocab paths are provided
    if (srcVocabIter == config_.end() ||
        !std::holds_alternative<std::string>(srcVocabIter->second) ||
        std::get<std::string>(srcVocabIter->second).empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[TRANSLATION MODEL] ERROR: Source vocab path not provided");
      throw std::runtime_error("Source vocab path required for Bergamot");
    }

    if (dstVocabIter == config_.end() ||
        !std::holds_alternative<std::string>(dstVocabIter->second) ||
        std::get<std::string>(dstVocabIter->second).empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[TRANSLATION MODEL] ERROR: Destination vocab path not provided");
      throw std::runtime_error("Destination vocab path required for Bergamot");
    }

    params.src_vocab_path = std::get<std::string>(srcVocabIter->second);
    params.dst_vocab_path = std::get<std::string>(dstVocabIter->second);

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Model path: " + params.model_path);
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Src vocab: " + params.src_vocab_path);
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Dst vocab: " + params.dst_vocab_path);

    // Build the freshly-loaded Bergamot context outside the lock so the
    // heavy bergamotInit call doesn't serialize against
    // getActiveBackendName(); commit it under mtx_ so any concurrent reader
    // sees a consistent context state. Mirrors the GGML path below.
    std::unique_ptr<bergamot_context, decltype(&bergamotFree)> freshBergamotCtx(
        bergamotInit(modelPath_.c_str(), params), &bergamotFree);

    if (freshBergamotCtx == nullptr) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[TRANSLATION MODEL] ERROR: Failed to initialize Bergamot backend!");
      throw std::runtime_error("Failed to load model with Bergamot backend");
    }

    {
      std::scoped_lock<std::mutex> lock(mtx_);
      bergamotCtx_ = std::move(freshBergamotCtx);
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "[TRANSLATION MODEL] Bergamot backend loaded successfully");
    return;
  }
#endif

  // GGML backend
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[TRANSLATION MODEL] Loading with GGML backend");

  nmt_context_params params = nmt_context_default_params();
  params.use_gpu = useGpu_;
  params.gpu_backend = gpuBackend_;
  params.gpu_device = gpuDevice_;
  params.main_gpu = mainGpu_;
  params.legacy_gpu_selection = legacyGpuSelection_;
  params.op_offload_min_batch = opOffloadMinBatch_;

  std::ostringstream oss;
  oss << "[TRANSLATION MODEL] use_gpu=" << (useGpu_ ? "true" : "false")
      << ", gpu_device=" << gpuDevice_;
  if (!gpuBackend_.empty()) {
    oss << ", gpu_backend='" << gpuBackend_ << "'";
  }
  if (opOffloadMinBatch_ >= 0) {
    oss << ", op_offload_min_batch=" << opOffloadMinBatch_;
  }
  QLOG(qvac_lib_inference_addon_cpp::logger::Priority::INFO, oss.str());

  // Build the freshly-loaded context outside the lock so the heavy
  // nmtInitFromFileWithParams call doesn't serialize against
  // getActiveBackendName(). Then commit nmtCtx_ + activeBackendName_ together
  // under mtx_ so any concurrent reader sees a consistent (ctx, name) pair.
  std::unique_ptr<nmt_context, decltype(&nmt_free)> freshCtx(
      nmtInitFromFileWithParams(modelPath_.c_str(), params), &nmt_free);

  std::ostringstream ctxMsg;
  ctxMsg << "[TRANSLATION MODEL] nmtInitFromFileWithParams() returned, ctx="
         << (void*)freshCtx.get();
  QLOG(qvac_lib_inference_addon_cpp::logger::Priority::INFO, ctxMsg.str());

  if (freshCtx == nullptr) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "[TRANSLATION MODEL] ERROR: nmtCtx_ is NULL!");
    throw std::runtime_error("Failed to load model");
  }

  std::string cachedName = "CPU";
  std::string cachedDescription;
  if (freshCtx->state != nullptr) {
    for (ggml_backend_t backend : freshCtx->state->backends) {
      if (backend == nullptr) {
        continue;
      }
      ggml_backend_dev_t dev = ggml_backend_get_device(backend);
      if (dev == nullptr) {
        continue;
      }
      if (ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_CPU) {
        continue;
      }
      const char* name = ggml_backend_dev_name(dev);
      if (name != nullptr) {
        cachedName = std::string(name);
      }
      const char* desc = ggml_backend_dev_description(dev);
      if (desc != nullptr) {
        cachedDescription = sanitizePrintableAscii(std::string(desc));
      }
      break;
    }
  }

  {
    std::scoped_lock<std::mutex> lock(mtx_);
    nmtCtx_ = std::move(freshCtx);
    activeBackendName_ = std::move(cachedName);
    activeBackendDescription_ = std::move(cachedDescription);
    isFirstSentence_ = true;
    srcLang_.clear();
    tgtLang_.clear();
  }

  updateConfig();

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[TRANSLATION MODEL] GGML backend loaded successfully");
}

void TranslationModel::reload() {
  unload();
  load();
}

void TranslationModel::saveLoadParams(const std::string& modelPath) {
  modelPath_ = modelPath;
}

void TranslationModel::reset() const {
  std::scoped_lock<std::mutex> scopedLock(mtx_);
#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT && bergamotCtx_) {
    bergamotResetRuntimeStats(bergamotCtx_.get());
    return;
  }
#endif

  if (nmtCtx_) {
    nmtResetRuntimeStats(nmtCtx_.get());
    nmtResetState(nmtCtx_.get());
  }
  isFirstSentence_ = true;
}

bool TranslationModel::isLoaded() const {
#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    return bergamotCtx_ != nullptr;
  }
#endif
  return nmtCtx_ != nullptr;
}

std::string TranslationModel::indictransPreProcess(const std::string& text) {
  std::string input = text;
  const std::string kDelimiter = " ";

  if (isFirstSentence_) {
    std::string word1;
    std::string word2;
    std::string::size_type start = 0;
    std::string::size_type end = 0;
    int counter = 0;

    start = input.find_first_not_of(kDelimiter, end);
    if (start != std::string::npos) {
      end = input.find(kDelimiter, start);
      word1 = input.substr(start, end - start);
      counter++;

      start = input.find_first_not_of(kDelimiter, end);
      if (start != std::string::npos) {
        end = input.find(kDelimiter, start);
        word2 = input.substr(start, end - start);
        counter++;
      }
    }

    if (counter >= 2) {
      srcLang_ = word1;
      tgtLang_ = word2;
      isFirstSentence_ = false;

      input = input.erase(0, end);
    }
  } else {
    std::string::size_type end = 0;
    end = input.find(kDelimiter, 0);
    std::string temp = input.substr(0, end);

    if (temp == srcLang_) {
      end = input.find(tgtLang_, 0) + tgtLang_.size();
      input = input.erase(0, end);
    }
  }

  if (!srcLang_.empty() && !tgtLang_.empty()) {
    std::string result;
    result.reserve(srcLang_.size() + tgtLang_.size() + input.size() + 2);
    result.append(srcLang_).append(" ").append(tgtLang_).append(" ").append(
        input);
    input = std::move(result);
  }

  return input;
}

std::any TranslationModel::process(const std::any& input) {
  std::scoped_lock<std::mutex> scopedLock(mtx_);

  if (const auto* inputString = std::any_cast<std::string>(&input)) {
    return processString(*inputString);
  }
  if (const auto* inputBatch =
          std::any_cast<std::vector<std::string>>(&input)) {
    return processBatch(*inputBatch);
  }
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
      "[TRANSLATION MODEL] ERROR: Invalid input type!");
  throw std::runtime_error("Invalid Input type");
}

void TranslationModel::cancel() const { reset(); }
std::string TranslationModel::processString(const std::string& text) {
#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    if (!bergamotCtx_) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "Attempted to process text without a Bergamot model loaded");
      return "";
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "[PROCESS] Processing with Bergamot backend, text length: " +
            std::to_string(text.length()));

    bool allAreSpace = std::all_of( // NOLINT(modernize-use-ranges)
        text.begin(),
        text.end(),
        [](unsigned char chr) { return std::isspace(chr); });
    if (allAreSpace) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "[PROCESS] Text is all spaces, returning empty");
      return "";
    }

    std::string output = bergamotTranslate(bergamotCtx_.get(), text.c_str());
    return output;
  }
#endif

  // GGML backend
  if (!nmtCtx_) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "Attempted to process text without a model loaded");
    return "";
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "[PROCESS] Processing with GGML backend, text length: " +
          std::to_string(text.length()));

  bool allAreSpace = std::all_of( // NOLINT(modernize-use-ranges)
      text.begin(),
      text.end(),
      [](unsigned char chr) { return std::isspace(chr); });
  if (allAreSpace) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "[PROCESS] Text is all spaces, returning empty");
    return "";
  }

  std::string input = text;
  if (nmt_model_is_indictrans(nmtCtx_.get())) {
    input = indictransPreProcess(text);
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
      "[PROCESS] Input to model: \"" + input + "\"");

  std::string output;
  if (translateOnce(input, output)) {
    return output;
  }

  // Too long for one pass: translate sentence by sentence, keeping the
  // IndicTrans language tags on each sentence.
  std::string prefix;
  std::string body = input;
  if (!srcLang_.empty() && !tgtLang_.empty()) {
    const std::string tags = srcLang_ + " " + tgtLang_ + " ";
    if (body.compare(0, tags.size(), tags) == 0) {
      prefix = tags;
      body.erase(0, tags.size());
    }
  }

  const std::vector<std::string> sentences = splitIntoSentences(body);
  if (sentences.size() <= 1) {
    throw std::runtime_error(
        "Input is too long to translate in one pass and has no sentence "
        "boundary to split at");
  }

  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[PROCESS] Input too long for one pass, translating " +
          std::to_string(sentences.size()) + " sentences separately");

  std::string joined;
  for (const std::string& sentence : sentences) {
    std::string piece;
    if (!translateOnce(prefix + sentence, piece)) {
      throw std::runtime_error(
          "A sentence is too long to translate in one pass");
    }
    if (!joined.empty() && !piece.empty()) {
      joined += ' ';
    }
    joined += piece;
  }
  return joined;
}

bool TranslationModel::translateOnce(
    const std::string& input, std::string& output) {
  nmtResetState(nmtCtx_.get());
  const int result = nmt_full(nmtCtx_.get(), input.c_str());
  if (result == kNmtErrInputTooLong) {
    return false;
  }
  if (result != 0) {
    throw std::runtime_error(
        "Translation failed (nmt_full returned " + std::to_string(result) +
        ")");
  }
  if (!nmtOutputComplete(nmtCtx_.get())) {
    return false;
  }
  output = nmt_get_output(nmtCtx_.get());
  return true;
}

std::vector<std::string>
TranslationModel::splitIntoSentences(const std::string& text) {
  // Sentence ends that the IndicTrans2 preprocessing passes through: danda
  // and double danda (every Brahmic script is transliterated to Devanagari),
  // the Arabic full stop and question mark (Urdu, Kashmiri and Sindhi in
  // Perso-Arabic script), the Ol Chiki mucaad (Santali) and the Meetei Mayek
  // cheikhei (Manipuri).
  static const std::vector<std::string> kMultiByteTerminators = {
      "\xE0\xA5\xA4",  // U+0964 DEVANAGARI DANDA
      "\xE0\xA5\xA5",  // U+0965 DEVANAGARI DOUBLE DANDA
      "\xDB\x94",      // U+06D4 ARABIC FULL STOP
      "\xD8\x9F",      // U+061F ARABIC QUESTION MARK
      "\xE1\xB1\xBE",  // U+1C7E OL CHIKI PUNCTUATION MUCAAD
      "\xE1\xB1\xBF",  // U+1C7F OL CHIKI PUNCTUATION DOUBLE MUCAAD
      "\xEA\xAF\xAB"}; // U+ABEB MEETEI MAYEK CHEIKHEI
  static const std::vector<std::string> kMultiByteClosers = {
      "\xE2\x80\x9D", // U+201D RIGHT DOUBLE QUOTATION MARK
      "\xE2\x80\x99", // U+2019 RIGHT SINGLE QUOTATION MARK
      "\xC2\xBB"};    // U+00BB RIGHT-POINTING DOUBLE ANGLE QUOTATION MARK
  // Words that end in '.' without ending a sentence.
  static const std::vector<std::string> kAbbreviations = {
      "Dr",  "Mr",  "Mrs", "Ms", "Prof", "Sr",  "Jr", "St",  "Mt",  "vs",
      "etc", "e.g", "i.e", "No", "Inc",  "Ltd", "Co", "Gen", "Gov", "Rev"};
  auto isSpace = [](unsigned char chr) { return std::isspace(chr) != 0; };

  std::vector<std::string> sentences;
  auto push = [&](size_t begin, size_t end) {
    while (begin < end && isSpace(text[begin])) {
      ++begin;
    }
    while (end > begin && isSpace(text[end - 1])) {
      --end;
    }
    if (end > begin) {
      sentences.emplace_back(text.substr(begin, end - begin));
    }
  };

  // A '.' ends a sentence unless the word before it is an abbreviation or a
  // single letter (an initial), or the next word starts in lower case.
  auto periodEndsSentence = [&](size_t dot, size_t next) {
    size_t wordBegin = dot;
    while (wordBegin > 0 && !isSpace(text[wordBegin - 1])) {
      --wordBegin;
    }
    const std::string word = text.substr(wordBegin, dot - wordBegin);
    if (word.size() == 1 && std::isalpha(static_cast<unsigned char>(word[0]))) {
      return false;
    }
    if (std::find(kAbbreviations.begin(), kAbbreviations.end(), word) !=
        kAbbreviations.end()) {
      return false;
    }
    return next >= text.size() ||
           !std::islower(static_cast<unsigned char>(text[next]));
  };

  // If a closing quote or bracket follows pos, possibly after spaces, returns
  // the position just past it, else 0. A straight double quote closes only
  // when the sentence that begins at sentenceBegin has an open one.
  auto closingPunctuationEnd = [&](size_t sentenceBegin, size_t pos) -> size_t {
    while (pos < text.size() && isSpace(text[pos])) {
      ++pos;
    }
    if (pos >= text.size()) {
      return 0;
    }
    if (text[pos] == '"') {
      const auto quotes = std::count(
          text.begin() + static_cast<std::ptrdiff_t>(sentenceBegin),
          text.begin() + static_cast<std::ptrdiff_t>(pos),
          '"');
      return quotes % 2 == 1 ? pos + 1 : 0;
    }
    if (text[pos] == ')' || text[pos] == ']' || text[pos] == '}') {
      return pos + 1;
    }
    for (const std::string& closer : kMultiByteClosers) {
      if (text.compare(pos, closer.size(), closer) == 0) {
        return pos + closer.size();
      }
    }
    return 0;
  };

  size_t start = 0;
  for (size_t i = 0; i < text.size(); ++i) {
    size_t terminatorEnd = 0;
    if (text[i] == '.' || text[i] == '!' || text[i] == '?') {
      terminatorEnd = i + 1;
    } else {
      for (const std::string& terminator : kMultiByteTerminators) {
        if (text.compare(i, terminator.size(), terminator) == 0) {
          terminatorEnd = i + terminator.size();
          break;
        }
      }
    }
    if (terminatorEnd == 0) {
      continue;
    }
    // Closing quotes and brackets after the sentence end belong to the
    // sentence. The preprocessing pads punctuation with spaces, so they can
    // follow it after a space: She said " Stop . " He ran .
    size_t sentenceEnd = terminatorEnd;
    for (size_t closerEnd = closingPunctuationEnd(start, sentenceEnd);
         closerEnd != 0;
         closerEnd = closingPunctuationEnd(start, sentenceEnd)) {
      sentenceEnd = closerEnd;
    }
    if (sentenceEnd >= text.size() || !isSpace(text[sentenceEnd])) {
      continue;
    }
    size_t next = sentenceEnd;
    while (next < text.size() && isSpace(text[next])) {
      ++next;
    }
    if (text[i] == '.' && !periodEndsSentence(i, next)) {
      continue;
    }
    push(start, sentenceEnd);
    start = sentenceEnd;
    i = sentenceEnd - 1;
  }
  push(start, text.size());
  return sentences;
}

std::vector<std::string>
TranslationModel::processBatch(const std::vector<std::string>& texts) {
#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    if (!bergamotCtx_) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "Attempted to process text without a Bergamot model loaded");
      return {};
    }

    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
        "[PROCESS-BATCH] Processing batches with Bergamot backend for " +
            std::to_string(texts.size()) + " batches.");

    // A blank or whitespace-only text translates to "" in its own slot, as on
    // the GGML path; the other texts go to Bergamot together.
    std::vector<std::string> results(texts.size());
    std::vector<std::string> nonBlank;
    std::vector<size_t> positions;
    for (size_t i = 0; i < texts.size(); ++i) {
      const auto& text = texts[i];
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "[PROCESS] Processing each text with Bergamot backend, text "
          "length: " +
              std::to_string(text.length()));
      bool allAreSpace = std::all_of( // NOLINT(modernize-use-ranges)
          text.begin(),
          text.end(),
          [](unsigned char chr) { return std::isspace(chr); });
      if (!allAreSpace) {
        nonBlank.push_back(text);
        positions.push_back(i);
      }
    }

    if (nonBlank.size() < texts.size()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::DEBUG,
          "[PROCESS-BATCH] " + std::to_string(texts.size() - nonBlank.size()) +
              " text(s) are all spaces and translate to empty strings");
    }
    if (nonBlank.empty()) {
      return results;
    }

    auto result = bergamotTranslateBatch(bergamotCtx_.get(), nonBlank);
    if (!result.error.empty()) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "[PROCESS_BATCH] Error: " + result.error);
    }
    for (size_t i = 0; i < positions.size() && i < result.translations.size();
         ++i) {
      results[positions[i]] = std::move(result.translations[i]);
    }
    return results;
  }
#endif
  // GGML backend: process one-by-one
  std::vector<std::string> results;
  results.reserve(texts.size());
  for (const auto& text : texts) {
    results.push_back(processString(text));
  }
  return results;
}

qvac_lib_inference_addon_cpp::RuntimeStats TranslationModel::runtimeStats()
    const { // NOLINT(readability-convert-member-functions-to-static)
#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    if (!bergamotCtx_) {
      return {};
    }

    double encodeTime = 0.0;
    double decodeTime = 0.0;
    int totalTokens = 0;

    if (bergamotGetRuntimeStats(
            bergamotCtx_.get(), &encodeTime, &decodeTime, &totalTokens) == 0) {
      // For Bergamot: totalTime = decodeTime (no separate encode phase)
      double totalTime = decodeTime;
      // TPS = tokens per second (total tokens / total time)
      double tps = (totalTime > 0) ? totalTokens / totalTime : 0.0;

      return {
          std::make_pair(
              "totalTokens",
              qvac_lib_inference_addon_cpp::RuntimeStatValue(
                  static_cast<int64_t>(totalTokens))),
          std::make_pair(
              "totalTime",
              qvac_lib_inference_addon_cpp::RuntimeStatValue(totalTime)),
          std::make_pair(
              "decodeTime",
              qvac_lib_inference_addon_cpp::RuntimeStatValue(decodeTime)),
          std::make_pair(
              "TPS", qvac_lib_inference_addon_cpp::RuntimeStatValue(tps))};
    }

    return {};
  }
#endif

  // GGML backend
  if (!nmtCtx_) {
    return {};
  }

  double encodeTime = 0.0;
  double decodeTime = 0.0;
  int totalTokens = 0;

  if (nmtGetRuntimeStats(
          nmtCtx_.get(), &encodeTime, &decodeTime, &totalTokens) == 0) {
    // TTFT = encodeTime in milliseconds (time before first output token)
    double ttft =
        encodeTime *
        1000.0; // NOLINT(cppcoreguidelines-avoid-magic-numbers,readability-magic-numbers)
    // TPS = tokens per second (total tokens / total time)
    double totalTime = encodeTime + decodeTime;
    double tps = (totalTime > 0) ? totalTokens / totalTime : 0.0;

    return {
        std::make_pair(
            "totalTokens",
            qvac_lib_inference_addon_cpp::RuntimeStatValue(
                static_cast<int64_t>(totalTokens))),
        std::make_pair(
            "totalTime",
            qvac_lib_inference_addon_cpp::RuntimeStatValue(
                encodeTime + decodeTime)),
        std::make_pair(
            "encodeTime",
            qvac_lib_inference_addon_cpp::RuntimeStatValue(encodeTime)),
        std::make_pair(
            "decodeTime",
            qvac_lib_inference_addon_cpp::RuntimeStatValue(decodeTime)),
        std::make_pair(
            "TTFT", qvac_lib_inference_addon_cpp::RuntimeStatValue(ttft)),
        std::make_pair(
            "TPS", qvac_lib_inference_addon_cpp::RuntimeStatValue(tps))};
  }

  return {};
}

TranslationModel::~TranslationModel() { unload(); }

std::unordered_map<std::string, std::variant<double, int64_t, std::string>>
TranslationModel::getConfig() const {
  return config_;
}

void TranslationModel::
    setConfig( // NOLINT(readability-function-cognitive-complexity)
        std::unordered_map<
            std::string, std::variant<double, int64_t, std::string>>
            config) {
  const auto canonical = config.find("main-gpu");
  const auto alias = config.find("main_gpu");
  if (canonical != config.end() && alias != config.end()) {
    throw std::invalid_argument("Use only one of main-gpu and main_gpu");
  }
  NmtMainGpu mainGpu;
  const auto selector = canonical != config.end() ? canonical : alias;
  if (selector != config.end()) {
    for (const auto* legacy :
         {"gpu_backend",
          "gpuBackend",
          "gpubackend",
          "gpu_device",
          "gpuDevice",
          "gpudevice"}) {
      if (config.contains(legacy)) {
        throw std::invalid_argument(
            "main-gpu cannot be combined with legacy GPU selectors");
      }
    }
    if (const auto* asString = std::get_if<std::string>(&selector->second)) {
      std::string normalized = *asString;
      std::ranges::transform(
          normalized, normalized.begin(), [](unsigned char chr) {
            return static_cast<char>(std::tolower(chr));
          });
      if (normalized == "dedicated" || normalized == "integrated") {
        mainGpu = normalized;
      } else {
        const char* begin = normalized.data();
        const char* end = begin + normalized.size();
        if (begin != end && *begin == '+') {
          ++begin;
          if (begin == end || *begin < '0' || *begin > '9') {
            throw std::invalid_argument(
                "main-gpu must be a 32-bit integer registry index, "
                "'dedicated', or 'integrated'");
          }
        }
        int32_t index = 0;
        const auto parsed = std::from_chars(begin, end, index);
        if (parsed.ec != std::errc{} || parsed.ptr != end) {
          throw std::invalid_argument(
              "main-gpu must be a 32-bit integer registry index, "
              "'dedicated', or 'integrated'");
        }
        mainGpu = static_cast<int64_t>(index);
      }
    } else {
      constexpr double maxIndex = 2147483647.0;
      const double value =
          std::holds_alternative<int64_t>(selector->second)
              ? static_cast<double>(std::get<int64_t>(selector->second))
              : std::get<double>(selector->second);
      if (!std::isfinite(value) || value < -2147483648.0 || value > maxIndex ||
          std::floor(value) != value) {
        throw std::invalid_argument(
            "main-gpu must be a 32-bit integer registry index, "
            "'dedicated', or 'integrated'");
      }
      mainGpu = static_cast<int64_t>(value);
    }
  }
  if (selector != config.end()) {
    gpuBackend_.clear();
    gpuDevice_ = 0;
    mainGpu_ = std::move(mainGpu);
    legacyGpuSelection_ = false;
  } else {
    mainGpu_ = std::monostate{};
    legacyGpuSelection_ = false;
  }
  config_ = std::move(config);

  // use_gpu is lifted out of the generic map because it must be applied
  // BEFORE load() — the GGML/Bergamot backend picks it up from useGpu_ at
  // init time, and updateConfig() below is a no-op until nmtCtx_ exists.
  // getConfigMap() stores booleans as int64 {0,1}, so accept either int64
  // or double (0.0/1.0) for defensiveness.
  if (auto iter = config_.find("use_gpu"); iter != config_.end()) {
    bool value = false;
    bool parsed = false;
    if (const auto* asInt = std::get_if<int64_t>(&iter->second)) {
      value = (*asInt != 0);
      parsed = true;
    } else if (const auto* asDouble = std::get_if<double>(&iter->second)) {
      value = (*asDouble != 0.0);
      parsed = true;
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'use_gpu' config value is not a "
          "boolean/number; ignoring");
    }
    if (parsed) {
      setUseGpu(value);
    }
  }

  // Same pre-load lift for gpu_backend — the ggml device selector in
  // nmt_backend_init_gpu reads it at init time. Accepts strings like
  // "vulkan", "vulkan0", "opencl", "metal" (case-insensitive substring).
  if (auto iter = config_.find("gpu_backend"); iter != config_.end()) {
    if (const auto* asString = std::get_if<std::string>(&iter->second)) {
      setGpuBackend(*asString);
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'gpu_backend' config value is not a string; "
          "ignoring");
    }
  }

  // Same pre-load lift for gpu_device — ordinal among matching devices.
  // Cap to a small upper bound to keep the per-device-loop counter (`int`)
  // safely away from overflow and to reject obviously-bogus inputs.
  static constexpr int64_t kMaxGpuDevice = 64;
  if (auto iter = config_.find("gpu_device"); iter != config_.end()) {
    if (const auto* asInt = std::get_if<int64_t>(&iter->second)) {
      const int64_t val = *asInt;
      if (val < 0 || val > kMaxGpuDevice) {
        QLOG(
            qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
            "[TRANSLATION MODEL] 'gpu_device' int value out of range "
            "[0, 64]; ignoring");
      } else {
        setGpuDevice(static_cast<int>(val));
      }
    } else if (const auto* asDouble = std::get_if<double>(&iter->second)) {
      double val = *asDouble;
      if (std::isfinite(val) && val >= 0.0 &&
          val <= static_cast<double>(kMaxGpuDevice)) {
        if (val != std::floor(val)) {
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
              "[TRANSLATION MODEL] 'gpu_device' double has fractional part; "
              "truncating toward zero");
        }
        setGpuDevice(static_cast<int>(val));
      } else {
        QLOG(
            qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
            "[TRANSLATION MODEL] 'gpu_device' double value out of range "
            "[0, 64]; ignoring");
      }
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'gpu_device' config value is not a number; "
          "ignoring");
    }
  }

  if (auto iter = config_.find("op_offload_min_batch"); iter != config_.end()) {
    if (const auto* asInt = std::get_if<int64_t>(&iter->second)) {
      auto clamped = std::clamp(
          *asInt, static_cast<int64_t>(0), static_cast<int64_t>(INT_MAX));
      setOpOffloadMinBatch(static_cast<int>(clamped));
    } else if (const auto* asDouble = std::get_if<double>(&iter->second)) {
      if (std::isfinite(*asDouble)) {
        auto clamped = std::clamp(
            static_cast<int64_t>(*asDouble),
            static_cast<int64_t>(0),
            static_cast<int64_t>(INT_MAX));
        setOpOffloadMinBatch(static_cast<int>(clamped));
      }
    } else {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
          "[TRANSLATION MODEL] 'op_offload_min_batch' config value is not a "
          "number; ignoring");
    }
  }

  updateConfig();
}

void TranslationModel::setUseGpu(bool useGpu) { useGpu_ = useGpu; }

void TranslationModel::setGpuBackend(const std::string& gpuBackend) {
  mainGpu_ = std::monostate{};
  // Tight allowlist — every valid ggml device name substring fits in
  // [a-zA-Z0-9_-]. Rejecting other printable chars (quotes, equals, spaces,
  // etc.) prevents log-line spoofing in messages that embed the value.
  static constexpr size_t kMaxGpuBackendLen = 64;
  std::string sanitized;
  sanitized.reserve(std::min(gpuBackend.size(), kMaxGpuBackendLen));
  for (size_t i = 0; i < gpuBackend.size() && i < kMaxGpuBackendLen; ++i) {
    auto chr = static_cast<unsigned char>(gpuBackend[i]);
    const bool allowed = (chr >= 'a' && chr <= 'z') ||
                         (chr >= 'A' && chr <= 'Z') ||
                         (chr >= '0' && chr <= '9') || chr == '_' || chr == '-';
    if (allowed) {
      sanitized.push_back(static_cast<char>(chr));
    }
  }
  if (sanitized.size() != gpuBackend.size()) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "[TRANSLATION MODEL] gpu_backend rejected — contains disallowed "
        "characters (only [a-zA-Z0-9_-] accepted); ignoring");
    return;
  }
  gpuBackend_ = std::move(sanitized);
}

void TranslationModel::setGpuDevice(int gpuDevice) {
  mainGpu_ = std::monostate{};
  legacyGpuSelection_ = true;
  if (gpuDevice < 0) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "[TRANSLATION MODEL] gpu_device is negative; clamping to 0");
    gpuDevice_ = 0;
  } else {
    gpuDevice_ = gpuDevice;
  }
}

void TranslationModel::setOpOffloadMinBatch(int opOffloadMinBatch) {
  opOffloadMinBatch_ = opOffloadMinBatch;
}

void TranslationModel::updateConfig() {
  if (nmtCtx_) {
    auto setInt64Param = [&](const std::string& key, auto setter) {
      auto iter = config_.find(key);
      if (iter != config_.end()) {
        if (std::holds_alternative<int64_t>(iter->second)) {
          (nmtCtx_.get()->*setter)(std::get<int64_t>(iter->second));
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "Set " + key + " to " +
                  std::to_string(std::get<int64_t>(iter->second)));

        } else {
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
              "Error: Invalid type for parameter '" + key + "'. Expected int");
        }
      }
    };

    auto setDoubleParam = [&](const std::string& key, auto setter) {
      auto iter = config_.find(key);
      if (iter != config_.end()) {
        if (std::holds_alternative<double>(iter->second)) {
          (nmtCtx_.get()->*setter)(std::get<double>(iter->second));
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "Set " + key + " to " +
                  std::to_string(std::get<double>(iter->second)));
        } else if (std::holds_alternative<int64_t>(iter->second)) {
          // Auto-convert int to double for convenience
          auto value = static_cast<double>(std::get<int64_t>(iter->second));
          (nmtCtx_.get()->*setter)(value);
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "Set " + key + " to " + std::to_string(value));
        } else {
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
              "Error: Invalid type for parameter '" + key +
                  "'. Expected float");
        }
      }
    };

    setInt64Param("beamsize", &nmt_context::setBeamSize);
    setDoubleParam("lengthpenalty", &nmt_context::setLengthPenalty);
    setInt64Param("maxlength", &nmt_context::setMaxLength);
    setDoubleParam("repetitionpenalty", &nmt_context::setRepetitionPenalty);
    setInt64Param("norepeatngramsize", &nmt_context::setNoRepeatNgramSize);
    setDoubleParam("temperature", &nmt_context::setTemperature);
    setInt64Param("topk", &nmt_context::setTopK);
    setDoubleParam("topp", &nmt_context::setTopP);
  }
}

std::string TranslationModel::getActiveBackendName() const {
  std::scoped_lock<std::mutex> scopedLock(mtx_);

#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    return bergamotCtx_ ? std::string("Bergamot-CPU") : std::string("Unloaded");
  }
#endif

  if (!nmtCtx_) {
    return "Unloaded";
  }

  return activeBackendName_;
}

std::string TranslationModel::getActiveBackendDescription() const {
  std::scoped_lock<std::mutex> scopedLock(mtx_);

#ifdef HAVE_BERGAMOT
  if (backendType_ == BackendType::BERGAMOT) {
    return "";
  }
#endif

  if (!nmtCtx_) {
    return "";
  }

  return activeBackendDescription_;
}

} // namespace qvac_lib_inference_addon_nmt
