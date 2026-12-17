# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.10.1] - 2026-12-17

### Fixed

- Decoded MP3, Vorbis, Opus and AAC audio no longer loses its opening. The
  decoder cut a fixed 400, 400, 150 and 300 ms from the start of every run on
  top of the encoder delay FFmpeg already removes, so a sound in that window,
  such as the first word of a WebM recording, was lost and every file came out
  that much shorter. Output now starts at the first sample of the recording.
  `samplesSkipped` and `totalSkipSamples` are always 0 and deprecated
  ([#6384](https://github.com/tetherto/qvac/pull/6384)).

## [0.10.0] - 2026-12-15

### Fixed

- Inputs with more than one stream decode. Every packet went to the audio
  decoder, so an MP3 or M4A with cover art failed with `Invalid data found
  when processing input`, and stream 0 was decoded even when it was not audio,
  so the audio of an MP4 or WebM video failed with `Invalid argument`. With no
  `streamIndex` set, a run now decodes the input's best audio stream, and only
  that stream's packets reach the decoder. An input without audio fails with
  the new `NO_AUDIO_STREAM` (11014). An explicit `streamIndex`, including `0`,
  is still decoded as given, and one with no matching stream, negative
  included, still fails with `STREAM_INDEX_OUT_OF_BOUNDS`
  ([#6086](https://github.com/tetherto/qvac/pull/6086)).

### Changed

- `FORMATS_NEEDING_DECODE` and `SUPPORTED_AUDIO_FORMATS` in
  `@qvac/decoder-audio/constants` add `.webm`, `.weba`, `.mp4`, `.opus`,
  `.oga`, `.mka`, `.mpeg`, `.mpga`, `.aiff`, `.aif`, `.caf` and `.3gp`:
  browser recordings (MediaRecorder), iPhone and Android voice memos and the
  other uploads the OpenAI transcription API accepts. FFmpeg already decoded
  all of them; with the stream selection above, the audio of a WebM or MP4
  that also carries video decodes too.

- The README is now a short overview in the structure shared by the speech
  packages, and its reference moved to `docs/` ([#6063](https://github.com/tetherto/qvac/pull/6063)): `api.md`,
  `configuration.md`, `installation.md`, `development.md` and `glossary.md`.
  The npm package now includes `docs/`.

## [0.9.0] - 2026-11-05

### Fixed

- Fixed a memory leak where every decode kept the whole input file and its native FFmpeg state alive for the life of the process ([#5579](https://github.com/tetherto/qvac/pull/5579)). The decoder now destroys the bare-ffmpeg IO context, format context, codec context, resampler, packet and frames it creates on success, error, cancellation and failed stream setup. bare-ffmpeg handles have no GC finalizer, and the IO context's read/seek callbacks held the input buffer, so the SDK worker grew by about one input file per `transcribe()` call on file inputs.

## [0.8.1] - 2026-10-14

### Changed

- `@qvac/infer-base` dependency raised `^0.6.2` -> `^0.8.0`
  ([#5068](https://github.com/tetherto/qvac/pull/5068)). `^0.6.2` never took 0.7.0 or 0.8.0; 0.8.0 adds an
  optional `retainOutput: false` on `QvacResponse` and
  `createJobHandler().start()` for consuming output events through
  `onUpdate()` without keeping every chunk in memory ([#5028](https://github.com/tetherto/qvac/pull/5028)).
  Retention stays enabled by default and this package keeps its own `retainOutput` run option, served by its own non-retaining response class, so there is no API or
  runtime behaviour change for this package.

## [0.8.0] - 2026-10-01

### Added

- Limit decoded PCM output to 64 MiB by default, with a configurable `maxDecodedBytes` limit and options to stream without retaining chunks and wait for consumer capacity.
- Keep overlapping decode responses and statistics separate, wake paused decoding on cancellation, and support bounded iteration over non-retained PCM chunks.

### Changed

- Load `bare-ffmpeg` only when the decoder is loaded, allowing PCM-only bundles to omit the native addon.

## [0.7.0] - 2026-09-24

### Changed

- Raised the `@qvac/infer-base` runtime dependency floor to `^0.6.2`.

## [0.6.0]

### Changed

- Migrated the wrapper and type declarations to TypeScript. Sources now live under `src/`; the published `index.js`, `constants.js`, `utils/*.js` and their `.d.ts` declarations are generated from them and committed. Public API and CommonJS export shape are unchanged.
- Bumped the `@qvac/infer-base` runtime dependency from `^0.4.0` to `^0.6.0` ([#2634](https://github.com/tetherto/qvac/pull/2634)).
- Promoted `bare-fs`, `bare-path`, and `bare-url` to runtime dependencies because the published mobile test runtime imports them.

### Fixed

- Corrected `DecoderOutput.outputArray` to `Buffer`; it was declared as `ArrayBuffer` while the decoder has always emitted a `Buffer`.
- Added the missing type declarations for `utils/createStreamAccumulator`, which previously shipped with no `.d.ts`.

## [0.5.0]

This release slims the runtime dependency tree of `@qvac/decoder-audio`. Packages that were never required at runtime have been removed or moved to dev dependencies, so consumers no longer pull them into their install trees. There are no changes to `FFmpegDecoder`'s public API or behavior.

## Changed

### Leaner runtime dependencies

The runtime `dependencies` are now limited to what `FFmpegDecoder` actually loads at runtime: `@qvac/error`, `@qvac/infer-base`, `@qvac/logging`, and `bare-ffmpeg`. The `bare-fs`, `bare-path`, and `bare-process` modules were only used by the test suite, so they have been moved to `devDependencies` — at runtime these are provided by the Bare host. Consumers that previously inherited these as transitive runtime dependencies of `@qvac/decoder-audio` will no longer do so.

### Removed unused dependencies

`bare-assert` and `bare-channel` were declared as runtime dependencies but were not used anywhere in the package, and have been dropped entirely.

## Pull Requests

- [#2159](https://github.com/tetherto/qvac/pull/2159) - remove dead deps and move dev ones to dev

## [0.4.0]

This is a `[bc]` release that aligns `@qvac/decoder-audio` with the new addon shape used by the rest of the inference packages (NMT, Whisper, OCR, etc.). `FFmpegDecoder` no longer extends `BaseInference`, and the run lifecycle is now driven by `createJobHandler` from `@qvac/infer-base`.

### Changed

- `FFmpegDecoder` is now a standalone class — `extends BaseInference` (`@qvac/infer-base/WeightsProvider/BaseInference`) has been dropped.
- `run()` now uses `createJobHandler({ cancel })` from `@qvac/infer-base` to create and drive the active `QvacResponse`. The legacy `currentJob = { response, audioChunks, isActive, isPaused }` plumbing and the manual `new QvacResponse({ cancelHandler, pauseHandler, continueHandler })` instantiation have been removed.
- `QvacResponse` is now sourced from `@qvac/infer-base` (re-export) instead of the standalone `@qvac/response` package, matching the migration NMT did in earlier releases.
- `run()` is now synchronous (returns `QvacResponse<DecoderOutput>` directly instead of `Promise<QvacResponse<DecoderOutput>>`); decoding still happens asynchronously and is observed through the returned response.

### Added

- New `JOB_CANCELLED` (11012) error code in `@qvac/decoder-audio`'s error table. `response.await()` on a cancelled `run()` now rejects with `QvacErrorDecoderAudio({ code: 11012 })` instead of resolving with a partial buffer; cancellation is also honored once FFmpeg has started decoding (`_processPacket` checks `_cancelled` between packets).
- `unload()` now actively fails an in-flight `run()` with `QvacErrorDecoderAudio({ code: DECODER_NOT_LOADED })` instead of silently leaving the response to resolve after teardown.

### Removed

- Removed the `pause()` and `unpause()` public methods. The new shared `QvacResponse` no longer carries `pauseHandler` / `continueHandler` semantics, and no SDK consumer was using them.
- Removed the `stop()` public method. The standard `QvacResponse.cancel()` path (wired through `createJobHandler`'s `cancel` callback) is the only supported way to abort an in-flight decode. The SDK already calls `decoder.unload()` for teardown.
- Removed the `status()` and `getState()` public methods — neither was called by any consumer.
- Removed the `@qvac/response` runtime dependency from `package.json`. The runtime `require('@qvac/response')` in `index.js` and the type-only import in `index.d.ts` are gone.
- Removed `BaseInference` and `@qvac/response` imports from `index.d.ts`. The class declaration no longer extends `BaseInference`, and `pause`, `unpause`, `stop`, `status`, and `DecoderStatus` have been dropped from the public type surface.

### Notes

This is a `[bc]` release because the public class shape changes (removed methods, removed inheritance, removed dependency, `run()` no longer returns a `Promise`). No current SDK code path breaks — the SDK only calls `load()`, `run()`, and `unload()` and consumes the returned `QvacResponse` via its own `cancel()` / iteration APIs.

## [0.3.9]

### Changed
- Bumped `@qvac/decoder-audio` package version from `0.3.8` to `0.3.9`.

### Removed
- Removed redundant `process` (`npm:bare-process@^4.2.2`) entry from `dependencies` in `package.json`. The `bare-process` package is already declared directly as `bare-process: "^4.2.2"`, and the `process` alias was unused.

## [0.3.8] - 2026-04-28

This release bumps `@qvac/infer-base` from `^0.1.0` to `^0.4.0`. Together with `@qvac/infer-base@0.4.1` (which drops the legacy `@qvac/dl-hyperdrive` peer-dep), this stops `@qvac/dl-*` packages from being pulled into consumers' install trees through `@qvac/decoder-audio`. Public behavior of `FFmpegDecoder` is unchanged.

### Changed

- Bumped `@qvac/infer-base` direct dependency from `^0.1.0` to `^0.4.0`. Consumers using `decoder-audio` no longer carry the legacy `@qvac/infer-base@0.1.x` line — and therefore no longer inherit its `@qvac/dl-hyperdrive` peer-dep — in their dependency tree.

### Notes

The `BaseInference` public surface (constructor signature, lifecycle methods) is identical between `@qvac/infer-base` 0.1.1 and 0.4.x, so `class FFmpegDecoder extends BaseInference` continues to work unchanged. Lint clean + 9/9 brittle-bare unit tests pass against the new range.

## Pull Requests

- [#1761](https://github.com/tetherto/qvac/pull/1761) - QVAC-14392 chore: drop @qvac/dl-hyperdrive peer-dep chain in infer-base + decoder-audio

## [0.3.6]

### Changed

- README: removed outdated GitHub Packages token / `.npmrc` setup instructions for installing `@qvac/decoder-audio`.

## [0.3.5]

Security hardening release from comprehensive security audit.

### Changed
- Replace deprecated `istanbul` with `nyc` for code coverage (#1082)

### Fixed
- Fix coverage script to use `.nyc_output` directory for correct HTML report generation (#1082)

## [0.3.4]

### Added
- `NOTICE` file with full third-party dependency attributions

## [0.3.3]

### Added
- Mobile integration testing with AWS Device Farm (#101)

### Changed
- Updated PR description template with team practices (#103)

### Fixed
- Type definitions for FFmpegDecoder.run() (#106)
- Added DecoderOutput interface export for consumer usage (#106)

## [0.3.2]

### Added
- Runtime statistics tracking for FFmpegDecoder including decode time, input/output bytes, samples decoded, codec name, sample rates, and audio format (#102)

## [0.3.1]

### Removed
- GStreamer/C++ addon code references (#97)
- Prebuild workflow - no longer needed without native addons (#97)
- On PR close workflow - no longer need to delete temporary packages (#100)

### Fixed
- Restored npm publish workflow that was accidentally removed (#99)

## [0.3.0]

### Added
- Windows x64 integration tests (#92)

### Changed
- Updated oss-actions to v1.1.3 and enabled automatic git tag creation on npm publish (#89)

### Removed
- GstDecoder - library now uses FFmpegDecoder only (#94)

## [0.2.10]

### Added
- Corrupted audio test (#87)

### Changed
- Added ai-runtime-merge to CODEOWNERS (#90)

### Fixed
- M4A/MP4 audio format decoding by adding seek support to FFmpegDecoder IOContext (#91)

## [0.2.9]

### Fixed
- F32le audio format producing invalid samples during resampler flush (#88)

## [0.2.8]

### Changed
- Integrated QLOG-based logging across addon and pipeline components (#82)
- Reworked integration tests for both FFmpegDecoder and GSTDecoder (#83)

### Removed
- inference-addon-cpp submodule (#84)

## [0.2.7]

### Fixed
- Race condition in corrupted audio detection using GStreamer's native bus API (#85)

## [0.2.6]

### Removed
- darwin-x64 (macOS Intel) prebuild support (#86)

## [0.2.5]

### Fixed
- Mobile platform crash by removing bare-worker multi-threading (#81)

## [0.2.4]

### Fixed
- Decoder hanging indefinitely on corrupted or invalid audio files (#78)
