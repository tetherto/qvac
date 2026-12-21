# 💥 Breaking Changes v0.16.0

## Run the AI SDK provider and the OpenCode and OpenClaw plugins on @qvac/sdk-tools

PR: [#6320](https://github.com/tetherto/qvac/pull/6320)

**BEFORE:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/cli
```

**AFTER:**

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/sdk-tools
```

The optional peer dependency moves from `@qvac/cli` to `@qvac/sdk-tools` (`^0.24.0`). Managed mode runs `qvac-sdk serve` from it and throws `CliNotFoundError` when it is not installed. A `serveBinPath` that names the `qvac` bin from `@qvac/cli` runs the `@qvac/sdk-tools` peer instead when it resolves. The serve runs with `QVAC_APP_NAME=@qvac/cli` unless `QVAC_APP_NAME` is set, so existing model links and KV caches carry over; a non-default `QVAC_APP_NAME` is part of the fleet key.

---

## Sync the DeepSeek V4.1 Flash 1214 model constants

PR: [#6342](https://github.com/tetherto/qvac/pull/6342)

**BEFORE:**

```typescript
import {
  DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_Q4_K_M_SHARD,
  MMPROJ_DEEPSEEK_V4_1_552B_A16B_MULTIMODAL_F16,
  DEEPSEEK_V4_1_552B_A16B_DSPARK_Q8_0
} from '@qvac/sdk'
```

**AFTER:**

```typescript
import {
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD,
  MMPROJ_DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_BF16,
  DEEPSEEK_V4_1_FLASH_1214_552B_A16B_DSPARK_MXFP4
} from '@qvac/sdk'
```

---

## Remove the top-level qvac <command> forwards from @qvac/cli

PR: [#6394](https://github.com/tetherto/qvac/pull/6394)

**BEFORE:**

```bash
qvac serve --openai   # runs, with a deprecation warning
```

**AFTER:**

```bash
qvac serve --openai   # error: `qvac serve` is now `qvac sdk serve`, with the same arguments. (exit 1)
qvac sdk serve --openai
```

---

## Sync the Unsloth and Swift Qwen4 35B-A3B model constants

PR: [#6311](https://github.com/tetherto/qvac/pull/6311)

**BEFORE:**

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.QWEN4_35B_A3B_MULTIMODAL_Q4_K_M
models.MMPROJ_QWEN4_35B_A3B_MULTIMODAL_BF16
```

**AFTER:**

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD
models.MMPROJ_UNSLOTH_QWEN4_35B_A3B_MULTIMODAL_BF16
```

The `qwen4-35b-a3b` catalog id now resolves to `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD`, and `deepseek-v4.1-flash` resolves to `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`.

---
