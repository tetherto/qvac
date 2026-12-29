#!/usr/bin/env bash
set -euo pipefail

package_dir=$(cd "$(dirname "$0")/.." && pwd)
build_dir="$package_dir/build/conversation-ci"
staged_asr="$build_dir/asr-prebuilds"
host=darwin-arm64
export PATH="$PATH:$package_dir/node_modules/.bin"
cd "$package_dir"

case "${1:-}" in
  build)
    bare-make generate -b "$build_dir/asr" \
      -D ASR_BUILD_CONVERSATION=ON -D ASR_CONVERSATION_TEST_HOOKS=ON
    bare-make build -b "$build_dir/asr"
    bare-make install -b "$build_dir/asr" -p "$staged_asr"
    ;;
  test)
    export QVAC_ASR_CONVERSATION_ADDON="$staged_asr/$host/qvac__asr-ggml-$host.bare"
    npm run test:integration:conversation
    ;;
  *)
    echo "Usage: bash ci/conversation.sh build|test" >&2
    exit 1
    ;;
esac
