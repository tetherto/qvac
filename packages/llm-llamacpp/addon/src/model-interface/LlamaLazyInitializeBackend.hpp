#pragma once

#include <mutex>
#include <string>

/**
 * Lazy initialization class for llama backend.
 * Ensures backend is initialized only once (even when instantiating multiple
 * LlamaModel objects).
 */
class LlamaLazyInitializeBackend {
public:
  /**
   * Initialize the backend lazily.
   * @param backendsDir - legacy argument, ignored; Fabric discovers backends.
   * @param openclCacheDir - writable directory for OpenCL kernel cache
   * (optional).
   * @return true if initialization was successful, false if already
   * initialized.
   */
  static bool initialize(
      const std::string& backendsDir = "",
      const std::string& openclCacheDir = "");

  /**
   * Increment the reference count.
   */
  static void incrementRefCount();

  /**
   * Decrement the reference count and free backend if count reaches zero.
   */
  static void decrementRefCount();

private:
  friend class LlamaBackendsHandle;
  static void
  acquire(const std::string& backendsDir, const std::string& openclCacheDir);
  static bool initializeLocked(
      const std::string& backendsDir, const std::string& openclCacheDir);
  static std::mutex g_initMutex;
  static bool g_initialized;
  static int g_refCount;
};

/**
 * Holds fabric's LLAMA_GDN_DEFERRED at one load's value while fabric creates
 * the load's contexts, which is when it reads the variable: 1 for a desktop
 * Vulkan-only load, unset for any other. A load or fit that needs the other
 * value waits until every holder is released. A value the addon did not write
 * is kept, and the addon's own value is removed with the last holder.
 */
class GdnDeferredLease {
public:
  explicit GdnDeferredLease(bool vulkanOnly);
  ~GdnDeferredLease();

  GdnDeferredLease(const GdnDeferredLease&) = delete;
  GdnDeferredLease& operator=(const GdnDeferredLease&) = delete;
};

/**
 * RAII handle for backend initialization.
 * Increments reference count on construction and decrements on destruction.
 * When the last handle is destroyed, the backend is freed.
 */
class LlamaBackendsHandle {
public:
  /**
   * Construct a handle and increment the reference count.
   * @param backendsDir - legacy argument, ignored; Fabric discovers backends.
   * @param openclCacheDir - writable directory for OpenCL kernel cache
   * (optional).
   */
  explicit LlamaBackendsHandle(
      const std::string& backendsDir = "",
      const std::string& openclCacheDir = "");

  /**
   * Destructor decrements reference count and may free backend.
   */
  ~LlamaBackendsHandle();

  // Non-copyable
  LlamaBackendsHandle(const LlamaBackendsHandle&) = delete;
  LlamaBackendsHandle& operator=(const LlamaBackendsHandle&) = delete;

  // Movable
  LlamaBackendsHandle(LlamaBackendsHandle&&) noexcept;
  LlamaBackendsHandle& operator=(LlamaBackendsHandle&&) noexcept;

private:
  bool ownsHandle_;
};
