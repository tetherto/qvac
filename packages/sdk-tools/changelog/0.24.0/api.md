# 🔌 API Changes v0.24.0

## Expose CleanPose object pose in the SDK

PR: [#6193](https://github.com/tetherto/qvac/pull/6193)

```typescript
import { estimateObjectPose, loadModel, ModelType, unloadModel } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/models/cleanpose-real275-f16.gguf',
  modelType: ModelType.ggmlObjectPose
})
try {
  const { rotation, translation, size, stats } = await estimateObjectPose({
    modelId,
    image: crop, // 224 * 224 * 3 bytes of RGB
    points, // Float32Array, 1024 XYZ points in metres
    pixels, // Int32Array, each point's index in the crop
    category: 0
  })
} finally {
  await unloadModel({ modelId })
}
```

---

## Expose token log-probabilities and final assistant message continuation through completion() and qvac serve

PR: [#6200](https://github.com/tetherto/qvac/pull/6200)

```typescript
const run = completion({
  modelId,
  history: [
    { role: 'system', content: routerPrompt },
    { role: 'user', content: 'my Go build fails with "undefined: ctx"' },
    { role: 'assistant', content: '{"agent": "' }
  ],
  stream: true,
  generationParams: { continueFinalMessage: true, topLogprobs: 20, predict: 1, reasoningBudget: 0 }
})

for await (const event of run.events) {
  if (event.type === 'contentDelta' && event.logprobs) {
    for (const token of event.logprobs) console.log(token.text, token.topLogprobs)
  }
}
```

```bash
curl -sS http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Hi"}],"logprobs":true,"top_logprobs":3}'
```

---

## Run Diffusion Policy through the SDK

PR: [#6278](https://github.com/tetherto/qvac/pull/6278)

```typescript
const modelId = await loadModel({
  modelSrc: '/path/to/diffusion-policy-umi-cup-vitl-f16.gguf',
  modelType: 'ggml-vla',
  modelConfig: { centerCrop: false } // Diffusion Policy only, default true
})

const { hparams } = await vlaHparams({ modelId })
// hparams.architecture === 'diffusion_policy', hparams.tokenizerMaxLength === 0

const { actions } = await vla({
  modelId,
  images, // hparams.numCameras frames, each 3 x size x size CHW in [0, 1]
  imgWidth: hparams.visionImageSize,
  imgHeight: hparams.visionImageSize,
  state, // exactly hparams.maxStateDim floats
  tokens: new Int32Array(0),
  mask: new Uint8Array(0),
  noise // hparams.chunkSize * hparams.maxActionDim floats, required
})
```

---

## Keep past reasoning in history for models that use it

PR: [#6279](https://github.com/tetherto/qvac/pull/6279)

```ts
history.push({
  role: 'assistant',
  content: final.cacheableAssistantContent,
  reasoning: final.assistantReasoning
})
```

---

## Run the SDK tools as qvac sdk <command> from @qvac/cli

PR: [#6319](https://github.com/tetherto/qvac/pull/6319)

```typescript
import { runSdkTools } from '@qvac/sdk-tools/cli'
runSdkTools({ name: 'qvac sdk', args: ['serve', '--openai'] })
```

```bash
qvac sdk serve --openai
qvac sdk bundle
```

---

## Decode WebM, MP4, Opus and other recordings in the SDK

PR: [#6325](https://github.com/tetherto/qvac/pull/6325)

```typescript
import { SUPPORTED_AUDIO_FORMATS, transcribe } from '@qvac/sdk'

SUPPORTED_AUDIO_FORMATS.includes('.webm') // true (was false)

// A browser MediaRecorder upload now transcribes instead of returning "".
const text = await transcribe({ modelId, audioChunk: '/tmp/recording.webm' })
```

---

## Package @qvac/inference beside other Bare workers and fail on conflicting native files

PR: [#6326](https://github.com/tetherto/qvac/pull/6326)

```typescript
listBuiltinPlugins()                       // every built-in plugin: specifier, model type, addon, capabilities
findBuiltinPlugins(['completion'])         // the plugins that provide these capability ids
checkWorkerAddons({ ... })                 // compare native addons across worker bundles
checkNativeArtifact({ ... })               // check the native files of a built APK or iOS app
CONFIG_CANDIDATES                          // file names bundleSdk looks for as qvac.config
bundleSdk({ plugins, otherWorkers })
NativeDependencyConflictError (50626), UnknownCapabilityError (50624)
```

---

## Bundle extra plugins and check other workers from the bundle command

PR: [#6326](https://github.com/tetherto/qvac/pull/6326)

```bash
qvac-sdk bundle                                  # `sdk` is now the default subcommand
qvac-sdk bundle sdk --plugin <specifier>        # replaces the plugins of qvac.config.* (repeatable)
qvac-sdk bundle sdk --other-worker sync=workers/sync/index.bundle \
  --other-worker-root sync=workers/sync
```

---

## Accept app origins in the CORS allowlist

PR: [#6256](https://github.com/tetherto/qvac/pull/6256)

```bash
qvac-sdk serve --openai --cors-origin chrome-extension://abcdefghijklmnop --cors-origin tauri://localhost
# file:, data:, blob:, javascript: and about: origins are rejected
```

---

## Download gated Hugging Face files with a token set at runtime

PR: [#6329](https://github.com/tetherto/qvac/pull/6329)

```typescript
// Before: HTTPError with the status code
// After: HuggingFaceTokenRequiredError (no token) or HuggingFaceTokenRejectedError (token refused)
```

```typescript
setHuggingFaceToken(token | null)          // @qvac/sdk and @qvac/inference; owner only, null clears it
HuggingFaceTokenRequiredError              // 53021; url, httpStatus
HuggingFaceTokenRejectedError              // 53022; url, httpStatus
qvac serve --hf-token-file <path>          // without it, serve reads HF_TOKEN from the environment
```

---

## Run MolmoAct2 and MolmoAct2-Think through qvac serve

PR: [#6361](https://github.com/tetherto/qvac/pull/6361)

```jsonc
// serve.models alias
"molmoact2-think": { "src": "./models/molmoact2-think-f16.gguf", "type": "ggml-vla", "config": { "embodiment": "franka_droid" } }

// POST /qvac/v1/vla/actions
{
  "model": "molmoact2-think",
  "images": [{ "pixels": "<base64 RGB>", "width": 640, "height": 480 }],
  "tokens": [151644, 8948 /* ... */],
  "noise": [/* chunkSize * maxActionDim */],
  "depthImage": { "pixels": "<same frame>", "width": 640, "height": 480 },
  "depthCache": { "image": { /* previous depthImage */ }, "depthBins": [/* previous depth_bins */] }
}

// 200
{ "object": "vla.actions", "chunk_size": 15, "action_dim": 8, "actions": [[/* ... */]],
  "stats": { "depthMs": 12.3 /* ... */ }, "depth_bins": [12, 40 /* ... */], "depth_cache_ready": true }
```

---

## Add Qwen3-TTS to the SDK text-to-speech engines

PR: [#6404](https://github.com/tetherto/qvac/pull/6404)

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
    referenceText: 'Exactly what the recording says.', // optional on Qwen3-TTS
    language: 'en',
    temperature: 0.9,
    maxFrames: 512
  }
})

// Per request: a preset (CustomVoice), a style (1.7B CustomVoice / VoiceDesign),
// or another recording (Base), which needs no transcript
const result = textToSpeech({
  modelId,
  text: 'Spoken in another voice.',
  referenceAudioSrc: '/voices/someone-else.wav',
  stream: true
})
```

```
TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M
TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0
TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16
TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0
TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16
TTS_QWEN3_TTS_12HZ_0_6B_BASE_TALKER_BF16
TTS_QWEN3_TTS_12HZ_0_6B_BASE_MMPROJ_BF16
TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_TALKER_BF16
TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_MMPROJ_BF16
TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_TALKER_BF16
TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_MMPROJ_BF16
```

---
