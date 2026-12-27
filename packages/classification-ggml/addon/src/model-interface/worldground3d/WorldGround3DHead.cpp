#include "WorldGround3DHead.hpp"

#include <filesystem>
#include <fstream>
#include <optional>
#include <system_error>
#include <vector>

#include <ggml-alloc.h>
#include <ggml.h>
#include <gguf.h>
#include <inference-addon-cpp/Errors.hpp>

#include "model-interface/GgmlBackend.hpp"

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

[[noreturn]] void fail(const std::string& detail) {
  throw StatusError(
      InvalidArgument, std::string(MODEL_NAME) + " head GGUF: " + detail);
}

} // namespace

struct HeadFile::Impl {
  std::string path;
  std::unique_ptr<gguf_context, decltype(&gguf_free)> gguf{nullptr, gguf_free};
  std::unique_ptr<ggml_context, decltype(&ggml_free)> tensors{
      nullptr, ggml_free};
};

HeadFile::HeadFile(std::string path) : impl_(std::make_unique<Impl>()) {
  impl_->path = std::move(path);
  std::error_code error;
  const auto fileSize = std::filesystem::file_size(impl_->path, error);
  if (error)
    fail("could not open " + impl_->path);
  if (fileSize == 0 || fileSize > MAX_HEAD_BYTES)
    fail("unsupported file size");

  ggml_context* tensors = nullptr;
  impl_->gguf.reset(gguf_init_from_file(impl_->path.c_str(), {true, &tensors}));
  impl_->tensors.reset(tensors);
  if (!impl_->gguf || !impl_->tensors)
    fail("could not read the metadata of " + impl_->path);

  config_ = readHeadConfig(impl_->gguf.get(), impl_->tensors.get());

  const size_t dataOffset = gguf_get_data_offset(impl_->gguf.get());
  if (dataOffset > fileSize)
    fail("invalid data offset");
  // Every tensor, used or not: a file cut short is not a WorldGround3D head.
  const uint64_t dataSize = fileSize - dataOffset;
  const int64_t count = gguf_get_n_tensors(impl_->gguf.get());
  for (int64_t id = 0; id < count; ++id) {
    const char* name = gguf_get_tensor_name(impl_->gguf.get(), id);
    const uint64_t offset = gguf_get_tensor_offset(impl_->gguf.get(), id);
    const uint64_t bytes =
        ggml_nbytes(ggml_get_tensor(impl_->tensors.get(), name));
    if (offset > dataSize || bytes > dataSize - offset)
      fail(std::string(name) + " exceeds the file");
  }
}

HeadFile::~HeadFile() = default;

struct HeadWeights::Impl {
  std::unique_ptr<ggml_context, decltype(&ggml_free)> weights{
      nullptr, ggml_free};
  std::unique_ptr<ggml_backend_buffer, decltype(&ggml_backend_buffer_free)>
      buffer{nullptr, ggml_backend_buffer_free};
  // Measure-only weights: the stand-in buffers and the bytes a load takes.
  EmptyWeightBuffers emptyBuffers;
  std::optional<uint64_t> measuredBytes;
  size_t largest = 0;

  // Declares the used head tensors; returns the largest one's size.
  size_t declare(const HeadFile::Impl& source, const HeadConfig& config) {
    const auto tensors = headTensors(config);
    weights.reset(
        ggml_init({tensors.size() * ggml_tensor_overhead(), nullptr, true}));
    if (!weights)
      throw StatusError(
          InternalError,
          std::string("Could not allocate ") + MODEL_NAME + " head metadata");
    size_t largest = 0;
    for (const HeadTensor& want : tensors) {
      const auto* from =
          ggml_get_tensor(source.tensors.get(), want.name.c_str());
      auto* tensor = ggml_dup_tensor(weights.get(), from);
      ggml_set_name(tensor, want.name.c_str());
      largest = std::max(largest, ggml_nbytes(tensor));
    }
    return largest;
  }
};

HeadWeights::HeadWeights(
    const HeadFile& file, ggml_backend_t backend, MeasureOnly /*unused*/)
    : impl_(std::make_unique<Impl>()) {
  impl_->largest = impl_->declare(*file.impl_, file.config());
  impl_->measuredBytes = ctxBufferBytes(impl_->weights.get(), backend);
  impl_->emptyBuffers =
      placeOnEmptyWeightBuffers(impl_->weights.get(), backend);
}

HeadWeights::HeadWeights(const HeadFile& file, ggml_backend_t backend)
    : impl_(std::make_unique<Impl>()) {
  const auto& source = *file.impl_;
  const auto tensors = headTensors(file.config());
  const size_t largest = impl_->declare(source, file.config());
  impl_->largest = largest;
  impl_->buffer.reset(
      ggml_backend_alloc_ctx_tensors(impl_->weights.get(), backend));
  if (!impl_->buffer)
    throw StatusError(
        InternalError,
        std::string("Could not allocate ") + MODEL_NAME + " head weights");
  ggml_backend_buffer_set_usage(
      impl_->buffer.get(), GGML_BACKEND_BUFFER_USAGE_WEIGHTS);

  std::ifstream stream(source.path, std::ios::binary);
  const size_t dataOffset = gguf_get_data_offset(source.gguf.get());
  std::vector<char> bytes(largest);
  for (const HeadTensor& want : tensors) {
    auto* tensor = ggml_get_tensor(impl_->weights.get(), want.name.c_str());
    const int64_t id = gguf_find_tensor(source.gguf.get(), want.name.c_str());
    const size_t size = ggml_nbytes(tensor);
    stream.seekg(
        static_cast<std::streamoff>(
            dataOffset + gguf_get_tensor_offset(source.gguf.get(), id)));
    if (!stream.read(bytes.data(), static_cast<std::streamsize>(size)))
      fail("could not read " + want.name);
    ggml_backend_tensor_set(tensor, bytes.data(), 0, size);
  }
}

HeadWeights::~HeadWeights() = default;

ggml_tensor* HeadWeights::get(const std::string& name) const {
  auto* tensor = ggml_get_tensor(impl_->weights.get(), name.c_str());
  if (!tensor)
    throw StatusError(
        InternalError, std::string(MODEL_NAME) + " head has no " + name);
  return tensor;
}

ggml_context* HeadWeights::context() const { return impl_->weights.get(); }

uint64_t HeadWeights::largestTensorBytes() const { return impl_->largest; }

uint64_t HeadWeights::bytes() const {
  if (impl_->measuredBytes)
    return *impl_->measuredBytes;
  return allocatedCtxBytes(impl_->weights.get());
}

} // namespace classification_ggml::worldground3d
