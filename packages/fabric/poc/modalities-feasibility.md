# Shared Fabric service: image and speech feasibility

Study snapshot: the text-only PoC at `0f04f3f1f`. See [current implementation and validation](README.md) for subsequent LLM work; the speech assessment remains a feasibility study.

Date: 2026-12-09

Status: source-level feasibility study. No image or speech inference has been
executed through the new service for this study.

## Overview for reviewers

**The thin-addon architecture can extend to image input and speech. Reusing
llama-server directly covers image input and some speech models; covering the
existing speech addons requires additional service adapters inside Fabric.**

The common boundary remains: the addon translates JavaScript values and delivers
events; Fabric owns loaded models, inference, cancellation and native session
state. Speech does not require a listening server or a separate process.

| Area | Finding | Work before a modality PoC |
| --- | --- | --- |
| Image input on `llm-llamacpp` | Strong fit for the existing llama-server service. Its underlying context already loads multimodal projectors and executes image prompts. | Remove the facade's deliberate text-only restrictions; carry media bytes and preserve their order; map existing projector configuration. |
| `asr-ggml`: Whisper | Feasible through a Fabric speech service using the existing Whisper library. It is not a drop-in llama-server task. | Move native inference/session ownership into Fabric and expose PCM input and transcript events through a C facade. |
| `asr-ggml`: Parakeet and MOSS-Transcribe-Diarize | Feasible using existing persistent engine APIs already in the Fabric source tree. | Add engine adapters, serialize work per engine and map transcript/speaker/timestamp results. |
| `tts-ggml` | Feasible using existing persistent TTS engines in Fabric. llama-server also has a separate audio-generation path, with partial model-family overlap. | Expose synthesis and PCM events through the service. Reuse current engines to preserve existing model bundles. |

This is an architectural conclusion, not a claim that the current PoC already
runs these modalities. The current C facade rejects projectors and media and
only emits text. The completed Linux x64 CPU/CUDA/Vulkan release simulation
establishes text execution and packaging, not speech or vision execution.

**Recommendation:** retain the shared-library approach. Extend the existing
server service for vision; add speech engine adapters behind the same Fabric
service conventions. Do not make porting every speech model to llama's model
and slot abstractions a prerequisite. This keeps inference changes in Fabric
and lets the public JS interfaces stay unchanged.

## Scope and evidence

Reviewed sources:

- QVAC PoC: `0f04f3f1ff048f37bb40808b12f31e96ae177d73`.
- Native server service: `4dbc42a92c63070a769379787017437a2f9bc4ed`.
- QVAC main checked at `bf19e6a2c34b4603423857fcab28734e237518ef`.
  The ASR/TTS CMake files and speech source lock match the PoC checkout.
  The LLM JS change since the PoC concerns pause-checkpoint cleanup, not media
  transport. The PoC's Fabric service is still an opt-in branch change.
- The addon's [speech source lock](../../../cmake/qvac-addon/speech-source.json)
  selects `cbba0e2effc8fe3efef2c42187a0f3ed145c7511`, under
  `engines/speech` in the same native repository. Relevant engine headers at
  that pin were checked as well as the server branch. These are different pins;
  implementation must select one compatible source revision and rebuild together.

The speech scope is `asr-ggml` and `tts-ggml`, including their engine families.
Audio decoding remains an upstream input concern; replacing `decoder-audio`,
BCI, music generation, image generation and other addons is outside this study.

## Image input: reuse the server's existing execution path

### What is already available

The native [server context](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/4dbc42a92c63070a769379787017437a2f9bc4ed/tools/server/server-context.cpp)
loads `params.mmproj.path`, configures its backend and image token budget, and
initializes `mtmd`. Its task loop processes multimodal prompt chunks, including
image embeddings and their positions. The
[server media preparation](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/4dbc42a92c63070a769379787017437a2f9bc4ed/tools/server/server-common.cpp)
accepts image content, decodes bytes and produces the prompt's media markers.
The service already links `server-context`, which links `mtmd`; no second
vision execution engine needs to be compiled into the addon.

The obstruction is in the PoC
[C facade](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/4dbc42a92c63070a769379787017437a2f9bc4ed/tools/server/qvac-server.cpp):
`configure()` rejects a nonempty `projectionPath`; `chat_body()` accepts only
one text envelope with string message content. The
[thin binding](../../llm-llamacpp/addon/src/js-interface/server-binding.cpp)
JSON-stringifies the request, which is insufficient for typed media buffers.

The existing [JS implementation](../../llm-llamacpp/src/index.ts) already supports
paths, `Uint8Array` media, and interleaved text/media parts. It hoists byte
buffers next to a serialized history and preserves their association by order.
The service must consume that contract, rather than requiring an application
to adopt OpenAI content objects.

### Implementation

1. Map `projectionPath` to the server's projector model configuration. Carry
   projector placement and image limits into Fabric; initially support a
   documented subset and reject unsupported options explicitly. Retain CPU
   projector execution as a supported fallback where the existing model permits it.
2. Extend the C ABI with request-scoped media descriptors: bytes, byte count,
   media identity/order and optional path information. The wrapper reads JS
   values and keeps or copies their backing storage until the native call ends.
   Fabric owns path loading, validation and conversion to server requests.
3. For the smallest first implementation, Fabric can translate the supplied
   bytes to data-URI image content and call the existing in-memory chat route.
   That reuses server preparation at the cost of base64 copies. Subsequently
   pass ordered raw buffers into server preparation directly, inside Fabric.
   Neither option requires HTTP transport or addon-side image decoding.
4. Preserve order for both standalone media messages and interleaved parts,
   across multiple user turns. Do not collect all images at the beginning of
   the rendered conversation. Absolute local paths need explicit handling:
   the HTTP route's restricted `file://` handling is not equivalent to QVAC's
   existing absolute-path API.
5. Keep media, projector state, prompt preparation and generation on the same
   engine/request lifecycle. Cancellation must release media without affecting
   another request. Reuse the server's positional and embedding logic rather
   than moving the addon's `MtmdLlmContext` or scheduler into the wrapper.

There is no identified execution-model blocker. The remaining questions are
configuration compatibility, buffer ownership and actual model/backend runs.
Image cache persistence, prefill and exact vision metrics can remain outside
this first PoC. Preserve the current public rejection of media in `calcTokens`
until a deliberate compatibility change is made.

## Speech: reuse native engines behind a Fabric service

### Existing boundary and model coverage

The [speech build helper](../../../cmake/qvac-addon/speech-engines.cmake)
currently fetches native speech sources and compiles them into the consumer
addons against Fabric's shared ggml. Therefore, sharing ggml is already solved;
moving inference ownership out of the addon is the next step.

The native tree already has an optional
[speech superbuild](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/4dbc42a92c63070a769379787017437a2f9bc4ed/engines/speech/CMakeLists.txt),
enabled at the root by `FABRIC_BUILD_SPEECH`, with engine feature gates and one
ggml provider. Those engines are not automatically dispatched by llama-server.
Its CMake target links llama/common/mtmd, not the existing Whisper, Parakeet and
tts-cpp engine targets.

| Existing addon engine | Reusable Fabric implementation | Implication |
| --- | --- | --- |
| Whisper, including Silero VAD | Vendored Whisper API; addon calls `whisper_full` today | Keep current GGML `.bin` models. Move the addon-owned VAD/streaming processor into a JS-independent speech service when streaming is added. |
| Parakeet: TDT/CTC/RNN-T/EOU, related ASR variants and diarizers | `parakeet::Engine`, `StreamSession`, diarization and attributed-transcription APIs | Existing GGUFs and decoding algorithms can remain. Begin with offline transcription; add streaming and diarization capabilities incrementally. |
| MOSS-Transcribe-Diarize | `parakeet::moss::TranscribeEngine` | Already has PCM transcription, progress, cancellation and structured transcript results. No conversion into a llama model is required. |
| Chatterbox, Supertonic, Parler, CosyVoice3, Audio8, Pocket TTS and MOSS-TTS/TTSD | Persistent `tts_cpp` engine APIs | Wrap current engines; retain existing bundles, voices and engine-specific options as each adapter is enabled. |
| MOSS-SoundEffect, MOSS-Speech and LavaSR | Existing sound-effect, spoken-reply and enhancement APIs | Same service boundary is plausible, but different inputs/results and multi-stage lifecycles need separate adapters and validation. They are not covered by a basic TTS demo. |

Concrete APIs are documented in the native
[Parakeet engine](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/cbba0e2effc8fe3efef2c42187a0f3ed145c7511/engines/speech/parakeet/include/parakeet/engine.h),
[MOSS transcription engine](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/cbba0e2effc8fe3efef2c42187a0f3ed145c7511/engines/speech/parakeet/include/parakeet/moss_transcribe.h)
and [TTS public headers](https://github.com/tetherto/qvac-fabric-llm.cpp/tree/cbba0e2effc8fe3efef2c42187a0f3ed145c7511/engines/speech/tts/include/tts-cpp).
Much of speech inference is already encapsulated there; the migration mainly
moves integration and lifecycle ownership, unlike the duplicated LLM scheduler.

### Why not send every speech request to the current llama-server routes?

The server does have audio input, realtime transcription and `/tts` /
`/v1/audio/speech` handlers. Its
[audio-generation model list](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/4dbc42a92c63070a769379787017437a2f9bc4ed/docs/multimodal/tts.md)
includes Pocket TTS and Chatterbox, alongside models not currently exposed by
`tts-ggml`. This is useful overlap, not compatibility with the entire addon.

For example, the server's Pocket/Chatterbox conversion uses a llama model plus
an `mmproj`, whereas the speech addon uses its tts-cpp bundles. The same family
name does not prove those files are interchangeable. The pinned server docs
also state that Chatterbox multilingual's classifier-free guidance is not yet
supported in llama-server. A Whisper encoder inside `mtmd` is not a replacement
for the complete Whisper addon and its VAD/session contract, nor is an mtmd
Parakeet encoder the complete native Parakeet engine.

If the goal were only one speech demo using the literal llama-server path,
Pocket TTS or Chatterbox Turbo would be candidates after validating the expected
conversion and speaker inputs. That would leave the rest of the current speech
portfolio unresolved. Reusing the existing speech engines gives the broader
architecture a credible path without replacing supported models.

### Implementation

- Add versioned speech service operations in Fabric, with opaque engine and
  stream handles. Reuse lifecycle/admission/cancellation conventions from the
  text service; do not overload its text-token callback or text-only stats
  struct with incompatible audio payloads.
- Accept PCM buffers with explicit sample format, rate, channels and frame
  count. The existing ASR JS normalization to float32 can stay unchanged.
  Return transcript segments with timestamps and optional speaker information;
  return TTS PCM chunks with their rate and completion status, preserving the
  existing JS `Int16Array` output contract.
- Keep engine configuration translation, model loading, synthesis/transcription,
  DSP/post-processing, native buffering and session state in Fabric. Leave
  only JS marshalling, generic job integration and event delivery in the native
  bindings. Existing public JS orchestration and configuration validation can
  remain for the PoC.
- Use one execution owner per speech engine. The Parakeet and Supertonic APIs
  explicitly prohibit concurrent inference on one instance. Serialize that
  instance; different handles may execute independently. Sharing Fabric or a
  ggml registry does not imply a universal multimodal batch scheduler.
- Give input streams explicit start/feed/finish/cancel semantics and bounded
  queues. Distinguish finalization, which flushes trailing audio, from
  cancellation, which discards it. Close admission, cancel and join workers
  before destroying engines. Port Whisper's addon-owned streaming processor
  without depending on JS types or the addon's output queue inside Fabric.
- Keep callbacks native and document borrowed-buffer lifetimes. Copy before
  delivering asynchronously to JS, catch exceptions within each ABI boundary
  and deliver one terminal event per request. Register cancellation before
  dispatch so engine APIs that reset cancellation at entry do not lose a stop.

These are proposed operations, not functions already exported by the PoC.
Adding only another wrapper over the current addon-owned engine objects would
not meet the goal: the engines and inference-specific integration must actually
live in Fabric's service build.

## Build, packaging and supported platforms

For the first native PoC, enable only the chosen speech engine features and
link their service adapters into the existing Fabric carrier. Remove the
corresponding engine sources/archives from the opt-in speech addon targets.
Keep one ggml shared core, one backend registry and the matching GPU modules.
The current overlay needs explicit speech features and dependencies; enabling
the server-service feature alone does not build the speech engines.

Align the speech and server source pins and rebuild all native consumers;
do not combine arbitrary C++ headers or prebuilt archives across the two pins.
Retain the existing library-only build choices, including disabled upstream
Whisper Parakeet targets and no CLI/server executables. Preserve TTS tokenizer
dependencies such as MeCab and its model/dictionary assets where required.

The first carrier build proves the boundary, not the ideal release size. Before
production, measure added size and decide whether optional Fabric-owned speech
modules should carry some engines so text-only installations do not acquire
the entire speech stack. Such modules must import the same shared core and
remain owned/versioned by Fabric; they do not need to restore inference code
to the addon.

| Current target | Architectural fit | Required follow-up |
| --- | --- | --- |
| Linux x64 and arm64 | Embedded libraries fit existing packages. | CPU baseline; validate applicable Vulkan/CUDA paths and preserve the existing Linux x64 CUDA sidecar split. Other accelerator packages remain engine-specific. |
| macOS arm64 and x64 | Existing native speech engines and mtmd already build for Apple hosts. | Metal placement, optional Core ML frameworks/sidecars, resource lookup and worker/cache teardown. Enable Objective-C languages before dependency configuration where required. |
| Windows x64 | C facade avoids exporting C++ layouts. | Correct DLL exports/import libraries, consistent CRT/allocator ownership, backend discovery, and TTS/MeCab entry-point handling. |
| Android arm64 | In-process service fits current app packaging. | NDK/STL consistency, Vulkan/OpenCL selection, mobile asset paths and memory limits. |
| iOS device and supported simulators | In-process service fits app embedding without child processes. | Correct per-slice architectures, Metal/Core ML assets and lifecycle; keep HTTP listener/tool dependencies optional. |
| LLM browser build | Same service ownership can be compiled statically to Wasm; a native shared library cannot be reused there. | Reconcile its separate source lock and add a cooperative/asynchronous worker driver. Its current target still compiles the legacy engine. Image memory/copies and WebGPU yielding require a separate PoC; native thread-loop validation does not establish browser feasibility in practice. |

Speech addons do not currently advertise the LLM browser target. This study
does not add that support. Preserve each modality's actual engine/backend
coverage rather than assuming every engine supports every available ggml device.
Keep the opt-in implementation alongside current builds until the relevant
target is validated; Linux success alone must not trigger a global cutover.

## HTTP access and coherent state

The existing SDK HTTP gateway can continue through its SDK/worker/addon path
and reach these same Fabric service handles. A future native HTTP frontend can
also call the service, but must attach to the existing logical engine rather
than load another copy by pathname. Handles are process-local; a Node gateway
must use the worker transport to reach engines owned by Bare.

Keep one owner for each model/stream and route requests, cancellation, reload
and unload through that owner. Namespace request identities by client/owner;
one frontend must not cancel another frontend's requests. Different modalities
can share the runtime and capacity policy without sharing conversation KV,
audio caches or incompatible execution contexts. An HTTP handler must not call
the engine's C++ methods alongside the service's own workers.

This needs no HTTP listener in the first modality PoC. Simultaneous addon/HTTP
ownership and the existing SDK cache/fit requirements remain separate gates.

## Smallest useful validation sequence

1. **Image + text:** extend `llm-llamacpp` using the existing Qwen3.5 0.8B model
   and matching projector fixture, subject to a successful load on the selected
   source pin. Check a recognizably image-dependent answer, both byte and path
   input, ordered text/media, two distinct images, repeat requests, cancellation
   and unload. Start on Linux CPU, then exercise GPU/projector placement.
2. **Batch ASR:** wrap Whisper first and transcribe a known short PCM fixture
   with expected text and plausible timestamps, repeat and cancel/recover.
   Add one Parakeet TDT fixture to prove dispatch to a second native engine
   without routing it through llama decode. Defer live VAD and diarization.
3. **TTS:** wrap Supertonic with a preset voice. It proves a non-llama synthesis
   pipeline can live behind the same service boundary. Verify nonempty finite
   PCM, correct rate/format/duration, repeat and cancel/recover, and check spoken
   content through listening or an independent ASR fixture. Add streaming
   output and one cloned-voice engine after the batch path works.
4. **Release path:** repeat the isolated Verdaccio install with the selected
   speech packages plus image-enabled LLM. Use no workspace links or native
   file copying. Confirm the addons import only the service boundary for
   inference, one ggml-base provider is loaded, and binaries/backends originate
   from the installed packages. Exercise text and speech in the same process
   and unload one while another remains usable.
5. **Portability:** compile the selected services across existing native target
   slices, then run model-backed checks on representative Apple, Windows,
   Android and iOS devices before enabling those targets. Validate LLM Wasm
   independently. Other models, full DSP parity and advanced streaming remain
   explicit follow-ups.

The first three steps are sufficient to turn the source-level finding into
runtime evidence for the requested modalities. No model downloads, product
code changes, CI runs or remote PR updates were performed as part of this study.
