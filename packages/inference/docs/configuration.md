# Configuration

The configuration schema lives in `src/schemas/config.ts`; resolution and runtime
state live in their neighboring configuration and runtime modules. The SDK consumes
the exported inference surface rather than maintaining an independent schema.

- Resolve and validate configuration before exposing it to handlers.
- Keep runtime configuration immutable unless a public API explicitly defines a
  reload operation.
- Add a field to its schema, resolved state, public type surface, and focused tests
  together.
- Use cross-platform path and environment handling compatible with Bare and the SDK
  hosts.
- Never put credentials or machine-specific values in committed defaults or
  examples.

Read the current source before documenting defaults; configuration fields and
defaults are intentionally not duplicated here.

Every request and configuration object rejects a key its schema does not
declare, with `REQUEST_VALIDATION_FAILED` (50010). That covers `modelConfig`,
model sources and the runtime config's `deviceDefaults`; keys are camelCase.
A model constant is a valid model source anywhere one is accepted.
`test/request-schemas-strict.test.ts` fails for a request object that strips
unknown keys, and for a model constant the model source schema refuses.

The `ggml-object-pose` plugin uses `modelConfig.mode` for both loading and
memory estimates. The runtime applies matching `deviceDefaults` in order,
then the request. If no rule or request sets a mode, it selects CleanPose.
A rule or request that sets `mode: 'pose'` clears earlier grounding paths.
It cannot supply companion paths of its own. See the [object pose schema](../src/schemas/object-pose.ts)
for the available modes and the [3D grounding guide](../../sdk/docs/users/ai-capabilities/grounding-3d.mdx)
for WorldGround3D companion files.

The diffusion addon selects the performance profile. See the
[diffusion config schema](../src/schemas/sdcpp-config.ts) for defaults and
overrides and the [video generation guide](../../sdk/docs/users/ai-capabilities/video-generation.mdx#performance-profiles)
for supported hardware and LTX output limits.

Load-time fit checks and `assessModelFit` size bounded video at its declared
maximum width, height, and frame count. If any limit exceeds what the
[fitter](../src/plugins/builtin/sdcpp-generation/fit.ts) can size, the fit is
`unknown`.

`includeAudioDecoder` is a bundle-time option consumed by the SDK. Set it to
`false` for workers that only process raw PCM or streaming audio, and list the
required plugins explicitly. `audiogen-ggml` can also produce PCM or WAV without
FFmpeg. Compressed audio file decoding and compressed audiogen output formats
require `bare-ffmpeg` to be bundled.

Decoded audio input streams consume PCM updates without retaining a second
history in the decoder response. The decoder still buffers the encoded input,
and downstream stream queues can retain decoded PCM.

MOSS transcription uses the `moss-transcribe` model type and plugin. It supports
batch transcription, with optional `threads` and `useGpu` (Metal) model
configuration. Per-request `hotwords` or `prompt` and
`maxNewTokens` belong to `transcribe`, not model configuration. Metadata results
include timestamps and optional `speakerId` / `speaker` labels. Streaming,
and CoreML sidecars are not exposed by this plugin. `assessModelFit` accepts
a MOSS candidate with `transcriptionWorkload: { audioSeconds, prompt?, hotwords?,
maxNewTokens? }`, separate from `modelConfig`. An explicit positive recording
duration is required for a verdict; omitted workloads remain unknown.
The projection uses the same GPU/thread settings as the load, and uses registry
descriptions or local files without reading full weights into memory.

Nemotron 3 Diarization uses `parakeet-transcription` with a single local GGUF.
Offline metadata retains overlapping `speakerSegments`; streaming segment and
speaker-activity VAD events retain `speakerId`. `diarizationThreshold` and
`diarizationMinSegmentMs` are load-time controls and per-call streaming controls.
Omitted controls preserve native model defaults. Registry constants and model-output
validation are pending registry weights.

Parakeet loads take an explicit native `backend` selector (`auto`, `cpu`, `cuda`,
`vulkan`, `opencl`, `metal`, or an exact ggml device name), which overrides `useGpu`
and reaches the fit request. `speakerAttribution` adds a separate diarization
model, given as a `modelSrc` the plugin resolves into the
`speakerAttributionModelPath` artifact, for batch text-per-speaker transcription;
it is refused with `streaming`, left out of config reloads, and makes the fit
verdict `unknown` because the fitter projects one model. Parakeet streaming
segments and events keep the native `tokenIds`, `isFinal`, `chunkIndex`,
`eotConfidence`, end-of-turn `timestamp`/`confidence` and VAD `chunkIndex`.

Omit both the load-time `streamingChunkMs` and the per-call
`parakeetStreamingConfig.chunkMs` to use the model's native decode window.
Omitting only the per-call value inherits an explicit load-time override.
Offline TDT push streams, including Parakeet TDT v3, default to 30,000 ms and
require at least 30,000 ms. Explicit SDK overrides must be positive. Full
TranscribePsy EU uses its own default.

Standard TDT batch and push-stream transcription falls back to ggml when a
Core ML sidecar cannot safely handle the encoder input. A loaded sidecar does
not guarantee that every request uses Core ML; check `encoderUsedCoreml` in the
terminal statistics for actual use.

A streaming decode window is independent of the size of PCM writes: callers can
send small writes while the engine accumulates its supported window. Unsupported
explicit TDT windows fail through the normal request error path instead of
producing a truncated transcript.

TranscribePsy-250M-EU-sub (`PARAKEET_TRANSCRIBEPSY_250M_Q8_0`) loads through
`parakeet-transcription` as a TDT model; it detects its eight European languages
itself. The full TranscribePsy-250M-EU (`PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0`,
25 European languages) loads the same way from one GGUF that embeds its CAFE
adapters and language gate; `language` selects `en` (English trunk), `other`
(non-English adapters) or `auto` (the gate routes the recording; also the default
when omitted). On macOS and iOS the loader also stages the model's own Core ML
bundles from `qvac_models_compiled/ggml/transcribe-psy/2026-11-25/`: the registry
publishes `-encoder-shared` (loaded on Darwin 24 or later: macOS 15, iOS 18) and
`-decoder`, without `metadata.json`. The fixed `-encoder`, `-encoder-other` and
`-encoder-gate` programs, which replace the shared one on older systems, and the
FP32 `-flexible` programs are staged too once the registry lists them. Each
bundle is optional and the model runs on ggml without them; the EU-sub bundles do
not contain its adapters and are not used.
`longFormWindowFrames` and `longFormContextFrames` bound the offline
encoder window on long recordings in 80 ms encoder frames; the default `0` takes
the window the model recommends (60 s with 25 % overlap for TranscribePsy). Its
Core ML distribution, `PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0`, is an
encoder-less GGUF whose encoder and decoder bundles the loader stages beside it on
macOS and iOS; on any other platform that load is refused before the download.

TranscribePsy 2 loads the same way, as a TDT model with no language to set:
`PARAKEET_TRANSCRIBEPSY2_0_6B_{F16,Q8_0,Q5_0,Q4_0}` (25 European languages) and
`PARAKEET_TRANSCRIBEPSY2_250M_{Q8_0,Q5_0,Q4_0}` (EU-sub, eight). Its GGUFs come
from Hugging Face and keep every weight, so they run on ggml everywhere. On macOS
and iOS the loader also stages each model's `-coreml-encoder` and
`-coreml-decoder` bundles from the registry's
`qvac_models_compiled/ggml/transcribe-psy/2026-12-16/` beside the GGUF as
`<stem>-encoder.mlmodelc` and `<stem>-decoder.mlmodelc`; every quantization of a
model shares the pair, because the addon strips the tier from the GGUF name.
`cleanMode: true` selects TranscribePsy 2's Clean Mode (edited text without
fillers, repeated words and false starts). It is part of the load and the fit
request. The TranscribePsy2-0.6B `-cleanmode-` GGUFs embed the adapter and
default to verbatim transcription. Enabling Clean Mode on a GGUF without the
adapter fails at load time.

Image diffusion (`sdcpp-generation`, `mode: 'diffusion'`) takes optional Apple
Core ML sidecars: `coremlDiffusionModelSrc` (the denoiser: the FLUX.2 [klein] 4B
transformer, or the SD 1.x/2.x, SDXS or SDXL UNet; `coremlUnetModelSrc` is its
alias, and giving both is refused), `coremlTextEncoderModelSrc` (FLUX.2's Qwen3
text encoder) and `coremlTaeDecoderModelSrc` (the tiny-autoencoder decoder), plus
`taesdModelSrc` (TAESD or TAEF2 weights that replace the full VAE on every
platform). The plugin resolves them into the `coremlDiffusionModelPath`,
`coremlUnetModelPath`, `coremlTextEncoderModelPath`, `coremlTaeDecoderModelPath`
and `taesdModelPath` artifacts, which become the addon's `files.coremlDiffusion`,
`files.coremlUnet`, `files.coremlTextEncoder`, `files.coremlTaeDecoder` and
`files.taesd`. A sidecar source is a local `.mlmodelc` directory or folder of
`.mlmodelc` chunks, or the `registry://` address of one. The registry loader
treats an address ending in `.mlmodelc` as a bundle and one ending in `/` as a
folder whose entries must all be `<chunk>.mlmodelc/…` bundles with their root
`coremldata.bin`, named `<prefix>chunk<k>.mlmodelc` with one prefix and `k`
numbered 1, 2, … without a gap, as the diffusion engine loads them; the plugin
adds that slash to a sidecar address whose last segment has no extension, so
`…/klein4b_512` names the folder. The loader stages
every component with its layout, from the catalog's listing, the listing saved
by an earlier download, or the live registry's, and returns the directory;
`deleteCache` takes the same spelling. HTTP and `pear://` sidecar sources, the
sidecars off macOS and iOS, a Core ML text encoder without `llmModelSrc` (whose
GGUF still tokenizes the prompt), and all these sources outside image diffusion
are refused before any sidecar download. The primary model's download starts
alongside these checks, so it may already be under way when they refuse a load;
the refused load cancels it. The plugin never sets `prediction`, which
belongs to the UNet export (`'eps'` for the SD 2.1-base sidecar on SD 2.1). A
diffusion request with a `lora` is refused on a Core ML denoiser, and the fitter uses
compiled bundle metadata to account for Core ML before load. Before download,
it stages each bundle's root `coremldata.bin` from the registry and placeholders
of its other files. A missing or incomplete bundle description, or a FLUX.2
Core ML denoiser before macOS 15 and iOS 18, still yields `unknown`. A FLUX.2
text-to-image export edits with `initImageMode: 'initial'` (SDEdit); reference
editing needs a reference export. `SD_COREML_COMPUTE_UNITS` (`cpu_ne`, `all`,
`cpu_gpu`, `cpu`) and `SD_COREML_LOAD_ON_DEMAND` (`1` loads the FLUX.2 denoiser
and text encoder only while each runs; the default on iOS) are process-wide
environment variables the engine reads at load time; neither has a per-load
config field.

Decision models (`llamacpp-decision`) take images or audio only when loaded with
a projector. Pass it as `projectionModelSrc`: the plugin resolves it into the
`projectionModelPath` artifact, which the addon loads as `mmproj`.
`imageMaxMegapixels` and `audioMaxSeconds` cap the media a request may carry, and
a load that sets either one without `projectionModelSrc` is refused. A request
sends its media in `files`, and every state in a batch gets the same files. To
see what a loaded model accepts, read `images` and `audio` in the `decision`
field of its model info.
