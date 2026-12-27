# 🔌 API Changes v0.24.0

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
qvac-sdk serve --hf-token-file <path>      // without it, serve reads HF_TOKEN from the environment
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
