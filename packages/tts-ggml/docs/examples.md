# Examples

This page lists the example scripts in [`examples/`](../examples/) by engine
and how to run them. Run them with `bare` from the package directory.

## Contents

- [Chatterbox](#chatterbox)
- [Supertonic](#supertonic)
- [Parler](#parler)
- [CosyVoice3](#cosyvoice3)
- [Audio8](#audio8)
- [MOSS](#moss)
- [MOSS-SoundEffect](#moss-soundeffect)
- [MOSS-Speech](#moss-speech)
- [LavaSR enhancement](#lavasr-enhancement)
- [Other examples](#other-examples)
- [Streaming playback](#streaming-playback)

## Chatterbox

| Script | Demonstrates |
|---|---|
| `chatterbox-tts.js` | Batch synth + wav dump. `bare examples/chatterbox-tts.js "Hello"` |
| `chatterbox-mtl-tts.js` | Multilingual Chatterbox synthesis |
| `chatterbox-mtl-sweep-tts.js` | Multilingual Chatterbox sweep across languages |
| `chatterbox-adjust-speed.js` | Speaking-rate (`speed`) control |
| `chatterbox-sentence-stream-tts.js` | `runStreaming()` over an async iterator of sentences, with gapless streaming playback |
| `chatterbox-chunk-stream-tts.js` | Native per-chunk PCM streaming via `streamChunkTokens`, with gapless streaming playback |

## Supertonic

| Script | Demonstrates |
|---|---|
| `supertonic-tts.js` | Supertonic batch synth. `bare examples/supertonic-tts.js "Hello"` |
| `supertonic-mtl-tts.js` | Multilingual Supertonic synthesis |
| `supertonic-mtl-sweep-tts.js` | Multilingual Supertonic sweep across languages |
| `supertonic-sentence-stream-tts.js` | Supertonic sentence-level streaming |
| `supertonic-chunk-stream-tts.js` | Supertonic native chunk streaming via `streamChunkTokens`, with streaming playback |

## Parler

| Script | Demonstrates |
|---|---|
| `parler-tts.js` | Parler batch synth with voice/emotion templates. `bare examples/parler-tts.js "Hello" Laura happy` |

## CosyVoice3

| Script | Demonstrates |
|---|---|
| `cosyvoice-tts.js` | CosyVoice3 batch synth with the cross-engine emotion option (24 kHz; CPU by default, `--gpu` opts into Metal / desktop Vulkan / Android GPU). `bare examples/cosyvoice-tts.js --gpu "Hello" happy` |

## Audio8

| Script | Demonstrates |
|---|---|
| `audio8-streaming.js` | Measure Audio8 wrapper batch, streaming, or duplex latency: `bare examples/audio8-streaming.js ./models stream "Hello"`. Modes: `batch`, `stream`, `duplex`. |
| `audio8-tts.js` | Audio8 batch synth, optionally cloning a reference. Set `QVAC_TTS_AUDIO8_GPU=1` for the desktop GPU backend (CUDA or Vulkan on linux, Vulkan on Windows). `bare examples/audio8-tts.js "Hello" voice.wav "What it says."` |

## MOSS

| Script | Demonstrates |
|---|---|
| `moss-tts.js` | MOSS batch synth, optionally cloning a reference. Set `QVAC_TTS_MOSS_STREAM_FRAMES=25` for native chunk streaming, `QVAC_TTS_MOSS_DURATION=38` for a target length and `QVAC_TTS_MOSS_GPU=1` for the GPU backend. `bare examples/moss-tts.js "Hello" voice.wav` |
| `moss-dialogue-tts.js` | MOSS-TTSD multi-speaker dialogue from one 24 kHz reference per speaker; the text opens with each reference's transcript. Set `QVAC_TTS_MOSS_GPU=1` for the GPU backend. `bare examples/moss-dialogue-tts.js "[S1] What alice.wav says. [S2] What bob.wav says. [S1] Hi. [S2] Hello." alice.wav bob.wav` |

## MOSS-SoundEffect

| Script | Demonstrates |
|---|---|
| `moss-sound-effect.js` | MOSS-SoundEffect text-to-sound-effects at 48 kHz. Set `QVAC_TTS_MOSS_SFX_GPU=1` for the GPU backend and `QVAC_TTS_MOSS_SFX_STEPS` to trade quality for time. `bare examples/moss-sound-effect.js "Rain on a tin roof." 5` |

## MOSS-Speech

| Script | Demonstrates |
|---|---|
| `moss-speech.js` | MOSS-Speech speech-to-speech: answers a spoken question WAV with a 24 kHz spoken reply (optionally in the voice of a second WAV). Set `QVAC_TTS_MOSS_SPEECH_GPU=1` for the GPU backend and `QVAC_TTS_MOSS_SPEECH_TEXT=1` for a text-only answer. `bare examples/moss-speech.js test/reference-audio/jfk.wav` |

## LavaSR enhancement

| Script | Demonstrates |
|---|---|
| `chatterbox-enhanced.js` | Chatterbox + LavaSR 48 kHz enhancement (batch). `bare examples/chatterbox-enhanced.js "Hello"` |
| `lavasr-coreml.js` | Supertonic + explicit Core ML denoiser/enhancer. Run without arguments for usage. |
| `supertonic-enhanced.js` | Supertonic + LavaSR 48 kHz enhancement. `bare examples/supertonic-enhanced.js "Hello"` |
| `parler-enhanced.js` | Parler + LavaSR 48 kHz enhancement. `bare examples/parler-enhanced.js "Hello" Laura happy` |
| `cosyvoice-enhanced.js` | CosyVoice3 + LavaSR 48 kHz enhancement (add `--denoise` for the denoiser). `bare examples/cosyvoice-enhanced.js "Hello"` |

## Other examples

| Script | Demonstrates |
|---|---|
| `fabric-controls.js` | Native engine controls from a JSON configuration; see [Native engine controls](configuration.md#native-engine-controls). |
| `pocket-tts.js` | Pocket TTS synthesis to a WAV file; see [Pocket TTS](pocket-tts.md#addon-usage). |
| `moss-sfx-fit.js` | MOSS-SoundEffect memory preflight; see [MOSS-SoundEffect](moss-soundeffect.md#assessing-fit) |

## Streaming playback

The streaming examples feed PCM into a single long-running
`sox play` / `ffplay` process so chunks play back-to-back without any
per-chunk spawn gaps. Playback needs one of those players (`brew install sox`
or `brew install ffmpeg` on macOS) and `bare-subprocess`, a development
dependency: run `npm install bare-subprocess` when you run the examples from
an installed package. Without them the demos still run and write the
concatenated wav.
