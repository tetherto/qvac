"""Assemble native libraries and the JS bundle for one ABI. Gradle builds the offline demo APK."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
from zipfile import ZipFile
from artifacts import NATIVE_NOTICES, ROOT, fetch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('target', choices=('android-x64','android-arm64'))
args = parser.parse_args()
target = args.target
abi = {'android-x64':'x86_64', 'android-arm64':'arm64-v8a'}[target]
app = ROOT/'.build/android-worklet'/target
assets = app/'assets'
assets.mkdir(parents=True, exist_ok=True)
lib = app/'jniLibs'/abi
lib.mkdir(parents=True, exist_ok=True)
entry = ROOT/'examples/speak.mjs'
bin_dir = ROOT/'node_modules/.bin'
header = fetch('bare-kit.h')
kit = fetch('bare-kit-kotlin-0.2.9.zip')
with ZipFile(kit) as archive, (lib/'libbare-kit.so').open('wb') as dest:
    with archive.open(f'prebuilds/v8/android/{abi}/libbare-kit.so') as src:
        shutil.copyfileobj(src, dest)
# Link our module to the host's Bare exports. This also validates every imported Bare symbol.
subprocess.run([sys.executable, ROOT/'scripts/build-native.py', target, '--bare-kit', lib/'libbare-kit.so'], check=True)
subprocess.run([bin_dir/'bare-pack', '--host', target, '--linked', '--out', assets/'speak.bundle', entry], check=True, cwd=ROOT)
subprocess.run([bin_dir/'bare-link', '--host', target, '--out', app/'jniLibs', entry], check=True, cwd=ROOT)
triple = {'android-x64': 'x86_64-linux-android', 'android-arm64': 'aarch64-linux-android'}[target]
compiler = Path(os.environ['ANDROID_NDK_HOME'])/'toolchains/llvm/prebuilt/linux-x86_64/bin'/f'{triple}29-clang++'
subprocess.run([compiler, '-std=c++17', '-O2', '-fPIC', '-shared', '-Wl,-z,defs,-z,max-page-size=16384',
                f'-I{header.parent}', ROOT/'examples/android/src/main/cpp/demo.cc', f'-L{lib}', '-lbare-kit',
                '-o', lib/'libpiper_example.so'], check=True)
for name in ['libonnxruntime.so','libc++_shared.so']:
    shutil.copy2(ROOT/'.build'/target/'lib'/name, lib/name)
# Preserve third-party notices in the locally built demonstration APK.
notices = assets/'licenses'
notices.mkdir(exist_ok=True)
for name in ['LICENSE', 'NOTICE', 'licenses/Reader-MIT.txt', 'licenses/ONNXRuntime-MIT.txt']:
    shutil.copy2(ROOT/name, notices/Path(name).name)
for name in ('bare-kit-LICENSE', 'bare-kit-NOTICE', 'kotlin-kit-LICENSE', 'kotlin-kit-NOTICE'):
    shutil.copy2(fetch(name), notices/name)
for name in NATIVE_NOTICES:
    shutil.copy2(fetch(name), notices / (name + '.txt'))
with ZipFile(fetch('onnxruntime.jar')) as jar:
    (notices/'ONNXRuntime-ThirdPartyNotices.txt').write_bytes(jar.read('ThirdPartyNotices.txt'))
shutil.copy2(Path(os.environ['ANDROID_NDK_HOME'])/'NOTICE', notices/'Android-NDK-NOTICE.txt')
subprocess.run(['node', ROOT/'scripts/android-notices.mjs', assets/'speak.bundle', notices/'npm-packages.txt'], cwd=ROOT, check=True)
print(f'Ready for Gradle in examples/android (-PpiperTarget={target}, {abi})')
