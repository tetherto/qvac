#pragma once

#include <string>

namespace qvac::asrggml::cohere {

struct CohereTranscribeConfig {
  /** Decoder GGUF (libllama). */
  std::string modelPath;
  /** The decoder's matching audio encoder GGUF (libmtmd). */
  std::string encoderPath;
  int maxThreads = 0;
  bool useGPU = false;
  std::string backend = "auto";
};

struct CohereTranscribeRequest {
  /** "auto" or one of the languages the model was trained on. */
  std::string language = "auto";
  /** Leave out fillers and repeated words instead of keeping them. */
  bool clean = false;
};

} // namespace qvac::asrggml::cohere
