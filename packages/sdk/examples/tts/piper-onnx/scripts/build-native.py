"""Build the Bare module from source. Keep runtime libraries and model data out of npm packs."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile
from artifacts import ROOT, fetch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('target', choices=('linux-x64', 'android-x64', 'android-arm64'))
parser.add_argument('--bare-kit', type=Path, help='Android host libbare-kit.so for a packaged worklet')
args = parser.parse_args()
target = args.target
work = ROOT / '.build' / target
work.mkdir(parents=True, exist_ok=True)
modules = ROOT / 'node_modules'
headers = work / 'headers'
headers.mkdir(exist_ok=True)
lib = work / 'lib'
lib.mkdir(exist_ok=True)
abi = {'android-x64': 'x86_64', 'android-arm64': 'arm64-v8a'}.get(target)

def extract(archive, member, outfile):
    with archive.open(member) as src, outfile.open('wb') as dst:
        shutil.copyfileobj(src, dst)

with ZipFile(fetch('onnxruntime-android.aar')) as aar:
    for member in aar.namelist():
        if member.startswith('headers/') and member.endswith('.h'):
            extract(aar, member, headers / Path(member).name)
    if abi:
        extract(aar, f'jni/{abi}/libonnxruntime.so', lib / 'libonnxruntime.so')
if not abi:
    with ZipFile(fetch('onnxruntime.jar')) as jar:
        extract(jar, 'ai/onnxruntime/native/linux-x64/libonnxruntime.so', lib / 'libonnxruntime.so')

options = ['-GNinja', '-DCMAKE_BUILD_TYPE=Release', f'-DCMAKE_PREFIX_PATH={modules}',
           f'-DPIPER_CMAKE_BARE={modules}', f'-DPIPER_BARE_HEADERS={modules}/bare-headers/include',
           f'-DPIPER_ORT_HEADERS={headers}']
if abi:
    ndk = Path(os.environ['ANDROID_NDK_HOME'])
    options.extend([f'-DCMAKE_TOOLCHAIN_FILE={ndk}/build/cmake/android.toolchain.cmake',
                    f'-DANDROID_ABI={abi}', '-DANDROID_PLATFORM=android-29', '-DANDROID_STL=c++_shared',
                    '-DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH'])
    options.append(f'-DPIPER_BARE_KIT_LIB={args.bare_kit.resolve() if args.bare_kit else ""}')
    triple = {'x86_64': 'x86_64-linux-android', 'arm64-v8a': 'aarch64-linux-android'}[abi]
    shutil.copy2(ndk / 'toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib' / triple / 'libc++_shared.so', lib)
subprocess.run(['cmake', '-S', str(ROOT), '-B', str(work / 'cmake'), *options], check=True)
subprocess.run(['cmake', '--build', str(work / 'cmake')], check=True)
subprocess.run(['cmake', '--install', str(work / 'cmake'), '--prefix', str(ROOT / 'prebuilds')], check=True)
