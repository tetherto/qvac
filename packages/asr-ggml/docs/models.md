# Models

This page helps you choose an engine and a checkpoint, and stage the model
files the addon loads. Each engine guide lists its checkpoints in detail.

## Engines

| Engine | Native library | Good for |
| --- | --- | --- |
| **Whisper** | [whisper.cpp](https://github.com/ggerganov/whisper.cpp) | Multilingual offline transcription, translation, Silero-VAD-segmented live capture |
| **Parakeet** | [parakeet-cpp](https://github.com/tetherto/qvac-fabric-llm.cpp/tree/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech) through the `speech-cpp` umbrella port (NVIDIA Parakeet / Sortformer / Nemotron) | Low-latency streaming ASR, native end-of-turn detection, up to 8-speaker diarization |
| **MOSS-Transcribe-Diarize** | the same parakeet engine of `speech-cpp` (OpenMOSS MOSS-Transcribe-Diarize) | One-pass transcription of whole recordings with speaker labels, timestamps and per-request hotwords (Spanish and Chinese) |
| **Cohere Transcribe 2.0** | libllama and libmtmd of `@qvac/fabric` | Transcription of whole recordings in 14 languages, verbatim or without fillers |

Each engine guide lists its checkpoints: [Whisper](whisper.md#models),
[Parakeet](parakeet.md#models),
[MOSS-Transcribe-Diarize](moss-transcribe.md#model) and
[Cohere Transcribe 2.0](cohere-transcribe.md#model).

## Choosing a model

Pick a **specific checkpoint**, not only an engine. Whisper and Parakeet
overlap on English batch transcription; they diverge on streaming semantics,
language coverage, translation, and diarization.

### Decision guide

| If you need… | Use this model | Notes |
| --- | --- | --- |
| Default multilingual / English ASR (batch or duplex stream) | `parakeet-tdt-0.6b-v3` (q8_0 GGUF) | Recommended Parakeet default: ~25 languages, punctuation/capitalization, language auto-detect and [30-second streaming windows](parakeet.md#tdt-streaming). |
| TranscribePsy across 25 European languages | `transcribepsy-250m-eu` | Full model with embedded CAFE adapters and gate. Use `parakeetConfig.language: 'en'`, `'other'`, or `'auto'`; convert the checkpoint, adapters and gate into one GGUF. On Apple, its exported Core ML sidecars run both routes and the gate. |
| Smallest multilingual model for phones (Dutch, English, French, German, Italian, Polish, Portuguese, Spanish) | `transcribepsy-250m-eu-sub` | 254M TDT distilled from `parakeet-tdt-0.6b-v3`: ~291 MiB q8_0, PnC, no language to set. Long recordings use the 60 s / 25 % windows the model recommends. On Apple, the Core ML distribution runs encoder and decoder on the Neural Engine. |
| Edited transcripts without fillers, repeats and false starts | `transcribepsy2-0.6b` with the Clean Mode adapter | TDT v3 architecture and languages. `parakeetConfig.cleanMode: true` on a GGUF that carries the adapter; verbatim otherwise. See [TranscribePsy 2](parakeet.md#transcribepsy-2). |
| English batch and low-latency streaming with one checkpoint | `parakeet-unified-en-0.6b` | Standard RNN-T with punctuation and capitalization; use when multilingual TDT or native EOU tokens are not required. Streaming uses the native cache-aware encoder: `streamingChunkMs` accepts 80, 160, 560, or 1040 and `streamingRightLookaheadMs` 0, 80, 160, 240, 320, 560, or 1040, both snapped down to the nearest trained value. Defaults to 560 ms. |
| Native end-of-turn for conversational / duplex English | `parakeet-eou-120m-v1` | Emits `<EOU>`; smallest Parakeet (~132 MiB). Pair with TDT when you need broader language coverage *and* EOU. |
| Fast English-only, no punctuation | `parakeet-ctc-0.6b` | Lowest decode cost in the Parakeet family; no PnC. |
| Indic-language ASR (Hindi and other Indic ids) | `indic-conformer-ctc` | Pass `parakeetConfig.language` (e.g. `"hi"`). Same Parakeet engine; GGUF lives under `indic_conformer/` in the registry. |
| Offline 4-speaker diarization | `sortformer-4spk-v1` | Default offline diarization head. |
| Spanish or Chinese transcript with speakers and timestamps in one pass, spelling your names and terms | `moss-transcribe-diarize-q8_0.gguf` (`engine: 'moss-transcribe'`) | Whole recordings only (no streaming); `run(audio, { hotwords })` biases the spelling of proper nouns and domain terms per request. |
| Batch transcripts that include Arabic, Greek, Japanese, Korean, Vietnamese or Chinese, without word timestamps | Cohere Transcribe 2.0, or its 450M Nano variant (`engine: 'cohere-transcribe'`) | Two GGUF files; whole recordings only. See [Cohere Transcribe 2.0](cohere-transcribe.md). |
| Streaming 4-speaker diarization | `diar_streaming_sortformer_4spk-v2.1` | AOSC keeps speaker slots across silence; prefer over v1 for live streams. |
| Offline or streaming diarization with up to 8 speakers | `Nemotron-3-Diarization.q8_0.gguf` | Use the official GGUF with the Parakeet engine; the model type is detected automatically. |
| Broadest language set + translate-to-English | `ggml-large-v3-turbo.bin` (or `ggml-small.bin` on edge) | Whisper: ~99 languages, translation, Silero-VAD live capture. Turbo is the accuracy/speed sweet spot; use `tiny`/`base` only when size dominates. |
| Live capture with VAD segmentation (Whisper path) | Whisper ASR model + `ggml-silero-v5.1.2.bin` | Silero VAD is required for Whisper `runStreaming()`. |

### Engine vs model

| Engine | Prefer when… | Prefer the other when… |
| --- | --- | --- |
| **Parakeet** | Low-latency streaming, native EOU, diarization, English / ~25-lang product ASR | You need Whisper’s language breadth or translate-to-English |
| **Whisper** | Multilingual offline, translation, VAD-segmented live capture on the whisper.cpp path | You need Parakeet EOU / Sortformer diarization or tighter streaming RTF |

Always pass `config.engine` (or top-level `engine`) explicitly in library and
SDK code — see [Engine Selection](api.md#engine-selection).

## Staging models

The addon loads weights from local paths only — it never downloads. Stage
files with the bundled scripts, from the
[QVAC model registry](https://github.com/tetherto/qvac/tree/main/packages/registry-server),
or by hand.

**Whisper** (HuggingFace):

```bash
npm run download-models                 # interactive picker into ./models/
```

**Parakeet**, prebuilt GGUFs from the QVAC registry (fastest path):

```bash
npm run download-models:parakeet:registry              # all types
npm run download-models:parakeet:registry -- -t tdt    # just TDT
npm run download-models:parakeet:registry -- -t unified
```

**TranscribePsy EU-sub**, published ready to run on Hugging Face (the q8_0 GGUF; on
Apple also the Core ML distribution, whose three files stay together under
their published names):

```bash
python -m pip install huggingface_hub
hf download qvac/TranscribePsy-250M-EU-sub-gguf transcribepsy-250m-eu-sub.gguf --local-dir models
hf download qvac/TranscribePsy-250M-EU-sub-coreml --local-dir models/transcribepsy-coreml
```

**TranscribePsy 2**, published ready to run on Hugging Face:

```bash
hf download qvac/TranscribePsy2-0.6B-ggufs transcribepsy2-0.6b-q8_0.gguf --local-dir models
```

The published GGUFs transcribe verbatim. For Clean Mode, embed the adapter of
the 0.6B NeMo checkpoint into a GGUF following the
[native conversion guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/ae1496bb63075f4c1ec64e3d5b90e0b5b2d97095/engines/speech/parakeet/docs/models.md#transcribepsy2).

**Full TranscribePsy EU** requires conversion of the checkpoint, adapters and
gate from `qvac/TranscribePsy-250M-EU` following the
[native conversion guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/models.md#transcribepsy).
Load the resulting `transcribepsy-250m-eu.gguf` through `files.model` with
`config.engine: 'parakeet'`; set `config.parakeetConfig.language` to `"auto"`,
`"en"`, or `"other"`. No separate adapter or gate files are needed at runtime.
Its Core ML sidecars are not published yet: on Apple, export them from the
model's GGUF (an `f16` one keeps quantization out of the bundles) as the
[full-EU Core ML guide](https://github.com/tetherto/qvac-fabric-llm.cpp/blob/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech/parakeet/docs/transcribepsy-eu-coreml.md)
describes and keep the compiled `.mlmodelc` directories next to the GGUF under
the names in [Core ML encoder sidecars](parakeet.md#core-ml-encoder-sidecars-apple).

**Parakeet**, converting NVIDIA `.nemo` yourself:

```bash
npm run setup-models:parakeet                  # venv + download + convert (all types, q8_0)
npm run setup-models:parakeet -- -t tdt        # just TDT
npm run setup-models:parakeet -- -t unified    # Unified RNN-T
npm run setup-models:parakeet -- -t eou -q f16 # full-precision EOU
```

`setup-models:parakeet` chains `setup:venv` → `download-models:parakeet` →
`convert-models:parakeet` and is idempotent. Each step is also flag-driven on
its own (`scripts/setup-venv.sh`, `scripts/parakeet-download-models.sh`,
`scripts/convert-nemo.sh` — all accept `--help`). The converter reads the
`.nemo` archive directly and does **not** need the heavy `nemo_toolkit`
package, but it does need `sentencepiece` to decode the tokenizer (without it
transcripts come out as raw token IDs). Full requirements:
`scripts/requirements.txt`.

**Nemotron 3 Diarization**, using the official GGUF:

```bash
python -m pip install huggingface_hub
python <path-to-qvac-fabric-llm.cpp>/engines/speech/parakeet/scripts/download_nemotron_diarization.py --model-dir models
npm run example:parakeet:nemotron-diarize -- --model models/Nemotron-3-Diarization.q8_0.gguf --audio examples/parakeet-samples/diarization-sample-16k.wav
```

The source repository also provides `convert_nemotron_diarization.py` if you
need to convert the original `.nemo` checkpoint. The native addon detects
`nemotron-diarization` from GGUF metadata and returns `speakerSegments` with
speaker IDs from 0 through 7. The default threshold is 0.5 and the minimum
segment duration is 200 ms; both can be overridden through `parakeetConfig`.

## Upstream checkpoints and licenses

- [NVIDIA Parakeet model cards](https://huggingface.co/collections/nvidia/parakeet-asr-models-66b50d5a37b9580ee4ba93c2) — upstream `.nemo` checkpoints
- [whisper.cpp GGML models](https://huggingface.co/ggerganov/whisper.cpp) — upstream whisper checkpoints

[NOTICE](../NOTICE) lists the third-party components. Parakeet model
files are distributed under the **NVIDIA Open Model License**; see the
upstream HuggingFace model cards for the per-checkpoint terms.
