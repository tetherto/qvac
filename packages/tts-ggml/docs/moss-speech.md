# MOSS-Speech

This page covers MOSS-Speech, the speech-to-speech engine for a desktop GPU:
usage, conversation turns and limits, and GPU residency.

For runnable scripts, see [Examples](examples.md#moss-speech).

## Usage

MOSS-Speech answers a spoken question with speech, with no text step in
between: a 9B language model with separate text and audio branches reads the
question's speech tokens and writes the reply's, and the codec speaks them in a
24 kHz voice.  It ships as two GGUFs, the language model and the codec (which
also carries the default reply voice).  Select it with
`engine: TTSGgml.ENGINE_MOSS_SPEECH` or by staging `moss-speech-*.gguf` and
`moss-speech-codec-*.gguf` in the `modelDir`; `q8_0` is preferred over `bf16`
when both are there.

```js
const assistant = new TTSGgml({
  engine: TTSGgml.ENGINE_MOSS_SPEECH,
  files: { modelDir: './models' },
  config: { useGPU: true },
  opts: { stats: true }
})
await assistant.load()
const response = await assistant.run({
  input: '',                    // or a typed question instead of `audio`
  audio: questionPcm,           // Int16Array or Float32Array, mono
  sampleRate: 16000,            // of `audio`, 8000..192000
  messages: [                   // optional earlier turns, oldest first
    { role: 'user', text: 'Hi, I am planning a trip.' },
    { role: 'assistant', text: 'Great, where to?' }
  ],
  systemPrompt: 'Answer briefly.', // optional; replaces the default system turn
  replyVoice: voicePcm,         // optional reply voice (up to 60 s of mono PCM)
  replyVoiceSampleRate: 24000,
  maxReplySeconds: 20,          // optional cut of the spoken reply
  maxNewTokens: 1000,           // optional, 1..4096
  textReply: false,             // true: answer in text only, no audio
  greedy: false, temperature: 0.7, topP: 0.95, topK: 20 // optional sampling
})
await response.onUpdate((data) => {
  // data.outputArray: 24 kHz Int16 PCM of the spoken reply
  // data.text: the reply's text channel (the whole answer with textReply)
}).await()
```

## Conversation turns and limits

When `maxNewTokens` is omitted, MOSS-Speech uses the remaining model context
after the prompt instead of an implicit 1000-token budget. The JavaScript API
currently accepts explicit budgets from 1 to 4096; the native engine also
checks that the requested budget fits the remaining context. `maxReplySeconds`
is optional and defaults to no time cut.

The user turn is either `audio` (with `sampleRate`) or the run `input` text,
not both; each entry of `messages` carries exactly one of `text` or `audio`
(with its `sampleRate`).  Every call is one exchange: pass the earlier turns in
`messages` to keep a conversation going.  `seed` (constructor) makes sampled
replies reproducible.  The reply comes back in one piece: there is no streaming
(`runStream()`, `runStreaming()`, `run({ streamOutput: true })` and
`streamChunkTokens` are rejected), `config.outputSampleRate` must be unset or
`24000`, and the LavaSR stages and `referenceAudio` are not supported.  On an
Apple M1 Ultra GPU the model generates about 47 reply tokens per second in
`q8_0` (32 in `bf16`) against the 12.5 tokens per second of speech it produces;
preparing the default voice adds a few seconds to the first reply of an
instance.  Runtime stats add `promptTokens`, `generatedTokens`, `replyTokens`,
`truncated` and the per-stage `encodeMs` / `prefillMs` / `generateMs` /
`decodeMs`.

## GPU residency

When both the language model and audio decoder run on the GPU and fit in
device memory, MOSS-Speech keeps both loaded across replies. It returns to
loading the stages separately when a long reply, custom voice, or prompt
exceeds the available memory budget.

MOSS-Speech has no memory-preflight fitter; see
[Assessing fit](assessing-fit.md).
