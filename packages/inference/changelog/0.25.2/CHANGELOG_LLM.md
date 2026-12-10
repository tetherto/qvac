# QVAC Inference v0.25.2 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/inference/v/0.25.2

QVAC Inference 0.25.2 fixes one thing: an Inkling reasoning or answer block that the model leaves open now ends at the next message header, so the tool call or answer after it is no longer lost.

## Bug Fixes

### An Inkling block left open ends at the next message header

Inkling 2 sometimes starts the next `<|message_model|>` block without closing the current one with `<|end_message|>`. The `inkling` dialect then took everything that followed as part of the open block: a tool call after an unclosed reasoning or answer block was never made and its markup showed up in the text, and an answer after unclosed reasoning was delivered as thinking, leaving the content empty. A reasoning or answer block now also ends at the next message header, in the stream, in the final tool-call parse and in the key the KV cache saves for the turn.

A message header always starts a new block. A tool call written out with its `<|message_model|>` header inside reasoning or an answer is now made; a call quoted without the header is still text.
