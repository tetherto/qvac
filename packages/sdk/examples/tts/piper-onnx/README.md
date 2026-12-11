# Piper ONNX speech provider for QVAC

Run a local, single-speaker Piper VITS voice through QVAC’s `loadModel`, `textToSpeech` and `unloadModel`. The model artifact is the original ONNX file and its Piper JSON sidecar. A CPU-only Bare addon runs ONNX Runtime on libuv workers. Applications supply phonemes or final token IDs, so a reviewed pronunciation frontend can keep its existing output.

This independently maintained package installs from a source-built tarball. Applications opt in through their QVAC worker configuration and supply their own model and pronunciation frontend.

## Run the tests

From a source checkout of this package, install the locked dependencies, including Zod and the Bare test runtime. The unit tests run without a native build or voice download. Use Node 22 or newer (tested on 24).

```sh
npm ci --ignore-scripts
npm run format:check
npm run lint
npm test
```

## Build and install on Linux x86_64

Continue in the same directory with Python 3.11+, CMake 3.25+, Ninja and a C++17 compiler. These commands fetch the pinned public build inputs. Inference subsequently runs offline.

```sh
npm run build:native
python3 scripts/artifacts.py
node scripts/make-test-graphs.mjs
mkdir -p dist
npm pack --pack-destination dist
```

Create a new consumer and install the tarball. `PIPER` is the absolute path of this checkout. The tarball contains the small addon for each ABI you built. ONNX Runtime remains an application-supplied shared library. On Linux, put its directory on the loader path **before** starting the QVAC client and worker.

```sh
PIPER=$PWD
mkdir -p /tmp/qvac-piper-example
cd /tmp/qvac-piper-example
npm init -y
npm pkg set overrides.zod=4.6.7
npm install --ignore-scripts @qvac/sdk@0.25.2 bare-runtime@1.39.0 "$PIPER/dist/qvac-tts-piper-0.1.0.tgz"
cp "$PIPER"/examples/node/* .
node configure.mjs
export LD_LIBRARY_PATH="$PIPER/.build/linux-x64/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export PATH="$PWD/node_modules/.bin:$PATH"
VOICE="$PIPER/.build/downloads/en_US-ljspeech-medium.onnx"
node speak.mjs "$VOICE" "$VOICE.json" hello.wav
node check.mjs "$VOICE" "$VOICE.json"
node check-graphs.mjs "$PIPER/.build/test-graphs"
```

From the source checkout, `bash scripts/check-linux.sh 0.25.2` runs the build, clean consumer install and Linux checks with the public voice. Pass `0.17.1` for the older SDK. A GitHub Actions workflow template for both versions is included in [ci/github-actions.yml](ci/github-actions.yml).

The example and fresh consumer pin Zod 4.6.7 throughout their npm trees. SDK 0.25.2 otherwise installs 4.6.5, which is affected by an oversized-collection validation advisory. [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

The consumer lists `qvac-tts-piper/plugin` in `qvac.config.json`. `configure.mjs` uses the SDK’s bundler to generate the worker entry. Application code imports only the Metro-safe package root and public SDK. The worker entry statically imports the native binding and implements the `text-to-speech@1` capability. Model creation uses QVAC’s resolved `modelPath`. A distinct configuration source is resolved with `ctx.resolveModelPath`. Handler inputs and outputs are JSON-compatible.

```js
import { loadModel, textToSpeech, unloadModel } from '@qvac/sdk'
import { PIPER_MODEL_TYPE, phonemeIdsText } from 'qvac-tts-piper'

const modelId = await loadModel({
  modelType: PIPER_MODEL_TYPE,
  modelSrc,
  modelConfig: { configSrc }
})
try {
  const pcm = await textToSpeech({
    modelId,
    inputType: 'phoneme_ids',
    text: phonemeIdsText(idsFromYourFrontend),
    stream: false
  }).buffer
  // Signed mono PCM16. The sidecar gives the original sample rate.
} finally {
  await unloadModel({ modelId })
}
```

## Model and speech contract

| Input         | Accepted form                                                                                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ONNX graph    | Three inputs named `input` (int64 `[1,T]`), `input_lengths` (int64 `[1]`) and `scales` (float32 `[3]`). The float32 `output` is mono `[1,1,T]` or `[1,1,1,T]`. Symbolic batch dimensions are allowed. One speaker.                                                  |
| Sidecar       | `audio.sample_rate`, `phoneme_id_map` with `^`, `_` and `$`, and the voice’s inference settings. Supply `configSrc`, an inline `voiceConfig`, or place `<model>.json` beside a local model. Optional `expectedSha256` and `expectedConfigSha256` check exact files. |
| `phoneme_ids` | A JSON array of final token IDs. No offsets, extra tokens or remapping.                                                                                                                                                                                             |
| `phonemes`    | A phoneme string. NFD code points are mapped using this voice’s table, with Piper’s start, padding and end sequences. Unknown symbols produce an error. For a nonempty sidecar `phoneme_map`, supply final token IDs from your frontend.                            |
| `text`        | Lowercased text for a voice explicitly configured with `phoneme_type: "text"`. Applications with eSpeak or custom voices must supply their frontend output.                                                                                                         |
| PCM           | Finite float samples are clipped to `[-1,1]`, scaled to signed 16-bit and truncated. No peak normalization. The original noise, length and duration-noise scales are preserved unless explicitly overridden.                                                        |

`stream: true` delivers PCM in bounded frames **after a complete graph inference**. Delivery includes the sample rate. This provider does not implement incremental acoustic decoding, live text input, resampling, multi-speaker `sid`, GPU execution or arbitrary VITS tensor layouts. Load rejects an incompatible graph.

Use the standard SDK speech calls for playback. SDK 0.25.2 supplies the sample rate on the speech result. With 0.17.1, read `audio.sample_rate` from the voice’s sidecar.

For optional operations, bind the package’s client wrappers to the same SDK or in-process engine that loaded the voice.

```js
import * as sdk from '@qvac/sdk'
import { createPiperClient } from 'qvac-tts-piper'

const piper = createPiperClient(sdk)
const info = await piper.getVoiceInfo({ modelId })
await piper.cancelSpeech({ modelId })
```

`cancelSpeech` targets the utterance currently being synthesized. Other queued requests keep their order. Its `interrupted` result reports whether the native run was interrupted. A cancelled request discards late audio even if native interruption is unavailable. Stop the player separately for audio it already received.

For worker-side file output, supply a private `wavDirectory` when loading the voice and call `piper.synthesizeToFile({ modelId, requestId, ids, pauseMs })`. Use a unique request ID. A completed result includes the atomically created `wavPath`, sample rate and speech sample count before padding. The caller owns file cleanup. `piper.cancelRequest({ modelId, requestId })` targets the named request, including a cancellation that arrives first. `unloadModel` drains current work before releasing the native ONNX session.

## Offline Android example

The Java Activity speaks _hello_ using a QVAC inference engine in a Bare Kit worklet and plays the completed WAV. The APK requests no Internet permission. Use an Android SDK with platform 36, NDK `29.0.14206865`, JDK 17+ and Gradle 8.14.3. The host build script supports Linux x86_64. Start with an authorized Android emulator or phone visible in `adb devices`. Select its serial using `ANDROID_SERIAL`.

```sh
# From this package's root, after npm ci
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
TARGET=android-x64                 # android-arm64 for an ARM64 target
python3 scripts/artifacts.py
python3 scripts/android-example.py "$TARGET"
gradle -p examples/android -PpiperTarget="$TARGET" assembleDebug
adb install -r examples/android/build/outputs/apk/debug/PiperExample-debug.apk
adb shell am start -n org.qvac.example.piper/.SpeechActivity
DEST=/sdcard/Android/data/org.qvac.example.piper/files
adb push .build/downloads/en_US-ljspeech-medium.onnx "$DEST/voice.onnx"
adb push .build/downloads/en_US-ljspeech-medium.onnx.json "$DEST/voice.onnx.json"
```

Tap **Speak hello**. **Stop** cancels the worklet and playback. The worker never needs access to the host filesystem. The application demonstrates a cold, on-demand request, including engine setup and eventual playback. Production applications can keep a worker alive and explicitly load/unload one voice according to their own memory budget.

## Timing and resources

- **Cold initialization** includes starting the worker, resolving artifacts, optional hash checking and opening the ONNX session. `voiceInfo.load` exposes the hashing and session times.
- **Model warming** is an early `loadModel`. It does not speak or compute a particular utterance. Keep the returned ID for subsequent requests.
- **New-text synthesis** still runs the full acoustic model. Noise, utterance length, device and scheduling all affect elapsed time. The Linux check measures model loading and a fresh request separately.
- **Prepared-audio playback** uses audio previously synthesized for that exact input. In Hiraia, preparing the visible lesson accounted for the fast tap-to-sound measurements. This example makes no universal latency claim and does not implement application prefetch.

A voice normally accepts up to 2,000 IDs per request, configurable up to 4,096. Each session runs one utterance at a time and bounds queued standard requests. Closing the model releases its ORT session on a native worker thread. On glibc Linux, explicit unload also asks the process allocator to return unused pages to the OS. It changes no thread or heap limits. Other allocators can retain free pages. The stock integration test measures Linux worker RSS across 36 load/synthesize/unload cycles, including the first load, peak, and final six unloads. These are regression checks on a trusted model, not a hard memory bound for arbitrary ONNX graphs.

## Compatibility, tests and maintenance

| Environment       | Coverage                                                                                                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x86_64, CPU | Node client → real Bare worker. Tested with `@qvac/sdk` 0.17.1 and 0.25.2, Bare 1.39.0 and ONNX Runtime 1.31.1. On 0.25, `@qvac/inference` is the public in-process surface for a Bare host. |
| Android           | ARM64 and x86_64 addon builds target API 29. The UI example was exercised on Android 16/API 36. Architecture-specific results and device limits accompany the review diff.                   |
| Other platforms   | No verification on iOS, macOS, Windows, 32-bit Android or physical hardware with this extraction.                                                                                            |

`npm test` exercises tokenization, schema/graph contracts, PCM, ordering, cancellation, unload and file lifecycle. The clean consumer check verifies streamed versus buffered PCM, the entire WAV, new-text operation, worker responsiveness, cancellation and memory. The stock test is single-speaker US English. The provider also matched 78 deterministic utterance parts across two additional Hiraia voices in a separate private-fixture run. No Hiraia checkout or weights are required for the documented tests.

When updating QVAC, verify the stream reply and cancellation contracts against the exact SDK build. When updating ORT or Bare, refresh pinned hashes, headers and runtime notices, rebuild the addon and repeat the Linux and Android checks. [Licenses, voice rights and provenance](LICENSING.md)
