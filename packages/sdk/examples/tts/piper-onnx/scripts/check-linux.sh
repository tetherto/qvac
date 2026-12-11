#!/usr/bin/env bash
# Exercise this checkout as a packed dependency of a fresh QVAC client.
set -euo pipefail
sdk_version=${1:?Pass a supported QVAC SDK version}
case "$sdk_version" in
  0.17.1|0.25.2) ;;
  *) echo "Unsupported SDK version: $sdk_version" >&2; exit 2 ;;
esac
package_root=$(cd "$(dirname "$0")/.." && pwd)
consumer=$(mktemp -d)
trap 'rm -rf -- "$consumer"' EXIT
cd "$package_root"
npm run build:native
python3 scripts/artifacts.py
node scripts/make-test-graphs.mjs
archive=$(npm pack --silent --pack-destination "$consumer")
cp examples/node/* "$consumer/"
cd "$consumer"
npm init -y >/dev/null
npm pkg set overrides.zod=4.6.7
npm install --ignore-scripts --no-audit --no-fund "@qvac/sdk@$sdk_version" bare-runtime@1.39.0 "./$archive"
node configure.mjs
export PATH="$consumer/node_modules/.bin:$PATH"
export LD_LIBRARY_PATH="$package_root/.build/linux-x64/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
voice="$package_root/.build/downloads/en_US-ljspeech-medium.onnx"
node check-graphs.mjs "$package_root/.build/test-graphs"
node speak.mjs "$voice" "$voice.json" "$consumer/hello.wav"
node check.mjs "$voice" "$voice.json"
