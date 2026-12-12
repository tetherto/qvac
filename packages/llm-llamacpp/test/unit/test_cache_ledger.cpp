#include <deque>
#include <filesystem>
#include <fstream>
#include <optional>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/CacheLedger.hpp"
#include "model-interface/CacheSourceSelection.hpp"
#include "model-interface/SlotStateCache.hpp"
#include "utils/ModelMemoryPolicy.hpp"

namespace cache = qvac_lib_inference_addon_llama::cache;

TEST(CacheLedger, FindsExactTokenAndMediaPrefix) {
  cache::Ledger cached = cache::fromTokens({1, 2});
  cached.entries.push_back(
      {.kind = cache::EntryKind::Media,
       .identity = 42,
       .positions = 8,
       .cacheTokens = 16});
  cached.appendToken(3);

  cache::Ledger edited = cached;
  edited.entries.back().identity = 9;

  EXPECT_EQ(cache::commonPrefix(cached, edited), 3u);
  EXPECT_EQ(cached.positions(3), 10);
  EXPECT_EQ(cached.cacheTokens(3), 18);
}

TEST(CacheLedger, RoundTripsVersionedPayload) {
  cache::Ledger ledger = cache::fromTokens({7, -3});
  ledger.entries.push_back(
      {.kind = cache::EntryKind::Media,
       .identity = static_cast<int64_t>(0xfedcba9876543210ULL),
       .positions = 4,
       .cacheTokens = 12});

  const auto encoded = cache::serialize(ledger, 6, 14);
  const auto decoded = cache::deserialize(encoded.data(), encoded.size());

  EXPECT_EQ(decoded.nPast, 6);
  EXPECT_EQ(decoded.cacheTokens, 14);
  EXPECT_EQ(decoded.ledger.entries, ledger.entries);
}

TEST(CacheLedger, RejectsMarkedCorruption) {
  cache::Ledger ledger = cache::fromTokens({1, 2, 3});
  auto encoded = cache::serialize(ledger, 3, 3);
  encoded.back() ^= 1;
  EXPECT_THROW(
      (void)cache::deserialize(encoded.data(), encoded.size()),
      std::runtime_error);
}

// Two spans near INT32_MAX must not wrap the int32 totals into a value that
// matches the header: the sum is checked in 64 bits.
TEST(CacheLedger, RejectsSpansThatOverflowTheTotals) {
  cache::Ledger ledger;
  for (const llama_pos span : {INT32_MAX - 10, 20}) {
    ledger.entries.push_back(
        {.kind = cache::EntryKind::Media,
         .identity = 7,
         .positions = span,
         .cacheTokens = span});
  }
  const auto encoded = cache::serialize(ledger, INT32_MAX, INT32_MAX);
  EXPECT_THROW(
      (void)cache::deserialize(encoded.data(), encoded.size()),
      std::runtime_error);
}

TEST(CacheLedger, RejectsTokensOutsideTheVocab) {
  cache::Ledger ledger = cache::fromTokens({1, 5, 100});
  ledger.entries.push_back(
      {.kind = cache::EntryKind::Media,
       .identity = 123456789,
       .positions = 4,
       .cacheTokens = 4});
  EXPECT_NO_THROW(cache::requireTokensInVocab(ledger, 101));
  EXPECT_THROW(cache::requireTokensInVocab(ledger, 100), std::runtime_error);
  cache::Ledger negative = cache::fromTokens({-1});
  EXPECT_THROW(cache::requireTokensInVocab(negative, 100), std::runtime_error);
}

TEST(CacheLedger, RecognizesLegacyPayloadAsUnmarked) {
  const llama_token legacy[] = {12, 12, 12, 12};
  EXPECT_FALSE(cache::hasMarker(legacy, std::size(legacy)));
}

TEST(CacheLedger, ReasoningIsRemovedLazilyByTheNextRenderedPrompt) {
  const cache::Ledger resident = cache::fromTokens({10, 20, 30, 40});
  const cache::Ledger omittedReasoning = cache::fromTokens({10, 20, 40, 50});
  const cache::Ledger preservedReasoning =
      cache::fromTokens({10, 20, 30, 40, 50});

  EXPECT_EQ(cache::commonPrefix(resident, omittedReasoning), 2u)
      << "omitting generated reasoning makes ordinary prefix reconciliation "
         "rewind to the first reasoning token";
  EXPECT_EQ(cache::commonPrefix(resident, preservedReasoning), 4u)
      << "an explicitly preserved reasoning span remains reusable";
}

namespace {
struct FakeCheckpoint {
  int id = 0;
  uint64_t bytes = 0;
};
const auto kBytesOf = [](const FakeCheckpoint& c) { return c.bytes; };
using qvac_lib_inference_addon_llama::utils::SnapshotStorage;
} // namespace

TEST(CacheLedger, ProcessCheckpointCollectionEvictsOldestFirst) {
  std::deque<FakeCheckpoint> checkpoints;
  cache::CheckpointPolicy four;
  four.maxCount = 4;
  for (int i = 0; i < 7; ++i) {
    cache::appendProcessCheckpoint(
        checkpoints, FakeCheckpoint{i, 1}, four, kBytesOf);
  }

  ASSERT_EQ(checkpoints.size(), 4u);
  EXPECT_EQ(checkpoints.front().id, 3);
  EXPECT_EQ(checkpoints.back().id, 6);
}

// The default keeps the end-of-history checkpoint of the last committed
// request: each commit pushes one and drops the one before.
TEST(CacheLedger, DefaultPolicyKeepsTheLastCheckpoint) {
  EXPECT_EQ(cache::DEFAULT_PROCESS_CHECKPOINTS, 1u);
  std::deque<FakeCheckpoint> checkpoints;
  for (int id = 1; id <= 4; ++id) {
    cache::appendProcessCheckpoint(
        checkpoints,
        FakeCheckpoint{id, 1},
        cache::CheckpointPolicy{},
        kBytesOf);
  }
  ASSERT_EQ(checkpoints.size(), 1u);
  EXPECT_EQ(checkpoints.front().id, 4);
}

TEST(CacheLedger, ProcessCheckpointCollectionHonoursConfiguredCount) {
  cache::CheckpointPolicy three;
  three.maxCount = 3;
  std::deque<FakeCheckpoint> checkpoints;
  for (int i = 0; i < 10; ++i) {
    cache::appendProcessCheckpoint(
        checkpoints, FakeCheckpoint{i, 1}, three, kBytesOf);
  }
  ASSERT_EQ(checkpoints.size(), 3u);
  EXPECT_EQ(checkpoints.front().id, 7);
  EXPECT_EQ(checkpoints.back().id, 9);

  cache::CheckpointPolicy none;
  none.maxCount = 0;
  std::deque<FakeCheckpoint> empty;
  cache::appendProcessCheckpoint(empty, FakeCheckpoint{1, 1}, none, kBytesOf);
  EXPECT_TRUE(empty.empty()) << "a count of 0 must keep no checkpoints";
}

TEST(CacheLedger, ProcessCheckpointByteBudgetTakesPriorityOverCount) {
  cache::CheckpointPolicy policy;
  policy.maxCount = 10;
  policy.maxBytes = 250;
  std::deque<FakeCheckpoint> checkpoints;
  for (int i = 0; i < 5; ++i) {
    cache::appendProcessCheckpoint(
        checkpoints, FakeCheckpoint{i, 100}, policy, kBytesOf);
  }
  // 250 bytes hold two 100-byte checkpoints even though the count allows 10.
  ASSERT_EQ(checkpoints.size(), 2u);
  EXPECT_EQ(checkpoints.front().id, 3);
  EXPECT_EQ(checkpoints.back().id, 4);

  // A single checkpoint larger than the whole budget is evicted at once.
  cache::appendProcessCheckpoint(
      checkpoints, FakeCheckpoint{5, 1000}, policy, kBytesOf);
  EXPECT_TRUE(checkpoints.empty());

  // maxBytes == 0 means unlimited: only the count applies.
  cache::CheckpointPolicy unlimited;
  unlimited.maxCount = 2;
  std::deque<FakeCheckpoint> byCount;
  for (int i = 0; i < 3; ++i) {
    cache::appendProcessCheckpoint(
        byCount, FakeCheckpoint{i, 1u << 30}, unlimited, kBytesOf);
  }
  EXPECT_EQ(byCount.size(), 2u);
}

namespace {
struct TurnCheckpoint {
  int id = 0;
  bool endsAtUserTurn = false;
};
const auto kOneByte = [](const TurnCheckpoint&) { return uint64_t{1}; };
const auto kIsUserTurn = [](const TurnCheckpoint& c) {
  return c.endsAtUserTurn;
};
} // namespace

TEST(CacheLedger, ToolLoopKeepsTheUserTurnCheckpoint) {
  std::deque<TurnCheckpoint> checkpoints;
  const cache::CheckpointPolicy policy{};
  cache::appendProcessCheckpoint(
      checkpoints, TurnCheckpoint{1, true}, policy, kOneByte, kIsUserTurn);
  for (int id = 2; id <= 5; ++id) {
    cache::appendProcessCheckpoint(
        checkpoints, TurnCheckpoint{id, false}, policy, kOneByte, kIsUserTurn);
  }
  ASSERT_EQ(checkpoints.size(), 2u);
  EXPECT_EQ(checkpoints.front().id, 1);
  EXPECT_EQ(checkpoints.back().id, 5);

  cache::appendProcessCheckpoint(
      checkpoints, TurnCheckpoint{6, true}, policy, kOneByte, kIsUserTurn);
  ASSERT_EQ(checkpoints.size(), 1u);
  EXPECT_EQ(checkpoints.front().id, 6);
}

TEST(CacheLedger, UserTurnCheckpointsAloneKeepTheConfiguredCount) {
  cache::CheckpointPolicy two;
  two.maxCount = 2;
  std::deque<TurnCheckpoint> checkpoints;
  for (int id = 1; id <= 5; ++id) {
    cache::appendProcessCheckpoint(
        checkpoints, TurnCheckpoint{id, true}, two, kOneByte, kIsUserTurn);
  }
  ASSERT_EQ(checkpoints.size(), 2u);
  EXPECT_EQ(checkpoints.front().id, 4);
  EXPECT_EQ(checkpoints.back().id, 5);
}

TEST(CacheLedger, ByteBudgetKeepsTheUserTurnCheckpointWhileThePairFits) {
  cache::CheckpointPolicy policy;
  policy.maxCount = 4;
  policy.maxBytes = 2;
  std::deque<TurnCheckpoint> checkpoints;
  cache::appendProcessCheckpoint(
      checkpoints, TurnCheckpoint{1, true}, policy, kOneByte, kIsUserTurn);
  for (int id = 2; id <= 4; ++id) {
    cache::appendProcessCheckpoint(
        checkpoints, TurnCheckpoint{id, false}, policy, kOneByte, kIsUserTurn);
  }
  ASSERT_EQ(checkpoints.size(), 2u);
  EXPECT_EQ(checkpoints.front().id, 1);
  EXPECT_EQ(checkpoints.back().id, 4);

  cache::CheckpointPolicy oneByte;
  oneByte.maxCount = 4;
  oneByte.maxBytes = 1;
  std::deque<TurnCheckpoint> tight;
  cache::appendProcessCheckpoint(
      tight, TurnCheckpoint{1, true}, oneByte, kOneByte, kIsUserTurn);
  cache::appendProcessCheckpoint(
      tight, TurnCheckpoint{2, false}, oneByte, kOneByte, kIsUserTurn);
  ASSERT_EQ(tight.size(), 1u);
  EXPECT_EQ(tight.front().id, 2);
}

namespace {
struct PinnedCheckpoint {
  int id = 0;
  bool endsAtUserTurn = false;
  bool sharedPrefix = false;
};
const auto kPinnedOneByte = [](const PinnedCheckpoint&) { return uint64_t{1}; };
const auto kPinClassOf = [](const PinnedCheckpoint& c) {
  if (c.sharedPrefix) {
    return 2;
  }
  return c.endsAtUserTurn ? 1 : 0;
};
} // namespace

TEST(CacheLedger, SharedPrefixCheckpointSurvivesLaterUserTurns) {
  std::deque<PinnedCheckpoint> checkpoints;
  const cache::CheckpointPolicy policy{};
  cache::appendProcessCheckpointPinnedClasses(
      checkpoints,
      PinnedCheckpoint{1, false, true},
      policy,
      kPinnedOneByte,
      kPinClassOf);
  for (int id = 2; id <= 4; ++id) {
    cache::appendProcessCheckpointPinnedClasses(
        checkpoints,
        PinnedCheckpoint{id, true, false},
        policy,
        kPinnedOneByte,
        kPinClassOf);
  }
  ASSERT_EQ(checkpoints.size(), 2u);
  EXPECT_EQ(checkpoints.front().id, 1);
  EXPECT_EQ(checkpoints.back().id, 4);

  cache::appendProcessCheckpointPinnedClasses(
      checkpoints,
      PinnedCheckpoint{5, false, true},
      policy,
      kPinnedOneByte,
      kPinClassOf);
  ASSERT_EQ(checkpoints.size(), 2u) << "a newer shared prefix replaces the old";
  EXPECT_EQ(checkpoints.front().id, 4);
  EXPECT_EQ(checkpoints.back().id, 5);
}

TEST(CacheLedger, ParseCheckpointPolicyDefaultsWhenAbsent) {
  std::unordered_map<std::string, std::string> config{{"ctx_size", "4096"}};
  const cache::CheckpointPolicy policy = cache::parseCheckpointPolicy(config);
  EXPECT_EQ(policy.maxCount, cache::DEFAULT_PROCESS_CHECKPOINTS);
  EXPECT_EQ(policy.maxBytes, 0u);
  EXPECT_EQ(policy.storage, SnapshotStorage::Memory);
  EXPECT_EQ(config.size(), 1u) << "unrelated keys must be left alone";
}

TEST(CacheLedger, ParseCheckpointPolicyConsumesEverySpelling) {
  std::unordered_map<std::string, std::string> config{
      {"cache_checkpoints", "4"},
      {"cache-checkpoints-max-bytes", "1073741824"},
      {"cache_checkpoint_storage", "memory"},
      {"ctx_size", "4096"}};
  const cache::CheckpointPolicy policy = cache::parseCheckpointPolicy(config);
  EXPECT_EQ(policy.maxCount, 4u);
  EXPECT_EQ(policy.maxBytes, 1073741824u);
  EXPECT_EQ(policy.storage, SnapshotStorage::Memory);
  EXPECT_EQ(config.size(), 1u)
      << "every checkpoint key must be consumed so llama.cpp's parser never "
         "sees it";

  std::unordered_map<std::string, std::string> dashed{
      {"cache-checkpoints", "0"},
      {"cache-checkpoint-storage", "disk"},
      {"cache-checkpoint-dir", "/tmp"}};
  const cache::CheckpointPolicy zero = cache::parseCheckpointPolicy(dashed);
  EXPECT_EQ(zero.maxCount, 0u);
  EXPECT_EQ(zero.storage, SnapshotStorage::Disk);
  EXPECT_TRUE(dashed.empty());

  std::unordered_map<std::string, std::string> max{
      {"cache_checkpoints", "1024"}};
  EXPECT_EQ(cache::parseCheckpointPolicy(max).maxCount, 1024u);
}

TEST(CacheLedger, ParseCheckpointPolicyRejectsBadValues) {
  for (const char* bad : {"-1", "1025", "four", "", " 4", "4x"}) {
    std::unordered_map<std::string, std::string> config{
        {"cache_checkpoints", bad}};
    EXPECT_THROW(cache::parseCheckpointPolicy(config), std::invalid_argument)
        << "cache_checkpoints value: \"" << bad << "\"";
  }
  for (const char* bad : {"-1", "1MB", "", "1e9"}) {
    std::unordered_map<std::string, std::string> config{
        {"cache_checkpoints_max_bytes", bad}};
    EXPECT_THROW(cache::parseCheckpointPolicy(config), std::invalid_argument)
        << "cache_checkpoints_max_bytes value: \"" << bad << "\"";
  }
  for (const char* bad : {"ram", "Disk", "", "file"}) {
    std::unordered_map<std::string, std::string> config{
        {"cache_checkpoint_storage", bad}};
    EXPECT_THROW(cache::parseCheckpointPolicy(config), std::invalid_argument)
        << "cache_checkpoint_storage value: \"" << bad << "\"";
  }

  std::unordered_map<std::string, std::string> both{
      {"cache_checkpoints", "4"}, {"cache-checkpoints", "4"}};
  EXPECT_THROW(cache::parseCheckpointPolicy(both), std::invalid_argument)
      << "both spellings at once must be rejected like flash-attn";
}

// `cache_checkpoint_dir` goes with disk storage both ways: `disk` requires it
// (there is no OS temp dir default), and it is refused without `disk` rather
// than silently ignored.
TEST(CacheLedger, ParseCheckpointDirIsRequiredExactlyWithDisk) {
  std::unordered_map<std::string, std::string> disk{
      {"cache_checkpoint_storage", "disk"},
      {"cache-checkpoint-dir", "/data/user/0/app/cache"}};
  const cache::CheckpointPolicy policy = cache::parseCheckpointPolicy(disk);
  EXPECT_EQ(policy.storage, SnapshotStorage::Disk);
  EXPECT_EQ(policy.directory, "/data/user/0/app/cache");
  EXPECT_TRUE(disk.empty());

  std::unordered_map<std::string, std::string> none;
  EXPECT_TRUE(cache::parseCheckpointPolicy(none).directory.empty());

  std::unordered_map<std::string, std::string> memory{
      {"cache_checkpoint_dir", "/tmp/x"}};
  EXPECT_THROW(cache::parseCheckpointPolicy(memory), std::invalid_argument);

  std::unordered_map<std::string, std::string> empty{
      {"cache_checkpoint_storage", "disk"}, {"cache_checkpoint_dir", ""}};
  EXPECT_THROW(cache::parseCheckpointPolicy(empty), std::invalid_argument);

  std::unordered_map<std::string, std::string> diskOnly{
      {"cache_checkpoint_storage", "disk"}};
  try {
    (void)cache::parseCheckpointPolicy(diskOnly);
    ADD_FAILURE() << "disk storage without cache_checkpoint_dir was accepted";
  } catch (const std::invalid_argument& e) {
    EXPECT_NE(
        std::string(e.what()).find("cache_checkpoint_dir"), std::string::npos)
        << e.what();
  }
}

// `cache_share_across_keys` is on unless the load turns it off, and is
// consumed so llama.cpp's parser never sees it.
TEST(CacheLedger, ParseCacheShareAcrossKeys) {
  std::unordered_map<std::string, std::string> none{{"ctx_size", "4096"}};
  EXPECT_TRUE(cache::parseCacheShareAcrossKeys(none));
  EXPECT_EQ(none.size(), 1u);

  for (const char* off : {"false", "0", "off", "FALSE"}) {
    std::unordered_map<std::string, std::string> config{
        {"cache_share_across_keys", off}};
    EXPECT_FALSE(cache::parseCacheShareAcrossKeys(config)) << off;
    EXPECT_TRUE(config.empty());
  }
  std::unordered_map<std::string, std::string> dashed{
      {"cache-share-across-keys", "true"}};
  EXPECT_TRUE(cache::parseCacheShareAcrossKeys(dashed));
  EXPECT_TRUE(dashed.empty());

  for (const char* bad : {"", "no", "2", "yes"}) {
    std::unordered_map<std::string, std::string> config{
        {"cache_share_across_keys", bad}};
    EXPECT_THROW(
        cache::parseCacheShareAcrossKeys(config), std::invalid_argument)
        << "value: \"" << bad << "\"";
  }
  std::unordered_map<std::string, std::string> both{
      {"cache_share_across_keys", "0"}, {"cache-share-across-keys", "0"}};
  EXPECT_THROW(cache::parseCacheShareAcrossKeys(both), std::invalid_argument);
}

// Every untrimmable model, DeepSeek V4 included, snapshots only the state a
// tail trim cannot rebuild.
TEST(ModelMemoryPolicy, UntrimmableModelsSnapshotPartially) {
  namespace utils = qvac_lib_inference_addon_llama::utils;
  EXPECT_TRUE(utils::needsFullStateSnapshot(false, false, true));
  EXPECT_FALSE(utils::needsFullStateSnapshot(false, false, false));
  EXPECT_EQ(utils::untrimmableSnapshotScope(), utils::SnapshotScope::Partial);
}

// Sliding-window models without `swa_full` take checkpoints once a sequence
// can outgrow the window, and one holds at most the window's `n_swa` cells.
TEST(ModelMemoryPolicy, SlidingWindowCheckpointsAreBoundedByTheWindow) {
  namespace utils = qvac_lib_inference_addon_llama::utils;
  EXPECT_TRUE(utils::takesSlidingWindowCheckpoints(512, false, 4096));
  EXPECT_TRUE(utils::takesSlidingWindowCheckpoints(512, false, 513));
  EXPECT_FALSE(utils::takesSlidingWindowCheckpoints(512, true, 4096));
  EXPECT_FALSE(utils::takesSlidingWindowCheckpoints(0, false, 4096));
  // Gemma 3 4B with ctx_size 4096 and parallel 4: 1024 per slot, the window.
  EXPECT_FALSE(utils::takesSlidingWindowCheckpoints(1024, false, 1024));
  EXPECT_FALSE(utils::takesSlidingWindowCheckpoints(512, false, 256));

  EXPECT_EQ(utils::slidingWindowCheckpointCells(512), 512u);
  EXPECT_EQ(utils::slidingWindowCheckpointCells(0), 0u);
  EXPECT_EQ(utils::slidingWindowCheckpointCells(-1), 0u);
}

namespace {
cache::Checkpoint checkpointOver(std::vector<llama_token> tokens) {
  cache::Checkpoint checkpoint;
  checkpoint.ledger = cache::fromTokens(tokens);
  return checkpoint;
}

qvac_lib_inference_addon_llama::batching::SlotStateCacheEntry
ramEntryOver(std::vector<llama_token> tokens) {
  qvac_lib_inference_addon_llama::batching::SlotStateCacheEntry entry;
  entry.state.assign(16, 0);
  const auto count = static_cast<llama_pos>(tokens.size());
  entry.ledgerWords = cache::serialize(cache::fromTokens(tokens), count, count);
  return entry;
}
} // namespace

// Trimmable memory serves the whole shared prefix, wherever it diverges.
TEST(CacheSourceSelection, TrimmableMemoryServesTheSharedPrefix) {
  const cache::Ledger state = cache::fromTokens({1, 2, 3, 4, 5});
  const cache::Ledger prompt = cache::fromTokens({1, 2, 3, 9});
  EXPECT_EQ(cache::reusablePrefix(state, nullptr, prompt, true), 3u);
  EXPECT_EQ(
      cache::reusablePrefix(state, nullptr, cache::fromTokens({7}), true), 0u);
}

// Memory that cannot be trimmed serves a state that is a prefix of the
// prompt whole, and a shorter shared prefix only through a checkpoint in it.
TEST(CacheSourceSelection, UntrimmableMemoryNeedsAPrefixOrACheckpoint) {
  const cache::Ledger state = cache::fromTokens({1, 2, 3, 4, 5});
  EXPECT_EQ(
      cache::reusablePrefix(
          state, nullptr, cache::fromTokens({1, 2, 3, 4, 5, 6}), false),
      5u);

  const cache::Ledger diverging = cache::fromTokens({1, 2, 3, 9});
  EXPECT_EQ(cache::reusablePrefix(state, nullptr, diverging, false), 0u);

  cache::Checkpoints checkpoints;
  checkpoints.push_back(checkpointOver({1}));
  checkpoints.push_back(checkpointOver({1, 2}));
  // Longer than the shared prefix: unusable.
  checkpoints.push_back(checkpointOver({1, 2, 3, 4}));
  // Not a prefix of the prompt: unusable.
  checkpoints.push_back(checkpointOver({1, 5}));
  EXPECT_EQ(cache::reusablePrefix(state, &checkpoints, diverging, false), 2u);
}

// A generating request decodes its last prompt token again, so a full-state
// cached state serves it only up to that token, and media after that token
// goes with it; a prefill-only request is served whole.
TEST(CacheSourceSelection, GenerationIsServedUpToItsLastPromptToken) {
  const cache::Ledger text = cache::fromTokens({1, 2, 3});
  EXPECT_EQ(cache::servablePrompt(text, true).entries, text.entries);
  EXPECT_EQ(
      cache::servablePrompt(text, false).entries,
      cache::fromTokens({1, 2}).entries);
  EXPECT_TRUE(
      cache::servablePrompt(cache::fromTokens({1}), false).entries.empty());

  cache::Ledger endsWithMedia = text;
  endsWithMedia.entries.push_back(
      {.kind = cache::EntryKind::Media,
       .identity = 7,
       .positions = 4,
       .cacheTokens = 16});
  EXPECT_EQ(
      cache::servablePrompt(endsWithMedia, false).entries,
      cache::fromTokens({1, 2}).entries);

  // Exactly the prompt, on memory that cannot be trimmed: only a checkpoint
  // before the last token serves it.
  cache::Checkpoints checkpoints;
  checkpoints.push_back(checkpointOver({1}));
  const cache::Ledger servable = cache::servablePrompt(text, false);
  EXPECT_EQ(cache::reusablePrefix(text, nullptr, servable, false), 0u);
  EXPECT_EQ(cache::reusablePrefix(text, &checkpoints, servable, false), 1u);
}

// Another request starts from a copy of a RAM-tier entry: the lookup finds the
// one that serves the most of its prompt, and every entry stays in the tier.
TEST(CacheSourceSelection, RamTierLendsItsLongestPrefixWithoutGivingItUp) {
  using qvac_lib_inference_addon_llama::batching::SlotStateCache;
  using qvac_lib_inference_addon_llama::batching::SlotStateCacheEntry;
  SlotStateCache tier(1 << 20);
  ASSERT_TRUE(tier.insert("short", ramEntryOver({1, 2})));
  ASSERT_TRUE(tier.insert("long", ramEntryOver({1, 2, 3, 4, 8})));
  ASSERT_TRUE(tier.insert("other", ramEntryOver({5, 6, 7})));
  SlotStateCacheEntry broken = ramEntryOver({1, 2, 3});
  broken.ledgerWords.back() ^= 1;
  ASSERT_TRUE(tier.insert("broken", std::move(broken)));

  // Entries of the entry `useLongestPrefix` lends; 0 when it lends none.
  const auto lent =
      [&tier](const cache::Ledger& prompt, bool trimmable, size_t minimum) {
        size_t entries = 0;
        (void)tier.useLongestPrefix(
            prompt, trimmable, minimum, [&](const SlotStateCacheEntry& entry) {
              entries = cache::deserialize(
                            entry.ledgerWords.data(), entry.ledgerWords.size())
                            .ledger.entries.size();
              return true;
            });
        return entries;
      };
  const cache::Ledger prompt = cache::fromTokens({1, 2, 3, 4, 9});
  EXPECT_EQ(lent(prompt, true, 0), 5u);
  EXPECT_EQ(lent(prompt, true, 3), 5u);
  // Without trimming only a state that is a prefix of the prompt serves.
  EXPECT_EQ(lent(prompt, false, 0), 2u);
  EXPECT_EQ(lent(prompt, true, 4), 0u) << "nothing serves more than 4";
  EXPECT_EQ(lent(cache::fromTokens({9}), true, 0), 0u);
  EXPECT_EQ(tier.size(), 4u);
}

// A conversation whose file its caller deleted was dropped: its RAM-tier entry
// lends nothing, while one whose file is still there does.
TEST(CacheSourceSelection, RamTierLendsNothingWhoseFileWasDeleted) {
  namespace fs = std::filesystem;
  using qvac_lib_inference_addon_llama::batching::SlotStateCache;
  using qvac_lib_inference_addon_llama::batching::SlotStateCacheEntry;
  const fs::path dir = fs::temp_directory_path() / "ram_tier_deleted_file";
  fs::create_directories(dir);
  const std::string kept = (dir / "kept.bin").string();
  const std::string deleted = (dir / "deleted.bin").string();
  for (const auto& path : {kept, deleted}) {
    std::ofstream(path, std::ios::binary) << "state";
  }
  SlotStateCache tier(1 << 20);
  SlotStateCacheEntry shorter = ramEntryOver({1, 2});
  shorter.activeCacheSavedToDisk = true;
  SlotStateCacheEntry longer = ramEntryOver({1, 2, 3, 4});
  longer.activeCacheSavedToDisk = true;
  ASSERT_TRUE(tier.insert(kept, std::move(shorter)));
  ASSERT_TRUE(tier.insert(deleted, std::move(longer)));
  fs::remove(deleted);

  size_t lent = 0;
  EXPECT_TRUE(tier.useLongestPrefix(
      cache::fromTokens({1, 2, 3, 4, 5}),
      true,
      0,
      [&lent](const SlotStateCacheEntry& entry) {
        lent = cache::deserialize(
                   entry.ledgerWords.data(), entry.ledgerWords.size())
                   .ledger.entries.size();
        return true;
      }));
  EXPECT_EQ(lent, 2u) << "the entry whose file was deleted was lent";
  fs::remove_all(dir);
}

// A state without a key never pushes a keyed conversation out of the RAM
// tier, and is the first to go when a keyed one needs the room.
TEST(CacheSourceSelection, RamTierStateWithoutAKeyYieldsToKeyedOnes) {
  using qvac_lib_inference_addon_llama::batching::SlotStateCache;
  const uint64_t entryBytes = ramEntryOver({1, 2}).bytes();
  const uint64_t twoEntries = entryBytes * 2 + entryBytes / 2;

  SlotStateCache full(twoEntries);
  ASSERT_TRUE(full.insert("a", ramEntryOver({1, 2})));
  ASSERT_TRUE(full.insert("b", ramEntryOver({3, 4})));
  EXPECT_FALSE(full.insert("", ramEntryOver({5, 6})));
  EXPECT_TRUE(full.take("a").has_value());
  EXPECT_TRUE(full.take("b").has_value());

  SlotStateCache tier(twoEntries);
  ASSERT_TRUE(tier.insert("a", ramEntryOver({1, 2})));
  ASSERT_TRUE(tier.insert("", ramEntryOver({5, 6})));
  ASSERT_TRUE(tier.insert("b", ramEntryOver({3, 4})));
  EXPECT_FALSE(tier.take("").has_value());
  EXPECT_TRUE(tier.take("a").has_value())
      << "a keyed conversation went before the state without a key";
  EXPECT_TRUE(tier.take("b").has_value());
}
