# 🔌 API Changes v0.16.0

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
