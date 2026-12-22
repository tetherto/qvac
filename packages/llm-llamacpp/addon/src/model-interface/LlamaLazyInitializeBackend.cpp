#include "LlamaLazyInitializeBackend.hpp"

#include <condition_variable>
#include <cstdlib>
#include <filesystem>
#include <optional>
#include <string>

#include <llama.h>
#include <qvac-fabric.h>

#include "LlamaModel.hpp"
#include "utils/LoggingMacros.hpp"

#ifdef _WIN32
#include <windows.h>
#endif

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

struct GdnDeferredHolders {
  std::mutex mutex;
  std::condition_variable released;
  int count = 0;
  bool deferred = false;
  bool ownsValue = false;
};

GdnDeferredHolders& gdnDeferredHolders() {
  static GdnDeferredHolders holders;
  return holders;
}

std::optional<std::string> envValue(const char* name) {
  const char* value = std::getenv(name);
  return value == nullptr ? std::nullopt : std::optional<std::string>(value);
}

// Windows keeps two environments: the CRT one that getenv, and so fabric,
// reads, and the process one that libuv, and so Bare's os.setEnv, writes.
#ifdef _WIN32
std::optional<std::string> processEnvValue(const char* name) {
  const DWORD size = GetEnvironmentVariableA(name, nullptr, 0);
  if (size == 0) {
    return std::nullopt;
  }
  std::string value(size, '\0');
  value.resize(GetEnvironmentVariableA(name, value.data(), size));
  return value;
}
#endif

void syncEnvValueFromProcess([[maybe_unused]] const char* name) {
#ifdef _WIN32
  const std::optional<std::string> value = processEnvValue(name);
  if (value != envValue(name)) {
    _putenv_s(name, value ? value->c_str() : "");
  }
#endif
}

void setEnvValue(const char* name, const char* value) {
#ifdef _WIN32
  _putenv_s(name, value);
  SetEnvironmentVariableA(name, value);
#else
  setenv(name, value, /*overwrite=*/1);
#endif
}

void unsetEnvValue(const char* name) {
#ifdef _WIN32
  _putenv_s(name, "");
  SetEnvironmentVariableA(name, nullptr);
#else
  unsetenv(name);
#endif
}

void setGdnDeferredDefault(GdnDeferredHolders& holders, bool deferred) {
  syncEnvValueFromProcess(K_GDN_DEFERRED_ENV);
  holders.deferred = deferred;
  holders.ownsValue = deferred && !envValue(K_GDN_DEFERRED_ENV).has_value();
  if (holders.ownsValue) {
    setEnvValue(K_GDN_DEFERRED_ENV, K_GDN_DEFERRED_ON);
    QLOG_IF(
        Priority::INFO,
        "[LlamaModel] Vulkan load: LLAMA_GDN_DEFERRED=1 (set "
        "LLAMA_GDN_DEFERRED=0 to keep the per-position snapshots)");
  }
}

void clearGdnDeferredDefault(GdnDeferredHolders& holders) {
  syncEnvValueFromProcess(K_GDN_DEFERRED_ENV);
  // The caller may have overwritten the addon's value since.
  if (holders.ownsValue && envValue(K_GDN_DEFERRED_ENV) == K_GDN_DEFERRED_ON) {
    unsetEnvValue(K_GDN_DEFERRED_ENV);
  }
  holders.ownsValue = false;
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

GdnDeferredLease::GdnDeferredLease(bool vulkanOnly) {
  const bool deferred = vulkanOnly && K_DEFERS_GDN_ON_VULKAN;
  GdnDeferredHolders& holders = gdnDeferredHolders();
  std::unique_lock<std::mutex> lock(holders.mutex);
  holders.released.wait(lock, [&holders, deferred] {
    return holders.count == 0 || holders.deferred == deferred;
  });
  if (holders.count == 0) {
    setGdnDeferredDefault(holders, deferred);
  }
  ++holders.count;
}

GdnDeferredLease::~GdnDeferredLease() {
  GdnDeferredHolders& holders = gdnDeferredHolders();
  const std::lock_guard<std::mutex> lock(holders.mutex);
  if (--holders.count == 0) {
    clearGdnDeferredDefault(holders);
    holders.released.notify_all();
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
