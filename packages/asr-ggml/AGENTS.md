# ASR addon guidance

The addon ships two runtimes from one package: the native Bare addon and the
browser build (WebAssembly + WebGPU) for Whisper transcription and VAD
streaming, Parakeet transcription, diarization and live streaming, and
MOSS-Transcribe-Diarize transcription of whole recordings. Both compile the
same Whisper, Parakeet and MOSS-Transcribe engine C++, streaming processors
included (`cmake/engine-sources.cmake`), and the same speech engines from
`cmake/qvac-addon/speech-source.json`, so engine changes reach the browser
without browser changes. Read `docs/browser.md` before touching the browser
path.

What still needs browser work, and how to check it:

- New or changed addon methods (any engine): update the native binding
  (`addon/src/js-interface/binding.cpp`, `addon/src/addon/AddonJs.hpp`, `src/`)
  and the browser binding (`binding.browser.js`,
  `addon/src/js-interface/web/binding.cpp`) together. A new `qvac_web_*`
  export also goes in the exported functions list in `web/CMakeLists.txt`, or
  the browser engine cannot call it.
- Output, config or backend-info fields: the browser binding mirrors
  `whisperTranscriptToJsObject` and `transcriptToJsObject` (with the Parakeet
  VAD and end-of-turn handlers, and `JsMossProgressHandler`),
  `JSAdapter::buildWhisperConfig`, `JSAdapter::buildParakeetConfig`,
  `JSAdapter::buildMossTranscribeConfig` and
  `JSAdapter::readMossTranscribeRequest`, and every arm of `getBackendInfo`,
  so mirror the change there.
- Streaming options or events: the browser binding mirrors
  `detail::parseWhisperStreamingConfig`, the streaming output handlers in
  `AddonJs.hpp` and `StreamingProcessor::Config::maxSpeechSamples` (its
  JavaScript backlog cap), and steps `StreamingProcessor` with `threadless`
  instead of a worker thread. Parakeet streaming mirrors
  `detail::streamingConfigFromModel` and `applyStreamingOverrides` and steps
  `ParakeetStreamingProcessor` with `threadless` (`feed()`, `finish()`). Keep
  both builds' streaming paths in step.
- `@qvac/fabric` bumps: point the Fabric entry in `web/source-lock.json` at
  the Fabric release the newly installed `@qvac/fabric` is built from, and run
  the web build script. `scripts/__tests__/web-fabric-pin.test.js` checks it.
- `browser/fatal-error.js`, `browser/infer-base.js`, `browser/model-files.js`
  and `browser/retryable-module.js` are the LLM addon's files: change both
  copies together.
- Browser behaviour changes: cover them in `test/unit/browser-binding.test.js`
  (Whisper), `test/unit/browser-binding-parakeet.test.js` and
  `test/unit/browser-binding-parakeet-streaming.test.js` (Parakeet) or
  `test/unit/browser-binding-moss.test.js` (MOSS-Transcribe) and update
  `docs/browser.md` in place.
- Run the lint and unit-test scripts in `package.json`. For browser C++
  changes, also run the web build script.
