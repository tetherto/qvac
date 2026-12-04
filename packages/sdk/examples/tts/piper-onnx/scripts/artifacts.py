"""Download the pinned public build inputs and voice, verifying every archive before use."""
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import urllib.request

MAVEN = 'https://repo.maven.apache.org/maven2/com/microsoft/onnxruntime'
VOICE = 'https://huggingface.co/rhasspy/piper-voices/resolve/375a0fe641dea077c2a47b4e9a056d6da521eed3/en/en_US/ljspeech/medium'
ARTIFACTS = {
    'bare-kit.h': ('https://raw.githubusercontent.com/holepunchto/bare-kit/c7cedd5855aaad3cd670ba80a5f542ae18999bb2/include/bare-kit.h', '5c607ab327cf3033a5915acbb3f6d6b64a23234a9a18e610325b4694aa3dce72'),
    'bare-kit-kotlin-0.2.9.zip': ('https://github.com/holepunchto/bare-kit-kotlin/releases/download/v0.2.9/prebuilds.zip', 'b2a05cf94e0fcb3c8b2c55f86102d782ad0db091bb443143e5c1a104318c93f4'),
    'bare-kit-LICENSE': ('https://raw.githubusercontent.com/holepunchto/bare-kit/c7cedd5855aaad3cd670ba80a5f542ae18999bb2/LICENSE', 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'),
    'bare-kit-NOTICE': ('https://raw.githubusercontent.com/holepunchto/bare-kit/c7cedd5855aaad3cd670ba80a5f542ae18999bb2/NOTICE', '7c0de08a5fc5fdb3df3e6445f11756e9df22e542187c2e2062eff1f99111bbf4'),
    'kotlin-kit-LICENSE': ('https://raw.githubusercontent.com/holepunchto/bare-kit-kotlin/9890aec2067123a40fea30c068c833e92b68cfef/LICENSE', 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'),
    'kotlin-kit-NOTICE': ('https://raw.githubusercontent.com/holepunchto/bare-kit-kotlin/9890aec2067123a40fea30c068c833e92b68cfef/NOTICE', '85d024249b175f7060df56e17179fec6dfc71ef64e029f986f7af0c073f15b35'),
    'onnxruntime-android.aar': (f'{MAVEN}/onnxruntime-android/1.31.1/onnxruntime-android-1.31.1.aar', 'd4d50660300ed2c4f38ffdfd5ab5bfa3a22f995f282dda24f42ea3ea55467b49'),
    'onnxruntime.jar': (f'{MAVEN}/onnxruntime/1.31.1/onnxruntime-1.31.1.jar', '854b4fae9b5202371eb8cd978d2e872eafb75664ef2db2f3c91f2b095b518b62'),
    'en_US-ljspeech-medium.onnx': (f'{VOICE}/en_US-ljspeech-medium.onnx', '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22'),
    'en_US-ljspeech-medium.onnx.json': (f'{VOICE}/en_US-ljspeech-medium.onnx.json', '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860'),
    'MODEL_CARD': (f'{VOICE}/MODEL_CARD', 'fbee1529c89d36b3fe76d7e9f3f832dce17f44900a52d76a9bda735654766b4d'),
}
ROOT = Path(__file__).resolve().parents[1]
NATIVE_NOTICES = json.loads((ROOT / 'scripts' / 'android-native-notices.json').read_text())
ARTIFACTS.update(NATIVE_NOTICES)
CACHE = ROOT / '.build' / 'downloads'

def fetch(name):
    url, digest = ARTIFACTS[name]
    CACHE.mkdir(parents=True, exist_ok=True)
    dest = CACHE / name
    if dest.exists():
        with dest.open('rb') as existing:
            if hashlib.file_digest(existing, 'sha256').hexdigest() == digest:
                return dest
        raise ValueError(f'Checksum mismatch in {dest}. Remove that cached download before retrying.')
    with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as f:
        tmp = Path(f.name)
        try:
            with urllib.request.urlopen(url, timeout=90) as src:
                shutil.copyfileobj(src, f)
            f.flush()
            with tmp.open('rb') as downloaded:
                if hashlib.file_digest(downloaded, 'sha256').hexdigest() != digest:
                    raise ValueError(f'Checksum mismatch for {name}')
            tmp.replace(dest)
        finally:
            tmp.unlink(missing_ok=True)
    return dest

if __name__ == '__main__':
    for item in ('en_US-ljspeech-medium.onnx', 'en_US-ljspeech-medium.onnx.json', 'MODEL_CARD'):
        print(fetch(item))
