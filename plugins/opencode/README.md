# @qvac/opencode-plugin

Run [OpenCode](https://opencode.ai) against a **local, on-device** QVAC model
with no second terminal and no manual server. Add the plugin to a project's
`opencode.json` and `opencode` brings up a managed `qvac-sdk serve` by itself,
points OpenCode at it, and stops it when OpenCode unloads the project: after
60 minutes without session activity (`experimental.location_idle_timeout`), or
when the OpenCode service stops.

Requires OpenCode 2.x. For OpenCode 1.x, use `@qvac/opencode-plugin@0.3`, the
V1 plugin line.

```json
{
  "plugins": ["@qvac/opencode-plugin"]
}
```

```bash
opencode          # interactive — uses qvac/qwen3.5-9b by default
opencode run "…"  # one-shot — works too (no startup race)
```

The plugin registers the local `qvac` provider and selects `qvac/qwen3.5-9b`
as the project model by default.

## How it works

1. On startup the plugin spawns a **host** child process in a real node/bun
   runtime. (OpenCode runs plugins inside its own compiled binary, whose
   `process.execPath` is the editor — not a JS runtime — so managed mode can't
   spawn its detached supervisor from there. The host gives it a real runtime,
   and means the serve is reaped even if OpenCode is killed hard.)
2. The host starts a small local proxy and immediately reports it is listening —
   **before** the model downloads — handing the plugin the proxy's URL and a
   freshly generated access token over a dedicated pipe. The plugin registers an
   OpenAI-compatible `qvac` provider pointed at the proxy and returns, so
   `opencode run` never trips OpenCode's startup timeout. The model loads in the
   background; the first turn waits on it (a slow cold turn, not a failure).
3. The host runs `createQvac({ mode: 'managed' })` from
   [`@qvac/ai-sdk-provider`](https://www.npmjs.com/package/@qvac/ai-sdk-provider),
   which brings up a shared, idle-reaped serve on an auto-allocated port.

Multiple OpenCode windows **share one serve** (the provider's `reuse` default):
the detached runner owns the loaded model and reaps it a few minutes after the
last session leaves, so a second window doesn't reload the model.

## Authentication

Managed `qvac-sdk serve` requires a bearer token, and the proxy in front of it does
too — it is a loopback HTTP server, so anything else on the machine could
otherwise drive your local model.

- The host generates a random per-session **proxy token** and sends it to the
  plugin over a dedicated handshake pipe, never over its log stream. OpenCode
  authenticates with that token; a missing or wrong one gets the same
  `401 invalid_api_key` response serve returns.
- The managed serve's own key stays inside the host process. The proxy replaces
  the inbound `Authorization` header with that key, read fresh per request so a
  serve that was respawned after a crash is never sent a stale credential.
- Neither secret is written to stdout, `QVAC_HOST_LOG`, or debug traces.
- With `serveBinPath` set to anything but `qvac`, the serve key goes on the command line
  (`--api-key`), since a custom executable may not support `--api-key-file`.
  Other local users can read it, so use it only on single-user machines such as
  CI runners.
- If the handshake is missing or malformed, the plugin fails startup and
  terminates the host rather than registering an unauthenticated provider.

## Model selection

You pick a friendly, models.dev-style id (`qwen3.5-9b`) and that exact id flows
through the whole stack — OpenCode's model picker (`qvac/qwen3.5-9b`) and the
request `model` field. The verbose QVAC constant
(`QWEN3_5_9B_MULTIMODAL_Q4_K_M`) stays an internal detail of the serve; the
friendly-id → constant mapping lives in `@qvac/ai-sdk-provider`'s `qvacCatalog`,
so every AI-SDK tool resolves the same ids.

The plugin accepts both friendly catalog ids and raw QVAC model constants. Use
the strongest model your machine can keep warm; coding agents are far more
sensitive to model quality than short chatbots are.

| Model value                               | Use when                                                                       | Notes                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `qwen3.5-9b`                              | You want the best default and your machine can keep it warm.                   | Default. Loads `QWEN3_5_9B_MULTIMODAL_Q4_K_M`.                    |
| `gpt-oss-20b`                             | You want a larger local text/code model for more demanding agent work.         | 12 GB download.                                                   |
| `qwen3.6-27b`, `qwen3.8-27b`              | You want a stronger Qwen model and have the memory for it.                     | About 18 GB each.                                                 |
| `qwen3.6-35b-a3b`                         | You want the larger Qwen3.6 mixture-of-experts model.                          | Needs more memory than the 27B models.                            |
| `qwen4-35b-a3b`                           | You want the newest Qwen mixture-of-experts model.                             | 36 GB download. Not yet tested with the plugin.                   |
| `inkling-2-mini`                          | You want a 26B mixture-of-experts model.                                       | 17 GB download.                                                   |
| `muse-glimmer-1.5-30b`                    | You want a dense 30B model for agent and coding work.                          | 16 GB download. Not yet tested with the plugin.                   |
| `kat-coder-v2.5-dev`                      | You want a coding fine-tune of Qwen3.6 35B A3B.                                | 21 GB download.                                                   |
| `ternary-bonsai-2.5-27b`                  | You want a 27B-class model in a ternary build that fits less memory.           | 8 GB download.                                                    |
| `gemma4-31b`                              | You want the larger Gemma4 local model and have enough memory.                 |                                                                   |
| `qwen3.5-4b`                              | You need a smaller/faster model for lighter code questions or modest hardware. | Less reliable for tool-heavy workflows than 9B and larger models. |
| `qwen3.5-2b`                              | You are smoke-testing the plugin/server path or using a low-memory machine.    | Fast, but weak for real coding-agent work.                        |
| `qwen3.5-0.8b`                            | You need the fastest health check or demo.                                     | Not recommended for reliable tool use or code reasoning.          |
| `gpt-oss-120b`                            | You have a workstation with well over 64 GB of memory.                         | 63 GB download.                                                   |
| `deepseek-v4-flash`, `qwen3.8-flash-next` | You run on server-class hardware.                                              | 91 GB and 111 GB downloads. `deepseek-v4-flash` is a 2-bit build. |
| `glm-5.3-flash`, `deepseek-v4.1-flash`    | You run on server-class hardware.                                              | 201 GB and 405 GB downloads.                                      |

Friendly ids are easier to read and match the model picker. A raw constant
reaches any other SDK chat model that has no friendly id yet, and appears in
OpenCode under that name, for example `qvac/GEMMA4_2B_MULTIMODAL_Q4_K_M`.

The first run downloads the model and has `readyTimeoutMs` (30 minutes by
default) to finish. Raise it for the larger downloads.

## Options

Set from any of these sources (lowest to highest precedence): built-in defaults,
a `qvac.json` in the project dir, the plugin entry's `options` in
`opencode.json`, and `QVAC_*` environment variables.

| Option (`qvac.json` / plugin entry) | Env                      | Default      | Meaning                                                                                              |
| ----------------------------------- | ------------------------ | ------------ | ---------------------------------------------------------------------------------------------------- |
| `model`                             | `QVAC_MODEL`             | `qwen3.5-9b` | friendly id or a raw QVAC constant                                                                   |
| `ctxSize`                           | `QVAC_CTX_SIZE`          | `32768`      | serve context window (an agent's prompt + tool schemas need ≥ 32768)                                 |
| `reasoningBudget`                   | `QVAC_REASONING_BUDGET`  | `-1`         | `-1` = reasoning on, `0` = off                                                                       |
| `tools`                             | `QVAC_TOOLS`             | `true`       | enable the tool-calling chat template                                                                |
| `images`                            | `QVAC_IMAGES`            | `true`       | load the model's projection model so it reads images (`false` skips that download)                   |
| `shim`                              | `QVAC_SHIM`              | `true`       | apply the OpenAI-compat transforms (see below)                                                       |
| `runtime`                           | `QVAC_RUNTIME`           | auto         | path to the node/bun runtime that hosts the serve                                                    |
| `serveBinPath`                      | `QVAC_SERVE_BIN_PATH`    | auto         | absolute path to the `qvac-sdk` executable for the serve (unset or empty: bundled `@qvac/sdk-tools`) |
| `readyTimeoutMs`                    | `QVAC_READY_TIMEOUT_MS`  | `1800000`    | budget for the serve to become healthy, incl. a cold model download                                  |
| `listenTimeoutMs`                   | `QVAC_LISTEN_TIMEOUT_MS` | `30000`      | budget for the host proxy to listen and hand over its handshake                                      |
| `setDefaultModel`                   | `QVAC_SET_DEFAULT_MODEL` | `true`       | force `qvac/<model>` as the project default model                                                    |
| `debug`                             | `QVAC_DEBUG`             | `false`      | mirror host milestones + per-request traces to stderr                                                |

Via the plugin entry in `opencode.json`:

```json
{
  "plugins": [{ "package": "@qvac/opencode-plugin", "options": { "model": "qwen3.5-2b" } }]
}
```

Or a `qvac.json` next to it:

```json
{ "model": "qwen3.5-2b", "ctxSize": 32768 }
```

## Images

Models whose constant has a matching projection model (the Qwen3.5, Qwen3.6 and
Gemma4 families, among others) read image attachments. The plugin loads that
projection model next to the chat model, which adds one download on first run.
Set `images: false` (or `QVAC_IMAGES=0`) to skip it and keep the model text-only.
Images need the shim: with `shim: false` the model is loaded text-only too.

An install that already has the chat model downloads the projection model on its
next start (about 0.9 GB for `qwen3.5-9b`), and the model is not ready until
that finishes. Offline, the download waits for the whole `readyTimeoutMs` budget,
so set `images: false` on a machine that has no network. When the server cannot
start or load the model with the projection model, the plugin starts it again
without it and image attachments are replaced with a text note.

The server reads PNG and JPEG images sent inline on user messages. The proxy
replaces any other image (another format, a remote URL, bytes that do not match
the stated type, an image outside a user message) with a short text note, so one
unreadable image does not fail the rest of the session.

## Reasoning per request

The model has a `no-reasoning` variant, `qvac/<model>#no-reasoning`, that answers
without the reasoning channel. With `setDefaultModel` on, the plugin points
OpenCode's `title` agent at it unless that agent already has a model: the server
answers one request at a time, so a title written with reasoning on would hold
back the first prompt of every session.

## The `shim` option

`@ai-sdk/openai-compatible` (which OpenCode speaks) and QVAC serve disagree on
two points today, so the host runs a small in-process proxy that bridges them:

- **array `content`** — the AI SDK sends `content` as an array of typed parts;
  serve takes text as a string, so the proxy flattens text parts. A user message
  with an image the model can read keeps its text and image parts.
- **reasoning** — with reasoning on, the model emits `<think>…</think>` inline
  on the content channel; the proxy re-routes that to `reasoning_content` so
  OpenCode shows a collapsed "Thought" block instead of raw tags.

Both are stopgaps for serve gaps. Set `shim: false` (or `QVAC_SHIM=0`) to turn
the transforms off once serve closes those gaps; the proxy itself stays — it is
what lets startup return before the model finishes loading, and it owns the
authentication handoff described above.

## Performance expectations

With the 9B model the agent's build prompt (~26k tokens with tool schemas) is
re-prefilled each turn on a single local worker, so a tool-using turn is roughly
20–30s. A smaller model (`qwen3.5-2b`) is snappier but less capable for agentic
work. Only one QVAC worker runs machine-wide; if the OpenCode **desktop app** is
running it can hold locks the CLI needs — quit it (or isolate `XDG_*` dirs) when
running `opencode` from the terminal.

## Without the plugin

To run the server yourself instead, start it with an explicit port:

```bash
qvac sdk serve --openai --port 11435
```

Then point OpenCode's `qvac` provider at it. Each key under `models` must match
an alias in your `serve.models` config:

```json
{
  "model": "qvac/qwen3.5-9b",
  "providers": {
    "qvac": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:11435/v1" },
      "models": { "qwen3.5-9b": { "name": "Qwen3.5 9B" } }
    }
  }
}
```

Connect QVAC in OpenCode with any API key, or the key you started the server
with. The QVAC entry in OpenCode's model catalog defaults to port 11435, the
`qvac sdk serve` default; `@qvac/cli` 0.18 and earlier listen on 11434, so set
`baseURL` to match your server. You manage the server's lifetime and model yourself;
nothing is torn down when OpenCode exits.

## Requirements

- OpenCode 2.x. The plugin uses the V2 plugin API (`@opencode/plugin`) and does
  not load in OpenCode 1.x.
- [`@qvac/ai-sdk-provider@^0.16.0`](https://www.npmjs.com/package/@qvac/ai-sdk-provider)
  for managed mode (AI SDK 7). The host proxies on behalf of the managed serve,
  so it needs the provider's `ManagedQvacProvider.apiKey` getter — see
  [Provider compatibility](#provider-compatibility).
- [`@qvac/sdk-tools@^0.24.0`](https://www.npmjs.com/package/@qvac/sdk-tools)
  available so the host can run `qvac-sdk serve` (SDK 0.28 runtime). It runs as
  app `@qvac/cli`, so model links and KV caches from earlier plugin releases
  carry over.
- Node.js 22 or newer.

### Provider compatibility

The managed serve requires bearer authentication, and the proxy reads the
serve's key from the resolved `ManagedQvacProvider`. A provider release that
predates that getter cannot supply one, so the host checks for it as soon as the
managed provider is created and fails startup with an
`IncompatibleProviderError` (code `INCOMPATIBLE_PROVIDER`) naming the required
upgrade, rather than answering every proxied request with an opaque `503`. The
credential itself is never part of that error or of any log line.

The `@qvac/ai-sdk-provider` dependency floor in this package is raised as part of
the ordered agent-stack release cascade — the provider is published first, then
the plugins that depend on the new surface are bumped against the published
version. A feature branch that adds a provider surface therefore leaves the floor
alone and relies on the runtime check above; the release cascade is what turns it
into a manifest guarantee.
