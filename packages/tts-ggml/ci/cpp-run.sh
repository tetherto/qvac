#!/usr/bin/env bash
# Runs the given command (the cpp:tests target passes `pnpm run test:cpp:run`) with every fixture the cpp:tests job
# stages: ci/cpp-models.sh converts Chatterbox and Supertonic, and test/integration/models.manifest.json (target
# cpp:tests) brings the rest from the registry. The target's next step, scripts/check-cpp-skips.js, fails on any test
# that still skips unless ci/cpp-allowed-skips.json names it.
set -euo pipefail
cd "$(dirname "$0")/.."
models="$PWD/models"
export ASAN_OPTIONS=alloc_dealloc_mismatch=0:detect_leaks=0:abort_on_error=1
export LSAN_OPTIONS="suppressions=$PWD/.lsan-suppressions.txt"
export QVAC_TEST_CHATTERBOX_T3_GGUF="$models/chatterbox-t3-mtl.gguf"
export QVAC_TEST_CHATTERBOX_S3GEN_GGUF="$models/chatterbox-s3gen-mtl.gguf"
export QVAC_TEST_SUPERTONIC_GGUF="$models/supertonic.gguf"
export QVAC_TEST_PARLER_GGUF="$models/parler-mini-v1-q8_0.gguf"
export QVAC_TEST_COSYVOICE_MODEL_DIR="$models/cosyvoice3"
export QVAC_TEST_AUDIO8_LM_GGUF="$models/audio8-lm-q8_0.gguf"
export QVAC_TEST_AUDIO8_DECODER_GGUF="$models/audio8-codec-decoder-q8_0.gguf"
export QVAC_TEST_AUDIO8_ENCODER_GGUF="$models/audio8-codec-encoder-q8_0.gguf"
export QVAC_TEST_AUDIO8_REFERENCE_WAV="$PWD/test/reference-audio/jfk.wav"
export QVAC_TEST_AUDIO8_REFERENCE_TEXT='And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
export QVAC_TEST_LAVASR_DENOISER_GGUF="$models/lavasr/lavasr-denoiser-f16.gguf"
export QVAC_TEST_MOSS_SFX_GGUF="$models/moss-sfx-v2-q8_0.gguf"
exec "$@"
