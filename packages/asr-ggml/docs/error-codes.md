# Error codes

This page covers the error class the addon throws and how its numeric codes
are split across two ranges.

Thrown errors are `QvacErrorAddonASRGgml` instances (extending
`QvacErrorBase`) carrying a numeric `.code`, so callers can match
programmatically. `ERR_CODES` is exposed as `ASRGgml.ERR_CODES` and the class
as `ASRGgml.Error`.

## Code ranges

The map spans **two ranges**, because no historical code was allowed to move:

- **Shared verbs are canonical in the whisper `6001–7000` range** —
  `FAILED_TO_LOAD_WEIGHTS` 6001 … `VAD_MODEL_NOT_FOUND` 6018, plus the codes
  the merge added: `NOT_SUPPORTED` 6019, `STREAMING_SESSION_ACTIVE` 6020,
  `INVALID_ENGINE` 6021.
- **Parakeet-only names keep their historical `24001–25000` numbers** —
  `MODEL_NOT_FOUND` 24009, `INVALID_AUDIO_FORMAT` 24010, `INVALID_CONFIG`
  24015, `INSTANCE_DESTROYED` 24018, `JOB_CANCELLED` 24019. Shared verbs
  raised *by the parakeet engine* also stay in `24xxx` (a parakeet append
  failure is 24003, not 6003), except `FAILED_TO_START_STREAMING`, which is
  new in 0.11.x and has no historical parakeet number: both engines raise
  6012.

Every number from both historical tables is registered, so pre-merge codes
still resolve to a name and message. See
published [`error.d.ts`](../lib/error.d.ts) for the full table and
[the engine architecture document](engines.md#error-codes-across-engines) for the
rationale.
