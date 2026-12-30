# QVAC Inference v0.27.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.27.0

QVAC Inference 0.27.0 serves its runtime to other processes of the same user, each through a session limited to its own grant and request limits, and reports whether the runtime, each capability and each model is ready. The engine runs in the browser through a new `@qvac/inference/browser` entry, runs decisions on `@qvac/decision-ggml` with image and audio input, and moves every addon to the fabric 0.38 set. It also adds reasoning effort, FLUX.2 on Core ML, faster and incremental vector index storage, and tool-call parsing for GLM-5.3, DeepSeek-V4.1 and Llama 3.x.

## Breaking Changes

### Every addon runs on fabric 0.38

0.26 shipped the fabric 0.36 addon set. This release moves every fabric addon's peer and development range to `@qvac/fabric` `^0.38.0`. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 122: a remote `@qvac/ggml-rpc-server` host must run a 0.15.x release to serve this engine. 0.16.0 is built on fabric 0.39 and speaks protocol 123, so it cannot serve this release.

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

`@qvac/llm-llamacpp` is pinned to exactly `0.79.0`, and `@qvac/diffusion-cpp` moves to `^0.38.3`, the first release with the FLUX.2 Core ML sidecars.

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

The published `@qvac/rag` 0.13.0 declares `@qvac/turbovec-ggml` `^0.11.0`. An app that pairs it with this engine needs the next `@qvac/rag` release, whose range accepts turbovec 0.12.

### Decisions run on `@qvac/decision-ggml`

`llamacpp-decision` models now load through `@qvac/decision-ggml`, which runs the upstream llama.cpp decision models (Laya, OpenJEV, LEV, KEV, CLEF and more) and accepts images and audio. The decision plugin's optional peer moves from `@qvac/embed-llamacpp` to `@qvac/decision-ggml`, so apps that run decisions must install it. Requests and answers follow that addon.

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
- Discovery reports the `decision@2` contract, so delegated peers on an older version cannot serve decisions to clients on this one.

## Deprecations

The schema keys deprecated in 0.26.0 are still accepted in this release, with a warning per key. They are removed in 0.28.0.

## New APIs

### Serve the runtime to other processes

A runtime's owner can mint a one-time session token with `mintSessionToken({ grant })`, and another process of the same user connects with `connectSession(descriptor)` to a session limited to that grant. The token works once, within 60 seconds, over a Unix socket or Windows named pipe only the current user can open, and the runtime keeps at most 16 caller connections. A runtime on iOS, Android or in a browser accepts no callers and fails with `SessionEndpointUnavailableError`. The request-serving code of the SDK worker now lives in `@qvac/inference`, so a direct `@qvac/inference` host and the SDK worker serve callers the same way.

### Per-session request limits and a usage report

The owner sets `limits: { maxActiveRequests, maxQueuedRequests }` when it opens a session or mints its token. A request over the limits fails with `SessionLimitExceededError`, and other sessions' requests take a free slot ahead of one held back only by its own session's limit. `getSessionUsage()`, for the owner only, reports each session's limits, active and queued requests and model leases, without inputs, outputs or grants.

### Runtime, capability and model readiness

`getReadiness()` and `watchReadiness()` report the runtime's state and a per-start `runtimeId`, whether each capability is ready and why not, and each model's state with its reason. A session sees only the capabilities its grant covers. Both work while the runtime is suspended and before any plugin registers.

```typescript
const { runtime, capabilities, models } = await getReadiness()
```

### The engine runs in the browser

`@qvac/inference/browser` runs the engine in a browser, with an Origin Private File System for storage, model downloads over `fetch` with resume and checksum, and Web Locks for the cache and downloads. Features not available in a browser yet, such as RPC servers, Hyperdrive downloads, `translate()` and model archives, are refused with their typed errors before any work starts. The browser modules are swapped in through the package's `browser` field, so Bare and Expo resolve the native modules as before.

### Decisions on images and audio, and model capabilities

Decision models read images and audio passed as data URLs in `files`, with a projection model loaded alongside. `getLoadedModelInfo()` returns the loaded model's decision capabilities. New load options are `ctxSize`, `ubatchSize`, `parallel`, `projectionModelSrc`, `imageMaxMegapixels` and `audioMaxSeconds`.

### Reasoning effort

Completion requests accept `generationParams.reasoningEffort`: `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, of which each model supports only some.

### FLUX.2 on Core ML

On macOS and iOS, `coremlDiffusionModelSrc` and `coremlTextEncoderModelSrc` run the FLUX.2 [klein] 4B denoiser and its Qwen3 text encoder on Core ML, and registry sidecars published as folders of `.mlmodelc` chunks now load. `initImageMode: 'initial' | 'reference'` picks SDEdit or reference editing for an init image. `coremlUnetModelSrc` stays as an alias of `coremlDiffusionModelSrc`.

### Vector index threads, incremental sync, fast writes and 3-bit storage

`createVectorIndex` and `loadVectorIndex` take `threads`, from 1 to 256. `index.sync({ path })` saves only what changed since the index last synced to that path, `index.write()` takes `durability: 'fast'`, and `VectorIndexStorage.TURBOVEC_Q3` adds 3-bit TurboVec storage. `VectorIndexWriteDurability` and `VectorIndexSyncParams` are exported.

### GLM-5.3, DeepSeek-V4.1 and Llama 3.x tool calls

Tool calls from these models used to come back as plain text. `toolDialect` accepts `'glm'`, chosen automatically for GLM 4.5 and newer; the DeepSeek parser accepts V4.1's format; and the JSON parsers read Llama's `parameters`, unwrap `{"type": "function", ...}` calls and accept `;`-separated parallel calls. Loading a model with tools from an unknown family logs a warning naming its architecture and the `toolDialect` override.

### The model catalog is exported

`catalog`, typed `readonly RegistryItem[]`, lists every registry model, so searching it compiles at any catalog size.

## Features

`assessModelFit` now assesses `llamacpp-rerank` loads with the embedding fitter instead of answering `unknown`.

## Bug Fixes

A finetune left over from before an unload could clear or hide the next run on the reloaded model, letting a second finetune start on a model still training, and a request reusing a reserved finetune's request id could abort it. Both are fixed.

Assessing fit for a model that is not on disk now stages the registry's fit stub in a directory of its own, and refuses a stub hash that is not 64 hex characters before anything downloads.

A process that quit while sizing models, which the desktop app does at launch, left fit markers behind that the next launches read as crashes, so after two ordinary quits the model's fit answered `unknown` for 7 days. A process now clears its fit markers when it exits; a kill or a native crash still leaves them. Fits of one engine also run one at a time, so a quit waits for the fit in progress instead of every fit already started.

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
