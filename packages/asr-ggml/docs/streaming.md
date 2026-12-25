# Streaming

`runStreaming()` transcribes audio while it arrives. This page covers which
engines stream, the rules every streaming session follows, and where each
engine's options and events are documented.

## Streaming by engine

| Engine | How `runStreaming()` works | Guide |
| --- | --- | --- |
| Whisper | Silero VAD splits the incoming audio into utterances and transcribes each one as it completes. A VAD model is required. | [VAD streaming](whisper.md#vad-streaming) |
| Parakeet | One long-lived native session receives each chunk as it arrives. EOU models report end-of-turn, and Sortformer and Nemotron 3 Diarization stream speaker turns. | [Duplex streaming](parakeet.md#duplex-streaming), [TDT streaming](parakeet.md#tdt-streaming) |
| MOSS-Transcribe-Diarize | Not supported: the engine transcribes whole recordings, and `runStreaming()` rejects with `NOT_SUPPORTED` (6019). | [MOSS-Transcribe-Diarize](moss-transcribe.md#batch-run-with-hotwords) |
| Cohere Transcribe 2.0 | Not supported: `runStreaming()` rejects with `NOT_SUPPORTED` (6019). | [Cohere Transcribe 2.0](cohere-transcribe.md#limits) |

## Sessions

Only one streaming session may be open per instance; a concurrent `run()` or
`runStreaming()` throws `STREAMING_SESSION_ACTIVE` (6020).

A session start the engine itself refuses (for any reason) rejects with
`FAILED_TO_START_STREAMING` (6012, the shared code) carrying the engine's
message.

With the default `exclusiveRun: true`, `runStreaming()` holds the inference
lane for session setup only; see [Constructor options](api.md#constructor-options).

## Events and options

Every streaming engine emits the same payload types (transcript segments,
`vad` events and `endOfTurn` events), each with engine-specific fields; see
[Output payloads](api.md#output-payloads). The per-call
options are listed under
[Whisper `runStreaming()` options](configuration.md#whisper-runstreaming-options)
and [Parakeet `runStreaming()` options](configuration.md#parakeet-runstreaming-options).
