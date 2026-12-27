#pragma once

#include <cstdint>
#include <memory>
#include <string>

#include <ggml-backend.h>

#include "WorldGround3DConfig.hpp"

namespace classification_ggml::worldground3d {

// A head GGUF whose metadata, tensor layout and file bounds are checked. No
// tensor data is read.
class HeadFile {
public:
  explicit HeadFile(std::string path);
  ~HeadFile();
  HeadFile(const HeadFile&) = delete;
  HeadFile& operator=(const HeadFile&) = delete;

  [[nodiscard]] const HeadConfig& config() const { return config_; }

private:
  friend class HeadWeights;
  struct Impl;
  std::unique_ptr<Impl> impl_;
  HeadConfig config_;
};

// The head tensors the addon uses, in one weight buffer on a backend. The
// surface head stays on disk.
class HeadWeights {
public:
  // Selects the constructor that reads no tensor data.
  struct MeasureOnly {};

  HeadWeights(const HeadFile& file, ggml_backend_t backend);
  // The same tensors on empty buffers laid out as the load lays them out, so
  // graphs over them can be sized; they must not be read or computed.
  HeadWeights(const HeadFile& file, ggml_backend_t backend, MeasureOnly);
  ~HeadWeights();
  HeadWeights(const HeadWeights&) = delete;
  HeadWeights& operator=(const HeadWeights&) = delete;

  // The tensor named as in headTensors(); throws if the head has none.
  [[nodiscard]] ggml_tensor* get(const std::string& name) const;
  [[nodiscard]] ggml_context* context() const;
  // Bytes of the weight buffer, or of the one a load would allocate.
  [[nodiscard]] uint64_t bytes() const;
  // The largest tensor, the host buffer a load reads each tensor through.
  [[nodiscard]] uint64_t largestTensorBytes() const;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace classification_ggml::worldground3d
