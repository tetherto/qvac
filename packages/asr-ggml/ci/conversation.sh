#!/usr/bin/env bash
set -euo pipefail

package_dir=$(cd "$(dirname "$0")/.." && pwd)
fabric_dir=$(cd "$package_dir/../fabric" && pwd)
speech_source=$(cd "$package_dir/../../cmake/qvac-addon" && pwd)/speech-source.json
build_dir="$package_dir/build/conversation-ci"
fabric_prebuilds="$fabric_dir/prebuilds"
staged_fabric="$build_dir/fabric-prebuilds"
staged_asr="$build_dir/asr-prebuilds"
saved_fabric="$build_dir/original-fabric-prebuilds"
host=darwin-arm64
export PATH="$PATH:$package_dir/node_modules/.bin"

prepare_fabric_port() {
  local registry="$build_dir/registry"
  local overlay="$build_dir/ports"
  local registry_revision=4146858ac93dc680fbc394109707c7977cce0b19
  local registry_url=https://github.com/tetherto/qvac-registry-vcpkg.git
  mkdir -p "$registry" "$overlay"
  git -C "$registry" init -q
  git -C "$registry" fetch -q --depth 1 "$registry_url" "$registry_revision"
  git -C "$registry" archive FETCH_HEAD:ports qvac-fabric | tar -xf - -C "$overlay"
  node --input-type=module - "$speech_source" "$overlay/qvac-fabric/portfile.cmake" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'

const [, , manifestFile, portFile] = process.argv
const { repository, revision, sha512 } = JSON.parse(readFileSync(manifestFile, 'utf8'))
const port = readFileSync(portFile, 'utf8')
const source = /(^[ \t]*REPO[ \t]+)(\S+)(\s+REF[ \t]+)\S+(\s+SHA512[ \t]+)\S+/m
const match = port.match(source)
if (!match || match[2] !== repository) throw new Error('Fabric overlay source does not match the speech source manifest')
writeFileSync(portFile, port.replace(source, (_, repo, name, ref, hash) =>
  repo + name + ref + revision + hash + sha512
))
JS
}

build_fabric() {
  prepare_fabric_port
  cd "$fabric_dir"
  bare-make generate -b "$build_dir/fabric" -D "VCPKG_OVERLAY_PORTS=$build_dir/ports"
  bare-make build -b "$build_dir/fabric"
  bare-make install -b "$build_dir/fabric" -p "$staged_fabric"
}

restore_fabric_prebuilds() {
  if [[ -L "$fabric_prebuilds" ]]; then
    unlink "$fabric_prebuilds"
  fi
  if [[ -e "$saved_fabric" ]]; then
    mv "$saved_fabric" "$fabric_prebuilds"
  fi
}

use_staged_fabric() {
  test -f "$staged_fabric/$host/qvac__fabric-$host.bare"
  test ! -e "$saved_fabric"
  if [[ -e "$fabric_prebuilds" ]]; then
    mv "$fabric_prebuilds" "$saved_fabric"
  fi
  trap restore_fabric_prebuilds EXIT
  ln -s "$staged_fabric" "$fabric_prebuilds"
  (cd "$fabric_dir" && npm run link:platform)
}

build_asr() {
  cd "$package_dir"
  bare-make generate -b "$build_dir/asr" \
    -D ASR_BUILD_CONVERSATION=ON -D ASR_CONVERSATION_TEST_HOOKS=ON
  bare-make build -b "$build_dir/asr"
  bare-make install -b "$build_dir/asr" -p "$staged_asr"
}

case "${1:-}" in
  build)
    build_fabric
    use_staged_fabric
    build_asr
    ;;
  test)
    use_staged_fabric
    cd "$package_dir"
    export QVAC_ASR_CONVERSATION_ADDON="$staged_asr/$host/qvac__asr-ggml-$host.bare"
    npm run test:integration:conversation
    ;;
  *)
    echo "Usage: bash ci/conversation.sh build|test" >&2
    exit 1
    ;;
esac
