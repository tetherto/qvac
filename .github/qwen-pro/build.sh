#!/bin/bash
set -euo pipefail
root="$PWD"
out="$1"
app="$out/Payload/QwenPhone.app"
mkdir -p "$app/Frameworks"
flags=(-arch arm64 -isysroot "$(xcrun --sdk iphoneos --show-sdk-path)" -miphoneos-version-min=17.0 -std=c++17 -O3 -fobjc-arc -framework UIKit -framework Foundation)
plist() {
    python3 - "$1" "$2" "$3" <<'PY'
import sys, plistlib
_, directory, name, kind = sys.argv
app = kind == 'APPL'
info = dict(CFBundleExecutable=name, CFBundleName=name, CFBundlePackageType=kind,
    CFBundleIdentifier='io.tether.test.qvac' + ('' if app else '.'+name),
    CFBundleShortVersionString='1.0', CFBundleVersion='1', MinimumOSVersion='17.0',
    CFBundleSupportedPlatforms=['iPhoneOS'], CFBundleInfoDictionaryVersion='6.0', UIDeviceFamily=[1])
if app:
    info.update(UILaunchScreen={}, LSRequiresIPhoneOS=True, UIApplicationSceneManifest=dict(
        UIApplicationSupportsMultipleScenes=False, UISceneConfigurations=dict(UIWindowSceneSessionRoleApplication=[
            dict(UISceneConfigurationName='Benchmark',UISceneDelegateClassName='Phone')])))
with open(directory+'/Info.plist','wb') as f: plistlib.dump(info,f)
PY
}
engine() {
    local name="$1" repo="$2" sha="$3" stream="$4" src="$out/$1" build="$out/$1-ios"
    local fw="$app/Frameworks/$name.framework"
    mkdir -p "$fw" "$src"
    if [[ "$#" == 6 ]]; then
        src="$5"
        build="$6"
    else
        curl --retry 3 -fsSL "https://codeload.github.com/$repo/tar.gz/$sha" -o "$out/$name.tar.gz"
        tar -xzf "$out/$name.tar.gz" --strip-components=1 -C "$src"
        cmake -S "$src" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS \
            -DCMAKE_OSX_SYSROOT=iphoneos -DCMAKE_OSX_DEPLOYMENT_TARGET=17.0 -DCMAKE_OSX_ARCHITECTURES=arm64 \
            -DBUILD_SHARED_LIBS=OFF -DGGML_BACKEND_DL=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON \
            -DLLAMA_BUILD_COMMON=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
            -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_MTMD=OFF -DLLAMA_BUILD_UI=OFF \
            -DLLAMA_QWEN_APPLE_STREAMING="$stream"
        cmake --build "$build" --target llama -j 4
    fi
    local libs=()
    while read -r lib; do libs+=("$lib"); done < <(find "$build" \( -name libllama.a -o -name 'libggml*.a' \))
    if [[ "$name" == Fabric ]]; then libs+=(-DFABRIC); fi
    xcrun --sdk iphoneos clang++ "${flags[@]}" -dynamiclib -install_name "@rpath/$name.framework/$name" \
        -Wl,-exported_symbol,_measure -I"$src/include" -I"$src/ggml/include" "$root/Engine.mm" "${libs[@]}" \
        -framework Metal -framework MetalKit -framework Accelerate -framework CoreGraphics -framework CoreVideo \
        -framework CoreML -o "$fw/$name"
    plist "$fw" "$name" FMWK
}
engine Fabric tetherto/qvac-fabric e5f6659cf54b86ea4238f96935409fe326fd5812 ON "${@:2:2}"
engine Upstream ggml-org/llama.cpp 21c8a8b9c9d374c76a4ed415433e3c287cd5c133 OFF "${@:4:2}"
plist "$app" QwenPhone APPL
cp continuations.json "$app/"
xcrun --sdk iphoneos clang++ "${flags[@]}" Phone.mm -o "$app/QwenPhone"
