# QVAC CLI v0.22.0 Release Notes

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
