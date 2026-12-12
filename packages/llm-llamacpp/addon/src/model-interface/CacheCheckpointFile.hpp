#pragma once

#include <cstdint>
#include <string>

#include "CacheLedger.hpp"

namespace qvac_lib_inference_addon_llama::cache {

// A cacheKey file can carry the conversation's checkpoints after its
// sequence state, so a model loaded in a new process restores the
// end-of-history checkpoint instead of reprocessing the whole conversation on
// a hybrid or recurrent model. llama.cpp's `llama_state_seq_load_file` stops
// reading at the end of the sequence state and returns that offset, so files
// with the section load unchanged in older addon versions, which ignore it.
//
// Layout, host byte order like the rest of the file:
//   u32 magic "QCKP" · u32 version · u32 count (the newest checkpoint, and
//   the newest user-turn one when it is older: at most 2)
//   per checkpoint, oldest first:
//     i32 nPast
//     u32 flags (version 2+; bit 0: the history ends at a user message)
//     u32 word count · the checkpoint's ledger (`serialize`)
//     u64 payload size · the partial state (`llama_state_seq_get_data_ext`)
//     u64 payload hash (FNV-1a over the partial state)
//   u64 checksum over everything above except the payloads
// The checkpoint's KV-cell count is its ledger's. The section ends the file;
// a file without checkpoints has none.
inline constexpr uint32_t CHECKPOINT_SECTION_MAGIC = 0x504b4351; // "QCKP"
inline constexpr uint32_t CHECKPOINT_SECTION_VERSION = 2;
inline constexpr uint32_t CHECKPOINT_ENDS_AT_USER_TURN = 1U << 0;

/// Appends the newest partial checkpoint with a payload in `checkpoints`, and
/// the newest such one ending at a user message when it is older, oldest
/// first, to the cacheKey file at `path`, which already holds the header, the
/// ledger and the sequence state (a `.tmp` file before its promotion).
/// Shared-prefix checkpoints are never written. With none to write the file is
/// left untouched. On a write failure the file is cut back to its previous
/// size, so the state is still saved, and false is returned.
bool appendCheckpointSection(
    const std::string& path, const Checkpoints& checkpoints) noexcept;

/// Reads the checkpoints kept in the cacheKey file at `path`, whose sequence
/// state ends at `offset` (the value `llama_state_seq_load_file` returned).
/// Each is stored per `policy` (memory or disk) and kept only when its ledger
/// is a prefix of `resident`, the ledger loaded from the same file, and its
/// payload matches its hash; the list is then trimmed to `policy`'s count and
/// byte limits, oldest first. A missing section returns none; a malformed or
/// unknown one is logged and returns none, leaving the loaded state as it is.
[[nodiscard]] Checkpoints readCheckpointSection(
    const std::string& path, uint64_t offset, const Ledger& resident,
    const CheckpointPolicy& policy) noexcept;

} // namespace qvac_lib_inference_addon_llama::cache
