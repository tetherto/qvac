# Configuration

This page lists every argument and option `BCIWhispercpp` accepts: the model files, the decoding, BCI, context and misc configuration, the backends directory and the streaming options.

`BCIWhispercpp` accepts two arguments:

```js
new BCIWhispercpp(args, config)
```

## Contents

- [args](#args)
- [config.whisperConfig](#configwhisperconfig)
- [config.bciConfig](#configbciconfig)
- [config.contextParams](#configcontextparams)
- [config.miscConfig](#configmiscconfig)
- [config.backendsDir](#configbackendsdir)
- [streamOpts (passed to `transcribeStream()`)](#streamopts-passed-to-transcribestream)
- [Advanced configuration](#advanced-configuration)

## args

| Field | Type | Description |
|-------|------|-------------|
| `files.model` | string | **Required.** Path to BCI GGML model file. By default `bci-embedder.bin` must sit alongside it. |
| `files.embedder` | string | Optional explicit path to the embedder weights file. Overrides the default lookup of `bci-embedder.bin` next to `files.model`. |
| `logger` | object | Optional logger; wrapped in `@qvac/logging`. Defaults to a noop logger. |
| `opts.stats` | boolean | When `true`, runtime stats are surfaced on `response.stats` for batch jobs. Default `false`. |

## config.whisperConfig

`whisperConfig` accepts a fixed whitelist of whisper decoding parameters; unknown keys are rejected (`load()` throws `INVALID_CONFIG`). The most common ones are shown below. The full accepted set is `language`, `n_threads`, `temperature`, `detect_language`, `translate`, `duration_ms`, `no_timestamps`, `single_segment`, `suppress_blank`, `suppress_nst`, `print_special`, `print_progress`, `print_realtime`, `print_timestamps`, `greedy_best_of`, and `beam_search_beam_size` (see `index.d.ts` and [Advanced configuration](#advanced-configuration)).

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `language` | string | `"en"` | Language code |
| `temperature` | number | `0.0` | Sampling temperature |
| `n_threads` | number | `0` (auto) | Number of threads |

## config.bciConfig

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `day_idx` | number | `0` | Session day index for the day-specific low-rank projection at runtime. `>= 0` applies the projection (out-of-range values are clamped natively); `-1` enables mel-passthrough mode, where the input buffer is treated as pre-computed 512-bin mel features (frame-major) and preprocessing is skipped — intended for parity testing against the Python reference, not production. Distinct from the conversion-time `--day-idx` flag, which bakes a positional embedding into `ggml-bci-windowed.bin`. |

## config.contextParams

These keys back the `whisper_context`. Changing any of them between jobs forces a full model reload (unload → re-init → warmup), which can take several seconds.

| Parameter | Type | Description |
|-----------|------|-------------|
| `model` | string | Optional override; usually set via `args.files.model`. |
| `use_gpu` | boolean | Enable GPU acceleration. Enabled by default (whisper.cpp default); set `false` to force CPU. The GPU backends are the ones the `@qvac/fabric` runtime ships for the host: Metal on macOS/iOS, Vulkan on Linux/Windows (plus CUDA where the runtime ships it, preferred when an NVIDIA device and the CUDA runtime are present), OpenCL/Vulkan on Android. |
| `flash_attn` | boolean | Enable flash attention. |
| `gpu_device` | number | Legacy index in Whisper’s GPU/IGPU-only list; cannot be combined with `main-gpu` or `main_gpu`. |
| `main-gpu` / `main_gpu` | number or string | Raw registry index (integer number/string), or strict `dedicated` / `integrated` class. See [GPU selection](gpu-and-backends.md#gpu-selection). |

## config.miscConfig

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `caption_enabled` | boolean | `false` | Format segments with `<\|start\|>..<\|end\|>` markers. |

## config.backendsDir

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `backendsDir` | string | the `@qvac/fabric` backends | Directory scanned as given for dynamically-loaded ggml backend modules. Unset, the `@qvac/fabric` runtime loads the backends it ships: from its platform package in an npm install, or from next to the runtime where bare-link or the SDK worker bundle put them. The first load or `assessFit` in a process decides; later values are ignored. |

## streamOpts (passed to `transcribeStream()`)

| Parameter | Type | Default | Constraint | Description |
|-----------|------|---------|------------|-------------|
| `windowTimesteps` | number | `1500` | positive integer, ≤ `2900` (`MAX_WINDOW_TIMESTEPS`) | Decode window size in 20 ms timesteps. |
| `hopTimesteps` | number | `500` | positive integer, `< windowTimesteps` | How far the window advances between decodes (~33% overlap by default). |
| `emit` | string | `'delta'` | `'delta'` or `'full'` | `'delta'` emits the newly-discovered tail per window with native segment fields plus `windowStartTimestep`. `'full'` emits a single `{ text }` entry with the running transcript. |

The encoder accepts up to ~3000 timesteps per forward pass; `MAX_WINDOW_TIMESTEPS = 2900` keeps a safety margin so partial flush windows always fit.

## Advanced configuration

`whisperConfig` maps a curated subset of whisper.cpp's `whisper_full_params`; only the keys listed above are accepted, and any other key is rejected. To match the Python BrainWhisperer reference, the BCI decode path fixes several parameters natively — beam search with `beam_size` 4 (override with `beam_search_beam_size`), `length_penalty` 0.14 (not configurable), single-segment, and no-timestamps. For the meaning of each accepted parameter refer to the upstream reference:

- [`whisper_full_params` in whisper.cpp](https://github.com/ggerganov/whisper.cpp/blob/master/include/whisper.h)
- Concrete shapes used in production: see the [examples](../examples) directory. For richer usage patterns, see the `@qvac/asr-ggml` guides on [VAD streaming](../../asr-ggml/docs/whisper.md#vad-streaming), [chunked audio input](../../asr-ggml/docs/api.md#audio-input) and [live streaming sessions](../../asr-ggml/docs/streaming.md).
