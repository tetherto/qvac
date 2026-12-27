# 💥 Breaking Changes v0.23.0

## Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities

PR: [#6233](https://github.com/tetherto/qvac/pull/6233)

`qvac serve` forwards to `@qvac/sdk-tools` 0.23, whose `POST /v1/decisions` runs on `@qvac/decision-ggml`. Requests that used to succeed can now return HTTP 400:

- An input too long for the model returns `400 invalid_question`. The old server cut it to fit.
- A request the model cannot take, such as more score levels than it supports, returns `400 invalid_question`.
- A predicate question sent to a model that answers with a rating instead of a probability returns `400 unsupported_question`.

**BEFORE:** a decision request whose input did not fit was truncated and answered.

**AFTER:** it returns `400 invalid_question`. Shorten the input or load the model with a larger `ctxSize`.

---
