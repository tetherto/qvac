# Cohere Transcribe 2.0 engine

`engine: 'cohere-transcribe'` transcribes a whole recording in one of 14
languages. This page covers the model files, batch transcription and what the
engine does not do.

Snippets assume `ASRGgml` is required as in the
[Quickstart](../README.md#quickstart), and audio is 16 kHz mono (see
[Audio input](api.md#audio-input)).

## Model

[Cohere Transcribe 2.0](https://huggingface.co/CohereLabs/cohere-transcribe-2.0)
(2B parameters) and its 450M Nano variant, both Apache-2.0. Each model is two
GGUF files that belong together:

- `files.model`: the decoder;
- `files.encoder`: the audio encoder, named `mmproj-*.gguf`.

Languages: Arabic (`ar`), German (`de`), Greek (`el`), English (`en`), Spanish
(`es`), French (`fr`), Italian (`it`), Japanese (`ja`), Korean (`ko`), Dutch
(`nl`), Polish (`pl`), Portuguese (`pt`), Vietnamese (`vi`) and Chinese (`zh`).

A GGUF sniffs as parakeet, so always pass `engine: 'cohere-transcribe'`.

## Batch `run()`

```javascript
const model = new ASRGgml({
  files: {
    model: './models/cohere-transcribe.gguf',
    encoder: './models/mmproj-cohere-transcribe.gguf'
  },
  config: {
    engine: 'cohere-transcribe',
    cohereTranscribeConfig: { useGPU: true }
  }
})

await model.load()

const response = await model.run(float32Samples, { language: 'de' })
await response
  .onUpdate((segments) => {
    for (const s of segments) console.log(`[${s.start}-${s.end}] ${s.text}`)
  })
  .await()
```

Per-call options:

- `language`: one of the codes above, or `'auto'` (default) to let the model
  detect it. Set it when you know it, above all for clips under four seconds;
- `clean`: `true` leaves out fillers and repeated words. The default keeps them.

The engine cuts a recording at quiet points into chunks of at most 35 seconds
and returns one segment per chunk that has text. All segments arrive together
when the recording is done.

`config.cohereTranscribeConfig` sets the threads and the backend; see
[Configuration](configuration.md#cohere-transcribe-20).

## Limits

- **Timestamps** cover a chunk, not a sentence or a word, and are approximate:
  the engine derives them from the length of each chunk. Fabric can align words
  only with an encoder file that carries the alignment heads, and this engine
  does not expose it.
- **No streaming or reload:** `runStreaming()` and `reload()` reject with
  `NOT_SUPPORTED` (6019).
- **No speaker labels, hotwords or translation.**
- **No memory projection:** `assessFit()` does not know this engine.
- **Cancellation** takes effect between decoder steps. A chunk that is being
  encoded finishes first.
- A chunk whose text does not end within 512 tokens fails the request.

`CohereTranscribeRuntimeStats` lists the statistics: segment, audio token and
generated token counts, and `encodeMs` / `decodeMs`.

## Examples

See [Cohere Transcribe 2.0 examples](examples.md#cohere-transcribe-20).
