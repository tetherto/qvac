# 💥 Breaking Changes v0.23.0

## Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities

PR: [#6233](https://github.com/tetherto/qvac/pull/6233)

`POST /v1/decisions` runs on `@qvac/decision-ggml` through `@qvac/sdk` 0.27. The request and response shapes are unchanged, but some requests that used to succeed now return HTTP 400:

- An input too long for the model returns `400 invalid_question` with the model's reason. The old server cut the input to fit.
- A request the loaded model cannot take, such as more score levels than it supports, returns `400 invalid_question`.
- A predicate question sent to a model that answers with a rating instead of a probability, such as a LEV model, returns `400 unsupported_question` before inference.
- Image input is now accepted on user messages as base64 `input_image` parts. A model loaded without a projector that reads images rejects it with `400 unsupported_input`.

**BEFORE:**

```json
{
  "model": "decider",
  "input": "<a very long conversation>",
  "questions": [{ "type": "predicate", "instructions": "Asks for a refund." }]
}
```

The server truncated the input and answered.

**AFTER:** the same request returns `400 invalid_question` once the input no longer fits. Shorten the input or load the model with a larger `ctxSize`.

---
