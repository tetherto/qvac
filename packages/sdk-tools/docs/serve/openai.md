# OpenAI extension

Mount with `qvac sdk serve --openai`. The extension serves an OpenAI-compatible HTTP API so
tools and SDKs that target OpenAI can run against local QVAC models. Every route below
lives under `/v1`.

Server-wide behavior — authentication, CORS, model loading and `serve.models` — is
described in [README.md](README.md) and applies here. This page covers the routes this
extension adds and the `serve.openai` config block it reads.

Warnings for ignored OpenAI parameters report their names without their values.
Fields such as `user`, `instructions`, `suffix`, `stop`, and `reasoning` can contain
private text or metadata; these warnings do not copy that content into server logs.

## Endpoints

| Method   | Path                                     | Notes                                                                                                       |
| -------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET`    | `/v1/models`                             | Lists **all configured** models (loaded or not)                                                             |
| `GET`    | `/v1/models/{id}`                        | Model metadata                                                                                              |
| `DELETE` | `/v1/models/{id}`                        | Unload (reversible — the alias reloads on the next request)                                                 |
| `GET`    | `/v1/models/catalog`                     | **Browse** models the SDK provides, by capability (not an OpenAI route — see below)                         |
| `GET`    | `/v1/models/catalog/{id}`                | A single catalog entry                                                                                      |
| `POST`   | `/v1/chat/completions`                   | Chat                                                                                                        |
| `POST`   | `/v1/completions`                        | Legacy text completions (single + multi-prompt; blocking + SSE)                                             |
| `POST`   | `/v1/responses`                          | Responses API (blocking + SSE streaming); volatile, see below                                               |
| `GET`    | `/v1/responses/{id}`                     | Retrieve a stored response                                                                                  |
| `DELETE` | `/v1/responses/{id}`                     | Delete a stored response                                                                                    |
| `GET`    | `/v1/responses/{id}/input_items`         | Paginate the original input items                                                                           |
| `POST`   | `/v1/decisions`                          | Typed decisions with local text models. See [Decisions](#post-v1decisions).                                 |
| `POST`   | `/v1/embeddings`                         | Embeddings                                                                                                  |
| `POST`   | `/v1/audio/transcriptions`               | Speech-to-text (source language)                                                                            |
| `POST`   | `/v1/audio/translations`                 | Speech-to-text **into English** (Whisper translate task)                                                    |
| `POST`   | `/v1/audio/speech`                       | Text-to-speech (Chatterbox / Supertonic; `wav` + `pcm`, plus `mp3` / `opus` / `aac` / `flac` with `ffmpeg`) |
| `GET`    | `/v1/audio/voices`                       | List configured TTS voices                                                                                  |
| `GET`    | `/v1/audio/models`                       | List READY text-to-speech models                                                                            |
| `POST`   | `/v1/images/generations`                 | Diffusion txt2img (blocking + SSE)                                                                          |
| `POST`   | `/v1/images/edits`                       | Diffusion img2img (multipart; blocking + SSE)                                                               |
| `POST`   | `/v1/videos`                             | Async video generation — txt2vid (JSON) or img2vid (JSON with `input_reference`); returns a queued job      |
| `GET`    | `/v1/videos`                             | List video generation jobs                                                                                  |
| `GET`    | `/v1/videos/{id}`                        | Get video job status and progress                                                                           |
| `GET`    | `/v1/videos/{id}/content`                | Download rendered video (`video/mp4` or `video/avi`)                                                        |
| `DELETE` | `/v1/videos/{id}`                        | Cancel and remove a video job                                                                               |
| `POST`   | `/v1/fine_tuning/jobs`                   | Fine-tuning jobs and their `/{id}` routes, admin-only; see [below](#fine-tuning-jobs-v1fine_tuningjobs)     |
| `POST`   | `/v1/files`                              | Upload a file into the in-memory store (used by image URL responses + vector stores)                        |
| `GET`    | `/v1/files`                              | List files, including fine-tuning results                                                                   |
| `GET`    | `/v1/files/{id}`                         | File metadata                                                                                               |
| `GET`    | `/v1/files/{id}/content`                 | Stream the bytes (image `response_format=url`, fine-tuning adapters)                                        |
| `DELETE` | `/v1/files/{id}`                         | Delete a file                                                                                               |
| `GET`    | `/v1/vector_stores`                      | List vector stores                                                                                          |
| `POST`   | `/v1/vector_stores`                      | Create a vector store                                                                                       |
| `GET`    | `/v1/vector_stores/{id}`                 | Retrieve a vector store                                                                                     |
| `POST`   | `/v1/vector_stores/{id}`                 | Update a vector store                                                                                       |
| `DELETE` | `/v1/vector_stores/{id}`                 | Delete a vector store                                                                                       |
| `POST`   | `/v1/vector_stores/{id}/search`          | Semantic search over a store (needs a loaded `embedding` model)                                             |
| `POST`   | `/v1/vector_stores/{id}/files`           | Attach + embed a previously-uploaded file                                                                   |
| `GET`    | `/v1/vector_stores/{id}/files`           | List a store's files (`limit` / `order` / `after` / `before`)                                               |
| `GET`    | `/v1/vector_stores/{id}/files/{file_id}` | Retrieve one file of a store                                                                                |
| `DELETE` | `/v1/vector_stores/{id}/files/{file_id}` | Remove a file's chunks from a store                                                                         |

Other OpenAI routes may be added over time; this file is updated when they ship.

## Model listing and load state

`GET /v1/models` lists **all** configured
aliases whether or not they are currently loaded — naming any of them in a
request just works.

`DELETE /v1/models/{id}` unloads a model and frees its resources but keeps the
alias configured: the next request targeting it loads it again. There is no
separate "load" endpoint — send a normal request (or set `preload: true`).

`GET /v1/models` (and `GET /v1/models/{id}`) include a non-standard `state`
field (`idle` | `loading` | `ready` | `error`) so a client can see load state
without triggering a load. OpenAI clients ignore the extra field.

## Browse the model catalog

`GET /v1/models/catalog` is a **discovery** endpoint (a QVAC extension, not part of
OpenAI). It lists every model this server knows of — your configured models **and** the
models the SDK ships with — so you can find one by capability. It is fully in-process: no
model is loaded or downloaded by browsing.

Rows are **catalog entries**, not usable `model` objects:

```json
{
  "object": "model_catalog_entry",
  "id": "QWEN3_600M_INST_Q4",
  "source": "builtin",
  "configured": false,
  "usable": false,
  "state": "not_configured",
  "role": "chat",
  "addon": "llm",
  "engine": "llamacpp-completion",
  "quantization": "q4",
  "params": "600M",
  "size": 382156480,
  "hint": "Not in serve.models — run `qvac sdk configure` (or add it there by hand) to make it usable."
}
```

A **`not_configured`** entry is a model the SDK provides but which is **not** in
`serve.models`, so it **cannot be called** until you add it. Configured models appear with
`configured: true`, `usable: true`, and their live load `state` (`idle` / `loading` /
`ready` / `error`). Only `/v1/models` lists callable models; the catalog never implies a
row is instantly usable.

Filter with query params (all optional, combined with AND):

| Param          | Meaning                                                                       |
| -------------- | ----------------------------------------------------------------------------- |
| `search`       | Substring match on the model id/name                                          |
| `role`         | Endpoint category: `chat`, `embedding`, `transcription`, `speech`, `image`, … |
| `addon`/`type` | SDK addon: `llm`, `tts`, `whisper`, `diffusion`, …                            |
| `quantization` | e.g. `q4`, `q8_0` (case-insensitive)                                          |
| `engine`       | e.g. `llamacpp-completion`                                                    |
| `configured`   | `true` / `false`                                                              |
| `limit`        | Page size; omit for no limit (returns all matching entries)                   |
| `offset`       | Rows to skip (default 0)                                                      |

Response: `{ "object": "list", "data": [ … ], "has_more": <bool> }`.

```bash
# All chat-capable models the SDK provides
curl 'http://localhost:11435/v1/models/catalog?role=chat&limit=20'
# Search by name
curl 'http://localhost:11435/v1/models/catalog?search=qwen'
```

The catalog does not include on-disk download state. To browse the live remote model registry,
use [`GET /qvac/v1/registry/models`](default.md#get-qvacv1registrymodels) on the QVAC surface.

## Tools: deferred loading

`tools[]` entries accept `defer_loading: true` (and an optional `group`), either
on the `function` object or on the tool entry. A deferred tool is registered but
its parameter schema stays out of the prompt — the model sees its name and
description in a catalog carried by a built-in `tool_search` tool, and the
schema is loaded when the model searches for it.

```bash
curl -sS http://127.0.0.1:11435/v1/chat/completions \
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

`tool_search` never reaches the client: the server runs it, records the names it
loaded, declares those tools in the next round's tools block, and asks the model
again. The response therefore only carries tool calls you can execute. Up to
four searches run per request before the turn is answered as it stands.

Consequences worth knowing:

- The search happens inside one request. The internal `tool` message naming the
  loaded definitions is not part of the response, so a later request re-searches
  if the model needs the same tool again.
- On `stream: true`, a search round stays on the same SSE stream, so a model
  that says something before searching streams that text too.
- A turn that asks for a search _and_ calls a tool you can run is returned as it
  stands with the search dropped — the call is yours to answer, and the model
  searches again on your next request.
- `usage` counts every round the request ran, search rounds included.
- The round after a search declares the loaded definitions and includes them in
  the tool-call grammar, so the model can call the tool it just loaded.
- `tool_choice` naming a deferred tool is rejected with `400`
  `invalid_tool_choice` — its schema is not in the prompt, so the call cannot be
  forced. Name `tool_search` instead.

Tools without `defer_loading` behave exactly as before.

## KV cache sessions

`/v1/chat/completions` caches each conversation's prefix automatically, which
covers plain follow-up turns. That lookup matches on the message history and
misses once the history ends in a tool call and its results, so an agent loop
re-reads the whole prompt on every step, unless cache sharing is on.
`/v1/responses` has no automatic cache.

On a loopback bind with no API key, serve loads LLMs with
`cacheShareAcrossKeys: true` unless the model's `config` sets it. There a
keyless chat request with `tools`, and any keyless Responses request, starts
from the prompt prefix the model holds in memory, so the turn after a tool call
reuses the previous turn. That state does not survive a restart, and
conversations that alternate on one model can evict each other; name a session
for either case. If other users on the machine can reach the server, start it
with `--api-key`, which keeps sharing off for every model whose `config` does
not set `cacheShareAcrossKeys: true`.

Both endpoints accept a named cache session, which survives tool calls. Name it
with one of, in order of precedence:

1. the `X-QVAC-KV-Cache-Key` header (sent once),
2. `metadata.qvac_kv_cache_key` in the body,
3. OpenAI's `prompt_cache_key` in the body.

A key must be a nonempty string of at most 512 UTF-8 bytes; anything else
returns `400 invalid_kv_cache_key`. Keys are SHA-256 hashed before filesystem
use. Use one key per conversation and resend it with the growing history: a
cache holds one conversation, so conversations that share a key re-read their
whole prompt each time they alternate. A header or metadata key selects the same
session on both endpoints. On `/v1/chat/completions` a `prompt_cache_key` is
combined with the messages up to the first user turn, so a client that sends one
key per user, as OpenAI suggests, still gets a cache per conversation;
`prompt_cache_key: null` counts as absent. The QVAC
plugins for OpenCode and OpenClaw have the host send its session id as
`prompt_cache_key`; the pi coding agent does so only when
`PI_CACHE_RETENTION=long` is set. `usage.prompt_tokens` counts the whole prompt
and `usage.prompt_tokens_details.cached_tokens` the part the cache already held.
On a keyed request `usage.qvac_cache_tokens` reports SDK cache occupancy.
Retention is described under
[KV-cache retention](default.md#kv-cache-retention).

## Reasoning effort

`/v1/chat/completions` takes OpenAI's `reasoning_effort`: `none`, `minimal`, `low`,
`medium`, `high`, `xhigh` or `max`. Each model supports only some levels, depending on
its chat template. `none` turns reasoning off, like `reasoning_budget: false`. Leave the
field out, or send `null`, to keep the model's default. `/v1/completions` and
`/v1/responses` don't apply it.

A level the model can't use returns `400 invalid_reasoning_effort`. So does a level
sent with `reasoning_budget: false`, or `none` sent with `reasoning_budget: true`.

With `stream: true`, the model rejects a level only after the stream has started. The
response is then `200`, and the stream carries an error event before `[DONE]`:

```text
data: {"error":{"message":"...","type":"invalid_request_error","code":"invalid_reasoning_effort"}}
```

A conflict with `reasoning_budget` is caught before streaming starts, so it still
returns `400`.

## `POST /v1/completions`

Legacy (pre-chat) OpenAI text-completions endpoint, kept for compatibility with
older OpenAI clients and SDKs that have not migrated to `/v1/chat/completions`.
Backed by the same chat-category models and SDK `completion` capability as
`/v1/chat/completions` — any alias registered with an endpoint category of
`chat` in `serve.models` serves both endpoints with no extra configuration.

> **Chat-template caveat.** The prompt is wrapped as a single `{ role: 'user' }`
> chat turn before being fed to the SDK, so the model's chat template (system
> prompt, role tags) still runs on every call. Legacy clients that expect raw
> OpenAI text-completion semantics (no system prompt, no role formatting around
> the prompt) will see template-shaped output. This is a deliberate
> compatibility trade-off — QVAC has one chat-category capability, not a
> raw-completion one. Use `/v1/chat/completions` directly if you need explicit
> control over the message structure.

### Prompt input

- **String prompt** — blocking JSON or SSE streaming. Response object is
  `text_completion` with `cmpl-` ids and `choices[0].text`.
- **Single-element string array** — same as a string prompt.
- **String array of length ≥ 2** (multi-prompt) — fanned out sequentially as
  N independent completions and returned in `choices` with matching `index`.
  Blocking only; combining with `"stream": true` returns
  `400 unsupported_streaming`. Any single prompt failing aborts the whole
  request — partial results are not emitted.
- **Token-id prompts** (`number[]`, `number[][]`) and **empty / missing
  prompts** — `400 invalid_prompt`.

### Examples

```bash
# Blocking, single prompt
curl -sS http://127.0.0.1:11435/v1/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","prompt":"Say hello in one word.","max_tokens":16}'

# Streaming (single prompt only)
curl -sN http://127.0.0.1:11435/v1/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","prompt":"Say hello in one word.","stream":true}'

# Multi-prompt fan-out (blocking only; stream:true returns 400)
curl -sS http://127.0.0.1:11435/v1/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"my-llm","prompt":["Reply with alpha.","Reply with beta."],"max_tokens":8}'
```

Blocking response shape (single prompt):

```json
{
  "id": "cmpl-…",
  "object": "text_completion",
  "created": 1718000000,
  "model": "my-llm",
  "choices": [{ "text": "Hello", "index": 0, "logprobs": null, "finish_reason": "stop" }],
  "usage": { "prompt_tokens": 0, "completion_tokens": 1, "total_tokens": 1 }
}
```

### Generation parameters

Same as `/v1/chat/completions`: `temperature`, `max_tokens`,
`max_completion_tokens`, `top_p`, `seed`, `frequency_penalty`,
`presence_penalty`, `reasoning_budget`, `stop`.

`stop` takes a string or an array of up to 4 strings. Generation ends at the
first match, the match is cut from `text`, and `finish_reason` is `stop`.
Matching is case-sensitive and runs on the text the SDK returns, so a reasoning
model's `<think>` text can match when the SDK leaves it in that text. Reasoning
the SDK removes, such as GPT-OSS's, is not matched.

`logprobs: n` (0 to 5) fills `choices[].logprobs` with `tokens`,
`token_logprobs`, `top_logprobs` (the `n` most likely tokens plus the sampled
one) and `text_offset` (offsets into the completion text). They are computed
from the raw logits, before temperature or any other sampler. Without
`logprobs`, the field stays `null`. Known limits:

- A model loaded for speculative decoding or with backend sampling cannot score tokens; a request for `logprobs` on it returns `400 invalid_logprobs` with the reason.
- Content promoted from a thinking block the model never closed carries no scores.
- Scores of tool-call tokens may land on adjacent content.
- A token holding part of a multi-byte character has the replacement character as its text.
- `text_offset` can drift where the server trims text from the reply.

### Ignored parameters (warning logged)

`echo`, `best_of`, `suffix`, `logit_bias`, `stream_options`,
`user`, `response_format`, and `n` when greater than `1`. Legacy OpenAI
semantics for these (prompt echo, best-of-N sampling, suffix insertion,
multi-choice `n`) are not implemented.
`remove_thinking_from_context` is also ignored: it is no longer a parameter,
and the chat template decides how much earlier reasoning stays in the cache.

### Errors

| HTTP | `error.code`              | When                                                                           |
| ---- | ------------------------- | ------------------------------------------------------------------------------ |
| 400  | `invalid_json`            | Body is not valid JSON                                                         |
| 400  | `missing_model`           | `model` field is missing                                                       |
| 400  | `invalid_prompt`          | Prompt is missing, empty, has empty array entries, or is provided as token ids |
| 400  | `unsupported_streaming`   | Multi-prompt input combined with `"stream": true`                              |
| 400  | `invalid_model_type`      | Alias is not a `chat` model                                                    |
| 400  | `context_length_exceeded` | SDK reports that the request exceeds the model's effective context capacity    |
| 404  | `model_not_found`         | Unknown alias                                                                  |
| 503  | `model_not_loaded`        | Model not loaded and lazy loading is disabled (`serve.load.lazy: false`)       |
| 503  | `model_load_failed`       | Lazy load (cold start) of the model failed                                     |
| 503  | `model_load_timeout`      | Lazy load exceeded `serve.load.timeoutMs`                                      |
| 503  | `model_not_ready`         | Rare fallback: load reported done but the model is not READY                   |
| 500  | `internal_error`          | SDK / engine failure                                                           |

## `POST /v1/responses`

OpenAI-compatible Responses API: blocking, SSE streaming, retrieval by id,
and `previous_response_id` chaining. Backed by the same chat models registered
under `serve.models` (any alias whose endpoint category is `chat`).

> **Volatile state.** All responses are kept in process memory only — there is
> no disk or P2P persistence. Stored ids expire on server restart, after the
> per-entry TTL (1h by default), or once the LRU cap (256 entries) evicts
> them. Each response is also tagged with `X-QVAC-Stub: responses-volatile`
> and a one-line warn is logged at startup so operators know the surface is
> not durable. Pass `store: false` in the request body to skip persistence
> entirely.

Intentionally rejected with `400`: `conversation` and `background: true`.

`function` tools work normally, and so do the functions inside a `namespace`
tool: the model sees each as `<namespace>__<name>`, and its calls come back
with `name` and `namespace` split again (a malformed `namespace`, or two tools that end
up with the same name, returns `400 invalid_tools`). Built-in tools (`web_search`,
`file_search`, `code_interpreter`, …) are left out of the request and logged.
A streamed response that fails after it starts ends with `response.failed`,
whose `response.error` carries the code (e.g. `context_length_exceeded`).

`instructions` and every `system` or `developer` input item are merged, in
order, into one leading system message, so chat templates that reject a
`developer` role or a late system turn still render the tools. Chat
completions does the same with `system` and `developer` messages.

`usage.input_tokens` is the prompt size reported by the SDK, and
`total_tokens` is input plus output. Reasoning from `<think>` models is
returned in `reasoning` output items (`reasoning_text` content), never in
`output_text`. Items, function calls included, follow the order the model
produced them, buffered and streamed alike, so answer text after a later
reasoning block or call starts a new `message` item; streaming finishes each item before adding the next and sends
reasoning as `response.reasoning_text.delta` events.

### Examples

```bash
# Blocking
curl -sS http://127.0.0.1:11435/v1/responses \
  -H "Content-Type: application/json" \
  -d '{"model":"<alias>","input":"ping","store":true}'

# Streaming (SSE)
curl -sN http://127.0.0.1:11435/v1/responses \
  -H "Content-Type: application/json" \
  -d '{"model":"<alias>","input":"ping","stream":true}'

# Multi-turn via previous_response_id
curl -sS http://127.0.0.1:11435/v1/responses \
  -H "Content-Type: application/json" \
  -d '{"model":"<alias>","input":"and now?","previous_response_id":"resp_..."}'
```

## `POST /v1/decisions`

`qvac sdk serve --openai` mounts `POST /v1/decisions`, backed by SDK `decide()`
and a local decision model. The request and response follow the
[official OpenAI Decisions API reference](https://developers.openai.com/api/reference/resources/decisions/methods/create).
See the [OpenAI Decisions guide](https://developers.openai.com/api/docs/guides/decisions)
for question design and answer interpretation.

### Loaded model

Requires an alias whose endpoint category is `decision`. Register a decision
model in `serve.models` with SDK model type `llamacpp-decision`. An
embedding-only checkpoint cannot answer decision questions.

```bash
qvac sdk configure --modality decision
qvac sdk serve --openai --no-default
```

`configure` selects `LAYA_MULTILINGUAL_322M_Q8_0` and writes the following entry.
The interactive Decision capability lists models with the decision engine,
with this Laya checkpoint marked as recommended. The SDK defaults to GPU; set
`device` to `cpu` in the parameter editor
or configuration to run on CPU.

```json
{
  "serve": {
    "models": {
      "laya-multilingual-322m-q8-0": {
        "model": "LAYA_MULTILINGUAL_322M_Q8_0",
        "type": "llamacpp-decision",
        "preload": false
      }
    }
  }
}
```

The first request loads the model. Set `preload: true` or pass
`--model laya-multilingual-322m-q8-0` to load it at startup.

Choose another Laya checkpoint in interactive configuration. Named model
constants select their plugin from the canonical engine, including when added
through "Search all models". To use another decision GGUF, replace `model` with
`src` and set it to a file path or URL. The GGUF needs upstream decision
metadata (laya, openjev, lev, and others), and `src` needs the explicit `type`.
To send images, set `projectionModelSrc` in the entry's `config` to the model's
projector GGUF.

### Request

Send JSON with `model`, `input`, and `questions`:

- `model` is a configured decision model alias. Use your local alias in place of
  the hosted OpenAI model name.
- `input` is a string or an ordered array of conversation items. Messages
  support user, developer, system, and assistant roles. System messages become
  developer messages. Non-assistant messages use `input_text` parts; assistant
  messages use `output_text` or `refusal` parts. String content is also accepted.
  User messages can also carry `input_image` parts with a base64 data URL in
  `image_url`. The SDK sends every image with the whole input, so the model does
  not see which message held it.
  Function and custom tool calls and their matching outputs can be supplied as
  evidence. Each output must refer to an earlier call of the same type.
- `questions` is an array of 1 to 200 questions. Each has `instructions`, `type`,
  and an optional `name`. Names need not be unique. Answers retain request order,
  and unnamed questions return `name: null`.
- `predicate` estimates the probability that a statement holds.
- `choice` takes `choices`, an array of 2 to 255 distinct string or boolean
  `value` fields with optional `description` fields. Boolean `true` and string
  `"true"` are distinct values.
- `score` takes ordered `levels`, each with a `label` and optional `description`.
  Level values start at zero. The score is the probability-weighted level index.

### Local model limits

Images must be base64 data URLs on user messages. The server rejects remote
image URLs, file IDs, files, audio, and item references with HTTP 400 before
model loading. A model loaded without a projector that reads images rejects
image input with HTTP 400 `unsupported_input` before inference. Local models
require nonempty instructions and at least two score levels. Tool items are
evidence, and the server does not execute them.

Predicates need a model that answers with a probability. A model that answers
with a rating instead, such as a LEV model, rejects predicate questions with HTTP
400 `unsupported_question` before inference. A request the loaded model cannot
take, such as more score levels than it supports or an image over its
`imageMaxMegapixels` limit, returns HTTP 400 `invalid_question` with the model's
reason.

`safety_identifier` and `prompt_cache_key` are accepted as caller metadata and
have no effect on local inference. Prompt caching is unavailable. Non-null
`prompt_cache_options` and content `prompt_cache_breakpoint` fields are rejected.

The route returns a complete JSON response. Streaming and batching are unsupported.
Use SDK `decide()` directly for batch inputs.

### Response

`model` is the configured alias. `answers` is an array with one answer per
question. Predicate answers contain `probability`. Choice answers contain the
selected typed `choice`, `confidence`, and a `probabilities` array with each
original `value`. Score answers contain `score`, `confidence`, and a
`probabilities` array with each level's numeric `value` and original `label`.

Confidence values come from the local model and are not calibrated to OpenAI's
hosted model. The response schema includes OpenAI's `refusal` answer type, but
local decision models do not emit refusals.

`usage` contains `input_tokens`, `output_tokens`, `total_tokens`,
`input_tokens_details` with `cached_tokens` and `cache_write_tokens`, and
`output_tokens_details` with `reasoning_tokens`. Cache and reasoning counts are
zero.

A client disconnect cancels the SDK request. Each model runs one decision
request at a time, with up to 64 requests waiting in a FIFO queue. Additional
requests receive HTTP 429 with error type `rate_limit_error` and code
`request_rejected_by_policy`.

### Example

```bash
curl -sS http://127.0.0.1:11435/v1/decisions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "laya-multilingual-322m-q8-0",
    "input": "I was charged twice. Please refund.",
    "questions": [
      {
        "type": "choice",
        "name": "route",
        "instructions": "Which queue should receive this ticket?",
        "choices": [
          {"value": "billing", "description": "Payment issues"},
          {"value": "technical", "description": "Software bugs"}
        ]
      },
      {
        "type": "predicate",
        "name": "urgent",
        "instructions": "Does this require immediate human attention?"
      }
    ]
  }'
```

Use an OpenAI client that supports Decisions, or send the request directly over
HTTP with base URL `http://127.0.0.1:11435/v1` and your configured model alias.

## `POST /v1/images/generations` and `POST /v1/images/edits`

OpenAI-compatible image routes backed by the SDK's `diffusion()` primitive. The two endpoints share the same validation, response shape, and error model; `/v1/images/edits` accepts multipart `image` or `image[]` files for img2img or reference editing, plus an optional `strength`.

### Loaded model

Both routes require an alias whose **endpoint category** is `image`: a `diffusion` or `sdcpp-generation` model in its default `diffusion` mode. Register a diffusion model in `serve.models` and (typically) `preload: true`:

```json
{
  "serve": {
    "models": {
      "my-diffusion": {
        "model": "SD_V2_1_1B_Q8_0",
        "preload": true,
        "config": { "prediction": "v" }
      }
    }
  }
}
```

> **Drop-in for OpenAI image clients:** alias an OpenAI image-model name (e.g. `gpt-image-2`, `dall-e-2`) to your loaded diffusion model so client SDKs that hard-code the OpenAI name work without code change.

### Compatibility-driven hard fails

This server is intentionally **loud** about every OpenAI image-API field it cannot honor without producing the wrong bytes. Every case below is a `400` with a stable `error.code` so an agent can branch on it instead of silently shipping the wrong output to a user.

| HTTP | `error.code` | Trigger |
| ---- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------- |
| 400 | `mask_not_supported` | `/v1/images/edits` received a `mask` / `mask[]` field. The diffusion engine has no mask channel, so masked inpainting cannot be honored — it would silently re-render the entire image. Resend without `mask`. |
| 400 | `unsupported_response_format` | `response_format=url` was requested but the server is not configured with `--public-base-url` (no way to mint a downloadable URL — see below). Use `response_format=b64_json`. |
| 400 | `invalid_response_format` | Anything other than `b64_json` / `url`. |
| 400 | `unsupported_output_format` | `output_format` other than `png`. The server only emits PNG. |
| 400 | `unsupported_output_compression` | `output_compression` is set. Only meaningful with jpeg/webp, which we do not emit. |
| 400 | `unsupported_background` | `background=transparent                                                                                                                                                                                        | opaque | auto`. The server has no alpha-channel control. |
| 400 | `invalid_strength` | `/v1/images/edits` received a `strength` outside `[0, 1]` or a non-numeric value. |
| 400 | `missing_prompt` / `missing_model` / `missing_image` | Required fields absent. |
| 400 | `invalid_size` | `size` is not `"WIDTHxHEIGHT"` (multiples of 8) or `"auto"`. |
| 400 | `invalid_n` | `n` is not a positive integer. |
| 404 | `model_not_found` | Unknown alias. |
| 400 | `invalid_model_type` | Alias is not an `image` model. |
| 503 | `model_not_ready` | Model not loaded yet. |
| 500 | `image_generation_error` / `image_edit_error` | SDK / engine failure. |

The following OpenAI fields are **accepted and silently ignored** (a warning is logged) because they are advisory and would not change the bytes returned: `quality`, `style`, `moderation`, `partial_images`, `user`, `input_fidelity`.

### `response_format`: `b64_json` (default) or `url`

- **`b64_json`** (default) — `data[].b64_json` carries the inline base64 PNG. No server-side state.
- **`url`** — requires `--public-base-url <origin>` (or `serve.publicBaseUrl` in the config). The image is stored in the in-memory ephemeral files store (`purpose: "image_generation"`, `Content-Type: image/png`) and `data[].url` resolves to `${publicBaseUrl}/v1/files/{id}/content`. Each item also carries `expires_at` (Unix seconds) so clients know exactly when the URL stops working.

> **Caveat — URL mode + `--api-key`:** when bearer auth is enabled, `<img src="…">` cannot render the URL because browsers do not attach `Authorization` to image requests. Either run the server without `--api-key` for URL mode, or have the client fetch the bytes itself (`Authorization` header) and re-host them. Cleaner solutions (per-file URL tokens, presigned redirects) are tracked as follow-up.

### Streaming (`stream: true`)

Both routes support SSE streaming. The response is `text/event-stream` and emits one `image_generation.completed` event per generated image (always carrying inline `b64_json`, regardless of the requested `response_format`), then `[DONE]`.

> The SDK does not surface intermediate image bytes (only step ticks via `progressStream`), so we do not produce `image_generation.partial_image` events. This matches OpenAI's documented behavior for `partial_images: 0`.

### Ephemeral files store (used by URL responses)

Generated images live in process memory only — no disk, no P2P. Defaults: **1 h TTL**, **256 MB** total cap, **256 files** cap, oldest-first eviction. Every eviction logs a `warn` line with the reason (`ttl` / `max_files` / `max_bytes`) so operators can see when caps bite. `GET /v1/files/{id}/content` sets `Cache-Control: private, max-age=<seconds-until-eviction>` so downstream proxies cannot serve bytes the store has dropped.

### Examples

**`b64_json` (default), text-to-image:**

```bash
curl -sS http://127.0.0.1:11435/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-diffusion",
    "prompt": "a watercolor cat at golden hour",
    "size": "1024x1024",
    "n": 1
  }'
```

```json
{
  "created": 1718000000,
  "output_format": "png",
  "size": "1024x1024",
  "data": [{ "b64_json": "iVBORw0KGgoAAAANSUhEUgAA..." }]
}
```

**`url` mode (server started with `--public-base-url`):**

```bash
qvac sdk serve --openai --public-base-url "https://api.example.com"
```

```bash
curl -sS https://api.example.com/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-diffusion",
    "prompt": "a watercolor cat",
    "response_format": "url"
  }'
```

```json
{
  "created": 1718000000,
  "output_format": "png",
  "data": [
    {
      "url": "https://api.example.com/v1/files/file-abcd…/content",
      "expires_at": 1718003600
    }
  ]
}
```

**`/v1/images/edits` (img2img, multipart):**

```bash
curl -sS http://127.0.0.1:11435/v1/images/edits \
  -F "image=@input.png" \
  -F "model=my-diffusion" \
  -F "prompt=oil painting style, warm lighting" \
  -F "strength=0.65"
```

Response shape matches `/v1/images/generations`.

For models with multi-reference support, including FLUX.2 and Qwen-Image-2.1, send repeated `image[]` files. The server forwards every image in upload order as SDK `initImages`; a single file still uses `initImage`. Configure the model with its required companion files and prediction settings before sending edits.

```bash
curl -sS http://127.0.0.1:11435/v1/images/edits \
  -F "image[]=@reference-a.png" \
  -F "image[]=@reference-b.png" \
  -F "model=my-diffusion" \
  -F "prompt=Place the referenced subjects together in one scene."
```

### Multipart edits — accepted fields

| Field                  | Description                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `image` (or `image[]`) | Source image files. **Required.** Multiple files are forwarded in upload order; the model must support multiple references. |
| `model`, `prompt`      | Same as JSON variants. **Required.**                                                                                        |
| `size`                 | `"WIDTHxHEIGHT"` (multiples of 8) or `"auto"`.                                                                              |
| `n`                    | Positive integer.                                                                                                           |
| `seed`                 | Integer.                                                                                                                    |
| `strength`             | SD/SDXL img2img strength in `[0, 1]`. Out-of-range or non-numeric → `400 invalid_strength`.                                 |
| `response_format`      | `b64_json` (default) or `url` (requires `--public-base-url`).                                                               |
| `stream`               | When `true`, response is `text/event-stream` (see Streaming above).                                                         |

## `POST /v1/audio/transcriptions`

Transcribes audio in its source language using a transcription model.

### Request

- **Content-Type:** `multipart/form-data`
- **Fields:**
  - `file` (required) — audio file
  - `model` (required) — a `serve.models` alias whose endpoint category is `transcription`
  - `prompt` (optional) — initial prompt where supported
  - `hotwords` (optional, MOSS only) — JSON array of up to 64 nonempty terms, each at most 64 UTF-8 bytes; a nonempty array cannot be combined with `prompt` (an empty array is allowed)
  - `max_new_tokens` (optional, MOSS only) — integer decoding limit; `0` uses the model default
  - `response_format` (optional) — `json` (default), `text`, `srt`, `vtt`, or `verbose_json`
- `json` and `text` work with Whisper, Parakeet, and MOSS. SRT and WebVTT require Whisper or MOSS segment metadata. Parakeet supports `verbose_json`, including Nemotron diarization. Requesting SRT or WebVTT from Parakeet returns `400 unsupported_response_format`.
- In partial `verbose_json`, `duration` is the latest segment or speaker-turn end, not the submitted audio length. MOSS segments, and Parakeet segments with speaker attribution, arrive trimmed, so the top-level `text` for those models puts one space between segments, and none where a segment already starts with a space or either side is Chinese, Japanese, Thai or full-width text; each segment's own `text` is returned as the engine sent it. Whisper's top-level `text` joins its segments as they are. MOSS segments also include `speaker` and `speaker_id` when available. Parakeet offline diarization includes `speaker_segments` with zero-based `speaker_id` and start/end times in seconds; overlapping turns are preserved.
- `language` is configured when the model loads; a per-request override is ignored with a warning. `temperature` is also ignored with a warning. These warnings report parameter names without values.

```bash
curl -sS http://127.0.0.1:11435/v1/audio/transcriptions \
  -F model=whisper-transcribe \
  -F file=@./sample.wav \
  -F response_format=srt
```

Configure MOSS with a catalog model such as `MOSS_TRANSCRIBE_DIARIZE_Q8_0`,
or use `type: moss-transcribe` and a local GGUF `src`. Model `config` accepts
`threads` and `useGpu` for Metal. MOSS processes whole
recordings and does not support streaming or CoreML sidecars in this integration.
For Nemotron diarization before registry models are available, configure
`type: parakeet-transcription` and a local Nemotron 3 Diarization GGUF `src`,
then request `verbose_json`.

See [Audio transcription and translation timed responses](#audio-transcription-and-translation-timed-responses) for the shared SRT, WebVTT, and partial `verbose_json` examples, and [Audio transcription and translation errors](#audio-transcription-and-translation-errors) for timed-format failures.

## `POST /v1/audio/translations`

OpenAI’s **translations** endpoint always returns **English text**. It maps to Whisper’s **translate** task (not “transcribe then run a text translator”).

### Request

- **Content-Type:** `multipart/form-data`
- **Fields:**
  - `file` (required) — audio file (same as transcriptions)
  - `model` (required) — must name a `serve.models` alias whose **endpoint category** is `audio-translation` (see below)
  - `prompt` (optional) — passed through to the SDK transcribe path (Whisper initial prompt where supported)
  - `response_format` (optional) — `json` (default), `text`, `srt`, `vtt`, or `verbose_json`
- The timed formats `srt`, `vtt`, and `verbose_json` require Whisper segment metadata. A non-Whisper model returns `400 unsupported_response_format`.
- In partial `verbose_json`, `duration` is the end of the last transcribed segment, not the submitted audio length.
- **Not supported:** `language`. Per-request language selection is not part of OpenAI’s translations API; output is always English. Use `/v1/audio/transcriptions` if you need non-English text.

### Registering a translation model (`whispercpp-audio-translation`)

Use the virtual SDK type **`whispercpp-audio-translation`** in `serve.models`. The CLI resolves it to the real engine **`whispercpp-transcription`** and **forces** `translate: true` on the **loadModel** `modelConfig` (Whisper translate-to-English). Nested `whisperConfig: { … }` in JSON is flattened into the top-level `modelConfig` for this alias so it matches what `@qvac/sdk` expects.

You may omit `translate`. If you set `translate: false` (top-level or under `whisperConfig`), it is **overridden to `true`** with a console warning.

The recommended shape is the same `"model": "<SDK_CONSTANT>"` shorthand used elsewhere in `serve.models`, with `type` set to the virtual translation type. The constant resolves to its registry `src`; `type` switches the alias from the constant's natural addon (`whispercpp-transcription`) to `whispercpp-audio-translation`.

**Minimal JSON — same weights as a transcription alias, second alias for translate:**

```json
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

**Optional full `config`** uses the same **flat** Whisper keys as other `serve.models` Whisper entries (see [changelog example](./changelog/0.2.2/api.md): `language`, `threads`, `strategy`, … alongside `contextParams` / `miscConfig` if needed). You may also nest tuning under `whisperConfig`; for **`whispercpp-audio-translation` only**, those keys are merged to the top level before load.

**Example with extra Whisper tuning (flat keys, same style as transcriptions):**

```yaml
serve:
  models:
    whisper-1:
      model: WHISPER_EN_TINY_Q8_0
      type: whispercpp-audio-translation
      preload: true
      config:
        language: auto
        threads: 4
        strategy: greedy
        contextParams:
          useGpu: true
        miscConfig:
          captionEnabled: false
```

If you need to point at non-registry weights (a local path, `https://…`, `registry://…`, etc.), drop the `model` shorthand and use the explicit `{ "type": "whispercpp-audio-translation", "src": "<weights>" }` form. `src` is passed to `@qvac/sdk` as `modelSrc` verbatim, so it cannot be an SDK constant name in that form — use the `model` shorthand above when you want constant resolution.

### Example (`curl`)

```bash
curl -s http://127.0.0.1:11435/v1/audio/translations \
  -F model=whisper-translate \
  -F file=@./sample.wav \
  -F response_format=json
```

Response (`json`): `{ "text": "..." }`  
Response (`text`): body is plain UTF-8 text.

### Audio transcription and translation timed responses

SRT responses use `Content-Type: text/plain; charset=utf-8` and comma-separated milliseconds:

```srt
1
00:00:00,000 --> 00:00:01,250
Hello

2
00:00:01,250 --> 00:00:02,500
world
```

WebVTT responses use `Content-Type: text/vtt; charset=utf-8`, a `WEBVTT` header, and dot-separated milliseconds:

```vtt
WEBVTT

1
00:00:00.000 --> 00:00:01.250
Hello

2
00:00:01.250 --> 00:00:02.500
world
```

`verbose_json` is a deliberately partial response built from the same Whisper metadata:

```json
{
  "text": "Hello world",
  "duration": 2.5,
  "segments": [
    { "id": 0, "start": 0, "end": 1.25, "text": " Hello" },
    { "id": 1, "start": 1.25, "end": 2.5, "text": " world" }
  ]
}
```

Whisper segments add the metadata the engine reports: `language` (the language the window was decoded in), `no_speech_prob`, `speaker_turn_next` (with `tdrzEnable`) and, with `tokenTimestamps`, a `token_timestamps` array of `{ text, start, end, probability }` with times in seconds. The top-level `language` is present when every segment that reports one reports the same language.

```json
{
  "text": "Hello world",
  "duration": 2.5,
  "language": "en",
  "segments": [
    {
      "id": 0,
      "start": 0,
      "end": 1.25,
      "text": " Hello",
      "language": "en",
      "no_speech_prob": 0.02,
      "speaker_turn_next": true,
      "token_timestamps": [{ "text": " Hello", "start": 0, "end": 1.25, "probability": 0.98 }]
    }
  ]
}
```

This is not full OpenAI `verbose_json` compatibility. Its `duration` is the maximum transcribed segment end, not the submitted audio length. QVAC omits the top-level `task` and `words` fields, and the segment-level `seek`, `tokens` (OpenAI's token ids; `token_timestamps` is a different shape under a different name), `temperature`, `avg_logprob`, and `compression_ratio` fields. Consumers must treat those fields as absent rather than infer placeholder values.

### Same weights as transcriptions

You normally use the **same** underlying weights for both transcription and translation; register **two aliases** that share the same `"model": "WHISPER_…"` constant — one without `type` (defaults to transcription) and one with `type: "whispercpp-audio-translation"`.

### Audio transcription and translation errors

| HTTP | `error.code`                     | When                                                                                                         |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 400  | `invalid_content_type`           | Not `multipart/form-data`                                                                                    |
| 400  | `missing_file` / `missing_model` | Required fields missing                                                                                      |
| 400  | `unsupported_param`              | `language` is present on a translation request                                                               |
| 400  | `invalid_response_format`        | Format is not `json`, `text`, `srt`, `vtt`, or `verbose_json`                                                |
| 400  | `unsupported_response_format`    | `srt`, `vtt`, or `verbose_json` requested from a model without Whisper segment metadata (including Parakeet) |
| 400  | `unsupported_stream_format`      | `stream_format: "sse"` with a MOSS-SoundEffect or MOSS-Speech alias                                          |
| 400  | `invalid_model_type`             | Alias does not match the endpoint category (`transcription` or `audio-translation`)                          |
| 404  | `model_not_found`                | Unknown alias                                                                                                |
| 503  | `model_not_ready`                | Model not loaded yet                                                                                         |
| 500  | `internal_error`                 | SDK / engine failure or invalid transcription metadata                                                       |

## `POST /v1/audio/speech`

OpenAI-compatible text-to-speech, backed by the SDK's `textToSpeech` capability (`@qvac/sdk` ONNX TTS — Chatterbox or Supertonic). Body is JSON, response body is binary audio.

### Loaded model

The route requires an alias whose **endpoint category** is `speech`. Built-in SDK addons that resolve to this category are `tts` and `onnx-tts`. Register a TTS model in `serve.models` with `preload: true` so the first request does not pay the cold-start tax.

```json
{
  "serve": {
    "models": {
      "my-tts": {
        "src": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/tokenizer.json",
        "type": "tts",
        "preload": true,
        "config": {
          "ttsEngine": "chatterbox",
          "language": "en",
          "ttsTokenizerSrc": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/tokenizer.json",
          "ttsSpeechEncoderSrc": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/onnx/speech_encoder.onnx",
          "ttsEmbedTokensSrc": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/onnx/embed_tokens.onnx",
          "ttsConditionalDecoderSrc": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/onnx/conditional_decoder.onnx",
          "ttsLanguageModelSrc": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/onnx/language_model.onnx",
          "referenceAudioSrc": "./voices/alloy-ref.wav"
        }
      }
    }
  }
}
```

> **Drop-in for OpenAI clients:** alias an OpenAI TTS model name (`tts-1`, `gpt-4o-mini-tts`, …) to your loaded TTS model so SDKs that hard-code the OpenAI name work without code change.

### Voice → model alias

OpenAI clients select a voice via the request `voice` field. QVAC TTS engines bind voice character to **load-time** config — Chatterbox uses **`referenceAudioSrc`** (a WAV path on disk); Supertonic uses **`ttsVoiceStyleSrc`** (and friends). There is no separate `voiceSrc` field on the wire — map each OpenAI voice to a model alias whose `config` carries the right paths.

The route resolves the backing model alias in this order:

1. **`serve.openai.audio.speech.voices[voice]`** — explicit map from an OpenAI voice string to a `serve.models` alias. Keys are matched **case-insensitively**. When this resolves to a loaded speech model, the request's `model` field is not used for routing (clients can still send a placeholder like `gpt-4o-mini-tts`).
2. **`serve.models[model + "-" + voice]`** — hyphen alias (e.g. `my-tts-alloy`).
3. **`serve.models[model]`** — bare model alias.
4. None of the above — `404 model_not_found`.

When `voice` is omitted, the configured **`serve.openai.audio.speech.defaultVoice`** is used (defaults to `"alloy"`). Set it to `null` to make `voice` strictly required (otherwise `400 missing_voice`).

### Example: voice map + multiple aliases

```json
{
  "serve": {
    "models": {
      "tts-chatter-alloy": {
        "src": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/tokenizer.json",
        "type": "tts",
        "preload": true,
        "config": {
          "ttsEngine": "chatterbox",
          "language": "en",
          "referenceAudioSrc": "./voices/alloy-ref.wav"
        }
      },
      "tts-chatter-echo": {
        "src": "registry://hf/ResembleAI/chatterbox-turbo-ONNX/resolve/<sha>/tokenizer.json",
        "type": "tts",
        "config": {
          "ttsEngine": "chatterbox",
          "language": "en",
          "referenceAudioSrc": "./voices/echo-ref.wav"
        }
      }
    },
    "openai": {
      "audio": {
        "speech": {
          "defaultVoice": "alloy",
          "voices": {
            "alloy": "tts-chatter-alloy",
            "echo": "tts-chatter-echo"
          }
        }
      }
    }
  }
}
```

### Request

- **Content-Type:** `application/json`
- **Fields:**
  - `model` (required) — alias, resolved as described above
  - `input` (required) — non-empty string, capped at **`serve.openai.audio.speech.maxInputChars`** (default **4096**, OpenAI's documented limit; set to `null` to disable)
  - `voice` (optional, defaults to `defaultVoice`) — an OpenAI built-in voice name (`alloy`, `ash`, `ballad`, `coral`, `echo`, `fable`, `onyx`, `nova`, `sage`, `shimmer`, `verse`, `marin`, `cedar`), any other string, or a custom voice reference `{ "id": "voice_1234" }`. The object form routes the same way as its `id` string.
  - `response_format` (optional) — `wav` (default), `pcm` (raw 16-bit signed little-endian PCM, mono), or `mp3` / `opus` / `aac` / `flac`. The encoded formats are produced by transcoding the synthesized audio through **`ffmpeg`**, which must be on the server's `PATH`; when ffmpeg is absent they return `503 transcode_unavailable` (use `wav`/`pcm` or install ffmpeg — see `qvac sdk doctor`). The default stays `wav` so synthesis works on hosts without ffmpeg.
  - `stream_format` (optional) — `audio` (default, one audio body) or `sse` (see [Streaming](#streaming-stream_format-sse)). Other values return `400 invalid_stream_format`.
  - `instructions` (optional) — forwarded to a CosyVoice3 alias (`ttsEngine: "cosyvoice3"`) as the engine's per-request `instruct` control: a raw natural-language instruction such as a Chinese dialect, emotion or speaking style, applied to this synthesis only. It is forwarded only when the alias configures no conditioning of its own: an alias whose `config` sets `instruct`, `emotion` or a non-moderate `pace` keeps that choice, since a per-request instruction would replace it. Other engines do not take it per request: a Qwen3-TTS alias reads its instruction from its own `config.instruct`, which only the 1.7B CustomVoice and VoiceDesign checkpoints accept. In both of those cases it is an ignored param.
- **Accepted but ignored:** `speed`, and `instructions` unless the alias is a CosyVoice3 one without configured conditioning (a warning is logged; ignored keys are echoed in the success response via the `X-QVAC-Ignored-Params` header).

### Response

Binary audio body. Headers include:

| Header                    | Description                                                                                                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`            | `audio/wav` (`wav`); **`audio/L16; rate=<sr>; channels=1`** (RFC 2586, `pcm`); `audio/mpeg` (`mp3`); `audio/ogg` (`opus`); `audio/aac` (`aac`); `audio/flac` (`flac`).                                                                        |
| `Content-Length`          | Total bytes.                                                                                                                                                                                                                                  |
| `X-Audio-Sample-Rate`     | Native sample rate of the model output. **24000** Hz for Chatterbox, **44100** Hz for Supertonic. Override by setting `sampleRate` on the alias's `config`. **Only sent for `wav`/`pcm`** — encoded containers carry their own rate metadata. |
| `X-Audio-Channels`        | Always `1` (mono). Only sent for `wav`/`pcm`.                                                                                                                                                                                                 |
| `X-Audio-Bits-Per-Sample` | Always `16`. Only sent for `wav`/`pcm`.                                                                                                                                                                                                       |
| `X-QVAC-Ignored-Params`   | Comma-separated list of accepted-but-dropped OpenAI fields (only present when at least one was sent).                                                                                                                                         |

With the default `stream_format: "audio"` the route buffers the full audio before responding.

### Streaming (`stream_format: "sse"`)

Set `stream_format` to `"sse"` to receive audio as it is synthesized instead of one body at the end. The response is `text/event-stream` with OpenAI's speech events:

```text
data: {"type":"speech.audio.delta","audio":"<base64 audio chunk>"}

data: {"type":"speech.audio.done","usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}
```

- Text is split into sentences, and each synthesized chunk arrives as one `speech.audio.delta` event.
- `response_format` must be `pcm` or `wav`; other formats return `400 unsupported_response_format`. With `wav`, the first delta starts with a RIFF header whose size fields are `0xFFFFFFFF` (unknown length).
- MOSS-SoundEffect and MOSS-Speech aliases (`ttsEngine` `moss-sfx` / `moss-speech`) are batch-only and return `400 unsupported_stream_format`.
- `X-Audio-Sample-Rate`, `X-Audio-Channels` and `X-Audio-Bits-Per-Sample` describe the PCM in the deltas.
- `usage` token counts are always `0`.
- Errors raised before the first audio chunk return the usual JSON error and status code. A failure after that ends the stream with a final `{"error":{...}}` event and no `speech.audio.done`.
- The stream has no `[DONE]` sentinel. `speech.audio.done` is the last event.

```bash
curl -N http://localhost:11435/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"my-tts","voice":"alloy","input":"Hello from QVAC.","response_format":"pcm","stream_format":"sse"}'
```

### Examples

**WAV (default), drop-in alias for OpenAI `tts-1`:**

```bash
curl -sS http://127.0.0.1:11435/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"tts-1","voice":"alloy","input":"Hello from QVAC."}' \
  --output speech.wav
```

**Raw PCM (RFC 2586 `audio/L16`) — easier for in-process playback:**

```bash
curl -sS http://127.0.0.1:11435/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"my-tts","voice":"echo","input":"PCM body.","response_format":"pcm"}' \
  --output speech.pcm
ffplay -f s16le -ar 24000 -ac 1 speech.pcm  # rate/channels come from the response headers
```

### Errors

| HTTP | `error.code`                  | When                                                                                                    |
| ---- | ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| 400  | `invalid_json`                | Body is not valid JSON                                                                                  |
| 400  | `missing_model`               | `model` field is missing                                                                                |
| 400  | `missing_input`               | `input` is missing or empty/whitespace                                                                  |
| 400  | `input_too_long`              | `input.length` exceeds `maxInputChars` (default 4096)                                                   |
| 400  | `missing_voice`               | `voice` not sent and `defaultVoice` is `null`, or `voice` is neither a string nor `{ "id": "..." }`     |
| 400  | `invalid_response_format`     | Anything other than `wav` / `pcm` / `mp3` / `opus` / `aac` / `flac`                                     |
| 400  | `invalid_stream_format`       | `stream_format` is not `audio` or `sse`                                                                 |
| 400  | `unsupported_response_format` | `stream_format: "sse"` with `mp3` / `opus` / `aac` / `flac`                                             |
| 400  | `invalid_model_type`          | Alias is not a `speech` model                                                                           |
| 404  | `model_not_found`             | No `voices` mapping, no hyphen alias, no bare alias matches                                             |
| 502  | `speech_empty`                | The SDK returned zero samples — surfaced loudly so callers can distinguish "no audio" from "audio body" |
| 502  | `transcode_failed`            | ffmpeg failed (or timed out) encoding `mp3` / `opus` / `aac` / `flac` — retry with `wav`/`pcm`          |
| 503  | `transcode_unavailable`       | `mp3` / `opus` / `aac` / `flac` requested but `ffmpeg` is not on the server's `PATH`                    |
| 503  | `model_not_ready`             | Model not loaded yet                                                                                    |
| 500  | `speech_error`                | SDK / engine failure (message goes to server logs only)                                                 |

## `GET /v1/audio/voices`

Lists the configured TTS voices — the OpenAI `voice` names mapped under **`serve.openai.audio.speech.voices`** plus the configured **`defaultVoice`**. Used by clients such as Open WebUI's voice selector. QVAC enforces no fixed voice catalog, so callers may also send any `voice` string that resolves via a `{model}-{voice}` alias.

The response carries both a flat `voices` array (consumed by Open WebUI) and an OpenAI-style `data` array. When no `voices` map is configured, the catalog is just the default voice (`"alloy"`).

```json
{
  "object": "list",
  "voices": ["alloy", "echo"],
  "data": [
    { "id": "alloy", "object": "audio.voice", "model": "tts-chatter-alloy" },
    { "id": "echo", "object": "audio.voice", "model": "tts-chatter-echo" }
  ]
}
```

## `GET /v1/audio/models`

Lists loaded (READY) text-to-speech models — the speech-capable subset of `/v1/models`, filtered to models whose endpoint category is `speech`. Same `{ object: "list", data: [...] }` shape as `/v1/models`, with each entry shaped like a `/v1/models` entry. Used by Open WebUI's TTS model selector.

```json
{
  "object": "list",
  "data": [
    { "id": "tts-chatter-alloy", "object": "model", "created": 1717200000, "owned_by": "qvac" }
  ]
}
```

## `POST /v1/videos` (and job lifecycle)

OpenAI-compatible **async** video surface backed by the SDK's `video()`. `POST`
creates a job and returns immediately with `status: "queued"`; generation runs
in the background. Poll `GET /v1/videos/{id}` until `status` is `completed` (or
`failed`), then fetch bytes from `GET /v1/videos/{id}/content`.

Requires an alias whose **endpoint category** is `video`: type `sdcpp-video`, or
`sdcpp-generation` with `config.mode: "video"`. Register it in `serve.models`.

Two generation modes:

- **txt2vid** — JSON body with `prompt` only. No image required.
- **img2vid** — include `input_reference` in one of these forms:
  - **multipart file field** — send `multipart/form-data` with `input_reference` as a file field (this is what the OpenAI SDK sends when you pass a local `File`/`Blob`/`fs.ReadStream` as `Uploadable`)
  - **JSON `{ image_url }`** — base64 data URI (`data:image/jpeg;base64,...`) or a public HTTP(S) URL (the server fetches it; 100 MB / 30 s limits apply)
  - **JSON `{ file_id }`** — ID of a file previously uploaded via `POST /v1/files`

  Mode is inferred from the presence of `input_reference`; no explicit `mode` field needed.
  `strength` (0–1) controls denoise intensity.

`/edits`, `/remix`, `/extensions`, and `/characters` are not implemented.

### Endpoints

| Method   | Path                      | Notes                                                                                                                                                                                                                                             |
| -------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/v1/videos`              | Create job → `{ status: "queued" }`                                                                                                                                                                                                               |
| `GET`    | `/v1/videos/{id}`         | Poll status                                                                                                                                                                                                                                       |
| `GET`    | `/v1/videos/{id}/content` | Download; defaults to `video/mp4` (lazy ffmpeg transcode + cache). `?format=avi` returns the native MJPG-AVI. `?variant` other than `video` → `501 unsupported_variant`. A browser `Origin` outside the CORS allowlist → `403 origin_not_allowed` |
| `GET`    | `/v1/videos`              | Paginated list (`limit` / `order` / `after`)                                                                                                                                                                                                      |
| `DELETE` | `/v1/videos/{id}`         | Abort the running job and drop its assets                                                                                                                                                                                                         |

### Deviations from the OpenAI spec

- `size` accepts any `WxH` (multiples of 16) in addition to OpenAI's 4-value enum.
- `Content-Type: video/mp4` is produced by a server-side ffmpeg transcode; `?format=avi` returns the native container.
- The list endpoint is **in-memory only** — a restart clears it.
- HTTP(S) URL fetches for `input_reference.image_url` are capped at 100 MB and 30 s. The server refuses loopback, private, link-local and cloud-metadata addresses, including after a redirect or DNS resolution; send a data URI or `file_id` for images on those hosts. Any fetch failure returns the same message.

### Errors

| HTTP | `error.code`              | When                                                                                                                                                                               |
| ---- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `invalid_input_reference` | Data URI has invalid base64, decodes to empty bytes, or is missing the comma separator; HTTP(S) URL fetch failed or was refused, or exceeded the 100 MB limit; `file_id` not found |
| 400  | `invalid_strength`        | `strength` outside `[0, 1]` or non-numeric                                                                                                                                         |
| 400  | `invalid_model_type`      | Alias is not a `video` model                                                                                                                                                       |
| 404  | `video_not_found`         | Unknown job id                                                                                                                                                                     |
| 501  | `unsupported_variant`     | `GET …/content?variant=` other than `video`                                                                                                                                        |
| 503  | `model_not_ready`         | Model not loaded yet                                                                                                                                                               |

## Fine-tuning jobs (`/v1/fine_tuning/jobs`)

LoRA fine-tuning of a `chat` (llama.cpp) model, backed by the SDK's
`finetune()`. **Admin-only:** every route answers `403 admin_disabled` unless the
server starts with `--enable-admin`.

| Method | Path                               | Notes                                             |
| ------ | ---------------------------------- | ------------------------------------------------- |
| `POST` | `/v1/fine_tuning/jobs`             | Start a job; returns it `queued`                  |
| `GET`  | `/v1/fine_tuning/jobs`             | List jobs, newest first (`after`, `limit`)        |
| `GET`  | `/v1/fine_tuning/jobs/{id}`        | Get a job                                         |
| `POST` | `/v1/fine_tuning/jobs/{id}/cancel` | Cancel a queued, running or paused job            |
| `POST` | `/v1/fine_tuning/jobs/{id}/pause`  | Pause a running job at a checkpoint               |
| `POST` | `/v1/fine_tuning/jobs/{id}/resume` | Resume a paused job from its checkpoint           |
| `GET`  | `/v1/fine_tuning/jobs/{id}/events` | Status changes and per-step metrics, newest first |

1. Upload chat-format JSONL with `POST /v1/files` and `purpose=fine-tune`. Each
   line is `{"messages": [{"role", "content"}, ...]}` with at least one
   assistant message.
2. `POST /v1/fine_tuning/jobs` with `model` and `training_file` (and optionally
   `validation_file`). The server checks every line, copies the bytes into the
   job and returns it `queued`.
3. Poll `GET /v1/fine_tuning/jobs/{id}` or read `.../events` until `succeeded`.
4. The succeeded job lists the LoRA adapter (GGUF) in `result_files`, as a file
   with `purpose: "fine-tune-results"`. Download it with
   `GET /v1/files/{id}/content` and apply it with `config.lora` on a
   `serve.models` entry.

Only `method.type: "supervised"` is accepted. `n_epochs` maps to the SDK;
`batch_size` and `learning_rate_multiplier` must be `"auto"` (the trainer batches
by tokens, and there is no base rate to multiply). QVAC extension fields at the top
level of the body: `learning_rate` (absolute), `lora_rank`, `lora_alpha`,
`lora_modules` and `context_length`. `context_length` also sets the batch and
micro-batch size to its value so all attention modules, including `attn_k` and
`attn_v`, train. Memory grows with this value and there is no upper limit: how
much a job needs depends on the model and the device, so choose a value your
hardware can hold. For example, Qwen3 0.6B (Q4) on the CPU of a Mac mini (Apple M6,
24 GB RAM) peaked at 3.18 GB of resident memory at `context_length` 256 and 8.97 GB
at 1024. On Adreno 800+ with Vulkan, keep it at 128 or below: the addon caps the
micro-batch at 128, so above that K and V do not train, and a value that is not a
multiple of 128 aborts the job.

One job per model at a time (`409 model_busy`); training holds the model
exclusively, so chat on that alias waits. `pause` keeps a checkpoint that
`resume` continues from; `cancel` deletes it. Jobs, checkpoints and adapters are
in memory and a temp directory, and a restart loses them. The store keeps 256
jobs: a new job drops the oldest finished job whose run has settled, and when
every job is queued, running, paused or still stopping, create answers
`429 too_many_jobs`; cancel one first. After a pause that ran past its 30 s
deadline, a job can show `paused` before the pause call finishes; resume then
answers `409 job_pausing`, so retry shortly. The adapter file stays
on disk, outside the in-memory files cap and TTL: `DELETE /v1/files/{id}`
deletes it, and evicting the job deletes the file.

Beyond OpenAI's API: the QVAC extension fields, and the result file being a
LoRA adapter rather than a hosted `fine_tuned_model` (always `null`).

| HTTP | `error.code`                                                     | When                                                                    |
| ---- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 400  | `invalid_file_purpose`                                           | Dataset not uploaded with `purpose: "fine-tune"`                        |
| 400  | `invalid_training_file` / `invalid_validation_file`              | A line is not a chat example; the message names the line                |
| 400  | `unsupported_method` / `unsupported_parameter`                   | Non-supervised method, numeric multiplier or batch size, `integrations` |
| 403  | `admin_disabled` / `origin_not_allowed`                          | Admin opt-in off, or a browser origin outside the allowlist             |
| 404  | `file_not_found` / `job_not_found`                               | Unknown dataset or job id                                               |
| 409  | `model_busy`                                                     | The model already has a queued, running or paused job                   |
| 409  | `job_not_cancellable` / `job_not_pausable` / `job_not_resumable` | The job's status does not allow the action                              |
| 409  | `job_pausing`                                                    | The pause call has not finished yet; retry the resume shortly           |
| 429  | `too_many_jobs`                                                  | The store holds 256 jobs and none has finished                          |

## Vector stores

Vector stores run on `@qvac/rag`, on disk next to the model cache. Attach,
search and file delete embed with the default `embedding` model under
`serve.models`; a store keeps the embedding model it was first ingested with.
Listing and reading files only read the store's record and need no model.
Attach takes UTF-8 text uploaded through `POST /v1/files`.

### Chunking

`chunking_strategy` on `POST /v1/vector_stores` sets the store's default; on
`POST /v1/vector_stores/{id}/files` it applies to that file only.

| `type`   | Chunks                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------- |
| `auto`   | `@qvac/rag` defaults: 256 tokens, 50 overlap (OpenAI's `auto` is 800 / 400)                    |
| `static` | `max_chunk_size_tokens` (100-4096) and `chunk_overlap_tokens` (at most half of the chunk size) |

A store keeps the default it had when its first file was attached. File objects
report the chunking they were cut with as a `static` strategy.

Each chunk must also fit one input of the embedding model: the smaller of its
loaded context and its `batchSize` (default 1024). A 512-token model such as
GTE-large takes chunks below 512; EmbeddingGemma below 1024. Attach refuses a
larger chunk size with `chunk_size_too_large`, and so does an ingest whose chunk
still comes out too long for the model.

### Deviations from the OpenAI spec

- `file_ids` on create is ignored; attach files one at a time.
- `GET /v1/vector_stores/{id}/files` lists in ingest order; attaching a file again moves it to the end. Every file is `completed`.
- File delete needs the store's embedding model when the store holds files.
- `attributes`, search `filters`, `ranking_options` and `rewrite_query` are ignored (logged). There is no `file_batches` route.

### Errors

| HTTP | `error.code`                                                                                                                  | When                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 400  | `invalid_chunking_strategy`                                                                                                   | Unknown `type`, or `static` values outside the limits above     |
| 400  | `invalid_limit` / `invalid_order` / `invalid_filter`                                                                          | Bad list query parameter                                        |
| 400  | `chunk_size_too_large`                                                                                                        | A chunk does not fit the embedding model's input                |
| 400  | `invalid_cursor`                                                                                                              | `after` / `before` names a file the store does not have         |
| 400  | `unsupported_file_type` / `empty_file`                                                                                        | Attached file is binary, or empty after trimming                |
| 400  | `no_embedding_model_configured` / `ambiguous_embedding_model`                                                                 | No single default `embedding` model                             |
| 400  | `embedding_model_mismatch`                                                                                                    | The store was ingested with another embedding model or config   |
| 404  | `vector_store_not_found`                                                                                                      | Unknown store                                                   |
| 404  | `file_not_found`                                                                                                              | Upload not found on attach, or the store does not have the file |
| 409  | `vector_store_in_use`                                                                                                         | Another server on the same data directory has the store open    |
| 500  | `vector_store_ingest_failed` / `vector_store_files_failed` / `vector_store_file_delete_failed` / `vector_store_search_failed` | Backend failure                                                 |
