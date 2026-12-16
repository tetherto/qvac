# Error codes

This page lists the errors this package throws and the code range it owns.

## Error range

All errors thrown by this package are `QvacErrorAddonBCI` instances (extending `QvacErrorBase` from `@qvac/error`) and use codes in the range **26001–27000**.

| Code | Name | When |
|------|------|------|
| `26001` | `FAILED_TO_LOAD_WEIGHTS` | Native addon failed to load the GGML model |
| `26002` | `FAILED_TO_CANCEL` | `cancel()` failed at the addon layer |
| `26003` | `FAILED_TO_APPEND` | Append to processing queue failed |
| `26004` | `FAILED_TO_DESTROY` | `destroy()` failed at the addon layer |
| `26005` | `FAILED_TO_ACTIVATE` | `addon.activate()` failed during `load()` |
| `26006` | `INVALID_NEURAL_INPUT` | Batch input rejected by the addon |
| `26007` | `JOB_ALREADY_RUNNING` | `transcribe()` called while a job is in flight |
| `26008` | `MODEL_NOT_LOADED` | Inference called before `load()` or after `destroy()` |
| `26009` | `MODEL_FILE_NOT_FOUND` | `files.model` missing/unreadable, or `files.embedder` provided but missing/invalid |
| `26010` | `BUFFER_LIMIT_EXCEEDED` | Neural signal buffer exceeded the addon limit |
| `26011` | `FAILED_TO_START_JOB` | Addon refused to start the job |
| `26012` | `INVALID_CONFIG` | Constructor / context configuration rejected |
| `26013` | `EMBEDDER_WEIGHTS_INVALID` | `bci-embedder.bin` failed validation |
| `26014` | `STREAM_ALREADY_ACTIVE` | `transcribeStream()` called while one is already active |
| `26015` | `INVALID_STREAM_INPUT` | Bad stream input type or `streamOpts` |
| `26016` | `INVALID_STREAM_HEADER` | Stream `[T u32, C u32]` header malformed (e.g. `C == 0`) |
| `26017` | `WINDOW_TOO_LARGE` | `windowTimesteps` exceeds `MAX_WINDOW_TIMESTEPS` (2900) |

Every thrown `QvacErrorAddonBCI` extends `QvacErrorBase` and carries the numeric `.code` listed above, so callers can match programmatically on `err.code` (e.g. `err.code === 26008` for `MODEL_NOT_LOADED`).
