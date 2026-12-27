# API

This page covers the `TTSGgml` lifecycle, its methods, the response it
returns, and the text helpers. Constructor options are in
[Configuration](configuration.md); error codes are in
[Error codes](error-codes.md).

## Lifecycle

Create an instance with `new TTSGgml(options)` (see
[Constructor options](configuration.md#constructor-options)), then `load()`
it. The addon runs in-process with a persistent native engine — the GGUFs, the S3Gen
preload, the ggml backend, and any voice-conditioning tensors are
loaded once and reused across every synthesis call.

## Methods

- `await model.load()` — construct the native engine (loads T3, preloads
  S3Gen, bakes voice conditioning).  Subsequent `run()` calls reuse all
  of it.
- `await model.unload()` — release everything.  Idempotent.
- `await model.reload(newConfig)` — re-create the engine with a new
  config (`language`, `useGPU`, `outputSampleRate`, …).  Overlapping
  reloads run one after another, in call order.  A reload that fails leaves
  the model unloaded with the configuration that last loaded.
- `await model.destroy()` — `unload()` + mark this instance dead.
- `await model.cancel()` — best-effort cancel of any in-flight run.  It stops
  T3 decode on the next token; an in-flight S3Gen chunk runs to completion.
- `await model.warmUp(text)` — Supertonic-only native warm-up without a PCM response.
- `await model.getCoremlStatus()` — the engine's Core ML status, or `null`
  (see [Core ML options, status and labels](gpu-and-backends.md#core-ml-options-status-and-labels)).
- `await model.coremlPrewarm(scope, wait)` — request more Core ML sidecars
  and optionally wait for them; rejects while a synthesis is running, and
  `unload()` / `reload()` / `destroy()` stop a waiting one before they resolve.
- `TTSGgml.getVoiceControls()` — static: tts-cpp's emotion / pace vocabulary
  and each engine's supported subset (see [Emotion & pace](configuration.md#emotion-and-pace)).
- `model.run({ input, type: 'text' })` → `QvacResponse`.
- `model.run({ input, seconds, negativePrompt, steps, guidance, shift })` →
  moss-sfx: one sound effect of `seconds` length; the controls are optional
  and moss-sfx-only (see [MOSS-SoundEffect](moss-soundeffect.md)).
- `model.run({ input, audio, sampleRate, messages, systemPrompt, replyVoice,
  replyVoiceSampleRate, maxReplySeconds, maxNewTokens, textReply, greedy,
  temperature, topP, topK })` → moss-speech: one spoken (or text) reply with
  its text in `data.text`; the fields are moss-speech-only (see
  [MOSS-Speech](moss-speech.md)).
- `model.run({ input, streamOutput: true })` → sentence-chunked
  synthesis driven by the JS-side sentence splitter (see
  `lib/textChunker.js`).  Equivalent to `runStream(input)`.
- `model.run({ input, signal })` → pass an `AbortSignal` to cancel the
  run, batch or `streamOutput: true`: when the signal aborts,
  `response.await()` rejects with the abort reason and the native job in
  flight is cancelled.  A streaming run dispatches no further sentence.  An
  already-aborted signal rejects without dispatching the engine and without
  touching any other request in flight.
- `model.runStream(text, { locale?, maxChunkScalars?, signal? })` → same as
  above, but the options read more naturally for the "split this long
  string" use case.
- `model.runStreaming(textStream, opts)` → streaming input + streaming
  output. `opts` accepts `signal`, `accumulateSentences`,
  `sentenceDelimiter`, `sentenceDelimiterPreset`, `maxBufferScalars`,
  `flushAfterMs`, Parler description fields, and Audio8 reference fields (see
  [Sentence streaming](streaming.md#sentence-streaming)).  An abort also stops
  reading `textStream`: buffered text is dropped and the source's `return()`
  is called.

## Response shape

All `run*` methods return a `QvacResponse` (from `@qvac/infer-base`):

```js
response.onUpdate(data => {
  data.outputArray   // Int16Array — mono PCM
  data.sampleRate    // actual rate: Chatterbox/CosyVoice3/MOSS/MOSS-Speech 24000, Supertonic/Parler/Audio8 44100, MOSS-SoundEffect and enhancer 48000
  data.text          // MOSS-Speech only: the reply's text
  data.chunkIndex    // present on sentence-streaming events only
  data.sentenceChunk // present on sentence-streaming events only
})
await response.await()

// response.stats — only when constructor had `opts: { stats: true }`
response.stats.totalTime         // seconds
response.stats.realTimeFactor    // synthesis time / audio duration
response.stats.audioDurationMs
response.stats.totalSamples
response.stats.tokensPerSecond   // Audio8 and MOSS count codec frames, the others characters
response.stats.generatedFrames   // Audio8 and MOSS only: codec frames (Audio8 every 46 ms, MOSS every 80 ms)
response.stats.codecSidecarLoaded // Audio8 only, macOS / iOS: 1 while the Apple Core ML codec sidecar is attached
response.stats.codecOnCoreml     // Audio8 only: 1 when this synthesis ran the codec on that sidecar, 0 when on the ggml backend
response.stats.dacBackend        // where a Core ML-capable stage ran: 'ggml', 'coreml-ane', ... or 'mixed'
                                 // (also decoderBackend, s3genBackend, vocoderBackend, codecBackend, frontendBackend,
                                 // f0Backend, hiftBackend, tokenizerBackend, ditBackend, vaeBackend, flowLmBackend, mimiBackend)
response.stats.coremlPending     // engines on the shared Core ML runtime: 1 when a stage ran on ggml while its sidecar was still being prepared
response.stats.backendDevice     // 0=CPU, 1=GPU
response.stats.backendId         // 0=CPU, 1=Metal, 2=CUDA, 3=Vulkan, 4=OpenCL, 5=WebGPU, 99=other
// present when a LavaSR enhancer is active:
response.stats.enhancerBackendDevice // -1 none, 0 CPU, 1 GPU
response.stats.enhancerBackendId
```

For `runStream()` and `runStreaming()`, the backend fields (`backendDevice`,
`backendId`, `gpuUnsupported`, and the LavaSR `enhancerBackend*` and
`denoiserBackend*` pairs) and the Audio8 codec fields (`codecSidecarLoaded`,
`codecOnCoreml`) retain the last chunk that reported each field, including zero
when a sidecar is retired or synthesis falls back to ggml. They are not summed;
if no chunk reports a field, it remains absent. The Core ML labels
(`dacBackend`, `s3genBackend`, ...) keep the label every chunk reported, or
`mixed` once two differ, and `coremlPending` is 1 when any chunk reported 1.

## Text helpers

The sentence splitter is available from
`@qvac/tts-ggml/text-chunker` as `splitTtsText`. The incremental sentence
buffer is available from `@qvac/tts-ggml/text-stream-accumulator` as
`accumulateTextStream`. The existing
`@qvac/tts-ggml/lib/textStreamAccumulator.js` deep path remains supported.
