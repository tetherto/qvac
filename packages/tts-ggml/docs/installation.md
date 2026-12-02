# Installation

This page covers how the native prebuilds reach your app: the desktop
platform packages that npm selects for you, the platform package a mobile app
must declare itself, and how a source build becomes loadable. For the ggml
runtime they load, see
[The shared `@qvac/fabric` runtime](gpu-and-backends.md#the-shared-qvacfabric-runtime).

## Desktop platform packages

`@qvac/tts-ggml` is a meta package that ships the JavaScript wrapper only.
The native prebuild for each desktop host lives in a version-locked platform
package selected at install time through `os`/`cpu` filtered
`optionalDependencies`:

| Host | Package |
| --- | --- |
| linux-x64 (glibc) | `@qvac/tts-ggml-linux-x64` |
| linux-arm64 (glibc) | `@qvac/tts-ggml-linux-arm64` |
| darwin-arm64 | `@qvac/tts-ggml-darwin-arm64` |
| darwin-x64 | `@qvac/tts-ggml-darwin-x64` |
| win32-x64 | `@qvac/tts-ggml-win32-x64` |

Do not depend on desktop platform packages directly. Supported installers are
npm 7+, pnpm, bun, and Yarn Berry. Yarn v1 and `--omit=optional` installs skip
the platform package and fail at require time, and at `bare-pack` time, naming
the missing package. Each platform package is an ordinary Bare addon whose
`prebuilds/<host>/` holds the native module and, next to it, the dynamically
loaded ggml backends the module finds on its own. Unsupported targets must
[build from source](development.md#build-from-source); installation does not automatically
compile a local addon.

## Mobile platform packages

Mobile targets are cross-built, so no install host ever matches their `os`,
and `optionalDependencies` filtering can never select them. Mobile
applications must declare the target's platform package as a direct
dependency, pinned to the exact `@qvac/tts-ggml` version:

| Target | Package |
| --- | --- |
| android-arm64 | `@qvac/tts-ggml-android-arm64` |
| ios (device + simulators) | `@qvac/tts-ggml-ios` |

```json
{
  "dependencies": {
    "@qvac/tts-ggml": "x.y.z",
    "@qvac/tts-ggml-android-arm64": "x.y.z"
  }
}
```

## Source builds

`require('#host-addon')` only ever loads a platform package, so a source
build becomes loadable once `npm run link:platform` (run by
`npm run build:native`) wraps `prebuilds/<host>/` as that host's
`@qvac/tts-ggml-<host>` package in `node_modules/`.

See [Build from source](development.md#build-from-source) for the
prerequisites and build commands.
