# QVAC SDK for Swift

A Swift client for the QVAC worker, for iOS and macOS on Apple silicon at the
versions the worker supports (see the SDK's
[system requirements](https://docs.qvac.tether.io/sdk/system-requirements)). The worker runs
inside the app as a Bare Kit worklet, and the client talks to it with the same
JSON contract as the JavaScript, Python and Kotlin clients.

The package has the client library, `QvacSDK`, and `QvacBareKit`, which starts
a worker inside the app and connects to it. The client's request, response and error types,
one method per worker call, the model list and the error kinds are generated
from `packages/sdk/contract`. Each SDK release publishes the package to
[tetherto/qvac-sdk-swift](https://github.com/tetherto/qvac-sdk-swift), so apps
add that repository's URL.

## Use a published worker profile

Each SDK release publishes ready-made workers, one product per set of plugins,
under the SDK's plain version tag:

| Product | Plugins |
| --- | --- |
| `QvacWorkerAll` | every plugin |
| `QvacWorkerAssistant` | completion, Parakeet transcription |
| `QvacWorkerLLM` | completion, embeddings |
| `QvacWorkerSpeech` | Whisper, BCI and Parakeet transcription, translation, text to speech |
| `QvacWorkerVision` | completion, OCR, image classification |
| `QvacWorkerMedia` | audio generation, image generation |
| `QvacWorkerRobotics` | vision-language-action |

Add the repository with that version and the one product the app needs:

```swift
.package(url: "https://github.com/tetherto/qvac-sdk-swift", exact: "<version>")
```

```swift
import QvacBareKit
import QvacSDK

try await QvacClient.with(profile: .llm) { client in
    let reply = try await client.heartbeat()
}
```

The product brings the worker and its native addons as prebuilt frameworks
from the release. `with(profile:)` shuts the worker down when its block returns
or throws; `start(profile:)` returns a client to keep, which `close()` shuts
down. Both throw `QvacWorkerError` with code `WORKER_PROFILE_MISSING` when the
app does not link that profile. `with(bundle:)` and `start(bundle:)` take a
worker bundle by its URL.

The worker keeps models and caches in its home directory. By default that is
`Application Support/qvac` on iOS, and on macOS `QVAC_HOME_DIR` when set, else
the user's home directory. Pass `homeDirectory:` to `with`, `start` or `connect`
to choose another. Each app keeps its links to models and its caches under its
`appName`, which defaults to `QVAC_APP_NAME` when set, else the bundle
identifier, else the process name.

## Add the worker to an app

For a custom set of plugins, the worker is bundled per app, with the plugins its `qvac.config.json` lists.
`bundleSdk` from `@qvac/sdk/commands` writes it as a Swift package, together
with Bare Kit and the native addons for each host:

```js
import { bundleSdk } from '@qvac/sdk/commands'

await bundleSdk({
  projectRoot,
  target: 'bare-kit',
  language: 'swift',
  outputDir: 'ios/QvacWorker'
})
```

The hosts default to iOS (device and simulator). For a macOS app, pass the
`darwin-*` hosts instead; one bundle cannot hold both, as addons split into
per-platform packages resolve for every host in it. Bundling for iOS needs macOS
and the iOS platform packages of the addons, which `installMissingPrebuilds:
true` adds.

The module of the written package is named after its folder, `QvacWorker`
above. Add it and this package to the app as Swift package dependencies.

## Connect

```swift
import QvacSDK
import QvacWorker

let worker = try await QvacWorker.start()
let client = try await QvacClient.connect(ipc: worker.ipc, worklet: worker.worklet)

let reply = try await client.heartbeat()

await client.close()
```

`connect` sends the worker its home directory, the configuration, and the
platform, brand and hardware model of the device. The client keeps the worklet
alive, and `close()` shuts the worker down.

## Models and completions

```swift
let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4) { progress in
    print("Downloading: \(Int(progress.percentage))%")
}

let run = try client.completion.run(
    modelId: modelId,
    history: [.system("Be brief."), .user("Name three colors.")]
)
for try await token in run { print(token, terminator: "") }
let final = try await run.final
```

`load` returns the model id, and throws when the worker loads no model.
`loadWithProgress` streams the download updates and the reply instead.
`run(modelId:prompt:)` sends a single user turn in place of a `history`.

Iterating a run reads its `tokens`. A run also streams all `events`, and `cancel()` stops it; its `final` then
throws `QvacCompletionCancelledError` with what was generated. Options cover
generation parameters, the KV cache, thinking capture and a JSON response format.

Tools need the model loaded with `"tools": true` in its config:

```swift
let weather = QvacTool(
    name: "get_weather",
    description: "Get the current weather for a city",
    parameters: ["city": QvacToolParameter(.string)],
    required: ["city"]
) { arguments in ["condition": "sunny"] }

let modelId = try await client.models.load(model, modelConfig: ["tools": true])
let reply = try client.completion.orchestrate(modelId: modelId, history: history, tools: [weather])
```

`run(..., tools:)` returns the model's tool calls for the app to `invoke()`;
`orchestrate` has the worker call each tool's handler and continue until it
answers. A `JSONValue`, such as a model config or a tool's result, can be
written as a Swift literal.

The other groups are `client.embeddings`, `client.translation`, `client.speech`,
`client.vision`, `client.bci`, `client.media`, `client.vla`, `client.training`,
`client.registry`, `client.plugins`, `client.logs`, `client.system` and
`client.raw`.

Audio, image and neural inputs are a `QvacDataInput`: `.file(url)` or
`.data(bytes)`. The worker reads a file from disk, except for classification,
upscaling and world scenes, which read it in the app and send its bytes. An image
in a chat turn is `.media(url)`:

```swift
let text = try await client.speech.transcribe(modelId: whisperId, audio: .file(recording)).text
let labels = try await client.vision.classify(modelId: classifierId, image: .data(jpeg))
let turn = QvacMessage.user(parts: [.text("What is in this photo?"), .media(photo)])
```

A media run's `final` gives the bytes of each output frame as `Data`, and an
audio run's `encoded` file when its request named an `outputFormat`.
`synthesize` returns mono samples, and `pcmBuffer()` gives them as an
`AVAudioPCMBuffer` to play. Its `text` holds the reply of a model that also
answers in text, which can come with no audio, and `stopReason` is `.cancelled`
when the synthesis was cancelled.

A translation names its engine: `.nmt` for a translation model, which keeps the
direction it was loaded with, or `.llm(to:from:context:)` for a language model:

```swift
let french = try await client.translation.run(modelId: llmId, text: "Hello", engine: .llm(to: "fr")).text()
```

## Streaming sessions

`speech.transcribeSession`, `bci.transcribeSession` and `speech.synthesizeSession`
open a two-way stream: `write` input as it arrives, `end()` when there is no more,
and iterate the session for its events:

```swift
let session = client.speech.transcribeSession(modelId: whisperId, emitVadEvents: true)
Task {
    for await chunk in microphone { try session.write(chunk) }
    session.end()
}
for try await event in session {
    switch event {
    case .text(let text): print(text)
    case .vad(let vad): print("speaking: \(vad.speaking)")
    case .endOfTurn, .segment: break
    }
}
```

A transcription yields `.text`, or `.segment` when it asks for `metadata`, and
`.vad` and `.endOfTurn` when it asks for VAD events or a Parakeet streaming
config. A synthesis takes text, such as a completion's tokens, and yields each
audio frame, the final `done` frame included. `stats` holds the last stats the
worker sent, and a session can be iterated once. `close()` stops both directions,
as does leaving the loop early, so a later `write` throws. A loop whose task is
cancelled throws `CancellationError`.

## Cancelling, deadlines and caches

`client.cancel(requestId:)` cancels one request by the `requestId` of its run or
session, and `client.cancel(modelId:kind:)` every request on a model.

`withDeadline` returns a client on the same worker whose requests carry
deadlines, in milliseconds. The worker fails a call with a `QvacError` of kind
`.serverDeadlineExceeded` when one passes:

```swift
let bounded = try client.withDeadline(queueMs: 10_000, idleMs: 90_000)
let run = try bounded.completion.run(modelId: modelId, prompt: "Hello")
```

`client.system.deleteCache` deletes all caches, the unused automatic ones, one
named KV cache, or a registry model's download. `client.system.runtimeCapabilities()`
lists the capability contracts the worker's plugins declare.

## Caller sessions

Several callers can share one worker, each in its own session:

```swift
let session = try await client.openSession(name: "dictation", grant: ["runtime/loadModel", "transcription/transcribe"])
let whisperId = try await session.client.models.load(whisperModel)
let text = try await session.client.speech.transcribe(modelId: whisperId, audio: .file(recording)).text
try await session.close()
```

Every request `session.client` sends carries the session id, so a cancel reaches
only the session's requests, a load takes a lease the session's unload releases,
and `close()` ends the session and its leases without stopping the worker. The
owner client's `close()` stops it. `grant` limits the session to the listed
permissions; nil leaves it unrestricted. Through a session, pausing, resuming,
deleting caches, the RPC server and opening sessions throw `QvacOwnerOnlyError`,
and a call after `close()` throws `QvacSessionClosedError`, or
`QvacModelHandleInvalidatedError` when it names a model the session loaded.

On macOS, another process can share the worker too. The owner mints a token
for it, and passes the descriptor on, such as on the other process's standard
input:

```swift
let access = try await client.mintSessionToken(MintSessionTokenRequest(name: "dictation", grant: ["transcription/transcribe"]))
// in the other process:
let session = try await QvacSession.connect(descriptorFromStdin, client: "dictation-helper")
let text = try await session.client.speech.transcribe(modelId: whisperId, audio: .file(recording)).text
try await session.close()
```

The session runs with the token's grant, and a descriptor works once.
`close()` ends the connection, and the runtime closes the session with it. A
call in flight when the connection ends throws a `QvacError` of kind
`.serverEndpointConnectionLost`, and a later call `QvacSessionClosedError` with
the reason `disconnected`. `connect` throws a `QvacError` of kind
`.serverSessionTokenRejected` for a token that is unknown, expired or used, and
`.serverEndpointConnectFailed` when it cannot connect; its `reason` is
`unreachable`, `timeout`, `capacity` or `wrong-runtime`. On iOS it throws
`.clientSessionConnectUnavailable`: an iOS app reaches only the worker it owns.

## Calls

Each worker call is also a method on `QvacClient`, named as in the contract,
taking and returning the generated types:

- A single reply is `async throws` and returns the response type.
- A stream returns `AsyncThrowingStream` of responses. The request stays open on
  the worker until the stream ends, the task reading it is cancelled, or the
  stream is released.
- A two-way call, such as `transcribeStream`, also takes the input as
  `AsyncStream<Data>`.
- `loadModel`, `downloadAsset` and `finetune` also have a
  `...WithProgress` variant that yields `QvacProgressEvent.progress` and then
  `.result`.

```swift
for try await response in client.completionStream(request) {
    for event in response.events {
        if case .contentDelta(let delta) = event { print(delta.text, terminator: "") }
    }
}
```

Requests whose JSON is a union, such as `LoadModelRequest`, are Swift enums with
one case per variant. They also decode from their JSON.

## Errors

- `QvacError` is an error the worker reported for a request. `kind` is the
  matching `QvacErrorKind` from the contract, when there is one.
- `QvacWorkerError` means the worker could not start, rejected its
  configuration, or went away: it exited, crashed or was closed. `code` names
  the reason, such as `WORKER_PROFILE_MISSING` or `WORKER_CLOSED`.
- `QvacWorkerProtocolError` means the worker sent something outside the
  contract, such as a reply over `maxFrameBytes`. Such a reply fails only its own
  call.
- `QvacRemoteError` is any other bare-rpc error the worker answered a request
  with.
- `QvacConfigurationError` means a client setting is out of range, such as a
  `maxFrameBytes` outside `QvacClient.frameBytesRange`.
- `QvacFeatureError` is a failure the friendly API reports, such as invalid
  options, a generation that ended in an error, or a load or unload the worker
  refused. `QvacCompletionCancelledError` means a completion was cancelled, and
  carries what it generated.
- `CancellationError` means the task awaiting a call was cancelled. A call that
  returns one result, such as `transcribe` or `load`, stops with it. Awaiting a
  run's `final` or `text()` stops waiting with it, and the run goes on until its
  `cancel()`.
- `QvacSessionClosedError`, `QvacModelHandleInvalidatedError` and
  `QvacOwnerOnlyError` are calls a caller session refuses before sending them.

An uncaught JavaScript error inside the worker ends only the worker. A client from
`start` or `with` then starts another worker, opens its sessions again and loads
its models again. Calls in flight fail and are not sent again. Set `recovery` to
`manual` in `config` to turn this off. After three losses with no completed
request in between, the client ends: start a new one. A client from
`connect(ipc:worklet:)` does not replace its worker, because the app started it.

A worker that stops before its cleanup finished cannot be replaced: starting one
throws `QvacWorkerError` with code `WORKER_UNCLEAN_STOP` until the app is relaunched.

A crash in native code, or the system ending the app for memory, ends the app with
the worker. On the next launch, `client.getLastRuntimeExit()` tells how the
previous run ended and which models it had loaded.

## iOS example

`ios-example/` is a SwiftUI app that loads `QWEN3_600M_INST_Q4` and streams one
answer. Bundle its worker from this checkout, then open
`ios-example/QvacExample.xcodeproj` in Xcode and run it on a simulator:

```console
node scripts/prepare-worker.mjs ios-example ios-arm64 ios-arm64-simulator
```

The iOS hosts need the iOS platform packages of the addons installed in
`packages/sdk`; the script names any that are missing and their versions. To
run on a device, set a development team in the target's signing settings.

## Development

The client in `Sources/QvacSDK/Generated` is generated from the contract this
checkout's SDK exports and is never committed. Generate it before building, and
again after a change to the SDK, from `packages/sdk-swift`:

```console
python3 scripts/generate.py
```

It runs `npm run contract:export` in `packages/sdk`, so it needs the SDK
installed. The release workflow generates it the same way before it publishes
the package.

Run the unit tests with `swift test` from `packages/sdk-swift`.

The smoke app in `Smoke/` starts a real worker on macOS with the default home
directory, makes request-reply calls, two-way streams, a call with a deadline
and calls through a caller session, and shuts the worker down. It needs
`packages/sdk` built. From `packages/sdk-swift`:

```console
node scripts/prepare-worker.mjs Smoke
swift run --package-path Smoke Smoke
```

`sdk-checks.yml` runs this package's checks on the hosted macOS runner, on
every pull request that reaches it, through `node ci/checks.mjs`:

- `typecheck` generates the client, builds the package, and builds the iOS
  example for the simulator with a worker bundled from this checkout
  (`prepare-worker.mjs --install-missing-prebuilds` installs the simulator's
  platform packages it needs).
- `unit` generates the client and runs `swift test`.

Run either from `packages/sdk-swift` the same way. CI runs the catalog through
this client on macOS and iOS with the other languages' e2e (see
`packages/sdk-e2e/runners/swift/README.md`).
