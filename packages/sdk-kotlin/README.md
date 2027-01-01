# QVAC SDK for Kotlin

Local Kotlin client for the `@qvac/sdk` Bare worker, with Android and desktop
JVM hosts that run the worker on Bare Kit.

The Android runtimes are published. The desktop JVM worker host is experimental
and built from this repository; see [Desktop JVM](#desktop-jvm). Native targets
are deferred until each has a tested worker host; no hostless Kotlin/Native
artifacts are published. Android embeds the same QVAC mobile worker and native
addons used by the Expo integration. The sample hosts it in an
`android:process=":qvac_worker"` bound service so addon crashes are isolated
from the UI process.

The client, generated contract, and embedded worker are version-locked to the
`@qvac/sdk` version pinned in `package.json`.

## Package naming

QVAC uses ecosystem-native publisher and package conventions while keeping the
same `qvac-sdk` product name:

| Ecosystem | Published package | Source import namespace |
| --- | --- | --- |
| JavaScript | `@qvac/sdk` | `@qvac/sdk` |
| Python | `tetherto-qvac-sdk` | `tetherto.qvac_sdk` |
| Kotlin Multiplatform | `io.tether:qvac-sdk-kotlin` | `io.tether.qvac.sdk` |
| Android embedded runtime | `io.tether:qvac-sdk-android` | `io.tether.qvac.sdk.barekit` |

Android is published as one all-in-one runtime plus smaller capability profiles:

| Artifact | Included capabilities |
| --- | --- |
| `io.tether:qvac-sdk-android` | all currently exported QVAC addons/capabilities |
| `io.tether:qvac-sdk-android-assistant` | LLM and Parakeet transcription |
| `io.tether:qvac-sdk-android-llm` | LLM and embeddings |
| `io.tether:qvac-sdk-android-speech` | Whisper/Parakeet/BCI transcription, translation, and TTS |
| `io.tether:qvac-sdk-android-vision` | multimodal LLM, OCR, and classification |
| `io.tether:qvac-sdk-android-media` | audio, image, video, world generation, and upscaling |
| `io.tether:qvac-sdk-android-robotics` | VLA inference |

Every AAR embeds a capability manifest. Calling an operation that its profile
does not contain throws `UnsupportedCapabilityException` before dispatch. The
active profile is available as `client.runtimeProfile`.

## Android

Open `packages/sdk-kotlin` in Android Studio and run the `android-example`
configuration, or build it from the command line:

```bash
./gradlew :android-example:assembleDebug
```

The first build runs `npm install` to fetch the exact-pinned `@qvac/sdk`, then
has bare-stow write the worker for `android-arm64` as a Kotlin module: the
harness that starts it, the bundle and the configured native addons, linked.
The APK packages that module with the Bare Kit runtime from `bare-kit-kotlin`.
The sample is intentionally restricted to `arm64-v8a`, API 29+. It is a native
Jetpack Compose app whose launcher is an executable Feature Lab with independent
and run-all buttons for completion, vision, OCR, transcription, TTS, embeddings,
translation, and classification. The Compose assistant demo remains available
for chat, image prompts, and microphone transcription. The sample uses the
verified all-in-one profile.

### Pixel 8a verified feature matrix

These public Kotlin SDK paths passed together on a physical Pixel 8a. Models
are loaded one at a time and retained in the SDK cache after unload.

| Feature | Small model | Catalog size | Cached device time |
| --- | --- | ---: | ---: |
| LLM | `QWEN3_600M_INST_Q4` | 383 MB | 35.5 s |
| Vision | `SMOLVLM2_500M_MULTIMODAL_Q8_0` + projection | 437 + 109 MB | 27.0 s |
| OCR | `OCR_DOCTR_RECOGNIZER` + derived detector | 5 + 9 MB | 6.2 s |
| Transcription | `WHISPER_TINY_Q8_0` | 44 MB | 5.1 s |
| TTS | `TTS_MULTILINGUAL_SUPERTONIC3_Q4_0` | 85 MB | 24.9 s |
| Embeddings | `EMBEDDINGGEMMA_300M_Q4_0` | 278 MB | 15.5 s |
| Translation | `BERGAMOT_EN_FR` + vocabularies | 32 MB + companions | 1.8 s |
| Classification | `MOBILENETV3_3CLASS_V3_FP16` | 3 MB | 1.3 s |

The cached matrix completed in 117.8 seconds. A clean first run additionally
downloads roughly 1.4 GB and depends on network speed. AudioGen,
diffusion/video/world, and VLA are packaged and API-covered, but are not part of
this phone-sized model matrix because the available catalog entries require
multi-model, multi-gigabyte packs.

```bash
QVAC_DEVICE_TEST_SCOPE=feature-lab ./scripts/run-android-device-tests.sh
```

### Consume a published artifact

Each `sdk-v<version>` GitHub Release, from `sdk-v0.23.0` on, carries one Maven
repository ZIP per Android runtime profile and one for the Kotlin client's JVM
variant, which carries no worker host.
Download the profile the app needs, for example
`qvac-sdk-android-llm-<version>-maven.zip`, extract it, and point a Gradle
Maven repository at the extracted directory:

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        exclusiveContent {
            forRepository { maven("https://jitpack.io") } // Holepunch's Kotlin libraries
            filter { includeGroupByRegex("com\\.github\\.holepunchto\\..*") }
        }
        maven { url = uri("/absolute/path/to/extracted-qvac-repository") }
    }
}
```

```kotlin
// app/build.gradle.kts
dependencies {
    implementation("io.tether:qvac-sdk-android-llm:<version>")
}
```

Replace `qvac-sdk-android-llm` with `qvac-sdk-android` (every capability),
`-assistant`, `-speech`, `-vision`, `-media`, or `-robotics` to match the
downloaded ZIP. The Kotlin API and import namespace remain identical across all
artifacts. The archive includes the selected runtime and the Kotlin client
modules it depends on, but not the Holepunch libraries from JitPack. Verify
downloads against the release's `qvac-sdk-kotlin-<version>-SHA256SUMS` asset.

The artifacts depend on Holepunch's `bare-rpc-kotlin`, `bare-stow-host-kotlin`
and, on Android, `bare-kit-kotlin`. They are compiled with Kotlin 2.4,
so the consuming project needs a Kotlin 2.3 or newer compiler. AGP 9's built-in
Kotlin compiles with the Kotlin Gradle plugin version on the classpath, and
bundles 2.2 when none is declared, so such a project adds the plugin without
applying it:

```kotlin
// app/build.gradle.kts
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android") version "2.4.20" apply false
}
```

To consume a checkout's artifacts the same way, publish locally with
`./gradlew publishSdkToBuildRepository` and add
`packages/sdk-kotlin/build/maven-repository` as the Maven repository.

### Consume the source checkout

For SDK development, add the composite build:

```kotlin
// settings.gradle.kts
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

includeBuild("/absolute/path/to/qvac/packages/sdk-kotlin")
```

Then add the Android host:

```kotlin
// app/build.gradle.kts
dependencies {
    implementation("io.tether:qvac-sdk-android:0.20.1")
}
```

For local Maven publication of the KMP metadata and target variants:

```bash
./gradlew publishSdkToBuildRepository
```

The repository is written to `build/maven-repository` and includes the generated
KMP variants plus the `io.tether:qvac-sdk-android` AAR, sources, Dokka API documentation
(`-javadoc.jar`), POM metadata,
checksums, worker, addons, LICENSE, and NOTICE. Set `MAVEN_REPOSITORY_URL` plus
`MAVEN_USERNAME`/`MAVEN_PASSWORD` to enable `publishSdkToReleaseRepository`.
Set `MAVEN_SIGNING_KEY` and `MAVEN_SIGNING_PASSWORD` to sign every publication
with an in-memory PGP key. `./gradlew verifyMavenPublications` checks every current
coordinate's documentation, sources, artifact presence and checksums.

The SDK release (`publish-npm.yml`, or `release-train.yml` for a train with the
`sdk-kotlin` check) calls `publish-kotlin.yml` with the
`release-assets` destination, which packages the Maven repository into the
per-profile ZIPs and attaches them to the `sdk-v<version>` release. No Maven
registry is published by default. Maven Central uses its dedicated deployment
workflow, not a generic Maven URL:

```bash
# Set Central user-token credentials (not account login credentials) securely:
# ORG_GRADLE_PROJECT_mavenCentralUsername
# ORG_GRADLE_PROJECT_mavenCentralPassword
# MAVEN_SIGNING_KEY / MAVEN_SIGNING_PASSWORD
./gradlew publishToMavenCentral           # upload for manual validation/release in the Portal
./gradlew publishAndReleaseToMavenCentral # upload, release, wait for PUBLISHED; irreversible
```

Both commands include all ten publications: KMP metadata, JVM, Android client,
and seven Android runtimes. The Vanniktech base plugin manages Central
deployments and Dokka generates the API documentation.

For CI, configure the protected `release` environment with
`KOTLIN_CENTRAL_USERNAME`, `KOTLIN_CENTRAL_PASSWORD`, `KOTLIN_MAVEN_SIGNING_KEY`
and `KOTLIN_MAVEN_SIGNING_PASSWORD`. Select `central` as the destination when
dispatching `publish-kotlin.yml` by hand; it only stages unless
`release_central` is explicitly enabled. Namespace ownership
and a discoverable production signing public key must be configured beforehand.
Never run both staging and automatic publication for the same release blindly;
finish or drop an existing deployment in the Portal before retrying.

Central publication fails closed without signing, even though the plugin stages
artifacts on disk first.

Start and close the isolated worker with the application lifecycle:

```kotlin
import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.barekit.AndroidServiceTransport
import kotlinx.coroutines.runBlocking

fun runQvac(applicationContext: android.content.Context) = runBlocking {
    val transport = AndroidServiceTransport.connect(applicationContext)
    val client = QvacClient(transport)
    try {
        println(client.heartbeat())
    } finally {
        client.close()
    }
}
```

`client.close()` stops the service and the worker. For an in-process host, use
`AndroidBareKitTransport.connect()` directly; the same typed client and worker
bundle are used in either topology. The suspend API can be called from any
dispatcher. Service duplex input is registered before writes are accepted,
fragmented into 64 KiB Binder transactions, and buffered with bounded
backpressure. Cancelling collection cancels the service-side duplex request
instead of merely sending EOF.

When the worker is lost, the client starts another one, opens its sessions again
and loads its models again. Calls in flight fail and are not sent again. With
`AndroidServiceTransport` this covers a native crash and a kill for memory,
because only the service's process ends. Turn it off with
`AndroidServiceTransport.connect(context, QvacRecovery.MANUAL)`, or with
`recovery` set to `manual` in the `config` of `AndroidBareKitTransport`. After
three losses with no completed request in between, the client ends: connect a new
one. `client.getLastRuntimeExit()` tells how the previous run ended.

A stopping worker gets 10 seconds to unload its models before it is killed. A
worker killed that way, or one that dies before its cleanup finished, leaves
native state in the process, so every later `connect()` in that process throws
`QvacWorkerStartException` until the app restarts. `QvacWorkerService` ends its
own process in that case, so it is not affected.

`QvacWorkerService` is declared `android:exported="false"` in the library
manifest and has no intent filter, so Android only lets components running
under the owning application's UID bind it. There is no cross-application
caller, so the Binder surface carries no authentication token. Keep `android:exported="false"` when merging the manifest
(do not override it with `tools:replace`). Exporting the service, or sharing
it across applications through a shared UID, would need an explicit caller
check before dispatch, which the service does not implement.

The committed `qvac.config*.json` files define the immutable published profiles.
The Gradle `aio`, `assistant`, `llm`, `speech`, `vision`, `media`, and `robotics`
product flavors build those profiles reproducibly. Pass `-PqvacProfile=<name>` to
build and publish only one of them.

## Desktop JVM

Desktop JVM worker hosting is experimental. The `:jvm-barekit` module runs the
worker inside the JVM as a Bare Kit worklet, as `AndroidBareKitTransport` does on
Android. Its build bundles the worker, with every built-in plugin, for the
desktop host it runs on, and carries the bundle and its addons as classpath
resources, which bare-stow's harness extracts to a temporary folder when the
worker starts. The module is built from this repository and is not published.

```kotlin
import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.jvm.JvmBareKitTransport
import kotlinx.coroutines.runBlocking

fun main() = runBlocking {
    val client = QvacClient(JvmBareKitTransport.connect())

    try {
        println(client.heartbeat())
    } finally {
        client.close()
    }
}
```

`homeDirectory` defaults to `QVAC_HOME_DIR`, then the user's home folder. The
worker shares the JVM process, so a native addon crash ends the application,
and a worker killed before its cleanup finished makes later `connect()` calls
throw `QvacWorkerStartException` until the process restarts.
Always call `close()` in `finally`. Close is idempotent and cancellation-safe.
The client replaces a worker that ended on an uncaught JavaScript exception, unless
`config` sets `recovery` to `manual`. The SDK never sends an interrupted request again.

## Full worker contract

Unary, server-stream, and duplex methods accept the language-neutral JSON
objects described by `packages/sdk/contract/schema.json`:

```kotlin
import kotlinx.coroutines.flow.collect
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

val response = client.call(
    buildJsonObject {
        put("type", "getSystemResources")
    },
)

client.stream(
    buildJsonObject {
        put("type", "completionStream")
        put("modelId", modelId)
        put("stream", true)
    },
).collect { chunk ->
    println(chunk)
}
```

`QvacClient` reconstructs worker error envelopes as `QvacException`.

## Typed and idiomatic Kotlin API

The contract generator produces Kotlin serialization models and typed methods
for every operation in `manifest.json`. Request/response types live in
`io.tether.qvac.sdk.generated.schema`: discriminated unions are sealed classes,
engine configurations are nested typed models, and serializers preserve the
worker's JSON shape (no Kotlin wrapper fields on the wire).
`io.tether.qvac.sdk.generated` holds call-shape metadata, model constants,
model-type maps, error codes, and `SDK_VERSION`.
Worker numeric/range and addon-specific validation remains authoritative.

```kotlin
import io.tether.qvac.sdk.generated.schema.*
import io.tether.qvac.sdk.generated.Models

val request = LoadModelRequest.LoadModelSrcRequest(
    LoadModelSrcRequest.LlamacppCompletion(
        LoadModelSrcRequestLlamacppCompletion(
            modelSrc = Models.QWEN3_600M_INST_Q4.src,
            modelConfig = LoadModelSrcRequestLlamacppCompletionModelConfig(
                ctxSize = 2048.0,
                gpuLayers = 0.0,
            ),
        ),
    ),
)
val loaded = client.models.load(request)
```

Known worker errors are subclasses of generated `QvacKnownException`, itself a
`QvacException`; for example `QvacKnownException.ServerContextOverflow`.
Unknown or inconsistent name/code pairs preserve the original envelope in a
generic `QvacException` rather than guessing a typed error.

For chat and multimodal generation, `CompletionRun` mirrors the useful JS
completion handle while using Kotlin `Flow` and `Deferred`:

```kotlin
val run = client.completion.run(
    modelId = modelId,
    history = listOf(QvacMessage.user("Explain local AI in three sentences")),
    options = QvacCompletionOptions(
        generation = QvacGenerationOptions(predict = -1),
    ),
)

run.tokens.collect(::print)
val completed = run.final.await()
println(completed.stopReason)
println(completed.stats?.tokensPerSecond)

// From another coroutine:
run.cancel()
```

`CompletionRun` exposes normalized events, accumulated text, thinking text,
tool calls, final statistics, stop reason, and cancellation. Tool definitions
can carry suspend handlers; `client.completion.orchestrate(...)` executes the
worker-owned multi-turn tool loop and returns the same run type. To replay a
tool round yourself, send `QvacMessage.assistant(text, toolCalls = final.toolCalls)`
and answer each call with `QvacMessage.tool(result, toolCallId = call.id, toolName = call.name)`.

A tool describes flat parameters with `parameters` and `required`, or passes a
complete JSON Schema object as `parametersSchema` for nested `properties`,
`items`, `anyOf` or `$defs`; that object is sent as written.

A tool with `deferLoading = true` stays out of the prompt until the model loads
it through the built-in `tool_search`. Use `orchestrate()` for deferred tools:
the worker runs the search there. With `run()` the search comes back as an
ordinary tool call that no handler can answer, because the Kotlin SDK has no
`tool_search` implementation. `QvacCompletionOptions(toolSearch = ...)` sets how
many definitions one search loads; keep it the same for the whole conversation.

`run()` intentionally accumulates the complete result, including streams not
collected by the caller. Its memory usage grows with output. Use the cold
`completion.stream(...)` or generated stream methods for incremental processing
without retaining a final result. No SDK-wide token cutoff is introduced.

The feature APIs use ordinary Kotlin data classes and `Flow`, not JSON-shaped
application code:

```kotlin
val transcript = client.speech.transcribe(
    modelId = modelId,
    audio = QvacDataInput.FilePath("/sdcard/Music/sample.wav"),
)
println(transcript.text)

val speech = client.speech.synthesize(modelId, "Hello from QVAC")
val page = client.vision.ocr(modelId, QvacDataInput.FilePath("/sdcard/page.png"))
val vector = client.embeddings.embed(modelId, "local intelligence")
val translation = client.translation.run(modelId, "hello", modelType = "nmt")
println(translation.text())

val hparams = client.vla.hparams(vlaModelId).hparams
val state = qvacVlaPadState(robotState, hparams.maxStateDim)
val actions = client.vla.run(
    modelId = vlaModelId,
    images = listOf(frontCamera, wristCamera),
    imgWidth = hparams.visionImageSize,
    imgHeight = hparams.visionImageSize,
    state = state,
    tokens = instructionTokens,
    mask = instructionMask,
).actions
```

Higher-level wrappers also cover BCI transcription, classification, audio
generation, diffusion, video, world generation, upscaling, and VLA.
`registry`, `plugins`, and `training` expose typed request helpers;
`completion.batch` exposes batch generation. `system.pause/resume/state` use the
worker lifecycle API, while `resources(includeUsageSnapshot = true)` keeps the
wire key `sample` internal. `serverLogs()` returns a cold log Flow;
`subscribeServerLogs(scope, handler)` returns a caller-owned cancellable Job.
`speech.transcribeStream(request, audioFlow)` and
`speech.synthesizeStream(request, utf8TextFlow)` are duplex Flows: finish the
input Flow to signal EOF and cancel collection to close the session. Cancelling
ends the input stream, so the worker finishes the input it already holds; the
cancel returns once the worker ends its reply, or after 5 seconds. Neither
helper accumulates the audio result.
`client.raw` remains available for a new plugin field or
operation that has not reached the generated contract yet. The Android Feature
Lab is an executable example for the eight phone-sized capabilities; Media and
VLA have API/packaging tests because their current catalog packs are too large
for the Pixel 8a matrix.

The contract surface is generated at build time and never committed:
`generateContract` exports the SDK contract from the sibling `packages/sdk` and
writes `build/generated/contract/kotlin`, which `commonMain` compiles. It needs
`packages/sdk` installed and `@qvac/inference` built, and every compile runs it
when its inputs changed. To run it, or the generator and wire-vocabulary checks,
on their own:

```bash
./gradlew generateContract
./gradlew testContractGenerator checkWireLiterals
```

`checkWireLiterals` checks the handwritten wire vocabulary, including the
upstream VLA Zod schema. Unsupported schema constructs fail generation instead
of silently degrading to an empty DTO. The generated schema namespace is large
by design; edit the exporter/generator, never generated DTOs.

### Sessions in another process

The process that started the worker mints a descriptor for one session, and
another process opens that session with it:

```kotlin
// In the owner process:
val minted = client.mintSessionToken(
    MintSessionTokenRequest(grant = listOf("runtime/loadModel", "transcription/transcribe")),
)
// Pass minted.descriptor to the other process on a channel only it reads,
// such as its standard input: the descriptor holds the session's token.

// In the other process, which starts no worker:
val session = connectSession(descriptor, client = "indexer")
try {
    session.heartbeat()
} finally {
    session.close()
}
```

- A descriptor opens one session, once, within 60 seconds of the mint. A used,
  expired or unknown one fails with `QvacKnownException.ServerSessionTokenRejected`.
- The session has the grant the owner chose. A call outside it fails with
  `ServerCapabilityNotGranted`, and an owner-only operation with `ServerOwnerOnly`.
- `session.close()` ends the connection, and the runtime closes the session. When
  the connection ends otherwise, a call in progress fails with
  `ServerEndpointConnectionLost` and later calls with `QvacSessionClosedException`
  (reason `disconnected`).
- Connecting fails with `ServerEndpointConnectFailed` when nothing listens at the
  address or the connection closes during the handshake (`reason`
  `unreachable`), when the runtime holds its maximum number of caller
  connections (`capacity`, recoverable: the token is still unused), when the handshake takes longer than
  `timeout` (5 seconds by default; `timeout`), or when the process at the address
  does not hold the token (`wrong-runtime`).
- The desktop JVM connects over a Unix domain socket, which needs JDK 16 or newer,
  or over a named pipe on Windows. On Android only the app that owns a runtime
  can reach it, so there `mintSessionToken` fails with
  `ServerSessionEndpointUnavailable`, `connectSession` throws
  `UnsupportedOperationException`, and the app uses `openSession` for a
  limited handle.

## Bare-RPC

Both transports speak bare-rpc through Holepunch's
[`bare-rpc-kotlin`](https://github.com/holepunchto/bare-rpc-kotlin), inside
bare-stow's framing from
[`bare-stow-host-kotlin`](https://github.com/holepunchto/bare-stow-host-kotlin),
which also carries the worker's `ready`, errors and exit code and the client's
`terminate`. Both are published on JitPack, so a consuming project lists the
JitPack repository next to Maven Central as the snippets above do. A frame over 16 MiB fails the call it belongs
to with `QvacWorkerProtocolException` and leaves the connection usable. A JSON
line over 16 MiB, including one split across frames, fails its call the same
way. A stream buffering more than 64 MiB ahead of its collector fails the
connection; the worker's stream is paused once 16 KiB is buffered ahead of its
collector and resumed once the collector takes that back below 16 KiB, so this
is reached only if the worker ignores the pause. These limits reject oversized
replies; they are not generation cutoffs, and a frame is assembled in full
before its size is checked.

Pass `rpcLimits = RpcLimits(maxFrameBytes = ...)` to `JvmBareKitTransport.connect`
or `AndroidBareKitTransport.connect` for a call whose reply
or stream chunk is larger than 16 MiB, such as a large `upscaleStream` image.
The JSON line bound and the stream cap follow it. A frame is held in memory
several times over while it is decoded, so account for device RAM.

## Local development

```bash
./gradlew jvmTest
./gradlew :jvm-barekit:test
./gradlew :android-barekit:assemble
./gradlew :android-example:assembleDebug
./gradlew publishSdkToBuildRepository
./gradlew -p examples check  # compile every example in isolation
```

The runnable examples the docs embed live in [`examples/`](examples/README.md).

`:jvm-barekit:test` starts the worker and checks a heartbeat. The real-inference
e2e for this client is the shared catalog in [`../sdk-e2e`](../sdk-e2e/README.md),
which the JS and Python clients run as well; its Kotlin runner, in
[`../sdk-e2e/runners/kotlin`](../sdk-e2e/runners/kotlin/README.md), is an Android
app and a desktop program that hosts the worker through `:jvm-barekit` on Linux,
macOS and Windows. Publishing
requires a release tag, explicit dispatch, or an SDK release workflow.

Central destinations require an in-memory signing key; local Maven
verification does not.

## Current boundary

The supported runtime matrix is intentionally explicit:

- Android `arm64-v8a`, API 29+: embedded in-process or isolated-service host.
  The app compiles with `compileSdk` 36 or newer, which Bare Kit requires, and
  sets `ndk { abiFilters += "arm64-v8a" }`: Bare Kit ships for four ABIs, the
  QVAC addons for `arm64-v8a` only.
- Desktop JVM: experimental, an in-process Bare Kit worker built for the host
  `:jvm-barekit` is built on.
- Kotlin/Native: not published in this phase. Each target will be added only
  with a real worker host and target-specific release evidence.
