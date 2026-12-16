# Glossary

This page defines terms used across the `@qvac/bci-whispercpp` docs.

- **Bare** — small modular JavaScript runtime for desktop and mobile. [Learn more](https://docs.pears.com/bare-reference/overview).
- **QVAC** — Tether's open-source SDK for building decentralized, local-first AI applications.
- **GGML** — tensor library / file format used by whisper.cpp for native inference.
- **BCI** — Brain-Computer Interface; here, microelectrode-array recordings of neural activity decoded into text.
- **Day index (`day_idx`)** — selects the day-specific low-rank projection (A·B) baked into `bci-embedder.bin`. Sessions recorded on different days use different projections.
- **Windowed attention** — encoder attention mask restricted to a local window (`w=57` over layers 0–3 by default), configured at model conversion time.
