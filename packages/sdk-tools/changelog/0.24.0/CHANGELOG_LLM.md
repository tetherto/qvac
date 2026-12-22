# QVAC SDK Tools v0.24.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk-tools/v/0.24.0

This release moves `@qvac/sdk-tools` to `@qvac/sdk` 0.28. The HTTP server now refuses cross-site browser writes, drops the deprecated snake_case config keys, and adds token log-probabilities, Hugging Face tokens for gated downloads, MolmoAct2 and Diffusion Policy on the VLA route, Qwen3-TTS, and WebM/MP4/Opus uploads for transcription. The bundler gains `--plugin` and the native-library check across workers, and the tools can now run as `qvac sdk <command>` from `@qvac/cli`.

## Breaking Changes

### Cross-site browser requests are refused

`POST` and `DELETE` requests, admin routes, WebSocket upgrades, and the `GET` routes that start work (VLA model lookup, video and audio job content) return `403 origin_not_allowed` when a browser sends them from an origin that is not in `--cors-origin` or `serve.cors.origins`. A browser request that leaves out `Origin` is refused when `Sec-Fetch-Site` is `cross-site` or `same-site`. Requests from curl, SDKs and agents, which send neither header, are not affected.

If a web page or app calls the server, list its origin:

```bash
qvac-sdk serve --openai --cors-origin http://localhost:5173
```

The allowlist now also accepts app origins such as `chrome-extension://<id>` and `tauri://localhost`. `file:`, `data:`, `blob:`, `javascript:` and `about:` origins are rejected. Files served from `/v1/files/{id}/content` carry `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`, so an uploaded HTML or SVG file does not run scripts as the server's origin.

### Deprecated config and music keys are removed

Model config in `serve.models.<alias>.config`, `qvac-sdk fit --set`, and `POST /qvac/v1/models/fit` accepts camelCase keys only; snake_case and kebab-case keys such as `ctx_size` and `main-gpu` are rejected instead of renamed with a warning. The music generation and edit routes no longer accept `keyscale` and `timesignature`, and audio understanding responses no longer return them.

**Before:**

```json
{ "config": { "ctx_size": 4096 }, "keyscale": "C major", "timesignature": "4" }
```

**After:**

```json
{ "config": { "ctxSize": 4096 }, "keyScale": "C major", "timeSignature": "4" }
```

### `@qvac/cli` no longer runs the tools at the top level

`qvac serve` and the other top-level commands in `@qvac/cli` now exit with an error that names the replacement, such as `` `qvac serve` is now `qvac sdk serve` ``. Run the tools as `qvac-sdk <command>`, or as `qvac sdk <command>` from `@qvac/cli`.

### AI SDK provider and plugins depend on this package

`@qvac/ai-sdk-provider` and the OpenCode and OpenClaw plugins now run the server from `@qvac/sdk-tools` instead of `@qvac/cli`. Install this package next to them:

```bash
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/sdk-tools
```

## New APIs

### Running the tools from another command

The package exports `runSdkTools` from `@qvac/sdk-tools/cli`. `name` sets the command shown in help text and hints. `@qvac/cli` uses it to run the tools as `qvac sdk`.

```typescript
import { runSdkTools } from '@qvac/sdk-tools/cli'

runSdkTools({ name: 'qvac sdk', args: ['serve', '--openai'] })
```

### Token log-probabilities and assistant message continuation

`/v1/chat/completions` accepts OpenAI's `logprobs` and `top_logprobs`, and `/v1/completions` accepts `logprobs` (0 to 5). Both return log-probabilities per generated token, in streaming and non-streaming responses. An invalid value returns `400 invalid_logprobs`.

```bash
curl -sS http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Hi"}],"logprobs":true,"top_logprobs":3}'
```

### Hugging Face token for gated and private repositories

`qvac-sdk serve` reads a Hugging Face access token from the file named by `--hf-token-file`, or from the `HF_TOKEN` environment variable when the flag is not set, and uses it for model downloads. The file must be a regular file; a file readable beyond its owner prints a warning. There is no flag that takes the token itself, so it stays out of the process list.

```bash
qvac-sdk serve --openai --hf-token-file ~/.config/qvac/hf-token
```

### VLA: MolmoAct2 and Diffusion Policy

`POST /qvac/v1/vla/actions` runs MolmoAct2 and MolmoAct2-Think. A request can carry `depthImage`, and pass back the previous response's `depth_bins` in `depthCache` so the model skips recomputing depth. The response adds `depth_bins`, `depth_cache_ready`, and `stats.depthMs`.

```json
{
  "model": "molmoact2-think",
  "images": [{ "pixels": "<base64 RGB>", "width": 640, "height": 480 }],
  "tokens": [151644, 8948],
  "noise": [],
  "depthImage": { "pixels": "<same frame>", "width": 640, "height": 480 }
}
```

Diffusion Policy models also load as `ggml-vla`. Their `config` takes `centerCrop` (default `true`), and they take no tokens.

### Bundler: plugin list and other workers

`qvac-sdk bundle` with no subcommand now runs `bundle sdk`. `--plugin <specifier>` (repeatable) sets the plugins to bundle and replaces the list from `qvac.config.*`. `--other-worker <name>=<bundle>` names the bundle of another Bare worker in the same app, and `--other-worker-root <name>=<folder>` names the folder it was bundled from when that is not the project root. The bundle fails when the workers ship conflicting native libraries.

```bash
qvac-sdk bundle sdk --other-worker sync=workers/sync/index.bundle \
  --other-worker-root sync=workers/sync
```

## Features

- Qwen3-TTS loads as a `tts` model with `ttsEngine: "qwen3-tts"`, and `qvac-sdk configure` offers a Qwen3-TTS preset (1.7B Base talker with its projector, voice cloning from `referenceAudioSrc`).
- Transcription and translation uploads accept WebM, MP4, Opus and the other formats `@qvac/sdk` 0.28 decodes, so a browser `MediaRecorder` recording transcribes instead of returning empty text.
- `/v1/chat/completions` forwards `reasoning_content` on assistant messages in history to the model, for models whose chat template uses past reasoning.
- Instance segmentation and object pose models are classified under their own endpoint categories in the model catalog.

## Bug Fixes

- In `verbose_json` transcription responses, `text` now puts a space between trimmed segments instead of joining their words.
- The registry store and its Hyperswarm close 30 seconds after the last registry call and reopen on the next one, so an idle server keeps no DHT node or peer connections.

## Other Changes

- Requires `@qvac/sdk` `^0.28.0`.
- `@qvac/rag` 0.15 is accepted alongside 0.11 to 0.14.
