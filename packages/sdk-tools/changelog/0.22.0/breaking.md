# 💥 Breaking Changes v0.22.0

## Name every public SDK schema key in camelCase

PR: [#5886](https://github.com/tetherto/qvac/pull/5886)

Model config keys are camelCase in `serve.models.<alias>.config`, in `qvac fit --set` and in the `modelConfig` of `POST /qvac/v1/models/fit`. The old keys are still accepted in this release and are removed in the next. Each one prints a warning that names its replacement. The OpenAI-compatible `/v1` routes keep their snake_case fields.

**BEFORE:**
still accepted in this release, with a deprecation warning per key

```json
{
  "serve": {
    "models": {
      "my-llm": { "model": "QWEN3_600M_INST_Q4", "config": { "ctx_size": 8192, "gpu_layers": 99 } },
      "upscaler": {
        "model": "REALESRGAN_X4PLUS",
        "config": { "mode": "upscale", "upscaler": { "tile_size": 128 } }
      }
    }
  }
}
```

```bash
qvac fit QWEN3_8B_INST_Q4_K_M --set ctx_size=8192
```

**AFTER:**

```json
{
  "serve": {
    "models": {
      "my-llm": { "model": "QWEN3_600M_INST_Q4", "config": { "ctxSize": 8192, "gpuLayers": 99 } },
      "upscaler": {
        "model": "REALESRGAN_X4PLUS",
        "config": { "mode": "upscale", "upscaler": { "tileSize": 128 } }
      }
    }
  }
}
```

```bash
qvac fit QWEN3_8B_INST_Q4_K_M --set ctxSize=8192
```

The full old → new map is in `contract/legacy-keys.json`, which `npm run contract:export` writes in `packages/sdk`.

### Music routes

`POST /qvac/v1/audio/generations` and `POST /qvac/v1/audio/edits` take `keyScale` and `timeSignature`. `keyscale` and `timesignature` are accepted in this release with a warning. The `description` of `POST /qvac/v1/audio/understandings` carries both spellings in this release; read `keyScale` and `timeSignature`.

**BEFORE:**

```json
{
  "model": "music",
  "caption": "A calm lo-fi piano piece.",
  "keyscale": "A minor",
  "timesignature": "4/4"
}
```

**AFTER:**

```json
{
  "model": "music",
  "caption": "A calm lo-fi piano piece.",
  "keyScale": "A minor",
  "timeSignature": "4/4"
}
```

### The completion and fine-tuning capability contracts are version 2

`GET /qvac/v1/runtime/capabilities` reports the `completion` and `fine-tuning` contracts at `version: 2`. Every other contract stays at 1. A client that checks for version 1 of either has to accept 2; the example shows `fine-tuning`, and `completion` changes the same way.

**BEFORE:**

```typescript
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 1)
```

**AFTER:**

```typescript
capabilities.some((c) => c.id === 'fine-tuning' && c.version === 2)
```

---

## Give each app its own registry store, with shared model files

PR: [#6069](https://github.com/tetherto/qvac/pull/6069)

The CLI runs as the app `@qvac/cli`. Its KV caches move and start empty, and the registry routes no longer wait on other QVAC processes.

**BEFORE:**

```text
~/.qvac/kv-cache/              KV caches of every QVAC process on the machine
503 registry_busy              returned by /qvac/v1/registry/models while another process used the registry
DELETE /qvac/v1/kv_cache       reclaimed the automatic caches of every QVAC process
```

**AFTER:**

```text
~/.qvac/apps/qvac+cli/kv-cache/   KV caches of the CLI only
503 registry_busy                 deprecated, no longer returned
DELETE /qvac/v1/kv_cache          reclaims the automatic caches of the app the server runs as
```

- KV caches written by earlier versions are not read, so the first turn of each conversation after the upgrade reads its whole prompt, and named cache sessions start again.
- `kv-cache/`, `kv-cache-dir-ids/`, `registry-corestore/` and `corestore/` directly under `~/.qvac` are left in place. `qvac storage` does not list them. Delete them by hand once no app on SDK 0.24 or earlier is left.
- Model files stay in the shared `models/` folder and are not downloaded again. The CLI links an existing file on first use; until then `qvac storage` lists it under the models no app links.

---

## Move the SDK to bare-stow 0.4

PR: [#6120](https://github.com/tetherto/qvac/pull/6120)

`qvac bundle sdk` packs the worker with bare-stow 0.4, which starts a worker as `start({ ipc }, ready)`. Entries the command writes change with the next bundle, so run `qvac bundle sdk` again after upgrading. A hand-written worker entry needs the new signature.

**BEFORE:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start(ipc, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

**AFTER:**

```js
import { startWorker } from '@qvac/sdk/worker'

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [myPlugin] })
}
```

Pear apps install `bare-stow-target-pear-runtime@^0.4.0`, since the SDK's peer range moves to `^0.4.0`.

---

## Ignore backendsDir in model config

PR: [#6136](https://github.com/tetherto/qvac/pull/6136)

`backendsDir` in `serve.models.<alias>.config`, and in the `modelConfig` of `POST /qvac/v1/models/fit`, is ignored. The key is still accepted, and the server logs `"modelConfig.backendsDir" is not supported and was ignored.` Engines load the backends the runtime locates.

**BEFORE:**

```json
{
  "serve": {
    "models": {
      "tts": {
        "model": "TTS_EN_SUPERTONIC_Q8_0",
        "config": { "ttsEngine": "supertonic", "backendsDir": "/path/to/backends" }
      }
    }
  }
}
```

**AFTER:**

```json
{
  "serve": {
    "models": {
      "tts": {
        "model": "TTS_EN_SUPERTONIC_Q8_0",
        "config": { "ttsEngine": "supertonic" }
      }
    }
  }
}
```

---
