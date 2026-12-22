#include <atomic>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <future>
#include <optional>
#include <string>
#include <thread>

#include <gtest/gtest.h>

#include "model-interface/LlamaLazyInitializeBackend.hpp"
#include "test_common.hpp"

#ifdef _WIN32
#include <windows.h>
#endif

namespace fs = std::filesystem;

namespace {
constexpr const char* K_RAGGED_ENV = "LLAMA_RS_RAGGED";
constexpr const char* K_GDN_DEFERRED_ENV = "LLAMA_GDN_DEFERRED";
#ifdef __ANDROID__
constexpr const char* K_VULKAN_GDN_DEFERRED = "";
#else
constexpr const char* K_VULKAN_GDN_DEFERRED = "1";
#endif

// How long a waiting lease gets to show that it did not go through.
constexpr std::chrono::milliseconds K_WAIT_PROBE{100};

void setEnv(const char* name, const char* value) {
#ifdef _WIN32
  _putenv_s(name, value == nullptr ? "" : value);
  SetEnvironmentVariableA(name, value);
#else
  if (value == nullptr) {
    unsetenv(name);
  } else {
    setenv(name, value, /*overwrite=*/1);
  }
#endif
}

std::string envValue(const char* name) {
  const char* value = std::getenv(name);
  return value == nullptr ? std::string() : std::string(value);
}

// Frees an initialized backend with no owners, so the next initialize() runs
// the full init path.
void releaseBackend() {
  LlamaLazyInitializeBackend::incrementRefCount();
  LlamaLazyInitializeBackend::decrementRefCount();
}
} // namespace

// Fabric picks ragged ubatches per device, so backend init leaves
// LLAMA_RS_RAGGED to the caller.
TEST(LlamaRaggedUbatchesDefault, InitLeavesUnsetVariableUnset) {
  setEnv(K_RAGGED_ENV, nullptr);
  LlamaLazyInitializeBackend::initialize("");
  releaseBackend();
  ASSERT_TRUE(LlamaLazyInitializeBackend::initialize(""));
  EXPECT_EQ(envValue(K_RAGGED_ENV), "");
  releaseBackend();
}

TEST(LlamaRaggedUbatchesDefault, InitKeepsCallerValue) {
  setEnv(K_RAGGED_ENV, "1");
  LlamaLazyInitializeBackend::initialize("");
  releaseBackend();
  ASSERT_TRUE(LlamaLazyInitializeBackend::initialize(""));
  EXPECT_EQ(envValue(K_RAGGED_ENV), "1");
  releaseBackend();
  setEnv(K_RAGGED_ENV, nullptr);
}

class GdnDeferredLeaseTest : public ::testing::Test {
protected:
  void SetUp() override { setEnv(K_GDN_DEFERRED_ENV, nullptr); }
  void TearDown() override { setEnv(K_GDN_DEFERRED_ENV, nullptr); }
};

TEST_F(GdnDeferredLeaseTest, VulkanLeaseSetsTheDefaultUntilReleased) {
  {
    const GdnDeferredLease lease(true);
    EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), K_VULKAN_GDN_DEFERRED);
  }
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "");
}

TEST_F(GdnDeferredLeaseTest, NonVulkanLeaseLeavesTheVariableUnset) {
  const GdnDeferredLease lease(false);
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "");
}

TEST_F(GdnDeferredLeaseTest, OverlappingVulkanLeasesKeepTheDefaultToTheLast) {
  std::optional<GdnDeferredLease> first(std::in_place, true);
  {
    const GdnDeferredLease second(true);
  }
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), K_VULKAN_GDN_DEFERRED);
  first.reset();
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "");
}

TEST_F(GdnDeferredLeaseTest, CallerValueSurvivesEveryLease) {
  for (const char* value : {"0", "1"}) {
    setEnv(K_GDN_DEFERRED_ENV, value);
    for (const bool vulkanOnly : {true, false}) {
      {
        const GdnDeferredLease lease(vulkanOnly);
      }
      EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), value) << vulkanOnly;
    }
  }
}

TEST_F(GdnDeferredLeaseTest, CallerOverwriteDuringALeaseIsKept) {
  {
    const GdnDeferredLease lease(true);
    setEnv(K_GDN_DEFERRED_ENV, "0");
  }
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "0");
}

#ifndef __ANDROID__
TEST_F(GdnDeferredLeaseTest, LeaseForTheOtherValueWaitsForTheHolder) {
  std::optional<GdnDeferredLease> vulkan(std::in_place, true);
  std::promise<void> started;
  std::atomic<bool> acquired{false};
  std::string valueSeen;
  std::thread cpuLoad([&] {
    started.set_value();
    const GdnDeferredLease lease(false);
    acquired = true;
    valueSeen = envValue(K_GDN_DEFERRED_ENV);
  });
  started.get_future().wait();
  std::this_thread::sleep_for(K_WAIT_PROBE);
  EXPECT_FALSE(acquired.load());
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), K_VULKAN_GDN_DEFERRED);
  vulkan.reset();
  cpuLoad.join();
  EXPECT_TRUE(acquired.load());
  EXPECT_EQ(valueSeen, "");
}
#endif

#ifdef _WIN32
namespace {
// Bare's os.setEnv writes only the process environment, which getenv misses.
std::string processEnvValue(const char* name) {
  std::string value(GetEnvironmentVariableA(name, nullptr, 0), '\0');
  value.resize(GetEnvironmentVariableA(
      name, value.data(), static_cast<DWORD>(value.size())));
  return value;
}
} // namespace

TEST_F(GdnDeferredLeaseTest, ProcessEnvironmentValueReachesGetenv) {
  for (const char* value : {"0", "1"}) {
    for (const bool vulkanOnly : {true, false}) {
      setEnv(K_GDN_DEFERRED_ENV, nullptr);
      SetEnvironmentVariableA(K_GDN_DEFERRED_ENV, value);
      {
        const GdnDeferredLease lease(vulkanOnly);
        EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), value) << vulkanOnly;
      }
      EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), value) << vulkanOnly;
      EXPECT_EQ(processEnvValue(K_GDN_DEFERRED_ENV), value) << vulkanOnly;
    }
  }
}

TEST_F(GdnDeferredLeaseTest, ProcessEnvironmentOverwriteDuringALeaseIsKept) {
  {
    const GdnDeferredLease lease(true);
    SetEnvironmentVariableA(K_GDN_DEFERRED_ENV, "0");
  }
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "0");
  EXPECT_EQ(processEnvValue(K_GDN_DEFERRED_ENV), "0");
}

TEST_F(GdnDeferredLeaseTest, ProcessEnvironmentRemovalDuringALeaseIsKept) {
  setEnv(K_GDN_DEFERRED_ENV, "1");
  {
    const GdnDeferredLease lease(true);
    SetEnvironmentVariableA(K_GDN_DEFERRED_ENV, nullptr);
  }
  EXPECT_EQ(envValue(K_GDN_DEFERRED_ENV), "");
  EXPECT_EQ(processEnvValue(K_GDN_DEFERRED_ENV), "");
}
#endif

class LlamaLazyInitializeBackendTest : public ::testing::Test {
protected:
  std::string getTestBackendsDir() {
    return test_common::getTestBackendsDir().string();
  }
};

TEST_F(LlamaLazyInitializeBackendTest, InitializeWithEmptyDir) {
  bool result1 = LlamaLazyInitializeBackend::initialize("");
  EXPECT_TRUE(result1);

  bool result2 = LlamaLazyInitializeBackend::initialize("");
  EXPECT_FALSE(result2);
}

TEST_F(LlamaLazyInitializeBackendTest, InitializeWithBackendsDir) {
  std::string backendsDir = getTestBackendsDir();
  EXPECT_NO_THROW({
    bool result = LlamaLazyInitializeBackend::initialize(backendsDir);
    (void)result;
  });
}

TEST_F(LlamaLazyInitializeBackendTest, InitializeIdempotency) {
  std::string backendsDir = getTestBackendsDir();

  bool result1 = LlamaLazyInitializeBackend::initialize(backendsDir);
  bool result2 = LlamaLazyInitializeBackend::initialize(backendsDir);
  EXPECT_FALSE(result2);
}

TEST_F(LlamaLazyInitializeBackendTest, RefCountOperations) {
  LlamaLazyInitializeBackend::initialize("");

  EXPECT_NO_THROW({
    LlamaLazyInitializeBackend::incrementRefCount();
    LlamaLazyInitializeBackend::incrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
  });
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleConstruction) {
  std::string backendsDir = getTestBackendsDir();
  EXPECT_NO_THROW({ LlamaBackendsHandle handle(backendsDir); });
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleMoveConstruction) {
  std::string backendsDir = getTestBackendsDir();

  {
    LlamaBackendsHandle handle1(backendsDir);
    EXPECT_NO_THROW({ LlamaBackendsHandle handle2(std::move(handle1)); });
  }
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleMoveAssignment) {
  std::string backendsDir = getTestBackendsDir();

  {
    LlamaBackendsHandle handle1(backendsDir);
    LlamaBackendsHandle handle2("");
    EXPECT_NO_THROW({ handle2 = std::move(handle1); });
  }
}

TEST_F(LlamaLazyInitializeBackendTest, MultipleBackendsHandles) {
  std::string backendsDir = getTestBackendsDir();
  EXPECT_NO_THROW({
    LlamaBackendsHandle handle1(backendsDir);
    LlamaBackendsHandle handle2(backendsDir);
    LlamaBackendsHandle handle3(backendsDir);
  });
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleEmptyDir) {
  EXPECT_NO_THROW({ LlamaBackendsHandle handle(""); });
}

TEST_F(LlamaLazyInitializeBackendTest, BackendDirectoryTracking) {
  std::string backendsDir = getTestBackendsDir();

  bool result1 = LlamaLazyInitializeBackend::initialize(backendsDir);
  EXPECT_TRUE(result1);

  // Try to initialize with different directory - should return false and log
  // warning
  bool result2 = LlamaLazyInitializeBackend::initialize("/different/path");
  EXPECT_FALSE(result2);

  // Clean up
  LlamaLazyInitializeBackend::decrementRefCount();
  LlamaLazyInitializeBackend::decrementRefCount();
}

TEST_F(LlamaLazyInitializeBackendTest, RefCountReachesZero) {
  LlamaLazyInitializeBackend::initialize("");

  EXPECT_NO_THROW({
    LlamaLazyInitializeBackend::incrementRefCount();
    LlamaLazyInitializeBackend::incrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
  });

  bool canReinitialize = LlamaLazyInitializeBackend::initialize("");
  EXPECT_TRUE(canReinitialize);
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleSelfAssignment) {
  std::string backendsDir = getTestBackendsDir();

  {
    LlamaBackendsHandle handle(backendsDir);
    EXPECT_NO_THROW({ handle = std::move(handle); });
  }
}

TEST_F(LlamaLazyInitializeBackendTest, BackendsHandleNonOwning) {
  std::string backendsDir = getTestBackendsDir();
  EXPECT_NO_THROW({
    LlamaBackendsHandle handle1(backendsDir);
    LlamaBackendsHandle handle2(std::move(handle1));
  });
}

TEST_F(LlamaLazyInitializeBackendTest, DecrementRefCountWhenNotInitialized) {
  // Decrement when not initialized should not crash
  EXPECT_NO_THROW({
    LlamaLazyInitializeBackend::decrementRefCount();
    LlamaLazyInitializeBackend::decrementRefCount();
  });
}
