# Models

This page helps you choose a model and stage its files: a decision guide, a
capability matrix, the on-disk layout of each engine, and how to download,
convert and point the addon at the files.

## Contents

- [Decision guide](#decision-guide)
- [Capability matrix](#capability-matrix)
- [Legacy Supertonic v1 and v2](#legacy-supertonic-v1-and-v2)
- [Quick defaults](#quick-defaults)
- [Model files](#model-files)
- [Downloading and converting](#downloading-and-converting)
- [Pointing the addon at the files](#pointing-the-addon-at-the-files)

## Decision guide

Pick a **specific GGUF** (or CosyVoice3 model directory), not only an engine
family. Capabilities overlap; the tables below weight language coverage,
latency, size, and control surface so the default recommendation is
obvious for each job.

| If you need… | Use this model | Notes |
| --- | --- | --- |
| Lowest RTF on phones / edge devices | `supertonic3-q4_0.gguf` (or `supertonic3-q8_0.gguf` for quality) | ~80 MB (`q4_0`) / ~126 MB (`q8_0`); 31 languages. Prefer v3 over v1/v2. |
| English + voice cloning + low first-audio latency | `chatterbox-t3-turbo.gguf` + `chatterbox-s3gen.gguf` | Reference-wav / voice-profile cloning; native `streamChunkTokens` chunk streaming. Native 24 kHz. |
| Multilingual + voice cloning (EU / CJK) | `chatterbox-t3-mtl.gguf` + `chatterbox-s3gen-mtl.gguf` | en/es/fr/de/pt/it/zh/ja/ko/…; same cloning + streaming surface as Turbo. |
| Voice cloning at 44.1 kHz with nothing pre-baked | `audio8-lm-q8_0.gguf` + `audio8-codec-decoder-q8_0.gguf` (+ `audio8-codec-encoder-q8_0.gguf` to clone) | Clones from a reference wav **and its transcript**, encoded in-process — no enrolment step, no voice profile. Native PCM streaming as codec windows finish (`streamOutput: true`); `streamChunkTokens` is not accepted. |
| Multilingual speech with native chunk streaming and cloning on a desktop | `moss-tts-delay-f16.gguf` + `moss-codec-decoder-f16.gguf` (+ `moss-codec-encoder-f16.gguf` to clone) | 8B backbone, desktop only. Clones from a reference wav encoded in-process (no transcript needed); native `streamChunkTokens` chunk streaming. Native 24 kHz. |
| Multi-speaker dialogue that continues each speaker's reference voice | `moss-ttsd-f16.gguf` + `moss-codec-decoder-f16.gguf` + `moss-codec-encoder-f16.gguf` | 8B backbone, desktop only. One 24 kHz reference per speaker; the text opens with their transcripts. Native 24 kHz. |
| Sound effects from a text description (not speech) | `moss-sfx-v2-q8_0.gguf` (or `moss-sfx-v2-f16.gguf`) | Diffusion model, desktop GPU recommended. Up to 30 s per clip, `seconds` per call; no streaming. Native 48 kHz. |
| Multilingual cloning, preset speakers or a voice from a description | `Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf` + `mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf` (or a CustomVoice / VoiceDesign pair) | Base clones from a reference wav, with its transcript optional; CustomVoice takes a preset `voice`, VoiceDesign an `instruct` description. Native PCM streaming (`streamOutput: true`). Native 24 kHz. Needs an `@qvac/fabric` with the Qwen3-TTS API; see [Qwen3-TTS](qwen3-tts.md#requirements). |
| Answer a spoken question with speech (voice assistant) | `moss-speech-q8_0.gguf` + `moss-speech-codec-f16.gguf` | 9B model, desktop GPU. Audio in, 24 kHz audio (plus the reply text) out; conversation history, reply voice and reply length per call; no streaming. |
| Indic languages | `parler-indic-q8_0.gguf` | 21 Indic languages; voice / emotion templates. Emotion is officially tested on 10 languages — see [Parler descriptions & emotions](parler.md#descriptions-and-emotions) (or the upstream model card). Native 44.1 kHz. |
| Chinese dialects (Cantonese, Sichuan, Shanghai, …) | CosyVoice3 dir (`cosyvoice3-llm-*.gguf` + flow / hift / `voice.gguf`) | Instruct-conditioned; 17 dialects via `instruct: { dialect: '…' }`. CPU, with opt-in GPU offload (Metal on Apple, Vulkan on Linux/Windows, OpenCL/Adreno on Android); native 24 kHz. |
| Zero-shot / cross-lingual cloning (multilingual) | CosyVoice3 dir + `cosyvoice3-s3tok-*.gguf` + `cosyvoice3-campplus-*.gguf` | Clones from a reference wav; its transcript (`promptText`) selects zero-shot, omitting it selects cross-lingual (timbre only, any target language). Composes with `instruct`. |
| Description-conditioned English (caption / emotion) | `parler-mini-v1-q8_0.gguf` | Recommended English Parler checkpoint for caption / emotion control. |
| Voice cloning with noisy input audio | Any engine above + `lavasr-denoiser.gguf` | Post-process (batch path); cleans before optional enhancement. See [Speech enhancement (LavaSR)](lavasr.md). |
| 48 kHz bandwidth-extended output | Any engine above + `lavasr-enhancer.gguf` | Post-process, not a TTS engine. Optional `lavasr-denoiser.gguf` first (batch path). |

GPU / backend support is documented in
[GPU and backends](gpu-and-backends.md) — not duplicated
here, so this guide does not go stale when backends change.

## Capability matrix

| Model | Languages | Size (approx.) | Sample rate | Voice control | Streaming |
| --- | --- | ---: | ---: | --- | --- |
| `supertonic3-q4_0` / `q8_0` / `f16` | 31 | ~80 / ~126 / ~191 MB | 44.1 kHz | Baked voice ids (`F1`, `M1`, …) | Sentence streaming |
| `chatterbox-t3-turbo` + `s3gen` | English | ~1.7 GB | 24 kHz | Reference wav / voice dir | Sentence + native chunk |
| `chatterbox-t3-mtl` + `s3gen-mtl` | Multilingual | ~2.0 GB | 24 kHz | Reference wav / voice dir | Sentence + native chunk |
| `parler-indic-q8_0` | 21 Indic | ~1.3 GB | 44.1 kHz | `voice` / `emotion` / description | Sentence streaming |
| `parler-mini-v1-q8_0` | English | ~1.2 GB | 44.1 kHz | Description / templates | Sentence streaming |
| CosyVoice3 (`cosyvoice3/`) | Instruct-led (strong on Chinese + dialects) | ~2.3 GB dir (+ ~300 MB to clone) | 24 kHz | Reference wav (zero-shot / cross-lingual) + `instruct` (dialect / emotion / speed / volume / style) | Native chunk opts |
| `audio8-lm-q8_0` + codec halves | Text-led (no `language` option) | ~0.7 GB (+ ~120 MB to clone) | 44.1 kHz | Reference wav + transcript, per call too | Sentence + native PCM (codec windows; no `streamChunkTokens`) |
| `moss-tts-delay-f16` + codec halves | Multilingual (`language` hint) | ~18.8 GB (+ ~1.8 GB to clone) | 24 kHz | Reference wav, fixed per instance | Sentence + native chunk |
| `moss-ttsd-f16` + codec halves | Multilingual (`language` hint) | ~20.5 GB | 24 kHz | One reference wav per speaker, fixed per instance | Native chunk |
| `moss-sfx-v2-q8_0` (or `-f16`) | Sound effects from a text prompt | ~3.5 GB (`q8_0`) / ~6.4 GB (`f16`) | 48 kHz | — | None |
| `moss-speech-q8_0` (or `-bf16`) + `moss-speech-codec-f16` | Speech-to-speech replies | ~9.7 GB (`q8_0`) / ~18.2 GB (`bf16`), + 1.3 GB codec | 24 kHz | Codec default, or a per-call reference | None |
| Qwen3-TTS 1.7B `Q4_K_M` talker + `Q8_0` projector | 10 + `auto` | ~1.0 GB + ~0.45 GB | 24 kHz | Reference wav (+ transcript), preset `voice` or `instruct`, per call too | Sentence + native PCM (no `streamChunkTokens`) |

## Legacy Supertonic v1 and v2

| Model | Status | Why |
| --- | --- | --- |
| `supertonic.gguf` (v1, English) | **Not recommended for new integrations** | Supertonic 3 covers English and is the edge/RTF default. No reason to prefer v1 over v3. |
| `supertonic2.gguf` (en/ko/es/pt/fr) | **Not recommended for new integrations** | Supertonic 3 is a strict superset (31 languages, same engine path, published quant tiers). Prefer `supertonic3-*.gguf`. |

Both remain loadable for existing apps and CI. New projects should stage
Supertonic 3 only unless a pinned dependency still requires v1/v2.

## Quick defaults

- **Mobile / low RTF:** `supertonic3-q4_0.gguf`
- **Product English with cloning:** Chatterbox Turbo GGUF pair
- **Indic product:** `parler-indic-q8_0.gguf`
- **Chinese dialect product:** CosyVoice3 model directory

See [Model files](#model-files) for on-disk layouts and
[Constructor options](configuration.md#constructor-options) for constructor options.

## Model files

Chatterbox, Supertonic, Parler, CosyVoice3, Audio8, MOSS, MOSS-SoundEffect,
MOSS-Speech and Qwen3-TTS each have their own GGUF layout under `models/`:

```
# Chatterbox turbo (English)
chatterbox-t3-turbo.gguf   (~742 MB) — T3 GPT-2 Medium + BPE + VoiceEncoder
chatterbox-s3gen.gguf      (~1.0 GB) — S3Gen encoder/CFM + HiFT + CAMPPlus + S3TokenizerV2
chatterbox-s3gen-{encoder,cfm,hift}.mlmodelc/ (optional, macOS / iOS: Apple Core ML
                           sidecars for the S3Gen stages; see Core ML sidecars on Apple)

# Chatterbox multilingual (en/es/fr/de/pt/it/zh/ja/ko/...)
chatterbox-t3-mtl.gguf     (~1.0 GB)
chatterbox-s3gen-mtl.gguf  (~1.0 GB)
chatterbox-s3gen-mtl-{encoder,cfm,hift}.mlmodelc/ (optional, macOS / iOS)

# Supertonic 3 (Supertone/supertonic-3; 31 languages) — preferred Supertonic
# checkpoint; published per quant tier (auto-detected from modelDir)
supertonic3-q4_0.gguf      (~80 MB; also -q8_0 ~126 MB / -f16 ~191 MB / -f32)
supertonic3-vocoder.mlmodelc/ (optional, macOS / iOS: Apple Core ML sidecar for
                              the vocoder, used by the 8-bit and wider tiers; see
                              Core ML sidecars on Apple)

# Legacy Supertonic (not recommended for new integrations — see Choosing a model)
supertonic.gguf            (~263 MB) — v1 English only
supertonic2.gguf           (~263 MB) — v2 en/ko/es/pt/fr; subset of v3


# Parler (parler-tts/parler-tts-{mini,large}-v1 + ai4bharat/indic-parler-tts;
# 44.1 kHz, description-conditioned) — published per quant tier
parler-mini-v1-q8_0.gguf   (~1.2 GB; also -q6_k)
parler-large-v1-q8_0.gguf  (~2.8 GB; also -q6_k)
parler-indic-q8_0.gguf     (~1.3 GB; also -f16 / -f32; 21 Indic languages)

# CosyVoice3 (FunAudioLLM/CosyVoice; Qwen2 speech LM + DiT flow + CausalHiFT;
# 24 kHz, CPU with opt-in Metal / Android GPU) — a model DIRECTORY (default
# models/cosyvoice3/), auto-detected
# from the cosyvoice3-llm-*.gguf file
cosyvoice3/
  cosyvoice3-llm-*.gguf    (~973 MB q8_0 — Qwen2.5 speech LM)
  cosyvoice3-flow-*.gguf   (~1.3 GB f32 — DiT conditional-flow-matching; also
                            -f16 / -bf16 / -q8_0 / -q4_0)
  cosyvoice3-hift-*.gguf   (~83 MB f32 — CausalHiFT vocoder; also -f16)
  voice.gguf               (baked default voice: timbre + prompt tensors)
  vocab.json  merges.txt   (Qwen2 BPE tokenizer)
  cosyvoice3-s3tok-*.gguf  (~275 MB q8_0 / ~497 MB f16 — speech tokenizer;
                            voice cloning only)
  cosyvoice3-campplus-*.gguf (~28 MB f32 — CAM++ speaker encoder; cloning only)

# Audio8 (Audio8-AI/Audio8_TTS; 44.1 kHz, DualAR + neural codec) — three
# GGUFs, published per quant tier; the encoder is only needed to clone a voice
audio8-lm-q8_0.gguf              (~0.6 GB; also -f16 / -q4_0 / -f32)
audio8-codec-decoder-q8_0.gguf   (~110 MB; also -f16 / -f32)
audio8-codec-encoder-q8_0.gguf   (~120 MB; also -f16 / -f32; cloning only)
audio8-codec-decoder.mlmodelc/   (optional, macOS / iOS: Apple Core ML sidecar for
                                  the codec synthesis stack, picked up when it sits
                                  next to the decoder GGUF; one export serves every
                                  quant tier)

# MOSS (OpenMOSS MOSS-TTS v1.5 Delay; 24 kHz, 8B backbone + RVQ codec); the
# encoder is only needed to clone a voice or run a dialogue
moss-tts-delay-f16.gguf          (~17 GB)
moss-ttsd-f16.gguf               (~17 GB; MOSS-TTSD dialogue backbone, optional)
moss-codec-decoder-f16.gguf      (~1.8 GB)
moss-codec-encoder-f16.gguf      (~1.8 GB; cloning and dialogue only)
moss-codec-decoder.mlmodelc/     (optional, macOS / iOS: Apple Core ML sidecar for
                                  the codec decoder while streaming; see Core ML
                                  sidecars on Apple)

# MOSS-SoundEffect (OpenMOSS MOSS-SoundEffect-v2; 48 kHz text-to-sound-effects)
moss-sfx-v2-q8_0.gguf            (~3.5 GB; or moss-sfx-v2-f16.gguf, ~6.4 GB)
moss-sfx-v2-dit.mlmodelc/        (optional, macOS / iOS: Apple Core ML sidecars for
moss-sfx-v2-vae.mlmodelc/         the diffusion transformer and the VAE decoder)

# MOSS-Speech (fnlp/MOSS-Speech; 24 kHz speech-to-speech)
moss-speech-q8_0.gguf            (~9.7 GB; or moss-speech-bf16.gguf, ~18.2 GB)
moss-speech-codec-f16.gguf       (~1.3 GB; carries the default reply voice)
moss-speech-codec-tokenizer.mlmodelc/ (optional, macOS / iOS: Apple Core ML
                                  sidecar for the speech tokenizer)

# Qwen3-TTS (Qwen/Qwen3-TTS-12Hz-*; 24 kHz) — a talker and the projector
# converted from the same checkpoint (Base, CustomVoice or VoiceDesign)
Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf       (~1.0 GB; or qwen3-tts-*.gguf)
mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf  (~0.45 GB; or qwen3-tts-codec-*.gguf)
*.mlmodelc/                                (optional, macOS / iOS: Core ML code
                                            predictor; named with files.qwen3TtsCoreml)
```

Pocket TTS loads its own bundle; see
[Model bundle](pocket-tts.md#model-bundle).

## Downloading and converting

Download the registry-published Chatterbox, Supertonic, Parler and Audio8
models into `./models`:

```bash
npm run download-models:registry
npm run download-models:registry -- --group chatterbox,supertonic3
npm run download-models:registry -- --group audio8
npm run download-models:registry -- --output /path/to/models
```

The `audio8` group fetches the `q8_0` LM and both codec halves. CosyVoice3, MOSS, MOSS-SoundEffect and MOSS-Speech are not currently included in that registry command.
Stage their layouts shown above from local converted artifacts; for how
CosyVoice3 resolves its components and which flow tier to stage, see
[CosyVoice3 model files](cosyvoice3.md#model-files). The package converts upstream Chatterbox,
Supertonic, and Parler checkpoints via a Python venv pipeline:

```bash
npm run setup-models   # creates ./venv, installs requirements.txt, runs convert-models.sh
```

Or step-by-step:

```bash
npm run setup:venv
npm run convert-models
```

The other Audio8 tiers (`f16`, `q4_0`, `f32`) are produced by the converters in
qvac-fabric-llm.cpp (`engines/speech/tts/scripts/convert-audio8-lm-to-gguf.py`
and `convert-audio8-codec-to-gguf.py`). The MOSS GGUFs come from
`convert-moss-delay-to-gguf.py` and `convert-moss-codec-to-gguf.py` in the same
directory, the MOSS-SoundEffect GGUF from `convert-moss-sfx-to-gguf.py`, and the
MOSS-Speech GGUFs from `convert-moss-speech-to-gguf.py` and
`convert-moss-speech-codec-to-gguf.py`.

## Pointing the addon at the files

Point the addon at a custom location via `files.modelDir` (engine
auto-detected from the gguf filenames present), or pass explicit
`files.t3Model` + `files.s3genModel` (Chatterbox) /
`files.supertonicModel` (Supertonic) / `files.parlerModel` (Parler) /
`files.cosyvoiceModelDir` (CosyVoice3 — a directory, see
[CosyVoice3 model files](cosyvoice3.md#model-files)) /
`files.audio8Lm` + `files.audio8CodecDecoder` (+ `files.audio8CodecEncoder`
to clone) (Audio8) /
`files.mossBackbone` + `files.mossCodecDecoder` (+ `files.mossCodecEncoder`
to clone) (MOSS) /
`files.mossSoundEffect` (MOSS-SoundEffect) /
`files.mossSpeechModel` + `files.mossSpeechCodec` (MOSS-Speech) /
`files.qwen3TtsModel` + `files.qwen3TtsCodec` (+ `files.qwen3TtsCoreml`)
(Qwen3-TTS).
