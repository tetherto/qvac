#include "TranslationModel.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>
#include <climits>
#include <cmath>
#include <cstddef>
#include <filesystem>
#include <functional>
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

  std::string joined;
  auto append = [&joined](const std::string& piece) {
    if (!joined.empty() && !piece.empty()) {
      joined += ' ';
    }
    joined += piece;
  };
  // Splits text that is too long for one pass at the most certain boundaries
  // that give more than one piece, from level `first` on. A piece still too
  // long is split again at the less certain boundaries.
  static constexpr std::array kLevels = {
      SentenceBoundaries::kStrong,
      SentenceBoundaries::kBeforeLowercase,
      SentenceBoundaries::kAll};
  std::function<void(const std::string&, size_t)> translateInPieces =
      [&](const std::string& text, size_t first) {
        for (size_t level = first; level < kLevels.size(); ++level) {
          const std::vector<std::string> pieces =
              splitIntoSentences(text, kLevels[level]);
          if (pieces.size() <= 1) {
            continue;
          }
          QLOG(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "[PROCESS] Too long for one pass, translating " +
                  std::to_string(pieces.size()) + " pieces separately");
          for (const std::string& piece : pieces) {
            std::string output;
            if (translateOnce(prefix + piece, output)) {
              append(output);
            } else {
              translateInPieces(piece, level + 1);
            }
          }
          return;
        }
        throw std::runtime_error(
            first == 0 ? "Input is too long to translate in one pass and has "
                         "no sentence boundary to split at"
                       : "A sentence is too long to translate in one pass");
      };
  translateInPieces(body, 0);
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

std::vector<std::string> TranslationModel::splitIntoSentences(
    const std::string& text, SentenceBoundaries boundaries) {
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

  // Whether a terminator before the word at `next` can end a sentence: unless
  // the boundaries are strong ones only, the word may start in lower case.
  auto lowerCaseAllows = [&](size_t next) {
    return boundaries != SentenceBoundaries::kStrong || next >= text.size() ||
           !std::islower(static_cast<unsigned char>(text[next]));
  };
  // Whether an initial, a capital letter with a '.' attached (J. K.), starts
  // at pos.
  auto initialAt = [&](size_t pos) {
    return pos + 1 < text.size() &&
           std::isupper(static_cast<unsigned char>(text[pos])) != 0 &&
           text[pos + 1] == '.' &&
           (pos + 2 >= text.size() || isSpace(text[pos + 2]));
  };
  // Whether the terminator at `terminator`, followed by whitespace and then
  // `next`, ends a sentence at the given boundaries. A '.' attached to an
  // abbreviation never does. A '.' attached to a single letter is usually an
  // initial (J. K. Rowling), but can end a sentence (Refer to appendix A. See
  // appendix B.), so it is a boundary only at the last level, and only for a
  // capital letter that is not next to another initial and is followed by a
  // word that does not start in lower case.
  auto endsSentence = [&](size_t terminator, size_t next) {
    if (text[terminator] == '.') {
      size_t wordEnd = terminator;
      while (wordEnd > 0 && isSpace(text[wordEnd - 1])) {
        --wordEnd;
      }
      size_t wordBegin = wordEnd;
      while (wordBegin > 0 && !isSpace(text[wordBegin - 1])) {
        --wordBegin;
      }
      const std::string word = text.substr(wordBegin, wordEnd - wordBegin);
      if (wordEnd == terminator && word.size() == 1 &&
          std::isalpha(static_cast<unsigned char>(word[0]))) {
        size_t before = wordBegin;
        while (before > 0 && isSpace(text[before - 1])) {
          --before;
        }
        const bool initialBefore = before >= 2 &&
                                   (before == 2 || isSpace(text[before - 3])) &&
                                   initialAt(before - 2);
        return boundaries == SentenceBoundaries::kAll &&
               std::isupper(static_cast<unsigned char>(word[0])) != 0 &&
               !initialBefore && !initialAt(next) &&
               (next >= text.size() ||
                std::islower(static_cast<unsigned char>(text[next])) == 0);
      }
      if (std::find(kAbbreviations.begin(), kAbbreviations.end(), word) !=
          kAbbreviations.end()) {
        return wordEnd != terminator && boundaries == SentenceBoundaries::kAll;
      }
    } else if (text[terminator] != '!' && text[terminator] != '?') {
      return true;
    }
    return lowerCaseAllows(next);
  };

  auto isAlnumAt = [&](size_t pos) {
    return pos < text.size() &&
           std::isalnum(static_cast<unsigned char>(text[pos])) != 0;
  };
  auto isSpaceOrEdge = [&](size_t pos) {
    return pos >= text.size() || isSpace(text[pos]);
  };

  // If a sentence terminator starts at pos, returns the position just past
  // it, else 0.
  auto terminatorEndAt = [&](size_t pos) -> size_t {
    if (text[pos] == '.' || text[pos] == '!' || text[pos] == '?') {
      return pos + 1;
    }
    for (const std::string& terminator : kMultiByteTerminators) {
      if (text.compare(pos, terminator.size(), terminator) == 0) {
        return pos + terminator.size();
      }
    }
    return 0;
  };

  // Quotes counted from the start of the current sentence, up to countedTo.
  // A straight double quote always counts. Apostrophes are not quotes:
  // padded text (' Stop . ') has single quotes as separate tokens, except
  // one that starts the text ('Hello , ', after any whitespace the wrapper
  // leaves once the language tags are removed), and apostrophes attached to a
  // word (don 't); in unpadded text ('Stop.') an apostrophe sits between
  // letters (don't). A plural possessive (boys ' dog, boys' dog) looks like a
  // quote; a quote after a word that ends in 's' and before a lower-case word
  // is taken as one only when it closes an open quote (' yes ' and).
  // A quoted passage can span several sentences
  // (She said " Wait . Come back . " He ran .), so a sentence that has no
  // quote of its own before a sentence end continues the passage the
  // sentence before it left open; a sentence with its own quotes is judged
  // by them alone, so that a stray quote affects at most the sentences up to
  // the next quote. A single-quoted passage is carried only when its quote
  // opens a sentence or follows ',' or ':' (see opensQuotation), since
  // apostrophes look like single quotes (' 90s, talkin ' Bill, boys ' dog).
  size_t textBegin = 0;
  while (textBegin < text.size() && isSpace(text[textBegin])) {
    ++textBegin;
  }
  size_t textEnd = text.size();
  while (textEnd > textBegin && isSpace(text[textEnd - 1])) {
    --textEnd;
  }
  struct QuoteCounts {
    size_t from = 0;
    size_t countedTo = 0;
    size_t doubleQuotes = 0;
    size_t paddedSingleQuotes = 0;
    size_t unpaddedSingleQuotes = 0;
    // The sentence began inside a double-quoted passage, and its first
    // double quote closed that passage, at a sentence end (Come back . ")
    // or before a lower-case word (Come back , " he said).
    bool passageOpen = false;
    bool passageClosed = false;
    // The last double quote cannot open a quotation: it is followed by a
    // lower-case word and comes after , . ! or ? (, " he said) or after a
    // number (6 " tall).
    bool lastQuoteCloses = false;
    // The same for straight single quotes, counted padded and unpadded; for
    // them the last counted quote must look like an opening one to carry.
    bool paddedPassageOpen = false;
    bool paddedPassageClosed = false;
    bool lastPaddedOpens = false;
    bool unpaddedPassageOpen = false;
    bool unpaddedPassageClosed = false;
    bool lastUnpaddedOpens = false;
  } counts;
  auto doubleQuoteOpen = [&] {
    return counts.doubleQuotes == 0
               ? counts.passageOpen
               : (counts.doubleQuotes + (counts.passageClosed ? 1 : 0)) % 2 ==
                     1;
  };
  auto singleQuoteOpen = [&](bool padded) {
    const size_t quotes =
        padded ? counts.paddedSingleQuotes : counts.unpaddedSingleQuotes;
    const bool passageOpen =
        padded ? counts.paddedPassageOpen : counts.unpaddedPassageOpen;
    const bool passageClosed =
        padded ? counts.paddedPassageClosed : counts.unpaddedPassageClosed;
    return quotes == 0 ? passageOpen
                       : (quotes + (passageClosed ? 1 : 0)) % 2 == 1;
  };
  // Whether the single quote at q opens a quotation that can span sentences:
  // it starts the text or a sentence, or follows ',' or ':', and the next
  // non-space character is a capital letter. An apostrophe inside a sentence
  // (talkin ' Bill, Guns N ' Roses, Marx ' Capital) never does.
  auto opensQuotation = [&](size_t q) {
    size_t next = q + 1;
    while (next < text.size() && isSpace(text[next])) {
      ++next;
    }
    size_t before = q;
    while (before > 0 && isSpace(text[before - 1])) {
      --before;
    }
    const char prev = before > 0 ? text[before - 1] : '\0';
    return next < text.size() &&
           std::isupper(static_cast<unsigned char>(text[next])) != 0 &&
           (prev == '\0' || prev == ',' || prev == ':' || prev == '.' ||
            prev == '!' || prev == '?');
  };
  // Counts the quotes of the sentence that begins at sentenceBegin up to pos.
  // Called with every sentence end, so a new sentence starts right after the
  // one counted before it.
  auto countQuotes = [&](size_t sentenceBegin, size_t pos) {
    if (counts.from != sentenceBegin) {
      const bool passageOpen = doubleQuoteOpen() && !counts.lastQuoteCloses;
      const bool paddedOpen =
          singleQuoteOpen(true) &&
          (counts.paddedSingleQuotes == 0 || counts.lastPaddedOpens);
      const bool unpaddedOpen =
          singleQuoteOpen(false) &&
          (counts.unpaddedSingleQuotes == 0 || counts.lastUnpaddedOpens);
      counts = QuoteCounts{sentenceBegin, sentenceBegin};
      counts.passageOpen = passageOpen;
      counts.paddedPassageOpen = paddedOpen;
      counts.unpaddedPassageOpen = unpaddedOpen;
    }
    for (; counts.countedTo < pos; ++counts.countedTo) {
      const size_t q = counts.countedTo;
      if (text[q] == '"') {
        const size_t before = q > 0 && isSpace(text[q - 1]) ? q - 1 : q;
        const char prev = before > 0 ? text[before - 1] : '\0';
        const bool beforeLowerCase =
            q + 2 < text.size() && isSpace(text[q + 1]) &&
            std::islower(static_cast<unsigned char>(text[q + 2])) != 0;
        const bool afterPunctuation =
            prev == ',' || prev == '.' || prev == '!' || prev == '?';
        counts.lastQuoteCloses =
            beforeLowerCase &&
            (afterPunctuation ||
             std::isdigit(static_cast<unsigned char>(prev)) != 0);
        // Come back , " he said : the first double quote of a sentence that
        // began inside a passage closes it.
        if (counts.doubleQuotes == 0 && counts.passageOpen && beforeLowerCase &&
            afterPunctuation) {
          counts.passageClosed = true;
        }
        ++counts.doubleQuotes;
      } else if (text[q] == '\'') {
        // s' or s ' followed by a space and a lower-case word.
        const size_t wordEnd = q > 0 && isSpace(text[q - 1]) ? q - 1 : q;
        const bool possessiveShape =
            wordEnd > 0 &&
            (text[wordEnd - 1] == 's' || text[wordEnd - 1] == 'S') &&
            q + 2 < text.size() && isSpace(text[q + 1]) &&
            std::islower(static_cast<unsigned char>(text[q + 2])) != 0;
        // Come back , ' he said : the first single quote of a sentence that
        // began inside a passage closes it.
        const char prev = wordEnd > 0 ? text[wordEnd - 1] : '\0';
        const bool closesBeforeLowerCase =
            (prev == ',' || prev == '.' || prev == '!' || prev == '?') &&
            q + 2 < text.size() && isSpace(text[q + 1]) &&
            std::islower(static_cast<unsigned char>(text[q + 2])) != 0;
        if (q == textBegin ||
            (q > 0 && isSpace(text[q - 1]) && isSpaceOrEdge(q + 1))) {
          if (!possessiveShape || singleQuoteOpen(true)) {
            if (counts.paddedSingleQuotes == 0 && counts.paddedPassageOpen &&
                closesBeforeLowerCase) {
              counts.paddedPassageClosed = true;
            }
            ++counts.paddedSingleQuotes;
            counts.lastPaddedOpens = opensQuotation(q);
          }
        }
        if (!(q > 0 && isAlnumAt(q - 1) && isAlnumAt(q + 1))) {
          if (!possessiveShape || singleQuoteOpen(false)) {
            if (counts.unpaddedSingleQuotes == 0 &&
                counts.unpaddedPassageOpen && closesBeforeLowerCase) {
              counts.unpaddedPassageClosed = true;
            }
            ++counts.unpaddedSingleQuotes;
            counts.lastUnpaddedOpens = opensQuotation(q);
          }
        }
      }
    }
  };

  // If another terminator, or a closing quote or bracket, follows pos,
  // possibly after spaces, returns the position just past it, else 0. A
  // straight quote closes only when the sentence that begins at
  // sentenceBegin has an open one, or ends the text.
  auto sentenceEndContinues = [&](size_t sentenceBegin, size_t pos) -> size_t {
    const size_t afterEnd = pos;
    while (pos < text.size() && isSpace(text[pos])) {
      ++pos;
    }
    if (pos >= text.size()) {
      return 0;
    }
    if (const size_t end = terminatorEndAt(pos); end != 0) {
      return end;
    }
    // A quote that ends the text cannot open a quotation.
    if ((text[pos] == '"' || text[pos] == '\'') && pos + 1 == textEnd) {
      return pos + 1;
    }
    if (text[pos] == '"') {
      // In unpadded text a quote after a space and attached to the next word
      // opens one: tired. "Then.
      if (pos > afterEnd && !isSpaceOrEdge(pos + 1)) {
        return 0;
      }
      countQuotes(sentenceBegin, pos);
      if (!doubleQuoteOpen()) {
        return 0;
      }
      if (counts.doubleQuotes == 0) {
        counts.passageClosed = true;
      }
      return pos + 1;
    }
    if (text[pos] == '\'' && isSpaceOrEdge(pos + 1)) {
      countQuotes(sentenceBegin, pos);
      const bool padded = pos > afterEnd;
      if (!singleQuoteOpen(padded)) {
        return 0;
      }
      const size_t quotes =
          padded ? counts.paddedSingleQuotes : counts.unpaddedSingleQuotes;
      if (quotes == 0) {
        (padded ? counts.paddedPassageClosed : counts.unpaddedPassageClosed) =
            true;
      }
      return pos + 1;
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
    const size_t terminatorEnd = terminatorEndAt(i);
    if (terminatorEnd == 0) {
      continue;
    }
    // Further terminators and closing quotes and brackets after the sentence
    // end belong to the sentence. The preprocessing pads punctuation with
    // spaces, so they can follow it after a space: What ? ! and
    // She said " Stop . " He ran . A further terminator in this run is never
    // after an abbreviation or an initial: an ASCII one ends the sentence
    // unless a lower-case word follows, any other one always does.
    size_t sentenceEnd = terminatorEnd;
    bool laterAsciiTerminator = false;
    bool laterOtherTerminator = false;
    for (size_t end = sentenceEndContinues(start, sentenceEnd); end != 0;
         end = sentenceEndContinues(start, sentenceEnd)) {
      size_t token = sentenceEnd;
      while (isSpace(text[token])) {
        ++token;
      }
      if (terminatorEndAt(token) != 0) {
        const bool ascii =
            text[token] == '.' || text[token] == '!' || text[token] == '?';
        laterAsciiTerminator = laterAsciiTerminator || ascii;
        laterOtherTerminator = laterOtherTerminator || !ascii;
      }
      sentenceEnd = end;
    }
    // Nothing inside the run from i to sentenceEnd is a boundary, so the run
    // is decided once and skipped whole instead of being scanned again from
    // each of its characters.
    if (sentenceEnd >= text.size() || !isSpace(text[sentenceEnd])) {
      i = sentenceEnd - 1;
      continue;
    }
    size_t next = sentenceEnd;
    while (next < text.size() && isSpace(text[next])) {
      ++next;
    }
    if (!endsSentence(i, next) && !laterOtherTerminator &&
        !(laterAsciiTerminator && lowerCaseAllows(next))) {
      i = sentenceEnd - 1;
      continue;
    }
    countQuotes(start, sentenceEnd);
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
