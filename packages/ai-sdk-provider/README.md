# @qvac/ai-sdk-provider

[Vercel AI SDK](https://ai-sdk.dev) provider for the [QVAC](https://qvac.tether.io) local AI runtime.

QVAC is an open-source, cross-platform ecosystem for **local-first, peer-to-peer AI** — LLMs, embeddings, transcription, translation, speech, OCR, and image generation, all running on the user's own hardware. This package implements the native provider contracts for language, embedding, image, file-reference, transcription, and speech operations against a local `qvac sdk serve --openai` runtime. It also re-exports QVAC's model metadata so callers can introspect typed model constants without an HTTP round-trip.

The provider is OpenAI-compatible by construction: the OpenAI-compatible transport is its fallback provider, while the SDK's native custom-provider composition adds QVAC-specific files, transcription, and speech capabilities. Existing OpenAI-shaped chat, completion, embedding, and image requests keep the same wire protocol.

> **Runtime modes:**
>
> - **External** (default): the package wraps a `qvac sdk serve --openai` HTTP endpoint that you run yourself.
> - **Managed** (`mode: 'managed'`): the provider synthesizes an ephemeral config from a model list, then spawns (or reuses) a shared `qvac-sdk serve` on a free port and keeps it alive for as long as anything is using it, reaping it automatically once everyone is done. See [Managed mode](#managed-mode) below. Requires the optional [`@qvac/sdk-tools`](https://www.npmjs.com/package/@qvac/sdk-tools) peer dependency.
>
> See the [QVAC-19194 epic](https://app.asana.com/1/45238840754660/task/1214968611313049).

---

## Install

```bash
bun add @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible
# or: npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible
```

Runtime requirements:

- **Node.js 22 or newer.** Node 20 is not supported.
- **AI SDK 7** (`ai@^7`) and **OpenAI-compatible provider 3** (`@ai-sdk/openai-compatible@^3`).
- **Provider-v4 contracts.** Custom middleware and direct model integrations must use the AI SDK v4 provider interfaces exposed by these versions.
- **ESM-only imports.** Use `import` / dynamic `import()`; CommonJS `require()` is not supported.

`ai` and `@ai-sdk/openai-compatible` are **peer dependencies** — install those compatible major versions alongside the provider.

---

## Quickstart

### 1. Run `qvac sdk serve --openai`

You need [`@qvac/cli`](https://www.npmjs.com/package/@qvac/cli) installed and a minimal config that preloads at least one chat model:

```bash
npm i -g @qvac/cli

cat > qvac.config.json <<'EOF'
{
  "serve": {
    "models": {
      "qwen3-600m": { "model": "QWEN3_600M_INST_Q4", "preload": true }
    }
  }
}
EOF

export QVAC_API_KEY='replace-with-a-random-secret'
qvac sdk serve --openai --no-default --api-key "$QVAC_API_KEY"
```

By default, `qvac sdk serve` listens on `http://127.0.0.1:11435/v1`. `@qvac/cli` 0.18 and earlier default to `11434`.

### 2. Use the provider

```ts
import { createQvac } from '@qvac/ai-sdk-provider'
import { streamText } from 'ai'

const qvac = createQvac({
  baseURL: 'http://127.0.0.1:11435/v1', // match your `qvac sdk serve` port
  apiKey: process.env.QVAC_API_KEY // must match the serve's --api-key value
})

const { textStream } = streamText({
  model: qvac('qwen3-600m'),
  prompt: 'Write a haiku about local-first AI.'
})

for await (const chunk of textStream) {
  process.stdout.write(chunk)
}
```

The provider exposes the same surface as any AI SDK provider:

```ts
qvac('qwen3-600m') // language model (chat)
qvac.chatModel('qwen3-600m') // explicit chat model
qvac.completionModel('qwen3-600m') // legacy completion
qvac.textEmbeddingModel('embed-gemma') // text embeddings
qvac.imageModel('flux-schnell') // image generation
qvac.transcriptionModel('whisper') // speech to text
qvac.speechModel('tts') // text to speech
qvac.files() // local ephemeral file uploads
```

### Local file references

`uploadFile` stores bytes in the running QVAC process and returns a `qvac` provider reference. Passing that reference to a QVAC language model resolves the bytes through the same local runtime immediately before inference. The reference never becomes a cloud URL and expires with QVAC's ephemeral file store.

```ts
import { readFileSync } from 'node:fs'
import { generateText, uploadFile } from 'ai'

const { providerReference } = await uploadFile({
  api: qvac,
  data: readFileSync('./sensor.png'),
  mediaType: 'image/png',
  filename: 'sensor.png'
})

const { text } = await generateText({
  model: qvac('vision'),
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Read the sensor display.' },
        { type: 'file', mediaType: 'image/png', data: providerReference }
      ]
    }
  ]
})
```

### Native speech and transcription

Speech operations use the provider's native model contracts while remaining entirely inside the local QVAC serve:

```ts
import { generateSpeech, transcribe } from 'ai'

const speech = await generateSpeech({
  model: qvac.speechModel('tts'),
  text: 'The sensor temperature is twenty four degrees.',
  voice: 'alloy',
  outputFormat: 'wav'
})

const transcript = await transcribe({
  model: qvac.transcriptionModel('stt'),
  audio: speech.audio.uint8Array,
  providerOptions: {
    qvac: { prompt: 'Sensor terminology' }
  }
})
```

If a complete audio clip occupies part of a Node.js `Buffer`, pass `buffer.subarray(start, end)` to `transcribe` or `uploadFile`. Both send only the selected bytes.

Per-request transcription `prompt` is supported. Language is selected when the QVAC model is loaded, and speech speed, instructions, and language are not consumed by the current local engines; the provider returns structured warnings when callers supply those options.

---

## Managed mode

External mode (above) assumes you've already authored a `qvac.config.json` and have `qvac sdk serve --openai` running in another terminal. **Managed mode removes both steps**: pass `mode: 'managed'` and a list of model constants, and the provider will synthesize an ephemeral config, spawn `qvac-sdk serve` on a free port, wait until it's healthy, and reap it automatically once nothing is using it.

The serve is **shared and self-cleaning**: a second session (or a separate tool) asking for the same models attaches to the already-warm serve instead of paying another cold start, and the serve is torn down by a detached supervisor a few minutes after the last user goes away. You never have to babysit a process — see [Shared serves & lifecycle](#shared-serves--lifecycle).

Managed mode generates a cryptographically random API key for each new serve fleet, stores it in the private managed registry record, and reuses that record's key when attaching to the same fleet. The provider owns this key: a caller-supplied `authorization` header is replaced with the resolved managed key. The key and your requests only go to a listener that has proved it holds that key: a new serve reports the port it bound on a pipe only the provider can read, and every request first runs the serve's `/qvac/identity` challenge on the connection it will use. A process that takes over the port of a crashed serve receives neither. A `serveBinPath` binary without `--ready-fd` fails with `CliUpgradeRequiredError`.

Custom `fetch` wrappers receive requests after managed authorization has been applied. The provider runs the identity challenge through your `fetch` before each request, but it cannot tie the two to one connection, so a serve that dies between them leaves a short window the default transport does not have. Treat the `Authorization` header as secret material and do not log request headers.

```bash
# Managed mode needs the QVAC SDK tools available (optional peer dependency):
npm install @qvac/ai-sdk-provider ai @ai-sdk/openai-compatible @qvac/sdk-tools
```

Earlier releases ran the serve from `@qvac/cli`; install `@qvac/sdk-tools` when upgrading, or managed mode fails with `CliNotFoundError`. A `serveBinPath` that names the `qvac` bin from `@qvac/cli` runs the `@qvac/sdk-tools` peer instead when it is installed.

The managed serve runs with `QVAC_APP_NAME=@qvac/cli`, the app name it used when it ran through `@qvac/cli`, so the model links and KV caches it already has carry over. Set `QVAC_APP_NAME` yourself to run it under another name; the provider then starts its own serve rather than reuse one under the default name.

```ts
import { createQvac } from '@qvac/ai-sdk-provider'
import { generateText } from 'ai'

// `createQvac` is async in managed mode — it resolves once the serve is healthy.
const qvac = await createQvac({
  mode: 'managed',
  models: ['QWEN3_600M_INST_Q4'] // SDK model constant names; first is the default
})

try {
  const { text } = await generateText({
    model: qvac('QWEN3_600M_INST_Q4'), // each constant becomes a same-named alias
    prompt: 'Write a haiku about local-first AI.'
  })
  console.log(text)
} finally {
  await qvac.close() // detaches this session; a shared serve keeps running for others
}
```

The returned provider is an `AsyncDisposable`, so `await using` handles teardown for you:

```ts
await using qvac = await createQvac({ mode: 'managed', models: ['QWEN3_600M_INST_Q4'] })
const { text } = await generateText({ model: qvac('QWEN3_600M_INST_Q4'), prompt: '…' })
// this session detaches at the end of the scope; the serve is reaped once idle
```

### Managed options

```ts
interface QvacManagedOptions {
  mode: 'managed'
  // SDK model constant names, or per-model spec objects (see below). The first
  // entry is the default alias unless one sets `default: true`.
  models: (string | QvacManagedModel)[]
  servePort?: number // default: auto-allocate a free port
  serveHost?: string // default: '127.0.0.1'
  serveStartTimeout?: number // ms to wait for health; default: 180000
  serveBinPath?: string // override the `qvac-sdk` binary; default: resolve @qvac/sdk-tools
  reuse?: boolean // share/reuse a matching serve; default: true (false if servePort is pinned)
  serveIdleTimeout?: number // ms to keep a shared serve after its last user exits; default: 300000
  headers?: Record<string, string>
  fetch?: typeof fetch
}

interface QvacManagedModel {
  name: string // SDK model constant name
  config?: Record<string, unknown> // per-model serve config (ctxSize, reasoningBudget, …)
  preload?: boolean // load at startup; default: true
  default?: boolean // make this the default alias (at most one model)
}
```

The resolved provider also exposes `provider.port`, `provider.pid`, and `provider.baseURL` for diagnostics.

To call the managed serve directly, use `provider.fetch`. It is the transport the provider itself uses: it verifies the serve, adds the key, and recovers from a crash. It always talks to the live serve, whatever origin the URL names:

```ts
await using qvac = await createQvac({ mode: 'managed', models: ['QWEN3_8B_INST_Q4_K_M'] })

const res = await qvac.fetch(`${qvac.baseURL}/models`)
```

The read-only `provider.apiKey` getter returns the key of the serve currently in use, for clients that cannot use `provider.fetch`. Such a client skips the identity check, so if the serve dies, another local process that takes its port can receive the key and the requests. Read the key fresh per request: crash recovery respawns the serve with a new one.

Treat it as secret material. The property is non-enumerable, so `{ ...provider }`, `Object.keys(provider)`, and object dumps never carry it; never log it or hand it to an untrusted process.

Neither the detached runner nor the `qvac-sdk serve` it starts receives the key through argv: both read it from a one-shot `0600` file, so it cannot be recovered from `ps` or `/proc/<pid>/cmdline`. Every `@qvac/sdk-tools` release takes `--api-key-file`, so the argv fallback is reached only behind a `serveBinPath` override that the peer does not replace, whose version cannot be determined.

### Per-model configuration

A bare string keeps the serve defaults. To set serve options per model — most importantly `ctxSize` and `reasoningBudget`, which coding agents need (see [Using with coding agents](#using-with-coding-agents)) — pass a spec object instead. The `config` block is written verbatim into the synthesized `qvac.config.json` for that model:

```ts
const qvac = await createQvac({
  mode: 'managed',
  models: [
    // Agent-capable chat model with a large context window and no reasoning budget.
    {
      name: 'GPT_OSS_20B_INST_Q4_K_M',
      config: { ctxSize: 32768, reasoningBudget: 0 },
      default: true
    },
    // A smaller utility model, loaded lazily, for titles/summaries.
    { name: 'QWEN3_1_7B_INST_Q4', config: { ctxSize: 8192 }, preload: false }
  ]
})
```

Without this, every model uses `qvac-sdk serve`'s defaults — and the default `ctxSize` of 1024 is too small for an agent's tool-laden prompts.

### Shared serves & lifecycle

Managed mode runs `qvac-sdk serve` as a **shared, self-cleaning daemon** so that opening multiple sessions — or several tools at once — doesn't spawn a serve (and reload models into memory) for each one.

- **Fleet key & reuse.** Each managed provider derives a _fleet key_ from its exact serve config (model set + per-model `config` + bind host + `serveBinPath` + a non-default `QVAC_APP_NAME`). `createQvac` reuses any healthy serve with a matching key and only spawns a new one when none exists. Two sessions that request the same models share one process; two that request different models (or different `ctxSize`, host, or `qvac-sdk` binary) each get their own.
- **Detached supervisor.** The serve is owned by a small detached runner — not by your process — so it survives your script exiting and can be shared. The runner reaps the serve once **no consumer process has been alive for `serveIdleTimeout`** (default 5 min). A _consumer_ is a process that called `createQvac` and hasn't `close()`d or exited — liveness is tracked by those processes, **not** by request traffic. This means a tool that connects straight to `baseURL` (OpenCode, Cline, Aider) does **not** by itself keep the serve alive; the process that resolved the `baseURL` must stay alive for the duration (see [Using with coding agents](#using-with-coding-agents)).
- **`close()` detaches, it doesn't kill.** Calling `provider.close()` (or leaving an `await using` scope) deregisters _your_ session. A serve still in use by another session keeps running; an unused one is reaped after the idle timeout. An abrupt exit (Ctrl-C, crash) is handled too — the runner prunes dead consumers automatically.
- **Crash recovery.** If the underlying serve is gone when a request goes out, or something else answers on its port, the provider's `fetch` transparently re-resolves — reattaching to a healthy serve or spawning a fresh one — and retries that request once. Only a request that was never sent is retried, so the provider never replays a completion the serve had already begun processing. The AI SDK's own `maxRetries` still applies on top; set it to `0` to rule that out. If the replacement cannot start, the request fails with the startup error (such as `ServeSpawnFailedError`); if the serve still cannot be verified, it fails with a `ServeUnverifiedError` as its `cause`.
- **Stalled serves.** On the default transport, a request without an `abortSignal` fails once the serve has been silent for 5 minutes. With one, it waits until the signal fires; a `Request` passed to `fetch` always carries one. A custom `fetch` sets its own limits.
- **Private serves.** Pass `reuse: false` (or pin `servePort`) to force a dedicated serve that is **not** shared and is reaped as soon as your process exits.
- **Self-healing registry.** Records live under `~/.qvac/managed-serves/`. Every `createQvac` first sweeps the registry, dropping dead records and terminating any serve whose runner has died — so a hard crash can never strand a process or wedge reuse. The sweep also reaps serves left behind by a provider version that predates managed authentication (their records carry no key, so they are probed anonymously and shut down rather than left listening unauthenticated), and removes abandoned one-shot runner handoff files once no runner could still be waiting to read one.

### Behaviour notes

- **Startup is gated on model preload.** `qvac-sdk serve` does not open its port until every preloaded model is ready, and a cold P2P download can take minutes — hence the generous default `serveStartTimeout`. Raise it for large models.
- **External mode pays nothing.** The managed subsystem (and its `node:child_process` / `@qvac/sdk-tools` resolution) is dynamically imported only when `mode: 'managed'` is set.
- **Node 22+ and Bun.** The managed subsystem uses only portable `node:` APIs — no Bun-specific calls.
- **Typed errors.** Managed mode throws structured errors you can `instanceof`-check: `UnknownManagedModelError`, `DuplicateManagedModelError`, `MultipleDefaultManagedModelsError`, `CliNotFoundError`, `ServeStartTimeoutError`, `ServeSpawnFailedError`, `ServeExitedError`, `CliUpgradeRequiredError`, `ServeUnverifiedError`, `ServeConnectionLostError`, and `ServeResponseTimeoutError` (all extending `QvacManagedModeError`, with a `.code` from `QvacManagedErrorCode`). The last three arrive as the `cause` of a `TypeError: fetch failed`, the shape `fetch` itself uses; once a response has started, reading its body rejects instead. They're exported from the package root.

---

## Using with coding agents

QVAC's primary v1 use case is wiring local AI into coding agents (OpenCode, Cline, Aider, Continue, Roo). The OpenAI-compatible bridge works end-to-end, but a few `qvac sdk serve` behaviours need explicit configuration before an agent harness will feel right.

### 1. Same-model requests queue instead of failing

Coding agents routinely fire concurrent requests — typically a main chat completion plus a title, summary, or compaction call. `qvac sdk serve` now queues same-model completion requests per loaded model context, so an agent can point both chat and utility calls at one serve alias and the utility call will wait its turn instead of failing with a native job-lock collision.

```json
// qvac.config.json — agent-friendly setup
{
  "serve": {
    "models": {
      "qwen3-8b-chat": {
        "model": "QWEN3_8B_INST_Q4_K_M",
        "preload": true,
        "config": {
          "ctxSize": 16384,
          "reasoningBudget": 0
        }
      }
    }
  }
}
```

Then point your harness at the alias. For OpenCode 2.x, the session model and the `title` agent can use the same local model:

```json
// opencode.json
{
  "model": "qvac/qwen3-8b-chat",
  "agents": { "title": { "model": "qvac/qwen3-8b-chat" } }
}
```

You can still give the `title` agent a separate, lighter model if you want title calls to avoid waiting behind the main chat decode, but it is no longer required for correctness.

**Managed-mode equivalent.** Instead of hand-authoring `qvac.config.json` and running `qvac sdk serve` yourself, let [managed mode](#per-model-configuration) synthesize the same agent-friendly config and spawn the serve on a free port. Point OpenCode at the resolved `baseURL`:

OpenCode fires the main `build` completion and the `title`/summary completion concurrently against the one alias; the per-model queue (section 1) serializes them instead of failing on a job-lock collision.

> **Keep the resolving process alive while the agent runs.** Liveness is tracked by _consumer processes_ — the ones that called `createQvac` — not by HTTP traffic. OpenCode connects straight to `baseURL`, so it is invisible to the idle reaper. If your setup script writes `opencode.json` and then **exits**, it deregisters the only consumer and the serve is reaped after `serveIdleTimeout`, even mid-session. Run the agent as a child of the process that holds the provider open, and let `await using` detach on exit:

```ts
import { spawn } from 'node:child_process'

await using qvac = await createQvac({
  mode: 'managed',
  models: [{ name: 'QWEN3_8B_INST_Q4_K_M', config: { ctxSize: 32768, reasoningBudget: 0 } }]
})
// Write opencode.json against the managed serve once:
//   providers.qvac.settings.baseURL = qvac.baseURL  (e.g. http://127.0.0.1:5xxxx/v1)
//   model = agents.title.model = "qvac/QWEN3_8B_INST_Q4_K_M"

// Run OpenCode as a child; this process stays alive (= a live consumer) until it exits.
const agent = spawn('opencode', { stdio: 'inherit' })
await new Promise<void>((resolve) => agent.on('exit', () => resolve()))
// Leaving the `await using` scope detaches; the shared serve is idle-reaped a few minutes later.
```

If you genuinely need the serve to outlive every QVAC-aware process (several independent tools attaching over time), keep a dedicated long-lived holder process open, or pin a `servePort` and run `qvac sdk serve` yourself in [external mode](#external-mode).

### 2. `ctxSize` defaults to 1024 — too small for agents

The default LLM `ctxSize` is 1024 tokens, which is fine for short chats and unusable for coding agents: a typical OpenCode message ships 10–15 tool definitions plus a system prompt, easily 2–4k tokens before the user's first message lands. Set `ctxSize` explicitly per model (`16384` is a sensible default for chat; use 8192+ for a separate utility model that handles summaries or compaction) or you'll see context fills and truncated responses well before the model misbehaves.

### 3. `reasoningBudget: 0` to suppress `<think>` blocks

Reasoning-tuned models (Qwen3, DeepSeek-R1, etc.) emit `<think>…</think>` blocks before their final answer. Hosts that lack a reasoning channel render them verbatim in the chat UI, which looks broken and burns latency on tokens the user never sees. Set `reasoningBudget: 0` per model to disable reasoning at the addon level — cleaner output, meaningfully faster responses.

### 4. Local-model capability is the real ceiling

The integration is plumbing — your local-model choice decides whether an agent actually works. Empirical findings from `qvac sdk serve` + OpenCode testing:

- **Q4-quantized 4B/8B Qwen3-Instruct** can hold a conversation but won't reliably _invoke_ tools. The model will say "let me search the docs" without emitting a tool call, then fabricate an answer.
- **Cloud Qwen3.5-9B** (full precision, e.g. via OpenRouter) calls tools aggressively but still hallucinates content from tool results.
- Reliable local tool use generally needs **≥14B parameters and coder/agent post-training** (e.g. `GPT_OSS_20B_INST_Q4_K_M` from the catalog, future Qwen3-Coder variants). Plain Instruct tunes at 4–8B sizes are not reliable agent backends.

This is an industry-wide reality for local AI, not specific to QVAC. Calibrate user expectations accordingly when documenting QVAC integrations for downstream harnesses.

---

## Default base URL

```ts
const qvac = createQvac() // uses DEFAULT_BASE_URL
```

The default `baseURL` is `http://127.0.0.1:11435/v1`, the `qvac sdk serve` default port. Against `@qvac/cli` 0.18 or earlier, which listen on `11434`, pass `baseURL` explicitly or start the serve with `--port 11435`.

In external mode, the provider's default `apiKey` is the literal string `'qvac'`. If `qvac sdk serve` was started with `--api-key`, pass that exact key to `createQvac`; otherwise authenticated requests are rejected. Managed mode does not use this default: it generates and owns a random key for the spawned serve.

---

## Model metadata

QVAC ships a typed catalog of every model registered in its P2P registry. The metadata is codegen'd from the registry at build time and committed to the package, so you can introspect models **without** an HTTP call to `/v1/models`:

```ts
import { models, allModels } from '@qvac/ai-sdk-provider'

models.QWEN3_4B_INST_Q4_K_M.endpointCategory // 'chat' (compile-time known)
models.WHISPER_EN_TINY_Q8_0.endpointCategory // 'transcription'

for (const m of allModels) {
  console.log(`${m.name} (${m.endpointCategory}, ${m.expectedSize} bytes)`)
}
```

Each constant satisfies `ModelConstant<TEndpoint>` where `TEndpoint` is one of:

```ts
type EndpointCategory =
  | 'chat'
  | 'embedding'
  | 'transcription'
  | 'audio-translation'
  | 'translation'
  | 'speech'
  | 'ocr'
  | 'image'
```

The catalog is **codegen'd from the live QVAC P2P registry** at build time and committed to the package, covering chat (`llamacpp-completion`), embeddings (`llamacpp-embedding`), transcription (`whispercpp-transcription`, `parakeet-transcription`), translation (`nmtcpp-translation`), speech (`onnx-tts`, `tts-ggml`), OCR (`ggml-ocr`), and image generation (`sdcpp-generation`). Regenerate against the live registry with:

```bash
npm run update-models     # writes src/models/constants.ts + models/history/<sha>.txt
npm run check-models      # CI drift check; fails if regen would change anything
```

Registry entries for engines without an OpenAI-shaped surface (VAD, classification, VLA, …) are filtered out at codegen time. `check-models` runs in CI so the committed catalog cannot drift from the registry without a deliberate regen commit.

---

## API

### `createQvac(options?): QvacProvider | Promise<ManagedQvacProvider>`

Factory returning a branded Vercel AI SDK provider. The return type depends on `mode`:

- **External** (default): returns a `QvacProvider` **synchronously**. Wraps `createOpenAICompatible` with QVAC defaults.
- **Managed** (`mode: 'managed'`): returns a `Promise<ManagedQvacProvider>` that resolves once the spawned `qvac-sdk serve` is healthy. See [Managed mode](#managed-mode).

```ts
interface QvacExternalOptions {
  mode?: 'external' // default
  baseURL?: string // default: see Default base URL
  apiKey?: string // default: 'qvac'
  headers?: Record<string, string> // default: {}
  fetch?: typeof fetch // default: globalThis.fetch
}
```

For `QvacManagedOptions` and the `ManagedQvacProvider` shape, see [Managed options](#managed-options).

### `qvac`

A default `createQvac()` instance with all defaults. Convenient for quick scripts; **explicit `createQvac({ baseURL })` is recommended** until the default `baseURL` is finalized.

### `models`, `allModels`, `ModelConstant`, `EndpointCategory`

Re-exported model metadata. See [Model metadata](#model-metadata) above.

---

## Compared to plain `@ai-sdk/openai-compatible`

This package is a thin wrapper. Mechanically `createQvac({ baseURL })` is equivalent to:

```ts
createOpenAICompatible({
  name: 'qvac',
  baseURL,
  apiKey: 'qvac'
})
```

You get the QVAC branded export, the typed model metadata, the [`mode: 'managed'`](#managed-mode) auto-spawn / supervise surface, and a discoverable handle for the [`models.dev`](https://models.dev) catalog (so QVAC shows up in `/connect` for OpenCode and other catalog consumers).

---

## License

Apache-2.0 © [Tether Data, S.A. de C.V.](https://tether.io)
