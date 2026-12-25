"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WholeRecordingDriver = void 0;
const parakeet_1 = require("./parakeet/parakeet");
const error_1 = require("../lib/error");
const constants_1 = require("../lib/constants");
const audio_1 = require("../lib/audio");
function asError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
/**
 * Returns an ArrayBuffer covering exactly the chunk's samples. Guards
 * against Float32Array views whose backing buffer is larger than the view.
 */
function chunkBuffer(chunk) {
    if (chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength) {
        return chunk.buffer;
    }
    return chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
}
/**
 * Driver for the engines that transcribe a whole recording per request
 * (moss-transcribe and cohere-transcribe): one native job per `run()` through
 * the shared binding, no streaming and no native reload. An engine supplies
 * its config validation, its native configuration and its per-call job fields.
 */
class WholeRecordingDriver {
    supportsReload = false;
    addon;
    progressFailed = false;
    /** Native cancellation started by a throwing progress callback. */
    progressCancel = null;
    onProgress;
    ctx;
    constructor(ctx) {
        this.ctx = ctx;
    }
    normalizeAudio(input) {
        return (0, audio_1.normalizeAudioStream)(input, "s16le");
    }
    async load() {
        const configurationParams = this._buildConfigurationParams();
        this.ctx.logger.info(`Creating ${this.engineType} addon with configuration:`, configurationParams);
        this.addon = this._createAddon(configurationParams);
        await this.addon.activate();
    }
    async unload() {
        if (this.addon)
            await this.addon.destroyInstance();
    }
    reload() {
        return Promise.reject(new error_1.QvacErrorAddonASRGgml({
            code: error_1.ERR_CODES.NOT_SUPPORTED,
            adds: `reload (${this.engineType})`,
        }));
    }
    async cancelActive(jobId) {
        this.onProgress = undefined;
        if (this.addon?.cancel)
            await this.addon.cancel(jobId);
        if (this.ctx.job.active) {
            this.ctx.job.fail(new error_1.QvacErrorAddonASRGgml(error_1.ERR_CODES_PARAKEET.JOB_CANCELLED));
        }
    }
    async status() {
        if (!this.addon?.status) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES_PARAKEET.FAILED_TO_GET_STATUS,
                adds: "addon is not loaded",
            });
        }
        return await this.addon.status();
    }
    getBackendInfo() {
        return this.addon?.getBackendInfo?.() ?? null;
    }
    async run(audio, options = {}) {
        const job = this._jobFields(options);
        // A throwing progress callback cancels its native job asynchronously.
        // A request that started before that cancel landed would have its own
        // native job cancelled (or refused as busy), so wait for it first.
        if (this.progressCancel)
            await this.progressCancel;
        // A replaced request (`exclusiveRun: false`) may have buffered audio
        // that never reached native; it must not ride along with this one.
        if (this.ctx.job.active)
            this.addon?.discardBufferedAudio();
        const response = this.ctx.job.start();
        this.onProgress = options?.onProgress;
        this.progressFailed = false;
        void this._pumpBatchAudio(audio, response, job).catch((error) => {
            this._abandonBatch(response, error);
        });
        return response;
    }
    /**
     * True while `response` is still the job this driver is serving. A
     * caller's audio source outlives its request: once the request is
     * cancelled, failed or replaced by a newer run, its pump must not append
     * to, complete or fail whatever job is current now.
     */
    _owns(response) {
        return this.ctx.job.active === response;
    }
    /**
     * A batch source threw (or end-of-input was refused) before its audio
     * reached native. Drop what it buffered, then fail it: the queue slot it
     * releases on settle must not hand the next run a half-filled buffer. A
     * request that was already cancelled or replaced has settled, and the
     * current job belongs to someone else, so its late failure is ignored.
     */
    _abandonBatch(response, error) {
        if (!this._owns(response))
            return;
        this.onProgress = undefined;
        this.addon?.discardBufferedAudio();
        this.ctx.job.fail(asError(error));
    }
    createStreamingSession() {
        return Promise.reject(new error_1.QvacErrorAddonASRGgml({
            code: error_1.ERR_CODES.NOT_SUPPORTED,
            adds: `runStreaming (${this.engineType} transcribes whole recordings; use run())`,
        }));
    }
    async _pumpBatchAudio(audio, response, job) {
        const addon = this._requireAddon();
        for await (const chunk of audio) {
            // A cancelled, failed or replaced request's source must not feed the
            // buffer of the job that is current now.
            if (!this._owns(response))
                return;
            await addon.append({ type: "audio", data: chunkBuffer(chunk) });
        }
        if (!this._owns(response))
            return;
        await addon.append({ type: constants_1.END_OF_INPUT, job });
    }
    _createAddon(configurationParams) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
        const binding = require("../binding.js");
        return new parakeet_1.ParakeetInterface(binding, configurationParams, this._outputCallback.bind(this), this.ctx.logger.info.bind(this.ctx.logger));
    }
    _outputCallback(_addon, event, _jobId, data, error) {
        if (event === "Progress") {
            const response = this.ctx.job.active;
            if (!response || !this.onProgress)
                return;
            try {
                this.onProgress(data);
            }
            catch (callbackError) {
                this.progressFailed = true;
                this.onProgress = undefined;
                const cancelling = this._failProgress(response, callbackError);
                this.progressCancel = cancelling;
                void cancelling.finally(() => {
                    if (this.progressCancel === cancelling)
                        this.progressCancel = null;
                });
            }
            return;
        }
        if (event === "Error") {
            this.onProgress = undefined;
            this.ctx.job.fail(asError(error));
            return;
        }
        if (event === "Output") {
            if (this.progressFailed)
                return;
            this.ctx.job.output(data);
            return;
        }
        if (event === "JobEnded") {
            this.onProgress = undefined;
            if (this.ctx.enableStats)
                this.ctx.job.end(data);
            else
                this.ctx.job.end();
        }
    }
    async _failProgress(response, error) {
        try {
            await this.addon?.cancel();
        }
        catch {
            // Preserve the consumer's callback error if cancellation also fails.
        }
        finally {
            // Cancellation is asynchronous: fail the request whose callback threw,
            // never one that started while it ran.
            if (this._owns(response))
                this.ctx.job.fail(asError(error));
        }
    }
    _requireAddon() {
        if (!this.addon) {
            throw new Error(`${this.engineType} addon is not loaded`);
        }
        return this.addon;
    }
}
exports.WholeRecordingDriver = WholeRecordingDriver;
