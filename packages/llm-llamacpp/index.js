"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
const fs = require("bare-fs");
const path = require("bare-path");
const QvacLogger = require("@qvac/logging");
const BatchHandler = require("./batchHandler");
/* eslint-enable @typescript-eslint/no-require-imports */
const infer_base_1 = require("@qvac/infer-base");
const addon_1 = require("./addon");
const fit_1 = require("./fit");
const { runBusyError } = BatchHandler;
function normalizeRunOptions(runOptions) {
    if (runOptions === undefined) {
        return {
            prefill: false,
            generationParams: undefined,
            cacheKey: undefined,
            ephemeral: false,
            baseCacheKey: undefined,
            rejectWhenBusy: undefined,
        };
    }
    if (!runOptions || typeof runOptions !== "object" || Array.isArray(runOptions)) {
        throw new TypeError("Run options must be an object when provided");
    }
    const options = runOptions;
    if (options.prefill !== undefined && typeof options.prefill !== "boolean") {
        throw new TypeError("prefill must be a boolean when provided");
    }
    if (options.generationParams !== undefined &&
        (typeof options.generationParams !== "object" ||
            options.generationParams === null ||
            Array.isArray(options.generationParams))) {
        throw new TypeError("generationParams must be a plain object when provided");
    }
    if (options.cacheKey !== undefined && typeof options.cacheKey !== "string") {
        throw new TypeError("cacheKey must be a string when provided");
    }
    if (options.saveCacheToDisk !== undefined) {
        throw new TypeError("saveCacheToDisk was removed: a cached conversation stays in memory and is written to " +
            "its cacheKey file when it is set aside, evicted or the model unloads; call " +
            "saveCache(cacheKey) to write it now, or set ephemeral: true to never write it");
    }
    if (options.ephemeral !== undefined && typeof options.ephemeral !== "boolean") {
        throw new TypeError("ephemeral must be a boolean when provided");
    }
    if (options.baseCacheKey !== undefined && typeof options.baseCacheKey !== "string") {
        throw new TypeError("baseCacheKey must be a string when provided");
    }
    if (options.rejectWhenBusy !== undefined && typeof options.rejectWhenBusy !== "boolean") {
        throw new TypeError("rejectWhenBusy must be a boolean when provided");
    }
    return {
        prefill: options.prefill === true,
        generationParams: normalizeGenerationParams(options.generationParams),
        cacheKey: options.cacheKey,
        ephemeral: options.ephemeral === true,
        baseCacheKey: options.baseCacheKey,
        // Left undefined when unset so admission falls back to the instance default.
        rejectWhenBusy: options.rejectWhenBusy,
    };
}
// Malformed parts (null, non-objects) are not byte media: they pass through
// untouched so the native validator rejects them with `InvalidInputFormat`.
function isByteMediaPart(part) {
    const candidate = part;
    return (candidate !== null &&
        typeof candidate === "object" &&
        candidate.type === "media" &&
        candidate.content instanceof Uint8Array);
}
function promptToAddonMessages(prompt, runOptions) {
    if (!Array.isArray(prompt)) {
        throw new TypeError("Prompt input must be Message[]");
    }
    const { prefill, generationParams, cacheKey, ephemeral, baseCacheKey } = normalizeRunOptions(runOptions);
    if (generationParams?.continue_final_message === true) {
        const turns = prompt.filter((message) => message?.type !== "function");
        const last = turns.at(-1);
        if (last?.role !== "assistant") {
            throw new TypeError("generationParams.continue_final_message requires the last message to be an assistant message");
        }
        // A native refusal would reset the resident KV state of a request without a cacheKey.
        if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) {
            throw new TypeError("generationParams.continue_final_message cannot continue a message with tool_calls");
        }
        const hasText = Array.isArray(last.content)
            ? last.content.some((part) => part?.type === "text" && typeof part.text === "string" && part.text !== "")
            : typeof last.content === "string" && last.content.length > 0;
        if (!hasText) {
            throw new TypeError("generationParams.continue_final_message cannot continue a message with empty content");
        }
    }
    // Only ever JSON-serialized into the addon's text message: a byte-buffer
    // media part reaches the native side path-less, bound to the hoisted buffer
    // by position, so the wire shape is wider than the public `Message` type.
    const textMessages = [];
    const mediaItems = [];
    for (const message of prompt) {
        const media = message;
        if (media.role === "user" && media.type === "media" && media.content instanceof Uint8Array) {
            mediaItems.push(media.content);
            textMessages.push({ ...media, content: "" });
            continue;
        }
        // Ordered parts: hoist each media part's bytes next to the other media
        // messages and leave a path-less part behind. The native side records the
        // plan in marker order, so the bytes still bind to the right markers.
        const text = message;
        if (Array.isArray(text.content)) {
            textMessages.push({
                ...text,
                content: text.content.map((part) => {
                    if (isByteMediaPart(part)) {
                        mediaItems.push(part.content);
                        return { type: "media" };
                    }
                    return part;
                }),
            });
            continue;
        }
        textMessages.push(message);
    }
    const promptMessages = [];
    for (const mediaData of mediaItems) {
        promptMessages.push({ type: "media", content: mediaData });
    }
    promptMessages.push({
        type: "text",
        input: JSON.stringify(textMessages),
        prefill,
        generationParams,
        cacheKey,
        ephemeral,
        baseCacheKey,
    });
    return promptMessages;
}
// Every key the addon binding reads. Mirrors GENERATION_PARAM_HANDLERS in
// `addon/src/handlers/GenerationParamHandlers.cpp`, which pulls each key it
// knows by name and ignores the rest of the object. Keep the two in sync when
// a param is added.
const GENERATION_PARAM_KEYS = new Set([
    "temp",
    "top_p",
    "top_k",
    "predict",
    "seed",
    "frequency_penalty",
    "presence_penalty",
    "repeat_penalty",
    "grammar",
    "json_schema",
    "tool_choice",
    "parallel_tool_calls",
    "reasoning_budget",
    "reasoning_effort",
    "continue_final_message",
    "top_logprobs",
]);
const REASONING_EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];
// Mirrors K_MAX_TOP_LOGPROBS in `addon/src/model-interface/TokenLogprobs.hpp`.
const MAX_TOP_LOGPROBS = 50;
// Normalizes the per-request `generationParams.json_schema` field. The
// addon binding expects a string; callers commonly pass a plain object
// (a JSON Schema literal) for ergonomics, so we stringify it here. Also
// validates the mutual exclusion with `grammar`, since enforcing it at
// the JS boundary gives a clearer error than letting the C++ throw.
function normalizeGenerationParams(generationParams) {
    if (generationParams === undefined)
        return undefined;
    // TypeScript rejects an unknown key on an object literal, so this only ever
    // fires for JavaScript callers and for objects built up dynamically. Those
    // used to be dropped in silence: a near miss like `n_predict` for `predict`
    // ran with the load-time default and looked like the override had applied.
    //
    // `Reflect.ownKeys`, not `Object.keys`: the addon reads each parameter with
    // a named get that walks the prototype chain, so a non-enumerable own key
    // would pass an `Object.keys` check and still be applied. Symbol keys are
    // skipped because a named get cannot reach them.
    const source = generationParams;
    const unknownKeys = Reflect.ownKeys(source).filter((key) => typeof key === "string" && !GENERATION_PARAM_KEYS.has(key));
    if (unknownKeys.length > 0) {
        throw new TypeError(`generationParams has unknown ${unknownKeys.length === 1 ? "key" : "keys"}: ` +
            `${unknownKeys.join(", ")}. Valid keys are ` +
            `${[...GENERATION_PARAM_KEYS].join(", ")}`);
    }
    // Hand the addon a null-prototype copy carrying only own known keys. Both
    // halves matter: copying own keys only means a polluted `Object.prototype`
    // cannot smuggle a value past the check above, and the null prototype means
    // the addon's named get has nowhere else to look.
    const params = Object.create(null);
    for (const key of GENERATION_PARAM_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(source, key))
            continue;
        const value = source[key];
        if (value !== undefined)
            params[key] = value;
    }
    const sanitized = params;
    if (sanitized.tool_choice !== undefined &&
        (typeof sanitized.tool_choice !== "string" || sanitized.tool_choice.length === 0)) {
        throw new TypeError('generationParams.tool_choice must be "auto", "none", "required" or a declared function name');
    }
    if (sanitized.parallel_tool_calls !== undefined &&
        typeof sanitized.parallel_tool_calls !== "boolean") {
        throw new TypeError("generationParams.parallel_tool_calls must be a boolean when provided");
    }
    if (sanitized.reasoning_effort !== undefined &&
        !REASONING_EFFORT_LEVELS.includes(sanitized.reasoning_effort)) {
        throw new TypeError(`generationParams.reasoning_effort must be one of: ${REASONING_EFFORT_LEVELS.join(", ")}`);
    }
    if (sanitized.continue_final_message !== undefined &&
        typeof sanitized.continue_final_message !== "boolean") {
        throw new TypeError("generationParams.continue_final_message must be a boolean when provided");
    }
    if (sanitized.top_logprobs !== undefined &&
        (!Number.isInteger(sanitized.top_logprobs) ||
            sanitized.top_logprobs < 1 ||
            sanitized.top_logprobs > MAX_TOP_LOGPROBS)) {
        throw new TypeError(`generationParams.top_logprobs must be an integer from 1 to ${MAX_TOP_LOGPROBS}`);
    }
    const hasGrammar = typeof sanitized.grammar === "string" && sanitized.grammar.length > 0;
    const hasJsonSchema = sanitized.json_schema !== undefined &&
        sanitized.json_schema !== null &&
        !(typeof sanitized.json_schema === "string" && sanitized.json_schema.length === 0);
    if (hasGrammar && hasJsonSchema) {
        throw new TypeError("generationParams.grammar and generationParams.json_schema are mutually exclusive");
    }
    // A caller grammar takes precedence over the template's tool-call grammar, so
    // demanding a tool call while also constraining the output to something else
    // can never be satisfied. The addon does reject it, but only from inside the
    // prefill, where the failure also discards the active KV cache session — so
    // reject it here, alongside the analogous grammar/json_schema pair.
    const demandsToolCall = typeof sanitized.tool_choice === "string" &&
        sanitized.tool_choice !== "auto" &&
        sanitized.tool_choice !== "none";
    if (demandsToolCall && (hasGrammar || hasJsonSchema)) {
        throw new TypeError('generationParams.tool_choice "required" or a function name cannot be combined with ' +
            "generationParams.grammar or generationParams.json_schema");
    }
    // The grammar would constrain the continuation from its start, not from after the kept text.
    if (sanitized.continue_final_message === true && (hasGrammar || hasJsonSchema || demandsToolCall)) {
        throw new TypeError("generationParams.continue_final_message cannot be combined with generationParams.grammar, " +
            'generationParams.json_schema or a tool_choice of "required" or a function name');
    }
    if (!hasJsonSchema)
        return sanitized;
    let jsonSchemaString;
    if (typeof sanitized.json_schema === "string") {
        jsonSchemaString = sanitized.json_schema;
    }
    else if (typeof sanitized.json_schema === "object" && !Array.isArray(sanitized.json_schema)) {
        try {
            jsonSchemaString = JSON.stringify(sanitized.json_schema);
        }
        catch (err) {
            throw new TypeError("generationParams.json_schema is not JSON-serializable: " + err.message);
        }
    }
    else {
        throw new TypeError("generationParams.json_schema must be a JSON Schema object or a JSON Schema string");
    }
    params.json_schema = jsonSchemaString;
    return sanitized;
}
const VALIDATION_TYPES = ["none", "split", "dataset"];
const DEFAULT_VALIDATION_FRACTION = 0.05;
/// Upper bound for `parallel`, mirroring K_MAX_PARALLEL_WORKERS in
/// addon/src/addon/AddonJs.hpp — the engine's own n_seq_max ceiling
/// (LLAMA_MAX_SEQ in qvac-fabric). Keep the two in sync.
const MAX_PARALLEL = 256;
function normalizeFinetuneParams(opts) {
    const validation = opts.validation;
    if (Object.prototype.hasOwnProperty.call(opts, "evalDatasetPath")) {
        throw new Error("Top-level evalDatasetPath is no longer supported. Use validation.path with validation.type set to 'dataset'.");
    }
    if (validation === null ||
        validation === undefined ||
        typeof validation !== "object" ||
        !("type" in validation)) {
        throw new Error("Finetuning options must include validation: { type: 'none' | 'split' | 'dataset'[, fraction?: number][, path?: string] }. " +
            "Example: validation: { type: 'split', fraction: 0.05 }, validation: { type: 'dataset', path: './eval.jsonl' }, or validation: { type: 'none' }.");
    }
    const out = { ...opts };
    const type = validation.type;
    if (!VALIDATION_TYPES.includes(type)) {
        throw new Error(`validation.type must be one of ${VALIDATION_TYPES.join(", ")}; got: ${type}`);
    }
    if (type === "none") {
        out.validationSplit = 0;
        out.useEvalDatasetForValidation = false;
        delete out.evalDatasetPath;
    }
    else if (type === "split") {
        const fraction = validation.fraction ?? DEFAULT_VALIDATION_FRACTION;
        out.validationSplit = Math.max(0, Math.min(1, Number(fraction)));
        out.useEvalDatasetForValidation = false;
        delete out.evalDatasetPath;
    }
    else {
        const evalPath = validation.path;
        if (!evalPath || typeof evalPath !== "string" || evalPath.trim() === "") {
            throw new Error("validation.type is 'dataset' but no path is provided. Set validation.path to the eval dataset file path (e.g. validation: { type: 'dataset', path: './eval.jsonl' }).");
        }
        if (evalPath === opts.trainDatasetDir) {
            throw new Error("validation.type is 'dataset' but validation.path is the same as trainDatasetDir. Provide a separate eval dataset path.");
        }
        out.evalDatasetPath = evalPath;
        out.validationSplit = 0;
        out.useEvalDatasetForValidation = true;
    }
    delete out.validation;
    return out;
}
/**
 * Validates the single model path. For a sharded GGUF, pass only the first
 * shard; Fabric discovers the remaining shards. Weight streaming is unsupported.
 */
function validateModelPath(files) {
    if (!Array.isArray(files) || files.length === 0) {
        throw new TypeError("files.model must contain one absolute model path");
    }
    if (files.length !== 1) {
        throw new TypeError("Weight streaming is no longer supported. Pass only one path in files.model; " +
            "for a sharded model, pass only the first shard path. Do not pass a tensor-name file.");
    }
    if (typeof files[0] !== "string" || files[0].length === 0 || !path.isAbsolute(files[0])) {
        throw new TypeError("files.model[0] must be an absolute path string; weight buffers are not supported");
    }
    if (files[0].endsWith(".tensors.txt")) {
        throw new TypeError("Weight streaming is no longer supported. Pass the first GGUF shard path, not a tensor-name file.");
    }
    return files[0];
}
// Replace media Uint8Array contents with a small summary so the logger never
// asks V8 to JSON.stringify multi-MB binary blobs.
function sanitizePromptForLog(prompt) {
    if (!Array.isArray(prompt))
        return prompt;
    return prompt.map((msg) => {
        const media = msg;
        if (media && media.type === "media" && media.content instanceof Uint8Array) {
            return { ...media, content: `[Uint8Array byteLength=${media.content.byteLength}]` };
        }
        const text = msg;
        if (Array.isArray(text?.content)) {
            return {
                ...text,
                content: text.content.map((part) => isByteMediaPart(part)
                    ? { ...part, content: `[Uint8Array byteLength=${part.content.byteLength}]` }
                    : part),
            };
        }
        return msg;
    });
}
/** LLM client wrapping LlamaInterface for inference, finetuning, and pause/resume. */
const LlmLlamacpp = class LlmLlamacpp {
    static validateModelPath = validateModelPath;
    static assessFit = fit_1.assessFit;
    // Attached for tests; untyped because `typeof QvacResponse` is not nameable by consumers.
    static QvacResponse = infer_base_1.QvacResponse;
    addon;
    opts;
    logger;
    state;
    _modelPath;
    _projectionModelPath;
    _config;
    _finetuneJob;
    _run;
    _maxConcurrency;
    _rejectWhenBusy;
    _jobSinks;
    _batchHandler;
    _pendingCleanup;
    _checkpointSaveDir;
    constructor({ files, config, logger = null, opts = {} }) {
        this._modelPath = validateModelPath(files?.model);
        if (files.projectionModel !== undefined) {
            if (typeof files.projectionModel !== "string" || files.projectionModel.length === 0) {
                throw new TypeError("files.projectionModel must be an absolute path string");
            }
            if (!path.isAbsolute(files.projectionModel)) {
                throw new TypeError(`files.projectionModel must be an absolute path (got: ${files.projectionModel})`);
            }
        }
        this._projectionModelPath = files.projectionModel || "";
        this._config = config;
        this.logger = new QvacLogger(logger);
        this.opts = opts;
        // Finetune-only response holder. Tagged finetune events reach it through
        // the _finetuneSink adapter registered in _jobSinks under the exclusive
        // job's native id; inference never touches this handler.
        // Lazy deref + optional chain: safe before `_load()` and after `unload()`.
        this._finetuneJob = (0, infer_base_1.createJobHandler)({ cancel: () => this.addon?.cancel() });
        this._run = (0, infer_base_1.exclusiveRunQueue)();
        this.addon = null;
        this._pendingCleanup = new Set();
        this._checkpointSaveDir = null;
        // Concurrency is the caller's configured `parallel` (n_seq_max); values
        // >= 2 enable multi-job routing. Fixed for the model's lifetime, so it is
        // derived once here rather than queried from the loaded model. The 1..256
        // range mirrors the native K_MAX_PARALLEL_WORKERS contract in createInstance
        // (addon/src/addon/AddonJs.hpp) — keep the two in sync. 256 is the
        // engine's own n_seq_max ceiling (LLAMA_MAX_SEQ in qvac-fabric).
        if (config?.parallel !== undefined) {
            const parallel = Number(config.parallel);
            if (!/^[0-9]+$/.test(String(config.parallel)) ||
                !Number.isSafeInteger(parallel) ||
                parallel < 1 ||
                parallel > MAX_PARALLEL) {
                throw new TypeError(`parallel must be an integer between 1 and ${MAX_PARALLEL}`);
            }
            this._maxConcurrency = parallel;
        }
        else {
            this._maxConcurrency = 1;
        }
        /// Admission policy when at capacity: true throws RUN_BUSY, false lets the
        /// native multi-job scheduler admit/queue it. Overridable per call via
        /// `runOptions.rejectWhenBusy` (batch runs derive one group policy from
        /// their items' runOptions). Defaults to throwing on the sequential
        /// path (`parallel: 1`, backward compat) and to queueing when the
        /// multi-job scheduler is active (`parallel >= 2`).
        if (opts?.rejectWhenBusy !== undefined && typeof opts.rejectWhenBusy !== "boolean") {
            throw new TypeError("opts.rejectWhenBusy must be a boolean when provided");
        }
        this._rejectWhenBusy = opts?.rejectWhenBusy ?? this._maxConcurrency === 1;
        /// Maps the native-assigned jobId → response for active concurrent requests.
        this._jobSinks = new Map();
        this._batchHandler = new BatchHandler({
            parsePrompt: (prompt, runOptions) => {
                // Own keys only, as a single run reads them.
                if (normalizeGenerationParams(runOptions?.generationParams)?.top_logprobs !== undefined) {
                    throw new TypeError("generationParams.top_logprobs is not supported in a batch run()");
                }
                return promptToAddonMessages(prompt, runOptions);
            },
            cancelHandler: (jobId) => this.addon?.cancelJob(jobId),
            runJob: (items) => this.addon.runJob(items),
        });
        this.state = { configLoaded: false };
    }
    load() {
        return this._run(async () => {
            if (this.state.configLoaded)
                return;
            await this._load();
            this.state.configLoaded = true;
        });
    }
    async _load() {
        this.logger.info("Starting model load");
        const configurationParams = {
            path: this._modelPath,
            projectionPath: this._projectionModelPath,
            config: { ...this._config },
        };
        this.logger.info("Creating addon with configuration:", configurationParams);
        try {
            this.addon = this._createAddon(configurationParams);
            this.logger.info("Activating addon");
            await this.addon.activate();
        }
        catch (loadError) {
            this.logger.error("Error during model load:", loadError);
            // Best-effort cleanup of the partially-initialized addon so a subsequent
            // load() does not leak a zombie native instance.
            const partialAddon = this.addon;
            try {
                await partialAddon?.unload?.();
            }
            catch {
                if (partialAddon)
                    this._pendingCleanup.add(partialAddon);
            }
            if (this.addon === partialAddon)
                this.addon = null;
            throw loadError;
        }
        this.logger.info("Model load completed successfully");
    }
    run(prompt, runOptions) {
        if (BatchHandler.isBatchInput(prompt)) {
            if (runOptions !== undefined) {
                throw new TypeError("Batch run options must be set per BatchPrompt item");
            }
            return this._run(() => this._runBatchInternal(prompt));
        }
        return this._run(() => this._runInternal(prompt, runOptions));
    }
    /**
     * True when the pool has no room for another request right now — the
     * fast-fail condition behind `rejectWhenBusy: true`.
     *
     * Capacity is consumed in scheduler slots, but a batch run of N prompts is
     * ONE job, so `activeJobs()` alone reports a full pool as `1` and would let
     * a caller who asked to fail fast be admitted and then block behind the
     * batch. `activeSlots()` measures the resource that actually runs out; the
     * job count still matters where slots are not the currency — `parallel: 1`
     * (no batch scheduler, slots always 0) and the window between admission and
     * slot enqueue — so capacity is the max of the two. Optional call so an
     * older/stubbed binding keeps working.
     *
     * A finetune needs its own check: it is exclusive, so it saturates the model
     * at any `parallel`, yet it occupies no slot and counts as a single job — so
     * neither counter reports a full pool for `parallel >= 2`.
     *
     * Fast-fail hint only, like the finetune check below: the native scheduler
     * is the authority, and slot state can change right after this read.
     */
    _atCapacity() {
        // An exclusive finetune holds the whole model however idle the counters
        // look. The response handler is live exactly while that job is queued or
        // running — it settles on the finetune's terminal event, on a submission
        // failure, and on unload — so it mirrors the scheduler's exclusiveActive_
        // flag on the JS side, without a binding round-trip.
        if (this._finetuneJob.active) {
            return true;
        }
        const addon = this.addon;
        const jobs = addon.activeJobs();
        const slots = addon.activeSlots?.() ?? 0;
        return Math.max(jobs, slots) >= this._maxConcurrency;
    }
    async _runBatchInternal(batchInput) {
        if (!this.addon) {
            throw new Error("Addon not initialized. Call load() first.");
        }
        // Same fast-fail pre-check as the single path, with the group policy
        // derived from the items' runOptions (they must agree — a batch is one
        // native job). Evaluated before the capacity check so a conflicting
        // batch is refused even when slots are free.
        if ((BatchHandler.groupRejectWhenBusy(batchInput) ?? this._rejectWhenBusy) &&
            this._atCapacity()) {
            throw runBusyError();
        }
        // Group state is dropped by the handler itself when the group's terminal
        // event (JobEnded / Error) lands, so concurrent batch runs stay isolated.
        const response = (await this._batchHandler.run(batchInput));
        const finalized = response.await();
        finalized.catch((err) => {
            this.logger?.warn?.("Batch inference response rejected:", err?.message || err);
        });
        response.await = () => finalized;
        return response;
    }
    async _runInternal(prompt, runOptions = {}) {
        if (!this.addon) {
            throw new Error("Addon not initialized. Call load() first.");
        }
        // Validated BEFORE the capacity pre-check so malformed options (null, a
        // truthy string, ...) fail as TypeErrors instead of steering admission.
        const { rejectWhenBusy } = normalizeRunOptions(runOptions);
        // rejectWhenBusy gates only this fast-fail pre-check: true rejects the moment
        // the pool is full (never queues); false falls through to the scheduler's
        // nearly unbounded queue, so it's only refused (below) under a runaway backlog.
        const effectiveRejectWhenBusy = rejectWhenBusy ?? this._rejectWhenBusy;
        if (effectiveRejectWhenBusy && this._atCapacity()) {
            throw runBusyError();
        }
        this.logger.info("Starting inference with prompt:", sanitizePromptForLog(prompt));
        const promptMessages = promptToAddonMessages(prompt, runOptions);
        let jobId = null;
        // Cast like BatchResponse: the emitter types every event's payload as unknown.
        const response = Object.assign(new infer_base_1.QvacResponse({
            cancelHandler: () => this.addon?.cancelJob(jobId),
        }), { logprobs: [] });
        /// The native addon mints the jobId and hands it back here. Single-threaded
        /// JS guarantees this resolves before any tagged output callback runs, so
        /// registering the sink afterwards never races the first chunk.
        let admission;
        try {
            admission = await this.addon.runJob(promptMessages, effectiveRejectWhenBusy);
        }
        catch (error) {
            response.failed(error);
            throw error;
        }
        // Unconditional even when rejectWhenBusy is false: a rejected job never runs
        // — the pool and queue are full, or an exclusive finetune holds the model —
        // so there is no response to return.
        if (!admission.accepted) {
            response.failed(runBusyError());
            throw runBusyError();
        }
        jobId = admission.id;
        this._jobSinks.set(jobId, response);
        const finalized = response.await().finally(() => {
            this._jobSinks.delete(jobId);
        });
        finalized.catch((err) => {
            this.logger?.warn?.("Inference response rejected:", err?.message || err);
        });
        response.await = () => finalized;
        this.logger.info("Inference job started successfully");
        return response;
    }
    finetune(finetuningOptions) {
        if (!finetuningOptions) {
            throw new Error("Finetuning parameters are required.");
        }
        const paramsToSend = normalizeFinetuneParams(finetuningOptions);
        this.logger.info("finetune() called");
        this.logger.info("Finetuning parameters:", finetuningOptions);
        return this._run(async () => {
            if (!this.addon) {
                throw new Error("Addon not initialized. Call load() first.");
            }
            // Refused while ANY job is active (not just at full concurrency): finetune
            // needs the model to itself. Fast-fail hint only — the native scheduler is
            // the authority via exclusive-job admission.
            if (this.addon.activeJobs() > 0) {
                throw runBusyError();
            }
            if (finetuningOptions.checkpointSaveDir) {
                this._checkpointSaveDir = finetuningOptions.checkpointSaveDir;
            }
            const response = this._finetuneJob.start();
            let accepted;
            try {
                accepted = await this.addon.finetune(paramsToSend);
            }
            catch (err) {
                this._finetuneJob.fail(err);
                throw err;
            }
            if (!accepted) {
                this._finetuneJob.fail(runBusyError());
                throw runBusyError();
            }
            // Native tags finetune events with the exclusive job's id (the
            // admission value): route them through _jobSinks like any other job.
            // Boolean stubs and legacy bindings skip registration.
            if (typeof accepted === "number") {
                this._jobSinks.set(accepted, this._finetuneSink(accepted));
            }
            const finalized = response.await();
            finalized.catch((err) => {
                this.logger?.warn?.("Finetune response rejected:", err?.message || err);
            });
            response.await = () => finalized;
            return response;
        });
    }
    /// Sink adapter registered under the finetune job's native id: tagged
    /// finetune events route here like any inference job's and forward to the
    /// finetune-only handler, whose idle no-ops make double settlement (e.g.
    /// unload) safe.
    _finetuneSink(jobId) {
        return {
            finetune: true,
            updateOutput: (data) => this._finetuneJob.output(data),
            // The finetune terminal is payload-routed (op/status) and the trailing
            // scheduler stats snapshot is not a finetune result: both no-op here.
            updateStats: () => { },
            ended: () => {
                this._jobSinks.delete(jobId);
            },
            failed: (error) => {
                this._jobSinks.delete(jobId);
                this._finetuneJob.fail(error);
            },
        };
    }
    /// Route an output event to the correct sink. A tagged event owned by an
    /// in-flight batch group goes to that group's response; other tagged events
    /// go to the per-job sink stored in _jobSinks (finetune registers an
    /// adapter under its native id). An event with no registered destination is
    /// dropped with a warning — never reinterpreted as belonging to another
    /// job. Streamed batch chunks stay untagged and route by their per-prompt
    /// string id; the finetune terminal is identified by its payload.
    _handleAddonOutputEvent(eventType, data, error, jobId) {
        if (eventType === "LogMsg") {
            const logMsg = typeof data === "string"
                ? data
                : data?.message || JSON.stringify(data);
            this.logger?.info?.(logMsg);
            return;
        }
        // A tagged event owned by an in-flight batch group routes to that group:
        // its terminal BatchResult / JobEnded (per-group stats) / Error settle the
        // group's own response, so concurrent batch runs never cross.
        if (this._batchHandler.owns(jobId)) {
            if (eventType === "Error") {
                this.logger.error("Batch job failed with error:", error);
                this._batchHandler.onError(jobId, error);
            }
            else if (eventType === "BatchResult") {
                this._batchHandler.onResult(jobId, data);
            }
            else if (eventType === "JobEnded") {
                this.logger.info("Batch job completed");
                this._batchHandler.onJobEnded(jobId, this.opts.stats ? data : null);
            }
            return;
        }
        const sink = typeof jobId === "number" ? this._jobSinks.get(jobId) : null;
        // Untagged (legacy bindings) stays payload-routed; tagged must own the sink.
        const ownsFinetune = typeof jobId === "number" ? sink?.finetune === true : true;
        if (eventType === "Error") {
            this.logger.error("Job failed with error:", error);
            if (sink) {
                sink.failed(error);
            }
            else {
                this.logger?.warn?.("Dropped Error event with no registered job:", jobId);
            }
        }
        else if (eventType === "BatchOutput") {
            // Streaming chunks are untagged; the handler routes them by their
            // per-prompt string id.
            this._batchHandler.onOutput(data);
        }
        else if (eventType === "Output") {
            if (sink) {
                sink.updateOutput(data);
            }
            else {
                this.logger?.warn?.("Dropped Output event with no registered job:", jobId);
            }
        }
        else if (eventType === "Logprobs") {
            if (sink?.logprobs) {
                sink.logprobs.push(data);
                sink.emit?.("logprobs", data);
            }
            else {
                this.logger?.warn?.("Dropped Logprobs event with no registered job:", jobId);
            }
        }
        else if (eventType === "FinetuneProgress") {
            const progress = data;
            if (!ownsFinetune) {
                this.logger?.warn?.("Dropped FinetuneProgress event with no registered finetune job:", jobId);
            }
            else if (this.opts.stats && progress && progress.stats) {
                this._finetuneJob.active?.updateStats(progress.stats);
            }
        }
        else if (eventType === "JobEnded") {
            this.logger.info("Job completed");
            const terminal = data;
            const isFinetuneTerminal = !!terminal &&
                typeof terminal === "object" &&
                terminal.op === "finetune" &&
                typeof terminal.status === "string";
            if (isFinetuneTerminal) {
                if (ownsFinetune) {
                    // The sink stays registered so the scheduler's trailing jobEnded
                    // stats snapshot is consumed (and deregisters it) instead of
                    // surfacing as an unknown tagged event.
                    this._finetuneJob.end(null, data);
                }
                else {
                    this.logger?.warn?.("Dropped finetune JobEnded event with no registered finetune job:", jobId);
                }
            }
            else if (sink) {
                try {
                    if (this.opts.stats && data !== null)
                        sink.updateStats(data);
                }
                finally {
                    sink.ended();
                }
            }
            else {
                this.logger?.warn?.("Dropped JobEnded event with no registered job:", jobId);
            }
        }
    }
    /// Native output callback. The 5th arg carries the numeric jobId minted
    /// natively for single runs, batch groups, and finetune; only streamed
    /// batch chunks arrive untagged (routed by their per-prompt string id).
    _addonOutputCallback(addon, event, data, error, jobId) {
        const mapped = (0, addon_1.mapAddonEvent)(event, data, error);
        if (mapped === null)
            return;
        this._handleAddonOutputEvent(mapped.type, mapped.data, mapped.error, jobId);
    }
    /** Instantiate the selected engine binding with the given parameters. */
    _createAddon(configurationParams) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- resolved lazily so this module loads without prebuilds.
        const binding = require("./binding");
        return new addon_1.LlamaInterface(binding, configurationParams, this._addonOutputCallback.bind(this));
    }
    /**
     * Pause finetuning, saving a checkpoint so training can resume later.
     * Also cancels any inference job in flight.
     */
    async pause() {
        if (this.addon?.cancel) {
            await this.addon.cancel(1);
        }
    }
    /**
     * Cancel finetuning and remove the pause checkpoint so the next
     * `finetune()` call starts fresh instead of resuming. Also cancels
     * any inference job in flight. Resolves once the cancelled work has
     * stopped, so a following `run()` is not refused as busy.
     */
    async cancel() {
        if (this.addon?.cancel) {
            await this.addon.cancel(0);
        }
        if (!this.addon?.clearsPauseCheckpoints)
            this._clearPauseCheckpoints();
    }
    _clearPauseCheckpoints() {
        const checkpointDir = this._checkpointSaveDir;
        if (!checkpointDir)
            return;
        try {
            // bare-fs types the `withFileTypes` overload as `Dir[]`; it yields entries.
            const entries = fs.readdirSync(checkpointDir, {
                withFileTypes: true,
            });
            for (const entry of entries) {
                if (entry.isDirectory() && entry.name.startsWith("pause_checkpoint_step_")) {
                    fs.rmSync(path.join(checkpointDir, entry.name), { recursive: true, force: true });
                }
            }
        }
        catch (err) {
            this.logger.error("Failed to clear pause checkpoints:", err);
        }
    }
    /**
     * Unload the model safely by cancelling the in-flight job and releasing
     * native resources. Subsequent calls to `run()` / `finetune()` / `cancel()`
     * are safe; they hit the `!this.addon` guard and throw or no-op.
     */
    unload() {
        return this._run(async () => {
            try {
                await this.pause();
            }
            catch { }
            // QvacResponse settlement emits to user listeners synchronously before
            // resolving/rejecting its finish promise, so a throwing listener unwinds
            // out of failed()/ended(). Isolate each settlement so one bad listener
            // cannot strand the remaining sinks or abort unload.
            const settleSafely = (fail) => {
                try {
                    fail();
                }
                catch (err) {
                    this.logger?.warn?.("Response listener threw during unload:", err?.message || err);
                }
            };
            try {
                if (this._finetuneJob.active) {
                    settleSafely(() => this._finetuneJob.fail(new Error("Model was unloaded")));
                }
                /// Settle every in-flight concurrent response before dropping it, or its
                /// awaiting run() caller would hang forever.
                for (const sink of this._jobSinks.values()) {
                    settleSafely(() => sink.failed(new Error("Model was unloaded")));
                }
                settleSafely(() => this._batchHandler.failAll(new Error("Model was unloaded")));
            }
            finally {
                // Native cleanup is unconditional: whatever settlement does, the
                // addon must be released and the instance left cleanly unloaded.
                this._jobSinks.clear();
                const currentAddon = this.addon;
                const cleanup = new Set(this._pendingCleanup);
                if (currentAddon)
                    cleanup.add(currentAddon);
                this._pendingCleanup.clear();
                let cleanupError = null;
                try {
                    for (const addon of cleanup) {
                        try {
                            await addon.unload();
                        }
                        catch (error) {
                            this._pendingCleanup.add(addon);
                            cleanupError ??= error instanceof Error ? error : new Error(String(error));
                        }
                    }
                }
                finally {
                    // Reset JavaScript state even when native cleanup reports an error.
                    // A later load must create a new addon instead of reusing a disposed
                    // or partially destroyed handle.
                    if (this.addon === currentAddon)
                        this.addon = null;
                    this.state.configLoaded = false;
                }
                if (cleanupError)
                    throw cleanupError;
            }
        });
    }
    /// Backward-compatible accessor: true when the scheduler has an active job.
    /// Sourced from the native scheduler's activeJobs() — no JS-side counter.
    get _hasActiveResponse() {
        return (this.addon ? this.addon.activeJobs() : 0) > 0;
    }
    /**
     * Write the conversation kept in memory for `cacheKey` to that file now:
     * the active single-prompt conversation, a batch conversation kept in its
     * slot, or one in the RAM tier. Resolves once the file is written. When a
     * request on that key is running it waits for it to finish, so the file
     * always holds a committed state. A request still queued is not waited
     * for: `run()` resolves when the request is accepted, so read its response
     * to the end before saving when the file must hold that turn. Resolves without writing when the file
     * already holds the conversation. Rejects when nothing is cached under the
     * key and no file exists, or when the write fails (the conversation then
     * stays in memory, still unsaved, so the call can be retried). Writes
     * ephemeral conversations too.
     */
    async saveCache(cacheKey) {
        if (typeof cacheKey !== "string" || cacheKey.length === 0) {
            throw new TypeError("saveCache(cacheKey) requires a non-empty string");
        }
        if (!this.addon) {
            throw new Error("Model is not loaded");
        }
        await this.addon.saveCache(cacheKey);
    }
    /**
     * Drop the conversation kept in memory for `cacheKey` — the active
     * single-prompt conversation, a batch conversation kept in its slot, its
     * RAM-tier entry and its checkpoints — without writing it, so no later
     * eviction or unload writes it. When a request on that key is running it
     * waits for it to finish. The file, if one was written, is left alone:
     * delete it as well to remove the conversation from disk. Resolves when
     * nothing is kept for the key.
     */
    async discardCache(cacheKey) {
        if (typeof cacheKey !== "string" || cacheKey.length === 0) {
            throw new TypeError("discardCache(cacheKey) requires a non-empty string");
        }
        if (!this.addon) {
            throw new Error("Model is not loaded");
        }
        await this.addon.discardCache(cacheKey);
    }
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
    async calcTokens(input) {
        if (input === null || typeof input !== "object") {
            throw new TypeError("calcTokens(input) requires an object");
        }
        const text = input.text ?? undefined;
        const history = input.history ?? undefined;
        const tools = input.tools ?? undefined;
        if (text !== undefined && typeof text !== "string") {
            throw new TypeError("calcTokens: text must be a string");
        }
        if (history !== undefined && !Array.isArray(history)) {
            throw new TypeError("calcTokens: history must be a Message[]");
        }
        if (tools !== undefined && !Array.isArray(tools)) {
            throw new TypeError("calcTokens: tools must be an array of function definitions");
        }
        if (!this.addon) {
            throw new Error("Model is not loaded");
        }
        const params = {};
        if (text !== undefined)
            params.text = text;
        // Media bytes are dropped rather than serialized: the native side rejects
        // any media message or ordered media part by its type.
        if (history !== undefined) {
            params.history = JSON.stringify(history.map((message) => {
                if (message?.type === "media")
                    return { ...message, content: "" };
                const textMessage = message;
                if (Array.isArray(textMessage?.content)) {
                    return {
                        ...message,
                        content: textMessage.content.map((part) => isByteMediaPart(part) ? { type: "media" } : part),
                    };
                }
                return message;
            }));
        }
        if (tools !== undefined)
            params.tools = JSON.stringify(tools);
        return this.addon.calcTokens(params);
    }
    getState() {
        return this.state;
    }
};
// Runtime-redundant: ESM named imports need the top-level `module.exports.X =` form.
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- `module.exports` is untyped CommonJS surface. */
module.exports.validateModelPath = validateModelPath;
module.exports.assessFit = fit_1.assessFit;
module.exports.QvacResponse = infer_base_1.QvacResponse;
module.exports = LlmLlamacpp;
/* eslint-enable @typescript-eslint/no-unsafe-member-access */
