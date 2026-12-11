# `qvac-sdk serve`

`qvac-sdk serve` runs a local HTTP server backed by QVAC models. The server itself is
surface-agnostic: it owns configuration, model loading, authentication, CORS and the
OpenAPI document, and mounts one or more **extensions** that contribute the actual routes.

| Extension | Flag               | Routes         | Reference                |
| --------- | ------------------ | -------------- | ------------------------ |
| `default` | mounted by default | `/qvac/v1/...` | [default.md](default.md) |
| `openai`  | `--openai`         | `/v1/...`      | [openai.md](openai.md)   |

```bash
qvac-sdk serve                          # the QVAC surface
qvac-sdk serve --openai                 # QVAC + OpenAI-compatible
qvac-sdk serve --openai --no-default    # OpenAI-compatible only
```

`qvac-sdk serve openai` is a deprecated alias for `qvac-sdk serve --openai --no-default`.

The OpenAPI document describes whatever is mounted. It is always at `/openapi.json`;
`--docs` additionally serves Swagger UI at `/docs`.

Configuration lives under `serve` in `qvac.config.*`. `serve.models`, `serve.load` and
`serve.cors` are server-wide and documented here; each extension reads its own
`serve.<name>` block, documented in that extension's page.

## Errors

An SDK `ContextOverflowError` returns HTTP `400` with
`error.type: "invalid_request_error"` and `error.code: "context_length_exceeded"`.
Shorten the input, start a new conversation, or increase the model's `ctxSize`
before retrying. If SSE headers have already been sent, the status stays `200`;
the server emits the same error envelope as an SSE frame and closes the stream,
using the extension's usual termination sentinel.

## Network security and CORS

The default `127.0.0.1` bind is unauthenticated. A non-loopback `--host` refuses to start without `--api-key <key>` or `--api-key-file <path>`; `--allow-unauthenticated` downgrades that refusal to a warning for operators who accept the exposure.

Admin-only routes, runtime suspend and resume, plugin invoke and the [fine-tuning jobs](openai.md#fine-tuning-jobs-v1fine_tuningjobs), answer `403 admin_disabled` unless the server starts with `--enable-admin` or `"enableAdmin": true` under `serve`. On a non-loopback host `--enable-admin` needs a key even with `--allow-unauthenticated`, and admin routes refuse browser requests from an origin outside the CORS allowlist. See [default.md](default.md#runtime-qvacv1runtime).

CORS does not apply to WebSocket upgrades, so the audio stream sockets refuse a browser `Origin` outside the CORS allowlist too, with or without a key. See [default.md](default.md#audio-streams-qvacv1audiostream-websocket).

Prefer `--api-key-file`: `--api-key` places the token in the process's command line, which `/proc/<pid>/cmdline` exposes to every local account on Linux. The file must be a regular file, and the CLI warns when it is readable beyond its owner (`chmod 600`).

CORS only governs cross-origin requests. A page that points its own domain at `127.0.0.1` (DNS rebinding) is same-origin with the server, so every request, `/openapi.json` included, must also carry a `Host` header naming a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`), an IP address, the bind host, the `--public-base-url` host or an allowed host; the port is ignored and anything else gets `403 host_not_allowed`. Add names that reach the server through a proxy or DNS with `--allowed-host` or `serve.allowedHosts`; a leading dot covers the domain and its subdomains:

```bash
qvac-sdk serve --openai --allowed-host qvac.internal --allowed-host .corp.example
```

`--allow-any-host` (or `"allowedHosts": true`) turns the check off.

Browser access requires explicit trusted origins unless `--docs` enables its same-port loopback defaults. Repeat `--cors-origin` or configure `serve.cors.origins`; wildcard (`*`) is rejected:

```bash
qvac-sdk serve --openai \
  --api-key "$QVAC_API_KEY" \
  --cors-origin https://app.example.com \
  --cors-origin http://localhost:3000
```

The legacy `--cors` flag is only a compatibility validation switch: it does not enable CORS and fails unless at least one explicit CLI/config origin is supplied. `--cors --docs` also fails without one because docs defaults are added after that validation.

Independently, `--docs` adds same-port `localhost`, `127.0.0.1`, and `[::1]` origins for Swagger UI, plus the bound host's same-port origin when that host is itself loopback. Add any non-loopback or forwarded browser origin explicitly.

`/openapi.json`, `/docs`, and `/docs/*` are exempt from bearer authentication. `/openapi.json` is always public; the docs routes exist only with `--docs`. Do not enable docs on a non-loopback bind unless public introspection is acceptable.

## Model loading & lifecycle

Every model listed under `serve.models` is addressable by its alias. How and when
it loads depends on `preload`:

- `preload: true` — the model loads at server startup. The port stays closed
  until every preload model is ready, so the first request is fast.
- `preload: false` — the model loads lazily on the **first request** that names
  it (cold start). That first request blocks while the model loads; later
  requests are fast. Concurrent first requests share a single load.

`preload` defaults to `true` for constant-form entries (`{ "model": "…" }`) and
`false` for explicit `{ "src", "type" }` entries. To force a lazy model to warm
at startup, pass `--model <alias>` on the command line.

`modelFitPolicy` sets what the engine fitter's verdict does to one alias's load:
`log`, `refuse`, or `off`. It overrides the engine-level `modelFitPolicy` for
that alias only. Under `refuse`, a load the fitter projects will not fit fails
with `MODEL_FIT_REFUSED`.

`config` takes the SDK's `loadModel` config keys (`ctxSize`, `gpuLayers`,
`upscaler.modelSrc`). A deprecated spelling such as `ctx_size` loads under its
current name, and the server prints a warning naming the replacement.

Loading is transparent: a request may name any configured alias whether or not it is
currently loaded. Unloading an alias frees its resources but keeps it configured, so the
next request loads it again. There is no "load" endpoint — send a normal request, or set
`preload: true`.

Model-load failures return `503 model_load_failed`. If the worker exits during
startup, the response names its exit code or signal. If startup times out while
the worker is still running, the response reports a startup timeout.
The full error is written to the server's error log, with the end of the worker's
stderr; the HTTP response contains only the startup summary. Check the terminal
running `qvac-sdk serve` or your service's captured stderr for the cause.
A per-load deadline set with `serve.load.timeoutMs` returns
`503 model_load_timeout` instead.

### Worker recovery

If the inference worker crashes, the HTTP server stays up. `/v1/models` marks
the affected aliases `idle` instead of advertising dead model handles as
`ready`. With lazy loading on, the next request after the backoff reloads its
model. With `serve.load.lazy: false`, the server reloads lost `preload: true`
models without waiting for a request. A worker that fails to start leaves the
models it was loading in `error`, with the cause; once the server is running,
they are retried like other lost models. With lazy loading off, the CLI still
exits at startup if every preload fails. Unloading an alias with `DELETE`
cancels its pending recovery.

Model loads wait 1 s after the first loss. Repeated losses double the delay up
to 30 s; after 60 s without a loss, the next delay is 1 s again. A request that
would load a model during the backoff returns `503 worker_restarting` with
`Retry-After` in seconds. With lazy loading off, so does a request for a lost
model until its reload finishes. A load interrupted by a crash can return
`503 model_load_failed` with the same header. A stream that has already sent
headers cannot change its HTTP status.

Models share one worker: a model that crashes it on every reload can interrupt
other models again after each backoff.

### Load management (`serve.load`)

Tune lazy-load behavior under `serve.load` in `qvac.config.*` (each has a CLI
flag override):

| Field                | Default | CLI flag                         | Meaning                                                                                                                                  |
| -------------------- | ------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `lazy`               | `true`  | `--no-lazy-load`                 | When `false`, requests never trigger a load; an unloaded model returns `503 model_not_loaded`. Only `preload: true` models serve.        |
| `concurrency`        | `1`     | `--load-concurrency <n>`         | Max simultaneous loads across different aliases. `1` mirrors startup preload and bounds memory when many models lazy-load under traffic. |
| `timeoutMs`          | `null`  | `--load-timeout <ms>`            | Per-load deadline. On expiry the load is cancelled and the request gets `503 model_load_timeout`. `null` = unbounded.                    |
| `cancelOnDisconnect` | `true`  | `--no-cancel-load-on-disconnect` | When `true`, a client disconnecting mid-load cancels the load — but only once no other request is still waiting on that same load.       |

```json
{
  "serve": {
    "load": { "lazy": true, "concurrency": 1, "timeoutMs": 600000, "cancelOnDisconnect": true },
    "models": { "my-llm": { "model": "QWEN3_600M_INST_Q4" } }
  }
}
```

## Endpoint categories

Each alias gets an endpoint category from its model type, and a route only accepts aliases of
its own category (`400 invalid_model_type` otherwise). `GET /v1/models/catalog` reports it as
`role`.

| Model type                                                                                     | Category            |
| ---------------------------------------------------------------------------------------------- | ------------------- |
| `llamacpp-completion`, `llm`                                                                   | `chat`              |
| `llamacpp-embedding`, `embeddings`                                                             | `embedding`         |
| `llamacpp-decision`                                                                            | `decision`          |
| `whispercpp-transcription`, `parakeet-transcription`, `moss-transcribe`, `whisper`, `parakeet` | `transcription`     |
| `whispercpp-audio-translation`                                                                 | `audio-translation` |
| `bci-whispercpp-transcription`, `bci`                                                          | `bci`               |
| `nmtcpp-translation`, `nmt`                                                                    | `translation`       |
| `tts-ggml`, `onnx-tts`, `tts`                                                                  | `speech`            |
| `ggml-ocr`, `ocr`                                                                              | `ocr`               |
| `ggml-classification`, `classification`                                                        | `classification`    |
| `audiogen-ggml`, `audiogen`                                                                    | `audiogen`          |
| `ggml-vla`, `vla`                                                                              | `vla`               |
| `sdcpp-generation`, `diffusion`                                                                | by `config.mode`    |
| `sdcpp-video`                                                                                  | `video`             |

An `sdcpp-generation` model serves one operation, chosen by `config.mode`: `diffusion` (the
default) is `image`, and `video`, `upscale` and `world` are categories of the same name. Any other
`mode` fails at startup.

```json
{
  "serve": {
    "models": {
      "upscaler": { "model": "REALESRGAN_X4PLUS", "config": { "mode": "upscale" } }
    }
  }
}
```

## Model source constants in config

`serve.models[*].config` source fields accept SDK model constant names: every
field ending in `Src` (such as `llmModelSrc`, `tokenizerSrc` or
`referenceAudioSrc`), each entry of a list field ending in `Srcs`, and fields
inside nested objects. The CLI resolves those names to
the same `ModelConstant` objects accepted by the SDK. The
`upscaler.modelSrc` field follows the same rules except in video mode, where
the SDK ignores the entire `upscaler` block and the CLI leaves it unchanged:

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

These fields also accept full source URLs such as `registry://…` and filesystem
paths. Bare filenames remain unchanged for downstream filesystem resolution.
Unknown `CONSTANT_CASE` values are rejected with the full config path.

## Related references

For the broader coding-agent stack — `@qvac/ai-sdk-provider`, managed `qvac serve`, `@qvac/opencode-plugin`, models.dev, layer ownership, and release choreography — see [Agent Integrations](../../../../docs/architecture/AGENT-INTEGRATIONS.md). Use these files for CLI serve route/config details; use the agent integration reference when deciding whether behavior belongs in SDK, CLI, provider, plugin, docs, or models.dev.
