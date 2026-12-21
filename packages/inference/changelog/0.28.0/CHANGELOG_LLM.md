# QVAC Inference v0.28.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.28.0

QVAC Inference 0.28.0 removes the schema keys deprecated in 0.26.0, checks a model descriptor's `sha256Checksum` on every load, and moves every addon to the fabric 0.40 set. It adds object pose estimation, instance segmentation, Qwen3-TTS, TranscribePsy 2 with Core ML and Clean Mode, MolmoAct2 and Diffusion Policy, token log-probabilities, past reasoning in history, in-process sessions with deadlines, and runtime Hugging Face tokens.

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

`@qvac/inference/surface` no longer exports `createLegacyKeyWarner`, `renameLegacyModelConfigKeys`, `LegacyKeyWarn`, `CamelCaseVideoClientParams` and `CamelCaseQvacConfig`. The request and config types under their regular names, such as `VideoClientParams` and `QvacConfig`, accept camelCase keys only. The `fine-tuning` capability contract moves to major 3, and `audio-generation` and `audio-understanding` move to major 2, so delegated peers on an older version cannot serve these capabilities to clients on this one.

### A descriptor's `sha256Checksum` is checked on every load

`loadModel` and `downloadAsset` now check a descriptor's `sha256Checksum` against the file from every source: HTTP downloads and HTTP cache hits, Hyperdrive files, local paths, and `registry://` files outside the catalog. A load that passed before can now fail:

- `CHECKSUM_INVALID` (53018) when the value is not 64 hex characters.
- `CHECKSUM_CONFLICT` (53019) when the model is in the catalog and the value differs from the catalog's.
- `CHECKSUM_UNSUPPORTED_SOURCE` (53020) when the model is outside the catalog and one hash cannot describe it: a split or archived model, a Core ML bundle or folder, or a directory.
- `CHECKSUM_VALIDATION_FAILED` when the file's hash differs. The message names both hashes.

A fresh download that fails the check is discarded. A file already in the cache that fails is kept, since other apps may share it; clear the cache to download it again.

### Every addon runs on fabric 0.40

0.27 shipped the fabric 0.38 addon set. This release moves every fabric addon to the 0.40 set, in the optional peer and dev dependencies. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 123: a remote `@qvac/ggml-rpc-server` host must run 0.16.0 or later.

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

### Installing on Node.js needs 22.21 or 24.9 and later

`@qvac/registry-client` moves from 0.8 to 0.9, which declares `engines.node` as `^22.21.0 || >=24.9.0`. On Node.js before 22.21, and on 23 through 24.8, npm warns with `EBADENGINE` when installing `@qvac/inference`, and an install with `engine-strict` fails. Bare is not affected.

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
} from '@qvac/inference/models'
```

**After:**

```typescript
import {
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD,
  MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16,
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4,
  QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD,
  MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16
} from '@qvac/inference/models'
```

`QWEN4_35B_A3B_MTP_Q8_0` keeps its name and now points at the Unsloth MTP head. From this release, a constant whose registry entry is deprecated stays exported, marked `@deprecated` with its replacement, for as long as the registry keeps the entry.

## New APIs

### Object pose estimation and instance segmentation

`estimateObjectPose()` returns an object's rotation, translation and size from an RGB crop and its depth points, through the `ggml-object-pose` plugin (`@qvac/inference/ggml-object-pose/plugin`). `segmentImage()` returns each detected instance with its mask, through the `ggml-instance-segmentation` plugin (`@qvac/inference/ggml-instance-segmentation/plugin`) and the `RTMDET_INS_M_COCO_F16` constant. Their capability contracts are `object-pose-estimation` and `instance-segmentation`.

### In-process sessions and deadlines

`openSession()` opens a session in the calling process, and every API call accepts `rpcOptions` with the `sessionId` and a `deadline`. Closing the session releases its model leases; a model unloads unless another holder remains. A call on an ended session fails with `SessionInvalidatedError`.

```typescript
import { openSession, loadModel, completion } from '@qvac/inference'

const session = await openSession({ name: 'chat-assistant' })
const rpcOptions = { sessionId: session.sessionId, deadline: { runMs: 60_000 } }
const modelId = await loadModel({ modelSrc, modelType: 'llm' }, rpcOptions)
await completion({ modelId, history, rpcOptions }).text
await session.close()
```

### Qwen3-TTS

`ttsEngine: "qwen3-tts"` clones a voice from a reference recording (Base models), speaks with a preset voice (CustomVoice) or follows a style instruction (VoiceDesign). The reference transcript is optional, and each request can pass another reference recording.

### TranscribePsy 2 with Core ML and Clean Mode

The `PARAKEET_TRANSCRIBEPSY2_*` constants load TranscribePsy 2. On macOS and iOS the encoder and decoder Core ML bundles are staged beside the GGUF, and the stats report whether a run used them. `modelConfig.cleanMode: true` enables Clean Mode on a GGUF that carries the adapter.

### MolmoAct2 and Diffusion Policy

`vla()` runs MolmoAct2 and MolmoAct2-Think, with depth reasoning on a depth image and a cache to pass to the next frame, and Diffusion Policy, which takes no instruction tokens. `vlaPreprocessMolmoAct2Image()`, `VLA_MOLMOACT2_IMAGE_SIZE` and `VLA_MOLMOACT2_PATCH_SIZE` prepare MolmoAct2 frames, and `vlaHparams()` reports `architecture`, `depthReasoning` and `depthCodes`.

### Token log-probabilities and continuing the assistant message

`generationParams.topLogprobs` returns each generated token's log-probability and its top alternatives on `contentDelta` events. `generationParams.continueFinalMessage` continues the last assistant message in `history` instead of starting a new turn.

### Past reasoning in history

An assistant history turn takes `reasoning`, which templates that keep past reasoning render. The final result's `assistantReasoning` holds this turn's reasoning to send back. It is not part of the auto-cache key.

### Hugging Face tokens set at runtime

`setHuggingFaceToken(token)` sets the token the runtime sends to Hugging Face; `null` clears it. Only the runtime's owner can call it. A refused gated download now fails with `HuggingFaceTokenRequiredError` (53021) when no token is set, or `HuggingFaceTokenRejectedError` (53022) when the token was refused, instead of an `HTTPError`.

### Readiness reports a replaced runtime and a suspended mobile worker

A connected session's readiness watch ends with the runtime `stopped`, reason `runtime-disconnected` and `recoverable: false` when its connection ends. `followHostSuspension(Bare)` from `@qvac/inference/engine` suspends and resumes the runtime with the host, for an app that runs the engine in its own worklet.

### Built-in plugin packaging

`BUILTIN_PLUGIN_PACKAGING` in `@qvac/inference/surface` lists each built-in plugin's addon and native packages, which `@qvac/sdk` uses to check native files shared between Bare workers.

### Core ML diffusion loads in `assessModelFit`

`assessModelFit` now sizes a diffusion load that names Core ML sidecars and returns `fits` or `does-not-fit` with device rows on macOS 15+ and iOS 18+, where it returned `unknown` before.

### Draft KV cache types

`specDraftTypeK` and `specDraftTypeV` set the KV cache type of the speculative draft context, which defaults to `f16`.

## Features

- Audio files in WebM, MP4, Opus, OGA, MKA, MPEG, AIFF, CAF and 3GP are now decoded before transcription; before, they were read as raw PCM and returned an empty transcript.
- A download that runs out of disk space now fails at once with a `ModelLoadFailedError` that reports the full disk, instead of being retried as a timeout and suggesting `fallbackSrc`.
- FLUX.2 on Core ML decodes with the registry's TAEF2 weights (`TAEF2_VAE`).

## Bug Fixes

- Plain-text transcripts put spaces between MOSS segments and Parakeet speaker turns.
- The registry store and its Hyperswarm close 30 seconds after the last registry call and open again on the next one, so an idle app keeps no DHT node or peer connections.
- Decision models load on CPU by default on Pixel devices, where they crashed on the GPU.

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
