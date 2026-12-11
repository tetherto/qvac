# QVAC SDK Tools v0.23.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/sdk-tools/v/0.23.0

This is the first release of `@qvac/sdk-tools`, the new home of the QVAC SDK commands that used to ship in `@qvac/cli`: the OpenAI-compatible HTTP server, the worker bundler, and the `doctor`, `fit`, `storage`, `configure` and `verify` commands. It installs the `qvac-sdk` command and runs on `@qvac/sdk` 0.27. Compared with `@qvac/cli` 0.22.0, the server adds reasoning effort, stop strings, vector store file routes, image input for decisions and FLUX.2 Core ML edits, and decisions now run on `@qvac/decision-ggml`.

## Breaking Changes

### Decision requests a model cannot take now fail instead of being trimmed

`POST /v1/decisions` now runs on `@qvac/decision-ggml` through `@qvac/sdk` 0.27. The request and response shapes are the same, but some requests that used to succeed now return HTTP 400 with a code that says why:

- An input too long for the model returns `400 invalid_question`. The old server cut the input to fit and answered anyway.
- A request the model cannot take, such as more score levels than it supports, also returns `400 invalid_question` with the model's reason.
- A predicate question sent to a model that answers with a rating rather than a probability, such as a LEV model, returns `400 unsupported_question` before inference.

If you relied on truncation, shorten the input or give the decision model a larger `ctxSize` in its serve config entry.

## New Package and Command

The SDK commands now live in `@qvac/sdk-tools` and run as `qvac-sdk`. The commands and their options are the same as in `@qvac/cli` 0.22.

```bash
npm i -g @qvac/sdk-tools
qvac-sdk serve --openai

# or without a global install
npx @qvac/sdk-tools bundle sdk
```

The SDK commands in `@qvac/cli` are deprecated. Its `qvac` command still runs every SDK command by forwarding it to this package, with a warning on stderr, and a future release removes them.

`qvac-sdk` runs as the app `@qvac/sdk-tools`, while `qvac` ran as `@qvac/cli`, so the model links and KV caches saved by `qvac` are not used by default. Set `QVAC_APP_NAME=@qvac/cli` to keep using them:

```bash
QVAC_APP_NAME=@qvac/cli qvac-sdk serve --openai
```

## New APIs

### Reasoning effort on chat completions

`POST /v1/chat/completions` and the batch chat route accept OpenAI's `reasoning_effort`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Each model supports only the levels its chat template defines. `none` turns reasoning off, like `reasoning_budget: false`, and leaving the field out or sending `null` keeps the model's default.

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Explain the tradeoffs."}],"reasoning_effort":"low"}'
```

A level the model cannot use returns `400 invalid_reasoning_effort`, as does a level that contradicts `reasoning_budget`. With `stream: true`, the model can reject a level only after the stream has started, so the response is `200` and the stream carries an error event with that code before `[DONE]`. In a batch, the error lists the level each prompt asked for, so you can find the one to change. `/v1/completions` and `/v1/responses` do not apply the field.

### Stop strings on chat and text completions

`/v1/chat/completions` and `/v1/completions` now honor `stop`. Generation ends at the first exact, case-sensitive match, the stop string itself is not returned, and `finish_reason` is `stop`. When streaming, text that might be the start of a stop string is held back until it is known not to be one, so a stream never shows part of a stop string.

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Count to 10"}],"stop":["5"]}'
# choices[0].message.content ends before "5"
```

### Vector store files and chunking

The OpenAI vector store API gains its file routes: list the files in a store, read one, and remove one. `chunking_strategy` is now honored when you create a store or add a file. `auto` keeps the default chunking, and `static` sets the chunk size (100 to 4096 tokens) and an overlap of at most half of it.

```bash
curl -X POST localhost:11435/v1/vector_stores \
  -H 'Content-Type: application/json' \
  -d '{"chunking_strategy":{"type":"static","static":{"max_chunk_size_tokens":400,"chunk_overlap_tokens":100}}}'
curl "localhost:11435/v1/vector_stores/vs_123/files?limit=10&order=asc"
curl localhost:11435/v1/vector_stores/vs_123/files/file-abc
curl -X DELETE localhost:11435/v1/vector_stores/vs_123/files/file-abc
```

### Images in decision requests

User messages sent to `POST /v1/decisions` can carry `input_image` parts as base64 data URLs. The model needs a projector that reads images: set `projectionModelSrc` in the decision model's `config`. A model loaded without one rejects image input with `400 unsupported_input`, and remote image URLs and file IDs are rejected before model loading.

```json
{
  "model": "my-decision-model",
  "input": [
    {
      "role": "user",
      "content": [
        { "type": "input_text", "text": "What does the picture show?" },
        { "type": "input_image", "image_url": "data:image/png;base64,..." }
      ]
    }
  ],
  "questions": [
    { "type": "predicate", "name": "colorful", "instructions": "Is the image colorful?" }
  ]
}
```

### FLUX.2 image edits on Core ML

`POST /v1/images/edits` takes `init_image_mode` (`initial` or `reference`) for a single input image. `initial` noises the image by `strength` and denoises it, which is how a FLUX.2 Klein model loaded with its Core ML text-to-image sidecars edits an image. `reference` selects reference conditioning. Any other value returns `400 invalid_init_image_mode`.

## Other Changes

- `qvac-sdk configure` recognizes decision models by the registry's `decision` addon and links to the SDK's decision documentation for their load options.
- Fine-tuning through the server now uses the addon's default minimum learning rate instead of forcing `1e-8`.
- The HTTP server documentation now lives with this package's source, and the documentation site publishes it from there.
- `@qvac/rag` 0.14 is accepted alongside 0.11 to 0.13.
