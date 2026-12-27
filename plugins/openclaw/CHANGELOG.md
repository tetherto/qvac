# Changelog

## [0.6.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.6.0

The plugin now starts its local server from `@qvac/sdk-tools` instead of `@qvac/cli`, and moves to `@qvac/ai-sdk-provider` 0.16. The model list the plugin declares is unchanged.

## Breaking Changes

### The server runs from `@qvac/sdk-tools`

The plugin depends on `@qvac/sdk-tools@^0.24.0` and `@qvac/ai-sdk-provider@^0.16.0`, and no longer on `@qvac/cli`. It starts `qvac-sdk serve --openai --no-default` instead of `qvac serve`, and the `qvacCommand` default changes from `qvac` to `qvac-sdk`. A global install now takes `@qvac/sdk-tools` in place of `@qvac/cli`:

**Before:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/cli @qvac/sdk
```

**After:**

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/sdk-tools @qvac/sdk
```

A `qvacCommand` of `qvac`, bare or as a path such as the `$(which qvac)` value from the earlier quickstart, still runs the bundled `@qvac/sdk-tools`. Any other `qvacCommand` must point at a `qvac-sdk` executable. The server runs with `QVAC_APP_NAME=@qvac/cli` unless you set `QVAC_APP_NAME`, so the model links and KV caches from earlier releases carry over.

The plugin now writes its serve config with camelCase keys (`ctxSize`, `reasoningBudget`), the only form `@qvac/sdk` 0.28 accepts.

## [0.5.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.3

This patch moves the plugin to `@qvac/cli` 0.23 and `@qvac/ai-sdk-provider` 0.15, and keeps its model list unchanged. The supported OpenClaw range is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.15.0` and `@qvac/cli@^0.23.0`. `@qvac/cli` 0.23 deprecates its SDK commands and forwards `qvac serve` to the new `@qvac/sdk-tools` package. The plugin still starts `qvac serve --openai --no-default` the same way, and the server it runs is now `@qvac/sdk-tools` 0.23 on `@qvac/sdk` 0.27. The deprecation warning `qvac` prints goes to the server's stderr.

## Model List

### The model list stays the one the plugin declares

`@qvac/ai-sdk-provider` 0.15 adds ten ids to its shared catalog, and the plugin used to list every catalog id. It now lists only the models its manifest declares, so the list in OpenClaw is unchanged: `qwen3.5-0.8b`, `qwen3.5-2b`, `qwen3.5-4b`, `qwen3.5-9b`, `qwen3.6-27b`, `qwen3.6-35b-a3b`, `gpt-oss-20b` and `gemma4-31b`.

## [0.5.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.2

This patch aligns the plugin's dependency ranges with `@qvac/cli` 0.22 and `@qvac/ai-sdk-provider` 0.14. The plugin is now built and tested against OpenClaw 2026.10.34. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.14.0` and `@qvac/cli@^0.22.0`. A 0.x caret range does not cross a minor, so the 0.5.1 ranges would not install CLI 0.22 or provider 0.14.

The supported OpenClaw range is unchanged at `>=2026.6.0`.

## [0.5.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.1

This patch corrects the install command in the README, which fails on OpenClaw 2026.11.5 and newer, and aligns the plugin's dependency ranges with `@qvac/cli` 0.21 and `@qvac/ai-sdk-provider` 0.13. Plugin code is unchanged.

## Bug Fixes

### The documented install command works on OpenClaw 2026.11.5 and newer

OpenClaw 2026.11.5 resolves a bare package name on ClawHub only. The plugin is published to npm, so the install command in the README failed with `Package not found on ClawHub.` The README now uses the `npm:` prefix.

**Before:**

```bash
openclaw plugins install @qvac/openclaw-plugin --force --accept-capabilities
```

**After:**

```bash
openclaw plugins install npm:@qvac/openclaw-plugin --force --accept-capabilities
```

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.13.0` and `@qvac/cli@^0.21.0`. A 0.x caret range does not cross a minor, so the 0.5.0 ranges would not install CLI 0.21 or provider 0.13.

## [0.5.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.0

This release lets an OpenClaw session keep its KV cache across tool calls, and moves the plugin onto `@qvac/cli` 0.20 and `@qvac/ai-sdk-provider` 0.12.1.

## Features

### Each session keeps its cache across tool calls

Every model in the plugin catalog now sets `compat.supportsPromptCacheKey`, so OpenClaw sends its session id as `prompt_cache_key` with every chat request, and `qvac serve` 0.20 uses it to name the session's KV cache. Before, the cache was found by hashing the message history, which stops matching once the history ends in a tool call, so every step of an agent loop re-read the whole prompt. With a 34k-token prompt on Qwen3.5 9B, the step after a tool result went from 106.5 s to 1.85 s.

Nothing needs configuring. Requests without the key keep the automatic cache.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.12.1` and `@qvac/cli@^0.20.0`. A 0.x caret range does not cross a minor, so `@qvac/cli@^0.19.0` would not install 0.20, which is the first CLI that accepts the key on `/v1/chat/completions`. The plugin manifest version is now 0.5.0, matching the package.

## [0.4.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.4.3

This patch moves the OpenClaw plugin onto `@qvac/cli` 0.19 and `@qvac/ai-sdk-provider` 0.12.0. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.12.0` for the shared model catalog
- `@qvac/cli@^0.19.0` for `qvac serve --openai --no-default`

A 0.x caret range does not cross a minor, so `@qvac/cli@^0.18.0` would not install 0.19. The plugin manifest version is now 0.4.3, matching the package.

`@qvac/cli` 0.19 changes the default `qvac serve` port from 11434 to 11435. The plugin starts its own serve on a free port by default and connects to the port that serve reports, so no configuration change is needed.

## [0.4.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.4.2

This patch moves the OpenClaw plugin onto `@qvac/cli` 0.18 and `@qvac/ai-sdk-provider` 0.11.0. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.11.0` for the shared model catalog
- `@qvac/cli@^0.18.0` for `qvac serve --openai --no-default`

A 0.x caret range does not cross a minor, so `@qvac/cli@^0.17.0` would not install 0.18. The plugin manifest version is now 0.4.2, matching the package.

## [0.4.1]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.4.1

This patch moves the OpenClaw plugin onto `@qvac/cli` 0.17 and `@qvac/ai-sdk-provider` 0.10.1. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.10.1` for the shared model catalog
- `@qvac/cli@^0.17.0` for `qvac serve --openai --no-default`

A 0.x caret range does not cross a minor, so `@qvac/cli@^0.16.0` would not install 0.17. The plugin manifest version is now 0.4.1, matching the package.

## [0.4.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.4.0

The plugin now starts `qvac serve` itself and only talks to the port that serve reports, instead of asking OpenClaw's `localService` to bind port 11434. That needs `@qvac/cli` 0.16 (`--port 0 --ready-fd 3`) and `@qvac/ai-sdk-provider` 0.10, so the dependency floors move with it. Existing installs must re-onboard once.

## Breaking Changes

### Plugin-owned serve

Earlier releases asked OpenClaw's `localService` to start `qvac serve` on port `11434`. OpenClaw probes that port with the bearer key before it starts anything, so another local process holding the port received the key and the prompts. The plugin now starts the serve itself and connects to the port the serve reports.

**Before:** `models.providers.qvac` in `openclaw.json` used a loopback URL and a `localService` health check:

```json
{
  "baseUrl": "http://127.0.0.1:11434/v1",
  "localService": {
    "healthUrl": "http://127.0.0.1:11434/v1/models"
  }
}
```

**After:** re-run onboarding so the provider entry points at a placeholder URL and the plugin owns the serve:

```bash
openclaw onboard --auth-choice provider-plugin:qvac
```

```json
{ "baseUrl": "http://qvac.invalid/v1" }
```

Until you re-onboard, the provider entry still declares `localService`, and every QVAC request fails with a message that the entry was created by an older plugin version. Disabling or removing the plugin does not remove that entry, so re-onboard or delete `models.providers.qvac` rather than leaving it behind.

### Requires the @qvac/cli 0.16 line

`@qvac/cli` 0.16 is required for `--port 0 --ready-fd 3`. Installs that pin `@qvac/cli` to `0.15.x` must move to `0.16.x` alongside the plugin, since a 0.x caret range does not cross a minor. `@qvac/ai-sdk-provider` moves to `^0.10.0` in the same step; provider 0.10 narrows its optional `@qvac/cli` peer to `^0.16.0`.

**Before:**

```json
{
  "dependencies": {
    "@qvac/ai-sdk-provider": "^0.9.0",
    "@qvac/cli": "^0.15.0"
  }
}
```

**After:**

```json
{
  "dependencies": {
    "@qvac/ai-sdk-provider": "^0.10.0",
    "@qvac/cli": "^0.16.0"
  }
}
```

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.10.0` for the shared model catalog
- `@qvac/cli@^0.16.0` for `qvac serve --openai --no-default` with `--port 0 --ready-fd 3`

The `openclaw` host peer is unchanged at `>=2026.6.0`. The published plugin manifest version is now 0.4.0, matching the package.

## [0.3.4]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.3.4

This patch moves the OpenClaw plugin onto `@qvac/ai-sdk-provider` 0.9 and `@qvac/cli` 0.15 so the shared catalog and `qvac serve` line match SDK 0.21.0.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.9.0` for the shared model catalog
- `@qvac/cli@^0.15.0` for `qvac serve --openai --no-default`

A 0.x caret range does not cross a minor.

Plugin behavior is unchanged.

## [0.3.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.3.3

This patch fixes the managed `qvac serve` failing to start on OpenClaw 2026.9.6.

## Fixes

On OpenClaw 2026.9.6, `qvac serve` failed with `Cannot find module …/plugin-captures/…/dist/local-service.js`. Onboarding had saved the launcher path from OpenClaw's per-process plugin copy, which 2026.9.6 deletes on exit. The path now comes from the plugin install directory. ([#4686](https://github.com/tetherto/qvac/pull/4686))

**Re-onboard once after upgrading** so `openclaw.json` picks up the new path:

```bash
openclaw onboard --auth-choice provider-plugin:qvac
```

## [0.3.2]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.3.2

This patch moves the OpenClaw plugin onto `@qvac/ai-sdk-provider` 0.8 and `@qvac/cli` 0.14 so the shared catalog and `qvac serve` line match SDK 0.20.0.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.8.0` for the shared model catalog
- `@qvac/cli@^0.14.0` for `qvac serve --openai --no-default`

A 0.x caret range does not cross a minor. Publish after provider 0.8.0 and CLI 0.14.0 are on npm.

Plugin behavior is unchanged.

## [0.3.1]

Release Date: 2026-09-08

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.3.1

Republish of 0.3.0 to restore the `latest` dist-tag, which had landed on 0.2.2. No code changes — see the 0.3.0 notes.

## [0.3.0]

Release Date: 2026-09-08

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.3.0

The launcher moves onto the CLI 0.13 launch interface. `@qvac/cli` 0.13 mounts the serve surfaces as extensions and deprecates the `qvac serve openai` subcommand, so the plugin now starts `qvac serve --openai --no-default` and its dependency floors move with it.

## Breaking Changes

### Requires the @qvac/cli 0.13 line

The bundled `local-service.js` launcher builds the serve command itself, and that command changes:

**Before:**

```bash
qvac serve openai --config <path> --host 127.0.0.1 --port 11434 --model <id> --api-key-file <path>
```

**After:**

```bash
qvac serve --openai --no-default --config <path> --host 127.0.0.1 --port 11434 --model <id> --api-key-file <path>
```

Installs that pin `@qvac/cli` to `0.12.x` need to move to `0.13.x` with the plugin, since a 0.x caret range does not cross a minor.

`--no-default` is part of the pair rather than an extra flag. Bare `--openai` would also mount the QVAC surface on the port, while the deprecated subcommand exposed `/v1/*` alone — keeping both preserves the previous behaviour and keeps the extra surface off a port the plugin authenticates and owns.

### @qvac/ai-sdk-provider moves to 0.7

Provider 0.7 narrows its own optional `@qvac/cli` peer to `^0.13.0`, so the two floors have to move together: a plugin still asking for `@qvac/cli@^0.12.0` next to provider 0.7 would leave the install unresolvable. The plugin uses the provider for the shared model catalog only — it drives its own launcher rather than the provider's managed serve — so nothing else about that dependency changes here.

Provider 0.7 also carries the streamed file-upload fixes released in 0.6.2.

## Onboarding No Longer Generates an Unusable Key

The bearer key is generated as 32 random bytes encoded base64url. That alphabet includes `-`, and the plugin refuses a key beginning with `-` so a stored key can never be mistaken for a command-line flag. The generator did not exclude that case, so about 1.5% of freshly generated keys were rejected the moment the launcher read them back:

```
stored QVAC API key must be 32-128 base64url characters and cannot start with "-"
```

The result was a provider entry that onboarded cleanly and then refused to start. Key generation now draws again whenever a candidate starts with `-`. The same generator backs the recovery path for a stored key that no longer parses, so that path could previously replace an unusable key with another unusable one; it is fixed by the same change.

## Upgrading

No re-onboarding is needed. The argument list onboarding persists in `openclaw.json` holds only the plugin's own options — `--api-key-file`, `--model`, `--host`, `--port` and the rest — and the serve command is assembled at start time, so an existing provider entry keeps working. Configuration, the key file and your model choice are all untouched.

The `openclaw` host peer is unchanged at `>=2026.6.0`.

## Requirements

- `@qvac/ai-sdk-provider@^0.7.0` for the shared model catalog
- `@qvac/cli@^0.13.0` for `qvac serve --openai --no-default`
- `openclaw >=2026.6.0` as the optional host peer

## [0.2.2]

Release Date: 2026-09-08

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.2.2

OpenClaw moved its `latest` release to 2026.8.1, which changed three of the commands a QVAC install depends on and removed two type entry points the plugin imported. This patch brings the documented commands, the launcher's own error messages, and the plugin's type surface back in line with it. Nothing in your configuration changes, and no dependency floors move.

## Setup Commands Changed in OpenClaw 2026.8.1

Installing a plugin now asks for trust and for capability consent, and plugin-contributed auth choices are namespaced behind a `provider-plugin:` prefix. Every documented invocation moves:

| Before                       | 2026.8.1 and later                                     |
| ---------------------------- | ------------------------------------------------------ |
| `plugins install <spec>`     | `plugins install <spec> --force --accept-capabilities` |
| `plugins enable qvac`        | `plugins enable qvac --accept-capabilities`            |
| `onboard --auth-choice qvac` | `onboard --auth-choice provider-plugin:qvac`           |

Without the consent flags the install cancels. With the old auth choice, onboarding rejects `qvac` and lists only OpenClaw's built-in choices. The plugin still registers `choiceId: "qvac"` — OpenClaw namespaces plugin-contributed choices now, so it is the invocation that moves, not the plugin.

The plugin supports `openclaw >=2026.6.0`, so the README documents both forms rather than replacing one with the other. On openclaw before 2026.8.1, drop the two consent flags and use the bare `--auth-choice qvac`.

## Launcher Errors Name a Command That Works

Two failures in the local service told you to recover by running `openclaw onboard --auth-choice qvac` — a command 2026.8.1 rejects, leaving you with an error whose remedy also failed:

- A provider entry created before the managed serve required bearer authentication, whose persisted `localService.args` has no `--api-key-file` value.
- A QVAC key file whose permissions have drifted so it is readable beyond its owner.

Both now name the `provider-plugin:qvac` form first, with the pre-2026.8.1 form alongside it.

## Builds Against OpenClaw 2026.8.1 Again

2026.8.1 dropped `plugin-sdk/config-types` from its exports map and left `plugin-sdk/provider-model-shared` without type declarations, so `SecretProviderConfig` and `ModelProviderConfig` could no longer be imported by name and the plugin failed to typecheck and build against it.

Both are now derived from `OpenClawConfig`, which is exported with types from `plugin-sdk/plugin-entry` — already the entry the plugin imports `definePluginEntry` from. These are type-only imports, so the emitted JavaScript is unchanged.

## Onboarding No Longer Generates an Unusable Key

The bearer key is generated as 32 random bytes encoded base64url. That alphabet includes `-`, and the plugin refuses a key beginning with `-` so a stored key can never be mistaken for a command-line flag. The generator did not exclude that case, so about 1.5% of freshly generated keys were rejected the moment the launcher read them back:

```
stored QVAC API key must be 32-128 base64url characters and cannot start with "-"
```

The result was a provider entry that onboarded cleanly and then refused to start. Key generation now draws again whenever a candidate starts with `-`. The same generator backs the recovery path for a stored key that no longer parses, so that path could previously replace an unusable key with another unusable one; it is fixed by the same change.

## Requirements

Unchanged from 0.2.1: `@qvac/ai-sdk-provider@^0.6.0` for the shared model catalog, `@qvac/cli@^0.12.0` for `qvac serve`, and `openclaw >=2026.6.0` as the optional host peer.

## [0.2.1]

Release Date: 2026-08-21

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.2.1

## Switching Models No Longer Fails

The plugin's own code is unchanged, but moving to `@qvac/cli@^0.12.0` fixes a user-visible problem in how it runs.

The launcher writes every model in the QVAC catalog into the serve config, and marks only your selected model `preload: true`. On the CLI 0.11 line a `preload: false` model was registered but never loaded, so picking any other model in OpenClaw returned `503 model_not_ready` — permanently, until you changed the configured model and restarted. CLI 0.12 loads such a model on first request instead, so every model in the picker now works; the first turn after switching waits for a cold load, and later turns are fast.

## Runs Against the CLI 0.12 Line

The bundled `local-service.js` launcher now starts a `qvac serve` on the `@qvac/sdk` 0.18.x runtime, which also brings the serve model catalog endpoint.

Configuration and onboarding are unchanged — no re-onboarding is needed for this release. Installs that pin `@qvac/cli` to `0.11.x` will need to move to `0.12.x` alongside the plugin, since a 0.x caret range does not cross a minor.

## [0.2.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.2.0

The local QVAC service now runs authenticated. The launcher reads a bearer key from a private owner-only file and hands it to `qvac serve` without ever placing it in a process argument list. Existing installs must re-onboard once.

## Breaking Changes

### Re-onboard to migrate an existing install

The key reaches the launcher as an `--api-key-file` path in `localService.args`, and that argument list is persisted in `openclaw.json` by onboarding. An install configured before this release has a persisted list without it, so upgrading the plugin alone is not enough:

```bash
openclaw onboard --auth-choice qvac
```

Until you run it, starting the local QVAC service fails with `--api-key-file requires a value …`, which names the same remedy. This is deliberate: the launcher will not fall back to an unauthenticated serve, and it will not guess a key-file path that onboarding never wrote. Re-onboarding is idempotent for installs that have already migrated — it reuses the existing key file, refreshes the provider entry, and leaves your model choice alone.

### The key file is validated on every launch

A key file that is not a regular file, or whose permissions let anyone but the owner read it, now stops the launcher instead of being used. The check runs on every read rather than only at onboarding, because the path is long-lived: a file swapped for a symlink or loosened to group-readable between runs would otherwise be picked up silently. Recover with `chmod 600` on the file, or by re-running onboarding.

## Security

### The key stays out of the process list

Neither the launcher nor the `qvac serve` process it starts receives the key in its arguments. The serve is started with `--api-key-file` pointing at the same owner-only file, so the credential cannot be recovered from `ps` or `/proc/<pid>/cmdline`, which on Linux is readable by every local account.

Whether that is possible depends on the CLI in use, so the launcher runs the `@qvac/cli` installed alongside the plugin — the same install it reads the version from — through the current Node executable. A `qvacCommand` set to an explicit path is spawned verbatim instead and its version cannot be determined; that case falls back to `--api-key`, where the key is visible to local process inspection.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.6.0` for the shared model catalog
- `@qvac/cli@^0.11.0` for `qvac serve` (SDK 0.17 runtime), the first CLI that accepts `--api-key-file`

## [0.1.3]

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.1.3

This patch moves the OpenClaw plugin onto `@qvac/ai-sdk-provider` 0.5 and `@qvac/cli` 0.10 so local serves pick up the CLI 0.10 / SDK 0.17 runtime.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.5.0` for the shared model catalog
- `@qvac/cli@^0.10.0` for `qvac serve` (SDK 0.17 runtime)

Plugin behavior is unchanged.

## [0.1.2]

Release Date: 2026-07-27

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.1.2

This patch keeps OpenClaw's existing tools when QVAC setup runs, and moves the plugin onto `@qvac/ai-sdk-provider` 0.4 and `@qvac/cli` 0.9 so local serves pick up the latest SDK and CLI fixes.

## Preserve Tools During QVAC Setup

Enabling the QVAC provider no longer clears tools already configured in OpenClaw. Setup still registers the local QVAC provider and model catalog, but leaves the agent's tool configuration intact.

## Dependency Alignment

Installs now resolve:

- `@qvac/ai-sdk-provider@^0.4.0` for the shared model catalog (AI SDK 7 line)
- `@qvac/cli@^0.9.0` for `qvac serve` (SDK 0.16 runtime)

Node.js 22 or newer is required.

## [0.1.1]

Release Date: 2026-07-07

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.1.1

The first public npm release of `@qvac/openclaw-plugin` — an [OpenClaw](https://openclaw.ai) provider plugin that runs a local, fully managed QVAC serve so OpenClaw works against on-device models with no separate server to start.

## Local QVAC Provider for OpenClaw

The plugin registers a `qvac` provider that OpenClaw drives through its `localService` launcher. On use it starts `qvac serve` on a loopback port, exposes an OpenAI-compatible endpoint, waits for it to become healthy, and reaps it on OpenClaw's idle/exit lifecycle. It also contributes OpenClaw wizard and model-picker entries so QVAC can be selected like any other provider.

## Model Catalog With Larger Agent Models

The plugin ships a static model catalog using models.dev-style ids, resolving each friendly id to its `@qvac/sdk` model constant through `@qvac/ai-sdk-provider`'s shared catalog. Alongside the Qwen3.5 line it exposes the larger agent-oriented families — `qwen3.6-27b`, `qwen3.6-35b-a3b`, `gpt-oss-20b`, and `gemma4-31b` — which resolve to model constants shipped in `@qvac/sdk` 0.14.x. The default model is `qwen3.5-9b`.

## Requirements

This release targets the current agent stack: `@qvac/ai-sdk-provider` `^0.3.0` (shared catalog and managed serve), `@qvac/cli` `^0.8.0` (runs `qvac serve` on the SDK 0.14.x runtime), and `openclaw` `>=2026.6.0` as the optional host peer.

## [0.1.0]

Release Date: 2026-07-03

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.1.0

The first public release of `@qvac/openclaw-plugin` — an [OpenClaw](https://openclaw.ai) provider plugin that runs a local, fully managed QVAC serve so OpenClaw works against on-device models with no separate server to start.

## Local QVAC Provider for OpenClaw

The plugin registers a `qvac` provider that OpenClaw drives through its `localService` launcher. On use it starts `qvac serve` on a loopback port, exposes an OpenAI-compatible endpoint, waits for it to become healthy, and reaps it on OpenClaw's idle/exit lifecycle. It also contributes OpenClaw wizard and model-picker entries so QVAC can be selected like any other provider.

## Model Catalog With Larger Agent Models

The plugin ships a static model catalog using models.dev-style ids, resolving each friendly id to its `@qvac/sdk` model constant through `@qvac/ai-sdk-provider`'s shared catalog. Alongside the Qwen3.5 line it exposes the larger agent-oriented families — `qwen3.6-27b`, `qwen3.6-35b-a3b`, `gpt-oss-20b`, and `gemma4-31b` — which resolve to model constants shipped in `@qvac/sdk` 0.14.x. The default model is `qwen3.5-9b`.

## Requirements

This release targets the current agent stack: `@qvac/ai-sdk-provider` `^0.3.0` (shared catalog and managed serve), `@qvac/cli` `^0.8.0` (runs `qvac serve` on the SDK 0.14.x runtime), and `openclaw` `>=2026.6.0` as the optional host peer.
