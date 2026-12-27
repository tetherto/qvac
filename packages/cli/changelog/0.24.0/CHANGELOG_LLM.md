# QVAC CLI v0.24.0 Release Notes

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
