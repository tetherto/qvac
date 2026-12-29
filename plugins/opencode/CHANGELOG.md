# Changelog

## [0.6.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.6.0

The plugin now starts its local server from `@qvac/sdk-tools` instead of `@qvac/cli`, and moves to `@qvac/ai-sdk-provider` 0.16. The `qwen4-35b-a3b` and `deepseek-v4.1-flash` model ids now download the registry's current files.

## Breaking Changes

### The server runs from `@qvac/sdk-tools`

The plugin depends on `@qvac/sdk-tools@^0.24.0` and `@qvac/ai-sdk-provider@^0.16.0`, and no longer on `@qvac/cli`. It starts `qvac-sdk serve` instead of `qvac serve`. Installing or updating the plugin pulls in `@qvac/sdk-tools`, so a default configuration needs no change.

A `serveBinPath` set to the `qvac` bin from `@qvac/cli` runs the bundled `@qvac/sdk-tools` instead, since `@qvac/cli` no longer runs `qvac serve` at the top level. Any other `serveBinPath` must point at a `qvac-sdk` executable. The server keeps the `@qvac/cli` app name, so the model links and KV caches from earlier releases carry over.

The plugin now writes its serve config with camelCase keys (`ctxSize`, `reasoningBudget`), the only form `@qvac/sdk` 0.28 accepts.

## Model Changes

Two friendly ids now resolve to different registry files, which download on the next start:

- `qwen4-35b-a3b` resolves to `QWEN4_35B_A3B_MULTIMODAL_UD_Q4_K_M_SHARD`.
- `deepseek-v4.1-flash` resolves to `DEEPSEEK_V4_1_FLASH_1214_552B_A16B_MULTIMODAL_AD_MXFP4_SHARD`.

## [0.5.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.5.3

This release lets the local model read image attachments, answers the first prompt of a session much sooner, and adds ten more friendly model ids. It also moves the plugin to `@qvac/cli` 0.23 and `@qvac/ai-sdk-provider` 0.15.

## Features

### Image attachments

The plugin used to report its model as text-only, so OpenCode refused image attachments. For models that have a projection model, such as the Qwen3.5, Qwen3.6 and Gemma4 families, the plugin now loads it next to the chat model and reports image input. The server reads PNG and JPEG images sent inline on user messages. Any other image, such as another format or a remote URL, is replaced with a short text note so it does not fail the rest of the session.

Existing installs download the projection model on their next start, about 0.9 GB for `qwen3.5-9b`, and the model is not ready until that finishes. A new `images` option, on by default, controls this. Set `images: false` (or `QVAC_IMAGES=0`) to skip the download and keep the model text-only. On a machine with no network, set it, or the start waits for the whole `readyTimeoutMs`. If the server cannot start or load the model with its projection model, the plugin starts it again text-only.

```json
{ "model": "qwen3.5-9b", "images": false }
```

### A faster first answer

The first answer of a session used to wait behind OpenCode's session-title request, which ran with reasoning on. The model now has a `no-reasoning` variant, `qvac/<model>#no-reasoning`, and with `setDefaultModel` on the plugin points OpenCode's `title` agent at it unless that agent already has a model. In testing with `qwen3.5-9b`, the first answer of a new session went from 25 to 36 seconds down to about 3 seconds.

### Ten more friendly model ids

The `model` option accepts ten more friendly ids from the shared catalog: `qwen3.8-27b`, `qwen3.8-flash-next`, `qwen4-35b-a3b`, `gpt-oss-120b`, `kat-coder-v2.5-dev`, `inkling-2-mini`, `ternary-bonsai-2.5-27b`, `glm-5.3-flash`, `deepseek-v4-flash` and `deepseek-v4.1-flash`. The README's model table gives each one's download size and the hardware it needs. The largest ones need server-class hardware.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.15.0` and `@qvac/cli@^0.23.0`. `@qvac/cli` 0.23 deprecates its SDK commands and forwards `qvac serve` to the new `@qvac/sdk-tools` package. The plugin still starts the server the same way, and the server it runs is now `@qvac/sdk-tools` 0.23 on `@qvac/sdk` 0.27. The deprecation warning `qvac` prints goes to the server's stderr and does not affect requests.

## [0.5.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.5.2

This patch aligns the plugin's dependency ranges with `@qvac/cli` 0.22 and `@qvac/ai-sdk-provider` 0.14. Plugin code is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.14.0` and `@qvac/cli@^0.22.0`. A 0.x caret range does not cross a minor, so the 0.5.1 ranges would not install CLI 0.22 or provider 0.14.

## [0.5.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.5.1

This patch aligns the plugin's dependency ranges with `@qvac/cli` 0.21 and `@qvac/ai-sdk-provider` 0.13. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.13.0` and `@qvac/cli@^0.21.0`. A 0.x caret range does not cross a minor, so the 0.5.0 ranges would not install CLI 0.21 or provider 0.13.

## [0.5.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.5.0

This release lets an OpenCode session keep its KV cache across tool calls, and moves the plugin onto `@qvac/cli` 0.20 and `@qvac/ai-sdk-provider` 0.12.1.

## Features

### Each session keeps its cache across tool calls

The plugin now marks the models it registers as supporting `prompt_cache_key`. An OpenCode version that reads that flag sends its session id with every chat request, and `qvac serve` 0.20 uses it to name the session's KV cache. Before, the cache was found by hashing the message history, which stops matching once the history ends in a tool call, so every step of an agent loop re-read the whole prompt. Now a step after a tool result only evaluates the new messages.

Nothing needs configuring. Requests without the key keep the automatic cache.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.12.1` and `@qvac/cli@^0.20.0`. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.19.0` would not install 0.20, which is the first CLI that accepts the key on `/v1/chat/completions`.

## [0.4.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.4.0

This release moves the plugin to the OpenCode 2.x plugin API. OpenCode 2.x does not run V1 plugins, so 0.3.x does nothing there; 0.4.0 restores the managed `qvac serve`, the `qvac` provider and the default model on OpenCode 2.x. It also adds `serveBinPath`, for running the serve through your own `qvac` executable, and moves the plugin onto `@qvac/cli` 0.19 and `@qvac/ai-sdk-provider` 0.12.

## Breaking Changes

### OpenCode 2.x Only, With the New Plugin Config Shape

0.4.0 requires OpenCode 2.x. OpenCode 1.x skips it with a version message, so stay on the 0.3 line there by pinning `@qvac/opencode-plugin@0.3`.

Plugins are now listed under `plugins`, and each entry is an object with `package` and `options` instead of a `[name, options]` tuple.

**Before:**

```json
{ "plugin": [["@qvac/opencode-plugin", { "model": "qwen3.5-2b" }]] }
```

**After:**

```json
{
  "plugins": [{ "package": "@qvac/opencode-plugin", "options": { "model": "qwen3.5-2b" } }]
}
```

`setDefaultModel` now sets only the default model. OpenCode 2.x has no small-model setting for plugins.

### The Managed Serve Stops With the Project

The plugin no longer installs its own `SIGINT`, `SIGTERM` and exit handlers. OpenCode stops the managed `qvac serve` when it unloads the project: after 60 minutes without session activity (`experimental.location_idle_timeout`), or when the OpenCode service stops.

### Dependency Alignment

Installs now resolve `@qvac/cli@^0.19.0` and `@qvac/ai-sdk-provider@^0.12.0`, so the managed serve runs CLI 0.19. A 0.x caret range does not cross a minor, so a project pinned to CLI 0.18 has to move with the plugin.

## New APIs

### Run the Serve Through Your Own Executable

The `serveBinPath` option, or the `QVAC_SERVE_BIN_PATH` environment variable, points the managed serve at an absolute path to a `qvac` executable instead of the bundled `@qvac/cli`. Use it to wrap the serve, for example to capture its output.

```json
{
  "plugins": [
    {
      "package": "@qvac/opencode-plugin",
      "options": { "serveBinPath": "/abs/path/qvac-serve-wrapper.sh" }
    }
  ]
}
```

```bash
QVAC_SERVE_BIN_PATH=/abs/path/qvac-serve-wrapper.sh opencode
```

The path must be absolute, and an empty value keeps the bundled CLI. With `serveBinPath` set, the serve key is passed on the command line as `--api-key`, since a custom executable may not support `--api-key-file`. Other local users can read it there, so use this only on single-user machines such as CI runners.

## Features

The models the plugin registers with OpenCode now declare text input and output with tool support, a context limit equal to the configured context size, and an output limit of 32,000 tokens or the context size when that is smaller.

## Documentation

The README's shutdown description and the model catalog's default port (11435, the `qvac serve` default since CLI 0.19) are corrected.

## [0.3.6]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.6

This patch moves the OpenCode plugin onto `@qvac/cli` 0.18 and `@qvac/ai-sdk-provider` 0.11.0. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.11.0` for managed mode, whose optional CLI peer is `^0.18.0`
- `@qvac/cli@^0.18.0` for the managed serve, which runs on `@qvac/sdk` 0.23

The two move together. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.17.0` would not install 0.18.

## [0.3.5]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.5

This patch moves the OpenCode plugin onto `@qvac/cli` 0.17 and `@qvac/ai-sdk-provider` 0.10.1. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.10.1` for managed mode, whose optional CLI peer is `^0.17.0`
- `@qvac/cli@^0.17.0` for the managed serve

The two move together. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.16.0` would not install 0.17.

## [0.3.4]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.4

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.10 and `@qvac/cli` 0.16, so managed installs resolve a provider and CLI that agree on the SDK 0.22 line.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.10.0` for managed mode, which narrows its optional CLI peer to `^0.16.0`
- `@qvac/cli@^0.16.0` for that serve

The two floors have to move together. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.15.0` will not install 0.16.

Plugin behavior is unchanged. No plugin source changed in this release.

## [0.3.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.3

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.9 and `@qvac/cli` 0.15, so managed installs resolve a provider and CLI that agree on the SDK 0.21 line.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.9.0` for managed mode, which narrows its optional CLI peer to `^0.15.0`
- `@qvac/cli@^0.15.0` for that serve

The two floors have to move together. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.14.0` will not install 0.15.

Plugin behavior is unchanged. No plugin source changed in this release.

## [0.3.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.2

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.8 and `@qvac/cli` 0.14, so managed installs resolve a provider and CLI that agree on the SDK 0.20 line.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.8.0` for managed mode, which narrows its optional CLI peer to `^0.14.0`
- `@qvac/cli@^0.14.0` for that serve

The two floors have to move together. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.13.0` will not install 0.14. Publish this cut after provider 0.8.0 and CLI 0.14.0 are on npm.

Plugin behavior is unchanged. No plugin source changed in this release.

## [0.3.1]

Release Date: 2026-09-07

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.1

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.7 and `@qvac/cli` 0.13, so managed installs resolve a provider and CLI that agree on how a serve is launched.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.7.0` for managed mode, which launches `qvac serve --openai --no-default` and narrows its own optional CLI peer to `^0.13.0`
- `@qvac/cli@^0.13.0` for that serve, which mounts the serve surfaces as extensions and deprecates the `qvac serve openai` subcommand

The two floors have to move together. Provider 0.7 refuses a CLI on the 0.10–0.12 lines, so a plugin that asked for `@qvac/cli@^0.12.0` alongside it would leave the install unresolvable. Installs that pin `@qvac/cli` to `0.12.x` need to move to `0.13.x` with the plugin, since a 0.x caret range does not cross a minor.

Provider 0.7 also carries the streamed file-upload fixes released in 0.6.2, so upgrading from a 0.6.1-era install picks those up here.

Plugin behavior is unchanged: the host still starts a managed QVAC serve, injects the OpenAI-compatible `qvac` provider, and keeps the existing compatibility shim. No plugin source changed in this release — the serve launch command lives in the provider.

## [0.3.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.3.0

This release pairs the plugin with the `@qvac/cli` 0.12 line. The SDK removed the dynamic tools mode, so the plugin no longer pins the field that used to select it — a behaviour-neutral change on its own, but one that ties this version to the newer host.

## Breaking Changes

### Requires the @qvac/cli 0.12 line

The plugin stops sending `toolsMode: 'static'` in the managed serve's model configuration. The SDK removed that field from its llamacpp config schema, and passing it now fails validation rather than being quietly ignored. A `0.2.x` plugin therefore cannot drive a `@qvac/cli` 0.12 / `@qvac/sdk` 0.18 serve, so the plugin and its host must move together — a normal `npm install` of this package does that.

Nothing changes about how tools are handled. `static` was the only mode this plugin ever selected, and it is now the sole behaviour: tool definitions are always prepended after the system message.

## Dependency Alignment

Installs now resolve:

- `@qvac/cli@^0.12.0` for `qvac serve` (SDK 0.18 runtime), which also brings the serve model catalog and lazy loading of models configured with `preload: false`
- `@qvac/ai-sdk-provider@^0.6.0` for managed mode, unchanged — the range already covers the 0.6.1 peer-range release

## [0.2.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.2.0

The managed serve the plugin starts is now authenticated, and the host that proxies to it has been hardened. Requests are pinned to a loopback upstream, hop-by-hop headers are no longer relayed, and a managed serve that fails to start now returns an error instead of leaving requests waiting.

## Breaking Changes

### The host handshake carries a session token, not the serve key

The private handshake between the plugin and its managed serve host now passes a per-session `proxyToken` instead of the managed serve's own API key. The host authenticates incoming proxy requests with that token and applies the real serve credential itself, so the serve key never leaves the host process.

This is internal to the plugin and its bundled host; no configuration changes. A plugin and a host from different releases cannot hand off to each other, so upgrade them together — which a normal `npm install` of this package does.

## Reliability

### A failed managed startup fails the request

If the managed provider cannot start — for example because the resolved provider is too old to expose the serve credential — proxied requests used to wait indefinitely on a readiness promise that would never settle. They now reject with a `503` naming the cause. Stopping the host while a startup is still in flight releases anything queued behind it rather than dropping the connections silently.

A host that exits after a successful handshake also now writes a line to stderr saying the `qvac` provider is gone and that OpenCode needs restarting, instead of failing quietly on the next request.

## Security

### The proxy will only talk to a loopback upstream

The host verifies that the managed serve it was handed is on a loopback address before forwarding anything to it, and refuses with an `UntrustedUpstreamError` otherwise. Hop-by-hop headers such as `proxy-connection` and `proxy-authorization` are stripped from forwarded requests, and `content-length` is always recomputed rather than copied from the incoming request.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.6.0` for managed mode, which generates and enforces the serve API key
- `@qvac/cli@^0.11.0` for `qvac serve` (SDK 0.17 runtime), the first CLI that accepts `--api-key-file` and so keeps the bearer key out of the process command line

## [0.1.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.1.2

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.5 and `@qvac/cli` 0.10 so managed local serves pick up the CLI 0.10 / SDK 0.17 runtime.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.5.0` for managed mode
- `@qvac/cli@^0.10.0` for `qvac serve` (SDK 0.17 runtime)

Plugin behavior is unchanged: the host still starts managed QVAC serve, injects the OpenAI-compatible `qvac` provider, and keeps the existing compatibility shim.

## [0.1.1]

Release Date: 2026-07-27

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.1.1

This patch moves the OpenCode plugin onto `@qvac/ai-sdk-provider` 0.4 and `@qvac/cli` 0.9 so managed local serves pick up the AI SDK 7 provider and the latest CLI / SDK fixes.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.4.0` for managed mode
- `@qvac/cli@^0.9.0` for `qvac serve` (SDK 0.16 runtime)
- `@ai-sdk/openai-compatible@^3.0.0` and `ai@^7.0.0` for the AI SDK 7 peer graph

Node.js 22 or newer is required. Plugin behavior is unchanged: the host still starts managed QVAC serve, injects the OpenAI-compatible `qvac` provider, and keeps the existing compatibility shim.

## [0.1.0]

Release Date: 2026-06-16

📦 **NPM:** https://www.npmjs.com/package/@qvac/opencode-plugin/v/0.1.0

The first public release of `@qvac/opencode-plugin` — a turnkey [OpenCode](https://opencode.ai) plugin that runs a local, fully managed QVAC serve so `opencode` works against on-device models with no second terminal and no manual server.

---

## Introducing `@qvac/opencode-plugin`

Add the plugin to a project's `opencode.json` and `opencode` brings up a managed `qvac serve` by itself, points OpenCode at it, and tears it down on exit:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["@qvac/opencode-plugin"]
}
```

```bash
opencode          # interactive — uses qvac/qwen3.5-9b by default
opencode run "…"  # one-shot — works too (no startup race)
```

No `provider` block, no second terminal, no `QVAC_MODEL=` prefix.

## How it works

1. On startup the plugin spawns a **host** child process in a real Node/Bun runtime. OpenCode runs plugins inside its own compiled binary, whose `process.execPath` is the editor — not a JS runtime — so managed mode cannot spawn its detached supervisor from there. The host provides a real runtime and ensures the serve is reaped even if OpenCode is killed hard.
2. The host starts a small local proxy and immediately reports it is listening — **before** the model downloads. The plugin injects an OpenAI-compatible `qvac` provider pointed at the proxy and returns, so `opencode run` never trips OpenCode's startup timeout. The model loads in the background; the first turn waits on it (a slow cold turn, not a failure).
3. The host runs `createQvac({ mode: 'managed' })` from [`@qvac/ai-sdk-provider`](https://www.npmjs.com/package/@qvac/ai-sdk-provider), which brings up a shared, idle-reaped serve on an auto-allocated port.

Multiple OpenCode windows **share one serve** (the provider's `reuse` default): the detached runner owns the loaded model and reaps it a few minutes after the last session leaves, so a second window doesn't reload the model.

## Model ids

You pick a friendly, models.dev-style id (`qwen3.5-9b`) and that exact id flows through the whole stack — OpenCode's model picker (`qvac/qwen3.5-9b`) and the request `model` field. The verbose QVAC constant (`QWEN3_5_9B_MULTIMODAL_Q4_K_M`) stays an internal detail of the serve; the friendly-id → constant mapping lives in `@qvac/ai-sdk-provider`'s catalog.

| models.dev id  | QVAC constant                    |
| -------------- | -------------------------------- |
| `qwen3.5-0.8b` | `QWEN3_5_0_8B_MULTIMODAL_Q4_K_M` |
| `qwen3.5-2b`   | `QWEN3_5_2B_MULTIMODAL_Q4_K_M`   |
| `qwen3.5-4b`   | `QWEN3_5_4B_MULTIMODAL_Q4_K_M`   |
| `qwen3.5-9b`   | `QWEN3_5_9B_MULTIMODAL_Q4_K_M`   |

## Configuration

Options resolve from (lowest to highest precedence) built-in defaults, a project `qvac.json`, the `opencode.json` plugin-tuple options, and `QVAC_*` environment variables:

| Option            | Env                      | Default      | Meaning                                                       |
| ----------------- | ------------------------ | ------------ | ------------------------------------------------------------- |
| `model`           | `QVAC_MODEL`             | `qwen3.5-9b` | friendly id or a raw QVAC constant                            |
| `ctxSize`         | `QVAC_CTX_SIZE`          | `32768`      | serve context window                                          |
| `reasoningBudget` | `QVAC_REASONING_BUDGET`  | `-1`         | `-1` = reasoning on, `0` = off                                |
| `tools`           | `QVAC_TOOLS`             | `true`       | enable the tool-calling chat template                         |
| `shim`            | `QVAC_SHIM`              | `true`       | apply the OpenAI-compat transforms                            |
| `runtime`         | `QVAC_RUNTIME`           | auto         | path to the node/bun runtime that hosts the serve             |
| `readyTimeoutMs`  | `QVAC_READY_TIMEOUT_MS`  | `1800000`    | budget for the serve to become healthy, incl. a cold download |
| `setDefaultModel` | `QVAC_SET_DEFAULT_MODEL` | `true`       | force `qvac/<model>` as the project default                   |
| `debug`           | `QVAC_DEBUG`             | `false`      | mirror host milestones + per-request traces to stderr         |

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": [["@qvac/opencode-plugin", { "model": "qwen3.5-2b" }]]
}
```

## The `shim` option

`@ai-sdk/openai-compatible` (which OpenCode speaks) and QVAC serve disagree on two points today, so the host runs a small in-process proxy that bridges them:

- **array `content`** — the AI SDK sends `content` as an array of typed parts; serve currently accepts only a string, so the proxy flattens text parts.
- **reasoning** — with reasoning on, the model emits `<think>…</think>` inline on the content channel; the proxy re-routes that to `reasoning_content` so OpenCode shows a collapsed "Thought" block instead of raw tags.

Both are stopgaps for serve gaps. Set `shim: false` (or `QVAC_SHIM=0`) to turn the transforms off once serve closes those gaps; the proxy itself stays (it is what lets startup return before the model finishes loading).

## Requirements

- [`@qvac/ai-sdk-provider@^0.2.2`](https://www.npmjs.com/package/@qvac/ai-sdk-provider) for managed mode (its `^0.6.0 || ^0.7.0` CLI peer range is what unlocks CLI 0.7).
- [`@qvac/cli@^0.7.0`](https://www.npmjs.com/package/@qvac/cli) so the host can run `qvac serve` (resolved by the provider's managed mode).
