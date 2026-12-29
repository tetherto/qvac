# Changelog

## [0.24.0]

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

## [0.23.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk-tools/v/0.23.0

This is the first release of `@qvac/sdk-tools`, the new home of the QVAC SDK commands that used to ship in `@qvac/cli`: the OpenAI-compatible HTTP server, the worker bundler, and the `doctor`, `fit`, `storage`, `configure` and `verify` commands. It installs the `qvac-sdk` command and runs on `@qvac/sdk` 0.27. Compared with `@qvac/cli` 0.22.0, the server adds reasoning effort, stop strings, vector store file routes, image input for decisions and FLUX.2 Core ML edits, and decisions now run on `@qvac/decision-ggml`.

## Breaking Changes

### Decision requests a model cannot take now fail instead of being trimmed

`POST /v1/decisions` now runs on `@qvac/decision-ggml` through `@qvac/sdk` 0.27. The request and response shapes are the same, but some requests that used to succeed now return HTTP 400 with a code that says why:

- An input too long for the model returns `400 invalid_question`. The old server cut the input to fit and answered anyway.
- A request the model cannot take, such as more score levels than it supports, also returns `400 invalid_question` with the model's reason.
- A predicate question sent to a model that answers with a rating rather than a probability, such as a LEV model, returns `400 unsupported_question` before inference.

If you relied on truncation, shorten the input or give the decision model a larger `ctxSize` in its serve config entry.

## New Package and Command

The SDK commands now live in `@qvac/sdk-tools` and run as `qvac-sdk`. The commands and their options are the same as in `@qvac/cli` 0.22.

```bash
npm i -g @qvac/sdk-tools
qvac-sdk serve --openai

# or without a global install
npx @qvac/sdk-tools bundle sdk
```

The SDK commands in `@qvac/cli` are deprecated. Its `qvac` command still runs every SDK command by forwarding it to this package, with a warning on stderr, and a future release removes them.

`qvac-sdk` runs as the app `@qvac/sdk-tools`, while `qvac` ran as `@qvac/cli`, so the model links and KV caches saved by `qvac` are not used by default. Set `QVAC_APP_NAME=@qvac/cli` to keep using them:

```bash
QVAC_APP_NAME=@qvac/cli qvac-sdk serve --openai
```

## New APIs

### Reasoning effort on chat completions

`POST /v1/chat/completions` and the batch chat route accept OpenAI's `reasoning_effort`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Each model supports only the levels its chat template defines. `none` turns reasoning off, like `reasoning_budget: false`, and leaving the field out or sending `null` keeps the model's default.

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Explain the tradeoffs."}],"reasoning_effort":"low"}'
```

A level the model cannot use returns `400 invalid_reasoning_effort`, as does a level that contradicts `reasoning_budget`. With `stream: true`, the model can reject a level only after the stream has started, so the response is `200` and the stream carries an error event with that code before `[DONE]`. In a batch, the error lists the level each prompt asked for, so you can find the one to change. `/v1/completions` and `/v1/responses` do not apply the field.

### Stop strings on chat and text completions

`/v1/chat/completions` and `/v1/completions` now honor `stop`. Generation ends at the first exact, case-sensitive match, the stop string itself is not returned, and `finish_reason` is `stop`. When streaming, text that might be the start of a stop string is held back until it is known not to be one, so a stream never shows part of a stop string.

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Count to 10"}],"stop":["5"]}'
# choices[0].message.content ends before "5"
```

### Vector store files and chunking

The OpenAI vector store API gains its file routes: list the files in a store, read one, and remove one. `chunking_strategy` is now honored when you create a store or add a file. `auto` keeps the default chunking, and `static` sets the chunk size (100 to 4096 tokens) and an overlap of at most half of it.

```bash
curl -X POST localhost:11435/v1/vector_stores \
  -H 'Content-Type: application/json' \
  -d '{"chunking_strategy":{"type":"static","static":{"max_chunk_size_tokens":400,"chunk_overlap_tokens":100}}}'
curl "localhost:11435/v1/vector_stores/vs_123/files?limit=10&order=asc"
curl localhost:11435/v1/vector_stores/vs_123/files/file-abc
curl -X DELETE localhost:11435/v1/vector_stores/vs_123/files/file-abc
```

### Images in decision requests

User messages sent to `POST /v1/decisions` can carry `input_image` parts as base64 data URLs. The model needs a projector that reads images: set `projectionModelSrc` in the decision model's `config`. A model loaded without one rejects image input with `400 unsupported_input`, and remote image URLs and file IDs are rejected before model loading.

```json
{
  "model": "my-decision-model",
  "input": [
    {
      "role": "user",
      "content": [
        { "type": "input_text", "text": "What does the picture show?" },
        { "type": "input_image", "image_url": "data:image/png;base64,..." }
      ]
    }
  ],
  "questions": [
    { "type": "predicate", "name": "colorful", "instructions": "Is the image colorful?" }
  ]
}
```

### FLUX.2 image edits on Core ML

`POST /v1/images/edits` takes `init_image_mode` (`initial` or `reference`) for a single input image. `initial` noises the image by `strength` and denoises it, which is how a FLUX.2 Klein model loaded with its Core ML text-to-image sidecars edits an image. `reference` selects reference conditioning. Any other value returns `400 invalid_init_image_mode`.

## Other Changes

- `qvac-sdk configure` recognizes decision models by the registry's `decision` addon and links to the SDK's decision documentation for their load options.
- Fine-tuning through the server now uses the addon's default minimum learning rate instead of forcing `1e-8`.
- The HTTP server documentation now lives with this package's source, and the documentation site publishes it from there.
- `@qvac/rag` 0.14 is accepted alongside 0.11 to 0.13.

## [0.22.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.22.0

QVAC CLI 0.22.0 requires `@qvac/sdk@^0.26.0`. `qvac serve` gains fine-tuning jobs, speech-to-text and text-to-speech over WebSocket, and experimental VLA and BCI routes, and a new `qvac storage` command lists and cleans up what QVAC apps keep on disk. Four changes need attention when upgrading: model config keys are now camelCase, the CLI keeps its KV caches in its own app folder, worker bundles have to be rebuilt, and `backendsDir` is ignored.

## Breaking Changes

### Model config keys are camelCase

Model config keys are now camelCase everywhere the CLI takes them: `serve.models.<alias>.config`, `qvac fit --set`, and the `modelConfig` of `POST /qvac/v1/models/fit`. The old keys still work in this release and are removed in the next. Each old key prints one warning that names its replacement, for example:

```text
"serve.models.my-llm.config.ctx_size" is deprecated and will be removed in the next release. Use "serve.models.my-llm.config.ctxSize" instead.
```

**Before:**

```json
{
  "serve": {
    "models": {
      "my-llm": { "model": "QWEN3_600M_INST_Q4", "config": { "ctx_size": 8192, "gpu_layers": 99 } },
      "upscaler": {
        "model": "REALESRGAN_X4PLUS",
        "config": { "mode": "upscale", "upscaler": { "tile_size": 128 } }
      }
    }
  }
}
```

```bash
qvac fit QWEN3_8B_INST_Q4_K_M --set ctx_size=8192
```

**After:**

```json
{
  "serve": {
    "models": {
      "my-llm": { "model": "QWEN3_600M_INST_Q4", "config": { "ctxSize": 8192, "gpuLayers": 99 } },
      "upscaler": {
        "model": "REALESRGAN_X4PLUS",
        "config": { "mode": "upscale", "upscaler": { "tileSize": 128 } }
      }
    }
  }
}
```

```bash
qvac fit QWEN3_8B_INST_Q4_K_M --set ctxSize=8192
```

To migrate, start the server once, read the warnings, and rename each key they name. The OpenAI-compatible `/v1` routes keep their snake_case request and response fields, so OpenAI clients need no change.

Three smaller changes come with the rename:

- The music routes `POST /qvac/v1/audio/generations` and `POST /qvac/v1/audio/edits` take `keyScale` and `timeSignature`. `keyscale` and `timesignature` are accepted in this release with a warning. The `description` returned by `POST /qvac/v1/audio/understandings` carries both spellings in this release; read the camelCase ones.
- `GET /qvac/v1/runtime/capabilities` reports the `completion` and `fine-tuning` contracts at `version: 2`. A client that checks for version 1 of either contract has to accept 2. Every other contract stays at 1.
- The message of the `400 context_length_exceeded` error now names `ctxSize`. The error code is unchanged.

### The CLI keeps its storage in its own app folder

The SDK now gives each app its own registry store and KV caches, and shares only the model files. The CLI runs as the app `@qvac/cli`, whatever project it is started in.

**Before:**

```text
~/.qvac/kv-cache/              KV caches of every QVAC process on the machine
503 registry_busy              from /qvac/v1/registry/models while another process used the registry
DELETE /qvac/v1/kv_cache       reclaimed the automatic caches of every QVAC process
```

**After:**

```text
~/.qvac/apps/qvac+cli/kv-cache/   KV caches of the CLI only
503 registry_busy                 deprecated, no longer returned
DELETE /qvac/v1/kv_cache          reclaims the automatic caches of the app the server runs as
```

What this means when you upgrade:

- KV caches written by earlier versions are not read. The first turn of each conversation after the upgrade reads its whole prompt, and named cache sessions start again.
- Downloaded models are not downloaded again. They stay in the shared `models/` folder, and the CLI links an existing file the first time it uses it.
- The server keeps its own registry store, so `GET /qvac/v1/registry/models` and `/lookup` no longer wait on another QVAC process. Clients can stop handling `503 registry_busy`.
- The folders `kv-cache/`, `kv-cache-dir-ids/`, `registry-corestore/` and `corestore/` directly under `~/.qvac` are left in place for apps on SDK 0.24 and earlier. Delete them by hand once no such app is left.

To run the CLI under another app name, set `QVAC_APP_NAME` in the environment. `qvac serve` also takes `appName` from its config file.

### Rebuild worker bundles made with `qvac bundle sdk`

`qvac bundle sdk` now packs the worker with bare-stow 0.4, which starts a worker as `start({ ipc }, ready)` instead of `start(ipc, ready)`. The entries the command writes change with the next bundle, so run `qvac bundle sdk` again after upgrading. A worker entry you wrote by hand needs the new signature.

**Before:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

**After:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

Pear apps install `bare-stow-target-pear-runtime@^0.4.0`, because the SDK's peer range moves to `^0.4.0`.

### `backendsDir` in model config is ignored

`backendsDir` let a caller name a folder that the engines loaded native libraries from. The model fit route takes model config from HTTP callers, so anyone who could reach the server could point it at a folder of their choosing. The key is now ignored in `serve.models.<alias>.config` and in the `modelConfig` of `POST /qvac/v1/models/fit`. It is still accepted, so existing configs load, and the server logs `"modelConfig.backendsDir" is not supported and was ignored.`

**Before:**

```json
{ "config": { "ttsEngine": "supertonic", "backendsDir": "/path/to/backends" } }
```

**After:**

```json
{ "config": { "ttsEngine": "supertonic" } }
```

Engines load the backends the runtime locates. Remove the key to stop the warning.

## New APIs

### Fine-tuning jobs on `qvac serve`

`qvac serve --openai` now serves OpenAI's fine-tuning routes for LoRA fine-tuning of a chat model: `POST` and `GET /v1/fine_tuning/jobs`, `GET /v1/fine_tuning/jobs/{id}`, and `cancel`, `pause`, `resume` and `events` under a job. Every job route is admin-only and answers `403 admin_disabled` unless the server starts with `--enable-admin` or `"enableAdmin": true` under `serve`.

```bash
qvac serve --openai --enable-admin

# 1. Upload chat-format JSONL: one {"messages": [...]} per line, with at least one assistant message
curl -sS localhost:11435/v1/files -F purpose=fine-tune -F file=@train.jsonl

# 2. Start a job; it is returned as queued
curl -sS localhost:11435/v1/fine_tuning/jobs -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","training_file":"file-abc","method":{"type":"supervised"}}'

# 3. Poll until succeeded, then download the adapter
FILE_ID=$(curl -sS localhost:11435/v1/fine_tuning/jobs/ftjob-123 | jq -r '.result_files[0]')
curl -sS localhost:11435/v1/files/$FILE_ID/content -o adapter.gguf
```

The result is a LoRA adapter in GGUF, listed in `result_files` as a file with `purpose: "fine-tune-results"`. It is not a hosted model, so `fine_tuned_model` is always `null`. Apply the adapter with `config.lora` on a `serve.models` entry.

Where the routes differ from OpenAI's:

- Only `method.type: "supervised"` is accepted. `n_epochs` is passed to the trainer. `batch_size` and `learning_rate_multiplier` must be `"auto"`.
- The create body takes QVAC fields at the top level: `learning_rate`, `lora_rank`, `lora_alpha`, `lora_modules` and `context_length`.
- A model runs one job at a time, and a second one answers `409 model_busy`. Training holds the model, so chat requests on that alias wait. `DELETE /v1/models/{id}` answers `409 model_busy` while a job holds the model.
- `pause` keeps a checkpoint that `resume` continues from, and `cancel` deletes it.
- Jobs, checkpoints and adapters live in memory and a temporary directory, so a restart loses them. The server keeps 256 jobs and answers `429 too_many_jobs` when none of them has finished.

Two changes to `/v1/files` come with this. `DELETE /v1/files/{id}` is new and deletes a file, including an adapter on disk. `GET /v1/files` lists fine-tuning results next to uploads.

### Speech-to-text and text-to-speech over WebSocket

Two WebSocket routes stream speech in and out of a loaded model, one per direction. Until now `qvac serve` could only stream speech out, over Server-Sent Events.

`/qvac/v1/audio/speech/stream` takes text and returns audio. Send text in `input_text.delta` events and end with `input_text.done`. The server announces the format, sends s16le mono PCM in binary frames, then `speech.audio.done`.

```js
const ws = new WebSocket('ws://localhost:11435/qvac/v1/audio/speech/stream?model=tts')
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello from QVAC.' }))
  ws.send(JSON.stringify({ type: 'input_text.done' }))
}
ws.onmessage = (e) => (typeof e.data === 'string' ? console.log(e.data) : play(e.data))
```

`/qvac/v1/audio/transcriptions/stream` takes audio and returns text. Send raw PCM in binary frames, 16 kHz mono in the alias's `audioFormat` (`s16le` unless configured), then `{"type":"input_audio.done"}`. The server sends one `transcript.text.delta` per segment and a final `transcript.text.done` with the full text.

```text
→ <binary PCM> ... {"type":"input_audio.done"}
← {"type":"transcript.text.delta","delta":"Hello there."}
← {"type":"transcript.text.done","text":"Hello there."}
```

`model` and the other options go in the query string: `prompt` for transcription, and `response_format` (`pcm` or `wav`) and `instructions` for speech. The transcription route takes a whisper or parakeet alias, and a whisper alias needs a `vadModelSrc`. MOSS-SoundEffect and MOSS-Speech do not stream; use `POST /v1/audio/speech` for them.

Things to know before you build on these routes:

- The upgrade request goes through the same bearer key and `Host` checks as every other route, and a request refused before the upgrade gets the usual JSON error and HTTP status. A plain `GET` answers `426 upgrade_required`.
- CORS does not cover WebSockets, so the server refuses an upgrade from a browser `Origin` outside `--cors-origin` or `serve.cors.origins` with `403 origin_not_allowed`.
- Browsers cannot set an `Authorization` header on a WebSocket, so a server started with `--api-key` takes these sockets from non-browser clients only.
- A message is at most 4 MiB and a socket takes at most 100 MiB of input. A socket that sends nothing for 60 seconds before ending its input is closed.
- A failure after the upgrade sends an `error` event and closes the socket with `1008`, `1009`, `1011` or `1013`.

### `qvac storage`: see and clean up what QVAC apps keep on disk

Model files are shared by every QVAC app on the machine. Each app links the models it uses, and a model leaves the disk only once no app links it. `qvac storage` lists the apps with their models, followed by the models no app links, and removes what is no longer used.

```bash
qvac storage                          # every app with its models, then models no app links
qvac storage remove-app my-old-app    # its model links, KV caches and registry stores
qvac storage remove-model <model>     # a model for every app, named as the listing shows it
qvac storage remove-partials          # partial downloads nobody is writing
```

`--force` on `remove-app` and `remove-model` also acts on apps that are running; a loaded model always stays. `--models-dir <dir>` on `remove-model` names the model's custom models folder, which the listing shows beside it. `--json` prints the result as JSON. Nothing is removed while any app is downloading a model; run the command again once the download ends.

Models downloaded by earlier versions appear under the models no app links until an app on this version uses them.

### `fallbackSrc` on serve model entries

When a catalog model cannot be downloaded from the registry, the load error says to pass a `fallbackSrc`, but `serve.models` had no place for it. An entry now takes `fallbackSrc`, an HTTP URL or a local file path that the model is loaded from in that case.

```json
{
  "serve": {
    "models": {
      "qwen35-4b": {
        "model": "QWEN3_5_4B_MULTIMODAL_Q4_K_M",
        "preload": true,
        "fallbackSrc": "/models/Qwen3.5-4B-Q4_K_M.gguf"
      }
    }
  }
}
```

`fallbackSrc` goes on the entry, next to `model` or `src`. Inside `config` it fails at startup with a message that points to the entry-level field. It applies to a catalog model only, so an entry whose `src` is a path or a URL outside the catalog rejects it, and so does a sharded or multi-file model.

### Experimental VLA routes

`qvac serve` could load vision-language-action models but had no route to run them. Three routes under `/qvac/v1/vla` now predict robot actions with a SmolVLA, π₀.₅ or GR00T alias. They are experimental, and their request and response shapes may change in a minor release.

```bash
# The model's sizes: chunkSize, numCameras, tokenizerMaxLength, ...
curl -sS localhost:11435/qvac/v1/vla/models/smolvla

# One action chunk from camera frames, a tokenized instruction and the robot state
curl -sS localhost:11435/qvac/v1/vla/actions -H 'Content-Type: application/json' \
  -d '{"model":"smolvla","images":[{"pixels":"...","width":640,"height":480},{"pixels":"...","width":640,"height":480}],"tokens":[1,4521,302,2],"state":[0.1,0.2]}'
# { "object": "vla.actions", "chunk_size": 50, "action_dim": 7, "actions": [[...], ...], "stats": { ... } }

# Switch a multi-embodiment GR00T model to another embodiment without a reload
curl -sS localhost:11435/qvac/v1/vla/models/groot/embodiment -H 'Content-Type: application/json' \
  -d '{"embodiment":"libero_sim"}'
```

The server does not tokenize: send the instruction already tokenized with the model's own tokenizer. It does letterbox and normalize raw RGB frames and pad the tokens, mask and state to the model's sizes. A model runs one action request at a time, and another one sent meanwhile gets `429`.

### Experimental BCI transcription route

`POST /qvac/v1/bci/transcriptions` transcribes a neural-signal recording through a BCI alias. The request and response follow `/v1/audio/transcriptions`, with `response_format` `json`, `text`, `verbose_json`, `srt` or `vtt`. The route is experimental and admin-only: it needs `--enable-admin`, because the model's reader does not yet check a recording's channel count against the model.

```bash
curl -sS localhost:11435/qvac/v1/bci/transcriptions -F model=bci -F file=@recording.bin
# { "text": "not too controversial" }

# Decode in sliding windows and stream the text as Server-Sent Events
curl -sSN localhost:11435/qvac/v1/bci/transcriptions -F model=bci -F stream=true -F file=@recording.bin
```

Without `stream`, a recording must fit one decode of at most 3000 timesteps of 20 ms. Send a longer one with `stream: true`, and tune the window with `window_timesteps` and `hop_timesteps`.

### Choose the iOS engine when bundling for React Native

`qvac bundle sdk --target react-native` now builds the iOS worker for JavaScriptCore by default. The new `--ios-engine` flag selects `javascriptcore` or `v8`. Another target refuses the flag.

```bash
qvac bundle sdk --target react-native --ios-engine v8
```

V8 on iOS needs the `com.apple.developer.kernel.extended-virtual-addressing` entitlement, which free Apple developer accounts cannot sign with.

## Bug Fixes

### Agents without a cache key reuse the KV cache after tool calls

The automatic KV cache on `/v1/chat/completions` matches on the message history and misses once the history ends in a tool call and its results. An agent that sends no cache key therefore read the whole prompt again on every step of a tool loop.

On a loopback bind with no API key, `qvac serve` now loads language models with `cacheShareAcrossKeys: true` unless the model's `config` sets it. On such a model, a chat request with `tools` and no key, and any Responses request without a key, starts from the prompt prefix the model holds in memory, so the turn after a tool call reuses the previous turn.

Two limits apply. The shared state is in memory, so it does not survive a restart, and conversations that alternate on one model can evict each other. Name a cache session with `X-QVAC-KV-Cache-Key` for either case.

Sharing lets one client tell whether another sent the same prompt prefix, so it stays off on every other bind. If other users on the machine can reach a loopback server, start it with `--api-key`, which keeps sharing off for every model whose `config` does not set `cacheShareAcrossKeys: true`.

## Model Changes

Seventeen model constants get new names that say which model they load. They are new names for models already in the catalog, and `serve.models.<alias>.model`, companion `*Src` fields and `qvac fit` take the new names. The old names still resolve and load the same files, so existing configs keep working. Switch to the new names before the old ones are removed in a future release. The CLI takes every model constant of the SDK it runs with, so the models new in SDK 0.26.0 are listed in the SDK release notes.

| Old name                                       | New name                                           |
| ---------------------------------------------- | -------------------------------------------------- |
| `WAN2_1_I2V_14B_Q4_K_M`                        | `WAN2_1_I2V_14B_480P_Q4_K_M`                       |
| `WAN2_1_I2V_14B_Q4_K_M_1`                      | `WAN2_1_I2V_14B_720P_Q4_K_M`                       |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`          | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0`        |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M`        | `VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M`      |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0`   | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0` |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1`        | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`         |
| `VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1`      | `VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M`       |
| `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1` | `MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0`  |
| `OCR_DOCTR`                                    | `OCR_DOCTR_RECOGNIZER`                             |
| `OCR_DOCTR_1`                                  | `OCR_DOCTR_DETECTOR`                               |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE`           | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES`        |
| `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1`         | `TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB`         |
| `TTS_COSYVOICE3_VOICE_COSYVOICE`               | `TTS_COSYVOICE3_VOICE_COSYVOICE_EN`                |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_1`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH`                |
| `TTS_COSYVOICE3_VOICE_COSYVOICE_2`             | `TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE`         |
| `WHISPER_Q8_0`                                 | `WHISPER_TINY_ACFT_Q8_0`                           |
| `WHISPER_Q8_0_1`                               | `WHISPER_TINY_EN_ACFT_Q8_0`                        |

## [0.21.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.21.0

QVAC CLI 0.21.0 moves to `@qvac/sdk@^0.25.0` and adds `qvac fit`, which tells you from the terminal whether a model or a set of models fits your machine before you download anything. `qvac serve` gains two routes, one that calls custom plugins and one that reports the runtime's capability contracts. Three changes need attention when upgrading: model fit verdicts are stricter on shared memory, `/v1/responses` and `/v1/chat/completions` report tool calls and token usage the way OpenAI clients expect, and vector stores from earlier releases have to be created again.

## Breaking Changes

### A model that overflows shared memory no longer fits

`POST /qvac/v1/models/fit` now applies the shared-pool check to each model on its own. When a model's rows share one memory pool, such as a Metal GPU or an integrated GPU plus the CPU, the model is `does-not-fit` if those rows together take more than 90% of the pool's free memory, even when each row fits. A single model's `verdict` is its `status`, so on a Mac a request that answered `fits` can now answer `does-not-fit`. A row alone in its pool, such as a discrete GPU, keeps the engine's answer. An alias loaded with `modelFitPolicy: 'refuse'` is refused under the same rule.

**Before:**

```jsonc
// POST /qvac/v1/models/fit, one model whose Metal and CPU rows each fit
{ "object": "model_fit", "verdict": "fits", "models": [{ "model": "my-llm", "status": "fits" }] }
```

**After:**

```jsonc
{
  "object": "model_fit",
  "verdict": "does-not-fit",
  "models": [
    {
      "model": "my-llm",
      "status": "does-not-fit",
      "reason": "devices sharing one pool need more than 90% of its free memory: host 19642 MiB of 18104 MiB free"
    }
  ]
}
```

If you relied on the old verdict, lower `ctx_size` or pick a smaller quantization and ask again. `qvac fit <model> --set ctx_size=0` reports the longest context that fits.

### Tool calls on `/v1/responses` are `completed`, and usage counts the whole prompt

These two changes make coding agents that follow the OpenAI shapes work against `qvac serve`.

A `/v1/responses` response in which the model called tools now has `status: "completed"`. It used to be `requires_action`, which is not a Responses API status and stopped the Pi coding agent on its first tool call. The response no longer carries `required_action`. Read the calls from the `function_call` items in `output`.

`usage.prompt_tokens` on `/v1/chat/completions` now counts the whole prompt. On a KV cache hit it used to count only the newly read tokens, so a client that compacts its history on token usage never did. The part the cache already held is reported as `usage.prompt_tokens_details.cached_tokens`, and `/v1/responses` reports it as `usage.input_tokens_details.cached_tokens`.

**Before:**

```jsonc
// POST /v1/responses, model called a tool
{ "status": "requires_action", "required_action": { "type": "submit_tool_outputs" }, "usage": { "input_tokens": 262 } }
// POST /v1/chat/completions, cache hit on a 262-token prompt
{ "usage": { "prompt_tokens": 14, "total_tokens": 20 } }
```

**After:**

```jsonc
{ "status": "completed", "usage": { "input_tokens": 262, "input_tokens_details": { "cached_tokens": 248 } } }
{ "usage": { "prompt_tokens": 262, "prompt_tokens_details": { "cached_tokens": 248 }, "total_tokens": 268 } }
```

To migrate, stop branching on `requires_action` and look for `function_call` items in `output`. If you bill or budget on `prompt_tokens`, subtract `cached_tokens` to get the newly read part.

The message of the `400 context_length_exceeded` error now reads "The request exceeds the context window of this model", which the Pi coding agent recognizes as a signal to compact. The error code is unchanged.

### Vector stores are rebuilt on `@qvac/rag`

The SDK no longer has a RAG API, so `/v1/vector_stores` on `qvac serve --openai` now stores and searches files with the standalone `@qvac/rag` package. The routes and their request and response shapes stay the same, but the data does not carry over.

- Stores created with CLI 0.20.x or earlier are not listed or searched, and a request for one returns `404 vector_store_not_found`. Create the store again with `POST /v1/vector_stores`, upload each file with `POST /v1/files`, and attach it with `POST /v1/vector_stores/{id}/files`. The old data stays in the `rag-hyperdb` and `rag-turbovec` folders next to the cache directory until you delete them.
- Each store now has a folder under `serve/vector-stores` next to the SDK `cacheDirectory`, which is `~/.qvac/serve/vector-stores` by default.
- A store is open in one server at a time. While another server on the same data directory has it open, search, attach and delete return `409 vector_store_in_use`.
- A store is tied to the embedding weights and the `pooling`, `attention` and `embdNormalize` settings it was ingested with, not only to the alias name. Pointing the alias at other weights returns `400 embedding_model_mismatch`.

Two things improve with the move. Every search hit carries the `file_id` and `filename` of the upload it came from, including after a server restart, and attaching the same `file_id` again replaces its chunks. `max_num_results` defaults to 5.

## New APIs

### `qvac fit`: check a model against your machine before downloading it

`qvac fit` answers "will this model, or this set of models, fit my machine" from the terminal. It runs each model's engine fitter against the registry's description of the model, which is tens of KB, or against the model's own files when it is already downloaded. The answer is the one `POST /qvac/v1/models/fit` gives for the same input.

```bash
# One model at 8K context
qvac fit QWEN3_8B_INST_Q4_K_M --set ctx_size=8192

# Two models loaded together, the larger at the longest context that fits
qvac fit QWEN3_8B_INST_Q4_K_M QWEN3_600M_INST_Q4 --set QWEN3_8B_INST_Q4_K_M:ctx_size=0

# A translation model with its language pair
qvac fit BERGAMOT_DE_EN --set engine=Bergamot --set from=de --set to=en

# Every SDK model, language models at the longest context that fits, as JSON
qvac fit --catalog --set llamacpp-completion:ctx_size=0 --json
```

Each model is an SDK model constant name or a `serve.models` alias from the config file. The output shows each model's verdict alone, the context and GPU layers a language model was judged at, and the memory it takes on each device against what is free, followed by the verdict for the set and what it takes from each memory pool.

`--set [target:]key=value` sets the config to judge with and is repeatable. The target is a model, or a model type such as `llamacpp-completion` for every model of that type; without a target the setting applies to every model. A model's own setting wins over its type's, and its type's over one for every model. A dotted key nests (`contextParams.n_ctx=4096`), and a value is read as JSON when it parses and as a string otherwise.

`--json` prints the response shape of the `models/fit` route. `--catalog` judges every SDK model on its own and lists the models with no verdict apart, each with its reason. `-c, --config <path>` names the config file that holds the aliases.

The exit status makes the command usable in scripts: `0` fits, `2` does not fit, `3` unknown, `1` error. `--catalog` exits `0` once every model is judged.

A language model is judged at the SDK's default context of 1024 tokens unless `ctx_size` is set. A model made of several parts needs its engine and companion files in its config: a TTS model needs `ttsEngine`, and a translation model needs its `engine` and language pair. A companion file on its own, such as a projector, VAE or codec, cannot be judged; judge the model that loads it.

When the engine fitter rejects a load (`MODEL_FIT_REJECTED`), the error is followed by a hint: a companion file such as a projector, VAE or codec is judged through the model that loads it, and a model made of several parts needs its companion files and settings, passed with `--set` or through a serve alias. `--catalog` lists these models under their own heading, with the hint printed once; the JSON is unchanged.

### Model fit results say why

Each entry of `models` in the `POST /qvac/v1/models/fit` response can now carry a `reason`. It is present when the model's `status` is `unknown`, and when it is `does-not-fit` because devices sharing one memory pool overflow it. `qvac fit` prints the same reason next to the model.

```jsonc
// POST /qvac/v1/models/fit, models[] entry
{
  "model": "TTS_EN_SUPERTONIC_Q8_0",
  "status": "unknown",
  "devices": [],
  "stats": {},
  "reason": "the engine fitter could not size this load"
}
```

### Call a custom plugin over HTTP

`POST /qvac/v1/plugins/:name/invoke` calls a handler of a custom plugin, which until now was reachable only through the SDK's `invokePlugin()` and `invokePluginStream()`. The route runs whatever the plugin does, so it is admin-only: it answers `403 admin_disabled` unless the server was started with `--enable-admin`, and it refuses browser requests from an origin outside the CORS allowlist.

The plugin must be registered in the worker that serve runs. List it under `plugins` in `qvac.config.*` and run `qvac bundle sdk`, then give the plugin an alias whose `type` is its model type:

```json
{
  "serve": {
    "models": {
      "echo": { "src": "./models/echo.bin", "type": "echo-plugin" }
    }
  }
}
```

```bash
qvac serve --enable-admin
curl -sS http://localhost:11435/qvac/v1/plugins/echo-plugin/invoke \
  -H "Content-Type: application/json" \
  -d '{"model": "echo", "handler": "echo", "params": {"text": "hi"}}'
# { "object": "plugin.invocation", "model": "echo", "handler": "echo", "result": { "text": "hi" } }
```

`:name` is the plugin's model type and `model` is an alias of that type. `params` is passed to the handler as sent, and the plugin validates it. With `stream: true` a streaming handler answers with Server-Sent Events: a `plugin.invocation.chunk` per result, one `plugin.invocation.done`, then `data: [DONE]`.

Built-in model types answer `400 builtin_plugin`, because they have their own endpoints. Plugin errors map to `404 handler_not_found`, `400 invalid_plugin_params`, `400 handler_type_mismatch` and `502 plugin_response_invalid`. A plugin call cannot be cancelled: a client disconnect stops the stream, and the handler runs to the end.

### Ask the runtime which capability contracts it serves

`GET /qvac/v1/runtime/capabilities` lists the capability contracts that the runtime's registered plugins declare, with the major version of each. A client released separately from the server can check that the operations it needs are served before it loads a model. The route reads plugin registration only, so it loads no model and answers while the runtime is suspended.

```bash
curl -sS http://localhost:11435/qvac/v1/runtime/capabilities
```

```json
{
  "object": "list",
  "data": [
    {
      "id": "transcription",
      "version": 1,
      "operations": ["transcribe"],
      "partialOperations": ["transcribeStream"]
    }
  ]
}
```

`operations` are implemented by every registered plugin that declares the contract. `partialOperations` are optional operations that only some of those plugins implement. A call uses the plugin of the model it names, so a partial operation can fail for a given model.

### Images are accepted on user messages only

`qvac serve` now passes images to the model only as ordered content parts on user turns, so the model sees each image where the client put it in the message. An `image_url` part on a system, developer or assistant message returns `400 unsupported_image_content` on `POST /v1/chat/completions` and `POST /qvac/v1/chat/batch`. Such a request used to fail inside the engine without a clear error.

## Features

### Malformed tool calls are recovered

With SDK 0.25 the engine repairs tool calls that a model writes slightly wrong, so agent loops against `qvac serve` lose fewer calls. Arguments are repaired against the tool's declared schema before validation, for example an object sent as a JSON string or arguments wrapped in an extra key, and a bare `<function=NAME>` block for a declared tool is read as a call and kept out of the streamed text. In the dialects whose template ends the turn at a call, a call followed by more prose is shown as text instead of being run.

## Bug Fixes

### Serve shows why it downloads a cached model again

When a cached model file failed its size or checksum check, `qvac serve` downloaded it again and printed no reason. Serve now prints the SDK's warnings and errors during a model load, so the log names the file and what was wrong with it:

```
Loading model "classifier" from registry://...
Ignoring cached mobilenetv3_3class_v3_fp16.gguf at ~/.qvac/models/56aaf68e0d8e18d7_mobilenetv3_3class_v3_fp16.gguf: size 29, expected 3084800
Model "classifier" loaded (SDK modelId: 3efb6c6770cd8af0).
```

A cache hit adds no output.

### Uploads are written to private temporary directories

Audio and image uploads that serve writes to disk for the engine used to go into the shared OS temp directory at a guessable path with default permissions. Each upload now gets its own owner-only directory and an owner-only file, and the directory is removed with the file. Other local users can no longer read an upload or plant a file at its path.

## [0.20.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.20.0

QVAC CLI 0.20.0 brings named KV cache sessions to `/v1/chat/completions`, so coding agents that talk to `qvac serve --openai` over chat completions stop re-reading the whole prompt after every tool call.

## New APIs

### Named KV cache sessions on `/v1/chat/completions`

Chat completions already cached each conversation automatically, by hashing the message history to find the previous turn. That lookup stops matching once the history ends in a tool call and its results, so an agent loop re-read the full prompt on every step. A request can now name its cache session, as `/v1/responses` already allowed, and a named session survives tool calls. On Qwen3.5 9B with a 6.6k-token prompt, the step after a tool result went from 18.5 s to 2.8 s.

Name the session with one of, in order of precedence: the `X-QVAC-KV-Cache-Key` header, `metadata.qvac_kv_cache_key` in the body, or OpenAI's `prompt_cache_key` in the body.

```bash
curl http://localhost:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-llm",
    "prompt_cache_key": "my-session",
    "messages": [{"role": "user", "content": "What is the weather in London?"}]
  }'
```

A key must be a nonempty string of at most 512 UTF-8 bytes; anything else returns `400 invalid_kv_cache_key`. Use one key per conversation and resend it with the growing history. A `prompt_cache_key` is combined with the messages up to the first user turn, so a client that sends one key per user, as OpenAI suggests, still gets a cache per conversation. A header or metadata key is used as sent and selects the same session on `/v1/responses`.

Requests without a key keep the automatic cache. A keyed request reports SDK cache occupancy as `usage.qvac_cache_tokens`; this is not a count of reused tokens. Named caches on both endpoints share one 4 GiB quota and 24-hour idle TTL.

The QVAC plugins for OpenCode and OpenClaw have the host send its session id as `prompt_cache_key` from their 0.5.0 releases. The pi coding agent sends one when `PI_CACHE_RETENTION=long` is set.

### `prompt_cache_key: null` counts as absent

Both `/v1/chat/completions` and `/v1/responses` now treat `prompt_cache_key: null` as no key. `/v1/responses` used to answer `400 invalid_kv_cache_key`.

## [0.19.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.19.0

QVAC CLI 0.19.0 moves to `@qvac/sdk@^0.24.0`. `qvac serve` now listens on port 11435 by default, gains runtime state and admin-gated suspend and resume routes, experimental world scene routes, and named KV cache sessions for `/v1/responses`, which also works with Codex requests. Model fit answers from per-device memory, and `qvac bundle sdk` packages the worker with bare-stow for desktop, phone, Pear and Python apps.

## Breaking Changes

### `qvac serve` listens on port 11435

The default port moves from 11434 to 11435, so it no longer collides with Ollama. Clients that relied on the default need the new port, or start the server on the old one.

**Before:**

```bash
qvac serve --openai   # http://127.0.0.1:11434/v1
```

**After:**

```bash
qvac serve --openai               # http://127.0.0.1:11435/v1
qvac serve --openai --port 11434  # previous behaviour
```

### `POST /qvac/v1/models/fit` reports per-device memory

The route follows the SDK's new model fit. The request body is strict: `execution` and `policy` are no longer accepted and answer `400`. The `invalid_execution` and `invalid_policy` error codes are removed, and `400 invalid_model_config` is added for a `config` the engine's schema refuses.

**Before:**

```jsonc
{ "models": [{ "model": "qwen9b" }], "execution": "concurrent" }
// → { "verdict": "likely-fits" | "likely-too-large" | "unknown", "basis", "evidence", "budget", "floorBytes", "reasons", ... }
```

**After:**

```jsonc
{ "models": [{ "model": "qwen9b" }] }
// → { "object": "model_fit", "verdict": "fits" | "does-not-fit" | "unknown",
//     "pools": [{ "id", "unified", "usedBytes", "freeBytes"?, "totalBytes"? }],
//     "models": [{ "model", "status", "devices": [...], "stats": { "ctxSize", "gpuLayers" } | {} }] }
```

### `/v1/responses` separates reasoning, and chat usage drops `cached_tokens`

`output[0]` of a `/v1/responses` answer is no longer always the `message` item. On a `<think>` model a `reasoning` item comes first, and a turn that only calls tools carries no empty `message` item. Find the item by `type` instead of by index. `usage.input_tokens` now reports the real prompt size; it was always `0`.

```jsonc
{
  "output": [
    {
      "type": "reasoning",
      "id": "rs_…",
      "summary": [],
      "content": [{ "type": "reasoning_text", "text": "…" }]
    },
    {
      "type": "message",
      "role": "assistant",
      "content": [{ "type": "output_text", "text": "answer only" }]
    }
  ],
  "usage": { "input_tokens": 120, "output_tokens": 7, "total_tokens": 127 }
}
```

On `/v1/chat/completions`, `usage.prompt_tokens_details.cached_tokens` is no longer sent.

### The MobileNet classifier alias names its model

The classifier weights are no longer bundled. An alias with `type` and no `src` fails with `serve.models.<alias>: "src" is required`.

**Before:**

```json
{ "serve": { "models": { "classifier": { "type": "ggml-classification" } } } }
```

**After:**

```json
{ "serve": { "models": { "classifier": { "model": "MOBILENETV3_3CLASS_V3_FP16" } } } }
```

### Bundling and `qvac doctor` follow the bare-stow worker

- Bundle again after upgrading. `qvac bundle sdk` writes the `qvac/worker/` folder and needs Node.js `^22.21.0 || >=24.9.0`.
- `qvac bundle sdk --host` defaults to this machine, or to every phone host for `--target react-native`. Pass `--host` for each other platform you ship.
- `qvac verify bundle` drops `--bare-runtime-version` and `--config`, `--json` reports one runtime per platform, and an `engines-mismatch` is a warning.
- `qvac doctor` reports the runtime check as `bare-sidecar-runtime` (was `bare-runtime`), and the failing addon case as `abi-mismatch`. Update scripts that match on these codes.

### Changes inherited from `@qvac/sdk` 0.24

- **No default system message.** A chat request with no system message reaches the model without one. Set `system_prompt` in the alias's `config` to keep "You are a helpful assistant.".
- **Text and media keep their order.** A user turn that mixes text and images reaches the model in the order sent, instead of images first.
- **EmbeddingGemma-300M constants changed files.** `EMBEDDINGGEMMA_300M_F32` is removed, and the other three constants resolve to the Dense-layer models. Re-ingest RAG workspaces built with the earlier files.
- **Remote RPC servers.** An alias with `rpc-servers` needs `@qvac/ggml-rpc-server` 0.9.1 or newer (protocol 116) on the remote hosts.

## New APIs

### Runtime state, suspend and resume

`GET /qvac/v1/runtime/state` reads the lifecycle state, and `GET /qvac/v1/runtime/models` lists the aliases whose model is loaded. `POST /qvac/v1/runtime/suspend` and `POST /qvac/v1/runtime/resume` are admin-only: start the server with `--enable-admin`, or they answer `403 admin_disabled`. While the runtime is suspended every other route answers `503 runtime_suspended`.

```bash
qvac serve --enable-admin --api-key-file ./key
curl -sS -X POST http://localhost:11435/qvac/v1/runtime/suspend -H "Authorization: Bearer $KEY"
# { "object": "runtime.state", "state": "suspended" }
```

`--enable-admin` on a non-loopback host needs `--api-key` or `--api-key-file`, even with `--allow-unauthenticated`.

### World scenes (experimental)

`POST /qvac/v1/world/scenes` creates an interactive scene from a first frame, `POST /qvac/v1/world/scenes/:id/steps` advances it with held keys, and `GET /qvac/v1/world/scenes/:id` reads it.

```bash
curl -sS localhost:11435/qvac/v1/world/scenes \
  -F model=abot-world -F prompt='| unknown | A forest path' -F image=@first-frame.jpg
# → 201 { "id": "scene_…", "object": "world.scene", "status": "active", … }

curl -sS localhost:11435/qvac/v1/world/scenes/scene_…/steps \
  -H 'Content-Type: application/json' -d '{"keys":["W"]}'
```

### Named KV cache sessions for `/v1/responses`

A Responses request can name the prompt cache it continues, so a long conversation is not re-evaluated each turn. Send `prompt_cache_key` in the body, the `X-QVAC-KV-Cache-Key` header, or `metadata.qvac_kv_cache_key`. `DELETE /qvac/v1/kv_cache` also clears these caches.

```jsonc
// POST /v1/responses
{ "model": "qwen9b", "input": "…", "prompt_cache_key": "conversation-1" }
// → usage: { "input_tokens": 2568, "qvac_cache_tokens": 2569, "output_tokens": 1, "total_tokens": 2569 }
```

### `/v1/responses` works with Codex requests

Tool types the server does not run, such as `web_search`, are skipped instead of rejected. `namespace` tools are flattened and their calls come back with the `namespace` split out again. Input items shaped `{ "role", "content" }` are accepted without `type`, `system` and `developer` turns are merged into one leading `system` turn, and a context overflow ends a stream with a `response.failed` event carrying `context_length_exceeded`.

### Transcription, speech and registry routes

- `POST /v1/audio/transcriptions` with `verbose_json` carries `language`, and per segment `no_speech_prob`, `speaker_turn_next` and `token_timestamps` when the whisper engine reports them.
- `POST /v1/audio/speech` forwards `instructions` to a CosyVoice3 alias as its style instruction.
- The registry routes answer `503 registry_busy` when another process holds the registry store.
- Alias `config` accepts the new SDK load options for whisper, Parakeet, text-to-speech and MOSS-Image, and resolves a model constant name in every `*Src` key.

### Bundling targets

`qvac bundle sdk --target <bare-sidecar|react-native|pear-runtime> --language <javascript|python>` packages the SDK worker for a desktop app, a phone app, a Pear app or a Python app.

## Bug Fixes

Close, bundle, verify and host-transport defects in the bare-stow worker are fixed.

## [0.18.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.18.0

QVAC CLI 0.18.0 moves to `@qvac/sdk@^0.23.0`. The QVAC surface of `qvac serve` gains OCR, image classification, image upscaling, music generation and editing, and read access to the live model registry. Context overflow now returns a client error instead of a server error, and failed streams close cleanly.

## Breaking Changes

### Context overflow returns `400 context_length_exceeded`

A request that does not fit the model's context used to fail as `500 internal_error`. It now returns `400 context_length_exceeded` with type `invalid_request_error`, so clients can tell a request that is too long from a server failure. A streaming response that overflows mid-stream sends the same envelope as an SSE error frame. Any other unexpected mid-stream error now reads `An internal error occurred.` instead of repeating the raw SDK message.

**Before:**

```json
// HTTP 500
{ "error": { "type": "server_error", "code": "internal_error", "message": "..." } }
```

**After:**

```json
// HTTP 400
{
  "error": {
    "code": "context_length_exceeded",
    "type": "invalid_request_error",
    "message": "The request exceeds the model's context capacity. Shorten the input, start a new conversation, or increase ctx_size."
  }
}
```

### Paging errors have their own codes

An invalid `limit` or `offset` on `/v1/models/catalog`, `/v1/videos` and the Responses `input_items` list returns `400 invalid_limit` or `400 invalid_offset` instead of `400 invalid_request`. Clients that match on `invalid_request` for these parameters need to match the new codes.

### `/v1/images/edits` forwards every uploaded image

With several `image` or `image[]` files, the server used to edit with the first and ignore the rest. It now forwards every file, in upload order, as SDK `init_images`, and the model must support multiple references. A single file still uses `init_image`, so send one image to a single-reference model.

### Deferred tools with reserved or clashing names are not offered

A deferred tool is no longer offered or loaded if its name is empty, is `auto`, `none` or `required`, or collides with an eager tool, `tool_search` or an earlier deferred tool once characters outside `A-Za-z0-9-` fold to `-`. Rename such tools.

### Changes inherited from `@qvac/sdk` 0.23

- **`pooling: "rank"` is rejected.** An embedding alias whose config sets `pooling: "rank"` now fails validation. Remove the field.
- **Remote RPC servers must speak protocol 112.** An alias with `rpc-servers` works only with `@qvac/ggml-rpc-server` 0.7.x on the remote hosts. Protocol 111 servers are rejected.
- **The model fit runs inside the worker.** Load-time fit checks and `POST /qvac/v1/models/fit` run in the SDK worker. If the fitter crashes, the worker and every model it holds go down with it.
- **One image or video generation per model.** A second concurrent generation on the same alias is rejected with `429 request_rejected_by_policy`.

## New APIs

### OCR

`POST /qvac/v1/ocr` reads text from a PNG, JPEG or BMP image sent as a multipart file, a base64 data URL or a `/v1/files` id. It returns text blocks with bounding boxes and confidence, and `stream: true` sends them as server-sent events.

```bash
curl -sS http://localhost:11434/qvac/v1/ocr -F model=ocr-en -F image=@receipt.png
# { "object": "ocr", "model": "ocr-en", "blocks": [{ "text": "...", "bbox": [...], "confidence": 0.98 }], "stats": { ... } }
```

### Image classification

`POST /qvac/v1/classifications` labels a PNG or JPEG image and returns the top results with their confidence. A `classification` alias can omit `src` to use the default classifier.

```bash
curl -sS http://localhost:11434/qvac/v1/classifications -F model=classifier -F image=@photo.jpg
# { "object": "classification", "model": "classifier", "results": [{ "label": "food", "confidence": 0.93 }, ...] }
```

### Image upscaling

`POST /qvac/v1/images/upscale` runs an ESRGAN upscaler over an image, up to four times, and answers in the `/v1/images` response shape.

```bash
curl -sS http://localhost:11434/qvac/v1/images/upscale \
  -F model=upscaler -F image=@photo.png -F repeats=1
```

### Music generation, editing and understanding

`/qvac/v1/audio/generations` and `/qvac/v1/audio/edits` start ACE-Step jobs that you can list, poll, download and delete. `/content` returns WAV, or mp3, flac, opus or aac when the system `ffmpeg` is available. `POST /qvac/v1/audio/understandings` describes a recording with a caption, tempo, key, time signature and language. Jobs are kept in memory, so they do not survive a restart.

```bash
curl -sS http://localhost:11434/qvac/v1/audio/generations -H 'Content-Type: application/json' \
  -d '{ "model": "music", "caption": "calm lofi piano", "lyrics": "[Instrumental]", "duration": 30 }'

curl -sS "http://localhost:11434/qvac/v1/audio/generations/audiogen_…/content?format=mp3" -o song.mp3
```

### Live model registry

`GET /qvac/v1/registry/models` lists registry models with search, addon, engine and quantization filters and paging. `GET /qvac/v1/registry/models/lookup` fetches one entry by `registrySource` and `registryPath`, and returns `404 model_not_found` when the registry has no such model.

```bash
curl -sS "http://localhost:11434/qvac/v1/registry/models?addon=llm&search=qwen3&limit=1"
```

### Memory fit for ESRGAN and ABot world models

Load-time fit checks and `POST /qvac/v1/models/fit` now cover ESRGAN upscalers and ABot world sessions. A world alias can set `world.fitSteps` (default 100) for the walk length the estimate assumes.

### Multi-reference image edits

Models with multi-reference support, such as FLUX.2 and Qwen-Image-2.1, take several reference images on `/v1/images/edits`.

```bash
curl -sS http://127.0.0.1:11434/v1/images/edits \
  -F "image[]=@reference-a.png" \
  -F "image[]=@reference-b.png" \
  -F "model=my-diffusion" \
  -F "prompt=Place the referenced subjects together in one scene."
```

## Bug Fixes

### Failed streams close cleanly

Errors raised before a stream's headers are sent now return a normal HTTP error instead of a hung or closed socket, and nothing is written after the client disconnects.

### Clearer model load failures

`503 model_load_failed` now summarizes why the worker did not start: its exit code or signal, or that it did not connect before the startup timeout. The full chain, including the worker's stderr, stays in the server log.

### Parameter values stay out of warnings

The warnings `qvac serve` logs for unsupported parameters no longer print the values that were sent.

### Tool search rounds use the tool grammar

Tools loaded by `tool_search` are now declared in the next round's tools block, so that round's tool calls are constrained by the tool grammar.

## [0.17.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.17.0

QVAC CLI 0.17.0 depends on `@qvac/sdk@^0.22.0`, the same SDK line as 0.16.0. Decision models move from `--systemone` to an OpenAI-style `POST /v1/decisions` endpoint under `--openai`, and `qvac serve` now checks the `Host` header of every request. The QVAC surface reports host resources and model fit and runs batch chat completion, `/v1/audio/speech` can stream over SSE, and `/v1/videos` no longer fetches image URLs on private networks.

## Breaking Changes

### `--systemone` is replaced by `POST /v1/decisions`

`--systemone` and `POST /v1/systemone` are removed. Decision aliases are served by `qvac serve --openai` at `POST /v1/decisions`. Questions are an ordered array instead of an object keyed by ID, and `noul` questions become `predicate` questions.

**Before:**

```bash
qvac serve --systemone
curl -sS http://127.0.0.1:11434/v1/systemone \
  -H "Content-Type: application/json" \
  -d '{
    "model": "laya",
    "state": "Please refund my duplicate payment.",
    "questions": {
      "refund": { "type": "noul", "instructions": "A refund is requested." }
    }
  }'
```

**After:**

```bash
qvac serve --openai
curl -sS http://127.0.0.1:11434/v1/decisions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "laya",
    "input": "Please refund my duplicate payment.",
    "questions": [
      { "type": "predicate", "name": "refund", "instructions": "A refund is requested." }
    ]
  }'
```

### Host header check on `qvac serve`

A page that rebinds its own domain to `127.0.0.1` could read `/openapi.json` and call the server, because CORS does not apply to a same-origin request. Every request now needs a `Host` that names a loopback host, an IP address, the bind host, the `--public-base-url` host or an allowed host. Anything else gets `403 host_not_allowed`. The port is ignored.

Clients that dial `localhost`, `127.0.0.1`, `[::1]`, any IP address or the exact `--host` value are unaffected. A server reached by another hostname must allow that name.

**Before:**

```bash
qvac serve --openai --host 0.0.0.0 --api-key-file ./key
curl -H 'Authorization: Bearer …' http://gpu-box.lan:11434/v1/models   # 200
```

**After:**

```bash
qvac serve --openai --host 0.0.0.0 --api-key-file ./key --allowed-host gpu-box.lan
curl -H 'Authorization: Bearer …' http://gpu-box.lan:11434/v1/models   # 200; 403 host_not_allowed without --allowed-host
```

## New APIs

### OpenAI Decisions endpoint

`POST /v1/decisions` answers predicate, choice and score questions with a configured local decision model. Input is text or a conversation. Answers keep the order of the questions, typed choice values and optional names. The response carries OpenAI-style token usage. The endpoint returns complete JSON; streaming, batch inputs, images and prompt caching are unsupported.

```bash
qvac configure --modality decision
qvac serve --openai
```

```bash
curl http://127.0.0.1:11434/v1/decisions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "laya-multilingual-322m-q8-0",
    "input": "Charged twice",
    "questions": [{
      "type": "predicate",
      "name": "urgent",
      "instructions": "Does this need immediate attention?"
    }]
  }'
```

### Allowed hosts

`--allowed-host <host>` is repeatable; a leading dot (`.corp.example`) covers subdomains. `serve.allowedHosts` sets the same list in config. `--allow-any-host`, or `"allowedHosts": true`, turns the check off.

```bash
qvac serve --openai --allowed-host qvac.internal --allowed-host .corp.example
qvac serve --openai --allow-any-host
```

```json
{ "serve": { "allowedHosts": ["qvac.internal"] } }
```

### System resources and model fit

`GET /qvac/v1/system` reports the host's CPU, memory and GPUs; `?sample=true` adds current load and memory use. `POST /qvac/v1/models/fit` asks whether up to 16 models are likely to fit before loading them. Nothing is downloaded or loaded. An alias is assessed with the config it would load with, and `modelConfig` in the request is merged over it. The verdict is advisory: `likely-fits`, `likely-too-large` or `unknown`.

```bash
curl -sS "http://localhost:11434/qvac/v1/system?sample=true"

curl -sS http://localhost:11434/qvac/v1/models/fit \
  -H "Content-Type: application/json" \
  -d '{"models":[{"model":"my-llm","modelConfig":{"ctx_size":8192}}]}'
```

### Batch chat completion

`POST /qvac/v1/chat/batch` runs up to 64 chat prompts through one loaded LLM in a single request; the model decodes them together. Each prompt takes the `/v1/chat/completions` request fields, and results come back in prompt order with batch-level `stats`. The alias needs `config.parallel` of 2 or more, otherwise the request returns `400 batch_not_enabled`.

```bash
curl http://localhost:11434/qvac/v1/chat/batch \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","prompts":[
        {"id":"a","messages":[{"role":"user","content":"Reply with only the word CHERRY."}]},
        {"id":"b","messages":[{"role":"user","content":"Reply with only the word BANANA."}]}]}'
```

### Streaming speech

`POST /v1/audio/speech` with `stream_format: "sse"` streams `speech.audio.delta` events, one per synthesized sentence, and ends with `speech.audio.done`. It supports `pcm` and `wav`. Encoded formats return `400 unsupported_response_format`, and MOSS-SoundEffect and MOSS-Speech aliases return `400 unsupported_stream_format`. The default `stream_format: "audio"` still returns one body.

```bash
curl -N http://localhost:11434/v1/audio/speech -H "Content-Type: application/json" \
  -d '{"model":"my-tts","input":"Hello.","response_format":"pcm","stream_format":"sse"}'
```

## Bug Fixes

### Video image URLs on private networks

`POST /v1/videos` fetched `input_reference.image_url` from any address, so a caller could make the server connect to loopback, private, link-local or cloud-metadata hosts. The server now fetches only public hosts. It checks every resolved address and every redirect hop. Every fetch failure except the 100 MB limit returns the same message. Data URIs, `file_id` and public HTTP(S) URLs work as before.

### Endpoint categories for image-generation aliases

Every `sdcpp-generation` alias was accepted by `/v1/images/*`, including upscaler and world-mode aliases. The category now comes from `config.mode`: `diffusion` (the default) is `image`, and `video`, `upscale` and `world` are their own categories. A route given an alias of another category returns `400 invalid_model_type`, and an unknown `mode` fails at startup.

## [0.16.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.16.0

QVAC CLI 0.16.0 depends on `@qvac/sdk@0.22.0`. `qvac serve` can prove it holds the API key before a client sends it, mount System One decisions at `/v1/systemone`, keep nested JSON Schema on tools, replay past tool calls as structured history, and default `parallel_tool_calls` to true on tool requests. Loads pick a per-alias `modelFitPolicy` and an ordered GPU backend list. Bundling needs Node `^22.21.0 || >=24.9.0`.

Install `@qvac/cli@0.16.0` with `@qvac/sdk@^0.22.0`. The committed range is `^0.22.0`.

## Breaking Changes

### Node version for `qvac bundle` / bare-pack

bare-pack needs Node `^22.21.0 || >=24.9.0`. Earlier 22.x (including 22.20.0) crashes the lexer. `qvac doctor` and `qvac bundle` refuse those versions instead of native-crashing.

**Before:**

```json
"engines": { "node": ">=18.0.0" }
```

```text
$ node --version
v22.20.0
$ qvac doctor
  ✅ Node.js version — v22.20.0
$ qvac bundle sdk
  bare-pack exited with code 134
```

**After:**

```json
"engines": { "node": "^22.21.0 || >=24.9.0" }
```

```text
$ qvac doctor
  ❌ Node.js version — v22.20.0
      Upgrade Node.js to ^22.21.0 || >=24.9.0 (current: v22.20.0); bundling needs Node 22.21+ on the 22 line or 24.9+.
$ qvac bundle sdk
  ❌ Bundler Error:
     bare-pack needs Node ^22.21.0 || >=24.9.0; found Node v22.20.0. Upgrade Node and run the bundle again.
```

### Per-alias `modelFitPolicy`

Skipping the fit probe was process-wide (`QVAC_ADVISORY_MODEL_FIT=0`) and also disabled the engine verdict for fit assessment. The probe is now per load. `'log'` (default) still runs it and never blocks. `'off'` skips it for that alias only. `'refuse'` fails a load the engine projects will not fit.

**Before:**

```text
QVAC_ADVISORY_MODEL_FIT=0
```

**After:**

```json
{
  "serve": {
    "models": {
      "big": {
        "model": "GPT_OSS_20B_INST_Q4_K_M",
        "modelFitPolicy": "refuse",
        "config": {
          "ctx_size": 131072,
          "cache-type-k": "f32",
          "cache-type-v": "f32"
        }
      }
    }
  }
}
```

### Cached turns send the full conversation

Named KV-cache completions on `qvac serve` send the whole history every turn. `remove_thinking_from_context` is no longer honored on `/v1/chat/completions`, `/v1/completions`, or `/v1/responses`. A changed tool set on a named key reuses the same cache file, trimmed where it differs. A deleted attachment now fails later cached turns, as it does uncached. `stats.promptTokens` on a cached turn counts only the tokens processed that turn; reused cache tokens are excluded.

## New APIs

### Nested JSON Schema on tool parameters

`POST /v1/chat/completions` and `POST /v1/responses` keep nested JSON Schema on tool parameters, including arrays of objects and union types.

```bash
curl -sS http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<alias>",
    "messages": [{"role": "user", "content": "Plan a trip"}],
    "tools": [{
      "type": "function",
      "function": {
        "name": "plan_trip",
        "description": "Plan a trip",
        "parameters": {
          "type": "object",
          "properties": {
            "stops": {
              "type": "array",
              "items": {"type": "object", "properties": {"name": {"type": "string"}}}
            },
            "budget": {"type": ["number", "null"]}
          },
          "required": ["stops"]
        }
      }
    }]
  }'
```

### Past tool calls as structured history

Assistant `tool_calls` and following `tool` messages are forwarded as structured history, so the chat template can render them in its own tool-call format.

```bash
curl -sS http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<alias>",
    "messages": [
      {"role": "user", "content": "Weather in Paris?"},
      {
        "role": "assistant",
        "content": "",
        "tool_calls": [{
          "id": "call_1",
          "type": "function",
          "function": {"name": "get_weather", "arguments": "{\"city\":\"Paris\"}"}
        }]
      },
      {"role": "tool", "tool_call_id": "call_1", "content": "18C"}
    ],
    "tools": [{
      "type": "function",
      "function": {
        "name": "get_weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}
      }
    }]
  }'
```

### System One HTTP

`qvac configure` can add a decision alias (`LAYA_MULTILINGUAL_322M_Q8_0`). `qvac serve --systemone` mounts `POST /v1/systemone` for typed choice, score, or noul questions about one state.

```bash
qvac serve --systemone
```

```json
{
  "serve": {
    "models": {
      "laya": {
        "model": "LAYA_MULTILINGUAL_322M_Q8_0",
        "type": "llamacpp-decision",
        "config": { "device": "cpu" }
      }
    }
  }
}
```

```bash
curl -sS http://127.0.0.1:11434/v1/systemone \
  -H "Content-Type: application/json" \
  -d '{
    "model": "laya",
    "state": "Please refund my duplicate payment.",
    "questions": {
      "refund": { "type": "noul", "instructions": "A refund is requested." }
    }
  }'
```

### MOSS ASR and Nemotron diarization

`qvac serve --openai` transcribes MOSS diarize checkpoints on `/v1/audio/transcriptions`. Multipart `hotwords` and `max_new_tokens` are accepted on MOSS only. Nemotron Sortformer diarization on a Parakeet load returns overlapping speaker segments.

```json
{
  "serve": {
    "models": {
      "moss": { "model": "MOSS_TRANSCRIBE_DIARIZE_Q8_0" },
      "nemotron": {
        "src": "./nemotron-diarization.gguf",
        "type": "parakeet-transcription"
      }
    }
  }
}
```

```bash
curl -sS http://127.0.0.1:11434/v1/audio/transcriptions \
  -F model=moss \
  -F file=@meeting.wav \
  -F 'hotwords=["Erin"]'
```

### MOSS TTS 0.11 engines

`qvac configure` adds `moss-sfx` (sound effects from `AUDIOGEN_MOSS_SFX_V2_Q8_0`) and `moss-speech` (spoken replies from `TTS_MOSS_SPEECH_Q8_0` plus `TTS_CODEC_MOSS_SPEECH_F16`). `POST /v1/audio/speech` uses that load config.

```json
{
  "serve": {
    "models": {
      "sfx": {
        "src": "AUDIOGEN_MOSS_SFX_V2_Q8_0",
        "type": "tts",
        "config": { "ttsEngine": "moss-sfx" }
      }
    }
  }
}
```

### GPU backend selection for LLM, embeddings, and VLA

LLM, embedding, and VLA aliases can name an ordered GPU backend list in `serve.models[].config.backend`. Unset uses the native default order. Use `device: "cpu"` for CPU.

```json
{
  "serve": {
    "models": {
      "chat": {
        "model": "QWEN3_600M_INST_Q4",
        "config": { "backend": ["cuda", "vulkan"] }
      }
    }
  }
}
```

`qvac configure` accepts the same list as `cuda,vulkan`.

### Serve identity before sending the key

`qvac serve --port 0 --ready-fd <fd>` writes `QVAC_SERVE_READY {"port":…,"pid":…}` on an inherited descriptor (≥ 3) once listening. Clients can then `GET /qvac/identity?nonce=` (22–128 unpadded base64url characters) without auth. The proof is HMAC-SHA256 of `qvac-serve-identity-v1\n<port>\n<nonce>` with the serve key, so a supervisor can confirm the listener holds the key before sending it.

```bash
qvac serve --openai --api-key-file key --port 0 --ready-fd 3
# fd 3: QVAC_SERVE_READY {"port":53127,"pid":4242}

curl "http://127.0.0.1:53127/qvac/identity?nonce=$NONCE"
# {"proof":"<base64url HMAC-SHA256(key, \"qvac-serve-identity-v1\\n53127\\n$NONCE\")>"}
```

### Forward `parallel_tool_calls`

`POST /v1/chat/completions` and `POST /v1/responses` requests with `tools` pass `parallel_tool_calls` to the SDK, defaulting to `true`. Requests without tools are unchanged. The SDK's own default is one call per response, so an OpenAI client that never sets the field used to get at most one.

```bash
curl -sS http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<alias>",
    "messages": [{"role": "user", "content": "Weather in Paris and London?"}],
    "tools": [{
      "type": "function",
      "function": {
        "name": "get_weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}
      }
    }],
    "parallel_tool_calls": false
  }'
```

## Bug Fixes

`POST /qvac/v1/translate` still rejects a `text` array over 100 items after the zod 4.6.6 bump, instead of letting the batch cap fall off the schema.

Registry engine classification stays consistent, so `qvac configure` and `qvac serve` pick the same engine for a catalog entry.

## Model Changes

### Added

```
MOSS_TRANSCRIBE_DIARIZE_F16
MOSS_TRANSCRIBE_DIARIZE_Q5_0
MOSS_TRANSCRIBE_DIARIZE_Q8_0
PARAKEET_NEMOTRON_3_DIARIZATION_Q8_0
```

## [0.15.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.15.0

QVAC CLI 0.15.0 follows `@qvac/sdk` 0.21.0. `qvac serve` maps `defer_loading` on OpenAI tools and runs `tool_search` itself, `/v1/audio/speech` accepts OpenAI `{ id }` voices and MOSS TTS from `qvac configure`, and `POST /qvac/v1/translate` reports stats for that request alone. `qvac bundle` can install missing mobile addon platform packages; `verify bundle` and `doctor` check `engines.bare` against the Bare runtime each host runs.

Install `@qvac/cli@0.15.0` with `@qvac/sdk@^0.21.0`.

## New APIs

### Deferred tools on `qvac serve --openai`

`POST /v1/chat/completions` and `POST /v1/responses` accept `defer_loading: true` (and an optional `group`) on a tool entry or on its `function` object. Deferred parameter schemas stay out of the prompt. The server synthesizes `tool_search`, loads matching definitions, and the HTTP response only carries tool calls the client can execute.

```bash
curl -sS http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<alias>",
    "messages": [{"role": "user", "content": "open an issue about the flaky test"}],
    "tools": [{
      "type": "function",
      "function": {
        "name": "create_issue",
        "description": "Open a new issue on a repository",
        "parameters": {"type": "object", "properties": {"title": {"type": "string"}}},
        "defer_loading": true,
        "group": "github"
      }
    }]
  }'
```

`tool_choice` naming a deferred tool returns `400 invalid_tool_choice`. Name `tool_search` instead. After a search, the next model round runs without the tool-call grammar unless the request sets a `tool_choice` other than `auto`, so a loaded tool is actually callable. Tools without `defer_loading` are unchanged.

### OpenAI voice objects on `/v1/audio/speech`

`voice` accepts a built-in name (`alloy`, `echo`, …), any other string, or `{ "id": "voice_1234" }`. The object form routes the same way as its `id`. A value that is neither a string nor `{ id }` returns `400 missing_voice`.

```bash
curl -sS http://127.0.0.1:11434/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"my-tts","voice":{"id":"alloy"},"input":"Hello from QVAC."}' \
  --output speech.wav
```

### Mobile addon install on `qvac bundle`

For `android-arm64` and `ios-*`, `qvac bundle` adds missing addon platform packages (for example `@qvac/tts-ggml-android-arm64`) to the project's `package.json`, pinned to the addon's exact version, then bundles again. Pass `--no-install` to skip. A refused or failed install prints the dependencies to add by hand and still writes the bundle.

```bash
qvac bundle --host android-arm64
qvac bundle --host android-arm64 --no-install
```

### `engines.bare` on verify, bundle, and doctor

`qvac verify bundle`, `qvac bundle`, and `qvac doctor` compare each bundled package's `engines.bare` to the Bare version that host actually runs: react-native-bare-kit on Android/iOS, bare-runtime on desktop. A mismatch fails verify and doctor, and warns from bundle, with the `react-native-bare-kit` release to upgrade to and a per-package override. `--offline` skips GitHub and npm lookups.

`--bare-runtime-version` replaces the version read from react-native-bare-kit for every host, so pin it for desktop builds only (for example Electron), not mobile CI.

```bash
qvac verify bundle --addons-source ./node_modules --host android-arm64
qvac verify bundle --addons-source ./node_modules --host darwin-arm64 --offline
qvac doctor --offline
```

### World memory controls in `qvac configure`

A diffusion alias in World mode exposes nested `world.paramsBackend`, `world.maxVram`, `world.streamLayers`, and `world.verbosity`. Those fields land in `serve.models[].config` and pass through on load.

```json
{
  "serve": {
    "models": {
      "abot-world": {
        "model": "ABOT_WORLD_0_5B_Q8_0",
        "config": {
          "mode": "world",
          "world": {
            "paramsBackend": "diffusion=cpu",
            "maxVram": 2,
            "streamLayers": true,
            "verbosity": 3
          }
        }
      }
    }
  }
}
```

### MOSS TTS starter

`qvac configure` offers a MOSS speech starter: delay backbone `TTS_DELAY_LLM_MOSS_TTS_F16` plus codec decoder `TTS_CODEC_DECODER_MOSS_TTS_F16`. Add the encoder to clone a voice. `POST /v1/audio/speech` uses that load config (`ttsEngine: "moss"`).

```json
{
  "serve": {
    "models": {
      "my-moss": {
        "model": "TTS_DELAY_LLM_MOSS_TTS_F16",
        "preload": true,
        "config": {
          "ttsEngine": "moss",
          "language": "en",
          "mossCodecDecoderModelSrc": "TTS_CODEC_DECODER_MOSS_TTS_F16"
        }
      }
    }
  }
}
```

## Bug Fixes

`POST /qvac/v1/translate` `stats` describes that single request only. A batch has no stats, and neither does the first single input after a batch on the same model, whose work the engine cannot separate from the batch.

## Model Changes

### Added

```
TTS_CODEC_DECODER_MOSS_TTS_F16
TTS_CODEC_ENCODER_MOSS_TTS_F16
TTS_DELAY_LLM_MOSS_TTS_F16
```

## [0.14.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.14.0

QVAC CLI 0.14.0 follows `@qvac/sdk` 0.20.0. `qvac serve` adds `DELETE /qvac/v1/kv_cache`, MiniMax-H3 fields on `/v1/videos`, the 0.8.x TTS load options on `/v1/audio/speech`, and `tool_choice` on `/v1/chat/completions` and `/v1/responses`. `qvac configure` no longer offers the removed diffusion CPU flags, and `qvac verify bundle` looks for TTS host packages next to `@qvac/tts-ggml` instead of under its `prebuilds/` directory.

Install `@qvac/cli@0.14.0` with `@qvac/sdk@^0.20.0`. Publish this cut after SDK 0.20.0 is on npm.

## Breaking Changes

### Diffusion CPU flags in `qvac configure`

`clip_on_cpu`, `vae_on_cpu`, and `control_net_cpu` are gone from the diffusion schema. Configure prompts for `params_backend`, `backend`, `max_vram`, and `stream_layers` instead. Existing configs that still set the old keys fail validation.

**Before:**

```json
{
  "clip_on_cpu": true,
  "vae_on_cpu": true,
  "control_net_cpu": true
}
```

**After:**

```json
{
  "params_backend": "te=cpu,vae=cpu",
  "backend": "controlnet=cpu"
}
```

CPU layer streaming:

```json
{
  "params_backend": "diffusion=cpu",
  "max_vram": -1,
  "stream_layers": true
}
```

## Features

`qvac serve` mounts `DELETE /qvac/v1/kv_cache` on the default QVAC surface to reclaim automatic KV caches. `/v1/videos` accepts MiniMax-H3 generation params. `/v1/audio/speech` passes through the TTS load options from `@qvac/tts-ggml` 0.8.x. `/v1/chat/completions` and `/v1/responses` accept `tool_choice` (`auto` / `none` / `required` / named tool) and log unparseable tool calls as `toolError` events.

`qvac verify bundle` accepts `@qvac/tts-ggml` 0.9.x, where the native binary lives in a per-platform package (`@qvac/tts-ggml-darwin-arm64` and siblings) beside the meta package.

## [0.13.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.13.1

This is a patch on the 0.13 line. `qvac serve` no longer returns a successful chat or Responses completion when the client sends tools but the model was loaded without tool calling enabled.

## Bug Fixes

### Tools requests are rejected unless the model was loaded with `tools: true`

Llama.cpp only injects tool definitions when the model is loaded with `modelConfig.tools: true` (default `false`). Serve used to accept `tools` on `/v1/chat/completions` and `/v1/responses` anyway, then return `200` with prose and `finish_reason: "stop"` instead of `tool_calls`.

Those requests now return `400` with code `tools_not_enabled`. Set the flag on the served alias and reload the model:

```json
{
  "serve": {
    "models": {
      "chat": {
        "model": "QWEN3_600M_INST_Q4",
        "config": { "tools": true }
      }
    }
  }
}
```

Requests that do not send tools are unchanged. Tool calling itself is unchanged: it still works when the model was loaded with the flag.

## [0.13.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.13.0

`qvac serve` becomes a host for mounted surfaces rather than a single OpenAI server, so the QVAC-native API and the OpenAI-compatible API can run together or apart. Translation is now a served endpoint, `qvac configure` prompts for every model type instead of only llamacpp, and worker startup failures finally report the reason they failed. This release also clears a HIGH-severity advisory reachable through the `/docs` route.

## Breaking Changes

### `qvac serve` now serves the QVAC surface by default

`qvac serve` used to print help and do nothing; the only real server was `qvac serve openai`. Serving is now the default, and the OpenAI-compatible surface is a flag rather than a subcommand.

**Before:**

```bash
qvac serve            # prints help
qvac serve openai     # serves /v1/*
```

**After:**

```bash
qvac serve                          # serves the QVAC surface only
qvac serve --openai                 # QVAC + /v1/*
qvac serve --openai --no-default    # /v1/* only
```

`qvac serve openai` still works, keeps every flag it had, and behaves identically — it prints a deprecation warning on start. Migrate by replacing the `openai` subcommand with `--openai --no-default` if you want the previous surface set exactly.

`qvac openai spec` emits the same paths, schemas, and tags as before. Two `info` fields change, because the document now names the surfaces it mounts:

```
BEFORE: "title": "QVAC OpenAI-compatible API"
        "description": "OpenAI-compatible REST API served by `qvac serve openai`."
AFTER:  "title": "QVAC API"
        "description": "Mounted surfaces: openai (OpenAI-compatible REST API)."
```

Configuration is unchanged: `serve.models` and every existing key keep their meaning. OpenAI-specific keys move under `serve.openai`, and an unknown `serve.*` key now logs a warning instead of being dropped in silence.

## New APIs

### Text translation over HTTP

The QVAC surface serves translation at `POST /qvac/v1/translate`. Configure a translation model the same way as any other served model:

```json
// qvac.config.json
{
  "serve": {
    "models": {
      "de-en": {
        "model": "BERGAMOT_DE_EN",
        "config": { "engine": "Bergamot", "from": "de", "to": "en" }
      }
    }
  }
}
```

```bash
curl localhost:11434/qvac/v1/translate \
  -H 'content-type: application/json' \
  -d '{ "model": "de-en", "text": ["Guten Morgen", "Vielen Dank"] }'
```

```json
{
  "object": "translation",
  "model": "de-en",
  "translations": ["Good morning", "Thank you very much"]
}
```

Batches stream item by item when you ask for a stream, so long batches report progress instead of blocking to the end:

```
data: {"object":"translation.item","index":0,"text":"Good morning", ...}
data: {"object":"translation.item","index":1,"text":"Thank you very much", ...}
data: {"object":"translation.done", ...}
data: [DONE]
```

## New Configuration

### Worker handshake timeout is configurable, and startup failures say why

A worker that never completed its RPC handshake produced `RPC_INIT_TIMEOUT` and nothing else — no way to tell a slow cold start from a worker that died on a missing native library. The timeout is now tunable, and every pre-handshake failure carries a typed cause:

```json
// qvac.config.json
{ "rpcInitTimeoutMs": 120000 }
```

```bash
# Takes precedence over the config file, and also raises `qvac doctor`'s probe
QVAC_RPC_INIT_TIMEOUT_MS=120000 qvac serve
```

The typed cause distinguishes the two cases that used to look identical — a worker that exited (raising the timeout will not help) from one that is still running but never connected (a longer timeout may help) — and carries the worker's stderr tail.

## Improvements

### `qvac configure` prompts for every model type

Schema-driven prompts previously covered only llamacpp chat and embedding entries; every other model type fell back to a generic entry you had to finish by hand. `qvac configure` now reads each model type's config schema from the SDK, so type hints, field descriptions, and per-field validation come from the same source the runtime validates against — for all model types, including addons added after this release.

## Bug Fixes

### Preload failures report the real cause, and can refuse to start

On a preload failure `qvac serve` logged only `err.message` (for example "RPC initialization timed out") and discarded `err.cause`, which is where the worker stderr — the actual reason, such as a missing addon or a bad `.so` — lives. The full error cause chain is now logged.

With lazy loading off, preloaded models are the only ones that can serve, yet the server still opened its port when every preload had failed: healthy-looking, serving nothing. `--no-lazy-load` now exits non-zero if every preload model fails. With lazy loading on (the default) the server still starts, because a failed preload retries on the next request, so ordinary and mixed configurations are unaffected.

### A model lazy-loaded over a POST body can now load at all

With `cancelOnDisconnect` on (the default), the first request that lazy-loaded a model through a POST body was cancelled before the load began, returning `503 model_load_failed` ("cancelled before start"). The load left the model unloaded, so every retry hit the same path and such a model could never load.

The disconnect check watched the request stream, which closes as soon as the body is read — and Fastify reads the body before the load starts, so the abort fired immediately. It now watches the response stream, which closes only when the client actually disconnects during the load. A real mid-load disconnect still cancels the in-flight load.

### `qvac serve` builds again

`serve/lib/tool-dialect.ts` still read `isDelegated` from loaded-model info, a field removed when delegated inference was dropped from the SDK, which broke typecheck and build. The stale guard is gone.

## Security

### HIGH-severity advisory cleared on the `/docs` route

`serve --docs` serves Swagger UI through `@fastify/static`, pulled in transitively by `@fastify/swagger-ui@5`, which resolved to a vulnerable version. That exposed [GHSA-83w8-p2f5-377r](https://github.com/advisories/GHSA-83w8-p2f5-377r) (route-guard bypass via path traversal, HIGH, CVSS 7.5) and [GHSA-8pvw-jcv7-9cmj](https://github.com/advisories/GHSA-8pvw-jcv7-9cmj) (authorization bypass, moderate) through the `/docs` route.

`@fastify/swagger-ui` moves to `^6.1.1`, which depends on `@fastify/static ^10.1.0` — past both fix versions — and `fastify-plugin` moves to `^6` to match that chain and avoid a duplicate install. There are no source changes; `npm audit` reports zero vulnerabilities after the bump.

## Requirements

This release requires `@qvac/sdk@^0.19.0`. Both the configurable handshake timeout and `qvac configure`'s schema-driven prompts for every model type read APIs that 0.19.0 is the first SDK release to export.

## [0.12.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.12.0

This release closes the gap between installing the CLI and having a working server. `qvac configure` writes a valid `qvac.config.json` for you, a new catalog endpoint lets you browse the models the SDK provides, and `qvac serve openai` finally honours `preload: false` by loading on first use instead of failing forever. `qvac doctor --deep` can now prove the installed SDK actually starts.

## New Commands

### `qvac configure` builds your config for you

Getting from a fresh install to a working `qvac serve openai` used to mean hand-writing `serve.models` and knowing model constant names. `qvac configure` does it interactively: add a model by capability or search everything, preview the entry it will write, edit it in `$EDITOR` if you want, then merge and save.

```bash
qvac configure                                  # interactive
qvac configure --yes                            # chat + transcription starter
qvac configure --modality chat --modality image  # pick specific capabilities
```

Search matches on name, role, addon, and quantization, with id matches ranked first. Aliases are derived from the model name (`QWEN3_600M_INST_Q4` → `qwen3-600m-inst-q4`) and deduped. For llamacpp chat and embedding entries the prompts are schema-driven — type hints, field descriptions, and per-field validation come from the SDK's own config schemas.

Writes are safe: the config is written atomically, an existing `qvac.config.json` is merged rather than replaced, and the command refuses to shadow a non-JSON config (`.js`/`.ts`), printing guidance instead. Re-running is idempotent per model; `--force` overwrites an existing entry in place. `Esc` steps back one menu and `Ctrl+C` aborts without writing anything.

Chat, embedding, transcription, and image presets are runnable as written. TTS is an example template carrying a `referenceAudioSrc` placeholder and a link to the addon docs, because a voice reference cannot be guessed — the command is honest about where you have to finish the job by hand.

This is the actionable end of the catalog's `not_configured` hint: browse a model with `GET /v1/models/catalog`, then run `qvac configure` to make it callable.

## New APIs

### Browse available models by capability

`GET /v1/models` only ever described models you had already configured, so there was no way to find out what else the SDK could run. `GET /v1/models/catalog` now lists configured models alongside the SDK's in-process constant catalog, filterable by capability:

```bash
# Chat-capable models, 20 at a time
curl 'http://localhost:11434/v1/models/catalog?role=chat&limit=20'

# Free-text search on the model id
curl 'http://localhost:11434/v1/models/catalog?search=qwen'

# A single entry
curl 'http://localhost:11434/v1/models/catalog/QWEN3_600M_INST_Q4'
```

Filters cover `search`, `role`, `addon` (or `type`), `quantization`, `engine`, and `configured`, with `limit`/`offset` pagination and a `has_more` flag.

Entries are deliberately **not** OpenAI `model` objects — they are `model_catalog_entry` rows, because a catalog model that is absent from `serve.models` cannot be called on this server:

```json
{
  "object": "model_catalog_entry",
  "id": "QWEN3_600M_INST_Q4",
  "configured": false,
  "usable": false,
  "state": "not_configured",
  "role": "chat",
  "addon": "llm",
  "quantization": "q4",
  "params": "600M",
  "size": 382156480,
  "hint": "…"
}
```

Every row carries `configured`, `usable`, and a `state` that includes a `not_configured` value for catalog-only models, plus a `hint` pointing at how to configure it. `GET /v1/models` remains the single authoritative list of callable models, so a browsable model can never be mistaken for a ready one.

Browsing is fully in-process: it triggers no SDK call, no model load, and no download. Sizes, parameter counts, quantizations, and roles come from the constants, while configured models report their live registry state.

## New Flags

### `qvac doctor --deep` proves the SDK actually runs

The static `qvac doctor` checks could pass on an install whose SDK worker could not start, finish its heartbeat, or shut down cleanly. `--deep` exercises the installed `@qvac/sdk` in an isolated child process — import, worker heartbeat, and shutdown — without loading a model:

```bash
qvac doctor --deep
qvac doctor --deep --verbose   # include probe diagnostics
qvac doctor --deep --json      # machine-readable result
```

It requires a structured IPC result and a matching process exit code, so a probe that dies quietly is a failure rather than a pass. Common CPU, native-library, Visual C++ runtime, Vulkan, Bare, and worker-handshake failures are classified rather than reported as one generic error. Plain `qvac doctor` behaviour is unchanged unless `--deep` is passed.

### Lazy loading is tunable, and can be turned off

Lazy loading is on by default. Four new `qvac serve openai` flags control it:

```bash
# Refuse to load on demand — an unloaded model returns 503 model_not_loaded
qvac serve openai --no-lazy-load

# Allow two models to load at once (default: 1)
qvac serve openai --load-concurrency 2

# Give up on a cold start after 5 minutes (default: unbounded)
qvac serve openai --load-timeout 300000

# Finish a load even if the client that triggered it disconnects
qvac serve openai --no-cancel-load-on-disconnect
```

The same settings are available in the config file under a new `serve.load` block, which the flags override:

```json
{
  "serve": {
    "load": {
      "lazy": true,
      "concurrency": 1,
      "timeoutMs": null,
      "cancelOnDisconnect": true
    }
  }
}
```

`concurrency` and `timeoutMs` must be positive integers; `timeoutMs: null` means no timeout. A config value that is the wrong type or out of range fails startup with the offending path named, rather than being silently ignored.

## Bug Fixes

### `preload: false` now lazy-loads instead of failing forever

A model configured with `preload: false` was registered but never loaded, so every request naming it returned `503 model_not_ready` indefinitely — despite the documented promise of a lazy cold start. Such a model now loads the first time a request names it.

The load is concurrency-safe: simultaneous first requests share a single load rather than starting several, and a failed cold start surfaces as `503 model_load_failed` and is retried on the next request instead of poisoning the alias.

```bash
# First request loads the model (and blocks while it does); later requests are fast
curl -X POST http://localhost:11434/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"hi"}]}'
```

Preload defaults are unchanged: constant entries still default to `true`, explicit `{ src, type }` entries to `false`, and `--model <alias>` still forces a warm start.

### Unloading a model is reversible

`DELETE /v1/models/{id}` used to remove the alias from the registry with no way back. The model stayed resolvable from config but was permanently unavailable until the server was restarted. It now resets the alias to `IDLE` and drops the SDK handle, freeing the resources while leaving the alias intact, so the next request simply reloads it:

```bash
# Frees resources but keeps the alias; the next request reloads it
curl -X DELETE http://localhost:11434/v1/models/my-llm
```

Listing follows the same principle. `GET /v1/models` reports every configured model whether or not it is loaded, and `GET /v1/models/{id}` resolves any configured alias, so loading stays transparent to the client. All inference gates — the model requirement check, audio speech, and vector-store embedding — now share one readiness helper, so they agree on when a model is usable.

## Requirements

This release requires `@qvac/sdk@^0.18.1`. `qvac configure` reads its llamacpp field descriptions and validation from the `@qvac/sdk/schemas` subpath, which 0.18.1 is the first SDK release to export.

It also adds one third-party dependency, `@inquirer/prompts` (pinned to `8.5.2`), for the interactive prompts.

## [0.11.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.11.0

This release tightens the security posture of `qvac serve`. Browser access now requires an explicit list of trusted origins, a bind beyond loopback refuses to start without authentication, and the bearer key can be read from a file instead of the command line. Existing `--cors` and `--host` invocations will need updating.

## Breaking Changes

### Trusted browser origins must be named explicitly

`--cors` no longer opens the server to every origin. It is now only a compatibility validation switch: it does not enable CORS by itself, and it fails startup unless at least one exact origin is supplied through `--cors-origin` or `serve.cors.origins`. Wildcards are rejected, as are origins ending in a trailing dot, which no browser sends.

`--docs` no longer inherits wildcard access either. It adds same-port `localhost`, `127.0.0.1`, and `[::1]` origins for Swagger UI, and it rejects `--port 0`, because a same-port origin cannot be computed before the port is known.

**Before:**

```bash
qvac serve openai --cors --docs
```

**After:**

```bash
qvac serve openai --cors --cors-origin https://app.example.com
```

### A non-loopback bind must authenticate

Binding beyond `127.0.0.1` used to log a warning and start anyway, which quietly exposed an unauthenticated API to the network. It now fails startup unless a key is supplied, or unless the operator says outright that the exposure is intended.

**Before:**

```bash
# Warned, then served the whole network with no authentication.
qvac serve openai --host 0.0.0.0
```

**After:**

```bash
# Require a bearer token...
qvac serve openai --host 0.0.0.0 --api-key-file ~/.qvac/serve-key

# ...or accept the risk explicitly, which warns and starts as before.
qvac serve openai --host 0.0.0.0 --allow-unauthenticated
```

## New Flags

### `--api-key-file` keeps the credential out of the process list

`--api-key <key>` places the token in the process's command line, which `/proc/<pid>/cmdline` exposes to every local account on Linux. `--api-key-file <path>` reads it from a file instead:

```bash
printf '%s' "$QVAC_API_KEY" > ~/.qvac/serve-key
chmod 600 ~/.qvac/serve-key
qvac serve openai --api-key-file ~/.qvac/serve-key
```

The path must be a regular file — symlinks and directories are refused — and the CLI warns when the file is readable beyond its owner. `--api-key` and `--api-key-file` are mutually exclusive.

### `--allow-unauthenticated` opts back into an open bind

For operators who genuinely want an unauthenticated listener beyond loopback, this restores the previous warn-and-start behaviour. Anyone who can reach the address can use the server.

## [0.10.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.10.0

This release moves the CLI onto `@qvac/sdk` 0.17.0 and improves the OpenAI-compatible serve surface for transcription timing, companion model config, and completion-token accounting. It also removes the retired `ocr-onnx` plugin path in favor of `ggml-ocr`.

## Breaking Changes

### OCR plugin path

Serve configs and docs that still reference the retired ONNX OCR plugin must switch to the ggml OCR plugin.

**Before:**

```json
{ "plugins": ["@qvac/sdk/onnx-ocr/plugin"] }
```

**After:**

```json
{ "plugins": ["@qvac/sdk/ggml-ocr/plugin"] }
```

## New APIs

### Timed transcription response formats

`POST /v1/audio/transcriptions` now accepts OpenAI-compatible timed formats such as `vtt` and `srt`, in addition to plain text and JSON. Clients can request timed captions without a separate post-processing step:

```bash
curl -sS http://127.0.0.1:11434/v1/audio/transcriptions \
  -F model=whisper-transcribe \
  -F file=@./sample.wav \
  -F response_format=vtt
```

### Nested companion model constants in serve config

Serve model entries can resolve nested `*ModelSrc` constant names such as `s3genModelSrc` for multi-component TTS engines. Companion weights no longer need to be hard-coded as raw paths when the constant is already exported by the SDK:

```json
{
  "serve": {
    "models": {
      "chatterbox": {
        "model": "TTS_T3_TURBO_EN_CHATTERBOX_Q8_0",
        "type": "tts",
        "config": {
          "ttsEngine": "chatterbox",
          "language": "en",
          "s3genModelSrc": "TTS_S3GEN_EN_CHATTERBOX"
        }
      }
    }
  }
}
```

### Completion usage prefers emitted tokens

OpenAI-compatible chat usage now prefers `stats.emittedTokens` (non-empty pieces actually streamed to the client) when the addon reports it, while `generatedTokens` remains the decode-count signal for length and KV-cache budgeting. This keeps `usage.completion_tokens` aligned with what clients observe in the response stream.

## Dependency Alignment

`@qvac/cli` now depends on `@qvac/sdk@^0.17.0`. Publish and promote this release after `@qvac/sdk` 0.17.0 is on npm.

## Other

The package build now uses `tsc-alias` instead of the previous custom path-alias resolver.

## [0.9.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.9.0

This release moves the CLI to `@qvac/sdk` 0.16.0 and improves compatibility and performance for clients using the OpenAI-compatible server. It adds structured reasoning and token usage, preserves native tool-call replay for Qwen3.5 models, reuses the KV cache across chat turns, and fixes published-install coverage checks.

## Richer OpenAI-Compatible Chat Responses

Chat completions now expose model reasoning through `reasoning_content` instead of mixing thinking blocks into normal response content. Responses also report prompt, completion, total, and cached token counts from the underlying inference engine.

Streaming clients can request a final usage chunk using the OpenAI-compatible `stream_options.include_usage` option:

```json
{
  "model": "qwen3.5",
  "stream": true,
  "stream_options": { "include_usage": true },
  "messages": [{ "role": "user", "content": "Hello" }]
}
```

The final server-sent event contains an empty `choices` array and the completed usage totals. Existing streaming requests that do not opt in continue without a usage chunk.

## More Reliable Multi-Turn Tool Calls

When a conversation replays an earlier structured tool call, the server now renders Qwen3.5 calls in the model's native tool dialect. This prevents foreign tool markup from leaking into response content and keeps follow-up tool calls parseable by coding agents and other OpenAI-compatible clients.

## Faster Repeated Chat Turns

The OpenAI-compatible chat endpoints now enable KV-cache reuse automatically. Repeated turns can reuse the cached conversation prefix, reducing prompt processing work without requiring clients to change their requests.

## File Upload Compatibility

Uploaded files now retain their original MIME type in the CLI's ephemeral file store. Content responses return the preserved type, allowing AI SDK provider file workflows to handle uploaded media correctly.

The companion `@qvac/ai-sdk-provider` release moves to AI SDK 7, provider v4, Node.js 22 or newer, and ESM-only usage. These breaking requirements apply to that provider package; `@qvac/cli` itself continues to declare Node.js 18 or newer.

## Bug Fixes

The OpenAI coverage command now resolves its router files relative to the installed package, so it no longer crashes when run from a published CLI installation. Server-side request failures also include full stack traces in logs, making production errors easier to diagnose.

## Documentation and Verification

The CLI documentation now states the Vulkan 1.4 minimum and removes an inaccurate CPU-fallback claim. A typed benchmark harness compares supported OpenAI providers and is included in the unit-test workflow to catch compatibility regressions.

## [0.8.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.8.1

This is a maintenance release. It fixes a diagnostics gap in the OpenAI-compatible server, corrects a documentation claim about Vulkan GPU fallback behavior, and moves the CLI onto `@qvac/sdk` 0.15.0.

## Other Changes

Server errors are now logged with their full stack trace when a request handler throws, making failures easier to diagnose from server logs rather than only the client-facing error response. The Vulkan backend documentation now states the correct minimum required Vulkan version (1.4) and removes an inaccurate claim about CPU fallback behavior. The CLI's committed `@qvac/sdk` dependency now targets `^0.15.0`. Lint, format, and typecheck tooling was also unified across SDK-pod packages with Prettier, with no user-facing effect.

## [0.8.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.8.0

This release brings the OpenAI-compatible server up to `@qvac/sdk` 0.14.1 and adds vision input plus two reasoning-control knobs to `/v1/chat/completions`. Installing this version is how OpenCode, the AI SDK provider, and direct `qvac serve` users pick up the SDK 0.14.1 runtime.

## New APIs

### Image input in chat completions

`POST /v1/chat/completions` now accepts OpenAI-style `image_url` content parts, so vision-capable models can be driven through the same request shape OpenAI clients already use. Pass a base64 data URI or an HTTP(S) URL alongside text parts:

```json
{
  "model": "<vlm-alias>",
  "stream": true,
  "messages": [
    {
      "role": "user",
      "content": [
        { "type": "text", "text": "What is in this image?" },
        { "type": "image_url", "image_url": { "url": "data:image/png;base64,<...>" } }
      ]
    }
  ]
}
```

Plain string content keeps working unchanged.

### Drop reasoning from context with remove_thinking_from_context

Reasoning models can now discard a turn's thinking block from the KV cache after generation, keeping the context window focused on the visible conversation. Set the flag on the request body:

```jsonc
// POST /v1/chat/completions
{
  "model": "qwen3...",
  "messages": [/* ... */],
  "remove_thinking_from_context": true
}
```

### Sturdier Gemma4 completions

Gemma4 completion draining is hardened so requests that cap reasoning (for example `reasoning_budget: 0`) finish cleanly instead of stalling on the drain path:

```json
{
  "model": "gemma4-31b",
  "messages": [{ "role": "user", "content": "The ocean is" }],
  "reasoning_budget": 0
}
```

## Other Changes

The CLI's committed `@qvac/sdk` dependency now targets `^0.14.1`. Documentation gained an OpenCode plugin model-selection guide and an agent-stack test-ownership map, and the e2e suite was migrated from BATS to a `node:test` suite with added coverage for OpenAI chat-agent request shapes.

## [0.7.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.7.0

This release adds image-to-video generation and audio encoding to the OpenAI-compatible HTTP server. It also fixes token accounting and `finish_reason` reporting across all chat-category routes.

## New Features

### Image-to-video via POST /v1/videos

`POST /v1/videos` now supports img2vid in addition to txt2vid. Supply the reference image as a multipart file field (the form the OpenAI SDK sends for `Uploadable`), as a JSON `{ image_url }` (base64 data URI or HTTP(S) URL up to 100 MB), or as a JSON `{ file_id }` referencing a previously uploaded file. Mode is inferred automatically from the presence of `input_reference`.

```typescript
import OpenAI, { toFile } from 'openai'
import fs from 'node:fs'

const client = new OpenAI({ baseURL: 'http://localhost:11434/v1' })

// img2vid via local file (multipart)
const job = await client.videos.create({
  model: 'wan-i2v',
  prompt: 'subject slowly turns and smiles',
  input_reference: await toFile(fs.createReadStream('./frame.png'), 'frame.png')
})

// img2vid via data URI (JSON)
const job2 = await client.videos.create({
  model: 'wan-i2v',
  prompt: 'subject slowly turns and smiles',
  input_reference: { image_url: 'data:image/png;base64,...' }
})
```

### Audio encoding — mp3, opus, aac, flac

`POST /v1/audio/speech` now supports `response_format: "mp3"`, `"opus"`, `"aac"`, and `"flac"` in addition to `wav` and `pcm`. Encoding is handled by `ffmpeg` on the server's `PATH`; if ffmpeg is absent, these formats return `503 transcode_unavailable`. Use `qvac doctor` to check availability.

Two new discovery endpoints are also available:

```
GET /v1/audio/voices  →  list of configured TTS voices
GET /v1/audio/models  →  list of loaded (READY) TTS models
```

## Bug Fixes

### Correct finish_reason and token accounting

`finish_reason: "length"` is now returned when generation is truncated by `max_tokens` or `max_completion_tokens` (previously always `"stop"`). The Responses API equivalent is `status: "incomplete"` with `incomplete_details.reason: "max_output_tokens"`. Token counts (`completion_tokens` / `output_tokens`) now consistently use the SDK's `generatedTokens` stats across `/v1/chat/completions`, `/v1/completions`, and `/v1/responses`.

## [0.6.0]

Release Date: 2026-06-02

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.6.0

This release makes `@qvac/sdk` a first-class runtime dependency of the CLI: installing `@qvac/cli` now always pulls in `@qvac/sdk@^0.12.0`, the `bundle`/`verify` commands delegate entirely to `@qvac/sdk/commands`, and the old runtime SDK-version check is gone. The `qvac serve openai` HTTP layer is rebuilt on Fastify + Zod with stricter, OpenAI-aligned error codes, and gains an asynchronous video-generation endpoint. The CLI also adds an OpenAI coverage report and tracks the SDK's text-to-speech migration to the ggml engine.

---

## Breaking Changes

### `@qvac/sdk` is now a regular dependency; no more runtime version check

The SDK was previously a dev-only dependency that the CLI expected the host project to supply, with a runtime `MIN_SDK_VERSION` floor enforced when `qvac serve openai` started. The CLI now declares `@qvac/sdk` under `dependencies` at `^0.12.0`, so it is always installed alongside the CLI. Compatibility is enforced by the dependency range at install time, and the runtime semver check has been removed — `qvac serve openai` no longer inspects the resolved SDK version or aborts startup over it.

This is the first release that depends on the published `@qvac/sdk@0.12.0` `./commands` subpath, into which the bundle/verify implementation moved. There is nothing for consumers to do beyond a normal install; the SDK comes with the CLI.

**Before:**

```json
{
  "devDependencies": {
    "@qvac/sdk": "^0.11.0"
  }
}
```

**After:**

```json
{
  "dependencies": {
    "@qvac/sdk": "^0.12.0"
  }
}
```

### `bundle` and `verify` delegate to `@qvac/sdk/commands`

`qvac bundle sdk` and `qvac verify bundle` are now thin wrappers that re-export the implementation from `@qvac/sdk/commands`. Command-line behaviour and flags are unchanged, but the logic — including model-source resolution — lives in the SDK. Resolved model entries used by `serve` now carry a `modelSrc` (string or model constant) that the SDK turns into a `registry://` URL, rather than the CLI constructing that URL itself.

### Unknown serve models return `404 model_not_found`

With the Fastify + Zod rewrite of the `serve` HTTP layer, request validation and error codes are aligned with OpenAI semantics. A request naming a model that is not configured now fails with `404 model_not_found` instead of being rejected later as a `400` on an unrelated field such as `output_format`.

**Before:**

```sh
$ curl -sX POST .../v1/images/generations \
    -H 'Content-Type: application/json' \
    -d '{"model":"unknown","prompt":"hi","output_format":"jpeg"}'

400 { "error": { "code": "unsupported_output_format", ... } }
```

**After:**

```sh
$ curl -sX POST .../v1/images/generations \
    -H 'Content-Type: application/json' \
    -d '{"model":"unknown","prompt":"hi","output_format":"jpeg"}'

404 { "error": { "code": "model_not_found", ... } }
```

---

## New APIs

### OpenAPI document and `qvac openai spec`

The `qvac serve openai` HTTP layer was rebuilt on Fastify with Zod-validated routes, and the server now generates its OpenAPI 3.1.0 document from those per-route schemas, so the spec always matches what the server validates. `GET /openapi.json` is always available; `GET /docs` serves Swagger UI when the server is started with `--docs` (off by default). A new `qvac openai spec` command emits the document without starting the server:

```bash
qvac openai spec                 # JSON to stdout
qvac openai spec --yaml          # YAML to stdout
qvac openai spec -o spec.json    # write to a file
```

### OpenAI-compatible video generation (`/v1/videos`)

`qvac serve openai` now exposes text-to-video on the OpenAI `/v1/videos` surface, backed by the SDK's `sdcpp-video` model type. Generation is asynchronous: `POST /v1/videos` returns a job that you poll with `GET /v1/videos/{id}`, fetch with `GET /v1/videos/{id}/content`, and clean up with `DELETE /v1/videos/{id}`.

Configure a video model in `qvac.config.json`:

```json
{
  "serve": {
    "models": {
      "wan-t2v": {
        "src": "WAN2_1_T2V_1_3B_FP16",
        "type": "sdcpp-video",
        "preload": true,
        "config": {
          "t5XxlModelSrc": "UMT5_XXL_FP16",
          "vaeModelSrc": "WAN_2_1_COMFYUI_REPACKAGED_VAE",
          "offload_to_cpu": true
        }
      }
    }
  }
}
```

```bash
# Submit a job
ID=$(curl -sS -X POST http://127.0.0.1:11434/v1/videos \
  -H 'content-type: application/json' \
  -d '{"model":"wan-t2v","prompt":"a red ball bouncing","size":"416x240","seconds":"1","fps":16,"steps":1}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')

# Poll, then download the rendered video
curl -sS "http://127.0.0.1:11434/v1/videos/${ID}"
curl -sS "http://127.0.0.1:11434/v1/videos/${ID}/content" -o out.mp4
```

### `qvac openai coverage` report

A new command reports how much of the OpenAI API surface `qvac serve openai` implements, comparing the live (or cached) OpenAI spec against the CLI's router. It groups endpoints by category, highlights the consumer-demanded "primary AI" surface, and supports filtering and JSON output:

```bash
qvac openai coverage                  # full report (spec cached under ~/.cache/qvac/)
qvac openai coverage --primary-ai     # inference surface only
qvac openai coverage --unsupported    # endpoints not yet implemented
qvac openai coverage --json
qvac openai coverage --offline        # use the cached spec only
```

---

## Other Changes

### Bundler resolves `@qvac/sdk` from hoisted `node_modules`

`qvac bundle sdk` now walks ancestor `node_modules` to locate `@qvac/sdk`, so it works when the SDK is hoisted to a workspace root (for example running it from `apps/mobile` in a monorepo). If the SDK cannot be found in any ancestor, the error explains how to fix it — install at the project root or pass `--sdk-path <path>` — instead of failing on a missing internal file.

---

## Model Changes

The SDK's text-to-speech stack moved from the ONNX engine to the ggml engine, and the CLI tracks that change. The plugin import path changes from `@qvac/sdk/onnx-tts/plugin` to `@qvac/sdk/tts-ggml/plugin` (a compatibility alias is retained temporarily), and TTS model configuration uses the new `s3genModelSrc` knob.

Models added in this release:

- TTS (Chatterbox): `TTS_S3GEN_EN_CHATTERBOX`, `TTS_S3GEN_MULTILINGUAL_CHATTERBOX`, `TTS_T3_TURBO_EN_CHATTERBOX_FP16`, `TTS_T3_TURBO_EN_CHATTERBOX_Q8_0`, `TTS_T3_TURBO_EN_CHATTERBOX_Q4_0`, `TTS_T3_MULTILINGUAL_CHATTERBOX_FP16`, `TTS_T3_MULTILINGUAL_CHATTERBOX_Q8_0`, `TTS_T3_MULTILINGUAL_CHATTERBOX_Q4_0`
- TTS (Supertonic): `TTS_EN_SUPERTONIC_Q8_0`, `TTS_EN_SUPERTONIC_Q4_0`, `TTS_MULTILINGUAL_SUPERTONIC2_Q8_0`, `TTS_MULTILINGUAL_SUPERTONIC2_Q4_0`

## [0.5.0]

Release Date: 2026-05-15

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.5.0

This release fills out the OpenAI-compatible HTTP server (`qvac serve openai`) with the routes most agent stacks expect (audio speech / translations, vector stores, legacy `/v1/completions`, the OpenAI Responses surface, `images/edits`) and wires the CLI into the new SDK 0.11.0 cancel surface so client disconnects actually cancel the underlying inference. Two surfaces tighten loud-fail behaviour: image routes now reject unsupported parameters with stable `error.code` instead of silently producing the wrong bytes, and the SDK removes two legacy `cancel(...)` shapes that couldn't be back-mapped onto the new `requestId` envelope.

---

## 🔌 New APIs

### `POST /v1/audio/speech` on `qvac serve openai`

The OpenAI-compatible HTTP server now exposes text-to-speech, backed by the SDK `tts()` primitive. Configure a TTS model and call the endpoint with a JSON body matching the OpenAI shape:

```bash
# Synthesize wav (default)
curl http://localhost:11434/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"my-tts","voice":"alloy","input":"QVAC SDK is the canonical entry point to QVAC."}' \
  --output speech.wav

# Synthesize raw pcm
curl http://localhost:11434/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"my-tts","voice":"alloy","input":"hello","response_format":"pcm"}' \
  --output speech.pcm
```

The `voice` parameter is accepted-and-ignored (the underlying engine is voice-fixed); `response_format` accepts `wav` (default) and `pcm`.

### `POST /v1/audio/translations` on `qvac serve openai`

Audio-to-English translation, distinct from `/v1/audio/transcriptions`. Configure a Whisper model with `type: "whispercpp-audio-translation"`; the same underlying model can serve both transcription and translation endpoints if both are configured separately:

```json
// qvac.config.json
{
  "serve": {
    "models": {
      "whisper-transcribe": { "model": "WHISPER_EN_TINY_Q8_0", "preload": true },
      "whisper-translate": {
        "model": "WHISPER_EN_TINY_Q8_0",
        "type": "whispercpp-audio-translation",
        "preload": true
      }
    }
  }
}
```

```bash
curl -s http://127.0.0.1:11434/v1/audio/translations \
  -F model=whisper-translate \
  -F file=@./sample.wav \
  -F response_format=json
# => { "text": "..." }   (always English)
```

### `/v1/vector_stores` cluster on `qvac serve openai`

The OpenAI vector-store surface (create / list / get / delete vector store, upload / list / get / delete file, attach file to store, search store) is now served against the SDK RAG primitives. Files uploaded via `POST /v1/files` are kept in an in-memory ephemeral store until they're attached to a vector store, at which point the bytes are run through `ragIngest` and dropped:

```bash
# 1. Create a vector store (synthetic; no workspace materialized yet)
curl http://localhost:11434/v1/vector_stores \
  -H "Content-Type: application/json" \
  -d '{ "name": "product-docs" }'

# 2. Upload a file (multipart, bytes kept in memory until attached)
curl http://localhost:11434/v1/files \
  -F "file=@./notes.txt;type=text/plain" \
  -F "purpose=assistants"

# 3. Attach the file to the store (runs ragIngest, drops the bytes)
curl http://localhost:11434/v1/vector_stores/vs_abc123/files \
  -H "Content-Type: application/json" \
  -d '{ "file_id": "file-abc..." }'

# 4. Search the store
curl http://localhost:11434/v1/vector_stores/vs_abc123/search \
  -H "Content-Type: application/json" \
  -d '{ "query": "How do I configure preload?", "max_num_results": 5 }'
```

A loaded LLM is required to back vector store creation (it's the embedding-model anchor); a dedicated embedding model is required for ingest/search. The route table and error codes (`file_not_found`, `missing_file_id`, `vector_store_not_found`, etc.) are documented in `packages/cli/docs/serve-openai.md`.

### `POST /v1/completions` on `qvac serve openai` (legacy text-completion surface)

Adds the OpenAI legacy `/v1/completions` route (single-prompt or array-of-prompt input, blocking or streaming for single-prompt only). Targets clients that haven't moved to chat-completions yet:

```bash
# blocking
curl http://localhost:11434/v1/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-llm",
    "prompt": "Say hello in one word.",
    "max_tokens": 16
  }'

# streaming (single prompt only)
curl -N http://localhost:11434/v1/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-llm",
    "prompt": "Say hello in one word.",
    "stream": true
  }'

# multi-prompt (blocking only; stream:true returns 400)
curl http://localhost:11434/v1/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-llm",
    "prompt": ["Reply with alpha.", "Reply with beta."],
    "max_tokens": 8
  }'
```

Response shape matches OpenAI's `text_completion` object; multi-prompt requests return one `choices[]` entry per prompt.

### `/v1/responses` (OpenAI Responses surface) with in-memory store

Adds the OpenAI Responses cluster — `POST /v1/responses` (create, blocking or streaming), `GET /v1/responses/{id}`, `DELETE /v1/responses/{id}` — backed by an in-memory store keyed by response id. Supports `previous_response_id` chaining for follow-up turns:

```bash
# Blocking create
curl -sS "$BASE/v1/responses" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"'"$MODEL"'","input":"ping","store":true}'

# Streaming
curl -sN "$BASE/v1/responses" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"'"$MODEL"'","input":"ping","stream":true,"store":true}'

# Chained follow-up (after capturing response id from prior call)
curl -sS "$BASE/v1/responses" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"'"$MODEL"'","input":"and now?","previous_response_id":"resp_..."}'
```

Tool-call wiring, structured output, and the streaming event schema match OpenAI's documented Responses behaviour.

### `POST /v1/images/edits` on `qvac serve openai` (img2img)

Companion to `/v1/images/generations`, exposing the SDK diffusion primitive's `init_image` / `strength` (img2img) knob through the OpenAI surface. Multipart-only, with the same model gating, response shape, and SSE behaviour as `/v1/images/generations`:

```bash
# img2img against a loaded diffusion model
curl http://localhost:11434/v1/images/edits \
  -F "image=@input.png" \
  -F "model=my-diffusion" \
  -F "prompt=oil painting, warm light" \
  -F "strength=0.65"
```

```json
{
  "created": 1718000000,
  "output_format": "png",
  "size": "1024x1024",
  "data": [{ "b64_json": "iVBORw0KGgoAAAANSUhEUgAA..." }]
}
```

The route ships alongside a broader hardening pass on the image surface — every OpenAI field that can't be honoured 1:1 (`mask`, `output_format` ≠ `png`, `output_compression`, `background`, `strength` outside `[0,1]`, `response_format=url` without `--public-base-url`) now returns `400` with a stable `error.code` instead of warn-and-proceed. See breaking changes below for the `response_format=url` migration and the new `--public-base-url` flag.

### CLI cancel bridge — client disconnect cancels in-flight inference

Every `qvac serve openai` route (chat completions, embeddings, audio transcriptions, audio translations) now binds `req.on('close')` to the SDK's `cancel({ requestId })` via a shared `core/cancel-bridge.ts` helper. Long-running inference is no longer wasted when the client disconnects; the SDK releases the worker slot within one decode tick, freeing concurrent requests blocked behind cancel-policy gates.

The wire is the new `requestId` exposed synchronously on the SDK's decorated promises (`completion`, `embed`, `transcribe`, `loadModel`, `downloadAsset`, `ragIngest`, `ragSaveEmbeddings`, `ragReindex`). The CLI binds the disconnect listener on the same tick as the dispatch — there is no race window where the request is in-flight on the worker but unbindable on the route handler.

```typescript
// Inside qvac serve route handler (illustrative)
import { sdkCompletion } from '@qvac/cli/serve/core/sdk'
import { bindClientDisconnectCancel } from '@qvac/cli/serve/core/cancel-bridge'

const run = sdkCompletion({/* ... */})
bindClientDisconnectCancel(req, res, run.requestId, logger)
const final = await run.final
```

The bridge is idempotent (`req.once('close', ...)`), short-circuits if the response already finished (`res.writableEnded`), and swallows the `sdkCancel` rejection so a slow-or-failed cancel never breaks the response handler.

---

## 💥 Breaking Changes

Two `cancel(...)` call shapes are removed from `@qvac/sdk` in 0.11.0 (which `@qvac/cli` now depends on via `^0.11.0`). The CLI itself doesn't expose these directly, but consumers calling the SDK from CLI plugins or downstream code — and the underlying `qvac serve` cancel surface — must migrate. See [breaking changes](./changelog/0.5.0/breaking.md) for the full BEFORE/AFTER, including the `requestId`-targeted primary path and the broad-cancel-by-`modelId` escape hatch.

The image generation route's `response_format=url` no longer falls back to a `data:image/png;base64,…` URL. Existing callers must pass `response_format=b64_json` (or omit; `b64_json` is the default) or run the server with `--public-base-url <origin>` so the URL is a real fetchable HTTPS URL backed by `GET /v1/files/{id}/content`. Without one of those, the route returns `400 unsupported_response_format` with an instructive message.

A `mask` / `mask[]` part on `/v1/images/edits` is rejected with `400 mask_not_supported` (no mask channel in the diffusion engine). Use prompt-only edits until the underlying engine ships a mask channel.

---

## 🧹 Maintenance

The CLI now tracks `@qvac/sdk@^0.11.0` (was `^0.10.0`) and the runtime `MIN_SDK_VERSION` check in `serve/core/sdk.ts` is bumped from `'0.10.0'` to `'0.11.0'`. Because `@qvac/sdk` is a `devDependency` of `@qvac/cli` (the SDK is brought by the consuming project, not bundled by the CLI), the runtime check is the actual user-visible enforcement: `qvac serve openai` now refuses to start if the resolved `@qvac/sdk` is older than `0.11.0` and prints `@qvac/sdk <version> is too old for this version of @qvac/cli. Minimum required: 0.11.0. Run: npm install @qvac/sdk@latest`. The dep bump is the explicit reason the CLI cancel bridge can land — the `requestId` decoration on `loadModel` / `downloadAsset` / `ragIngest` / `ragSaveEmbeddings` / `ragReindex` is a 0.11.0 SDK addition and the `cancelHandler` retirement on the SDK side is what makes `cancel({ requestId })` dispatch directly into the new `RequestRegistry`.

## [0.4.0]

Release Date: 2026-05-13

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.4.0

This release adds a new `qvac verify` command group for native-addon hygiene (lockfile diffs and bundle/ABI validation before things break on-device), wires image generation into the OpenAI-compatible HTTP server, and surfaces the new SDK `reasoning_budget` and Qwen3.5 / Gemma4 tool-call dialects through `qvac serve`.

---

## 🔌 New APIs

### `qvac verify deps` — catch native addon lockfile churn early

Worker bundles can silently inherit new native Bare addons through transitive lockfile changes, and the breakage only shows up later in the bundle step or on-device. `qvac verify deps` is a CI-friendly guardrail that compares two git refs' `package-lock.json` and reports added/removed native addons before packaging.

```bash
qvac verify deps --base upstream/main --head HEAD
qvac verify deps --base origin/main --head HEAD --quiet
qvac verify deps --base upstream/main --head HEAD \
  --lockfile packages/sdk/package-lock.json
```

Exit codes are designed for CI guardrails: `0` for no native changes (or no npm lockfile present at either ref), `1` for added/removed natives or a removed package whose native status could not be determined, and `2` for tool errors (missing args, unsupported lockfile, unresolvable git ref). Detection is npm-only — `package-lock.json` is the source of truth.

### `qvac verify bundle` — validate prebuilds and ABI before shipping

A companion to `verify deps`: where the former flags lockfile churn, `verify bundle` validates the actual artifact. Given a `worker.bundle.js` or a `node_modules` directory, and one or more target hosts, it checks that every native addon ships a `.bare` prebuild for each host and that each addon's `engines.bare` range is compatible with the resolved Bare runtime.

```bash
qvac verify bundle --addons-source qvac/worker.bundle.js \
  --host ios-arm64 \
  --host ios-arm64-simulator \
  --host ios-x64-simulator \
  --host android-arm64

qvac verify bundle --addons-source ./node_modules \
  --host darwin-arm64 \
  --host linux-x64 \
  --host win32-x64

qvac verify bundle --addons-source qvac/worker.bundle.js \
  --host ios-arm64 \
  --bare-runtime-version 1.26.0
```

The Bare runtime version is resolved in order: explicit `--bare-runtime-version` flag, then `bare-runtime/package.json`, then `bare/package.json`. Mobile and Expo CI should pass `--bare-runtime-version` explicitly — `react-native-bare-kit` does not expose embedded runtime metadata.

Pinning the runtime version also works via a `qvac.config.{json,js,mjs,ts}` file auto-detected from the current directory (or pointed at with `--config <path>`):

```json
// qvac.config.json
{ "bareRuntimeVersion": "1.26.0" }
```

```bash
qvac verify bundle --addons-source qvac/worker.bundle.js --host ios-arm64
```

Issue codes:

- **Errors** (exit `1`): `missing-prebuild`, `abi-mismatch`, `invalid-runtime-version`, `invalid-source`.
- **Warnings** (exit `0`): `unknown-runtime-version`, `malformed-engines-bare`.

### `POST /v1/images/generations` on `qvac serve openai`

The OpenAI-compatible HTTP server now exposes image generation, backed by the SDK `diffusion()` primitive. The startup banner lists `POST /v1/images/generations` whenever an `image`-category model is configured. The route is a stateless adapter — request → SDK → response, no storage, no re-encoding.

Configure a diffusion model (and, optionally, alias common OpenAI model names like `gpt-image-2` to it for drop-in client compatibility):

```json
// qvac.config.json
{
  "serve": {
    "models": {
      "sd21": {
        "model": "SD_V2_1_1B_Q4_0",
        "default": true,
        "preload": true,
        "config": { "prediction": "v" }
      }
    }
  }
}
```

Blocking JSON response (default):

```json
{
  "created": 1718000000,
  "output_format": "png",
  "size": "1024x1024",
  "data": [{ "b64_json": "iVBORw0KGgoAAAANSUhEUgAA..." }]
}
```

Streaming (`stream: true`) returns a single `image_generation.completed` SSE event followed by `[DONE]`, matching OpenAI's documented `partial_images: 0` behaviour:

```
event: image_generation.completed
data: {"type":"image_generation.completed","created_at":1718000000,"output_format":"png","size":"1024x1024","b64_json":"iVBORw0KGgoAAAANSUhEUgAA..."}

data: [DONE]
```

Behaviour notes:

- `size = "WxH"` (multiples of 8) or `"auto"`; absent → SDK defaults.
- `n` is a positive integer, forwarded as-is to SDK `batch_count` (no upper clamp). `n < 1`, non-integer, or non-number → `400 invalid_n`.
- `response_format` defaults to `b64_json`; `"url"` returns `data:image/png;base64,...`. Ignored when `stream: true`.
- `output_format=jpeg|webp` is accepted but the body is still PNG; the response echoes `output_format: "png"` so clients can detect the mismatch and decide whether to fall back. Honoring other encodings server-side will likely require an encoder dependency (e.g. `sharp`) and is tracked separately.
- `quality`, `style`, `background`, `moderation`, `output_compression`, `partial_images`, and `user` are accepted and warned.

### Qwen3.5 / Gemma4 tool-call dialects and `reasoning_budget` through `qvac serve`

The SDK now parses Qwen3.5 / Qwen3.6 (Pythonic-XML: `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>`) and Gemma4 (`<|tool_call>call:NAME{...}<tool_call|>`) tool-call output formats, with auto-detection from the model name/path. The CLI exposes this transparently through the OpenAI chat-completions surface and adds `reasoning_budget` to the request body as a boolean (`true` → `-1` unrestricted, `false` → `0` disabled):

```json
POST /v1/chat/completions
{
  "model": "qwen35",
  "messages": [{ "role": "user", "content": "Think step by step." }],
  "reasoning_budget": false
}
```

Requires `@qvac/sdk@^0.10.0`. Tool-call examples for both dialects live under the SDK's `examples/tools/`.

---

## 🧹 Maintenance

The repo-wide PR template consolidation deleted the stale `packages/cli/PULL_REQUEST_TEMPLATE.md` (along with 18 other unused per-package copies). GitHub only ever auto-discovered the two canonical templates at `.github/PULL_REQUEST_TEMPLATE/{sdk-pod,addon}.md`, and the CLI's per-package template was invisible to the GitHub UI; only ad-hoc tooling that read it was ever affected, and that tooling now points at the canonical addon template. No behaviour change for end users of `@qvac/cli`.

## [0.3.0]

Release Date: 2026-04-30

## 🔌 API

- Wire OpenAI's standard `response_format` field through `qvac serve` (POST `/v1/chat/completions`). The body field is parsed, validated, and forwarded to the SDK as `responseFormat`, enabling structured-output requests (`text` / `json_object` / `json_schema`) over the OpenAI-compatible HTTP surface. Requires `@qvac/sdk` `^0.10.0`. (see PR [#1810](https://github.com/tetherto/qvac/pull/1810)) - See [API changes](./changelog/0.3.0/api.md)

## [0.2.4]

Release Date: 2026-04-27

## 🐞 Fixes

- Update `SDKModule.embed` type and `sdkEmbed()` to handle the new `{ embedding, stats? }` return shape introduced in `@qvac/sdk` 0.9+. The CLI's internal `number[] | number[][]` contract is preserved so callers (notably the OpenAI embeddings route) stay unchanged. (see PR [#1596](https://github.com/tetherto/qvac/pull/1596))
- Extract nested `node_modules` packages when generating the addons manifest in `qvac bundle sdk`, so deeply-hoisted addon dependencies are correctly included in the mobile worker bundle. (see PR [#1731](https://github.com/tetherto/qvac/pull/1731))

## [0.2.2]

Release Date: 2026-03-19

## 🔌 API

- Add OpenAI-compatible REST API server (qvac serve) - Part I. (see PR [#753](https://github.com/tetherto/qvac/pull/753)) - See [API changes](./changelog/0.2.2/api.md)
- Bump LLM/embed addons and wire per-request generation params. (see PR [#895](https://github.com/tetherto/qvac/pull/895))
- Add POST /v1/audio/transcriptions to qvac serve OpenAI adapter. (see PR [#915](https://github.com/tetherto/qvac/pull/915)) - See [API changes](./changelog/0.2.2/api.md)

## 🐞 Fixes

- Resolve Windows EFTYPE error when spawning bare-pack. (see PR [#949](https://github.com/tetherto/qvac/pull/949))
- Normalize composite JSON Schema types in tool parameter validation. (see PR [#964](https://github.com/tetherto/qvac/pull/964))

## 🧹 Chores

- Rename qvac-cli package to cli. (see PR [#644](https://github.com/tetherto/qvac/pull/644))
- Migrate CLI package from JavaScript to TypeScript. (see PR [#722](https://github.com/tetherto/qvac/pull/722))

## ⚙️ Infrastructure

- Add explicit build step to CLI publish workflow. (see PR [#1010](https://github.com/tetherto/qvac/pull/1010))
