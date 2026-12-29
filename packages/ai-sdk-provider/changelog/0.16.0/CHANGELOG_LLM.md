# QVAC AI SDK Provider v0.16.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/ai-sdk-provider/v/0.16.0

Managed mode now runs the server from `@qvac/sdk-tools` instead of `@qvac/cli`. This release also adds constants for TranscribePsy 2, Qwen3-TTS and MOSS transcription, and replaces the DeepSeek V4.1 Flash and Qwen4 35B-A3B constants with the registry's current files.

## Breaking Changes

### Managed mode requires `@qvac/sdk-tools`

The optional peer dependency moves from `@qvac/cli` to `@qvac/sdk-tools` (`^0.24.0`). Managed mode starts `qvac-sdk serve` from that package and throws `CliNotFoundError` when it is not installed. Install it next to the provider:

**Before:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/cli
```

**After:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/sdk-tools
```

A `serveBinPath` that names the `qvac` bin from `@qvac/cli` runs the `@qvac/sdk-tools` peer instead when it is installed. `@qvac/cli` no longer runs `qvac serve` at the top level, so any other script that called it must call `qvac-sdk serve` or `qvac sdk serve`.

The serve runs with `QVAC_APP_NAME=@qvac/cli` unless you set `QVAC_APP_NAME`, so the model links and KV caches from earlier releases carry over. A non-default `QVAC_APP_NAME` is part of the fleet key, so the provider starts its own serve rather than reuse one running under the default name.

### DeepSeek V4.1 Flash and Qwen4 35B-A3B constants replaced

The registry deprecated the earlier files for these models, and their constants are removed. Use the replacements:

| Removed                                           | Replacement                                                    |
| ------------------------------------------------- | -------------------------------------------------------------- |
| `DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD` | `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD` |
| `MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16`   | `MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16`    |
| `DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0`             | `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4`              |
| `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`                 | `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD`                     |
| `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16`            | `MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16`                 |

The catalog ids follow: `qwen4-35b-a3b` resolves to `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD` and `deepseek-v4.1-flash` resolves to `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`, so a config that uses those ids downloads the new files on its next start.

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD
models.MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16
```

## Features

### Deprecated registry models keep their constants

From the next catalog sync on, the constant generator keeps a constant for a model the registry marks as deprecated, for as long as the registry still serves it. A constant is removed only when its registry entry is gone.

## Model Changes

### Added constants

Transcription (TranscribePsy 2, Parakeet):

- `PARAKEET_TRANSCRIBEPSY2_0_6B_F16`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_Q4_0`
- `PARAKEET_TRANSCRIBEPSY2_250M_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_250M_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_250M_Q4_0`
- Clean Mode: `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_F16`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q8_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q5_0`, `PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q4_0`

Transcription with speaker diarization (MOSS):

- `MOSS_TRANSCRIBE_DIARIZE_F16`, `MOSS_TRANSCRIBE_DIARIZE_Q8_0`, `MOSS_TRANSCRIBE_DIARIZE_Q5_0`

Text-to-speech (Qwen3-TTS):

- 1.7B Base: `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q8_0`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0`, `TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_BF16`
- 0.6B Base: `TTS_QWEN3_TTS_12HZ_0_6B_BASE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_0_6B_BASE_MMPROJ_BF16`
- 1.7B CustomVoice: `TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_MMPROJ_BF16`
- 1.7B VoiceDesign: `TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_TALKER_BF16`, `TTS_QWEN3_TTS_12HZ_1_7B_VOICEDESIGN_MMPROJ_BF16`

LLM:

- `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`, its projector `MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16` and draft model `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4`
- `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD` and its projector `MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16`
- `SWIFT_QWEN4_35B_A3B_MULTIMODAL_Q4_K_M_SHARD`
- `QWEN3_0_6B_AMPHIONLIVE_BF16`, `QWEN3_0_6B_AMPHIONLIVE_Q8_0`

Diffusion:

- `TAEF2_VAE`

### Removed constants

- `DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD`, `MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16`, `DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0`
- `QWEN4_35B_A3B_MULTIMODAL_Q4_K_M`, `MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16`
