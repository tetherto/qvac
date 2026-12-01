# Glossary

This page defines terms used across the `@qvac/asr-ggml` docs.

- **Bare** — small, modular JavaScript runtime for desktop and mobile. [Learn more](https://docs.pears.com/bare-reference/overview).
- **GGUF** — single-file model format used by ggml-based runtimes; carries weights, tokenizer, and hyperparameters together.
- **QVAC** — Tether's open-source AI SDK for building decentralized AI applications.
- **RTF** — real-time factor: processing time divided by audio duration. Lower is better; below 1.0 is faster than real time.
- **AOSC** — Audio-Online Speaker Cache, the NeMo-derived mechanism that anchors Sortformer v2.1 speaker slots across silence.
- **EOU** — end of utterance; Parakeet's EOU model emits a native `<EOU>` token at turn boundaries.
