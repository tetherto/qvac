"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TTSInterface = void 0;
const error_1 = require("./lib/error");
function errorMessage(error) {
    if (error instanceof Error)
        return error.message;
    if (error && typeof error === "object" && "message" in error) {
        const message = error.message;
        if (typeof message === "string")
            return message;
    }
    return String(error);
}
function errorCause(error) {
    return error instanceof Error ? error : new Error(errorMessage(error));
}
/** An interface between the Bare addon in C++ and the JS runtime. */
class TTSInterface {
    _binding;
    _handle;
    _state = "created";
    /** coremlPrewarm() calls still running; destroyInstance() waits for them. */
    _prewarms = new Set();
    constructor(binding, configuration = {}, outputCallback = null) {
        this._binding = binding;
        this._handle = this._binding.createInstance(this, configuration, outputCallback);
    }
    async activate() {
        if (this._state !== "released")
            this._state = "loading";
        try {
            await this._binding.activate(this._handle);
            if (this._state === "loading")
                this._state = "ready";
        }
        catch (error) {
            if (this._state === "loading")
                this._state = "created";
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_ACTIVATE,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
    }
    async runJob(data) {
        try {
            if (await this._binding.runJob(this._handle, data) === false) {
                throw new Error("Native addon rejected the job");
            }
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_APPEND,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
    }
    // eslint-disable-next-line @typescript-eslint/require-await -- preserves the established promise-returning wrapper API.
    async loadWeights(weightsData) {
        try {
            this._binding.loadWeights(this._handle, weightsData);
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_LOAD,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
    }
    async cancel() {
        try {
            await this._binding.cancel(this._handle);
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_CANCEL,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
    }
    /** Null until the model has loaded and once the instance is released. */
    async getCoremlStatus() {
        if (this._state !== "ready")
            return null;
        try {
            return await this._binding.getCoremlStatus(this._handle);
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_GET_STATUS,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
    }
    /**
     * Rejects with FAILED_TO_GET_STATUS until the model has loaded, once the
     * instance is released, when destroyInstance() stops a waiting prewarm,
     * and when the native request fails.
     */
    async coremlPrewarm(scope, wait) {
        if (this._state !== "ready") {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_GET_STATUS,
                adds: this._state === "released"
                    ? "coremlPrewarm: the model is not loaded"
                    : "coremlPrewarm: the model is still loading",
            });
        }
        let pending = null;
        try {
            pending = Promise.resolve(this._binding.coremlPrewarm(this._handle, scope, wait));
            this._prewarms.add(pending);
            return await pending;
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_GET_STATUS,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
        finally {
            if (pending !== null)
                this._prewarms.delete(pending);
        }
    }
    /**
     * Releases the native instance. The native destroy stops a waiting
     * coremlPrewarm(), whose worker owns the model until it returns, so this
     * resolves once every prewarm has settled and the model is gone.
     */
    async destroyInstance() {
        if (this._state === "released")
            return;
        const handle = this._handle;
        this._handle = null;
        this._state = "released";
        try {
            if (handle !== null)
                await this._binding.destroyInstance(handle);
        }
        catch (error) {
            throw new error_1.QvacErrorAddonTTSGgml({
                code: error_1.ERR_CODES.FAILED_TO_DESTROY,
                adds: errorMessage(error),
                cause: errorCause(error),
            });
        }
        finally {
            await Promise.allSettled(this._prewarms);
        }
    }
    async unload() {
        return this.destroyInstance();
    }
}
exports.TTSInterface = TTSInterface;
