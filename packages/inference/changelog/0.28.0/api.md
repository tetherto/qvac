# 🔌 API Changes v0.28.0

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

## Expose RTMDet-Ins-m instance segmentation in the SDK

PR: [#6277](https://github.com/tetherto/qvac/pull/6277)

```typescript
import { loadModel, RTMDET_INS_M_COCO_F16, segmentImage, unloadModel } from '@qvac/sdk'

const modelId = await loadModel({ modelSrc: RTMDET_INS_M_COCO_F16 })
try {
  const { width, height, instances } = await segmentImage({
    modelId,
    image: pngBytes,
    scoreThreshold: 0.5,
    maxInstances: 20
  })
} finally {
  await unloadModel({ modelId })
}
```

```
RTMDET_INS_M_COCO_F16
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

## Run in-process inference calls as a session and within a deadline

PR: [#6284](https://github.com/tetherto/qvac/pull/6284)

```ts
import { openSession, loadModel, completion } from '@qvac/inference'

const session = await openSession({ name: 'chat-assistant' })
const rpcOptions = { sessionId: session.sessionId, deadline: { runMs: 60_000 } }
const modelId = await loadModel({ modelSrc, modelType: 'llm' }, rpcOptions)
await completion({ modelId, history, rpcOptions }).text
await session.close() // releases the lease; the model unloads unless another holder remains
```

---

## Accept specDraftTypeK and specDraftTypeV in the SDK

PR: [#6285](https://github.com/tetherto/qvac/pull/6285)

```typescript
const modelId = await loadModel({
  modelSrc: QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD,
  modelType: 'llm',
  modelConfig: {
    specType: 'draft-mtp',
    draftModelSrc: QWEN4_35B_A3B_MTP_Q8_0,
    cacheTypeK: 'q8_0',
    cacheTypeV: 'q8_0',
    specDraftTypeK: 'q8_0', // the draft context's own KV cache, f16 by default
    specDraftTypeV: 'q8_0'
  }
})
```

---

## Run MolmoAct2 and MolmoAct2-Think through the SDK

PR: [#6313](https://github.com/tetherto/qvac/pull/6313)

```typescript
import { loadModel, vla, vlaHparams, vlaPreprocessMolmoAct2Image } from '@qvac/sdk'

const modelId = await loadModel({
  modelSrc: '/path/to/molmoact2-think.gguf',
  modelType: 'ggml-vla',
  modelConfig: { embodiment: 'franka_droid' } // norm tag
})
const { hparams } = await vlaHparams({ modelId }) // depthReasoning, depthCodes

let depthCache
for (const frame of cameraStream) {
  const image = vlaPreprocessMolmoAct2Image(frame.rgb, frame.width, frame.height)
  const result = await vla({
    modelId,
    images: [image],
    imgWidth: hparams.visionImageSize,
    imgHeight: hparams.visionImageSize,
    state: new Float32Array(0),
    tokens,
    mask,
    noise,
    depthImage: { pixels: frame.rgb, width: frame.width, height: frame.height },
    ...(depthCache && { depthCache })
  })
  depthCache = result.depthCache // result.depthBins: Int32Array of depthCodes cells
}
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

## Report a replaced runtime and a suspended or ended mobile worker through sessions and readiness

PR: [#6327](https://github.com/tetherto/qvac/pull/6327)

```typescript
// Before: throws EndpointConnectionLostError
// After: yields this state, then ends
{ runtime: { state: 'stopped', reason: 'runtime-disconnected', recoverable: false } }
```

```typescript
session.runtimeId // connectSession handle; matches runtime.runtimeId in readiness
runtime.recoverable // on the 'stopped' readiness state
error.recoverable // on WorkerCrashedError, WorkerStartupError, WorkerShutdownError
followHostSuspension(Bare) // @qvac/inference/engine, for an app running the engine in its own worklet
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
qvac-sdk serve --hf-token-file <path>      // without it, serve reads HF_TOKEN from the environment
```

---

## Size Core ML diffusion loads in assessModelFit

PR: [#6378](https://github.com/tetherto/qvac/pull/6378)

```ts
import {
  assessModelFit,
  FLUX_2_KLEIN_4B_Q4_0,
  QWEN3_4B_Q4_K_M,
  FLUX_2_KLEIN_4B_VAE
} from '@qvac/sdk'

const sidecars = 'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'
const { verdict, models } = await assessModelFit({
  models: [
    {
      modelSrc: FLUX_2_KLEIN_4B_Q4_0,
      modelType: 'diffusion',
      modelConfig: {
        prediction: 'flux2_flow',
        llmModelSrc: QWEN3_4B_Q4_K_M,
        vaeModelSrc: FLUX_2_KLEIN_4B_VAE,
        coremlDiffusionModelSrc: `${sidecars}klein4b_512`,
        coremlTextEncoderModelSrc: `${sidecars}qwen3_te_512`
      }
    }
  ]
})
// macOS 15+ / iOS 18+: verdict "fits" or "does-not-fit", with device rows in models[0]
// (was always "unknown"). Earlier versions: "unknown".
```

---

## Load TranscribePsy 2 with its Core ML bundles and Clean Mode

PR: [#6380](https://github.com/tetherto/qvac/pull/6380)

```
PARAKEET_TRANSCRIBEPSY2_0_6B_F16
PARAKEET_TRANSCRIBEPSY2_0_6B_Q8_0
PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0
PARAKEET_TRANSCRIBEPSY2_0_6B_Q4_0
PARAKEET_TRANSCRIBEPSY2_250M_Q8_0
PARAKEET_TRANSCRIBEPSY2_250M_Q5_0
PARAKEET_TRANSCRIBEPSY2_250M_Q4_0
```

```typescript
import { loadModel, transcribe, PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0 } from '@qvac/sdk'

// On macOS and iOS the model's encoder and decoder Core ML bundles are staged beside the GGUF.
const modelId = await loadModel({
  modelSrc: PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0,
  modelType: 'parakeet-transcription'
})

const call = transcribe({ modelId, audioChunk: '/path/to/recording.wav' })
const stats = await call.stats
stats?.encoderUsedCoreml // 1 when this run encoded on Core ML
stats?.decoderUsedCoreml // 1 when every transcription decoded on the Core ML decoder
```

```typescript
// New: Clean Mode, on a TranscribePsy 2 GGUF that carries the adapter.
await loadModel({
  modelSrc: '/models/transcribepsy2-0.6b-cleanmode.q8_0.gguf',
  modelType: 'parakeet-transcription',
  modelConfig: { cleanMode: true }
})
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

## Fail downloads on a full disk instead of retrying a timeout

PR: [#6407](https://github.com/tetherto/qvac/pull/6407)

```typescript
// Before: a registry or HTTP download on a full disk was retried as a timeout, then suggested fallbackSrc
// After: loadModel rejects with ModelLoadFailedError whose message reports the full disk
```

---

## Object pose and instance segmentation plugins

PRs: [#6193](https://github.com/tetherto/qvac/pull/6193), [#6277](https://github.com/tetherto/qvac/pull/6277)

```typescript
// New plugin subpaths, included in the default worker
import '@qvac/inference/ggml-object-pose/plugin'
import '@qvac/inference/ggml-instance-segmentation/plugin'
;(PLUGIN_OBJECT_POSE, PLUGIN_INSTANCE_SEGMENTATION) // @qvac/inference/surface
// capability contracts: object-pose-estimation (estimateObjectPose), instance-segmentation (segmentImage)
```

---

## Session, packaging and Hugging Face exports of @qvac/inference/surface

PRs: [#6284](https://github.com/tetherto/qvac/pull/6284), [#6326](https://github.com/tetherto/qvac/pull/6326), [#6329](https://github.com/tetherto/qvac/pull/6329)

```typescript
SessionInvalidatedError, type SessionEndReason   // a call on a session that has ended
BUILTIN_PLUGIN_PACKAGING, type BuiltinPluginPackaging // each built-in plugin's addon and native packages
type SetHuggingFaceTokenRequest, type SetHuggingFaceTokenResponse
HuggingFaceTokenRequiredError, HuggingFaceTokenRejectedError
```

---
