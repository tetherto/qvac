import QvacLogger = require("@qvac/logging");
import { QvacResponse } from "@qvac/infer-base";
import { assessFit as assessFitImpl, type LlamaFitDevice, type LlamaFitRequest, type LlamaFitResult, type LlamaFitStats, type LlamaFitStatus, type LlamaFitUnknownReason } from "./fit";
import type * as AddonModule from "./addon";
type BareEventMap = Record<string | symbol, unknown[]>;
/** Aliases: inside the namespace, `QvacResponse` resolves to its own member. */
type InferQvacResponse = QvacResponse;
type InferQvacResponseOf<Output> = QvacResponse<Output>;
/** Aliases so the class expression's body can name the namespace types below. */
type BatchPrompt = LlmLlamacpp.BatchPrompt;
type BatchResponse = LlmLlamacpp.BatchResponse;
type CalcTokensInput = LlmLlamacpp.CalcTokensInput;
type FinetuneHandle = LlmLlamacpp.FinetuneHandle;
type FinetuneOptions = LlmLlamacpp.FinetuneOptions;
type LlmLlamacppArgs = LlmLlamacpp.LlmLlamacppArgs;
type Message = LlmLlamacpp.Message;
type RunOptions = LlmLlamacpp.RunOptions;
declare const REASONING_EFFORT_LEVELS: readonly ["minimal", "low", "medium", "high", "xhigh", "max"];
/**
 * Validates the single model path. For a sharded GGUF, pass only the first
 * shard; Fabric discovers the remaining shards. Weight streaming is unsupported.
 */
declare function validateModelPath(files: string[]): string;
interface LlmLlamacpp {
    /** The engine interface, or `null` before `load()` and after `unload()`. Advanced/test access only. */
    addon: LlmLlamacpp.Addon | null;
    opts: {
        stats?: boolean;
    };
    logger: QvacLogger;
    state: {
        configLoaded: boolean;
    };
    load(): Promise<void>;
    /**
     * Run inference. When the model was loaded with `config.parallel >= 2`,
     * multiple `run()` calls may be concurrently in flight (continuous
     * batching): separate top-level calls are decoded together across slots,
     * and each call returns an independent `QvacResponse` that receives only
     * its own output tokens and stats. A call at capacity throws an `Error` with `code === 'RUN_BUSY'`
     * when the effective `rejectWhenBusy` policy is `true` (the default for
     * `parallel: 1`), and queues until a slot frees when it is `false` (the
     * default for `parallel >= 2`). Use `response.cancel()` to cancel just
     * that call's job or batch group.
     */
    run(prompt: Message[], runOptions?: RunOptions): Promise<LlmLlamacpp.RunResponse>;
    run(prompt: (Message[] | BatchPrompt)[]): Promise<BatchResponse>;
    finetune(finetuningOptions: FinetuneOptions): Promise<FinetuneHandle>;
    /**
     * Global cancel: stops every job live at the moment of the call — in-flight
     * and queued, across all concurrent `run()` calls — plus any finetuning in
     * progress (its pause checkpoint is removed so the next `finetune()` starts
     * fresh). For cancelling a single request or batch group, use
     * `response.cancel()` on that call's response instead. Resolves once the
     * cancelled work has stopped, so a following `run()` is not refused as busy.
     */
    cancel(): Promise<void>;
    pause(): Promise<void>;
    unload(): Promise<void>;
    /**
     * Write the conversation kept in memory for `cacheKey` to that file now.
     * Waits for a request running on that key, not one still queued, so read a
     * response to the end first. Writes only when the file lacks turns, and
     * rejects when nothing is cached under the key or the write fails (the
     * conversation then stays in memory, still unsaved).
     */
    saveCache(cacheKey: string): Promise<void>;
    /**
     * Drop the conversation kept in memory for `cacheKey` without writing it,
     * so no later eviction or unload writes it. Waits for a request running on
     * that key. The file, if one was written, is left alone: delete it too to
     * remove the conversation from disk.
     */
    discardCache(cacheKey: string): Promise<void>;
    /**
     * Tokens `input` takes on the loaded model, without running it. `text`
     * alone is counted raw, with no chat template and no BOS. With `history` or
     * `tools` the conversation, `text` (even empty) appended as the last user
     * turn, is rendered by the chat template as the opening request of a fresh
     * conversation, with BOS and the generation prompt, as `run()` renders it.
     * Tools the template leaves out are not counted. `tools` alone has no
     * message to render and rejects, as `run()` does. Never queues behind
     * `run()`: it reads only load-time state. A wrong-typed argument rejects
     * with `TypeError`, and before `load()` it rejects with `Model is not
     * loaded`. Other invalid input, a media message included, rejects with code
     * `InvalidArgument`; a conversation the chat template cannot render fails
     * as it would in `run()`.
     */
    calcTokens(input: CalcTokensInput): Promise<number>;
    getState(): {
        configLoaded: boolean;
    };
}
interface LlmLlamacppConstructor {
    new (args: LlmLlamacppArgs): LlmLlamacpp;
    readonly prototype: LlmLlamacpp;
    /** Validates and returns the single absolute model path; split models require the first shard. */
    readonly validateModelPath: typeof validateModelPath;
    readonly assessFit: typeof assessFitImpl;
}
/** LLM client wrapping LlamaInterface for inference, finetuning, and pause/resume. */
declare const LlmLlamacpp: LlmLlamacppConstructor;
declare namespace LlmLlamacpp {
    type NumericLike = number | `${number}`;
    type AddonMessage = AddonModule.AddonMessage;
    type AddonMediaMessage = AddonModule.AddonMediaMessage;
    type AddonRunJobMessage = AddonModule.AddonRunJobMessage;
    /**
     * Discriminated admission result: the binding only sets `id` when a job was
     * accepted.
     */
    type AdmissionResult = AddonModule.AdmissionResult;
    type AddonRunJobResult = AddonModule.AddonRunJobResult;
    type AddonBatchRunItem = AddonModule.AddonBatchRunItem;
    /**
     * Batch admission result. The per-sequence `ids` are reported on both
     * branches (they are assigned while parsing the batch input); the native
     * group id used to route the batch's terminal events exists only when the
     * batch was accepted.
     */
    type AddonBatchRunResult = AddonModule.AddonBatchRunResult;
    interface Addon {
        activate(): Promise<void>;
        /** Single-request admission: resolves the accepted flag plus the binding-assigned job id. */
        runJob(data: AddonRunJobMessage[]): Promise<AddonRunJobResult>;
        /** Batch admission: resolves the accepted flag plus the assigned sequence ids. */
        runJob(data: AddonBatchRunItem[]): Promise<AddonBatchRunResult>;
        cancel(): Promise<void>;
        /** Cancel a single job by its binding-assigned id, leaving other jobs running. */
        cancelJob(id: number): Promise<void>;
        /** Active jobs (in-flight + queued) reported by the selected binding. */
        activeJobs(): number;
        /**
         * Requests occupying or waiting for a continuous-batching slot
         * (active + pending). Capacity is consumed in slots, not jobs — one batch
         * job of N prompts takes up to N — so admission compares the max of this and
         * `activeJobs()` against `parallel`. 0 when no batch scheduler is active
         * (`parallel: 1`). Optional: an older binding may not export it.
         */
        activeSlots?(): number;
        /** Resolves the scheduler-minted exclusive-job id when admitted, `false` when rejected. */
        finetune?(params: FinetuneOptions): Promise<number | false>;
        unload(): Promise<void>;
    }
    interface LlamaConfig {
        /**
         * Device class to run on: `'gpu'`, `'cpu'` or `'npu'`. `'npu'` selects the
         * first NPU fabric lists, the AMD XDNA NPU on Linux x64, falls back to the
         * GPU order and then the CPU when there is none, and
         * cannot be combined with `backend`, `devices`, `split-mode`, `main-gpu`,
         * `rpc-servers` or finetuning. Only the defaults `backend: 'auto'`,
         * `devices: ''` and `split-mode: 'none'` are accepted with it. GPU
         * selection never picks the NPU.
         */
        device?: string;
        /**
         * Comma-separated GPU backend priority list, e.g. `'cuda,vulkan'`.
         * Accepted names: cuda, vulkan, metal, opencl, webgpu, plus
         * `auto` for no preference. An unrecognised name is rejected; a recognised
         * one with no device present is skipped. Use `device: 'cpu'` to run on CPU.
         * Use `device: 'npu'` for the AMD XDNA NPU.
         */
        backend?: string;
        gpu_layers?: NumericLike;
        ctx_size?: NumericLike;
        /**
         * Main GGML threadpool busy-wait level, from 0 (sleep while idle) to 100
         * (maximum polling). Defaults to 0. Values above 0 can reduce worker wake
         * latency for CPU-heavy workloads, but consume CPU while GPU work runs.
         */
        poll?: NumericLike;
        /**
         * Batch GGML threadpool busy-wait level. Defaults to `poll`, or 0 when
         * neither option is set.
         */
        "poll-batch"?: NumericLike;
        system_prompt?: string;
        lora?: string;
        temp?: NumericLike;
        top_p?: NumericLike;
        top_k?: NumericLike;
        predict?: NumericLike;
        seed?: NumericLike;
        load_mode?: "auto" | "none" | "mmap" | "mlock" | "mmap+mlock" | "dio";
        reverse_prompt?: string;
        repeat_penalty?: NumericLike;
        presence_penalty?: NumericLike;
        frequency_penalty?: NumericLike;
        tools?: boolean | string;
        verbosity?: NumericLike;
        "main-gpu"?: NumericLike | string;
        /**
         * How to split the model across devices: local GPUs, plus remote ones
         * registered with `rpc-servers`.
         *
         * - 'none' (default) — pin the whole model to a single GPU.
         * - 'layer' — pipeline parallelism; each GPU holds a contiguous slice of
         *   layers. The compatible choice, effective on every backend shipped here.
         * - 'tensor' — EXPERIMENTAL tensor parallelism via qvac-fabric's meta
         *   device; weights *and* KV cache are split across the eligible devices
         *   the addon pins.
         *   Desktop only (rejected on Android/iOS). Requires flash attention, so
         *   'flash-attn': 'off' is rejected with InvalidArgument. Disables auto-fit
         *   — gpu_layers then defaults to every layer and ctx_size to the model's
         *   trained context, so set ctx_size explicitly for large models. Not
         *   available for every architecture; unsupported ones are rejected up
         *   front with the architecture named.
         *
         * 'row' (llama.cpp's legacy split-buffer tensor parallelism) is rejected
         * with InvalidArgument: it never took effect on any shipped backend. Use
         * 'layer' or 'tensor'. See docs/multi-gpu.md.
         */
        "split-mode"?: "none" | "layer" | "tensor";
        /**
         * Flash attention. Defaults to `'on'`, except when finetuning or on a
         * BitNet model, where it is forced off. `'auto'` lets qvac-fabric decide.
         *
         * qvac-fabric treats `'on'`, `'enabled'`, `'true'` and `'1'` as
         * equivalent, and likewise `'off'`, `'disabled'`, `'false'` and `'0'`;
         * `'auto'` is a third state, not a synonym for either. All spellings are
         * lower-case — matching is case-sensitive, and any other value is rejected
         * with `InvalidArgument` naming the accepted spellings.
         *
         * **`'auto'` and the KV-cache default.** On a GPU backend the addon
         * defaults `cache-type-k`/`-v` to q8_0 when flash attention is on, roughly
         * halving KV-cache memory. `'auto'` deliberately does *not* trigger that
         * default and keeps f16: a quantized V cache forces qvac-fabric to promote
         * AUTO to ENABLED, which would skip the runtime capability probe that
         * `'auto'` exists to run. Set `cache-type-k`/`-v` explicitly alongside
         * `'auto'`, or use `'on'`, to get both. The exception is
         * `split-mode: 'tensor'`, where qvac-fabric promotes AUTO unconditionally
         * so there is no probe to preserve — `'auto'` takes the q8_0 default there
         * exactly as `'on'` does.
         *
         * Required by `split-mode: 'tensor'` — combining the two with a falsey
         * value is rejected with `InvalidArgument` rather than surfacing as an
         * opaque native failure. All four falsey spellings are rejected; `'auto'`
         * is accepted, since qvac-fabric promotes it to ENABLED for that mode.
         *
         * The `flash_attn` spelling is also accepted at runtime and reaches the
         * addon through the index signature below, matching how `main-gpu` and
         * `split-mode` type only their hyphen form. Supplying both is an error and
         * is rejected with `InvalidArgument`: both are dispatched to qvac-fabric
         * and which one wins is unspecified.
         */
        "flash-attn"?: "on" | "off" | "auto" | "enabled" | "disabled" | "true" | "false" | "0" | "1";
        /** Proportions for distributing layers/rows across GPUs (e.g. '1,1' for equal split, '3,1' for 75/25). */
        "tensor-split"?: string;
        /**
         * Comma-separated `host:port` endpoints of remote `ggml-rpc-server`
         * processes, e.g. `'10.0.0.1:50052,10.0.0.2:50052'`. Their devices join the
         * local ones and can then be selected with `devices`, letting a single
         * model run split across several machines.
         *
         * Only the machine loading the model needs the model file. Every endpoint
         * must be reachable at load time — an unreachable one fails the load rather
         * than being skipped. Endpoints must run a server built from the same
         * qvac-fabric revision as this addon, since the RPC wire protocol is
         * versioned and mismatched builds refuse to connect.
         * With the default `split-mode: 'none'`, `devices` must name one device;
         * automatic single-device selection never picks an RPC device.
         * A load also fails if its final device selection uses none of the devices
         * registered by these endpoints.
         *
         * The channel is unauthenticated: use it only on a trusted private network.
         */
        "rpc-servers"?: string;
        /**
         * Explicit ggml device list, e.g. `'RPC0,RPC1'`. Overrides automatic
         * placement, including the multi-GPU behaviour of spreading across every
         * visible device — which is rarely what you want once remote devices are
         * registered, since the list then mixes local and remote. Names come from
         * the ggml registry (`RPC0`, `RPC1`, … for remote devices, in the order
         * given to `rpc-servers`). Multiple names require `split-mode: 'layer'`
         * or `'tensor'`; the default `'none'` accepts only one device.
         */
        devices?: string;
        "cache-type-k"?: string;
        "cache-type-v"?: string;
        /** Maximum reported image pixel count in megapixels before decoding. Default: 50. */
        "image-max-megapixels"?: string;
        /** Alias for image-max-megapixels. Set only one spelling. */
        image_max_megapixels?: string;
        /**
         * Run the multimodal projector (mmproj / vision encoder) on the GPU. Accepts
         * 'true'/'on'/'1' or 'false'/'off'/'0'. When unset, the backend is auto-selected
         * per device class: GPU on desktop/iOS and Android Adreno 800+; CPU on all other
         * Android GPUs (Arm Mali, Adreno <800, and GPUs whose Adreno tier can't be
         * detected) — the LLM layers still run on the GPU while the projector stays on
         * CPU. On an NPU load it defaults to a GPU beside the NPU, else the CPU; `true`
         * with no GPU runs it on the NPU. Only honoured when a GPU or NPU backend is
         * selected (ignored with a warning on CPU).
         */
        "mmproj-use-gpu"?: string;
        /**
         * Run part of the vision encoder's FFN through a Core ML sidecar on
         * macOS arm64 and iOS, as `--coreml-ffn-vision`: Qwen3.5-2B and 4B
         * projectors, for images of 256 or more patches. `''`, `'true'`,
         * `'on'`, `'enabled'` or `'1'` turns it on; `'false'`, `'off'`,
         * `'disabled'` or `'0'` (default) keeps it off, lower-case only. Other
         * vision encoders and builds keep the normal FFN, with a warning. The
         * compiled programs go to `coreml-ffn-cache`. Also accepted as
         * `coreml_ffn_vision`, and negated as `no-coreml-ffn-vision` /
         * `no_coreml_ffn_vision`, where `''` or a true value turns it off;
         * supplying more than one spelling is an error.
         */
        "coreml-ffn-vision"?: string;
        /** Writable directory for OpenCL kernel binary cache. Required on Android for fast GPU startup. */
        openclCacheDir?: string;
        /**
         * Pass `''` to run part of each FFN through a Core ML sidecar on Apple
         * Silicon (macOS and iOS) while Metal runs the rest. Supported for
         * Qwen3.5-0.8B/2B/4B/9B and Qwen3.8-27B; other models, builds and
         * contexts log a warning and run on Metal. On Qwen3.5, every batch of 32
         * or more tokens (64 on 0.8B) uses it. That includes decode steps under
         * `parallel` with that many active sequences, so continuous batching gains
         * as well as prompt processing. Qwen3.8-27B uses it for batches of 256 or
         * more tokens. The first load exports and compiles the programs into
         * `coreml-ffn-cache`; later loads reuse them. `assessFit` does not count
         * the sidecar's memory.
         */
        "coreml-ffn"?: string;
        /**
         * Writable directory for the compiled programs of `coreml-ffn` and
         * `coreml-ffn-vision`, private to the app: programs already in it are
         * loaded without verification. Defaults to `$LLAMA_CACHE/coreml-ffn`,
         * else `~/Library/Caches/llama.cpp/coreml-ffn`.
         */
        "coreml-ffn-cache"?: string;
        /**
         * Smallest batch, in tokens, that runs part of its FFN through Core ML,
         * `2` to `512`. Defaults to 32 on Qwen3.5-2B/4B/9B, 64 on 0.8B and 256
         * otherwise. With `parallel`, it is also the number of active sequences
         * from which decode steps use Core ML.
         */
        "coreml-ffn-min-tokens"?: NumericLike;
        /**
         * Reasoning channel budget. `-1` (default) leaves the model's reasoning
         * channel on; `0` disables it; any positive integer caps the reasoning
         * channel at that many tokens (the sampler force-emits `</think>` once
         * the budget is exhausted).
         */
        reasoning_budget?: number | `${number}`;
        /**
         * Number of concurrent sequence slots for continuous-batching (`--parallel` /
         * `n_parallel` in llama.cpp). Values `>= 2` activate the continuous-batch
         * scheduler: the prompts of a single batch-array `run()` call and separate
         * concurrent top-level `run()` calls are both decoded together across slots,
         * so multiple responses can be active at once. Default `1` (sequential, a
         * single response active at a time, batching disabled).
         *
         * Cost: `parallel` is a real resource commitment, sized upfront so a busy
         * server is ready to serve at full concurrency with no warm-up. The KV
         * cache is split evenly across the slots (each gets `ctx_size / parallel`
         * tokens). Native builds create an eager `parallel`-sized admission worker
         * pool and a scheduler worker; the no-thread browser build advances the
         * scheduler cooperatively between event-loop turns. On MiniMax-M3,
         * `parallel >= 2` turns sparse attention off; DeepSeek V4
         * and long-RoPE models have known issues with it
         * (docs/continuous-batching.md). Size it to the concurrency you actually
         * intend to serve, not to a generous upper bound.
         *
         * Range `1..256`. The upper bound is the engine's own sequence limit
         * (`LLAMA_MAX_SEQ`): a larger value is rejected up front rather than
         * allocating an invalid slot layout and then failing the model load with a
         * generic error. `ctx_size / parallel` must also leave at least one token
         * per slot, so a `parallel` too large for the context is refused as an
         * `InvalidArgument` naming both knobs.
         */
        parallel?: NumericLike;
        /**
         * Per-sequence cap on the process-local full-state checkpoints kept for
         * cached requests on hybrid / recurrent models (Qwen3.5, Jamba,
         * Granite-Hybrid, DeepSeek V4, ...). Such models cannot trim a KV tail,
         * so a diverging history is served by restoring the longest checkpoint
         * that is still a prefix of the new prompt. A committed cached request
         * adds one, at the end of its history, holding only the state a tail
         * trim cannot rebuild. The default is 1: the last one, which an ordinary
         * next turn and a regenerate restore. `2` also keeps the one before it,
         * which an edit of the last user message restores. Changing the user
         * message k-th from the end (1 = the last) without reprocessing the whole
         * conversation needs at least k + 1; with the default 1, editing the last
         * user message reprocesses everything. `0` keeps and takes none (every
         * divergent turn is a cold prefill), the maximum is 1024.
         * Sliding-window models (Gemma 3/4, gpt-oss, without `swa_full`) take
         * them too: their checkpoints hold the window cells, restored when a
         * turn diverges behind the window. Ignored on other pure-attention
         * models, which never take checkpoints.
         * Also accepted as `cache-checkpoints`; supplying both is an error.
         */
        cache_checkpoints?: NumericLike;
        /**
         * Byte budget for the checkpoints kept per sequence, enforced before
         * `cache_checkpoints`: the oldest checkpoints are dropped until the total
         * payload fits. `0` (default) is unlimited. When set, the model load fails
         * with `InvalidArgument` if the budget cannot hold `cache_checkpoints`
         * checkpoints of the largest size the context allows (on a sliding-window
         * model, a full window), so a misconfigured budget is reported up front
         * rather than discovered mid-conversation.
         * Also accepted as `cache-checkpoints-max-bytes`.
         */
        cache_checkpoints_max_bytes?: NumericLike;
        /**
         * Where checkpoints and the per-request rollback snapshot live:
         * `'memory'` (default) keeps them in host RAM so a cached chat never
         * touches the disk, `'disk'` writes them to files in
         * `cache_checkpoint_dir`, which it requires. Each snapshot holds only the
         * state a tail trim cannot rebuild, a size fixed by the model (about 20 MB
         * on Qwen3.5-0.8B; on sliding-window models the window cells, which reach
         * hundreds of MB on larger ones). Also accepted as
         * `cache-checkpoint-storage`.
         */
        cache_checkpoint_storage?: "disk" | "memory";
        /**
         * Required with `cache_checkpoint_storage: 'disk'`, and refused without
         * it: where checkpoint files go, inside a private directory the addon
         * creates in it (mode 0700; on Windows, the directory itself). There is
         * no default, because the OS temp directory is not usable on every
         * platform (Android); on mobile, pass the app's cache directory. The load
         * fails with `InvalidArgument` when it is missing, empty, or unusable.
         * Also accepted as `cache-checkpoint-dir`.
         */
        cache_checkpoint_dir?: string;
        /**
         * Host-RAM budget, in MiB, for conversations that are not running: a
         * `cacheKey` switch (single prompt) or a slot eviction (batch) moves the
         * conversation there instead of writing its file, and the next request on
         * that key restores it from there. A write-back cache: unsaved turns reach
         * the file on `saveCache()`, when the budget pushes the entry out, or at
         * unload; ephemeral entries are dropped instead. `0` (default) is off; the
         * maximum is 1048576 (1 TiB). Also accepted as `cache-ram-mib`.
         */
        cache_ram_mib?: NumericLike;
        /**
         * Whether a request on a decoder-only model may start from state another
         * conversation left: the memory a request without a `cacheKey` keeps,
         * another key's state in a sequence or the RAM tier, or a `cacheKey` file
         * the model has used. `'true'` (default) shares it, as llama-server's
         * prompt cache does. `'false'` keeps every request to its own key's state,
         * for a model serving callers who must not learn through `cacheTokens` or
         * timing whether another conversation shares their prompt: a request
         * without a key starts cold and is reset afterwards, a new key starts cold,
         * and `baseCacheKey` has no effect. Also accepted as
         * `cache-share-across-keys`.
         */
        cache_share_across_keys?: "true" | "false" | "on" | "off" | "1" | "0";
        /**
         * Speculative decoding, as llama-server's `--spec-type`. `'draft-mtp'`
         * drafts with the model's own multi-token-prediction (MTP / NextN) head,
         * or with the external MTP head given as `spec_draft_model`; the model or
         * the head must ship MTP layers (`blk.N.nextn.*`), or the load fails.
         * `'draft-dflash'` drafts with the DFlash model given as
         * `spec_draft_model`, and `'draft-dspark'` with the DSpark model (a
         * DFlash model with a Markov head) given as `spec_draft_model`. `'auto'`
         * reads which of the three from the `spec_draft_model` header, as
         * llama-server does for `-md` without `--spec-type`: a `dflash` model is
         * DSpark with a Markov head and DFlash without, and MTP is detected only
         * by the last block's `blk.N.nextn.eh_proj` tensor, so a Gemma 4
         * assistant needs `'draft-mtp'` given explicitly. It fails the load for
         * a model none of them fits. Either way the
         * model verifies the draft, so the output keeps the distribution of plain
         * decoding. `'none'` (default) decodes one token per step. Works on single
         * prompts, multimodal prompts and continuous batching. Also accepted as
         * `spec-type`.
         */
        spec_type?: "none" | "draft-mtp" | "draft-dflash" | "draft-dspark" | "auto";
        /**
         * Absolute path of the draft model, as llama-server's
         * `--spec-draft-model` (`-md`): the DFlash or DSpark model, required by
         * `spec_type: 'draft-dflash'` and `'draft-dspark'`, or an external MTP
         * head for `spec_type: 'draft-mtp'`. The draft model is placed like the
         * model (`device`, `gpu_layers`). Also accepted as `spec-draft-model`.
         */
        spec_draft_model?: string;
        /**
         * Longest draft per step (default 3, or 5 for `draft-dflash`; maximum 64),
         * as `--spec-draft-n-max`. Requires `spec_type`. Also accepted as
         * `spec-draft-n-max`.
         */
        spec_draft_n_max?: NumericLike;
        /**
         * Shortest draft worth verifying (default 0); shorter drafts are
         * dropped. As `--spec-draft-n-min`. Also accepted as `spec-draft-n-min`.
         */
        spec_draft_n_min?: NumericLike;
        /**
         * Minimum draft-head probability for a token to extend the draft
         * (default 0, between 0 and 1), as `--spec-draft-p-min`. With
         * `'draft-dspark'` it is the confidence head's threshold: the draft stops
         * at the first token below it. With a DSpark model that has no confidence
         * head, a value above 0 makes fabric refuse to draft, and the model
         * decodes without speculation, as llama-server does. Also accepted as
         * `spec-draft-p-min`.
         */
        spec_draft_p_min?: NumericLike;
        /**
         * Lattice drafters only (DFlash2, DSpine and LiliCorr drafts, run by
         * `'draft-dflash'` or `'auto'`): keep this many drafted tokens unless
         * the full draft's expected accepted tokens pay for
         * `spec_draft_long_cost`, as `--spec-draft-n-short`. `0` (default)
         * keeps the whole draft; otherwise at least `spec_draft_n_min`, maximum
         * 64. Greedy drafts only. A nonzero value fails the load with
         * `InvalidArgument` when the type, including the one `'auto'` detects,
         * is not `'draft-dflash'` (`assessFit` rejects it too), and when fabric
         * throws while initializing the speculative state, such as for a draft
         * that is not a lattice drafter, where llama-server logs it and decodes
         * without speculation. A model whose context cannot remove sequence
         * tails still loads without speculation, with a warning. Also accepted
         * as `spec-draft-n-short`.
         */
        spec_draft_n_short?: NumericLike;
        /**
         * The cost of a step that verifies the full draft relative to one that
         * verifies `spec_draft_n_short` tokens (default 1, above 0), as
         * `--spec-draft-long-cost`. Also accepted as `spec-draft-long-cost`.
         */
        spec_draft_long_cost?: NumericLike;
        [key: string]: string | number | boolean | string[] | undefined;
    }
    interface LlmLlamacppArgs {
        /** One absolute model path, or only the first shard path. Weight buffers, multiple paths and tensor-name files are unsupported. */
        files: {
            model: [string];
            projectionModel?: string;
        };
        config: LlamaConfig;
        logger?: QvacLogger | Console | null;
        /**
         * `rejectWhenBusy` is the instance-level admission policy when the worker
         * pool is full; defaults to `true` for `parallel: 1` and `false` for
         * `parallel >= 2`, and can be overridden per call via
         * `RunOptions.rejectWhenBusy` (see its doc for the full contract).
         */
        opts?: {
            stats?: boolean;
            rejectWhenBusy?: boolean;
        };
    }
    /**
     * One ordered piece of a message's `content`. Media parts keep their place in
     * the turn: a single user message can interleave text and media, which a
     * string `content` plus separate `type: "media"` messages cannot express
     * without splitting the turn.
     */
    type UserContentPart = {
        type: "text";
        text: string;
    } | {
        type: "media";
        /**
         * Either an absolute path to the media file (`string`) or its raw bytes
         * (`Uint8Array`), the same two forms a `type: "media"` message accepts.
         */
        content: string | Uint8Array;
    };
    interface UserTextMessage {
        role: "system" | "assistant" | "user" | "tool" | "session" | string;
        /**
         * Plain text, or ordered text/media parts rendered as one turn. Media parts
         * are only valid on user messages.
         */
        content: string | UserContentPart[];
        /**
         * An assistant turn's reasoning, separate from its answer in `content`, as
         * in OpenAI-compatible APIs. Optional: an answer sent back with its
         * reasoning inline (`<think>…</think>` first, as the model streamed it) is
         * split into the two, using the reasoning markers the chat template
         * reports, so the template can drop or place it. Ignored on other roles.
         */
        reasoning_content?: string;
        type?: undefined;
        /**
         * Tool calls this assistant turn made, rendered by the chat template in
         * the model's own tool-call format. `arguments` is an object or the text
         * of a JSON object. `content` may be empty on such a turn.
         */
        tool_calls?: ToolCallTurn[];
        /** On a `tool` turn: the id of the call this result answers. */
        tool_call_id?: string;
        /** On a `tool` turn: the name of the tool that produced the result. */
        name?: string;
        [key: string]: any;
    }
    interface ToolCallTurn {
        id?: string;
        name: string;
        arguments?: string | Record<string, unknown>;
    }
    interface UserMediaMessage {
        role: "user";
        type: "media";
        /**
         * Either the raw bytes of an image/audio/video file (`Uint8Array`) or an
         * absolute path to a file on disk (`string`). Path-mode is handled by the
         * C++ layer via `loadMedia()`; byte-mode takes the `parseMedia` path.
         */
        content: Uint8Array | string;
    }
    interface ChatFunctionDefinition {
        type: "function";
        name: string;
        description?: string;
        parameters?: Record<string, any>;
    }
    type Message = UserTextMessage | UserMediaMessage | ChatFunctionDefinition;
    /** What `calcTokens` counts. At least one field is required; `tools` needs `text` or `history`. */
    interface CalcTokensInput {
        /** Counted raw on its own; with `history` or `tools`, the last user turn. */
        text?: string;
        /** A conversation in `run()`'s `Message[]` shape, tool definitions allowed. */
        history?: Message[];
        /** Tool definitions, as `run()` takes them. A name also in `history` rejects. */
        tools?: ChatFunctionDefinition[];
    }
    /** One token and its log-probability (natural log). */
    interface TokenLogprob {
        id: number;
        /**
         * The token's text, special tokens rendered. Each token is decoded on its
         * own, so a character split across tokens arrives as U+FFFD; compare `id`
         * when an exact match matters.
         */
        text: string;
        logprob: number;
    }
    /**
     * Emitted as `response.on("logprobs", cb)` for each sampled token when
     * `generationParams.top_logprobs` is set, before any text that token adds,
     * and kept in `response.logprobs`. Entries and output chunks do not match
     * one to one: an end-of-generation token has an entry but no text, an
     * incomplete UTF-8 character's text is held back until it completes, and a
     * reasoning opener the template forces open is text with no entry.
     * Computed from the raw logits (log-softmax over the whole vocabulary),
     * before temperature, grammar or any other sampler.
     */
    interface TokenLogprobs extends TokenLogprob {
        type: "token_logprobs";
        /** The `top_logprobs` most likely tokens, most likely first. */
        topLogprobs: TokenLogprob[];
    }
    interface GenerationParams {
        temp?: number;
        top_p?: number;
        top_k?: number;
        predict?: number;
        seed?: number;
        frequency_penalty?: number;
        presence_penalty?: number;
        repeat_penalty?: number;
        /**
         * GBNF grammar applied per request to constrain sampling. Equivalent to
         * the load-time `--grammar` config but scoped to a single `run()` call;
         * the sampler is re-initialized with this grammar for the request and
         * the prior grammar is restored afterwards.
         *
         * `undefined` or an empty string is treated as "no override" and falls
         * through to whatever grammar was set at load time (typically none).
         *
         * Mutually exclusive with `json_schema` — passing both throws.
         */
        grammar?: string;
        /**
         * JSON Schema applied per request to constrain sampling to valid JSON
         * matching the schema. Equivalent to the load-time `--json-schema`
         * config but scoped to a single `run()` call; the schema is converted
         * to GBNF natively (via llama.cpp's `json_schema_to_grammar()`) and
         * applied identically to `grammar`.
         *
         * Accepts either a JSON Schema object literal or a pre-stringified
         * JSON Schema. Mutually exclusive with `grammar` — passing both throws.
         *
         * On Inkling the JSON comes inside the template's text block, as every
         * other Inkling reply does: `<|message_model|><|content_text|>` JSON
         * `<|end_message|>`, after a thinking block when reasoning is on. Strip
         * that framing before `JSON.parse`; `@qvac/sdk` does it for you.
         */
        json_schema?: string | Record<string, unknown>;
        /**
         * Tool choice for a request whose prompt declares `function` tools, in the
         * OpenAI style: `"auto"` (default) lets the model decide and constrains a
         * call only once it starts one; `"required"` forces a tool call;
         * `"none"` disables the tool-call grammar while leaving the tool
         * definitions in the prompt; any other string names one declared function
         * and forces a call to it. Ignored when the prompt carries no tools;
         * `"required"` or a function name without tools throws.
         */
        tool_choice?: "auto" | "none" | "required" | (string & {});
        /**
         * Whether one response may carry more than one tool call. `true` lets the
         * template and the tool-call grammar accept several; unset or `false`
         * keeps one. Ignored when the prompt carries no tools.
         */
        parallel_tool_calls?: boolean;
        /**
         * Per-request reasoning channel budget. `-1` keeps the model's reasoning
         * channel on; `0` disables it for this request; any positive integer caps
         * the reasoning channel at that many tokens. Equivalent to the load-time
         * `reasoning_budget` config but scoped to a single `run()` call; the prior
         * value is restored afterwards.
         */
        reasoning_budget?: number;
        /**
         * Named effort for this request. The loaded chat template determines
         * which levels are supported. Omit to use its default.
         */
        reasoning_effort?: (typeof REASONING_EFFORT_LEVELS)[number];
        /**
         * Leave the last message, which must be an assistant message, open and
         * generate its continuation right after its `content`, like Hugging
         * Face's `continue_final_message`. The output holds only the new text.
         * Rejected on a message with `tool_calls`, with empty `content` (also
         * once an inline reasoning block is moved out of it) or with a reasoning
         * block it opens and does not close, when only the legacy (non-Jinja)
         * renderer can render the conversation, together with `grammar`,
         * `json_schema` or a `tool_choice` that demands a call, and under a
         * grammar or JSON schema set at load.
         * With reasoning on, the kept text follows a closed reasoning block, so
         * the model does not reason before continuing.
         */
        continue_final_message?: boolean;
        /**
         * Report, for each generated token, the sampled token and this many most
         * likely tokens (1 to 50) as `"logprobs"` events on the response (see
         * `TokenLogprobs`). Not supported in a batch `run()`, with speculative
         * decoding or with backend sampling.
         */
        top_logprobs?: number;
    }
    interface RunOptions {
        /**
         * Run prefill only (cache warming): the prompt is evaluated but no tokens
         * are generated. On a model loaded with `parallel >= 2` a prefill needs a
         * `cacheKey` (the warmed conversation stays in its slot for the next
         * request on that key) — a keyless prefill warms state no later request
         * can count on and is rejected with `InvalidArgument`; run keyless
         * prefills on a `parallel: 1` model. The same rule applies per batch item.
         */
        prefill?: boolean;
        generationParams?: GenerationParams;
        /**
         * Enables addon-owned prompt caching at this path. Every cached request
         * must resend the complete authoritative message history and tool list;
         * delta-only continuations are not supported. The addon renders once and
         * decodes only the suffix after the longest matching token/media prefix.
         */
        cacheKey?: string;
        /**
         * Keep this conversation in memory only. By default a cached
         * conversation is written to its `cacheKey` file whenever it would
         * otherwise be lost with turns the file lacks: when it is set aside for
         * another key, evicted from its batch slot or from the RAM tier, or the
         * model is reloaded or unloaded. With `ephemeral: true` each of those
         * drops it instead, so its next request finds no state of its own (it
         * still reuses any prefix it shares with what the model holds, except on
         * encoder-decoder models). It still loads an existing file, and an
         * explicit `saveCache(cacheKey)` still writes it.
         * The flag belongs to the conversation's latest request.
         */
        ephemeral?: boolean;
        /**
         * A `cacheKey` file to start from when nothing in memory serves more of
         * the prompt, such as a system prompt and tools primed with `prefill`.
         * It is read, never written: the request's own state goes to its
         * `cacheKey`. A file that is missing or shares no prefix with the prompt
         * is skipped. Once named, the file stays a source for later requests on
         * this model, as any `cacheKey` file it used does, until files named
         * or picked as a prompt's closest match more recently push it out (the
         * model keeps the 256 most recent, as far as 64 MiB of memory holds
         * their prompt records). No effect with `cache_share_across_keys:
         * 'false'`.
         */
        baseCacheKey?: string;
        /**
         * Admission policy when the worker pool is full. `true` rejects before
         * submitting with an `Error` carrying `code === 'RUN_BUSY'` — branch on the
         * code, not the message. `false` submits to the native multi-job
         * scheduler, which queues the job in a nearly unbounded waiting room beyond
         * the pool (queued jobs start as slots free); under any realistic backlog it
         * is queued rather than rejected. Overrides the instance-level
         * `opts.rejectWhenBusy`, whose default is `true` for `parallel: 1` and
         * `false` for `parallel >= 2`.
         */
        rejectWhenBusy?: boolean;
    }
    interface BatchPrompt {
        /**
         * Correlates streamed chunks and results to this prompt. Auto-minted
         * (`batch-N`) when omitted; the `batch-` prefix is reserved for those
         * mints, so a provided id must not start with it.
         */
        id?: string;
        prompt: Message[];
        /**
         * Per-item options. `rejectWhenBusy` is a group policy — a batch is
         * admitted as one native job, so items that set it must agree (a conflict
         * throws `TypeError` before admission) and the agreed value gates the
         * whole group.
         */
        runOptions?: RunOptions;
    }
    interface BatchOutputChunk {
        id: string;
        chunk: string;
    }
    interface BatchResult {
        id: string;
        output: string;
    }
    /** What a single `run()` resolves to. */
    interface RunResponse extends InferQvacResponse {
        /**
         * Every `"logprobs"` event of this run so far, in order, so they can be
         * read after `await()`. Empty without `generationParams.top_logprobs`.
         * Every entry is kept for the life of the response, listener or not:
         * `top_logprobs` + 1 tokens per generated token.
         */
        logprobs: TokenLogprobs[];
        on(event: "logprobs", cb: (entry: TokenLogprobs) => void): this;
        on<E extends keyof BareEventMap, R>(name: E, fn: (...args: BareEventMap[E]) => R): this;
    }
    interface BatchResponse extends InferQvacResponse {
        ids: string[];
        /** Streamed chunks arrive on the `"output"` event. */
        on(event: "output", cb: (chunk: BatchOutputChunk) => void): this;
        on<E extends keyof BareEventMap, R>(name: E, fn: (...args: BareEventMap[E]) => R): this;
        onUpdate(cb: (chunk: BatchOutputChunk) => void): this;
        await(): Promise<BatchResult[]>;
    }
    interface RuntimeStats {
        TTFT: number;
        TPS: number;
        ppTPS: number;
        /** Final cache tokens for single requests, or the sum across completed batch slots. */
        CacheTokens: number;
        generatedTokens: number;
        promptTokens: number;
        /**
         * Number of prompt renders in this request that provably left the tool
         * definitions out — the template either rejected them, or supplying them
         * did not change the rendered prompt at all. Such a render has its tool
         * list stripped, so no tool grammar constrains it.
         *
         * Read this in one direction only. Non-zero means definitions were dropped
         * and the model did not see them. **0 is not a guarantee that the model saw
         * every definition**: a template that renders only some of the supplied
         * tools changes the render and so reports no drop. Closing that needs the
         * renderer to report what it consumed.
         *
         * Per-inference for single requests; summed across completed slots for
         * batch requests. 0 when no tools were sent.
         */
        toolDefinitionsDropped: number;
        /**
         * How busy the shared backend was, not a property of your request: the
         * mean number of sequences decoded together, weighted by the tokens each
         * engine step carried so the figure tracks how much traffic shared the
         * backend rather than how finely the scheduler sliced its work. Includes
         * overlapping requests from other callers (capped by the `parallel`
         * configuration). 1.0 = the model was effectively yours alone; ~N = your
         * tokens shared compute with N-1 others, so this request's observed `TPS`
         * is roughly the backend's aggregate rate divided by N. Even on a single
         * request it tells apart "slow model" from "busy backend". Always
         * model-level — never per-job.
         */
        avgConcurrentSeq: number;
        backendDevice: "cpu" | "gpu" | "npu";
        /**
         * Draft tokens proposed by speculative decoding, and how many of them
         * the model accepted (llama-server's `draft_n` / `draft_n_accepted`).
         * Present only when the model was loaded with `spec_type`.
         */
        draftTokens?: number;
        draftAcceptedTokens?: number;
        /**
         * Why generation stopped. Per-sequence, so it is reported for a single
         * request on either path (sequential or one prompt on a parallel model).
         *
         * Absent when it cannot be attributed to one request: a `runBatched` group
         * whose prompts stopped for different reasons reports nothing rather than
         * picking one, and the whole-model `runtimeStats()` view omits it while
         * continuous batching is active for the same reason.
         */
        stopReason?: "none" | "eos" | "antiprompt" | "predictionLimit" | "sequenceLimit" | "contextOverflow";
        /** Vision-encode time for the most recent inference. Multimodal models only. */
        visionEncodeMs?: number;
        /** Vision slice/tile count for the most recent inference. Multimodal models only. */
        visionEncodeTiles?: number;
    }
    interface FinetuneValidationNone {
        type: "none";
    }
    interface FinetuneValidationSplit {
        type: "split";
        /** Fraction of training data to hold out for validation (0–1). Default 0.05. */
        fraction?: number;
    }
    interface FinetuneValidationDataset {
        type: "dataset";
        /** Path to a separate eval dataset file. Must differ from trainDatasetDir. */
        path: string;
    }
    type FinetuneValidation = FinetuneValidationNone | FinetuneValidationSplit | FinetuneValidationDataset;
    interface FinetuneOptions {
        /** Path to training dataset file (.jsonl for SFT, .txt for causal). */
        trainDatasetDir: string;
        /** How to run validation. */
        validation: FinetuneValidation;
        /** Directory (or file path ending in .gguf) for the final LoRA adapter. */
        outputParametersDir: string;
        /** Number of training epochs. Default 1. */
        numberOfEpochs?: number;
        /** Initial learning rate. Default 1e-4. */
        learningRate?: number;
        /** Training sequence length. Default 128. */
        contextLength?: number;
        /** Backend n_batch (tokens per batch). Must be >= microBatchSize and divisible by it. Default 128. */
        batchSize?: number;
        /** Backend n_ubatch (micro-batch size). Must be <= batchSize. Default 128. */
        microBatchSize?: number;
        /** Use SFT (chat) mode when true; causal (next-token) when false. Default false. */
        assistantLossOnly?: boolean;
        /** Comma-separated LoRA target modules (e.g. 'attn_q,attn_k,attn_v,attn_o'). Default: attention Q/K/V/O. */
        loraModules?: string;
        /** LoRA rank. Default 8. */
        loraRank?: number;
        /** LoRA alpha (scaling factor). Default 16.0. */
        loraAlpha?: number;
        /** LoRA init standard deviation. Default 0.02. */
        loraInitStd?: number;
        /** Seed for LoRA weight initialization (0 = non-deterministic). Default 42. */
        loraSeed?: number;
        /** Directory for checkpoints. Default './checkpoints'. */
        checkpointSaveDir?: string;
        /** Save a checkpoint every N optimizer steps (0 = only on pause). Default 0. */
        checkpointSaveSteps?: number;
        /** Path to a custom chat template file (for SFT). */
        chatTemplatePath?: string;
        /** Learning rate scheduler: 'constant', 'cosine', or 'linear'. Default 'cosine'. */
        lrScheduler?: "constant" | "cosine" | "linear";
        /** Minimum learning rate (for cosine/linear schedulers). Default 0. */
        lrMin?: number;
        /** Warmup ratio (0–1). Requires warmupRatioSet: true. Default 0.1. */
        warmupRatio?: number;
        /** When true, compute warmup steps from warmupRatio. */
        warmupRatioSet?: boolean;
        /** Explicit warmup steps (used when warmupStepsSet is true). Default 0. */
        warmupSteps?: number;
        /** When true, use warmupSteps directly instead of ratio. */
        warmupStepsSet?: boolean;
        /** Weight decay. Default 0.01. */
        weightDecay?: number;
    }
    interface FinetuneProgressStats {
        is_train: boolean;
        loss: number;
        loss_uncertainty: number;
        accuracy: number;
        accuracy_uncertainty: number;
        global_steps: number;
        current_epoch: number;
        current_batch: number;
        total_batches: number;
        elapsed_ms: number;
        eta_ms: number;
    }
    interface FinetuneHandle {
        on(event: "stats", cb: (stats: FinetuneProgressStats) => void): this;
        removeListener(event: "stats", cb: (stats: FinetuneProgressStats) => void): this;
        await(): Promise<FinetuneResult>;
    }
    interface FinetuneStats {
        train_loss?: number;
        train_loss_uncertainty?: number;
        val_loss?: number;
        val_loss_uncertainty?: number;
        train_accuracy?: number;
        train_accuracy_uncertainty?: number;
        val_accuracy?: number;
        val_accuracy_uncertainty?: number;
        learning_rate?: number;
        global_steps: number;
        epochs_completed: number;
    }
    interface FinetuneResult {
        op: "finetune";
        status: "COMPLETED" | "PAUSED";
        stats?: FinetuneStats;
    }
    type QvacResponse<Output = any> = InferQvacResponseOf<Output>;
    type FitRequest = LlamaFitRequest;
    type FitResult = LlamaFitResult;
    type FitStatus = LlamaFitStatus;
    type FitDevice = LlamaFitDevice;
    type FitStats = LlamaFitStats;
    type FitUnknownReason = LlamaFitUnknownReason;
}
export = LlmLlamacpp;
