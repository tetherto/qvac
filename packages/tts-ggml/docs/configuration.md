# Configuration

This page lists the options `new TTSGgml(options)` accepts, the cross-engine
`emotion` and `pace` controls, and the native engine controls. The per-call
options of MOSS-SoundEffect and MOSS-Speech are in their guides.

## Constructor options

| Option                    | Type       | Default    | Notes |
|---------------------------|------------|------------|-------|
| `files.modelDir`          | string     | —          | Dir containing the engine GGUFs (engine auto-detected from the filenames present) |
| `files.t3Model`           | string     | —          | Overrides `modelDir` for T3 |
| `files.s3genModel`        | string     | —          | Overrides `modelDir` for S3Gen |
| `files.supertonicModel`   | string     | —          | Supertonic GGUF (overrides `modelDir`) |
| `files.parlerModel`       | string     | —          | Parler GGUF — mini/large/indic variant (overrides `modelDir`) |
| `files.cosyvoiceModelDir` | string     | —          | CosyVoice3 model directory (`cosyvoice3-{llm,flow,hift}-*.gguf` + `voice.gguf` + `vocab.json` + `merges.txt`, plus the cloning add-on GGUFs when cloning); routes to CosyVoice3 |
| `files.cosyvoiceS3tokModel` | string   | —          | CosyVoice3 speech_tokenizer_v3 GGUF; needed only with `referenceAudio` (auto-discovered in the model dir as `cosyvoice3-s3tok-*.gguf`) |
| `files.cosyvoiceCampplusModel` | string | —         | CosyVoice3 CAM++ speaker-encoder GGUF; needed only with `referenceAudio` (auto-discovered as `cosyvoice3-campplus-*.gguf`) |
| `files.cosyvoiceLlmModelPath` / `cosyvoiceFlowModelPath` / `cosyvoiceHiftModelPath` | string | — | Per-component overrides for the CosyVoice3 model dir |
| `files.cosyvoiceVocab` / `cosyvoiceMerges` / `cosyvoiceVoiceModel` | string | — | CosyVoice3 text frontend (`vocab.json`, `merges.txt`) and baked voice (`voice.gguf`) overrides; each resolves under the model dir when unset. `cosyvoiceVoiceModel` selects a different baked voice without a separate model dir (`*Path` aliases accepted) |
| `files.audio8Lm`          | string     | —          | Audio8 DualAR language model GGUF (overrides `modelDir`) |
| `files.audio8CodecDecoder`| string     | —          | Audio8 codec synthesis half — codes to wav (overrides `modelDir`) |
| `files.audio8CodecEncoder`| string     | —          | Audio8 codec analysis half — wav to codes; only needed to clone a voice |
| `files.mossBackbone`      | string     | —          | MOSS Delay backbone GGUF: MOSS-TTS or the MOSS-TTSD dialogue checkpoint (overrides `modelDir`) |
| `files.mossCodecDecoder`  | string     | —          | MOSS codec synthesis half — codes to wav (overrides `modelDir`) |
| `files.mossCodecEncoder`  | string     | —          | MOSS codec analysis half — wav to codes; only needed to clone a voice or for `dialogueReferences` |
| `files.mossSoundEffect`   | string     | —          | MOSS-SoundEffect GGUF (`moss-sfx-*.gguf`); routes to the `moss-sfx` engine |
| `files.mossSpeechModel`   | string     | —          | MOSS-Speech language model GGUF (`moss-speech-*.gguf`); routes to the `moss-speech` engine |
| `files.mossSpeechCodec`   | string     | —          | MOSS-Speech codec GGUF (`moss-speech-codec-*.gguf`), required with `files.mossSpeechModel` |
| `files.qwen3TtsModel`     | string     | —          | Qwen3-TTS talker GGUF (`qwen3-tts-*.gguf`, `Qwen3-TTS-*.gguf`); routes to the `qwen3-tts` engine (overrides `modelDir`) |
| `files.qwen3TtsCodec`     | string     | —          | Qwen3-TTS projector GGUF (`mmproj-*Qwen3-TTS*.gguf`, `qwen3-tts-codec-*.gguf`) from the same checkpoint (overrides `modelDir`) |
| `files.qwen3TtsCoreml`    | string     | —          | Qwen3-TTS, macOS / iOS: compiled Core ML code predictor (`.mlmodelc`); never discovered from `modelDir`; needs an `@qvac/fabric` built with `MTMD_QWEN3TTS_COREML=ON` |
| `files.lavasrEnhancer`    | string     | —          | LavaSR enhancer GGUF — supplying it turns on 48 kHz enhancement |
| `files.lavasrDenoiser`    | string     | —          | LavaSR denoiser GGUF — supplying it turns on denoising (batch only) |
| `engine`                  | string     | auto       | Force `'chatterbox'`, `'supertonic'`, `'cosyvoice3'`, `'parler'`, `'audio8'`, `'moss'`, `'moss-sfx'`, `'moss-speech'`, `'pocket'` or `'qwen3-tts'` (`TTSGgml.ENGINE_CHATTERBOX` / `ENGINE_SUPERTONIC` / `ENGINE_COSYVOICE3` / `ENGINE_PARLER` / `ENGINE_AUDIO8` / `ENGINE_MOSS` / `ENGINE_MOSS_SFX` / `ENGINE_MOSS_SPEECH` / `ENGINE_POCKET` / `ENGINE_QWEN3_TTS`); auto-detected from the GGUFs present otherwise |
| `referenceAudio`          | string     | —          | Wav to clone (Chatterbox: mono, ≥ 5 s; CosyVoice3: 0.5-30 s, multichannel downmixed to mono, needs the s3tok + campplus GGUFs; Audio8: also needs `referenceText`; MOSS: needs `files.mossCodecEncoder`; Qwen3-TTS: Base checkpoints, excludes `voice`).  Audio8 and Qwen3-TTS accept it per call too |
| `referenceText`           | string     | —          | Audio8 / Qwen3-TTS: what `referenceAudio` says, verbatim.  Audio8 requires it whenever a reference is set; Qwen3-TTS uses it for transcript-conditioned cloning; accepted per call |
| `dialogueReferences`      | string[]   | —          | MOSS-only: one 24 kHz recording per speaker (`[S1]`, `[S2]`, ...) for dialogue synthesis; the text must open with each recording's transcript under its tag; needs `files.mossCodecEncoder`, excludes `referenceAudio`, fixed per instance |
| `durationTokens`          | number     | `0`        | MOSS-only: target length in codec frames (12.5 per second); `0` keeps the length free; reloadable |
| `voiceDir`                | string     | —          | Pre-baked voice profile |
| `seed`                    | number     | 42         | RNG seed (CFM noise + sampling); MOSS and Qwen3-TTS default to their engines' 1234, MOSS-SoundEffect and MOSS-Speech to 0, so an unseeded prompt gives the same clip or reply every call |
| `nGpuLayers`              | number     | 0          | Layers offloaded to GPU (mirrors `useGPU`; pass `99` to offload all) |
| `nCtx`                    | number     | 4096       | Chatterbox T3 context limit for the prompt plus generated speech tokens (25 tokens ≈ 1 s of audio). The KV cache is allocated up front at this length, so the 4096-token default directly bounds memory. Pass `0` to use the GGUF metadata value. Qwen3-TTS: talker context, an integer `>= 1` (engine default 1024) |
| `kvCacheType`             | string     | `f16`      | T3 KV-cache dtype: `f32` \| `f16` \| `q8_0`.  `f16` (~50% of f32) is the safe cross-backend default.  `q8_0` stores the cache at ~27% of f32 and decodes 20-30% faster on Metal, but only works on backends with a q8_0 CONT op (CPU, CUDA) — it hard-aborts the multilingual model on Metal, so it is opt-in.  Turbo greedy decoding is byte-identical across all three (upstream-validated).  Pass `f32` for bit-exact pre-quantisation behaviour |
| `threads`                 | number     | hw.concurrency capped at 4 | MOSS: engine default of 4; `0` keeps it |
| `streamChunkTokens`       | number     | 0          | **>0 enables native chunk streaming** (speech tokens per chunk; Supertonic: text tokens; MOSS: codec frames per chunk, 12.5 per second) |
| `streamFirstChunkTokens`  | number     | = streamChunkTokens | Smaller first chunk for low first-audio-out |
| `streamChunkTolerancePct` | number     | 20         | Supertonic-only: boundary-snap window for clause / space chunk boundaries, in percent of the chunk target |
| `streamMinChunkTokens`    | number     | 30         | Supertonic-only: floor on every streamed chunk's size in text tokens; shorter trailing chunks merge into the previous one |
| `streamLeftContextTokens` | number     | 0          | Chatterbox: left-context speech tokens S3Gen keeps per streamed chunk (typically 25-50), bounding per-chunk cost on long utterances; `0` = the whole emitted prefix. CosyVoice3: reserved — the pinned engine accepts but does not read it |
| `cfmSteps`                | number     | 2          | Chatterbox native-streaming CFM steps: 1 = faster (halved CFM cost) |
| `batchCfmSteps`           | number     | engine default | Chatterbox-only batch CFM steps (`0` = 2-step meanflow on Turbo, the model's full schedule on multilingual). The multilingual engine does not floor it, so values well below its schedule under-integrate |
| `nPredict`                | number     | 1000       | Chatterbox-only cap on speech tokens per synthesis (25 ≈ 1 s, so ~40 s by default). Longer single calls also need `nCtx` to fit, or use `maxSentenceChars` |
| `maxSentenceChars`        | number     | 0          | Chatterbox-only sentence auto-split: T3 + S3Gen run per segment of at most this many bytes (the reference CLI uses 180), so `nPredict` applies per segment; with [Chatterbox Core ML sidecars](chatterbox.md#core-ml-sidecars), S3Gen vocodes a segment while T3 decodes the next |
| `crossfadeMs`             | number     | 30         | Chatterbox-only raised-cosine crossfade between auto-split batch segments; native streaming stays gapless |
| `repeatPenalty`           | number     | 1.2        | Chatterbox T3 repetition penalty (`1` = off); Qwen3-TTS talker repetition penalty (`>= 1`, default 1.05) |
| `interleaveText`          | boolean    | `false`    | Qwen3-TTS-only: feed the text alongside the generated codes instead of prefilling it; reloadable |
| `maxReferenceSeconds`     | number     | 30         | Qwen3-TTS-only: seconds of `referenceAudio` the speaker encoder reads (integer `>= 1`); reloadable |
| `exaggeration` / `cfgWeight` / `minP` | number | 0.5 / 0.5 / 0 | Chatterbox multilingual only (Turbo ignores them): prosody intensity (> 0 more expressive, < 0 flatter), T3 classifier-free guidance scale (`0` = off; `cfgRate` is the separate S3Gen rate), and the min-p sampling threshold |
| `speed`                   | number     | 1.0        | Speaking-rate multiplier, bounded `[0.25, 4.0]` (`< 1` slower, `> 1` faster). Both engines |
| `voice` / `voiceName`     | string     | —          | Supertonic voice id (e.g. `'F1'`, `'M1'`); Parler template speaker name (e.g. `'Laura'`, `'Rohit'`); Qwen3-TTS CustomVoice preset speaker, also per call |
| `voiceJsonPath`           | string     | —          | Supertonic-only: external voice JSON (`{ style_ttl, style_dp }`, e.g. a cloned voice) that overrides `voice`; the engine checks the tensor sizes against the model |
| `prewarmText`             | string     | —          | Supertonic-only: text synthesized once at load so GPU pipelines compile, and a Core ML vocoder sidecar specializes, before the first `run()` (skipped on a plain CPU run); use a representative length. Wins over the `vulkanCacheDir` default pre-warm |
| `vulkanDevice`            | number     | 0          | Supertonic / CosyVoice3 Vulkan adapter, also used by their LavaSR enhancer: `0` = first, `N` = the Nth, `-1` = auto-pick by free VRAM preferring a discrete GPU. Audio8 always auto-picks |
| `flowCutPrompt`           | boolean    | `false`    | CosyVoice3-only: attention-only prompt frames in the flow — faster, with output that deviates slightly from the reference |
| `steps` / `numInferenceSteps` | number | GGUF default | Supertonic vector-estimator CFM steps (`0` = GGUF default) |
| `noiseNpyPath`            | string     | —          | Supertonic: optional fixed CFM noise `.npy` for reproducibility |
| `description` / `voiceDescription` | string | fallback caption | Parler-only: full free-text voice description (mutually exclusive with the template fields) |
| `emotion`, `pace`        | string     | —          | Cross-engine conditioning (see [Emotion & pace](#emotion-and-pace)); an unsupported value errors listing what that engine supports |
| `pitch`, `expressivity`, `noise`, `reverb`, `quality` | string | — | Parler-only template fields (see [Parler descriptions](parler.md#descriptions-and-emotions)); invalid values error listing the valid set |
| `temperature` / `topK` / `topP` | number | engine defaults | Parler, Audio8, Qwen3-TTS and Chatterbox sampling knobs (omit for the engine's own defaults — Parler temp 1.0 / top-k 50, Audio8 temp 0.7 / top-k 50 / top-p 0.9, Qwen3-TTS temp 0.9 / top-k 50 / top-p 1.0, Chatterbox temp 0.8 / top-k 1000 / top-p 0.95 where temp `0` is greedy and top-k `0` disables the cutoff; `topP` in `(0, 1]`) |
| `maxFrames`               | number     | engine max | Parler, Audio8 and Qwen3-TTS generation cap in frames (Parler ~86/s of audio, Audio8 ~21.5/s, Qwen3-TTS 12.5/s with a default of 512); `0` = model default, Parler rejects 1–9 |
| `greedy`                  | boolean    | `false`    | Audio8 / CosyVoice3: take the argmax instead of sampling; Audio8 ignores `temperature` / `topK` / `topP` |
| `minNewTokens`            | number     | GGUF default | Parler-only minimum tokens before EOS (`-1` = model default) |
| `normalizeNumbers`        | boolean    | `true`     | Parler-only: expand digits before tokenization (English words; script-native digits on indic) — parler voices raw digits badly |
| `instruct`                | object \| string | —    | Qwen3-TTS: a string, the style instruction of a 1.7B CustomVoice checkpoint or the voice description a VoiceDesign checkpoint requires; reloadable and accepted per call. CosyVoice3: instruction controls (`dialect` / `volume` / `style`, resolved by precedence in that order) or a raw instruction string; an unknown key or invalid value throws, and it counts toward the one-instruction rule (see [CosyVoice3 instruct](cosyvoice3.md#instruct)). Also accepted per call, where it replaces the configured conditioning like a per-call `emotion` / `pace` |
| `promptText`              | string     | —          | CosyVoice3-only: verbatim transcript of `referenceAudio` — set for zero-shot cloning, omit for cross-lingual; without a reference it overrides the baked voice's transcript |
| `mecabDictDir`            | string     | —          | Chatterbox MTL Japanese (`ja`): compiled MeCab/IPAdic dictionary directory |
| `cangjieTsvPath`          | string     | —          | Chatterbox MTL Chinese (`zh`): `Cangjie5_TC` TSV path |
| `backendsDir`             | string     | fabric's own | Deprecated and ignored; native backend discovery is automatic. |
| `openclCacheDir`          | string     | unset      | Android-only: directory where the OpenCL backend persists its compiled program-binary cache.  Setting it across runs avoids re-JITing the kernels on every fresh process |
| `vulkanCacheDir`          | string     | unset      | Supertonic + `useGPU: true` only: writable directory where the Vulkan backend persists its compiled pipeline cache (`GGML_VK_PIPELINE_CACHE_DIR`).  Moves the one-time first-dispatch pipeline-compile cost (seconds on Mali) off the first `run()` — paid once per install instead of once per process — and enables a load-time pre-warm.  Fully opt-in: unset -> no cross-process cache, no pre-warm, behaviour unchanged |
| `config.language`         | string     | `"en"`     | Chatterbox MTL accepts `es/fr/de/pt/it/zh/ja/ko/...`; turbo & Supertonic are English; MOSS takes it as a prompt hint (`en`, `zh`, ...); Qwen3-TTS takes `auto` (its default) or `zh/en/de/it/pt/es/ja/ko/fr/ru` |
| `config.backend` | string | unset | Native backend selector or exact registered device name; see [Backends](gpu-and-backends.md#backend-selection) |
| `config.useGPU`           | boolean    | `false`    | Set to `true` to route through Metal / CUDA / Vulkan / OpenCL if available. Honored for Chatterbox/Supertonic on GPU-capable hosts (including Android, per `tts-cpp`'s per-vendor allowlist); Parler is validated on Apple/Metal, linux CUDA, and Android/ARM Mali Vulkan; CosyVoice3 and Audio8 offload on Apple/Metal, desktop linux CUDA/Vulkan, Windows Vulkan, and Android OpenCL/Adreno; MOSS, MOSS-SoundEffect and MOSS-Speech GPU offload is validated on Apple/Metal. Unsupported backends fall back to CPU. See [Backends & GPU acceleration](gpu-and-backends.md#gpu-acceleration) |
| `config.outputSampleRate` | number     | — (engine-native) | Resample the output to this rate (8000–192000 Hz). Omit to keep the engine-native rate (Chatterbox 24 kHz, Supertonic / Parler / Audio8 44.1 kHz, CosyVoice3 24 kHz, MOSS 24 kHz, MOSS-SoundEffect 48 kHz, MOSS-Speech 24 kHz, Qwen3-TTS 24 kHz, enhancer 48 kHz). Parler native chunk streaming accepts a non-native rate only with the enhancer active; MOSS, MOSS-SoundEffect, MOSS-Speech and Qwen3-TTS accept only their native rate |
| `opts.stats`              | boolean    | `false`    | Populate `response.stats` with RTF, `backendDevice` (0=CPU, 1=GPU), `backendId` (0=CPU, 1=Metal, 2=CUDA, 3=Vulkan, 4=OpenCL, 5=WebGPU, 99=other), `enhancerBackendDevice` / `enhancerBackendId` and `denoiserBackendDevice` / `denoiserBackendId` (`-1` when that LavaSR stage is off; device `2` and id `99` for Core ML-managed placement), and the engine's own stage stats: Chatterbox `t3Ms` / `s3genMs` / `t3Tokens`; CosyVoice3 per-stage ms (`lmPrefillMs` … `hiftDecodeMs`, `stageTotalMs`) and work counters (`speechTokens`, `decodeSteps`, …); Audio8 per-stage ms (`prefillMs`, `fastDecodeMs`, `codecSynthMs`, …, `stageTotalMs`) |
| `exclusiveRun`            | boolean    | `false`    | **Top-level** option (not under `opts`): run one request at a time. Every synthesis entry point (batch and streaming `run()`, `runStream()`, `runStreaming()` and `warmUp()`) takes the same slot in call order, and holds it until its response settles and its native job has reported back. Without it, a new request replaces the active response |

## Emotion and pace

`emotion` and `pace` mean the same thing on every engine that supports them,
and they are set the same way: the constructor and `reload()` everywhere, plus
per call on the engines that can change them per call.  The vocabulary is owned
by tts-cpp (`include/tts-cpp/voice_controls.h`) and mirrored here; each engine
declares the subset it supports, and an unsupported value throws naming that
engine's set.  `TTSGgml.getVoiceControls()` returns tts-cpp's vocabulary and
each engine's subset straight from the native library, without loading a model
(`{ emotions, paces, engines: { parler: { emotions, paces }, … } }`).

| engine | `emotion` | `pace` | per call | exact rate knob |
|---|---|---|---|---|
| Parler | all 12 | slow / moderate / fast | yes | — |
| CosyVoice3 | anger, happy, neutral, sad | slow / moderate / fast | yes | — |
| Supertonic | not supported | slow / moderate / fast | no | `speed` |
| Chatterbox | not supported | not supported | — | `speed` |
| Audio8 | not supported | not supported | — | — |
| MOSS | not supported | not supported | — | — |
| MOSS-SoundEffect | not supported | not supported | — | — |
| MOSS-Speech | not supported | not supported | — | — |

The 12 canonical emotions (case-insensitive): `command`, `anger`, `narration`,
`conversation`, `disgust`, `fear`, `happy`, `neutral`, `proper noun`, `news`,
`sad`, `surprise`.  Note `anger`, not `angry`.

```js
// identical on both emotion-capable families
const model = new TTSGgml({ files, emotion: 'happy', pace: 'slow' })
await model.load()
await model.reload({ emotion: 'sad' })          // reload
await model.run({ input: text, emotion: 'sad' }) // per call
model.runStream(text, { emotion: 'news' })       // per stream
```

`speed` is a separate, unchanged knob: an exact rate multiplier on Chatterbox
and Supertonic.  `pace` is the 3-step enum; on Supertonic the two are mutually
exclusive and setting both throws.

Two per-engine properties worth knowing:

- **CosyVoice3** is trained on one instruction per synthesis, so engaging two
  controls throws rather than silently picking a winner.  Only `pace: 'moderate'`
  engages nothing, taking the plain zero-shot path -- that path keeps the prompt
  speech tokens, where an instruction would drop them.  Every emotion, `neutral`
  included, carries its own trained instruction, so it does count as the one
  instruction and conflicts with `slow` / `fast`.
- **Supertonic** maps the step onto its duration multiplier relative to the
  GGUF's own `default_speed`, so `pace: 'moderate'` is bit-identical to setting
  nothing.  It conditions the engine when the engine is built, so its `pace`
  belongs in the constructor or `reload({ pace })`; passing one to `run()` /
  `runStream()` throws rather than being silently ignored.

## Native engine controls

These options are available at construction and through `reload()`. Leaving
them unset retains the native engine defaults.

| Engine | Options | Meaning |
| --- | --- | --- |
| MOSS / TTSD | `nCtx`, `maxNewTokens` | Context and generation budgets; positive integers. Duration validation uses the configured token budget, reserving the native 33 delay/EOS rows. |
| MOSS / TTSD | `textTemperature`, `textTopP`, `textTopK` | Text-channel sampling. |
| MOSS / TTSD | `audioTemperature`, `audioTopP`, `audioTopK`, `audioRepetitionPenalty` | Independent audio-channel sampling. |
| Parler | `coremlDecoder` | Explicit decoder-LM Core ML opt-in. The separate DAC sidecar follows the shared Core ML options below. |
| Parler | `coremlStrict` | Optional strict/fallback selection, an alias of `coremlUse: 'require'`. Omission preserves native/environment policy. |
| All but Pocket, MOSS and Qwen3-TTS | `coreml`, `coremlCache`, `coremlUse`, `coremlGenerate`, `coremlWait`, `coremlComputeUnits`, `coremlPrewarm`, `coremlStrictWaitMs`, `coremlMemoryBudgetBytes` | Core ML switch, cache directory and runtime options. `coremlComputeUnits` (`all`, `cpu_and_ane`, `cpu_and_gpu`, `cpu_only`) also sets Parler's decoder sidecar. See [Core ML options, status and labels](gpu-and-backends.md#core-ml-options-status-and-labels). |
| Supertonic | `precision` | `auto`, `f32`, `f16`, `q8_0`. |
| Supertonic | `f16Attn`, `f16Weights`, `kvAttnType` | Native attention/weight precision overrides; `-1` leaves automatic selection. |
| Supertonic | `f16WeightsDenyList` | Tensor-name patterns retained at their original precision. |
| Supertonic | `vulkanEnvOverrides` | String-valued Vulkan environment overrides passed to the engine. Explicit entries take precedence over the `vulkanCacheDir` convenience setting. |
| Supertonic | `voiceStyleTtl`, `voiceStyleDp` | Paired flattened `number[]` or `Float32Array` voice tensors; the engine validates model-specific sizes. They take precedence over JSON and baked voices. |
| Qwen3-TTS | `coremlStrict` | With `files.qwen3TtsCoreml`, a Core ML code predictor failure stops synthesis instead of falling back to ggml. |
| CosyVoice3 | `greedy`, `forceSpeechTokens` | Greedy LM decoding or an explicit integer speech-token trajectory for replay. An empty trajectory restores generation. |

After loading Supertonic, `await model.warmUp(text)` invokes the engine's
warm-up directly, completes without returning PCM, and leaves the loaded
instance available for normal synthesis. It shares the instance's exclusive
execution queue. Other engines reject the method.

CosyVoice3 responses expose owned `speechTokenIds` arrays. Batch output
includes them with PCM; native streaming delivers them on a final
`isLast: true` empty-PCM chunk. Retain those IDs and pass them to
`reload({ forceSpeechTokens: ids })` to replay the trajectory. The existing
numeric `response.stats.speechTokens` remains a count.

[`examples/fabric-controls.js`](../examples/fabric-controls.js) accepts a JSON
constructor configuration through `QVAC_TTS_OPTIONS`, optional preflight
through `QVAC_TTS_FIT`, and `QVAC_TTS_WARM_UP=1` for Supertonic. For example:

```bash
QVAC_TTS_OPTIONS='{"engine":"pocket","files":{"modelDir":"/models/pocket"},"config":{"useGPU":true}}' \
  npm run example:fabric-controls -- "Speech runs on the selected backend." pocket.wav
```

The example saves a WAV and prints stats. For CosyVoice3 it also saves
`<output>.tokens.json` containing the returned speech token IDs.
