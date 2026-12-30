# 💥 Breaking Changes v0.27.0

## Move the SDK onto the fabric 0.38 addon set

PR: [#6217](https://github.com/tetherto/qvac/pull/6217)

Every fabric addon moves to `@qvac/fabric` `^0.38.0`. Every addon in one process must resolve the same fabric minor, so upgrade the addons together. RPC moves to protocol 122: a remote `@qvac/ggml-rpc-server` host must run a 0.15.x release to serve this client. 0.16.0 is built on fabric 0.39 and speaks protocol 123, so it cannot serve this release.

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

`@qvac/llm-llamacpp` is pinned to exactly `0.79.0`.

Mobile apps move the fabric platform packages with the addons.

**BEFORE:**

```json
{
  "@qvac/fabric-android-arm64": "0.36.1",
  "@qvac/fabric-ios": "0.36.1",
  "@qvac/turbovec-ggml": "^0.11.0"
}
```

**AFTER:**

```json
{
  "@qvac/fabric-android-arm64": "0.38.0",
  "@qvac/fabric-ios": "0.38.0",
  "@qvac/turbovec-ggml": "^0.12.0"
}
```

The published `@qvac/rag` 0.13.0 declares `@qvac/turbovec-ggml` `^0.11.0`. An app that pairs it with this SDK needs the next `@qvac/rag` release, whose range accepts turbovec 0.12.

---

## Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities

PR: [#6233](https://github.com/tetherto/qvac/pull/6233)

**BEFORE:**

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

**AFTER:**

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

- Removed request fields: `maxLen`, `headMaxLen`, `optionOrder`, noul `labels`, and array `criteria` on choice questions.
- Removed answer fields: `answerConfidence`, `action`, `confidence` on noul answers, and `usage.stateTokens`, `stateTokensDropped`, `truncated`, `truncatedQuestions` and `options`.
- An input too long for the model now fails with `REQUEST_VALIDATION_FAILED`. The old code cut it to fit.
- A choice answer's `choice` is now always a string, and a score answer's `legend` values are `unknown` instead of `string`.
- Removed load options: `poll`, `pollBatch`, `threadsBatch`, `flashAttention`, `mainGpu`, `splitMode` and `tensorSplit`. Of the legacy snake_case keys only `gpu_layers` and `batch_size` remain.
- `threads` no longer accepts negative values. Use `0` for all CPUs.
- The decision plugin's optional peer moves from `@qvac/embed-llamacpp` to `@qvac/decision-ggml`. Apps that use `@qvac/inference` directly must install `@qvac/decision-ggml`. `@qvac/sdk` already depends on it.
- Discovery moves from `decision@1` to `decision@2`, so older delegated peers can't serve clients on this version.
- Kotlin: choice `criteria` is now `Map<String, DecideSingleRequestQuestionsValueChoiceCriteriaValue?>`, and the decision `FlashAttention` and `MainGpu` types are gone.
- Python: choice `criteria` is now a dict of key to description, not a list.
- The six `LAYA_*` constants keep their names and now point at Laya files in the format `@qvac/decision-ggml` loads, so apps download the new files on first load.

---
