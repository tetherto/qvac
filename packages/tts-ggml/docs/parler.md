# Parler

Parler is a description-conditioned text-to-speech engine at 44.1 kHz: a
natural-language caption, or template fields such as `voice` and `emotion`,
sets the voice. This page covers its models, descriptions and emotions,
options and the Core ML sidecars on Apple.

For runnable scripts, see [Examples](examples.md#parler).

## Model files

Parler ships the English mini and large checkpoints (`parler-mini-v1-*.gguf`,
`parler-large-v1-*.gguf`) and the indic checkpoint for 21 Indic languages
(`parler-indic-*.gguf`), each published per quant tier.
`parler-mini-v1-q8_0.gguf` is the recommended English checkpoint for caption
and emotion control. See [Model files](models.md#model-files) for the layout
and [Downloading and converting](models.md#downloading-and-converting) for the
registry download.

## Descriptions and emotions

Parler is **description-conditioned**: the voice is controlled by a
natural-language caption, not a voice id.  Two mutually exclusive ways to
set it (same level = constructor or per-call; setting both throws):

- `description` (alias `voiceDescription`) — a full free-text caption.
- Template fields — `voice`, `pitch`, `expressivity`, `noise`, `reverb`,
  `quality`, plus the cross-engine `emotion` / `pace` — rendered natively in
  the models' training-caption phrasing.  All optional; with nothing set the
  models' recommended fallback caption is used, so Parler works out of the box.

```js
const model = new TTSGgml({
  files: { parlerModel: './models/parler-indic-q8_0.gguf' },
  voice: 'Rohit', // speaker name (indic: per-language voices, e.g. hi Rohit/Divya, gu Yash/Neha)
  emotion: 'happy'
})
await model.load()

// per-call override: template fields merge over the constructor's
await model.run({ input: 'आज मौसम बहुत अच्छा है।', emotion: 'sad' })
```

The indic model card lists 10 officially emotion-tested languages (Assamese,
Bengali, Bodo, Dogri, Kannada, Malayalam, Marathi, Sanskrit, Nepali, Tamil);
elsewhere — including Hindi/Gujarati and the English mini/large models —
emotion conditioning exists but is best-effort.  Per-call fields ride on
`run()` input and the `runStream`/`runStreaming` options (one description is
pinned per streaming response, keeping the native T5 cross-attention cache
hot).  Parler supports Metal GPU offload on Apple and the vendor-selected
Android GPU backend (`useGPU: true` / `nGpuLayers`), including Vulkan on ARM
Mali. Unsupported or unavailable backends fall back to CPU. It emits native
44.1 kHz.

## Options

Parler's sampling and length options (`temperature` / `topK` / `topP`,
`maxFrames`, `minNewTokens`, `normalizeNumbers`) are in
[Constructor options](configuration.md#constructor-options).

## Core ML sidecars

On Apple platforms, Parler can use optional Core ML decoder and DAC sidecars.
Set these **top-level constructor options**, or pass them to `reload()`:

```js
const model = new TTSGgml({
  files: { parlerModel: './models/parler-mini-v1-q8_0.gguf' },
  coremlDecoder: true,
  coremlComputeUnits: 'cpu_and_ane',
  coremlStrict: false,
  opts: { stats: true }
})
await model.load()
await model.reload({ coremlDecoder: false })
```

`coremlDecoder` is a boolean; omitting it keeps the engine's default.
`coremlComputeUnits` accepts `all`, `cpu_and_ane`, `cpu_and_gpu`, or `cpu_only`;
omitting it inherits the engine's environment/default policy. `coremlStrict`
is a boolean: omit it to inherit strict mode, or pass `false` to explicitly
permit fallback; it is an alias of `coremlUse: 'require'`. `coremlDecoder` and
`coremlStrict` are Parler-only load settings; `coremlComputeUnits` is one of
the shared [Core ML options](gpu-and-backends.md#core-ml-options-status-and-labels),
which also cover the DAC sidecar. All of them are rejected on per-call APIs. Reload options that fail validation are rejected before
replacing the current addon.
`assessFit()` accepts `coremlDecoder` to match the load's decoder policy.

Strict mode requires a usable DAC sidecar even when `coremlDecoder` is false;
enabling the decoder also requires its sidecar. A build without Core ML fails
in strict mode. Combining strict mode with `PARLER_COREML_DISABLE` remains a
fatal configuration under the engine's existing policy. On reload, omitted or
`undefined` settings retain their current values; an empty `coremlComputeUnits`
string is invalid. To return to inherited compute-unit or strict policy,
construct a new instance with the corresponding options omitted.

If the replacement model fails to load, `reload()` rejects and leaves the
instance unloaded with the requested settings retained. Recover by reloading
with a usable configuration or constructing a new instance.

With stats enabled, `decoderSidecarLoaded` and `dacSidecarLoaded` report `1`
while the corresponding sidecar remains attached. `decoderOnCoreml` and
`dacOnCoreml` report `1` only when that synthesis used the corresponding Core ML
stage; ggml fallback and mixed Core ML/ggml execution report `0`. Sentence
streams report Core ML execution only if every reported sentence used it;
sidecar availability retains the last report. These numeric flags describe
execution paths; they do not
identify whether Core ML scheduled work on the CPU, GPU, or Neural Engine.
`backendDevice` / `backendId` continue to identify the ggml backend, so a mixed
pipeline does not report all stages as Core ML. `dacBackend` and
`decoderBackend` name where each stage ran (`ggml`, a `coreml-*` label or
`mixed`), and `coreml: true` also generates a missing DAC sidecar on the
device; see [Core ML options, status and labels](gpu-and-backends.md#core-ml-options-status-and-labels).
