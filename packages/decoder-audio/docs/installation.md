# Installation

This page covers the Bare runtime prerequisite, the platforms and minimum OS versions the decoder supports, and the components it depends on.

## Prerequisites

Ensure that the [`Bare`](glossary.md) Runtime is installed globally on your system. If it's not already installed, you can add it using:

```bash
npm install -g bare@latest
```

Then install the package as shown in the [README](../README.md#installation).

## Supported platforms

| Platform | Architecture | Min Version | Status | GPU Support |
|----------|-------------|-------------|--------|-------------|
| macOS | arm64, x64 | 14.0+ | ✅ Tier 1 | N/A (CPU only) |
| iOS | arm64 | 17.0+ | ✅ Tier 1 | N/A (CPU only) |
| Linux | arm64, x64 | Ubuntu-22+ | ✅ Tier 1 | N/A (CPU only) |
| Android | arm64 | 12+ | ✅ Tier 1 | N/A (CPU only) |
| Windows | x64 | 10+ | ✅ Tier 1 | N/A (CPU only) |

## Dependencies

- inference-addon-cpp: C++ addon framework
- FFmpeg: Audio decoding engine
- Bare Runtime (latest): JavaScript runtime
