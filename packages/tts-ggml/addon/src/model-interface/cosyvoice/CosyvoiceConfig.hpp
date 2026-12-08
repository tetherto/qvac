#pragma once

#include <optional>
#include <string>
#include <vector>

#include <tts-cpp/coreml_options.h>
#include <tts-cpp/lavasr/coreml.h>

namespace qvac::ttsggml::cosyvoice {

// Native output sample rate (Hz) of CosyVoice3's CausalHiFT vocoder. Shared so
// the model and AddonJs can't disagree on the native rate.
// NOLINTNEXTLINE(readability-identifier-naming)
inline constexpr int kCosyvoiceNativeSampleRate = 24000;

/**
 * Configuration for the CosyVoice3 engine wrapping tts-cpp's CosyVoice3
 * implementation.
 *
 * Maps 1:1 into `tts_cpp::cosyvoice::EngineOptions` via
 * {@link CosyvoiceModel::load} and drives the real CosyVoice3 engine end to
 * end: Qwen2.5 LM (text -> speech tokens) -> DiT conditional-flow-matching
 * (tokens -> mel) -> CausalHiFT vocoder (mel -> 24 kHz PCM), on CPU or, when
 * nGpuLayers/useGpu request it, tts-cpp's GPU path (Metal on Apple, Vulkan on
 * desktop Linux/Windows, OpenCL/Adreno on Android). Some fields
 * below are plumbed for API stability but are not yet acted on by the engine;
 * those are flagged "reserved / not yet effective" individually.
 */
struct CosyvoiceConfig {
  /**
   * Directory holding the standard CosyVoice3 GGUFs
   * (cosyvoice3-{llm,flow,hift}-*.gguf) plus voice.gguf, vocab.json and
   * merges.txt. Either set this, or set the per-component paths below (explicit
   * paths win).
   */
  std::string modelDir;

  std::string llmModelPath;   // Qwen2.5 LM (text -> speech tokens)
  std::string flowModelPath;  // DiT conditional-flow-matching (tokens -> mel)
  std::string hiftModelPath;  // CausalHiFT vocoder (mel -> 24 kHz PCM)
  // Voice-cloning add-on GGUFs, needed only with referenceAudio (discovered
  // under modelDir as cosyvoice3-s3tok*.gguf / cosyvoice3-campplus*.gguf
  // when unset).
  std::string s3tokModelPath;    // speech_tokenizer_v3 speech tokenizer
  std::string campplusModelPath; // CAM++ speaker encoder
  // Qwen2 byte-level BPE text frontend and the baked default-voice GGUF,
  // forwarded to EngineOptions::vocab_path / merges_path / voice_gguf_path.
  // Empty resolves vocab.json / merges.txt / voice.gguf under modelDir;
  // voiceModelPath is how a different baked voice is selected.
  std::string vocabPath;
  std::string mergesPath;
  std::string voiceModelPath;

  /**
   * Zero-shot / cross-lingual voice cloning. referenceAudio: recording of
   * the target speaker (0.5-30 s hard limits; multichannel input is
   * downmixed to mono); the engine tokenizes it, extracts the speaker
   * embedding and prompt mel at load, replacing the baked voice, and THROWS
   * when the cloning GGUFs are missing or the audio is unusable (no silent
   * fallback). promptText selects the mode: the verbatim transcript =
   * zero-shot, empty = cross-lingual (timbre only). Without referenceAudio,
   * promptText still overrides the baked voice's transcript metadata. Each
   * engine construction re-bakes whatever reference it is given, so a JS
   * reload repeats the same bake rather than switching voices.
   */
  std::string referenceAudio;
  std::string promptText;
  /**
   * A voice baked into voices.gguf (reference audio wins when both set).
   * RESERVED / not yet effective — named-voice selection is not yet wired in
   * the engine. Plumbed for API stability.
   */
  std::string voice;

  /**
   * Canonical cross-engine conditioning (see tts-cpp/voice_controls.h). The
   * engine maps these to the trained instructions; only "moderate" engages
   * nothing, taking the zero-shot path.
   */
  std::string emotion;
  std::string pace;

  /**
   * Raw instruction for the controls with no canonical vocabulary yet (dialect
   * / volume / style). The JS layer renders a structured `instruct` (e.g.
   * { dialect: 'cantonese' }) into the trained sentence ("请用广东话表达。")
   * before it reaches here. CosyVoice3 takes one instruction per synthesis, so
   * engaging this alongside emotion/pace throws.
   */
  std::string instruct;

  /**
   * Language hint for the multilingual text frontend. RESERVED / not yet
   * effective — the text-normalization frontend is not yet integrated, so this
   * is accepted but not acted on. Plumbed for API stability.
   */
  std::string language = "en";

  std::optional<int> seed;
  std::optional<bool> greedy;
  std::vector<int> forceSpeechTokens;
  /** std::thread::hardware_concurrency() override. */
  std::optional<int> threads;
  /**
   * Layers to move to the GPU backend. 0 keeps CPU; >0 selects tts-cpp's GPU
   * path — Metal on Apple, Vulkan on desktop Linux/Windows, OpenCL/Adreno on
   * Android — falling back to CPU where no allowlisted GPU device is usable.
   * Forwarded to EngineOptions::n_gpu_layers.
   */
  std::optional<int> nGpuLayers;
  /**
   * Tri-state GPU intent (mirrors ChatterboxConfig::useGpu). true offloads all
   * layers, false pins CPU; the engine honors it on the Metal, desktop
   * Vulkan, and OpenCL/Adreno GPU paths and falls back to CPU otherwise.
   * Conflicts with
   * nGpuLayers (true + 0, or false + !=0) are rejected by
   * CosyvoiceModel::validateConfig.
   */
  std::optional<bool> useGpu;
  /**
   * Vulkan adapter index, forwarded to EngineOptions::vulkan_device and to the
   * LavaSR enhancer: 0 (engine default) = first adapter, N = the Nth, -1 =
   * auto-pick by free VRAM preferring a discrete adapter. Only consulted when
   * the backend selection lands on Vulkan.
   */
  std::optional<int> vulkanDevice;
  /**
   * Treat the baked-voice prompt frames as attention-only conditioning in the
   * flow DiT (EngineOptions::flow_cut_prompt): a faster flow with output that
   * deviates slightly from the reference. Unset keeps the engine default (off).
   */
  std::optional<bool> flowCutPrompt;
  /**
   * Desired output sample rate in Hz (8000–192000), or unset/0 to keep the
   * engine's native 24 kHz. When the LavaSR enhancer is active the enhancer
   * emits 48 kHz and the addon resamples to this value afterwards (batch), or
   * folds it into the seam-free streaming window (native chunk streaming).
   */
  std::optional<int> outputSampleRate;
  /**
   * Flow-matching Euler steps. RESERVED / not yet effective — the engine runs
   * a fixed 10-step schedule and currently ignores this value. Plumbed for API
   * stability.
   */
  std::optional<int> cfmSteps;

  /**
   * Streaming controls. When `streamChunkTokens > 0` and the job passes a chunk
   * callback, the engine emits PCM progressively in per-chunk hops. NOTE: the
   * engine currently computes the full audio and then slices it into chunks, so
   * chunks are emitted progressively but first-audio latency is NOT yet reduced
   * (true token2wav low-latency streaming is reserved in tts-cpp). 0 = batch
   * synthesis.
   */
  std::optional<int> streamChunkTokens;
  /** Smaller first chunk for low first-audio latency. 0 = same as
   * streamChunkTokens. */
  std::optional<int> streamFirstChunkTokens;
  /**
   * Left context intended to bound per-chunk cost. RESERVED / not yet effective
   * — the pinned tts-cpp engine accepts but does not read
   * stream_left_context_tokens; plumbed for API stability.
   */
  std::optional<int> streamLeftContextTokens;

  /** Forwarded to `tts_cpp::cosyvoice::EngineOptions::backends_dir`. */
  std::string backend;
  std::string backendsDir;

  /**
   * Forwarded to `tts_cpp::cosyvoice::EngineOptions::opencl_cache_dir`: a
   * writable directory for ggml-opencl's compiled program-binary cache. Only
   * consumed on the Android OpenCL/Adreno GPU path (nGpuLayers/useGpu > 0);
   * empty leaves ggml's default. Dropping it makes every process recompile the
   * OpenCL kernels from scratch.
   */
  std::string openclCacheDir;

  // Bandwidth-extends the native 24 kHz output to 48 kHz, on both the batch
  // path and native chunk streaming. Empty disables enhancement.
  std::string enhancerGgufPath;
  tts_cpp::lavasr::CoreMLOptions enhancerCoreml;

  // Denoises the synthesized PCM before the enhancer, rate-preserving. Empty
  // disables it. Batch-only: tts-cpp exposes a one-shot denoise(), so
  // CosyvoiceModel::validateConfig rejects it with native chunk streaming.
  std::string denoiserGgufPath;
  tts_cpp::lavasr::CoreMLOptions denoiserCoreml;

  // Core ML runtime options (tts-cpp/coreml_options.h) from the JS `coreml`
  // object. Engines whose pinned tts-cpp version has no `coreml` option keep
  // their current behaviour (CoremlSupport.hpp).
  tts_cpp::CoremlOptions coreml;
};

} // namespace qvac::ttsggml::cosyvoice
