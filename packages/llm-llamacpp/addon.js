"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LlamaInterface = void 0;
exports.mapAddonEvent = mapAddonEvent;
// Index-matched to the C++ GenerationStopReason enum (SequenceDriver.hpp).
const STOP_REASONS = [
    "none",
    "eos",
    "antiprompt",
    "predictionLimit",
    "sequenceLimit",
    "contextOverflow",
];
/**
 * Normalize a raw binding event into `Output` / `Error` / `JobEnded` /
 * `FinetuneProgress` / `Logprobs`, or `null` to drop it.
 */
function mapAddonEvent(rawEvent, rawData, rawError) {
    const dataRecord = rawData !== null && typeof rawData === "object"
        ? rawData
        : null;
    // TPS-shaped runtime stats: a job's terminal snapshot. The one trailing a
    // finetune terminal carries the finetune's own id and routes to its sink.
    if (dataRecord && "TPS" in dataRecord) {
        const stats = { ...dataRecord };
        if (stats.backendDevice === 0) {
            stats.backendDevice = "cpu";
        }
        else if (stats.backendDevice === 1) {
            stats.backendDevice = "gpu";
        }
        else if (stats.backendDevice === 2) {
            stats.backendDevice = "npu";
        }
        if (typeof stats.stopReason === "number") {
            stats.stopReason = STOP_REASONS[stats.stopReason] || "none";
        }
        return { type: "JobEnded", data: stats, error: null };
    }
    // Finetune terminal: dispatch JobEnded carrying the finetune payload.
    if (dataRecord &&
        dataRecord.op === "finetune" &&
        typeof dataRecord.status === "string") {
        return { type: "JobEnded", data: rawData, error: null };
    }
    // Per-iteration finetune metrics.
    if (dataRecord && dataRecord.type === "finetune_progress") {
        return { type: "FinetuneProgress", data: rawData, error: null };
    }
    if (dataRecord && dataRecord.type === "token_logprobs") {
        return { type: "Logprobs", data: rawData, error: null };
    }
    if (dataRecord &&
        dataRecord.type === "batch_output" &&
        typeof dataRecord.id === "string") {
        return { type: "BatchOutput", data: rawData, error: null };
    }
    if (Array.isArray(rawData)) {
        return { type: "BatchResult", data: rawData, error: null };
    }
    // Name-based mapping. LogMsg must be checked before the string-to-Output
    // fallback: `JsLogMsgOutputHandler` delivers the log as a plain string,
    // so without this branch it would be misrouted into the job output.
    let type = rawEvent;
    if (typeof rawEvent === "string" && rawEvent.includes("Error")) {
        type = "Error";
    }
    else if (typeof rawEvent === "string" && rawEvent.includes("LogMsg")) {
        type = "LogMsg";
    }
    else if (typeof rawData === "string") {
        type = "Output";
    }
    return { type: type, data: rawData, error: rawError };
}
/**
 * The JavaScript interface to the native or WebAssembly engine binding.
 */
class LlamaInterface {
    _binding;
    _handle;
    _unloading = null;
    constructor(binding, configurationParams, outputCb) {
        this._binding = binding;
        if (!configurationParams.config) {
            configurationParams.config = {};
        }
        this._handle = this._binding.createInstance(this, configurationParams, outputCb, null);
    }
    /**
     * Moves addon to the LISTENING state after all the initialization is done
     */
    activate() {
        return Promise.resolve(this._binding.activate(this._handle));
    }
    /**
     * Active jobs (in-flight + queued) reported by the binding — the
     * authoritative admission count.
     */
    activeJobs() {
        if (!this._handle)
            return 0;
        return this._binding.activeJobs(this._handle);
    }
    /**
     * Requests occupying or waiting for a continuous-batching slot (active +
     * pending). Capacity is consumed in slots, not jobs: one batch job of N
     * prompts takes up to N of them, so `activeJobs()` alone under-reports a
     * full pool. 0 when no batch scheduler is active (`parallel: 1`), where the
     * job count is the right measure — admission therefore compares the max of
     * the two against `parallel`.
     */
    activeSlots() {
        if (!this._handle)
            return 0;
        return this._binding.activeSlots(this._handle);
    }
    /**
     * Cancel every inference job live at the moment of this call (or pause a
     * running finetune). Snapshot-based: the binding captures the live
     * job ids synchronously before deferring the cancellation, so a job started
     * after this call is never touched.
     */
    async cancel(savePauseCheckpoint = 1) {
        if (!this._handle)
            return;
        await this._binding.cancel(this._handle, savePauseCheckpoint);
    }
    /**
     * Cancel a single job by its binding-assigned id, leaving other jobs running.
     */
    async cancelJob(id) {
        if (!this._handle)
            return;
        // The bindings treat a missing id as cancel-all; cancelling every
        // job is cancel()'s job, so require an explicit id here.
        if (typeof id !== "number") {
            throw new TypeError("cancelJob(id) requires a numeric job id; use cancel() to cancel all jobs");
        }
        await this._binding.cancelJob(this._handle, id);
    }
    /**
     * Write the conversation kept in memory for `cacheKey` to its file (see
     * `LlmLlamacpp.saveCache`).
     */
    saveCache(cacheKey) {
        if (!this._handle)
            return Promise.reject(new Error("Model is not loaded"));
        return Promise.resolve(this._binding.saveCache(this._handle, cacheKey));
    }
    /**
     * Drop the conversation kept in memory for `cacheKey` without writing it
     * (see `LlmLlamacpp.discardCache`).
     */
    discardCache(cacheKey) {
        if (!this._handle)
            return Promise.reject(new Error("Model is not loaded"));
        return Promise.resolve(this._binding.discardCache(this._handle, cacheKey));
    }
    /**
     * Tokens `params` takes on the loaded model (see `LlmLlamacpp.calcTokens`).
     */
    calcTokens(params) {
        if (!this._handle)
            return Promise.reject(new Error("Model is not loaded"));
        return Promise.resolve(this._binding.calcTokens(this._handle, params));
    }
    /**
     * Run finetuning when the selected binding provides support.
     */
    finetune(finetuningParams) {
        if (typeof this._binding.finetune !== "function") {
            throw new Error("Finetuning is not exposed by this binding");
        }
        if (finetuningParams === undefined) {
            throw new Error("Finetuning parameters are required");
        }
        return Promise.resolve(this._binding.finetune(this._handle, finetuningParams));
    }
    get clearsPauseCheckpoints() {
        return this._binding.clearsPauseCheckpoints === true;
    }
    runJob(data, rejectWhenBusy) {
        return Promise.resolve(this._binding.runJob(this._handle, data, rejectWhenBusy));
    }
    /**
     * Unload the model and clear resources (including memory).
     */
    unload() {
        if (this._unloading)
            return this._unloading;
        if (!this._handle)
            return Promise.resolve();
        const handle = this._handle;
        this._handle = null;
        let destroyed;
        try {
            destroyed = Promise.resolve(this._binding.destroyInstance(handle));
        }
        catch (error) {
            this._handle = handle;
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        const unloading = destroyed
            .catch((error) => {
            this._handle = handle;
            throw error;
        })
            .finally(() => {
            if (this._unloading === unloading)
                this._unloading = null;
        });
        this._unloading = unloading;
        return unloading;
    }
}
exports.LlamaInterface = LlamaInterface;
module.exports = {
    LlamaInterface,
    mapAddonEvent,
};
