# 🔌 API Changes v0.15.0

## Add VisionPsy2 model constants and export the catalog view

PR: [#6212](https://github.com/tetherto/qvac/pull/6212)

```typescript
import { models } from '@qvac/ai-sdk-provider'

models.VISIONPSY2_850M_MULTIMODAL_Q4_K_M
models.MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0
models.SDXS_512_TINYSDDISTILLED_0_4B_Q8_0
```

---

## Add friendly ids for ten more chat models and check models.dev daily

PR: [#6108](https://github.com/tetherto/qvac/pull/6108)

```typescript
import { models } from '@qvac/ai-sdk-provider'

// qwen3.8-27b, qwen3.8-flash-next, qwen4-35b-a3b, gpt-oss-120b, kat-coder-v2.5-dev,
// inkling-2-mini, ternary-bonsai-2.5-27b, glm-5.3-flash, deepseek-v4-flash, deepseek-v4.1-flash
models.qvacCatalog.find((entry) => entry.id === 'qwen4-35b-a3b')?.constant
// 'QWEN4_35B_A3B_MULTIMODAL_Q4_K_M'
```

---
