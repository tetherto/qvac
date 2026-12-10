# 🔌 API Changes v0.23.0

## Move the SDK commands to @qvac/sdk-tools and deprecate them in @qvac/cli

PR: [#6144](https://github.com/tetherto/qvac/pull/6144)

```bash
npm i -g @qvac/sdk-tools
qvac-sdk serve --openai
npx @qvac/sdk-tools bundle sdk

# Keep the model links and KV caches the old `qvac` command saved
QVAC_APP_NAME=@qvac/cli qvac-sdk serve --openai
```

---

## Expose reasoning effort in SDK completions and serve

PR: [#6053](https://github.com/tetherto/qvac/pull/6053)

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Explain the tradeoffs."}],"reasoning_effort":"low"}'
# "none" turns reasoning off; a level the model cannot use returns 400 invalid_reasoning_effort
```

---

## Vector store file routes and chunking_strategy in serve

PR: [#6093](https://github.com/tetherto/qvac/pull/6093)

```bash
curl -X POST localhost:11435/v1/vector_stores -H 'Content-Type: application/json' -d '{"chunking_strategy":{"type":"static","static":{"max_chunk_size_tokens":400,"chunk_overlap_tokens":100}}}'
curl "localhost:11435/v1/vector_stores/vs_123/files?limit=10&order=asc"
curl localhost:11435/v1/vector_stores/vs_123/files/file-abc
curl -X DELETE localhost:11435/v1/vector_stores/vs_123/files/file-abc
```

---

## Apply stop strings on serve chat and text completions

PR: [#6133](https://github.com/tetherto/qvac/pull/6133)

```bash
curl -s localhost:11435/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-llm","messages":[{"role":"user","content":"Count to 10"}],"stop":["5"]}'
# choices[0].message.content ends before "5"; finish_reason: "stop"
```

---

## Run FLUX.2 on Core ML through the SDK with diffusion-cpp 0.38.3

PR: [#6174](https://github.com/tetherto/qvac/pull/6174)

```bash
curl -s localhost:11435/v1/images/edits \
  -F model=flux2-coreml -F image=@photo.png -F prompt='a watercolor' \
  -F init_image_mode=initial -F strength=0.6 -F size=512x512
```

---

## Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities

PR: [#6233](https://github.com/tetherto/qvac/pull/6233)

```bash
curl -s localhost:11435/v1/decisions -H 'Content-Type: application/json' -d '{
  "model": "my-decision-model",
  "input": [{ "role": "user", "content": [
    { "type": "input_text", "text": "What does the picture show?" },
    { "type": "input_image", "image_url": "data:image/png;base64,..." }
  ] }],
  "questions": [{ "type": "predicate", "name": "colorful", "instructions": "Is the image colorful?" }]
}'
```

---
