# @qvac/inference

The inference engine of the QVAC SDK. It runs directly on the [Bare runtime](https://bare.pears.com), and its browser entry runs in a Web Worker with browser-compatible addon packages. Native GGML RPC remains an opt-in Bare capability. You register the inference engines you need and call the same API surface as `@qvac/sdk`.

> _Part of the **QVAC** ecosystem_
>
> [Home](https://qvac.tether.io/) •
> [Docs](https://docs.qvac.tether.io/) •
> [Support](https://discord.com/channels/1425125849346216029/1445400675189264516) •
> [Discord](https://discord.com/invite/tetherdev)

## Why this exists

`@qvac/inference` is the engine layer of the SDK, written in TypeScript: the client API, request engine, and plugin system. `@qvac/sdk` launches it in the runtime-specific worker used by Node, Electron, Expo, Pear, or a browser. It replaces the deprecated `@qvac/bare-sdk` package (last release 0.18.2).

`@qvac/inference` ships no plugins by default and has no required model or RPC server addon dependencies. Model addons are optional peers; RPC serving uses an explicitly registered provider. You install only the addon packages your app registers, so the resulting binary scales with the engines and services you actually assemble.

## Requirements

- Bare consumers need the `bare` version declared in `engines`.
- Browser consumers need OPFS, Web Locks, `fetch`, and a Dedicated Worker. Call `prepareBrowserRuntime()` from `@qvac/inference/browser` before initializing the engine.

The package ships compiled JavaScript with type declarations; when working from source, run `npm run build` first.

## Install

```bash
npm install @qvac/inference @qvac/translation-nmtcpp
```

Replace `@qvac/translation-nmtcpp` with the addon packages backing the plugins you register (see the table below).

## Usage

Assemble an explicit plugin set with `plugins([...])`, which returns the API bound to those engines:

```js
import { plugins } from '@qvac/inference'
import { nmtPlugin } from '@qvac/inference/nmtcpp-translation/plugin'

const sdk = plugins([nmtPlugin])

const result = await sdk.translate({
  modelId: 'my-model',
  text: 'Hello world',
  sourceLang: 'en',
  targetLang: 'fr'
})
```

Or register plugins imperatively and import the operations directly:

```js
import { registerPlugin, loadModel, completion, LLAMA_3_2_1B_INST_Q4_0 } from '@qvac/inference'
import { llmPlugin } from '@qvac/inference/llamacpp-completion/plugin'

registerPlugin(llmPlugin)

const modelId = await loadModel({ modelSrc: LLAMA_3_2_1B_INST_Q4_0 })
const run = completion({ modelId, history: [{ role: 'user', content: 'Hi' }] })
```

Model operations require a registered model plugin. RPC discovery needs no model plugin or server provider; serving requires an explicitly registered server provider.

The [Bare serving example](examples/rpc-server.ts)
shows explicit registration and cleanup with `@qvac/ggml-rpc-server`.

## Capability to addon package

| Plugin subpath                                        | Addon package                    |
| ----------------------------------------------------- | -------------------------------- |
| `@qvac/inference/llamacpp-completion/plugin`          | `@qvac/llm-llamacpp`             |
| `@qvac/inference/llamacpp-embedding/plugin`           | `@qvac/embed-llamacpp`           |
| `@qvac/inference/llamacpp-decision/plugin`            | `@qvac/decision-ggml`            |
| `@qvac/inference/whispercpp-transcription/plugin`     | `@qvac/transcription-whispercpp` |
| `@qvac/inference/bci-whispercpp-transcription/plugin` | `@qvac/bci-whispercpp`           |
| `@qvac/inference/parakeet-transcription/plugin`       | `@qvac/transcription-parakeet`   |
| `@qvac/inference/nmtcpp-translation/plugin`           | `@qvac/translation-nmtcpp`       |
| `@qvac/inference/tts-ggml/plugin`                     | `@qvac/tts-ggml`                 |
| `@qvac/inference/ggml-ocr/plugin`                     | `@qvac/ocr-ggml`                 |
| `@qvac/inference/sdcpp-generation/plugin`             | `@qvac/diffusion-cpp`            |
| `@qvac/inference/ggml-vla/plugin`                     | `@qvac/vla-ggml`                 |
| `@qvac/inference/ggml-classification/plugin`          | `@qvac/classification-ggml`      |

Translating with a completion model also needs `@qvac/langdetect-text`, which
resolves language names and detects the source language when `from` is omitted.

## MOSS engines and memory fit

`@qvac/tts-ggml` carries two desktop batch engines for `textToSpeech`.
Load MOSS-SoundEffect with `modelType: 'tts-ggml'` and
`modelConfig: { ttsEngine: 'moss-sfx' }`; the primary source is its single
GGUF. With an `AUDIOGEN_MOSS_SFX_V2_*` constant, pass its `.src` URL as
`modelSrc`, because the full descriptor selects the audiogen plugin. To assess
its fit, pass a downloaded local file with explicit `modelType` and
`ttsEngine`. Use a text description, with optional `seconds`
(up to 30), `negativePrompt`, `steps`, `guidance` and `shift`. These controls
can also be load defaults. The output is 48 kHz.

Load MOSS-Speech with `modelConfig: { ttsEngine: 'moss-speech',
mossSpeechCodecModelSrc: <codec source> }` and the language-model GGUF as
`modelSrc`. Use either `text`, or `audio` plus
`sampleRate`. Audio is a JSON array of normalized mono samples in [-1, 1].
Earlier turns go in `messages`; each turn has a `role` and either `text` or
`audio` plus `sampleRate`. Per-call controls include `systemPrompt`,
`replyVoice` plus `replyVoiceSampleRate`, `maxReplySeconds`, `maxNewTokens`,
`textReply`, `greedy`, `temperature`, `topP` and `topK`. Consume `bufferStream` in the default streaming mode, or await `buffer` with
`stream: false`, then await `result.text` for any reply text.
Spoken mode can return an audio-only reply; use `textReply: true` when text is required.
Spoken replies are 24 kHz; `textReply: true` returns text with an empty audio
buffer. Omitting `maxNewTokens` preserves the addon's remaining-context budget.
Both engines run one native batch job. The default `stream: true` emits the completed audio as one chunk; `stream: false` collects it in `buffer`. Neither supports sentence streaming or duplex text input.

`assessModelFit` supports metadata-only MOSS-TTS/TTSD and MOSS-SoundEffect
projections. Add `ttsWorkload` beside `modelConfig` on the assessment candidate:
`{ promptRows, referenceSamples, streaming }` for MOSS, or
`{ prompt, seconds }` for sound effects. MOSS needs its backbone and codec
decoder; reference encoding also needs the codec encoder. Prompt rows must
cover the complete native prompt, including dialogue and reference rows.
Missing workloads return an unknown assessment rather than guessing.
MOSS-Speech has no fitter and assesses as unknown. Workloads are
fit-only: loading a MOSS model does not accept them, so the fit check before a
MOSS load is unknown.

The CLI configuration picker includes both engines. Their conversation and
sound-effect request controls are library-only because the OpenAI speech
endpoint cannot represent those requests.

## Tool calling

`completion` parses tool calls in the format of the model's family, detected
from its name and GGUF architecture. Pass `toolDialect` to override detection.
How detection works, the CI check on new registry models, and the checklist for
adding a model family: [docs/tool-dialects.md](docs/tool-dialects.md).

## Configuration

The engine resolves a `qvac.config.js` or `qvac.config.json` from the current working directory, or from the path in `QVAC_CONFIG_PATH`. The resolved config applies on the first API call.

The engine keeps models and its cache under `.qvac` in a home folder, which defaults to `HOME`. A Bare Kit worklet has no `HOME`, so call `initialize({ homeDir })` from `@qvac/inference/engine` with the app's storage folder before the first request; only the first call's folder applies.

The `includeAudioDecoder` setting is read by the SDK bundler. Set it to `false` when packaging a worker that only receives raw PCM or streaming audio; `audiogen-ggml` can also use PCM or WAV output without FFmpeg. Compressed audio file decoding and compressed audiogen output formats require `bare-ffmpeg` to be bundled.

## System resource diagnostics

Use `getSystemResources` to inspect locally observed CPU, system-memory, GPU, and driver capabilities. Pass `sample: true` only when you also need a fresh usage sample. Register a model plugin or RPC server provider before requesting diagnostics:

```js
import { registerPlugin, getSystemResources } from '@qvac/inference'
import { llmPlugin } from '@qvac/inference/llamacpp-completion/plugin'

registerPlugin(llmPlugin)

const resources = await getSystemResources({ sample: true })

if (resources.capabilities.memory.totalBytes.status === 'supported') {
  console.log('System memory:', resources.capabilities.memory.totalBytes.value)
}

if (resources.sample?.cpu.status === 'supported') {
  console.log('CPU utilization:', resources.sample.cpu.value)
}
```

Every metric reports `supported`, `unavailable`, `unverified`, or `failed`. Supported values include their source and scope. These values are diagnostics; they do not reserve memory or guarantee that a model can be loaded.

## Readiness

`getRuntimeCapabilities` lists the capability contracts registered plugins declare. `getReadiness` reports which of them a loaded model is ready to run, and the state of each model; `watchReadiness` yields that state at once and after each change:

```js
import { getReadiness, watchReadiness } from '@qvac/inference'

const readiness = await getReadiness()
const embedding = readiness.capabilities.find((c) => c.id === 'embedding')
console.log(embedding?.state) // 'registered' until a model that provides it loads, then 'ready'

for await (const state of watchReadiness({ signal })) {
  for (const model of state.models) console.log(model.modelId, model.state, model.reason)
}
```

A capability is `ready` only while the runtime is `active` and a loaded model provides it. A model is `loading`, `ready`, `failed` (with `reason` `load-failed` or `load-cancelled` and the error's `errorCode`) or `unloaded`. Each state carries `runtimeId`; `close()` ends every watch, and the next call starts a runtime with a new `runtimeId` and no models. Both calls work while the runtime is suspended and before any plugin registers.

## Connection lifecycle

`unloadModel` releases a model but leaves the shared infrastructure — swarm, registry client, corestore — running so a long-lived process survives load/unload cycles. The registry client closes on its own 30 seconds after its last use and opens again on the next one. Tear the rest down explicitly when you are done:

```js
import { close, unloadModel } from '@qvac/inference'

await unloadModel({ modelId })
await close() // release the swarm, registry client, storage-root lock, and registered plugins. Stop owned RPC servers.
```

`close()` also clears the plugin registry, so if you keep using the API afterward you must `registerPlugin` / `plugins([...])` again first — otherwise the next call throws `PluginsNotRegisteredError`.

If a model fails to unload, for example because its state could not be saved, `close()` still releases everything and then rejects with that error. Pass `close({ keepFailedModels: true })` to keep that model loaded instead, along with the storage-root lock and its RPC servers, and call `close()` again to retry.

## Sessions in this process

A call made without a session runs as the owner. `openSession()` opens a session on the runtime this process owns; a call with the session's id in its `rpcOptions` runs as that session, and a call with `rpcOptions.deadline` runs within that deadline:

```js
import { openSession, loadModel, completion } from '@qvac/inference'

const session = await openSession({ name: 'chat-assistant', grant, limits })
const rpcOptions = { sessionId: session.sessionId, deadline: { runMs: 120_000 } }
const modelId = await loadModel({ modelSrc, modelType: 'llm' }, rpcOptions)
await completion({ modelId, history, rpcOptions }).text
await session.close()
```

`loadModel` takes a lease for the session. `unloadModel` with the same `rpcOptions` releases only that lease, and `cancel` with them reaches only the session's requests. `close()` cancels the session's requests, disposes the vector indexes it opened and releases its leases; a model no other holder keeps is unloaded. A second `close()`, or a `close()` after the engine's `close()`, throws `SessionInvalidatedError` and sends nothing. The grant and limits bind only the calls that pass the session's id: a call without `rpcOptions.sessionId` runs as the owner. A session in this process is therefore not a sandbox for code in the same process; run untrusted code in another process and give it a session with `mintSessionToken`. Every call takes `rpcOptions` in the same place as in `@qvac/sdk`, so code that opens a session and passes its id on each call runs against either package.

A call's `deadline` can shorten the runtime configuration's deadline for the same field and never lengthens it. The configuration's `deadlines.capabilities.default` entry applies to every capability that has no entry of its own, including image, video and world generation, so give long-running capabilities their own entry. An entry for one capability replaces `default` field by field, and `null` removes a default for that capability. A `world-simulation` entry that sets only `runMs` still gets the default `idleMs`, and `worldCreateScene` sends no response until the scene is encoded, so set `"idleMs": null` in that entry:

```json
{
  "deadlines": {
    "capabilities": {
      "default": { "queueMs": 120000, "idleMs": 60000 },
      "world-simulation": { "runMs": 1800000, "idleMs": null }
    }
  }
}
```

`idleMs` restarts on each response.

A cancel, a session close or an expired deadline stops the native work on most operations. On these it stops only the delivery of results; the native work runs to completion and holds the model until it ends, so the next request on the model waits for it:

| Operation                                    | Native work after a cancel or deadline |
| -------------------------------------------- | -------------------------------------- |
| `translate`                                  | runs to completion                     |
| `upscale`                                    | runs to completion                     |
| `worldCreateScene`                           | runs to completion                     |
| `ocr`                                        | runs to completion                     |
| `classify`                                   | runs to completion                     |
| `embed`, `embedBatch` (image embedding only) | runs to completion                     |
| `estimateDisparity`                          | runs to completion                     |
| `estimateObjectPose`                         | runs to completion                     |
| `vlaHparams`                                 | runs to completion                     |
| `vlaSetEmbodiment`                           | runs to completion                     |

## Sessions in another process

A process that runs the engine owns its runtime. `mintSessionToken({ grant })` returns a `descriptor` that lets one other process of the same user connect to that runtime as one session, limited to the grant:

```js
// Owner
import { mintSessionToken } from '@qvac/inference'
import { capabilityPermissions, CAPABILITY_CONTRACTS } from '@qvac/inference/surface'
const { descriptor } = await mintSessionToken({
  grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
})
// Write `descriptor` to the other process's standard input.

// Caller, in another Bare process
import { connectSession } from '@qvac/inference'
const session = await connectSession(descriptor)
const reply = await session.request({ type: 'embed', modelId, text: 'hello' })
await session.close()
```

`connectSession()` returns a session that sends requests of the wire contract: `request()` for one answer, `stream()` for a streamed one and `duplex()` for a two-way request. An SDK app uses the typed functions of `@qvac/sdk` instead. The descriptor works once, within 60 seconds. The runtime listens on a socket only the current user can open, and the token never crosses the connection. A runtime on iOS, Android or in a browser accepts no callers, and `mintSessionToken()` there fails with `SessionEndpointUnavailableError`. The SDK documentation's sessions page lists the hosts, the errors and what a caller gets when the runtime ends.

The runtime runs in the owner's process, so a fault in native code ends that process. The next run's `getLastRuntimeExit()` returns how the earlier one ended, how many runs in a row crashed, and the models that were loading, loaded or running a request; it returns `undefined` on the first run. A caller in another process then gets `EndpointConnectionLostError` on its open calls and keeps running. When the owner starts a runtime again, that runtime has a new `runtimeId`: the id `mintSessionToken()` returns, `session.runtimeId` of a connected caller and `runtime.runtimeId` in the readiness state are the same value for one start. A descriptor of the earlier runtime opens no session on the new one; the owner mints a new descriptor and the caller connects again. A model ID repeats when the same model is loaded on the new runtime, and names a loaded model only once that load has finished.

`mintSessionToken({ grant, limits: { maxActiveRequests, maxQueuedRequests } })` also caps how many of the session's requests may be active and waiting at once; a request beyond them fails with `SessionLimitExceededError`. `getSessionUsage()` reports each session's queued and active requests and the models it holds.

## Gated and private Hugging Face repositories

`setHuggingFaceToken(token)` sets the access token the runtime downloads gated and private Hugging Face files with, replaces it on a later call, and clears it with `null`. Only the owner may call it; a session downloads with the token but cannot read or change it.

```js
import { setHuggingFaceToken, loadModel } from '@qvac/inference'

await setHuggingFaceToken(token)
await loadModel({
  modelSrc: 'https://huggingface.co/org/gated-repo/resolve/main/model.gguf',
  modelType: 'llm'
})
```

The runtime keeps the token in memory until `close()`. It sends it only to `https://huggingface.co`, and only after that host answered a request without it with HTTP 401 or 403, so the host a download is redirected to never receives it. A refused file fails with `HuggingFaceTokenRequiredError` when no token is set and with `HuggingFaceTokenRejectedError` when the Hub refused the token. A runtime in a browser refuses a token.

## Custom plugins

Author an engine with `definePlugin` / `defineHandler` and register it like any built-in:

```js
import { definePlugin, defineHandler, registerPlugin } from '@qvac/inference'

const myPlugin = definePlugin({
  /* modelType, addonPackage, loadConfigSchema, createModel, handlers */
})

registerPlugin(myPlugin)
```

## License

Apache-2.0
