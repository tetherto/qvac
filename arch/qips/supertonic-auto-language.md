# QIP: Automatic language selection for Supertonic 3

## Approvers

| Role | Approver | Status |
| --- | --- | --- |
| Lead / Architect | @Dima / @Yury Samarin | |
| Head of QVAC | @Marco | |
| CTO | @Mathias Buus | |

## :mag: Problem

Read Aloud may receive an English reply followed by a Russian one, regardless
of the device language. Supertonic 3 supports both, but callers must choose
a concrete language when loading the model, before they have the text.
With streaming input, the first write may be nothing more than `1.`.

Today each consumer must either fix the language up front or implement
detection, buffer streaming input and manage language-specific model loads.
Read Aloud illustrates the risk: its English-only text filter discarded
Russian words before synthesis. Removing that filter alone would still leave
the native engine configured for English. We need to decide which part of
this work belongs in inference before other callers adopt their own policies.

## :bulb: Solution

Approve `language: 'auto'` as an opt-in Supertonic 3 model configuration.
The built-in TTS plugin in `@qvac/inference` selects one language per
request and manages native language changes behind a stable model ID.
Callers that know the language should continue to specify it. Omitting
`language` remains invalid.

The plugin runs in the SDK worker or directly in a Bare application. Both
paths already receive the text and own the native model. Selection runs
locally there, without another RPC, network service, device locale lookup
or persistent record of the text. The application still decides what text
to send and when to play or stop audio.

For `textToSpeech`, use the supplied text even when the output streams.
For duplex input, sample through the first sentence containing letters,
even if the same write includes more text. With accumulation off, stop
no later than the first fragment with letters. At the time or size limit,
use the text already received. Replay the original fragments, including
numeric prefixes, once. A timeout flushes the prefix without a second
idle wait. The addon groups later input normally. Do not switch languages
mid-request.

Use the highest-ranked language supported by Supertonic 3 among the local
detector's first five candidates. If none match, use English. An unavailable
detector is a configuration error, not evidence that the text is English.

Load the engine initially in English. Inside the existing exclusive TTS
request slot, reload it only when the selected language changes or a
previous reload failed. Keep the caller's model ID and `auto` configuration
unchanged. Neither `auto` nor a guessed language becomes a new entry in
the model registry.

## :twisted_rightwards_arrows: Alternatives considered

- **Leave selection to applications.** This permits product-specific
  heuristics, but duplicates buffering and load coordination. Callers can
  still implement their own policy by choosing an explicit language.
- **Keep one loaded model per language.** This avoids repeat reloads when
  alternating languages but increases memory pressure, especially on phones.
- **Add a per-job native language parameter.** This could reduce switching
  latency, but requires an addon change. The existing reload operation
  already lets us offer the public behavior without a new native contract.

## :scales: Consequences

Consumers can reuse one handle and one synthesis API across languages.
Explicit-language loads bypass detection. The SDK already includes
`@qvac/langdetect-text`; direct inference users must provide that optional
peer to use `auto`. Older clients or workers may reject the new value,
so consumers must upgrade both before opting in. No existing configuration
needs migration.

Switching languages rebuilds the native engine. This delays first audio
and holds up other requests for the same model. Duplex lookahead can add
latency even without a switch. Cancellation discards buffered text; it
does not promise to interrupt a native reload already in progress. A failed
reload fails the request rather than synthesizing with the wrong settings.
The next request retries the load.

Detection is a guess, especially for short or mixed-language input. A
supported candidate can be wrong even when one is available. Choosing an
explicit code remains the predictable option. English fallback does not
translate text or make unsupported characters pronounceable.

## :no_entry_sign: Out of scope

No new speech engine, general-purpose reload API, per-sentence language
switching or changes to Core or application text filtering. Supertonic 3's
language and character coverage stays the same: Russian is supported,
Armenian is not.

## :paperclip: Appendix

- [SDK usage](../../packages/sdk/docs/users/ai-capabilities/text-to-speech.mdx#supertonic)
  shows the opt-in configuration. The [runtime architecture](../../docs/architecture/ARCHITECTURE.md)
  explains why direct Bare and worker-backed clients share the plugin.
- [Inference regressions](../../packages/inference/test/tts-supertonic-language.test.ts)
  check the language passed to the addon, reuse, cancellation and recovery.
  The [SDK cases](../../packages/sdk-e2e/catalog/tts-tests.ts) exercise one
  Supertonic 3 Q4 handle, duplex replay and input validation. Nonempty PCM
  demonstrates synthesis, not correct pronunciation. Native platform runs
  and switching latency on constrained devices remain unverified.
