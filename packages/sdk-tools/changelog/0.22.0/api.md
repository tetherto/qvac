# 🔌 API Changes v0.22.0

## Serve fine-tuning jobs behind --enable-admin

PR: [#6092](https://github.com/tetherto/qvac/pull/6092)

`qvac serve --openai` serves OpenAI's `/v1/fine_tuning/jobs` routes: create, list, retrieve, `cancel`, `pause`, `resume` and `events`. Every job route is admin-only and answers `403 admin_disabled` unless the server starts with `--enable-admin`.

```bash
qvac serve --openai --enable-admin
curl -sS localhost:11435/v1/files -F purpose=fine-tune -F file=@train.jsonl
curl -sS localhost:11435/v1/fine_tuning/jobs -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","training_file":"file-abc","method":{"type":"supervised"}}'
FILE_ID=$(curl -sS localhost:11435/v1/fine_tuning/jobs/ftjob-123 | jq -r '.result_files[0]')
curl -sS localhost:11435/v1/files/$FILE_ID/content -o adapter.gguf
```

- The result is a LoRA adapter (GGUF) listed in `result_files` with `purpose: "fine-tune-results"`. `fine_tuned_model` is always `null`.
- QVAC extension fields at the top level of the create body: `learning_rate`, `lora_rank`, `lora_alpha`, `lora_modules`, `context_length`. `batch_size` and `learning_rate_multiplier` must be `"auto"`. Only `method.type: "supervised"` is accepted.
- New route `DELETE /v1/files/{id}` deletes a file. `GET /v1/files` now lists fine-tuning results too.
- `DELETE /v1/models/{id}` answers `409 model_busy` while a fine-tuning job holds the model.

---

## Serve two-way STT and TTS over WebSocket

PR: [#6094](https://github.com/tetherto/qvac/pull/6094)

Two WebSocket routes on the QVAC surface. `model` and the other options go in the query string.

```js
// Text in, audio out
const ws = new WebSocket('ws://localhost:11435/qvac/v1/audio/speech/stream?model=tts')
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello.' }))
  ws.send(JSON.stringify({ type: 'input_text.done' }))
}
// {"type":"speech.audio.format",...}, binary s16le PCM frames, {"type":"speech.audio.done",...}
```

```text
// Audio in, text out: /qvac/v1/audio/transcriptions/stream?model=whisper
→ <binary PCM, 16 kHz mono> ... {"type":"input_audio.done"}
← {"type":"transcript.text.delta","delta":"Hello there."}
← {"type":"transcript.text.done","text":"Hello there."}
```

A WebSocket upgrade from a browser `Origin` outside `--cors-origin` or `serve.cors.origins` is refused with `403 origin_not_allowed`.

---

## Experimental VLA endpoints under /qvac/v1/vla

PR: [#5862](https://github.com/tetherto/qvac/pull/5862)

```bash
curl -sS localhost:11435/qvac/v1/vla/models/smolvla
# → 200 { "object": "vla.model", "model": "smolvla", "backend_name": "MTL0", "hparams": { "chunkSize": 50, … } }

curl -sS localhost:11435/qvac/v1/vla/actions -H 'Content-Type: application/json' \
  -d '{"model":"smolvla","images":[{"pixels":"…","width":640,"height":480},{"pixels":"…","width":640,"height":480}],"tokens":[1,4521,2],"state":[0.1,0.2]}'
# → 200 { "object": "vla.actions", "chunk_size": 50, "action_dim": 7, "actions": [[…], …], "stats": { … } }

curl -sS localhost:11435/qvac/v1/vla/models/groot/embodiment -H 'Content-Type: application/json' \
  -d '{"embodiment":"libero_sim"}'
```

---

## Experimental BCI transcription endpoint under /qvac/v1/bci

PR: [#5863](https://github.com/tetherto/qvac/pull/5863)

Admin-only: needs `--enable-admin`.

```bash
curl -sS localhost:11435/qvac/v1/bci/transcriptions -F model=bci -F file=@recording.bin
# → 200 { "text": "not too controversial" }

curl -sSN localhost:11435/qvac/v1/bci/transcriptions -F model=bci -F stream=true -F file=@recording.bin
# → data: {"type":"transcript.text.delta","delta":"not too"} … data: [DONE]
```

---

## Accept fallbackSrc on qvac serve model entries

PR: [#5894](https://github.com/tetherto/qvac/pull/5894)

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

`fallbackSrc` is an HTTP URL or a local file path. It applies to a catalog model only: an entry whose `src` is a path or an uncatalogued URL rejects it, and so does a sharded or multi-file model. `fallbackSrc` inside `config` fails at startup with a message that points to the entry-level field.

---

## Give each app its own registry store, with shared model files

PR: [#6069](https://github.com/tetherto/qvac/pull/6069)

New command `qvac storage`:

```bash
qvac storage                          # every app with its models, then models no app links
qvac storage remove-app my-old-app    # its model links, KV caches and registry stores
qvac storage remove-model <model>     # a model for every app, named as the listing shows it
qvac storage remove-partials          # partial downloads nobody is writing
```

- `--force` (`remove-app`, `remove-model`): also act on running apps. Loaded models stay.
- `--models-dir <dir>` (`remove-model`): the model's custom models folder, which the listing shows beside it.
- `--json`: print the result as JSON.

The CLI runs as the app `@qvac/cli` and keeps its model links and KV caches under `~/.qvac/apps/qvac+cli/`. `QVAC_APP_NAME` in the environment changes the name for every command, and `appName` in the config file changes it for `qvac serve`.

---

## Move mobile bundles to current Bare with JavaScriptCore on iOS

PR: [#5751](https://github.com/tetherto/qvac/pull/5751)

New flag `--ios-engine <engine>` on `qvac bundle sdk`, for `--target react-native`: `javascriptcore` (default) or `v8`. Another target refuses the flag.

```bash
# V8 on iOS; the app must carry the extended-virtual-addressing entitlement
qvac bundle sdk --target react-native --ios-engine v8
```

---

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

`serve.models.<alias>.config`, `qvac fit --set`, the `modelConfig` of `POST /qvac/v1/models/fit` and the music routes take the SDK's camelCase keys. The OpenAI-compatible `/v1` routes keep their snake_case fields.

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

curl -sS http://localhost:11435/qvac/v1/models/fit \
  -H "Content-Type: application/json" \
  -d '{"models":[{"model":"my-llm","modelConfig":{"ctxSize":8192}}]}'
```

`GET /qvac/v1/runtime/capabilities` reports the `completion` and `fine-tuning` contracts at `version: 2`.

---

## Give model constants stable names that say which model they load

PR: [#6095](https://github.com/tetherto/qvac/pull/6095)

`serve.models.<alias>.model`, companion `*Src` fields and `qvac fit` take the new constant names. The old names still resolve and load the same files.

```json
{
  "serve": {
    "models": {
      "ocr": { "model": "OCR_DOCTR_RECOGNIZER" }
    }
  }
}
```

```bash
qvac fit WHISPER_TINY_ACFT_Q8_0
```

The full list of new names is in [models.md](./models.md).

---
