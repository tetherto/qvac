# Examples

This page lists the example scripts in [`examples/`](../examples) and how to
run them.

## Whisper

- [`examples/quickstart.js`](../examples/quickstart.js) — basic transcription (`npm run example:whisper -- [audioPath] [modelPath] [vadModelPath]`)
- [`examples/example.streaming-vad.js`](../examples/example.streaming-vad.js) — VAD-segmented `runStreaming()`
- [`examples/example.mic-conversation.js`](../examples/example.mic-conversation.js) — mic capture with VAD state and end-of-turn events
- [`examples/example.live-transcription.js`](../examples/example.live-transcription.js) — small chunks into one long-lived job
- [`examples/example.audio-ctx-chunking.js`](../examples/example.audio-ctx-chunking.js) — long recordings via per-chunk `reload()`
- [`examples/example.reload.js`](../examples/example.reload.js) — reloading with a different language/temperature
- [`examples/example.decoder.js`](../examples/example.decoder.js) — the FFmpeg decoder standalone

## Parakeet

- [`examples/parakeet-transcribe.js`](../examples/parakeet-transcribe.js) — CTC, TDT, Unified, EOU, or Sortformer transcription
- [`examples/parakeet-unified-transcribe.js`](../examples/parakeet-unified-transcribe.js) — batch transcription with `parakeet-unified-en-0.6b`
- [`examples/parakeet-transcribepsy-transcribe.js`](../examples/parakeet-transcribepsy-transcribe.js) — TranscribePsy transcription with the model-recommended or explicit `--window-sec` / `--overlap` long-form windows and, for the full EU model, `--language auto|en|other`, reporting whether the encoder and the decoder ran on Core ML
- [`examples/parakeet-clean-mode.js`](../examples/parakeet-clean-mode.js) — TranscribePsy 2 verbatim and with `cleanMode`, side by side
- [`examples/parakeet-indic-conformer-transcribe.js`](../examples/parakeet-indic-conformer-transcribe.js) — Indic Conformer transcription with the required `--language <id>` option
- [`examples/parakeet-diarized-transcribe.js`](../examples/parakeet-diarized-transcribe.js) — Sortformer + ASR, "who said what"
- [`examples/parakeet-streaming-metadata.js`](../examples/parakeet-streaming-metadata.js) — native streaming tokens, finality, chunk indices and end-of-turn events as JSON
- [`examples/nemotron-diarization.js`](../examples/nemotron-diarization.js) — Nemotron 3 offline 8-speaker diarization
- [`examples/parakeet-live-mic.js`](../examples/parakeet-live-mic.js) — live mic via the duplex streaming session
- [`examples/parakeet-live-mic-diarized.js`](../examples/parakeet-live-mic-diarized.js) — live mic with approximate speaker tags from the latest Sortformer result. Requires Parakeet Unified RNN-T or Nemotron for ASR
- [`examples/parakeet-live-mic-diarized-aosc.js`](../examples/parakeet-live-mic-diarized-aosc.js) — same cache-aware ASR requirement, with the AOSC tuning knobs as CLI flags
- [`examples/parakeet-decode-audio.js`](../examples/parakeet-decode-audio.js) — decode + transcribe any FFmpeg-supported container

For either diarized mic example, set `--asr-chunk-ms` for the ASR checkpoint
and `--diar-chunk-ms` for Sortformer. Omitting the ASR flag uses its trained
default. The legacy `--chunk-ms` flag also sets the Sortformer window.

## MOSS-Transcribe-Diarize

- [`examples/moss-transcribe-fit.js`](../examples/moss-transcribe-fit.js) — metadata-only memory preflight for a model and audio duration
- [`examples/moss-transcribe.js`](../examples/moss-transcribe.js) — speaker-labelled transcript of a WAV or raw 16 kHz file, with optional `--hotwords "a,b"` and `--gpu`

## Cohere Transcribe 2.0

- [`examples/cohere-transcribe.js`](../examples/cohere-transcribe.js) — transcript of a WAV or raw 16 kHz file, with optional `--language de`, `--clean` and `--gpu`

## Run the examples

The npm tarball includes the dependency-clean Whisper quickstart. The other
examples are repository examples. Run their matching commands from a source
checkout:

```bash
npm run example:whisper:streaming-vad
npm run example:whisper:mic
npm run example:whisper:live-transcription
npm run example:whisper:audio-ctx-chunking
npm run example:whisper:reload
npm run example:whisper:decoder
npm run example:parakeet
npm run example:parakeet:unified
npm run example:parakeet:transcribepsy -- --model <gguf> --audio <file>
npm run example:parakeet:clean-mode -- --model <gguf> --audio <file>
npm run example:parakeet:indic-conformer
npm run example:parakeet:diarize
npm run example:parakeet:nemotron-diarize
npm run example:parakeet:mic
npm run example:parakeet:mic-diarize
npm run example:parakeet:mic-diarize-aosc
npm run example:parakeet:decode-audio
npm run example:moss-transcribe -- --model <gguf> --audio <file>
npm run example:cohere-transcribe -- --model <gguf> --encoder <mmproj> --audio <file>
```

The published quickstart uses the Bare global for arguments and exit handling
so it does not require the repository-only `bare-process` development
dependency.

The live-mic examples capture the default input device via `sox -d`
(`brew install sox` / `apt install sox` / `choco install sox`). With
`npm run example:whisper -- ...`, keep the `--` separator or npm eats the flags.
