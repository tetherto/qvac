# Changelog

## [0.28.0]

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

const result = textToSpeech({
  modelId,
  text: 'Spoken in another voice.',
  referenceAudioSrc: '/voices/someone-else.wav',
  stream: true
})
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

## [0.27.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.27.0

QVAC SDK 0.27.0 lets processes of one user share a single runtime, each through a session limited to its own grant and request limits, and reports whether the runtime, each capability and each model is ready. The SDK now runs in the browser on WebGPU, ships a Swift client for iOS and macOS, runs decisions on `@qvac/decision-ggml` with image and audio input, and moves every addon to the fabric 0.38 set. It also adds reasoning effort, FLUX.2 on Core ML, faster and incremental vector index storage, and tool-call parsing for GLM-5.3, DeepSeek-V4.1 and Llama 3.x. The Python, Kotlin and Swift clients ship at the same version and their changes are listed under their own headings.

## Breaking Changes

### Every addon runs on fabric 0.38

0.26 shipped the fabric 0.36 addon set. This release moves every fabric addon to `@qvac/fabric` `^0.38.0`. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 122: a remote `@qvac/ggml-rpc-server` host must run a 0.15.x release to serve this client. 0.16.0 is built on fabric 0.39 and speaks protocol 123, so it cannot serve this release.

| Addon                       | 0.26.0    | 0.27.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.16.0` | `^0.17.0` |
| `@qvac/audiogen-ggml`       | `^0.14.0` | `^0.15.0` |
| `@qvac/bci-whispercpp`      | `^0.19.0` | `^0.20.0` |
| `@qvac/classification-ggml` | `^0.45.0` | `^0.46.0` |
| `@qvac/embed-llamacpp`      | `^0.62.0` | `^0.63.0` |
| `@qvac/ggml-rpc-server`     | `^0.14.0` | `^0.15.0` |
| `@qvac/llm-llamacpp`        | `^0.77.0` | `0.79.0`  |
| `@qvac/ocr-ggml`            | `^0.38.0` | `^0.39.0` |
| `@qvac/translation-nmtcpp`  | `^0.30.0` | `^0.32.0` |
| `@qvac/tts-ggml`            | `^0.19.0` | `^0.20.0` |
| `@qvac/turbovec-ggml`       | `^0.11.0` | `^0.12.0` |
| `@qvac/vla-ggml`            | `^0.41.0` | `^0.42.0` |

`@qvac/llm-llamacpp` is pinned to exactly `0.79.0`. `@qvac/diffusion-cpp` moves to `^0.38.3`, the first release with the FLUX.2 Core ML sidecars, and the SDK now depends on `@qvac/decision-ggml` `^0.2.0`.

Mobile apps move the fabric platform packages with the addons.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.1",
  "@qvac/fabric-ios": "0.36.1",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.38.0",
  "@qvac/fabric-ios": "0.38.0",
  "@qvac/turbovec-ggml": "^0.12.0"
}
```

The published `@qvac/rag` 0.13.0 declares `@qvac/turbovec-ggml` `^0.11.0`. An app that pairs it with this SDK needs the next `@qvac/rag` release, whose range accepts turbovec 0.12.

### Decisions run on `@qvac/decision-ggml`

`llamacpp-decision` models now load through `@qvac/decision-ggml`, which runs the upstream llama.cpp decision models (Laya, OpenJEV, LEV, KEV, CLEF and more) and accepts images and audio. Requests and answers follow that addon, so decision code needs changes.

**Before:**

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'gpu', flashAttention: 'off', threadsBatch: 4 }
})
const result = await decide({
  modelId,
  state,
  maxLen: 512,
  questions: {
    team: {
      type: 'choice',
      instructions: 'Which team?',
      criteria: ['billing', 'technical'],
      optionOrder: [1, 0]
    },
    refund: {
      type: 'noul',
      instructions: 'Asks for a refund.',
      labels: { false: 'no', true: 'yes' }
    }
  }
})
result.answers.team.answerConfidence
result.usage.truncated
```

**After:**

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'gpu', ctxSize: 4096, parallel: 2 }
})
const result = await decide({
  modelId,
  state,
  questions: {
    team: {
      type: 'choice',
      instructions: 'Which team?',
      criteria: { billing: 'Payments and refunds', technical: 'Bugs and outages' }
    },
    refund: { type: 'noul', instructions: 'Does the customer ask for a refund?' }
  }
})
result.answers.team.confidence
result.usage.inputTokens
```

What changes:

- Choice `criteria` maps each key to a description instead of listing keys. `maxLen`, `headMaxLen`, `optionOrder` and noul `labels` are removed from requests.
- Answers carry `confidence` on choice and score answers. `answerConfidence`, `action` and the noul `confidence` are removed, and `usage` reports input and output tokens instead of `stateTokens`, `stateTokensDropped`, `truncated`, `truncatedQuestions` and `options`.
- An input too long for the model fails with `REQUEST_VALIDATION_FAILED` instead of being cut to fit.
- A choice answer's `choice` is always a string, and a score answer's `legend` values are typed `unknown` instead of `string`.
- The load options `poll`, `pollBatch`, `threadsBatch`, `flashAttention`, `mainGpu`, `splitMode` and `tensorSplit` are removed. Of the legacy snake_case keys only `gpu_layers` and `batch_size` remain. `threads` no longer accepts negative values; use `0` for all CPUs.
- The six `LAYA_*` constants keep their names and now point at Laya files in the format `@qvac/decision-ggml` loads, so apps download the new files on first load.
- Apps that use `@qvac/inference` directly must install `@qvac/decision-ggml`, which replaces `@qvac/embed-llamacpp` as the decision plugin's optional peer. `@qvac/sdk` already depends on it.
- Discovery reports the `decision@2` contract, so delegated peers on an older version cannot serve decisions to clients on this one.

### Python client

Choice `criteria` is a dict of key to description, not a list.

```python
# Before
"criteria": ["billing", "technical"],

# After
"criteria": {"billing": "Payments and refunds", "technical": "Bugs and outages"},
```

### Kotlin client

Choice `criteria` is now `Map<String, DecideSingleRequestQuestionsValueChoiceCriteriaValue?>`, and the decision `FlashAttention` and `MainGpu` types are gone.

```kotlin
criteria = mapOf(
    "billing" to "Payments and refunds",
    "technical" to "Bugs and outages",
).mapValues { (_, description) ->
    DecideSingleRequestQuestionsValueChoiceCriteriaValue.Variant1(description)
}
```

## Deprecations

The schema keys deprecated in 0.26.0 are still accepted in this release, with a warning per key. They are removed in 0.28.0.

The SDK commands of `@qvac/cli` (`serve`, `bundle sdk`, `doctor`, `fit`, `configure`, `verify`, `storage` and `openai`) move to the new `@qvac/sdk-tools` package and its `qvac-sdk` command. `qvac` keeps running them, with a deprecation warning, until a later release removes it, and `npx qvac bundle sdk` becomes `npx @qvac/sdk-tools bundle sdk`. `qvac-sdk` runs as its own app, so it does not see model links and named KV caches that `@qvac/cli` saved; set `QVAC_APP_NAME=@qvac/cli` to keep using them.

## New APIs

### Share one runtime across processes

Each process that used QVAC started its own runtime and loaded its own copy of each model. Now the runtime's owner can mint a one-time session token, and another process of the same user connects with it to a session limited to that token's grant. The token works once, within 60 seconds, over a socket only the current user can open, and the runtime keeps at most 16 caller connections.

```typescript
import {
  mintSessionToken,
  connectSession,
  capabilityPermissions,
  CAPABILITY_CONTRACTS
} from '@qvac/sdk'

// Owner process: a descriptor for one session limited to the grant
const { descriptor } = await mintSessionToken({
  grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
})

// Another process of the same user
const session = await connectSession(descriptor)
const { embedding } = await session.embed({ modelId, text: 'hello' })
await session.close()
```

Callers can be Node, Bun and Electron apps, the Python client, the Kotlin client on the JVM (JDK 16 or newer) and Bare programs through `@qvac/inference`. A runtime on iOS or Android, or in a browser, accepts no callers: `mintSessionToken` fails there with `SessionEndpointUnavailableError`. New errors cover a rejected token, a refused or lost connection and an incompatible protocol; the connection errors carry `recoverable`.

### Per-session request limits and a usage report

The owner can cap how many requests a session runs and queues at once, so one session cannot fill a model's queue or hold every slot. A request over the limit fails with `SessionLimitExceededError`, and other sessions' requests take a free slot ahead of one held back only by its own session's limit. `getSessionUsage()`, for the owner only, reports each session's limits, active and queued requests and model leases, without inputs, outputs or grants.

```typescript
import { openSession, mintSessionToken, getSessionUsage } from '@qvac/sdk'

const session = openSession({ grant, limits: { maxActiveRequests: 2, maxQueuedRequests: 4 } })
const { descriptor } = await mintSessionToken({ grant, limits: { maxActiveRequests: 1 } })

const { sessions } = await getSessionUsage()
```

### Runtime, capability and model readiness

`getReadiness()` and `watchReadiness()` report whether the runtime is running, whether each capability is ready and why not, and each model's state (`loading`, `ready`, `unloading`, `failed`, `unloaded`) with its reason. A session sees only the capabilities its grant covers. When the worker dies, the watch ends with a `stopped` runtime state, and the next worker reports a new `runtimeId`.

```typescript
import { getReadiness, watchReadiness } from '@qvac/sdk'

const { runtime, capabilities, models } = await getReadiness()
const completion = capabilities.find((c) => c.id === 'completion')
if (completion?.state !== 'ready') console.log(completion?.reason)

for await (const readiness of watchReadiness({ signal })) {
  if (readiness.runtime.state === 'stopped') break
}
```

### The SDK runs in the browser

In a browser, `@qvac/sdk` runs its worker as a Dedicated Worker and the LLM engine as WebAssembly, on WebGPU when the browser has an adapter with `shader-f16` and on the CPU otherwise. `loadModel`, `completion`, `cancel`, `batchCompletion`, `assessModelFit`, `finetune` and `close` work as on other platforms for the `llamacpp-completion` model type. Models download into the Origin Private File System, and `mountBrowserFile` and `mountBrowserFiles` read files the user picks in place.

```typescript
import { loadModel, mountBrowserFiles } from '@qvac/sdk'

const paths = await mountBrowserFiles(Array.from(input.files)) // all shards together
const modelSrc = paths.find((path) => /-0*1-of-\d+\.gguf$/.test(path)) ?? paths[0]
const modelId = await loadModel({ modelSrc, modelType: 'llamacpp-completion' })
```

Other model types, `translate()`, model archives, the peer-to-peer registry, delegated inference and `qvac.config` files are not available in a browser yet, and fail with their typed errors before any work starts. One origin shares one file system, so `appName` gives no isolation there and `cleanupStorage()` rejects with `CleanupStorageFailedError`.

### Decisions on images and audio, and model capabilities

Decision models can read images and audio passed as data URLs in `files`, with a projection model loaded alongside. `getLoadedModelInfo()` returns the loaded model's decision capabilities, so an app can tell whether it reads images or whether its `noul` answer is a probability. New load options are `ctxSize`, `ubatchSize`, `parallel`, `projectionModelSrc`, `imageMaxMegapixels` and `audioMaxSeconds`.

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llamacpp-decision',
  modelConfig: { projectionModelSrc: mmprojSrc, imageMaxMegapixels: 12 }
})
const { decision } = await getLoadedModelInfo({ modelId })
if (decision?.images) {
  await decide({
    modelId,
    state: 'What does the picture show?',
    files: [pngDataUrl],
    questions: { colorful: { type: 'noul', instructions: 'Is the image colorful?' } }
  })
}
```

`qvac serve` passes `input_image` parts on `/v1/decisions` to `decide()` and returns a 400 when the model cannot read images or cannot answer a predicate question.

### Reasoning effort

`completion()` and `batchCompletion()` accept `generationParams.reasoningEffort`, so a request can ask a reasoning model to think less for a simple question or more for a hard one. Accepted values are `minimal`, `low`, `medium`, `high`, `xhigh` and `max`, and each model supports only some of them. `qvac serve` accepts the OpenAI `reasoning_effort` field, including `none`, which turns reasoning off.

```typescript
await completion({
  modelId,
  history: [{ role: 'user', content: 'Explain the tradeoffs.' }],
  generationParams: { reasoningEffort: 'low' }
})
```

### FLUX.2 on Core ML

On macOS and iOS, FLUX.2 [klein] 4B can run its denoiser and its Qwen3 text encoder on Core ML, from compiled sidecars in the registry. The new `initImageMode: 'initial' | 'reference'` picks SDEdit or reference editing for an init image; the registry's text-to-image exports edit in `'initial'` mode.

```typescript
const sidecars = 'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'
const modelId = await loadModel({
  modelSrc: FLUX_2_KLEIN_4B_Q4_0,
  modelType: 'diffusion',
  modelConfig: {
    prediction: 'flux2_flow',
    llmModelSrc: QWEN3_4B_Q4_K_M, // tokenizer only
    vaeModelSrc: FLUX_2_KLEIN_4B_VAE,
    coremlDiffusionModelSrc: `${sidecars}klein4b_512`,
    coremlTextEncoderModelSrc: `${sidecars}qwen3_te_512`
  }
})
```

`coremlDiffusionModelSrc` also takes an SD 1.x, 2.x or SDXL UNet, and `coremlUnetModelSrc` stays as its alias. Both Core ML keys are refused off Apple platforms, and a model loaded with a Core ML denoiser refuses LoRA.

### Vector index threads, incremental sync, fast writes and 3-bit storage

`createVectorIndex` and `loadVectorIndex` take `threads`, from 1 to 256. `index.sync({ path })` saves only what changed since the index last synced to that path, `index.write()` takes `durability: 'fast'` to skip disk flushes, and `VectorIndexStorage.TURBOVEC_Q3` adds 3-bit TurboVec storage. A loaded index now reports the storage its snapshot was written with.

```typescript
import { createVectorIndex, VectorIndexStorage } from '@qvac/sdk'

await using index = await createVectorIndex({
  dim: 768,
  storage: VectorIndexStorage.TURBOVEC_Q3,
  threads: 8
})
await index.add({ ids, vectors })
await index.sync({ path: 'notes.tvim' }) // the first sync writes the whole file
await index.remove({ ids: ['42'] })
await index.sync({ path: 'notes.tvim' }) // later syncs save only the change
await index.write({ path: 'scratch.tvim', durability: 'fast' })
```

### GLM-5.3, DeepSeek-V4.1 and Llama 3.x tool calls

Tool calls from these models used to come back as plain text. `toolDialect` accepts `'glm'`, chosen automatically for GLM 4.5 and newer; the DeepSeek parser accepts V4.1's format; and the JSON parsers read Llama's `parameters`, unwrap `{"type": "function", ...}` calls and accept `;`-separated parallel calls. Loading a model with tools from an unknown family now logs a warning naming its architecture and the `toolDialect` override.

### expo-bare-kit apps share the SDK worker's Bare Kit

An app can hold only one Bare Kit. When the app's own `package.json` lists expo-bare-kit 0.4.1 or newer, `@qvac/sdk/expo-plugin` adds the SDK worker to expo-bare-kit's workers instead of adding its own Bare Kit, and `qvacWorkerOptions()` gives the app's own workers the options they must share. Apps without expo-bare-kit build as before.

```js
// app.config.js
import { qvacWorkerOptions } from '@qvac/sdk/expo-plugin'

export default ({ config }) => ({
  ...config,
  plugins: [
    ...config.plugins,
    ['expo-bare-kit', { workers: [['app-worker.js', qvacWorkerOptions()]] }]
  ]
})
```

The plugin refuses an expo-bare-kit whose bare-stow is older than 0.4.2. Prebuild fails with a clear message when the SDK's own Bare Kit module is still in the native project (run `npx expo prebuild --clean`).

### The model catalog is exported

`@qvac/sdk/models` exports `catalog`, typed `readonly RegistryItem[]`, so searching it compiles at any catalog size.

```typescript
import { catalog, WHISPER_TINY } from '@qvac/sdk/models'

const model = catalog.find((m) => m.name === name) ?? WHISPER_TINY
```

### Swift client

This is the first release of the Swift client, for iOS 15 and macOS 13 or newer on Apple silicon. It has the client library, `QvacSDK`, and `QvacBareKit`, which starts the worker inside the app as a Bare Kit worklet. Its types, methods and model list are generated from the same contract as the other clients, and it reaches parity with the Kotlin and Python clients, including transcription sessions and log streams.

Each SDK release publishes the package to [tetherto/qvac-sdk-swift](https://github.com/tetherto/qvac-sdk-swift) under the SDK's version, with ready-made worker products: `QvacWorkerAll`, `QvacWorkerAssistant`, `QvacWorkerLLM`, `QvacWorkerSpeech`, `QvacWorkerVision`, `QvacWorkerMedia` and `QvacWorkerRobotics`. Add the repository and the one product the app needs:

```swift
.package(url: "https://github.com/tetherto/qvac-sdk-swift", exact: "0.27.0")
```

```swift
import QvacBareKit
import QvacSDK

try await QvacClient.with(profile: .llm) { client in
    let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4)
    let run = try client.completion.run(modelId: modelId, prompt: "Name three colors.")
    for try await token in run { print(token, terminator: "") }
    try await client.models.unload(modelId)
}
```

### Python client

`mint_session_token` and `connect_session` share a runtime across processes, the session methods take `limits`, and the readiness requests come from generation. A watch raises `WorkerCrashedError` or `WorkerShutdownError` when the worker ends.

```python
access = await mint_session_token(client.transport, grant=["embedding/embed"], limits={"maxActiveRequests": 1})
session = await connect_session(access["descriptor"])  # in the other process
```

### Kotlin client

`mintSessionToken` and `connectSession` share a runtime across processes on the JVM (JDK 16 or newer); `connectSession` throws `UnsupportedOperationException` on Android. `QvacGenerationOptions` accepts `reasoningEffort`, `openSession` takes `limits`, and `SDK_LOG_ID` and `SDK_ALL_LOG_ID` are public constants in `io.tether.qvac.sdk.generated`, with `serverLogs()` defaulting to `SDK_ALL_LOG_ID`.

```kotlin
val access = client.mintSessionToken(MintSessionTokenRequest(grant = listOf("embedding/embed")))
val session = connectSession(access.descriptor) // in the other process
```

## Features

`assessModelFit` now assesses `llamacpp-rerank` loads with the embedding fitter instead of answering `unknown`.

## Bug Fixes

In the Python client, `SDK_LOG_ID` was `"__sdk__"`, while the worker publishes its own logs under `"__engine__"`, so a stream on it never received the SDK server's logs. Both clients now generate their log stream ids from the contract.

A finetune left over from before an unload could clear or hide the next run on the reloaded model, letting a second finetune start on a model still training, and a request reusing a reserved finetune's request id could abort it. Both are fixed.

Assessing fit for a model that is not on disk now stages the registry's fit stub in a directory of its own, and refuses a stub hash that is not 64 hex characters before anything downloads.

A process that quit while sizing models, which the desktop app does at launch, left fit markers behind that the next launches read as crashes, so after two ordinary quits the model's fit answered `unknown` for 7 days. A process now clears its fit markers when it exits; a kill or a native crash still leaves them. Fits of one engine also run one at a time, so a quit waits for the fit in progress instead of every fit already started.

Mobile worker bundles are minified again, now that Bare 1.40 reads the exports of minified CommonJS modules.

## Model Changes

### Added

Multimodal:

```
VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_490M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q4_K_M
MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0
```

Image generation:

```
SDXS_512_TINYSDDISTILLED_0_4B_Q8_0
```

### Updated

These decision constants keep their names and point at Laya files in the format `@qvac/decision-ggml` loads:

```
LAYA_421M_F16
LAYA_421M_Q8_0
LAYA_MULTILINGUAL_322M_F16
LAYA_MULTILINGUAL_322M_Q8_0
LAYA_TYPED_DECISIONS_421M_F16
LAYA_TYPED_DECISIONS_421M_Q8_0
```

## [0.26.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.26.0

QVAC SDK 0.26.0 gives each app its own storage while model files stay shared, and names every public schema key in camelCase, with the old spellings deprecated for one release. Every addon moves to the fabric 0.36 set, mobile bundles run on current Bare with JavaScriptCore on iOS by default, and the worker is packed with bare-stow 0.4. It also adds filtered vector search, Fibo 2.0 Edit Turbo reference editing, two-way speech over WebSocket in `qvac serve`, and Qwen 4 35B-A3B model constants. The Python and Kotlin clients ship at the same version and their changes are listed under their own headings.

## Breaking Changes

### Every addon runs on fabric 0.36

0.25 shipped the fabric 0.34 addon set. This release moves every fabric addon to `@qvac/fabric` `^0.36.0`. Fabric 0.36 is not ABI-compatible with 0.34 or 0.35, and every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC is on protocol 121: a remote `@qvac/ggml-rpc-server` host must run 0.14.0 or newer to serve this client.

| Addon                       | 0.25.2    | 0.26.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.14.1` | `^0.16.0` |
| `@qvac/audiogen-ggml`       | `^0.12.1` | `^0.14.0` |
| `@qvac/bci-whispercpp`      | `^0.17.1` | `^0.19.0` |
| `@qvac/classification-ggml` | `^0.43.1` | `^0.45.0` |
| `@qvac/embed-llamacpp`      | `^0.59.1` | `^0.62.0` |
| `@qvac/ggml-rpc-server`     | `^0.12.1` | `^0.14.0` |
| `@qvac/llm-llamacpp`        | `^0.74.1` | `^0.77.0` |
| `@qvac/ocr-ggml`            | `^0.36.1` | `^0.38.0` |
| `@qvac/translation-nmtcpp`  | `^0.28.1` | `^0.30.0` |
| `@qvac/tts-ggml`            | `^0.17.2` | `^0.19.0` |
| `@qvac/turbovec-ggml`       | `^0.8.1`  | `^0.11.0` |
| `@qvac/vla-ggml`            | `^0.39.1` | `^0.41.0` |

`@qvac/diffusion-cpp`, `@qvac/decoder-audio` and `@qvac/langdetect-text` do not use fabric and keep their ranges.

Mobile apps move the fabric platform packages with the addons.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.34.0",
  "@qvac/fabric-ios": "0.34.0",
  "@qvac/turbovec-ggml": "^0.8.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.1",
  "@qvac/fabric-ios": "0.36.1",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

`@qvac/rag` 0.12.0 declares `@qvac/turbovec-ggml` `^0.8.0`. An app that pairs it with this SDK needs a `@qvac/rag` release whose range accepts turbovec 0.11.

### Each app has its own storage, and model files are shared

Apps that share `<home>/.qvac` no longer wait on each other's registry store, and a delete in one app can no longer remove a model another app uses. Model files stay in the shared `models/` folder. Each app hard links the models it uses and keeps its KV caches and registry stores under its own name.

```text
<home>/.qvac/models/                model files, shared by every app
<home>/.qvac/apps/<app>/            per app: links to its models, KV caches
<home>/.qvac/apps/<app>/run/<n>/    per running process: registry and Hyperdrive stores
```

`deleteCache({ modelSrc })` and `unloadModel({ clearStorage: true })` keep their signatures and change meaning.

**Before:**

```typescript
await deleteCache({ modelSrc }) // removes the file, even if another app uses it
```

**After:**

```typescript
await deleteCache({ modelSrc }) // removes this app's link; the file stays while another app links it
```

What to check when you upgrade:

- KV caches move under the app, and existing ones are not carried over. An app starts with empty KV caches.
- Downloaded models are reused in place. An app links an existing file on first use, so nothing is downloaded again.
- The stores earlier SDKs kept directly under `<home>/.qvac` (`registry-corestore/`, `corestore/`, `kv-cache/`, `kv-cache-dir-ids/`) are not read or removed. Delete them by hand once no app on an older SDK is left.
- Apps on SDK 0.22 to 0.24 keep working on the same `models/` folder and hold no links, so a removal from an app on this SDK can take a file an older app still uses. The older app then downloads it again.
- `ModelRegistryBusyError` and the `503 registry_busy` response of `qvac serve` are no longer raised. Both are deprecated and kept so code that checks for them still compiles.

The app's name comes from the new `appName` config key. See "Storage cleanup and app names" under New APIs.

### Schema keys are camelCase, and the old spellings are deprecated

Public schemas mixed camelCase (`modelSrc`), snake_case (`top_k`) and kebab-case (`flash-attn`), and some settings had a different name on each model type. Every key in requests, responses, `modelConfig` and `deviceDefaults` is now camelCase, and keys that mean the same thing share one name: `threads`, `useGpu`, `flashAttention`, `diffusionFlashAttention`, `ctxSize`, `temperature`, `topK`, `topP`, `repeatPenalty`, `lengthPenalty`, `beamSize`, `offloadToCpu`, `jsonSchema`.

Every old spelling keeps working in this release and is removed in the next:

- Requests, `modelConfig` and `deviceDefaults` accept the old keys. The SDK renames them and logs a warning once per key path: `"modelConfig.ctx_size" is deprecated and will be removed in the next release. Use "modelConfig.ctxSize" instead.` When the new key is set too, the old value is ignored and the warning says so.
- Responses carry each renamed field under both names, with the same value.
- TypeScript types still accept the old request and config keys, marked `@deprecated`, so editors flag them.
- The OpenAI-compatible `/v1` routes of `qvac serve` keep their snake_case fields.

**Before:**

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, 'threads-batch': 4, 'flash-attn': 'on' }
})

completion({
  modelId,
  history,
  generationParams: { temp: 0.7, top_k: 40, top_p: 0.9 },
  responseFormat: { type: 'json_schema', json_schema: { name: 'Answer', schema } }
})
```

**After:**

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: { ctxSize: 4096, threadsBatch: 4, flashAttention: 'on' }
})

completion({
  modelId,
  history,
  generationParams: { temperature: 0.7, topK: 40, topP: 0.9 },
  responseFormat: { type: 'json_schema', jsonSchema: { name: 'Answer', schema } }
})
```

The same applies to `deviceDefaults` in the config file:

```json
{
  "deviceDefaults": [
    {
      "name": "Pixel",
      "match": { "platform": "android", "deviceBrand": "google" },
      "defaults": { "llm": { "gpuLayers": 0, "flashAttention": "off" } }
    }
  ]
}
```

Renamed response fields. Read the new names; the old ones are still present in this release:

- Finetune progress: `is_train`, `loss_uncertainty`, `accuracy_uncertainty`, `global_steps`, `current_epoch`, `current_batch`, `total_batches`, `elapsed_ms` and `eta_ms` become camelCase.
- Finetune result `stats`: `train_loss`, `val_loss`, `train_accuracy`, `val_accuracy` and their `_uncertainty` forms, `learning_rate`, `global_steps` and `epochs_completed` become camelCase.
- Embed and embedBatch `stats`: `contextSize` becomes `ctxSize`, the name the load config and fit stats already use.
- Audio generation, edit and understand: `keyscale` becomes `keyScale` and `timesignature` becomes `timeSignature`.
- VLA `stats`: `vision_ms`, `prefill_compute_ms`, `prefill_total_ms` and `ode_ms` become camelCase, and `total_ms` becomes `totalTime`.

```typescript
// Before
for await (const tick of handle.progressStream) {
  console.log(tick.global_steps, tick.current_epoch, tick.elapsed_ms)
}

// After
for await (const tick of handle.progressStream) {
  console.log(tick.globalSteps, tick.currentEpoch, tick.elapsedMs)
}
```

Two things break now instead of in the next release:

- The VLA `smollm2_compute_ms` and `smollm2_total_ms` stats are removed. They duplicated the prefill timings. Read `prefillComputeMs` and `prefillTotalMs`.
- The `fine-tuning` capability contract is at major 2. Code that checks the runtime declares `fine-tuning@1` must check `fine-tuning@2`. A plugin that passes `CAPABILITY_CONTRACTS.fineTuning` picks up the new major. One that declares `{ id: 'fine-tuning', version: 1 }` by hand must change it.

```typescript
// Before
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)

// After
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

Hosts that read their own config files can use the helpers the SDK renames keys with. They are deprecated and go away with the old keys.

```typescript
import { createLegacyKeyWarner, renameLegacyModelConfigKeys } from '@qvac/sdk'

const warn = createLegacyKeyWarner((message) => logger.warn(message))
const modelConfig = renameLegacyModelConfigKeys('llm', { ctx_size: 4096 }, warn)
// { ctxSize: 4096 }, and one warning naming "modelConfig.ctxSize"
```

### History attachments are removed

`attachments` on a completion history message was deprecated in 0.25 in favor of ordered `content` parts. It is now removed, along with the `Attachment` type and `attachmentSchema`. The history schema strips unknown keys, so a request that still sends `attachments` is not rejected: the images are dropped and the model answers from the text alone. The `completion` capability contract is at major 2.

**Before:**

```typescript
completion({
  modelId,
  history: [{ role: 'user', content: 'What is in this image?', attachments: [{ path: image }] }]
})
```

**After:**

```typescript
completion({
  modelId,
  history: [
    {
      role: 'user',
      content: [
        { type: 'media', path: image },
        { type: 'text', text: 'What is in this image?' }
      ]
    }
  ]
})
```

### Hand-written worker entries receive `{ ipc }`

The SDK packs its worker with bare-stow 0.4, which starts a worker as `start({ ipc }, ready)` instead of `start(ipc, ready)`. Entries written by `qvac bundle sdk` and the SDK's Expo and Electron plugins change with the next bundle. A worker entry you wrote by hand needs the new signature. `startWorker(ipc, ready, options)` is unchanged.

**Before:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

**After:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

Pear apps install `bare-stow-target-pear-runtime@^0.4.0`, since the SDK's peer range moves to `^0.4.0`. Bundling with a target package outside `^0.4.0` fails with `BUNDLE_TARGET_UNSUPPORTED`, which names the installed version and the range it needs.

### `backendsDir` is ignored in model config

`modelConfig.backendsDir` let a caller pick the folder an engine loaded its native backends from. No engine needs it, and it let anyone who could reach a `qvac serve` fit route point the server at a folder of their choosing. Load and fit now drop the key and log `"modelConfig.backendsDir" is not supported and was ignored.` Engines always load the backends `@qvac/fabric` locates. The schemas still accept the key, so existing calls keep working.

**Before:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox', backendsDir: '/path/to/backends' } // loaded from this folder
})
```

**After:**

```typescript
await loadModel({
  modelType: 'tts-ggml',
  modelSrc,
  modelConfig: { ttsEngine: 'chatterbox' } // backendsDir is ignored with a warning
})
```

### Python client

- The generated history message type has no `attachments` field. Pass media as ordered `content` parts on a user message.
- `from tetherto.qvac_sdk.models import *` no longer brings in the deprecated model constant names listed under Model Changes. Import an old name directly, which raises a `DeprecationWarning` naming its replacement, or switch to the new name.
- The old schema keys are still accepted, as the old wire key or the old Python field name (`maxThreads` and `max_threads`), with a `FutureWarning` that names the replacement. Response fields whose old Python name differs, such as `context_size` and `keyscale`, stay available as deprecated attributes.

```python
# Before
from tetherto.qvac_sdk.models import *

model_src = OCR_DOCTR.src

# After
from tetherto.qvac_sdk.models import OCR_DOCTR_RECOGNIZER

model_src = OCR_DOCTR_RECOGNIZER.src
```

### Kotlin client

- `QvacAttachment`, `QvacMessage.attachments` and `QvacMessage.user(content, attachments)` are removed. Pass media as ordered parts.
- Generated request and config types take camelCase properties. Every old spelling stays as a nullable `@Deprecated` property that serializes under its old key, and each old response name is a read-only property that returns its replacement. One case breaks now: `jsonSchema` is required on the JSON-schema response format, so code that sets only `json_schema` must set `jsonSchema`.

```kotlin
// Before
QvacMessage.user("What is in this image?", listOf(QvacAttachment(image)))
LoadModelSrcRequestLlamacppCompletionModelConfig(ctx_size = 2048.0, gpu_layers = 0.0)

// After
QvacMessage.user(listOf(QvacContentPart.Media(image), QvacContentPart.Text("What is in this image?")))
LoadModelSrcRequestLlamacppCompletionModelConfig(ctxSize = 2048.0, gpuLayers = 0.0)
```

## New APIs

### Storage cleanup and app names

`cleanupStorage()` lists the apps that keep storage in this home, with the models each links and when it last ran, and removes what is no longer wanted. A model leaves the disk only once no app links it. A running app is skipped unless `force` is set, and a model a process has loaded is never removed.

```typescript
import { cleanupStorage } from '@qvac/sdk'

// List apps and the models no app links, such as downloads from SDK 0.24 and earlier
const { apps, unlinked } = await cleanupStorage({ action: 'list' })

// Remove one app's links, KV caches and registry stores
await cleanupStorage({ action: 'removeApp', appName: 'old-app' })

// Remove a model for every app. A model in a custom models folder is listed with that folder
const { model, modelsDir } = apps[0].models[0]
await cleanupStorage({ action: 'removeModel', model, modelsDir })

// Remove partial downloads that nobody is writing
const { partials } = await cleanupStorage({ action: 'removePartials' })
```

Each call returns `apps`, `unlinked`, `removed`, `skipped` and `partials`. A skipped entry says why: `running`, `in-use` or `downloading`. A failure throws `CleanupStorageFailedError`. In the CLI, `qvac storage` wraps the same calls.

The new `appName` config key names the app's storage. Apps with the same name share one set of links and KV caches.

```json
{ "appName": "my-app" }
```

When the config sets none, the SDK uses the `QVAC_APP_NAME` environment variable, then the app's package name on Node and Electron. Without either it is `default`. `getAppFolderName(appName)` returns the folder a name maps to under `<home>/.qvac/apps/`.

### iOS workers run on JavaScriptCore by default

Mobile bundles move to current Bare. Bare 1.37 and later with V8 crash at worker start on iOS unless the app is signed with the `com.apple.developer.kernel.extended-virtual-addressing` entitlement, which free Apple developer accounts cannot sign with. The iOS worker now runs on JavaScriptCore by default, which needs no entitlement. Android stays on V8.

The new `iosEngine` option picks the engine. With V8 the Expo plugin adds the entitlement to the app. Callers of `bundleSdk` add it themselves.

```jsonc
// app.json: run the iOS worker on V8 instead of the default JavaScriptCore
{ "plugins": [["@qvac/sdk/expo-plugin", { "iosEngine": "v8" }]] }
```

```typescript
import { bundleSdk } from '@qvac/sdk/commands'

// Default: iOS on JavaScriptCore
await bundleSdk({ target: 'react-native' })

// V8 on iOS; the app must carry the extended-virtual-addressing entitlement
await bundleSdk({ target: 'react-native', iosEngine: 'v8' })
```

```bash
qvac bundle sdk --target react-native --ios-engine v8
```

`verifyBundle` takes the same `iosEngine` option. What to know when you rebuild a mobile app:

- JavaScriptCore needs `bare-kit-swift` 2.5.0 or later. Android shares the bundle and needs `bare-kit-kotlin` 0.2.8 or later. An app that locked an older release, as `Package.resolved` does, must update its packages.
- Worker code, custom plugins included, must not use a top-level `await`. The bundle fails and names the module.
- `Symbol.asyncDispose` and `Symbol.dispose` are defined where the engine lacks them, so `await using` works on JavaScriptCore.

### Filtered search on vector indexes

`search()` takes an optional `allowedIds` list. Only entries under those ids can be hits, so a caller that keeps several scopes in one index no longer has to widen `k` and filter afterwards.

```typescript
import { createVectorIndex } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 768 })
await index.add({ ids, vectors })

// Only the chunks of one document can be hits.
const hits = await index.search({ query, k: 10, allowedIds: chunkIdsOfDocument })
```

Ids the index does not hold are ignored, and an empty list returns no hits. A filtered search never probes IVF lists, and `allowedIds` together with `nProbe` is rejected. With staged search on, hits can differ slightly from an exact search over the allowed ids. `VectorIndexSearchOptions` is exported as a type.

### Fibo 2.0 Edit Turbo reference editing

Image requests accept `scheduler: 'flux'`, the schedule Fibo uses, and `diffusion()` documents how to load Fibo 2.0 Edit Turbo with its text encoder, projector and VAE. Pass one to four ordered reference images.

```typescript
const modelId = await loadModel({
  modelSrc: fiboTurboGguf,
  modelType: 'sdcpp-generation',
  modelConfig: {
    llmModelSrc: qwen3vl4bGguf,
    projectionModelSrc: qwen3vl4bMmproj,
    vaeModelSrc: flux2Vae
  }
})

const { outputs } = diffusion({
  modelId,
  prompt: 'Change the jacket to dark burgundy. Preserve the face and background.',
  initImages: [refA, refB], // or initImage: refA
  steps: 4,
  cfgScale: 1,
  samplingMethod: 'euler',
  scheduler: 'flux' // optional, Fibo's default
})
```

Video requests still reject `flux` for `scheduler` and `highNoiseScheduler`.

### Two-way speech over WebSocket in `qvac serve`

`qvac serve` could stream speech out only. Two WebSockets under `/qvac/v1` now stream in both directions, backed by `transcribeStream()` and `textToSpeechStream()`:

- `/qvac/v1/audio/transcriptions/stream` takes binary PCM in and sends `transcript.text.delta` events, then `transcript.text.done`.
- `/qvac/v1/audio/speech/stream` takes `input_text.delta` events and `input_text.done`, and sends `speech.audio.format`, binary PCM, then `speech.audio.done`.

```js
const ws = new WebSocket('ws://localhost:11435/qvac/v1/audio/speech/stream?model=tts')
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello from QVAC.' }))
  ws.send(JSON.stringify({ type: 'input_text.done' }))
}
ws.onmessage = (e) => (typeof e.data === 'string' ? console.log(e.data) : play(e.data))
```

The upgrade takes the same bearer key and Host checks as every other route, and refuses a browser `Origin` outside `--cors-origin`. Each socket takes at most 100 MiB of input and 4 MiB per message, and closes after 60 seconds without input. The routes ship in `@qvac/cli`. In the SDK, the transcribe and text-to-speech stream parsers now keep the worker error as `cause`.

### Model constants have stable names

Some model constants were told apart only by a number based on their position in the catalog, such as `OCR_DOCTR_1` and `WHISPER_Q8_0_1`. Adding a model could shift those numbers, so a constant could point to a different model while your code still compiled. These constants now have names that say which model they load, and the names stay fixed when the catalog grows.

```typescript
import { OCR_DOCTR_RECOGNIZER, VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0 } from '@qvac/sdk'

// Old names still work and load the same model; they are marked @deprecated.
import { OCR_DOCTR } from '@qvac/sdk' // same file as OCR_DOCTR_RECOGNIZER
```

Nothing is required for this release. Every old name is a deprecated alias that loads the same file, and `getModelInfo` accepts both names. Switch before the aliases are removed in a future release. The full list is under Model Changes.

### Python client

- `appName` defaults to `QVAC_APP_NAME`, then the module run with `python -m`, then the entry script's file name. Set `appName` in the config when the default is a launcher rather than the app, such as `uvicorn` or `ipykernel_launcher`.
- The generated vector index search request carries `allowedIds`.
- A renamed model constant's old name still imports, with a `DeprecationWarning` that names its replacement.

### Kotlin client

- On desktop, `appName` defaults to `QVAC_APP_NAME`, then the jar or main class the JVM was launched with. Set `appName` in the config when the default is a launcher class such as `MainKt`.
- The generated vector index search request carries `allowedIds`.
- Renamed model constants keep their old names as `@Deprecated` properties with a replacement.

## Features

Multimodal embedding models loaded with `projectionModelSrc` now cap each image's token budget to half of `batchSize`, as llama-server does, and log a warning when they lower it. A large image embeds with a small `batchSize` instead of failing with `InputTokensExceedBatchSize`. At `batchSize: 2048` the largest images take up to 1024 tokens, so their embeddings change slightly.

The desktop worker runs on `bare-sidecar` 1.0, which bundles Bare 1.39.

## Bug Fixes

A finetuning run no longer aborts on its last step when `lrMin` is left at 0.

In the Python client, `streams.diffusion` sent raw image bytes when the caller used the wire keys `initImage` or `initImages`, and the request failed validation with `Input should be a valid string`. Image bytes are now base64-encoded under either spelling.

## Model Changes

### Added

Language models:

- `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`, with its projector `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16` for `projectionModelSrc` and its MTP head `QWEN4_35B_A3B_MTP_Q8_0` for `draftModelSrc` with `specType: 'draft-mtp'`
- `QWEN3_8_27B_MULTIMODAL_NVFP4`
- `INKLING2_MINI_26B_A3B_MULTIMODAL_NVFP4`

Loading the Qwen 4 constants needs `@qvac/fabric` 0.36.1 or newer. Fabric 0.36.0 does not know the Qwen 4 pre-tokenizer and fails the load. The addons depend on `@qvac/fabric` `^0.36.0`, so a fresh install picks up 0.36.1. A project with a lockfile on 0.36.0 needs to update it.

Translation, TranslatePsy Nano packs:

- `TRANSLATEPSY_AFRINANO_EN_XX_TINY`, `TRANSLATEPSY_AFRINANO_EN_XX_BASE`, `TRANSLATEPSY_AFRINANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_AFRINANO_XX_EN_TINY`, `TRANSLATEPSY_AFRINANO_XX_EN_BASE`, `TRANSLATEPSY_AFRINANO_XX_EN_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_EN_XX_TINY`, `TRANSLATEPSY_EURONANO_EN_XX_BASE`, `TRANSLATEPSY_EURONANO_EN_XX_BASE_MEMORY`
- `TRANSLATEPSY_EURONANO_XX_EN_TINY`, `TRANSLATEPSY_EURONANO_XX_EN_BASE`, `TRANSLATEPSY_EURONANO_XX_EN_BASE_MEMORY`

### Removed

None. No exported constant is removed.

### Renamed, with the old name kept as a deprecated alias

| Deprecated name                                | Use                                                | Model                                 |
| ---------------------------------------------- | -------------------------------------------------- | ------------------------------------- |
| `WAN2_1_I2V_14B_Q4_K_M`                        | `WAN2_1_I2V_14B_480P_Q4_K_M`                       | Wan 2.1 image-to-video 14B, 480p      |
| `WAN2_1_I2V_14B_Q4_K_M_1`                      | `WAN2_1_I2V_14B_720P_Q4_K_M`                       | Wan 2.1 image-to-video 14B, 720p      |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`          | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0`        | VisionPsy Nano Flash, Q8_0            |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M`        | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M`      | VisionPsy Nano Flash, Q4_K_M          |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`   | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0` | Projector for VisionPsy Nano Flash    |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1`        | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`         | VisionPsy Nano (base), Q8_0           |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1`      | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M`       | VisionPsy Nano (base), Q4_K_M         |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1` | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`  | Projector for VisionPsy Nano (base)   |
| `OCR_DOCTR`                                    | `OCR_DOCTR_RECOGNIZER`                             | DocTR text recognizer                 |
| `OCR_DOCTR_1`                                  | `OCR_DOCTR_DETECTOR`                               | DocTR text detector                   |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE`           | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES`        | CosyVoice3 tokenizer merges file      |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1`         | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB`         | CosyVoice3 tokenizer vocabulary file  |
| `TTS_COSYVOICE3_VOICE_COSYVOICE`               | `TTS_COSYVOICE3_VOICE_COSYVOICE_EN`                | CosyVoice3 English voice              |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_1`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH`                | CosyVoice3 Chinese voice              |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_2`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE`         | CosyVoice3 Chinese female voice       |
| `WHISPER_Q8_0`                                 | `WHISPER_TINY_ACFT_Q8_0`                           | Whisper tiny, acoustic fine-tuning    |
| `WHISPER_Q8_0_1`                               | `WHISPER_TINY_EN_ACFT_Q8_0`                        | Whisper tiny English-only, fine-tuned |
| `PARAKEET_0_6B_F16`                            | `PARAKEET_NEMOTRON_0_6B_F16`                       | Parakeet Nemotron 0.6B, F16           |
| `PARAKEET_0_6B_Q4_0`                           | `PARAKEET_NEMOTRON_0_6B_Q4_0`                      | Parakeet Nemotron 0.6B, Q4_0          |
| `PARAKEET_0_6B_Q8_0`                           | `PARAKEET_NEMOTRON_0_6B_Q8_0`                      | Parakeet Nemotron 0.6B, Q8_0          |

## [0.25.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.25.2

QVAC SDK 0.25.2 moves the SDK onto `@qvac/inference` 0.25.2 and fixes one thing: an Inkling reasoning or answer block that the model leaves open now ends at the next message header, so the tool call or answer after it is no longer lost. The Python and Kotlin clients are released at the same version.

## Bug Fixes

### An Inkling block left open ends at the next message header

Inkling 2 sometimes starts the next `<|message_model|>` block without closing the current one with `<|end_message|>`. `completion()` then took everything that followed as part of the open block: a tool call after an unclosed reasoning or answer block was never made and its markup showed up in the text, and an answer after unclosed reasoning was delivered as thinking, leaving the content empty. A reasoning or answer block now also ends at the next message header, in the stream, in the final tool-call parse and in the key the KV cache saves for the turn. The Python and Kotlin clients compute the same key.

A message header always starts a new block. A tool call written out with its `<|message_model|>` header inside reasoning or an answer is now made; a call quoted without the header is still text.

## [0.25.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.25.1

QVAC SDK 0.25.1 moves the SDK onto `@qvac/inference` 0.25.1. It adds the Inkling tool-call dialect, a chat seeded with `seedFrom` from the Bare engine now starts from the primed cache it names, a cached model without a GGUF header loads offline, an Inkling turn is cached by its answer, and the SDK works with `bare-rpc` 2.1 and `@qvac/llm-llamacpp` 0.74.1. The Python and Kotlin clients are released at the same version.

## New APIs

### The `inkling` tool-call dialect

`completion()` reads Inkling 2's `<|message_model|>` blocks: tool calls, including parallel calls, arrive as `toolCall` events, reasoning as thinking and the answer as content. A call quoted inside reasoning or an answer is not made. Detection picks the dialect for Inkling models, and `toolDialect: 'inkling'` sets it explicitly.

```ts
const run = completion({
  modelId,
  history: [{ role: 'user', content: 'Weather in Tokyo and Paris?' }],
  tools,
  stream: true,
  toolDialect: 'inkling'
})
```

## Bug Fixes

### `seedFrom` reaches the model from the engine's `completion()`

`completion()` in `@qvac/inference` left `seedFrom` out of the request it sent, so a chat seeded from a primed cache through the engine processed its whole prompt instead of reusing the shared prefix. The SDK client already passed it; the engine now does too.

### A cached non-GGUF model loads offline

A model loaded by URL whose file has no GGUF header, such as a whisper.cpp `.bin`, failed to load again offline with `PartialDownloadOfflineError`, even when the cached file was complete. A download that passes verification and matches the size the server announced now records that it is complete, and an offline load uses the cached file when the record matches its size. A truncated file is still refused. Files cached before this release are recorded on their next online load.

### An Inkling turn is cached by its answer

On Inkling, `final.cacheableAssistantContent` was the raw turn, reasoning and markup included, so pushing it back into `history` rendered all of it as the assistant's answer. A turn that starts with `<|message_model|>` is now reduced to its answer blocks for the cache key, the lookup and `cacheableAssistantContent`, the same way in the TypeScript, Python and Kotlin clients.

## Dependencies

### `bare-rpc` 2.1 and `@qvac/llm-llamacpp` 0.74.1

`bare-rpc` 2.1.0 removed the `AbortController` option the SDK passed to its worker RPC; the request signal is now always set. The SDK no longer passes it and depends on `bare-rpc@^2.1.0`.

The SDK depends on `@qvac/llm-llamacpp@^0.74.1`. 0.74.0 fixes per-job `CacheTokens`, `promptTokens` and `ppTPS` on loads with `parallel` of 2 or more, and 0.74.1 renders the tokens a chat format preserves, which the Inkling dialect needs.

## [0.25.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.25.0

QVAC SDK 0.25.0 makes a shared runtime safer to hand to several callers: it reports the capability contracts it serves, limits a session to the permissions it was granted, and enforces deadlines on requests. It adds stereo depth, IVF search on vector indexes, Core ML paths for Stable Diffusion, Qwen3.5 and TranscribePsy EU, and new translation packs. The RAG API is removed in favor of the standalone `@qvac/rag` package, and every addon moves to the fabric 0.34 set. The Python and Kotlin clients ship at the same version and their changes are listed under their own headings.

## Breaking Changes

### The RAG API is removed

`ragChunk`, `ragIngest`, `ragSaveEmbeddings`, `ragSearch`, `ragDeleteEmbeddings`, `ragReindex`, `ragListWorkspaces`, `ragCloseWorkspace` and `ragDeleteWorkspace` are removed. Retrieval now lives in the standalone `@qvac/rag` package, which you install and drive yourself. The SDK no longer bundles it.

**Before:**

```typescript
import { ragIngest, ragSearch } from '@qvac/sdk'

await ragIngest({ modelId, workspace: 'docs', documents })
const hits = await ragSearch({ modelId, workspace: 'docs', query, topK: 5 })
```

**After:**

```typescript
import Corestore from 'corestore'
import { createRag } from '@qvac/rag'

const corestore = new Corestore('./rag/docs') // one folder per workspace
const rag = createRag({ corestore, embeddings: port }) // port: see below
await rag.ready()
await rag.createNamespace({ name: 'docs', space: port.space }) // once
await rag.ingest({ namespace: 'docs', documents: [{ id: 'intro', text }] })
const hits = await rag.search({ scope: { namespace: 'docs' }, query, k: 5 })
await rag.close()
await corestore.close()
```

`@qvac/rag` takes its embeddings through a port: any object with `space`, `embedDocuments` and `embedQuery`. You can back it with `embed` and `embedBatch`, with a remote API, or skip it by ingesting vectors you computed yourself.

```typescript
import { embed, embedBatch, loadModel, GTE_LARGE_FP16 } from '@qvac/sdk'
import type { EmbeddingsPort } from '@qvac/rag'

const modelId = await loadModel({ modelSrc: GTE_LARGE_FP16 })

const port: EmbeddingsPort = {
  // Describes the vectors; a namespace only accepts vectors from its space.
  space: {
    model: 'gte-large-fp16',
    revision: '1',
    dimensions: 1024,
    metric: 'cosine',
    normalized: false,
    documentEncoding: '',
    queryEncoding: '',
    preprocessing: 'none'
  },
  async embedDocuments(texts) {
    const { embedding } = await embedBatch({ modelId, inputs: texts })
    return Float32Array.from(embedding.flat())
  },
  async embedQuery(text) {
    const { embedding } = await embed({ modelId, text })
    return Float32Array.from(embedding)
  }
}
```

Each removed function has a counterpart in `@qvac/rag` 0.11:

| Removed                                    | `@qvac/rag`                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ragIngest`                                | `ingest({ namespace, documents: [{ id, text }] })`; `chunkOpts` moves to `createRag({ chunking })`, `onProgress` to `ingest(params, { onProgress })` |
| `ragSaveEmbeddings`                        | `ingest` with `{ id, spaceId, chunks: [{ content, embedding }] }`; no port needed                                                                    |
| `ragChunk`                                 | `ingest` chunks text itself; for chunks only, use `rag-extract/chunk`                                                                                |
| `ragSearch`                                | `search({ scope: { namespace }, query, k })`, or `{ vector, spaceId }` instead of `query`                                                            |
| `ragDeleteEmbeddings`                      | `deleteDocuments({ namespace, documentIds })`                                                                                                        |
| `ragReindex`                               | Not needed. The index follows every write and rebuilds itself                                                                                        |
| `ragCloseWorkspace`                        | `rag.close()`, then `corestore.close()`                                                                                                              |
| `ragListWorkspaces` / `ragDeleteWorkspace` | List or delete your Corestore folders                                                                                                                |

`@qvac/rag` stores its data in a Corestore that you create and close. A Corestore locks its folder, so keep one per storage folder and share it inside the process.

These are removed with the functions:

- The `Rag*` types, `RAG_ERROR_CODES`, `RAGWorkspaceBusyError`, and the error codes `RAG_SAVE_FAILED` (52800) through `RAG_WORKSPACE_BUSY` (52812).
- The `'rag'` cancel kind, the `ragTurbovec` config key, and the `rag:hyperdb` log namespace.

The vector index API (`createVectorIndex`, `loadVectorIndex`) stays.

### Every addon runs on fabric 0.34

0.24.0 shipped the fabric 0.28 addon set. This release moves every addon to `@qvac/fabric` `^0.34.0`. The speech addons (`@qvac/asr-ggml`, `@qvac/tts-ggml`, `@qvac/audiogen-ggml`, `@qvac/bci-whispercpp`) no longer ship their own ggml build and load their backends from the shared fabric runtime too. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC is on protocol 119: a remote `@qvac/ggml-rpc-server` host must run 0.12.1 or newer to serve this client.

| Addon                       | 0.24.0    | 0.25.0    |
| --------------------------- | --------- | --------- |
| `@qvac/asr-ggml`            | `^0.12.0` | `^0.14.1` |
| `@qvac/audiogen-ggml`       | `^0.10.1` | `^0.12.1` |
| `@qvac/bci-whispercpp`      | `^0.15.0` | `^0.17.1` |
| `@qvac/classification-ggml` | `^0.36.0` | `^0.43.1` |
| `@qvac/diffusion-cpp`       | `^0.35.0` | `^0.38.0` |
| `@qvac/embed-llamacpp`      | `^0.56.0` | `^0.59.1` |
| `@qvac/ggml-rpc-server`     | `^0.9.0`  | `^0.12.1` |
| `@qvac/llm-llamacpp`        | `^0.70.0` | `^0.73.1` |
| `@qvac/ocr-ggml`            | `^0.33.0` | `^0.36.1` |
| `@qvac/translation-nmtcpp`  | `^0.25.0` | `^0.28.1` |
| `@qvac/tts-ggml`            | `^0.15.0` | `^0.17.2` |
| `@qvac/turbovec-ggml`       | `^0.5.0`  | `^0.8.1`  |
| `@qvac/vla-ggml`            | `^0.36.0` | `^0.39.1` |

Mobile apps pin the fabric platform packages to the same version, and an app that only uses speech now needs them as well.

**Before:**

```json
{
  "@qvac/fabric-android-arm64": "0.28.0",
  "@qvac/fabric-ios": "0.28.0"
}
```

**After:**

```json
{
  "@qvac/fabric-android-arm64": "0.34.0",
  "@qvac/fabric-ios": "0.34.0"
}
```

The new addon set changes four behaviors:

- A model loaded with `parallel >= 2` and `ctx_size: 0` gives each request a `parallel`-th of the auto-fitted context. An unset `ctx_size` uses the 1024-token default and splits as before. Set `ctx_size` to `parallel` times the per-request size to keep the old size.
- Cache files saved with `parallel >= 2` by this version cannot be restored by older versions.
- A MegaLoc load with an explicit OpenCL `backend` fails. Omit `backend` or pick another device.
- `spec_type: 'draft-dflash'` drafts 5 tokens per step instead of 3 when `spec_draft_n_max` is unset. Set `spec_draft_n_max: 3` to keep the old default. `'draft-mtp'` still defaults to 3.

**Before:**

```typescript
// parallel: 4 on a model trained on 32768 tokens: each request gets 32768
await loadModel({ modelSrc, modelType: 'llm', modelConfig: { parallel: 4, ctx_size: 0 } })
```

**After:**

```typescript
// with ctx_size: 0 each request gets 8192; this keeps it at 32768
await loadModel({ modelSrc, modelType: 'llm', modelConfig: { parallel: 4, ctx_size: 4 * 32768 } })
```

### Model fit is judged on shared memory

A model's `status` from `assessModelFit` now includes a shared-pool check. When its device rows share one memory pool, such as a Metal GPU or an integrated GPU plus the CPU, and together take more than 90% of that pool's free memory, the model is `does-not-fit` even when each device fits alone. A row alone in its pool, such as a discrete GPU, keeps the engine's answer. The load-time check uses the same rule, so `modelFitPolicy: 'refuse'` now refuses such a load.

**Before:**

```typescript
const { verdict, models } = await assessModelFit({
  models: [{ modelSrc: QWEN3_8_27B_MULTIMODAL_UD_Q8_K_XL, modelConfig: { ctx_size: 8192 } }]
})
// verdict 'fits', models[0].status 'fits' on a 24 GB Mac:
// MTL0 and CPU rows each fit, 19.2 GiB needed of 17.7 GiB free in the host pool
```

**After:**

```typescript
const { verdict, models } = await assessModelFit({
  models: [{ modelSrc: QWEN3_8_27B_MULTIMODAL_UD_Q8_K_XL, modelConfig: { ctx_size: 8192 } }]
})
// verdict 'does-not-fit', models[0].status 'does-not-fit', with models[0].reason naming the pool:
// the MTL0 and CPU rows share the host pool and take more than 90% of its free memory
```

### Parakeet TDT streams decode in 30-second windows

To stop words being lost between short decode windows, a Parakeet TDT push stream, such as `transcribeStream` on Parakeet TDT v3, now decodes in 30-second windows by default. An explicit `chunkMs` or `streamingChunkMs` below `30000` fails when the session starts. The size of the audio you write is independent of the decode window, so small PCM writes still work. First text arrives after one decode window plus the right lookahead, or when a shorter recording ends.

**Before:**

```typescript
const session = await transcribeStream({
  modelId,
  parakeetStreamingConfig: { chunkMs: 5000 }
})
```

**After:**

```typescript
// omit chunkMs, or set it to 30000
const session = await transcribeStream({
  modelId,
  parakeetStreamingConfig: {}
})
```

### Python client

The RAG request is removed with the SDK's RAG API: the `rag` and `rag_with_progress` stubs, the `RagRequest` and `RagResponse` models, and `RagWorkspaceBusyError` are gone. Embed with `embed` and search with `vector_index`; `examples/rag_turbovec_ivf.py` shows the whole flow. The package now needs `pydantic>=2.7`.

**Before:**

```python
from tetherto.qvac_sdk import RagRequest, rag

response = await rag(client.transport, RagRequest.model_validate({...}))
```

**After:**

```python
from tetherto.qvac_sdk import EmbedRequest, VectorIndexRequest, embed, vector_index
```

### Kotlin client

`client.retrieval` and `QvacRetrieval` are removed with the SDK's RAG API, together with the generated `RagRequest`, `RagResponse` and `RagProgressResponse` types. Embed with the SDK and search with `client.vectorIndex(...)`; `examples/src/RagTurbovecIvf.kt` shows the whole flow.

**Before:**

```kotlin
val response = client.retrieval.execute(request) // request: RagRequest
```

**After:**

```kotlin
val found = client.vectorIndex(
    VectorIndexRequest.Search(VectorIndexRequestSearch(indexId = indexId, queries = listOf(queryVector), k = 5)),
) as VectorIndexResponse.Search
```

## New APIs

### Capability contracts and runtime capabilities

`CAPABILITY_CONTRACTS` names the operations the runtime can serve as versioned contracts, such as `transcription` or `completion`. `getRuntimeCapabilities()`, on the client and on a session handle, lists the contracts the registered plugins provide, with the major version of each. It reads plugin registration only, so it loads no model. A consumer released separately from the runtime can check what it needs before it calls.

```typescript
import { CAPABILITY_CONTRACTS, getRuntimeCapabilities } from '@qvac/sdk'

const capabilities = await getRuntimeCapabilities()
// [{ id: 'transcription', version: 1, operations: ['transcribe'], partialOperations: ['transcribeStream'] }, ...]
const { id, version } = CAPABILITY_CONTRACTS.transcription
const ok = capabilities.some((c) => c.id === id && c.version === version)
```

`operations` lists what every provider of the contract implements, and `partialOperations` lists optional operations only some providers implement. A custom plugin declares its contracts with the new optional `provides` field; `CAPABILITY_CONTRACTS` is also exported from `@qvac/sdk/plugin-utils`. A contract QVAC does not define needs a dotted ID, such as `acme.diarization`, and its operation lists. A plugin without `provides` is not listed and is called as before.

### Capability grants for sessions

`openSession` takes an optional `grant`: a list of permissions, one per operation, named `<contract ID>/<operation>`, or `runtime/<operation>` for an operation the runtime serves itself. A harness can hand a session to a skill runner and limit it to, say, transcription. A session without a grant is unrestricted, as before, and an empty grant allows only operations that need no permission. The grant is fixed for the life of the session and is readable as `session.grant`.

```typescript
import { openSession, capabilityPermissions, CAPABILITY_CONTRACTS } from '@qvac/sdk'

const skills = openSession({
  name: 'skill-runner',
  grant: ['transcription/transcribe', ...capabilityPermissions(CAPABILITY_CONTRACTS.translation)]
})
await skills.transcribe({ modelId, audioChunk }) // allowed
await skills.transcribeStream({ modelId }) // CapabilityNotGrantedError
```

A grant that names a permission the runtime does not have fails the open with `SessionGrantInvalidError`. `capabilityPermissions()` lists every operation of a contract, and `RUNTIME_PERMISSION_OPERATIONS` lists the runtime's own. A permission carries no major version, and a contract that gains an optional operation does not widen an existing grant.

### Deadlines the runtime enforces

The worker can bound a request with `queueMs`, `idleMs`, `runMs` and, for a model load, `loadMs`. On a shared runtime this stops a stalled request from holding its model's slot while other sessions queue behind it. Nothing is bounded unless you set it. Set defaults in the config under `deadlines`, keyed by capability contract ID, and shorten them for one call with `rpcOptions.deadline`. A call can shorten a configured value and never lengthens it.

```typescript
const run = completion({
  modelId,
  history,
  stream: true,
  rpcOptions: { deadline: { queueMs: 10_000, idleMs: 90_000, runMs: 600_000 } }
})
// rejects with DeadlineExceededError { boundary: 'idle', timeoutMs: 90000, capability: 'completion' }
```

```json
{
  "deadlines": {
    "capabilities": {
      "default": { "queueMs": 120000, "idleMs": 60000 },
      "video-generation": { "idleMs": null }
    },
    "load": { "loadMs": 300000 }
  }
}
```

`DeadlineExceededError` (`DEADLINE_EXCEEDED`, 52425) names the boundary that passed: `queue`, `load`, `run` or `idle`. Downloads and vector index operations take no deadline.

### Stereo depth with BridgeDepth

The new `ggml-stereo-depth` model type runs BridgeDepth on a rectified left and right image pair. `estimateDisparity()` takes JPEG or PNG bytes, or packed RGB with `width`, `height` and `channels: 3`, and returns a row-major `Float32Array` disparity map at the input size. Each side must be 32 to 4096 pixels.

```typescript
import { loadModel, estimateDisparity, unloadModel } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/models/bridgedepth-vits-f32.gguf',
  modelType: 'ggml-stereo-depth'
})

const { width, height, disparity, stats } = await estimateDisparity({
  modelId,
  left: fs.readFileSync('left.png'),
  right: fs.readFileSync('right.png')
})

// depth (m) = focalPx * baselineMeters / disparity
const centre = disparity[(height >> 1) * width + (width >> 1)]
await unloadModel({ modelId })
```

The plugin is exported as `@qvac/sdk/ggml-stereo-depth/plugin` (`PLUGIN_STEREO_DEPTH`) and is part of the default plugin set. `cancel({ modelId, kind: 'stereoDepth' })` drops a queued request and discards a running one's result.

### IVF search on vector indexes

A vector index search scores every stored vector, so latency grows with the index. `setIvf()` groups the entries into lists, and `search()` then scans only the lists nearest each query. It trades some recall for speed: a higher `nProbe` misses fewer true neighbors and costs more.

```typescript
import { createVectorIndex, VectorIndexStorage } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 768, storage: VectorIndexStorage.TURBOVEC_Q4 })
await index.add({ ids, vectors })

await index.setIvf({ nLists: 64, nProbe: 8 })
console.log(index.ivf) // { nLists: 64, nProbe: 8, built: true }

const hits = await index.search({ query, k: 10 })
const wider = await index.search({ query, k: 10, nProbe: 32 }) // per-call override

await index.setIvf(null) // back to a full scan
```

An add or a remove sets `ivf.built` to `false`, and searches scan every vector until the next `setIvf()`. Snapshots do not save the setting, so IVF is off on every new or loaded index.

### Why a model fit is unknown

Each model result from `assessModelFit` now carries a `reason` when its status is `unknown`, and when it is `does-not-fit` because devices sharing one pool overflow it. A load the engine cannot assess, such as a companion file on its own, throws `MODEL_FIT_REJECTED` (52213).

```typescript
const result = await assessModelFit({
  models: [
    { modelSrc: TTS_EN_SUPERTONIC_Q8_0, modelConfig: { ttsEngine: 'supertonic', language: 'en' } }
  ]
})
result.models[0].reason // 'the engine fitter could not size this load'

try {
  await assessModelFit({ models: [{ modelSrc: MMPROJ_QWEN3_8_27B_MULTIMODAL_F16 }] })
} catch (error) {
  error.code // 52213, MODEL_FIT_REJECTED
}
```

### Ordered content parts replace history attachments

`attachments` on a history message is deprecated. Attachments are sent before the text, so the model cannot tell which image the text refers to. Ordered `content` parts keep each image where you place it. Requests that use `attachments` still work and log one deprecation warning.

```typescript
// Deprecated: every image is sent before the text
{ role: 'user', content: 'Compare these.', attachments: [{ path: a }, { path: b }] }

// Ordered parts: each image stays where the text refers to it
{
  role: 'user',
  content: [
    { type: 'text', text: 'Compare ' },
    { type: 'media', path: a },
    { type: 'text', text: ' with ' },
    { type: 'media', path: b }
  ]
}
```

### Language models: Core ML FFN and new speculative decoding types

Qwen3.5 can run part of each prompt-processing FFN through a Core ML sidecar on macOS and iOS, with decode on Metal. The first load exports and compiles the sidecar.

```typescript
const modelId = await loadModel({
  modelSrc: QWEN3_5_2B_MULTIMODAL_Q4_K_M,
  modelType: 'llm',
  modelConfig: {
    'coreml-ffn': true,
    'coreml-ffn-cache': '/path/to/app/cache/coreml-ffn', // optional
    'coreml-ffn-split': '3072x1' // optional override of the automatic split
  }
})
```

`spec_type` accepts `'draft-dspark'`, and `'auto'` to read the type from the draft model. Both need a `draftModelSrc`, and so does `'draft-dflash'`; a load without one is now rejected before the model downloads.

```typescript
const modelId = await loadModel({
  modelSrc: DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD,
  modelType: 'llm',
  modelConfig: {
    spec_type: 'draft-dspark', // or 'auto'
    draftModelSrc: DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0
  }
})
```

### Image and video generation

Stable Diffusion 1.x and 2.x, SDXS included, can run the UNet and the tiny-autoencoder decoder on Core ML on macOS and iOS. `taesdModelSrc` works on every platform.

```typescript
const modelId = await loadModel({
  modelSrc: SD_V2_1_1B_Q8_0,
  modelType: 'diffusion',
  modelConfig: {
    prediction: 'eps', // the SD 2.1-base sidecar predicts epsilon
    coremlUnetModelSrc: '/models/sd21base_unet_p6.mlmodelc',
    taesdModelSrc: '/models/taesd.safetensors',
    coremlTaeDecoderModelSrc: '/models/taesd_decoder.mlmodelc'
  }
})
```

The diffusion addon now picks faster settings for supported model and GPU pairs on its own. `performance_profile: 'off'` keeps the baseline settings. The three `performance_max_*` limits declare the largest video output and must be set together.

```typescript
const modelId = await loadModel({
  modelSrc: LTX_2_3_22B_Q5_K_M,
  modelType: 'diffusion',
  modelConfig: {
    mode: 'video',
    // ...LTX-2 companion sources
    performance_profile: 'auto', // the default
    performance_max_width: 512,
    performance_max_height: 320,
    performance_max_frames: 97
  }
})
```

### Translation: TranslatePsy-AfriNano and -EuroNano

The multilingual Bergamot packs TranslatePsy-AfriNano and TranslatePsy-EuroNano load without workarounds. The vocabulary is found beside the model, the Amharic, Hausa, Igbo, Lingala, Somali, Swahili, Yoruba and Zulu language codes are accepted, and the `##<TO>` target tag an English-to-X pack needs is added for you.

```typescript
import { loadModel, translate } from '@qvac/sdk'

// Local Hugging Face download: vocab.spm is found beside the model, ##SW is added for you.
const modelId = await loadModel({
  modelSrc: '/models/TranslatePsy-AfriNano/en-xx/Base/intgemm/model.intgemm.alphas.bin',
  modelType: 'nmt',
  modelConfig: { engine: 'Bergamot', from: 'en', to: 'sw' }
})

// A renamed or bundled copy of an en-xx pack: opt in explicitly.
await loadModel({
  modelSrc: '/app/assets/afri-en/model.intgemm.alphas.bin',
  modelType: 'nmt',
  modelConfig: { engine: 'Bergamot', from: 'en', to: 'yo', targetTag: true }
})
```

### Transcription: TranscribePsy EU on Core ML

On macOS and iOS, `PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0` now stages its published Core ML bundles beside the GGUF. The new `decoderUsedCoreml` stat reports whether the run decoded on Core ML, and `ASR_BACKEND_IDS` gains `WebGPU` (5).

```typescript
import { loadModel, transcribe, PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0,
  modelType: 'parakeet-transcription',
  modelConfig: { language: 'auto' }
})

const call = transcribe({ modelId, audioChunk: '/path/to/recording.wav' })
const stats = await call.stats
stats?.encoderUsedCoreml // 1 when this run encoded on Core ML
stats?.decoderUsedCoreml // 1 when every transcription decoded on the Core ML decoder
```

### Python client

The Python client gains runtime capabilities, session grants and deadlines. `with_deadline()` wraps a transport, so every wrapper and generated stub works through it unchanged.

```python
from tetherto.qvac_sdk import (
    CapabilityId,
    GetRuntimeCapabilitiesRequest,
    completion,
    get_runtime_capabilities,
    with_deadline,
)

# Capability contracts the runtime provides
response = await get_runtime_capabilities(client.transport, GetRuntimeCapabilitiesRequest())
provided = {(c.id, c.version) for c in response.capabilities}
ok = (CapabilityId.transcription.value, 1) in provided

# A session limited to the listed permissions
session = await client.open_session("skill-runner", grant=["transcription/transcribe"])
session.grant  # ("transcription/transcribe",); None when unrestricted

# Deadlines the runtime enforces
bounded = with_deadline(client.transport, queue_ms=10_000, idle_ms=90_000)
run = completion(bounded, model_id=model_id, history=history)
```

The new errors are `DeadlineExceededError`, `CapabilityNotGrantedError` and `SessionGrantInvalidError`. IVF search is the `setIvf` operation of the `vector_index` request:

```python
ivf_set = await vector_index(
    client.transport,
    VectorIndexRequest.model_validate(
        {
            "type": "vectorIndex",
            "operation": "setIvf",
            "indexId": index_id,
            "ivf": {"nLists": 4, "nProbe": 1},
        }
    ),
)
ivf_set.root.ivf  # n_lists, n_probe, built
```

### Kotlin client

The Kotlin client gains the same three features, and each request type that registers work takes a `deadline`.

```kotlin
import io.tether.qvac.sdk.declares
import io.tether.qvac.sdk.generated.schema.CapabilityId
import io.tether.qvac.sdk.openSession
import io.tether.qvac.sdk.system

// Capability contracts the runtime provides
val capabilities = client.system.runtimeCapabilities()
val ok = capabilities.declares(CapabilityId.TRANSCRIPTION, 1L)

// A session limited to the listed permissions
val session = client.openSession(name = "skill-runner", grant = listOf("transcription/transcribe"))
session.grant // null when unrestricted

// Deadlines the runtime enforces
val request = CompletionStreamRequest(
    modelId = modelId,
    history = history,
    deadline = RequestDeadline(queueMs = 10_000, idleMs = 90_000),
)

// IVF search on a vector index
val ivfSet = client.vectorIndex(
    VectorIndexRequest.SetIvf(
        VectorIndexRequestSetIvf(indexId = indexId, ivf = VectorIndexIvfSettings(nLists = 4, nProbe = 1)),
    ),
) as VectorIndexResponse.SetIvf
```

`QvacAttachment`, `QvacMessage.attachments` and `QvacMessage.user(content, attachments)` are deprecated in favor of ordered parts, and `QvacCapability.STEREO_DEPTH` is added to the runtime profile.

```kotlin
QvacMessage.user(
    listOf(
        QvacContentPart.Text("Compare "),
        QvacContentPart.Media(a),
        QvacContentPart.Text(" with "),
        QvacContentPart.Media(b),
    ),
)
```

## Features

- **Malformed tool calls are recovered.** Tool-call arguments are repaired against the tool's schema before validation: an object sent as a JSON string, a wrapped `arguments` key, and scalar or enum values that only differ in form. Bare `<function=NAME>` blocks for declared tools are recovered in the hermes and qwen35 dialects. A call followed by more prose, in dialects whose template ends the turn at a call, is shown as text and not run.
- **Vector index calls can be cancelled.** `cancel({ requestId })` or a session close now removes a queued vector index call and stops a running search. A mutation that has started runs to the end. A cancelled call rejects with `InferenceCancelledError`.
- **More models are sized by `assessModelFit`.** MobileNet classification, MegaLoc image embeddings and BridgeDepth now return a verdict instead of `unknown`. A relative model path is resolved before it is sized, and a downloaded catalog model is sized from its files.

## Bug Fixes

- `unloadModel({ clearStorage: true })` on a sharded model loaded from a local path removed the whole folder. It now removes only the model's own files.
- On Windows, a sharded HTTP model URL with `..\` segments in a shard name could be written outside the model cache. Such a name is now refused with `PathTraversalError` before any request.
- A KV cache file the addon cannot load used to fail every completion on that key. The file is now removed so the next request starts cold, and an oversized file raises `ContextOverflowError`.
- Large base64 fields, such as a 512x512 VLA camera image, could fail validation or throw a `RangeError`. Base64 is now checked in one pass with no size limit from the regex engine.
- A cached registry model that fails its size or checksum check is downloaded again, and the reason is now logged as a warning that names the file.
- The registry client printed its log to the console regardless of `loggerConsoleOutput`. It now prints only when that setting is on.
- When the worker failed before it signalled ready, `WorkerStartupError` said only that it failed. Its message now includes the worker's own error.
- The model fit check now passes `image-max-megapixels` to the language model fitter, so the fit request carries the same image limit as the load.
- `npm install @qvac/sdk` could fail with `ERESOLVE` after `bare-stow-target-react-native@0.3.1` was published, because that version needs a newer `bare-stow` than the SDK pins. The SDK now pins `bare-stow-target-react-native` to `0.3.0`.

## Model Changes

### Added

**Language models**

- `BOTPSY_0_8B_TOOL_CALLING_BF16`
- `BOTPSY_0_8B_TOOL_CALLING_Q4_K_M`
- `BOTPSY_0_8B_TOOL_CALLING_Q8_0`
- `DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD`
- `MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16`
- `DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0` (DSpark draft model)
- `QVAC_QWEN3_5_9B_TOOL_CALLING_Q4_K_M`
- `INKLING2_MINI_26B_A3B_MULTIMODAL_UD_Q4_K_M`
- `MMPROJ_INKLING2_MINI_26B_A3B_MULTIMODAL_F16`
- `INKLING2_MINI_26B_A3B_DSPARK_Q8_0` (DSpark draft model)
- `INKLING2_MINI_26B_A3B_DFLASH2_Q8_0` (DFlash2 draft model)
- `TERNARY_BONSAI_2_5_27B_MULTIMODAL_Q2_0` (pairs with the existing `MMPROJ_TERNARY_BONSAI_2_27B_MULTIMODAL_Q8_0`)
- `TERNARY_BONSAI_2_5_27B_MTP_Q2_0` (external MTP head)

**Image generation**

- `MOSS_IMAGE_SFT_5B_BF16`
- `MOSS_IMAGE_SFT_TOKENIZER`
- `MOSS_IMAGE_VAE`
- `TAESD_VAE`
- `TAESDXL_VAE`

Constants for models QVAC trains now start with `QVAC_`. No existing constant was renamed or removed.

## [0.24.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.24.2

Use 0.24.2 in place of 0.24.1. `@qvac/sdk@0.24.1` was published without its built files (`dist`), so it installs but cannot be loaded. 0.24.2 is the same release with the files in place; the changes below are the ones 0.24.1 was meant to deliver.

QVAC SDK 0.24.2 moves the SDK onto `@qvac/inference` 0.24.2. Existing chats keep their KV cache when prompt-cache sharing is turned on, including for loads that send `verbosity`, and the engine is on `bare-https` 4. The Python and Kotlin clients are released at the same version.

## Bug Fixes

### Chats keep their KV cache when `cache_share_across_keys` is turned on

Turning on `cache_share_across_keys`, which `seedFrom` requires, used to move every chat to a new cache folder. The next turn of each existing chat missed its cache and reprocessed its whole history. The cache folder name no longer depends on that setting, so existing cache files are found with no migration.

The folder name also ignores other settings that do not change what a cache file holds. A `verbosity` sent at load counts as its default `0`, and `openclCacheDir` and `cache_ram_mib` are left out, so changing any of them later keeps the folder. A caller that puts a versioned path in `openclCacheDir` no longer replays every chat on each upgrade. A load that omits `verbosity` and one that sends it still get different folders, as in 0.24.0.

`deleteCache({ kvCacheKey, modelId })` still removes the right folder, including from a process that never loaded the model.

### Which loads keep their folder from 0.24.0

A load with sharing off, `verbosity` omitted or `0`, and neither `openclCacheDir` nor `cache_ram_mib` keeps the folder it had on 0.24.0. That covers the SDK defaults and callers that send `verbosity: 0` on every load.

A load that already had `cache_share_across_keys` on, sent a non-zero `verbosity`, or sent `openclCacheDir` or `cache_ram_mib` moves to a new folder once. The next turn of each of its chats reprocesses the history once, and the old folder stays on disk. `deleteCache` with that model id no longer reaches it; `deleteCache` with only the `kvCacheKey` still removes it.

## Dependencies

### `@qvac/inference` 0.24.2 and `bare-https` 4

The SDK now depends on `@qvac/inference@^0.24.2` and `@qvac/tts-ggml@^0.15.2`. Both are on `bare-https` 4, so an install still carries a single `bare-tls` version.

## [0.24.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.24.1

QVAC SDK 0.24.1 moves the SDK onto `@qvac/inference` 0.24.1. Existing chats keep their KV cache when prompt-cache sharing is turned on, including for loads that send `verbosity`, and the engine is on `bare-https` 4. The Python and Kotlin clients are released at the same version.

## Bug Fixes

### Chats keep their KV cache when `cache_share_across_keys` is turned on

Turning on `cache_share_across_keys`, which `seedFrom` requires, used to move every chat to a new cache folder. The next turn of each existing chat missed its cache and reprocessed its whole history. The cache folder name no longer depends on that setting, so existing cache files are found with no migration.

The folder name also ignores other settings that do not change what a cache file holds. A `verbosity` sent at load counts as its default `0`, and `openclCacheDir` and `cache_ram_mib` are left out, so changing any of them later keeps the folder. A caller that puts a versioned path in `openclCacheDir` no longer replays every chat on each upgrade. A load that omits `verbosity` and one that sends it still get different folders, as in 0.24.0.

`deleteCache({ kvCacheKey, modelId })` still removes the right folder, including from a process that never loaded the model.

### Which loads keep their folder from 0.24.0

A load with sharing off, `verbosity` omitted or `0`, and neither `openclCacheDir` nor `cache_ram_mib` keeps the folder it had on 0.24.0. That covers the SDK defaults and callers that send `verbosity: 0` on every load.

A load that already had `cache_share_across_keys` on, sent a non-zero `verbosity`, or sent `openclCacheDir` or `cache_ram_mib` moves to a new folder once. The next turn of each of its chats reprocesses the history once, and the old folder stays on disk. `deleteCache` with that model id no longer reaches it; `deleteCache` with only the `kvCacheKey` still removes it.

## Dependencies

### `@qvac/inference` 0.24.1 and `bare-https` 4

The SDK now depends on `@qvac/inference@^0.24.1` and `@qvac/tts-ggml@^0.15.2`. Both are on `bare-https` 4, so an install still carries a single `bare-tls` version.

## [0.24.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.24.0

QVAC SDK 0.24.0 lets several callers share one runtime through sessions, with per-caller model leases and cancellation. It adds multimodal and image embeddings, chat seeding from an existing prompt cache, token counting, resumable downloads, and many new transcription, speech, music and image controls. The worker now runs on bare-stow, which changes how it is bundled and started. The Python and Kotlin clients ship at the same version and gain the same features.

## Breaking Changes

### The worker runs on bare-stow

The SDK worker is now packaged and started with bare-stow, on the Bare that ships with `bare-sidecar`. A Node.js or Electron app on the default worker, with no bundle step, needs no code change unless it uses one of the errors or settings below. Apps that bundle the worker must bundle again.

**All Node.js and Electron apps**

- A failed start rejects with `WORKER_STARTUP_FAILED` instead of `RPC_INIT_TIMEOUT`. `WorkerStartupError` is thrown directly, and its `workerExited` field is replaced by `exitCode`, `exitSignal` and `timedOut`.
- `rpcInitTimeoutMs` covers the whole start and defaults to 60 seconds. It used to cover the handshake only, at 30 seconds. `QVAC_RPC_INIT_TIMEOUT_MS` and `bareRuntimeVersion` are removed.
- The worker runs on `bare-sidecar`'s Bare, not `bare-runtime`. Move any override that pinned `bare-runtime`.

**Apps that bundle the worker** (`qvac bundle sdk`, `bundleSdk`, the Electron Forge plugin)

- Bundle again after upgrading. The output is now the `qvac/worker/` folder. The Forge plugin and `npx expo prebuild` do this for you.
- Bundling needs Node.js `^22.21.0 || >=24.9.0`. Bundling for another desktop host needs that host's addon packages, for example `@qvac/fabric-darwin-x64`.
- With pnpm or bun's isolated linker, add `bare-stow-runtime` and `bare-stow-host` to the app's dependencies, plus `bare-sidecar` for desktop, `react-native-bare-kit` for React Native or `bare-path` for Pear. Yarn needs `nodeLinker: node-modules`.
- `bundleSdk` drops `checkEngines` and returns `entryPath`, `outputDir` and `verification` instead of `entryPaths` and `manifestPath`. In `@qvac/sdk/commands`, `RuntimeGroup` is `PlatformRuntime` and `EnginesUpgrade` is removed. `verifyBundle` drops the `bareRuntimeVersion` and `configPath` options and returns `runtimes`, one per platform, instead of `runtime`.

**Before:**

```typescript
// Custom worker entry
import { initializeWorker, ensureRPCSetup } from '@qvac/sdk/worker-lifecycle'

// bundleSdk callers
const result = await bundleSdk({ hosts, checkEngines: false })
result.entryPaths.worker
```

**After:**

```typescript
// Custom worker entry
import { startWorker } from '@qvac/sdk/worker'
export default (ipc, ready) => startWorker(ipc, ready, { plugins: [llmPlugin] })

// bundleSdk callers
const result = await bundleSdk({ target: 'bare-sidecar', hosts })
result.entryPath
```

**Expo and React Native.** Expo SDK 58 or newer is required (was 54). The peer ranges are `>=58.0.0` for `expo-build-properties`, `expo-device`, `expo-file-system` and `expo-modules-core`, and `^0.17.1` for `react-native-bare-kit`. Run `npx expo prebuild` again. `@qvac/sdk/worker.mobile.bundle` is now `@qvac/sdk/worker.mobile`.

**Pear.** Install `bare-stow-target-pear-runtime`, bundle with `--target pear-runtime`, and call `usePearRuntime(pear)` from `@qvac/sdk/pear` instead of importing `@qvac/sdk/pear-pre`. `pear-pipe` is no longer a peer dependency.

**Removed error codes.** `RPC_INIT_TIMEOUT` (50204), `PEAR_WORKER_ENTRY_REQUIRED` (50606), `WORKER_PLUGINS_NOT_REGISTERED` (50608), `BARE_PACK_NOT_INSTALLED` (50610), `BARE_PACK_ERROR` (50611) and `BARE_RUNTIME_BINARY_NOT_FOUND` (50614).

### No system message unless you configure one

The SDK no longer adds "You are a helpful assistant." to a completion that carries no system message. The model now sees exactly the history you send, which changes the output of every completion that relied on the default.

**Before:**

```typescript
const modelId = await loadModel({ modelSrc, modelType: 'llm' })

completion({ modelId, history: [{ role: 'user', content: 'What is the capital of France?' }] })
// payload: [{ role: 'system', content: 'You are a helpful assistant.' }, { role: 'user', ... }]
```

**After:**

```typescript
// payload: [{ role: 'user', ... }]

// To keep the previous prompt, set it at load:
await loadModel({
  modelSrc,
  modelType: 'llm',
  modelConfig: { system_prompt: 'You are a helpful assistant.' }
})
```

### A prefill needs at least one message

`prefill: true` with an empty history used to prime the default system message. With that default gone there is nothing to prime, so the request is rejected.

**Before:**

```typescript
await completion({ modelId, history: [], tools, kvCache: true, prefill: true }).final
// primed "You are a helpful assistant." + tools
```

**After:**

```typescript
// throws RequestValidationFailedError: prefill needs at least one message
await completion({ modelId, history: [], tools, kvCache: true, prefill: true }).final

// supply the message in history...
await completion({
  modelId,
  history: [{ role: 'system', content: '...' }],
  tools,
  kvCache: true,
  prefill: true
}).final
// ...or set it at load
await loadModel({ ...options, modelConfig: { tools: true, system_prompt: '...' } })
```

### Model fit reports per-device memory

`assessModelFit` now returns what each engine addon measured: the memory every model takes on each device, and the pools the verdict was judged on. The `execution` and `policy` inputs are gone, the verdict values are renamed, and the estimator fields are removed. `@qvac/inference/model-resource-profiles` is removed.

**Before:**

```typescript
const fit = await assessModelFit({ models, execution: 'concurrent', policy })
// {
//   verdict: 'likely-fits' | 'likely-too-large' | 'unknown',
//   basis, execution, evidence, budget, floorBytes, reasons, assumptions,
//   models: [{ name, verdict, evidence, floorBytes, estimatorVersion, device, reasons }]
// }

const { fitProbe } = await getLoadedModelInfo({ modelId })
// { verdict: 'fit' | 'does-not-fit' | 'unknown', basis, engine, reason, message, plan, projection }
```

**After:**

```typescript
const fit = await assessModelFit({ models })
// {
//   verdict: 'fits' | 'does-not-fit' | 'unknown',
//   pools: [{ id, unified, usedBytes, freeBytes?, totalBytes? }],
//   models: [{
//     status: 'fits' | 'does-not-fit' | 'unknown',
//     devices: [{ id, name, unified, usedBytes, freeBytes?, totalBytes? }], // host last; [] when unknown
//     stats: { ctxSize, gpuLayers } | {}
//   }]
// }

const { fitProbe } = await getLoadedModelInfo({ modelId })
// { verdict, pools, models } for that one load
```

A custom plugin with a fitter must return the new per-model shape from `assessFit`.

**Remote RPC servers.** the RPC protocol moves from 112 to 116, and a client must match the server. Remote RPC servers need `@qvac/ggml-rpc-server` 0.9.1 or newer; a server on 0.9.0 or earlier is refused. Upgrade every remote RPC server together with this release.

```bash
npm install @qvac/ggml-rpc-server@^0.9.1
```

### `unloadModel` resolves with a result, and stale model handles throw

With caller sessions, unloading releases the caller's hold on a model and reports whether the model actually left memory. Code that typed the call as `Promise<void>`, or mocked `diffusion`, `ocr` or `upscale` results, needs the new members.

**Before:**

```typescript
const unload = (modelId: string): Promise<void> => unloadModel({ modelId })

const diffusionMock: typeof diffusion = () => ({ progressStream, outputs, stats })
```

**After:**

```typescript
const unload = async (modelId: string): Promise<void> => {
  await unloadModel({ modelId }) // resolves with UnloadModelResult { released, unloaded }
}

const diffusionMock: typeof diffusion = () => ({ requestId: 'r-1', progressStream, outputs, stats })
```

After `close()` or a worker crash, a call that names a `modelId` loaded on the stopped runtime throws `ModelHandleInvalidatedError` (50209). In 0.23 the SDK restarted the worker and returned its not-found error. Load the model again and use the new id.

### EmbeddingGemma-300M constants point at the Dense-layer models

`EMBEDDINGGEMMA_300M_F32` is removed. `EMBEDDINGGEMMA_300M_BF16`, `EMBEDDINGGEMMA_300M_Q4_0` and `EMBEDDINGGEMMA_300M_Q8_0` keep their names but now resolve to the Dense-layer model files. Embeddings from the updated constants differ from those of the old files, so re-ingest any RAG workspace that was built with an earlier EmbeddingGemma-300M constant.

**Before:**

```typescript
import { EMBEDDINGGEMMA_300M_F32 } from '@qvac/sdk'
```

**After:**

```typescript
import { EMBEDDINGGEMMA_300M_BF16 } from '@qvac/sdk'
```

### The MobileNet classifier loads from the registry

The classifier weights are no longer bundled with the addon. Name the model when you load it.

**Before:**

```typescript
const modelId = await loadModel({ modelType: 'ggml-classification' })
```

**After:**

```typescript
import { MOBILENETV3_3CLASS_V3_FP16 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: MOBILENETV3_3CLASS_V3_FP16,
  modelType: 'ggml-classification'
})
```

### Text and media reach the model in the order you wrote them

A user turn that mixed text and media used to be reordered: every image first, then the text joined together. The parts now reach the model in their original order, which changes the prompt of any turn that interleaves them.

**Before:** a turn with `[text A, image A, text B, image B]` reached the model as `[image A, image B, text A + text B]`.

**After:** the same turn reaches the model as `[text A, image A, text B, image B]`.

### Streaming timeouts are enforced

`rpcOptions.timeout` on a streaming call now applies to each chunk and throws `OperationTimeoutError`. In 0.23 it never fired on streams. A timeout on a unary call now also cancels the request on the worker. Raise or remove a timeout that was sized for the old behaviour.

### Python client

Every section above applies to Python as well, since it drives the same worker. These are specific to the client.

**`assess_model_fit` drops `execution` and `policy`.**

```python
# Before
result = await assess_model_fit(t, models=models, execution="concurrent", policy=policy)
result.models[0].verdict  # 'likely-fits' | 'likely-too-large' | 'unknown'

# After: execution= and policy= raise TypeError
result = await assess_model_fit(t, models=models)
result.verdict  # 'fits' | 'does-not-fit' | 'unknown'
result.pools
result.models[0].status
```

**`EmbedRequest` fields move under `.root`.** The keyword constructor is unchanged; `request.model_id` becomes `request.root.model_id`.

**Worker start.** The client needs Linux with glibc 2.34 or newer (not musl), macOS 13 or newer, or Windows. A worker that fails to start raises `WorkerStartupError`, and a rejected config raises `SetConfigFailedError`; `connect()` no longer raises `RuntimeError` or `asyncio.TimeoutError` for these. The start timeout follows `rpcInitTimeoutMs` and defaults to 60 seconds. `QVAC_BARE_PATH` takes `bare-sidecar`'s Bare.

**The MobileNet classifier needs a source.**

```python
from tetherto.qvac_sdk.models import MOBILENETV3_3CLASS_V3_FP16

model_id = await load_model(t, model_src=MOBILENETV3_3CLASS_V3_FP16, model_type="ggml-classification")
```

**Raw text-to-speech frames carry `pcm`.** `text_to_speech` and `text_to_speech_stream` still return samples in `buffer`. Code that reads raw frames gets an empty `buffer` and the samples as base64 16-bit PCM in `pcm`.

### Kotlin client

**Android.** `AndroidBareKitTransport.connect(context, assetName)` is now `connect(context)`; the second positional parameter is `homeDirectory`, so pass it by name. The app needs `compileSdk` 36 or newer and `ndk { abiFilters += "arm64-v8a" }`. The MobileNet weights are no longer packaged in the runtime: load `Models.MOBILENETV3_3CLASS_V3_FP16`.

**Desktop JVM.** `JvmBareRpcTransport` and its worker helpers are removed, and the published JVM zip no longer runs a worker. Build the experimental `:jvm-barekit` module and use `JvmBareKitTransport.connect()`.

**Generated request types.** `EmbedRequest` is a sealed type, and history content is a union:

```kotlin
// Before
EmbedRequest(modelId = "m", text = EmbedRequestText.Variant1("hi"), requestId = "embed-1")
CompletionStreamRequestHistoryItem(role = "user", content = "Hello")

// After
EmbedRequest.EmbedTextRequest(
    EmbedTextRequest(modelId = "m", text = EmbedTextRequestText.Variant1("hi"), requestId = "embed-1"),
)
CompletionStreamRequestHistoryItem(
    role = "user",
    content = CompletionStreamRequestHistoryItemContent.Variant1("Hello"),
)
```

The `QvacEmbeddings.embed(...)` and `QvacMessage` convenience APIs are unchanged.

**Model fit.** `AssessModelFitRequest` takes only `models`, the verdict values are `FITS`, `DOESNOTFIT` and `UNKNOWN`, and the result carries `pools` and, per model, `status`, `devices` and `stats`.

**Errors and dependencies.** The `QvacKnownException` subclasses for the removed error codes are gone; catch `QvacWorkerStartException`. The transitive `bare-rpc-kotlin` moves to v0.6.0 and its package is `to.holepunch.bare.rpc` (was `to.holepunch.barerpc`). An exhaustive `when` over `QvacCapability`, `ModelType`, `PluginId` or a generated request union needs a branch for the new values.

## New APIs

### Caller sessions, model leases and scoped cancellation

Several independent callers can now share one runtime without stepping on each other. `openSession()` returns a session with the same API as the top-level functions. Each session holds its own lease on the models it loads and can cancel only its own requests. A model leaves memory when its last lease is released.

```typescript
import { openSession, close } from '@qvac/sdk'

const a = openSession({ name: 'harness' })
const b = openSession({ name: 'skill-runner' })

const modelId = await a.loadModel({ modelSrc: QWEN3_600M_INST_Q4 })
await b.loadModel({ modelSrc: QWEN3_600M_INST_Q4 }) // same modelId, second lease

const run = a.completion({ modelId, history, stream: true })
await b.cancel({ requestId: run.requestId }) // cancelled: 0, run continues
await a.cancel({ requestId: run.requestId }) // cancels

await a.unloadModel({ modelId }) // { released: true, unloaded: false }, model stays for b
await a.close() // releases a's remaining leases
await close() // owner shutdown, ends b
```

More calls can be cancelled: `diffusion`, `classify`, `ocr`, `upscale`, `vla`, `invokePlugin`, `invokePluginStream` and every `VectorIndex` method now expose a `requestId`. `LoadedModelInfo` reports `leaseCount`. Session misuse has its own errors, among them `SessionNotOpenError`, `ModelLeasedError` and `OwnerOnlyError`.

### Multimodal and image embeddings

EmbeddingGemma 2 embeds text, images and audio into one space, and MegaLoc embeds images for place recognition. `embedBatch` returns one vector per input, and `embed({ modelId, input })` embeds a single input.

```typescript
import {
  embedBatch,
  loadModel,
  EMBEDDINGGEMMA_2_Q8_0,
  MMPROJ_EMBEDDINGGEMMA_2_Q8_0
} from '@qvac/sdk'

const modelId = await loadModel({
  modelType: 'llamacpp-embedding',
  modelSrc: EMBEDDINGGEMMA_2_Q8_0,
  modelConfig: { projectionModelSrc: MMPROJ_EMBEDDINGGEMMA_2_Q8_0 }
})

const { embedding } = await embedBatch({
  modelId,
  inputs: [
    'task: search result | query: an elephant',
    [{ media: { type: 'filePath', value: '/path/to/elephant.jpg' } }]
  ]
})
```

```typescript
// MegaLoc: one image, one vector
const megalocId = await loadModel({
  modelSrc: MEGALOC_F16,
  modelType: ModelType.ggmlImageEmbedding
})
const { embedding } = await embed({ modelId: megalocId, input: { image: jpegOrPngBytes } })
```

`embed({ text: string[] })` and `embed({ inputs })` still work but are deprecated in favour of `embedBatch`.

### Seeding a chat from an existing cache

A new conversation can start from the prompt cache of another one, so a long shared prefix such as a system prompt and tool list is evaluated once. Enable prefix sharing at load, prime a base cache, then name it with `seedFrom`.

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'llm',
  modelConfig: { cache_share_across_keys: true }
})

await completion({
  modelId,
  history: systemAndTools,
  stream: false,
  kvCache: 'base',
  prefill: true
}).final

completion({
  modelId,
  history: [...systemAndTools, { role: 'user', content: 'First question' }],
  stream: true,
  kvCache: 'chat-2',
  seedFrom: 'base'
})
```

### Counting tokens and limiting tool search

`calcTokens` returns how many tokens a history and tool list take on a loaded model, before you send it. Completion requests can also cap how many tool definitions one `tool_search` call loads.

```typescript
const tokens = await calcTokens({
  modelId,
  history: [{ role: 'user', content: 'Summarize this document.' }],
  tools
})

const run = completion({
  modelId,
  tools,
  toolSearch: { defaultLimit: 1, maxLimit: 2 },
  history,
  stream: true
})
```

### Ordered text and media content

History content can be a list of text and media parts.

```typescript
import { completion, type HistoryContentPart } from '@qvac/sdk'

const content: HistoryContentPart[] = [
  { type: 'text', text: 'Image A: ' },
  { type: 'media', path: '/images/a.jpg' },
  { type: 'text', text: '\nImage B: ' },
  { type: 'media', path: '/images/b.jpg' },
  { type: 'text', text: '\nWhich image is a newspaper?' }
]

completion({ modelId, history: [{ role: 'user', content }], stream: true })
```

### Transcription controls and metadata

Whisper exposes prompt, GPU and diarization controls at load, and its segments report language, no-speech probability, speaker turns and token timings.

```typescript
const modelId = await loadModel({
  modelSrc: './ggml-small.bin',
  modelType: 'whisper',
  modelConfig: {
    language: 'auto',
    token_timestamps: true,
    tdrz_enable: true,
    initial_prompt: 'QVAC',
    carry_initial_prompt: true,
    contextParams: { use_gpu: true, 'main-gpu': 'dedicated' }
  }
})

for (const segment of await transcribe({ modelId, audioChunk: 'meeting.wav', metadata: true })) {
  console.log(segment.language, segment.noSpeechProb, segment.speakerTurnNext, segment.tokens)
}
```

Parakeet gains backend selection, speaker attribution, an encoder prewarm at load, and an energy-based voice activity detector that can be tuned at load or per streaming session.

```typescript
const modelId = await loadModel({
  modelSrc: PARAKEET_UNIFIED_0_6B_Q8_0,
  modelType: 'parakeet-transcription',
  modelConfig: {
    backend: 'cpu',
    prewarm: true,
    streamingEnergyVad: true,
    speakerAttribution: { modelSrc: PARAKEET_SORTFORMER_4SPK_V2_1_Q8_0, padSegmentMs: 250 }
  }
})

for (const { speakerId, startMs, endMs, text } of await transcribe({
  modelId,
  audioChunk,
  metadata: true
})) {
  console.log(speakerId, startMs, endMs, text)
}
```

MOSS transcription accepts an explicit `backend` and reports encoder, prefill and decode timings with token counts. Voice activity events carry a `timestamp`. TranscribePsy-250M-EU (`PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0`) covers 25 European languages; set `language` to `'en'`, `'other'` or `'auto'`.

### Text-to-speech: chunked output and engine controls

`textToSpeech` results expose `chunkStream`, which yields `Int16Array` chunks as the engine produces them.

```typescript
const result = textToSpeech({ modelId, text })
for await (const chunk of result.chunkStream) {
  const sampleRate = await result.sampleRate
  play(chunk, sampleRate)
}
```

Every engine can name its backend (`backend: 'CUDA0'`) instead of asking for "the GPU". Chatterbox exposes sampling and prosody controls, Supertonic exposes chunk streaming, precision and external voices, Parler and the LavaSR enhancer can run on Core ML, CosyVoice3 takes a per-request `instruct` and returns `speechTokenIds` for replay, Audio8 can switch the cloned voice per request, and MOSS exposes token budgets and separate text and audio samplers. Stats report `firstAudioMs` and the engines' stage timings.

### Music generation: streamed and encoded output

`audioGen` results expose `chunkStream` next to the existing `audio` promise, and can return the run as an encoded file.

```typescript
const run = audioGen({ modelId, caption: 'ambient electronic music', outputFormat: 'flac' })

for await (const samples of run.chunkStream) player.write(samples)

const file = await run.encoded // undefined when no outputFormat was named
if (file) await writeFile(`track.${file.extension}`, file.data)
```

ACE-Step can name its pipeline backend and its language-model backend independently, MiniMax-Music3 can run through Core ML on macOS, and stats report `gpuFallbackReason` so a GPU fallback can be told apart from a slow run.

### Image generation

Qwen-Image-2.1-Turbo is supported, with `custom_sigmas` on the request. MOSS-Image renders from a JSON layout prompt and takes its text encoder's tokenizer through `tokenizerSrc`. FLUX.3 Image Klein is supported.

```typescript
const { outputs } = diffusion({
  modelId,
  prompt: 'A red ceramic teapot on a wooden table.',
  width: 512,
  height: 512,
  sampling_method: 'euler',
  cfg_scale: 1,
  custom_sigmas: [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0],
  seed: 42
})
```

### Downloads resume, and processes share the registry

Cancelling a registry download now pauses it: the blocks already fetched are kept and the next load resumes. `deleteCache({ modelSrc })` discards a paused or cached download.

```typescript
cancel({ requestId }) // pause: blocks kept, next load resumes
await deleteCache({ modelSrc: QWEN3_600M_INST_Q4.src })
```

Separate QVAC processes can share the model registry store. A registry query exposes a `requestId` so it can be cancelled, and rejects with `ModelRegistryBusyError` when another process holds the store for too long.

```typescript
import { modelRegistrySearch, cancel, ModelRegistryBusyError } from '@qvac/sdk'

const search = modelRegistrySearch({ addon: 'llm' })
stopButton.onclick = () => cancel({ requestId: search.requestId })

try {
  const models = await search
} catch (err) {
  if (err instanceof ModelRegistryBusyError) console.log(err.holder, err.waitedMs)
}
```

### Hardware: AMD NPU and integrated GPU memory

`device: 'npu'` runs an LLM on the AMD XDNA NPU, and completion stats report `backendDevice: 'npu'`. `getSystemResources` reports `dedicatedMemoryTotalBytes` and `dedicatedMemoryUsedBytes` per GPU, which for an integrated GPU is its carve-out of system memory.

```typescript
const modelId = await loadModel({
  modelSrc: QWEN3_5_0_8B_MULTIMODAL_Q4_K_M,
  modelType: 'llm',
  modelConfig: { device: 'npu' }
})
```

### Vector index calibration and staged search

```typescript
import { createVectorIndex, VectorIndexStorage } from '@qvac/sdk'

await using index = await createVectorIndex({ dim: 2048, storage: VectorIndexStorage.TURBOVEC_Q4 })
console.log(index.calibrated)
await index.setStagedSearch({ enabled: true })
```

The TurboVec maximum dimension is 16384, up from 1024.

### Bundling for more targets

`bundleSdk` and `qvac bundle sdk` take a `target` (`bare-sidecar`, `react-native`, `pear-runtime` or `bare-kit`) and a `language` (`javascript`, `python` or `kotlin`), so one command packages the worker for a desktop app, a phone app, a Pear app, a Python app or a Kotlin app.

```typescript
const result = await bundleSdk({ target: 'bare-sidecar', hosts })
// { target, hosts, language, entryPath, outputDir, bundlePath, plugins, addons, verification, ... }
```

### Python client

`Client.open_session()` brings caller sessions to Python. Pass `session.transport` wherever a function takes a transport.

```python
from tetherto.qvac_sdk import Client, cancel, completion, load_model, unload_model
from tetherto.qvac_sdk.models import QWEN3_600M_INST_Q4

async with Client() as client:
    harness = await client.open_session(name="harness")
    skill_runner = await client.open_session(name="skill-runner")

    model_id = await load_model(harness.transport, model_src=QWEN3_600M_INST_Q4)
    await load_model(skill_runner.transport, model_src=QWEN3_600M_INST_Q4)  # same id, second lease

    run = completion(
        harness.transport,
        model_id=model_id,
        history=[{"role": "user", "content": "Write a long essay about the history of Rome."}],
    )
    await cancel(skill_runner.transport, request_id=run.request_id)  # not its request: the run continues
    await cancel(harness.transport, request_id=run.request_id)  # cancels

    await unload_model(harness.transport, model_id)  # the model stays for skill_runner
    await skill_runner.close()
    await harness.close()
```

Also new:

- `completion(seed_from=...)` and `completion(tool_search={"default_limit": 1, "max_limit": 2})`.
- `calc_tokens` and `embed_batch` as generated stubs, and `EmbedRequest(inputs=[...])` for text and media parts.
- `delete_cache(model_src=...)` and `ModelRegistryBusyError`.
- History `content` as a list of `{"type": "text"}` and `{"type": "media"}` parts.
- Typed worker errors: `WorkerStartupError`, `WorkerCrashedError`, `WorkerShutdownError` and `SetConfigFailedError`.
- `Client(worker_path=...)` accepts a folder written by `qvac bundle sdk --language python`.
- Generated stubs always send their constant labels, so `HeartbeatRequest()` needs no `type=`.

### Kotlin client

`client.openSession()` brings caller sessions to Kotlin. A session has the same `models`, `completion`, `speech`, `vision`, `media` and `embeddings` accessors as the client.

```kotlin
val harness = client.openSession(name = "harness")
val skillRunner = client.openSession(name = "skill-runner")

val model = Models.QWEN3_600M_INST_Q4
val loaded = harness.models.load(source = model.src, modelType = model.engine, modelName = model.name)
val modelId = loaded.modelId ?: error(loaded.error ?: "loadModel failed")
skillRunner.models.load(source = model.src, modelType = model.engine, modelName = model.name) // second lease

val run = harness.completion.run(
    modelId = modelId,
    history = listOf(QvacMessage.user("Write a long essay about the history of Rome.")),
)
run.cancel()

val unloaded = harness.models.unload(modelId) // released = true, unloaded = false
skillRunner.close()
harness.close()
```

Also new:

- Ordered content with `QvacMessage.user(listOf(QvacContentPart.Text(...), QvacContentPart.Media(...)))`.
- `QvacCompletionOptions.seedFrom` and `toolSearch`, and `QvacTool.deferLoading` and `group` for deferred tools with `orchestrate()`.
- `calcTokens`, `embedBatch` and the multimodal `EmbedRequest` variants. Of the published Android profiles, only the all-in-one `qvac-sdk-android` carries the image-embedding plugin.
- `requestId` on media and vision runs.
- An experimental desktop JVM host, `JvmBareKitTransport`, built from the repository's `:jvm-barekit` module.
- About 100 runnable examples in `packages/sdk-kotlin/examples/`.

Each `sdk-v<version>` GitHub release carries one Maven repository zip per Android runtime profile plus the JVM client. Extract a zip and point a `maven { url = uri(...) }` repository at the folder.

## Bug Fixes

- **Completion output.** A model's stop reason is preserved, an open `<think>` block ends at a tool call, a reasoning-only answer is returned as content, and the framing newlines around reasoning and the answer are dropped.
- **Tools.** UTF-8 in tool callback results is preserved. `tool_search` loads only strong matches, and an exact tool name loads that tool alone.
- **Downloads.** Separate processes no longer corrupt or delete each other's model downloads, and `deleteCache` waits for a download the same process just cancelled. Sharded GGUF models load without a `tensors.txt` file.
- **Platforms.** Reranking runs on the CPU on Pixel phones, mobile bundles stay on Bare 1.36, and the `bare-fs` floor is raised so Windows can reopen on-disk stores.
- **Model fit.** Crash markers left by a fitter now expire.
- **Worker.** Close, bundle, verify and host-transport defects in the bare-stow worker are fixed, and the Electron Forge plugin supports Electron Forge 8.
- **Python client.** Generated methods send their default constant labels.

## Model Changes

### Added

- **Embeddings:** `EMBEDDINGGEMMA_2_Q8_0`, `MMPROJ_EMBEDDINGGEMMA_2_Q8_0`, `MEGALOC_F16`, `MEGALOC_MIXED`
- **LLM:** `GLM_5_3_FLASH_320B_A18B_MULTIMODAL_Q4_K_M_SHARD`, `MMPROJ_GLM_5_3_FLASH_320B_A18B_MULTIMODAL_BF16`, `QWEN3_5_9B_DFLASH_Q8_0` (a DFlash drafter for speculative decoding with Qwen3.5 9B)
- **Transcription:** `PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0`, `PARAKEET_MOSAIC_Q4_0_Q8_0`, `PARAKEET_MOSAIC_COMPACT_Q4_0_Q8_0_Q3_K_IQ3_S`, `PARAKEET_NEMOTRON_3_DIARIZATION_Q4_K`
- **Text-to-speech:** `TTS_LM_MULTILINGUAL_AUDIO8_Q4_0`
- **Music generation:** `AUDIOGEN_ACESTEP_V15_TURBO_BF16`, `AUDIOGEN_ACESTEP_V15_TURBO_F16`
- **Classification:** `MOBILENETV3_3CLASS_V3_FP16`

### Updated

- `EMBEDDINGGEMMA_300M_BF16`, `EMBEDDINGGEMMA_300M_Q4_0` and `EMBEDDINGGEMMA_300M_Q8_0` now resolve to the Dense-layer model files. Re-ingest RAG workspaces built with the earlier files.

### Removed

- `EMBEDDINGGEMMA_300M_F32`. Use `EMBEDDINGGEMMA_300M_BF16`.

## [0.23.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.23.0

QVAC SDK 0.23.0 sits on `@qvac/inference@0.23.0`. It adds reranking with `rerank()` and a `llamacpp-rerank` model type, speculative decoding, prompt priming with `prefill`, finer prompt-cache control, TranscribePsy transcription, and Qwen-Image-2.1 generation and reference editing. Native addons move onto fabric 0.24, which changes the RPC protocol to 112, and bundling moves to bare-pack 3. The model fit runs inside the worker on every platform, and completions now allow parallel tool calls by default. The Python client gains `assess_model_fit` and `model_fit_policy` wrappers and pins `bare-rpc` below 0.1.

It depends on `@qvac/inference` `^0.23.0`, and `tetherto-qvac-sdk` publishes at the same version.

## Breaking Changes

### Fabric 0.24 addon set

The SDK now ships the fabric 0.24 addon set. It installs these addons itself; an app that also pins any of them must move to the same floor:

| Package                     | 0.22.0 floor | 0.23.0 floor |
| --------------------------- | ------------ | ------------ |
| `@qvac/inference`           | `^0.22.0`    | `^0.23.0`    |
| `@qvac/asr-ggml`            | `^0.10.0`    | `^0.11.1`    |
| `@qvac/audiogen-ggml`       | `^0.8.0`     | `^0.9.0`     |
| `@qvac/bci-whispercpp`      | `^0.12.0`    | `^0.14.0`    |
| `@qvac/classification-ggml` | `^0.31.1`    | `^0.34.0`    |
| `@qvac/diffusion-cpp`       | `^0.30.0`    | `^0.31.0`    |
| `@qvac/embed-llamacpp`      | `^0.48.1`    | `^0.53.0`    |
| `@qvac/ggml-rpc-server`     | `^0.5.1`     | `^0.7.0`     |
| `@qvac/llm-llamacpp`        | `^0.61.1`    | `^0.65.0`    |
| `@qvac/ocr-ggml`            | `^0.29.1`    | `^0.31.0`    |
| `@qvac/translation-nmtcpp`  | `^0.21.1`    | `^0.23.0`    |
| `@qvac/tts-ggml`            | `^0.13.0`    | `^0.14.0`    |
| `@qvac/turbovec-ggml` (new) | none         | `^0.3.0`     |
| `@qvac/vla-ggml`            | `^0.32.2`    | `^0.34.0`    |

`@qvac/turbovec-ggml` now provides vector indexing, which moved out of `@qvac/embed-llamacpp`. Fresh installs currently resolve `@qvac/llm-llamacpp` 0.65.1, `@qvac/embed-llamacpp` 0.53.1 and `@qvac/ggml-rpc-server` 0.7.1, patches within these floors that run Fabric 0.25 with the same RPC protocol 112. The fabric-based addons at these floors declare their optional mobile peers `@qvac/fabric-ios` and `@qvac/fabric-android-arm64` at `^0.24.0`, and the current 0.65.1 and 0.53.1 patches declare `^0.25.0`, so a mobile app that pins those packages must move them to match the addon versions it resolves.

RPC discovery now accepts only servers on protocol `112.0.x`; protocol 111 servers are no longer returned. Upgrade every remote RPC server together with the SDK.

**Before:**

```sh
npm install @qvac/ggml-rpc-server@^0.5.1 # protocol 111
```

**After:**

```sh
npm install @qvac/ggml-rpc-server@^0.7.0 # protocol 112
```

### Bundling with bare-pack 3

The SDK's bundler dependency moves from `bare-pack` `^2.0.1` to `^3.0.2`. `qvac bundle sdk`, the Expo plugin and the Electron Forge plugin run the bare-pack the SDK installs, with the same flags as before. A build that runs bare-pack 2 itself against SDK bundles, or pins it next to the SDK, should move to bare-pack 3.

**Before:**

```json
{ "dependencies": { "bare-pack": "^2.0.1" } }
```

**After:**

```json
{ "dependencies": { "bare-pack": "^3.0.2" } }
```

### An explicit BCI `backendsDir` is scanned as given

With `@qvac/bci-whispercpp` `^0.14.0`, an explicit `backendsDir` is the directory scanned for the ggml backend modules on Android and Linux; the addon no longer appends `<host>/<module name>`. Without `backendsDir`, it scans the directory next to the loaded addon module, so loads that do not set it are unaffected.

**Before:**

```typescript
await loadModel({
  modelType: 'bci-whispercpp-transcription',
  modelSrc,
  modelConfig: { backendsDir: '/path/to/prebuilds' } // scanned /path/to/prebuilds/<host>/<module name>
})
```

**After:**

```typescript
await loadModel({
  modelType: 'bci-whispercpp-transcription',
  modelSrc,
  modelConfig: { backendsDir: '/path/to/prebuilds/<host>/<module name>' } // scanned as given
})
```

### Rank pooling is gone from embedding configs

`pooling: 'rank'` never produced valid embeddings, and the embedding addon now refuses it. It fails validation with `REQUEST_VALIDATION_FAILED` (50010) in `loadModel()` and in `qvac.config` `deviceDefaults`. Use `'none'`, `'mean'`, `'cls'` or `'last'`, and load reranker models with the new `llamacpp-rerank` model type.

**Before:**

```typescript
await loadModel({ modelSrc: MODEL, modelType: 'embeddings', modelConfig: { pooling: 'rank' } })
```

**After:**

```typescript
await loadModel({ modelSrc: MODEL, modelType: 'embeddings', modelConfig: { pooling: 'mean' } })
```

### The model fit runs inside the worker

The engine fitter now runs in the SDK's Bare worker on every platform, so there is no separate fit process to bundle or locate. A fitter that crashes takes the worker down with it; restart the worker and reload the models it held. The next fit of the same request runs again; if that one does not finish either, later fits skip the fitter and answer `crashed` for 7 days. A fitter that hangs still answers `unknown` with reason `timeout` after 30 seconds, while its native work keeps running in the worker until it returns. Cancelling `loadModel` answers at once and stops the load before the model loads. `fitProbe.reason` no longer reports `unsupported-platform`, `spawn-failed` or `invalid-response`; without a fitter result it is `cancelled`, `crashed`, `invocation-error` or `timeout`.

**Before:**

```typescript
await loadModel({ modelSrc, modelFitPolicy: 'log' })
// Desktop: a crashing fitter killed only its child process; the load continued.
```

**After:**

```typescript
await loadModel({ modelSrc, modelFitPolicy: 'log' })
// A crashing fitter takes down the worker; restart it and reload its models.
```

### Parallel tool calls are on by default

`completion()` and `batchCompletion()` on llama.cpp models now default `generationParams.parallel_tool_calls` to `true`, matching `qvac serve`, so a response with tools may carry several tool calls. Set it to `false` to keep one.

**Before:**

```typescript
const run = completion({ modelId, history, tools })
// final.toolCalls: at most one call
```

**After:**

```typescript
const single = completion({
  modelId,
  history,
  tools,
  generationParams: { parallel_tool_calls: false }
})
// final.toolCalls: at most one call; leave it unset to allow several
```

### `executeToolSearch` no longer repeats loaded schemas

Tools loaded by `tool_search` are now declared in the prompt's tools block, which is where the model looks for callable tools. The parsed `executeToolSearch` result therefore no longer carries a top-level `tools` array; read `tool_search.loaded` and look the tools up in your own inventory. After a load, `tool_choice` passes through unchanged and the tool grammar stays on. A deferred tool whose name clashes with another tool once characters outside `A-Z a-z 0-9 -` fold to `-` is no longer offered by the search, so give tools distinct names. A saved result that still has a `tools` array still loads its tools.

**Before:**

```typescript
JSON.parse(executeToolSearch(tools, { query: 'issue' }, []))
// { tool_search: { query, loaded, already_loaded }, tools: [{ ...schema }] }
```

**After:**

```typescript
JSON.parse(executeToolSearch(tools, { query: 'issue' }, []))
// { tool_search: { query, loaded, already_loaded } }
```

### A missing registry model has its own error

`modelRegistryGetModel()` now throws `ModelRegistryModelNotFoundError` (`QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND`, code 53951) when the registry has no model at the given source and path. Query failures still throw `ModelRegistryQueryFailedError` (53950). The new class does not extend the old one, so code that caught not-found through `ModelRegistryQueryFailedError` or code 53950 must handle the new class too.

**Before:**

```typescript
try {
  await modelRegistryGetModel('org/missing.gguf', 'hf')
} catch (err) {
  if (err instanceof ModelRegistryQueryFailedError) handleMissing()
}
```

**After:**

```typescript
import { modelRegistryGetModel, ModelRegistryModelNotFoundError } from '@qvac/sdk'

try {
  await modelRegistryGetModel('org/missing.gguf', 'hf')
} catch (err) {
  if (err instanceof ModelRegistryModelNotFoundError)
    handleMissing(err.registrySource, err.registryPath)
}
```

### One image or video generation at a time per model

Image and video generation now admit one active request per model. A `diffusion()` or `video()` call on a model that already has a generation running is rejected immediately with `RequestRejectedByPolicyError` rather than queued. Wait for the running generation, or cancel it, before starting the next one on the same model.

**Before:**

```typescript
const a = diffusion({ modelId, prompt: 'a lighthouse at dusk' })
const b = diffusion({ modelId, prompt: 'a harbour at dawn' })
await Promise.all([a.outputs, b.outputs])
```

**After:**

```typescript
const first = await diffusion({ modelId, prompt: 'a lighthouse at dusk' }).outputs
const second = await diffusion({ modelId, prompt: 'a harbour at dawn' }).outputs
```

### Python client

#### `assess_model_fit` is now the keyword wrapper

`tetherto.qvac_sdk.assess_model_fit` is now `assess_model_fit(transport, *, models, execution=None, policy=None)`, mirroring JS `assessModelFit`, so passing a request object positionally fails. Each candidate is a dict of `load_model`'s snake_case arguments (`model_src`, `model_type`, `model_config`, `transcription_workload`, `tts_workload`); any other key, including camelCase `modelSrc`, raises `RequestValidationError`, and a missing `model_type` is inferred from the source. The raw generated stub is still available as `tetherto.qvac_sdk.methods.assess_model_fit`.

**Before:**

```python
request = AssessModelFitRequest.model_validate({"type": "assessModelFit", "models": [...]})
result = await assess_model_fit(t, request)
```

**After:**

```python
result = await assess_model_fit(t, models=[{"model_src": QWEN3_600M_INST_Q4}])

# The raw stub is still available:
from tetherto.qvac_sdk.methods import assess_model_fit as assess_model_fit_stub
```

#### `pooling: "rank"` is rejected

The Python client validates embedding configs before sending them, so `pooling: "rank"` raises `RequestValidationError` without reaching the worker. Use `"none"`, `"mean"`, `"cls"` or `"last"`, and load rerankers with `model_type="llamacpp-rerank"`.

**Before:**

```python
await load_model(t, model_src=MODEL, model_type="llamacpp-embedding", model_config={"pooling": "rank"})
```

**After:**

```python
await load_model(t, model_src=MODEL, model_type="llamacpp-embedding", model_config={"pooling": "mean"})
```

#### `parallel_tool_calls` defaults to true

The worker applies the new default, so Python completions with tools may also return several tool calls. Opt out per call with `generation_params`.

**Before:**

```python
run = completion(t, model_id=model_id, history=history, tools=tools)
# (await run.final).tool_calls: at most one call
```

**After:**

```python
run = completion(
    t,
    model_id=model_id,
    history=history,
    tools=tools,
    generation_params={"parallel_tool_calls": False},
)
# (await run.final).tool_calls: at most one call
```

## New APIs

### Reranking

The new `llamacpp-rerank` model type runs reranker GGUFs, and `rerank()` scores documents against a query. It returns one raw score per document in input order, so compare scores within one model only. The model registry has no reranker yet: supply your own reranker GGUF as a path or URL. Each model runs one rerank at a time and queues up to 64 calls, and the returned promise carries a `requestId` for `cancel()`. The worker plugin is `@qvac/sdk/llamacpp-rerank/plugin` (`PLUGIN_RERANK`, part of `SDK_DEFAULT_PLUGINS`). The types `RerankParams`, `RerankScores` and `RerankConfig` are exported, as are `llamacppRerankConfigSchema` and `LlamacppRerankConfig` from `@qvac/sdk/schemas`. `qvac serve` has no rerank route yet.

```typescript
import { loadModel, rerank, unloadModel } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc: '/models/reranker.gguf', modelType: 'llamacpp-rerank' })
const scores = await rerank({
  modelId,
  query: 'What is the capital of France?',
  documents: ['Paris is the capital of France.', 'Plants convert sunlight into energy.']
})
await unloadModel({ modelId })
```

An app that lists its plugins in `qvac.config` adds the rerank plugin:

```json
{ "plugins": ["@qvac/sdk/llamacpp-rerank/plugin"] }
```

### Speculative decoding

LLM loads can draft tokens with the model's own multi-token-prediction head, an external MTP head, or a DFlash draft model, and the model verifies every draft, so output keeps the distribution of plain decoding. The keys are `spec_type`, `spec_draft_n_max`, `spec_draft_n_min`, `spec_draft_p_min` and `draftModelSrc`, and completion stats report `draftTokens` and `draftAcceptedTokens`. The catalog adds MTP heads and DFlash draft models to pair with Qwen models.

```typescript
const modelId = await loadModel({
  modelSrc: QWEN3_5_4B_MULTIMODAL_Q4_K_M,
  modelType: 'llm',
  modelConfig: {
    spec_type: 'draft-dflash',
    draftModelSrc: QWEN3_5_4B_DFLASH_Q8_0,
    spec_draft_n_max: 15
  }
})

const { stats } = await completion({ modelId, history }).final
console.log(stats?.draftTokens, stats?.draftAcceptedTokens)
```

### Priming a prompt with `prefill`

`prefill: true` evaluates the system prompt, history and tools into the KV cache without generating an answer, so the real question only processes its own tokens. It needs an enabled `kvCache` and cannot be combined with a forced `tool_choice`. Await `final` before sending the question.

```typescript
await completion({ modelId, history, tools, kvCache: 'chat', prefill: true }).final

const answer = await completion({
  modelId,
  history: [...history, { role: 'user', content: 'What is the weather in Lugano?' }],
  tools,
  kvCache: 'chat'
}).final
```

### Prompt-cache checkpoints and RAM cache

LLM loads control how hybrid, recurrent and sliding-window models keep prompt-cache checkpoints, and how much host RAM holds conversations the model has switched away from: `cache_checkpoints`, `cache_checkpoints_max_bytes`, `cache_checkpoint_storage` (`'memory'` or `'disk'`), `cache_checkpoint_dir` and `cache_ram_mib`. Unset keys keep the addon defaults.

```typescript
await loadModel({
  modelSrc: QWEN3_5_0_8B_MULTIMODAL_Q8_0,
  modelConfig: {
    cache_checkpoints: 2,
    cache_checkpoint_storage: 'disk',
    cache_checkpoint_dir: appCacheDir,
    cache_ram_mib: 1024
  }
})
```

### TranscribePsy transcription

Parakeet loads can run TranscribePsy, with a Core ML distribution that runs the encoder and decoder on the Neural Engine on macOS and iOS. Elsewhere the Core ML constant is refused before download and the error names the GGUF constant to use. `longFormWindowFrames` and `longFormContextFrames` (80 ms encoder frames) control how long recordings are split into overlapping windows.

```typescript
import { loadModel, transcribe, PARAKEET_TRANSCRIBEPSY_250M_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
  modelType: 'parakeet-transcription',
  modelConfig: { longFormWindowFrames: 375, longFormContextFrames: 47 }
})
const text = await transcribe({ modelId, audioChunk: 'session.wav' })
```

### Qwen-Image-2.1 generation and reference editing

Diffusion loads accept `projectionModelSrc`, the vision projector for the LLM encoder, which Qwen-Image-2.1 reference editing requires alongside `llmModelSrc`. `init_images` takes ordered reference images for models that support reference editing, including FLUX.2 and Qwen-Image-2.1. Qwen-Image-2.1 needs width and height in multiples of 32, and the registry has no Qwen-Image-2.1 constants, so load the files from your own paths.

```typescript
const modelId = await loadModel({
  modelSrc: '/models/qwen_image_2.1-Q4_K.gguf',
  modelType: 'sdcpp-generation',
  modelConfig: {
    llmModelSrc: '/models/Qwen3VL-8B-Instruct-Q4_K_M.gguf',
    projectionModelSrc: '/models/mmproj-Qwen3VL-8B-Instruct-F16.gguf',
    vaeModelSrc: '/models/qwen_image_2.1_vae_bf16.safetensors'
  }
})

const { outputs } = diffusion({
  modelId,
  prompt: 'Place the two referenced people together in one office.',
  init_images: [refA, refB],
  width: 512,
  height: 512
})
```

### CPU polling controls

Completion, embedding, decision and rerank configs accept `poll` and `pollBatch`, integers from 0 to 100. The llama.cpp addons now default to sleeping CPU workers, so GPU inference no longer busy-spins CPU threads; raise the values to trade CPU for lower wake latency.

These addon versions also change how CPU threads are split. `threads-batch` now applies only to steps that process several tokens (prompt processing, parallel decoding and speculative verification), and single-sequence generation uses `threads`. `cpu-mask` always applies to generation, and `cpu-mask-batch` inherits it when the batch thread count is unset. A config that set only `threads-batch` to size generation should set `threads` as well.

```typescript
await loadModel({
  modelSrc: '/path/to/model.gguf',
  modelType: 'llamacpp-completion',
  modelConfig: { poll: 50, pollBatch: 0 }
})
```

### Closing a log stream

`loggingStream()` takes a `signal`. Aborting it ends the stream without an error, and the worker releases the subscription at once, even for a model that logs nothing more. `subscribeServerLogs()`'s `unsubscribe()` and `unloadModel()` release their subscriptions the same way. Other operations still stop with `cancel`.

```typescript
import { loggingStream } from '@qvac/sdk'

const controller = new AbortController()
for await (const log of loggingStream({ id: modelId }, { signal: controller.signal })) {
  console.log(log.message)
}

// elsewhere
controller.abort()
```

### Memory fit for ESRGAN and ABot-World

The diffusion fitter now assesses ESRGAN upscalers and ABot-World loads. `world.fitSteps` (default 100) sets the walk length the fit covers; it does not limit generation or retained history.

```typescript
await loadModel({
  modelSrc: ABOT_WORLD_0_5B_Q8_0,
  modelConfig: {
    mode: 'world',
    taehvModelSrc: ABOT_WORLD_0_5B_LF_TAEHV_VAE,
    sceneSrc: '/path/to/scene.safetensors',
    world: { fitSteps: 200 }
  }
})
```

### Python client

`assess_model_fit` now takes the same candidates as `load_model`, and `load_model` takes `model_fit_policy` (`"log"`, `"refuse"` or `"off"`) for a single load.

```python
from tetherto.qvac_sdk import assess_model_fit, load_model
from tetherto.qvac_sdk.models import GPT_OSS_20B_INST_Q4_K_M, QWEN3_600M_INST_Q4

result = await assess_model_fit(
    t,
    models=[{"model_src": QWEN3_600M_INST_Q4}, {"model_src": GPT_OSS_20B_INST_Q4_K_M}],
    execution="concurrent",
)
model_id = await load_model(t, model_src=QWEN3_600M_INST_Q4, model_fit_policy="refuse")
```

Reranking is available only as the generated raw stub `rerank(transport, RerankRequest)`; there is no ergonomic wrapper yet. `RerankRequest` and `RerankResponse` are exported, and `load_model` accepts `model_type="llamacpp-rerank"`. Set `type="rerank"` on the request, as with the other generated requests.

```python
from tetherto.qvac_sdk import RerankRequest, load_model, rerank

model_id = await load_model(t, model_src="/models/reranker.gguf", model_type="llamacpp-rerank")
response = await rerank(
    t,
    RerankRequest(
        type="rerank",
        model_id=model_id,
        query="What is the capital of France?",
        documents=["Paris is the capital of France.", "Plants convert sunlight into energy."],
    ),
)
print(response.scores)
```

`completion()` and `completion_orchestrate()` take `prefill`, with the same rules as JS.

```python
from tetherto.qvac_sdk import completion

await completion(
    t, model_id=model_id, history=history, tools=tools, kv_cache="chat", prefill=True
).final
```

`model_registry_get_model()` raises `ModelRegistryModelNotFoundError` (code 53951, with `registry_source` and `registry_path`) when the registry has no such model.

```python
from tetherto.qvac_sdk import ModelRegistryModelNotFoundError, model_registry_get_model

try:
    await model_registry_get_model(t, "org/missing.gguf", "hf")
except ModelRegistryModelNotFoundError as error:
    print(error.registry_source, error.registry_path)
```

`load_model(model_config=...)` accepts the same new keys as JS: the prompt-cache keys, the speculative-decoding keys, `poll` and `pollBatch`, the TranscribePsy long-form keys, `projectionModelSrc` and `world.fitSteps`. Model constants are accepted wherever a config takes a model source.

```python
model_id = await load_model(
    t,
    model_src=QWEN3_5_4B_MULTIMODAL_Q4_K_M,
    model_type="llamacpp-completion",
    model_config={"spec_type": "draft-dflash", "draftModelSrc": QWEN3_5_4B_DFLASH_Q8_0},
)
```

## Features

The tool-call dialect is now detected from the model name first, then from the GGUF `general.architecture`, then falls back to `hermes`. A fine-tune whose name matches no known pattern gets the dialect of its architecture, so its tool calls parse; KAT-Coder-V2.5-Dev (`MOE_35B_INST_*`) moves from `hermes` to `qwen35`. The dialect is resolved once at load, `getLoadedModelInfo().toolDialect` reports it, and an explicit `toolDialect` still overrides it.

Vector indexing runs on the standalone `@qvac/turbovec-ggml` addon, which the worker loads only when an index is created or loaded, so applications that never index do not load it.

## Bug Fixes

`TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0` no longer needs its companion files staged by hand. It now resolves a complete companion set (Q4 LLM, Q4 flow and F16 HiFT weights, plus the shared tokenizer and English voice), downloading 0.985 GiB instead of the 2.230 GiB of the Q8 set, which is unchanged.

On Linux and other Unix systems, the Node client now creates its worker socket inside a fresh owner-only (0700) temp directory, so another local user can no longer connect to it before the worker does, whatever the umask. The directory is removed with the socket on every shutdown path. Windows keeps its named pipe.

Loading a cached model again no longer rehashes every artifact. A digest is reused while the file's path, device, inode, size and timestamps are unchanged, and changed or replaced files are hashed again.

Decoding audio input for transcription and audio generation no longer keeps a full copy of the decoded PCM in the decoder's response.

After `tool_search` loads a deferred tool, small models such as Qwen3.5 0.8B and 4B now call the loaded tool instead of searching again, because the tool is declared in the tools block.

The Expo config plugins no longer check whether `build.gradle` or `expo-device-info.js` exists before rewriting it, which removes a file-system race; the files they write are unchanged.

### Python client

`tetherto-qvac-sdk` 0.23.0 pins `bare-rpc>=0.0.1,<0.1`. `bare-rpc` 0.1.0, released on PyPI on 2026-10-28, removed `RPC(send=...)`, so a fresh install of `tetherto-qvac-sdk` 0.22.0, which required `bare-rpc>=0.0.1`, fails on connect with `TypeError: RPC.__init__() got an unexpected keyword argument 'send'`. Upgrade to 0.23.0, or on 0.22.0 install `bare-rpc<0.1` yourself.

## Model Changes

### Added

Speculative-decoding draft models:

```
QWEN3_5_0_8B_MTP_Q4_K_M
QWEN3_5_2B_MTP_Q4_K_M
QWEN3_5_4B_MTP_Q4_K_M
QWEN3_5_9B_MTP_Q4_K_M
QWEN3_5_4B_DFLASH_Q8_0
QWEN3_8_27B_DFLASH2_Q8_0
QWEN3_8_FLASH_NEXT_177B_DFLASH2_Q8_0
```

Speech recognition (TranscribePsy):

```
PARAKEET_TRANSCRIBEPSY_250M_Q8_0
PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0
```

### Updated

```
TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0
```

No model constants were removed. The Python catalog carries the same constants.

## [0.22.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.22.0

QVAC SDK 0.22.0 sits on `@qvac/inference@0.22.0`. `assessModelFit` now asks each engine's fitter instead of a shared coefficient table, a load can set `modelFitPolicy` for itself, and completions can issue parallel tool calls with nested JSON Schema still intact. MiniMax-H3 can start a video from a still, `decide()` answers typed Laya questions, and the catalog adds MOSS speech, Laya decisions, and Nemotron diarization. Native addons move onto fabric 0.22. Bundling needs Node `^22.21.0 || >=24.9.0`.

The committed range is `^0.22.0`. `tetherto-qvac-sdk` publishes at the same version.

## Breaking Changes

### Node version for `qvac bundle` / bare-pack

bare-pack needs Node `^22.21.0 || >=24.9.0`. Earlier 22.x (including 22.20.0) crashes the lexer. `qvac doctor` and `qvac bundle sdk` refuse those versions instead of native-crashing.

**Before:**

```json
"engines": { "node": ">=18.0.0" }
```

**After:**

```json
"engines": { "node": "^22.21.0 || >=24.9.0" }
```

### `assessModelFit` uses engine fitters

Every candidate is assessed by the engine that would run it. The `'calibration'` evidence class is gone, and so is `estimate` on the result and on each model. Under `'computed-only'`, `floorBytes` is the bound. A candidate the engine itself calls a fit can still come back `likely-too-large`: the `interactive-v1` reserve applies on top of the engine's own headroom.

**Before:**

```typescript
const result = await assessModelFit({ models })
result.evidence // 'calibration' | 'computed-only' | 'native-fit'
result.estimate // { lowerBoundBytes, upperBoundBytes }
result.models[0].estimate // same
```

**After:**

```typescript
const result = await assessModelFit({ models })
result.evidence // 'computed-only' | 'native-fit'
result.floorBytes // bound under 'computed-only'
```

### Per-load `modelFitPolicy`

Skipping the fit probe was process-wide (`QVAC_ADVISORY_MODEL_FIT=0`) and also disabled the engine verdict for `assessModelFit`. The probe is now per load. `'log'` (default) still runs it and never blocks. `'off'` skips it for that load only. `'refuse'` fails a load the engine projects will not fit.

**Before:**

```typescript
// Skipping the fit probe was process-wide, and also disabled the engine
// verdict for assessModelFit.
QVAC_ADVISORY_MODEL_FIT = 0
```

**After:**

```typescript
import { loadModel } from '@qvac/sdk'

await loadModel({ modelSrc, modelType, modelFitPolicy: 'off' })
```

```json
{ "modelFitPolicy": "off" }
```

```typescript
await loadModel({
  modelSrc: GPT_OSS_20B_INST_Q4_K_M,
  modelConfig: { ctx_size: 131072, 'cache-type-k': 'f32', 'cache-type-v': 'f32' },
  modelFitPolicy: 'refuse'
})
```

```json
{
  "serve": {
    "models": {
      "big": { "model": "GPT_OSS_20B_INST_Q4_K_M", "modelFitPolicy": "refuse" }
    }
  }
}
```

### Catalog constant names

`PARAKEET_TDT_MODEL` is no longer a first-class catalog export. Load the GGUF constant instead.

**Before:**

```typescript
import { PARAKEET_TDT_MODEL } from '@qvac/sdk'
```

**After:**

```typescript
import { loadModel, PARAKEET_TDT_0_6B_V3_F16 } from '@qvac/sdk'

await loadModel({ modelSrc: PARAKEET_TDT_0_6B_V3_F16 })
```

### Split addons resolve `#host-addon` from the consumer manifest

bare-link resolves `DT_NEEDED` replacements only from a package's own dependencies, so fabric platform packages must be declared on the native addon consumer (`llm-llamacpp`, `embed-llamacpp`, and the other engine addons), not on application manifests. `require('@qvac/fabric/backends')` is removed. A source-built fabric no longer serves its own `prebuilds/<host>`; run `npm run link:platform` to expose the build as `node_modules/@qvac/fabric-<suffix>`. `bundle` and `verify` accept both the previous and the current split-addon layouts.

Native consumers stop passing `SUBDIR` into `qvac_addon_finalize` and load backends through fabric:

**Before:**

```cmake
qvac_addon_finalize(${addon} SUBDIR "${BACKENDS_SUBDIR_VALUE}")
```

```cpp
ggml_backend_load_all();
```

**After:**

```cmake
qvac_addon_finalize(${addon})
```

```cpp
#include <qvac-fabric.h>
qvac_fabric_load_backends();
```

### Cached turns send the full conversation

Named KV-cache completions send the whole history every turn. `generationParams.remove_thinking_from_context` is gone. A changed tool set on a named key reuses the same cache file, trimmed where it differs. A deleted attachment now fails later cached turns, as it does uncached. `stats.promptTokens` on a cached turn counts only the tokens processed that turn; reused cache tokens are excluded.

**Before:**

```typescript
completion({
  modelId,
  history,
  kvCache: 'chat',
  generationParams: { remove_thinking_from_context: true }
})
```

**After:**

```typescript
completion({ modelId, history, kvCache: 'chat' })
```

### Mobile addons need bare-link 4

Mobile hosts that link split addons need `react-native-bare-kit` `^0.16.0`.

**Before:**

```json
{
  "dependencies": {
    "react-native-bare-kit": "^0.15.5"
  }
}
```

**After:**

```json
{
  "dependencies": {
    "react-native-bare-kit": "^0.16.0"
  }
}
```

### GPU backend selection on generated VLA configs

Generated Kotlin VLA load configs take a backend name string instead of the `LoadModelSrcRequestGgmlVlaModelConfigBackend` enum.

**Before:**

```kotlin
LoadModelSrcRequestGgmlVlaModelConfig(
    backend = LoadModelSrcRequestGgmlVlaModelConfigBackend.CPU
)
```

**After:**

```kotlin
LoadModelSrcRequestGgmlVlaModelConfig(backend = "cpu")
```

### Fabric 0.22 addon set

This cut ships the fabric 0.22 addon set. `@qvac/ggml-rpc-server` moves from `^0.1.2` (0.21.1) to `^0.5.1`.

## New APIs

### Python client

`tetherto-qvac-sdk` now validates `load_model` the same way the JS client does. An addon that ships its own weights still sends the empty-string `model_src` the wire union requires. A `model_config` key the model type does not define is refused with `REQUEST_VALIDATION_FAILED` instead of being dropped.

```python
from tetherto.qvac_sdk import load_model
from tetherto.qvac_sdk.errors import RequestValidationError

model_id = await load_model(transport, model_type="classification-ggml", model_config={})

try:
    await load_model(
        transport,
        model_src=OCR_LATIN,
        model_type="ggml-ocr",
        model_config={"detectorModelSrc": OCR_CRAFT, "nope": 1},
    )
except RequestValidationError as error:
    print(error.code, error)
```

### Model fit

Where the engine reports a placement, `assessModelFit` now carries `projection.devices`: one row per device with `name`, `totalBytes`, `freeBytes`, `weightsBytes`, `contextBytes`, and `computeBytes`.

```typescript
import { assessModelFit } from '@qvac/sdk'

const result = await assessModelFit({ models: [load] })
// projection.devices is present where the engine reports a placement per device
// [{ name: 'MTL0', totalBytes, freeBytes, weightsBytes, contextBytes, computeBytes }]
```

OCR and translation loads go through their engine fitters, so a result can be `'native-fit'` instead of a computed floor.

```typescript
const result = await assessModelFit({
  models: [
    {
      modelSrc: OCR_LATIN,
      modelType: 'ggml-ocr',
      modelConfig: { langList: ['en'], detectorModelSrc: OCR_CRAFT }
    }
  ]
})
// result.evidence === 'native-fit'
```

The resolved load, including LavaSR stage paths on TTS, is what the fitter sees. Diffusion video loads are projected instead of refused.

### OCR GPU selection

OCR loads can pick a ggml backend and, on multi-GPU hosts, a dedicated or integrated device.

```typescript
import { loadModel } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: OCR_LATIN,
  modelType: 'ggml-ocr',
  modelConfig: { langList: ['en'], backendDevice: 'vulkan', mainGpu: 'dedicated' }
})
```

### PCM-only bundles

decoder-audio 0.8.0 lets a bundle omit FFmpeg when the app only streams PCM. Set `includeAudioDecoder` to `false` in config.

```json
{
  "plugins": ["@qvac/sdk/whispercpp-transcription/plugin"],
  "includeAudioDecoder": false
}
```

### Parallel tool calls

llama.cpp completions can return more than one tool call in a single response. Unset or `false` keeps one.

```typescript
await completion({
  modelId,
  history,
  tools,
  generationParams: { parallel_tool_calls: true }
})
```

Nested JSON Schema on tool parameters is kept, including arrays of objects and union types.

```typescript
await completion({
  modelId,
  history,
  tools: [
    {
      type: 'function',
      name: 'plan_trip',
      description: 'Plan a trip',
      parameters: {
        type: 'object',
        properties: {
          stops: {
            type: 'array',
            items: { type: 'object', properties: { name: { type: 'string' } } }
          },
          budget: { type: ['number', 'null'] }
        },
        required: ['stops']
      }
    }
  ]
})
```

Past tool calls can be replayed as structured history: an assistant message with `toolCalls`, then a `tool` message with `toolCallId` and `toolName`.

```typescript
await completion({
  modelId,
  history: [
    { role: 'user', content: 'Weather in Paris?' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Paris' } }]
    },
    { role: 'tool', content: '18C', toolCallId: 'call_1', toolName: 'get_weather' }
  ],
  tools
})
```

### MiniMax-H3 image-to-video

`video()` accepts `mode: 'img2vid'` with a first-frame `init_image`.

```typescript
const firstFrame = fs.readFileSync('first-frame.png')
const { outputs } = video({
  modelId,
  mode: 'img2vid',
  prompt: 'A sailboat glides across a calm bay.',
  init_image: firstFrame,
  width: 864,
  height: 480,
  video_frames: 22,
  fps: 24,
  cfg_scale: 1
})
```

### Vision image size cap

LLM vision loads accept `'image-max-megapixels'` in `modelConfig`. Larger images are rejected from the header before decode. Default 50.

```typescript
await loadModel({
  modelSrc: SMOLVLM2_500M_MULTIMODAL_Q8_0,
  modelConfig: {
    projectionModelSrc: MMPROJ_SMOLVLM2_500M_MULTIMODAL_Q8_0,
    'image-max-megapixels': 100
  }
})
```

### Typed decisions

`decide()` answers typed questions (choice, score, or noul) about one state or a batch of states on a `llamacpp-decision` load. `qvac serve` can expose that as System One HTTP.

```typescript
import { decide, loadModel, LAYA_MULTILINGUAL_322M_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: LAYA_MULTILINGUAL_322M_Q8_0,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'cpu' }
})
const result = await decide({
  modelId,
  state: 'Please refund my duplicate payment.',
  questions: { refund: { type: 'noul', instructions: 'A refund is requested.' } }
})
```

### MOSS ASR and Nemotron diarization

MOSS transcribe loads take `transcriptionWorkload` on `assessModelFit` (`audioSeconds`, optional `hotwords`) and can return speaker labels. Nemotron Sortformer diarization on a parakeet load returns overlapping `speakerSegments` with millisecond timestamps.

```typescript
import { loadModel, transcribe, assessModelFit, MOSS_TRANSCRIBE_DIARIZE_Q8_0 } from '@qvac/sdk'

await assessModelFit({
  models: [
    {
      modelSrc: MOSS_TRANSCRIBE_DIARIZE_Q8_0,
      transcriptionWorkload: { audioSeconds: 300, hotwords: ['Erin'] }
    }
  ]
})

const moss = await loadModel({ modelSrc: MOSS_TRANSCRIBE_DIARIZE_Q8_0 })
await transcribe({
  modelId: moss,
  audioChunk: 'meeting.wav',
  metadata: true,
  hotwords: ['Erin']
})

const nemotron = await loadModel({
  modelSrc: './nemotron-diarization.gguf',
  modelType: 'parakeet-transcription'
})
const segments = await transcribe({
  modelId: nemotron,
  audioChunk: 'meeting.wav',
  metadata: true
})
// segments[].speakerSegments: { speakerId, startMs, endMs }[], preserving overlap.
```

### MOSS TTS 0.11 engines

`tts-ggml` 0.11 adds `moss-sfx` (sound effects) and `moss-speech`. Sound-effect runs take `seconds` and `steps`.

```typescript
import { loadModel, textToSpeech, AUDIOGEN_MOSS_SFX_V2_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: AUDIOGEN_MOSS_SFX_V2_Q8_0.src,
  modelType: 'tts-ggml',
  modelConfig: { ttsEngine: 'moss-sfx', useGPU: true }
})

const run = textToSpeech({
  modelId,
  text: 'Heavy rain falling on a tin roof.',
  stream: false,
  seconds: 2,
  steps: 20
})
const samples = await run.buffer
const sampleRate = await run.sampleRate
```

### AudioGen 0.6.0

MiniMax audiogen can be assessed before load and fails the load instead of falling back to CPU. ACE-Step runs accept per-run `shift` and return render metadata on `stats`. Edits take a timbre `referenceAudio` plus prompt metadata. `audioUnderstand` exposes the decoded `seed`.

```typescript
const fit = await assessModelFit({
  models: [
    {
      modelType: 'audiogen',
      modelConfig: { engine: 'minimax', lmModelSrc, synthModelSrc, device: 'gpu' }
    }
  ]
})

const run = audioGen({
  modelId,
  caption: 'a rainy-day lo-fi loop',
  simpleMode: true,
  shift: 1.5
})
const rendered = (await run.stats)?.metadata

const edit = audioEdit({
  modelId,
  sourceAudio,
  operations,
  referenceAudio,
  bpm: 120,
  keyscale: 'C minor'
})

const { seed } = await audioUnderstand({ modelId, sourceAudio }).description
```

### GPU backend selection for LLM, embeddings, and VLA

LLM, embedding, and VLA loads can name an ordered GPU backend list. Unset uses the native default order. Use `device: 'cpu'` for CPU.

```typescript
import { loadModel, ModelType } from '@qvac/sdk'

const modelId = await loadModel({
  modelType: ModelType.llamacppCompletion,
  modelSrc: '/models/llm.gguf',
  modelConfig: { backend: ['cuda', 'vulkan'] }
})
```

## Features

The engine fitter now sees the same resolved load `loadModel` would run, including LavaSR enhancer and denoiser paths on TTS. Diffusion video is projected instead of refused up front.

## Bug Fixes

`safe-fetch` calls the http and https request paths separately, so mixed-scheme downloads no longer share one handler.

Concurrent `assessModelFit` / `loadModel` probes await the engine fitter and share in-flight fit markers. Both probes still run; a `.running` marker this process holds is not treated as a crash.

Python and Kotlin JVM workers authenticate on loopback TCP IPC. A worker whose `@qvac/sdk` `package.json` does not declare `"qvacIpcAuthentication": "token-v1"` is refused.

## Model Changes

### Added

```
AUDIOGEN_MOSS_SFX_V2_F16
AUDIOGEN_MOSS_SFX_V2_Q8_0
LAYA_421M_F16
LAYA_421M_Q8_0
LAYA_MULTILINGUAL_322M_F16
LAYA_MULTILINGUAL_322M_Q8_0
LAYA_TYPED_DECISIONS_421M_F16
LAYA_TYPED_DECISIONS_421M_Q8_0
MOSS_TRANSCRIBE_DIARIZE_F16
MOSS_TRANSCRIBE_DIARIZE_Q5_0
MOSS_TRANSCRIBE_DIARIZE_Q8_0
PARAKEET_NEMOTRON_3_DIARIZATION_Q8_0
TTS_CODEC_MOSS_SPEECH_F16
TTS_DIALOGUE_MULTILINGUAL_MOSS_TTSD_F16
TTS_MOSS_SPEECH_BF16
TTS_MOSS_SPEECH_Q8_0
```

### Removed

```
PARAKEET_TDT_MODEL
```

## [0.21.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.21.1

Update native add-ons to include the latest fixes and allow compatible patch updates.

Update your app lockfile and rebuild native bundles to apply the fixes.

## [0.21.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.21.0

QVAC SDK 0.21.0 sits on `@qvac/inference@0.21.0`. A model can split across machines through llama.cpp's RPC backend, Ternary Bonsai 2 27B runs in QVAC's engine, tools can defer their schemas behind `tool_search`, and TTS/ASR pick up MOSS plus Parakeet Core ML on Apple. Mobile bundles can auto-install addon platform packages, and `verifyBundle` checks `engines.bare` against the Bare runtime each host actually runs. Catalog constant names for BitNet, Llama tool-calling, and Indic Parakeet change. `assessModelFit` now takes `loadModel` fields instead of a separate workload object, infers `modelType` from `modelSrc` when omitted, and the load-time fit probe runs on every engine that ships a fitter.

The committed range is `^0.21.0`. `tetherto-qvac-sdk` publishes at the same version.

## Breaking Changes

### `assessModelFit` uses loadModel parameters

Candidates are described the same way as a load: `modelSrc`, `modelType`, and `modelConfig`. The old `model` / `workload` / `artifacts` object is rejected.

**Before:**

```typescript
await assessModelFit({
  models: [
    {
      model: LLAMA_3_2_1B,
      workload: { kind: 'llm', contextTokens: 4096 },
      artifacts: [MMPROJ_F16]
    }
  ]
})
```

**After:**

```typescript
await assessModelFit({
  models: [
    {
      modelSrc: LLAMA_3_2_1B,
      modelType: 'llamacpp-completion',
      modelConfig: { ctx_size: 4096, projectionModelSrc: MMPROJ_F16 }
    }
  ]
})
```

`modelType` is optional and inferred from `modelSrc` when omitted, the same way `loadModel` infers it. Required only where the source names no engine. A load whose sources are all config fields may omit `modelSrc`. Audio `workload.windowMs` becomes `modelConfig.duration_ms`. `workload.batch` has no equivalent and is gone.

### Flattened fit-probe projection

`getLoadedModelInfo().fitProbe.projection` is a flat byte breakdown. `projection.devices` and `NativeProbeDevice` are gone. Totals are summed across devices; `deviceName` names the first.

**Before:**

```typescript
info.fitProbe?.projection?.devices
```

**After:**

```typescript
info.fitProbe?.projection?.deviceBytes
info.fitProbe?.projection?.hostBytes
info.fitProbe?.projection?.weightsBytes
info.fitProbe?.projection?.contextBytes
info.fitProbe?.projection?.computeBytes
info.fitProbe?.projection?.deviceName
```

### Catalog constant names

BitNet instructed TQ2_0 exports are retagged as base. Llama tool-calling 1B moves from `Q4_K` to `Q4_K_M`. Indic Parakeet Conformer CTC constants are replaced by the 600M GGUFs.

**Before:**

```typescript
import { BITNET_0_7B_INST_TQ2_0 } from '@qvac/sdk'
import { LLAMA_TOOL_CALLING_1B_INST_Q4_K } from '@qvac/sdk'
import { PARAKEET_INDIC_CONFORMER_CTC_Q4_0 } from '@qvac/sdk'
```

**After:**

```typescript
import { BITNET_0_7B_BASE_TQ2_0 } from '@qvac/sdk'
import { LLAMA_TOOL_CALLING_1B_INST_Q4_K_M } from '@qvac/sdk'
import { PARAKEET_INDIC_CONFORMER_600M_Q4_0 } from '@qvac/sdk'
```

## New APIs

### Clustered inference over RPC

`startRpcServer` starts a worker-owned llama.cpp RPC server. `discoverRpcServers` finds peers on a private topic and `getRpcDeviceMap` builds the `devices` string `loadModel` expects. One model splits across several machines, phones included, by layer or within a layer. Only the initiator needs the model file.

```typescript
import {
  startRpcServer,
  stopRpcServer,
  discoverRpcServers,
  getRpcDeviceMap,
  loadModel,
  unloadModel
} from '@qvac/sdk'

const server = await startRpcServer({
  host: '10.0.0.2',
  allowNonLoopbackHost: true,
  discoveryTopic: 'my-private-rpc-group'
})

const selected = (await discoverRpcServers({ topic: 'my-private-rpc-group' }))
  .sort((a, b) => a.url.localeCompare(b.url))
  .slice(0, 2)
const devices = getRpcDeviceMap(selected)
const modelId = await loadModel({
  modelSrc,
  modelConfig: {
    device: 'gpu',
    'rpc-servers': selected.map((s) => s.url).join(','),
    devices: devices.map((d) => d.alias).join(','),
    'split-mode': 'layer',
    'tensor-split': devices.map(() => '1').join(',')
  }
})
await unloadModel({ modelId })
await stopRpcServer({ serverId: server.serverId })
```

Workers bind to loopback unless `allowNonLoopbackHost` is set. The channel is unauthenticated. Prebuilds use TCP; RDMA needs client and worker rebuilt on Linux with RDMA enabled. The current limit is 16 devices.

### Deferred tool loading

A tool may set `deferLoading: true` (or an MCP client entry, to defer all its tools). The first prompt then carries only always-loaded tools and a built-in `tool_search` whose description lists the deferred tools by name and description. When the model calls `tool_search`, run `executeToolSearch()` and push its result as a `tool` message; the matching definitions are callable from the next turn. `completion()` stays stateless and reads the loaded set back from history, so keep that message. Tools without the flag are unchanged. `qvac serve` runs this loop itself.

```typescript
import { completion, executeToolSearch, TOOL_SEARCH_NAME } from '@qvac/sdk'

const tools = [
  { name: 'get_weather', description: '...', parameters },
  {
    name: 'create_issue',
    description: 'Open a new issue on a repository',
    parameters,
    deferLoading: true,
    group: 'github'
  }
]

const run = completion({ modelId, history, tools })
history.push({ role: 'assistant', content: (await run.final).raw.fullText })
for (const call of await run.toolCalls) {
  const content =
    call.name === TOOL_SEARCH_NAME
      ? executeToolSearch(tools, call.arguments, history)
      : await runTool(call)
  history.push({ role: 'tool', content })
}

// Defer every tool an MCP client exposes
completion({ modelId, history, mcp: [{ client, deferLoading: true, group: 'github' }] })
```

New options: `deferLoading` and `group` on tools and on `McpClientInput`.
New exports: `TOOL_SEARCH_NAME`, `executeToolSearch(tools, args, history)`, `loadedToolNames(history)`, `searchDeferredTools(deferred, query, limit?)`, `buildToolSearchTool(deferred)`.

`tool_search` is reserved. `generationParams.tool_choice` cannot name a deferred tool; force `tool_search` or drop `deferLoading` from that tool.

### MOSS TTS

`tts-ggml` 0.10.0 adds the MOSS engine. MOSS-TTS-v1.5 is directable (explicit pause and duration, Pinyin/IPA, optional voice cloning). MOSS-TTSD synthesizes 1 to 5 speakers in one pass. The Delay engine streams chunks so playback can start while generation continues.

```typescript
import {
  loadModel,
  textToSpeech,
  TTS_DELAY_LLM_MOSS_TTS_F16,
  TTS_CODEC_DECODER_MOSS_TTS_F16,
  TTS_CODEC_ENCODER_MOSS_TTS_F16
} from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: TTS_DELAY_LLM_MOSS_TTS_F16,
  modelType: 'tts',
  modelConfig: {
    ttsEngine: 'moss',
    mossCodecDecoderModelSrc: TTS_CODEC_DECODER_MOSS_TTS_F16,
    mossCodecEncoderModelSrc: TTS_CODEC_ENCODER_MOSS_TTS_F16,
    referenceAudioSrc: '/voices/speaker-24k.wav',
    streamChunkTokens: 25
  }
})
```

On Apple, Audio8 now stages its Core ML codec sidecar and reports `codecSidecarLoaded` / `codecOnCoreml` on synthesis stats.

### ABot-World layer streaming

World-mode `modelConfig.world` accepts `paramsBackend`, `maxVram`, `streamLayers`, and the rest of the placement fields so an ABot-World graph can stream layers the same way other diffusion loads do.

### Mobile host prebuilds and Bare runtime checks

`ensureHostPrebuilds` and `bundleSdk({ installMissingPrebuilds: true })` add the Android/iOS platform packages the split speech addons need, pinned to each addon's version. `qvac bundle sdk` installs by default; `--no-install` skips it.

`verifyBundle` and `qvac doctor` compare each host's actual Bare runtime (from `react-native-bare-kit` on mobile) against `engines.bare`, and print the kit release or override to apply.

### Loaded-model fit probe

`getLoadedModelInfo` can include `fitProbe`: verdict, a flat projection (`deviceBytes`, `hostBytes`, and the breakdown fields the engine filled), and the placement the fitter resolved. The probe runs on every engine that ships a fitter. `assessModelFit` model results can carry `device` and `reasons`. `fitStubBudgetMs` on config (default 40000) budgets the registry fetch of the weightless description.

### BCI stream placement and diagnostics

`bciTranscribe` terminal frames can carry `diagnostics`. Streamed BCI segments expose `windowStartTimestep` so window-local timestamps can be placed on the stream timeline.

## Features

Ternary Bonsai 2 27B (PTQ1_0 at 5.95 GB, PQ2_0 at 7.21 GB) loads through the qvac-fabric engine with the matching rotation applied at run time.

Parakeet GGUFs on Apple download their Core ML sidecars beside the weights. ACE-Step AudioGen packings and additional CosyVoice3 flow/hift/LLM constants are on the catalog.

Llama `gpu_layers` is unset by default so qvac-fabric can place layers to free device memory. Setting `gpu_layers` still pins the count and aborts that fit.

Hyperdrive model downloads stay inside the model cache. NMT `translate()` stats are per-request. Fused TTS export names come from registry tags. `bare-runtime` is `^1.30.3` so a retained lockfile cannot keep 1.24.x next to `engines.bare` `>=1.30.3`.

## Bug Fixes

Loaded deferred tools run under the tool-call grammar instead of text parsing on the search-to-call step.

## Model Changes

### Added

```
AUDIOGEN_ACESTEP_5HZ_LM_0_6B_BF16
AUDIOGEN_ACESTEP_V15_BASE_Q4_K_M
BITNET_0_7B_BASE_TQ2_0
BITNET_1B_BASE_TQ2_0
BITNET_B1_58_3B_BASE_TQ2_0
LLAMA_TOOL_CALLING_1B_INST_Q4_K_M
PARAKEET_INDIC_CONFORMER_600M_F16
PARAKEET_INDIC_CONFORMER_600M_Q4_0
PARAKEET_INDIC_CONFORMER_600M_Q8_0
PARAKEET_TDT_1_1B_F16
PARAKEET_TDT_1_1B_Q8_0
TERNARY_BONSAI_2_27B_MULTIMODAL_PQ2_0
TERNARY_BONSAI_2_27B_MULTIMODAL_PTQ1_0
TTS_CODEC_DECODER_MOSS_TTS_F16
TTS_CODEC_ENCODER_MOSS_TTS_F16
TTS_COSYVOICE3_FLOW_COSYVOICE_BF16
TTS_COSYVOICE3_FLOW_COSYVOICE_FP16
TTS_COSYVOICE3_FLOW_COSYVOICE_Q4_0
TTS_COSYVOICE3_FLOW_COSYVOICE_Q8_0
TTS_COSYVOICE3_HIFT_COSYVOICE_FP16
TTS_COSYVOICE3_LLM_COSYVOICE_FUSED_Q8_0
TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0
TTS_DELAY_LLM_MOSS_TTS_F16
```

### Removed

```
BITNET_0_7B_INST_TQ2_0
BITNET_1B_INST_TQ2_0
BITNET_B1_58_3B_INST_TQ2_0
LLAMA_TOOL_CALLING_1B_INST_Q4_K
PARAKEET_INDIC_CONFORMER_CTC_F16
PARAKEET_INDIC_CONFORMER_CTC_Q4_0
PARAKEET_INDIC_CONFORMER_CTC_Q8_0
```

## [0.20.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.20.1

QVAC SDK 0.20.1 is a patch on 0.20.0. It exposes the remaining llama.cpp load-time placement, MoE, fit, and image-token fields, and `assessModelFit` now runs the engine fitter on a registry fit stub instead of coefficients alone. Mobile hosts that use `react-native-bare-kit` are tested against `^0.15.5` (Bare 1.33), which matches the addon graph this release installs.

Install `@qvac/sdk` and `@qvac/inference` together at 0.20.1.

## New APIs

### llama.cpp placement, MoE, fit, and image-token load fields

`loadModel` for `llamacpp-completion` accepts the rest of the llama.cpp load config that 0.20.0 left off the schema: CPU placement (`threads`, `threads-batch`, `cpu-mask`, `override-tensor`), MoE offload (`cpu-moe`, `n-cpu-moe`, `n-cpu-ffn`, `moe-cache-mib`), batch sizes, KV offload, weight prefetch, tensor-read laziness, `fit` / `fit-target` / `fit-ctx`, and image token caps.

```typescript
loadModel({
  modelSrc,
  modelType: 'llamacpp-completion',
  modelConfig: {
    threads: 8,
    'threads-batch': 16,
    'cpu-mask': 'ff',
    'override-tensor': 'blk\\.(1[0-9])\\.ffn_(up|down|gate)_exps=CPU',
    'cpu-moe': true,
    'n-cpu-moe': 2,
    'n-cpu-ffn': 4,
    'moe-cache-mib': 2048,
    'batch-size': 1024,
    'ubatch-size': 256,
    'kv-offload': false,
    'prefetch-weights': 'auto',
    'tensor-read-lazy': 'on',
    fit: true,
    'fit-target': '1024,512',
    'fit-ctx': 8192,
    'image-max-tokens': 512,
    'image-min-tokens': 64
  }
})
```

### `assessModelFit` uses the engine fitter

When the registry has published a fit description for a model, `assessModelFit` runs the engine fitter on that stub and returns `evidence: 'native-fit'`. Coefficient-only projection remains the fallback when no stub is available.

```typescript
const { verdict, evidence } = await assessModelFit({
  models: [{ model: SOME_CATALOG_CONSTANT, workload: { kind: 'llm', contextTokens: 8192 } }]
})
// evidence === 'native-fit' when the registry published a description for it
```

The engine depends on `@qvac/registry-client` `^0.7.0` so `fitBlobBinding` on those stubs decodes. `@qvac/sdk` no longer depends on `@qvac/registry-client`.

## Bug Fixes

### Mobile Bare-kit host

`react-native-bare-kit` `^0.15.5` is the mobile host this release is tested against. It embeds Bare 1.33, which current Bare addons require. Other kit versions still install; the addon graph must match the Bare runtime that kit embeds.

## [0.20.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.20.0

QVAC SDK 0.20.0 adds TranslatePsy-AfriSLM translation, an in-process TurboVec vector index, MiniMax-H3 video, Parakeet Nemotron transcription, and the rest of the AudioGen and TTS surfaces. ABot-World sessions (`worldCreateScene` / `worldStep`) are on this surface. `loadModel` runs an advisory llama.cpp fit check. Diffusion VAE constant names, CPU flags, `'row'` split, Parakeet `language` codes, and how system prompts combine with KV cache all change.

`@qvac/sdk`, `@qvac/inference`, and `tetherto-qvac-sdk` all ship at 0.20.0. Install `@qvac/sdk` and `@qvac/inference` together at this version.

## Breaking Changes

### Diffusion CPU flags

`clip_on_cpu`, `vae_on_cpu`, and `control_net_cpu` are gone. Put the text encoder, VAE, or ControlNet on CPU through `params_backend` and `backend`. Layer streaming still needs CPU diffusion parameter residency and `max_vram`.

**Before:**

```typescript
const modelConfig = {
  clip_on_cpu: true,
  vae_on_cpu: true,
  control_net_cpu: true
}
```

**After:**

```typescript
const modelConfig = {
  params_backend: 'te=cpu,vae=cpu',
  backend: 'controlnet=cpu'
}
```

CPU layer streaming:

```typescript
const modelConfig = {
  params_backend: 'diffusion=cpu',
  max_vram: -1,
  stream_layers: true
}
```

### Diffusion VAE constant names

Generated VAE exports now include the registry type tag, so LTX audio/video and ABot TAeHV/Wan no longer collapse to `_1` suffixes.

**Before:**

```typescript
ABOT_WORLD_0_5B_LF_VAE
ABOT_WORLD_0_5B_LF_VAE_F16
LTX_2_3_VAE
LTX_2_3_VAE_1
```

**After:**

```typescript
ABOT_WORLD_0_5B_LF_TAEHV_VAE
ABOT_WORLD_0_5B_LF_WAN_VAE
LTX_2_3_AUDIO_VAE
LTX_2_3_VIDEO_VAE
```

### System prompts apply on every completion path

A system message in `history` is no longer dropped when `kvCache` is on. `modelConfig.system_prompt` is applied when the history has no system message, including turns that do not use KV cache.

`LLM_CONFIG_DEFAULTS.system_prompt` is `'You are a helpful assistant.'`. `loadModel` without an explicit `system_prompt` still carries that default, so a user-only history now reaches the model with a system message.

**Before:**

```typescript
completion({
  modelId, // loaded with system_prompt: 'You are a helpful assistant.'
  history: [
    { role: 'system', content: 'Always answer with the word BANANA.' },
    { role: 'user', content: 'What is the capital of France?' }
  ],
  kvCache: true
})
// the caller's system message is discarded
```

**After:**

```typescript
completion({
  modelId, // loaded with system_prompt: 'You are a helpful assistant.'
  history: [
    { role: 'system', content: 'Always answer with the word BANANA.' },
    { role: 'user', content: 'What is the capital of France?' }
  ],
  kvCache: true
})
// the caller's system message is honoured
```

Callers that previously sent user-only history and relied on no system message must pass `system_prompt: ''` at load (or an explicit empty system turn) if they need that behaviour.

### `'row'` split is rejected

Fabric 10549.1.0 dropped llama.cpp's unused row split.

Completion models: `modelConfig['split-mode']` is `'none'`, `'layer'` or `'tensor'`. `'row'` is rejected.
Embedding models: `modelConfig.splitMode` is `'none'` or `'layer'`. `'row'` is rejected.
`'tensor'` on completion models is unaffected.

On embeddings, `'row'` did not do tensor parallelism; it already behaved as `'layer'`. Embeddings have no `'tensor'` mode. Use `'layer'`.

**Before:**

```typescript
// completion
modelConfig: { 'split-mode': 'row' }

// embedding
modelConfig: { splitMode: 'row' }
```

**After:**

```typescript
// completion
modelConfig: { 'split-mode': 'layer' } // or 'tensor'

// embedding
modelConfig: { splitMode: 'layer' }
```

### Parakeet `language` is a locale code

Parakeet `modelConfig.language` must be `auto`, a short code (`en`, `hi`), or `code-region` (`en-US`, `hi-IN`). `zh-Hans-CN` and names like `english` now fail at `loadModel`. Whisper `language` is unchanged.

**Before:**

```typescript
modelConfig: {
  language: 'zh-Hans-CN'
}
```

**After:**

```typescript
modelConfig: {
  language: 'zh'
}
```

## New APIs

### TurboVec vector index

`createVectorIndex` builds an in-worker vector index on the embedding plugin's TurboVec engine. Pair it with `embed()`: add each document's embedding under an id you choose, search with a query embedding, and map the returned ids back to your store. Default storage is `VectorIndexStorage.TURBOVEC_Q4`. Dimension must be a multiple of 8 and at most 1024 for TurboVec modes.

```typescript
import { createVectorIndex, loadVectorIndex, VectorIndexStorage } from '@qvac/sdk'

const index = await createVectorIndex({
  dim: 1024,
  storage: VectorIndexStorage.TURBOVEC_Q4
})
await index.add({ ids: ['1', '2'], vectors: embeddings })
const hits = await index.search({ query: queryEmbedding, k: 3 })
await index.write({ path: 'indexes/articles.qvi' })
await index.dispose()

const reopened = await loadVectorIndex({ path: 'indexes/articles.qvi' })
```

### MiniMax-H3 video

`video()` can run MiniMax-H3 in `txt2vid` mode. Load `sdcpp-generation` with `mode: 'video'` and the H3 text-encoder, video VAE, and audio VAE sources.

```typescript
const modelId = await loadModel({
  modelType: 'sdcpp-generation',
  modelSrc: '/models/h3.gguf',
  modelConfig: {
    mode: 'video',
    llmModelSrc: '/models/h3-text-encoder.gguf',
    vaeModelSrc: '/models/video-vae.safetensors',
    audioVaeModelSrc: '/models/audio-vae.safetensors',
    backend: 'vulkan0',
    stream_layers: false
  }
})
const result = video({
  modelId,
  mode: 'txt2vid',
  prompt: 'Steam rises from coffee.',
  video_frames: 124,
  fps: 24,
  cfg_scale: 1
})
```

### ABot-World Sessions

Load a world-mode diffusion model, create a scene once, then step it. Frames stream as they decode.

```typescript
const modelId = await loadModel({
  modelSrc: ABOT_WORLD_0_5B_Q8_0,
  modelType: 'sdcpp-generation',
  modelConfig: {
    mode: 'world',
    taehvModelSrc: ABOT_WORLD_0_5B_LF_TAEHV_VAE,
    t5XxlModelSrc: UMT5_XXL_ENC_Q8_0,
    vaeModelSrc: ABOT_WORLD_0_5B_LF_WAN_VAE,
    world: { kvCache: true, frameJpegQuality: 85 }
  }
})

const { stats } = worldCreateScene({ modelId, prompt, image })
await stats

const { frameStream } = worldStep({ modelId, keys: ['W', 'L'] })
for await (const frame of frameStream) {
  render(frame)
}
```

Pass `returnPack: true` on create to keep the scene bytes for a later reload.

### Parakeet Nemotron

Three Parakeet Nemotron 0.6B weights are on the SDK catalog for `parakeet-transcription`.

```typescript
import { loadModel, PARAKEET_NEMOTRON_0_6B_Q4_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: PARAKEET_NEMOTRON_0_6B_Q4_0,
  modelType: 'parakeet-transcription',
  modelConfig: {
    language: 'auto',
    streaming: true
  }
})
```

### AudioGen understand, remake, and edit

`audioUnderstand` returns caption, bpm, keyscale, and audio codes. Pass those codes back into `audioGen` to re-synthesize the clip, optionally with LRC lyrics. `audioEdit` runs an ordered `flow-edit` / `repaint` pipeline on a source recording and returns the same run shape as `audioGen`.

```typescript
const run = audioUnderstand({ modelId, sourceAudio: '/path/to/song.wav' })
const { caption, bpm, keyscale, audioCodes } = await run.description

const remake = audioGen({ modelId, caption, audioCodes, generateLrc: true })
const { lrc, lyricsScore } = (await remake.stats) ?? {}

const edited = audioEdit({
  modelId,
  sourceAudio: '/path/to/song.wav',
  operations: [
    { type: 'flow-edit', from: { caption: 'acoustic folk' }, to: { caption: 'synthwave' } },
    { type: 'repaint', caption: 'analog synth solo', start: 10, end: 20 }
  ]
})
```

### TTS load options, sample rate, and cancel

Load-time CosyVoice3, Chatterbox, Supertonic, and Parler fields that were previously unreachable now pass through. `textToSpeech` exposes `sampleRate` on the first frame, real stats (`realTimeFactor`, `backendId`, `generatedFrames`), and `cancel({ requestId })` stops the engine, not only delivery.

```typescript
const result = textToSpeech({ modelId, text })
const sampleRate = await result.sampleRate
for await (const sample of result.bufferStream) play(sample)
await cancel({ requestId: result.requestId })
const stopReason = await result.stopReason // 'cancelled' when the engine stopped
```

### Tool grammar

Completions with tools consume llama.cpp 0.53.0 grammar. `generationParams.tool_choice: 'required'` forces a tool call. When the model emits a tool region that does not parse, `final.toolErrors` lists the failures; the field is omitted when there are none.

```typescript
const run = completion({
  modelId,
  history,
  tools: [getWeather],
  stream: false,
  generationParams: { tool_choice: 'required' }
})
const final = await run.final
if (final.toolCalls.length === 0) console.log(final.toolErrors)
```

## Features

`translate()` detects TranslatePsy-AfriSLM by registry name or GGUF filename and applies that family's prompts and deterministic decoding. Custom context is ignored for these models.

Before each llama.cpp completion or embedding load, `loadModel` runs `@qvac/model-fit` in a disposable child and logs `fit` / `does-not-fit` / no evidence. The check is fail-open: a missing verdict, crash, timeout, or refusal never blocks the load. Set `QVAC_ADVISORY_MODEL_FIT=0` to skip it. This is separate from `assessModelFit` and from the in-process mobile fit below.

On Android and iOS, llama `assessModelFit` runs `@qvac/model-fit` in-process on a worker thread. There is no disposable child process on those hosts. A leftover `.running` marker from a previous abort is treated as crashed so the same path and config skip native instead of retrying the abort. The JavaScript loop stays free while the fit runs.

`@qvac/tts-ggml` 0.9.x installs host binaries in per-platform packages (`@qvac/tts-ggml-darwin-arm64` and siblings) next to the meta package. `qvac verify bundle` looks there instead of under the meta package's `prebuilds/`.

## Bug Fixes

Automatic KV-cache files keep the last committed saved-message boundary across a worker restart, so a warm turn does not replay already-cached messages. A cancelled or failed warm turn no longer deletes that committed file.

An addon's logger is attached when its model loads, not when the plugin registers, so unused addons do not open log sinks.

Mobile `withQvacSDK` prebuild verifies only the hosts the bundle actually links, and only the current Android or iOS target's hosts. A missing addon pin now names the exact platform package instead of a generic missing-prebuild error.

## Model Changes

### Added

```
ABOT_WORLD_0_5B_LF_TAEHV_VAE
ABOT_WORLD_0_5B_LF_WAN_VAE
LTX_2_3_AUDIO_VAE
LTX_2_3_VIDEO_VAE
PARAKEET_0_6B_F16
PARAKEET_0_6B_Q4_0
PARAKEET_0_6B_Q8_0
PARAKEET_NEMOTRON_0_6B_F16
PARAKEET_NEMOTRON_0_6B_Q4_0
PARAKEET_NEMOTRON_0_6B_Q8_0
TRANSLATEPSY_AFRISLM_0_8B_TRANSLATION_Q4_K_M
TRANSLATEPSY_AFRISLM_0_8B_TRANSLATION_Q8_0
TRANSLATEPSY_AFRISLM_2B_TRANSLATION_Q4_K_M
TRANSLATEPSY_AFRISLM_2B_TRANSLATION_Q8_0
TRANSLATEPSY_AFRISLM_4B_TRANSLATION_Q4_K_M
TRANSLATEPSY_AFRISLM_4B_TRANSLATION_Q8_0
```

### Removed

```
ABOT_WORLD_0_5B_LF_VAE
ABOT_WORLD_0_5B_LF_VAE_F16
LTX_2_3_VAE
LTX_2_3_VAE_1
```

## [0.19.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.19.1

QVAC SDK 0.19.1 is a patch on the 0.19 line. Completion stats now report prompt-processing throughput, `deleteCache({ auto: true })` reclaims automatic KV caches without touching named ones, and `assessModelFit` can refuse a model from a computed floor when no calibration applies. Mobile `withQvacSDK` bundles no longer pull in the desktop-only fit subprocess, and `@qvac/rag` `^0.8.1` is the floor so Windows TurboVec installs the fixed package.

`@qvac/sdk`, `@qvac/inference`, and `tetherto-qvac-sdk` all ship at 0.19.1. Install `@qvac/sdk` and `@qvac/inference` together at this version.

## New APIs

### Prompt-processing throughput

`CompletionStats.promptTokensPerSecond` is the addon's prefill (prompt-processing) rate. `tokensPerSecond` remains decode throughput. Both fields are optional; they appear on `completionStats` events and on the aggregated `final.stats` for single and batch completions. The Python client models include the same field.

```typescript
const run = completion({ modelId, history, stream: true })
const stats = await run.stats

stats?.tokensPerSecond // decode throughput
stats?.promptTokensPerSecond // prompt-processing (prefill) throughput
```

### Reclaim automatic KV caches

`deleteCache({ auto: true })` drops every automatic cache that no in-flight turn is holding. Named, caller-owned caches are left alone. `{ all: true }` still deletes everything, including named caches.

```typescript
import { deleteCache } from '@qvac/sdk'

await deleteCache({ auto: true })
```

### Computed floor when no calibration applies

On platforms without a calibration fixture, `assessModelFit` used to return `unknown` even when the artifact plus KV cache already exceeded the budget. It now falls back to a computed floor (artifact bytes plus the llama.cpp KV cache at the narrowest default width). Over budget is `likely-too-large`; otherwise the verdict stays `unknown`. This path never returns `likely-fits`.

Android compares the floor to the `system-memory` budget. iOS compares it to the `process-memory` budget, which now uses the per-process allowance from `bare-os`. Discrete GPUs without coefficients stay `unknown`.

New result fields: `evidence` (`calibration` | `computed-only`) and `floorBytes`.

```typescript
import { assessModelFit, QWEN3_8B_INST_Q4_K_M } from '@qvac/sdk'

const result = await assessModelFit({
  models: [
    {
      model: QWEN3_8B_INST_Q4_K_M,
      workload: { kind: 'llm', contextTokens: 8192 }
    }
  ]
})

result.verdict // "likely-fits" | "likely-too-large" | "unknown"
result.evidence // "calibration" | "computed-only"
result.floorBytes

if (result.evidence === 'computed-only' && result.verdict === 'unknown') {
  // uncalibrated, not a near-miss
}
```

The assess-model-fit doc now includes a platform support matrix and a table of every `unknown` reason.

## Features

iOS `sample.memory.processAvailableBytes` is sourced from `bare-os` `availableMemory()` so the `process-memory` budget can form. Other platforms leave that metric unavailable.

## Bug Fixes

`withQvacSDK` mobile bundles defer `bare-runtime/spawn` and `@qvac/model-fit/process`, so expo prebuild no longer fails looking for a `bare-posix` android-arm64 prebuild that does not exist. Desktop advisory fit is unchanged.

`@qvac/inference` now requires `@qvac/rag` `^0.8.1`. 0.8.0 could not open a TurboVec workspace on Windows.

## [0.19.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.19.0

QVAC SDK 0.19.0 is the first release after `@qvac/inference` became the in-process engine. You can assess whether a model will fit before downloading it, generate MiniMax music, and transcribe with Parakeet Unified. Delegated DHT inference is gone, `no_mmap` is `load_mode`, and batch translations return an array instead of a newline-joined string. `@qvac/bare-sdk` is no longer part of the lockstep pipeline.

## Breaking Changes

### Inference Is the In-Process Engine

The SDK worker and Bare in-process path now sit on `@qvac/inference`. `@qvac/bare-sdk` is a thin re-export and is no longer versioned with the SDK. Import lifecycle helpers from `@qvac/sdk/worker-lifecycle`. The worker entry is `dist/src/worker/index.js`. `./commands` and `./worker-core` are gone; importing them throws with migration guidance. `./onnx-tts/plugin` remains as an alias of the TTS plugin.

**Before:**

```typescript
import { … } from "@qvac/sdk/worker-core";
const worker = "<sdk_root>/dist/server/worker.js";
```

**After:**

```typescript
import { … } from "@qvac/sdk/worker-lifecycle";
const worker = "<sdk_root>/dist/src/worker/index.js";
```

`@qvac/sdk` now depends on `@qvac/inference@^0.19.0`. Install both at 0.19.0.

### Delegated Inference Removed

Provider mode and DHT delegation are gone. Models load and run locally only.

**Before:**

```typescript
await startQVACProvider({ firewall })
const id = await loadModel({ modelSrc, delegate: { providerPublicKey } })
await heartbeat({ delegate: { providerPublicKey } })
await stopQVACProvider()
```

**After:**

```typescript
const id = await loadModel({ modelSrc })
await heartbeat()
```

Removed: `startQVACProvider`, `stopQVACProvider`, `loadModel`/`heartbeat` `delegate` options, `hasActiveProviders` on unload, `isDelegated`/`providerInfo` on loaded-model info, profiler `origin` / `resourceOrigin`, and the provider/delegate error classes. Python `load_model(delegate=...)` is also gone.

### no_mmap Became load_mode

`modelConfig.no_mmap` is replaced by `load_mode`. Do not keep a boolean under the new key.

**Before:**

```typescript
await loadModel({
  modelSrc: MODEL,
  modelType: 'llm',
  modelConfig: { ctx_size: 2048, no_mmap: true }
})
```

**After:**

```typescript
await loadModel({
  modelSrc: MODEL,
  modelType: 'llm',
  modelConfig: { ctx_size: 2048, load_mode: 'none' }
})
```

| Before           | After                                    |
| ---------------- | ---------------------------------------- |
| `no_mmap: true`  | `load_mode: "none"`                      |
| `no_mmap: false` | omit `load_mode`, or `load_mode: "mmap"` |
| omitted          | omitted (addon default `mmap`)           |

The same mapping applies to `deviceDefaults.llm` and `deviceDefaults["llamacpp-completion"]`. `load_mode` also accepts `"mlock"`, `"mmap+mlock"`, and `"dio"`.

### Batch Translations Return an Array

A `translate` call with several strings used to join results with `\n`. It now returns `translations: string[]`. Streaming emits one whole translation per token, in input order.

**Before:**

```typescript
const result = translate({
  modelId,
  text: ['Good morning', 'Good night'],
  stream: false
})
const translations = (await result.text).split('\n')
```

**After:**

```typescript
const result = translate({
  modelId,
  text: ['Good morning', 'Good night'],
  stream: false
})
const translations = await result.translations
```

### n_discarded Dropped

`modelConfig.n_discarded` is no longer accepted. Context overflow now reports `requiredTokens`, `cachedTokens`, `promptTokens`, and `ctxSize` on `ContextOverflowError`.

### MiniMax Python Config Types

AudioGen load-config generated names are engine-specific. ACE-Step classes gained an `Acestep` infix; MiniMax has its own `Minimax` types. Update Python imports accordingly.

### Language Detection Package Rename

`@qvac/langdetect-text-cld2` is removed. Import from `@qvac/langdetect-text`. `detectOne` is synchronous.

### e2e Test Suite Package Rename

SDK e2e depends on `@qvac/test-suite` instead of `@qvac/qvac-test-suite`. Update imports and Metro resolvers. The old package remains installable for 0.10.x pins.

## New APIs

### assessModelFit

`assessModelFit` estimates whether a set of models will fit before you download them. The same function is exported from `@qvac/sdk` and `@qvac/inference`.

```typescript
import { assessModelFit, QWEN3_8B_INST_Q4_K_M } from '@qvac/sdk'

const result = await assessModelFit({
  models: [{ model: QWEN3_8B_INST_Q4_K_M, workload: { kind: 'llm', contextTokens: 8192 } }],
  execution: 'sequential',
  policy: 'interactive-v1'
})

result.verdict // "likely-fits" | "likely-too-large" | "unknown"
result.basis // "system-memory" | "process-memory" | "device-memory" | "device-budget"
result.budget?.availableBytes // headroom before the policy reserve
```

On a discrete GPU, `basis` is `device-memory` (Linux VRAM) or `device-budget` (Windows DXGI). Integrated GPUs stay on `system-memory` because they allocate from RAM. Multi-GPU machines require `likely-fits` on the smallest usable card and `likely-too-large` on the largest; in between the verdict is `unknown`. VM display adapters are not counted as GPUs. The reserve is 20% of `budget.availableBytes`, capped at 2 GiB on desktop and 1 GiB on mobile. iOS uses per-process memory and may return `unknown` when that metric is missing. Catalog resource profiles (`getModelResourceProfile`) back the estimator; an unknown checksum is `undefined`, not a guess.

### MiniMax Music Generation

AudioGen can load MiniMax (`engine: "minimax"`) alongside ACE-Step.

```typescript
const modelId = await loadModel({
  modelType: 'audiogen',
  modelConfig: {
    engine: 'minimax',
    lmModelSrc: '/models/mm3-lm-q8.gguf',
    synthModelSrc: '/models/mm3-synth-q8.gguf'
  }
})

const run = audioGen({
  modelId,
  caption: 'warm cinematic piano',
  maxFrames: 250,
  inferenceSteps: 12,
  cfgScale: 1.8
})
```

`audioGen` results now include `diagnostics` (`selectedBackend`, `selectedDevice`, optional `fallback.reason` when a GPU request landed on CPU). Progress `total` may be `0` for indeterminate stages.

### Parakeet Unified Transcription

```typescript
import { loadModel, transcribe, PARAKEET_UNIFIED_0_6B_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: PARAKEET_UNIFIED_0_6B_Q8_0,
  modelType: 'parakeet-transcription'
})
const text = await transcribe({ modelId, audioChunk: 'audio.wav' })
```

### Hugging Face Download Checksums

Hugging Face HTTP downloads are verified against the Hub SHA-256. `requireHttpChecksum` and `requireSecureTransport` can also be set globally or per `loadModel` / `downloadAsset` call. Plain HTTP to a private origin is unchanged unless you opt in.

```typescript
await loadModel({
  modelSrc: 'https://huggingface.co/org/repo/resolve/main/model.gguf',
  modelType: 'llamacpp-completion',
  requireHttpChecksum: true,
  requireSecureTransport: true
})
```

### Worker Startup Timeout

`rpcInitTimeoutMs` (config file) and `QVAC_RPC_INIT_TIMEOUT_MS` control the worker handshake. A timeout whose worker already exited attaches `WorkerStartupError` as `cause`, with `exitCode`, `exitSignal`, and `stderrTail`, so you can tell a dead worker from a slow one.

### Tensor Split and Flash Attention

llama.cpp loads accept `split-mode: "tensor"` and `flash-attn: "on"` in `modelConfig`.

### Injected TurboVec RAG Index

Set `ragTurbovec: true` in `qvac.config.json`. Embedding plugins can supply a `turbovecIndexProvider` with `create` / `load`.

### Config Schema Descriptions

Every `modelConfig` field now carries a description, exported from `@qvac/sdk/schemas`. `configSchemaForModelType("whisper")` (or `"llm"`, `"tts-ggml"`, `"diffusion"`, …) returns that type's schema so tools such as `qvac configure` can document options without a per-addon list.

## Features

Qwen3.8 tool calls go through the Qwen parser. Darwin-arm64 calibration uses a persistent-based fit with an audio guard. Desktop calibration for `assessModelFit` covers darwin-x64, linux-arm64, and win32-x64, including integrated GPUs; AMD linux stays `unknown`. `@qvac/tts-ggml` 0.8.0 can select CUDA on linux-x64 NVIDIA without a new backend key. `@qvac/diffusion-cpp` is `^0.21.0`. `@qvac/bci-whispercpp` is `0.8.0`.

## Bug Fixes

A worker RPC init timeout now preserves the exit signal instead of dropping it. Expo prebuild refreshes iOS addon links. `ContextOverflowError` reports how many tokens the request needed versus the effective `ctx_size` / parallel ceiling.

## Model Changes

This release adds Parakeet Unified 0.6B transcription constants and Qwen3.8 Flash Next 177B multimodal shards.

### Added Models

```text
MMPROJ_QWEN3_8_FLASH_NEXT_177B_MULTIMODAL_F16
PARAKEET_UNIFIED_0_6B_F16
PARAKEET_UNIFIED_0_6B_Q4_0
PARAKEET_UNIFIED_0_6B_Q8_0
QWEN3_8_FLASH_NEXT_177B_MULTIMODAL_UD_Q2_K_XL_SHARD
QWEN3_8_FLASH_NEXT_177B_MULTIMODAL_UD_Q4_K_XL_SHARD
```

## [0.18.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.18.2

QVAC SDK 0.18.2 bumps `@qvac/diffusion-cpp` to `^0.18.0`.

## [0.18.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.18.1

QVAC SDK 0.18.1 adds human-readable descriptions on every llamacpp `modelConfig` field and exports those schemas from `@qvac/sdk/schemas`. CLI, typed-client, and Python generators can now surface what each completion and embedding option means. The CosyVoice3 companion-set cache key also changes, so the first load after upgrade uses a new companion cache folder. Load APIs are otherwise unchanged.

## New APIs

### Config schemas at `@qvac/sdk/schemas`

`@qvac/sdk/schemas` exports `llamacppCompletionConfigSchema`, `llamacppEmbeddingConfigSchema`, and `modelSourceSchema`. Field `.describe()` text comes from the addon README / `index.d.ts` (or an existing SDK description) and is written into `contract/schema.json`. The same descriptions land on the generated Python pydantic fields.

```typescript
import { llamacppCompletionConfigSchema } from '@qvac/sdk/schemas'

llamacppCompletionConfigSchema.shape.ctx_size.description
// "Context window size in tokens; `0` uses the model's trained context length. Default 1024."
```

The internal schema identifiers are unchanged.

## Bug Fixes

### CosyVoice3 companion cache folder

CosyVoice3 companion files still download with the LLM, as in 0.18.0. The companion-set cache key for `TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0` changed, so the first load after upgrading fills a new cache folder. Later loads reuse that folder. Speech APIs and `pace` / `instruct` rules are unchanged.

## [0.18.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.18.0

QVAC SDK 0.18.0 adds VisionPsy Nano multimodal constants, Audio8 and CosyVoice3 TTS engines, Indic Conformer transcription, and ACE-Step cover generation from a source track. One loaded LLM can now serve several completions at once, sharded GGUFs load directly from disk, and `loadModel` can fall back to a backup source when the origin fails. The dynamic `toolsMode` config is removed, and CosyVoice3 `pace` is restricted to `slow` | `moderate` | `fast`.

## Breaking Changes

### Dynamic toolsMode Removed

`TOOLS_MODE`, `ToolsMode`, and the `toolsMode` load-config field are gone. Tools are always prepended after the system message (the previous static default). Passing `toolsMode` to `loadModel` now fails validation instead of being ignored. Drop the key from existing configs.

**Before:**

```typescript
import { loadModel, TOOLS_MODE } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: QWEN3_1_7B_INST_Q4,
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, tools: true, toolsMode: TOOLS_MODE.dynamic }
})
```

**After:**

```typescript
import { loadModel } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: QWEN3_1_7B_INST_Q4,
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, tools: true }
})
```

Existing automatic KV-cache prefixes that were primed under dynamic tools mode are not reusable; the next turn rebuilds the prefix.

### CosyVoice3 Pace Values

`textToSpeech` `pace` no longer accepts engine-specific strings such as `'very fast'`. Use `'slow'`, `'moderate'`, or `'fast'`.

**Before:**

```typescript
textToSpeech({ modelId, text, pace: 'very fast' })
```

**After:**

```typescript
textToSpeech({ modelId, text, pace: 'fast' })
```

## New APIs

### Continuous Batching

One loaded LLM can run several `completion` calls at once. A new request takes a free slot without waiting for the whole batch to drain. Cancelling one request leaves the others running, and each result reports its own timings. Single-slot models and fine-tuning stay one-at-a-time.

```typescript
const runs = prompts.map((p) => completion({ modelId, history: p, stream: true }))
const outputs = await Promise.all(runs.map((r) => r.final))

await cancel({ requestId: runs[0].requestId })
```

### loadModel fallbackSrc

If the primary `modelSrc` cannot be fetched, `loadModel` retries from `fallbackSrc` (URL or local path) so callers do not have to build their own origin failover.

```typescript
import { loadModel, LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  fallbackSrc: 'https://mirror.example.com/llama-3.2-1b-instruct-q4_0.gguf'
})
```

### AudioGen Cover From a Source Track

AudioGen can now generate a cover from source audio, not only a text caption. Pass `taskType: "cover-nofsq"` with `sourceAudio` (path or stereo 48 kHz f32le PCM) and optional `referenceAudio` for timbre.

```typescript
const cover = audioGen({
  modelId,
  caption: 'orchestral arrangement with dramatic strings',
  lyrics: '[Instrumental]',
  taskType: 'cover-nofsq',
  sourceAudio: '/path/to/source.wav',
  referenceAudio: '/path/to/reference.mp3',
  audioCoverStrength: 1,
  coverNoiseStrength: 0.75
})
```

### CosyVoice3 TTS

Load CosyVoice3 with `ttsEngine: "cosyvoice3"`. Companion files download with the LLM; `instruct` accepts exactly one of dialect, emotion, or pace.

```typescript
const modelId = await loadModel({
  modelSrc: TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0,
  modelConfig: {
    ttsEngine: 'cosyvoice3',
    instruct: { dialect: 'cantonese' },
    seed: 42
  }
})
const result = textToSpeech({
  modelId,
  text: 'Hey there!',
  stream: false,
  emotion: 'happy'
})
```

### Audio8 TTS

Audio8 is a multilingual LM + codec stack with optional zero-shot cloning via reference audio and matching transcript.

```typescript
await loadModel({
  modelSrc: TTS_LM_MULTILINGUAL_AUDIO8_Q8_0,
  modelConfig: {
    ttsEngine: 'audio8',
    audio8CodecDecoderModelSrc: TTS_CODEC_DECODER_AUDIO8_Q8_0,
    audio8CodecEncoderModelSrc: TTS_CODEC_ENCODER_AUDIO8_Q8_0,
    referenceAudioSrc: 'file:///path/to/voice.wav',
    referenceText: 'Exactly what the recording says.'
  }
})
```

### Streaming Transcription Stats

`transcribeStream` sessions now expose `stats` after the stream ends (`audioDuration`, `realTimeFactor`).

```typescript
const session = await transcribeStream({ modelId })
for await (const event of session) {
  // streamed events
}
const stats = await session.stats
console.log(stats?.audioDuration, stats?.realTimeFactor)
```

### Vision image_no_upscale

VisionPsy (and other llama.cpp multimodal loads) can set `image_no_upscale: "on"` in `modelConfig` so the projector does not upscale tiles.

```typescript
await loadModel({
  modelType: 'llm',
  modelSrc: VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M,
  modelConfig: {
    projectionModelSrc: MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0,
    image_no_upscale: 'on'
  }
})
```

## Features

### Indic Conformer Transcription

Parakeet Indic Conformer CTC models are in the registry (`PARAKEET_INDIC_CONFORMER_CTC_*`). They use the existing unified ASR transcription path.

### OCR pipelineType Inference

Doctr OCR models no longer require `langList`. EasyOCR still defaults to `['en']` when `langList` is omitted, and explicit lists are forwarded unchanged.

### NMT Timing Units

Translation stats (`totalTime` and related fields) are true milliseconds, matching the documented schema. Values that previously looked like `1.5` are now `1500`.

## Bug Fixes

Sharded llama.cpp models load by pointing the addon at the on-disk files instead of concatenating shards in memory, so large split GGUFs start faster and fine-tuning a sharded model works.

Tool definitions are kept out of the primed KV-cache prefix, so changing tools across turns does not reuse a prefix that baked the old tool list.

Audio-format constants no longer require the optional `@qvac/decoder-audio` package to be installed.

## Model Changes

This release adds VisionPsy Nano (base and Flash) multimodal constants, Indic Conformer transcription weights, Audio8 codec + LM constants, CosyVoice3 companions, and Qwen3-8 27B multimodal shards. `TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0` is updated.

### Added Models

```text
MMPROJ_QWEN3_8_27B_MULTIMODAL_F16
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0
MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1
PARAKEET_INDIC_CONFORMER_CTC_F16
PARAKEET_INDIC_CONFORMER_CTC_Q4_0
PARAKEET_INDIC_CONFORMER_CTC_Q8_0
QWEN3_8_27B_MULTIMODAL_UD_Q4_K_XL
QWEN3_8_27B_MULTIMODAL_UD_Q8_K_XL
TTS_CODEC_DECODER_AUDIO8_FP16
TTS_CODEC_DECODER_AUDIO8_Q8_0
TTS_CODEC_ENCODER_AUDIO8_FP16
TTS_CODEC_ENCODER_AUDIO8_Q8_0
TTS_COSYVOICE3_CAMPPLUS_COSYVOICE_FP32
TTS_COSYVOICE3_S3TOK_COSYVOICE_FP16
TTS_COSYVOICE3_S3TOK_COSYVOICE_FP32
TTS_COSYVOICE3_S3TOK_COSYVOICE_Q8_0
TTS_LM_MULTILINGUAL_AUDIO8_FP16
TTS_LM_MULTILINGUAL_AUDIO8_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M
VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1
VISIONPSY_NANO_460M_MULTIMODAL_Q8_0
VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1
```

### Updated Models

```text
TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0
```

## [0.17.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.17.1

QVAC SDK 0.17.1 is a patch cut focused on Python packaging and release lockstep. It ships self-contained per-platform `tetherto-qvac-sdk` wheels on the GitHub release, keeps thin wheels on PyPI, makes the embedded Python examples runnable without shared helpers, and publishes `@qvac/inference` together with `@qvac/sdk`, `@qvac/bare-sdk`, and `tetherto-qvac-sdk` at the same version. It also fixes Windows fat-wheel builds and a dropped `bare-rpc` stream teardown.

## Features

### Self-Contained Python Wheels on the GitHub Release

`tetherto-qvac-sdk` now builds per-platform "fat" wheels that bundle a platform-matched Bare runtime for turnkey installs from the `sdk-v*` GitHub release assets. PyPI continues to publish thin wheels; use the release asset URL with `pip install … -f` when you want the self-contained path.

## Bug Fixes

### Windows Fat-Wheel Build and bare-rpc Stream Teardown

Fat-wheel builds on Windows failed because `subprocess` launched `npm` without resolving `npm.cmd`. The build script now resolves `npm` via `shutil.which`. Separately, peer STREAM DESTROY frames from `bare-rpc` invoked async `OutgoingStream.destroy` without scheduling it; the Python transport now schedules that coroutine on the RPC task set so the outgoing stream actually closes.

## Docs

### Standalone Python Examples

The embedded Python examples no longer depend on a shared `_common.py` helper. Each example is self-contained so the docs snippets and local runs stay aligned.

## Release Packaging

This cut also folds `@qvac/inference` into the same `publish-sdk.yml` release path as the other lockstep packages, so a `release-sdk-*` push ships inference / sdk / bare-sdk / python together (including `inference-v*` tags) instead of relying on a standalone inference publish workflow.

## [0.17.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.17.0

QVAC SDK 0.17.0 adds music generation through AudioGen (ACE-Step), Parler-TTS, Wan 2.2 video, and local system-resource diagnostics. It unifies Whisper and Parakeet behind a single ASR addon, adds DeepSeek DSML tool-call parsing, GR00T multi-embodiment selection, backend diagnostics, and opt-in profiler resource gauges. It also removes legacy ONNX OCR constants, tightens automatic KV cache disk use, and refreshes the model registry.

## Breaking Changes

### Legacy ONNX OCR Constants Removed

Legacy ONNX OCR model constants are no longer exported. Use the GGML-OCR equivalents that already ship in the SDK.

**Before:**

```typescript
import { OCR_CRAFT_DETECTOR, OCR_LATIN_RECOGNIZER } from '@qvac/sdk'
```

**After:**

```typescript
import { OCR_CRAFT, OCR_LATIN } from '@qvac/sdk'
```

Migration notes:

- `OCR_CRAFT_DETECTOR` → `OCR_CRAFT`, `OCR_LATIN_RECOGNIZER` → `OCR_LATIN`
- `OCR_RECOGNIZER_CRNN_MOBILENET_V3_SMALL` → `OCR_DOCTR`, `OCR_DETECTOR_DB_MOBILENET_V3_LARGE` → `OCR_DOCTR_1`
- Non-Latin per-script recognizers have no GGML replacement today. Track GGML-OCR coverage before upgrading if you depend on those scripts.

### Wan 2.2 Single-Expert Validation

Wan 2.2 A14B-only options such as `high_noise_steps` are rejected for single-expert models like TI2V-5B before generation starts. Omit `high_noise_*` and `moe_boundary` options for TI2V-5B and use the single-expert parameters instead.

## New APIs

### AudioGen Music Generation

You can now generate music from a text caption through the unified SDK surface. Load the ACE-Step stack (text encoder, language model, DiT, and VAE), then stream progress and receive PCM audio. Generation is cancellable via the shared `cancel` API.

```typescript
import {
  AUDIOGEN_ACESTEP_5HZ_LM_0_6B_Q8_0,
  AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M,
  AUDIOGEN_QWEN3_EMBEDDING_0_6B_Q8_0,
  AUDIOGEN_VAE_BF16,
  audioGen,
  cancel,
  loadModel
} from '@qvac/sdk'

const modelId = await loadModel({
  modelType: 'audiogen',
  modelConfig: {
    textEncModelSrc: AUDIOGEN_QWEN3_EMBEDDING_0_6B_Q8_0,
    lmModelSrc: AUDIOGEN_ACESTEP_5HZ_LM_0_6B_Q8_0,
    ditModelSrc: AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M,
    vaeModelSrc: AUDIOGEN_VAE_BF16
  }
})

const run = audioGen({ modelId, caption: 'ambient electronic music' })
stopButton.onclick = () => cancel({ requestId: run.requestId })

for await (const progress of run.progressStream) {
  console.log(progress.stage, progress.step, progress.total)
}

const { pcm, sampleRate, channels } = await run.audio
```

### Parler-TTS

Parler-TTS models are available through the public text-to-speech API, including description-conditioned voice controls and emotion options.

```typescript
const modelId = await loadModel({
  modelSrc: TTS_MINI_V1_EN_PARLER_TTS_Q8_0,
  modelConfig: {
    ttsEngine: 'parler',
    voice: 'Laura',
    seed: 42
  }
})

const result = textToSpeech({
  modelId,
  text: 'Hey, how are you doing today?',
  inputType: 'text',
  stream: false,
  emotion: 'happy'
})

const audio = await result.buffer
```

### Local System Resources

`getSystemResources` reports locally observed CPU, system-memory, GPU, and driver capabilities. Pass `sample: true` only when you also need a fresh usage sample. Metrics use `supported`, `unavailable`, `unverified`, or `failed` status and do not reserve memory or guarantee a model can load.

```typescript
import { getSystemResources } from '@qvac/sdk'

const resources = await getSystemResources({ sample: true })

if (resources.capabilities.memory.totalBytes.status === 'supported') {
  console.log(resources.capabilities.memory.totalBytes.value)
}

if (resources.sample?.cpu.status === 'supported') {
  console.log(resources.sample.cpu.value)
}
```

### DSML Tool Calls for DeepSeek V3.2 / V4

DeepSeek V3.2 and V4 emit tool calls in DSML (DeepSeek Markup Language). The SDK now parses that dialect so tool calls surface on `toolCallStream` instead of leaking raw markup into content. Set `toolDialect: "dsml"` explicitly, or let the SDK auto-detect it from DeepSeek V3.2 / V4 model ids.

```typescript
const result = completion({
  modelId,
  history: [{ role: 'user', content: "What's the weather in Tokyo?" }],
  stream: true,
  tools,
  toolDialect: 'dsml' // optional — auto-detected for deepseek-v4 / deepseek-v3.2
})

for await (const evt of result.toolCallStream) {
  if (evt.type === 'toolCall') console.log(evt.call.name, evt.call.arguments)
}
```

### Emitted vs Generated Token Counts

Completion stats now distinguish decode length from what was actually emitted. Prefer `emittedTokens` for OpenAI-compatible usage accounting; keep using `generatedTokens` for length / KV-cache budget decisions. Serve endpoints prefer `emittedTokens` when present.

```typescript
const stats = await result.stats
// Decode count — length / KV-cache budget decisions
stats?.generatedTokens
// Addon-streamed non-empty pieces — prefer for OpenAI usage accounting
stats?.emittedTokens
```

### Context-Boundary Termination

Streamed completions that fill the model context window now finish with a length stop instead of stalling forever. Generation-time context exhaustion maps to a terminal `length` outcome; incomplete KV-cache turns are rolled back.

### GR00T Multi-Embodiment Selection

Multi-embodiment GR00T GGUFs can select an embodiment at load and switch at runtime without a full reload via `vlaSetEmbodiment`. `vlaHparams` reports the resolved embodiment tag and category id.

```typescript
import { loadModel, vlaHparams, vlaSetEmbodiment, GROOT_MULTI_Q8_VF16 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: GROOT_MULTI_Q8_VF16,
  modelType: 'ggml-vla',
  modelConfig: { embodiment: 'libero_sim' }
})

const { hparams } = await vlaHparams({ modelId })
hparams.selectedEmbodimentTag // 'libero_sim'

const { hparams: refreshed } = await vlaSetEmbodiment({
  modelId,
  embodiment: 24
})
refreshed.numCameras // camera count follows the new embodiment
```

### Backend Diagnostics Contract

When the profiler is enabled, backend-selection events can report which backend was chosen and why a fallback occurred, so you can see selection and fallback reasons without digging through logs.

```typescript
import { profiler } from '@qvac/sdk'

profiler.enable({ mode: 'verbose' })
profiler.onRecord((event) => {
  if (event.backend?.fallback) {
    console.log(
      `Selected ${event.backend.selectedBackend} after fallback:`,
      event.backend.fallback.reason
    )
  }
})
```

### Opt-In Profiler Resource Gauges

Pass `includeResourceGauges: true` when enabling the profiler to attach per-event resource gauge snapshots to the exported profile.

```typescript
import { profiler } from '@qvac/sdk'

profiler.enable({
  mode: 'verbose',
  includeResourceGauges: true
})

const profile = profiler.exportJSON()
console.log(profile.recentEvents?.map((event) => event.resources))
```

## Features

### Worker Resource Collector

The worker now hosts independent CPU and GPU collectors that cache inventory and sample on demand. Missing or ambiguous metrics normalize to explicit statuses without affecting model loading.

### Unified ASR Addon

Whisper and Parakeet transcription now run through the unified `@qvac/asr-ggml` addon. Existing transcription callers keep the same SDK contract; adapters normalize segments, VAD scores, end-of-turn sources, and runtime stats back to the stable surface while dependencies and examples move onto the shared ASR package.

### Wan 2.2 Video Support

Wan 2.2 single-expert and dual-expert model layouts are wired through `@qvac/diffusion-cpp`, including a runnable TI2V-5B text-to-video example.

## Bug Fixes

Declaration output now emits NodeNext-compatible `.js` specifiers for internal references, so model constants resolve under `moduleResolution: "NodeNext"`.

`clearPlugins` now finishes cleanup even when a plugin's `releaseLogger` throws, so a failing logger teardown cannot leave plugins half-cleared.

Automatic KV caches under `~/.qvac/kv-cache` are bounded with a 24-hour idle TTL and a 4 GiB least-recently-used quota. Caller-owned named caches are left alone; empty hash directories from rename/rollback/failed-prime paths are pruned.

## Model Changes

This release refreshes registry constants (including CosyVoice3, LTX 2.3, Wan 2.2, and Gemma), adds AudioGen (ACE-Step) and GR00T multi-embodiment constants, and removes legacy ONNX OCR exports.

### Added Models

```text
ABOT_WORLD_0_5B_LF_VAE
ABOT_WORLD_0_5B_LF_VAE_F16
ABOT_WORLD_0_5B_Q8_0
AUDIOGEN_ACESTEP_5HZ_LM_0_6B_Q8_0
AUDIOGEN_ACESTEP_V15_SFT_Q8_0
AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M
AUDIOGEN_ACESTEP_V15_TURBO_Q8_0
AUDIOGEN_QWEN3_EMBEDDING_0_6B_Q8_0
AUDIOGEN_VAE_BF16
DEEPSEEK_V4_304B_INST_UD_IQ2_M_SHARD
GEMMA_3_12B_Q4_K_XL
GROOT_MULTI_Q5_VF16
GROOT_MULTI_Q8_VF16
GROOT_Q5_VF16_1
GROOT_Q8_VF16_1
LTX_2_3_22B_DISTILLED_EMBEDDINGS_CONNECTORS
LTX_2_3_22B_Q2_K
LTX_2_3_22B_Q5_K_M
LTX_2_3_VAE
LTX_2_3_VAE_1
MMPROJ_OCR_3B_MULTIMODAL_F16
MMPROJ_OCR_3B_MULTIMODAL_Q8_0
MOE_35B_INST_IQ2_XXS
MOE_35B_INST_Q4_K_M
MOE_35B_INST_Q8_0
OCR_3B_MULTIMODAL_Q4_0
TTS_COSYVOICE3_FLOW_COSYVOICE_FP32
TTS_COSYVOICE3_HIFT_COSYVOICE_FP32
TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0
TTS_COSYVOICE3_TOKENIZER_COSYVOICE
TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1
TTS_COSYVOICE3_VOICE_COSYVOICE
TTS_COSYVOICE3_VOICE_COSYVOICE_1
TTS_COSYVOICE3_VOICE_COSYVOICE_2
UMT5_XXL_ENC_Q8_0
WAN2_2_TI2V_5B_Q5_K_S
WAN_2_2_COMFYUI_REPACKAGED_VAE
```

### Removed Models

```text
OCR_ARABIC_RECOGNIZER
OCR_BENGALI_RECOGNIZER
OCR_CRAFT_DETECTOR
OCR_CYRILLIC_RECOGNIZER
OCR_DETECTOR_DB_MOBILENET_V3_LARGE
OCR_DETECTOR_DB_RESNET50
OCR_DEVANAGARI_RECOGNIZER
OCR_JAPANESE_RECOGNIZER
OCR_KANNADA_RECOGNIZER
OCR_KOREAN_RECOGNIZER
OCR_LATIN_RECOGNIZER
OCR_LATIN_RECOGNIZER_1
OCR_RECOGNIZER_CRNN_MOBILENET_V3_SMALL
OCR_RECOGNIZER_PARSEQ
OCR_TAMIL_RECOGNIZER
OCR_TELUGU_RECOGNIZER
OCR_THAI_RECOGNIZER
OCR_ZH_SIM_RECOGNIZER
OCR_ZH_TRA_RECOGNIZER
```

## [0.16.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.16.0

QVAC SDK 0.16.0 adds Ideogram 4 image generation, per-phase timing stats for the diffusion pipeline, and first-class GR00T support in the VLA SDK. It includes a full-fidelity Python SDK client (not yet published) that mirrors the TypeScript surface, reuses the KV cache across turns in the OpenAI-compatible serve endpoints for faster multi-turn chat, and refreshes the TTS and transcription model registry with new Parler-TTS voices and multimodal LLMs.

## New APIs

### Ideogram 4 Diffusion

Image generation now supports Ideogram 4 through the `sdcpp-generation` model type. Load the diffusion model together with its companion LLM, VAE, and unconditional models, then generate as with other diffusion backends.

```typescript
const modelId = await loadModel({
  modelSrc: IDEOGRAM_MODEL_URL,
  modelType: 'sdcpp-generation',
  modelConfig: {
    llmModelSrc: QWEN3_VL_MODEL_URL,
    vaeModelSrc: VAE_MODEL_URL,
    uncondModelSrc: IDEOGRAM_UNCOND_MODEL_URL
  }
})
```

### Per-Phase Diffusion Timing Stats

Diffusion results now include a per-phase timing breakdown, so you can see where generation time goes — conditioning, the denoising loop, VAE decode, post-processing, and overall throughput.

```typescript
const { stats } = await result
console.log(stats.conditionerMs) // prompt conditioning time (ms)
console.log(stats.denoiseMs) // denoising loop time (ms)
console.log(stats.vaeMs) // VAE decode time (ms)
console.log(stats.postProcessMs) // encode/upscale/mux time (ms)
console.log(stats.stepsPerSecond) // denoising throughput (steps/s)
```

### Python SDK Client

> **Note:** The Python client has landed in the SDK source but is **not yet published** as an installable package. The example below previews the upcoming client; it is not installable yet.

A full-fidelity Python client mirrors the TypeScript SDK surface, with an async `Client`, `load_model`, and a streaming `completion` that yields events and resolves a final result.

```python
from tetherto.qvac_sdk import Client, load_model, completion
from tetherto.qvac_sdk.models import LLAMA_3_2_1B_INST_Q4_0

async with Client() as client:
    transport = client.transport
    model_id = await load_model(transport, model_src=LLAMA_3_2_1B_INST_Q4_0)
    run = completion(
        transport,
        model_id=model_id,
        history=[{"role": "user", "content": "hi"}],
    )
    async for event in run.events:
        ...
    final = await run.final
```

### GR00T Support in the VLA SDK

The VLA SDK now exposes GR00T as a first-class model, including its registry entry, hyperparameters, and helpers. GR00T uses a patch-based image input mode: when `hparams.imageInputMode` is `"patches"`, each camera image is supplied as a pre-patchified float buffer. A runnable usage example and desktop e2e ship alongside it.

```typescript
import { loadModel, vlaHparams, vla, vlaPadState } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc, modelType: 'ggml-vla' })
const { hparams } = await vlaHparams({ modelId })

if (hparams.imageInputMode === 'patches') {
  // GR00T: each images[] entry is a pre-patchified buffer of imagePatchElems floats
  const images = Array.from(
    { length: hparams.numCameras },
    () => new Float32Array(hparams.imagePatchElems)
  )
  const state = vlaPadState(robotState, hparams.maxStateDim)
  const noise = new Float32Array(hparams.chunkSize * hparams.maxActionDim)

  const { actions, actionDim, chunkSize } = await vla({
    modelId,
    images,
    imgWidth: hparams.visionImageSize,
    imgHeight: hparams.visionImageSize,
    state,
    tokens, // Qwen3-VL tokens, length hparams.tokenizerMaxLength
    mask,
    noise
  })
}
```

## Features

### KV Cache Reuse Across Turns in OpenAI-Compatible Endpoints

The OpenAI-compatible serve endpoints now reuse the KV cache across turns of a conversation instead of reprocessing the full prompt each time. Multi-turn chat that shares a growing prefix skips redundant prefill work, lowering latency and compute for each follow-up message.

## Bug Fixes

Registry-hosted GGUF OCR models now load through the documented `ocr()` path, so OCR models resolved from the model registry work as described instead of failing to load.

## Model Changes

This release refreshes the TTS and transcription model registry. New multimodal LLM constants (Gemma4, Qwen3.5) and Parler-TTS voices (English mini and large, plus Indic multilingual) are added, while a large set of legacy per-component Supertonic, Chatterbox, and Parakeet registry constants — along with the previous `QWEN3_4B_Q4_K_M` entry — are removed.

### Added Models

```text
GEMMA4_2B_MULTIMODAL_Q8_0
QWEN3_4B_4B_Q4_K_M
QWEN3_5_2B_MULTIMODAL_Q8_0
TTS_INDIC_MULTILINGUAL_PARLER_TTS_FP16
TTS_INDIC_MULTILINGUAL_PARLER_TTS_FP32
TTS_INDIC_MULTILINGUAL_PARLER_TTS_Q8_0
TTS_LARGE_V1_EN_PARLER_TTS_FP16
TTS_LARGE_V1_EN_PARLER_TTS_FP32
TTS_LARGE_V1_EN_PARLER_TTS_Q8_0
TTS_MINI_V1_EN_PARLER_TTS_FP16
TTS_MINI_V1_EN_PARLER_TTS_FP32
TTS_MINI_V1_EN_PARLER_TTS_Q8_0
```

### Removed Models

```text
PARAKEET_CTC_FP32
PARAKEET_CTC_TOKENIZER
PARAKEET_EOU_DECODER_FP32
PARAKEET_EOU_ENCODER_FP32
PARAKEET_EOU_TOKENIZER
PARAKEET_SORTFORMER_FP32
PARAKEET_TDT_DECODER_FP32
PARAKEET_TDT_DECODER_INT8
PARAKEET_TDT_ENCODER_FP32
PARAKEET_TDT_ENCODER_INT8
PARAKEET_TDT_PREPROCESSOR_FP32
PARAKEET_TDT_PREPROCESSOR_INT8
QWEN3_4B_Q4_K_M
TTS_CONDITIONAL_DECODER_EN_CHATTERBOX_FP16
TTS_CONDITIONAL_DECODER_EN_CHATTERBOX_FP32
TTS_CONDITIONAL_DECODER_EN_CHATTERBOX_Q4
TTS_CONDITIONAL_DECODER_EN_CHATTERBOX_Q4F16
TTS_CONDITIONAL_DECODER_EN_CHATTERBOX_QUANTIZED
TTS_DENOISER_LAVASR_FP32_1
TTS_EMBED_TOKENS_EN_CHATTERBOX_FP16
TTS_EMBED_TOKENS_EN_CHATTERBOX_FP32
TTS_EMBED_TOKENS_EN_CHATTERBOX_Q4
TTS_EMBED_TOKENS_EN_CHATTERBOX_Q4F16
TTS_EMBED_TOKENS_EN_CHATTERBOX_QUANTIZED
TTS_ENHANCER_BACKBONE_LAVASR_FP32
TTS_ENHANCER_SPEC_HEAD_LAVASR_FP32
TTS_EN_ES_CHATTERBOX_Q4F16
TTS_LANGUAGE_MODEL_EN_CHATTERBOX_FP16
TTS_LANGUAGE_MODEL_EN_CHATTERBOX_FP32
TTS_LANGUAGE_MODEL_EN_CHATTERBOX_Q4
TTS_LANGUAGE_MODEL_EN_CHATTERBOX_Q4F16
TTS_LANGUAGE_MODEL_EN_CHATTERBOX_QUANTIZED
TTS_LATENT_DENOISER_SUPERTONIC_FP32
TTS_MULTILINGUAL_CONDITIONAL_DECODER_CHATTERBOX_FP32
TTS_MULTILINGUAL_EMBED_TOKENS_CHATTERBOX_FP32
TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX
TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX_FP16
TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX_FP32
TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX_Q4
TTS_MULTILINGUAL_SPEECH_ENCODER_CHATTERBOX_FP32
TTS_SPEECH_ENCODER_EN_CHATTERBOX_FP16
TTS_SPEECH_ENCODER_EN_CHATTERBOX_FP32
TTS_SPEECH_ENCODER_EN_CHATTERBOX_Q4
TTS_SPEECH_ENCODER_EN_CHATTERBOX_Q4F16
TTS_SPEECH_ENCODER_EN_CHATTERBOX_QUANTIZED
TTS_SUPERTONIC2_OFFICIAL_DURATION_PREDICTOR_SUPERTONE_FP32
TTS_SUPERTONIC2_OFFICIAL_TEXT_ENCODER_SUPERTONE_FP32
TTS_SUPERTONIC2_OFFICIAL_TTS_CONFIG_SUPERTONE
TTS_SUPERTONIC2_OFFICIAL_UNICODE_INDEXER_SUPERTONE_FP32
TTS_SUPERTONIC2_OFFICIAL_VECTOR_ESTIMATOR_SUPERTONE_FP32
TTS_SUPERTONIC2_OFFICIAL_VOCODER_SUPERTONE_FP32
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_1
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_2
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_3
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_4
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_5
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_6
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_7
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_8
TTS_SUPERTONIC2_OFFICIAL_VOICE_STYLE_SUPERTONE_9
TTS_SUPERTONIC_OFFICIAL_DURATION_PREDICTOR_SUPERTONE_FP32
TTS_SUPERTONIC_OFFICIAL_TEXT_ENCODER_SUPERTONE_FP32
TTS_SUPERTONIC_OFFICIAL_TTS_CONFIG_SUPERTONE
TTS_SUPERTONIC_OFFICIAL_UNICODE_INDEXER_SUPERTONE
TTS_SUPERTONIC_OFFICIAL_VECTOR_ESTIMATOR_SUPERTONE_FP32
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_1
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_2
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_3
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_4
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_5
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_6
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_7
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_8
TTS_SUPERTONIC_OFFICIAL_VOICE_STYLE_SUPERTONE_9
TTS_TEXT_ENCODER_SUPERTONIC_FP32
TTS_TOKENIZER_EN_CHATTERBOX
TTS_TOKENIZER_SUPERTONIC
TTS_VOICE_DECODER_SUPERTONIC_FP32
TTS_VOICE_STYLE_SUPERTONIC
TTS_VOICE_STYLE_SUPERTONIC_1
TTS_VOICE_STYLE_SUPERTONIC_2
TTS_VOICE_STYLE_SUPERTONIC_3
TTS_VOICE_STYLE_SUPERTONIC_4
TTS_VOICE_STYLE_SUPERTONIC_5
TTS_VOICE_STYLE_SUPERTONIC_6
TTS_VOICE_STYLE_SUPERTONIC_7
TTS_VOICE_STYLE_SUPERTONIC_8
TTS_VOICE_STYLE_SUPERTONIC_9
```

## [0.15.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.15.0

QVAC SDK 0.15.0 introduces single-job batch completion for running many prompts through one loaded model, adds LavaSR speech enhancement and denoising to the TTS pipeline, and extends Chatterbox TTS to Japanese and Chinese. It also gives multimodal models explicit GPU/CPU control over the vision encoder and ships stability fixes for Android worklets, worker RPC teardown, registry caching, and symlinked installs.

## New APIs

### Single-Job Batch Completion

`batchCompletion` runs many prompts through a single loaded model in one job, streaming per-prompt deltas and returning ordered results. Each prompt can carry its own history, generation parameters, and optional per-prompt tools or MCP-sourced tools.

```typescript
import { batchCompletion, loadModel, LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, parallel: 4 }
})

const run = batchCompletion({
  modelId,
  prompts: [
    {
      id: 'a',
      history: [{ role: 'user', content: 'Reply with only APPLE.' }],
      generationParams: { temp: 0, predict: 16 }
    },
    {
      id: 'b',
      history: [{ role: 'user', content: "What's the weather in Paris?" }],
      tools: [getWeatherTool], // optional per-prompt tools
      generationParams: { temp: 0, predict: 64 }
    }
  ]
})

for await (const { id, event } of run.events) {
  if (event.type === 'contentDelta') process.stdout.write(`[${id}] ${event.text}`)
}

const results = await run.results // ordered, all-or-nothing on stream-level failure
const stats = await run.stats // batch-level CompletionStats | undefined
```

### GPU Placement for Multimodal Vision Encoders

Multimodal LLMs can now force the vision encoder (mmproj) onto the GPU or CPU explicitly via the `mmproj-use-gpu` config key. Omit it to keep the previous per-device-class auto-selection.

```typescript
await loadModel({
  modelSrc: SMOLVLM2_500M_MULTIMODAL_Q8_0,
  modelConfig: {
    projectionModelSrc: MMPROJ_SMOLVLM2_500M_MULTIMODAL_Q8_0,
    'mmproj-use-gpu': true // true = GPU, false = CPU; omit to auto-select
  }
})
```

## Features

### LavaSR Speech Enhancement and Denoising for TTS

Supertonic TTS gains optional LavaSR post-processing: an enhancer and a denoiser that clean up generated audio. Both are opt-in via new load-time config keys, and Supertonic output can be resampled to a chosen rate.

```typescript
await sdk.loadModel({
  ttsEngine: 'supertonic',
  modelSrc: TTS_MULTILINGUAL_SUPERTONIC3_Q8_0.src,
  // LavaSR post-processing (both optional)
  lavasrDenoiserModelSrc: TTS_DENOISER_LAVASR_FP16.src,
  lavasrEnhancerModelSrc: TTS_ENHANCER_LAVASR_FP16.src,
  // Supertonic-only output sample rate (8000-192000 Hz)
  outputSampleRate: 48000
})
```

### Japanese and Chinese Chatterbox TTS

Chatterbox TTS now supports Japanese and Chinese. Japanese uses a MeCab IPADIC dictionary asset and Chinese uses a new Cangjie TSV asset, both passed at load time alongside the shared T3 and S3Gen models.

```typescript
import {
  loadModel,
  TTS_T3_MULTILINGUAL_CHATTERBOX_Q4_0,
  TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q4_0,
  TTS_MECAB_IPADIC_CHATTERBOX,
  TTS_CANGJIE_ZH_CHATTERBOX
} from '@qvac/sdk'

// Japanese
await loadModel({
  modelSrc: TTS_T3_MULTILINGUAL_CHATTERBOX_Q4_0,
  modelConfig: {
    ttsEngine: 'chatterbox',
    language: 'ja',
    s3genModelSrc: TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q4_0,
    mecabDictSrc: TTS_MECAB_IPADIC_CHATTERBOX
  }
})

// Chinese
await loadModel({
  modelSrc: TTS_T3_MULTILINGUAL_CHATTERBOX_Q4_0,
  modelConfig: {
    ttsEngine: 'chatterbox',
    language: 'zh',
    s3genModelSrc: TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q4_0,
    cangjieTsvSrc: TTS_CANGJIE_ZH_CHATTERBOX
  }
})
```

## Bug Fixes

Android inference now always terminates the Bare worklet on teardown, preventing the worklet leak and out-of-memory growth seen under repeated model loads. When the bare-rpc channel closes, pending worker calls now surface as proper `WorkerCrashedError` / `WorkerShutdownError` instead of a generic RPC error, and the dead connection is torn down eagerly so the next call respawns cleanly. The registry descriptor cache honors its cache metadata, avoiding stale or unnecessary re-fetches, and bundled SDK installs correctly resolve the SDK's hoisted `bare-*` dependencies for symlinked (workspace) setups.

## Model Changes

This release adds the LavaSR enhancer and denoiser assets, several Parakeet transcription models, and a Cangjie Chinese asset for Chatterbox, and refreshes the quantized multilingual Supertonic 3 model.

### Added Models

```text
PARAKEET_CTC_0_6B_F16
PARAKEET_CTC_0_6B_Q4_0
PARAKEET_EOU_120M_V1_F16
PARAKEET_SORTFORMER_4SPK_V1_F16
PARAKEET_TDT_0_6B_V3_F16
TTS_CANGJIE_ZH_CHATTERBOX
TTS_DENOISER_LAVASR_FP16
TTS_DENOISER_LAVASR_FP32
TTS_ENHANCER_LAVASR_FP16
TTS_ENHANCER_LAVASR_FP32
```

### Updated Models

```text
TTS_MULTILINGUAL_SUPERTONIC3_Q4_0
```

## [0.14.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.14.1

QVAC SDK 0.14.1 is a patch release that fixes `qvac bundle sdk` for projects where the SDK is installed as a symlink — the common layout under pnpm and npm/yarn workspaces.

## Bug Fixes

### Bundling Works for Symlinked SDK Installs

Bundling the SDK worker (`qvac bundle sdk`) previously failed with a `bare-pack` error when `@qvac/sdk` was installed as a symlink rather than a plain copy — the layout produced by pnpm and by npm/yarn workspaces. The bundler looked for the SDK's low-level `bare-*` runtime dependencies relative to the symlink's location instead of where the SDK actually lives on disk, so it couldn't find them and aborted.

The bundler now resolves the SDK's worker imports against the SDK's real on-disk path, so its hoisted `bare-*` dependencies are found regardless of how the package was installed. Plain (copied) installs are unaffected; symlinked installs now bundle and verify successfully.

## [0.14.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.14.0

QVAC SDK 0.14.0 makes the SDK quiet by default, replaces the ONNX OCR stack with a GGML backend, and expands the model registry with medical LLMs, multimodal Qwen3.5, and broader multilingual TTS. It also adds finer-grained control over completion reasoning, friendlier validation errors, and per-engine TTS language handling.

## Breaking Changes

### Logs Are Now Silent by Default

The SDK and its native backends (llama.cpp / ggml) no longer print to the console automatically. Applications get a clean console out of the box and explicitly opt in when they want diagnostics. SDK logs are enabled through the config file, native backend output additionally requires a debug log level, and logs can also be captured programmatically.

**Before:**

```typescript
// SDK and native logs printed to the console by default.
await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0 })
// → console fills with SDK + native output
```

**After:**

```typescript
// Silent by default — no console output.
await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0 })

// Opt in:
//   qvac.config.json → { "loggerConsoleOutput": true }                          // SDK logs
//   qvac.config.json → { "loggerConsoleOutput": true, "loggerLevel": "debug" }  // + native backend output
//   loggingStream({ id: SDK_LOG_ID })                                           // capture SDK logs programmatically
```

### bare-process Is No Longer Bundled

The bundled `bare-process` shim has been removed in favor of Bare primitives. Code that relied on `process` as a global in Bare environments must either use the equivalent Bare primitive or install `bare-process` explicitly.

**Before:**

```typescript
// process available as a global
process.exit(0)
```

**After:**

```typescript
import process from 'bare-process'
process.exit(0)
```

### OCR Now Runs on GGML

The SDK's OCR path moves from ONNX to GGML-OCR 0.4.0. The legacy ONNX OCR model constants `OCR_CRAFT_DETECTOR_GGML` and `OCR_LATIN_RECOGNIZER_GGML` are removed; use the new GGML-backed OCR constants listed in the model changes below.

## New APIs

### Capture Every Server Log From One Handler

`subscribeServerLogs` registers a single handler that receives all server-side logs, removing the need for per-ID `loggingStream()` calls.

```typescript
import { subscribeServerLogs } from '@qvac/sdk'

const unsubscribe = subscribeServerLogs((log) => {
  console.log(`[${log.level}] [${log.namespace}] ${log.message}`)
})

// later
unsubscribe()
```

### Field-Level Validation Errors

Invalid input now produces readable, field-level errors instead of opaque failures. A `RequestValidationFailedError` carries a message that points at the offending field.

```typescript
import { loadModel, RequestValidationFailedError, LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/sdk'

try {
  await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0, modelConfig: { dtx_size: 4096 } })
} catch (err) {
  if (err instanceof RequestValidationFailedError) {
    console.error(err.message)
    // Invalid request:
    // ✖ Unrecognized key: "dtx_size"
    //   → at modelConfig
  }
}
```

### Finer Control Over Reasoning

Completions can now cap or disable the reasoning channel per request or at load time via `reasoning_budget`, and drop a turn's reasoning block from the KV cache after generation via `remove_thinking_from_context`.

```typescript
// Per-request: cap the reasoning channel at 128 tokens for a single run()
await session.run({
  history: [{ role: 'user', content: 'Solve this step by step' }],
  reasoning_budget: 128 // -1 = unrestricted, 0 = disabled, N = cap at N tokens
})

// Load-time default
await loadModel(src, { reasoning_budget: 256 })
```

```typescript
// Drop this turn's reasoning block from the KV cache after generation
await model.completion({
  history,
  generationParams: { remove_thinking_from_context: true }
})
```

The same `remove_thinking_from_context` flag is accepted on the CLI's OpenAI-compatible `/v1/chat/completions` request body.

### Multimodal Image Tiling Control

A new `image_tile_mode` config controls how multimodal images are tiled before inference.

```typescript
await loadModel({
  modelSrc: QWEN3_5_VL_MODEL,
  modelType: 'llamacpp-completion',
  modelConfig: { image_tile_mode: 'sequential' } // "disabled" | "batched" | "sequential" (default: "sequential")
})
```

### Per-Engine TTS Language Validation and More Languages

TTS language validation is now scoped per engine, with dedicated constants and types for each backend. Chatterbox gains additional languages (`he`, `ru`, `zh`, `hi` on top of the existing multilingual set), and the tts-ggml Chatterbox config is fully exposed.

```typescript
import {
  TTS_CHATTERBOX_LANGUAGES,
  TTS_SUPERTONIC_LANGUAGES,
  type TtsChatterboxLanguage,
  type TtsSupertonicLanguage
} from '@qvac/sdk'

await loadModel({
  modelSrc: TTS_T3_TURBO_EN_CHATTERBOX_Q8_0,
  modelType: 'tts-ggml',
  modelConfig: {
    ttsEngine: 'chatterbox',
    language: 'en',
    s3genModelSrc: TTS_S3GEN_EN_CHATTERBOX.src,
    streamChunkTokens: 25,
    streamFirstChunkTokens: 10,
    cfmSteps: 1,
    threads: 8,
    nGpuLayers: 99,
    seed: 42
  }
})
```

### Parakeet 0.8 Runtime Fields and Explicit BCI Embedder Loading

Parakeet transcription exposes new runtime fields (`useGPU`, `backendsDir`, `openclCacheDir`) and reports when the GPU was present but the backend routed work to the CPU. BCI transcription supports loading an explicit embedder model alongside the windowed model.

```typescript
const modelId = await loadModel({
  modelSrc: BCI_WINDOWED,
  modelConfig: {
    embedderModelSrc: BCI_EMBEDDER,
    whisperConfig: { language: 'en', temperature: 0.0 },
    bciConfig: { day_idx: 1 }
  }
})
```

## Bug Fixes

Worker startup stderr is now surfaced so worker boot failures are diagnosable. Misplaced `loadModel` config fields produce clearer guidance. HTTP model downloads now survive process suspension and network drops through reconnect-aware retry. Bare examples register built-in plugins (with clearer Bare docs and errors), and classification plugin bundling is fixed with added mobile e2e coverage. Qwen hybrid tool-call frames now recover correctly, GPT-OSS Harmony output is normalized, Gemma4 completion drains are hardened, and the `@qvac/sdk` plugin subpath stays resolvable after the publish rename.

## Model Changes

This release adds healthcare/medical LLMs (1.7B and 4B variants across multiple quantizations), Qwen3.5 multimodal projectors, GGML-backed OCR constants, MeCab IPADIC Chatterbox assets, and Supertonic 3 multilingual TTS (now spanning 31 languages). The legacy ONNX OCR constants are removed in favor of the GGML OCR path.

### Added Models

```text
HEALTHCARE_1_7B_MEDICAL_BF16
HEALTHCARE_1_7B_MEDICAL_IQ3_M
HEALTHCARE_1_7B_MEDICAL_IQ3_XXS
HEALTHCARE_1_7B_MEDICAL_IQ4_NL
HEALTHCARE_1_7B_MEDICAL_IQ4_XS
HEALTHCARE_1_7B_MEDICAL_Q4_K_M
HEALTHCARE_1_7B_MEDICAL_Q5_K_M
HEALTHCARE_1_7B_MEDICAL_Q8_0
HEALTHCARE_4B_MEDICAL_BF16
HEALTHCARE_4B_MEDICAL_IQ3_M
HEALTHCARE_4B_MEDICAL_IQ3_XXS
HEALTHCARE_4B_MEDICAL_IQ4_NL
HEALTHCARE_4B_MEDICAL_IQ4_XS
HEALTHCARE_4B_MEDICAL_Q4_K_M
HEALTHCARE_4B_MEDICAL_Q5_K_M
HEALTHCARE_4B_MEDICAL_Q8_0
MMPROJ_QWEN3_5_2B_MULTIMODAL_Q8_0
MMPROJ_QWEN3_5_4B_MULTIMODAL_Q8_0
OCR_CRAFT
OCR_DOCTR
OCR_DOCTR_1
OCR_LATIN
TTS_MECAB_IPADIC_CHATTERBOX
TTS_MECAB_IPADIC_CHATTERBOX_1
TTS_MECAB_IPADIC_CHATTERBOX_2
TTS_MECAB_IPADIC_CHATTERBOX_3
TTS_MECAB_IPADIC_CHATTERBOX_4
TTS_MECAB_IPADIC_CHATTERBOX_5
TTS_MULTILINGUAL_SUPERTONIC3_FP16
TTS_MULTILINGUAL_SUPERTONIC3_FP32
TTS_MULTILINGUAL_SUPERTONIC3_Q4_0
TTS_MULTILINGUAL_SUPERTONIC3_Q8_0
```

### Removed Models

```text
OCR_CRAFT_DETECTOR_GGML
OCR_LATIN_RECOGNIZER_GGML
```

## [0.13.5]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.13.5

A patch release that fixes Expo RPC worker cleanup on Android and other
non-iOS platforms when the SDK closes its RPC connection.

## Bug Fixes

### Clean up the Expo RPC worker on non-iOS close

On Expo, closing the SDK RPC connection now sends the worker a shutdown
roundtrip before dropping client-side references. On iOS the worklet can still
be terminated safely; on Android and other non-iOS platforms the worklet cannot
be terminated without risking a native crash, so the SDK releases addon logger
handles and clears worklet state instead.

After shutdown, the SDK also resets its worklet reference so the next RPC
session starts with a fresh worker and a fully populated plugin registry. This
prevents follow-up model loads from failing with "Plugin not found" when tests
or app flows unload the last model and auto-close the RPC client between runs.

The same update is mirrored into the Bare build (`@qvac/bare-sdk`), which ships
in lockstep with `@qvac/sdk`.

## [0.13.4]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.13.4

A patch release that hardens tool-call parsing for Qwen models used in agentic
workflows.

## Bug Fixes

### Recover malformed Qwen tool-call frames

Qwen3.5/3.6 can intermittently emit a malformed tool-call frame that fuses its
XML and JSON tool templates, embedding the `function=<name>` token as a bare
string key inside an otherwise JSON object. Previously the parser rejected that
frame as invalid JSON, so no structured tool call was produced and callers saw
the raw markup as assistant text. The parser now recognizes and repairs this
specific shape, so the tool call is recovered and dispatched correctly.

## [0.13.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.13.3

A maintenance patch release that updates the bundled `@qvac/decoder-audio`
dependency to `^0.5.0`.

## Dependency Changes

The bundled `@qvac/decoder-audio` audio decoder is updated to `^0.5.0`. The same
update is mirrored into the Bare build (`@qvac/bare-sdk`), which ships in lockstep
with `@qvac/sdk`.

## [0.13.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.13.2

A small patch release: TTS language validation is now engine-aware, the Bare
build of the SDK drops two Node-only install dependencies, and the bundled
`@qvac/rag` is updated.

## New APIs

TTS language validation is now specific to each engine instead of sharing a
single four-language list. Chatterbox accepts all 18 of its multilingual
languages, and Supertonic is restricted to the five it actually supports at
runtime (`en`, `es`, `fr`, `pt`, `ko`). Two new constants and their types are
exported so you can reference each engine's language set directly.

```typescript
import {
  TTS_CHATTERBOX_LANGUAGES, // en, es, fr, de, it, pt, nl, pl, tr, sv, da, fi, no, el, ms, sw, ar, ko
  TTS_SUPERTONIC_LANGUAGES, // en, es, fr, pt, ko
  type TtsChatterboxLanguage,
  type TtsSupertonicLanguage,
} from "@qvac/sdk";

// Chatterbox now accepts all 18 multilingual languages
await loadModel({
  modelSrc: ...,
  modelConfig: { ttsEngine: "chatterbox", language: "tr" },
});
```

Supertonic configs no longer accept `de` or `it`. The native engine never
produced valid audio for those languages, so this tightens validation to match
real runtime support rather than removing a working capability.

## Dependency and Packaging Changes

The Bare build (`@qvac/bare-sdk`) no longer declares `bare-runtime` and
`bare-pack` as dependencies. Neither is reachable on Bare — Bare apps already
ship the runtime — and dropping `bare-runtime` avoids pulling roughly 80MB of
per-platform prebuilds at install time. Both packages remain available in
`@qvac/sdk` for the Node host path.

The bundled `@qvac/rag` dependency is updated to `^0.6.4`.

## [0.13.1] (LLM)

Dependency-maintenance patch. No public API changes.

- `bare-fetch` → `^3.0.1` (transitive-only major; fetch API unchanged; only 3.0.1 header validation, all SDK headers are RFC-valid).
- dev `bare-subprocess` → `^6.1.0` (not shipped to consumers).
- `@qvac/decoder-audio` → `^0.4.0`: removes the deprecated `@qvac/response` package (folded into `@qvac/infer-base`) from the dependency tree, eliminating its exact `bare-events 2.4.2` pin. `decoder-audio@0.4.0`'s `run()` returns `QvacResponse` synchronously; `server/utils/audio/decoder.ts` updated to not `await` it.
- `@qvac/sdk` + `@qvac/bare-sdk` bumped in lockstep.
- Validated by a clean install: no `@qvac/response`, no `bare-events@2.4.2`, no `bare-fetch@2.x`, no `decoder-audio@0.3.x` resolve in the tree.

## [0.13.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.13.0

QVAC SDK 0.13.0 broadens the SDK across video, neural-signal transcription, robot-action models, and desktop packaging while tightening runtime behavior for local-first applications. This release also improves error reporting, completion metadata, transcription backend stats, mobile compatibility, and dependency shape for consumers that install only the integrations they need.

## Video Generation Adds Image-to-Video

The video API now supports image-to-video generation for Wan image-to-video pipelines. Consumers can provide an initial frame through `init_image` and control denoising with `strength`, making it possible to animate a source image instead of generating entirely from text.

```typescript
import fs from 'node:fs'
import { video } from '@qvac/sdk'

const firstFrame = fs.readFileSync('portrait.png')
const { outputs } = video({
  modelId,
  mode: 'img2vid',
  prompt: 'the subject slowly turns and smiles, cinematic lighting',
  init_image: firstFrame,
  strength: 0.85
})

const buffers = await outputs
fs.writeFileSync('output.avi', buffers[0])
```

This change also moves video dimension validation to the SDK schema boundary. Width and height now need to be multiples of 16, so invalid dimensions fail before they reach the native addon.

**Before:**

```typescript
video({ modelId, mode: 'txt2vid', prompt: '...', width: 520, height: 264 })
```

**After:**

```typescript
video({ modelId, mode: 'txt2vid', prompt: '...', width: 528, height: 272 })
```

## Worker Failures Are Now Typed SDK Errors

Bare worker crashes and SDK shutdown now surface as structured RPC errors instead of ambiguous failures. Applications can distinguish an unexpected worker death from an in-flight request that was cancelled because the SDK is closing.

```typescript
import { WorkerCrashedError, WorkerShutdownError } from '@qvac/sdk'

try {
  await sdk.embed({ modelId, text: 'hi' })
} catch (err) {
  if (err instanceof WorkerCrashedError) {
    console.error(err.exitCode, err.exitSignal)
  } else if (err instanceof WorkerShutdownError) {
    console.error('The SDK closed while this request was in flight.')
  }
}
```

## Electron Apps Can Tree-Shake Native Addons

The new Electron Forge plugin helps packaged desktop apps include only the native addon trees needed by their QVAC configuration. This reduces accidental bundling of unused prebuilds and keeps app packages closer to the target platform set.

```typescript
const QvacForgePlugin = require('@qvac/sdk/electron-forge')

module.exports = {
  packagerConfig: { name: 'MyApp' },
  plugins: [
    new QvacForgePlugin({
      configPath: './qvac.config.json',
      hosts: ['darwin-arm64', 'darwin-x64'],
      logLevel: 'info'
    })
  ]
}
```

## Completion and Transcription Metadata Are More Precise

Completion final results now report `stopReason: "length"` when generation stops because the token budget was exhausted, and `stopReason: "cancelled"` when a request is cancelled. Natural end-of-sequence completions remain backwards-compatible by leaving `stopReason` unset.

Whisper transcription metadata now exposes backend and GPU stats in the final stats frame. Applications that surface performance diagnostics can show whether work ran on CPU or GPU and, where supported, report GPU memory information.

```typescript
for await (const ev of sdk.transcribe({ modelId, audioChunk, metadata: true })) {
  if (ev.done && ev.stats) {
    console.log(ev.stats.backendDevice)
    console.log(ev.stats.backendId)
    console.log(ev.stats.gpuMemTotalMb)
    console.log(ev.stats.gpuMemFreeMb)
  }
}
```

## Neural-Signal and Robot-Action APIs Are Available

The SDK now includes BCI transcription backed by whisper.cpp. It supports both batch transcription from a `.bin` path or `Uint8Array`, and streaming duplex sessions over neural-signal chunks.

```typescript
import { loadModel, bciTranscribe, bciTranscribeStream, BCI_WINDOWED } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc: BCI_WINDOWED })
const text = await bciTranscribe({ modelId, neuralData: './signal.bin' })

const session = await bciTranscribeStream({ modelId, emit: 'delta' })
session.write(chunk)
session.end()

for await (const token of session) {
  process.stdout.write(token)
}
```

This release also integrates the pi05 VLA model path for robot-action inference. The VLA API can inspect model hparams, preprocess camera frames, and run action generation with the required image, token, mask, and noise inputs.

```typescript
import { loadModel, vla, vlaHparams, vlaPreprocessImage, PI05_BASE_Q_AGGRESSIVE } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc: PI05_BASE_Q_AGGRESSIVE, modelType: 'ggml-vla' })
const { hparams } = await vlaHparams({ modelId })
const size = hparams.visionImageSize
const images = [cam0, cam1, cam2].map((px) => vlaPreprocessImage(px, w, h, { size }))

const { actions } = await vla({
  modelId,
  images,
  imgWidth: size,
  imgHeight: size,
  state: new Float32Array(0),
  tokens,
  mask,
  noise
})
```

## Runtime Fixes and Dependency Cleanup

Same-model requests are now serialized through a per-model FIFO queue, which prevents concurrent requests for the same model kind and ID from stepping on each other. Delegated inference also waits for a cold DHT before connecting and categorizes connect failures more clearly, making peer connection failures easier to diagnose.

Several compatibility fixes landed across mobile and bundler environments. The SDK strips multi-GPU config on mobile, avoids exiting in-process Bare hosts when closing the bare client, prevents Android Parakeet GPU backend discovery, fixes Bare config loading through `require()`, and keeps the models subpath compatible with Metro. Dependency metadata was also cleaned up so optional integrations are modeled as optional peer dependencies rather than always-installed optional dependencies.

## Model Registry Updates

This release adds new first-class constants for BCI, image-to-video, multimodal LLMs, Parakeet, Chatterbox TTS, and pi05 VLA usage. The full list is included below so consumers can update imports directly.

### Added Models

```text
BCI_EMBEDDER
BCI_WINDOWED
CLIP_VISION_H
MMPROJ_GEMMA4_2B_MULTIMODAL_Q8_0
MMPROJ_QWEN3_5_0_8B_MULTIMODAL_Q8_0
PARAKEET_EOU_120M_V1_Q4_0
PARAKEET_SORTFORMER_4SPK_V1_Q4_0
PARAKEET_TDT_0_6B_V3_Q4_0
PI05_BASE_Q_AGGRESSIVE
QWEN3_5_0_8B_MULTIMODAL_Q6_K
SMOLLM2_360M_INST_Q8
TTS_S3GEN_EN_CHATTERBOX_Q4_0
TTS_S3GEN_EN_CHATTERBOX_Q5_0
TTS_S3GEN_EN_CHATTERBOX_Q8_0
TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q4_0
TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q5_0
TTS_S3GEN_MULTILINGUAL_CHATTERBOX_Q8_0
TTS_T3_MULTILINGUAL_CHATTERBOX_Q5_0
TTS_T3_TURBO_EN_CHATTERBOX_Q5_0
WAN2_1_I2V_14B_Q4_K_M
WAN2_1_I2V_14B_Q4_K_M_1
```

## [0.12.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.12.2

This patch release unblocks React Native and BareKit apps that bundle `@qvac/sdk` or `@qvac/bare-sdk`. Metro and Bare static analysis no longer reject the config loader, and clients can import the model registry through a dedicated subpath without pulling the full SDK graph into the bundle.

## New APIs

### `@qvac/sdk/models` and `@qvac/bare-sdk/models` subpaths

React Native apps that only need model constant names previously had to import from the package root, which dragged server-side modules into Metro. v0.12.2 adds a `./models` export on both `@qvac/sdk` and `@qvac/bare-sdk` so you can depend on the registry alone.

```typescript
import { LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/sdk/models'
// or on Bare-only clients:
import { LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/bare-sdk/models'
```

## Bug Fixes

### Bare config loader works under Metro static analysis

BareKit and Expo consumers could fail at bundle time with errors such as `Invalid call: import(filePath)` when the SDK resolved `qvac.config.js`. The Bare config loader used dynamic `import()` with a runtime path, which Metro and Bare reject because the target is not a string literal.

v0.12.2 loads `.js` and `.json` config files with `require(filePath)` instead, which satisfies static analysis while keeping the same resolution order (`QVAC_CONFIG_PATH`, then project-root `qvac.config.js` / `qvac.config.json`, then defaults). Supported extensions are centralized in `SUPPORTED_CONFIG_FILE_EXTS` so discovery and validation stay aligned. TypeScript config files (`.ts`) are explicitly rejected on the Bare path with a clear error — use `.js` or `.json` in RN/Bare projects.

## [0.12.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.12.1

This is a patch release on top of v0.12.0. It surfaces two new error classes so callers can distinguish a crashed bare worker from an in-flight call cancelled by SDK shutdown, and it fixes a Qwen 3.5/3.6 tool-call regression where capitalised booleans were silently dropping the entire tool call.

## New APIs

### Distinguish bare worker crashes from shutdown cancellations

Calls made through a bare worker (e.g. `sdk.embed`, `sdk.complete`) previously rejected with a generic RPC error if the worker process died mid-request or if `sdk.close()` was called while the request was in flight. Both cases looked identical to callers, so retry/UX logic had to guess.

v0.12.1 introduces two structured RPC errors that propagate from the worker bridge:

- `WorkerCrashedError` — the bare worker died unexpectedly. Exposes `exitCode` and `exitSignal` so you can tell a SIGKILL from a clean non-zero exit and decide whether to respawn.
- `WorkerShutdownError` — the SDK is shutting down (`sdk.close()` was called) while this request was still in flight. Safe to swallow on intentional teardown; surfaces an actionable label for callers who want to log it.

```typescript
import { WorkerCrashedError, WorkerShutdownError } from '@qvac/sdk'

try {
  await sdk.embed({ modelId, text: 'hi' })
} catch (err) {
  if (err instanceof WorkerCrashedError) {
    // err.exitCode, err.exitSignal — worker died, decide whether to respawn.
  } else if (err instanceof WorkerShutdownError) {
    // SDK is shutting down; this call was cancelled by close().
  }
}
```

Existing `catch (err)` blocks that don't narrow by class continue to work unchanged — the new classes both extend the same RPC error base.

## Bug Fixes

### Qwen 3.5/3.6 tool calls with capitalised booleans no longer drop silently

Qwen 3.5/3.6 (the default tool-calling family) intermittently emits Python-style `True` / `False` for `boolean` parameters instead of the JSON-strict `true` / `false`. The qwen35 parser only accepted the exact lowercase literals, so coercion threw, the parser returned an empty `toolCalls` array, and the raw `<tool_call>…</tool_call>` markup leaked into the assistant's final text answer — there was no `PARSE_ERROR`, the tool call just vanished.

v0.12.1 lowercases the value before comparing in the boolean coercion path, so `True`, `False`, `TRUE`, and `FALSE` all coerce correctly. Genuinely invalid values (`maybe`, `0`, `null`) still throw `PARSE_ERROR` — the relaxation is intentionally scoped to casing. Other tool-call dialects are unaffected.

## [0.12.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.12.0

This release expands the SDK into new modalities and tightens the Bare distribution story. You can now run vision-language-action inference (SmolVLA), image classification, and text-to-video generation from the same SDK surface that already handles LLMs and diffusion. TTS moves from the ONNX stack to `@qvac/tts-ggml`, Parakeet transcription advances to the 0.6.0 GGUF backend, and a new `@qvac/bare-sdk` package lets Bare workers register only the plugins they need. Tooling consumers get `@qvac/sdk/commands` for bundling and verification, the model registry picks up Gemma 4 and Qwen 3.5/3.6 multimodal constants, and several mobile and delegation fixes land alongside the feature work.

## Breaking Changes

### TTS migrates from ONNX to tts-ggml

The SDK TTS plugin now targets `@qvac/tts-ggml` instead of `@qvac/tts-onnx`. The old multi-file ONNX Chatterbox layout — separate speech encoder, embed tokens, conditional decoder, and language model paths — is replaced by single GGUF constants and a simpler load path.

**Before:**

```typescript
await loadModel({
  modelSrc: TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX.src,
  modelType: 'tts',
  modelConfig: {
    ttsEngine: 'chatterbox',
    language: 'en',
    ttsSpeechEncoderSrc: TTS_MULTILINGUAL_SPEECH_ENCODER_CHATTERBOX.src,
    ttsEmbedTokensSrc: TTS_MULTILINGUAL_EMBED_TOKENS_CHATTERBOX.src,
    ttsConditionalDecoderSrc: TTS_MULTILINGUAL_CONDITIONAL_DECODER_CHATTERBOX.src,
    ttsLanguageModelSrc: TTS_MULTILINGUAL_LANGUAGE_MODEL_CHATTERBOX.src
  }
})
```

**After:**

```typescript
import { TTS_S3GEN_MULTILINGUAL_CHATTERBOX } from '@qvac/sdk'

await loadModel({
  modelSrc: TTS_S3GEN_MULTILINGUAL_CHATTERBOX,
  modelType: 'tts'
})
```

New registry constants cover Chatterbox and Supertonic variants in GGUF form (`TTS_S3GEN_*`, `TTS_T3_*`, `TTS_*_SUPERTONIC_*`).

### Parakeet advances to 0.6.0 GGML

Building on the 0.11.0 single-file GGUF migration, Parakeet now targets `@qvac/transcription-parakeet` 0.6.0. Per-variant `modelType` discriminators and multi-file encoder/decoder/vocab fields are gone — pass a single GGUF constant and the addon detects TDT, CTC, EOU, or Sortformer from metadata.

**Before:**

```typescript
await loadModel({
  modelType: 'parakeet',
  modelConfig: {
    modelType: 'tdt',
    parakeetEncoderSrc: PARAKEET_TDT_ENCODER_INT8,
    parakeetDecoderSrc: PARAKEET_TDT_DECODER_INT8,
    parakeetVocabSrc: PARAKEET_TDT_VOCAB,
    parakeetPreprocessorSrc: PARAKEET_TDT_PREPROCESSOR
  }
})
```

**After:**

```typescript
import { PARAKEET_TDT_0_6B_V3_Q8_0 } from '@qvac/sdk'

await loadModel({
  modelSrc: PARAKEET_TDT_0_6B_V3_Q8_0,
  modelType: 'parakeet'
})
```

### `@qvac/bare-sdk` requires explicit plugin registration

Bare consumers that previously called `getRPC()` against the full `@qvac/sdk` worker must switch to `@qvac/bare-sdk` and register only the plugins their worker uses. The slim package ships no built-in addon dependencies — unregistered calls raise `WorkerPluginsNotRegisteredError`.

**Before:**

```typescript
import { getRPC } from '@qvac/sdk'

const rpc = await getRPC()
await rpc.loadModel({/* any built-in modelType works */})
```

**After:**

```typescript
import { plugins } from '@qvac/bare-sdk'
import { nmtPlugin } from '@qvac/bare-sdk/nmtcpp-translation/plugin'
import { llmPlugin } from '@qvac/bare-sdk/llamacpp-completion/plugin'

const sdk = plugins([nmtPlugin, llmPlugin])

await sdk.loadModel({
  modelSrc: BERGAMOT_EN_FR,
  modelType: 'nmt'
})
```

Install matching addon packages (`@qvac/translation-nmtcpp`, `@qvac/llm-llamacpp`, etc.) alongside `@qvac/bare-sdk`. `@qvac/sdk` remains the right choice for Node and Expo apps that want the full default worker.

### react-native-bare-kit peer widened to ^0.14.0

Mobile consumers should upgrade `react-native-bare-kit` to `^0.14.0` alongside `@qvac/sdk@0.12.0`. Pinning `0.12.x` will fail peer resolution.

## New APIs

### Vision-language-action with SmolVLA

Load a SmolVLA model from the registry and run robot action inference with image preprocessing helpers:

```typescript
import {
  loadModel,
  vla,
  vlaHparams,
  vlaPreprocessImage,
  vlaPadState,
  SMOLVLA_LIBERO_VISION_Q8
} from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: SMOLVLA_LIBERO_VISION_Q8,
  modelType: 'vla',
  modelConfig: { backend: 'auto' }
})

const { hparams } = await vlaHparams({ modelId })
const image = vlaPreprocessImage(pixels, width, height, {
  size: hparams.visionImageSize
})
const state = vlaPadState(robotState, hparams.maxStateDim)

const { actions, actionDim, chunkSize } = await vla({
  modelId,
  images: [image],
  imgWidth: hparams.visionImageSize,
  imgHeight: hparams.visionImageSize,
  state,
  tokens,
  mask
})
```

### Image classification

Classify JPEG/PNG buffers or raw RGB bytes with bundled MobileNetV3-Small or a custom GGUF:

```typescript
import { loadModel, classify } from '@qvac/sdk'

const modelId = await loadModel({
  modelType: 'classification',
  modelConfig: { topK: 3 }
})

const results = await classify({ modelId, image: jpegBytes })
// → [{ label: "food", confidence: 0.91 }, ...]
```

### Text-to-video generation

Generate video frames from text prompts using WAN models:

```typescript
import { video } from '@qvac/sdk'

const run = video({
  modelId,
  mode: 'txt2vid',
  prompt: 'a cat surfing a wave at sunset',
  width: 480,
  height: 832,
  video_frames: 17,
  fps: 16,
  steps: 20
})

for await (const tick of run.progressStream) {
  console.log(`step ${tick.step}/${tick.totalSteps}`)
}

const frames = await run.outputs
```

### `@qvac/sdk/commands` for bundling and verification

Programmatic access to worker bundling and prebuild verification — the same primitives `qvac bundle` and `qvac verify bundle` use:

```typescript
import { bundleSdk, verifyBundle } from '@qvac/sdk/commands'

await bundleSdk({ projectRoot: process.cwd(), configPath: './qvac.config.json' })
await verifyBundle({
  projectRoot: process.cwd(),
  addonsSource: './qvac/worker.bundle.js',
  hosts: ['android-arm64', 'ios-arm64']
})
```

### RAG cancellation detection

Detect cancelled RAG operations without importing `@qvac/rag/errors`:

```typescript
import { RAG_ERROR_CODES } from '@qvac/sdk'

if (err.code === RAG_ERROR_CODES.OPERATION_CANCELLED) {
  // ingest was cancelled
}
```

### Diffusion flash attention toggle

`modelConfig.diffusion_fa` enables per-transformer flash attention on diffusion models (default on as of `@qvac/diffusion-cpp@0.8.0`). The deprecated `flux_flow` prediction mode is removed.

### Standalone ESRGAN device reporting

The standalone upscaler now forwards `device` from load config and exposes `backendDevice` in upscale stats.

### Expo plugin hoisted SDK resolution

Expo config plugins resolve `@qvac/sdk` from ancestor `node_modules` directories, fixing monorepo layouts where the SDK is hoisted above the app root.

### Completion prompt token counts and context overflow

LLM completion now surfaces real input token counts in stats and throws a typed `ContextOverflowError` when the prompt exceeds the model context window — including across the Bare RPC boundary:

```typescript
import { ContextOverflowError } from '@qvac/sdk'

const run = sdk.completion({/* ... */})
try {
  const final = await run.final
  console.log(final.stats?.promptTokens)
} catch (err) {
  if (err instanceof ContextOverflowError) {
    console.warn(`prompt of ${err.promptTokens} tokens exceeded ${err.ctxSize}`)
  }
}
```

## Bug Fixes and Reliability

- Bare delegated RPC now routes through the model registry instead of ad-hoc connection state.
- `@qvac/sdk` builds cleanly under both Bun and npm.
- Suspend/resume lifecycle ordering is corrected in the runtime.
- Snap-packaged apps use the common directory for QVAC home.
- SDK `peerDependencies` on Holepunch libraries are removed; CI enforces the expected peer ranges instead.
- `@qvac/rag` and `@qvac/registry-client` bump to `^0.6.0`.

## Model Registry

The registry sync adds Gemma 4 and Qwen 3.5/3.6 multimodal LLM/VLM constants, expands Bergamot translation pairs, introduces Parakeet 0.6.0 GGUF constants, and replaces ONNX TTS constants with tts-ggml equivalents.

### Added

```
GEMMA4_31B_MULTIMODAL_Q4_K_M
GEMMA4_2B_MULTIMODAL_Q4_K_M
QWEN3_5_0_8B_MULTIMODAL_Q4_K_M
QWEN3_6_27B_MULTIMODAL_Q4_K_XL
TTS_S3GEN_MULTILINGUAL_CHATTERBOX
TTS_T3_MULTILINGUAL_CHATTERBOX_Q4_0
TTS_EN_SUPERTONIC_Q8_0
PARAKEET_TDT_0_6B_V3_Q8_0
(and 60+ more — see models.md)
```

### Updated

```
BERGAMOT_EN_BG
BERGAMOT_EN_HR
BERGAMOT_EN_NL
BERGAMOT_METADATA_13
```

## [0.11.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.11.0

This release completes the request-lifecycle and cancellation overhaul that began in
0.10.0: every long-running SDK call — `completion`, `embed`, `transcribe`,
`transcribeStream`, `translate`, `finetune`, `loadModel`, `downloadAsset`, and the
cancellable `rag` operations — now flows through a unified `RequestRegistry`, exposes
its `requestId` synchronously on the returned promise, and can be cancelled
individually with `cancel({ requestId })`. The wire envelope for `cancel(...)` is
consolidated to two shapes, two legacy call signatures are removed, and the SDK gains
typed `instanceof` for policy/cancel errors across the RPC boundary. Alongside the
lifecycle work, this release adds Harmony / Qwen3.5 / Gemma4 tool-call dialects,
FLUX.2 multi-reference fusion and per-call LoRA on diffusion, ESRGAN upscaling (both
as a post-step and as a standalone `upscale()` API), Whisper VAD and end-of-turn
events, multi-GPU `split-mode` / `tensor-split` / `main-gpu` on the LLM and embed
plugins, a `reasoning_budget` knob for Qwen/Gemma reasoning, and a fresh Parakeet
0.4.0 GGUF backend with duplex streaming. The mobile build flow now auto-verifies the
worker bundle through `qvac verify bundle`, and the model registry was regenerated
against the upstream `base-memory` Bergamot fix (dropping the deprecated Marian Opus
constants on the way).

## Breaking Changes

### `unloadModel` no longer auto-closes the Bare worker

On Bare, `unloadModel` used to call `close()` whenever no models or providers were
left, which terminated the worker host on every routine unload. Long-lived Bare
workers either had to avoid `unloadModel` or work around the auto-close.

The default now flips by runtime: Node and Electron preserve the existing
auto-close behaviour (`autoClose: true` by default), while Bare leaves the
connection open (`autoClose: false` by default). Pass the field explicitly to
override.

**Before (Bare):**

```typescript
import { unloadModel } from '@qvac/sdk'

await unloadModel({ modelId })
// RPC connection closed → Bare worker host terminated.
```

**After (Bare):**

```typescript
import { unloadModel } from '@qvac/sdk'

await unloadModel({ modelId })
// Worker survives; opt in to closing explicitly:
await unloadModel({ modelId, autoClose: true })
```

### Parakeet plugin moves to the 0.4.0 single-file GGUF API

`@qvac/transcription-parakeet` 0.4.0 replaced the legacy multi-file ONNX bundle
(encoder + decoder + vocab + preprocessor, plus the CTC / Sortformer variants)
with a single GGUF backed by `qvac-parakeet.cpp`. The SDK plugin now follows
suit: every per-variant `parakeet*Src` field on `modelConfig` is gone, the
`modelType` discriminator is gone, and the addon auto-detects TDT / CTC / EOU /
Sortformer from GGUF metadata.

**Before:**

```typescript
await loadModel({
  modelSrc: PARAKEET_TDT_ENCODER_INT8,
  modelType: 'parakeet',
  modelConfig: {
    parakeetEncoderSrc: PARAKEET_TDT_ENCODER_INT8,
    parakeetDecoderSrc: PARAKEET_TDT_DECODER_INT8,
    parakeetVocabSrc: PARAKEET_TDT_VOCAB,
    parakeetPreprocessorSrc: PARAKEET_TDT_PREPROCESSOR_INT8
  }
})

await loadModel({
  modelSrc: PARAKEET_CTC_FP32,
  modelType: 'parakeet',
  modelConfig: {
    modelType: 'ctc',
    parakeetCtcModelSrc: PARAKEET_CTC_FP32,
    parakeetTokenizerSrc: PARAKEET_CTC_TOKENIZER
  }
})
```

**After:**

```typescript
await loadModel({
  modelSrc: PARAKEET_TDT_0_6B_V3_Q8_0,
  modelType: 'parakeet'
})

await loadModel({
  modelSrc: PARAKEET_CTC_0_6B_Q8_0,
  modelType: 'parakeet'
})
```

The new GGUF constants (`PARAKEET_TDT_0_6B_V3_Q8_0`, `PARAKEET_CTC_0_6B_Q8_0`,
`PARAKEET_SORTFORMER_4SPK_V1_Q8_0`, `PARAKEET_EOU_120M_V1_Q8_0`) are added in
this release; the legacy multi-file constants are gone.

### Two legacy `cancel(...)` call shapes are removed

`cancel({ operation: "downloadAsset", downloadKey, clearCache })` and
`cancel({ operation: "rag", workspace })` are removed because neither carried a
`requestId` and neither can be mechanically back-mapped onto the new two-arm
cancel wire envelope. Callers must migrate to the `requestId`-targeted cancel
path (the primary one in 0.11.0) or to the broad cancel-by-`modelId` escape
hatch.

**Before — downloadAsset:**

```typescript
import { downloadAsset, cancel } from '@qvac/sdk'

const op = downloadAsset({ assetSrc, onProgress })
await cancel({ operation: 'downloadAsset', downloadKey: assetSrc.key, clearCache: true })
```

**After — downloadAsset:** the decorated promise now exposes `op.requestId`
synchronously, and `clearCache` is honoured on the `requestId` path.

```typescript
import { downloadAsset, cancel } from '@qvac/sdk'

const op = downloadAsset({ assetSrc, onProgress })
await cancel({ requestId: op.requestId, clearCache: true })
```

**Before — rag:**

```typescript
import { ragIngest, cancel } from '@qvac/sdk'

ragIngest({ workspace: 'my-workspace', documents })
await cancel({ operation: 'rag', workspace: 'my-workspace' })
```

**After — rag (primary path, by `requestId`):**

```typescript
import { ragIngest, cancel } from '@qvac/sdk'

const op = ragIngest({ workspace: 'my-workspace', documents })
await cancel({ requestId: op.requestId })
```

**After — rag (broad escape hatch, no `requestId` to hand):**

```typescript
import { cancel } from '@qvac/sdk'

// Cancel every in-flight RAG operation running on the embedding model:
await cancel({ modelId: ragEmbeddingModelId, kind: 'rag' })
```

Every other `cancel(...)` shape still works: `cancel({ operation: "inference",
modelId })`, `cancel({ operation: "embeddings", modelId })`, `cancel({ modelId
})`, `cancel({ modelId, kind })`, and `cancel({ requestId })` are all preserved
by the client-side normalisation layer.

## New APIs and Capabilities

### `requestId` exposed synchronously on every cancellable call

Every long-running SDK call now returns a decorated promise (or run handle) that
carries a `requestId` you can read on the same tick the call is dispatched.
That lets you wire a Stop button to a specific in-flight call without racing the
network round-trip. The pattern covers `completion`, `loadModel`, `embed`,
`transcribe`, `transcribeStream`, `translate`, `finetune`, `downloadAsset`, and
the three cancellable RAG ops (`ragIngest`, `ragSaveEmbeddings`, `ragReindex`).

```typescript
import { completion, loadModel, embed, downloadAsset, ragIngest, cancel } from '@qvac/sdk'

const run = completion({ modelId, history })
console.log(run.requestId)

const op = loadModel({ modelSrc: '...' })
console.log(op.requestId) // synchronously, before await
const modelId = await op // legacy unwrap still works

const handle = embed({ modelId, text: 'hello' })
console.log(handle.requestId)
await handle

const download = downloadAsset({ assetSrc, onProgress })
stopButton.onclick = () => cancel({ requestId: download.requestId })
await download // rejects with InferenceCancelledError if cancelled

const ingest = ragIngest({ workspace: 'ws-a', modelId, documents })
console.log(ingest.requestId)
await ingest
```

The non-cancellable RAG ops (`ragChunk`, `ragSearch`, `ragDeleteEmbeddings`,
`ragListWorkspaces`, `ragCloseWorkspace`, `ragDeleteWorkspace`) intentionally do
not decorate — they're fast-path operations that don't register with the
server-side request registry, so a `requestId` would point at nothing.

### Typed errors that survive the RPC boundary

`InferenceCancelledError`, `RequestRejectedByPolicyError`,
`RequestIdConflictError`, and `RequestNotFoundError` are now re-exported from
`@qvac/sdk` and reconstructed on the client side with their typed fields
intact, so `err instanceof RequestRejectedByPolicyError` actually narrows and
`err.modelId` / `err.reason` / `err.requestId` are populated from the
server-side throw.

`RequestRejectedByPolicyError` (code 52420) fires when an admission policy
blocks the request — for example, the worker's default
`oneAtATimePerModel: true` rule for `completion` kind, which promotes the
llama.cpp addon's opaque "job already set" error into a typed framework-level
rejection.

```typescript
import { completion, RequestRejectedByPolicyError } from '@qvac/sdk'

try {
  const run = completion({ modelId, history })
  for await (const event of run.events) {
    /* ... */
  }
} catch (err) {
  if (err instanceof RequestRejectedByPolicyError) {
    showBusy({ modelId: err.modelId, reason: err.reason })
    return
  }
  throw err
}
```

### New broad-cancel sugar and consolidated wire envelope

The `cancel` wire envelope shrinks to two shapes — request-targeted (`{
operation: "request", requestId }`) and broad-by-model (`{ operation: "broad",
modelId, kind? }`). Two new client sugars wrap the broad shape so callers don't
have to think about the wire representation:

```typescript
import { cancel } from '@qvac/sdk'

await cancel({ modelId: 'llama-3.2-1b', kind: 'completion' })
await cancel({ modelId: 'llama-3.2-1b' })
```

### Plugin authors: declare cancel scope per handler

`PluginHandlerDefinition` gains an optional `cancel: { scope, hard? }` field so
plugin authors can declare upfront whether each handler accepts a per-request
cancel token, whether it cancels by model, or whether it has no addon-level
cancel surface at all (soft-cancel only — the registry aborts the signal, the
stream stops yielding, the C++ work runs to completion in the background).

`scope` is `"request" | "model" | "none"`; `hard: true` documents that the
addon-side cancel actually interrupts compute. Plugin manifests that omit the
field still load — it's optional.

```typescript
import { definePlugin, defineHandler } from '@qvac/sdk'

definePlugin({
  manifestVersion: 1,
  handlers: {
    myStream: defineHandler({
      requestSchema,
      responseSchema,
      streaming: true,
      cancel: { scope: 'model', hard: true },
      handler: async function* (request, ctx) {
        /* ... */
      }
    })
  }
})
```

### Multi-GPU `split-mode`, `tensor-split`, and `main-gpu` on LLM and embed

LLM and embed model configs now expose the underlying llamacpp multi-GPU knobs.
LLM uses the canonical hyphenated keys (`"split-mode"`, `"tensor-split"`,
`"main-gpu"`) to mirror the llama.cpp CLI; embed uses the existing camelCase
convention (`splitMode`, `tensorSplit`, `mainGpu`).

```typescript
// LLM
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  modelConfig: {
    'split-mode': 'layer', // "none" | "layer" | "row"
    'tensor-split': '1,1', // proportional split across GPUs
    'main-gpu': 0 // integer index or "integrated" | "dedicated"
  }
})

// Embed
await loadModel({
  modelSrc: EMBEDDING_GEMMA_300M_Q8_0,
  modelType: 'embed',
  modelConfig: {
    splitMode: 'layer',
    tensorSplit: '1,1',
    mainGpu: 0
  }
})
```

### Whisper VAD and end-of-turn events on `transcribeStream`

`transcribeStream` gains a conversational mode opted into via `emitVadEvents:
true`. The session yields a discriminated event stream that includes live
voice-activity probabilities and turn boundaries, so apps can build push-to-talk
or barge-in UX without poll-the-text hacks.

```typescript
import { transcribeStream } from '@qvac/sdk'

const session = await transcribeStream({
  modelId: 'whisper-base',
  emitVadEvents: true,
  endOfTurnSilenceMs: 800,
  vadRunIntervalMs: 100
})

for await (const event of session) {
  if (event.type === 'vad') console.log('speaking:', event.speaking, event.probability)
  else if (event.type === 'endOfTurn')
    console.log('turn ended after', event.silenceDurationMs, 'ms')
  else if (event.type === 'text') process.stdout.write(event.text)
}

session.write(audioChunk)
session.end()
```

`TranscribeStreamEvent`, `VadStateEvent`, `EndOfTurnEvent`, and
`TranscribeStreamConversationSession` are new exported types. The existing
text-only, segment, and audio-chunk overloads are unchanged.

### Parakeet duplex streaming with EOU events

The new parakeet plugin (see Breaking Changes) ships a duplex
`transcribeStream` session that mirrors the whisper one. EOU model checkpoints
surface as `{ type: "endOfTurn" }` events on the same iterator as `{ type:
"text" }`.

```typescript
const session = await transcribeStream({
  modelId,
  parakeetStreamingConfig: {
    chunkMs: 1000,
    emitPartials: true
  }
})

ffmpeg.stdout.on('data', (chunk: Buffer) => session.write(chunk))

for await (const event of session) {
  switch (event.type) {
    case 'text':
      process.stdout.write(event.text)
      break
    case 'endOfTurn':
      console.log('\n[endOfTurn] turn boundary detected\n')
      break
  }
}
```

Per-call streaming overrides — `chunkMs`, `historyMs`, `leftContextMs`,
`rightLookaheadMs`, `emitPartials`, `emitEnergyVad` — are accepted on
`parakeetStreamingConfig` and fall back to their `parakeetConfig.streaming*`
load-time counterparts.

### Harmony, Qwen3.5, and Gemma4 tool-call dialects

`toolDialect` now covers `"hermes" | "pythonic" | "json" | "harmony"`, plus
auto-detected `qwen35` and `gemma4` parsers. Harmony adds first-class support
for GPT-OSS models — including streaming the final-channel content
incrementally instead of buffering until `<|return|>`, so long GPT-OSS responses
no longer stall — and fixes a regression where protocol markers
(`<|channel|>analysis<|message|>...`, `<|start|>assistant`, `<|return|>`) were
leaking into `contentDelta`. Qwen3.5 covers the Pythonic-XML
`<tool_call><function=NAME><parameter=KEY>...</parameter></function></tool_call>`
framing; Gemma4 covers the native
`<|tool_call>call:NAME{key:<|"|>val<|"|>,...}<tool_call|>` framing.

```typescript
import { completion, type ToolDialect } from '@qvac/sdk'

const result = completion({
  modelId, // gpt-oss-20b-Q4_K_M auto-routes to "harmony"
  history,
  tools,
  toolDialect: 'harmony' // optional explicit override
})

const dialect: ToolDialect = 'harmony'
```

Qwen3.5 / Qwen3.6 and Gemma4 are auto-detected from the model name; the parsers
ship without any caller-side wiring. The `harmony` parser also surfaces
malformed-JSON, unknown-tool, and non-object payloads as structured
`ToolCallError`s instead of silently dropping the event.

### `reasoning_budget` knob for thinking models

`@qvac/llm-llamacpp@0.20.0` introduced a `reasoning_budget` parameter that gates
how much "thinking" a reasoning model is allowed to produce: `-1` =
unrestricted, `0` = disabled. The SDK exposes it both as a load-time default on
`LlmConfig` and as a per-request override on `GenerationParams`.

```typescript
import { loadModel, completion } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/models/Qwen3.5-7B-Instruct-Q4_K_M.gguf',
  modelType: 'llm',
  modelConfig: { ctx_size: 4096, reasoning_budget: -1 }
})

const run = completion({
  modelId,
  history: [{ role: 'user', content: 'Think step by step.' }],
  generationParams: { reasoning_budget: 0 } // override per-request
})
```

The same bump fixes a regression where `system_prompt` (a JS-only
`completion-stream.ts` field) was being forwarded to the C++ arg parser as
`--system-prompt`, which had been removed in llamacpp 8189+ — model loads were
failing outright until this fix landed.

### FLUX.2 multi-reference fusion and per-call LoRA for diffusion

The diffusion API gains FLUX.2 multi-reference fusion (`init_images:
Uint8Array[]`, mutually exclusive with the existing single `init_image`), FLUX.2
reference-image tunables (`increase_ref_index`, `auto_resize_ref_image`), and a
per-call `lora` field that takes an absolute filesystem path. A new load-time
`lora_apply_mode` controls whether the adapter is fused permanently into the
model or applied per-call (`"auto" | "immediately" | "at_runtime"`).

```typescript
const refA = fs.readFileSync('scientist-a.jpg')
const refB = fs.readFileSync('scientist-b.jpg')
const { outputs } = diffusion({
  modelId,
  prompt: 'a portrait using most visual traits from @image1 and the eyes from @image2',
  init_images: [refA, refB],
  width: 768,
  height: 768
})

const { outputs: loraOutputs } = diffusion({
  modelId,
  prompt: 'a watercolor cat',
  lora: '/home/user/loras/watercolor.safetensors'
})

await loadModel(modelSrc, {
  modelType: 'diffusion',
  modelConfig: { prediction: 'flux2_flow', lora_apply_mode: 'immediately' }
})
```

Relative LoRA paths are rejected: the SDK runs across processes with differing
cwds, so absolute paths (POSIX, Windows drive-letter, or UNC) are the only safe
shape.

### ESRGAN upscaling — post-step and standalone

Two new paths land for ESRGAN upscalers. The first attaches an upscaler to a
diffusion model and runs it as a post-step on every generated image. The second
loads an ESRGAN file as a standalone `upscale()`-only model so consumers can
feed an arbitrary PNG or JPEG into the SDK and get an upscaled image back —
without standing up a full diffusion pipeline.

```typescript
// Post-step upscale during diffusion
const modelId = await loadModel({
  modelSrc: SD_V2_1_1B_Q8_0,
  modelType: 'diffusion',
  modelConfig: {
    prediction: 'v',
    upscaler: {
      type: 'esrgan',
      model_src:
        'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth',
      tile_size: 128
    }
  }
})

const { outputs } = diffusion({
  modelId,
  prompt: 'an illustrated red fox portrait',
  width: 128,
  height: 128,
  upscale: { repeats: 2 }
})
```

```typescript
// Standalone upscale — no diffusion model required
import { upscale, loadModel, REALESRGAN_X4PLUS_ANIME_6B } from '@qvac/sdk'

const modelId = await loadModel(REALESRGAN_X4PLUS_ANIME_6B, {
  modelType: 'diffusion',
  modelConfig: {
    mode: 'upscale',
    upscaler: { tile_size: 128 }
  }
})

const { outputs, stats } = upscale({
  modelId,
  image: pngBytes, // Uint8Array (PNG/JPEG)
  repeats: 1 // each pass multiplies dims by the model's native scale factor
})

const [upscaledPng] = await outputs
console.log(await stats) // { upscaleMs, totalUpscaleMs, width, height, totalPixels, repeats, ... }
```

Calling `upscale()` against a model that wasn't loaded with `mode: "upscale"`
raises `ModelOperationNotSupportedError` upfront, and loading a diffusion model
with `modelConfig.upscaler` set but `model_src` missing fails fast with a
structured `ModelLoadFailedError` instead of letting the native addon error
mid-load.

### Mobile build flow auto-verifies the worker bundle

Expo prebuild now runs `qvac verify bundle` against the emitted
`worker.mobile.bundle.js` before copying it into the SDK's `dist/`. The flow is
`runBundler → assert bundle exists → runVerifier → copyFileSync`, so the SDK
`dist/worker.mobile.bundle.js` only updates when verification passes. Failure
preserves the last known-good artifact and fails Expo prebuild fast with a new
`BundleVerificationFailedError` (code 50609).

If a `qvac.config.{json,js,mjs,ts}` is present, ABI checks are pinned to its
`bareRuntimeVersion`; without config, the CLI auto-detects from `node_modules`
(`bare-runtime` → `bare`) and falls through to a warning only when neither is
installed. `@qvac/cli` peer dep range moves from `^0.2.4` to `^0.4.0` — the
first version that ships `qvac verify bundle` — with the existing npx fallback
still in place for consumers that don't pin the dep.

Pear consumers aren't auto-wired yet — run `qvac verify bundle --addons-source
./node_modules --host <host> --config qvac.config.json` manually before `pear
stage` / `pear run`.

### `cancelFinetune` is now fire-and-forget

`cancelFinetune(modelId)` used to await the addon's cancel flip before
resolving. It now fires a synchronous registry cancel and returns immediately;
the actual `model.cancel()` runs out-of-band via the new context's abort
listener. The result shape is unchanged (`status: "CANCELLED"` still
populated), but workbench / CLI / external consumers that gated subsequent
calls on cancel-resolution timing should switch to `await cancel({ requestId
})`, which has been synchronous-after-abort since the lifecycle work began.

## Bug Fixes

### Delegated inference connect is fast again

The `loadModel.delegation.connection` regression introduced in 0.10.0 — where
`@qvac/sdk` 0.9.0 → 0.10.0 took the consumer-side connect from ≈2.5s to ≈8.3s
on first delegated call — is fixed by dropping the explicit `await
swarm.dht.fullyBootstrapped()` block before `dht.connect()` in
`ensureRPCConnection`. The SDK's normal init path already warms the routing
table via `getSwarm()` during registry initialisation, so the explicit guard
was redundant. Measured cold-start connect mean drops from 3.82s back down to
1.18s (≈3.2× faster) on the same hardware and network.

### KV cache priming no longer wastes a token

`initSystemPromptCache` used to start generation and then race the first output
token against a cancel. That always produced one token of unnecessary work and
relied on a fragile output/cancel race. The SDK now uses the addon's new
`prefill: true` runtime option (in `@qvac/llm-llamacpp ^0.17.3`) so priming
ingests the prompt and tools into the KV cache without producing any output
tokens. `initSystemPromptCache` resolves as soon as priming finishes.

### React Native duplex RPC no longer uses Node-only `Buffer`

The RN duplex RPC path was using Node's `Buffer` global, which isn't available
on Hermes. The path now uses `Uint8Array` end-to-end so mobile consumers can
use duplex streaming (transcribe, parakeet, tts) without hitting `Buffer is
not defined`.

### SDK bundles its own `worker.js` for packaged consumers

Apps consuming the SDK from a bundler (Metro, esbuild, webpack) were missing
`worker.js` from the published package, so consumers had to hand-copy it. The
package now ships `worker.js` alongside `worker.mobile.bundle.js` so packaged
consumers no longer need extra bundling steps.

### Dedup of stateful Holepunch singletons

The SDK and `@qvac/registry-client` had drifting declarations for
`corestore`, `hyperblobs`, `hyperdb`, and `hyperswarm`: the SDK declared them
as `peerDependencies`, the registry client declared them as hard
`dependencies`, and the version ranges didn't match. The mismatch caused npm
to install duplicate copies, producing separate DHT nodes and broken
connectivity. Bumping `@qvac/registry-client` to `^0.5.0` (where those libs
move to `peerDependencies`) and `@qvac/embed-llamacpp` to `^0.16.0` and
`@qvac/transcription-whispercpp` to `^0.7.0` completes the dedup chain.

## Model Registry Changes

The Bergamot translation pairs `BERGAMOT_EN_IT` and `BERGAMOT_ES_EN` were
pinned to the buggy `tiny` variant, which caused leading `"- "` hallucinations
on short inputs and an en→it quality regression (~3 pp `chrF++` drop direct,
~33 pp via Spanish pivot). The registry was regenerated against the upstream
`base-memory` Bergamot fix (synced to the DHT on 2026-05-05); paths now point
at `bergamot-{enit,esen}/2026-04-28/...` and `expectedSize` flipped from
17.1 MB to 30.1 MB on both pairs, confirming the switch landed.

The regeneration also picked up the auto-deprecation of the 32 Marian Opus NMT
entries (`NMT_Q0F16` through `NMT_Q0F16_9`, `NMT_Q4_0` through `NMT_Q4_0_21`)
that were superseded earlier in the release line. A separate fix corrects the
Bergamot vocab being re-downloaded on every `loadModel` for shared-vocab pairs
— the shared vocab is now cached and reused.

### Added

```
PARAKEET_TDT_0_6B_V3_Q8_0
PARAKEET_CTC_0_6B_Q8_0
PARAKEET_SORTFORMER_4SPK_V1_Q8_0
PARAKEET_EOU_120M_V1_Q8_0
```

### Removed

```
NMT_Q0F16 through NMT_Q0F16_9 (10 entries)
NMT_Q4_0 through NMT_Q4_0_21 (22 entries)
```

The legacy multi-file Parakeet constants (`PARAKEET_TDT_ENCODER_INT8`,
`PARAKEET_TDT_DECODER_INT8`, `PARAKEET_TDT_VOCAB`, `PARAKEET_TDT_PREPROCESSOR_INT8`,
`PARAKEET_CTC_FP32`, `PARAKEET_CTC_TOKENIZER`, etc.) are gone alongside the
plugin migration — see Breaking Changes above for the migration path.

## Tests and Infrastructure

- E2E bootstrap was scoped down to only the dependencies required by the
  filtered test set, shortening cold CI runs.
- Multi-GPU integration tests are now skipped on mobile (real multi-GPU hardware
  isn't represented in the mobile farm; tests are validated against the
  shared-dev `2× RTX 5090` rig in CI logs).
- `@qvac/tts-onnx` bumped to `0.9.0` and `@qvac/transcription-parakeet` to
  `0.5.0` to match the addon-side releases that land in this SDK version.

## [0.10.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.10.2

This is a hotfix release that restores delegated-inference connection performance to the level it was at in v0.9.0. No API or model changes — drop-in replacement for v0.10.1.

## Bug Fixes

### Delegated connect no longer waits for full DHT bootstrap

Consumers using `loadModel({ delegate: true, ... })` against a remote provider were spending ~2.5–3s longer per connection in v0.10.0/0.10.1 than in v0.9.0. Profiler traces from the Workbench team showed `loadModel.delegation.connection` regressing from ~2.5s (v0.9.0) to ~8.3s (v0.10.0) on the same machine and network.

The cause was a serial `await swarm.dht.fullyBootstrapped()` call that was added to the consumer's connect path in the v0.10.0 redesign. `dht.fullyBootstrapped()` only resolves once Hyperdht has populated its full routing table, which is a slow process from a cold swarm — and on a hot swarm `dht.connect(publicKey)` already drives the lookups it needs internally, so the explicit wait is redundant. Removing it lets the connection use the DHT in whatever state it's in at call time, exactly the way it did in v0.9.0.

The DHT routing table is still populated lazily as `dht.connect()` issues lookups, so cold-swarm correctness is unchanged — `PEER_NOT_FOUND` for non-existent peers and connection timeouts for unreachable ones both still fire on the same code path. The fallback-to-local behaviour for `loadModel` is unaffected; only the hot-path latency improves.

Local benchmarks (10 consumer↔provider runs each, against the published v0.10.1 baseline):

| Build              | Mean connection time | p50   | p95   |
| ------------------ | -------------------- | ----- | ----- |
| v0.10.1 (baseline) | 3.82s                | 3.71s | 4.94s |
| v0.10.2 (this fix) | 1.18s                | 1.12s | 1.49s |

That's ~3.2× faster on average and brings cold delegated `loadModel` back below the v0.9.0 numbers.

If you were on v0.10.0 or v0.10.1 and had pinned around the regression (custom timeouts, retry shims, falling back to local inference earlier than necessary), you can drop those workarounds.

## [0.10.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.10.1

This patch release adds a new tool-call dialect for OpenAI's `gpt-oss` (Harmony) models, fixes a regression that caused Bergamot translation models to re-download their vocab files on every `loadModel`, and refreshes the model registry with updated Bergamot translation pairs and the removal of deprecated Marian Opus entries.

## New APIs

### Harmony tool-call dialect for `gpt-oss`

`completion()` now supports a fourth tool-call dialect, `"harmony"`, used by OpenAI's `gpt-oss` family of models. The new dialect is wired into the same streaming/event surface as the existing dialects (`hermes`, `pythonic`, `json`), so tool calls emitted in Harmony frames are parsed and surfaced through the standard `CompletionEvent` stream. `gpt-oss-20b-Q4_K_M` auto-routes to the Harmony dialect; the `toolDialect` parameter is available as an explicit override on any model.

```typescript
import { completion, type ToolDialect } from '@qvac/sdk'

const run = completion({
  modelId, // gpt-oss-20b-Q4_K_M auto-routes to "harmony"
  history,
  tools,
  toolDialect: 'harmony' // optional explicit override
})

const dialect: ToolDialect = 'harmony'
// ToolDialect is now "hermes" | "pythonic" | "json" | "harmony"
```

This release also picks up `@qvac/llm-llamacpp` 0.17.2, which stops the addon from suppressing the `<|call|>` end-of-generation token — required for Harmony tool-call parsing to work end-to-end.

## Bug Fixes

### Bergamot vocab no longer re-downloaded on every `loadModel`

Bergamot translation pairs that share a vocab blob across two file paths (the same SHA-256 under different names) were being collapsed by registry deduplication, which deleted their standalone vocab entries and forced the plugin to re-download the vocab file every time a model was loaded. This release adjusts the dedup pass to preserve any registry entry that is referenced as a companion file in a companion set, restoring the seven shared-vocab entries (`BERGAMOT_FR_EN_VOCAB`, `BERGAMOT_EN_DE_VOCAB`, `BERGAMOT_EN_CS_VOCAB`, `BERGAMOT_ET_EN_VOCAB`, `BERGAMOT_FI_EN_VOCAB`, `BERGAMOT_PL_EN_VOCAB`, `BERGAMOT_PT_EN_VOCAB`) along with their correct `expectedSize`/`sha` lookups.

For `registry://` Bergamot loads with auto-derived vocabs (both non-pivot and pivot), the plugin now skips the separate per-vocab `resolveModelPath` call entirely — the companion-set download already colocates vocabs under `sets/<setKey>/`, and `createModel` derives those paths via `deriveColocatedBergamotVocabPaths`. This eliminates redundant flat-cache downloads without changing the contract for `pear://` sources or user-supplied vocab overrides, and is locked behind unit tests in `nmtcpp-resolve-vocab.test.ts`.

## Model Changes

### Updated translation pairs

`BERGAMOT_EN_IT` and `BERGAMOT_ES_EN` are bumped to the `base-memory` variant (`bergamot-enit/2026-04-28/`, `bergamot-esen/2026-04-28/`). This fixes leading `"- "` hallucinations on short inputs and an en→it quality regression that affected the previous build.

### Restored shared-vocab Bergamot entries

The vocab fix above restores seven Bergamot vocab constants that had been incorrectly removed by registry dedup:

```
BERGAMOT_EN_CS_VOCAB
BERGAMOT_EN_DE_VOCAB
BERGAMOT_ET_EN_VOCAB
BERGAMOT_FI_EN_VOCAB
BERGAMOT_FR_EN_VOCAB
BERGAMOT_PL_EN_VOCAB
BERGAMOT_PT_EN_VOCAB
```

### Removed Marian Opus models

The legacy Marian Opus translation entries are dropped from the registry. They were auto-deprecated upstream and superseded by the Bergamot family.

```
NMT_Q0F16
NMT_Q0F16_1
NMT_Q0F16_2
NMT_Q0F16_3
NMT_Q0F16_4
NMT_Q0F16_5
NMT_Q0F16_6
NMT_Q0F16_7
NMT_Q0F16_8
NMT_Q0F16_9
NMT_Q4_0
NMT_Q4_0_1
NMT_Q4_0_2
NMT_Q4_0_3
NMT_Q4_0_4
NMT_Q4_0_5
NMT_Q4_0_6
NMT_Q4_0_7
NMT_Q4_0_8
NMT_Q4_0_9
NMT_Q4_0_10
NMT_Q4_0_11
NMT_Q4_0_12
NMT_Q4_0_13
NMT_Q4_0_14
NMT_Q4_0_15
NMT_Q4_0_16
NMT_Q4_0_17
NMT_Q4_0_18
NMT_Q4_0_19
NMT_Q4_0_20
NMT_Q4_0_21
```

If you were importing any of these constants, switch to the equivalent `BERGAMOT_*` pair.

## [0.10.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.10.0

This release lands a redesigned completion API built on a unified event stream, a generic
companion-set system that handles multi-file models in parallel, and a much stronger model
type/capability system that catches mis-routed calls at compile time. It also rewires
delegated inference to direct DHT connections, expands the addon surface (img2img,
structured output, dynamic tools, tool dialects, per-segment whisper metadata,
sentence-streaming TTS), and reshapes the model registry around companion sets.

## Breaking Changes

### Unified `CompletionEvent` stream

`completion()` now returns a `CompletionRun` with a single canonical `events` stream that
carries content, thinking, tool calls, stats, and completion in one ordered, sequenced
sequence. The legacy `tokenStream`/`stats` fields still work as derived views, but the
event stream is the authoritative API going forward and is what enables features like
captured thinking and structured tool framing.

**Before:**

```typescript
const result = completion({ modelId, history, stream: true })
for await (const token of result.tokenStream) {
  /* ... */
}
const stats = await result.stats
```

**After:**

```typescript
const run = completion({ modelId, history, stream: true, captureThinking: true })
for await (const event of run.events) {
  if (event.type === 'contentDelta') process.stdout.write(event.text)
  if (event.type === 'toolCall') console.log(event.call.name)
}
const result = await run.final
// result.contentText, result.thinkingText, result.toolCalls, result.stats, result.raw.fullText
```

### Model type & capability system overhaul

`LoadModelOptions` is no longer a single catch-all. Custom plugins must use the new
`LoadCustomPluginModelOptions<"plugin-name">` generic so the literal plugin string is
pinned at the type level. Built-in model types continue to pick the right overload
automatically when the annotation is dropped.

At runtime, built-in SDK operations now throw `MODEL_OPERATION_NOT_SUPPORTED` when called
against the wrong model type — with a message that lists the requested operation, the
loaded model's type, and the supported operations on it. The lower-level `pluginInvoke`
and `pluginInvokeStream` paths still surface `PLUGIN_HANDLER_NOT_FOUND` as before.

`translate(...)` now routes by the loaded model's registered type. Passing a mismatched
`modelType` throws `ModelTypeMismatchError` instead of silently mis-routing the call.

**Before:**

```typescript
import type { LoadModelOptions } from '@qvac/sdk'

const opts: LoadModelOptions = {
  modelSrc: '/path/foo',
  modelType: 'my-custom-plugin',
  modelConfig: { whatever: 1 }
}
await loadModel(opts)
```

**After:**

```typescript
import type { LoadCustomPluginModelOptions } from '@qvac/sdk'

const opts: LoadCustomPluginModelOptions<'my-custom-plugin'> = {
  modelSrc: '/path/foo',
  modelType: 'my-custom-plugin',
  modelConfig: { whatever: 1 }
}
await loadModel(opts)
// Or just drop the annotation — TS picks the right overload.
```

```typescript
import { SDK_SERVER_ERROR_CODES } from '@qvac/sdk'

try {
  await transcribe({ modelId: llmModelId /* ... */ })
} catch (e) {
  if ((e as { code?: number })?.code === SDK_SERVER_ERROR_CODES.MODEL_OPERATION_NOT_SUPPORTED) {
    // Includes requested operation, loaded model type, supported operations,
    // and suggested model types.
  }
}
```

### Companion-set download progress field

Multi-file model downloads (ONNX, future formats) now report progress through a generic
`fileSetInfo` field instead of the ONNX-specific `onnxInfo`. The shape is identical, only
the field name changed.

**Before:**

```typescript
onProgress: (progress) => {
  if (progress.onnxInfo) {
    console.log(
      `[${progress.onnxInfo.currentFile}] ${progress.onnxInfo.overallPercentage.toFixed(1)}%`
    )
  }
}
```

**After:**

```typescript
onProgress: (progress) => {
  if (progress.fileSetInfo) {
    console.log(
      `[${progress.fileSetInfo.currentFile}] ${progress.fileSetInfo.overallPercentage.toFixed(1)}%`
    )
  }
}
```

### Delegated inference uses direct DHT connect

Delegation no longer rendezvous over a shared topic. Consumers connect directly to a
provider's public key via `swarm.dht.connect(publicKey)`, and providers bind the DHT
server with `swarm.listen()` instead of announcing a topic. This removes a class of
discovery-flake failures and shortens connect time. Callers using the high-level
delegation API see no surface change; integrators driving Hyperswarm directly should
update their join/listen logic.

### Plugin constructor migration

SDK plugins (`definePlugin`) now use the new addon constructor shape. Plugin authors
need to migrate their `createModel` implementation to match — the SDK in this release
ships with all first-party plugins already migrated.

## New APIs and Capabilities

### `getLoadedModelInfo` for runtime introspection

A new `getLoadedModelInfo` API returns metadata for a loaded `modelId`, discriminated on
`isDelegated`. Local models expose their authoritative handler list and `modelType`;
delegated models defer to the provider. Useful for preflighting a built-in SDK call
before issuing the RPC.

```typescript
import { getLoadedModelInfo, transcribe } from '@qvac/sdk'

const info = await getLoadedModelInfo({ modelId })

if (info.isDelegated || info.handlers.includes('transcribeStream')) {
  await transcribe({ modelId /* ... */ })
}
```

### Structured output (`responseFormat`)

`completion()` now accepts a `responseFormat` option that constrains the model to emit
schema-valid JSON. The output is guaranteed to parse against the supplied JSON Schema.

```typescript
const run = completion({
  modelId,
  history: [{ role: 'user', content: "Extract: I'm Alice, 30, data engineer." }],
  stream: true,
  responseFormat: {
    type: 'json_schema',
    json_schema: {
      name: 'Person',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'integer' },
          occupation: { type: 'string' }
        },
        required: ['name', 'age', 'occupation'],
        additionalProperties: false
      }
    }
  }
})

for await (const event of run.events) {
  if (event.type === 'contentDelta') process.stdout.write(event.text)
}
const final = await run.final
JSON.parse(final.contentText) // schema-valid
```

### Dynamic tools mode

LLM models can now opt into a `dynamic` tools mode at load time. Subsequent
`completion()` calls can pass an entirely different `tools` array on each turn, and the
addon trims the previous tool block from the KV cache so rotation is free — no need to
invalidate the cache or pin the tool set per-session.

```typescript
import { loadModel, completion, TOOLS_MODE, QWEN3_1_7B_INST_Q4 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: QWEN3_1_7B_INST_Q4,
  modelType: 'llm',
  modelConfig: {
    ctx_size: 4096,
    tools: true,
    toolsMode: TOOLS_MODE.dynamic
  }
})

// Turn 1 — weather tools.
const turn1 = completion({
  modelId,
  history,
  kvCache,
  stream: true,
  tools: [{ name: 'get_weather', description: '...', parameters: weatherSchema }]
})

// Turn 2 — same kvCache, different tools. Free rotation.
const turn2 = completion({
  modelId,
  history,
  kvCache,
  stream: true,
  tools: [{ name: 'get_horoscope', description: '...', parameters: horoscopeSchema }]
})
```

### Tool-call dialect routing

Tool-call parsing is now dialect-aware. The SDK auto-detects between `hermes`,
`pythonic`, and `json` framings, and a new `toolDialect` parameter lets you force a
specific parser when auto-detection picks the wrong path — common for Llama 3.x
fine-tunes that emit native pythonic headers, which the auto-router defaults to `hermes`
for empirical reasons.

```typescript
import { completion, type ToolDialect } from '@qvac/sdk'

const result = completion({
  modelId,
  history,
  tools,
  stream: true,
  toolDialect: 'pythonic' // "hermes" | "pythonic" | "json"
})
```

### img2img for diffusion models

The diffusion API now accepts an `init_image` for SDEdit-style image-to-image on
SD/SDXL, and in-context conditioning on FLUX.2. `strength` controls how much of the
source is preserved on SD/SDXL; FLUX.2 ignores it (the path is purely conditional).

```typescript
const initImage = new Uint8Array(fs.readFileSync('input.png'))
const { outputs } = diffusion({
  modelId,
  prompt: 'oil painting style, vibrant colors',
  init_image: initImage,
  strength: 0.5 // 0 = keep source, 1 = ignore source
})
```

### Sentence-level TTS streaming

Onnx text-to-speech can now stream output one sentence at a time, either as a
self-contained `textToSpeech({ stream: true, sentenceStream: true })` call or via a
duplex `textToSpeechStream` session that you can pipe a streaming LLM into. Each chunk
exposes the int16 PCM samples plus the source sentence and chunk index.

```typescript
const session = await textToSpeechStream({
  modelId: ttsModelId,
  inputType: 'text',
  accumulateSentences: true,
  sentenceDelimiterPreset: 'latin', // "latin" | "cjk" | "multilingual"
  flushAfterMs: 400
})

;(async () => {
  for await (const delta of completion({ modelId: llmModelId /* ... */ }).tokenStream) {
    session.write(delta)
  }
  session.end()
})()

for await (const chunk of session) {
  // chunk.buffer / chunk.chunkIndex / chunk.sentenceChunk
  if (chunk.done) break
}
```

### Per-segment whisper metadata

Both `transcribe` (batch) and `transcribeStream` (duplex) now return structured
`TranscribeSegment` objects with start/end timestamps, segment IDs, and an `append`
flag — enabling proper subtitle generation and timeline alignment instead of raw text
concatenation.

```typescript
const segments = await transcribe({ modelId, audioChunk: audioFilePath, metadata: true })
for (const s of segments) {
  console.log(`[${s.startMs}ms → ${s.endMs}ms] id=${s.id} append=${s.append} ${s.text}`)
}
```

### Suspend lifecycle gate and `state()`

`suspend()` is now serialized through a lifecycle gate that prevents overlapping
suspend/resume races. A new `state()` API reports the current lifecycle phase:
`active`, `suspending`, `suspended`, or `resuming`.

```typescript
import { state, suspend, resume, type LifecycleState } from '@qvac/sdk'

await suspend()
const current: LifecycleState = await state()
if (current !== 'active') {
  await resume()
}
```

### Registry download retries and configurable stream timeout

Two new SDK config knobs cover slow/unstable links: `registryDownloadMaxRetries` retries
`REQUEST_TIMEOUT` failures (set to `0` to disable), and `registryStreamTimeoutMs`
extends the per-block stream timeout beyond the default 60s.

```typescript
import { setSDKConfig } from '@qvac/sdk'

setSDKConfig({
  registryDownloadMaxRetries: 5,
  registryStreamTimeoutMs: 180_000
})
```

### Auto KV-cache: replay the canonical assistant turn

When auto KV-cache is enabled, the completion result now exposes
`final.cacheableAssistantContent` — the exact assistant string the SDK persisted to the
cache key on this turn. Push it back into `history` verbatim on the next turn to
guarantee a cache hit. Tool-call turns aren't auto-cached today and omit the field;
fall back to `final.contentText` in that case.

```typescript
const run = completion({ modelId, history, kvCache: true })
for await (const _ of run.tokenStream) {
  /* stream */
}
const final = await run.final
const nextHistory = [
  ...history,
  { role: 'assistant', content: final.cacheableAssistantContent ?? final.contentText },
  { role: 'user', content: 'follow-up question' }
]
```

### LLM-addon cache API plumbed through SDK

The SDK now wires through the LLM addon's first-class cache API — including explicit
`deleteCache({ kvCacheKey })` for evicting a named cache key — so consumers can manage
KV-cache lifetimes alongside `loadModel`/`unloadModel`.

### NMTcpp 2.0.1 surface

The SDK NMT plugin now targets `@qvac/translation-nmtcpp 2.0.1` with a structured
constructor that distinguishes primary and pivot model files, vocab files, and pivot
config (beam size, top-k). Bergamot models are also picked up via path-based vocab
resolution and grouped into companion sets, which lets the cache and download paths
treat them like any other multi-file model.

## Features

### Parallel orchestration and download dedupe

Model loading is now genuinely parallel where it can be: the primary model and any
companion files (vision projection, vocab, etc.) download concurrently, and concurrent
requests for the same asset are deduplicated to a single transfer. Cancellation cleans
up all active transfers atomically with no leaked state. Profiling fields
(`sourceType`, `cacheHit`, `sharedTransfer`, `totalLoadTime`,
`modelInitializationTime`, `checksumValidationTime`) are populated correctly across
both primary and companion downloads, with aggregate stats merged at the run level.

The companion pipeline is also generic: `companions.ts` is the only format-aware piece,
and adding a new multi-file format is a matter of dropping in a detection function and
registering it with `groupCompanionSets`. Everything downstream — codegen, resolver,
cache probing, storage cleanup — handles it automatically.

### Real-time voice assistant example

A new end-to-end example demonstrates a real-time voice assistant pipeline (whisper →
LLM → TTS) wired together using the SDK's streaming primitives.

## Bug Fixes

- RPC initialization in the Node runtime now has an explicit timeout, so a wedged
  transport can no longer hang `loadModel`/`unloadModel` indefinitely.
- The registry client now opens its corestore with `wait: true`, eliminating a startup
  race where downloads could begin before replication was ready.
- KV-cache `savedCount` is no longer incremented on cancelled or zero-token turns,
  preventing inflated cache stats.
- `delete-cache` RPC now scopes invalidation to the deleted key only instead of wiping
  unrelated entries.
- Delegated transports strip the `__profiling` envelope before zod validation, fixing a
  spurious validation error when profiling is enabled on the consumer side.
- Replaced `z.xor` with `z.union` and bumped the zod floor to `^4.3.0` to track upstream
  breaking changes.
- LLM-based translation now uses deterministic decoding so the same input produces the
  same output across runs.
- Inflight delegation requests that get rejected now run their cleanup chain to
  completion instead of leaking pending promises.

## Model Registry Changes

The model registry was regenerated around companion-set metadata. The user-facing surface
is leaner: families that used to live as separate `*_DATA`, `*_LEX`, `*_VOCAB`, and
`METADATA_*` constants are now companion-only — they're still downloaded, but they're
not addressable as standalone model sources. Marian Opus models were renamed under the
`NMT_*` namespace to match the rest of the NMT family.

### Added

```
NMT_Q0F16 through NMT_Q0F16_9 (10 entries)
NMT_Q4_0 through NMT_Q4_0_12+ (22 entries)
```

### Removed (now companion-only or renamed)

```
*_DATA (32 entries — companion-only, e.g. PARAKEET_TDT_ENCODER_DATA_FP32, TTS_*_DATA)
BERGAMOT_*_LEX (93 entries — companion-only)
BERGAMOT_*_VOCAB (93 entries — companion-only)
BERGAMOT_METADATA_* (87 entries — companion-only)
MARIAN_OPUS_* (32 entries — renamed to NMT_*)
```

## Documentation, Tests, and Infrastructure

- Diffusion documentation was extended to cover the new img2img flows (SDEdit on
  SD/SDXL, in-context conditioning on FLUX.2).
- Android sharded-model-resume tests no longer trip Scudo OOM — the test harness now
  bounds memory more conservatively on long-running resume scenarios.
- The tests-qvac docs, tooling, and CI workflow job names were refreshed for the new
  suite filtering and PR-triggered e2e workflows. Suite filtering plus PR-trigger labels
  let CI run targeted SDK e2e subsets on demand instead of always running the full grid.
- A pre-terminate cleanup hook stabilises mobile smoke: the mobile auto-close path now
  awaits worker cleanup acknowledgement before terminating the worklet.
- `DataLoader` cleanup logic was scoped down to `packages/rag` so the SDK no longer
  carries that surface.

## [0.9.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.9.2

Hotfix patch release. Single-fix patch — no API, behavioral, or model changes.

---

## Fixes

### Fix `TypeError: z.xor is not a function` for consumers on zod < 4.3

The SDK's finetune schemas used `z.xor([z.number(), z.nan()])` in 8 places, an API only available in zod ≥ 4.3.0. The package declared `"zod": "^4.0.17"`, so consumer projects whose tree resolved zod to a 4.0.x / 4.1.x / 4.2.x version crashed at runtime when finetune schemas loaded.

Two coordinated changes:

- Replaced `z.xor([z.number(), z.nan()])` with `z.union([z.number(), z.nan()])` in `packages/sdk/schemas/finetune.ts`. In zod v4, `z.number()` rejects `NaN` by default, so `z.number()` and `z.nan()` are disjoint — `z.xor` and `z.union` are semantically identical here.
- Bumped the declared `zod` floor from `^4.0.17` to `^4.3.0` to align the declared range with the version of zod the SDK is actually built and tested against.

Consumers who hit `_zod.z.xor is not a function` on `0.9.1` will be unblocked at runtime after upgrading to `0.9.2`.

See PR [#1790](https://github.com/tetherto/qvac/pull/1790) for full details and reasoning.

## [0.9.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.9.1

Patch release with a minor documentation fix to the SDK README quickstart example — no API, behavioral, or model changes.

---

## Docs

- Remove trailing comma in quickstart import example.

## [0.9.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.9.0

This release significantly expands the SDK's capabilities with finetuning support, image generation via Stable Diffusion, duplex streaming transcription, and a suspend/resume lifecycle for mobile apps. Delegation gets healthier with heartbeat probes and remote cancellation. Tool-calling completions are now more robust with KV cache fixes, and a new profiler gives deep visibility into operation performance. React Native compatibility improves with Buffer-free diffusion and better progress event handling.

---

## Breaking Changes

### `ping()` Replaced by `heartbeat()`

The `ping()` API has been replaced by `heartbeat()`, which supports both local and delegated (P2P) health checks. This enables proactive provider status monitoring before and during delegated inference.

**Before:**

```typescript
import { ping } from '@qvac/sdk'
const pong = await ping()
```

**After:**

```typescript
import { heartbeat } from '@qvac/sdk'

// Local heartbeat (replaces ping)
await heartbeat()

// Delegated heartbeat — check if a remote provider is alive
await heartbeat({
  delegate: { topic: 'topicHex', providerPublicKey: 'peerHex', timeout: 3000 }
})
```

---

## New APIs

### Finetuning

The SDK now supports LoRA finetuning of loaded LLM models. Training runs can be started, paused, resumed, cancelled, and inspected — all through a single `finetune()` function. Progress streams provide real-time loss and step metrics.

```typescript
import { finetune } from '@qvac/sdk'

const handle = finetune({
  modelId,
  options: {
    trainDatasetDir: './dataset/train',
    validation: { type: 'dataset', path: './dataset/eval' },
    outputParametersDir: './artifacts/lora',
    numberOfEpochs: 2
  }
})

for await (const progress of handle.progressStream) {
  console.log(progress.global_steps, progress.loss)
}
const result = await handle.result
```

Operations: `start`, `resume`, `pause`, `cancel`, `getState`. Omit `operation` to let the addon auto-detect whether to start fresh or resume.

### Image Generation (Diffusion)

Stable Diffusion models are now integrated as a first-class SDK capability. Load a diffusion model and generate images with step-by-step progress tracking.

```typescript
import { loadModel, diffusion, SD_V2_1_1B_Q8_0 } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: SD_V2_1_1B_Q8_0,
  modelType: 'diffusion',
  modelConfig: { prediction: 'v' }
})

const { progressStream, outputs, stats } = diffusion({
  modelId,
  prompt: 'a cat sitting on a windowsill',
  width: 512,
  height: 512,
  steps: 20
})

for await (const { step, totalSteps } of progressStream) {
  console.log(`${step}/${totalSteps}`)
}
const buffers = await outputs
```

### Duplex Streaming Transcription (`transcribeStream`)

A new bidirectional streaming API lets you feed audio incrementally and receive transcription segments as speech is detected, enabling real-time voice interfaces.

```typescript
import { transcribeStream } from '@qvac/sdk'

const session = await transcribeStream({ modelId })
session.write(audioChunk)
session.end()

for await (const text of session) {
  console.log(text)
}
session.destroy()
```

The previous single-shot `transcribeStream({ modelId, audioChunk })` pattern still works but logs a deprecation warning — use `transcribe()` for batch transcription.

### Suspend/Resume Lifecycle

Mobile and desktop apps can now cleanly suspend and resume SDK operations when the app enters the background or foreground, preventing resource leaks and stale state.

```typescript
import { suspend, resume } from '@qvac/sdk'

await suspend() // app going to background
await resume() // app returning to foreground
```

### Delegated Cancellation

Remote inference and downloads running on a delegation provider can now be cancelled from the consumer side.

```typescript
import { cancel } from '@qvac/sdk'

await cancel({ operation: 'inference', modelId: 'delegated-model-id' })

await cancel({
  operation: 'downloadAsset',
  downloadKey: 'download-key',
  delegate: { topic: 'topicHex', providerPublicKey: 'peerHex' }
})
```

### Delegation Health Check Timeout

A new `healthCheckTimeout` option on the delegate config lets you control how long the RPC health probe waits before marking a cached connection as stale and reconnecting.

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  delegate: {
    topic: topicHex,
    providerPublicKey,
    timeout: 30_000,
    healthCheckTimeout: 2000
  }
})
```

### Addon Stats Across All Operations

All inference operations now return detailed performance stats from the underlying addons. Completion, transcription, translation, TTS, and embedding responses all include stats like `tokensPerSecond`, `timeToFirstToken`, `audioDuration`, and the new `backendDevice` field (`"cpu"` or `"gpu"`).

```typescript
const { embedding, stats } = await embed({ modelId, text: 'hello' })
console.log(stats?.backendDevice) // "cpu" | "gpu"
```

---

## Features

- **CLD2 language detection** is now integrated into the SDK for automatic language identification.
- **OCR plugin updated** to work with `@qvac/ocr-onnx@0.4.0`.
- **TTS interface refactored** — the TTS package uses a new `files`-based constructor with absolute paths, replacing the legacy loader pattern.

---

## Bug Fixes

- **KV cache preserved across tool-call round-trips** — multi-turn tool-calling completions no longer lose context between rounds.
- **KV cache save race condition** fixed in tool-calling completions — concurrent saves no longer corrupt the cache.
- **`<think>` blocks stripped** before parsing tool calls — reasoning traces from models like DeepSeek no longer break tool call extraction.
- **Progress event buffering** — throttled progress events are now buffered instead of dropped, ensuring no updates are lost during fast download sequences.
- **RPC progress throttling** — progress frames are throttled to prevent `Maximum call stack size exceeded` errors during high-frequency updates.
- **Clean process exit** — the Bare runtime process global is now handled correctly, and RPC close triggers a clean exit.
- **Connection teardown race** in `closeConnections` resolved — concurrent teardowns no longer deadlock.
- **React Native diffusion compatibility** — `Buffer` replaced with `Uint8Array` in the diffusion client, fixing React Native builds.
- **Download progress accuracy** — registry downloads now use network-layer progress instead of disk I/O measurements.
- **VLM addon classification** — the model registry was regenerated to fix incorrect VLM addon type assignments.
- **ONNX companion files** — `.onnx.data` companion files are now correctly resolved during registry model resolution.
- **Security hardening** — multiple code scanning alerts resolved across SDK pod packages.

---

## Model Changes

Model registry updated: 312 → 653 (+341). See [model changes](./changelog/0.9.0/models.md) for the full list.

- **295 Bergamot translation models** — offline NMT covering 42 language pairs bidirectional (az, be, bg, bn, bs, ca, da, de, el, et, fa, fi, gu, he, hi, hr, hu, id, is, kn, ko, lt, lv, ml, ms, mt, nb, nl, nn, pl, ro, sk, sl, sq, sr, sv, ta, te, tr, uk, vi). Each pair includes model weights, lexical shortlists, vocabularies, and metadata.
- **5 FLUX models** — FLUX.2 Klein 4B in Q4_0, Q4_K_M, Q6_K, Q8_0 quantizations plus VAE.
- **4 Stable Diffusion models** — SD v2.1 1B (Q4_0, Q8_0) and SDXL Base 1.0 3B (Q4_0, Q8_0).
- **17 TTS Supertonic models** — Official Supertone FP32 variants including duration predictor, text encoder, vocoder, config, unicode indexer, and 10 voice styles.
- **1 LLM model** — Qwen3 4B (Q4_K_M).

---

## Other Changes

- Updated addon dependencies: `@qvac/tts-onnx` to v0.6.7, `@qvac/transcription-whispercpp` to latest, Parakeet to v0.2.7, `@qvac/diffusion-cpp` to ^0.1.3.
- Replaced FeatureBase support links with Discord channel.
- Bumped `bare-crypto` and `@qvac/rag` for runtime stability.
- Renamed `@tetherto` npm references to `@qvac` namespace across READMEs.
- Improved test infrastructure with SDK test bootstrap and CI model caching.

## [0.8.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.8.3

This is a patch release that fixes a race condition in the KV cache save path during tool-calling completions, improving stability for multi-turn conversations that use tool integration.

---

## Bug Fixes

### KV Cache Save Race Condition in Tool-Calling Completions

The KV cache save during tool-calling completions could race with ongoing inference because the session path was not passed to the save command and the save response was not awaited. This could result in corrupted or missing session state between tool-call rounds.

The fix ensures the save command receives the correct session path and the SDK awaits the save response before proceeding. If the save fails, the error is now logged as a warning instead of propagating as an unhandled exception, so inference can continue gracefully.

**What changed:**

- The cache save now explicitly passes the session path alongside the save instruction, preventing the addon from writing to a stale or missing path
- The save response is awaited so subsequent inference steps don't race against an in-flight disk write
- A new `logCacheSaveError` helper captures save failures as warnings, keeping the completion stream alive even if the cache write fails

---

## Documentation

- Added npm keywords to `package.json` for better discoverability on the npm registry, covering AI/ML, inference engines, supported platforms, and P2P capabilities.
- Added a link to the consolidated plaintext documentation export (`llms-full.txt`) in the SDK README for AI/LLM tool consumption.

## [0.8.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.8.2

This is a maintenance release that refreshes the SDK README with a streamlined quickstart guide and updated documentation links pointing to the new docs site at docs.qvac.tether.io.

---

## Documentation

### README Rewrite

The SDK README has been rewritten to provide a cleaner onboarding experience. The verbose installation, usage, and feature sections have been replaced with a concise quickstart that gets users running in four steps, and all documentation links now point to the new docs site.

Key changes:

- **Simplified quickstart** — A minimal four-step guide (create workspace, install, write script, run) replaces the previous multi-section setup
- **Updated links** — Documentation URLs now point to `docs.qvac.tether.io` instead of `qvac.tether.dev`
- **Support channel** — The support link now points to the Discord channel instead of FeatureBase
- **Leaner content** — Detailed platform instructions (Expo, Linux), feature lists, and example indexes have been moved to the docs site to keep the README focused

---

## Infrastructure

- SDK dependency installs in CI publish and pod check workflows are now frozen to prevent unexpected version drift during builds.

## [0.8.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.8.1

This release introduces a heartbeat mechanism for proactive provider health monitoring in delegated inference, and adds RPC health probes with delegated cancellation support. Several stability fixes address RPC progress throttling, registry download progress accuracy, and security alerts.

---

## Breaking Changes

### Heartbeat Replaces Ping

The `ping()` function has been replaced by `heartbeat()`, which extends health checking to support delegated (remote) providers. Local usage is a straightforward rename, while the new delegated mode lets consumers verify provider connectivity before initiating model loads or inference.

**Before:**

```typescript
import { ping } from '@qvac/sdk'
const pong = await ping()
```

**After:**

```typescript
import { heartbeat } from '@qvac/sdk'

// Local heartbeat (replaces ping)
await heartbeat()

// Delegated heartbeat — verify a remote provider is reachable
await heartbeat({
  delegate: { topic: 'topicHex', providerPublicKey: 'peerHex', timeout: 3000 }
})
```

---

## New APIs

### RPC Health Probe for Delegation

Delegated model loading now supports an optional `healthCheckTimeout` parameter. When set, the SDK performs an RPC-level health probe before attempting the load, and stale connections are cleaned up centrally rather than per-caller.

```typescript
await loadModel({
  modelSrc: LLAMA_3_2_1B_INST_Q4_0,
  modelType: 'llm',
  delegate: {
    topic: topicHex,
    providerPublicKey,
    timeout: 30_000,
    healthCheckTimeout: 2000 // optional, defaults to 1500ms
  }
})
```

### Delegated Cancellation

Cancel operations now route automatically to remote providers when the target model is delegated. Inference cancellation requires no API change — the SDK detects delegation from the model registry. Remote download cancellation accepts an optional `delegate` field.

```typescript
// Cancel delegated inference (routes automatically via model registry)
await cancel({ operation: 'inference', modelId: 'delegated-model-id' })

// Cancel delegated remote download
await cancel({
  operation: 'downloadAsset',
  downloadKey: 'download-key',
  delegate: { topic: 'topicHex', providerPublicKey: 'peerHex' }
})
```

---

## Bug Fixes

- **IndicTrans model type unblocked** — The NMT translation plugin no longer incorrectly blocks IndicTrans models from loading, restoring multi-engine translation support.
- **Accurate download progress** — Registry downloads now report progress from the network layer instead of disk I/O polling, giving real-time progress that reflects actual bytes received.
- **RPC progress throttling** — Progress frames sent over RPC are now throttled to prevent call stack overflow when large models produce rapid progress updates.
- **VLM addon classification** — The model registry has been regenerated to correctly classify VLM (Vision-Language Model) addons, fixing misrouted model loads.
- **Security alerts resolved** — Code scanning alerts across SDK pod packages have been addressed.

---

## Documentation

- All SDK READMEs now reference the `@qvac` npm namespace instead of the legacy `@tetherto` scope.

---

## Testing

- New E2E tests cover parallel download scenarios and cancel isolation to prevent race conditions between concurrent operations.
- The mobile E2E test executor has been refactored to an asset-based architecture for more reliable cross-platform testing.

## [0.8.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.8.0

This release adds Parakeet as a new transcription engine alongside Whisper, decouples builtin plugins from the core load path for a cleaner architecture, adds CTC and Sortformer transcription models, introduces a built-in profiler for diagnosing performance, and brings Bergamot pivot translation support. Several addon logging and delegation bugs have also been resolved.

---

## Breaking Changes

### Embedding Model Config Uses Structured Fields

The embedding addon no longer accepts the raw tab-delimited config string. Use the structured fields instead.

**Before:**

```typescript
await loadModel({
  modelSrc: EMBEDDINGS_NOMIC_EMBED_TEXT_V1_5,
  modelType: 'embeddings',
  modelConfig: {
    rawConfig: '-ngl\t99\n-dev\tgpu\n--batch_size\t1024'
  }
})
```

**After:**

```typescript
await loadModel({
  modelSrc: EMBEDDINGS_NOMIC_EMBED_TEXT_V1_5,
  modelType: 'embeddings',
  modelConfig: {
    gpuLayers: 99,
    device: 'gpu',
    batchSize: 1024
  }
})
```

### Companion Model Sources Moved Into `modelConfig`

Top-level companion source fields (`projectionModelSrc`, `vadModelSrc`, `srcVocabSrc`, `dstVocabSrc`) have been removed from `loadModel`. They now live inside `modelConfig`. The unused `toolFormat` field has also been removed.

**Before:**

```typescript
await loadModel({
  modelType: 'llm',
  modelSrc: '.../model.gguf',
  projectionModelSrc: '.../mmproj.gguf'
})

await loadModel({
  modelType: 'whisper',
  modelSrc: '.../model.bin',
  vadModelSrc: '.../vad.bin'
})

await loadModel({
  modelType: 'nmt',
  modelSrc: '.../model.intgemm.alphas.bin',
  srcVocabSrc: '.../srcvocab.spm',
  dstVocabSrc: '.../trgvocab.spm'
})
```

**After:**

```typescript
await loadModel({
  modelType: 'llm',
  modelSrc: '.../model.gguf',
  modelConfig: {
    projectionModelSrc: '.../mmproj.gguf'
  }
})

await loadModel({
  modelType: 'whisper',
  modelSrc: '.../model.bin',
  modelConfig: {
    vadModelSrc: '.../vad.bin'
  }
})

await loadModel({
  modelType: 'nmt',
  modelSrc: '.../model.intgemm.alphas.bin',
  modelConfig: {
    srcVocabSrc: '.../srcvocab.spm',
    dstVocabSrc: '.../trgvocab.spm'
  }
})
```

Additionally, custom plugins must now provide a `loadConfigSchema`. For plugins that accept any config, use a passthrough schema:

```typescript
const myPlugin: QvacPlugin = {
  modelType: 'my-plugin',
  displayName: 'My Plugin',
  addonPackage: '@my/addon',
  loadConfigSchema: z.object({}).catchall(z.unknown()),
  createModel: (params) => ({ model, loader }),
  handlers: {}
}
```

### Parakeet Model Constants Renamed

All existing Parakeet model constants now include a variant prefix (`TDT_`) to distinguish them from the new CTC and Sortformer variants. This is a find-and-replace migration:

| Old Constant              | New Constant                  |
| ------------------------- | ----------------------------- |
| `PARAKEET_ENCODER_*`      | `PARAKEET_TDT_ENCODER_*`      |
| `PARAKEET_DECODER_*`      | `PARAKEET_TDT_DECODER_*`      |
| `PARAKEET_VOCAB`          | `PARAKEET_TDT_VOCAB`          |
| `PARAKEET_PREPROCESSOR_*` | `PARAKEET_TDT_PREPROCESSOR_*` |

---

## New APIs

### Parakeet Transcription Plugin

NVIDIA Parakeet ONNX models are now supported as an alternative transcription engine alongside Whisper.cpp. Parakeet uses a multi-file model architecture (encoder, encoder-data, decoder, vocab, preprocessor) resolved through the QVAC Registry.

```typescript
import {
  PARAKEET_TDT_ENCODER_FP32,
  PARAKEET_TDT_ENCODER_DATA_FP32,
  PARAKEET_TDT_DECODER_FP32,
  PARAKEET_TDT_VOCAB,
  PARAKEET_TDT_PREPROCESSOR_FP32
} from '@qvac/sdk'

const modelId = await loadModel({
  modelType: 'parakeet',
  modelSrc: PARAKEET_TDT_ENCODER_FP32,
  modelConfig: {
    parakeetEncoderSrc: PARAKEET_TDT_ENCODER_FP32,
    parakeetEncoderDataSrc: PARAKEET_TDT_ENCODER_DATA_FP32,
    parakeetDecoderSrc: PARAKEET_TDT_DECODER_FP32,
    parakeetVocabSrc: PARAKEET_TDT_VOCAB,
    parakeetPreprocessorSrc: PARAKEET_TDT_PREPROCESSOR_FP32
  }
})

const stream = transcribeStream({ modelId, audioInput: './audio.mp3' })
for await (const chunk of stream) {
  process.stdout.write(chunk)
}
```

Supports MP3, WAV, OGG, M4A, RAW, and FLAC audio formats. The plugin filters `[No speech detected]` chunks automatically, mirroring Whisper's `[BLANK_AUDIO]` filtering.

### Bergamot Pivot Translation

Translate between language pairs that don't have a direct model by chaining through a pivot language (typically English). Configure the pivot model inside `modelConfig`:

```typescript
await loadModel({
  modelSrc: BERGAMOT_ES_EN,
  modelType: 'nmt',
  modelConfig: {
    engine: 'Bergamot',
    from: 'es',
    to: 'it',
    pivotModel: {
      modelSrc: BERGAMOT_EN_IT,
      beamsize: 4,
      temperature: 0.3,
      topk: 100,
      normalize: 1,
      lengthpenalty: 1.2
    }
  }
})
```

### SDK Profiler

A built-in profiler lets you measure SDK operation performance at runtime. Enable it globally or on a per-call basis:

```typescript
import { profiler } from '@qvac/sdk'

profiler.enable({
  mode: 'verbose',
  includeServerBreakdown: true
})

// Run operations, then export results
console.log(profiler.exportSummary())
console.log(profiler.exportTable())
console.log(profiler.exportJSON({ includeRecentEvents: true }))

profiler.disable()
```

Per-call profiling control is also available on `embed`, `completion`, `transcribe`, `translate`, `ragSearch`, and `invokePlugin`:

```typescript
await embed({ modelId, text: 'hello' }, { profiling: { enabled: true } })
```

---

## Features

### CTC and Sortformer Transcription Models

The SDK now supports two additional Parakeet model variants beyond the existing TDT models:

**CTC transcription** for fast, streaming-friendly speech-to-text:

```typescript
const modelId = await loadModel({
  modelSrc: PARAKEET_CTC_FP32_1,
  modelType: 'parakeet',
  modelConfig: {
    modelType: 'ctc',
    parakeetCtcModelSrc: PARAKEET_CTC_FP32_1,
    parakeetCtcModelDataSrc: PARAKEET_CTC_DATA_FP32_1,
    parakeetTokenizerSrc: PARAKEET_CTC_TOKENIZER
  }
})
const text = await transcribe({ modelId, audioChunk: '/path/to/audio.wav' })
```

**Sortformer diarization** for speaker identification:

```typescript
const modelId = await loadModel({
  modelSrc: PARAKEET_SORTFORMER_FP32,
  modelType: 'parakeet',
  modelConfig: {
    modelType: 'sortformer',
    parakeetSortformerSrc: PARAKEET_SORTFORMER_FP32
  }
})
const diarization = await transcribe({ modelId, audioChunk: '/path/to/audio.wav' })
// Returns: "Speaker 0: 0.00s - 4.24s\nSpeaker 1: 4.65s - 14.32s\n..."
```

### AfriqueGemma Support

AfriqueGemma models for African language translation are now available through the SDK.

### Profiler Operation Transport and Metrics

The profiler now captures detailed load/download metrics and stream profiling data, giving deeper visibility into SDK operation performance.

---

## Bug Fixes

- **Addon logging fixed across all plugins** — Logging callbacks were not being properly attached to some addon plugins, resulting in missing addon-level logs. All plugins now correctly route native addon logs through the SDK logging system.
- **Parakeet addon logger** now uses the correct `params.modelId` for log routing.
- **RPC race condition** in `getRPCInstance` resolved — concurrent initialization calls no longer create duplicate worker instances.
- **Delegated model unload** now correctly unloads the model on the provider device instead of only removing the local registry entry.
- **Stale delegated model entries** are replaced on re-registration instead of accumulating.

---

## Model Changes

### Added Models

**OCR:**

- `OCR_DETECTOR_DB_MOBILENET_V3_LARGE`
- `OCR_DETECTOR_DB_RESNET50`
- `OCR_RECOGNIZER_CRNN_MOBILENET_V3_SMALL`
- `OCR_RECOGNIZER_PARSEQ`

**Parakeet (CTC):**

- `PARAKEET_CTC_FP32`, `PARAKEET_CTC_DATA_FP32`, `PARAKEET_CTC_VOCAB`, `PARAKEET_CTC_INT8`, `PARAKEET_CTC_CONFIG`
- `PARAKEET_CTC_FP32_1`, `PARAKEET_CTC_DATA_FP32_1`, `PARAKEET_CTC_TOKENIZER`

**Parakeet (Sortformer / EOU):**

- `PARAKEET_SORTFORMER_FP32`
- `PARAKEET_EOU_ENCODER_FP32`, `PARAKEET_EOU_DECODER_FP32`, `PARAKEET_EOU_TOKENIZER`

**Parakeet (TDT — renamed from unprefixed):**

- `PARAKEET_TDT_ENCODER_FP32`, `PARAKEET_TDT_ENCODER_DATA_FP32`, `PARAKEET_TDT_DECODER_FP32`, `PARAKEET_TDT_VOCAB`, `PARAKEET_TDT_PREPROCESSOR_FP32`
- `PARAKEET_TDT_ENCODER_INT8`, `PARAKEET_TDT_DECODER_INT8`, `PARAKEET_TDT_PREPROCESSOR_INT8`

### Removed Models

The following unprefixed Parakeet constants were replaced by their `TDT_` equivalents (see breaking changes):

- `PARAKEET_ENCODER_FP32`, `PARAKEET_ENCODER_DATA_FP32`, `PARAKEET_DECODER_FP32`, `PARAKEET_VOCAB`, `PARAKEET_PREPROCESSOR_FP32`
- `PARAKEET_ENCODER_INT8`, `PARAKEET_DECODER_INT8`, `PARAKEET_PREPROCESSOR_INT8`

---

## Other Changes

- Consolidated transcription schemas and shared ops into a unified structure.
- Updated `@qvac/tts-onnx` to v0.6.1 and `@qvac/transcription-whispercpp` addon.
- Aligned TTS plugin artifact patterns.
- Ported Android E2E test workflow to the monorepo.
- Improved changelog aggregation to prefer `CHANGELOG_LLM.md` when available.
- Reorganized monorepo documentation structure.
- Ported logging executor to direct assertions and added missing test handlers.
- Enabled profiling in test-qvac desktop and mobile consumers.

## [0.7.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.7.0

This release introduces the Model Registry integration, a powerful plugin system, and two new TTS engines (Chatterbox and Supertonic). Model constant names have been standardized for consistency, and several Windows-specific bugs have been resolved.

---

## 💥 Breaking Changes

### Model Constant Naming Standardization

Model constant names have been normalized for consistency. If your code references model constants directly, you'll need to update the imports.

**Bergamot translation models** now use underscores between language codes:

```typescript
// Before
import { BERGAMOT_AREN } from '@qvac/sdk'

// After
import { BERGAMOT_AR_EN } from '@qvac/sdk'
```

**Whisper models** have simplified names without author/repo prefixes:

```typescript
// Before
import { WHISPER_ENGLISH_BASE_OPENAI_WHISPER_BASE_F16 } from '@qvac/sdk'

// After
import { WHISPER_EN_BASE_Q0F16 } from '@qvac/sdk'
```

**LLM models** have normalized version prefixes:

```typescript
// Before
import { QWEN_3_1_7B_INST_Q4 } from '@qvac/sdk'

// After
import { QWEN3_1_7B_INST_Q4 } from '@qvac/sdk'
```

### HyperdriveItem Type Renamed to RegistryItem

The model metadata type has been renamed and restructured to support the new registry system.

```typescript
// Before
import type { HyperdriveItem } from '@qvac/sdk'

// After
import type { RegistryItem } from '@qvac/sdk'
```

The shape has also changed: `hyperdriveKey` and `hyperbeeKey` fields are replaced by `registryPath`, `registrySource`, `blobCoreKey`, and new metadata fields (`engine`, `quantization`, `params`).

---

## ✨ New Features

### Model Registry Integration

Discover and search models directly through the SDK without needing a separate registry client package.

```typescript
import { modelRegistryList, modelRegistrySearch, modelRegistryGetModel } from '@qvac/sdk'

// List all available models
const models = await modelRegistryList()

// Search by engine type
const llmModels = await modelRegistrySearch({ engine: '@qvac/llm-llamacpp' })

// Search by text filter
const whisperModels = await modelRegistrySearch({ filter: 'whisper' })

// Search by quantization
const q4Models = await modelRegistrySearch({ quantization: 'q4' })

// Get a specific model by path
const model = await modelRegistryGetModel(registryPath, registrySource)
```

### Plugin System

Build custom model integrations with the new plugin architecture. Plugins support both request/reply and streaming patterns.

```typescript
import { invokePlugin, invokePluginStream, definePlugin, defineHandler } from '@qvac/sdk'

// Invoke a plugin handler
const result = await invokePlugin<MyResponse>({
  modelId,
  handler: 'myHandler',
  params: { key: 'value' }
})

// Stream responses from a plugin
for await (const chunk of invokePluginStream<MyStreamResponse>({
  modelId,
  handler: 'myStreamHandler',
  params: { key: 'value' }
})) {
  console.log(chunk.result)
}
```

### Chatterbox TTS Engine (Voice Cloning)

Clone voices from reference audio samples with the new Chatterbox engine.

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'tts',
  modelConfig: {
    ttsEngine: 'chatterbox',
    language: 'en',
    ttsTokenizerSrc,
    ttsSpeechEncoderSrc,
    ttsEmbedTokensSrc,
    ttsConditionalDecoderSrc,
    ttsLanguageModelSrc,
    referenceAudioSrc // Your voice sample
  }
})

const audio = await textToSpeech({
  modelId,
  text: 'Hello in a cloned voice!',
  inputType: 'text',
  stream: false
})
```

### Supertonic TTS Engine (General Purpose)

High-quality text-to-speech with adjustable speed and inference steps.

```typescript
const modelId = await loadModel({
  modelSrc,
  modelType: 'tts',
  modelConfig: {
    ttsEngine: 'supertonic',
    language: 'en',
    ttsTokenizerSrc,
    ttsTextEncoderSrc,
    ttsLatentDenoiserSrc,
    ttsVoiceDecoderSrc,
    ttsVoiceSrc,
    ttsSpeed: 1.0, // Playback speed
    ttsNumInferenceSteps: 5 // Quality vs speed tradeoff
  }
})
```

### CLI SDK Path Option

Explicitly specify the SDK location when running CLI commands:

```bash
qvac --sdk-path /custom/path/to/sdk <command>
```

### Direct Registry Downloads

Model downloads now use `downloadBlob` for more efficient direct registry fetching, improving download performance and resume support.

---

## 🔌 API Changes

### Async Close Handler

The `close()` function is now properly async and awaitable for clean shutdown:

```typescript
import { close } from '@qvac/sdk'

// Now returns a Promise
await close()
```

### Engine-Addon Mapping Utilities

Map between engine names and addon types:

```typescript
import { resolveCanonicalEngine, getAddonFromEngine } from '@qvac/sdk'

const engine = resolveCanonicalEngine('@qvac/llm-llamacpp') // "llamacpp-completion"
const addon = getAddonFromEngine('llamacpp-completion') // "llm"
```

---

## 🐞 Bug Fixes

### Windows Compatibility

- **EBUSY on shutdown** — Fixed corestore directory deletion order that caused file lock errors on Windows
- **File descriptor race** — Added proper await for `closeRegistryClient` in `findModelShards` to prevent fd-lock races
- **Download resume** — Corestore storage path is now stable, enabling reliable download resume across sessions

### Security

- **Path traversal protection** — Added validation to prevent directory traversal attacks in file paths

### TTS Improvements

- Empty text input is now rejected with a clear error message
- Addon errors are properly wrapped with context

### Expo/React Native

- Extracted `expo-device` to a stubbable module for easier testing
- Removed persistent `node-rpc-client` truncation from Expo plugin
- SDK package directory is now resolved dynamically in Expo plugins

### RPC Client

- Fixed delegate RPC client connection bugs for more reliable remote model access

---

## ⚙️ Infrastructure

- SDK changelog generation tooling updated with root CHANGELOG.md aggregation
- Test workflows now configured with auth tokens for CI/CD

---

## Migration Checklist

1. **Update model constant imports** — Run a find-and-replace for renamed constants
2. **Update `HyperdriveItem` to `RegistryItem`** — If you use the type directly
3. **Await `close()` calls** — Add `await` if you call `close()` during shutdown
4. **Test on Windows** — Verify clean shutdown with no EBUSY errors

## [0.6.1]

Release Date: 2026-02-10

## 🧹 Chores

- Bump llamacpp dependencies and remove iphone 17 cpu override. (see PR [#213](https://github.com/tetherto/qvac/pull/213))

## ⚙️ Infrastructure

- Update SDK pod changelog generation and shared tooling. (see PR [#155](https://github.com/tetherto/qvac/pull/155))

## [0.6.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk/v/0.6.0

This release brings major improvements to the RAG pipeline with progress streaming, cancellation support, and workspace management. We've also added OCR capabilities, a new Bergamot translation engine, and support for sharded model downloads. Several breaking changes streamline the API for better developer experience.

---

## 💥 Breaking Changes

### RAG API Redesign

The RAG system has been restructured for better control and flexibility. The main change: `ragSaveEmbeddings` now expects pre-embedded documents, while a new `ragIngest` function handles the full pipeline.

**Before:**

```typescript
await ragSaveEmbeddings({
  modelId,
  documents: ['Doc 1', 'Doc 2'],
  chunk: false
})
```

**After:**

```typescript
// Full pipeline (same behavior as old ragSaveEmbeddings)
await ragIngest({
  modelId,
  documents: ["Doc 1", "Doc 2"],
});

// Or: segregated flow with pre-embedded docs
await ragSaveEmbeddings({
  documents: [
    { id: "1", content: "Doc 1", embedding: [...], embeddingModelId: "model-id" }
  ],
});
```

Other RAG changes:

- `ragSaveEmbeddings` no longer returns `droppedIndices`
- `ragDeleteEmbeddings` now returns `void` instead of `boolean` (throws on failure)
- `ragDeleteEmbeddings` no longer requires `modelId` (uses cached workspace)
- Chunking is now enabled by default in `ragIngest`

### Embedding Config is Now Structured

No more string-based config! Use typed properties for embedding model configuration.

**Before:**

```typescript
await loadModel({
  modelSrc: 'embed-model.gguf',
  modelType: 'embeddings',
  modelConfig: {
    config: '-ngl\t99\n-dev\tgpu\n--batch_size\t1024'
  }
})
```

**After:**

```typescript
await loadModel({
  modelSrc: 'embed-model.gguf',
  modelType: 'embeddings',
  modelConfig: {
    gpuLayers: 99,
    device: 'gpu',
    batchSize: 1024
  }
})

// Escape hatch for advanced CLI control
await loadModel({
  modelSrc: 'embed-model.gguf',
  modelType: 'embeddings',
  modelConfig: {
    rawConfig: '-ngl\t99\n-dev\tgpu\n--batch_size\t1024'
  }
})
```

### Translation Engine Must Be Specified

Loading translation models now requires an explicit `engine` field for type-safe language validation.

**Before:**

```typescript
const modelId = await loadModel({
  modelSrc: MARIAN_OPUS_EN_IT_Q0F32,
  modelType: 'nmt',
  modelConfig: { from: 'en', to: 'it' }
})
```

**After:**

```typescript
const modelId = await loadModel({
  modelSrc: MARIAN_OPUS_EN_IT_Q0F32,
  modelType: 'nmt',
  modelConfig: {
    engine: 'Opus', // Required: "Opus" | "Bergamot" | "IndicTrans"
    from: 'en',
    to: 'it'
  }
})
```

---

## ✨ New Features

### Bergamot Translation Engine

A new translation engine option with support for batch translation and automatic vocabulary file derivation.

```typescript
import { loadModel, translate, BERGAMOT_ENFR } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: BERGAMOT_ENFR,
  modelType: 'nmt',
  modelConfig: {
    engine: 'Bergamot',
    from: 'en',
    to: 'fr',
    normalize: 1 // Bergamot-specific option
  }
})

// Batch translation
const result = translate({
  modelId,
  text: ['Hello world', 'How are you?'],
  modelType: 'nmt',
  stream: false
})

const translated = await result.text
// "Bonjour le monde\nComment allez-vous?"
```

### Import Maps for Cross-Runtime Compatibility

The SDK now uses import maps internally, improving compatibility across Node.js, Bare, and React Native runtimes.

---

## 🔌 New APIs

### OCR (Optical Character Recognition)

Extract text from images with bounding boxes and confidence scores.

```typescript
import { loadModel, ocr, OCR_CRAFT_LATIN_RECOGNIZER } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: OCR_CRAFT_LATIN_RECOGNIZER,
  modelType: 'ocr',
  modelConfig: { langList: ['en'] }
})

// Get all text blocks at once
const { blocks, done } = ocr({ modelId, image: '/path/to/image.png' })
const result = await blocks
await done

// Or stream blocks as they're detected
const { blockStream, done } = ocr({ modelId, image: imageBuffer, stream: true })
for await (const blocks of blockStream) {
  console.log(blocks)
  // [{ text: "Hello", bbox: [10, 20, 100, 50], confidence: 0.95 }]
}
```

### Sharded Model Downloads

Load large models split across multiple files, from URLs or archives.

```typescript
// Pattern-based sharded URLs (auto-detects shard pattern)
await loadModel({
  modelSrc: 'https://huggingface.co/user/model/resolve/main/model-00001-of-00003.gguf',
  modelType: 'llm'
})

// Archive-based shards (.tar.gz, .tar, .tgz)
await loadModel({
  modelSrc: 'https://huggingface.co/user/model/resolve/main/model.tar.gz',
  modelType: 'llm'
})
```

### Device-Specific Model Configuration

Configure model defaults per device brand, platform, or other runtime context.

```javascript
// qvac.config.js
{
  "deviceDefaults": [
    {
      "name": "All Google Android devices",
      "match": {
        "platform": "android",
        "deviceBrand": "google"
      },
      "defaults": {
        "llamacpp-completion": { "device": "cpu" },
        "llamacpp-embedding": { "device": "cpu" }
      }
    }
  ]
}
```

### Canonical Model Type Naming

Model types now use a consistent `engine-usecase` format. Old names still work but show deprecation warnings.

```typescript
// Preferred
loadModel({ modelType: "onnx-ocr", ... });

// Deprecated (logs warning)
loadModel({ modelType: "ocr", ... });
// [sdk:client] Model type "ocr" is an alias and will be deprecated. Use "onnx-ocr" instead.
```

---

## 🐞 Bug Fixes

- **Whisper cold start eliminated** — Transcription now starts immediately without initialization delay
- **Incomplete download detection** — Cache validation now checks file size, not just existence
- **Offline cache fallback** — HTTP model validation works without network connectivity
- **Mobile archive extraction** — Archive-based models now extract correctly on iOS/Android
- **KV cache context reuse** — Fixed issues where conversation context wasn't being preserved across requests

---

## 📦 New Models

Six new LLM models added:

- `GPT_OSS_20B_INST_Q4_K_M` — GPT-OSS 20B instruction model
- `LFM_2_5_1_2B_INST_Q4_0` — LFM 2.5 1.2B (Q4_0 quantization)
- `LFM_2_5_1_2B_INST_Q4_K_M` — LFM 2.5 1.2B (Q4_K_M quantization)
- `LLAMA_TOOL_CALLING_3_2_1B_INST_Q4_K` — Llama 3.2 1B with tool calling support
- `QWEN_3_4B_INST_Q4_K_M` — Qwen 3 4B instruction model
- `QWEN_3_8B_INST_Q4_K_M` — Qwen 3 8B instruction model

## [0.5.0]

This release introduces a streamlined configuration system, powerful new APIs for batch embeddings and MCP tool integration, and a unified logging experience across all SDK components. We've also improved Android compatibility and fixed several critical audio processing issues.

---

## Breaking Changes

### Configuration is Now File-Based

The SDK now uses a config file instead of the `setConfig()` API. This simplifies initialization—create a `qvac.config.json` in your project root and the SDK handles the rest automatically.

**Before:**

```typescript
import { setConfig, loadModel } from '@qvac/sdk'

await setConfig({
  cacheDirectory: '/custom/cache/path'
})

await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0, modelType: 'llama' })
```

**After:**

```json
// qvac.config.json
{
  "cacheDirectory": "/custom/cache/path",
  "swarmRelays": ["relay-key-1", "relay-key-2"]
}
```

```typescript
import { loadModel } from '@qvac/sdk'

// Config automatically loaded at initialization!
await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0, modelType: 'llama' })
```

#### Config Resolution Order

The SDK searches for configuration in this order:

1. **`QVAC_CONFIG_PATH` environment variable** — Explicit path to config file
2. **Project root** — Auto-discovers `qvac.config.{ts,js,json}`
3. **SDK defaults** — Fallback if no config found

#### Supported Formats

| Format     | Filename           | Notes                         |
| ---------- | ------------------ | ----------------------------- |
| JSON       | `qvac.config.json` | Simplest option               |
| JavaScript | `qvac.config.js`   | Use `export default`          |
| TypeScript | `qvac.config.ts`   | Fully typed with `QvacConfig` |

**TypeScript example:**

```typescript
// qvac.config.ts
import type { QvacConfig } from '@qvac/sdk'

const config: QvacConfig = {
  cacheDirectory: '/custom/cache/path',
  swarmRelays: ['relay-key-1', 'relay-key-2']
}

export default config
```

#### Migration Steps

1. Remove all `setConfig()` calls from your code
2. Create a config file in your project root
3. _(Optional)_ For non-standard locations, set `QVAC_CONFIG_PATH` before importing the SDK

---

### Model Constant Cleanup

Some model constants have been renamed for clarity, and duplicate constants have been removed.

**Changes:**

| Before                     | After                                      |
| -------------------------- | ------------------------------------------ |
| `WHISPER_SMALL`            | `WHISPER_SMALL_Q8`                         |
| `WHISPER_NORWEGIAN_TINY_1` | _(removed — use `WHISPER_NORWEGIAN_TINY`)_ |
| `WHISPER_TINY_SILERO`      | _(removed — use `WHISPER_TINY`)_           |
| `MARIAN_OPUS_EN_FR_Q4_0_1` | _(removed — use `MARIAN_OPUS_EN_FR_Q4_0`)_ |
| `MARIAN_OPUS_FR_EN_Q4_0_1` | _(removed — use `MARIAN_OPUS_FR_EN_Q4_0`)_ |
| `MARIAN_OPUS_IT_EN`        | _(removed — use `MARIAN_OPUS_EN_IT`)_      |

All model metadata and hyperdrive keys remain unchanged—only the constant names were affected.

---

### Unified Logging API

The logging stream API has been simplified with consistent naming.

#### Parameter Change

**Before:**

```typescript
for await (const log of loggingStream({ modelId: myModelId })) {
  console.log(log.message)
}
```

**After:**

```typescript
for await (const log of loggingStream({ id: myModelId })) {
  console.log(log.message)
}
```

#### Response Property Change

The response object property also changed from `log.modelId` to `log.id`.

#### Global Log Level Moved to Config

`setGlobalLogLevel()` has been removed from the public API. It only worked in the client process, not the server. Use the config file instead:

```json
{
  "loggerLevel": "debug"
}
```

Or use per-logger control: `logger.setLevel("debug")`.

---

## New APIs

### Config Hot-Reload

You can now update a model's configuration without unloading it. Pass the existing `modelId` to `loadModel()` with new config options—the model stays loaded with zero downtime.

```typescript
// Load model with initial config
const modelId = await loadModel({
  modelSrc: 'pear://.../whisper.gguf',
  modelType: 'whisper',
  modelConfig: { language: 'en' }
})

// Hot-reload with new config (same modelId, no reload delay)
await loadModel({
  modelId,
  modelType: 'whisper',
  modelConfig: { language: 'es' }
})
```

---

### MCP Tool Integration

The SDK now supports the Model Context Protocol (MCP) for tool integration. Pass MCP clients directly to `completion()` and use `call()` to execute tool calls.

**Using MCP clients:**

```typescript
import { completion } from '@qvac/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'

// Create and connect your MCP client
const mcpClient = new Client({ name: 'my-app', version: '1.0.0' })
await mcpClient.connect(transport)

// Pass MCP clients to completion
const result = completion({
  modelId,
  history,
  mcp: [{ client: mcpClient }]
})

// Execute tool calls
for (const toolCall of await result.toolCalls) {
  const response = await toolCall.call()
}

// Clean up when done
await mcpClient.close()
```

**Using inline tools with handlers:**

```typescript
import { z } from 'zod'

const result = completion({
  modelId,
  history,
  tools: [
    {
      name: 'get_weather',
      description: 'Get weather for a city',
      parameters: z.object({ city: z.string() }),
      handler: async (args) => {
        return await fetchWeather(args.city)
      }
    }
  ]
})

for (const toolCall of await result.toolCalls) {
  const response = await toolCall.call() // Executes your handler
}
```

---

### Batch Embeddings

The `embed()` function now accepts arrays, enabling efficient batch processing. Return types are automatically inferred based on input.

```typescript
// Single text → returns number[]
const embedding = await embed({ modelId, text: 'hello' })

// Batch texts → returns number[][]
const embeddings = await embed({ modelId, text: ['a', 'b', 'c'] })
```

Batch processing uses a default batch size of 1024 for optimal throughput.

---

### Addon Log Streaming

C++ addon logs from llama.cpp, whisper.cpp, and other native libraries are now streamed through the SDK's unified logging system.

**Key features:**

- Logs broadcast to all active SDK loggers per namespace (`llamacpp:llm`, `llamacpp:embed`)
- Automatic buffering during `loadModel()` — logs are flushed when `loggingStream()` connects
- Memory-safe: 100 log limit with 30s expiry
- Console output control via `enableConsole` option

**Run the example:**

```bash
bun run examples/logging-streaming
```

---

## Features

### Unified Addon Logging

All native addons (Whisper, TTS, NMT) now use the same logging infrastructure, providing consistent log output across the entire SDK.

### Android 16KB Page Size Compatibility

Dependencies have been upgraded to comply with Android's 16KB page size requirement, ensuring compatibility with newer Android devices.

### bare-ffmpeg Decoder

The SDK now uses `bare-ffmpeg` for audio decoding, improving compatibility and performance.

### Developer Experience Improvements

- **Changelog generator** with commit/PR validation keeps release notes consistent
- **Non-blocking model update checks** in pre-commit hooks don't slow down your workflow

---

## Bug Fixes

### Audio Processing Fixes

- **Corrupted audio files no longer hang** — The SDK now properly handles malformed audio instead of blocking indefinitely
- **Decoder exit handling** — Fixed process hanging due to decoder not exiting properly
- **Decoder bump** — Updated to latest decoder version

### Whisper Improvements

- **Prompt state isolation** — Whisper prompt state no longer leaks between transcriptions, ensuring consistent results

### Android Compatibility

- **Flash Attention disabled on Android for Embeddings** — Prevents crashes on Android devices that don't support Flash Attention

---

## Documentation & Infrastructure

### Documentation

- Standardized documentation format across all guides
- New `docs:gen-pages` script for building documentation
- New `docs:gen-api` script for API reference generation
- Updated PR template, contributing guide, and README

### Infrastructure

- Automatic git tagging after npm publish
- Publish workflow for `npm-patch-*` branches
- Removed npm lockfile, standardized on Bun
