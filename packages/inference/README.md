# @qvac/inference

The Bare-only engine of the QVAC SDK. It runs inference directly on the [Bare runtime](https://bare.pears.com) in a single process without a worker or subprocess. Native GGML RPC is available as an opt-in distributed GPU path. You register the inference engines you need and call the same API surface as `@qvac/sdk`, in-process.

> _Part of the **QVAC** ecosystem_
>
> [Home](https://qvac.tether.io/) •
> [Docs](https://docs.qvac.tether.io/) •
> [Support](https://discord.com/channels/1425125849346216029/1445400675189264516) •
> [Discord](https://discord.com/invite/tetherdev)

## Why this exists

`@qvac/inference` is the pure-Bare layer of the SDK, written in TypeScript: the client API, the request engine, and the plugin system, all running in one Bare process. `@qvac/sdk` builds on top of it to reach Node, Electron, Expo, and Pear by launching this engine as a worker; on Bare you use it directly. It replaces the deprecated `@qvac/bare-sdk` package (last release 0.18.2).

`@qvac/inference` ships no plugins by default and has no required model or RPC server addon dependencies. Model addons are optional peers; RPC serving uses an explicitly registered provider. You install only the addon packages your app registers, so the resulting binary scales with the engines and services you actually assemble.

## Requirements

- A Bare runtime (see the `bare` version in `engines`). The package ships compiled JavaScript with type declarations; when working from source, run `npm run build` first.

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

## Connection lifecycle

`unloadModel` releases a model but leaves the shared infrastructure — swarm, registry client, corestore — running so a long-lived process survives load/unload cycles. Tear it down explicitly when you are done:

```js
import { close, unloadModel } from '@qvac/inference'

await unloadModel({ modelId })
await close() // release the swarm, registry client, storage-root lock, and registered plugins. Stop owned RPC servers.
```

`close()` also clears the plugin registry, so if you keep using the API afterward you must `registerPlugin` / `plugins([...])` again first — otherwise the next call throws `PluginsNotRegisteredError`.

## Caller sessions

`openSession()` returns a handle with the operations of the module-level API. Every call made through the handle runs as that session: `cancel` reaches only the session's requests, `loadModel` takes a lease that `unloadModel` releases, and `grant` limits the session to the listed permissions.

```js
import { openSession } from '@qvac/inference'

const session = openSession({ name: 'summariser', grant: ['completion/completionStream'] })
const run = session.completion({ modelId, history })
await session.loadModel({ modelSrc }) // rejects with CapabilityNotGrantedError
await session.close() // cancels the session's requests and releases its leases
```

- A call without a session runs as the owner, which no grant limits. A handle therefore limits only code that calls nothing but the handle. To hold a grant against code, run that code in another process and give it a session token, as the next section describes.
- `session.close()` does not stop the engine. `close()` stops it and ends every session; later calls on a handle then reject with `SessionInvalidatedError`.
- `@qvac/sdk` builds its `openSession()` and `connectSession()` handles with the same `createSessionHandle` from `@qvac/inference/surface`, over its RPC transport.

## Sharing the runtime with other processes

A Bare process that runs the engine can let other processes call it. The process that runs the engine is the owner. It mints one session token per caller, each with the permissions that caller may use:

```js
import { enableSessionEndpoint, mintSessionToken } from '@qvac/inference'

enableSessionEndpoint()

const access = await mintSessionToken({
  name: 'recall-embeddings',
  grant: ['embedding/embed', 'embedding/embedBatch']
})
// Hand access.descriptor to the other process over a channel only it reads, such as its stdin.
```

A caller connects with the descriptor. `@qvac/inference/surface` loads no engine and no native module, so it also runs on Node:

```js
import Pipe from 'bare-pipe'
import { connectEndpoint, parseSessionDescriptor, ENDPOINT_COMMAND } from '@qvac/inference/surface'

const descriptor = parseSessionDescriptor(text)
const connection = await connectEndpoint(Pipe.createConnection(descriptor.address), descriptor)

const request = connection.rpc.request(ENDPOINT_COMMAND.call)
request.send(JSON.stringify({ type: 'embed', modelId, text: 'hello' }))
const reply = JSON.parse(await request.reply('utf-8'))
```

`connection.rpc` is a bare-rpc session. `@qvac/sdk` builds the typed session handle of `connectSession()` on this connection.

The connection contract is declared with [hyperschema](https://github.com/holepunchto/hyperschema) and the [hrpc](https://github.com/holepunchto/hrpc) builder in `scripts/build-endpoint-spec.ts`. The generated files are in `src/endpoint/spec`; `npm run build:endpoint-spec` writes them again after a change. A command names how its answer is framed:

| Id  | Command       | Request                                        | Response                                                        |
| --- | ------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| 0   | `hello`       | `hello-request`: `protocol`, `token`, `client` | `hello-response`: `protocol`, `sessionId`, `grant`, `runtimeId` |
| 1   | `call`        | request JSON                                   | response JSON                                                   |
| 2   | `call-stream` | request JSON                                   | newline-delimited response JSON, streamed                       |
| 3   | `call-duplex` | a stream whose first chunk is the request JSON | newline-delimited response JSON, streamed                       |

The request and response JSON are those of the SDK wire contract. The engine refuses a command outside this table, and a request that needs a framing other than the one its command names.

The engine serves the contract with bare-rpc 2. The runtime that the hrpc builder's generated class runs on uses bare-rpc 1, which sends no cancel frame, so a client on it stops a stream by destroying the stream.

- The first mint starts a listener on a Unix domain socket under `<home>/.qvac/ep/`, or on a named pipe on Windows. Both are restricted to the current user. No TCP port is opened. When the path under the home directory is longer than the platform accepts for a socket (103 bytes on macOS and iOS, 107 elsewhere), the socket goes under `<temporary directory>/qe/`.
- A token opens one session, once. It needs a grant, expires 60 seconds after it is minted, and stops working when `close()` runs.
- The engine sets the session on every request of a connection and ignores a `sessionId` the caller sends. A connection cannot open sessions, mint tokens or call the owner-only operations.
- When a connection ends, the engine closes its session. `close()` ends every connection.
- A caller's connection ends with `EndpointConnectionLostError` as the reason of `connection.lost`.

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
