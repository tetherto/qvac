# Installation

This page covers the supported platforms, the Bare runtime prerequisite, and
how the native prebuilds reach desktop and mobile apps.

## Supported platforms

| Platform | Architecture | Min Version | Status | GPU Support |
|----------|-------------|-------------|--------|-------------|
| macOS | arm64, x64 | 14.0+ | ✅ Tier 1 | Metal |
| iOS | arm64 | 17.0+ | ✅ Tier 1 | Metal |
| Linux | arm64, x64 | Ubuntu-22+ | ✅ Tier 1 | Vulkan; CUDA |
| Android | arm64 | 12+ | ✅ Tier 1 | Vulkan, OpenCL (Adreno) |
| Windows | x64 | 10+ | ✅ Tier 1 | Vulkan; CUDA |

## Bare runtime

Make sure the Bare runtime is installed:

```bash
npm install -g bare bare-make
bare -v   # must satisfy package.json engines.bare
```

Then install the package with `npm install @qvac/asr-ggml`.

## Platform packages

`@qvac/asr-ggml` is a meta package that ships the JavaScript wrapper only.
The native prebuild for each desktop host lives in a version-locked platform
package selected at install time through `os`/`cpu` filtered
`optionalDependencies`:

| Host | Package |
| --- | --- |
| linux-x64 (glibc) | `@qvac/asr-ggml-linux-x64` |
| linux-arm64 (glibc) | `@qvac/asr-ggml-linux-arm64` |
| darwin-arm64 | `@qvac/asr-ggml-darwin-arm64` |
| darwin-x64 | `@qvac/asr-ggml-darwin-x64` |
| win32-x64 | `@qvac/asr-ggml-win32-x64` |

Do not depend on desktop platform packages directly. Supported installers are
npm 7+, pnpm, bun, and Yarn Berry. Yarn v1 and `--omit=optional` installs skip
the platform package and fail at require time, and at `bare-pack` time, naming
the missing package. Each platform package is an ordinary Bare addon whose
`prebuilds/<host>/` holds the native module. The ggml runtime it links and the
dynamically loaded ggml backends ship in the matching `@qvac/fabric-<host>`
platform package, which `@qvac/fabric` installs the same way. A source build
becomes loadable once `npm run link:platform` (run by `npm run build:native`) stages it
as the host's platform package in `node_modules/`.

## Mobile apps

Mobile targets are cross-built, so no install host ever matches their `os`,
and `optionalDependencies` filtering can never select them. Mobile
applications must declare the target's platform package as a direct
dependency, pinned to the exact `@qvac/asr-ggml` version:

| Target | Package |
| --- | --- |
| android-arm64 | `@qvac/asr-ggml-android-arm64` |
| ios (device + simulators) | `@qvac/asr-ggml-ios` |

```json
{
  "dependencies": {
    "@qvac/asr-ggml": "x.y.z",
    "@qvac/asr-ggml-android-arm64": "x.y.z"
  }
}
```

The runtime follows the same rule: Android and iOS apps also add
`@qvac/fabric` and `@qvac/fabric-android-arm64` or `@qvac/fabric-ios` as
direct dependencies at the same exact version.
