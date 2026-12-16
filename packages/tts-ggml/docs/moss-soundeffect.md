# MOSS-SoundEffect

This page covers MOSS-SoundEffect, the text-to-sound-effects engine, for which
a desktop GPU is recommended: usage, memory preflight and the native
implementation.

For runnable scripts, see [Examples](examples.md#moss-soundeffect).

## Usage

MOSS-SoundEffect-v2 generates a sound effect from a text description: a Qwen3
text encoder reads the prompt, a DiT denoises a latent over a number of
flow-matching steps, and a DAC decoder turns it into 48 kHz mono audio of up
to 30 seconds.  It is not a speech model, and it ships as one GGUF.  Select it
with `engine: TTSGgml.ENGINE_MOSS_SFX` or by staging `moss-sfx-*.gguf` in the
`modelDir`.

```js
const sfx = new TTSGgml({
  engine: TTSGgml.ENGINE_MOSS_SFX,
  files: { modelDir: './models' },
  config: { useGPU: true },
  opts: { stats: true }
})
await sfx.load()
const response = await sfx.run({
  input: 'Heavy rain falling on a tin roof with distant thunder.',
  seconds: 10,              // (0, 30], rounded to 0.1 s; defaults to 10
  negativePrompt: 'music',  // optional
  steps: 100,               // optional; model default 100
  guidance: 4,              // optional; model default 4, 1 skips the negative branch
  shift: 5                  // optional; model default 5
})
```

The generation controls are per call and moss-sfx-only (`steps` in the
constructor is rejected); the output lasts `seconds` rounded to 0.1 s.  `seed` (constructor) makes a clip reproducible.  Every clip
costs about the same whatever its length, because the model always denoises a
30-second latent and crops it: about two minutes for 100 steps on an Apple M1
Ultra GPU, and much longer on CPU, so fewer `steps` trade quality for time.
There is no streaming (`runStream()`, `runStreaming()` and
`run({ streamOutput: true })` are rejected), `config.outputSampleRate` must be
unset or `48000`, and the LavaSR stages and voice options are not supported.

## Assessing fit

```js
const fit = await TTSGgml.assessFit({
  engineType: 'moss-sfx',
  mossSoundEffectPath: './moss-sfx-v2-q8_0.gguf',
  prompt: 'Rain falling on a tin roof.',
  seconds: 8,
  useGPU: false
})
console.log(fit.devices)
```

The fitter uses generation's tokenizer, request validation and graph builders,
without loading weights or generating audio. It supports full and metadata-only
GGUF files. `negativePrompt`, `steps`, `guidance` and `shift` keep their generation
semantics; `marginBytes` keeps the shared 256 MiB default. DiT processes the model's
full latent duration even for a short output. Requested seconds size decoder
windows and audio buffers. The shared compute arena for text/DiT and any
additional VAE demand is counted at its peak.
Host memory includes conditioning, temporary arrays and CPU fallback buffers.

Run `bare examples/moss-sfx-fit.js ./moss-sfx-v2-q8_0.gguf "Rain on a roof." 8`.

## Native generation

Native generation reuses fixed cross-attention K/V across diffusion steps and
uses Metal DiT FlashAttention when the GPU supports both attention shapes.
Memory preflight includes the request cache (360 MiB for guided generation
with the released models) alongside the scheduler's retained peak across text
encoding, diffusion and VAE decoding, including repeated requests.
FlashAttention can slightly change waveform samples. See the
[native SoundEffect guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/tts/docs/moss.md#moss-soundeffect)
for precision details and the M1 Ultra measurements.
