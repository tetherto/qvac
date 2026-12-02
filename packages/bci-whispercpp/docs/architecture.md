# Architecture

This page covers how the addon turns a neural signal into text and the whisper.cpp patches it relies on.

## Pipeline

```
Neural Signal (512ch, 20ms bins)
    │
    ▼
┌──────────────────────────────┐
│   NeuralProcessor (C++)      │
│   - Gaussian smoothing       │  std=2, kernel=100
│   - Day-specific projection  │  low-rank (A·B) + month + softsign
│   - Pad to 3000 frames       │  mel-major layout for whisper.cpp
└──────────────┬───────────────┘
               │  mel features (512 × 3000)
               ▼
┌──────────────────────────────┐
│   whisper.cpp (patched)      │
│   - conv1 (k=7, 512→384)    │  BCI-trained embedder weights
│   - conv2 (k=3, stride=2)   │
│   - Positional encoding      │  learned time PE + sinusoidal day PE
│   - 6-layer encoder          │  windowed attention (w=57) on layers 0–3
│   - 4-layer decoder (LoRA)   │  beam search, length_penalty=0.14
└──────────────┬───────────────┘
               │
               ▼
          Text output
```

## whisper.cpp patches

The BCI patches live in `engines/speech/third_party/whisper.cpp` of `tetherto/qvac-fabric-llm.cpp` and are compiled from the revision pinned in [`speech-source.json`](../../../cmake/qvac-addon/speech-source.json):

| Feature | Description |
|---------|-------------|
| Variable conv1 kernel | Read `n_audio_conv1_kernel` from model header (k=7 for 512ch BCI vs k=3 for audio) |
| Windowed attention | Attention mask with configurable window size/layer params in header |
| BCI SOS tokens | BCI-specific start-of-sequence token handling |
| Graph placement fix | Correct encoder-graph mask population for the encoder graph refactor |

- whisper.cpp fork (Tether): [`tetherto/qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp/tree/177be0ff60f20d5a0062a3363097192c41bddb42/engines/speech)

For the terms used on this page, see the [glossary](glossary.md).
