# Changelog

## [0.24.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.24.0

The SDK tools now run under `qvac sdk <command>`. The top-level `qvac serve`, `qvac bundle` and the other forwarded commands deprecated in 0.23 are removed, and the package depends on `@qvac/sdk-tools` `^0.24.0`.

## Breaking Changes

### Top-level SDK commands are removed

`qvac serve`, `qvac bundle`, `qvac doctor`, `qvac fit`, `qvac configure`, `qvac verify`, `qvac storage` and `qvac openai` no longer run. Each exits with status 1 and prints the replacement command. Put `sdk` after `qvac`; the arguments stay the same.

**Before:**

```bash
qvac serve --openai   # runs, with a deprecation warning
```

**After:**

```bash
qvac serve --openai   # error: `qvac serve` is now `qvac sdk serve`, with the same arguments. (exit 1)
qvac sdk serve --openai
```

`qvac` with no arguments or with `--help` prints its own help, which lists `sdk <command>`. `qvac sdk --help` lists the SDK commands, and `qvac --help serve` points at `qvac sdk serve --help`. `qvac --version` prints this package's version. The deprecation warning on stderr is gone.

## New APIs

### `qvac sdk <command>`

`qvac sdk` runs every command of `@qvac/sdk-tools` 0.24, with help text and hints naming `qvac sdk`. It keeps the app name `@qvac/cli`, so the model links and KV caches saved by earlier `qvac` runs stay in use. Set `QVAC_APP_NAME` to use another app's.

```bash
qvac sdk serve --openai
qvac sdk bundle
```

The `@qvac/sdk-tools` 0.24.0 release notes describe the changes these commands pick up, including the refusal of cross-site browser writes to the server and the removal of snake_case model config keys.

## [0.23.0]

📦 **NPM:** https://www.npmjs.com/package/@qvac/cli/v/0.23.0

The SDK commands in `@qvac/cli` are deprecated: they moved to the new `@qvac/sdk-tools` package, which installs them as `qvac-sdk`. This release keeps every `qvac` command working by forwarding it to `@qvac/sdk-tools` 0.23, so existing scripts and configs keep running while you switch.

## Breaking Changes

### Decision requests a model cannot take now fail instead of being trimmed

`qvac serve` now runs `POST /v1/decisions` on `@qvac/decision-ggml`. An input too long for the model, or a request it cannot take such as more score levels than it supports, returns `400 invalid_question` instead of being trimmed to fit. A predicate question sent to a model that answers with a rating rather than a probability returns `400 unsupported_question`. If you relied on truncation, shorten the input or give the decision model a larger `ctxSize`.

## Deprecation

### `qvac` forwards to `@qvac/sdk-tools`

Every SDK command still runs under `qvac`: `serve`, `bundle sdk`, `doctor`, `fit`, `configure`, `verify`, `storage` and `openai`. Each run prints a deprecation warning on stderr and then hands the command to `@qvac/sdk-tools`, which this package now installs as its only dependency. Standard output is unchanged, so scripts that parse it keep working. `qvac --version` still prints this package's version. A future release removes the commands from `@qvac/cli`.

The forwarded commands keep running as the app `@qvac/cli`, so the model links and KV caches that `qvac` saved before stay in use.

### Migrating to `qvac-sdk`

Install `@qvac/sdk-tools` and replace `qvac` with `qvac-sdk`. The commands and options are the same.

**Before:**

```bash
npm i -g @qvac/cli
qvac serve --openai
npx @qvac/cli bundle sdk
```

**After:**

```bash
npm i -g @qvac/sdk-tools
qvac-sdk serve --openai
npx @qvac/sdk-tools bundle sdk
```

`qvac-sdk` runs as the app `@qvac/sdk-tools`, so it does not see the model links and KV caches saved under `qvac` by default. Set `QVAC_APP_NAME=@qvac/cli` to keep using them.

## What the Forwarded Commands Change

Because `qvac` now runs `@qvac/sdk-tools` 0.23 on `@qvac/sdk` 0.27, it picks up that release's server changes: `reasoning_effort` and stop strings on completions, vector store file routes and `chunking_strategy`, image input for decisions, and `init_image_mode` for FLUX.2 Core ML edits. The `@qvac/sdk-tools` 0.23.0 release notes describe each change.
