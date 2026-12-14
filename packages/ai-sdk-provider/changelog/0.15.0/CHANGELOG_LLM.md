# QVAC AI SDK Provider v0.15.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/ai-sdk-provider/v/0.15.0

This release adds ten friendly model ids to the shared catalog, seven new model constants, and support for `@qvac/cli` 0.23. Nothing is removed, and existing configurations keep working.

## Features

### Requires `@qvac/cli` 0.23

The `@qvac/cli` peer range moves from `^0.22.0` to `^0.23.0`. `@qvac/cli` 0.23 deprecates its SDK commands and forwards `qvac serve` to the new `@qvac/sdk-tools` package. Managed mode still starts `qvac serve` the same way, and the deprecation warning that 0.23 prints goes to the serve's stderr, not to your requests.

### Ten more friendly model ids

The shared catalog that maps models.dev ids to SDK constants gains ten chat models, so harnesses such as OpenCode can pick them by short id:

- `qwen3.8-27b`, `qwen3.8-flash-next` and `qwen4-35b-a3b`
- `gpt-oss-120b`
- `kat-coder-v2.5-dev`, a coding fine-tune of Qwen3.6 35B A3B
- `inkling-2-mini`
- `ternary-bonsai-2.5-27b`
- `glm-5.3-flash`, `deepseek-v4-flash` and `deepseek-v4.1-flash`, which need server-class hardware

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.qvacCatalog.find((entry) => entry.id === 'qwen4-35b-a3b')?.constant
// 'QWEN4_35B_A3B_MULTIMODAL_Q4_K_M'
```

## Model Changes

### Added constants

Vision models:

- `VISIONPSY2_490M_MULTIMODAL_Q8_0`, `VISIONPSY2_490M_MULTIMODAL_Q4_K_M` and their projector `MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0`
- `VISIONPSY2_850M_MULTIMODAL_Q8_0`, `VISIONPSY2_850M_MULTIMODAL_Q4_K_M` and their projector `MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0`

Image generation:

- `SDXS_512_TINYSDDISTILLED_0_4B_Q8_0`

## Documentation

The README's OpenCode example now uses the OpenCode 2.x configuration: the session model and the `title` agent can share one local model, set under `agents.title.model` instead of `small_model`.
