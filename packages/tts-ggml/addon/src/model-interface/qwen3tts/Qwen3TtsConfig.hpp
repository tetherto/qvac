#pragma once

#include <optional>
#include <string>

namespace qvac::ttsggml::qwen3tts {

inline constexpr int QWEN3_TTS_NATIVE_SAMPLE_RATE = 24000;

/**
 * Whose voice a synthesis uses and how it is delivered. The configuration
 * holds the defaults; a call may override them (see Qwen3TtsModel::mergeVoice).
 * Which fields a checkpoint accepts depends on its variant:
 *   - Base: referenceAudio (speaker-embedding cloning), plus referenceText for
 *     transcript-conditioned cloning;
 *   - CustomVoice: voice (a preset speaker), and on 1.7B a style instruct;
 *   - VoiceDesign: instruct (a natural-language voice description), required.
 */
struct Qwen3TtsVoice {
  std::string voice;
  std::string instruct;
  std::string referenceAudio;
  std::string referenceText;
};

struct Qwen3TtsConfig {
  /** Talker GGUF (libllama). */
  std::string modelPath;
  /** The talker's matching projector GGUF (libmtmd): codec, speaker encoder. */
  std::string codecPath;
  /**
   * Compiled Core ML code predictor (.mlmodelc) exported from codecPath.
   * Apple only; the talker and waveform decoder stay on GGML.
   */
  std::string coremlModelPath;
  /** Fail instead of falling back to GGML when the Core ML predictor fails. */
  std::optional<bool> coremlStrict;
  Qwen3TtsVoice voice;
  /** "auto" (engine default) or one of the ten supported languages. */
  std::string language;
  /** Condition the talker on successive text tokens while it generates. */
  std::optional<bool> interleaveText;
  /** Generation cap in 80 ms codec frames; 0 = engine default (512). */
  std::optional<int> maxFrames;
  /** Longest reference recording accepted, in seconds (engine default 30). */
  std::optional<int> maxReferenceSeconds;
  std::optional<int> seed;
  /** 0 = greedy. */
  std::optional<float> temperature;
  std::optional<int> topK;
  std::optional<float> topP;
  std::optional<float> repeatPenalty;
  std::optional<int> threads;
  /** Talker context in tokens (engine default 1024). */
  std::optional<int> nCtx;
  /** The engine emits 24 kHz only: unset, 0 or 24000. */
  std::optional<int> outputSampleRate;
  /** GPU offload: nGpuLayers wins (0 = CPU); otherwise useGpu. */
  std::optional<int> nGpuLayers;
  std::optional<bool> useGpu;
  /** GGML device name, for example MTL0, CUDA0 or Vulkan0; "cpu" forces CPU. */
  std::string backend;
  std::string backendsDir;
};

} // namespace qvac::ttsggml::qwen3tts
