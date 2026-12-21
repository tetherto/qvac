#include "LlamaLazyInitializeBackend.hpp"

#include <cstdlib>
#include <filesystem>
#include <string>
#include <string_view>

#include <llama.h>
#include <qvac-fabric.h>

#include "LlamaModel.hpp"
#include "utils/LoggingMacros.hpp"

using namespace qvac_lib_inference_addon_llama::logging;
using namespace qvac_lib_inference_addon_cpp::logger;

namespace {

constexpr const char* K_GDN_DEFERRED_ENV = "LLAMA_GDN_DEFERRED";
constexpr const char* K_GDN_DEFERRED_ON = "1";
// The deferred commit is measured on desktop Vulkan only, not on phone GPUs.
#ifdef __ANDROID__
constexpr bool K_DEFERS_GDN_ON_VULKAN = false;
#else
constexpr bool K_DEFERS_GDN_ON_VULKAN = true;
#endif

std::mutex g_gdnDeferredMutex;
bool g_gdnDeferredOwned = false;

void setEnvValue(const char* name, const char* value) {
#ifdef _WIN32
  _putenv_s(name, value);
#else
  setenv(name, value, /*overwrite=*/1);
#endif
}

void unsetEnvValue(const char* name) {
#ifdef _WIN32
  _putenv_s(name, "");
#else
  unsetenv(name);
#endif
}

} // namespace

std::mutex LlamaLazyInitializeBackend::g_initMutex;
bool LlamaLazyInitializeBackend::g_initialized = false;
int LlamaLazyInitializeBackend::g_refCount = 0;

bool LlamaLazyInitializeBackend::initialize(
    const std::string& backendsDir, const std::string& openclCacheDir) {
  std::lock_guard<std::mutex> lock(g_initMutex);
  return initializeLocked(backendsDir, openclCacheDir);
}

void LlamaLazyInitializeBackend::acquire(
    const std::string& backendsDir, const std::string& openclCacheDir) {
  // Initialization and ownership must be atomic with the last model unloading.
  const std::lock_guard<std::mutex> lock(g_initMutex);
  initializeLocked(backendsDir, openclCacheDir);
  ++g_refCount;
}

bool LlamaLazyInitializeBackend::initializeLocked(
    const std::string& /*backendsDir*/, const std::string& openclCacheDir) {
  if (g_initialized) {
    return false;
  }

  llama_log_set(LlamaModel::llamaLogCallback, nullptr);

#ifdef __ANDROID__
  if (!openclCacheDir.empty()) {
    auto oclCachePath =
        (std::filesystem::path(openclCacheDir) / "opencl-cache").string();
    setenv("GGML_OPENCL_CACHE_DIR", oclCachePath.c_str(), /*overwrite=*/1);
  }
#endif

  QLOG_IF(
      Priority::DEBUG,
      std::string("Loading backends shipped with @qvac/fabric from: ") +
          qvac_fabric_backends_dir());
  qvac_fabric_load_backends();

  llama_backend_init();
  g_initialized = true;
  return true;
}

void LlamaLazyInitializeBackend::incrementRefCount() {
  std::lock_guard<std::mutex> lock(g_initMutex);
  g_refCount++;
}

void LlamaLazyInitializeBackend::decrementRefCount() {
  std::lock_guard<std::mutex> lock(g_initMutex);
  if (g_refCount > 0) {
    g_refCount--;
    if (g_refCount == 0 && g_initialized) {
      QLOG_IF(
          Priority::DEBUG, "Freeing backend (reference count reached zero)");
      llama_backend_free();
      g_initialized = false;
    }
  }
}

void LlamaLazyInitializeBackend::applyGdnDeferredDefault(bool vulkanOnly) {
  const std::lock_guard<std::mutex> lock(g_gdnDeferredMutex);
  const char* current = std::getenv(K_GDN_DEFERRED_ENV);
  // The caller may have overwritten or removed the addon's value since.
  g_gdnDeferredOwned = g_gdnDeferredOwned && current != nullptr &&
                       std::string_view(current) == K_GDN_DEFERRED_ON;
  if (current != nullptr && !g_gdnDeferredOwned) {
    return;
  }
  const bool wantsDeferred = vulkanOnly && K_DEFERS_GDN_ON_VULKAN;
  if (wantsDeferred && !g_gdnDeferredOwned) {
    setEnvValue(K_GDN_DEFERRED_ENV, K_GDN_DEFERRED_ON);
    g_gdnDeferredOwned = true;
    QLOG_IF(
        Priority::INFO,
        "[LlamaModel] Vulkan load: LLAMA_GDN_DEFERRED=1 (set "
        "LLAMA_GDN_DEFERRED=0 to keep the per-position snapshots)");
  } else if (!wantsDeferred && g_gdnDeferredOwned) {
    unsetEnvValue(K_GDN_DEFERRED_ENV);
    g_gdnDeferredOwned = false;
  }
}

LlamaBackendsHandle::LlamaBackendsHandle(
    const std::string& backendsDir, const std::string& openclCacheDir)
    : ownsHandle_(true) {
  LlamaLazyInitializeBackend::acquire(backendsDir, openclCacheDir);
}

LlamaBackendsHandle::~LlamaBackendsHandle() {
  if (ownsHandle_) {
    LlamaLazyInitializeBackend::decrementRefCount();
  }
}

LlamaBackendsHandle::LlamaBackendsHandle(LlamaBackendsHandle&& other) noexcept
    : ownsHandle_(other.ownsHandle_) {
  other.ownsHandle_ = false;
}

LlamaBackendsHandle&
LlamaBackendsHandle::operator=(LlamaBackendsHandle&& other) noexcept {
  if (this != &other) {
    if (ownsHandle_) {
      LlamaLazyInitializeBackend::decrementRefCount();
    }
    ownsHandle_ = other.ownsHandle_;
    other.ownsHandle_ = false;
  }
  return *this;
}
