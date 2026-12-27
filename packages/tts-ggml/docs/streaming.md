# Streaming

This page covers the two ways to stream audio: sentence streaming with
`runStreaming()` and native chunk streaming with `streamChunkTokens`. Support
differs by engine; see the Streaming column of the
[capability matrix](models.md#capability-matrix) and each engine guide.
Audio8 and Qwen3-TTS have their own native mode: with `streamOutput: true`
they emit PCM as codec windows finish and do not accept `streamChunkTokens`;
see [Audio8 streaming](audio8.md#streaming) and
[Qwen3-TTS streaming](qwen3-tts.md#streaming).

## Sentence streaming

Use when your text arrives as discrete sentences (e.g. buffered LLM
output) and you want the audio to flow sentence-by-sentence.  One
`onUpdate` event per input yield.

```js
async function * sentencesOverTime () {
  yield 'First sentence.'
  await new Promise(r => setTimeout(r, 200))
  yield 'The second arrives shortly after.'
}

const response = await model.runStreaming(sentencesOverTime())
await response.onUpdate(data => {
  // data.outputArray    — Int16 PCM for this sentence's audio
  // data.chunkIndex     — 0-based index of the yielded sentence
  // data.sentenceChunk  — the sentence text that produced this audio
}).await()
```

`runStreaming(textStream, options)` accepts a string, string array, iterable,
or async iterable. Async iterables default to `accumulateSentences: true` so
streamed fragments are buffered until a sentence delimiter is reached; strings,
arrays, and synchronous iterables default to one synthesis job per item. Set
`accumulateSentences` explicitly to override that behavior. Choose
`sentenceDelimiterPreset: 'latin'`,
`'multilingual'`, or `'cjk'`, or provide `sentenceDelimiter: RegExp`.
`maxBufferScalars` bounds buffered text and forces a flush when reached;
`flushAfterMs` flushes text that has remained incomplete for that duration.
Parler description fields, Audio8 `referenceAudio` / `referenceText` and the
Qwen3-TTS voice fields may also be supplied in the options and remain fixed
for the response.

Pass `signal` to cancel the stream. An abort rejects the response with the
signal's reason, cancels the sentence in flight, and stops reading the text
stream: buffered text is dropped, the idle flush is cleared, and the source's
`return()` is called.

Full runnable demo (with streaming playback):
`bare examples/chatterbox-sentence-stream-tts.js`

## Chunk streaming

Use when you want the fastest possible first-audio-out **within a
single utterance**.  The C++ engine splits each synthesis into chunks
of `streamChunkTokens` speech tokens (25 ≈ 1 s of audio; on MOSS the unit
is a codec frame, so 25 ≈ 2 s) and emits
audio per chunk, keeping HiFT's source cache phase-continuous across
seams so the joins are inaudible.

```js
const model = new TTSGgml({
  files: { modelDir: './models' },
  referenceAudio: './voices/jfk.wav', // optional
  streamChunkTokens: 25,              // ~1 s of audio per chunk
  streamFirstChunkTokens: 10,         // smaller first chunk = faster first-audio-out
  cfmSteps: 1,                        // 1-step meanflow: halves CFM cost
  config: { language: 'en' }
})

await model.load()

const response = await model.run({ input: 'A long sentence produces many chunks...' })
await response.onUpdate(data => {
  if (data && data.outputArray) playPcmChunk(data.outputArray)
}).await()
```

Full runnable demo (with gapless playback via `sox` or `ffplay`):
`bare examples/chatterbox-chunk-stream-tts.js`

Long utterances re-synthesize the whole emitted prefix for every chunk by
default; `streamLeftContextTokens` (typically 25-50) keeps only that many
tokens of left context per chunk, which bounds the per-chunk cost.

### Supertonic chunk streaming

Supertonic streams the same way, but its chunks are measured in text tokens
(Unicode code points; about 50 for English, 25-30 for CJK). The engine snaps
each boundary to a sentence end, clause or space within
`streamChunkTolerancePct` of the target and never emits a chunk shorter than
`streamMinChunkTokens`. Supertonic native streaming cannot be combined with
the LavaSR enhancer or denoiser; use sentence-level streaming for enhanced
output.

```js
const model = new TTSGgml({
  files: { supertonicModel: './models/supertonic3-q8_0.gguf' },
  streamChunkTokens: 50,      // text tokens per chunk
  streamFirstChunkTokens: 20  // smaller first chunk
})
```

Full runnable demo (with streaming playback): `bare examples/supertonic-chunk-stream-tts.js`

Playback for the streaming demos is described in
[Examples](examples.md#streaming-playback).
