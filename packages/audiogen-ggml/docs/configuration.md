# Configuration

This page lists every option the `AudioGen` constructor and `run()` accept, for
both engines, and the environment variables the example scripts read. For
`assessFit()` options, see [Assessing fit](assessing-fit.md); for the options
an edit chain's `run()` takes, see
[Ordered audio editing](ace-step.md#ordered-audio-editing).

## Constructor

`new AudioGen({ engine, files, config, logger })` creates an instance.

`engine` is `acestep` by default. It is inferred as `minimax` when
`files.synthModel` is present.

### `files`

Model paths:

| Option                                               | Meaning                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| `modelDir`                                           | Folder holding the GGUFs (stages auto-classified by name).            |
| `ditVariant`                                         | Which DiT to load from `modelDir`: `turbo-q4` \| `turbo-q8` \| `sft`. |
| `textEncModel` / `lmModel` / `ditModel` / `vaeModel` | Explicit per-stage paths (override `modelDir`).                       |
| `lmModel` / `synthModel`                             | Explicit MiniMax-Music3 pair (override `modelDir`).                   |

### `config`

Runtime knobs:

| Option                                                                                                                               | Meaning                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useGPU`                                                                                                                             | Run on GPU (Metal / CUDA / Vulkan, including Android Mali); falls back to CPU.                                                                                                                                                                                                                                                                                               |
| `coremlProfileDir` / `coremlComputeUnits`                                                                                            | MiniMax: full Core ML profile and explicit Apple device policy (`CPU_ONLY`, `CPU_AND_GPU`, `CPU_AND_NE`, `ALL`); both required together, macOS 15+. ACE-Step takes `coremlComputeUnits` alone, with its own values; see [ACE-Step Core ML options](#ace-step-core-ml-options).                                                                                               |
| `device`                                                                                                                             | MiniMax only, instead of `useGPU`: `gpu` fails `load()` without a usable GPU, `auto` falls back to the CPU, `cpu` never uses a GPU.                                                                                                                                                                                                                                          |
| `inferenceSteps` / `shift`                                                                                                           | Advanced; leave unset to auto-tune per DiT. `run()` can override both per call.                                                                                                                                                                                                                                                                                              |
| `cfgScale`                                                                                                                           | Default MiniMax flow guidance scale; `0` uses the model default.                                                                                                                                                                                                                                                                                                             |
| `nGpuLayers`                                                                                                                         | GPU layers to offload when `useGPU` is set (99 = all).                                                                                                                                                                                                                                                                                                                       |
| `backend`, `lmBackend`                                                                                                               | ACE-Step primary and independent LM backend names; empty/auto preserves native selection.                                                                                                                                                                                                                                                                                    |
| `dumpStagesDir`                                                                                                                      | ACE-Step existing directory for intermediate tensor dumps; omitted/empty disables dumps.                                                                                                                                                                                                                                                                                     |
| `coremlConditionerPath`                                                                                                              | MiniMax compiled conditioner `.mlmodelc`; leaves other stages on the selected native device.                                                                                                                                                                                                                                                                                 |
| `coreml`                                                                                                                             | ACE-Step only: switches the VAE decoder's Core ML sidecar. `true` uses a prebuilt sidecar, otherwise generates one from the VAE GGUF into `coremlCache` (macOS 15+) and decodes on it once ready. Unset generates nothing; a prebuilt or cached sidecar is still used. `false` is ggml only: a prebuilt sidecar is ignored and nothing is generated or written to the cache. |
| `coremlCache`                                                                                                                        | ACE-Step only: where generated sidecars and warm-load hints are kept. Unset falls back to `QVAC_COREML_CACHE_DIR`; with neither, nothing is generated. Ignored with `coreml: false`.                                                                                                                                                                                         |
| `coremlUse`, `coremlGenerate`, `coremlWait`, `coremlPrewarm`, `coremlStrictWaitMs`, `coremlMemoryBudgetBytes`, `coremlMemoryDegrade` | ACE-Step only: advanced Core ML options; see [ACE-Step Core ML options](#ace-step-core-ml-options).                                                                                                                                                                                                                                                                          |
| `threads`                                                                                                                            | CPU thread count (0 / unset = hardware default).                                                                                                                                                                                                                                                                                                                             |
| `backendsDir`                                                                                                                        | Advanced; directory scanned, as given, for dlopen'd ggml backend modules. Unset uses the directory the `@qvac/fabric` runtime loads its own backends from (its platform package, or next to the runtime in a `bare-link`ed app).                                                                                                                                             |

### ACE-Step Core ML options

Flat `coreml*` keys tune the VAE decoder's Core ML sidecar (see
[Core ML VAE sidecar](ace-step.md#core-ml-vae-sidecar)), next to the `coreml`
switch and `coremlCache` above. Every key is optional; an unset one keeps the
engine's default or its `ACESTEP_COREML_*` environment override.

| Key                       | Values                                          | Default                                                           | Meaning                                                                                                                                                            |
| ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `coremlUse`               | `auto`, `off`, `require`                        | `auto`                                                            | `off` keeps ggml; `require` fails a decode the sidecar cannot serve instead of falling back. `off` contradicts `coreml: true`; `coreml: false` accepts only `off`. |
| `coremlGenerate`          | `never`, `background`                           | `background` with `coreml: true`, otherwise `never`               | `never` keeps prebuilt sidecars only; `background` requires `coreml: true`.                                                                                        |
| `coremlWait`              | `none`, `construct`, `call`                     | engine default with `coreml: true`, `call` when `coreml` is unset | `none` never blocks beyond a short, bounded wait; `construct` makes `load()` wait for what `coremlPrewarm` requests; `call` waits at each decode.                  |
| `coremlPrewarm`           | `none`, `minimal`, `predicted`, `all`           | `predicted`                                                       | `all` generates, loads and warms the decoder during `load()`; the others request it at the first decode.                                                           |
| `coremlComputeUnits`      | `all`, `cpu_and_ane`, `cpu_and_gpu`, `cpu_only` | the template's (`all`)                                            | Core ML compute units.                                                                                                                                             |
| `coremlStrictWaitMs`      | integer ≥ 0                                     | no limit                                                          | Longest wait of a `coremlUse: 'require'` decode.                                                                                                                   |
| `coremlMemoryBudgetBytes` | integer ≥ 1                                     | none                                                              | The budget `assessFit()` was given; a budget only the ggml projection fits turns Core ML off (memory-degrade).                                                     |
| `coremlMemoryDegrade`     | boolean                                         | the engine assesses fit itself                                    | That fit's decision (`coreml.disabledReason === 'memory'`), applied as is. Requires `coremlMemoryBudgetBytes`.                                                     |

The engine's default `coremlWait` is `none` on macOS and `call` on iOS. With
`coreml: false` these keys are validated but not sent: the decoder stays on
ggml. An unknown `coreml*` key throws. MiniMax rejects every key above but
`coremlComputeUnits`, which it reads with its own values; it also takes
`coremlProfileDir` and `coremlConditionerPath`.

### `logger`

An optional object implementing `error`/`warn`/`info`/`debug`,
wrapped by a level-gated `QvacLogger`.

## `run()` options

`run(caption, opts)` returns a `QvacResponse`.

| Option                                               | Meaning                                                                                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lyrics`                                             | Lyrics text; use `[Instrumental]` for no vocals.                                                                                                                                          |
| `vocalLanguage`                                      | Vocal language hint.                                                                                                                                                                      |
| `bpm`                                                | Tempo in beats per minute.                                                                                                                                                                |
| `keyscale`                                           | Key and scale, such as `C minor`.                                                                                                                                                         |
| `timesignature`                                      | Time signature, such as `4/4`.                                                                                                                                                            |
| `augmentCaptionWithMetadata`                         | Append BPM/tempo, time signature, and key guidance to the internal conditioning caption; defaults to `false`.                                                                             |
| `duration`                                           | ACE-Step: target length in seconds, up to `600`; `0` or omitted lets the LM decide. MiniMax: converted to 25 frames per second.                                                           |
| `maxFrames`                                          | MiniMax semantic-frame cap; cannot be combined with `duration`.                                                                                                                           |
| `inferenceSteps`                                     | Per-run diffusion steps (`0`–`1000`); omit to keep `config.inferenceSteps`.                                                                                                               |
| `shift`                                              | ACE-Step per-run DiT timestep shift; omit to keep `config.shift`.                                                                                                                         |
| `cfgScale`                                           | Per-run MiniMax flow guidance scale.                                                                                                                                                      |
| `seed`                                               | RNG seed for reproducible generation.                                                                                                                                                     |
| `lmTemperature` / `lmTopP` / `lmTopK` / `lmCfgScale` | LM sampling controls.                                                                                                                                                                     |
| `lmPhase1`                                           | Allow the LM to infer missing metadata before generating semantic codes.                                                                                                                  |
| `simpleMode`                                         | Expand the caption query into a full request (caption, lyrics, unset metadata) before synthesis.                                                                                          |
| `rewriteQuery`                                       | LM FORMAT pass: rewrite the caption into a detailed description, preserving the lyric content. Requires real `lyrics` and `taskType: 'text2music'`; mutually exclusive with `simpleMode`. |
| `normalizeLoudness`                                  | Percentile loudness normalization of generated audio, then a 0.9 peak (default `true`); `false` returns the raw engine output. Edits and lego stems are never normalized.                 |
| `generateLrc`                                        | Synchronized lyric timestamps: `stats.lrc` (LRC text) + `stats.lyricsScore`. Requires lyrics and `taskType: 'text2music'`.                                                                |
| `computeQualityScore`                                | Teacher-forced LM quality score of the generated codes; `stats.qualityScore` in `[0, 1]`. Requires `taskType: 'text2music'`.                                                              |
| `dcwEnabled` / `dcwScaler` / `dcwHighScaler`         | Haar DCW correction controls.                                                                                                                                                             |
| `audioCodes`                                         | Frozen ACE-Step semantic codes as an `Int32Array`; skips the LM.                                                                                                                          |
| `referenceAudio`                                     | Optional finite, normalized, interleaved stereo 48 kHz `Float32Array` used for timbre conditioning.                                                                                       |
| `sourceAudio`                                        | Source PCM in the same format; required by cover and lego tasks.                                                                                                                          |
| `taskType`                                           | `text2music` (default), `cover-nofsq`, `lego`, or reserved `cover`.                                                                                                                       |
| `track`                                              | Lego target layer; required when `taskType` is `lego`.                                                                                                                                    |
| `guidanceScale`                                      | DiT classifier-free guidance; `0` (default) auto-resolves to `1.0` on turbo and `7.0` on base/sft.                                                                                        |
| `audioCoverStrength`                                 | Fraction of the run that follows the source, from `0` to `1` (default `1`).                                                                                                               |
| `coverNoiseStrength`                                 | Initial source/noise blend from `0` to `1`.                                                                                                                                               |

## Example environment variables

[`examples/generate-music.js`](../examples/generate-music.js) accepts `AUDIOGEN_MODEL_DIR` (required),
`AUDIOGEN_DIT_VARIANT`, `AUDIOGEN_DIT`, `AUDIOGEN_CAPTION`,
`AUDIOGEN_LYRICS`, `AUDIOGEN_LANG`, `AUDIOGEN_BPM`, `AUDIOGEN_KEY`,
`AUDIOGEN_TSIG`, `AUDIOGEN_DUR`, `AUDIOGEN_SEED`, `AUDIOGEN_CODES`,
`AUDIOGEN_DCW`, `AUDIOGEN_DCW_LOW`, `AUDIOGEN_DCW_HIGH`,
`AUDIOGEN_FORMAT`, `AUDIOGEN_GPU`, and `AUDIOGEN_OUT`.

`AUDIOGEN_DIT_VARIANT` selects a named variant. `AUDIOGEN_DIT` is an explicit
DiT model path and takes precedence. The cover example additionally accepts
`AUDIOGEN_SOURCE_PCM` (required), `AUDIOGEN_REFERENCE_PCM`,
`AUDIOGEN_COVER_NOISE`, and the shared caption, lyrics, seed, GPU, output,
model-directory, and DiT-variant variables.
