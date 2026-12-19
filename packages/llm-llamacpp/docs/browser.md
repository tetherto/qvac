# Browser (WebAssembly + WebGPU)

`@qvac/llm-llamacpp` ships browser engines next to the native prebuilds. The
shared model, generation-handler and utility sources are compiled with
Emscripten against Fabric's WebGPU backend and exposed through the same
`LlmLlamacpp` class.

## How it is selected

The package's `browser` field swaps these modules when a bundler targets the
browser:

| Module                    | Browser replacement                                        |
| ------------------------- | ---------------------------------------------------------- |
| `binding.js` (Bare addon) | `binding.browser.js` (WebAssembly build)                   |
| `@qvac/infer-base`        | `browser/infer-base.js` (browser-safe inference helpers)   |
| `bare-fs`                 | `browser/fs.js` (native-only filesystem operations reject) |
| `bare-path`               | `browser/path.js` (POSIX subset)                           |

`binding.browser.js` selects one of four engines at runtime: wasm32 or
Memory64, and JSPI or Asyncify. Browsers with JSPI (Chrome and Edge 137,
Firefox 153, Safari 27 and later) get a JSPI engine, which loads faster and
uses less CPU per generated token; older browsers get the Asyncify engine.
Safari has no Memory64 and uses the wasm32 engines. A bundler emits all four
variants, but the browser fetches only the one it selects. Each `.wasm` file
must remain next to its matching `.mjs` loader.

Vite preserves that loader-to-Wasm layout automatically. Plain esbuild emits
the loader chunks but does not copy files referenced through `new URL()`.
After an esbuild bundle, copy the four binaries from
`node_modules/@qvac/llm-llamacpp/prebuilds/web/` into the directory containing
the emitted loader chunks:

```sh
cp node_modules/@qvac/llm-llamacpp/prebuilds/web/*.wasm dist/
```

## Requirements

- Run it in a **Dedicated Worker**. Between GPU waits the engine runs on the
  calling thread.
- WebGPU with `shader-f16` is required for the GPU path. When no compatible
  adapter is available, the engine logs the fallback and runs on the CPU.
  Applications that require GPU execution should check WebGPU before loading
  and verify `backendDevice: 'gpu'` in the completion statistics.
- No cross-origin isolation is needed. The build uses no threads or
  `SharedArrayBuffer`.
- The wasm32 engine has a 4 GiB linear-memory ceiling. The Memory64 engine is
  configured for up to 16 GiB of linear memory. Model files are not copied
  whole into that memory; usable model size also depends on the model's CPU
  allocations, browser limits and available GPU memory.

## Model files

Model paths are absolute paths in the origin private file system (OPFS).
`/models/qwen.gguf` refers to `models/qwen.gguf` under
`navigator.storage.getDirectory()`. Files are mounted read-only into the
engine and read on demand; they are not copied whole into WebAssembly memory.

For a sharded GGUF, pass the first shard path only. Every shard must be in the
same OPFS directory with its original `*-00001-of-000NN.gguf` name. The
binding verifies that the set is complete before loading it.

`files.projectionModel`, `config.lora`, and
`config.spec_draft_model`/`config['spec-draft-model']` use the same absolute
OPFS path rules. Every path's form (absolute, first shard) is checked before
the engine starts; whether the file exists is checked when it is mounted. For a
sharded draft model, pass its first shard path. `config.lora` takes one adapter
path, which may contain commas; `lora-scaled`, `control-vector` and
`control-vector-scaled` are rejected at load.

```js
import LlmLlamacpp from '@qvac/llm-llamacpp'

const model = new LlmLlamacpp({
  files: { model: ['/models/qwen.gguf'] },
  config: { device: 'gpu', gpu_layers: '99', ctx_size: '4096', flash_attn: 'on' }
})
await model.load()
const response = await model.run([{ role: 'user', content: 'Hello' }])
response.onUpdate((text) => console.log(text))
await response.await()
await model.unload()
```

## Finetuning files

Browser finetuning dataset, chat-template, output, and checkpoint paths may be
safe relative or absolute OPFS paths. Path segments must not be `.` or `..`;
for example, use `checkpoints/run-1` or `/checkpoints/run-1`, not
`./checkpoints/run-1`.
NUL characters are rejected. Outputs and completed checkpoints are persisted
in OPFS, so finetuning requires OPFS support. A dataset or chat template
removed from OPFS is missing for the next run, as on native.

A checkpoint is copied to OPFS as a whole: its files go to a new
`.qvac-data-*` folder inside the step folder, and a `.qvac-complete` file
written last names that folder. A copy that fails part-way leaves the previous
one in use, and only complete pause checkpoints are restored. To read a
checkpoint's files from OPFS, look in the folder `.qvac-complete` names, for
example `checkpoints/checkpoint_step_00000002/.qvac-data-<id>/`.

Without `checkpointSaveDir`, checkpoints go to `checkpoints` in the OPFS root,
the browser equivalent of the native `./checkpoints`. Every page of the origin
shares that directory, so a run can pick up or remove another run's pause
checkpoint. Give each independent run its own `checkpointSaveDir`. When pages
share a checkpoint directory, a pause checkpoint already in a loaded model's
worker stays there after another page removed it.

As on native, `finetune()` resumes from a `pause_checkpoint_step_*` directory
it finds in `checkpointSaveDir`, also after a page reload. `cancel()` after a
`finetune()` on the same model clears that pause checkpoint so the next run
starts fresh, and `cancelJob()` leaves it in place. Unlike native, which logs a
failed removal, `cancel()` rejects when the pause checkpoint cannot be removed
from OPFS, and the removal is retried before the next `finetune()` and at
`unload()`, so that run cannot resume from it. Removing it from OPFS directly
does not reach the worker while any model there is loaded.

## Cache files

Non-ephemeral `cacheKey` runs and `saveCache()` require OPFS because their
contract promises durable files. Inference without a cache key, an ephemeral
cache, and a read-only `baseCacheKey` write no cache files, so they do not
need OPFS.

As on native, `unload()` writes the conversations with unsaved turns, except
ephemeral ones, and logs a failed write. It then copies to OPFS the cache file
of every key the model used; a failed copy fails the unload so that it can be
retried. As natively, `discardCache()` drops the model's state for a key and
leaves the cache file for later runs.

A cache key must name a file. One that names a directory or sits under a file,
in the worker's memory or in OPFS, is refused; natively such a request runs
without its cache.

Files stay in the worker's memory while any model there is loaded, so a cache
file removed from OPFS meanwhile still reaches later runs in that worker. Once
the last model has unloaded, the worker releases its engine and that memory,
and the next load starts a fresh engine that reads its files from OPFS.

With `cache_checkpoint_storage: 'disk'`, conversation snapshots go to a
private `qvac_llamacpp_*` folder under `cache_checkpoint_dir` in the worker's
memory, never to OPFS, so they are lost on reload and when the worker releases
its engine. The directory must already exist in the worker's memory when the
model loads; `/tmp` always does. It cannot be inside a
`pause_checkpoint_step_*` folder, which restoring or clearing a pause
checkpoint replaces. A cache key or finetune path inside that
private folder is refused, and copying a finetune output or checkpoint
directory around it to OPFS leaves the snapshots out.

Copies of one cache, output or checkpoint path to OPFS take a Web Lock, so
workers of the same origin do not interleave them. Writable cache, output and
checkpoint paths must still not be shared by simultaneous model workers.
Without Web Locks, copies are ordered only within one worker.

## Current browser binding scope

Supported:

- Completion and streaming
- Batch completion and multiple concurrent `run()` calls when `parallel >= 2`
- Projection-backed multimodal inference from `Uint8Array` media
- Reasoning models
- Tool calling
- Generation parameters
- Per-job cancel during generation; a queued job can also be cancelled before it starts.
  As on native, `cancel()` resolves once the cancelled work has stopped, so a
  following `run()` is not refused as busy
- Runtime stats
- `saveCache`/`discardCache`; saved cache files are persisted in OPFS and restored after reload
- `calcTokens` while the engine is idle
- `top_logprobs` events and `continue_final_message`
- `finetune()`, including progress events, pausing to a checkpoint and resuming
  from it, cancellation, and final adapter output persisted in OPFS. Operations
  the WebGPU backend does not implement run on the CPU, single-threaded, so
  browser training is much slower than native GPU training.
- `assessFit()` returns `unknown`. The request is checked first. A CPU load
  then returns `cpu-load` without reading the model, as natively. Any other
  load also validates the complete GGUF metadata and normalized load
  configuration; the reason is then the native one for a LoRA adapter (not
  opened, as natively, so it need not be downloaded yet), a projector or `fit`
  turned off, and `measurement-failed` for any other load:
  WebGPU does not expose current free or total device memory, so the browser
  cannot break the load down per device or produce a native-style verdict.
- Single-file and sharded GGUF models
- Mounting and forwarding projection, LoRA and external speculative model files
- Load and unload

| Outside the current binding scope                | Behaviour                                                   |
| ------------------------------------------------ | ----------------------------------------------------------- |
| `load_mode` other than `auto`/`none`             | Rejected at load; weights are read, never memory-mapped     |
| RPC servers and native backend/cache directories | Rejected at load                                            |
| `lora-scaled` and control vectors                | Rejected at load                                            |
| Multiple LoRAs                                   | Not supported; a comma-separated `lora` is read as one path |

With `parallel: 1`, one request runs at a time in the Worker. With
`parallel >= 2`, Fabric's continuous-batching scheduler advances multiple
requests cooperatively between browser event-loop turns. `rejectWhenBusy`
controls whether a request fails fast or waits when every configured slot is
occupied.
`calcTokens()` fails with `RUN_BUSY` instead of waiting behind another engine
operation.

The model's `backend` setting also accepts `webgpu`. The browser build ships
no other GPU backend.
