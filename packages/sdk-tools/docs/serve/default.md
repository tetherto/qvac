# Default extension

The QVAC surface, mounted by `qvac sdk serve` unless `--no-default` is passed. Its routes live
under `/qvac/v1`.

Server-wide behavior — authentication, CORS, model loading and `serve.models` — is
described in [README.md](README.md) and applies here. Its own configuration lives under
`serve.default`.

## Endpoints

| Method          | Path                                     | Notes                                           |
| --------------- | ---------------------------------------- | ----------------------------------------------- |
| `POST`          | `/qvac/v1/chat/batch`                    | Batch chat completion (LLM)                     |
| `DELETE`        | `/qvac/v1/kv_cache`                      | Reclaim automatic KV cache                      |
| `GET`           | `/qvac/v1/system`                        | Host CPU, memory and GPU capacity               |
| `POST`          | `/qvac/v1/models/fit`                    | Whether models fit, before loading them         |
| `GET`           | `/qvac/v1/runtime/state`                 | Runtime lifecycle state                         |
| `GET`           | `/qvac/v1/runtime/models`                | Loaded models                                   |
| `POST`          | `/qvac/v1/runtime/{suspend,resume}`      | Suspend or resume (admin-only)                  |
| `POST`          | `/qvac/v1/translate`                     | Text translation (NMT model)                    |
| `POST`          | `/qvac/v1/ocr`                           | Text recognition in an image                    |
| `POST`          | `/qvac/v1/classifications`               | Image classification                            |
| `GET`           | `/qvac/v1/registry/models`               | Browse and search the model registry            |
| `GET`           | `/qvac/v1/registry/models/lookup`        | One registry entry by source and path           |
| `POST`          | `/qvac/v1/images/upscale`                | Image upscaling (ESRGAN model)                  |
| `POST`          | `/qvac/v1/audio/generations`             | Music generation job (audiogen model)           |
| `POST`          | `/qvac/v1/audio/edits`                   | Music edit job (ACE-Step)                       |
| `GET`, `DELETE` | `/qvac/v1/audio/{generations,edits}/...` | Poll, download, list, delete jobs               |
| `POST`          | `/qvac/v1/audio/understandings`          | Describe a recording (ACE-Step)                 |
| `POST`          | `/qvac/v1/world/scenes`                  | Create a world scene (experimental)             |
| `GET`           | `/qvac/v1/world/scenes/{id}`             | A scene and whether it is still live            |
| `POST`          | `/qvac/v1/world/scenes/{id}/steps`       | Walk a scene one block (experimental)           |
| `GET`           | `/qvac/v1/vla/models/{model}`            | VLA hyperparameters (experimental)              |
| `POST`          | `/qvac/v1/vla/actions`                   | Predict robot actions (experimental)            |
| `POST`          | `/qvac/v1/vla/models/{model}/embodiment` | Switch embodiment or norm tag (experimental)    |
| `POST`          | `/qvac/v1/bci/transcriptions`            | Neural transcription (experimental, admin-only) |
| `GET` (WS)      | `/qvac/v1/audio/transcriptions/stream`   | Speech-to-text over a WebSocket                 |
| `GET` (WS)      | `/qvac/v1/audio/speech/stream`           | Text-to-speech over a WebSocket                 |
| `POST`          | `/qvac/v1/plugins/:name/invoke`          | Call a custom plugin (admin-only)               |

## Binary inputs

Routes that take an image or other file accept it in any of three forms, under the field name
the route documents:

- a `multipart/form-data` file part;
- a base64 data URL, `data:<type>;base64,...`, as a JSON string or a multipart text part;
- the `id` of a file uploaded with `POST /v1/files`, which needs the OpenAI surface mounted.

Uploads are capped at 100 MB per file and 10 files per request.

| HTTP | `error.code`       | When                                                         |
| ---- | ------------------ | ------------------------------------------------------------ |
| 400  | `invalid_data_url` | Data URL is not base64-encoded, or its payload is not base64 |
| 400  | `file_not_found`   | Value is neither a data URL nor the id of an uploaded file   |
| 400  | `empty_input`      | The input has no bytes                                       |

## KV-cache retention

`/v1/chat/completions` caches each conversation's prefix under `~/.qvac/apps/<app>/kv-cache`, so a
follow-up turn only prefills the new tail. `/v1/chat/completions` and `/v1/responses` can
also name a cache session, which keeps the cache across tool calls (see
[KV cache sessions](openai.md#kv-cache-sessions)); `/v1/completions` runs uncached. That directory
grows on the order of hundreds of megabytes per conversation, **but it is bounded** — you do
not need a sweeper of your own:

| Bound           | Value                                             |
| --------------- | ------------------------------------------------- |
| Size quota      | 4 GiB least-recently-used (512 MiB on mobile)     |
| Idle TTL        | 24 hours                                          |
| Sweep frequency | After a cached turn finishes, at most every 5 min |

Caches held by an in-flight request are never evicted.

**Named caches follow the same policy.** `/v1/chat/completions` and `/v1/responses` name
one cache per conversation key (`responses-<sha256>`); serve applies the same quota and TTL
to those, counted separately, and the endpoint below reclaims them too. The quota and the
endpoint only delete the named caches this server has used, since other processes may share the
directory; the TTL applies to all of them. A cache that any running QVAC process is using
(it holds a lease file under `.responses-leases`) is never deleted. Any other caller-owned named
cache — `completion({ kvCache: "my-session" })` through the SDK — is exempt from both, and
the endpoint never touches it. Clean those up with the SDK's `deleteCache({ kvCacheKey })`.

## `POST /qvac/v1/chat/batch`

Run several chat prompts through one loaded LLM in a single request, backed by the SDK's
`batchCompletion()`. The model decodes them together, which is faster than sending the same
prompts one by one.

`model` names a `serve.models` alias whose endpoint category is `chat` and whose
`config.parallel` is 2 or more. Up to `parallel` prompts decode at once and the rest queue. The
slots share the alias's `ctxSize`.

| Field     | Type       | Required | Meaning                                              |
| --------- | ---------- | -------- | ---------------------------------------------------- |
| `model`   | `string`   | Yes      | A `serve.models` alias with endpoint category `chat` |
| `prompts` | `object[]` | Yes      | 1 to 64 prompts                                      |

Each prompt takes these `/v1/chat/completions` fields: `messages` (required), `tools`,
`tool_choice`, `parallel_tool_calls`, `response_format`, `temperature`, `top_p`, `seed`,
`frequency_penalty`, `presence_penalty`, `max_tokens` / `max_completion_tokens`,
`reasoning_budget` and `reasoning_effort`. It may also carry an `id`, unique within the batch. Tools with
`defer_loading` are not supported.

`results` comes back in prompt order. Each entry has its `id` (the one given, or one the server
assigned), `index`, an assistant `message` shaped like a `/v1/chat/completions` choice, and
`finish_reason`. `stats` covers the whole batch; the engine does not break it down per prompt.

```json
{
  "object": "chat.batch",
  "model": "my-llm",
  "results": [
    {
      "id": "cherry",
      "index": 0,
      "message": { "role": "assistant", "content": "CHERRY" },
      "finish_reason": "stop"
    },
    {
      "id": "banana",
      "index": 1,
      "message": { "role": "assistant", "content": "BANANA" },
      "finish_reason": "stop"
    }
  ],
  "stats": { "tokensPerSecond": 88.4 }
}
```

The batch succeeds or fails as a whole. The request blocks until every prompt finishes, and a
client disconnect cancels it.

```bash
curl -sS http://localhost:11435/qvac/v1/chat/batch \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","prompts":[
        {"id":"cherry","messages":[{"role":"user","content":"Reply with only the word CHERRY."}]},
        {"id":"banana","messages":[{"role":"user","content":"Reply with only the word BANANA."}]}
      ]}'
```

### Errors

| HTTP | `error.code`                 | When                                                        |
| ---- | ---------------------------- | ----------------------------------------------------------- |
| 400  | `invalid_json`               | Body is not valid JSON                                      |
| 400  | `missing_model`              | `model` is missing                                          |
| 400  | `invalid_prompts`            | `prompts` is missing, empty or carries a bad prompt         |
| 400  | `too_many_prompts`           | `prompts` carries more than 64 entries                      |
| 400  | `duplicate_prompt_id`        | Two prompts share an `id`                                   |
| 400  | `invalid_request`            | The body carries an unknown top-level field                 |
| 400  | `batch_not_enabled`          | The alias's `config.parallel` is below 2                    |
| 400  | `deferred_tools_unsupported` | A prompt's tool sets `defer_loading`                        |
| 400  | `tools_not_enabled`          | A prompt has `tools` and the alias lacks `tools`            |
| 400  | `invalid_response_format`    | Bad `response_format`, or one combined with `tools`         |
| 400  | `invalid_tool_choice`        | `tool_choice` names no declared tool                        |
| 400  | `invalid_reasoning_effort`   | A prompt's `reasoning_effort` can't be applied to the model |
| 400  | `unsupported_image_content`  | An image is not a PNG or JPEG data URL                      |
| 400  | `invalid_model_type`         | Alias is not a `chat` model                                 |
| 400  | `context_length_exceeded`    | The batch does not fit the context window                   |
| 404  | `model_not_found`            | Unknown alias                                               |
| 429  | `request_rejected_by_policy` | The model is busy and its policy rejects queueing           |
| 502  | `inference_failed`           | Inference failed                                            |
| 503  | `model_not_loaded`           | Model not loaded and lazy loading is disabled               |

### Configuring a batch model

```json
{
  "serve": {
    "models": {
      "my-llm": {
        "model": "QWEN3_600M_INST_Q4",
        "config": { "ctxSize": 8192, "parallel": 4 }
      }
    }
  }
}
```

## `DELETE /qvac/v1/kv_cache`

Frees every automatic KV cache no in-flight request is using, immediately, rather than
waiting for the quota or the TTL. Use it when reclaiming disk matters more than keeping
conversations warm: deleting a cache costs the next turn a full prefill instead of a partial
one, and loses no conversation content, since a KV cache is derived data.

```bash
curl -X DELETE http://localhost:11435/qvac/v1/kv_cache
```

```json
{ "object": "kv_cache.reclaim", "deleted": true }
```

> **Scope is the app, not this server.** `qvac sdk serve` runs as the app `@qvac/cli` and
> `qvac-sdk serve` as `@qvac/sdk-tools`, unless `QVAC_APP_NAME` or the config's `appName` names
> another, and that app's KV cache (such as `~/.qvac/apps/qvac+cli/kv-cache`) is shared by every process of the app
> under the same home directory. This reclaims their automatic caches too, the same scope the
> automatic sweep acts on. Other apps keep their own caches.

This route needs the QVAC surface mounted. It is absent under `--no-default`, and therefore
under the deprecated `qvac sdk serve openai`, which implies it.

### Errors

| HTTP | `error.code`              | When                  |
| ---- | ------------------------- | --------------------- |
| 500  | `kv_cache_reclaim_failed` | The SDK delete failed |

## `GET /qvac/v1/system`

Report the capacity of the host the server runs on, backed by the SDK's `getSystemResources()`.

`capabilities` describes the CPU, total memory and each GPU with its graphics drivers.
`?sample=true` adds `sample`: CPU load, memory in use (system-wide and for the serving process),
and per-GPU utilization at the time of the request.

Every figure is a metric with a `status`. Only `supported` carries a `value`, with the
`provenance` it was read from. `unavailable`, `unverified` and `failed` mean the platform could
not give a trustworthy number, and may carry a `reason`.

```bash
curl -sS "http://localhost:11435/qvac/v1/system?sample=true"
```

```json
{
  "object": "system",
  "capabilities": {
    "cpu": {
      "status": "supported",
      "value": {
        "logicalCores": { "status": "supported", "value": 14, "provenance": { "source": "os" } }
      }
    },
    "memory": {
      "totalBytes": {
        "status": "supported",
        "value": 25769803776,
        "provenance": { "source": "os" }
      }
    },
    "gpus": { "status": "supported", "value": [] }
  },
  "sample": {
    "sampledAt": 1760870400000,
    "cpu": { "status": "supported", "value": 0.12, "provenance": { "source": "os" } }
  }
}
```

The example is trimmed; each CPU, memory and GPU object carries every field, each as a metric.

### Errors

| HTTP | `error.code`              | When                                    |
| ---- | ------------------------- | --------------------------------------- |
| 400  | `invalid_sample`          | `sample` is not `true` or `false`       |
| 500  | `system_resources_failed` | The SDK could not read system resources |

## Runtime: `/qvac/v1/runtime/*`

The SDK runtime behind the server. Reading its state and its loaded models is open to every
client that passes authentication. Suspending and resuming it acts on every client at once, so
those two routes are **admin-only**: they answer `403 admin_disabled` unless the server was
started with `--enable-admin` (or `"enableAdmin": true` under `serve`).

`--enable-admin` on a non-loopback `--host` needs `--api-key` or `--api-key-file`;
`--allow-unauthenticated` does not lift that. The API key is the same one every route uses.

Like every `POST` and `DELETE` route, admin routes refuse a request whose `Origin` header is
outside `--cors-origin` / `serve.cors.origins` with `403 origin_not_allowed`; admin routes check
`GET` requests too. Clients that send no `Origin`, such as `curl` or an SDK, are unaffected.

While the runtime is `suspending`, `suspended` or `resuming`, every route except
`GET /qvac/v1/runtime/state`, `suspend` and `resume` answers `503 runtime_suspended`.
`/openapi.json`, `/docs` and `/qvac/identity` stay available.

### `GET /qvac/v1/runtime/state`

```bash
curl -sS http://localhost:11435/qvac/v1/runtime/state
```

```json
{ "object": "runtime.state", "state": "active" }
```

`state` is `active`, `suspending`, `suspended` or `resuming`.

### `GET /qvac/v1/runtime/models`

The `serve.models` aliases whose model is loaded, with the SDK's `getLoadedModelInfo()` for each.
Configured aliases that are not loaded are left out; `GET /v1/models` lists those. The model's
on-disk path is not returned.

```json
{
  "object": "list",
  "data": [
    {
      "object": "runtime.model",
      "model": "qwen",
      "modelId": "1a2b3c",
      "modelType": "llm",
      "handlers": ["completionStream"],
      "addonPackage": "@qvac/llm-llamacpp",
      "loadedAt": 1760870400000
    }
  ]
}
```

### `POST /qvac/v1/runtime/suspend` and `POST /qvac/v1/runtime/resume`

Admin-only. Suspend pauses P2P resources and gates every route except state, suspend and resume
until resume. A request whose SDK call is already running finishes; one still waiting, on a model
load say, gets `503 runtime_suspended`. Both are idempotent and return the state they leave the
runtime in.

```bash
curl -sS -X POST http://localhost:11435/qvac/v1/runtime/suspend \
  -H "Authorization: Bearer $QVAC_API_KEY"
```

```json
{ "object": "runtime.state", "state": "suspended" }
```

### Errors

| HTTP | `error.code`             | When                                                                |
| ---- | ------------------------ | ------------------------------------------------------------------- |
| 403  | `admin_disabled`         | Suspend or resume on a server started without `--enable-admin`      |
| 403  | `origin_not_allowed`     | Suspend or resume from a browser origin outside the CORS allowlist  |
| 503  | `runtime_suspended`      | Any route but state, suspend and resume while not `active`          |
| 500  | `runtime_state_failed`   | The SDK could not report the lifecycle state                        |
| 500  | `runtime_query_failed`   | The SDK could not describe a loaded model                           |
| 500  | `runtime_suspend_failed` | A resource failed to pause; the runtime is suspended anyway, resume |
| 500  | `runtime_resume_failed`  | A resource failed to restore; the runtime stays suspended, retry    |

## `POST /qvac/v1/models/fit`

Ask whether models fit in the host's memory when loaded together, before loading them, backed
by the SDK's `assessModelFit()`. Nothing is downloaded or loaded: each model's weightless
registry description is fetched (tens of KB) and the engine's own fitter runs against it. The
memory each load takes is summed per memory pool and compared against the memory available in
the pool. The engine's own fits-or-not answer is reported and plays no part.

| Field                  | Type       | Required | Meaning                                                                                      |
| ---------------------- | ---------- | -------- | -------------------------------------------------------------------------------------------- |
| `models`               | `object[]` | Yes      | Up to 16 models, assessed as if loaded at the same time                                      |
| `models[].model`       | `string`   | Yes      | A `serve.models` alias, or an SDK model constant name                                        |
| `models[].modelConfig` | `object`   | No       | Config to assess with, merged over an alias's own config                                     |
| `strategy`             | `string`   | No       | `use-free-memory` measures against what is free now, `use-total-memory` against all of it    |
| `reserveBytes`         | `integer`  | No       | The memory to keep free in every pool, in bytes. A llama.cpp load keeps the same amount free |

A setting left out comes from the SDK config's `modelFit` group, then the defaults:
`use-free-memory`, with each pool keeping the smaller of 1 GiB and 10% of its memory free. On iOS the limit is always taken from the memory the app may still take.

An alias is assessed with the config it would load with. `modelConfig` is merged over it key
by key, nested objects included, so `{"ctxSize": 32768}` asks about a longer context and an
override inside `contextParams` keeps the alias's other context params. Model sources cannot be given in the request:
companion sources in `modelConfig` (every `*Src` key, such as `llmModelSrc` or `tokenizerSrc`,
and every entry of a `*Srcs` list) must name SDK model constants, so a request
never makes the server read a path or URL of its choosing.

The answer is advisory: a model that does not fit may still load and run, and one that fits may
still fail when other software takes memory first. `verdict` is `fits`, `does-not-fit` or
`unknown` for every model loaded together. `unknown` means the load would start but cannot be sized: an engine with no fitter, a
load the fitter cannot project, a model with no registry description that is not on disk, or a
device that reported no memory figure to judge against. A `modelConfig` the engine's schema
refuses is a 400. Any other load that `loadModel` would refuse fails the request.

`settings` gives the settings the answer was judged with, with `reserveBytes` only when the request
or the SDK config sets it. `pools` gives each memory pool the
verdict was judged on, with what the set takes from it, the lowest free and total figures reported
for it (a total of 0 counts as missing, and so does a free figure of 0 from a device that reports no total), `reserveBytes`, the memory it keeps free: `reserveBytes` when set, otherwise
the smaller of 1 GiB and 10% of the figure `strategy` picks, and `limitBytes`, the memory available to the models
there: that figure minus the pool's reserve, never below 0. Both are absent when that figure
is missing. Every device that shares the host's memory joins the `host` pool; a GPU with its own
memory is a pool of its own, keyed by its `id`. The set does not fit when any pool needs more
than it has available. Otherwise it is `unknown` when a model has no rows or a pool has no
`limitBytes`, and it fits when neither holds. A single model's `verdict` is its own `status`.

`models` carries each entry's engine fit result, in request order: its `status`, the model's
verdict alone by the same rule over its own rows; its `engineStatus`, the engine's own answer,
reported only; one row per device the load uses (the host last), and its `stats`: the context size
and GPU layers for a llama.cpp load with a verdict, empty otherwise. An `unknown` entry carries a
`reason` saying why it has no verdict, and so does a `does-not-fit` entry, naming the pool and how
much more it needs than it has available. A row's `id`
is the PCI bus ID where the backend reports one, so the same GPU matches across engines.

`qvac sdk fit` answers the same question from the terminal, with the same answer for the same input.

```bash
curl -sS http://localhost:11435/qvac/v1/models/fit \
  -H "Content-Type: application/json" \
  -d '{"models":[{"model":"my-llm","modelConfig":{"ctxSize":8192}}]}'
```

```json
{
  "object": "model_fit",
  "verdict": "fits",
  "settings": { "strategy": "use-free-memory" },
  "pools": [
    {
      "id": "0000:00:04.0",
      "unified": false,
      "usedBytes": 1082130432,
      "freeBytes": 15230566400,
      "totalBytes": 16037969920,
      "reserveBytes": 1073741824,
      "limitBytes": 14156824576
    },
    {
      "id": "host",
      "unified": true,
      "usedBytes": 234881024,
      "freeBytes": 27416264704,
      "totalBytes": 34355544064,
      "reserveBytes": 1073741824,
      "limitBytes": 26342522880
    }
  ],
  "models": [
    {
      "model": "my-llm",
      "status": "fits",
      "engineStatus": "fits",
      "devices": [
        {
          "id": "0000:00:04.0",
          "name": "Vulkan0",
          "unified": false,
          "usedBytes": 1082130432,
          "freeBytes": 15230566400,
          "totalBytes": 16037969920
        },
        {
          "id": "CPU",
          "name": "CPU",
          "unified": true,
          "usedBytes": 234881024,
          "freeBytes": 27416264704,
          "totalBytes": 34355544064
        }
      ],
      "stats": { "ctxSize": 8192, "gpuLayers": 37 }
    }
  ]
}
```

### Errors

| HTTP | `error.code`           | When                                                                            |
| ---- | ---------------------- | ------------------------------------------------------------------------------- |
| 400  | `invalid_json`         | Body is not valid JSON                                                          |
| 400  | `invalid_models`       | `models` is missing or empty, or an entry is malformed                          |
| 400  | `too_many_models`      | `models` carries more than 16 entries                                           |
| 400  | `invalid_model_src`    | A companion source in `modelConfig` is not an SDK constant                      |
| 400  | `invalid_model_config` | An entry's config is one the engine's schema refuses                            |
| 400  | `invalid_request`      | The body carries an unknown field, or a setting out of range                    |
| 404  | `model_not_found`      | An entry names neither an alias nor an SDK model constant                       |
| 500  | `model_fit_failed`     | The SDK assessment failed, or an entry is another load `loadModel` would refuse |

## `POST /qvac/v1/translate`

Translate text with an NMT model, backed by the SDK's `translate()`.

`model` names a `serve.models` alias whose endpoint category is `translation`. That alias
configures the engine and the language direction.

| Field    | Type                 | Required | Meaning                                                     |
| -------- | -------------------- | -------- | ----------------------------------------------------------- |
| `model`  | `string`             | Yes      | A `serve.models` alias with endpoint category `translation` |
| `text`   | `string \| string[]` | Yes      | One input, or an array of up to 100 for batch               |
| `stream` | `boolean`            | No       | Stream Server-Sent Events                                   |

`translations` comes back in the order the inputs were given, one entry per input. `stats` is
returned for a single input and describes that request alone. A batch does not report stats,
and neither does the first single input after a batch on the same model, whose work the engine
cannot separate from the batch's.

```json
{
  "object": "translation",
  "model": "ta-en",
  "translations": ["Hello, world."],
  "stats": { "totalTime": 41 }
}
```

Streaming a single input emits `translation.chunk` events carrying `delta` as the text is
decoded. Streaming an array emits one `translation.item` per input, carrying `index` and the
whole `text`, and these arrive together once the batch finishes. Both end with one
`translation.done` event, then `data: [DONE]`.

A client disconnect cancels the request and its result is dropped.

```bash
curl -sS http://localhost:11435/qvac/v1/translate \
  -H "Content-Type: application/json" \
  -d '{"model":"ta-en","text":"வணக்கம் உலகம்"}'
```

### Errors

| HTTP | `error.code`         | When                                          |
| ---- | -------------------- | --------------------------------------------- |
| 400  | `invalid_json`       | Body is not valid JSON                        |
| 400  | `missing_model`      | `model` is missing                            |
| 400  | `missing_text`       | `text` is missing or empty                    |
| 400  | `too_many_inputs`    | `text` carries more than 100 inputs           |
| 400  | `invalid_request`    | The body carries an unknown field             |
| 400  | `invalid_model_type` | Alias is not a `translation` model            |
| 404  | `model_not_found`    | Unknown alias                                 |
| 503  | `model_not_loaded`   | Model not loaded and lazy loading is disabled |

### Configuring a translation model

```json
{
  "serve": {
    "models": {
      "ta-en": {
        "model": "BERGAMOT_TA_EN",
        "config": { "engine": "Bergamot", "from": "ta", "to": "en" }
      }
    }
  }
}
```

## `POST /qvac/v1/ocr`

Read the text in an image with an OCR model, backed by the SDK's `ocr()`.

`model` names a `serve.models` alias whose endpoint category is `ocr`. That alias configures
the pipeline and the languages. Send the request as JSON or `multipart/form-data`.

| Field       | Type               | Required | Meaning                                                        |
| ----------- | ------------------ | -------- | -------------------------------------------------------------- |
| `model`     | `string`           | Yes      | A `serve.models` alias with endpoint category `ocr`            |
| `image`     | file, data URL, id | Yes      | A PNG, JPEG or BMP, in any [binary input](#binary-inputs) form |
| `paragraph` | `boolean`          | No       | Merge nearby lines into paragraph blocks. Default `false`      |
| `stream`    | `boolean`          | No       | Stream Server-Sent Events                                      |

Multipart flags are sent as the text `true` or `false`.

`blocks` lists the recognised text in reading order. `bbox` is `[xMin, yMin, xMax, yMax]` in
image pixels; `bbox` and `confidence` are present when the engine reports them.

```json
{
  "object": "ocr",
  "model": "ocr-en",
  "blocks": [{ "text": "Type to enter text", "bbox": [405, 393, 688, 433], "confidence": 0.98 }],
  "stats": { "detectionTime": 210, "recognitionTime": 95, "totalTime": 312 }
}
```

Streaming emits `ocr.chunk` events carrying `blocks` as the engine returns them, then one
`ocr.done` event with `stats`, then `data: [DONE]`. The engine currently returns all of an
image's blocks at once, so expect a single `ocr.chunk`. An error before it, such as an image the
engine cannot decode, returns JSON as usual; a failure after it arrives as a final
`{ "error": ... }` event.

OCR cannot be cancelled: a client disconnect drops the result, but the image is still read to
the end.

```bash
curl -sS http://localhost:11435/qvac/v1/ocr \
  -F model=ocr-en \
  -F image=@receipt.png
```

### Errors

The [binary input](#binary-inputs) errors apply to `image`, plus:

| HTTP | `error.code`               | When                                             |
| ---- | -------------------------- | ------------------------------------------------ |
| 400  | `invalid_json`             | Body is not valid JSON                           |
| 400  | `invalid_multipart`        | Multipart body could not be parsed               |
| 400  | `missing_model`            | `model` is missing                               |
| 400  | `missing_image`            | `image` is missing or empty                      |
| 400  | `unsupported_image_format` | `image` is not a PNG, JPEG or BMP, or is corrupt |
| 400  | `invalid_request`          | Unknown field, or a flag that is not boolean     |
| 400  | `invalid_model_type`       | Alias is not an `ocr` model                      |
| 404  | `model_not_found`          | Unknown alias                                    |
| 413  | `request_too_large`        | Upload over 100 MB                               |
| 503  | `model_not_loaded`         | Model not loaded and lazy loading is disabled    |

### Configuring an OCR model

```json
{
  "serve": {
    "models": {
      "ocr-en": {
        "model": "OCR_LATIN",
        "config": { "langList": ["en"] }
      }
    }
  }
}
```

The detector model is derived from the recognizer; set `config.detectorModelSrc` to override
it. `OCR_DOCTR_RECOGNIZER` selects the language-agnostic DocTR pipeline.

## `POST /qvac/v1/classifications`

Classify an image with a classification model, backed by the SDK's `classify()`.

`model` names a `serve.models` alias whose endpoint category is `classification`. Send the
request as JSON or `multipart/form-data`.

| Field   | Type               | Required | Meaning                                                        |
| ------- | ------------------ | -------- | -------------------------------------------------------------- |
| `model` | `string`           | Yes      | A `serve.models` alias with endpoint category `classification` |
| `image` | file, data URL, id | Yes      | A PNG or JPEG, in any [binary input](#binary-inputs) form      |
| `top_k` | `integer`          | No       | Return only the K most likely labels. Default: every label     |

`results` ranks the labels by `confidence`, highest first.

```json
{
  "object": "classification",
  "model": "classifier",
  "results": [
    { "label": "food", "confidence": 0.93 },
    { "label": "other", "confidence": 0.05 },
    { "label": "report", "confidence": 0.02 }
  ]
}
```

Classification cannot be cancelled: a client disconnect drops the result, but the image is
still classified.

```bash
curl -sS http://localhost:11435/qvac/v1/classifications \
  -F model=classifier \
  -F image=@photo.jpg \
  -F top_k=1
```

### Errors

The [binary input](#binary-inputs) errors apply to `image`, plus:

| HTTP | `error.code`               | When                                          |
| ---- | -------------------------- | --------------------------------------------- |
| 400  | `invalid_json`             | Body is not valid JSON                        |
| 400  | `invalid_multipart`        | Multipart body could not be parsed            |
| 400  | `missing_model`            | `model` is missing                            |
| 400  | `missing_image`            | `image` is missing or empty                   |
| 400  | `unsupported_image_format` | `image` is not a PNG or JPEG, or is corrupt   |
| 400  | `invalid_request`          | Unknown field, or `top_k` not a positive int  |
| 400  | `invalid_model_type`       | Alias is not a `classification` model         |
| 404  | `model_not_found`          | Unknown alias                                 |
| 413  | `request_too_large`        | Upload over 100 MB                            |
| 503  | `model_not_loaded`         | Model not loaded and lazy loading is disabled |

### Configuring a classification model

```json
{
  "serve": {
    "models": {
      "classifier": { "model": "MOBILENETV3_3CLASS_V3_FP16" }
    }
  }
}
```

`MOBILENETV3_3CLASS_V3_FP16` is a MobileNetV3-Small whose labels are `food`, `report` and
`other`. To use your own GGUF classifier, set `type` to `ggml-classification` and `src` to its
path; its labels come from the GGUF metadata.

## `GET /qvac/v1/registry/models`

Browse and search the live QVAC model registry, backed by the SDK's `modelRegistrySearch()`.
Read-only: nothing is downloaded or loaded.

Filter with query params (all optional, combined with AND); with none, every entry is listed.

| Param          | Meaning                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `search`       | Case-insensitive substring match on name, registry path, addon or engine |
| `addon`        | Addon / capability category: `llm`, `whisper`, `embeddings`, `ocr`, …    |
| `engine`       | Inference engine, e.g. `llamacpp-completion`                             |
| `quantization` | e.g. `q4`                                                                |
| `limit`        | Page size; omit for no limit (returns all matching entries)              |
| `offset`       | Rows to skip (default 0)                                                 |

Entries are registry models, not `serve.models` aliases. To call one, add an alias whose `src`
is `registry://<registrySource>/<registryPath>`.

The first request after start-up, or after 30 seconds without a registry request, connects to the registry over P2P and can take several seconds.
The server keeps its own registry store, so it never waits on another QVAC process. Disconnecting
cancels the request.

```bash
curl -sS "http://localhost:11435/qvac/v1/registry/models?addon=llm&search=qwen3&limit=1"
```

```json
{
  "object": "list",
  "data": [
    {
      "name": "Qwen3-0.6B-Q4_0",
      "registryPath": "unsloth/Qwen3-0.6B-GGUF/blob/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf",
      "registrySource": "hf",
      "modelId": "Qwen3-0.6B-Q4_0.gguf",
      "addon": "llm",
      "engine": "llamacpp-completion",
      "quantization": "q4",
      "params": "600M",
      "expectedSize": 382156480,
      "sha256Checksum": "33bcc57074ec7b6eada5a90651ee546ec0c2b271002c22baf9f1b2dd1e8f75cb",
      "blobCoreKey": "4035e66388340ff7c1f291e7c0101855f5d0b2c7085f3ff62213573a2cd5dd17",
      "blobBlockOffset": 380426,
      "blobBlockLength": 5832,
      "blobByteOffset": 24929383097
    }
  ],
  "has_more": true
}
```

### Errors

| HTTP | `error.code`            | When                                         |
| ---- | ----------------------- | -------------------------------------------- |
| 400  | `invalid_addon`         | `addon` is not a registry addon              |
| 400  | `invalid_limit`         | `limit` is not a positive integer            |
| 400  | `invalid_offset`        | `offset` is not a non-negative integer       |
| 502  | `registry_query_failed` | The registry could not be reached or queried |
| 503  | `registry_busy`         | Deprecated; no longer returned               |

## `GET /qvac/v1/registry/models/lookup`

Fetch one registry entry by the `registrySource` and `registryPath` a list row carries. Same
shape as a list row. Both params are required.

```bash
curl -sS -G http://localhost:11435/qvac/v1/registry/models/lookup \
  --data-urlencode registrySource=hf \
  --data-urlencode registryPath=unsloth/Qwen3-0.6B-GGUF/blob/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf
```

### Errors

| HTTP | `error.code`              | When                                         |
| ---- | ------------------------- | -------------------------------------------- |
| 400  | `invalid_registry_source` | `registrySource` is missing or empty         |
| 400  | `invalid_registry_path`   | `registryPath` is missing or empty           |
| 404  | `model_not_found`         | No registry entry has this source and path   |
| 502  | `registry_query_failed`   | The registry could not be reached or queried |
| 503  | `registry_busy`           | Deprecated; no longer returned               |

## Music: `/qvac/v1/audio/*`

Generate, edit and describe music with an `audiogen` model, backed by the SDK's `audioGen()`,
`audioEdit()` and `audioUnderstand()`. Request fields mirror those functions' arguments, with
`model` naming the alias and each audio input in any [binary input](#binary-inputs) form.
Editing and understanding need an ACE-Step model.

Generations and edits run as async jobs, like `/v1/videos`: `POST` returns the job at once with
`status: queued`, and the client polls it, then fetches the audio. Understanding answers in one
response.

Send JSON or `multipart/form-data`. In a multipart body, numbers and flags are text parts
(`seed=42`, `simpleMode=true`), and `operations` and `audioCodes` are JSON text. Audio inputs take
any format the SDK audio decoder reads (WAV, MP3, FLAC, ...); give the upload a file name or
declare its type so the decoder can pick it.

Ranges and combinations (a `cover-nofsq` task needs `sourceAudio`, `duration` excludes
`maxFrames`, ...) are checked by the SDK and come back as `400 invalid_request` naming the rule.

### `POST /qvac/v1/audio/generations`

| Field                                | Type               | Required | Meaning                                                     |
| ------------------------------------ | ------------------ | -------- | ----------------------------------------------------------- |
| `model`                              | `string`           | Yes      | A `serve.models` alias with endpoint category `audiogen`    |
| `caption`                            | `string`           | Yes      | What to generate                                            |
| `lyrics`                             | `string`           | No       | Lyrics, or `[Instrumental]`                                 |
| `duration`                           | `number`           | No       | Approximate length in seconds                               |
| `seed`                               | `integer`          | No       | RNG seed; the seed used is in `stats.metadata.seed`         |
| `taskType`                           | `string`           | No       | `text2music` (default), `cover-nofsq` or `lego`             |
| `sourceAudio`                        | file, data URL, id | No       | Recording to re-render, for `cover-nofsq` and `lego`        |
| `referenceAudio`                     | file, data URL, id | No       | Timbre reference                                            |
| `audioCodes`                         | `integer[]`        | No       | Semantic codes to synthesize, e.g. from an understanding    |
| `simpleMode`, `rewriteQuery`         | `boolean`          | No       | Let the LM write or rewrite the request                     |
| `generateLrc`, `computeQualityScore` | `boolean`          | No       | Add `stats.lrc` / `stats.lyricsScore`, `stats.qualityScore` |

The other `audioGen()` fields (`bpm`, `keyScale`, `timeSignature`, `vocalLanguage`, `track`,
`maxFrames`, `inferenceSteps`, `shift`, `cfgScale`, the `lm*` and `dcw*` controls, ...) are
accepted under the same names.

```bash
curl -sS http://localhost:11435/qvac/v1/audio/generations \
  -H 'Content-Type: application/json' \
  -d '{ "model": "music", "caption": "calm lofi piano", "lyrics": "[Instrumental]", "duration": 30 }'
```

```json
{
  "id": "audiogen_6f1c...",
  "object": "audio.generation",
  "model": "music",
  "status": "queued",
  "progress": 0,
  "stage": null,
  "created_at": 1761500000,
  "completed_at": null,
  "error": null,
  "stats": null
}
```

### `POST /qvac/v1/audio/edits`

Runs an ordered pipeline of `flow-edit` and `repaint` operations over `sourceAudio`.

| Field            | Type               | Required | Meaning                                                                             |
| ---------------- | ------------------ | -------- | ----------------------------------------------------------------------------------- |
| `model`          | `string`           | Yes      | An ACE-Step `audiogen` alias                                                        |
| `sourceAudio`    | file, data URL, id | Yes      | The recording to edit                                                               |
| `operations`     | `object[]`         | Yes      | `flow-edit` (`from`, `to` prompts) or `repaint` (`caption`, `start`, `end` seconds) |
| `referenceAudio` | file, data URL, id | No       | Timbre reference for every operation                                                |
| `seed`           | `integer`          | No       | Seeds the first operation; each next one uses `seed + index`                        |

`bpm`, `keyScale`, `timeSignature`, `vocalLanguage`, `inferenceSteps`, `shift` and the `dcw*`
controls apply to every operation.

Known limitation: the SDK decodes an encoded source to mono, and a loud stereo source can mix
above full scale; the job then fails with `audio_edit_failed` (`sourceAudio must contain samples
in [-1, 1]`). Lowering the source's gain avoids it.

```bash
curl -sS http://localhost:11435/qvac/v1/audio/edits \
  -F model=music \
  -F sourceAudio=@song.wav \
  -F 'operations=[{"type":"repaint","caption":"analog synth solo","start":10,"end":20}]'
```

### Jobs

The same routes serve both job kinds, under `/qvac/v1/audio/generations` and
`/qvac/v1/audio/edits`:

| Method   | Path            | Returns                                         |
| -------- | --------------- | ----------------------------------------------- |
| `GET`    | `/`             | Jobs, newest first; `limit`, `order`, `after`   |
| `GET`    | `/{id}`         | The job                                         |
| `GET`    | `/{id}/content` | The audio                                       |
| `DELETE` | `/{id}`         | Deletes the job, cancelling it if still running |

`status` moves `queued` → `in_progress` → `completed` or `failed`. `progress` (0–100) is the
progress of the engine stage named in `stage`, and restarts at each stage (an ACE-Step generation
runs `lm`, then the longer DiT and VAE stages); it reads 100 once the job completes. Once completed,
`stats` carries the SDK's run stats; for ACE-Step that includes `metadata`, what was rendered
after the LM filled in unset fields, and `lrc`, `lyricsScore` and `qualityScore` when requested.
A failed job carries `error.code` `audio_generation_failed` or `audio_edit_failed`.

`/content` returns 16-bit PCM WAV at the engine's rate (48 kHz stereo for ACE-Step).
`?format=mp3|flac|opus|aac` encodes it with the system `ffmpeg`.

The job store is in memory: ids and audio are lost on restart, at most 256 jobs of each kind are
kept, and the audio expires with the server's file store (1 hour).

### `POST /qvac/v1/audio/understandings`

Describes a recording: a caption, BPM, key, time signature, language and the recovered semantic
codes, which a generation takes back as `audioCodes`. A client disconnect cancels it.

| Field                               | Type               | Required | Meaning                         |
| ----------------------------------- | ------------------ | -------- | ------------------------------- |
| `model`                             | `string`           | Yes      | An ACE-Step `audiogen` alias    |
| `sourceAudio`                       | file, data URL, id | Yes      | The recording to describe       |
| `seed`                              | `integer`          | No       | Seeds the LM decode             |
| `vocalLanguage`                     | `string`           | No       | Language forced into the result |
| `lmTemperature`, `lmTopP`, `lmTopK` | `number`           | No       | LM sampling                     |

```json
{
  "object": "audio.understanding",
  "model": "music",
  "description": {
    "caption": "A calm lo-fi piano piece with soft keys.",
    "bpm": 72,
    "duration": 30,
    "keyScale": "A minor",
    "timeSignature": "4/4",
    "vocalLanguage": "unknown",
    "audioCodes": [8123, 1022, 517],
    "seed": 1
  },
  "stats": { "totalTimeMs": 5200 }
}
```

### Errors

The [binary input](#binary-inputs) errors apply to `sourceAudio` and `referenceAudio`, plus:

| HTTP | `error.code`                 | When                                                        |
| ---- | ---------------------------- | ----------------------------------------------------------- |
| 400  | `invalid_json`               | Body is not valid JSON                                      |
| 400  | `invalid_multipart`          | Multipart body could not be parsed                          |
| 400  | `missing_model`              | `model` is missing                                          |
| 400  | `missing_caption`            | Generation without a `caption`                              |
| 400  | `missing_source_audio`       | Edit or understanding without `sourceAudio`                 |
| 400  | `invalid_operations`         | `operations` is missing, empty or malformed                 |
| 400  | `invalid_limit`              | Job list `limit` is not a positive integer                  |
| 400  | `invalid_order`              | Job list `order` is not `asc` or `desc`                     |
| 400  | `invalid_request`            | Unknown field, wrong type, or a combination the SDK refuses |
| 400  | `invalid_model_type`         | Alias is not an `audiogen` model                            |
| 404  | `model_not_found`            | Unknown alias                                               |
| 404  | `audio_job_not_found`        | No job with that id                                         |
| 409  | `audio_job_not_ready`        | `/content` before the job completed; see `Retry-After`      |
| 409  | `audio_job_failed`           | `/content` of a failed job                                  |
| 410  | `audio_expired`              | The audio has left the file store                           |
| 413  | `request_too_large`          | Upload over 100 MB                                          |
| 502  | `audio_understanding_failed` | The engine failed to describe the recording                 |
| 502  | `transcode_failed`           | ffmpeg failed; `format=wav` still works                     |
| 503  | `transcode_unavailable`      | An encoded `format` without ffmpeg on PATH                  |
| 503  | `model_not_loaded`           | Model not loaded and lazy loading is disabled               |

### Configuring a music model

ACE-Step takes four weights. The alias's `model` is its DiT; `config` names all four:

```json
{
  "serve": {
    "models": {
      "music": {
        "model": "AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M",
        "config": {
          "textEncModelSrc": "AUDIOGEN_QWEN3_EMBEDDING_0_6B_Q8_0",
          "lmModelSrc": "AUDIOGEN_ACESTEP_5HZ_LM_0_6B_Q8_0",
          "ditModelSrc": "AUDIOGEN_ACESTEP_V15_TURBO_Q4_K_M",
          "vaeModelSrc": "AUDIOGEN_VAE_BF16",
          "useGpu": true
        }
      }
    }
  }
}
```

MiniMax-Music3 sets `"engine": "minimax"` with `lmModelSrc` and `synthModelSrc`, and serves
generations only.

## `POST /qvac/v1/images/upscale`

Upscale an image with an ESRGAN model, backed by the SDK's `upscale()`.

`model` names a `serve.models` alias whose endpoint category is `upscale`: an
`sdcpp-generation` model with `config.mode: "upscale"`. Send JSON or
`multipart/form-data`; `image` takes any of the [binary input](#binary-inputs) forms.

| Field     | Type         | Required | Meaning                                                                            |
| --------- | ------------ | -------- | ---------------------------------------------------------------------------------- |
| `model`   | `string`     | Yes      | A `serve.models` alias with endpoint category `upscale`                            |
| `image`   | binary input | Yes      | The PNG or JPEG to upscale                                                         |
| `repeats` | `integer`    | No       | Passes to run, 1 to 4 (default 1); each multiplies both sides by the model's scale |

The response has the `/v1/images` shape, with one PNG:

```json
{
  "created": 1767225600,
  "output_format": "png",
  "size": "2048x2048",
  "data": [{ "b64_json": "iVBORw0KGgo..." }]
}
```

Upscaling cannot be cancelled: a client disconnect drops the result, but the
image is still upscaled to the end.

```bash
curl -sS http://localhost:11435/qvac/v1/images/upscale \
  -F model=upscaler -F image=@photo.png -F repeats=1
```

### Errors

| HTTP | `error.code`               | When                                                                                |
| ---- | -------------------------- | ----------------------------------------------------------------------------------- |
| 400  | `invalid_json`             | Body is not valid JSON                                                              |
| 400  | `missing_model`            | `model` is missing                                                                  |
| 400  | `missing_image`            | `image` is missing                                                                  |
| 400  | `unsupported_image_format` | `image` is not a PNG or JPEG                                                        |
| 400  | `invalid_image`            | `image` has a PNG or JPEG header but cannot be decoded                              |
| 400  | `image_too_large`          | `image`, or its upscaled output, is over the 16,384-pixel edge or pixel-count limit |
| 400  | `invalid_repeats`          | `repeats` is not an integer from 1 to 4                                             |
| 400  | `invalid_request`          | The body carries an unknown field                                                   |
| 400  | `invalid_model_type`       | Alias is not an `upscale` model                                                     |
| 404  | `model_not_found`          | Unknown alias                                                                       |
| 503  | `model_not_loaded`         | Model not loaded and lazy loading is disabled                                       |

`image` can also fail with the [binary input](#binary-inputs) codes.

### Configuring an upscale model

```json
{
  "serve": {
    "models": {
      "upscaler": {
        "model": "REALESRGAN_X4PLUS",
        "config": { "mode": "upscale", "upscaler": { "tileSize": 128 } }
      }
    }
  }
}
```

## World: `/qvac/v1/world/scenes` (experimental)

> **Experimental.** The request and response shapes may change in a minor release.

Walk an interactive world with an ABot-World model, backed by the SDK's `worldCreateScene()`
and `worldStep()`. `model` names a `serve.models` alias whose endpoint category is `world`: an
`sdcpp-generation` model with `config.mode: "world"`.

A model holds one live scene. Creating a scene replaces the model's previous one and restarts
the walk, so the older scene id answers `409 scene_replaced`. A model reload drops its scene
too. Aliases with the same `type`, `src` and `config` share one model, and so one scene.
Scene ids are kept in memory and are lost on restart.

### `POST /qvac/v1/world/scenes`

Create a scene from a prompt and a first frame. Send JSON or `multipart/form-data`; `image`
takes any of the [binary input](#binary-inputs) forms.

| Field        | Type         | Required | Meaning                                                                    |
| ------------ | ------------ | -------- | -------------------------------------------------------------------------- |
| `model`      | `string`     | Yes      | A `serve.models` alias with endpoint category `world`                      |
| `prompt`     | `string`     | Yes      | Scene prompt, encoded verbatim                                             |
| `image`      | binary input | Yes      | First frame, PNG or JPEG up to 3 MB, cover-scaled and cropped to the scene |
| `width`      | `integer`    | No       | Multiple of 32 up to 4096 (default 832); `width` x `height` ≤ 1920x1088    |
| `height`     | `integer`    | No       | Multiple of 32 up to 4096 (default 480)                                    |
| `returnPack` | `boolean`    | No       | Return the 10+ MB scene pack base64 in `pack`                              |

It answers `201`:

```json
{
  "id": "scene_3f1c...",
  "object": "world.scene",
  "created": 1767225600,
  "model": "abot-world",
  "status": "active",
  "width": 832,
  "height": 480,
  "scene_create_ms": 5400
}
```

Scene creation cannot be cancelled: a client disconnect drops the response, but the scene is
still created and replaces the previous one.

### `GET /qvac/v1/world/scenes/{id}`

The scene, with `status` `active` or `replaced`.

### `POST /qvac/v1/world/scenes/{id}/steps`

Generate the next block of frames.

| Field    | Type       | Required | Meaning                                                              |
| -------- | ---------- | -------- | -------------------------------------------------------------------- |
| `keys`   | `string[]` | No       | Keys held for the block: `W` `A` `S` `D` move, `I` `J` `K` `L` steer |
| `stream` | `boolean`  | No       | Send each frame as a server-sent event as it is decoded              |

A block is 9 frames after the model loads and 12 after that at the default
`world.numFramePerBlock`. Frames are PNG, or JPEG when the model sets
`world.frameJpegQuality`. One block runs at a time per model; send the next step after the
previous one returns. A failed or cancelled block ends the walk: the next step
restarts it from the scene's first frame.

```json
{
  "object": "world.step",
  "scene_id": "scene_3f1c...",
  "output_format": "jpeg",
  "data": [{ "b64_json": "/9j/4AAQ..." }],
  "stats": { "step_ms": 1800, "total_steps": 1, "total_frames": 9, "width": 832, "height": 480 }
}
```

With `stream: true` the response is server-sent events: one `world.step.frame` event per frame
(`index`, `output_format`, `b64_json`), then `world.step.completed` with `frames` and `stats`,
then `[DONE]`. A block that fails after its first frame ends the stream with an `error`
event and no `[DONE]`. A client disconnect cancels the block.

```bash
curl -sS http://localhost:11435/qvac/v1/world/scenes \
  -F model=abot-world -F prompt='| unknown | A forest path' -F image=@first-frame.jpg
curl -sS http://localhost:11435/qvac/v1/world/scenes/scene_3f1c.../steps \
  -H 'Content-Type: application/json' -d '{"keys":["W"]}'
```

### Errors

| HTTP | `error.code`                 | When                                                                                  |
| ---- | ---------------------------- | ------------------------------------------------------------------------------------- |
| 400  | `invalid_json`               | Body is not valid JSON                                                                |
| 400  | `missing_model`              | `model` is missing                                                                    |
| 400  | `missing_prompt`             | `prompt` is missing or empty                                                          |
| 400  | `missing_image`              | `image` is missing                                                                    |
| 400  | `unsupported_image_format`   | `image` is not a PNG or JPEG                                                          |
| 400  | `image_too_large`            | `image` is over 3 MB                                                                  |
| 400  | `invalid_dimensions`         | `width` or `height` is not a multiple of 32 up to 4096, or the area is over 1920x1088 |
| 400  | `invalid_scene`              | The model refused the scene: unreadable or oversized first frame, missing encoders    |
| 400  | `invalid_keys`               | `keys` holds something other than `W A S D I J K L`                                   |
| 400  | `invalid_request`            | The body carries an unknown field                                                     |
| 400  | `invalid_model_type`         | Alias is not a `world` model                                                          |
| 404  | `model_not_found`            | Unknown alias                                                                         |
| 404  | `scene_not_found`            | Unknown scene id                                                                      |
| 409  | `scene_replaced`             | A newer scene was created on the model, or the model reloaded                         |
| 429  | `request_rejected_by_policy` | A scene or step is already running on the model                                       |
| 503  | `model_not_loaded`           | Model not loaded and lazy loading is disabled                                         |

`image` can also fail with the [binary input](#binary-inputs) codes.

### Configuring a world model

```json
{
  "serve": {
    "models": {
      "abot-world": {
        "model": "ABOT_WORLD_0_5B_Q8_0",
        "config": {
          "mode": "world",
          "taehvModelSrc": "ABOT_WORLD_0_5B_LF_TAEHV_VAE",
          "t5XxlModelSrc": "UMT5_XXL_ENC_Q8_0",
          "vaeModelSrc": "ABOT_WORLD_0_5B_LF_WAN_VAE",
          "world": { "kvCache": true, "frameJpegQuality": 85 }
        }
      }
    }
  }
}
```

## VLA: `/qvac/v1/vla/*` (experimental)

> **Experimental.** The request and response shapes may change in a minor release.

Predict robot actions with a vision-language-action model (SmolVLA, π₀.₅, GR00T, Diffusion
Policy or MolmoAct2), backed by the SDK's `vla()`, `vlaHparams()` and `vlaSetEmbodiment()`. `model` names a
`serve.models` alias whose endpoint category is `vla`.

The server does not tokenize: send the instruction already tokenized with the model's own
tokenizer (SmolVLM2 for SmolVLA, PaliGemma for π₀.₅, Qwen3-VL for GR00T, the checkpoint's own
for MolmoAct2). Diffusion Policy takes no instruction. The server does preprocess camera frames and pad the buffers, so read
the model's sizes first.

### `GET /qvac/v1/vla/models/{model}`

The model's hyperparameters, verbatim from `vlaHparams()`, and its ggml backend. Loads the
model if it is not loaded yet, so a browser `Origin` outside the CORS allowlist gets
`403 origin_not_allowed`, as on a `POST`.

```json
{
  "object": "vla.model",
  "model": "smolvla",
  "backend_name": "MTL0",
  "hparams": {
    "chunkSize": 50,
    "actionDim": 7,
    "maxActionDim": 32,
    "maxStateDim": 32,
    "tokenizerMaxLength": 48,
    "visionImageSize": 512,
    "numCameras": 2,
    "stateInputMode": "continuous",
    "imageInputMode": "pixels"
  }
}
```

### `POST /qvac/v1/vla/actions`

Predict one action chunk. JSON only.

| Field           | Type       | Required                     | Meaning                                                                                                                             |
| --------------- | ---------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `model`         | `string`   | Yes                          | A `serve.models` alias with endpoint category `vla`                                                                                 |
| `images`        | `object[]` | Yes                          | One frame per camera, `hparams.numCameras` in all (π₀.₅ and MolmoAct2: 1 to that)                                                   |
| `tokens`        | `int[]`    | Yes, except Diffusion Policy | Tokenized instruction, IDs from 0; zero-padded to `hparams.tokenizerMaxLength`, unpadded when that is 0 (GR00T, MolmoAct2)          |
| `attentionMask` | `(0\|1)[]` | No                           | One entry per token, default 1 each; π₀.₅ takes 1s then 0s; MolmoAct2 does not read it                                              |
| `state`         | `number[]` | No                           | Robot state, zero-padded to `hparams.maxStateDim`; ignored by π₀.₅ and MolmoAct2; exactly `maxStateDim` values for Diffusion Policy |
| `noise`         | `number[]` | No                           | `chunkSize * maxActionDim` values; required for GR00T, π₀.₅, Diffusion Policy and MolmoAct2, sampled for SmolVLA                    |
| `adaptiveDepth` | `boolean`  | No                           | MolmoAct2-Think only; default `true`. `false` decodes the whole depth map every run and ignores `depthCache`                        |
| `depthImage`    | `object`   | No                           | MolmoAct2-Think uses the pixels of `images[0]` by default. For a tensor, supply its RGB frame to use caching.                       |
| `depthCache`    | `object`   | No                           | MolmoAct2-Think takes `{ "image", "depthBins" }` from an earlier request on the same camera stream.                                 |

Each `images` entry is one of:

- `{ "pixels", "width", "height", "layout"? }` — base64 RGB bytes, 8 bits per channel,
  `width * height * 3` long, `hwc` (default) or `chw`. The server letterboxes and normalises
  them to `visionImageSize`, like the SDK's `vlaPreprocessImage()`. For MolmoAct2 it stretches
  them to 378x378 and cuts them into patches, like `vlaPreprocessMolmoAct2Image()`.
- `{ "tensor" }` — base64 little-endian float32 values, passed to the model unchanged: a
  `3 * size * size` CHW plane in [-1, 1], or the `imagePatchElems` patch buffer that GR00T
  or MolmoAct2 takes. GR00T accepts `tensor` only.

```json
{
  "object": "vla.actions",
  "model": "smolvla",
  "chunk_size": 50,
  "action_dim": 7,
  "actions": [[0.01, -0.12, 0.33, 0.0, 0.05, -0.02, 1.0], "..."],
  "stats": { "visionMs": 41.2, "prefillTotalMs": 63.0, "odeMs": 120.5, "totalTime": 230.1 }
}
```

`actions` holds `chunk_size` rows of `action_dim` values, in execution order. A model runs
one action request at a time; another one sent meanwhile gets 429. A client disconnect
cancels the run.

```bash
curl -sS http://localhost:11435/qvac/v1/vla/actions \
  -H 'Content-Type: application/json' \
  -d '{"model":"smolvla","images":[{"pixels":"...","width":640,"height":480},{"pixels":"...","width":640,"height":480}],"tokens":[1,4521,302,2],"state":[0.1,0.2,0.0,0.0,0.0,0.0,0.0,0.04]}'
```

### `POST /qvac/v1/vla/models/{model}/embodiment`

Switch a multi-embodiment GR00T model to another embodiment in the same GGUF, or a MolmoAct2
model to another norm tag, without a reload. `embodiment` is a tag such as `"libero_sim"`, a
`cat_id` from 0 to 31, or `{ "tag" | "catId", "numCameras"? }`. MolmoAct2 takes a tag only,
such as `"widowx_bridge"`. It answers with the new `hparams` (no `backend_name`); re-read
`numCameras` before the next action request. The switch is refused while an action request
runs on the model.

### Diffusion Policy

A Diffusion Policy alias (`hparams.architecture` is `"diffusion_policy"`) takes different
inputs:

- `images` holds one frame per obs step, camera-major and oldest first, `hparams.numCameras`
  in all. Each frame is the full image in [0, 1] with no letterbox. Send `pixels` already at
  `visionImageSize` square, which the server only scales to [0, 1] without resizing, or a
  `tensor` of `3 * size * size` CHW values in [0, 1]. `pixels` at any other size get `invalid_images`.
- `state` is exactly `hparams.maxStateDim` unnormalised values. The server does not pad it.
- `noise` is required.
- The model center-crops every frame by default. Set `config.centerCrop: false` on the alias
  to send frames you already cropped. Other VLA models fail to load with `centerCrop` set.

### MolmoAct2 and MolmoAct2-Think

A MolmoAct2 alias (`hparams.architecture` is `"molmoact2"`) loads from a local GGUF through
`src`, since the registry has no MolmoAct2 model yet. Its inputs:

- `images` holds 1 to `hparams.numCameras` frames, one per image block in the prompt. Send
  `pixels` at any size, which the server stretches to 378x378 without a letterbox, or a
  `tensor` of `imagePatchElems` values from the SDK's `vlaPreprocessMolmoAct2Image()`.
- `tokens` is the whole prompt, unpadded: one image block per camera, then the task and the
  discretised state, tokenized with the checkpoint's tokenizer. `state` is ignored.
- `noise` is required.
- `config.embodiment` picks the norm tag at load (`franka_droid` by default), and
  `POST /qvac/v1/vla/models/{model}/embodiment` switches it, by tag only.

A MolmoAct2-Think model (`hparams.depthReasoning` is `true`) decodes a depth map of
`hparams.depthCodes` cells before the actions and returns it as `depth_bins`, with
`stats.depthMs`.

The server uses the original pixels of `images[0]` as `depthImage` and converts CHW to HWC
when needed. You can omit `depthImage` for pixel input. If you send both, the dimensions
and RGB bytes must match. If `images[0]` is a `tensor`, send its original RGB frame as
`depthImage` to use caching.

When the response has `depth_cache_ready: true`, keep the first camera frame in HWC order
and the returned `depth_bins`. Send them as `depthCache` with the next request on the same
camera stream. The model decodes only the cells where the frame changed.

```json
{
  "model": "molmoact2-think",
  "images": [{ "pixels": "...", "width": 640, "height": 480 }],
  "tokens": [151644, 8948, "..."],
  "noise": [0.12, -0.4, "..."],
  "depthCache": {
    "image": { "pixels": "...", "width": 640, "height": 480 },
    "depthBins": [12, 40, "..."]
  }
}
```

Depth fields sent to any other model get `invalid_depth`.

### Errors

| HTTP | `error.code`                 | When                                                                                                                                          |
| ---- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `invalid_json`               | Body is not valid JSON                                                                                                                        |
| 400  | `missing_model`              | `model` is missing                                                                                                                            |
| 400  | `invalid_images`             | Missing, wrong camera count, or a frame of the wrong size or form for the model                                                               |
| 400  | `invalid_tokens`             | `tokens` is missing, has a negative ID, is longer than `tokenizerMaxLength`, or is sent to Diffusion Policy                                   |
| 400  | `invalid_attention_mask`     | No entry per token, a 0 before a 1 for π₀.₅, or sent to Diffusion Policy                                                                      |
| 400  | `invalid_state`              | `state` is longer than `maxStateDim`, or not exactly that long for Diffusion Policy                                                           |
| 400  | `invalid_noise`              | `noise` is missing for GR00T, π₀.₅, Diffusion Policy or MolmoAct2, or is not `chunkSize * maxActionDim` values                                |
| 400  | `invalid_depth`              | Unsupported depth fields, wrong frame size, mismatched `depthImage`, missing `depthImage` for a cached tensor, or wrong number of depth bins. |
| 400  | `invalid_vla_request`        | The model refused the inputs                                                                                                                  |
| 400  | `invalid_embodiment`         | Malformed, not in the GGUF, a `catId` for MolmoAct2, or the model is not a multi-embodiment GR00T or MolmoAct2                                |
| 400  | `invalid_request`            | The body carries an unknown field                                                                                                             |
| 400  | `invalid_model_type`         | Alias is not a `vla` model                                                                                                                    |
| 404  | `model_not_found`            | Unknown alias                                                                                                                                 |
| 429  | `request_rejected_by_policy` | Another action request or an embodiment switch is running on the model                                                                        |
| 503  | `model_not_loaded`           | Model not loaded and lazy loading is disabled                                                                                                 |

### Configuring a VLA model

```json
{
  "serve": {
    "models": {
      "smolvla": { "model": "SMOLVLA_LIBERO_VISION_Q8", "config": { "backend": ["metal"] } },
      "groot": { "model": "GROOT_MULTI_Q5_VF16", "config": { "embodiment": "libero_sim" } },
      "dp": {
        "src": "./models/diffusion-policy-umi-cup-vitl-f16.gguf",
        "type": "ggml-vla",
        "config": { "centerCrop": false }
      },
      "molmoact2-think": {
        "src": "./models/molmoact2-think-f16.gguf",
        "type": "ggml-vla",
        "config": { "embodiment": "franka_droid" }
      }
    }
  }
}
```

## BCI: `POST /qvac/v1/bci/transcriptions` (experimental)

> **Experimental.** The request and response shapes may change in a minor release.

Admin-only: the route answers `403 admin_disabled` unless the server was started with
`--enable-admin` (or `"enableAdmin": true` under `serve`). The model's native reader does
not yet check a recording's channel count against the model, so a mismatched recording can
crash the worker.

Transcribe a neural-signal recording with a BCI model, backed by the SDK's `bciTranscribe()`,
or `bciTranscribeStream()` with `stream: true`. `model` names a `serve.models` alias whose
endpoint category is `bci`. The request and response follow `/v1/audio/transcriptions`.

Send JSON or `multipart/form-data`; `file` takes any of the [binary input](#binary-inputs)
forms.

| Field              | Type         | Required | Meaning                                                                    |
| ------------------ | ------------ | -------- | -------------------------------------------------------------------------- |
| `model`            | `string`     | Yes      | A `serve.models` alias with endpoint category `bci`                        |
| `file`             | binary input | Yes      | The neural recording (layout below)                                        |
| `response_format`  | `string`     | No       | `json` (default), `text`, `verbose_json`, `srt` or `vtt`                   |
| `stream`           | `boolean`    | No       | Decode in sliding windows and send text as server-sent events              |
| `window_timesteps` | `integer`    | No       | Stream only: decode window in 20 ms timesteps (default 1500, at most 2900) |
| `hop_timesteps`    | `integer`    | No       | Stream only: window advance, below the window (default 500)                |

The recording is a little-endian `[timesteps u32, channels u32]` header followed by
`timesteps * channels` float32 samples, one timestep per 20 ms. A file with no samples or
whose length does not match its header is rejected before the model loads. Without `stream`,
the recording must fit one decode (at most 3000 timesteps); send a longer one with
`stream: true`.

`json` answers `{ "text": "not too controversial" }`. `verbose_json` adds `duration` and
`segments` (`id`, `start`, `end`, `text`, in seconds); `srt` and `vtt` are subtitle files.
`duration` is the recording's length from its header, and no segment ends after it.

With `stream: true` the response is server-sent events, one `transcript.text.delta` event per
window that found new text, then `transcript.text.done` with the deltas joined by spaces, then `[DONE]`.
A stream takes `response_format` `json` or `text` only. A failure after the first event ends
the stream with an `error` event and no `[DONE]`. A client disconnect cancels the
transcription.

```text
data: {"type":"transcript.text.delta","delta":"not too"}

data: {"type":"transcript.text.delta","delta":"controversial"}

data: {"type":"transcript.text.done","text":"not too controversial"}

data: [DONE]
```

```bash
curl -sS http://localhost:11435/qvac/v1/bci/transcriptions \
  -F model=bci -F file=@recording.bin
curl -sSN http://localhost:11435/qvac/v1/bci/transcriptions \
  -F model=bci -F stream=true -F file=@recording.bin
```

### Errors

| HTTP | `error.code`                 | When                                                                                                                                          |
| ---- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `invalid_json`               | Body is not valid JSON                                                                                                                        |
| 400  | `missing_model`              | `model` is missing                                                                                                                            |
| 400  | `missing_file`               | `file` is missing                                                                                                                             |
| 400  | `invalid_neural_data`        | Short header, zero channels or samples, a length the header does not match, or model refusal                                                  |
| 400  | `neural_data_too_large`      | `file` is over the model's input buffer, or a recording over 3000 timesteps without `stream`                                                  |
| 400  | `invalid_response_format`    | Unknown format, or a timed format with `stream`                                                                                               |
| 400  | `invalid_window`             | `window_timesteps` or `hop_timesteps` without `stream`, a window over 2900, or a hop not below the window (an omitted side takes its default) |
| 400  | `invalid_request`            | The body carries an unknown field                                                                                                             |
| 400  | `invalid_model_type`         | Alias is not a `bci` model                                                                                                                    |
| 403  | `admin_disabled`             | The server was started without `--enable-admin`                                                                                               |
| 403  | `origin_not_allowed`         | A browser request from an origin outside the CORS allowlist                                                                                   |
| 404  | `model_not_found`            | Unknown alias                                                                                                                                 |
| 429  | `request_rejected_by_policy` | More than 64 BCI requests are already waiting for the model                                                                                   |
| 503  | `model_not_loaded`           | Model not loaded and lazy loading is disabled                                                                                                 |

`file` can also fail with the [binary input](#binary-inputs) codes.

### Configuring a BCI model

```json
{
  "serve": {
    "models": {
      "bci": {
        "model": "BCI_WINDOWED",
        "config": {
          "whisperConfig": { "language": "en", "temperature": 0.0 },
          "bciConfig": { "dayIdx": 1 }
        }
      }
    }
  }
}
```

## Audio streams: `/qvac/v1/audio/*/stream` (WebSocket)

Two WebSockets stream speech in and out of a loaded model, one per direction:

- `/qvac/v1/audio/transcriptions/stream`, backed by the SDK's `transcribeStream()`
- `/qvac/v1/audio/speech/stream`, backed by the SDK's `textToSpeechStream()`

Open them with a WebSocket client; a plain `GET` answers `426 upgrade_required`. `model`
and the other options go in the query string. The upgrade takes the same bearer key and
Host checks as every other route. It also refuses a browser `Origin` outside
`--cors-origin`, since CORS does not cover WebSockets. A request refused before the upgrade
gets the usual JSON error and HTTP status.

Text frames carry JSON events named like the SSE events of `/v1/audio/speech` and
`/qvac/v1/bci/transcriptions`. Audio travels in binary frames.

Each message is at most 4 MiB, and a socket takes at most 100 MiB of input in total, the
same budget as an HTTP upload: about 54 minutes of 16 kHz `s16le` audio. Longer input needs
a new socket. A socket whose client sends nothing for 60 seconds before ending its input
is closed. Speech synthesis pauses while more than 1 MiB of audio waits to be sent, and the
socket is closed when that audio stays unread for 60 seconds.

### `/qvac/v1/audio/transcriptions/stream`

| Query    | Required | Meaning                                                             |
| -------- | -------- | ------------------------------------------------------------------- |
| `model`  | Yes      | A `serve.models` alias of a whisper or parakeet transcription model |
| `prompt` | No       | Initial prompt that guides the transcription                        |

Send audio as binary frames of raw PCM in the alias's `audioFormat` (`s16le` unless
configured), 16 kHz mono, in chunks of any size. Send `{"type":"input_audio.done"}` when it
ends. The model's VAD cuts the audio into segments, so a whisper alias needs a
`vadModelSrc`. The server sends one event per segment, then the full text, and closes with
`1000`. A whisper delta is the segment's text with the engine's own spacing, as
`transcribe()` joins it. A parakeet delta is trimmed, with a leading space when it starts a
new word and none when it continues the previous one. The deltas concatenated equal the final
`text`:

```text
→ <binary PCM> ... {"type":"input_audio.done"}
← {"type":"transcript.text.delta","delta":"Hello there."}
← {"type":"transcript.text.delta","delta":" Pun"}
← {"type":"transcript.text.delta","delta":"ctuation."}
← {"type":"transcript.text.done","text":"Hello there. Punctuation."}
```

Closing the socket early drops the rest of the transcript.

### `/qvac/v1/audio/speech/stream`

| Query             | Required | Meaning                                                           |
| ----------------- | -------- | ----------------------------------------------------------------- |
| `model`           | Yes      | A `serve.models` alias of a TTS model                             |
| `response_format` | No       | `pcm` (default) or `wav`, which adds a streaming WAV header first |
| `instructions`    | No       | CosyVoice3 only: natural-language voice control                   |

Send text in as many `input_text.delta` events as you like, then `input_text.done`.
Before the first audio the server announces the format. Audio follows as binary frames of
s16le mono PCM, then `speech.audio.done`, and a `1000` close. MOSS-SoundEffect and
MOSS-Speech are batch-only; use `POST /v1/audio/speech` for them.

An open socket holds its model until the input ends, so other requests on the same alias
wait behind it; a quiet socket holds it until `input_timeout` (60 s).

`instructions` works as on `POST /v1/audio/speech`: a CosyVoice3 alias gets it as the
engine's per-request `instruct` control unless the alias configures `instruct`, `emotion` or
a non-moderate `pace` of its own. Otherwise it is logged and ignored.

```text
→ {"type":"input_text.delta","delta":"Hello "}
→ {"type":"input_text.delta","delta":"there."}
→ {"type":"input_text.done"}
← {"type":"speech.audio.format","sample_rate":44100,"channels":1,"bits_per_sample":16}
← <binary PCM> ...
← {"type":"speech.audio.done","usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}
```

Closing the socket early cancels the synthesis.

```js
const ws = new WebSocket('ws://localhost:11435/qvac/v1/audio/speech/stream?model=tts')
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello from QVAC.' }))
  ws.send(JSON.stringify({ type: 'input_text.done' }))
}
ws.onmessage = (e) => (typeof e.data === 'string' ? console.log(e.data) : play(e.data))
```

Browsers cannot set an `Authorization` header on a WebSocket, so a server started with
`--api-key` takes these sockets from non-browser clients only.

### Errors

Before the upgrade:

| HTTP | `error.code`              | When                                                        |
| ---- | ------------------------- | ----------------------------------------------------------- |
| 400  | `missing_model`           | `model` is missing                                          |
| 400  | `invalid_request`         | The query carries an unknown parameter                      |
| 400  | `invalid_response_format` | Speech: `response_format` is not `pcm` or `wav`             |
| 400  | `invalid_model_type`      | The alias is not a model of this endpoint                   |
| 400  | `streaming_unsupported`   | The alias's engine has no streaming session                 |
| 401  | `invalid_api_key`         | The bearer key is missing or wrong                          |
| 403  | `host_not_allowed`        | The Host header is outside the allowlist                    |
| 403  | `origin_not_allowed`      | A browser upgrade from an origin outside the CORS allowlist |
| 404  | `model_not_found`         | Unknown alias                                               |
| 426  | `upgrade_required`        | A plain HTTP request, not a WebSocket upgrade               |
| 503  | `runtime_suspended`       | The runtime is not active                                   |
| 503  | `model_not_loaded`        | Model not loaded and lazy loading is disabled               |
| 503  | `model_load_failed`       | The model failed to load                                    |
| 503  | `model_load_timeout`      | The model did not load in time                              |

After the upgrade, a failure sends `{"type":"error","error":{"message","type","code"}}` and
closes the socket:

| Close  | `error.code`                                      | When                                            |
| ------ | ------------------------------------------------- | ----------------------------------------------- |
| `1008` | `invalid_event`                                   | A frame the endpoint does not take              |
| `1008` | `input_timeout`                                   | No frame for 60 s before the input ended        |
| `1008` | `output_timeout`                                  | Speech: over 1 MiB of audio unread for 60 s     |
| `1009` | `input_too_large`                                 | The socket's input passed 100 MiB               |
| `1009` | none, no `error` event                            | A single message over 4 MiB                     |
| `1011` | `speech_empty`                                    | Speech: the run produced no audio               |
| `1011` | `internal_error`                                  | The model failed                                |
| `1013` | `runtime_suspended`, `request_rejected_by_policy` | The runtime was suspended, or the queue is full |

An open socket keeps running through a suspend, like any request whose SDK call has started.

## Plugins: `POST /qvac/v1/plugins/:name/invoke`

Call a handler of a custom plugin, backed by the SDK's `invokePlugin()`, or
`invokePluginStream()` with `stream: true`. It runs whatever the plugin does, so it is
**admin-only**: it answers `403 admin_disabled` unless the server was started with
`--enable-admin`, and refuses browser origins outside the CORS allowlist like the
[runtime routes](#runtime-qvacv1runtime).

The plugin must be registered in the worker that serve runs. List it under `plugins` in
`qvac.config.*` and run `qvac sdk bundle`, which writes `qvac/worker.entry.mjs`; serve uses
that entry when started from the project directory, or the file `QVAC_WORKER_PATH` names.
Then give the plugin an alias whose `type` is its model type:

```json
{
  "serve": {
    "models": {
      "echo": { "src": "./models/echo.bin", "type": "echo-plugin" }
    }
  }
}
```

`:name` is that model type. Built-in plugins answer `400 builtin_plugin`: use their own
endpoints.

| Field     | Type      | Required | Meaning                                                      |
| --------- | --------- | -------- | ------------------------------------------------------------ |
| `model`   | `string`  | Yes      | A `serve.models` alias whose `type` is `:name`               |
| `handler` | `string`  | Yes      | The plugin handler to call                                   |
| `params`  | any JSON  | No       | Passed to the handler as-is; the plugin validates it (`{}`)  |
| `stream`  | `boolean` | No       | Call a streaming handler and answer with SSE (default false) |

```bash
curl -sS http://localhost:11435/qvac/v1/plugins/echo-plugin/invoke \
  -H "Authorization: Bearer $QVAC_API_KEY" -H "Content-Type: application/json" \
  -d '{"model": "echo", "handler": "echo", "params": {"text": "hi"}}'
```

```json
{ "object": "plugin.invocation", "model": "echo", "handler": "echo", "result": { "text": "hi" } }
```

With `stream: true`, a streaming handler answers with Server-Sent Events: a
`plugin.invocation.chunk` per result, one `plugin.invocation.done`, then `data: [DONE]`.

```text
data: {"object":"plugin.invocation.chunk","model":"echo","handler":"count","index":0,"result":{"n":1}}

data: {"object":"plugin.invocation.done","model":"echo","handler":"count"}

data: [DONE]
```

Plugin calls cannot be cancelled: a client disconnect stops the stream, but the handler runs
to the end.

### Errors

| HTTP | `error.code`              | When                                                         |
| ---- | ------------------------- | ------------------------------------------------------------ |
| 400  | `missing_model`           | `model` is missing                                           |
| 400  | `missing_handler`         | `handler` is missing                                         |
| 400  | `builtin_plugin`          | `:name` is a built-in model type                             |
| 400  | `invalid_model_type`      | The alias's `type` is not `:name`                            |
| 400  | `invalid_plugin_params`   | The plugin rejected `params`                                 |
| 400  | `handler_type_mismatch`   | `stream` does not match whether the handler streams          |
| 400  | `invalid_request`         | The body carries an unknown field                            |
| 403  | `admin_disabled`          | The server was started without `--enable-admin`              |
| 403  | `origin_not_allowed`      | A browser request from an origin outside the CORS allowlist  |
| 404  | `model_not_found`         | Unknown alias                                                |
| 404  | `handler_not_found`       | The plugin has no such handler                               |
| 502  | `plugin_response_invalid` | The handler's result failed the plugin's own response schema |
| 503  | `model_not_loaded`        | Model not loaded and lazy loading is disabled                |
| 503  | `runtime_suspended`       | The runtime is suspended                                     |

A failure mid-stream arrives as an SSE `error` frame with the same codes.
