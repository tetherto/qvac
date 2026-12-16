# Installation

This page covers how the native prebuilds reach your app: the desktop
platform packages that npm selects for you, and the platform package a mobile
app must declare itself. For the ggml runtime they load, see
[The shared `@qvac/fabric` runtime](gpu-and-backends.md#the-shared-qvacfabric-runtime);
to build from source, see [Development](development.md#build-from-source).

## Desktop platform packages

`@qvac/audiogen-ggml` is a meta package that ships the JavaScript wrapper
only. The native prebuild for each desktop host lives in a version-locked
platform package selected at install time through `os`/`cpu` filtered
`optionalDependencies`:

| Host                | Package                            |
| ------------------- | ---------------------------------- |
| linux-x64 (glibc)   | `@qvac/audiogen-ggml-linux-x64`    |
| linux-arm64 (glibc) | `@qvac/audiogen-ggml-linux-arm64`  |
| darwin-arm64        | `@qvac/audiogen-ggml-darwin-arm64` |
| darwin-x64          | `@qvac/audiogen-ggml-darwin-x64`   |
| win32-x64           | `@qvac/audiogen-ggml-win32-x64`    |

Do not depend on desktop platform packages directly. Supported installers are
npm 7+, pnpm, bun, and Yarn Berry. Yarn v1 and `--omit=optional` installs skip
the platform package and fail at require time, and at `bare-pack` time, naming
the missing package. Each platform package is an ordinary Bare addon whose
`prebuilds/<host>/` holds the native module and, next to it, the dynamically
loaded ggml backends the module finds on its own.

## Mobile platform packages

Mobile targets are cross-built, so no install host ever matches their `os`,
and `optionalDependencies` filtering can never select them. Mobile
applications must declare the target's platform package as a direct
dependency, pinned to the exact `@qvac/audiogen-ggml` version:

| Target                    | Package                             |
| ------------------------- | ----------------------------------- |
| android-arm64             | `@qvac/audiogen-ggml-android-arm64` |
| ios (device + simulators) | `@qvac/audiogen-ggml-ios`           |

```json
{
  "dependencies": {
    "@qvac/audiogen-ggml": "x.y.z",
    "@qvac/audiogen-ggml-android-arm64": "x.y.z"
  }
}
```
