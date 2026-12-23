# Example post

The highlights for SDK 0.27.0, trimmed. It shows the shape and the bullet
style only. Versions, packages and features differ for every release, so take
them from the release's notes, never from this file.

## Header post

```text
:qvac: SDK 0.27.0 :rocket: Public release
:package: NPM: https://www.npmjs.com/package/@qvac/sdk/v/0.27.0
:technologist: Github release: https://github.com/tetherto/qvac/releases/tag/sdk-v0.27.0
:page_facing_up: Full Changelog: https://github.com/tetherto/qvac/blob/main/packages/sdk/changelog/0.27.0/CHANGELOG.md
:warning: Breaking Changes See full migration guide: https://github.com/tetherto/qvac/blob/main/packages/sdk/changelog/0.27.0/breaking.md

Thanks to everyone on QVAC team :green_heart: :qvac: :green_heart:
```

## Highlights reply

```text
Highlights

:sparkles: New
• Shared runtime: another process of the same user connects to a running runtime with a one-time session token, limited to that token's grant (Node, Bun, Electron, Python, Kotlin on the JVM, Bare)
• getReadiness() / watchReadiness() report whether the runtime, each capability and each model is ready, and why not
• The SDK runs in the browser: the LLM engine runs as WebAssembly, on WebGPU when the browser supports it. Other model types are not available in the browser yet
• Reasoning effort: generationParams.reasoningEffort from minimal to max, with the levels each model's template supports
• Models: VisionPsy2 490M and 850M, SDXS-512. The catalog is exported from @qvac/sdk/models
• Every addon moves to fabric 0.38

:hammer_and_wrench: SDK tools 0.23 (new) and CLI 0.23
• New @qvac/sdk-tools package with the qvac-sdk command: the OpenAI-compatible server, the worker bundler, doctor, fit, storage, configure and verify
• qvac still runs every SDK command, forwarding to sdk-tools with a deprecation warning

:apple: Swift (new)
• First release of the Swift client, for iOS 15 and macOS 13+ on Apple silicon: QvacSDK, QvacBareKit and ready-made worker products, published to tetherto/qvac-sdk-swift

:snake: Python
• mint_session_token / connect_session share a runtime across processes, sessions take limits, and readiness requests are generated

:iphone: Kotlin
• mintSessionToken / connectSession on the JVM (JDK 16+), reasoningEffort, session limits, and public SDK_LOG_ID / SDK_ALL_LOG_ID

:electric_plug: Plugins
• AI SDK provider 0.15.0: ten more friendly model ids (qwen4-35b-a3b, inkling-2-mini, ternary-bonsai-2.5-27b and more) and moves to CLI 0.23
• OpenClaw plugin 0.5.3 moves to CLI 0.23

:warning: Breaking
• Every addon moves to fabric 0.38: upgrade the addons together, and mobile apps pin @qvac/fabric-android-arm64 and @qvac/fabric-ios to 0.38.0
• Remote RPC servers need @qvac/ggml-rpc-server 0.15.x (protocol 122)
• Deprecated: the schema keys renamed in 0.26 still work with a warning and are removed in 0.28
```
