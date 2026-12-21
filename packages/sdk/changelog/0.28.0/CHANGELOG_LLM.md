# QVAC SDK v0.28.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.28.0

QVAC SDK 0.28.0 removes the schema keys deprecated in 0.26.0, checks a model descriptor's `sha256Checksum` on every load, and moves every addon to the fabric 0.40 set. It adds object pose estimation, instance segmentation, Qwen3-TTS, TranscribePsy 2 with Core ML and Clean Mode, MolmoAct2 and Diffusion Policy, token log-probabilities, past reasoning in history, runtime Hugging Face tokens, and checks for native files shared between Bare workers. The Python, Kotlin and Swift clients ship at the same version and their changes are listed under their own headings.

## Breaking Changes

### The legacy schema keys and response aliases are removed

The snake_case and kebab-case keys deprecated in 0.26.0 are no longer accepted in requests and config, and responses no longer carry their snake_case aliases. A request that still uses one fails validation.

**Before:**

```typescript
await loadModel({ modelSrc, modelConfig: { ctx_size: 4096, 'main-gpu': 0 } })

for await (const p of handle.progressStream) console.log(p.global_steps)
```

**After:**

```typescript
await loadModel({ modelSrc, modelConfig: { ctxSize: 4096, mainGpu: 0 } })

for await (const p of handle.progressStream) console.log(p.globalSteps)
```

`createLegacyKeyWarner`, `renameLegacyModelConfigKeys` and `LegacyKeyWarn` are removed from `@qvac/sdk`. The `fine-tuning` capability contract moves to major 3, and `audio-generation` and `audio-understanding` move to major 2, so delegated peers on an older version cannot serve these capabilities to clients on this one.

### A descriptor's `sha256Checksum` is checked on every load

`loadModel` and `downloadAsset` now check a descriptor's `sha256Checksum` against the file from every source: HTTP downloads and HTTP cache hits, Hyperdrive files, local paths, and `registry://` files outside the catalog. A load that passed before can now fail:

- `CHECKSUM_INVALID` (53018) when the value is not 64 hex characters.
- `CHECKSUM_CONFLICT` (53019) when the model is in the catalog and the value differs from the catalog's.
- `CHECKSUM_UNSUPPORTED_SOURCE` (53020) when the model is outside the catalog and one hash cannot describe it: a split or archived model, a Core ML bundle or folder, or a directory.
- `CHECKSUM_VALIDATION_FAILED` when the file's hash differs. The message names both hashes.

A fresh download that fails the check is discarded. A file already in the cache that fails is kept, since other apps may share it; clear the cache to download it again. A Hugging Face file with no Hub SHA-256 is accepted under `requireHttpChecksum` when the descriptor sets `sha256Checksum`.

### Every addon runs on fabric 0.40

0.27 shipped the fabric 0.38 addon set. This release moves every fabric addon to the 0.40 set. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 123: a remote `@qvac/ggml-rpc-server` host must run 0.16.0 or later to serve this client.

| Addon                       | 0.27.0    | 0.28.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.17.0` | `^0.19.0` |
| `@qvac/audiogen-ggml`       | `^0.15.0` | `^0.17.0` |
| `@qvac/bci-whispercpp`      | `^0.20.0` | `^0.22.0` |
| `@qvac/classification-ggml` | `^0.46.0` | `^0.49.0` |
| `@qvac/decision-ggml`       | `^0.2.0`  | `^0.4.0`  |
| `@qvac/decoder-audio`       | `^0.9.0`  | `^0.10.0` |
| `@qvac/diffusion-cpp`       | `^0.38.3` | `^0.40.0` |
| `@qvac/embed-llamacpp`      | `^0.63.0` | `^0.66.0` |
| `@qvac/ggml-rpc-server`     | `^0.15.0` | `^0.17.0` |
| `@qvac/llm-llamacpp`        | `0.79.0`  | `0.82.0`  |
| `@qvac/ocr-ggml`            | `^0.39.0` | `^0.41.0` |
| `@qvac/translation-nmtcpp`  | `^0.32.0` | `^0.34.0` |
| `@qvac/tts-ggml`            | `^0.20.0` | `^0.22.0` |
| `@qvac/turbovec-ggml`       | `^0.12.0` | `^0.14.0` |
| `@qvac/vla-ggml`            | `^0.42.0` | `^0.45.0` |

`@qvac/llm-llamacpp` is pinned to exactly `0.82.0`. Mobile apps move the fabric platform packages with the addons.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.38.0",
  "@qvac/fabric-ios": "0.38.0",
  "@qvac/turbovec-ggml": "^0.12.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.40.0",
  "@qvac/fabric-ios": "0.40.0",
  "@qvac/turbovec-ggml": "^0.14.0"
}
```

### Installing on Node.js needs 22.21 or 24.9 and later

`@qvac/registry-client` moves from 0.8 to 0.9, which declares `engines.node` as `^22.21.0 || >=24.9.0`. On Node.js before 22.21, and on 23 through 24.8, npm warns with `EBADENGINE` when installing `@qvac/sdk`, and an install with `engine-strict` fails. Bare is not affected.

### Removed model constants

The DeepSeek V4.1 constants move to the Flash 1214 release, and two Qwen4 35B-A3B constants whose registry entries are deprecated are removed.

**Before:**

```typescript
import {
  DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD,
  MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16,
  DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0,
  QWEN4_35B_A3B_MULTIMODAL_Q4_K_M,
  MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16
} from '@qvac/sdk'
```

**After:**

```typescript
import {
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD,
  MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16,
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4,
  QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD,
  MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16
} from '@qvac/sdk'
```

`QWEN4_35B_A3B_MTP_Q8_0` keeps its name and now points at the Unsloth MTP head. From this release, a constant whose registry entry is deprecated stays exported, marked `@deprecated` with its replacement, for as long as the registry keeps the entry.

### Python client

A `model_config` key that is only a legacy spelling, such as `"main-gpu"`, now raises `RequestValidationError` instead of being renamed. Use the camelCase key or its Python field name.

```python
# Before
await load_model(transport, model_src=src, model_config={"main-gpu": 0})

# After
await load_model(transport, model_src=src, model_config={"mainGpu": 0})
```

### Kotlin client

The nullable `@Deprecated` legacy properties (`ctx_size`, `top_p`, `main-gpu`, ...) are removed from the generated request and config classes. Generated type names that kept a snake_case or lowercase spelling now use the camelCase one.

```kotlin
// Before
LoadModelSrcRequestLlamacppCompletionModelConfigMaingpu
// After
LoadModelSrcRequestLlamacppCompletionModelConfigMainGpu
```

## New APIs

### Object pose estimation with CleanPose

`estimateObjectPose()` returns the rotation, translation and size of an object from an RGB crop and its depth points, through the new `ggml-object-pose` plugin.

```typescript
import { estimateObjectPose, loadModel, ModelType } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/models/cleanpose-real275-f16.gguf',
  modelType: ModelType.ggmlObjectPose
})
const { rotation, translation, size } = await estimateObjectPose({
  modelId,
  image: crop, // 224 * 224 * 3 bytes of RGB
  points, // Float32Array, 1024 XYZ points in metres
  pixels, // Int32Array, each point's index in the crop
  category: 0
})
```

### Instance segmentation with RTMDet-Ins

`segmentImage()` returns each detected instance with its mask, through the new `ggml-instance-segmentation` plugin and the `RTMDET_INS_M_COCO_F16` constant.

```typescript
import { loadModel, RTMDET_INS_M_COCO_F16, segmentImage } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc: RTMDET_INS_M_COCO_F16 })
const { width, height, instances } = await segmentImage({
  modelId,
  image: pngBytes,
  scoreThreshold: 0.5,
  maxInstances: 20
})
```

Both plugins are in the default worker, and custom bundles add them with `PLUGIN_OBJECT_POSE` and `PLUGIN_INSTANCE_SEGMENTATION`.

### Qwen3-TTS

`ttsEngine: "qwen3-tts"` clones a voice from a reference recording (Base models), speaks with a preset voice (CustomVoice) or follows a style instruction (VoiceDesign). The reference transcript is optional, and each request can pass another reference recording.

```typescript
import {
  loadModel,
  textToSpeech,
  TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M,
  TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0
} from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M,
  modelType: 'tts',
  modelConfig: {
    ttsEngine: 'qwen3-tts',
    qwen3TtsCodecModelSrc: TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0,
    referenceAudioSrc: '/voices/me.wav',
    language: 'en'
  }
})

const result = textToSpeech({ modelId, text: 'Spoken in another voice.', referenceAudioSrc: '/voices/someone-else.wav', stream: true })
```

`TTS_QWEN3_TTS_LANGUAGES` lists the accepted languages.

### TranscribePsy 2 with Core ML and Clean Mode

The `PARAKEET_TRANSCRIBEPSY2_*` constants load TranscribePsy 2. On macOS and iOS the model's encoder and decoder Core ML bundles are staged beside the GGUF, and `stats.encoderUsedCoreml` / `stats.decoderUsedCoreml` report whether a run used them. `modelConfig.cleanMode: true` enables Clean Mode on a GGUF that carries the adapter.

```typescript
import { loadModel, transcribe, PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0,
  modelType: 'parakeet-transcription'
})
const call = transcribe({ modelId, audioChunk: '/path/to/recording.wav' })
const stats = await call.stats
```

### MolmoAct2 and Diffusion Policy

`vla()` runs MolmoAct2 and MolmoAct2-Think, with depth reasoning on a depth image and a cache to pass to the next frame, and Diffusion Policy, which takes no instruction tokens. `vlaPreprocessMolmoAct2Image()`, `VLA_MOLMOACT2_IMAGE_SIZE` and `VLA_MOLMOACT2_PATCH_SIZE` prepare MolmoAct2 frames, and `vlaHparams()` reports `architecture`, `depthReasoning` and `depthCodes`.

```typescript
import { loadModel, vla, vlaHparams, vlaPreprocessMolmoAct2Image } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/path/to/molmoact2-think.gguf',
  modelType: 'ggml-vla',
  modelConfig: { embodiment: 'franka_droid' }
})
const { hparams } = await vlaHparams({ modelId })

let depthCache
for (const frame of cameraStream) {
  const result = await vla({
    modelId,
    images: [vlaPreprocessMolmoAct2Image(frame.rgb, frame.width, frame.height)],
    imgWidth: hparams.visionImageSize,
    imgHeight: hparams.visionImageSize,
    state: new Float32Array(0),
    tokens,
    mask,
    noise,
    depthImage: { pixels: frame.rgb, width: frame.width, height: frame.height },
    ...(depthCache && { depthCache })
  })
  depthCache = result.depthCache
}
```

A Diffusion Policy model loads with `modelType: 'ggml-vla'`, optionally `modelConfig.centerCrop: false`, and runs with empty `tokens` and `mask` and a required `noise` buffer.

### Token log-probabilities and continuing the assistant message

`generationParams.topLogprobs` returns each generated token's log-probability and its top alternatives on `contentDelta` events (`TokenLogprobs`). `generationParams.continueFinalMessage` continues the last assistant message in `history` instead of starting a new turn. `qvac serve` accepts `logprobs` and `top_logprobs` on `/v1/chat/completions`.

```typescript
const run = completion({
  modelId,
  history: [
    { role: 'user', content: 'my Go build fails with "undefined: ctx"' },
    { role: 'assistant', content: '{"agent": "' }
  ],
  stream: true,
  generationParams: { continueFinalMessage: true, topLogprobs: 20, predict: 1 }
})

for await (const event of run.events) {
  if (event.type === 'contentDelta' && event.logprobs) {
    for (const token of event.logprobs) console.log(token.text, token.topLogprobs)
  }
}
```

### Past reasoning in history

An assistant history turn takes `reasoning`, which templates that keep past reasoning render. The final result's `assistantReasoning` holds this turn's reasoning to send back. It is not part of the auto-cache key.

```typescript
history.push({
  role: 'assistant',
  content: final.cacheableAssistantContent,
  reasoning: final.assistantReasoning
})
```

### Hugging Face tokens set at runtime

`setHuggingFaceToken(token)` sets the token the runtime sends to Hugging Face; `null` clears it. Only the runtime's owner can call it. A refused gated download now fails with `HuggingFaceTokenRequiredError` (53021) when no token is set, or `HuggingFaceTokenRejectedError` (53022) when the token was refused, instead of an `HTTPError`. `qvac-sdk serve --hf-token-file <path>` reads the token from a file; without it, `qvac-sdk serve` reads `HF_TOKEN` from the environment.

### Readiness reports a replaced runtime and a suspended or ended mobile worker

A `connectSession` handle has `runtimeId`, which a caller compares with the runtime of its next descriptor to tell a replaced runtime from a reconnect. When the connection ends, `watchReadiness` yields a last state with the runtime `stopped`, reason `runtime-disconnected` and `recoverable: false`, then ends, instead of throwing `EndpointConnectionLostError`. `WorkerCrashedError`, `WorkerStartupError` and `WorkerShutdownError` carry `recoverable`. `followHostSuspension(Bare)` from `@qvac/inference/engine` suspends and resumes the runtime with the host, for an app that runs the engine in its own worklet.

### Packaging the SDK worker beside other Bare workers

`bundleSdk({ plugins, otherWorkers })` bundles named plugins and fails with `NativeDependencyConflictError` (50626) before replacing the previous bundle when another worker of the app links a different copy of a native addon. `@qvac/sdk/commands` adds `checkWorkerAddons()` to compare worker bundles, `checkNativeArtifact()` to check the native files of a built APK or iOS app, `listBuiltinPlugins()` and `findBuiltinPlugins()` (which throws `UnknownCapabilityError`, 50624, for an unknown capability id), and `CONFIG_CANDIDATES`. The conflict check applies to Android and iOS apps.

### Core ML diffusion loads in `assessModelFit`

`assessModelFit` now sizes a diffusion load that names Core ML sidecars (`coremlDiffusionModelSrc`, `coremlTextEncoderModelSrc`) and returns `fits` or `does-not-fit` with device rows on macOS 15+ and iOS 18+, where it returned `unknown` before.

### Draft KV cache types

`specDraftTypeK` and `specDraftTypeV` set the KV cache type of the speculative draft context, which defaults to `f16`.

### `qvac sdk <command>` from `@qvac/cli`

`@qvac/cli` runs the SDK tools as `qvac sdk <command>`, such as `qvac sdk serve --openai` and `qvac sdk bundle`. `@qvac/sdk-tools/cli` exports `runSdkTools()` for that route.

### Python client

```python
from tetherto.qvac_sdk import VlaRgbImage, vla, vla_preprocess_molmoact2_image

patches = vla_preprocess_molmoact2_image(rgb, width, height)
result = await vla(
    transport, model_id=model_id, images=[patches], img_width=378, img_height=378,
    state=[], tokens=tokens, mask=mask, noise=noise,
    depth_image=VlaRgbImage(rgb, width, height), depth_cache=previous_cache,
)
previous_cache = result.depth_cache
```

- `CompletionFinal.assistant_reasoning` holds the turn's reasoning to send back as the history turn's `reasoning`.
- `Session.runtime_id` and `Session.watch_readiness()` report a `connect_session` handle's runtime, ending with a `stopped` / `runtime-disconnected` state when the connection ends.
- `HuggingFaceTokenRequiredError` and `HuggingFaceTokenRejectedError` carry `url` and `http_status`.
- `load_model` sends a model constant's or descriptor's `sha256Checksum`.

### Kotlin client

```kotlin
val patches = qvacVlaPreprocessMolmoAct2Image(pixels, width, height)
history += QvacMessage.assistant(final.text, reasoning = final.reasoning)
session.watchReadiness().collect { state -> println(state.runtime.state) }
```

- `qvacVlaPreprocessMolmoAct2Image`, `QVAC_VLA_MOLMOACT2_IMAGE_SIZE`, `QVAC_VLA_MOLMOACT2_PATCH_SIZE`, `QvacVlaRgbImage` and `QvacVlaDepthCache` run MolmoAct2, and the VLA hparams report `architecture`, `depthReasoning` and `depthCodes`.
- `QvacMessage.reasoning` and `QvacCompletionFinal.reasoning` carry past reasoning.
- `QvacSession.runtimeId` and `QvacSession.watchReadiness()` report a `connectSession` handle's runtime, ending with `STOPPED` / `RUNTIMEDISCONNECTED` when the connection ends.
- `QvacWorkerStartException.recoverable` is `false` when no worker can start in the process again.
- `QvacCapability.OBJECT_POSE` and `QvacCapability.INSTANCE_SEGMENTATION` name the new capabilities.
- Loads send a model constant's `sha256Checksum`.

### Swift client

```swift
history.append(.assistant(final.text, reasoning: final.reasoning))
for try await state in session.watchReadiness() { print(state.runtime.state) }
```

- `QvacMessage.reasoning` and `QvacCompletionFinal.reasoning` carry past reasoning.
- `QvacSession.runtimeId` and `QvacSession.watchReadiness()` report a connected session's runtime, ending with `.stopped` / `.runtimeDisconnected` when the connection ends.
- `QvacVlaHparams.architecture` reports the VLA model's architecture, and `run` accepts empty `tokens` and `mask` for Diffusion Policy.
- `models.load(model)` sends the constant's `sha256Checksum`.

## Features

- Audio files in WebM, MP4, Opus, OGA, MKA, MPEG, AIFF, CAF and 3GP are now decoded before transcription; before, they were read as raw PCM and returned an empty transcript. `SUPPORTED_AUDIO_FORMATS` lists them, and `qvac serve` names browser video recordings by their media type.
- A download that runs out of disk space now fails at once with a `ModelLoadFailedError` that reports the full disk, instead of being retried as a timeout and suggesting `fallbackSrc`.
- FLUX.2 on Core ML decodes with the registry's TAEF2 weights (`TAEF2_VAE`).

## Bug Fixes

- Plain-text transcripts put spaces between MOSS segments and Parakeet speaker turns.
- The registry store and its Hyperswarm close 30 seconds after the last registry call and open again on the next one, so an idle app keeps no DHT node or peer connections.
- Decision models load on CPU by default on Pixel devices, where they crashed on the GPU.
- `checkWorkerAddons` reads bare-stow's own addons from its install instead of failing every bundle with `WorkerPackagesNotFoundError`.
- A Swift stream session closes when its loop ends early, and a loop whose task is cancelled throws `CancellationError`.

- The registry client (0.9) connects to at most 8 peers and runs 3 DHT queries at once, down from 64 and 10, so joining the registry no longer opens hundreds of UDP NAT mappings. A download that gets no data at that limit lifts it until the download ends.
- A full disk during a model download fails at once with `STORAGE_FULL` (19005) and removes the partial file, instead of being retried for about 90 seconds as `REQUEST_TIMEOUT`.

## Model Changes

### Added

- Instance segmentation: `RTMDET_INS_M_COCO_F16`
- Diffusion: `TAEF2_VAE`
- LLM: `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`, `MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16`, `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4`, `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD`, `MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16`, `SWIFT_QWEN4_35B_A3B_MULTIMODAL_Q4_K_M_SHARD`, `QWEN3_0_6B_AMPHIONLIVE_BF16`, `QWEN3_0_6B_AMPHIONLIVE_Q8_0`
- Transcription: `PARAKEET_TRANSCRIBEPSY2_0_6B_F16`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q4_0`, `PARAKEET_TRANSCRIBEPSY2_250M_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_250M_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_250M_Q4_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_F16`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q4_0`
- Text-to-speech: `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16`, `TTS_QWEN3_TTS_12HZ_0_6B_BASE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_0_6B_BASE_MMPROJ_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_MMPROJ_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_MMPROJ_BF16`

### Removed

- LLM: `DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD`, `MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16`, `DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0`, `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`, `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16`
