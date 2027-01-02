#include <any>
#include <atomic>
#include <chrono>
#include <exception>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <iterator>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

#include <common/chat.h>
#include <common/common.h>
#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>

#include "model-interface/CacheLedger.hpp"
#include "model-interface/LlamaModel.hpp"
#include "model-interface/MtmdLlmContext.hpp"
#include "model-interface/TextLlmContext.hpp"
#include "test_common.hpp"
#include "test_internal_peers.hpp"
#include "utils/LlamaBatch.hpp"
#include "utils/SequenceStateSnapshot.hpp"

// Tests for the transactional cancel-rollback paths for hybrid SSM models.
// Two layers of
// coverage:
//   1. Snapshot / restore primitive against a real `llama_context`
//      (hybrid + pure-attention). Pins the foundational behaviour that
//      `llama_state_seq_save_file` / `load_file` rewind both the
//      attention KV and the recurrent state.
//   2. Cancel-rollback wiring on `TextLlmContext` and `MtmdLlmContext`
//      end-to-end through their public entrypoints (`evalMessageWithTools`,
//      `onCancel`, `generateResponse`, `stop`).
//
// Hybrid-specific tests skip when the Qwen3.5 fixture is not present.
// Pure-attention tests use the Qwen3-0.6B fixture (always downloaded in
// the CI manifest). Multimodal tests additionally require the Qwen3.5
// projection file.

namespace fs = std::filesystem;

using qvac_lib_inference_addon_llama::utils::restoreSequenceState;
using qvac_lib_inference_addon_llama::utils::SequenceStateSnapshot;
using qvac_lib_inference_addon_llama::utils::sequenceStateSnapshotFilesWritten;
using qvac_lib_inference_addon_llama::utils::snapshotSequenceState;

namespace {

/// Waits for a worker that was asked to cancel, and always joins it, so a
/// timeout fails the test instead of destroying a joinable thread (which
/// terminates the whole test binary). `recancel`, when set, is re-sent every
/// 100 ms: on a slow runner one early cancel can land before the request has
/// started and is then ignored. Only pass a cancel that is a no-op once the
/// request has ended (`LlamaModel::cancel`), never a raw context stop, which
/// would leave a stop flag for the next request.
bool awaitCancelledWorker(
    std::thread& worker, const std::atomic<bool>& done,
    const std::function<void()>& recancel = {},
    std::chrono::seconds limit = std::chrono::seconds(120)) {
  const auto deadline = std::chrono::steady_clock::now() + limit;
  auto nextCancel = std::chrono::steady_clock::now();
  while (!done.load() && std::chrono::steady_clock::now() < deadline) {
    if (recancel && std::chrono::steady_clock::now() >= nextCancel) {
      recancel();
      nextCancel =
          std::chrono::steady_clock::now() + std::chrono::milliseconds(100);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  const bool finished = done.load();
  worker.join();
  return finished;
}

/// A cancel predicate for a request that cancels at its `n`th check (the
/// prompt loop checks twice per batch). Use it instead of a sleep followed by
/// a context stop: `processPrompt` clears a stop sent before its run starts,
/// as a leftover of an earlier run.
std::function<bool()> cancelAtCheck(int n, int& checks) {
  return [n, &checks] { return ++checks >= n; };
}

llama_pos seqPosMax(LlamaModel& model, llama_seq_id seqId = 0) {
  auto* mem = llama_get_memory(model.getContext());
  if (mem == nullptr) {
    return -1;
  }
  return llama_memory_seq_pos_max(mem, seqId);
}

common_chat_msg makeMsg(const std::string& role, const std::string& content) {
  common_chat_msg msg;
  msg.role = role;
  msg.content = content;
  return msg;
}

std::string qwen35HybridModelPath() {
  return test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
}

std::string qwen3PureAttentionModelPath() {
  return test_common::BaseTestModelPath::get("Qwen3-0.6B-Q8_0.gguf");
}

std::string qwen35MmprojPath() {
  return test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
}

bool modelFileExists(const std::string& path) { return fs::exists(path); }

std::unique_ptr<LlamaModel> loadTextModel(const std::string& modelPath) {
  if (!modelFileExists(modelPath)) {
    return nullptr;
  }
  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string path = modelPath;
  std::string projection;
  auto model = std::make_unique<LlamaModel>(
      std::move(path), std::move(projection), std::move(config));
  model->waitForLoadInitialization();
  if (!model->isLoaded()) {
    return nullptr;
  }
  return model;
}

std::unique_ptr<LlamaModel>
loadMtmdModel(const std::string& modelPath, const std::string& projectionPath) {
  if (!modelFileExists(modelPath) || !modelFileExists(projectionPath)) {
    return nullptr;
  }
  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string pp = projectionPath;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(pp), std::move(config));
  model->waitForLoadInitialization();
  if (!model->isLoaded()) {
    return nullptr;
  }
  return model;
}

LlmModelContext makeShared(LlamaModel& model) {
  return LlmModelContext{
      .model = model.getModel(),
      .lctx = model.getContext(),
      .vocab = llama_model_get_vocab(model.getModel())};
}

// Seeds a non-zero cache state on the model, leaving it ready for follow-up
// inspection. Uses prefill mode so no generation runs (faster, deterministic).
void primeWithPrefill(LlamaModel& model, const std::string& userText) {
  LlamaModel::Prompt prompt;
  prompt.input = R"([{"role":"user","content":")" + userText + R"("}])";
  prompt.prefill = true;
  model.processPrompt(prompt);
}

LlamaModel::Prompt makeMtmdRecoveryPrompt() {
  LlamaModel::Prompt recovery;
  recovery.input =
      R"([{"role":"user","content":"Answer with exactly one word: ok"}])";
  recovery.generationParams.reasoning_budget = 0;
  recovery.generationParams.n_predict = 32;
  return recovery;
}

// Returns the canonical small test image path used elsewhere in the
// unit test suite. Mirrors `multimodalTestImagePath()` from
// `test_mtmd_llm_context.cpp`; duplicated here to keep this file
// self-contained.
fs::path multimodalTestImagePath() {
  const fs::path packageRelative = "media/fruitPlate.png";
  if (fs::exists(packageRelative)) {
    return packageRelative;
  }
#ifdef TEST_BINARY_DIR
  const fs::path binaryRelative = fs::path(TEST_BINARY_DIR) / ".." / ".." /
                                  ".." / "media" / "fruitPlate.png";
  if (fs::exists(binaryRelative)) {
    return binaryRelative.lexically_normal();
  }
#endif
  return "packages/llm-llamacpp/media/fruitPlate.png";
}

std::vector<uint8_t> readBinaryFile(const fs::path& path) {
  std::ifstream stream(path, std::ios::binary);
  return {
      std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>()};
}

// Look up a named int64 entry in the runtime stats vector. Returns
// std::nullopt when the key is absent so callers can distinguish
// "missing key" from "key present, value is zero".
std::optional<int64_t> statInt(LlamaModel& model, const std::string& key) {
  auto stats = model.runtimeStats();
  for (const auto& entry : stats) {
    if (entry.first != key) {
      continue;
    }
    if (std::holds_alternative<int64_t>(entry.second)) {
      return std::get<int64_t>(entry.second);
    }
    return static_cast<int64_t>(std::get<double>(entry.second));
  }
  return std::nullopt;
}

} // namespace

// ============================================================================
// Layer 1: snapshot / restore primitive against a real llama_context
// ============================================================================

class CancelRollbackPrimitiveTest : public ::testing::Test {};

// Foundation: on a hybrid SSM model, snapshotting the sequence state and
// then restoring it after a `model->reset()` must return the cache to its
// pre-reset position. This is the mechanism every cancel-rollback path
// relies on.
TEST_F(CancelRollbackPrimitiveTest, SnapshotRestoreRoundtripQwen35Hybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  primeWithPrefill(*model, "Hello, this is the seed prompt.");
  const llama_pos posBefore = seqPosMax(*model);
  ASSERT_GT(posBefore, 0) << "prefill must have advanced the cache";

  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(), /*seqId=*/0, posBefore + 1, snap));
  ASSERT_FALSE(snap.empty())
      << "hybrid model snapshot must be non-empty (recurrent state present)";
  EXPECT_EQ(snap.nPast, posBefore + 1);

  model->reset();
  ASSERT_EQ(seqPosMax(*model), -1)
      << "reset should fully clear the sequence memory";

  ASSERT_TRUE(restoreSequenceState(model->getContext(), /*seqId=*/0, snap));
  EXPECT_EQ(seqPosMax(*model), posBefore)
      << "restore must return the cache to the snapshotted position";
}

// Same roundtrip with the memory backend: the bytes come from
// `llama_state_seq_get_data`, go back through `llama_state_seq_set_data`,
// and no file is written at any point.
namespace {

// Decodes `tokens[begin, end)` at their own positions on seq 0, asking for
// logits on the last one when `wantLogits`.
bool decodeRange(
    llama_context* ctx, const std::vector<llama_token>& tokens, size_t begin,
    size_t end, bool wantLogits) {
  llama_batch batch = llama_batch_init(static_cast<int32_t>(end - begin), 0, 1);
  for (size_t i = begin; i < end; ++i) {
    llamaBatchAdd(
        batch,
        tokens[i],
        static_cast<llama_pos>(i),
        {0},
        wantLogits && i + 1 == end);
  }
  const bool ok = llama_decode(ctx, batch) == 0;
  llama_batch_free(batch);
  return ok;
}

// Greedy continuation of `count` tokens after a prefill that ended at `pos`.
std::vector<llama_token> greedyTail(
    llama_context* ctx, const llama_vocab* vocab, llama_pos pos, int count) {
  std::vector<llama_token> out;
  const int nVocab = llama_vocab_n_tokens(vocab);
  for (int i = 0; i < count; ++i) {
    const float* logits = llama_get_logits_ith(ctx, -1);
    llama_token best = 0;
    for (int t = 1; t < nVocab; ++t) {
      if (logits[t] > logits[best]) {
        best = t;
      }
    }
    out.push_back(best);
    llama_batch batch = llama_batch_init(1, 0, 1);
    llamaBatchAdd(batch, best, pos + i, {0}, true);
    const bool ok = llama_decode(ctx, batch) == 0;
    llama_batch_free(batch);
    if (!ok) {
      break;
    }
  }
  return out;
}

} // namespace

// The partial checkpoint contract on hybrid memory: a PARTIAL_ONLY state
// holds only the recurrent part, and restoring it followed by trimming the
// attention cache back to the same position must be indistinguishable from
// restoring a full copy of the sequence.
TEST_F(
    CancelRollbackPrimitiveTest,
    PartialRestorePlusTrimMatchesFullRestoreOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  llama_context* ctx = model->getContext();
  const llama_vocab* vocab = llama_model_get_vocab(model->getModel());
  auto* mem = llama_get_memory(ctx);
  ASSERT_NE(mem, nullptr);
  ASSERT_TRUE(llama_memory_seq_rm(mem, 0, -1, -1));

  std::string text;
  for (int i = 0; i < 40; ++i) {
    text += "Line " + std::to_string(i) + " of a long shared history. ";
  }
  const std::vector<llama_token> tokens =
      common_tokenize(ctx, text, true, true);
  const size_t checkpointAt = tokens.size() / 2;
  ASSERT_GT(checkpointAt, 16u);

  ASSERT_TRUE(decodeRange(ctx, tokens, 0, checkpointAt, false));
  llama_synchronize(ctx);
  const size_t fullSize = llama_state_seq_get_size(ctx, 0);
  std::vector<uint8_t> full(fullSize);
  ASSERT_EQ(
      llama_state_seq_get_data(ctx, full.data(), full.size(), 0), fullSize);
  const size_t partialSize =
      llama_state_seq_get_size_ext(ctx, 0, LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY);
  std::vector<uint8_t> partial(partialSize);
  ASSERT_EQ(
      llama_state_seq_get_data_ext(
          ctx,
          partial.data(),
          partial.size(),
          0,
          LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY),
      partialSize);
  EXPECT_LT(partialSize, fullSize);

  // Run on past the checkpoint so both restores have something to undo.
  ASSERT_TRUE(decodeRange(ctx, tokens, checkpointAt, tokens.size(), false));
  llama_synchronize(ctx);
  const size_t partialLater =
      llama_state_seq_get_size_ext(ctx, 0, LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY);
  EXPECT_EQ(partialLater, partialSize)
      << "the recurrent state must not grow with the context";
  EXPECT_GT(llama_state_seq_get_size(ctx, 0), fullSize);

  constexpr int kTail = 12;
  ASSERT_NE(llama_state_seq_set_data(ctx, full.data(), full.size(), 0), 0u);
  ASSERT_TRUE(decodeRange(ctx, tokens, checkpointAt, tokens.size(), true));
  const std::vector<llama_token> viaFull =
      greedyTail(ctx, vocab, static_cast<llama_pos>(tokens.size()), kTail);

  ASSERT_NE(
      llama_state_seq_set_data_ext(
          ctx,
          partial.data(),
          partial.size(),
          0,
          LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY),
      0u);
  ASSERT_TRUE(
      llama_memory_seq_rm(mem, 0, static_cast<llama_pos>(checkpointAt), -1))
      << "trimming attention back to the partial checkpoint was refused";
  EXPECT_EQ(
      llama_memory_seq_pos_max(mem, 0) + 1,
      static_cast<llama_pos>(checkpointAt));
  ASSERT_TRUE(decodeRange(ctx, tokens, checkpointAt, tokens.size(), true));
  const std::vector<llama_token> viaPartial =
      greedyTail(ctx, vocab, static_cast<llama_pos>(tokens.size()), kTail);

  EXPECT_EQ(viaPartial, viaFull);
  std::cerr << "[partial-snapshot] tokens=" << tokens.size() << " full@"
            << checkpointAt << "=" << fullSize << " partial=" << partialSize
            << "\n";
  llama_memory_seq_rm(mem, 0, -1, -1);
}

// One checkpoint when the config does not say; an explicit
// `cache_checkpoints` wins.
TEST_F(CancelRollbackPrimitiveTest, HybridDefaultsToOneCheckpoint) {
  const std::string path = qwen35HybridModelPath();
  if (!modelFileExists(path)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  for (const auto& [configured, expected] :
       std::vector<std::pair<const char*, size_t>>{{nullptr, 1}, {"5", 5}}) {
    std::unordered_map<std::string, std::string> config;
    config["device"] = test_common::getTestDevice();
    config["ctx_size"] = "2048";
    config["gpu_layers"] = test_common::getTestGpuLayers();
    config["backendsDir"] = test_common::getTestBackendsDir().string();
    if (configured != nullptr) {
      config["cache_checkpoints"] = configured;
    }
    std::string modelPath = path;
    auto model = std::make_unique<LlamaModel>(
        std::move(modelPath), std::string(), std::move(config));
    model->waitForLoadInitialization();
    ASSERT_TRUE(model->isLoaded());
    EXPECT_EQ(LlamaModelTestPeer::checkpointPolicy(*model).maxCount, expected)
        << (configured != nullptr ? configured : "default");
  }
}

TEST_F(CancelRollbackPrimitiveTest, SnapshotRestoreRoundtripInMemoryHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  primeWithPrefill(*model, "Hello, this is the seed prompt.");
  const llama_pos posBefore = seqPosMax(*model);
  ASSERT_GT(posBefore, 0);
  const uint64_t filesBefore = sequenceStateSnapshotFilesWritten();

  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(),
      /*seqId=*/0,
      posBefore + 1,
      snap,
      qvac_lib_inference_addon_llama::utils::SnapshotStorage::Memory));
  ASSERT_FALSE(snap.empty());
  EXPECT_TRUE(snap.hasBuffer());
  EXPECT_FALSE(snap.hasFile());
  EXPECT_GT(snap.bytes(), 0u);
  EXPECT_EQ(sequenceStateSnapshotFilesWritten(), filesBefore)
      << "a memory-backed capture must not write a file";

  model->reset();
  ASSERT_EQ(seqPosMax(*model), -1);

  ASSERT_TRUE(restoreSequenceState(model->getContext(), /*seqId=*/0, snap));
  EXPECT_EQ(seqPosMax(*model), posBefore)
      << "restore from the host buffer must return the cache to the "
         "snapshotted position";
}

// The load-time budget check measures one checkpoint's worst case on the
// real context. The estimate must be an upper bound of a real capture, and a
// budget that cannot hold the requested count must fail the load with
// InvalidArgument instead of filling up silently later.
TEST_F(CancelRollbackPrimitiveTest, EstimateBoundsRealSnapshotOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  const uint64_t worstCase =
      qvac_lib_inference_addon_llama::utils::estimateMaxSequenceStateBytes(
          model->getContext(),
          llama_model_get_vocab(model->getModel()),
          llama_n_ctx_seq(model->getContext()));
  ASSERT_GT(worstCase, 0u) << "the probe must be able to run on an idle model";
  ASSERT_EQ(seqPosMax(*model), -1) << "the probe must leave the sequence empty";

  primeWithPrefill(*model, "Hello, this is the seed prompt.");
  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(),
      /*seqId=*/0,
      seqPosMax(*model) + 1,
      snap,
      qvac_lib_inference_addon_llama::utils::SnapshotStorage::Memory));
  EXPECT_LE(snap.bytes(), worstCase)
      << "a real snapshot must never exceed the load-time estimate";
}

TEST_F(CancelRollbackPrimitiveTest, TooSmallCheckpointBudgetFailsTheLoad) {
  const std::string modelPath = qwen35HybridModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["backendsDir"] = test_common::getTestBackendsDir().string();
  config["cache_checkpoints"] = "4";
  config["cache_checkpoints_max_bytes"] = "1024";

  EXPECT_THROW(
      {
        std::string mp = modelPath;
        std::string proj;
        LlamaModel model(std::move(mp), std::move(proj), std::move(config));
        model.waitForLoadInitialization();
      },
      qvac_errors::StatusError)
      << "a 1 KiB budget cannot hold four checkpoints of a 4096-token "
         "sequence; the load must fail early";
}

// Same roundtrip for a pure-attention model. The snapshot+restore primitive
// is architecture-agnostic — it works for attention-only memories too.
TEST_F(
    CancelRollbackPrimitiveTest, SnapshotRestoreRoundtripQwen3PureAttention) {
  auto model = loadTextModel(qwen3PureAttentionModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  primeWithPrefill(*model, "Hello, this is the seed prompt.");
  const llama_pos posBefore = seqPosMax(*model);
  ASSERT_GT(posBefore, 0);

  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(), /*seqId=*/0, posBefore + 1, snap));
  ASSERT_FALSE(snap.empty());

  model->reset();
  ASSERT_EQ(seqPosMax(*model), -1);

  ASSERT_TRUE(restoreSequenceState(model->getContext(), /*seqId=*/0, snap));
  EXPECT_EQ(seqPosMax(*model), posBefore);
}

// Snapshot taken before any tokens have been decoded: no temp file is
// needed because there is no committed sequence state yet, but restore
// must still be idempotent against a freshly reset context.
TEST_F(CancelRollbackPrimitiveTest, SnapshotEmptySequenceHybridIsRestorable) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(), /*seqId=*/0, /*nPastAt=*/0, snap));
  EXPECT_EQ(snap.nPast, 0);

  // Restoring an empty-sequence snapshot must succeed and leave the
  // cache empty.
  ASSERT_TRUE(restoreSequenceState(model->getContext(), /*seqId=*/0, snap));
  EXPECT_EQ(seqPosMax(*model), -1);
}

// Mid-decode snapshot + restore: prime the cache, snapshot, prime again
// (advancing the cache further via a reset+second prefill), then restore.
// Verifies that the second prefill's content is fully wiped by the
// restore.
TEST_F(CancelRollbackPrimitiveTest, RestoreDropsLaterContentOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  primeWithPrefill(*model, "Short");
  const llama_pos posAfterShort = seqPosMax(*model);
  ASSERT_GT(posAfterShort, 0);

  SequenceStateSnapshot snap;
  ASSERT_TRUE(snapshotSequenceState(
      model->getContext(), /*seqId=*/0, posAfterShort + 1, snap));

  // Run a longer prefill that resets and grows the cache beyond the
  // snapshotted position.
  primeWithPrefill(
      *model,
      "A much longer second prompt that should grow the cache well past "
      "the original snapshot position so the restore step has something "
      "meaningful to drop.");
  const llama_pos posAfterLong = seqPosMax(*model);
  ASSERT_GT(posAfterLong, posAfterShort)
      << "second prefill should have grown the cache beyond the snapshot";

  ASSERT_TRUE(restoreSequenceState(model->getContext(), /*seqId=*/0, snap));
  EXPECT_EQ(seqPosMax(*model), posAfterShort)
      << "restore must drop the second prefill's tail and return to the "
         "snapshotted position";
}

// ============================================================================
// Layer 2a: TextLlmContext cancel paths
// ============================================================================

class TextLlmContextCancelTest : public ::testing::Test {};

// Cancel signalled before `evalMessageWithTools` runs must:
//   * return false (inference did not complete),
//   * leave nPast at 0 (the snapshot at function entry is restored on the
//     hybrid path; on the pure-attention path `removeLastNTokens(0)` is a
//     no-op).
TEST_F(TextLlmContextCancelTest, PrefillCancelAtEntryReturnsFalseOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);

  driver.stop();
  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  const LlmContext::EvalMessageResult result = driver.evalMessageWithTools(
      chatMsgs, /*tools=*/{}, /*isCacheLoaded=*/false, /*prefill=*/false);

  EXPECT_FALSE(result.ok);
  EXPECT_TRUE(result.cancelled);
  EXPECT_TRUE(result.rollbackOk);
  EXPECT_EQ(driver.getNPast(), 0);
  EXPECT_EQ(seqPosMax(*model), -1)
      << "cancelled prefill must not leave KV cells resident";
}

// The browser cannot call back into a suspended Asyncify export to invoke
// stop(). It supplies a cancellation predicate instead. Verify that predicate
// enters the same rollback path before any prompt tokens are retained.
TEST_F(
    TextLlmContextCancelTest, PrefillCancellationPredicateRollsBackOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);
  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  int checks = 0;

  const LlmContext::EvalMessageResult result = driver.evalMessageWithTools(
      chatMsgs,
      /*tools=*/{},
      /*isCacheLoaded=*/false,
      /*prefill=*/true,
      [&checks] {
        checks++;
        return true;
      });

  EXPECT_GT(checks, 0);
  EXPECT_FALSE(result.ok);
  EXPECT_TRUE(result.cancelled);
  EXPECT_TRUE(result.rollbackOk);
  EXPECT_EQ(driver.getNPast(), 0);
  EXPECT_EQ(seqPosMax(*model), -1);
}

TEST_F(
    TextLlmContextCancelTest, PrefillCancelAtEntryReturnsFalseOnPureAttention) {
  auto model = loadTextModel(qwen3PureAttentionModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);

  driver.stop();
  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  const LlmContext::EvalMessageResult result = driver.evalMessageWithTools(
      chatMsgs, /*tools=*/{}, /*isCacheLoaded=*/false, /*prefill=*/false);

  EXPECT_FALSE(result.ok);
  EXPECT_TRUE(result.cancelled);
  EXPECT_TRUE(result.rollbackOk);
  EXPECT_EQ(driver.getNPast(), 0);
  EXPECT_EQ(seqPosMax(*model), -1);
}

// After a cancelled prefill, the same context must be usable for the next
// inference: the stop flag is cleared, and a fresh prefill+generation
// succeeds. This is the regression guard against "cancel poisons the
// context" — the original failure mode without the recurrent rollback fix.
TEST_F(
    TextLlmContextCancelTest,
    PrefillCancelLeavesContextUsableForNextInferenceOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  // First, cancel via the high-level API.
  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  {
    TextLlmContext driver(params, shared, /*seqId=*/0);
    driver.stop();
    std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
    const LlmContext::EvalMessageResult result = driver.evalMessageWithTools(
        chatMsgs, {}, /*isCacheLoaded=*/false, /*prefill=*/false);
    EXPECT_FALSE(result.ok);
    EXPECT_TRUE(result.cancelled);
    EXPECT_TRUE(result.rollbackOk);
    EXPECT_EQ(driver.getNPast(), 0);
  }

  // Then run a normal prefill on a fresh driver — must succeed.
  TextLlmContext driver2(params, shared, /*seqId=*/0);
  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  const LlmContext::EvalMessageResult result = driver2.evalMessageWithTools(
      chatMsgs, {}, /*isCacheLoaded=*/false, /*prefill=*/true);
  EXPECT_TRUE(result.ok);
  EXPECT_FALSE(result.cancelled);
  EXPECT_TRUE(result.rollbackOk);
  EXPECT_GT(driver2.getNPast(), 0)
      << "post-cancel prefill must successfully decode tokens";
}

// A divergent turn on a hybrid model restores the end-of-history checkpoint
// `c` (trimming the KV cache to `c`) before it prefills the new branch.
// Cancelled in prefill, it must roll back to `c`, the state the KV cache, the
// recurrent state and the ledger all agree on. The pre-request snapshot holds
// only the recurrent state at the old cursor, so restoring it would leave the
// ledger describing KV cells `[c, N_old)` that are gone. Hybrid `seq_pos_max`
// is the lower of the two caches' ends, so it shows that gap.
TEST_F(
    TextLlmContextCancelTest,
    DivergentHybridTurnCancelledInPrefillKeepsLedgerAndMemoryInStep) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  LlmModelContext shared = makeShared(*model);
  auto* mem = llama_get_memory(shared.lctx);
  ASSERT_NE(mem, nullptr);
  llama_memory_seq_rm(mem, 0, -1, -1);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);
  driver.setCacheReconciliationEnabled(true);

  // Turn 1 commits and leaves an end-of-history checkpoint at the end of the
  // user message.
  const auto quiet = [](const std::string&) {};
  ASSERT_TRUE(driver
                  .evalMessageWithTools(
                      {makeMsg("user", "Name three colours of the rainbow.")},
                      {},
                      /*isCacheLoaded=*/false,
                      /*prefill=*/false)
                  .ok);
  (void)driver.generateResponse(quiet);
  const llama_pos oldCursor = driver.getNPast();
  ASSERT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, oldCursor);

  // Turn 2 replaces turn 1's answer, so it diverges inside the resident
  // history and restores the checkpoint. The stop lands on the first prefill
  // check, after that restore.
  driver.stop();
  const LlmContext::EvalMessageResult cancelled = driver.evalMessageWithTools(
      {makeMsg("user", "Name three colours of the rainbow."),
       makeMsg("assistant", "Red, green and blue."),
       makeMsg("user", "Which of them is warmest?")},
      {},
      /*isCacheLoaded=*/false,
      /*prefill=*/false);
  ASSERT_TRUE(cancelled.cancelled);
  ASSERT_GT(driver.lastCacheReuseForTesting(), 0u)
      << "turn 2 restored no checkpoint, so it does not exercise the "
         "divergent hybrid path";

  EXPECT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, driver.getNPast())
      << "after the rollback the driver's cursor (" << driver.getNPast()
      << ", old cursor " << oldCursor
      << ") does not match the end of live memory";
  EXPECT_GT(driver.getNPast(), 0) << "the rollback lands on the checkpoint";
  EXPECT_LT(driver.getNPast(), oldCursor)
      << "the old cursor's KV cells are gone; the rollback cannot land there";
  llama_memory_seq_rm(mem, 0, -1, -1);
}

// The same on the multimodal context, driven through the model's own context.
TEST_F(
    TextLlmContextCancelTest,
    DivergentMtmdHybridTurnCancelledInPrefillKeepsLedgerAndMemoryInStep) {
  auto model = loadMtmdModel(qwen35HybridModelPath(), qwen35MmprojPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model or mmproj not found";
  }
  auto* mtmd =
      dynamic_cast<MtmdLlmContext*>(LlamaModelTestPeer::llmContext(*model));
  ASSERT_NE(mtmd, nullptr);
  auto* mem = llama_get_memory(mtmd->getCtx());
  ASSERT_NE(mem, nullptr);
  mtmd->setCacheReconciliationEnabled(true);

  const auto quiet = [](const std::string&) {};
  ASSERT_TRUE(mtmd->evalMessageWithTools(
                      {makeMsg("user", "Name three colours of the rainbow.")},
                      {},
                      /*isCacheLoaded=*/false,
                      /*prefill=*/false)
                  .ok);
  (void)mtmd->generateResponse(quiet);
  const llama_pos oldCursor = mtmd->getNPast();
  ASSERT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, oldCursor);

  mtmd->stop();
  const LlmContext::EvalMessageResult cancelled = mtmd->evalMessageWithTools(
      {makeMsg("user", "Name three colours of the rainbow."),
       makeMsg("assistant", "Red, green and blue."),
       makeMsg("user", "Which of them is warmest?")},
      {},
      /*isCacheLoaded=*/false,
      /*prefill=*/false);
  ASSERT_TRUE(cancelled.cancelled);
  ASSERT_GT(mtmd->lastCacheReuseForTesting(), 0u)
      << "turn 2 restored no checkpoint, so it does not exercise the "
         "divergent hybrid path";

  EXPECT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, mtmd->getNPast())
      << "after the rollback the cursor (" << mtmd->getNPast()
      << ", old cursor " << oldCursor
      << ") does not match the end of live memory";
  EXPECT_GT(mtmd->getNPast(), 0);
  EXPECT_LT(mtmd->getNPast(), oldCursor);
}

// Calling `onCancel` on a hybrid driver after prefill must restore the
// pre-request snapshot — i.e. roll the cache back to the cursor that
// existed BEFORE this request's prompt was submitted, matching the
// "request never happened" cancel semantics.
// `onCancel` after a completed prefill keeps the prompt resident: the request
// is past the point where the caller received nothing, so it is settled like
// a prediction-limit stop rather than rolled back. Cached or not.
TEST_F(TextLlmContextCancelTest, OnCancelAfterPrefillKeepsPromptOnHybrid) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);

  // Pre-request cursor before any prompt is submitted. For a freshly
  // constructed driver this is 0; we capture it explicitly so the
  // assertion below documents the invariant rather than the value.
  const llama_pos preRequestNPast = driver.getNPast();

  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  const LlmContext::EvalMessageResult prefillResult =
      driver.evalMessageWithTools(
          chatMsgs, {}, /*isCacheLoaded=*/false, /*prefill=*/false);
  ASSERT_TRUE(prefillResult.ok);
  EXPECT_FALSE(prefillResult.cancelled);
  EXPECT_TRUE(prefillResult.rollbackOk);
  const llama_pos posAfterPrefill = driver.getNPast();
  ASSERT_GT(posAfterPrefill, preRequestNPast)
      << "prefill must advance the cursor for the test to be meaningful";

  // Cancel after prefill but before any generation token is sampled. The
  // prompt is complete, so the cursor stays at the post-prefill position
  // and live memory matches it.
  EXPECT_TRUE(driver.onCancel([](const std::string&) {}))
      << "onCancel after a completed prefill must report persistable state";

  EXPECT_EQ(driver.getNPast(), posAfterPrefill)
      << "onCancel after prefill must keep the prompt resident, not restore "
         "the pre-request cursor";
  EXPECT_EQ(seqPosMax(*model), posAfterPrefill - 1)
      << "live memory must still hold exactly the prefilled prompt";
}

// The prefill stops at the end of the history only when a checkpoint will be
// kept: with `cache_checkpoints: 0` there is no stop and no capture.
TEST_F(TextLlmContextCancelTest, NoHistoryCheckpointStopWithZeroCheckpoints) {
  auto model = loadTextModel(qwen35HybridModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }
  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  for (const size_t count : {size_t{1}, size_t{0}}) {
    llama_memory_seq_rm(llama_get_memory(shared.lctx), 0, -1, -1);
    TextLlmContext driver(params, shared, /*seqId=*/0);
    driver.setCacheReconciliationEnabled(true);
    qvac_lib_inference_addon_llama::cache::CheckpointPolicy policy;
    policy.maxCount = count;
    driver.setCacheCheckpointPolicy(policy);
    const PrefillPlan plan = driver.preparePrefill(
        {makeMsg("user", "Name three colours of the rainbow.")},
        /*tools=*/{},
        /*media=*/{},
        /*mediaPlan=*/{},
        /*isCacheLoaded=*/false,
        /*isPrefillOnlyRequest=*/false);
    ASSERT_FALSE(plan.tokens.empty());
    EXPECT_EQ(plan.checkpointAtTextTokens.has_value(), count > 0)
        << "cache_checkpoints=" << count;
    driver.onFailure([](const std::string&) {});
  }
}

// The scheduler decodes a sample only on the step after `onLogitsReady`
// returned it. A cancel between the two must leave that sample out of the
// ledger, or the committed cache describes one token more than live memory
// and the saved file fails to load. Driven by hand so the cancel lands in
// exactly that gap.
TEST_F(
    TextLlmContextCancelTest,
    BatchSampleCancelledBeforeDecodeStaysOutOfLedger) {
  auto model = loadTextModel(qwen3PureAttentionModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);
  driver.setCacheReconciliationEnabled(true);

  const PrefillPlan plan = driver.preparePrefill(
      {makeMsg("user", "Hi")},
      /*tools=*/{},
      /*media=*/{},
      /*mediaPlan=*/{},
      /*isCacheLoaded=*/false,
      /*isPrefillOnlyRequest=*/false);
  ASSERT_FALSE(plan.tokens.empty());
  const auto promptSize = static_cast<llama_pos>(plan.tokens.size());

  llama_batch batch = llama_batch_init(promptSize, 0, 1);
  for (llama_pos i = 0; i < promptSize; ++i) {
    llamaBatchAdd(batch, plan.tokens[i], i, {0}, i == promptSize - 1);
  }
  ASSERT_EQ(llama_decode(shared.lctx, batch), 0);
  driver.onPrefillComplete(promptSize, plan.tokens.size());

  // One sample the scheduler decodes on the next step, which confirms it...
  driver.syncPosition(promptSize);
  const SequenceStepResult first =
      driver.onLogitsReady(promptSize - 1, 1, [](const std::string&) {});
  ASSERT_FALSE(first.finished);
  llamaBatchClear(batch);
  llamaBatchAdd(batch, first.token, promptSize, {0}, true);
  ASSERT_EQ(llama_decode(shared.lctx, batch), 0);
  driver.syncPosition(promptSize + 1);

  // ...and one the cancel lands on before it is ever fed.
  const SequenceStepResult second =
      driver.onLogitsReady(0, 2, [](const std::string&) {});
  ASSERT_FALSE(second.finished);
  llama_batch_free(batch);
  ASSERT_TRUE(driver.onCancel([](const std::string&) {}));

  const std::vector<llama_token> words = driver.cacheStateTokens();
  qvac_lib_inference_addon_llama::cache::DecodedLedger saved;
  ASSERT_NO_THROW(
      saved = qvac_lib_inference_addon_llama::cache::deserialize(
          words.data(), words.size()))
      << "the committed ledger does not match the cache it describes";
  EXPECT_EQ(saved.nPast, promptSize + 1);
  EXPECT_EQ(saved.ledger.positions(), promptSize + 1)
      << "the unfed sample reached the ledger";
  EXPECT_EQ(seqPosMax(*model) + 1, promptSize + 1);
}

// Pure-attention counterpart: `onCancel` after a completed prefill keeps the
// prompt resident. The next full-history render reconciles any template
// scaffolding (such as a force-opened `<think>`) by prefix, so nothing is
// orphaned.
TEST_F(
    TextLlmContextCancelTest, OnCancelAfterPrefillKeepsPromptOnPureAttention) {
  auto model = loadTextModel(qwen3PureAttentionModelPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);

  const llama_pos preRequestNPast = driver.getNPast();

  std::vector<common_chat_msg> chatMsgs = {makeMsg("user", "Hi")};
  const LlmContext::EvalMessageResult prefillResult =
      driver.evalMessageWithTools(
          chatMsgs, {}, /*isCacheLoaded=*/false, /*prefill=*/false);
  ASSERT_TRUE(prefillResult.ok);
  EXPECT_FALSE(prefillResult.cancelled);
  EXPECT_TRUE(prefillResult.rollbackOk);
  ASSERT_GT(driver.getNPast(), preRequestNPast);
  const llama_pos posAfterPrefill = driver.getNPast();

  bool persistable = false;
  EXPECT_NO_THROW(persistable = driver.onCancel([](const std::string&) {}));
  EXPECT_TRUE(persistable)
      << "onCancel after a completed prefill must report persistable state";

  EXPECT_EQ(driver.getNPast(), posAfterPrefill)
      << "onCancel after prefill must keep the prompt resident, matching the "
         "hybrid cancel semantics";
}

// A prefill that does not fit throws `ContextOverflow` before any decode. The
// throw must leave the previous turn's cache exactly as it was: no partial
// prompt tokens resident, the cursor untouched, and the driver still usable for
// the next request.
TEST_F(
    TextLlmContextCancelTest, OverflowingPrefillLeavesPreviousTurnCacheIntact) {
  // Small ctx_size so the overflow is reachable without decoding
  // thousands of tokens per turn.
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!modelFileExists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }
  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "512";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["backendsDir"] = test_common::getTestBackendsDir().string();
  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  LlmModelContext shared = makeShared(*model);
  common_params params = model->getCommonParams();
  TextLlmContext driver(params, shared, /*seqId=*/0);

  auto repeat = [](const std::string& unit, size_t times) {
    std::string out;
    out.reserve(unit.size() * times);
    for (size_t i = 0; i < times; ++i) {
      out += unit;
    }
    return out;
  };

  // Turn 1 is a small opener, so turn 2 has room to fill the context.
  const LlmContext::EvalMessageResult turn1Result = driver.evalMessageWithTools(
      {makeMsg("user", "Hi")},
      {},
      /*isCacheLoaded=*/false,
      /*prefill=*/true);
  ASSERT_TRUE(turn1Result.ok);
  EXPECT_FALSE(turn1Result.cancelled);
  EXPECT_TRUE(turn1Result.rollbackOk);

  // Turn 2 fills context toward the ceiling (~350 tokens on Qwen3).
  const std::string bulk = repeat("The quick brown fox jumps. ", /*times=*/65);
  const LlmContext::EvalMessageResult turn2Result = driver.evalMessageWithTools(
      {makeMsg("user", bulk)},
      {},
      /*isCacheLoaded=*/false,
      /*prefill=*/true);
  ASSERT_TRUE(turn2Result.ok);
  EXPECT_FALSE(turn2Result.cancelled);
  EXPECT_TRUE(turn2Result.rollbackOk);
  const llama_pos preRequestNPast = driver.getNPast();
  const llama_pos ctxSize =
      static_cast<llama_pos>(llama_n_ctx(model->getContext()));
  ASSERT_GT(preRequestNPast, ctxSize / 2)
      << "turn 2 did not consume enough context to overflow on turn 3; "
         "increase the bulk repeat count. nPast="
      << preRequestNPast << " ctxSize=" << ctxSize;
  const llama_pos preRequestSeqPosMax = seqPosMax(*model);

  // Turn 3 sized so `preRequestNPast + nTokens` exceeds the context, so this
  // must throw.
  const std::string overflow = repeat("Please describe. ", /*times=*/50);
  EXPECT_THROW(
      {
        (void)driver.evalMessageWithTools(
            {makeMsg("user", overflow)},
            {},
            /*isCacheLoaded=*/false,
            /*prefill=*/true);
      },
      qvac_errors::StatusError);

  EXPECT_EQ(driver.getNPast(), preRequestNPast)
      << "an overflowing prefill throws before any decode, so the cursor "
         "must still sit at the end of turn 2";
  EXPECT_EQ(seqPosMax(*model), preRequestSeqPosMax)
      << "live KV must be untouched by the refused prompt — leftover cells "
         "would contaminate the next turn";

  const LlmContext::EvalMessageResult recoveryResult =
      driver.evalMessageWithTools(
          {makeMsg("user", "Recovery ping")},
          {},
          /*isCacheLoaded=*/false,
          /*prefill=*/true);
  EXPECT_TRUE(recoveryResult.ok)
      << "a short prefill must still succeed after the refused one";
  EXPECT_FALSE(recoveryResult.cancelled);
  EXPECT_TRUE(recoveryResult.rollbackOk);
}

// ============================================================================
// Layer 2b: MtmdLlmContext cancel paths via the high-level LlamaModel API
// ============================================================================
//
// `MtmdLlmContext` is constructed indirectly inside `LlamaModel` and its
// cancel flag (`stopGeneration_`) is only propagated when an inference is
// already in flight (see `LlamaModel::cancelImpl`). The deterministic
// "stop before evalMessageWithTools" pattern we use for `TextLlmContext`
// doesn't transfer here without direct construction, which requires a
// `common_init_result_ptr` that the model owns internally. So we drive
// these scenarios end-to-end with a worker thread + `LlamaModel::cancel`,
// mirroring the existing `AddonCppTest.StopDuringGeneration` pattern.

class MtmdLlmContextCancelTest : public ::testing::Test {};

// TODO #1 coverage: cancel an in-flight hybrid multimodal inference and
// verify the model survives — i.e. the next prompt succeeds. This is a
// recovery-only assertion because the mtmd prefill loop processes each
// text chunk as a single atomic `mtmd_helper_eval_chunk_single` call,
// so a text-only prompt collapses to one chunk with exactly one cancel
// check at the very top. The mid-prefill rollback case (cancel landing
// AFTER at least one chunk has decoded) is exercised by the sibling
// `CancelDuringImageChunkRollsBackHybridMtmdCache` test below, which
// guarantees multiple chunks by attaching an image.
TEST_F(MtmdLlmContextCancelTest, CancelDuringPrefillLeavesHybridMtmdUsable) {
  auto model = loadMtmdModel(qwen35HybridModelPath(), qwen35MmprojPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid multimodal model not found";
  }

  // Prefill-only call so generation timing is not a factor.
  LlamaModel::Prompt cancelTargetPrompt;
  cancelTargetPrompt.input = R"([
    {"role":"user","content":"Cancel target: a moderately long prompt that gives the worker a chance to start prefill before cancel fires."}
  ])";
  cancelTargetPrompt.prefill = true;

  std::atomic<bool> done{false};
  std::thread worker([&] {
    try {
      model->processPrompt(cancelTargetPrompt);
    } catch (...) {
      // Cancel may surface as a status error; treat as a clean cancel.
    }
    done.store(true);
  });

  // Brief head start so the worker enters the prefill loop.
  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  EXPECT_NO_THROW(model->cancel());

  // Wait for the worker to unwind.
  ASSERT_TRUE(awaitCancelledWorker(worker, done, [&] { model->cancel(); }))
      << "worker did not unwind within 120s of cancel";

  // Recovery: the model must accept another inference cleanly.
  LlamaModel::Prompt recovery = makeMtmdRecoveryPrompt();
  EXPECT_NO_THROW({ (void)model->processPrompt(recovery); });
}

// TODO #2 coverage: cancel a hybrid multimodal prefill AFTER an image
// chunk has been committed to the KV cache (or at least started). The
// previous metadata-resync workaround failed exactly here because
// `llama_memory_seq_pos_max` does not report Qwen3VL M-RoPE x/y
// coordinates stored as extended metadata on image cells; the snapshot
// path captures the full sequence state including those coordinates,
// so cancel can drop the image-chunk cells along with everything else.
// Asserts the rollback brings the cache back to empty and a follow-up
// inference works.
TEST_F(
    MtmdLlmContextCancelTest, CancelDuringImageChunkRollsBackHybridMtmdCache) {
  auto model = loadMtmdModel(qwen35HybridModelPath(), qwen35MmprojPath());
  if (!model) {
    GTEST_SKIP() << "Qwen3.5 hybrid multimodal model not found";
  }

  const fs::path imagePath = multimodalTestImagePath();
  if (!fs::exists(imagePath)) {
    GTEST_SKIP() << "Multimodal test image not found at " << imagePath;
  }

  // Prompt with an image chunk followed by a text chunk — the exact
  // shape the deleted metadata-resync workaround was designed for
  // (cancel landing between chunks).
  LlamaModel::Prompt prompt;
  prompt.input =
      R"([{"role": "user", "type": "media", "content": ""},)"
      R"( {"role": "user", "content": "Describe this image in detail with as much length as possible to give the cancel signal a wide mid-prefill window."}])";
  prompt.media.push_back(readBinaryFile(imagePath));
  prompt.prefill = true;

  std::atomic<bool> done{false};
  std::thread worker([&] {
    try {
      model->processPrompt(prompt);
    } catch (...) {
      // Cancel may surface as a status error; treat as a clean cancel.
    }
    done.store(true);
  });

  // Image-chunk decoding on Qwen3.5 vision typically takes well over
  // 50ms even on M-series; this head start reliably lands cancel while
  // the prefill loop is still iterating chunks.
  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  EXPECT_NO_THROW(model->cancel());

  ASSERT_TRUE(awaitCancelledWorker(worker, done, [&] { model->cancel(); }))
      << "worker did not unwind within 120s of cancel";

  // Strong assertion: the snapshot must have rolled the cache back to
  // empty, including any image-chunk KV cells that were committed
  // before cancel landed. If the deleted metadata-resync workaround
  // were still in effect this would fail because `seq_pos_max` cannot
  // see the image-chunk extended metadata.
  EXPECT_EQ(seqPosMax(*model), -1)
      << "cancelled hybrid mtmd prefill with image chunk must restore "
         "the pre-prefill cursor; non-empty cache means image-chunk "
         "cells leaked past cancel";

  // Recovery: the model must accept another inference (with or without
  // an image) cleanly on the rolled-back cache.
  LlamaModel::Prompt recovery = makeMtmdRecoveryPrompt();
  EXPECT_NO_THROW({ (void)model->processPrompt(recovery); });
}

// Same recovery property on a pure-attention multimodal model (SmolVLM).
// Regression guard: our changes to the prefill cancel block in
// `MtmdLlmContext::evalMessageWithTools` must not change the existing
// pure-attention cancel behaviour.
TEST_F(
    MtmdLlmContextCancelTest,
    CancelDuringPrefillLeavesPureAttentionMtmdUsable) {
  const std::string smolvlmPath = test_common::BaseTestModelPath::get(
      "SmolVLM-500M-Instruct-Q8_0.gguf", "SmolVLM-500M-Instruct.gguf");
  const std::string smolvlmMmproj = test_common::BaseTestModelPath::get(
      "mmproj-SmolVLM-500M-Instruct-Q8_0.gguf",
      "mmproj-SmolVLM-500M-Instruct.gguf");
  auto model = loadMtmdModel(smolvlmPath, smolvlmMmproj);
  if (!model) {
    GTEST_SKIP() << "SmolVLM pure-attention multimodal model not found";
  }

  LlamaModel::Prompt cancelTargetPrompt;
  cancelTargetPrompt.input = R"([
    {"role":"user","content":"Cancel target: a moderately long prompt for the pure-attention multimodal cancel path."}
  ])";
  cancelTargetPrompt.prefill = true;

  std::atomic<bool> done{false};
  std::thread worker([&] {
    try {
      model->processPrompt(cancelTargetPrompt);
    } catch (...) {
      // Cancel may surface as a status error; treat as a clean cancel.
    }
    done.store(true);
  });

  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  EXPECT_NO_THROW(model->cancel());

  ASSERT_TRUE(awaitCancelledWorker(worker, done, [&] { model->cancel(); }));

  LlamaModel::Prompt recovery = makeMtmdRecoveryPrompt();
  EXPECT_NO_THROW({ (void)model->processPrompt(recovery); });
}

// A media chunk that fails after the reconciled text suffix was decoded by
// hand rolls the request back. The rollback must drop the suffix's KV cells
// too, although the context's cursor had not caught up with them yet.
TEST_F(
    MtmdLlmContextCancelTest,
    FailedMediaChunkAfterReconciledSuffixDropsItsKvCells) {
  const std::string smolvlmPath = test_common::BaseTestModelPath::get(
      "SmolVLM-500M-Instruct-Q8_0.gguf", "SmolVLM-500M-Instruct.gguf");
  const std::string smolvlmMmproj = test_common::BaseTestModelPath::get(
      "mmproj-SmolVLM-500M-Instruct-Q8_0.gguf",
      "mmproj-SmolVLM-500M-Instruct.gguf");
  auto model = loadMtmdModel(smolvlmPath, smolvlmMmproj);
  if (!model) {
    GTEST_SKIP() << "SmolVLM pure-attention multimodal model not found";
  }
  const fs::path imagePath = multimodalTestImagePath();
  if (!fs::exists(imagePath)) {
    GTEST_SKIP() << "Multimodal test image not found at " << imagePath;
  }
  auto* mtmd =
      dynamic_cast<MtmdLlmContext*>(LlamaModelTestPeer::llmContext(*model));
  ASSERT_NE(mtmd, nullptr);
  auto* mem = llama_get_memory(mtmd->getCtx());
  ASSERT_NE(mem, nullptr);
  const fs::path cacheFile =
      fs::temp_directory_path() /
      ("mtmd-failed-chunk-rollback-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()) +
       ".bin");
  fs::remove(cacheFile);

  LlamaModel::Prompt first;
  first.input =
      R"([{"role":"user","content":"Name three colours of the rainbow."}])";
  first.cacheKey = cacheFile.string();
  ASSERT_NO_THROW((void)model->processPrompt(first));
  const llama_pos afterFirst = mtmd->getNPast();
  ASSERT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, afterFirst);

  // The replaced answer makes the history diverge inside the first text
  // chunk, so the rest of it is decoded by hand before the image fails.
  LlamaModel::Prompt second;
  second.input =
      R"([{"role":"user","content":"Name three colours of the rainbow."},)"
      R"({"role":"assistant","content":"Red, green and blue."},)"
      R"({"role":"user","type":"media","content":""},)"
      R"({"role":"user","content":"What is in this image?"}])";
  second.media.push_back(readBinaryFile(imagePath));
  second.cacheKey = cacheFile.string();
  mtmd->failNextMediaChunkForTesting();
  EXPECT_THROW((void)model->processPrompt(second), qvac_errors::StatusError);

  EXPECT_EQ(llama_memory_seq_pos_max(mem, 0) + 1, mtmd->getNPast())
      << "the rollback left KV cells past the cursor (" << mtmd->getNPast()
      << ")";
  EXPECT_LE(mtmd->getNPast(), afterFirst);
  fs::remove(cacheFile);
}

// ============================================================================
// Layer 2c: end-to-end cancel during generation via the high-level API
// ============================================================================

// Threaded cancel test: spawn the inference, set the cancel flag from
// another thread, then verify that the model survives and a follow-up
// inference still works. This is the only test that exercises the
// generation-cancel restore path (`TextLlmContext::onCancel` with a real
// in-flight generation).
//
// Test is timing-sensitive: retry with a fresh context and issue cancel from
// the streaming callback after generated output starts. That avoids accepting a
// run where the decode completed before the cancel signal reached the context.
TEST(
    TextLlmContextCancelDuringGenerationTest, HybridModelSurvivesMidGenCancel) {
  const std::string modelPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  constexpr int kMaxAttempts = 3;
  for (int attempt = 1; attempt <= kMaxAttempts; ++attempt) {
    std::unordered_map<std::string, std::string> config;
    config["device"] = test_common::getTestDevice();
    config["ctx_size"] = "4096";
    config["gpu_layers"] = test_common::getTestGpuLayers();
    config["n_predict"] = "256"; // long enough to cancel mid-flight
    config["backendsDir"] = test_common::getTestBackendsDir().string();

    std::string mp = modelPath;
    std::string proj;
    auto model = std::make_unique<LlamaModel>(
        std::move(mp), std::move(proj), std::move(config));
    model->waitForLoadInitialization();
    ASSERT_TRUE(model->isLoaded());
    LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
    ASSERT_NE(baseCtx, nullptr);

    std::atomic<bool> cancelIssued{false};
    std::atomic<unsigned> callbackCount{0};
    std::exception_ptr generationError;

    LlamaModel::Prompt longPrompt;
    longPrompt.input = R"([
      {"role":"user","content":"Write a long story about a dragon."}
    ])";
    // The pre-request snapshot is captured unconditionally for hybrid /
    // recurrent models.
    longPrompt.outputCallback = [&](const std::string&) {
      const unsigned seen = callbackCount.fetch_add(1) + 1;
      if (seen >= 2 && !cancelIssued.exchange(true)) {
        baseCtx->stop();
      }
    };

    std::atomic<bool> generationDone{false};
    std::thread gen([&] {
      try {
        model->processPrompt(longPrompt);
      } catch (...) {
        generationError = std::current_exception();
      }
      generationDone.store(true);
    });

    ASSERT_TRUE(awaitCancelledWorker(gen, generationDone))
        << "model did not unwind within 120s of callback cancel attempt "
        << attempt;

    if (!cancelIssued.load()) {
      continue;
    }

    if (generationError != nullptr) {
      try {
        std::rethrow_exception(generationError);
      } catch (const std::exception& ex) {
        FAIL() << "generation threw after callback cancel on attempt "
               << attempt << ": " << ex.what();
      } catch (...) {
        FAIL() << "generation threw non-std exception after callback cancel on "
                  "attempt "
               << attempt;
      }
    }

    ASSERT_GE(callbackCount.load(), 2u)
        << "cancel must be issued after generated output has started";

    // Recovery: subsequent inference must succeed on the cancelled context.
    LlamaModel::Prompt shortPrompt;
    shortPrompt.input = R"([{"role":"user","content":"Hi"}])";
    EXPECT_NO_THROW({
      std::string output = model->processPrompt(shortPrompt);
      EXPECT_GT(output.length(), 0u);
    });
    return;
  }
  FAIL() << "generation finished before callback-triggered cancel across "
         << kMaxAttempts << " attempts";
}

// A cancelled cached request commits what the caller already received: the
// prompt suffix and every streamed token stay resident, and an explicit
// `saveCache` persists them. On a hybrid model that means the cancel path
// must not restore the pre-request snapshot.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    SinglePromptHybridCancelCommitsAndSavesCache) {
  const std::string modelPath = qwen35HybridModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "32";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("single-cancel-commit-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()) +
       ".ggsq");
  fs::remove(cachePath);

  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(seed));
  ASSERT_NO_THROW(model->saveCache(cachePath.string()));
  ASSERT_TRUE(fs::exists(cachePath));
  ASSERT_GT(fs::file_size(cachePath), 0u);

  const std::vector<uint8_t> before = readBinaryFile(cachePath);
  ASSERT_FALSE(before.empty());

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  const llama_pos preRequestNPast = baseCtx->getNPast();
  ASSERT_GT(preRequestNPast, 0);

  std::atomic<bool> cancelled{false};
  LlamaModel::Prompt cancellable;
  cancellable.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":"Start answering, then cancel."}])";
  cancellable.cacheKey = cachePath.string();
  cancellable.outputCallback = [&](const std::string&) {
    if (cancelled.exchange(true)) {
      return;
    }
    baseCtx->stop();
  };

  ASSERT_NO_THROW(model->processPrompt(cancellable));
  ASSERT_TRUE(cancelled.load())
      << "test did not reach the streaming callback to cancel";

  EXPECT_GT(baseCtx->getNPast(), preRequestNPast)
      << "cancel must keep the decoded prompt suffix and streamed tokens "
         "resident instead of restoring the pre-request snapshot";
  ASSERT_NO_THROW(model->saveCache(cachePath.string()));
  const std::vector<uint8_t> after = readBinaryFile(cachePath);
  EXPECT_NE(after, before)
      << "a cancelled cached request commits, so saveCache must persist the "
         "committed state";

  // The committed state is a valid prefix for the next authoritative turn.
  LlamaModel::Prompt followup;
  followup.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":"Start answering, then cancel."},)"
      R"({"role":"assistant","content":"Sure."},)"
      R"({"role":"user","content":"Now answer briefly."}])";
  followup.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(followup));

  fs::remove(cachePath);
}

// Cancelling a cached request during prefill rolls it back: the caller
// received nothing, so nothing it added is kept and the on-disk file is
// untouched. The seed ends with its generation prompt, which the second user
// message replaces, so the request restores the seed's end-of-history
// checkpoint first and the rollback lands there, short of the seed cursor:
// those KV cells are gone, and memory must end where the cursor says.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    SinglePromptHybridPrefillCancelRollsBackToSeed) {
  const std::string modelPath = qwen35HybridModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["batch-size"] = "1";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("single-prefill-cancel-rollback-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()) +
       ".ggsq");
  fs::remove(cachePath);

  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(seed));
  ASSERT_NO_THROW(model->saveCache(cachePath.string()));
  ASSERT_TRUE(fs::exists(cachePath));

  const std::vector<uint8_t> before = readBinaryFile(cachePath);
  ASSERT_FALSE(before.empty());

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  const llama_pos preRequestNPast = baseCtx->getNPast();
  ASSERT_GT(preRequestNPast, 0);

  std::string longBody;
  for (int i = 0; i < 220; ++i) {
    longBody += "prefill cancellation rollback marker ";
  }

  LlamaModel::Prompt cancellable;
  cancellable.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":")" +
      longBody + R"("}])";
  cancellable.prefill = true;
  cancellable.cacheKey = cachePath.string();
  constexpr int kCancelAtCheck = 20;
  int checks = 0;
  cancellable.cancelRequested = cancelAtCheck(kCancelAtCheck, checks);
  try {
    model->processPrompt(cancellable);
  } catch (...) {
    // Treat any cancel-surface exception as a completed cancel for this test.
  }
  ASSERT_GE(checks, kCancelAtCheck)
      << "test setup: the prompt must be long enough to reach the cancel";

  EXPECT_GT(baseCtx->getNPast(), 0);
  EXPECT_LE(baseCtx->getNPast(), preRequestNPast)
      << "a cancelled cached prefill must keep nothing it decoded";
  EXPECT_EQ(
      llama_memory_seq_pos_max(llama_get_memory(baseCtx->getCtx()), 0) + 1,
      baseCtx->getNPast())
      << "the cursor must match the end of live memory";
  EXPECT_EQ(readBinaryFile(cachePath), before)
      << "a cancelled prefill must not rewrite the last known-good cache";

  // The restored seed must remain a usable base for the next request.
  LlamaModel::Prompt followup;
  followup.input = cancellable.input;
  followup.prefill = true;
  followup.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(followup));
  EXPECT_GT(baseCtx->getNPast(), preRequestNPast)
      << "a fresh prefill after the rolled-back cancel must extend the seed";

  fs::remove(cachePath);
}

// Mid-prefill cancel on a hybrid model via the high-level API. Unlike the
// `PrefillCancelAtEntry*` cases above (which set the stop flag before
// `evalMessageWithTools` runs and never decode any chunks), this test
// signals cancel from another thread AFTER prefill has started. A
// sufficiently long prompt + low `n_batch` ensures the prefill loop
// crosses the cancel check at least once with `tokenIndex > 0`, exercising
// the snapshot restore path. The post-cancel cache cursor must roll back
// to the pre-prefill position so subsequent inference is unaffected.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    MidPrefillCancelRollsBackHybridCache) {
  const std::string modelPath = qwen35HybridModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3.5 hybrid model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  // Force a multi-chunk prefill so cancel can land mid-loop with at
  // least one chunk already decoded. `batch-size` is the llama.cpp
  // config knob honored by LlamaModel; small value + long prompt
  // guarantees many chunks.
  config["batch-size"] = "16";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  // Long prompt: with batch-size=16 this is dozens of chunks, giving the
  // worker plenty of opportunities to observe the cancel flag mid-loop.
  // The prompt is deliberately large so the 50ms head start below
  // reliably lands cancel AFTER the first chunk has been decoded — the
  // case that actually exercises the partial-prefill rollback path
  // rather than a degenerate "cancel before any decode" restore-to-empty.
  LlamaModel::Prompt longPrompt;
  longPrompt.input = R"([
    {"role":"user","content":"This is a deliberately long user message that the prefill loop must consume across many chunks. The point of this prompt is to make the cancel signal land well inside the prefill loop so the snapshot-restore rollback path runs with multiple decoded chunks already in the recurrent state. Keep going so this comfortably exceeds dozens of chunks at batch-size=16. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum. Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium, totam rem aperiam, eaque ipsa quae ab illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo."}
  ])";
  longPrompt.prefill = true;

  std::atomic<bool> done{false};
  std::thread worker([&] {
    try {
      model->processPrompt(longPrompt);
    } catch (...) {
      // Cancel may surface as a status error; treat as a clean cancel.
    }
    done.store(true);
  });

  // Head start so the worker enters the prefill loop. 50ms is enough
  // for several chunks to decode on M-series Macs and CI runners given
  // batch-size=16 and the ~250-token prompt above, so cancel reliably
  // lands AFTER decoded chunks — exercising the partial-prefill
  // rollback rather than a degenerate "cancel before any decode"
  // restore-to-empty. Failure mode would be cancel landing AFTER
  // prefill completes, which the prompt length + small batch make
  // very unlikely.
  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  EXPECT_NO_THROW(model->cancel());

  ASSERT_TRUE(awaitCancelledWorker(worker, done, [&] { model->cancel(); }))
      << "worker did not unwind within 120s of cancel";

  // Core assertion: the recurrent rollback must have fully rewound the
  // cache. Pre-prefill position on a fresh model is -1; any residual
  // KV cells from the cancelled prefill would push this above -1.
  EXPECT_EQ(seqPosMax(*model), -1)
      << "cancelled hybrid prefill must restore the pre-prefill cache "
         "cursor; residual cells indicate the snapshot rollback did not "
         "run or was bypassed";

  // Recovery: a fresh prefill must succeed on the rolled-back cache.
  LlamaModel::Prompt recovery;
  recovery.input = R"([{"role":"user","content":"Hi"}])";
  EXPECT_NO_THROW({
    std::string output = model->processPrompt(recovery);
    EXPECT_GT(output.length(), 0u);
  });
}

// A cancel can land while a cancelled run unwinds: the prefill loop consumes
// the stop flag before its rollback, and the run counter still counts the run,
// so the cancel sets the flag again. On a backend whose rollback is slow
// (Vulkan) the test above re-sends its cancel into that window. The next
// request must not inherit the flag: it runs and answers instead of stopping
// before its first decode with an empty result.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    StopFlagLeftByAnUnwindingRunDoesNotStopTheNextRequest) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }
  auto model = loadTextModel(modelPath);
  ASSERT_NE(model, nullptr);
  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);

  // What a cancel landing in the previous run's tail leaves behind.
  baseCtx->stop();

  LlamaModel::Prompt next;
  next.input =
      R"([{"role":"user","content":"Answer with exactly one word: ok"}])";
  std::string output;
  ASSERT_NO_THROW(output = model->processPrompt(next));
  EXPECT_FALSE(output.empty())
      << "the request inherited a stop flag left before it started";
  EXPECT_GT(baseCtx->getNPast(), 0) << "the request decoded nothing";

  // The untagged entry the browser binding runs every prompt through.
  baseCtx->stop();
  ASSERT_NO_THROW(
      output = std::any_cast<std::string>(model->process(std::any(next))));
  EXPECT_FALSE(output.empty())
      << "the untagged request inherited a stop flag left before it started";
}

// ============================================================================
// Layer 2c: cache-save failure recovery
// ============================================================================

namespace {} // namespace

TEST(
    TextLlmContextCancelDuringGenerationTest,
    ExplicitSaveFailureKeepsTheConversationForARetry) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const fs::path missingParent =
      fs::temp_directory_path() /
      ("explicit-save-failure-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()));
  const fs::path badCachePath = missingParent / "cache.ggsq";
  ASSERT_FALSE(fs::exists(missingParent))
      << "precondition: missing parent directory forces saveCache failure";

  LlamaModel::Prompt failing;
  failing.input = R"([{"role":"user","content":"This save should fail."}])";
  failing.cacheKey = badCachePath.string();
  ASSERT_NO_THROW(model->processPrompt(failing));
  EXPECT_THROW(
      model->saveCache(badCachePath.string()), qvac_errors::StatusError);
  EXPECT_FALSE(fs::exists(badCachePath));

  // The conversation stays active and unsaved, so the same save succeeds
  // once the directory exists, and the key still continues from memory.
  fs::create_directories(missingParent);
  ASSERT_NO_THROW(model->saveCache(badCachePath.string()));
  EXPECT_TRUE(fs::exists(badCachePath));

  LlamaModel::Prompt followup;
  followup.input = R"([{"role":"user","content":"This save should fail."},)"
                   R"({"role":"assistant","content":"Ok."},)"
                   R"({"role":"user","content":"Continue."}])";
  followup.cacheKey = badCachePath.string();
  ASSERT_NO_THROW(model->processPrompt(followup));
  EXPECT_GT(
      test_common::getStatValue(model->runtimeStats(), "CacheTokens"), 0.0);
  fs::remove_all(missingParent);
}

// A pure-attention model needs no full-state temp-file dump for an
// append-only cached request: cancel commits the streamed tokens, and the
// only rollback case (a failure) trims the KV tail. The dump is reserved for
// a divergent history, where reconciliation discards resident state a trim
// cannot bring back.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    PureAttentionAppendOnlyCachedCancelCommitsWithoutSnapshot) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "32";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("pure-attention-cancel-rollback-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()) +
       ".ggsq");
  fs::remove(cachePath);

  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(seed));
  ASSERT_NO_THROW(model->saveCache(cachePath.string()));
  ASSERT_TRUE(fs::exists(cachePath));

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  auto* textCtx = dynamic_cast<TextLlmContext*>(baseCtx);
  ASSERT_NE(textCtx, nullptr);
  const llama_pos preRequestNPast = baseCtx->getNPast();
  ASSERT_GT(preRequestNPast, 0);

  std::atomic<bool> observed{false};
  std::atomic<bool> snapshotSeen{false};
  LlamaModel::Prompt cancellable;
  // Full-history continuation: the seed turn is a prefix, so reconciliation
  // only appends and no resident state is discarded.
  cancellable.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":"Start answering, then cancel."}])";
  cancellable.cacheKey = cachePath.string();
  cancellable.outputCallback = [&](const std::string&) {
    if (observed.exchange(true)) {
      return;
    }
    snapshotSeen.store(textCtx->hasPreRequestCacheSnapshotForTesting());
    baseCtx->stop();
  };

  ASSERT_NO_THROW(model->processPrompt(cancellable));
  ASSERT_TRUE(observed.load())
      << "test did not reach the streaming callback to inspect the request";
  EXPECT_FALSE(snapshotSeen.load())
      << "an append-only cached request on pure-attention memory must not "
         "write a full-state snapshot";
  const llama_pos afterCancelNPast = baseCtx->getNPast();
  EXPECT_GT(afterCancelNPast, preRequestNPast)
      << "cancel must commit the decoded suffix and streamed tokens";

  // The committed sequence must still be a usable prefix for the next
  // authoritative turn.
  LlamaModel::Prompt followup;
  followup.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":"Answer briefly this time."}])";
  followup.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(followup));
  EXPECT_GT(baseCtx->getNPast(), preRequestNPast);

  fs::remove(cachePath);
}

// A cached request whose history diverges from the resident cache trims the
// old tail before prefilling. On a pure-attention model that must not cost a
// snapshot: a rollback lands on the shared prefix, the state a retry reuses,
// so nothing is ever written to disk for these models.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    PureAttentionDivergentPrefillCancelRollsBackToSharedPrefixWithoutSnapshot) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["batch-size"] = "1";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("pure-attention-divergent-cancel-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()) +
       ".ggsq");
  fs::remove(cachePath);

  // Seed a full turn so the cache holds a generated answer the next history
  // will not reproduce verbatim.
  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  seed.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(seed));

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  const llama_pos seededNPast = baseCtx->getNPast();
  ASSERT_GT(seededNPast, 0);
  const uint64_t filesBefore = sequenceStateSnapshotFilesWritten();

  // Diverges right after the first user message: the seed's generated
  // answer is replaced by a different assistant message.
  std::string longBody;
  for (int i = 0; i < 220; ++i) {
    longBody += "divergent prefill cancellation marker ";
  }
  LlamaModel::Prompt divergent;
  divergent.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"assistant","content":"A different answer."},)"
      R"({"role":"user","content":")" +
      longBody + R"("}])";
  divergent.prefill = true;
  divergent.cacheKey = cachePath.string();
  constexpr int kCancelAtCheck = 20;
  int checks = 0;
  divergent.cancelRequested = cancelAtCheck(kCancelAtCheck, checks);
  try {
    model->processPrompt(divergent);
  } catch (...) {
    // Treat any cancel-surface exception as a completed cancel for this test.
  }
  ASSERT_GE(checks, kCancelAtCheck)
      << "test setup: the prompt must be long enough to reach the cancel";

  EXPECT_EQ(sequenceStateSnapshotFilesWritten(), filesBefore)
      << "a pure-attention divergent request must not write a snapshot file";
  const llama_pos afterCancelNPast = baseCtx->getNPast();
  EXPECT_GT(afterCancelNPast, 0)
      << "rollback must keep the prefix shared with the new prompt";
  EXPECT_LT(afterCancelNPast, seededNPast)
      << "rollback must land on the divergence point, not restore the seed's "
         "generated answer";

  // A retry of the same history starts from that shared prefix.
  LlamaModel::Prompt retry;
  retry.input = divergent.input;
  retry.prefill = true;
  retry.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(retry));
  EXPECT_GT(baseCtx->getNPast(), afterCancelNPast);
  EXPECT_EQ(sequenceStateSnapshotFilesWritten(), filesBefore)
      << "the retry must not write a snapshot file either";

  fs::remove(cachePath);
}

// Requests without a key follow the cached request's rules while
// `cache_share_across_keys` is on (the default): a cancel while the prompt is
// processed rolls back to the prefix it shares with the resident state.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    KeylessPrefillCancelRollsBackToSharedPrefix) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "8";
  config["batch-size"] = "1";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  ASSERT_NO_THROW(model->processPrompt(seed));

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  const llama_pos seededNPast = baseCtx->getNPast();
  ASSERT_GT(seededNPast, 0)
      << "test setup: a request without a key keeps its state";

  std::string longBody;
  for (int i = 0; i < 220; ++i) {
    longBody += "divergent prefill cancellation marker ";
  }
  LlamaModel::Prompt divergent;
  divergent.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"assistant","content":"A different answer."},)"
      R"({"role":"user","content":")" +
      longBody + R"("}])";
  divergent.prefill = true;
  constexpr int kCancelAtCheck = 20;
  int checks = 0;
  divergent.cancelRequested = cancelAtCheck(kCancelAtCheck, checks);
  try {
    (void)model->processPrompt(divergent);
  } catch (const std::exception&) {
    // How the cancel surfaces does not matter; the state it leaves does.
  }
  ASSERT_GE(checks, kCancelAtCheck)
      << "test setup: the prompt must be long enough to reach the cancel";

  const llama_pos afterCancelNPast = baseCtx->getNPast();
  EXPECT_GT(afterCancelNPast, 0)
      << "rollback must keep the prefix shared with the new prompt";
  EXPECT_LT(afterCancelNPast, seededNPast)
      << "rollback must land on the divergence point, not keep the "
         "partially processed prompt or restore the seed's answer";
}

// The commit side for a request without a key: a cancel once generation has
// started keeps the prompt and the streamed tokens resident.
TEST(
    TextLlmContextCancelDuringGenerationTest,
    KeylessCancelDuringGenerationCommitsStreamedTokens) {
  const std::string modelPath = qwen3PureAttentionModelPath();
  if (!fs::exists(modelPath)) {
    GTEST_SKIP() << "Qwen3-0.6B pure-attention model not found";
  }

  std::unordered_map<std::string, std::string> config;
  config["device"] = test_common::getTestDevice();
  config["ctx_size"] = "4096";
  config["gpu_layers"] = test_common::getTestGpuLayers();
  config["n_predict"] = "32";
  config["backendsDir"] = test_common::getTestBackendsDir().string();

  std::string mp = modelPath;
  std::string proj;
  auto model = std::make_unique<LlamaModel>(
      std::move(mp), std::move(proj), std::move(config));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  LlamaModel::Prompt seed;
  seed.input = R"([{"role":"user","content":"Remember the clean baseline."}])";
  seed.prefill = true;
  ASSERT_NO_THROW(model->processPrompt(seed));

  LlmContext* baseCtx = LlamaModelTestPeer::llmContext(*model);
  ASSERT_NE(baseCtx, nullptr);
  const llama_pos preRequestNPast = baseCtx->getNPast();
  ASSERT_GT(preRequestNPast, 0)
      << "test setup: a keyless prefill keeps its state";

  // The first piece can be the opener the template forced (`<think>\n` for
  // Qwen3), sent before any token is generated. It marks where the prompt
  // ends; cancel only once generated tokens have streamed after it.
  constexpr int kCancelAtPiece = 6;
  int pieces = 0;
  llama_pos promptEndNPast = -1;
  llama_pos cancelNPast = -1;
  LlamaModel::Prompt cancellable;
  cancellable.input =
      R"([{"role":"user","content":"Remember the clean baseline."},)"
      R"({"role":"user","content":"Start answering, then cancel."}])";
  cancellable.outputCallback = [&](const std::string&) {
    if (++pieces == 1) {
      promptEndNPast = baseCtx->getNPast();
    }
    if (pieces == kCancelAtPiece) {
      cancelNPast = baseCtx->getNPast();
      baseCtx->stop();
    }
  };

  ASSERT_NO_THROW(model->processPrompt(cancellable));
  ASSERT_NE(cancelNPast, -1)
      << "test setup: generation must stream enough pieces to cancel";
  ASSERT_GT(promptEndNPast, preRequestNPast)
      << "the processed prompt stays resident";
  ASSERT_GT(cancelNPast, promptEndNPast)
      << "test setup: generated tokens must stream before the cancel";
  // A piece streams before its token is decoded. The cancel keeps that token,
  // decodes nothing after it, and trims nothing, so generation stops exactly
  // one token past where the cancel landed.
  EXPECT_EQ(baseCtx->getNPast(), cancelNPast + 1)
      << "cancel must stop generation and keep exactly the streamed tokens";
}
