# Models

This page covers the model files each engine loads, how to choose an ACE-Step
DiT variant, and how to download the ACE-Step GGUFs.

The addon never downloads anything: you give it **local file paths** to the
model GGUFs and it opens them. You also need the model GGUFs on disk; point
the addon at the folder that holds them.

## ACE-Step

Four stages. Three are fixed; only the DiT changes, so you pick it with
`ditVariant`.

| Stage    | GGUF                      | Size    | Notes                                         |
| -------- | ------------------------- | ------- | --------------------------------------------- |
| text-enc | Qwen3-Embedding-0.6B-Q8_0 | 748 MB  | fixed                                         |
| LM       | acestep-5Hz-lm-0.6B-Q8_0  | 677 MB  | fixed                                         |
| VAE      | vae-BF16                  | 322 MB  | fixed                                         |
| DiT      | acestep-v15-turbo-Q4_K_M  | 1.35 GB | `ditVariant: 'turbo-q4'` (fastest / smallest) |
| DiT      | acestep-v15-turbo-Q8_0    | 2.37 GB | `ditVariant: 'turbo-q8'` (higher precision)   |
| DiT      | acestep-v15-sft-Q8_0      | 2.37 GB | `ditVariant: 'sft'` (50-step, non-turbo)      |

ACE-Step model weights belong to ACE Studio and StepFun.

## MiniMax-Music3

MiniMax-Music3 uses two GGUF files: `mm3-lm-<quant>.gguf` and
`mm3-synth-<quant>.gguf`. This package does not publish or download those
weights yet. Supply local converted files through `modelDir` or explicit
`lmModel` and `synthModel` paths. The model weights are governed by the
MiniMax-Music3 Community License.

## Downloading ACE-Step models

Downloading the GGUFs is the caller's job (the qvac SDK's `resolveModelPath`, a
download script, etc.) — the addon only ever receives a local path. `models.js`
is the single source of truth for the registry paths and the `ditVariant` enum.

Install the optional registry client used by the downloader, then download a
selected model set into a directory owned by your application:

```bash
npm install @qvac/registry-client
npx qvac-audiogen-download-models --output ./models/audiogen --variant turbo-q4
```

`--output`/`-o` is required. `--variant`/`-v` accepts `turbo-q4`, `turbo-q8`,
`sft`, or `all`; it defaults to `turbo-q4`. Use `--help` to print the flags.
The command does not write into the installed package.
