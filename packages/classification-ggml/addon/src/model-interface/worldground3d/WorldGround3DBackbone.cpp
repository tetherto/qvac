#include "WorldGround3DBackbone.hpp"

#include <array>
#include <cstring>
#include <exception>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string_view>

#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>
#include <llama/common/fit.h>
#include <llama/mtmd/mtmd-helper.h>
#include <llama/mtmd/mtmd.h>

#include "WorldGround3DQuery.hpp"

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

// Offload every text layer to the device.
constexpr int32_t ALL_LAYERS = 999;
// Tile mode 2 keeps the canvas one image; 0 is batched, not the default.
constexpr int IMAGE_TILES_DISABLED = 2;
// While a call can be cancelled, the vision encoder's graph is cut after
// each block's output, the residual sum mtmd names layer_out-<block>, so the
// cancel is polled between blocks. The next node is the following block's
// layer norm, which no backend fuses with the sum, so the cuts leave every
// result as it was. Should mtmd rename the node, nothing is cut and a cancel
// lands once the encoder is done.
constexpr std::string_view VISION_BLOCK_OUTPUT = "layer_out-";

void initializeLlama() {
  // llama_backend_init only sets up timers and quantization tables; it is
  // safe next to other addons that call it, and never undone here.
  static std::once_flag once;
  std::call_once(once, [] { llama_backend_init(); });
}

bool isCpu(ggml_backend_dev_t device) {
  return ggml_backend_dev_type(device) == GGML_BACKEND_DEVICE_TYPE_CPU;
}

// The device list llama takes: the device and a terminator, or only the
// terminator, which keeps llama off every GPU, for the CPU.
std::array<ggml_backend_dev_t, 2> textDevices(ggml_backend_dev_t device) {
  return {isCpu(device) ? nullptr : device, nullptr};
}

// `devices` must outlive the load.
llama_model_params textModelParams(
    ggml_backend_dev_t device, std::array<ggml_backend_dev_t, 2>& devices) {
  auto params = llama_model_default_params();
  params.devices = devices.data();
  params.n_gpu_layers = isCpu(device) ? 0 : ALL_LAYERS;
  params.split_mode = LLAMA_SPLIT_MODE_NONE;
  return params;
}

llama_context_params textContextParams(int threads) {
  auto params = llama_context_default_params();
  params.n_ctx = CONTEXT_TOKENS;
  params.n_batch = BATCH_TOKENS;
  params.n_ubatch = MICRO_BATCH_TOKENS;
  params.n_seq_max = 1;
  params.n_threads = threads;
  params.n_threads_batch = threads;
  return params;
}

mtmd_context_params visionContextParams(
    const HeadConfig& config, ggml_backend_dev_t device, int threads) {
  auto params = mtmd_context_params_default();
  params.use_gpu = !isCpu(device);
  params.device = isCpu(device) ? nullptr : device;
  params.n_threads = threads;
  params.print_timings = false;
  // The warmup reserves the encoder's compute buffers at the canvas size and
  // settles its flash-attention choice at load, as measure() sizes them.
  params.warmup = true;
  params.image_tile_mode = IMAGE_TILES_DISABLED;
  params.image_min_tokens = static_cast<int>(config.imageTokens);
  params.image_max_tokens = static_cast<int>(config.imageTokens);
  return params;
}

[[noreturn]] void failed(const std::string& detail) {
  throw StatusError(InternalError, std::string(MODEL_NAME) + " " + detail);
}

// ggml_abort_callback over a CancelCheck.
bool abortCompute(void* data) {
  return (*static_cast<const CancelCheck*>(data))();
}

// Installs the cancel check as the context's abort callback for one call.
class AbortGuard {
public:
  AbortGuard(llama_context* context, const CancelCheck& cancelled)
      : context_(context) {
    if (cancelled)
      llama_set_abort_callback(
          context_, &abortCompute, const_cast<CancelCheck*>(&cancelled));
  }
  ~AbortGuard() { llama_set_abort_callback(context_, nullptr, nullptr); }
  AbortGuard(const AbortGuard&) = delete;
  AbortGuard& operator=(const AbortGuard&) = delete;

private:
  llama_context* context_;
};

// Appends the rows of the last decode to the per-token layer inputs.
class LayerRows {
public:
  LayerRows(llama_context* context, const HeadConfig& config, size_t tokens)
      : context_(context), config_(config),
        tokenWidth_(config.layerInpIds.size() * config.hiddenSize) {
    hidden_.reserve(tokens * tokenWidth_);
  }

  void append(size_t rows) {
    const size_t base = hidden_.size();
    hidden_.resize(base + rows * tokenWidth_);
    for (size_t layer = 0; layer < config_.layerInpIds.size(); ++layer) {
      const float* source =
          llama_get_embeddings_layer_inp(context_, config_.layerInpIds[layer]);
      if (!source)
        failed("text model returned no layer inputs");
      for (size_t row = 0; row < rows; ++row)
        std::memcpy(
            hidden_.data() + base + row * tokenWidth_ +
                layer * config_.hiddenSize,
            source + row * config_.hiddenSize,
            config_.hiddenSize * sizeof(float));
    }
  }

  [[nodiscard]] size_t rows() const { return hidden_.size() / tokenWidth_; }
  [[nodiscard]] const std::vector<float>& values() const { return hidden_; }
  void restore(const std::vector<float>& kept) {
    hidden_.assign(kept.begin(), kept.end());
  }
  std::vector<float> take() { return std::move(hidden_); }

  // mtmd_helper_post_decode_callback: exceptions must not cross the C API.
  static int32_t
  afterImageBatch(const mtmd_helper_embd_batch* batch, void* user) {
    auto* self = static_cast<LayerRows*>(user);
    try {
      self->append(static_cast<size_t>(batch->n_tokens));
      return 0;
    } catch (...) {
      self->error_ = std::current_exception();
      return 1;
    }
  }

  void rethrow() const {
    if (error_)
      std::rethrow_exception(error_);
  }

private:
  llama_context* context_;
  const HeadConfig& config_;
  size_t tokenWidth_;
  std::vector<float> hidden_;
  std::exception_ptr error_;
};

} // namespace

void throwCancelled() { throw std::runtime_error("Job cancelled"); }

void ChunksDeleter::operator()(mtmd_input_chunks* chunks) const {
  mtmd_input_chunks_free(chunks);
}

// The context state and layer inputs of one prompt up to the end of its
// image, with what they depend on: the canvas and the text before it.
struct KeptImage {
  std::vector<uint8_t> canvas;
  std::vector<llama_token> textBefore;
  std::vector<uint8_t> state;
  std::vector<float> hidden;
  uint32_t imageStart = 0;
  llama_pos next = 0;
};

struct Backbone::Impl {
  HeadConfig config;
  std::optional<KeptImage> kept;
  // The cancel check of the call in run(), for the vision encoder's eval
  // callback; null outside run() or for a call that cannot be cancelled.
  const CancelCheck* visionCancel = nullptr;

  // ggml_backend_sched_eval_callback of the vision encoder. Asked about each
  // node before the graph runs, it cuts after the block outputs; told about
  // a cut once the piece before it ran, it stops the graph if the call was
  // cancelled. Without a check it never cuts, so the graph runs whole.
  static bool visionEval(ggml_tensor* node, bool ask, void* user) {
    const auto* self = static_cast<const Impl*>(user);
    if (ask)
      return self->visionCancel != nullptr &&
             std::string_view(node->name).starts_with(VISION_BLOCK_OUTPUT);
    return self->visionCancel == nullptr || !(*self->visionCancel)();
  }
  std::unique_ptr<llama_model, decltype(&llama_model_free)> model{
      nullptr, llama_model_free};
  std::unique_ptr<llama_context, decltype(&llama_free)> context{
      nullptr, llama_free};
  std::unique_ptr<mtmd_context, decltype(&mtmd_free)> vision{
      nullptr, mtmd_free};
};

Backbone::Backbone(
    const std::string& textPath, const std::string& mmprojPath,
    const HeadConfig& config, ggml_backend_dev_t device, int threads)
    : impl_(std::make_unique<Impl>()) {
  impl_->config = config;
  initializeLlama();
  auto devices = textDevices(device);
  impl_->model.reset(llama_model_load_from_file(
      textPath.c_str(), textModelParams(device, devices)));
  if (!impl_->model)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " could not load the text model " + textPath);
  if (llama_model_n_embd(impl_->model.get()) !=
      static_cast<int32_t>(config.hiddenSize))
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " text model width does not match the head");

  impl_->context.reset(
      llama_init_from_model(impl_->model.get(), textContextParams(threads)));
  if (!impl_->context)
    throw StatusError(
        InternalError,
        std::string(MODEL_NAME) + " could not create the text context");
  for (const uint32_t layer : config.layerInpIds)
    llama_set_embeddings_layer_inp(impl_->context.get(), layer, true);

  auto visionParams = visionContextParams(config, device, threads);
  visionParams.cb_eval = &Impl::visionEval;
  visionParams.cb_eval_user_data = impl_.get();
  impl_->vision.reset(mtmd_init_from_file(
      mmprojPath.c_str(), impl_->model.get(), visionParams));
  if (!impl_->vision)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " could not load the vision projector " +
            mmprojPath);
  if (!mtmd_support_vision(impl_->vision.get()))
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " projector has no vision encoder");
}

Backbone::~Backbone() {
  // The projector and the context reference the model: free them first.
  impl_->vision.reset();
  impl_->context.reset();
}

llama_model* Backbone::model() const { return impl_->model.get(); }
llama_context* Backbone::context() const { return impl_->context.get(); }
mtmd_context* Backbone::vision() const { return impl_->vision.get(); }

Prompt Backbone::tokenize(
    std::vector<uint8_t> canvas, const std::string& promptText) const {
  const HeadConfig& config = impl_->config;
  if (canvas.size() !=
      static_cast<size_t>(config.canvasWidth) * config.canvasHeight * 3)
    throw StatusError(
        InternalError,
        std::string(MODEL_NAME) + " canvas does not match the head");
  const std::unique_ptr<mtmd_bitmap, decltype(&mtmd_bitmap_free)> bitmap{
      mtmd_bitmap_init(config.canvasWidth, config.canvasHeight, canvas.data()),
      mtmd_bitmap_free};
  if (!bitmap)
    throw StatusError(
        InternalError, std::string(MODEL_NAME) + " could not wrap the canvas");
  const std::string marker = mtmd_default_marker();
  if (promptText.find(marker) != std::string::npos)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " prompt must not contain " + marker);
  const std::string text = backboneText(config, promptText, marker);
  const mtmd_input_text input{text.c_str(), text.size(), false, true};
  Chunks chunks{mtmd_input_chunks_init()};
  const mtmd_bitmap* bitmaps[] = {bitmap.get()};
  if (!chunks ||
      mtmd_tokenize(impl_->vision.get(), chunks.get(), &input, bitmaps, 1) != 0)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " could not tokenize the prompt");
  size_t images = 0;
  for (size_t i = 0; i < mtmd_input_chunks_size(chunks.get()); ++i) {
    const auto* chunk = mtmd_input_chunks_get(chunks.get(), i);
    if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT)
      continue;
    ++images;
    if (mtmd_input_chunk_get_n_tokens(chunk) != config.imageTokens)
      throw StatusError(
          InternalError,
          std::string(MODEL_NAME) + " projector produced " +
              std::to_string(mtmd_input_chunk_get_n_tokens(chunk)) +
              " image tokens, expected " + std::to_string(config.imageTokens));
  }
  if (images != 1)
    throw StatusError(
        InternalError, std::string(MODEL_NAME) + " prompt has no single image");
  return {std::move(chunks), std::move(canvas)};
}

BackboneOutput
Backbone::run(const Prompt& prompt, const CancelCheck& cancelled) {
  const HeadConfig& config = impl_->config;
  llama_context* context = impl_->context.get();
  mtmd_context* vision = impl_->vision.get();
  const mtmd_input_chunks* chunks = prompt.chunks.get();
  // The context holds one cell per token, whatever the image positions.
  if (mtmd_helper_get_n_tokens(chunks) > CONTEXT_TOKENS)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " prompt exceeds " +
            std::to_string(CONTEXT_TOKENS) + " tokens");

  const size_t count = mtmd_input_chunks_size(chunks);
  const auto isText = [&](size_t i) {
    return mtmd_input_chunk_get_type(mtmd_input_chunks_get(chunks, i)) ==
           MTMD_INPUT_CHUNK_TYPE_TEXT;
  };
  size_t imageChunk = count;
  for (size_t i = 0; i < count; ++i) {
    if (isText(i))
      continue;
    if (imageChunk != count)
      failed("prompt has more than one image");
    imageChunk = i;
  }
  if (imageChunk == count)
    failed("prompt has no image");
  std::vector<llama_token> textBefore;
  for (size_t i = 0; i < imageChunk; ++i) {
    size_t n = 0;
    const llama_token* tokens =
        mtmd_input_chunk_get_tokens_text(mtmd_input_chunks_get(chunks, i), &n);
    textBefore.insert(textBefore.end(), tokens, tokens + n);
  }

  const auto stopIfCancelled = [&] {
    if (cancelled && cancelled())
      throwCancelled();
  };
  // A decode the abort callback stopped reports a failure: a cancel, not an
  // error.
  const auto fail = [&](const std::string& detail) {
    stopIfCancelled();
    failed(detail);
  };
  const AbortGuard abort(context, cancelled);
  struct VisionGuard {
    Impl& impl;
    ~VisionGuard() { impl.visionCancel = nullptr; }
  } visionGuard{*impl_};
  impl_->visionCancel = cancelled ? &cancelled : nullptr;

  BackboneOutput output;
  LayerRows rows(context, config, mtmd_helper_get_n_tokens(chunks));
  const std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch{
      llama_batch_ext_init(context), llama_batch_ext_free};
  if (!batch)
    failed("could not allocate a text batch");
  llama_pos position = 0;
  // Decoded in slices of at most one batch, so the layer inputs of each
  // slice are read before the next decode replaces them.
  const auto decodeText = [&](size_t i) {
    size_t n = 0;
    const llama_token* tokens =
        mtmd_input_chunk_get_tokens_text(mtmd_input_chunks_get(chunks, i), &n);
    for (size_t first = 0; first < n; first += BATCH_TOKENS) {
      const size_t last = std::min<size_t>(n, first + BATCH_TOKENS);
      llama_batch_ext_clear(batch.get());
      for (size_t t = first; t < last; ++t) {
        const int32_t index =
            llama_batch_ext_add_token(batch.get(), 0, tokens[t]);
        if (index < 0 ||
            !llama_batch_ext_set_pos(batch.get(), index, &position))
          failed("could not fill a text batch");
        ++position;
      }
      if (llama_process(context, LLAMA_PROCESS_TYPE_DECODE, batch.get()) != 0)
        fail("text model decode failed");
      rows.append(last - first);
      stopIfCancelled();
    }
  };

  // The prompt starts at position 0 of an empty context every time.
  llama_memory_clear(llama_get_memory(context), true);
  auto& kept = impl_->kept;
  if (kept && kept->canvas == prompt.canvas && kept->textBefore == textBefore) {
    if (llama_state_seq_set_data(
            context, kept->state.data(), kept->state.size(), 0) == 0) {
      kept.reset();
      failed("could not restore the kept image prefix");
    }
    rows.restore(kept->hidden);
    output.imageStart = kept->imageStart;
    position = kept->next;
    output.reusedImage = true;
  } else {
    // A failure below leaves no prefix kept, never a stale one.
    kept.reset();
    for (size_t i = 0; i < imageChunk; ++i)
      decodeText(i);
    output.imageStart = static_cast<uint32_t>(rows.rows());
    const auto* chunk = mtmd_input_chunks_get(chunks, imageChunk);
    stopIfCancelled();
    // A cancel stops the encoder at its next cut and leaves its output
    // partly computed; the check below throws before anything reads it.
    if (mtmd_encode_chunk(vision, chunk) != 0)
      fail("vision encoder failed");
    stopIfCancelled();
    llama_pos next = 0;
    const int32_t status = mtmd_helper_decode_image_chunk(
        vision,
        context,
        chunk,
        mtmd_get_output_embd(vision),
        position,
        0,
        BATCH_TOKENS,
        &next,
        &LayerRows::afterImageBatch,
        &rows);
    rows.rethrow();
    if (status != 0)
      fail("image decode failed");
    position = next;

    KeptImage image;
    image.state.resize(llama_state_seq_get_size(context, 0));
    if (image.state.empty() ||
        llama_state_seq_get_data(
            context, image.state.data(), image.state.size(), 0) !=
            image.state.size())
      failed("could not snapshot the image prefix");
    image.canvas = prompt.canvas;
    image.textBefore = std::move(textBefore);
    image.hidden = rows.values();
    image.imageStart = output.imageStart;
    image.next = next;
    kept = std::move(image);
  }
  for (size_t i = imageChunk + 1; i < count; ++i)
    decodeText(i);
  output.tokens = static_cast<uint32_t>(rows.rows());
  output.hidden = rows.take();
  return output;
}

BackboneBuffers
Backbone::textBuffers(const llama_context* context, ggml_backend_dev_t device) {
  const bool onCpu = isCpu(device);
  const std::string deviceName = ggml_backend_dev_name(device);
  BackboneBuffers buffers;
  // Device rows are the model's devices: none on a CPU load. The host row
  // and the remaining buffer types, which with one device are the CPU's
  // extra types such as repacked weights, are host memory.
  for (const auto& row : common_memory_breakdown_rows(context)) {
    const bool onDevice = row.kind == common_memory_breakdown_row::DEVICE;
    if (onDevice && (onCpu || row.name != deviceName))
      failed("text model on another device: " + row.name);
    (onDevice ? buffers.deviceWeightBytes : buffers.hostWeightBytes) +=
        row.model;
    (onDevice ? buffers.deviceContextBytes : buffers.hostContextBytes) +=
        row.context;
    (onDevice ? buffers.deviceComputeBytes : buffers.hostComputeBytes) +=
        row.compute;
  }
  return buffers;
}

BackboneFootprint Backbone::measure(
    const std::string& textPath, const std::string& mmprojPath,
    const HeadConfig& config, ggml_backend_dev_t device, int threads) {
  initializeLlama();
  const bool onCpu = isCpu(device);
  BackboneFootprint result;

  auto devices = textDevices(device);
  auto modelParams = textModelParams(device, devices);
  // Metadata only, read without mmap as common_fit_measure reads a model.
  modelParams.no_alloc = true;
  modelParams.load_mode = LLAMA_LOAD_MODE_NONE;
  const std::unique_ptr<llama_model, decltype(&llama_model_free)> model{
      llama_model_load_from_file(textPath.c_str(), modelParams),
      llama_model_free};
  if (!model)
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " could not read the text model " + textPath);
  if (llama_model_n_embd(model.get()) !=
      static_cast<int32_t>(config.hiddenSize))
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " text model width does not match the head");
  const std::unique_ptr<llama_context, decltype(&llama_free)> context{
      llama_init_from_model(model.get(), textContextParams(threads)),
      llama_free};
  if (!context)
    failed("could not measure the text context");
  // A no-alloc context reserves for the layer inputs as they are enabled,
  // which a loaded one does at its first decode.
  for (const uint32_t layer : config.layerInpIds)
    llama_set_embeddings_layer_inp(context.get(), layer, true);
  result.text = textBuffers(context.get(), device);

  const auto* vocab = llama_model_get_vocab(model.get());
  // llama_context::output_reserve: the enabled layer inputs of one batch,
  // and logits for one output, as the batches mark no token for output.
  result.outputBytes =
      (config.layerInpIds.size() * uint64_t{config.hiddenSize} * BATCH_TOKENS +
       static_cast<uint64_t>(llama_vocab_n_tokens(vocab))) *
      sizeof(float);
  result.visionOutputBytes =
      uint64_t{config.imageTokens} *
      static_cast<uint64_t>(llama_model_n_embd_inp(model.get())) *
      sizeof(float);
  // The text before the image is the prompt prefix: backboneText() leaves
  // out the VISION_START it ends with, which mtmd adds before the image.
  std::vector<llama_token> prefix(config.promptPrefix.size() + 1);
  const int32_t prefixTokens = llama_tokenize(
      vocab,
      config.promptPrefix.c_str(),
      static_cast<int32_t>(config.promptPrefix.size()),
      prefix.data(),
      static_cast<int32_t>(prefix.size()),
      false,
      true);
  if (prefixTokens < 0)
    failed("could not tokenize the prompt prefix");
  result.tokensBeforeImage = static_cast<uint32_t>(prefixTokens);

  // Weights alone without the warmup, weights and the compute buffers it
  // reserves with it.
  auto visionParams = visionContextParams(config, device, threads);
  visionParams.warmup = false;
  const auto weights = mtmd_get_memory_usage(mmprojPath.c_str(), visionParams);
  visionParams.warmup = true;
  const auto total = mtmd_get_memory_usage(mmprojPath.c_str(), visionParams);
  if (weights.backend_mem_usage.empty() || total.backend_mem_usage.empty())
    throw StatusError(
        InvalidArgument,
        std::string(MODEL_NAME) + " could not read the vision projector " +
            mmprojPath);
  for (const auto& [dev, bytes] : total.backend_mem_usage) {
    const auto found = weights.backend_mem_usage.find(dev);
    const uint64_t weightBytes =
        found == weights.backend_mem_usage.end() ? 0 : found->second;
    const bool onDevice = !onCpu && dev == device;
    if ((!onDevice && !isCpu(dev)) || bytes < weightBytes)
      failed("vision projector measured on another device");
    BackboneBuffers& vision = result.vision;
    (onDevice ? vision.deviceWeightBytes : vision.hostWeightBytes) +=
        weightBytes;
    (onDevice ? vision.deviceComputeBytes : vision.hostComputeBytes) +=
        bytes - weightBytes;
  }
  return result;
}

uint64_t Backbone::keptImageBound(
    const HeadConfig& config, const BackboneFootprint& footprint) {
  const uint64_t tokenWidth =
      config.layerInpIds.size() * static_cast<uint64_t>(config.hiddenSize);
  const uint64_t imageEnd =
      static_cast<uint64_t>(footprint.tokensBeforeImage) + config.imageTokens;
  // A snapshot holds the KV cache rows of the prompt so far, the recurrent
  // state and a few bytes of cell metadata per token: under the context's
  // memory, which has rows for every one of its CONTEXT_TOKENS cells.
  return static_cast<uint64_t>(config.canvasWidth) * config.canvasHeight * 3 +
         footprint.tokensBeforeImage * sizeof(llama_token) +
         imageEnd * tokenWidth * sizeof(float) +
         footprint.text.deviceContextBytes + footprint.text.hostContextBytes;
}

void Backbone::forgetImage() { impl_->kept.reset(); }

size_t Backbone::keptImageBytes() const {
  const auto& kept = impl_->kept;
  if (!kept)
    return 0;
  return kept->canvas.size() + kept->state.size() +
         kept->hidden.size() * sizeof(float) +
         kept->textBefore.size() * sizeof(llama_token);
}

} // namespace classification_ggml::worldground3d
