#pragma once

#include <cstddef>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Forward declare bergamot types
namespace marian {
class Options;
} // namespace marian
namespace marian::bergamot {
class BlockingService;
class TranslationModel;
class TextProcessor;
class Vocabs;
class Response;
struct ResponseOptions;
} // namespace marian::bergamot

struct BergamotGgmlRuntime;

// Wrapper for bergamot translator
struct bergamot_context { // NOLINT(readability-identifier-naming)
  std::shared_ptr<marian::bergamot::BlockingService> service;
  std::shared_ptr<marian::bergamot::TranslationModel> model;
  std::shared_ptr<BergamotGgmlRuntime> ggmlRuntime;

  // Target-language prefix put on every piece Bergamot decodes (see
  // bergamot_params::target_prefix). Empty: inputs go to Bergamot unchanged.
  std::string target_prefix;
  // The model's options, its source vocabulary and one sentence splitter per
  // wrap length, used to cut inputs the way Bergamot does before tagging the
  // pieces. Only set when target_prefix is.
  std::shared_ptr<marian::Options> options;
  std::shared_ptr<marian::bergamot::Vocabs> vocabs;
  std::map<size_t, std::shared_ptr<marian::bergamot::TextProcessor>> splitters;
  size_t max_length_break =
      128; // NOLINT(cppcoreguidelines-avoid-magic-numbers,readability-magic-numbers)

  // Runtime statistics
  double total_encode_time = 0.0;
  double total_decode_time = 0.0;
  int total_tokens = 0;
};

struct bergamot_params { // NOLINT(readability-identifier-naming)
  bool use_gpu = false;
  int num_workers = 1;
  int cache_size = 0;
  int beam_size = 1;
  int normalize = 1; // 1 for true, 0 for false
  double max_length_factor =
      2.5; // NOLINT(cppcoreguidelines-avoid-magic-numbers,readability-magic-numbers)
  std::string model_path;
  std::string src_vocab_path;
  std::string dst_vocab_path;
  // Target-language tag the model selects its output language from, such as
  // "##PT" (TranslatePsy Nano en-xx packs) or ">>por<<" (Firefox en→pt).
  // Bergamot splits each input into sentences and wraps long ones before
  // decoding the pieces independently, so a tag written once at the start of
  // an input only reaches its first piece. With a prefix set, the addon splits
  // and wraps inputs itself, the same way, and puts the prefix on every piece.
  // An input that starts with its own tag of the same form ("##XX" or
  // ">>xxx<<") keeps that tag on all of its pieces instead.
  std::string target_prefix;
};

struct bergamot_batch_result { // NOLINT(readability-identifier-naming)
  std::vector<std::string> translations;
  std::vector<bool>
      success;       // true if particular index is translated successfully.
  std::string error; // Error Message
};

// Initialize bergamot context from model path. Returns nullptr when the model
// fails to load; throws std::invalid_argument for a target_prefix too long to
// fit one Bergamot segment.
bergamot_context*
bergamotInit(const char* modelPath, const bergamot_params& params);

// Translate text
std::string bergamotTranslate(bergamot_context* ctx, const char* input);

// Translate batch of Text
bergamot_batch_result bergamotTranslateBatch(
    bergamot_context* ctx, const std::vector<std::string>& texts);

// Get runtime statistics
int bergamotGetRuntimeStats(
    bergamot_context* ctx, double* encodeTime, double* decodeTime,
    int* totalTokens);

// Reset runtime statistics
void bergamotResetRuntimeStats(bergamot_context* ctx);

// Free bergamot context
void bergamotFree(bergamot_context* ctx);

namespace bergamot_target_prefix {

/// Checks a configured target prefix: one non-empty token with no whitespace.
/// Returns an error message, or an empty string when it is usable.
std::string validate(std::string_view prefix);

/// The tag an input starts with when it has the same form as `prefix`
/// ("##XX" or ">>xxx<<"), followed by whitespace or the end of the input.
/// Leading whitespace before the tag is allowed. `tagEnd` receives the offset
/// just past the tag.
std::optional<std::string>
leadingTag(std::string_view input, std::string_view prefix, size_t& tagEnd);

/// Removes `tag`, the tag a piece was decoded with, when the model echoed it at
/// the start of the decoded piece, plus the whitespace after it. A ">>xxx<<"
/// tag also matches its echo with whitespace before the closing "<<". Any
/// other leading text, including a different tag, is kept.
std::string stripEchoedTag(std::string_view output, std::string_view tag);

/// One input cut into the pieces Bergamot decodes. `gaps` holds the source
/// text around them: gaps[i] comes before pieces[i] and gaps.back() after the
/// last one, so gaps.size() == pieces.size() + 1. `tag` is the tag on every
/// piece: the input's own leading tag, or the configured prefix.
struct Split { // NOLINT(readability-identifier-naming)
  std::vector<std::string> pieces;
  std::vector<std::string> gaps;
  std::string tag;
};

/// Splits `input` into sentences and wraps sentences longer than the wrap
/// length, with Bergamot's own sentence splitter and source vocabulary, and
/// puts the input's tag (its own leading tag, or the configured prefix) on
/// every piece. Every tagged piece fits in one Bergamot segment.
Split split(bergamot_context* ctx, const std::string& input);

/// Joins translated pieces with the source gaps between them, dropping the
/// split's tag where the model echoed it.
std::string join(const Split& split, const std::vector<std::string>& outputs);

} // namespace bergamot_target_prefix
