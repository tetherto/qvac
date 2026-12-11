#include "model-interface/model_factory.hpp"

#include <algorithm>
#include <cctype>
#include <stdexcept>

#include <ggml.h>
#include <gguf.h>

#include "model-interface/diffusion_policy.hpp"
#include "model-interface/gguf_helpers.hpp"
#include "model-interface/groot.hpp"
#include "model-interface/molmoact2.hpp"
#include "model-interface/pi05.hpp"
#include "model-interface/smolvla_adapter.hpp"

namespace qvac_lib_infer_vla_ggml {

namespace {

// RAII guard for the sniff-time gguf_context. Distinct from the load path's
// RAII helper to keep the dependency surface here narrow (no smolvla.cpp
// internals).
struct GgufCloser {
  void operator()(gguf_context* g) const {
    if (g != nullptr) {
      gguf_free(g);
    }
  }
};
using GgufHandle = std::unique_ptr<gguf_context, GgufCloser>;

std::string toLowerAscii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return s;
}

} // namespace

std::string sniffGgufArchitecture(const std::string& ggufPath) {
  // Open with no_alloc=true so the second open during the real load path
  // is independent (no shared tensor data context). The metadata-only
  // open is cheap.
  struct ggml_context* ctxData = nullptr;
  struct gguf_init_params params{};
  params.no_alloc = true;
  params.ctx = &ctxData;

  GgufHandle handle(gguf_init_from_file(ggufPath.c_str(), params));
  if (!handle) {
    throw std::runtime_error(
        "sniffGgufArchitecture: failed to open GGUF file: " + ggufPath);
  }

  std::string arch = ggufGetStrOr(handle.get(), "general.architecture", "");
  if (arch.empty()) {
    // Be lenient: some early converters used `model_type`. Mirrors
    // llama.cpp's fallback chain in src/llama-model.cpp.
    arch = ggufGetStrOr(handle.get(), "model_type", "");
  }
  if (arch.empty()) {
    // Existing SmolVLA GGUFs predate the architecture key altogether —
    // default rather than reject so v0.1.0 weights keep loading.
    arch = "smolvla";
  }

  // Free gguf_context first — it may reference tensor metadata in ctxData.
  handle.reset();
  if (ctxData != nullptr) {
    ggml_free(ctxData);
  }
  return toLowerAscii(std::move(arch));
}

std::unique_ptr<IVlaModel> createVlaModelFromGguf(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const VlaEmbodimentRequest& embodiment,
    const std::vector<std::string>& backendOverride,
    std::optional<bool> centerCrop) {
  const std::string arch = sniffGgufArchitecture(ggufPath);

  // Fail closed on an explicit selector the architecture cannot honour. Only
  // GR00T and MolmoAct2 have an embodiment concept, and silently loading
  // SmolVLA/pi05 for a caller who named an embodiment would hide the likely
  // cause: `files` pointing at the wrong GGUF. A named request gets that thing
  // or an error.
  //
  // PUBLIC ERROR-CODE CONTRACT: the JS wrapper matches "config.embodiment is
  // GR00T-only" to report INVALID_CONFIG rather than FAILED_TO_LOAD_WEIGHTS
  // (see NATIVE_ERR_MARKERS in src/index.ts), so that substring stays verbatim
  // even though MolmoAct2 now takes a norm tag too.
  const bool takesEmbodiment = arch == "groot" || arch == "molmoact2";
  if (!takesEmbodiment && (!embodiment.unset() || embodiment.num_cameras > 0)) {
    throw std::runtime_error(
        "createVlaModelFromGguf: config.embodiment is GR00T-only (accepted "
        "by GR00T or MolmoAct2 GGUFs), but this GGUF is '" +
        arch + "': check the model file");
  }

  // Same contract as above: the JS wrapper matches "config.centerCrop is
  // Diffusion Policy-only" to report INVALID_CONFIG (NATIVE_ERR_MARKERS).
  if (arch != "diffusion_policy" && centerCrop.has_value()) {
    throw std::runtime_error(
        "createVlaModelFromGguf: config.centerCrop is Diffusion Policy-only, "
        "but this GGUF is '" +
        arch + "', check the model file");
  }

  if (arch == "smolvla") {
    return std::make_unique<SmolvlaModelAdapter>(
        ggufPath, forceCpu, backendsDir, backendOverride);
  }
  if (arch == "pi05") {
    return std::make_unique<Pi05Model>(
        ggufPath, forceCpu, backendsDir, backendOverride);
  }
  if (arch == "groot") {
    // `embodiment` selects the embodiment on multi-embodiment GGUFs.
    return std::make_unique<GrootModel>(
        ggufPath, forceCpu, backendsDir, embodiment, backendOverride);
  }

  if (arch == "diffusion_policy") {
    return std::make_unique<DiffusionPolicyModel>(
        ggufPath,
        forceCpu,
        backendsDir,
        backendOverride,
        centerCrop.value_or(DP_CENTER_CROP_DEFAULT));
  }
  if (arch == "molmoact2") {
    // `embodiment` selects the norm tag (by tag only, MolmoAct2 has no cat_id).
    return std::make_unique<MolmoAct2Model>(
        ggufPath, forceCpu, backendsDir, backendOverride, embodiment);
  }

  throw std::runtime_error(
      "createVlaModelFromGguf: unsupported general.architecture='" + arch +
      "' (expected 'smolvla', 'pi05', 'groot', 'diffusion_policy' or "
      "'molmoact2')");
}

} // namespace qvac_lib_infer_vla_ggml
