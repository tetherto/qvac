// NOLINTBEGIN
// This file contains low-level performance-critical code that interfaces with C
// libraries (ggml) It intentionally uses C-style patterns for performance and
// compatibility reasons Suppressing linting warnings as they would require
// architectural changes that could affect performance

#include "nmt.hpp"

#include <algorithm>
#include <cassert>
#include <sstream>

#include <ggml-backend.h>
#include <ggml.h>

#include "ggml-alloc.h"
#include "ggml-cpp.h"
// Only include Vulkan header if Vulkan support is actually built
#if (defined(__linux__) || defined(__ANDROID__)) && defined(GGML_USE_VULKAN)
#include "ggml-vulkan.h"
#endif
#ifdef _MSC_VER
#include <codecvt>
#endif
#include <cstdarg>
#include <cstring>

#include "inference-addon-cpp/Logger.hpp"
#include "nmt_beam_search.hpp"
#include "nmt_graph_decoder.hpp"
#include "nmt_graph_encoder.hpp"
#include "nmt_state_backend.hpp"
#include "nmt_tokenization.hpp"
#include "nmt_utils.hpp"

#ifdef _WIN32
#include <windows.h>
#endif

void nmt_free(struct nmt_context* ctx) {
  if (ctx) {
    for (ggml_context* context : ctx->model.ctxs) {
      ggml_free(context);
    }

    for (ggml_backend_buffer_t buf : ctx->model.buffers) {
      ggml_backend_buffer_free(buf);
    }

    nmtFreeState(ctx->state);

    delete ctx;
  }
}

struct nmt_context_params nmt_context_default_params() {
  struct nmt_context_params result = {
      /*.use_gpu              =*/false,
      /*.flash_attn           =*/false,
      /*.gpu_device           =*/0,
      /*.gpu_backend          =*/{},
      /*.main_gpu             =*/{},
      /*.legacy_gpu_selection =*/false,
      /*.op_offload_min_batch =*/-1,
  };
  return result;
}

// typedef struct nmt_aheads {
//     size_t n_heads;
//     const nmt_ahead * heads;
// } nmt_aheads;

const char* nmt_model_type_readable(struct nmt_context* ctx) {
  // clang-format off
    switch (ctx->model.type) {
        case e_model::MODEL_INDICTRANS: return "indictrans2";
        default: return "unknown";
    }
  // clang-format on
}

int nmt_model_n_vocab(struct nmt_context* ctx) {
  return ctx->model.hparams.n_vocab;
}

bool nmt_model_is_indictrans(struct nmt_context* ctx) {
  return ctx->model.type == MODEL_INDICTRANS;
}

const char* nmt_get_output(struct nmt_context* ctx) {
  return ctx->state->result_all.c_str();
}

static int nmt_decode_sample(struct nmt_context* ctx, int max_tokens) {
  ctx->state->decoder_inputs = {ctx->vocab.bos_token_id};
  QLOG(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "[DECODE] Decoder initialized with BOS token ID: " +
          std::to_string(ctx->vocab.bos_token_id));
  bool should_stop = false;

  while (!should_stop && ctx->state->decoder_inputs.size() < max_tokens) {
    nmtBatchPrepLegacy(
        ctx->state->batch,
        ctx->state->decoder_inputs.data() + ctx->state->decoder_inputs.size() -
            1,
        1,
        ctx->state->decoder_inputs.size() - 1,
        0);

    if (!nmtDecodeInternal(*ctx, ctx->state->batch, *ctx->state)) {
      QLOG(
          qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
          "Failed to run decoder");
      return -1;
    }
    ctx->state->n_decode += 1;

    nmt_vocab::id next_token = ctx->state->decoder_inputs.back();

    if (next_token == 2) {
      should_stop = true;
    }
  }

  return 0;
}

static int nmt_process_chunk(struct nmt_context* ctx) {
  struct nmt_state* state = ctx->state;

  int64_t t_chunk_start = get_time_us();

  int64_t t_start_us = get_time_us();
  if (!nmtEncodeInternal(*ctx, *ctx->state)) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "Failed to run encoder.");
    return -1;
  }
  int64_t t_encode_us = get_time_us() - t_start_us;
  ctx->state->t_encode_us += t_encode_us;
  ctx->state->n_encode += 1;

  // Checked before the width is narrowed to int or anything is allocated.
  const int64_t beam_size_config = ctx->model.config.beam_size;
  if (beam_size_config > 1 &&
      nmtBeamKvCells(beam_size_config, ctx->model.hparams.n_decoder_ctx) < 0) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "Beam size " + std::to_string(beam_size_config) +
            " is too large for the beam search KV cache");
    return -1;
  }
  const int beam_size = static_cast<int>(beam_size_config);

  nmtBatchFree(ctx->state->batch);
  // Beam search decodes one batch row per live beam, so the batch needs at
  // least beam_size rows.
  ctx->state->batch = nmtBatchInit(
      std::max<int>(ctx->model.hparams.n_decoder_ctx, beam_size), 1);
  int max_tokens = 50;
  max_tokens = ctx->model.config.max_length > 0 ? ctx->model.config.max_length
                                                : max_tokens;
  // The self-attention KV cache holds n_decoder_ctx positions, one per decode
  // step. Both decoders count BOS in max_tokens, so at most n_decoder_ctx + 1
  // tokens fit. Decoding past that fails, so when the configured limit is
  // above it, stop there and report the output as incomplete instead.
  const int decoder_ceiling = ctx->model.hparams.n_decoder_ctx + 1;
  const bool capped_by_capacity = max_tokens > decoder_ceiling;
  if (capped_by_capacity) {
    max_tokens = decoder_ceiling;
  }

  t_start_us = get_time_us();

  int result = 0;
  if (beam_size <= 1) {
    result = nmt_decode_sample(ctx, max_tokens);
  } else {
    result = nmtDecodeBeamSearch(ctx, beam_size, max_tokens);
  }

  if (result != 0) {
    return result;
  }

  const auto& out_tokens = ctx->state->decoder_inputs;
  const bool ended_with_eos = !out_tokens.empty() && out_tokens.back() == 2;
  if (!ended_with_eos && capped_by_capacity &&
      static_cast<int>(out_tokens.size()) >= max_tokens) {
    state->output_complete = false;
  }

  ctx->state->t_decode_us += get_time_us() - t_start_us;

  nmtKvCacheClear(state->kv_cross);
  nmtKvCacheClear(state->kv_self);

  state->result_all += detokenizeSentencepiece(ctx);

  return 0;
}

int nmt_full(struct nmt_context* ctx, const char* input_text) {
  struct nmt_state* state = ctx->state;
  ctx->state->result_all.clear();

  if (nmtTokenizeInput(ctx, input_text) < 0) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "Failed to tokenize input");
    return -1;
  }

  // Log first few encoder tokens
  std::ostringstream token_log;
  token_log << "[ENCODE] First encoder tokens: [";
  for (size_t i = 0; i < std::min(size_t(10), state->text_tokens.size()); i++) {
    if (i > 0)
      token_log << ", ";
    token_log << state->text_tokens[i];
  }
  token_log << "]";
  QLOG(qvac_lib_inference_addon_cpp::logger::Priority::INFO, token_log.str());

  state->output_complete = true;

  const size_t n_tokens =
      state->text_tokens.size() - (state->text_tokens.back() == 0 ? 1 : 0);
  if (n_tokens > static_cast<size_t>(ctx->model.hparams.n_encoder_ctx)) {
    // Splitting the token stream here would cut words and drop the language
    // tags and end-of-sentence token, so let the caller split the text.
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "Input has " + std::to_string(n_tokens) +
            " tokens, more than the encoder context of " +
            std::to_string(ctx->model.hparams.n_encoder_ctx));
    return kNmtErrInputTooLong;
  }

  state->text_tokens_begin = 0;
  state->tokens_to_process = static_cast<int32_t>(std::min(
      state->text_tokens.size(),
      static_cast<size_t>(ctx->model.hparams.n_encoder_ctx)));

  int result = nmt_process_chunk(ctx);
  if (result != 0) {
    QLOG(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "Failed to process chunk");
    return result;
  }

  return 0;
}

bool nmtOutputComplete(struct nmt_context* ctx) {
  return ctx->state->output_complete;
}

// NOLINTEND
