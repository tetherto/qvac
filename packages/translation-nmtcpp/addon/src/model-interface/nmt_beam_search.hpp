#pragma once

#include <cstdint>
#include <functional>
#include <thread>

int nmtDecodeBeamSearch(
    struct nmt_context* ctx, // NOLINT(readability-identifier-naming)
    int beamSize, int maxTokens);

// Number of self-attention cache cells beam search needs for beamSize beams
// over a decoder context of nDecoderCtx tokens, or -1 when beamSize is below 1
// or the count does not fit the int that nmtKvCacheInit takes.
int64_t nmtBeamKvCells(int64_t beamSize, int64_t nDecoderCtx);

// Starts a thread that runs a share of the work.
using NmtShareLauncher = std::function<std::thread(std::function<void()>)>;

// Runs share(0) .. share(nShares - 1). share(0) runs on the calling thread and
// the others on threads from launch; a share whose thread cannot be started
// runs on the calling thread instead. Returns once every share has finished
// and every thread has been joined, then rethrows the first exception a share
// threw, if any.
void nmtRunShares(
    int nShares, const std::function<void(int)>& share,
    const NmtShareLauncher& launch = {});
