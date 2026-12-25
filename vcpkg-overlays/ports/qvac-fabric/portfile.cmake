vcpkg_from_github(
  OUT_SOURCE_PATH SOURCE_PATH
  REPO tetherto/qvac-fabric
  REF 85cc70dc5cb6da41747cc8c7249444704c53e6b7
  SHA512 c5a704a9d8d9fbc6e922a28a85f8abb5c92ede1cb0f0c15c2176605906597fa035a214707a92d3225655082820a40585ee5a5b620ac4944b3a77c172825e56bf
)

# Upstream CMake options only — passed through to vcpkg_cmake_configure.
vcpkg_check_features(
  OUT_FEATURE_OPTIONS FEATURE_OPTIONS
  FEATURES
    force-profiler FORCE_GGML_VK_PERF_LOGGER
    llama BUILD_LLAMA
    vector-index GGML_VECTOR_INDEX
    server-context QVAC_FABRIC_SERVER_CONTEXT
)

# server-context builds upstream's tools/server execution library on its own
# (no HTTP server, UI, CLI or executable). @qvac/decision-ggml builds this port
# with it and links the archive statically.
# It is part of the llama tree, so it needs the llama feature (common + mtmd).
if("server-context" IN_LIST FEATURES AND NOT "llama" IN_LIST FEATURES)
  message(FATAL_ERROR "qvac-fabric: the server-context feature requires the llama feature")
endif()

# Portfile-only feature flags (drive PLATFORM_OPTIONS; not upstream cache vars).
vcpkg_check_features(
  OUT_FEATURE_OPTIONS _PORTFILE_FEATURE_OPTIONS
  FEATURES
    gpu-backends BUILD_GPU_BACKENDS
    kleidiai BUILD_KLEIDIAI
    openmp BUILD_OPENMP
    hip-backend BUILD_HIP_BACKEND
    webgpu BUILD_WEBGPU
    cuda-backend BUILD_CUDA_BACKEND
    cuda-jetson-backend BUILD_CUDA_JETSON_BACKEND
    rpc-server BUILD_RPC_SERVER
    rpc-rdma BUILD_RPC_RDMA
    xdna-backend BUILD_XDNA_BACKEND
    coreml-ffn BUILD_COREML_FFN
)

# gpu-backends is default-on via default-features in vcpkg.json. CPU-only
# consumers (e.g. @qvac/classification-ggml) disable it with
# default-features:false (and re-add 'llama' if needed).
if(NOT BUILD_GPU_BACKENDS)
  message(STATUS "qvac-fabric: gpu-backends feature OFF — building CPU-only ggml (no Metal/Vulkan/CUDA/OpenCL)")
endif()

set(PLATFORM_OPTIONS)

if (VCPKG_TARGET_IS_ANDROID AND BUILD_GPU_BACKENDS)
  # The Android NDK ships only the C Vulkan headers; the ggml Vulkan backend
  # additionally needs the C++ bindings (vulkan.hpp) and SPIRV-Headers, which as
  # of b9840 ggml fetches itself via FetchContent (ggml/src/ggml-vulkan/CMakeLists.txt,
  # `if (ANDROID)` block). The registry vcpkg-cmake sets FETCHCONTENT_FULLY_DISCONNECTED=ON
  # globally, so allow the fetch here (same as the kleidiai path below).
  list(APPEND PLATFORM_OPTIONS -DFETCHCONTENT_FULLY_DISCONNECTED=OFF)
endif()

if(NOT BUILD_GPU_BACKENDS)
  # Force every GPU backend off explicitly, in case upstream defaults change.
  list(APPEND PLATFORM_OPTIONS
    -DGGML_METAL=OFF
    -DGGML_VULKAN=OFF
    -DGGML_CUDA=OFF
    -DGGML_OPENCL=OFF
  )
  if (VCPKG_TARGET_IS_IOS)
    # Same iOS BLAS/Accelerate gating as the GPU-on path; unrelated to the
    # CPU-vs-GPU split, an iOS-toolchain workaround for missing frameworks.
    list(APPEND PLATFORM_OPTIONS -DGGML_BLAS=OFF -DGGML_ACCELERATE=OFF)
  endif()
elseif (VCPKG_TARGET_IS_OSX OR VCPKG_TARGET_IS_IOS)
  list(APPEND PLATFORM_OPTIONS -DGGML_METAL=ON)
  if (VCPKG_TARGET_IS_IOS)
    list(APPEND PLATFORM_OPTIONS -DGGML_BLAS=OFF -DGGML_ACCELERATE=OFF)
  endif()
else()
  list(APPEND PLATFORM_OPTIONS -DGGML_VULKAN=ON)
endif()

# Core ML FFN sidecar, opt-in via 'coreml-ffn' (vcpkg.json limits it to macOS
# and iOS and pulls in gpu-backends and llama). Fabric links it against the
# Metal backend, which Apple builds link statically (no GGML_BACKEND_DL). The
# option also compiles GGML_METAL_CUSTOM_OPS into ggml-metal, so only consumers
# that run the sidecar request it. LLAMA_COREML stays off: no EmbeddingGemma
# sidecar.
if(BUILD_COREML_FFN)
  message(STATUS "qvac-fabric: coreml-ffn ON - building the Core ML FFN sidecar")
  list(APPEND PLATFORM_OPTIONS -DLLAMA_COREML_FFN=ON)
endif()

# Android: always build CPU variants (NEON_DOTPROD, NEON_I8MM, etc.) and CPU
# repacking. These are CPU-only runtime optimizations selected based on the
# device's SIMD capabilities at load time, completely orthogonal to the GPU
# backends. Bundling them is essential for good CPU inference performance on
# the wide range of arm64 devices the addons ship to. Requires GGML_BACKEND_DL
# to dispatch the variants at runtime; the existing #ifdef guard around
# `ggml_backend_load_all_from_path()` in ggml-backend-reg.cpp keeps the search
# scoped to the consumer's own prebuilds dir.
# Desktop Linux and Windows also need GGML_BACKEND_DL=ON so that GPU backends
# and CPU variants are runtime-loaded modules. This keeps optional backend DLL
# dependencies out of the core Windows module and lets CPU variant scoring pick
# the best instruction set at runtime.
if(VCPKG_TARGET_IS_ANDROID OR ((VCPKG_TARGET_IS_LINUX OR VCPKG_TARGET_IS_WINDOWS) AND BUILD_GPU_BACKENDS))
  # Without DL, the desktop build links a single static GPU backend and a
  # second backend cannot be stacked.
  # GGML_NATIVE is incompatible with DL, so CPU variants are dispatched via
  # GGML_CPU_ALL_VARIANTS instead. Consumers must ship the core ggml/llama libs
  # alongside their backend modules so the dynamically-linked .bare can resolve
  # them at load time.
  set(DL_BACKENDS ON)
  list(APPEND PLATFORM_OPTIONS
    -DGGML_BACKEND_DL=ON
    -DGGML_CPU_ALL_VARIANTS=ON
    -DGGML_CPU_REPACK=ON)
else()
  set(DL_BACKENDS OFF)
endif()

# HIP/ROCm backend — opt-in via the 'hip-backend' feature (Linux + AMD only).
# Only @qvac/vla-ggml requests it, so every other consumer builds with no HIP
# and gains no ROCm dependency. Builds libqvac-ggml-hip.so as a standalone DL
# module alongside Vulkan (GGML_BACKEND_DL is already ON above), so the addon
# dlopen's whichever GPU backend BackendSelection picks at runtime. The `hip`
# feature-dependency port forwards the system ROCm's find_package() configs.
#
# FAIL-SAFE: enable GGML_HIP only when a ROCm SDK is actually present. On a build
# host without ROCm we skip HIP and build Vulkan/CPU only — the build never
# hard-fails, and at runtime a missing HIP module just isn't loaded (the DL
# loader skips it) so BackendSelection falls back to Vulkan/CPU. Targets gfx1151
# (Strix Halo / Radeon 8060S); the HIP compiler + ROCM_PATH come from the build env.
# linux-x64 only: AMD GPU hosts (Strix Halo / gfx1151) are x86_64, and the ROCm
# dist is x64. On other arches (e.g. linux-arm64) HIP is skipped even if the
# feature is requested — no ROCm requirement, no build break.
if(VCPKG_TARGET_IS_LINUX AND VCPKG_TARGET_ARCHITECTURE STREQUAL "x64" AND BUILD_GPU_BACKENDS AND BUILD_HIP_BACKEND)
  # DETERMINISTIC: requesting hip-backend REQUIRES a ROCm SDK at build time. We
  # must NOT silently skip when ROCm is absent — a host-dependent skip yields a
  # no-HIP package with the SAME vcpkg ABI as a real HIP build, which the binary
  # cache then conflates (cache poisoning: a no-ROCm build caches a no-HIP
  # package that ROCm-equipped builds then restore). So ROCm present => HIP;
  # ROCm absent => hard error (don't request hip-backend on a host without ROCm).
  # The RUNTIME fail-safe is unchanged: an absent HIP module / non-AMD target is
  # simply not loaded and BackendSelection falls back to Vulkan/CPU.
  if(NOT (DEFINED ENV{ROCM_PATH} AND EXISTS "$ENV{ROCM_PATH}/lib/cmake/hip/hip-config.cmake"))
    message(FATAL_ERROR "qvac-fabric: hip-backend feature requires a ROCm SDK — set ROCM_PATH to a ROCm/TheRock install containing lib/cmake/hip/hip-config.cmake. Do not request hip-backend on a host without ROCm.")
  endif()
  message(STATUS "qvac-fabric: hip-backend ON — building GGML_HIP (gfx1151)")
  list(APPEND PLATFORM_OPTIONS
    -DGGML_HIP=ON
    -DAMDGPU_TARGETS=gfx1151
    -DCMAKE_HIP_ARCHITECTURES=gfx1151)
endif()

# CUDA backend, opt-in via 'cuda-backend': a runtime-loaded module beside Vulkan.
# vcpkg.json limits it to Linux x64/arm64 and Windows x64 and pulls in
# gpu-backends; 'cuda-jetson-backend' builds the CUDA 12.6 Jetson Orin variant.
# Requesting it without nvcc is an error, never a silent skip: a no-CUDA package
# would share the real CUDA build's binary-cache ABI.
if(BUILD_CUDA_BACKEND)
  # vcpkg does not hash the host nvcc, so the expected version lives here and a
  # new pin changes the port hash. x64 ships ggml's default CUDA 13 list plus
  # 80-real, minus 121a-real (DGX Spark is arm64 only) and 80-virtual: every
  # x64 sm_8x card runs the 80/86/89 cubins, and newer cards JIT the sm_90 PTX.
  # arm64 ships only the DGX Spark arch and Jetson Orin its own, since arm64
  # PCIe GPU servers are not supported. The semicolons stay escaped so vcpkg
  # passes one argument.
  if(BUILD_CUDA_JETSON_BACKEND)
    set(QVAC_CUDA_NVCC_VERSION "12.6.85")
    set(QVAC_CUDA_ARCHS "87-real")
    # Ships beside the CUDA 13 module, so it needs its own file name.
    set(QVAC_CUDA_MODULE_SUFFIX "-jetson")
  else()
    set(QVAC_CUDA_NVCC_VERSION "13.0.88")
    if(VCPKG_TARGET_ARCHITECTURE STREQUAL "arm64")
      set(QVAC_CUDA_ARCHS "121a-real")
    else()
      set(QVAC_CUDA_ARCHS "75-virtual\;80-real\;86-real\;89-real\;90-virtual\;120a-real")
    endif()
    set(QVAC_CUDA_MODULE_SUFFIX "")
  endif()
  # A provisioned toolkit (CUDACXX, then CUDA_PATH) wins over PATH and
  # /usr/local/cuda. On Windows vcpkg resets PATH unless VCPKG_KEEP_ENV_VARS
  # keeps it.
  if(NOT "$ENV{CUDACXX}" STREQUAL "")
    set(NVCC_EXECUTABLE "$ENV{CUDACXX}")
  else()
    find_program(NVCC_EXECUTABLE nvcc HINTS ENV CUDA_PATH PATHS /usr/local/cuda PATH_SUFFIXES bin REQUIRED)
  endif()
  execute_process(
    COMMAND "${NVCC_EXECUTABLE}" --version
    OUTPUT_VARIABLE QVAC_NVCC_VERSION_OUT
    COMMAND_ERROR_IS_FATAL ANY)
  string(REGEX MATCH "V([0-9]+\\.[0-9]+\\.[0-9]+)" _ "${QVAC_NVCC_VERSION_OUT}")
  set(QVAC_NVCC_VERSION "${CMAKE_MATCH_1}")
  # setup-cuda sets QVAC_CUDA_TOOLKIT and the qvac triplets hash it into the
  # ABI, so with it set only the pinned toolkit may build.
  if(NOT QVAC_NVCC_VERSION VERSION_EQUAL QVAC_CUDA_NVCC_VERSION)
    if(NOT "$ENV{QVAC_CUDA_TOOLKIT}" STREQUAL "")
      message(FATAL_ERROR "qvac-fabric: ${NVCC_EXECUTABLE} is CUDA ${QVAC_NVCC_VERSION}, port expects ${QVAC_CUDA_NVCC_VERSION}")
    endif()
    message(WARNING "qvac-fabric: building with unpinned CUDA ${QVAC_NVCC_VERSION}, port expects ${QVAC_CUDA_NVCC_VERSION}. Not for release builds.")
  endif()
  # Flash attention K/V cache type pairs: ggml's default list plus q8_0-q4_0,
  # f16-q8_0, f16-q4_0 and q4_1-q4_1. "all" pushes the win32-x64 and
  # linux-x64-cuda npm packages past the 190 MB publish cap.
  set(QVAC_CUDA_FA_QUANTS "q4_0-q4_0\;q8_0-q8_0\;f16-f16\;bf16-bf16\;f8_e4m3-f8_e4m3\;q8_0-q4_0\;f16-q8_0\;f16-q4_0\;q4_1-q4_1")
  message(STATUS "qvac-fabric: cuda-backend ON, nvcc ${NVCC_EXECUTABLE} (V${QVAC_NVCC_VERSION}), arch ${QVAC_CUDA_ARCHS}, FA quants ${QVAC_CUDA_FA_QUANTS}")

  list(APPEND PLATFORM_OPTIONS
    -DGGML_CUDA=ON
    "-DCMAKE_CUDA_ARCHITECTURES=${QVAC_CUDA_ARCHS}"
    "-DCMAKE_CUDA_COMPILER=${NVCC_EXECUTABLE}"
    -DGGML_CUDA_GRAPHS=ON
    -DGGML_CUDA_FA=ON
    "-DGGML_CUDA_FA_QUANTS=${QVAC_CUDA_FA_QUANTS}")
  if(QVAC_CUDA_MODULE_SUFFIX)
    list(APPEND PLATFORM_OPTIONS "-DGGML_CUDA_MODULE_SUFFIX=${QVAC_CUDA_MODULE_SUFFIX}")
  endif()
  # CUTLASS block-scaled MXFP4/NVFP4 matmuls for Blackwell (sm_120f/sm_121f),
  # used at run time only on those GPUs. It needs CUDA 12.9+, so the Jetson
  # 12.6 module is left out. FetchContent is disconnected, so vcpkg fetches
  # the headers, and the tag must match the one fabric pins.
  if(NOT BUILD_CUDA_JETSON_BACKEND)
    set(QVAC_CUTLASS_REF "v4.7.0")
    file(READ "${SOURCE_PATH}/ggml/src/ggml-cuda/CMakeLists.txt" _qvac_cuda_cmake)
    string(REGEX MATCH "cutlass\\.git[ \t\r\n]+GIT_TAG[ \t]+([^ \t\r\n]+)" _ "${_qvac_cuda_cmake}")
    if(NOT CMAKE_MATCH_1 STREQUAL QVAC_CUTLASS_REF)
      message(FATAL_ERROR "qvac-fabric: fabric pins CUTLASS '${CMAKE_MATCH_1}', port fetches ${QVAC_CUTLASS_REF}")
    endif()
    vcpkg_from_github(
      OUT_SOURCE_PATH QVAC_CUTLASS_SOURCE_PATH
      REPO NVIDIA/cutlass
      REF ${QVAC_CUTLASS_REF}
      SHA512 0725370991c997c1285e205f3ead58e2bb234974e50073a59698cb4f960aeffc2f70c15765c746826bd30d8a88ae5a2b26011878120196ba40dc65f739ab5b8f
    )
    list(APPEND PLATFORM_OPTIONS
      -DGGML_CUDA_CUTLASS=ON
      "-DFETCHCONTENT_SOURCE_DIR_CUTLASS=${QVAC_CUTLASS_SOURCE_PATH}")
  endif()
  # Fabric's NVRTC pass fuses each graph's elementwise ops into generated
  # kernels (GGML_CUDA_NVRTC_FUSION=0 turns it off at run time). The module
  # then links NVRTC beside cudart and cuBLAS, so the toolkit must include it,
  # and caches the kernels under ~/.cache/ggml-nvrtc, or %LOCALAPPDATA%\ggml-nvrtc
  # on Windows, where nvrtc64_*.dll loads from the same %CUDA_PATH%\bin\x64 as
  # cudart. CUDA 13 only: the Jetson module is not built with it.
  if((VCPKG_TARGET_IS_LINUX OR VCPKG_TARGET_IS_WINDOWS) AND NOT BUILD_CUDA_JETSON_BACKEND)
    list(APPEND PLATFORM_OPTIONS -DGGML_CUDA_NVRTC_FUSION=ON)
  endif()
  # The CUDA host compiler and -allow-unsupported-compiler come from the
  # consumer's toolchain, e.g. qvac's linux-clang.cmake.
  if(VCPKG_TARGET_IS_LINUX AND BUILD_CUDA_JETSON_BACKEND)
    # ggml compresses the kernels only for CUDA 12.8+, so the 12.6 Jetson
    # module would otherwise ship them uncompressed. Setting CMAKE_CUDA_FLAGS
    # replaces the toolchain's CMAKE_CUDA_FLAGS_INIT, so repeat its flag.
    list(APPEND PLATFORM_OPTIONS
      "-DCMAKE_CUDA_FLAGS=-allow-unsupported-compiler -Xfatbin=-compress-all")
  endif()
endif()

include("${CMAKE_CURRENT_LIST_DIR}/spark-attention.cmake")

# XDNA (AMD NPU) backend, opt-in via 'xdna-backend': a runtime-loaded module
# importing the shared GGML core, with its own embedded CPU backend.
# Requesting it without XRT or IRON is an error, never a silent skip: ggml skips
# the kernels when IRON is missing, and a module without them would share the
# real build's binary-cache ABI. The xrt port checks XRT and, through its
# vcpkg-port-config.cmake, sets XRT_ROOT and XRT_XCLBINUTIL here.
# Consumers must track XILINX_XRT and the XRT config in their triplet ABI
# (see usage); this module embeds the absolute XRT library path.
if(BUILD_XDNA_BACKEND)
  if(NOT DL_BACKENDS)
    message(FATAL_ERROR "qvac-fabric: xdna-backend needs the GGML_BACKEND_DL build (Linux x64 with gpu-backends)")
  endif()
  if(NOT XRT_XCLBINUTIL OR NOT EXISTS "${XRT_XCLBINUTIL}")
    message(FATAL_ERROR "qvac-fabric: xdna-backend found no xclbinutil from the xrt port (XRT_ROOT '${XRT_ROOT}')")
  endif()
  set(QVAC_XDNA_IRON_PYTHON "$ENV{QVAC_XDNA_IRON_PYTHON}")
  if(QVAC_XDNA_IRON_PYTHON STREQUAL "")
    message(FATAL_ERROR "qvac-fabric: xdna-backend requires QVAC_XDNA_IRON_PYTHON, a Python interpreter with IRON (mlir-aie + llvm-aie) to compile the NPU kernels.")
  endif()
  execute_process(
    COMMAND "${QVAC_XDNA_IRON_PYTHON}" -c "import aie.iron, aie.helpers.taplib, aie.iron.kernels"
    RESULT_VARIABLE _qvac_iron_result
    ERROR_VARIABLE _qvac_iron_error)
  if(NOT _qvac_iron_result EQUAL 0)
    message(FATAL_ERROR "qvac-fabric: ${QVAC_XDNA_IRON_PYTHON} cannot import IRON:\n${_qvac_iron_error}")
  endif()
  message(STATUS "qvac-fabric: xdna-backend ON, XRT ${XRT_ROOT}, IRON ${QVAC_XDNA_IRON_PYTHON}")
  get_filename_component(_qvac_xrt_bin "${XRT_XCLBINUTIL}" DIRECTORY)
  vcpkg_add_to_path(PREPEND "${_qvac_xrt_bin}")
  list(APPEND PLATFORM_OPTIONS
    -DGGML_XDNA=ON
    -DGGML_XDNA_BUILD_KERNELS=ON
    -DGGML_XDNA_BUILD_TESTS=OFF
    "-DGGML_XDNA_GEMM_PYTHON=${QVAC_XDNA_IRON_PYTHON}"
    "-DQVAC_XRT_ROOT=${XRT_ROOT}")
  set(X_VCPKG_RPATH_KEEP_SYSTEM_PATHS ON)
endif()

if(VCPKG_TARGET_IS_ANDROID AND BUILD_KLEIDIAI)
  message(STATUS "qvac-fabric: kleidiai feature ON — building with ARM KleidiAI optimized kernels")
  # ggml only vendors KleidiAI via FetchContent; registry vcpkg-cmake sets
  # FETCHCONTENT_FULLY_DISCONNECTED=ON globally, so allow the download here.
  list(APPEND PLATFORM_OPTIONS
    -DGGML_CPU_KLEIDIAI=ON
    -DFETCHCONTENT_FULLY_DISCONNECTED=OFF
  )
endif()

if(VCPKG_TARGET_IS_ANDROID AND BUILD_OPENMP)
  message(STATUS "qvac-fabric: OpenMP for Android enabled")
  list(APPEND PLATFORM_OPTIONS -DGGML_OPENMP=ON)
else()
  message(STATUS "qvac-fabric: OpenMP Disabled")
  list(APPEND PLATFORM_OPTIONS -DGGML_OPENMP=OFF)
endif()

if (VCPKG_TARGET_IS_ANDROID AND BUILD_GPU_BACKENDS)
  list(APPEND PLATFORM_OPTIONS -DGGML_OPENCL=ON)
endif()

# WebGPU rides on the dawn port from the official registry (Dawn built from
# source under the same triplet, so a clang/libc++ triplet never links a
# libstdc++-built Dawn). Orthogonal to gpu-backends: it is the speech stack's
# opt-in backend and lands as one more runtime-loaded module under
# GGML_BACKEND_DL. ggml-webgpu embeds its WGSL shaders with a Python script at
# configure time, hence the explicit interpreter.
set(WEBGPU_OPTIONS -DGGML_WEBGPU=OFF)
if(BUILD_WEBGPU)
  vcpkg_find_acquire_program(PYTHON3)
  set(WEBGPU_OPTIONS -DGGML_WEBGPU=ON "-DPython3_EXECUTABLE=${PYTHON3}")
endif()

if(BUILD_GPU_BACKENDS AND NOT VCPKG_TARGET_IS_OSX AND NOT VCPKG_TARGET_IS_IOS)
  if(VCPKG_TARGET_IS_WINDOWS AND NOT VCPKG_TARGET_IS_MINGW)
    string(APPEND VCPKG_C_FLAGS " /I${CURRENT_INSTALLED_DIR}/include")
    string(APPEND VCPKG_CXX_FLAGS " /I${CURRENT_INSTALLED_DIR}/include")
  else()
    string(APPEND VCPKG_C_FLAGS " -isystem ${CURRENT_INSTALLED_DIR}/include")
    string(APPEND VCPKG_CXX_FLAGS " -isystem ${CURRENT_INSTALLED_DIR}/include")
  endif()
endif()

set(LLAMA_OPTIONS)
if("llama" IN_LIST FEATURES)
  list(APPEND LLAMA_OPTIONS -DLLAMA_MTMD=ON)
else()
  list(APPEND LLAMA_OPTIONS
    -DLLAMA_MTMD=OFF
    -DLLAMA_BUILD_COMMON=OFF
  )
endif()

set(BUILD_RPC_SERVER_TOOL OFF)
if(BUILD_RPC_SERVER)
  if(NOT BUILD_LLAMA)
    message(FATAL_ERROR "qvac-fabric: rpc-server feature requires the llama feature so the tools tree can be configured")
  else()
    set(BUILD_RPC_SERVER_TOOL ON)
  endif()
endif()

set(BUILD_RPC_RDMA_TRANSPORT OFF)
if(BUILD_RPC_RDMA)
  if(NOT VCPKG_TARGET_IS_LINUX)
    message(FATAL_ERROR "qvac-fabric: rpc-rdma feature is supported only on Linux because qvac-fabric RDMA uses libibverbs.")
  endif()

  message(STATUS "qvac-fabric: rpc-rdma feature ON - requiring system libibverbs")
  set(BUILD_RPC_RDMA_TRANSPORT ON)

  # The RPC module loads librdmacm at run time, so building it needs only
  # rdma_cma.h. Fetch that header instead of requiring librdmacm-dev, which the
  # self-hosted runners cannot install. v39.0 is Ubuntu 22.04's rdma-core.
  # A build without DL links librdmacm and still needs the system package.
  if(DL_BACKENDS)
    vcpkg_from_github(
      OUT_SOURCE_PATH QVAC_RDMA_CORE_SOURCE_PATH
      REPO linux-rdma/rdma-core
      REF v39.0
      SHA512 a003cae24cff6791a6281b1ab7cc1823fb08a74e03231bf846f8ebbd5fa447c8dd900357493108f6a2b22fd5dabd657fe42e1ce2f65a01746ce47a3222815459
    )
    set(QVAC_RDMACM_INCLUDE_DIR "${CURRENT_BUILDTREES_DIR}/rdmacm-include")
    file(COPY "${QVAC_RDMA_CORE_SOURCE_PATH}/librdmacm/rdma_cma.h"
      DESTINATION "${QVAC_RDMACM_INCLUDE_DIR}/rdma")
    string(APPEND VCPKG_CXX_FLAGS " -isystem ${QVAC_RDMACM_INCLUDE_DIR}")
    # Satisfies fabric's find_library check; a DL module does not link it.
    list(APPEND PLATFORM_OPTIONS -DRDMACM_LIB:STRING=rdmacm)
  endif()
else()
  message(STATUS "qvac-fabric: rpc-rdma feature OFF - building RPC over TCP only")
endif()

vcpkg_cmake_configure(
  SOURCE_PATH "${SOURCE_PATH}"
  DISABLE_PARALLEL_CONFIGURE
  OPTIONS
    -DGGML_NATIVE=OFF
    -DGGML_CCACHE=OFF
    -DGGML_LLAMAFILE=OFF
    -DGGML_RPC=ON
    -DGGML_RPC_RDMA=${BUILD_RPC_RDMA_TRANSPORT}
    -DLLAMA_CURL=OFF
    -DLLAMA_OPENSSL=OFF
    -DLLAMA_BUILD_TESTS=OFF
    -DLLAMA_BUILD_TOOLS=${BUILD_RPC_SERVER_TOOL}
    -DLLAMA_TOOLS_INSTALL=${BUILD_RPC_SERVER_TOOL}
    -DLLAMA_BUILD_EXAMPLES=OFF
    -DLLAMA_BUILD_SERVER=OFF
    -DLLAMA_BUILD_APP=OFF
    -DMTMD_VIDEO=OFF
    -DLLAMA_ALL_WARNINGS=OFF
    ${LLAMA_OPTIONS}
    ${PLATFORM_OPTIONS}
    ${WEBGPU_OPTIONS}
    ${FEATURE_OPTIONS}
)

vcpkg_cmake_install()
vcpkg_cmake_config_fixup(
  PACKAGE_NAME ggml)

if(BUILD_CUDA_BACKEND)
  set(QVAC_CUDA_MODULE "${CURRENT_PACKAGES_DIR}/lib/${VCPKG_TARGET_SHARED_LIBRARY_PREFIX}qvac-ggml-cuda${QVAC_CUDA_MODULE_SUFFIX}${VCPKG_TARGET_SHARED_LIBRARY_SUFFIX}")
  if(NOT EXISTS "${QVAC_CUDA_MODULE}")
    message(FATAL_ERROR "qvac-fabric: expected CUDA module was not installed at ${QVAC_CUDA_MODULE}")
  endif()
endif()

# The shared base exports libc++; CUDA keeps private static libstdc++ and
# XDNA imports the system GNU runtime. Validate the installed binary imports.
if(VCPKG_TARGET_IS_LINUX AND DL_BACKENDS)
  include("${CMAKE_CURRENT_LIST_DIR}/qvac-check-cxx-runtime.cmake")
  file(GLOB QVAC_MODULES
    "${CURRENT_PACKAGES_DIR}/lib/*.so"
    "${CURRENT_PACKAGES_DIR}/debug/lib/*.so")
  set(QVAC_RUNTIME_OPTIONS)
  if(BUILD_XDNA_BACKEND)
    list(APPEND QVAC_RUNTIME_OPTIONS WITH_XDNA)
  endif()
  include("${CMAKE_CURRENT_LIST_DIR}/qvac-check-shared-core.cmake")
  qvac_check_shared_core(${QVAC_RUNTIME_OPTIONS} ${QVAC_MODULES})

  # The release modules ship in the npm platform packages, which npm caps in
  # size. dlopen needs only the dynamic symbols, so drop the static symbol
  # table; debug modules keep theirs.
  find_program(QVAC_STRIP NAMES llvm-strip strip REQUIRED)
  file(GLOB QVAC_RELEASE_MODULES "${CURRENT_PACKAGES_DIR}/lib/libqvac-ggml-*.so")
  foreach(_qvac_module IN LISTS QVAC_RELEASE_MODULES)
    execute_process(
      COMMAND "${QVAC_STRIP}" --strip-unneeded "${_qvac_module}"
      COMMAND_ERROR_IS_FATAL ANY)
  endforeach()
endif()

if(BUILD_LLAMA)
  vcpkg_cmake_config_fixup(PACKAGE_NAME llama)
endif()

if(BUILD_RPC_SERVER_TOOL)
  vcpkg_copy_tools(TOOL_NAMES ggml-rpc-server AUTO_CLEAN)
endif()

vcpkg_copy_pdbs()
vcpkg_fixup_pkgconfig()


if(BUILD_LLAMA)
  file(MAKE_DIRECTORY "${CURRENT_PACKAGES_DIR}/tools/${PORT}")
  file(RENAME "${CURRENT_PACKAGES_DIR}/bin/convert_hf_to_gguf.py" "${CURRENT_PACKAGES_DIR}/tools/${PORT}/convert-hf-to-gguf.py")
  file(INSTALL "${SOURCE_PATH}/gguf-py" DESTINATION "${CURRENT_PACKAGES_DIR}/tools/${PORT}")
  file(RENAME "${CURRENT_PACKAGES_DIR}/bin/vulkan_profiling_analyzer.py" "${CURRENT_PACKAGES_DIR}/tools/${PORT}/vulkan_profiling_analyzer.py")
endif()

if (NOT VCPKG_BUILD_TYPE)
  file(REMOVE "${CURRENT_PACKAGES_DIR}/debug/bin/convert_hf_to_gguf.py")
endif()

if(BUILD_XDNA_BACKEND)
  # ggml-xdna also adds /opt/xilinx/xrt to CMAKE_PREFIX_PATH; XRT has to come
  # through the xrt port, which is what the package's ABI records.
  foreach(_qvac_cfg IN ITEMS rel dbg)
    set(_qvac_cache "${CURRENT_BUILDTREES_DIR}/${TARGET_TRIPLET}-${_qvac_cfg}/CMakeCache.txt")
    if(EXISTS "${_qvac_cache}")
      foreach(_qvac_pkg IN ITEMS xrt AIEBU)
        string(TOLOWER "${_qvac_pkg}" _qvac_share)
        file(STRINGS "${_qvac_cache}" _qvac_dir REGEX "^${_qvac_pkg}_DIR:")
        string(REGEX REPLACE "^${_qvac_pkg}_DIR:[A-Z]+=" "" _qvac_dir "${_qvac_dir}")
        if(NOT _qvac_dir STREQUAL "${CURRENT_INSTALLED_DIR}/share/${_qvac_share}")
          message(FATAL_ERROR "qvac-fabric: the XDNA configure found ${_qvac_pkg} at '${_qvac_dir}', not through the xrt port")
        endif()
      endforeach()
    endif()
  endforeach()

  set(QVAC_XDNA_MODULE "${VCPKG_TARGET_SHARED_LIBRARY_PREFIX}qvac-ggml-xdna${VCPKG_TARGET_SHARED_LIBRARY_SUFFIX}")
  foreach(_qvac_cfg IN ITEMS rel dbg)
    set(_qvac_build_dir "${CURRENT_BUILDTREES_DIR}/${TARGET_TRIPLET}-${_qvac_cfg}")
    if(NOT EXISTS "${_qvac_build_dir}")
      continue()
    endif()
    if(_qvac_cfg STREQUAL "rel")
      set(_qvac_prefix "${CURRENT_PACKAGES_DIR}")
    else()
      set(_qvac_prefix "${CURRENT_PACKAGES_DIR}/debug")
    endif()
    if(NOT EXISTS "${_qvac_prefix}/lib/${QVAC_XDNA_MODULE}")
      message(FATAL_ERROR "qvac-fabric: expected XDNA module was not installed at ${_qvac_prefix}/lib/${QVAC_XDNA_MODULE}")
    endif()
    # The backend loads these two under a design-tagged name.
    foreach(_qvac_stem IN ITEMS fused_layer gemv_n32_r4_c8)
      file(GLOB _qvac_tagged "${_qvac_prefix}/lib/${_qvac_stem}_*.xclbin")
      if(NOT _qvac_tagged)
        message(FATAL_ERROR "qvac-fabric: the XDNA kernel ${_qvac_stem} was not installed in ${_qvac_prefix}/lib")
      endif()
    endforeach()
  endforeach()

  # Export the kernel list beside the normal GGML backend targets.
  file(GLOB QVAC_XDNA_KERNELS RELATIVE "${CURRENT_PACKAGES_DIR}/lib"
    "${CURRENT_PACKAGES_DIR}/lib/*.xclbin" "${CURRENT_PACKAGES_DIR}/lib/*.insts.bin")
  string(CONFIGURE [=[
get_filename_component(_ggml_xdna_prefix "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)
# The kernel artifacts the module loads; ship them next to it.
set(GGML_XDNA_KERNEL_FILES "@QVAC_XDNA_KERNELS@")
list(TRANSFORM GGML_XDNA_KERNEL_FILES PREPEND "${_ggml_xdna_prefix}/lib/")
unset(_ggml_xdna_prefix)
]=] QVAC_XDNA_TARGETS @ONLY)
  file(WRITE "${CURRENT_PACKAGES_DIR}/share/ggml/ggml-xdna-targets.cmake" "${QVAC_XDNA_TARGETS}")
  vcpkg_replace_string("${CURRENT_PACKAGES_DIR}/share/ggml/ggml-config.cmake"
    "check_required_components(ggml)"
    "include(\"\${CMAKE_CURRENT_LIST_DIR}/ggml-xdna-targets.cmake\")\n\ncheck_required_components(ggml)")
endif()

file(REMOVE_RECURSE "${CURRENT_PACKAGES_DIR}/debug/include")
file(REMOVE_RECURSE "${CURRENT_PACKAGES_DIR}/debug/share")

# Intentional mixed linkage: the dynamic-backend core overrides the static triplet.
# https://learn.microsoft.com/en-us/vcpkg/reference/policies#vcpkg_policy_dlls_in_static_library
if(DL_BACKENDS AND VCPKG_LIBRARY_LINKAGE STREQUAL "static")
  set(VCPKG_POLICY_DLLS_IN_STATIC_LIBRARY enabled)
endif()

# Runtime-loaded backend MODULEs install in lib; shared core DLLs stay in bin.
if(VCPKG_TARGET_IS_WINDOWS AND DL_BACKENDS)
  set(VCPKG_POLICY_ALLOW_DLLS_IN_LIB enabled)
endif()

if (VCPKG_LIBRARY_LINKAGE MATCHES "static" AND NOT DL_BACKENDS)
  file(REMOVE_RECURSE "${CURRENT_PACKAGES_DIR}/bin")
  file(REMOVE_RECURSE "${CURRENT_PACKAGES_DIR}/debug/bin")
endif()

# Tool relocation can leave empty bin directories; keep directories with DLLs.
foreach(_qvac_bin_dir IN ITEMS "${CURRENT_PACKAGES_DIR}/bin" "${CURRENT_PACKAGES_DIR}/debug/bin")
  if(IS_DIRECTORY "${_qvac_bin_dir}")
    file(GLOB _qvac_bin_contents "${_qvac_bin_dir}/*")
    if(NOT _qvac_bin_contents)
      file(REMOVE_RECURSE "${_qvac_bin_dir}")
    endif()
  endif()
endforeach()

set(QVAC_LICENSE_FILES "${SOURCE_PATH}/LICENSE")
if(QVAC_CUTLASS_SOURCE_PATH)
  list(APPEND QVAC_LICENSE_FILES "${QVAC_CUTLASS_SOURCE_PATH}/LICENSE.txt")
endif()
if(QVAC_RDMA_CORE_SOURCE_PATH)
  list(APPEND QVAC_LICENSE_FILES "${QVAC_RDMA_CORE_SOURCE_PATH}/COPYING.BSD_MIT")
endif()
if(SPARK_FLASH_SOURCE_PATH)
  file(MAKE_DIRECTORY "${CURRENT_PACKAGES_DIR}/share/${PORT}")
  foreach(notice IN ITEMS flash-attention.txt cutlass-spark.txt)
    set(installed_notice "${CURRENT_PACKAGES_DIR}/share/licenses/ggml/${notice}")
    if(NOT EXISTS "${installed_notice}")
      message(FATAL_ERROR "qvac-fabric: the Spark CUDA module is missing ${notice}")
    endif()
    set(package_notice "${CURRENT_PACKAGES_DIR}/share/${PORT}/${notice}")
    file(RENAME "${installed_notice}" "${package_notice}")
    list(APPEND QVAC_LICENSE_FILES "${package_notice}")
  endforeach()
  foreach(license_directory IN ITEMS
      "${CURRENT_PACKAGES_DIR}/share/licenses/ggml"
      "${CURRENT_PACKAGES_DIR}/share/licenses")
    file(GLOB remaining_licenses "${license_directory}/*")
    if(NOT remaining_licenses)
      file(REMOVE_RECURSE "${license_directory}")
    endif()
  endforeach()
endif()
if(BUILD_XDNA_BACKEND)
  list(APPEND QVAC_LICENSE_FILES
    "${SOURCE_PATH}/ggml/src/ggml-xdna/LICENSE"
    "${SOURCE_PATH}/ggml/src/ggml-xdna/LICENSES/Apache-2.0-WITH-LLVM-exception.txt"
    "${SOURCE_PATH}/ggml/src/ggml-xdna/THIRD_PARTY_NOTICES")
endif()
vcpkg_install_copyright(FILE_LIST ${QVAC_LICENSE_FILES})

file(INSTALL "${CMAKE_CURRENT_LIST_DIR}/usage" DESTINATION "${CURRENT_PACKAGES_DIR}/share/${PORT}")
