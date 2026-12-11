# Configuration

This page lists the options `FFmpegDecoder` accepts: the output format and sample rate, the decoded-output limit, the input stream settings and the logger.

## Output format

The `config` object accepts the following parameters:

* **`audioFormat`**: Specifies the output format of the decoded audio. Supported values:

  * `'s16le'`: Signed 16-bit little-endian PCM — a widely used raw format.
  * `'f32le'`: 32-bit floating-point little-endian PCM — ideal for high-precision audio processing.

  Default: `'s16le'`.

* **`sampleRate`**: Sample rate of the output audio in Hertz (Hz).
  Default: `16000` (16 kHz), commonly used for speech processing.

Any other `audioFormat` makes `load()` throw `UNSUPPORTED_AUDIO_FORMAT` (code 11009).

## Output limit

* **`maxDecodedBytes`**: Maximum PCM output per run. Default: 64 MiB. Decoding rejects input that exceeds this limit.

The limit counts the decoded PCM bytes of one `run()`. When the next chunk would exceed it, the run fails with `DECODED_AUDIO_LIMIT_EXCEEDED` (code 11013). `load()` throws a `RangeError` unless `maxDecodedBytes` is a positive safe integer.

## Input stream

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `streamIndex` | number | best audio stream | Index of the stream to decode. Unset, the run decodes the input's best audio stream, so the audio of a video or of an MP3 or M4A with cover art is found wherever it sits; an input without one fails with `NO_AUDIO_STREAM` (code 11014). An index the input does not have fails the run with `STREAM_INDEX_OUT_OF_BOUNDS` (code 11011). Packets of other streams are skipped either way. |
| `inputBitrate` | number | `192000` | Input audio bitrate, in bits per second. It sizes FFmpeg's read buffer: four seconds of input at that bitrate, capped at 1 MiB. |

## Constructor fallbacks and logger

The constructor takes `{ config, logger, streamIndex, inputBitrate, audioFormat }`. The top-level `streamIndex`, `inputBitrate` and `audioFormat` act as fallbacks for the matching `config` fields.

`logger` is optional and is wrapped in `@qvac/logging`.
