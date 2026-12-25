# @qvac/openclaw-plugin

Run [OpenClaw](https://openclaw.ai) against a **local, on-device** QVAC model.
The plugin registers a `qvac` provider, lists models from the shared QVAC model
catalog, and starts `qvac-sdk serve --openai --no-default` itself when the
provider is used.
Requires `@qvac/sdk-tools` 0.24.0 or newer.

## Install

```bash
npm install -g openclaw @qvac/openclaw-plugin @qvac/sdk-tools @qvac/sdk
openclaw plugins install npm:@qvac/openclaw-plugin --force --accept-capabilities
openclaw plugins enable qvac --accept-capabilities
openclaw config set plugins.allow '["qvac"]' --strict-json
openclaw onboard --auth-choice provider-plugin:qvac
```

> **OpenClaw 2026.8.1 changed these commands.** `plugins install` now asks for
> trust and capability consent, and plugin-contributed auth choices moved behind
> a `provider-plugin:` prefix. On **openclaw < 2026.8.1** drop the two consent
> flags and use the bare `--auth-choice qvac`.
>
> **OpenClaw 2026.11.5 resolves a bare package name on ClawHub only.** The
> plugin is published to npm, so keep the `npm:` prefix on `plugins install`.

`@qvac/sdk` must be available next to the `qvac-sdk` command so serve can resolve
model constants from the catalog. Installing and enabling the plugin alone does
not materialize the QVAC provider credential or private key; onboarding is
required.

For non-interactive setup:

```bash
openclaw onboard \
  --non-interactive \
  --accept-risk \
  --mode local \
  --auth-choice provider-plugin:qvac \
  --skip-search \
  --skip-health
```

## Manual Local Testing

These steps test the plugin from a local checkout before it is published.
They modify your local OpenClaw config under `~/.openclaw`.

### 1. Install the local tools

Install OpenClaw and make sure the `qvac-sdk` command is available:

```bash
npm install -g openclaw @qvac/sdk-tools @qvac/sdk
openclaw --version
qvac-sdk --version
```

### 2. Build, pack, and install the plugin

From the repository root:

```bash
cd plugins/openclaw
bun install
bun run test
bun run typecheck
bun run build
npm pack

openclaw plugins install ./qvac-openclaw-plugin-0.1.0.tgz --force --accept-capabilities
openclaw plugins enable qvac --accept-capabilities
openclaw config set plugins.allow '["qvac"]' --strict-json
```

`--force` replaces any previously installed local copy of the plugin, and on
openclaw >= 2026.8.1 also confirms the install source; `--accept-capabilities`
grants the capabilities the plugin declares. Both are prompts on that version
and are unnecessary before it.
`plugins.allow` removes OpenClaw's warning about auto-loading non-bundled
plugins and explicitly trusts the local `qvac` plugin.

### 3. Let the plugin configure OpenClaw's provider entry

Run OpenClaw's provider setup path. The plugin writes `models.providers.qvac`
for you and runs the `@qvac/sdk-tools` installed alongside it. You do not need to supply a binary path, create
`qvac.config.json`, or paste a `models.providers.qvac` JSON block by hand. Set
`qvacCommand` only to point at a different `qvac-sdk` (see below).

```bash
openclaw config set plugins.entries.qvac.config \
  '{"model":"qwen3.5-9b"}' \
  --strict-json

openclaw onboard \
  --non-interactive \
  --accept-risk \
  --mode local \
  --auth-choice provider-plugin:qvac \
  --skip-search \
  --skip-health

openclaw config validate
```

The setup command creates the QVAC provider entry and selects
`qvac/qwen3.5-9b`. It leaves OpenClaw's experimental settings unchanged. The 9B
model is recommended for the OpenClaw agent smoke test. Smaller models can
answer direct prompts, but they are less reliable with the full agent harness.

If an earlier QVAC plugin setup enabled OpenClaw's local-model lean mode, disable
it to restore direct access to tools such as `browser`, `cron`, and `message`:

```bash
openclaw config set agents.defaults.experimental.localModelLean false
```

### 4. Confirm OpenClaw can see the QVAC model

```bash
openclaw models list --all --provider qvac
openclaw models status
```

Expected result:

- `qvac/qwen3.5-9b` appears in the model list.
- `openclaw models status` shows `Default: qvac/qwen3.5-9b`.
- The QVAC provider should not show a missing-auth error.

### 5. Run the agent smoke test

```bash
openclaw agent --local \
  --session-id qvac-smoke-9b \
  --model qvac/qwen3.5-9b \
  --message "Reply with exactly: pong" \
  --thinking off \
  --json
```

Expected result:

- The JSON response contains `finalAssistantVisibleText: "pong"`.
- The execution trace uses `provider: "qvac"` and `model: "qwen3.5-9b"`.
- `fallbackUsed` is `false`.

The managed `qvac-sdk serve` requires bearer authentication. After the onboarding
step above, the plugin reads the same private key file for every request.

## Configure

The plugin defaults to `qwen3.5-9b`. On first use it writes a temporary QVAC
serve config and starts `qvac-sdk serve` on `127.0.0.1` with `--port 0 --ready-fd 3`:
the serve binds a free port and reports it on a pipe only the plugin can read.
The key is sent only to that port. OpenClaw's configured base URL for the
provider is `http://qvac.invalid/v1`, which cannot resolve, so a request that
does not go through the plugin fails instead of reaching another listener. The
serve stops when OpenClaw exits.

The serve runs with `QVAC_APP_NAME=@qvac/cli`, the app name it used when the
plugin ran it through `@qvac/cli`, so the model links and KV caches it already
has carry over. Set `QVAC_APP_NAME` yourself to run it under another name.

On first setup the plugin generates a random 32-byte base64url bearer key and
stores it at `~/.openclaw/plugins/qvac/api-key` (or under `OPENCLAW_STATE_DIR`).
The key is reused across restarts. Its directory is kept at mode `0700` and the
file at mode `0600`. OpenClaw's provider config refers to it through a file
SecretRef, namespaced as `qvac_key_file` so setup does not replace an unrelated
`secrets.providers.qvac` entry. The generated QVAC serve config does not contain
the key.

Plugin config can override how the serve is started:

```json5
{
  plugins: {
    entries: {
      qvac: {
        enabled: true,
        config: {
          model: 'qwen3.5-9b',
          qvacCommand: '/absolute/path/to/qvac-sdk',
          ctxSize: 32768,
          tools: true
        }
      }
    }
  }
}
```

To supply your own key, set `apiKey` to 32-128 base64url characters. Leading and
trailing whitespace is removed; control characters, Unicode, other punctuation,
and values beginning with `-` are rejected. Setup materializes the normalized
value into the private key file:

```bash
openclaw config set plugins.entries.qvac.config.apiKey \
  '"abcdefghijklmnopqrstuvwxyzABCDE_"' --strict-json
openclaw onboard --auth-choice provider-plugin:qvac
openclaw config unset plugins.entries.qvac.config.apiKey
```

Removing the temporary plaintext plugin option after onboarding leaves the
generated provider configuration pointing at the private key file. `apiKey`
changes take effect only after re-running
`openclaw onboard --auth-choice provider-plugin:qvac`.

Setting `port` pins the serve to that port instead. If another process already
holds it, the serve fails to start and no key is sent.

The `qvac-sdk serve` child is not handed the key in its process arguments: the serve is started with `--api-key-file`, pointing at the
same owner-only file, so the key cannot be recovered from `ps` or
`/proc/<pid>/cmdline`.

Every `@qvac/sdk-tools` release supports that, so the plugin runs the
`@qvac/sdk-tools` installed with the plugin through the current Node executable.
A `qvacCommand` set to any other explicit path is spawned verbatim instead, and its
version cannot be determined, so it falls back to `--api-key <key>`, where the
key is visible to local process inspection.

The key file is re-checked on every launch, not just at onboarding: a path that
is no longer a regular file, or that has become readable beyond its owner, stops
the launch rather than being used.

## Upgrading

### `@qvac/sdk-tools` instead of `@qvac/cli`

The plugin now runs the serve from `@qvac/sdk-tools` (`qvac-sdk serve`) rather
than `@qvac/cli` (`qvac serve`), and `qvacCommand` defaults to `qvac-sdk`. A
`qvacCommand` of `qvac`, bare or as a path such as `$(which qvac)` saved by the
old quickstart, still runs the bundled serve. Model links
and KV caches carry over: the serve keeps the `@qvac/cli` app name.

### Plugin-owned serve

Earlier plugin releases asked OpenClaw's `localService` to start `qvac serve` on
port `11434`. OpenClaw probes that port with the bearer key before it starts
anything, so another local process holding the port received the key and the
prompts. The plugin now starts the serve itself and only talks to the port the
serve reports.

**Re-onboard once after upgrading:**

```bash
openclaw onboard --auth-choice provider-plugin:qvac
```

Until you do, the provider entry in `openclaw.json` still declares
`localService`, and every QVAC request fails with
`This QVAC provider entry was created by an older plugin version …`. Disabling
or removing the plugin does not remove that entry, so re-onboard or delete
`models.providers.qvac` rather than leaving it behind.

### OpenClaw 2026.8.1

Three command-line changes land in this release. Nothing in the plugin changes,
but every documented invocation does:

| Before                       | 2026.8.1 and later                                     |
| ---------------------------- | ------------------------------------------------------ |
| `plugins install <spec>`     | `plugins install <spec> --force --accept-capabilities` |
| `plugins enable qvac`        | `plugins enable qvac --accept-capabilities`            |
| `onboard --auth-choice qvac` | `onboard --auth-choice provider-plugin:qvac`           |

Without the consent flags the install cancels; with the old auth choice,
onboarding rejects `qvac` and lists only OpenClaw's built-in choices. The plugin
still registers `choiceId: "qvac"` — OpenClaw namespaces plugin-contributed
choices now, so it is the invocation that moves, not the plugin.

## Troubleshooting

If the QVAC key file is missing, unreadable as a key, or its permissions have
drifted, rerun `openclaw onboard --auth-choice provider-plugin:qvac`. Setup recreates a missing
key file, replaces a corrupt or empty one with a freshly generated key in place
(the key is local-only, so there is nothing to recover from it), and self-heals
its directory to mode `0700` and the file to mode `0600`. A key path that is not
a regular file — a symlink or directory — is rejected instead of overwritten;
remove it yourself and rerun onboarding.

If requests fail with `created by an older plugin version`, see
[Upgrading](#upgrading). If they fail with `cannot report the port it bound`,
install `@qvac/sdk-tools` beside the plugin, or point `qvacCommand` at a newer
`qvac-sdk`.

## What It Registers

- Provider id: `qvac`
- API adapter: `openai-completions`
- Bearer authentication: the configured provider `apiKey` is required by the
  managed `qvac-sdk serve --openai` process through a file SecretRef
- Base URL: `http://qvac.invalid/v1` in config; each run uses the port reported
  by the plugin's own `qvac-sdk serve --openai --no-default`
- Model catalog: these ids from the shared `@qvac/ai-sdk-provider` catalog:
  `qwen3.5-0.8b`, `qwen3.5-2b`, `qwen3.5-4b`, `qwen3.5-9b`,
  `qwen3.6-27b`, `qwen3.6-35b-a3b`, `gpt-oss-20b`, and `gemma4-31b`. The
  catalog's other ids are not available in OpenClaw

## Current Scope

This package is the native OpenClaw provider/catalog layer. It starts and stops
its own `qvac-sdk serve` from OpenClaw's `prepareRuntimeAuth` hook rather than
reusing the managed-serve host from `@qvac/opencode-plugin`.

The package also exports `createQvacServeModels()` for tools that want to create
the same QVAC serve model block programmatically.
