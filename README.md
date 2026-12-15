<div align="center">

<a href="https://docs.qvac.tether.io"><img src="docs/branding/logo.avif" alt="QVAC" height="32" /></a>

<h2>Local AI – SDK &amp; Model Provider</h2>

<h3>Run LLMs, speech, vision, image/video generation, and more on any device.</h3>

<p><em>Build mobile and desktop apps, or serve local models to your favorite AI tools.</em></p>

</div>

<p align="center">
  <a href="https://qvac.tether.io">Website</a> &nbsp;•&nbsp;
  <a href="https://docs.qvac.tether.io">Docs</a>
</p>

<p align="center">
  <img src="https://img.shields.io/npm/v/%40qvac%2Fsdk?label=SDK&labelColor=4b5563&color=1f6feb&style=flat" alt="QVAC SDK version" />
  &nbsp;
  <a href="https://www.npmjs.com/package/@qvac/sdk"><img src="https://img.shields.io/badge/TypeScript-3178c6?style=flat&logo=typescript&logoColor=white" alt="TypeScript client on npm" /></a>
  &nbsp;
  <a href="https://pypi.org/project/tetherto-qvac-sdk/"><img src="https://img.shields.io/badge/Python-3776ab?style=flat&logo=python&logoColor=white" alt="Python client on PyPI" /></a>
  &nbsp;
  <a href="https://docs.qvac.tether.io/sdk/kotlin-sdk"><img src="https://img.shields.io/badge/Kotlin-7f52ff?style=flat&logo=kotlin&logoColor=white" alt="Kotlin client" /></a>
  &nbsp;
  <a href="https://github.com/tetherto/qvac-sdk-swift"><img src="https://img.shields.io/badge/Swift-f05138?style=flat&logo=swift&logoColor=white" alt="Swift client on Swift Package Manager" /></a>
  &nbsp;
  <a href="https://www.npmjs.com/package/@qvac/cli"><img src="https://img.shields.io/npm/v/%40qvac%2Fcli?label=CLI%2FServer&labelColor=4b5563&color=1f6feb&style=flat" alt="QVAC CLI / Server on npm" /></a>
  &nbsp;
  <a href="https://x.com/qvac"><img src="https://img.shields.io/badge/Follow-000000?style=flat&logo=x&logoColor=white" alt="Follow QVAC on X" /></a>
  &nbsp;
  <a href="https://discord.com/invite/tetherdev"><img src="https://img.shields.io/badge/Join%20server-5865F2?style=flat&logo=discord&logoColor=white" alt="Join the QVAC Discord server" /></a>
  &nbsp;
  <a href="https://docs.qvac.tether.io/keet/"><img src="docs/branding/keet.svg" alt="Join the QVAC Keet room" /></a>
</p>

<p align="center">
  <img src="docs/branding/qvac-demo.gif" alt="QVAC demo" width="760" />
</p>

**QVAC** lets you run a comprehensive range of AI workloads locally using open models across Linux, macOS, Windows, Android, and iOS.

QVAC provides:
- **SDK** for building local-first AI applications and systems in JavaScript/TypeScript, Python, Kotlin, and Swift.
- **HTTP server** for using QVAC as a local model provider. Its OpenAI-compatible API lets you connect AI tools such as OpenCode and OpenClaw, or any other compatible tool.

## Why QVAC

- **Local-first:** run AI offline with inference optimized for commodity hardware, from consumer apps and embedded systems to on-premises deployments.
- **Privacy and control:** keep data local, own the AI system. No cloud or third-party APIs required.
- **One SDK, all of AI:** a comprehensive range of AI capabilities through one interface.
- **Cross-platform:** one codebase for Linux, macOS, Windows, Android, and iOS, using JavaScript/TypeScript, Python, Kotlin, or Swift.
- **Peer-to-peer:** fetch AI models directly between peers and build unstoppable internet systems, like BitTorrent or IPFS, but for AI.

## Quickstart

Load a model and run inference locally in a few steps. Pick your path.

<details>
<summary><b>JavaScript</b></summary>

<br>

Run your first example using the JS/TS SDK.

1. Create the examples workspace:

```bash
mkdir qvac-examples
cd qvac-examples
npm init -y && npm pkg set type=module
```

2. Install the SDK:

```bash
npm i @qvac/sdk
```

3. Create `qvac.config.json` to enable client and server logs during the run:

```json
{
  "loggerConsoleOutput": true,
  "loggerLevel": "info"
}
```

4. Create the `quickstart.js` script:

```js
import { loadModel, LLAMA_3_2_1B_INST_Q4_0, completion, unloadModel } from '@qvac/sdk';
try {
  const modelId = await loadModel({
    modelSrc: LLAMA_3_2_1B_INST_Q4_0,
    onProgress: (p) => {
      const mb = (n) => (n / 1e6).toFixed(1);
      const line = `▸ Downloading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`;
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`);
      if (p.percentage >= 100) process.stderr.write('\n');
    },
  });
  const history = [{ role: 'user', content: 'Explain quantum computing in one sentence' }];
  const result = completion({ modelId, history, stream: true });
  for await (const token of result.tokenStream) {
    process.stdout.write(token);
  }
  await unloadModel({ modelId });
} catch (error) {
  console.error('✖', error);
  process.exit(1);
}
```

5. Run the quickstart script:

```bash
QVAC_CONFIG_PATH=./qvac.config.json node quickstart.js
```

You'll see the model download first. Then QVAC will stream the response tokens and print them to the terminal.

</details>

<details>
<summary><b>Python</b></summary>

<br>

Run your first example using the Python SDK.

1. Create the examples workspace:

```bash
mkdir qvac-examples-py
cd qvac-examples-py
python -m venv .venv
source .venv/bin/activate
```

2. Install the package (self-contained — bundles the QVAC worker and Bare runtime, no Node.js required):

```bash
# Replace <version> with the release you want, e.g. sdk-v0.17.0:
pip install tetherto-qvac-sdk \
  -f https://github.com/tetherto/qvac/releases/expanded_assets/sdk-v<version>
```

3. Create the `quickstart.py` script:

```python
import asyncio
import sys

from tetherto.qvac_sdk import Client, completion, load_model, unload_model
from tetherto.qvac_sdk.models import LLAMA_3_2_1B_INST_Q4_0


def print_progress(p):
    line = f"▸ Downloading {p.percentage:.0f}% ({p.downloaded / 1e6:.1f}/{p.total / 1e6:.1f} MB)"
    print(line, end="\r" if sys.stderr.isatty() else "\n", file=sys.stderr)
    if p.percentage >= 100:
        print(file=sys.stderr)


async def main():
    async with Client() as client:
        t = client.transport
        try:
            model_id = await load_model(
                t, model_src=LLAMA_3_2_1B_INST_Q4_0, on_progress=print_progress
            )
            run = completion(
                t,
                model_id=model_id,
                history=[
                    {"role": "user", "content": "Explain quantum computing in one sentence"},
                ],
            )
            async for event in run.events:
                if event.type == "contentDelta":
                    sys.stdout.write(event.text)
                    sys.stdout.flush()
            print()
            await unload_model(t, model_id)
        except Exception as error:
            print(f"✖ {error}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
```

4. Run the quickstart script:

```bash
python quickstart.py
```

You'll see the model download first. Then QVAC will stream the response tokens and print them to the terminal.

</details>

<details>
<summary><b>Kotlin</b></summary>

<br>

Run your first example using the desktop JVM client, which you build from the QVAC repository. On Android the SDK calls are the same: install a published Android runtime and connect as shown in the [Kotlin SDK docs](https://docs.qvac.tether.io/sdk/kotlin-sdk).

You need git, JDK 17, Node.js 22, Python 3, and an Android SDK with NDK 29.0.14206865 at `ANDROID_HOME`.

1. Clone the repository and go to the Kotlin SDK:

```bash
git clone --depth 1 https://github.com/tetherto/qvac.git
cd qvac/packages/sdk-kotlin
```

2. The examples live in `examples/src/`. This is the quickstart script, `examples/src/Quickstart.kt`:

```kotlin
// Kotlin port of packages/sdk/examples/quickstart.ts.
//
// Load a model (with download progress), run a streaming completion, unload.
//
// The client is coroutine-based, so the script body lives in `runBlocking`.
// On desktop JVM, `JvmBareKitTransport.connect()` starts the worker inside this
// JVM process.
//
// RUN: ./gradlew -p examples run -Pexample=Quickstart

import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.QvacCompletionEvent
import io.tether.qvac.sdk.QvacMessage
import io.tether.qvac.sdk.QvacProgressEvent
import io.tether.qvac.sdk.completion
import io.tether.qvac.sdk.generated.ModelConstant
import io.tether.qvac.sdk.generated.Models
import io.tether.qvac.sdk.generated.schema.LoadModelResponse
import io.tether.qvac.sdk.generated.schema.ModelProgressResponse
import io.tether.qvac.sdk.jvm.JvmBareKitTransport
import io.tether.qvac.sdk.models
import io.tether.qvac.sdk.run
import kotlinx.coroutines.runBlocking

fun main(): Unit = runBlocking {
    val client = QvacClient(JvmBareKitTransport.connect())
    try {
        val modelId = client.loadWithProgress(Models.LLAMA_3_2_1B_INST_Q4_0)

        val run = client.completion.run(
            modelId = modelId,
            history = listOf(QvacMessage.user("Explain quantum computing in one sentence")),
        )
        run.events.collect { event ->
            if (event is QvacCompletionEvent.ContentDelta) print(event.text)
        }
        println()

        client.models.unload(modelId)
    } finally {
        client.close()
    }
}

/** Load [model], printing download progress, and return its model id. */
private suspend fun QvacClient.loadWithProgress(model: ModelConstant): String {
    var result: LoadModelResponse? = null
    models.loadWithProgress(model.src, model.engine, model.name).collect { event ->
        when (event) {
            is QvacProgressEvent.Progress -> printProgress(event.value)
            is QvacProgressEvent.Result -> result = event.value
        }
    }
    val loaded = checkNotNull(result) { "loadModel ended without a result" }
    return loaded.modelId ?: error(loaded.error ?: "loadModel failed")
}

private fun printProgress(p: ModelProgressResponse) {
    val line = "▸ Downloading %.0f%% (%.1f/%.1f MB)".format(p.percentage, p.downloaded / 1e6, p.total / 1e6)
    if (System.console() != null) System.err.print("\r$line") else System.err.println(line)
    if (p.percentage >= 100) System.err.println()
}
```

3. Run the quickstart script:

```bash
./gradlew -p examples run -Pexample=Quickstart
```

The first run builds the SDK and its desktop worker, which takes a few minutes. Then you'll see the model download, and QVAC will stream the response tokens and print them to the terminal.

</details>

<details>
<summary><b>Swift</b></summary>

<br>

Run your first example using the Swift SDK, in an iOS or macOS app.

You need iOS or macOS on Apple silicon, at the versions in [Platform support](https://docs.qvac.tether.io/sdk/platform-support/), and Swift 6.1 or newer (Xcode 16.3).

1. Add the package to your app. In Xcode, choose **File > Add Package Dependencies**, enter `https://github.com/tetherto/qvac-sdk-swift`, set the dependency rule to the exact SDK version, and add the `QvacSDK`, `QvacBareKit`, and `QvacWorkerLLM` products to the app target. In a `Package.swift`:

```swift
dependencies: [
    .package(url: "https://github.com/tetherto/qvac-sdk-swift", exact: "<version>"),
],
targets: [
    .target(
        name: "MyApp",
        dependencies: [
            .product(name: "QvacSDK", package: "qvac-sdk-swift"),
            .product(name: "QvacBareKit", package: "qvac-sdk-swift"),
            .product(name: "QvacWorkerLLM", package: "qvac-sdk-swift"),
        ]
    ),
]
```

2. Start the worker of the profile the app links, load a model, and stream a completion:

```swift
import QvacBareKit
import QvacSDK

try await QvacClient.with(profile: .llm) { client in
    let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4) { progress in
        print("Downloading: \(Int(progress.percentage))%")
    }
    let run = try client.completion.run(modelId: modelId, prompt: "Name three colors of the rainbow in one sentence.")
    for try await token in run { print(token, terminator: "") }
    try await client.models.unload(modelId)
}
```

You'll see the model download first. Then QVAC will stream the response tokens. The [iOS example app](https://github.com/tetherto/qvac/tree/main/packages/sdk-swift/ios-example) is a SwiftUI app that does the same.

</details>

<details>
<summary><b>HTTP server</b></summary>

<br>

Launch the server with the CLI, then use QVAC as model provider for OpenAI-compatible tools like OpenCode and OpenClaw.

1. Install the CLI globally (this also installs `@qvac/sdk` as a transitive dependency):

```bash
npm install -g @qvac/cli
```

2. Create the examples workspace:
```bash
mkdir qvac-server
cd qvac-server
```

3. Create the `qvac.config.json` declaring one model to serve:

```json
{
  "serve": {
    "models": {
      "my-llm": {
        "model": "QWEN3_600M_INST_Q4",
        "default": true,
        "config": { "ctxSize": 8192 }
      }
    }
  }
}
```

4. Start the server (bound to `127.0.0.1:11435` by default):

```bash
qvac serve openai
```

The model downloads on first start and is preloaded into memory. You'll see progress in the server output.

5. From another terminal, hit it with any OpenAI-compatible client. A minimal `curl`:

```bash
curl http://localhost:11435/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "my-llm",
    "messages": [{"role": "user", "content": "Explain quantum computing in one sentence"}]
  }'
```

The response comes back as a single JSON payload with the model's answer. Add `"stream": true` to the body to get an SSE stream instead.

6. Point your AI tool at the server: open its model provider settings and add a new OpenAI-compatible provider with base URL `http://localhost:11435/v1`, any string as the API key, and `my-llm` as the model name.

> [!IMPORTANT]
> Setup varies by tool, and we ship dedicated plugins for some of them (like OpenCode and OpenClaw) that run the server for you. See [Connect AI tools to QVAC](https://docs.qvac.tether.io/cli/http-server/connection) for details.

</details>

<br>

> ⭐  If QVAC saves you from shipping yet another cloud dependency, give it a star, it helps other developers find the project!

## AI capabilities

| Task | Description | Package |
| --- | --- | --- |
| **Text generation** | LLM inference for text generation and chat via [Fabric LLM](https://github.com/tetherto/qvac-fabric-llm.cpp). | [`@qvac/llm-llamacpp`](packages/llm-llamacpp) |
| **Text embeddings** | Vector embedding generation for semantic search, clustering, and retrieval. | [`@qvac/embed-llamacpp`](packages/embed-llamacpp) |
| **RAG** | Out-of-the-box retrieval-augmented generation workflow. | [`@qvac/rag`](packages/rag) |
| **Fine-tuning** | Adapting LLMs to domain-specific tasks via LoRA. | [`@qvac/llm-llamacpp`](packages/llm-llamacpp) |
| **Multimodal** | LLM inference over text, images, and other media in one context. | [`@qvac/llm-llamacpp`](packages/llm-llamacpp) |
| **Image generation** | Text-to-image and image-to-image generation via a Diffusion backend. | [`@qvac/diffusion-cpp`](packages/diffusion-cpp) |
| **Video generation** | Text-to-video and image-to-video generation via a Diffusion backend. | [`@qvac/diffusion-cpp`](packages/diffusion-cpp) |
| **Music generation** | Music generation from text, lyrics, and musical controls via ACE-Step or MiniMax-Music3, with a reproducible [RTF benchmark](packages/audiogen-ggml/benchmarks/RTF-BENCHMARKS.md#result-validation). | [`@qvac/audiogen-ggml`](packages/audiogen-ggml) |
| **Transcription** | Speech-to-text via Whisper, NVIDIA Parakeet, or MOSS-Transcribe-Diarize, batch or live; streaming timestamps count from the session start ([Whisper streaming](packages/asr-ggml/docs/whisper.md#timestamps-and-segment-ids)). | [`@qvac/asr-ggml`](packages/asr-ggml) |
| **Speaker diarization** | Speaker turns and speaker-labelled transcripts. | [`@qvac/asr-ggml`](packages/asr-ggml) |
| **Audio decoding** | Audio decoding to streaming PCM via FFmpeg. | [`@qvac/decoder-audio`](packages/decoder-audio) |
| **Text-to-Speech** | Batch and streaming speech synthesis that an `AbortSignal` can cancel, voice cloning, speech-to-speech replies, and sound-effect generation. | [`@qvac/tts-ggml`](packages/tts-ggml) |
| **Translation** | Neural machine translation via Fabric LLM and [Bergamot](https://browser.mt). | [`@qvac/translation-nmtcpp`](packages/translation-nmtcpp) |
| **BCI** | Brain–computer interface transcription of neural signals to text via a Whisper backend. | [`@qvac/bci-whispercpp`](packages/bci-whispercpp) |
| **VLA** | Vision-language-action for robot control. | [`@qvac/vla-ggml`](packages/vla-ggml) |
| **OCR** | Text extraction from images via a GGML backend. | [`@qvac/ocr-ggml`](packages/ocr-ggml) |
| **Image classification and embeddings** | Image classification and image embeddings for retrieval. | [`@qvac/classification-ggml`](packages/classification-ggml) |

## Peer-to-peer

QVAC's built-in P2P capabilities let you build unstoppable internet systems without depending on centralized infrastructure:

- **Fetch models:** download AI models directly from peers through a distributed model registry, removing the need for centralized model hosting and distribution.
- **Blind relays:** route traffic through relay peers when devices cannot connect directly across NATs and firewalls, keeping the network connected without centralized infrastructure.

## Resources

Explore and use QVAC:

| Resource | Description |
| --- | --- |
| [**Docs**](https://docs.qvac.tether.io) | Comprehensive QVAC documentation. |
| [**Examples**](https://github.com/tetherto/qvac-examples/) | Sample apps and PoCs built with QVAC SDK. |
| [**Local model provider**](https://docs.qvac.tether.io/cli/http-server/connection/) | Use QVAC as a local model provider connected to your favorite AI tools. |
| [**QV.AC**](https://qv.ac) | Get to know our local AI assistant. |
| **Support and community** | We gather on [Discord](https://discord.com/invite/tetherdev) and [Keet](https://docs.qvac.tether.io/keet/). Ask for help, give feedback, and discuss QVAC. |
| [**Blog**](https://qvac.tether.io/blog/) | Tutorials, deep dives, engineering notes, and announcements. |
| [**Ecosystem**](https://qvac.tether.io) | Discover the broader QVAC ecosystem. |
| [**Research**](https://huggingface.co/qvac) | Papers, datasets, and models optimized for edge devices. |
| [**Our vision**](https://docs.qvac.tether.io/about/vision/) | Learn why Tether built QVAC. |

## Contributing

We welcome contributions! Feel free to open a pull request, report bugs, or share ideas through issues.

See [CONTRIBUTING](./CONTRIBUTING.md) for details.

To talk to Fabric's speech-to-speech pipeline through JavaScript, see the
[experimental ASR microphone demo](packages/asr-ggml/README.md#talk-through-the-javascript-binding),
which documents the matching Fabric build, desktop event stream, and recording options.

## Banners and badges

Built something with QVAC? Add a badge to your README to show it and help others discover QVAC:

[![Built with QVAC](https://raw.githubusercontent.com/tetherto/qvac/refs/heads/main/docs/branding/qvac-badge-green-light.svg)](https://github.com/tetherto/qvac) &nbsp; [![Built with QVAC](https://raw.githubusercontent.com/tetherto/qvac/refs/heads/main/docs/branding/qvac-badge-inline-green-light.svg)](https://github.com/tetherto/qvac)

```
[![Built with QVAC](https://raw.githubusercontent.com/tetherto/qvac/refs/heads/main/docs/branding/qvac-badge-green-light.svg)](https://github.com/tetherto/qvac)
```

The full set of banners and light/dark and inline badge variants, with copy-paste snippets, lives in [BADGES.md](./docs/branding/BADGES.md).
