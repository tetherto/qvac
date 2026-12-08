# Addon CMake Template

This document proposes a shared `CMakeLists.txt` template for the QVAC native
inference addons and a strategy for keeping the addons in sync once the
boilerplate is extracted.

Use it when refactoring an addon's build, migrating an addon to the shared
`@qvac/fabric` runtime, or adding a new addon.

> Status: **Phase 1 complete**. The shared module
> (`cmake/qvac-addon/qvac-addon.cmake`) exists and every Phase 1 addon is
> migrated to it — `classification-ggml`, `vla-ggml`, `ocr-ggml`,
> `translation-nmtcpp`, `model-fit`, `embed-llamacpp` and `llm-llamacpp`. The CI
> drift guard described in "Keeping addons in sync" is not built yet.

## Background

Each addon under `packages/` ships a Bare native module built on the shared
`inference-addon-cpp` interface header via `cmake-bare` + `cmake-vcpkg`. The
addons were developed as independent repos and merged into the monorepo, so
their `CMakeLists.txt` files share a large boilerplate spine but have drifted in
small, mostly accidental ways.

Two forces make consolidation worthwhile now:

1. The boilerplate is copy-pasted ~40–60 lines per file across ~12 files, and
   several fixes (Android 16 KB page size, Apple `compiler-rt` `force_load`, the
   `if(TARGET ggml::…)` backend guard) were applied unevenly — latent bugs, not
   intentional differences.
2. The **fabric migration** (see [PR #3301][pr3301]) changes how the ggml
   runtime is linked. This removes the single largest drift-prone block (the
   per-addon ggml backend collection loop) and replaces it with a smaller,
   uniform "consume a shared prebuilt runtime" block. The template should be
   built around the post-migration form, not the legacy static-ggml form.

[pr3301]: https://github.com/tetherto/qvac/pull/3301

## The fabric migration changes the build shape

Legacy form: statically link ggml from the `qvac-fabric` vcpkg port and copy
every ggml backend into each addon's `prebuilds/`.

New form ([PR #3301][pr3301], `classification-ggml`): consume the `@qvac/fabric`
npm prebuild and dynamically link one shared `.bare` module. The runtime and its
backends ship **once** per process, not once per addon.

Concretely, relative to the legacy `classification-ggml/CMakeLists.txt`:

| Legacy | New |
|---|---|
| `find_package(ggml CONFIG REQUIRED)` | `set(qvac-fabric_DIR …/node_modules/@qvac/fabric/prebuilds/share/qvac-fabric/cmake)` + `find_package(qvac-fabric CONFIG REQUIRED)` + `qvac_addon_fabric_layout()` + `include_bare_module(<resolved specifier> qvac_fabric_target PREBUILD WORKING_DIRECTORY <resolved dir>)` |
| `foreach(_backend ${GGML_AVAILABLE_BACKENDS}) … INSTALL TARGET ggml::${_backend}` loop feeding `add_bare_module(… EXPORTS ${BACKEND_DL_LIBS})` | **deleted**; `add_bare_module(… EXPORTS)` (no exports) |
| `BACKENDS_SUBDIR = ${bare_target_value}/${module_name}` (per-addon) | **deleted**; the addon calls `qvac_fabric_load_backends()` and fabric finds its backends beside its own module (`prebuilds/<host>/qvac__fabric-<suffix>/`) |
| `target_link_libraries(${tgt} PRIVATE ggml::ggml ggml::ggml-base)` + conditional `ggml::ggml-cpu`; an engine library from a vcpkg port (the speech engines) exporting `ggml::*` in its link interface | `qvac_addon_use_fabric()` + `qvac_addon_link_fabric(${tgt} ${qvac_fabric_target})` import the matching platform package and link the addon module to Fabric and the shared core; `qvac_addon_speech_engines(whisper parakeet)` compiles checksum-pinned speech sources against npm headers, without any speech/ggml vcpkg dependency |
| `if(GGML_BACKEND_DL)` (read from the ggml vcpkg var) | `if((ANDROID OR UNIX OR WIN32) AND NOT APPLE)` (platform-derived; the ggml var no longer exists) |
| `vcpkg.json` depends on `qvac-fabric` | dependency removed; the addon declares `@qvac/fabric` and its platform packages (optional deps for desktop, optional peers for mobile) |
| test links `ggml::*` | test links `qvac-fabric::headers` + `${qvac_fabric_target}_module`, stages the `.bare` (under its SONAME `qvac__fabric-<suffix>@<major>.bare`) + backends next to the test exe, sets `$ORIGIN`/`@loader_path` rpath, links `bare_delay_load` on win32, and runs limited-ASan with `ASAN_OPTIONS=alloc_dealloc_mismatch=0:detect_leaks=0` |

Net effect on the template: the migration **shrinks** the common surface and
removes most of the drift-prone code, while adding a small, uniform runtime-
consumer block and a non-trivial test-harness staging block.

## Common vs. addon-specific

### Common spine (extract into shared helpers)

Present, in the same order, in essentially every addon:

- `cmake_minimum_required(VERSION 3.25)`.
- Options + vcpkg feature mapping (`BUILD_TESTING` / `ENABLE_COVERAGE` →
  `VCPKG_MANIFEST_FEATURES "tests"`).
- `find_package(cmake-bare …)` + `find_package(cmake-vcpkg …)` from
  `node_modules`.
- `VCPKG_OVERLAY_TRIPLETS` prepend of `../../vcpkg-overlays/triplets`.
- Android STL set before `project()`.
- libc++ on Linux (`-stdlib=libc++`) — the library, but not how it is linked:
  each target either imports the one runtime ggml-base owns or carries its own
  static copy, chosen per target by the two helpers below.
- lint-cpp sync (`configure_file` of `.clang-format` / `.clang-tidy` /
  `.valgrind.supp` / pre-commit hook).
- C++20 block (`CMAKE_CXX_STANDARD 20`, `EXTENSIONS OFF`, `PIC ON`).
- `WIN32` → `-DNOMINMAX -DWIN32_LEAN_AND_MEAN -DNOGDI`.
- `find_path(QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS …)`.
- ELF symbol hygiene: Linux `-Wl,--exclude-libs,ALL`, plus a version script
  narrowing the module's exports to the bare entry points
  (`cmake/qvac-addon/addon-symbols.map`).
- `JS_LOGGER` compile definition.

New shared blocks introduced by the fabric form (also extract):

- **Runtime discovery**: `set(qvac-fabric_DIR …)` + `find_package(qvac-fabric)`
  + `qvac_addon_fabric_layout()` + `include_bare_module`.
- **Core linkage**: headers and `GGML_SHARED` definitions on the addon library;
  Fabric and the three shared core targets on its module. Linux imports libc++
  from the versioned ggml-base provider. Apple retains static ggml in Fabric.
  Dynamic-backend builds require matching shared-core metadata; there is no
  fallback to the old Fabric-only layout.
- **Backend discovery in fabric**: no backends define; the addon calls
  `qvac_fabric_load_backends()` (or loads an explicit `backendsDir` it was
  given).
- **Platform-derived `GGML_BACKEND_DL`**.
- **Test-harness staging**: copy `.bare` and Fabric backends next to the test
  executable, plus sibling Windows core/CRT DLLs; set rpath and the Windows delay-load helper. This is **test-only** — the
  production addon build stages no backends (see note below).

> **The addon never packages ggml backends.** `add_bare_module(… EXPORTS)`
> exports nothing. Fabric loads the backends itself: `qvac_fabric_load_backends()`
> looks in `qvac__fabric-<suffix>/` beside the loaded fabric module (the platform
> package's `prebuilds/<host>/` on desktop) and falls back to the module's own
> directory, which is where bare-link flattens them in a mobile app.
> `$QVAC_FABRIC_BACKENDS_DIR` overrides both. The only backend copying in the
> package is the **test** harness staging backends next to the test binary.

### Addon-specific (keep as explicit customization points)

- Module name and `project()` languages.
- Source file list (`target_sources`).
- Extra upstream libs layered on top of fabric (e.g. `bergamot-translator`,
  `sentencepiece`/`protobuf`) and extra third-party deps (OpenCV, STB, picojson,
  nlohmann, concurrentqueue). The llama / libcommon / mtmd layer is not one of
  these — it lives inside fabric, so `qvac_addon_use_fabric()` plus
  `qvac_addon_link_fabric()` is the whole of it and no `llama::*` target is
  named by an addon.
- Addon-specific options and vcpkg features (`USE_BERGAMOT`, `USE_OPENCL`,
  `ENABLE_VULKAN`, …). Options that only selected a `qvac-fabric` port feature
  do not belong here any more: `VK_PROFILING` moved to `packages/fabric`, since
  the choice now applies to the one shared runtime rather than per consumer.
- Mobile static-link fallback where applicable.
- Genuinely exotic per-package logic (nmt's sentencepiece fallback chain,
  asr-ggml's Android strip, etc.) — handled by adding CMake
  after the shared calls, never hidden.

### Accidental drift the template eliminates

| Concern | Consequence if missing | Fix |
|---|---|---|
| `if(TARGET ggml::…)` backend guard | `add_bare_module` `get_target_property()` errors on some feature sets | Removed entirely by fabric form (no backend loop) |
| Android 16 KB page-size link flags | addon fails to load on Pixel 9-class devices | Applied unconditionally in `qvac_addon_finalize` |
| Apple `compiler-rt` `force_load` (Xcode 16 `__isPlatformVersionAtLeast`) | module aborts at first `@available` call | Applied unconditionally in `qvac_addon_finalize` |
| lint-cpp `.valgrind.supp` / pre-commit hook | inconsistent local dev hooks | Opt-in flags on `qvac_addon_project_setup` |
| The core's C++ runtime actually reaching the module | `-nostdlib++` links fine, the module loads, and typed `catch` silently stops matching anything that crossed the fabric boundary — a package-level `"Unknown error"` with no build or load diagnostic | `qvac_addon_finalize` runs `assert-fabric-cxx-runtime.cmake` on the built ELF, which reads the required version node from the linked ggml-base provider and fails the build if that provider exports no version node, or if the module imports its runtime unpinned or not at all |
| Module exports beyond the bare entry points | co-loaded addons can interpose each other's typeinfo and `inference-addon-cpp` statics under an `RTLD_GLOBAL` host | `addon-symbols.map` applied to every ELF module by `qvac_addon_finalize` |

> **The Android page-size and Apple `compiler-rt` fixes are folded into
> `qvac_addon_finalize` unconditionally** to normalize the drift: every migrated
> addon gets them, so none can silently regress. They are platform-guarded
> (`if(ANDROID)` / `if(APPLE)`), so they are no-ops where they don't apply. This
> is a deliberate **behavior change** for addons (like `classification-ggml`)
> that previously lacked them — that's the point. The Apple block resolves the
> exact `libclang_rt.<variant>.a` via `xcrun` and `FATAL_ERROR`s with an
> actionable message if Xcode's SDK is missing, matching the proven
> parakeet/tts implementation. They live in dedicated helpers
> (`qvac_addon_android_page_size` / `qvac_addon_apple_force_load_compiler_rt`)
> that `finalize` calls, so a rare addon that must opt out can call the pieces
> directly instead.

## Proposed shared module

Precedent already exists in-repo: `.clang-format` / `.clang-tidy` are kept in
sync by copying from a single `lint-cpp` source, and triplets are shared via
`../../vcpkg-overlays/triplets`. Extend that model to the build logic.

Location: a committed, versioned module at repo root, resolved the same way
triplets are.

```
cmake/qvac-addon/qvac-addon.cmake
```

Included from an addon via `../../cmake/qvac-addon/qvac-addon.cmake` (consistent
with the existing `../../vcpkg-overlays` relative path assumption).

Function surface (plain functions/macros, so nothing is locked away). The
pre-/post-`project()` helpers are **macros** because they must set directory-scope
state (`VCPKG_MANIFEST_FEATURES`, the vcpkg toolchain, `ANDROID_STL`,
`CMAKE_CXX_STANDARD`, the fabric target var) in the addon's own scope:

- `qvac_addon_preproject()` (macro) — pre-`project()` setup: `BUILD_TESTING` /
  `ENABLE_COVERAGE` options, `tests` vcpkg feature, `cmake-bare`/`cmake-vcpkg`,
  overlay triplets, Android STL, version stamp. Addon-specific options / vcpkg
  features are declared by the addon around this call (still before `project()`).
- `qvac_addon_project_setup([VALGRIND_SUPP] [PRE_COMMIT_HOOK])` (macro) — libc++
  on Linux, lint-cpp `.clang-format`/`.clang-tidy` sync (the `.valgrind.supp`
  file and pre-commit hook are opt-in), C++20 block, WIN32 defs.
- `qvac_addon_use_fabric()` (macro) — fabric discovery (`set(qvac-fabric_DIR …)`
  + `find_package` + `include_bare_module`). Sets `qvac_fabric_target` and
  `qvac_fabric_soname` in the caller's scope. `qvac_fabric_soname` is the
  runtime's file name on the build host, `qvac__fabric-<suffix>@<major>.bare`,
  with `<major>` read from the installed platform package.
- `qvac_addon_fabric_layout(<host> <base_dir> <out_specifier> <out_working_dir>
  <out_prebuilds>)` — locates the fabric runtime for `<host>`: always the
  platform package `@qvac/fabric`'s `#host-addon` names for it
  (`@qvac/fabric-<suffix>`, every iOS host sharing `@qvac/fabric-ios`), resolved
  from fabric's real path and then from the addon. A source-built fabric
  exposes its build there with `npm run link:platform`; a cross-built target
  the addon lists as an exact devDependency. Returns the `include_bare_module`
  specifier and working directory, and the platform package's `prebuilds`
  root. Requires `@qvac/fabric` >= 0.21.
- `qvac_addon_link_fabric(<addon_target> <fabric_target>)` — headers and shared-core
  compile definitions on the addon library; `${fabric_target}_module` and the
  shared core on its module. It calls `qvac_addon_import_fabric_cxx_runtime` on
  the module. The library also gets `<qvac-addon/fabric-bind.h>` and
  `QVAC_FABRIC_MODULE_NAME` (`qvac_fabric_soname`) for the addon's Fabric binding.
- `qvac_addon_link_fabric_server_context(<target>)` — for an addon that runs
  upstream llama.cpp's `server-context` (`@qvac/decision-ggml`): links only the
  `server-context` archive from the addon's own `qvac-fabric[llama,server-context]`
  vcpkg build, its other references resolving from the shared runtime. Fails
  configure unless that port is the one the installed `@qvac/fabric` records,
  and writes the port into a generated `<qvac-fabric-server-context-port.h>`
  (`QVAC_FABRIC_SERVER_CONTEXT_PORT`), which the addon compares with the loaded
  runtime's `qvac_fabric_port_version()`. Call after `qvac_addon_use_fabric()`.
  See `packages/fabric/INTEGRATION.md`.
- `qvac_addon_import_fabric_cxx_runtime(<target>)` — on non-Apple targets, links
  `qvac-fabric::ggml`, `qvac-fabric::ggml-base` and
  `qvac-fabric::ggml-vector-index` from the resolved platform package. Linux
  also uses `-nostdlib++` and records `qvac-fabric::ggml-base` as the provider
  for the post-build runtime assertion. ggml-base embeds libc++ and libc++abi
  and exports them under `QVAC_GGML_BASE_ABI_1`; Fabric and its consumers
  import that versioned surface. Android uses the NDK's shared libc++, Windows
  uses the shared MSVC CRT, and Apple retains static ggml in Fabric with system
  libc++. Applied by `qvac_addon_link_fabric` and
  `qvac_addon_stage_fabric_for_test`. See the
  [Fabric runtime contract](../../packages/fabric/README.md#architecture) and
  [shared-core regression guide](../../packages/fabric/test/regression/README.md#shared-core-packaging).
- `qvac_use_windows_shared_crt()` — selects `/MD` (`/MDd` for Debug) after
  `project()`, overriding bare-make's default. Applied by project setup.
- `qvac_check_windows_runtime(<directory>)` — on MSVC builds, compares the
  packaged Release CRT DLL file versions with the redistributables selected by
  the consumer's build tools. The selected STL runtime must also support the
  active compiler's MSVC compatibility version. Fabric's shared-core import
  calls this before linking; an older or missing packaged runtime fails
  configuration with instructions to update the runtime owner and consumer
  dependency floor, or use compatible tools.
- `qvac_install_windows_runtime(<destination>)` — runtime owners (Fabric and
  diffusion) validate and install the Release CRT DLLs beside their entry point.
  Debug CRTs are not redistributed; UCRT comes from Windows. App-local CRT
  servicing requires rebuilding and releasing the owner package. Updating the
  runner's tools alone does not update an existing npm release.
- `qvac_addon_static_cxx_runtime(<target>)` — Linux only: the other half of that
  choice, `-static-libstdc++`, for a target that does *not* link fabric and so
  has no runtime to import. Applied for you by `qvac_addon_add_fuzz_target` when
  `LINK_FABRIC` is omitted. Mutually exclusive with the helper above: both on one
  target leaves `-static-libstdc++` inert and the driver says so.
- `qvac_addon_finalize(<addon_target>)` — everything applied to
  every module: Linux `--exclude-libs,ALL`, `JS_LOGGER` define,
  platform-derived `GGML_BACKEND_DL`, and (via dedicated helpers it
  calls) the Android 16 KB page-size flags and Apple `compiler-rt` `force_load`.
  The two platform fixes are also exposed as standalone helpers
  (`qvac_addon_android_page_size` / `qvac_addon_apple_force_load_compiler_rt`)
  for the rare addon that needs to opt out of `finalize` and wire them by hand.
- `qvac_addon_stage_fabric_for_test(<test_target> <fabric_target>)` — test-only:
  `GGML_BACKEND_DL`/`GGML_BACKEND_DIR`, copy `qvac__fabric-<suffix>@<major>.bare` + glob fabric
  backends next to the test binary, set `$ORIGIN`/`@loader_path` rpath, link
  `bare_delay_load` on win32, and take ggml-base's C++ runtime on Linux so the test
  binary links the way the production module does. (ASan and coverage stay in the
  addon's test file.)

### Target template skeleton

```cmake
cmake_minimum_required(VERSION 3.25)

include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/qvac-addon/qvac-addon.cmake)
qvac_addon_preproject()

project(classification-ggml LANGUAGES C CXX)
qvac_addon_project_setup()

find_path(QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS
  "inference-addon-cpp/JsInterface.hpp" REQUIRED)
find_path(STB_INCLUDE_DIRS "stb_image.h" REQUIRED)          # addon-specific

qvac_addon_use_fabric()   # sets qvac_fabric_target

add_bare_module(classification-ggml EXPORTS)

target_sources(${classification-ggml} PRIVATE ...)          # addon-specific
target_include_directories(${classification-ggml} PRIVATE
  ${QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS} ${STB_INCLUDE_DIRS}
  ${PROJECT_SOURCE_DIR}/addon/src)

qvac_addon_link_fabric(${classification-ggml} ${qvac_fabric_target})
# addon-specific extra libs, if any:
# target_link_libraries(${classification-ggml} PRIVATE llama::llama ...)

qvac_addon_finalize(${classification-ggml})

if(BUILD_TESTING)
  find_package(GTest CONFIG REQUIRED)
  include(GoogleTest)
  enable_testing()
  add_subdirectory(test/unit)   # calls qvac_addon_stage_fabric_for_test(addon-test ${qvac_fabric_target})
endif()
```

### Binding fabric in the exports function

Windows delay-loads the fabric runtime, and Bare resolves it only on a thread
that is loading an addon. Every fabric consumer binds fabric in its exports
function, which runs inside `require.addon()`, so any later fabric call works
from any thread:

```cpp
#include <qvac-addon/fabric-bind.h>

js_value_t* exports(js_env_t* env, js_value_t* exports) {
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }
  // ...register functions...
}
```

On Windows `qvacAddonBindFabric()` binds every fabric import through
`__HrLoadAllImportsForDll`; elsewhere fabric loads with the addon and the call
does nothing.

## Keeping addons in sync

1. **Single source of truth + version stamp.** A `QVAC_ADDON_CMAKE_VERSION` in
   the module, echoed via `message(STATUS)` in `qvac_addon_preproject`, so drift
   is visible in build logs.
2. **CI drift guard.** A script (e.g. `scripts/check-addon-cmake.mjs`, run in the
   `on-pr-*` workflows) that asserts every migrated `packages/*/CMakeLists.txt`:
   - includes the shared module and calls `qvac_addon_finalize`, and
   - does **not** re-inline the extracted blocks — fail on sentinels like
     `__isPlatformVersionAtLeast`, `max-page-size=16384`, `--exclude-libs,ALL`,
     or a raw `GGML_AVAILABLE_BACKENDS` loop appearing outside
     `cmake/qvac-addon/`.
   This is the mechanism that actually prevents regression.
3. **Reuse the lint-cpp precedent** for parts already synced (`.clang-format` /
   `.clang-tidy`); the module just wraps the existing `configure_file` calls.
4. **Template file + scaffolder.** A `cmake/qvac-addon/CMakeLists.template.txt`
   (or a `qv-addon-*` skill) so new addons start from the canonical shape.
5. **Optional golden test.** Render the template with a fixture and diff it, so
   intentional template changes are reviewed deliberately.

## Phase 1 scope and sequencing

Phase 1 targets only the addons that build `qvac-fabric` from the vcpkg port
today (the direct consumers migrating to the `@qvac/fabric` npm prebuild). Other
ggml variants (whisper.cpp / parakeet / tts-cpp / stable-diffusion — separate
vcpkg ports) and the ONNX addons (being phased out) are **out of scope**.

Phase 1 packages (all migrated; none declares `qvac-fabric` in its `vcpkg.json`
any more, and each depends on `@qvac/fabric`'s `link:platform` in its
`project.json`):

- `packages/classification-ggml` — reference, [PR #3301][pr3301].
- `packages/vla-ggml`
- `packages/ocr-ggml`
- `packages/translation-nmtcpp`
- `packages/model-fit`
- `packages/embed-llamacpp`
- `packages/llm-llamacpp`

> The llama addons (`embed-llamacpp`, `llm-llamacpp`) previously consumed
> `llama::*` targets from the `qvac-fabric` port, so their migration also
> required `@qvac/fabric` to export the llama / libcommon / mtmd surface with
> ggml linked dynamically. It does: `qvac-fabric::headers` supplies the
> `include/` and `include/llama/` roots, and `symbols.map` exports the
> `llama_* / mtmd_* / ggml_* / gguf_*` C API plus the C++-linkage
> `common_* / string_* / json_schema_to_grammar` helpers. That is why they
> migrated last.

Sequencing principle: **template adoption == fabric migration**. Do not
templatize the dying static-ggml backend loop and then delete it; build the
shared module around the post-migration form and let each addon's fabric-
migration PR also be its template-adoption PR.

The order followed was: `classification-ggml` first (as the reference shape,
landing both the fabric migration and `cmake/qvac-addon/qvac-addon.cmake`), then
the remaining direct-ggml consumers, then the llama addons once fabric's llama
packaging was ready. `finalize` folds in the Android page-size + Apple
`compiler-rt` fixes unconditionally — a deliberate behavior change that
normalizes the drift, so addons that lacked them now get them.

`packages/fabric` builds the port into the shared runtime the others load. The
only addon that also declares the port is one that links upstream's
`server-context` from its own build of it, at the runtime's version;
`verify-qvac-fabric-lockstep` keeps every declaration on one version.

## Open questions

- Whether to ship the module inside the `cmake-bare` / `cmake-vcpkg` npm
  packages later, for consumption outside the monorepo. (Location is decided:
  repo-root `cmake/qvac-addon/`, consistent with `vcpkg-overlays/`.)
- When parakeet / tts migrate, they must **drop their inline** Android
  page-size + Apple `compiler-rt` blocks and rely on `finalize` (avoid
  double-application). Their extra Apple `-Wl,-exported_symbol` flags and
  `symbols.map` version-script stay addon-specific for now.
- Building the CI drift guard (`scripts/check-addon-cmake.mjs`). Phase 1 is
  complete without it, so it is now the only thing stopping re-inlined
  boilerplate from creeping back into a migrated addon.
